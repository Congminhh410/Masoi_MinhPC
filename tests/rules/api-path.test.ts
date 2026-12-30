import { deleteApp as deleteAdmin, initializeApp as initializeAdmin } from 'firebase-admin/app';
import { getAuth as getAdminAuth } from 'firebase-admin/auth';
import { deleteApp, initializeApp } from 'firebase/app';
import type { FirebaseApp } from 'firebase/app';
import { connectAuthEmulator, getAuth, signInAnonymously } from 'firebase/auth';
import { get, getDatabase, ref } from 'firebase/database';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createHandler } from '../../server/handler';
import { firebaseStore } from '../../server/store';
import type { NightChoice } from '../../src/engine';
import type { ApiReply, RoomRequest, RoomView, SeatState } from '../../src/online/protocol';

/** The whole way of a game: anonymous login, HTTP request, database, and what a phone may read afterwards. */
const PROJECT = 'demo-masoi';
const DATABASE = 'http://127.0.0.1:9000';
/** The emulator loads `database.rules.json` for this one. */
const NAMESPACE = `${PROJECT}-default-rtdb`;
const PLAYERS = 6;

interface Phone {
  uid: string;
  send(request: RoomRequest): Promise<ApiReply>;
  read(path: string): Promise<unknown>;
}

const admin = initializeAdmin({ projectId: PROJECT }, 'api-path');
const apps: FirebaseApp[] = [];
let handler: ReturnType<typeof createHandler>;

beforeAll(() => {
  // `owner` is the administrator of the emulator.
  handler = createHandler({}, { auth: getAdminAuth(admin), store: firebaseStore(DATABASE, async () => 'owner') });
});
beforeEach(() => {
  const { fetch } = globalThis;
  // On the emulator the database is a parameter, not a part of the host name.
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    if (typeof input !== 'string' || !input.startsWith(DATABASE)) return fetch(input, init);
    const url = new URL(input);
    url.searchParams.set('ns', NAMESPACE);
    return fetch(url, init);
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
afterAll(async () => {
  await Promise.all(apps.map(deleteApp));
  await deleteAdmin(admin);
});

async function phone(n: number): Promise<Phone> {
  const app = initializeApp({ apiKey: 'demo', projectId: PROJECT }, `phone-${n}`);
  apps.push(app);
  const auth = getAuth(app);
  connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  const { user } = await signInAnonymously(auth);
  const db = getDatabase(app, `${DATABASE}?ns=${NAMESPACE}`);
  return {
    uid: user.uid,
    async send(body) {
      const headers = { Authorization: `Bearer ${await user.getIdToken()}` };
      const response = await handler(new Request('http://localhost/api/room', { method: 'POST', headers, body: JSON.stringify(body) }));
      return (await response.json()) as ApiReply;
    },
    read: async (path) => (await get(ref(db, path))).val() as unknown,
  };
}

it('plays the first night, and every phone reads only what belongs to it', async () => {
  const phones = await Promise.all(Array.from({ length: PLAYERS }, (_, n) => phone(n)));
  const host = phones[0]!;
  const created = await host.send({ op: 'create', name: 'P0' });
  if (!created.ok) throw new Error(created.error);
  const code = created.code!;
  for (const [n, other] of phones.entries()) {
    if (n > 0) expect(await other.send({ op: 'join', code, name: `P${n}` })).toEqual({ ok: true });
  }
  const view = async () => JSON.parse((await host.read(`rooms/${code}/public`)) as string) as RoomView;
  const seatOf = async ({ uid, read }: Phone) => JSON.parse((await read(`rooms/${code}/secrets/${uid}`)) as string) as SeatState;

  expect(await phones[1]!.send({ op: 'start', code, settings: (await view()).settings })).toEqual({ ok: false, error: 'notHost' });
  expect(await host.send({ op: 'start', code, settings: (await view()).settings })).toEqual({ ok: true });

  const outsider = await phone(PLAYERS);
  await expect(outsider.read(`rooms/${code}/public`)).rejects.toThrow(/permission/i);
  for (const { read, uid } of phones) {
    for (const path of [`rooms/${code}`, `rooms/${code}/server`, `rooms/${code}/secrets`, `rooms/${code}/members`]) {
      await expect(read(path)).rejects.toThrow(/permission/i);
    }
    const other = phones.find((mate) => mate.uid !== uid)!;
    await expect(read(`rooms/${code}/secrets/${other.uid}`)).rejects.toThrow(/permission/i);
  }

  const seats = await Promise.all(phones.map(seatOf));
  expect(seats.map(({ seat }) => seat)).toEqual([0, 1, 2, 3, 4, 5]);
  const victim = seats.findIndex(({ role }) => role === 'villager');
  expect(victim).toBeGreaterThanOrEqual(0);
  for (let step = (await view()).step; (await view()).game!.phase === 'night'; step++) {
    expect(step).toBeLessThan(6);
    // All phones answer at the same moment: the etag of the database must not lose a choice.
    const replies = await Promise.all(
      phones.map(async (one) => {
        const { view: turn } = await seatOf(one);
        const task = turn.kind === 'night' ? turn.task : null;
        const choices: Partial<Record<string, NightChoice>> = {
          wolf: { kind: 'wolf', targets: [victim] },
          seer: { kind: 'seer' },
          guard: { kind: 'guard', target: null },
          hunter: { kind: 'hunter', target: null },
          witch: { kind: 'witch', heal: null, poison: null },
        };
        return one.send({ op: 'act', code, step, action: { type: 'night', choice: choices[task!.kind] ?? { kind: 'idle' } } });
      }),
    );
    expect(replies).toEqual(Array(PLAYERS).fill({ ok: true }));
    // Past the minimum of the step.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 16_000 });
    expect(await phones[1]!.send({ op: 'tick', code, step })).toEqual({ ok: true });
  }
  expect((await view()).game).toMatchObject({ phase: 'dawn', announcement: { deaths: [victim] } });
  expect(await view()).not.toHaveProperty('drafts');
});
