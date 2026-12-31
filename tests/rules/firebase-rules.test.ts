import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import type { RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { get, onValue, push, ref, remove, serverTimestamp, set, update } from 'firebase/database';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRoom } from '../../server/room';
import type { Room } from '../../server/room';
import { toNode } from '../../server/views';
import rules from '../../database.rules.json?raw';

/** `database.rules.json` on the emulator. Which rules are published in the real project must be checked by hand. */
let env: RulesTestEnvironment;

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-masoi', database: { rules } });
});
afterAll(() => env.cleanup());

const player = (n: number, bot = false) => ({ uid: `u${n}`, pid: `p${n}`, name: `P${n}`, bot, avatarId: 0, version: null });

beforeEach(async () => {
  await env.clearDatabase();
  // Written like the server does it: u3 was removed by the host.
  const room: Room = { ...createRoom('ABCD', 'u1', 'P1', 0, 5), players: [player(1), player(2)], kicked: ['u3'] };
  await env.withSecurityRulesDisabled(async (admin) => {
    await set(ref(admin.database(), 'rooms/ABCD'), toNode(room));
    await set(ref(admin.database(), 'presence/ABCD'), { p1: true, p2: 7 });
  });
});

const as = (uid: string | null) => (uid === null ? env.unauthenticatedContext() : env.authenticatedContext(uid)).database();
const read = (uid: string | null, path: string) => get(ref(as(uid), path));

const PEOPLE = { host: 'u1', member: 'u2', kicked: 'u3', outsider: 'u9', stranger: null } as const;
const everybody = Object.entries(PEOPLE);

describe('reading', () => {
  it('gives a member the own secret and the public node', async () => {
    for (const uid of ['u1', 'u2']) {
      const secret = await assertSucceeds(read(uid, `rooms/ABCD/secrets/${uid}`));
      expect(JSON.parse(secret.val() as string)).toMatchObject({ pid: uid.replace('u', 'p') });
      const open = await assertSucceeds(read(uid, 'rooms/ABCD/public'));
      expect(JSON.parse(open.val() as string)).toMatchObject({ code: 'ABCD' });
      await assertSucceeds(read(uid, 'presence/ABCD'));
    }
  });

  it.each(everybody)('refuses the secret of anybody else to the %s', async (_, uid) => {
    for (const other of ['u1', 'u2', 'u3'].filter((id) => id !== uid)) await assertFails(read(uid, `rooms/ABCD/secrets/${other}`));
  });

  // A rule that allows a parent allows everything below it.
  it.each(everybody)('refuses every parent node and the state of the server to the %s', async (_, uid) => {
    for (const path of ['/', 'rooms', 'rooms/ABCD', 'rooms/ABCD/secrets', 'rooms/ABCD/server', 'rooms/ABCD/members', 'rooms/ABCD/createdAt', 'presence']) {
      await assertFails(read(uid, path));
    }
    await assertFails(read(uid, `rooms/ABCD/members/${uid ?? 'u1'}`));
  });

  it('refuses a listener on a parent node too', async () => {
    for (const path of ['rooms/ABCD', 'rooms/ABCD/secrets', 'rooms/ABCD/secrets/u1']) {
      const refusal = new Promise((resolve, reject) => onValue(ref(as('u2'), path), resolve, reject));
      await assertFails(refusal);
    }
  });

  it('tells a removed player only that, and an outsider nothing', async () => {
    const own = await assertSucceeds(read('u3', 'rooms/ABCD/secrets/u3'));
    expect(JSON.parse(own.val() as string)).toEqual({ kicked: true });
    // The own node may be read by everybody who is logged in: it is empty.
    expect((await assertSucceeds(read('u9', 'rooms/ABCD/secrets/u9'))).val()).toBeNull();
    for (const uid of ['u3', 'u9', null]) {
      await assertFails(read(uid, 'rooms/ABCD/public'));
      await assertFails(read(uid, 'presence/ABCD'));
      await assertFails(read(uid, 'presence/ABCD/p1'));
    }
  });
});

describe('writing', () => {
  it.each(everybody)('of the game is refused to the %s', async (_, uid) => {
    const db = as(uid);
    const own = uid ?? 'u1';
    const paths = ['/', 'rooms', 'rooms/ABCD', 'rooms/NEWR', 'rooms/ABCD/public', 'rooms/ABCD/server', 'rooms/ABCD/createdAt',
      'rooms/ABCD/members', `rooms/ABCD/members/${own}`, 'rooms/ABCD/secrets', `rooms/ABCD/secrets/${own}`, 'rooms/ABCD/secrets/u1'];
    for (const path of paths) {
      await assertFails(set(ref(db, path), 'cheat'));
      await assertFails(remove(ref(db, path)));
    }
    await assertFails(push(ref(db, 'rooms'), 'cheat').then(() => undefined));
    // One allowed path must not carry another one along.
    await assertFails(update(ref(db), { 'presence/ABCD/p2': true, 'rooms/ABCD/public': 'cheat' }));
  });

  it('allows a member the own presence only, with a true or the time of the server', async () => {
    const own = ref(as('u2'), 'presence/ABCD/p2');
    await assertSucceeds(set(own, true));
    await assertSucceeds(set(own, serverTimestamp()));
    for (const value of [false, 12, 'x', { a: 1 }]) await assertFails(set(own, value));
    await assertFails(remove(own));
    await assertFails(set(ref(as('u2'), 'presence/ABCD/p1'), serverTimestamp()));
    await assertFails(set(ref(as('u2'), 'presence/ABCD'), { p2: true }));
    for (const uid of ['u3', 'u9', null]) {
      for (const pid of ['p1', 'p2', 'p3']) await assertFails(set(ref(as(uid), `presence/ABCD/${pid}`), true));
    }
  });
});
