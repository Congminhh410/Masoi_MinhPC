import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleRequest } from '../server/handler';
import { parseRequest } from '../server/parse';
import { createRoom } from '../server/room';
import type { Room } from '../server/room';
import { firebaseStore } from '../server/store';
import { ROLE_IDS, applyAction, defaultRules, defaultTimers, isWolfRole } from '../src/engine';
import type { GameState, NightChoice, NightTask, PlayerId, RoleCounts, RoleId } from '../src/engine';
import { GRACE_MS, HOST_AWAY_MS, NIGHT_MIN_MAX_MS, NIGHT_MIN_MS, NIGHT_MIN_SPREAD_MS } from '../src/online/protocol';
import type { RoomRequest, RoomSettings, RoomView, SeatAction, SeatState, SeatView } from '../src/online/protocol';
import { upgradeRoomView, upgradeSeat } from '../src/online/upgrade';
import { MemoryStore, seededRng } from './helpers';

let store: MemoryStore;
let clock: number;
let rng = seededRng(1);

beforeEach(() => {
  store = new MemoryStore();
  clock = 1_800_000_000_000;
  rng = seededRng(1);
});

const uid = (seat: number) => `uid-of-seat-${seat}-end`;
const post = (who: string, body: unknown) => handleRequest({ store, now: () => clock, rng }, who, body);

async function ok(who: string, body: RoomRequest): Promise<void> {
  expect(await post(who, body)).toEqual({ ok: true });
}
async function errorOf(who: string, body: unknown): Promise<string | null> {
  const reply = await post(who, body);
  return reply.ok ? null : reply.error;
}

function counts(roles: Partial<RoleCounts>): RoleCounts {
  return { ...(Object.fromEntries(ROLE_IDS.map((role) => [role, 0])) as RoleCounts), ...roles };
}
function settings(patch: Partial<RoomSettings> = {}): RoomSettings {
  return {
    counts: null,
    rules: defaultRules(),
    timers: defaultTimers(),
    wolfTie: 'random',
    continueWithoutHost: false,
    keepAwake: true,
    nightWaitsForAll: false,
    ...patch,
  };
}

const roomOf = (code: string) => JSON.parse(store.node(code)!.server) as Room;
const viewOf = (code: string) => JSON.parse(store.node(code)!.public) as RoomView;
const secretOf = (code: string, who: string) => {
  const text = store.node(code)!.secrets[who];
  return text === undefined ? null : (JSON.parse(text) as SeatView);
};
const seatOf = (code: string, seat: number) => secretOf(code, uid(seat)) as SeatState;

async function lobby(players: number): Promise<string> {
  const reply = await post(uid(0), { op: 'create', name: 'P0' });
  if (!reply.ok) throw new Error(reply.error);
  const code = reply.code!;
  store.setPresence(code, 'p1', true);
  for (let i = 1; i < players; i++) {
    await ok(uid(i), { op: 'join', code, name: `P${i}` });
    store.setPresence(code, `p${i + 1}`, true);
  }
  return code;
}

/** Rewrites the stored room, to start from a known deal. */
async function patchRoom(code: string, change: (room: Room, game: GameState) => void): Promise<void> {
  const { room, etag } = await store.load(code);
  change(room!, room!.game!);
  expect(await store.save(room!, etag)).toBe(true);
}

const WITH_MAYOR = { ...defaultRules(), mayor: true };

/** A running game with known roles by seat. It has a Mayor unless `patch` says otherwise. */
async function started(roles: RoleId[], patch: Partial<RoomSettings> = {}, spares: RoleId[] = []): Promise<string> {
  const code = await lobby(roles.length);
  const deck = counts({});
  for (const role of roles) deck[role] += 1;
  await ok(uid(0), { op: 'start', code, settings: settings({ counts: deck, rules: WITH_MAYOR, ...patch }) });
  await patchRoom(code, (_, game) => {
    game.players.forEach((player, i) => {
      player.role = roles[i]!;
      player.dealtRole = roles[i]!;
    });
    if (deck.thief > 0) game.spares = spares;
  });
  return code;
}

const act = (code: string, seat: number, action: SeatAction, step = viewOf(code).step) =>
  errorOf(uid(seat), { op: 'act', code, step, action });
const choose = (code: string, seat: number, choice: NightChoice) => act(code, seat, { type: 'night', choice });
const next = (code: string, seat = 0) => errorOf(uid(seat), { op: 'next', code, step: viewOf(code).step });

/** Lets the time of the step run out; any seat may report it. */
async function expire(code: string, seat = 1): Promise<void> {
  const { deadline, step } = viewOf(code);
  clock = Math.max(clock, deadline! + GRACE_MS + 1);
  expect(await errorOf(uid(seat), { op: 'tick', code, step })).toBeNull();
}

const skip = (code: string, seat = 0) => errorOf(uid(seat), { op: 'skip', code, step: viewOf(code).step });
const pause = (code: string, paused: boolean, seat = 0) =>
  errorOf(uid(seat), { op: 'pause', code, step: viewOf(code).step, paused });
const controlsOf = (code: string) => viewOf(code).players.map((_, seat) => seatOf(code, seat).control);

/** Ends the night without further choices. */
async function sleep(code: string): Promise<void> {
  while (viewOf(code).game!.phase === 'night') await expire(code);
}

const VILLAGE: RoleId[] = ['werewolf', 'seer', 'guard', 'witch', 'villager', 'villager'];

describe('lobby', () => {
  it('creates a readable code and takes the seat from the login', async () => {
    const code = await lobby(3);
    expect(code).toMatch(/^[A-HJKMNP-Z2-9]{4}$/);
    const view = viewOf(code);
    expect(view).toMatchObject({ stage: 'lobby', hostPid: 'p1', step: 0, game: null });
    expect(view.players).toEqual([
      { pid: 'p1', name: 'P0', bot: false },
      { pid: 'p2', name: 'P1', bot: false },
      { pid: 'p3', name: 'P2', bot: false },
    ]);
    expect(store.node(code)!.members).toEqual({ [uid(0)]: 'p1', [uid(1)]: 'p2', [uid(2)]: 'p3' });
    expect(view.settings).toEqual(settings({ nightWaitsForAll: true }));
  });

  it('explains why a player cannot join', async () => {
    const code = await lobby(2);
    const join = (who: string, name: string, to = code) => errorOf(who, { op: 'join', code: to, name });
    expect(await join('new', 'An', '0000')).toBe('notFound');
    expect(await join('new', ' p1 ')).toBe('nameTaken');
    expect(await join('new', '   ')).toBe('badName');
    expect(await join('new', 'x'.repeat(17))).toBe('badName');
    expect(await join('new', '  An  ', code.toLowerCase())).toBeNull();
    expect(viewOf(code).players[2]!.name).toBe('An');
    expect(await join('new', 'Other name')).toBeNull();
    expect(viewOf(code).players).toHaveLength(3);

    for (let i = 3; i < 30; i++) expect(await join(`u${i}`, `N${i}`)).toBeNull();
    expect(await join('late', 'Late')).toBe('full');
    await ok(uid(0), { op: 'start', code, settings: settings() });
    expect(await join('late', 'Late')).toBe('started');
    expect(await join('new', '')).toBeNull();
  });

  it('lets the host remove a player, who may come back', async () => {
    const code = await lobby(3);
    expect(await errorOf(uid(1), { op: 'kick', code, pid: 'p3' })).toBe('notHost');
    await ok(uid(0), { op: 'kick', code, pid: 'p2' });
    expect(secretOf(code, uid(1))).toEqual({ kicked: true });
    expect(store.node(code)!.members[uid(1)]).toBeUndefined();
    expect(await errorOf(uid(1), { op: 'leave', code })).toBe('notFound');
    await ok(uid(1), { op: 'join', code, name: 'P1' });
    expect(secretOf(code, uid(1))).toMatchObject({ pid: 'p4', seat: null });
  });

  it('removes a leaving player and closes the room with the host', async () => {
    const code = await lobby(3);
    await ok(uid(2), { op: 'leave', code });
    expect(secretOf(code, uid(2))).toBeNull();
    expect(viewOf(code).players).toHaveLength(2);
    await ok(uid(0), { op: 'leave', code });
    expect(store.node(code)).toBeNull();
    expect(await errorOf(uid(1), { op: 'leave', code })).toBe('notFound');
  });

  it('checks the setup and only lets the host change or start it', async () => {
    const code = await lobby(3);
    expect(await errorOf(uid(1), { op: 'settings', code, settings: settings() })).toBe('notHost');
    expect(await errorOf(uid(1), { op: 'start', code, settings: settings() })).toBe('notHost');
    await ok(uid(0), { op: 'settings', code, settings: settings({ wolfTie: 'none', keepAwake: false }) });
    expect(viewOf(code).settings).toMatchObject({ wolfTie: 'none', keepAwake: false });
    const reply = await post(uid(0), { op: 'start', code, settings: settings() });
    expect(reply).toEqual({ ok: false, error: 'badSetup', setupErrors: [{ code: 'playerCount' }] });

    await ok(uid(3), { op: 'join', code, name: 'P3' });
    await ok(uid(0), { op: 'start', code, settings: settings() });
    for (const op of ['settings', 'start'] as const) {
      expect(await errorOf(uid(0), { op, code, settings: settings() })).toBe('started');
    }
    expect(await errorOf(uid(0), { op: 'kick', code, pid: 'p2' })).toBe('started');
    expect(await errorOf(uid(1), { op: 'leave', code })).toBe('started');
  });

  it('deletes rooms older than a day when a room is created', async () => {
    const old = await lobby(1);
    clock += 24 * 60 * 60 * 1000 - 1;
    const recent = await lobby(1);
    expect(store.node(old)).not.toBeNull();
    clock += 1;
    await lobby(1);
    expect(store.node(old)).toBeNull();
    expect(store.node(recent)).not.toBeNull();
  });
});

describe('request format', () => {
  const act_ = (action: unknown) => ({ op: 'act', code: 'ABCD', step: 1, action });
  const night = (choice: unknown) => act_({ type: 'night', choice });

  it('accepts every valid form', () => {
    const valid: unknown[] = [
      { op: 'create', name: 'An' },
      { op: 'join', code: 'ABCD', name: 'An' },
      { op: 'leave', code: 'ABCD' },
      { op: 'kick', code: 'ABCD', pid: 'p2' },
      { op: 'settings', code: 'ABCD', settings: settings() },
      { op: 'start', code: 'ABCD', settings: settings({ counts: counts({ werewolf: 1 }) }) },
      { op: 'next', code: 'ABCD', step: 1 },
      { op: 'pause', code: 'ABCD', step: 1, paused: true },
      { op: 'extend', code: 'ABCD', step: 1 },
      { op: 'skip', code: 'ABCD', step: 1 },
      { op: 'tick', code: 'ABCD', step: 1 },
      { op: 'restart', code: 'ABCD', step: 1 },
      { op: 'bots', code: 'ABCD', count: 0 },
      { op: 'bots', code: 'ABCD', count: 30 },
      { op: 'settings', code: 'ABCD', settings: settings({ nightWaitsForAll: true }) },
      act_({ type: 'inspect', target: 0 }),
      act_({ type: 'lastWords', shot: null, heir: 3 }),
      act_({ type: 'ballot', target: null }),
      night({ kind: 'idle' }),
      night({ kind: 'seer' }),
      night({ kind: 'thief', card: 1 }),
      night({ kind: 'cupid', pair: [0, 1] }),
      night({ kind: 'guard', target: null }),
      night({ kind: 'wolf', targets: [2] }),
      night({ kind: 'wolf', targets: [] }),
      night({ kind: 'wolf', targets: [0, 29] }),
      night({ kind: 'witch', heal: 3, poison: null }),
      night({ kind: 'witch', heal: null, poison: 1 }),
    ];
    for (const body of valid) expect(parseRequest(body)).toEqual(body);
  });

  it('rejects everything else', () => {
    const all = settings();
    const withSettings = (patch: object) => ({ op: 'settings', code: 'ABCD', settings: { ...all, ...patch } });
    const invalid: unknown[] = [
      null,
      'tick',
      [],
      {},
      { op: 'constructor' },
      { op: 'create' },
      { op: 'create', name: 5 },
      { op: 'create', name: 'An', uid: 'x' },
      { op: 'leave', code: 'AB/D' },
      { op: 'leave', code: 'ABCDE' },
      { op: 'leave', code: ['ABCD'] },
      { op: 'next', code: 'ABCD' },
      { op: 'next', code: 'ABCD', step: 1.5 },
      { op: 'next', code: 'ABCD', step: '1' },
      { op: 'pause', code: 'ABCD', step: 1, paused: 1 },
      { op: 'extend', code: 'ABCD' },
      { op: 'extend', code: 'ABCD', step: 1, seconds: 600 },
      { op: 'restart', code: 'ABCD' },
      { op: 'bots', code: 'ABCD' },
      { op: 'bots', code: 'ABCD', count: -1 },
      { op: 'bots', code: 'ABCD', count: 31 },
      { op: 'bots', code: 'ABCD', count: 1.5 },
      withSettings({ nightWaitsForAll: 'yes' }),
      withSettings({ nightWaitsForAll: undefined }),
      act_({ type: 'continue', from: 'dawn' }),
      act_({ type: 'decide', target: 1 }),
      act_({ type: 'reopen' }),
      act_({ type: 'ballot', target: 1, actorId: 2 }),
      act_({ type: 'ballot' }),
      act_({ type: 'ballot', target: -1 }),
      act_({ type: 'ballot', target: '1' }),
      act_({ type: 'inspect', target: null }),
      night({ kind: 'hunter' }),
      night({ kind: 'thief', card: 'length' }),
      night({ kind: 'thief', card: 2 }),
      night({ kind: 'cupid', pair: [1] }),
      night({ kind: 'cupid', pair: [1, 2, 3] }),
      night({ kind: 'witch', heal: 'yes', poison: null }),
      night({ kind: 'witch', heal: true, poison: null }),
      night({ kind: 'wolf', target: 2 }),
      night({ kind: 'wolf', targets: 2 }),
      night({ kind: 'wolf', targets: [1, 2, 3] }),
      night({ kind: 'wolf', targets: [null] }),
      night({ kind: 'wolf', targets: [30] }),
      night({ kind: 'wolf', targets: [1], target: 1 }),
      withSettings({ counts: { werewolf: 1 } }),
      withSettings({ counts: { ...counts({}), extra: 1 } }),
      withSettings({ counts: counts({ werewolf: -1 }) }),
      withSettings({ rules: { ...all.rules, fool: 'none' } }),
      withSettings({ rules: { ...all.rules, elderArmour: '1' } }),
      withSettings({ rules: {} }),
      withSettings({ timers: { ...all.timers, night: '30' } }),
      withSettings({ wolfTie: 'all' }),
      withSettings({ keepAwake: 'yes' }),
      withSettings({ continueWithoutHost: undefined }),
    ];
    for (const body of invalid) expect(parseRequest(body), JSON.stringify(body)).toBeNull();
  });

  it('accepts rules without the Mayor from an app that does not know the option yet', () => {
    const { mayor: _mayor, ...old } = defaultRules();
    const body = (rules: object) => ({ op: 'start', code: 'ABCD', settings: { ...settings(), rules } });
    expect(parseRequest(body(old))).toEqual(body({ ...old, mayor: false }));
    expect(parseRequest(body({ ...old, mayor: true }))).toEqual(body({ ...old, mayor: true }));
    const { fool: _fool, ...missing } = old;
    for (const bad of [missing, { ...old, extra: true }, { ...old, mayor: 1 }, { ...old, mayor: undefined }, []]) {
      expect(parseRequest(body(bad)), JSON.stringify(bad)).toBeNull();
    }
  });

  it('accepts settings without the waiting night from an app that does not know the option yet', () => {
    const { nightWaitsForAll: _waits, ...old } = settings();
    const body = (all: object) => ({ op: 'settings', code: 'ABCD', settings: all });
    expect(parseRequest(body(old))).toEqual(body(settings()));
    const { keepAwake: _awake, ...missing } = old;
    expect(parseRequest(body(missing))).toBeNull();
  });

  it('reports a malformed body without touching the room', async () => {
    const code = await lobby(4);
    const { writes } = store;
    expect(await errorOf(uid(0), { op: 'start', code })).toBe('badRequest');
    expect(store.writes).toBe(writes);
  });
});

describe('who may do what, and when', () => {
  it('rejects outsiders, wrong roles, wrong phases and old steps', async () => {
    const code = await started(VILLAGE);
    const { step } = viewOf(code);
    expect(await errorOf('outsider', { op: 'tick', code, step })).toBe('notFound');
    expect(await choose(code, 4, { kind: 'wolf', targets: [1] })).toBe('wrongAction');
    expect(await act(code, 4, { type: 'inspect', target: 0 })).toBe('wrongAction');
    expect(await choose(code, 0, { kind: 'wolf', targets: [0] })).toBe('badTarget');
    expect(await act(code, 0, { type: 'ballot', target: 1 })).toBe('wrongPhase');
    expect(await act(code, 0, { type: 'lastWords', shot: 1, heir: null })).toBe('wrongPhase');
    expect(await next(code)).toBe('wrongPhase');
    expect(await next(code, 1)).toBe('notHost');
    expect(await act(code, 0, { type: 'night', choice: { kind: 'wolf', targets: [1] } }, step - 1)).toBe('staleStep');
    expect(await act(code, 0, { type: 'night', choice: { kind: 'wolf', targets: [1] } }, step + 1)).toBe('staleStep');
    for (const op of ['pause', 'extend', 'skip'] as const) {
      const body = { op, code, step, ...(op === 'pause' && { paused: true }) };
      expect(await errorOf(uid(1), body)).toBe('notHost');
    }
    expect(await errorOf(uid(0), { op: 'extend', code, step })).toBe('wrongPhase');
    const quiet = await lobby(4);
    expect(await next(quiet)).toBe('wrongPhase');
  });

  it('runs every night step for its full time', async () => {
    const code = await started(VILLAGE);
    const { deadline, step } = viewOf(code);
    expect(deadline).toBe(clock + 30_000);
    const tick = (at: number) => {
      clock = at;
      return errorOf(uid(2), { op: 'tick', code, step });
    };
    for (let seat = 0; seat < VILLAGE.length; seat++) {
      const choices: NightChoice[] = [{ kind: 'wolf', targets: [4] }, { kind: 'seer' }, { kind: 'guard', target: 4 }];
      expect(await choose(code, seat, choices[seat] ?? { kind: 'idle' })).toBeNull();
    }
    expect(viewOf(code).step).toBe(step);
    expect(await tick(deadline! - 1)).toBe('tooEarly');
    expect(await tick(deadline! + GRACE_MS)).toBe('tooEarly');
    expect(await choose(code, 0, { kind: 'wolf', targets: [5] })).toBeNull();
    clock += 1;
    expect(await choose(code, 0, { kind: 'wolf', targets: [4] })).toBe('staleStep');
    expect(await tick(clock)).toBeNull();
    expect(viewOf(code).step).toBe(step + 1);
    expect(await tick(clock)).toBe('staleStep');
    expect(viewOf(code).step).toBe(step + 1);
    // The last choice counts, not the first one.
    expect(seatOf(code, 3).view).toMatchObject({ task: { kind: 'witch', victims: [5] } });
  });

  it('lets the dead watch the night only', async () => {
    const code = await started(VILLAGE);
    await choose(code, 0, { kind: 'wolf', targets: [4] });
    await sleep(code);
    for (let i = 0; viewOf(code).game!.phase !== 'night'; i++) {
      expect(i).toBeLessThan(20);
      if (viewOf(code).deadline === null) expect(await next(code)).toBeNull();
      else await expire(code);
    }
    expect(viewOf(code).game!.players[4]!.alive).toBe(false);
    expect(await choose(code, 4, { kind: 'idle' })).toBe('wrongActor');
    expect(await choose(code, 5, { kind: 'idle' })).toBeNull();
  });
});

describe('night', () => {
  it('shows confirmed votes to the pack only and settles a tie by the room rule', async () => {
    const roles: RoleId[] = ['werewolf', 'werewolf', 'seer', 'villager', 'villager', 'villager', 'villager'];
    for (const wolfTie of ['random', 'none'] as const) {
      const victims = new Set<PlayerId | null>();
      for (let game = 0; game < 12; game++) {
        const code = await started(roles, { wolfTie });
        expect(await choose(code, 0, { kind: 'wolf', targets: [3] })).toBeNull();
        expect(seatOf(code, 1).packVotes).toEqual([{ by: 0, targets: [3] }]);
        expect(await choose(code, 1, { kind: 'wolf', targets: [4] })).toBeNull();
        expect(seatOf(code, 0).packVotes).toEqual([
          { by: 0, targets: [3] },
          { by: 1, targets: [4] },
        ]);
        for (const seat of [2, 3, 4, 5, 6]) expect(seatOf(code, seat).packVotes).toBeNull();
        await expire(code);
        const { deaths } = viewOf(code).game!.announcement!;
        expect(deaths.length).toBeLessThanOrEqual(1);
        victims.add(deaths[0] ?? null);
      }
      expect([...victims].sort()).toEqual(wolfTie === 'random' ? [3, 4] : [null]);
    }
  });

  it('counts the votes that were sent when a wolf stays silent', async () => {
    const code = await started(['werewolf', 'werewolf', 'seer', 'villager', 'villager', 'villager'], { wolfTie: 'none' });
    expect(await choose(code, 1, { kind: 'wolf', targets: [3] })).toBeNull();
    await expire(code);
    expect(viewOf(code).game!.announcement!.deaths).toEqual([3]);
  });

  it('answers the Seer at once and only once', async () => {
    const code = await started(VILLAGE);
    expect(await act(code, 1, { type: 'inspect', target: 0 })).toBeNull();
    expect(seatOf(code, 1).view).toMatchObject({ task: { inspected: { id: 0, isWolf: true } } });
    expect(await act(code, 1, { type: 'inspect', target: 2 })).toBe('alreadyInspected');
    expect(seatOf(code, 0).view).toMatchObject({ card: 'werewolf', task: { kind: 'wolf' } });
  });

  it('pairs two different players at random when Cupid sleeps, and tells both', async () => {
    const code = await started(['werewolf', 'cupid', 'villager', 'villager', 'villager']);
    expect(await choose(code, 1, { kind: 'cupid', pair: [2, 2] })).toBe('badPair');
    for (let seat = 0; seat < 5; seat++) expect(seatOf(code, seat).loverId).toBeNull();
    await expire(code);
    const pair = [0, 1, 2, 3, 4].filter((seat) => seatOf(code, seat).loverId !== null);
    expect(pair).toHaveLength(2);
    expect(seatOf(code, pair[0]!).loverId).toBe(pair[1]);
    expect(seatOf(code, pair[1]!).loverId).toBe(pair[0]);
  });

  it('gives a sleeping Thief a card only when both spares are wolves', async () => {
    const roles: RoleId[] = ['thief', 'werewolf', 'villager', 'villager', 'villager'];
    const free = await started(roles, {}, ['seer', 'werewolf']);
    await expire(free);
    expect(seatOf(free, 0).role).toBe('thief');
    const forced = await started(roles, {}, ['werewolf', 'werewolf']);
    expect(await choose(forced, 0, { kind: 'thief', card: null })).toBe('thiefForced');
    await expire(forced);
    expect(seatOf(forced, 0).role).toBe('werewolf');
  });

  it('shows the potions to the Witch only and keeps her choice after a reload', async () => {
    const code = await started(VILLAGE);
    await choose(code, 0, { kind: 'wolf', targets: [4] });
    await expire(code);
    expect(await choose(code, 3, { kind: 'witch', heal: 4, poison: 0 })).toBeNull();
    await ok(uid(3), { op: 'join', code, name: 'anything' });
    expect(seatOf(code, 3)).toMatchObject({
      seat: 3,
      potions: { heal: true, poison: true },
      sent: { type: 'night', choice: { kind: 'witch', heal: 4, poison: 0 } },
    });
    for (const seat of [0, 1, 2, 4, 5]) expect(seatOf(code, seat)).toMatchObject({ potions: null, sent: null });
  });
});

describe('nights changed by a death', () => {
  const PACK: RoleId[] = ['werewolf', 'werewolf', 'werewolf', 'witch', 'cursed', 'apprentice', ...Array<RoleId>(6).fill('villager')];
  const WOLVES = [0, 1, 2];
  const OTHERS = PACK.map((_, seat) => seat).filter((seat) => !WOLVES.includes(seat));
  const setLimit = (code: string, limit: 0 | 1 | 2) => patchRoom(code, (_, game) => void (game.biteLimit = limit));

  it.each(['random', 'none'] as const)('bites the two most voted; a tie for the second bite follows the room rule (%s)', async (wolfTie) => {
    const results = new Set<string>();
    for (let game = 0; game < 12; game++) {
      const code = await started(PACK, { wolfTie });
      expect(await choose(code, 0, { kind: 'wolf', targets: [6, 7] })).toBe('badTarget');
      await setLimit(code, 2);
      expect(await choose(code, 0, { kind: 'wolf', targets: [6, 7] })).toBeNull();
      expect(await choose(code, 1, { kind: 'wolf', targets: [6, 8] })).toBeNull();
      expect(await choose(code, 2, { kind: 'wolf', targets: [6] })).toBeNull();
      expect(seatOf(code, 2).packVotes).toEqual([
        { by: 0, targets: [6, 7] },
        { by: 1, targets: [6, 8] },
        { by: 2, targets: [6] },
      ]);
      for (const seat of OTHERS) expect(seatOf(code, seat).packVotes).toBeNull();
      await sleep(code);
      results.add(viewOf(code).game!.announcement!.deaths.join());
    }
    expect([...results].sort()).toEqual(wolfTie === 'random' ? ['6,7', '6,8'] : ['6']);
  });

  it('lets the Witch heal one of two victims', async () => {
    const code = await started(PACK);
    await setLimit(code, 2);
    for (const seat of WOLVES) await choose(code, seat, { kind: 'wolf', targets: [6, 7] });
    await expire(code);
    expect(seatOf(code, 3).view).toMatchObject({ task: { victims: [6, 7], healable: [6, 7] } });
    expect(await choose(code, 3, { kind: 'witch', heal: 8, poison: null })).toBe('noVictim');
    expect(await choose(code, 3, { kind: 'witch', heal: 7, poison: null })).toBeNull();
    await expire(code);
    expect(viewOf(code).game!.announcement!.deaths).toEqual([6]);
  });

  it('accepts no bite in a blocked night', async () => {
    const code = await started(PACK);
    await setLimit(code, 0);
    expect(await choose(code, 0, { kind: 'wolf', targets: [6] })).toBe('badTarget');
    expect(await choose(code, 0, { kind: 'wolf', targets: [] })).toBeNull();
    await expire(code);
    expect(seatOf(code, 3).view).toMatchObject({ task: { victims: [], victimHidden: false } });
    await expire(code);
    expect(viewOf(code).game!.announcement!.deaths).toEqual([]);
  });

  it('tells only the pack how many bites there are', async () => {
    const code = await started(PACK);
    const seenByOthers = async (limit: 0 | 1 | 2) => {
      await setLimit(code, limit);
      for (const seat of WOLVES) expect(seatOf(code, seat).view).toMatchObject({ task: { limit } });
      const { public: open, secrets } = store.node(code)!;
      return [open, ...OTHERS.map((seat) => secrets[uid(seat)])];
    };
    const normal = await seenByOthers(1);
    expect(await seenByOthers(0)).toEqual(normal);
    expect(await seenByOthers(2)).toEqual(normal);
  });

  it('hides a bitten Cursed from everybody, the player included, until the next night', async () => {
    async function dawnAfter(target: PlayerId | null): Promise<string> {
      const code = await started(PACK);
      if (target !== null) for (const seat of WOLVES) await choose(code, seat, { kind: 'wolf', targets: [target] });
      await sleep(code);
      return code;
    }
    const quiet = await dawnAfter(null);
    const code = await dawnAfter(4);
    expect(roomOf(code).game!.players[4]!.turned).toBe(true);
    expect(viewOf(code).game).toEqual(viewOf(quiet).game);
    PACK.forEach((role, seat) => {
      expect(seatOf(code, seat)).toEqual(seatOf(quiet, seat));
      expect(seatOf(code, seat).role).toBe(role);
    });

    while (viewOf(code).game!.phase !== 'night') {
      expectNoLeak(code);
      expect(seatOf(code, 4).role).toBe('cursed');
      if (viewOf(code).deadline === null) expect(await next(code)).toBeNull();
      else await expire(code);
    }
    expectNoLeak(code);
    expect(seatOf(code, 4)).toMatchObject({ role: 'werewolf', view: { task: { kind: 'wolf', pack: WOLVES, isNew: true } } });
    for (const seat of WOLVES) expect(seatOf(code, seat).view).toMatchObject({ task: { pack: expect.arrayContaining([4]), isNew: false } });
    for (const seat of OTHERS.filter((id) => id !== 4)) {
      expect(seatOf(code, seat)).toMatchObject({ role: PACK[seat], view: { task: { kind: 'idle' } } });
    }
  });
});

describe('day', () => {
  /** At the election of day 1 after a peaceful night. */
  async function election(patch: Partial<RoomSettings> = {}, roles = VILLAGE): Promise<string> {
    const code = await started(roles, patch);
    await sleep(code);
    expect(await next(code)).toBeNull();
    expect(viewOf(code).game!.phase).toBe('election');
    return code;
  }

  it('counts ballots without naming voters, ends the poll early and makes ballots final', async () => {
    const code = await election();
    expect(await act(code, 0, { type: 'ballot', target: 3 })).toBeNull();
    expect(await act(code, 0, { type: 'ballot', target: 4 })).toBe('alreadySubmitted');
    expect(viewOf(code)).toMatchObject({ votedCount: 1, game: { waitingFor: [] } });
    expect(seatOf(code, 0).sent).toEqual({ type: 'ballot', target: 3 });
    for (const seat of [1, 2]) await act(code, seat, { type: 'ballot', target: 3 });
    for (const seat of [3, 4]) await act(code, seat, { type: 'ballot', target: null });
    expect(viewOf(code).game!.phase).toBe('election');
    await act(code, 5, { type: 'ballot', target: 0 });
    expect(viewOf(code)).toMatchObject({
      blankCount: 2,
      deadline: null,
      game: { phase: 'result', result: { totals: [{ id: 3, votes: 3 }, { id: 0, votes: 1 }] } },
    });
  });

  it('casts blank ballots when the time is up', async () => {
    const code = await election();
    await act(code, 0, { type: 'ballot', target: 3 });
    await expire(code);
    expect(viewOf(code)).toMatchObject({ blankCount: 5, game: { result: { totals: [{ id: 3, votes: 1 }] } } });
  });

  it('opens the vote after the discussion, and the host may pause it', async () => {
    const code = await election();
    await act(code, 0, { type: 'ballot', target: 3 });
    await expire(code);
    expect(await next(code)).toBeNull();
    const { step, deadline } = viewOf(code);
    expect(deadline).toBe(clock + 180_000);
    clock += 60_000;
    const pause = (paused: boolean, seat = 0) => errorOf(uid(seat), { op: 'pause', code, step, paused });
    expect(await pause(true, 1)).toBe('notHost');
    expect(await pause(true)).toBeNull();
    expect(await pause(true)).toBeNull();
    expect(viewOf(code)).toMatchObject({ deadline: null, pausedLeft: 120_000 });
    clock += 600_000;
    expect(await errorOf(uid(1), { op: 'tick', code, step })).toBe('tooEarly');
    expect(await pause(false)).toBeNull();
    expect(viewOf(code)).toMatchObject({ deadline: clock + 120_000, pausedLeft: null });
    await expire(code);
    expect(viewOf(code).game!.phase).toBe('vote');
  });

  it('lets the host add exactly 30 s, running or paused', async () => {
    const code = await election();
    await act(code, 0, { type: 'ballot', target: 3 });
    await expire(code);
    expect(await next(code)).toBeNull();
    const { step, deadline } = viewOf(code);
    const extend = (seat = 0, at = step) => errorOf(uid(seat), { op: 'extend', code, step: at });
    expect(await extend(1)).toBe('notHost');
    expect(await extend(0, step - 1)).toBe('staleStep');
    expect(viewOf(code).deadline).toBe(deadline);

    clock += 60_000;
    expect(await extend()).toBeNull();
    expect(viewOf(code)).toMatchObject({ step, deadline: deadline! + 30_000, pausedLeft: null });
    expect(await errorOf(uid(0), { op: 'pause', code, step, paused: true })).toBeNull();
    clock += 600_000;
    expect(await extend()).toBeNull();
    expect(viewOf(code)).toMatchObject({ step, deadline: null, pausedLeft: 180_000 });
    expect(await errorOf(uid(0), { op: 'pause', code, step, paused: false })).toBeNull();

    // A phone that has not heard of the new time yet.
    const old = viewOf(code).deadline!;
    expect(old).toBe(clock + 180_000);
    expect(await extend()).toBeNull();
    clock = old + GRACE_MS + 1;
    expect(await errorOf(uid(1), { op: 'tick', code, step })).toBe('tooEarly');
    // Nobody reported the end yet: the 30 s start now.
    clock = old + 40_000;
    expect(await extend()).toBeNull();
    expect(viewOf(code).deadline).toBe(clock + 30_000);
    await expire(code);
    expect(viewOf(code).game!.phase).toBe('vote');
    expect(await extend(0, viewOf(code).step)).toBe('wrongPhase');
  });

  it('refuses a table vote: online everybody votes alone', async () => {
    const code = await election();
    const { step } = viewOf(code);
    for (const action of [{ type: 'decide', target: 3 }, { type: 'reopen' }]) {
      expect(await errorOf(uid(0), { op: 'act', code, step, action })).toBe('badRequest');
    }
    expect(viewOf(code)).toMatchObject({ step, votedCount: 0, game: { phase: 'election' } });
  });

  it('leaves the dawn once for a double request', async () => {
    const code = await started(VILLAGE);
    await sleep(code);
    const { step } = viewOf(code);
    const body = { op: 'next', code, step };
    const replies = await Promise.all([errorOf(uid(0), body), errorOf(uid(0), body)]);
    expect(replies.sort()).toEqual([null, 'staleStep'].sort());
    expect(viewOf(code).step).toBe(step + 1);
  });

  describe('when the host is offline', () => {
    const option = { continueWithoutHost: true };
    async function atDawn(patch: Partial<RoomSettings>): Promise<string> {
      const code = await started(VILLAGE, patch);
      await sleep(code);
      expect(viewOf(code).game!.phase).toBe('dawn');
      return code;
    }

    it('refuses others while the option is off or the host is online', async () => {
      const off = await atDawn({});
      store.setPresence(off, 'p1', clock - 10 * HOST_AWAY_MS);
      clock += 10 * HOST_AWAY_MS;
      expect(await next(off, 1)).toBe('notHost');
      const online = await atDawn(option);
      clock += 10 * HOST_AWAY_MS;
      expect(await next(online, 1)).toBe('notHost');
    });

    it('waits 60 s from the start of the step and from the disconnect', async () => {
      const code = await atDawn(option);
      const begin = clock;
      store.setPresence(code, 'p1', begin - 10 * HOST_AWAY_MS);
      clock = begin + HOST_AWAY_MS - 1;
      expect(await next(code, 1)).toBe('notHost');
      store.setPresence(code, 'p1', begin + 5000);
      clock = begin + HOST_AWAY_MS + 4999;
      expect(await next(code, 1)).toBe('notHost');
      clock += 1;
      const { step } = viewOf(code);
      const body = { op: 'next', code, step };
      const replies = await Promise.all([1, 2, 3].map((seat) => errorOf(uid(seat), body)));
      expect(replies.filter((error) => error === null)).toHaveLength(1);
      expect(viewOf(code)).toMatchObject({ step: step + 1, game: { phase: 'election' } });
    });

    it('covers the result but not the discussion', async () => {
      const code = await election(option);
      await act(code, 1, { type: 'ballot', target: 1 });
      await expire(code);
      store.setPresence(code, 'p1', clock);
      clock += HOST_AWAY_MS;
      expect(await next(code, 1)).toBeNull();
      expect(viewOf(code).game!.phase).toBe('discussion');
      clock += HOST_AWAY_MS;
      expect(await next(code, 1)).toBe('notHost');
    });
  });
});

describe('last words', () => {
  /** The wolf bites `victim` in night 1 and the dawn is over. */
  async function speaking(roles: RoleId[], victim: PlayerId): Promise<string> {
    const code = await started(roles);
    expect(await choose(code, roles.indexOf('werewolf'), { kind: 'wolf', targets: [victim] })).toBeNull();
    await sleep(code);
    expect(await next(code)).toBeNull();
    expect(viewOf(code).game!.phase).toBe('lastWords');
    return code;
  }
  const HUNT: RoleId[] = ['werewolf', 'hunter', 'villager', 'villager', 'villager', 'villager', 'villager'];

  it('keeps the shot changeable, runs the full time and hides who was shot until the announcement', async () => {
    const code = await speaking(HUNT, 1);
    expect(viewOf(code)).toMatchObject({ speakersLeft: 1, game: { waitingFor: [1] } });
    expect(await act(code, 2, { type: 'lastWords', shot: 0, heir: null })).toBe('wrongActor');
    expect(await act(code, 1, { type: 'lastWords', shot: 3, heir: null })).toBeNull();
    expect(await act(code, 1, { type: 'lastWords', shot: 4, heir: null })).toBeNull();
    expect(viewOf(code).game!.players.filter((p) => !p.alive).map((p) => p.id)).toEqual([1]);
    await expire(code);
    expect(viewOf(code).game!.announcement).toEqual({ kind: 'extra', deaths: [4] });
  });

  it('counts only announced speakers', async () => {
    const code = await started(HUNT);
    // The Hunter and a second player died in the same night.
    await patchRoom(code, (_, game) => {
      for (const id of [1, 2]) game.players[id]!.alive = false;
      Object.assign(game, {
        phase: 'lastWords',
        queue: [{ id: 1, cause: 'wolf' }, { id: 2, cause: 'poison' }],
        afterQueue: 'day',
      });
    });
    expect(viewOf(code).speakersLeft).toBe(2);
    expect(await act(code, 1, { type: 'lastWords', shot: 3, heir: null })).toBeNull();
    await expire(code);
    expect(roomOf(code).game!.unannounced).toEqual([3]);
    expect(viewOf(code)).toMatchObject({ speakersLeft: 1, game: { waitingFor: [2] } });
    expect(viewOf(code).game!.players[3]!.alive).toBe(true);
  });

  it('draws an heir for a silent Mayor', async () => {
    const code = await speaking(HUNT, 2);
    await patchRoom(code, (_, game) => {
      game.mayorId = 2;
    });
    expect(await act(code, 2, { type: 'lastWords', shot: null, heir: null })).toBe('heirRequired');
    await expire(code);
    const mayor = viewOf(code).game!.players.find((p) => p.isMayor);
    expect(mayor?.alive).toBe(true);
  });

  it('can be skipped by the host only, at any time and also while the speaker is online', async () => {
    const code = await speaking(HUNT, 1);
    const { step, stepStartedAt } = viewOf(code);
    expect(controlsOf(code)).toEqual([{ from: stepStartedAt, sent: false }, ...Array(6).fill(null)]);
    expect(await skip(code, 2)).toBe('notHost');
    expect(await skip(code, 1)).toBe('notHost');
    expect(await skip(code)).toBeNull();
    expect(await errorOf(uid(0), { op: 'skip', code, step })).toBe('staleStep');
    expect(viewOf(code).game!.phase).toBe('election');
    expect(viewOf(code).game!.players.filter((p) => !p.alive)).toHaveLength(1);
  });

  it('keeps a stored shot when the host skips', async () => {
    const code = await speaking(HUNT, 1);
    expect(await act(code, 1, { type: 'lastWords', shot: 4, heir: null })).toBeNull();
    expect(seatOf(code, 0).control).toMatchObject({ sent: true });
    await ok(uid(0), { op: 'skip', code, step: viewOf(code).step });
    expect(viewOf(code).game!.announcement).toEqual({ kind: 'extra', deaths: [4] });
  });

  it('keeps a stored heir when the host skips', async () => {
    // Every candidate once, so that a random heir cannot pass by luck.
    for (const heir of [0, 1, 3, 4, 5, 6]) {
      const code = await speaking(HUNT, 2);
      await patchRoom(code, (_, game) => {
        game.mayorId = 2;
      });
      expect(await act(code, 2, { type: 'lastWords', shot: null, heir })).toBeNull();
      await ok(uid(0), { op: 'skip', code, step: viewOf(code).step });
      expect(viewOf(code).game!.players.find((p) => p.isMayor)?.id).toBe(heir);
    }
  });
});

describe('the host ends a night step', () => {
  const quiet: NightChoice[] = [{ kind: 'wolf', targets: [4] }, { kind: 'seer' }, { kind: 'guard', target: null }];
  /** Everybody in `seats` confirms at once. */
  async function confirm(code: string, seats: number[]): Promise<void> {
    for (const seat of seats) expect(await choose(code, seat, quiet[seat] ?? { kind: 'idle' })).toBeNull();
  }
  const ALL = VILLAGE.map((_, seat) => seat);

  it('only after everybody confirmed and the random minimum has passed', async () => {
    const minimums = new Set<number>();
    for (let game = 0; game < 10; game++) {
      const code = await started(VILLAGE);
      const { step, stepStartedAt } = viewOf(code);
      const from = roomOf(code).advanceFrom!;
      minimums.add(from - stepStartedAt);
      expect(from - stepStartedAt).toBeGreaterThanOrEqual(NIGHT_MIN_MS);
      expect(from - stepStartedAt).toBeLessThan(NIGHT_MIN_MS + NIGHT_MIN_SPREAD_MS);

      await confirm(code, ALL.slice(0, -1));
      expect(controlsOf(code)).toEqual([{ from: null, sent: false }, ...Array(5).fill(null)]);
      await confirm(code, ALL.slice(-1));
      expect(controlsOf(code)).toEqual([{ from, sent: true }, ...Array(5).fill(null)]);
      // Nothing that another phone can read tells that everybody has finished.
      expect(store.node(code)!.public).not.toContain('advanceFrom');

      clock = stepStartedAt + 9900;
      expect(await skip(code)).toBe('tooEarly');
      clock = from - 1;
      expect(await skip(code)).toBe('tooEarly');
      expect(viewOf(code).step).toBe(step);
      clock = from;
      expect(await skip(code, 1)).toBe('notHost');
      expect(await skip(code)).toBeNull();
      expect(viewOf(code)).toMatchObject({ step: step + 1, game: { nightRound: { kind: 'witch' } } });
      expect(seatOf(code, 3).view).toMatchObject({ task: { victims: [4] } });
    }
    expect(minimums.size).toBeGreaterThan(1);
  });

  it('never while a confirmation is missing, and never by itself', async () => {
    const code = await started(VILLAGE);
    const { step, deadline } = viewOf(code);
    await confirm(code, ALL.slice(1));
    clock = deadline! - 1;
    expect(await skip(code)).toBe('tooEarly');
    await confirm(code, [0]);
    expect(viewOf(code).step).toBe(step);
    expect(await errorOf(uid(1), { op: 'tick', code, step })).toBe('tooEarly');
    expect(await skip(code)).toBeNull();
  });

  it('also when dead, and without waiting for the dead', async () => {
    const code = await started(['villager', 'werewolf', 'seer', 'guard', 'villager', 'villager']);
    await patchRoom(code, (_, game) => void (game.players[0]!.alive = false));
    const choices: NightChoice[] = [{ kind: 'wolf', targets: [] }, { kind: 'seer' }, { kind: 'guard', target: null }, { kind: 'idle' }, { kind: 'idle' }];
    for (const [i, choice] of choices.entries()) expect(await choose(code, i + 1, choice)).toBeNull();
    clock = roomOf(code).advanceFrom!;
    expect(seatOf(code, 0).control).toEqual({ from: clock, sent: true });
    expect(await skip(code)).toBeNull();
    expect(viewOf(code).game!.phase).toBe('dawn');
  });
});

describe('the host ends a poll', () => {
  /** At the election of day 1, or at its lynch vote without a Mayor. */
  async function poll(kind: 'election' | 'vote'): Promise<string> {
    const code = await started(VILLAGE, { rules: { ...defaultRules(), mayor: kind === 'election' } });
    await sleep(code);
    expect(await next(code)).toBeNull();
    if (kind === 'vote') {
      expect(viewOf(code).game).toMatchObject({ phase: 'discussion', night: 1 });
      expect(await skip(code)).toBe('wrongPhase');
      expect(await next(code)).toBeNull();
    }
    expect(viewOf(code).game!.phase).toBe(kind);
    return code;
  }

  it.each(['election', 'vote'] as const)('%s: missing ballots are blank, sent ones count', async (kind) => {
    const code = await poll(kind);
    expect(await skip(code, 1)).toBe('notHost');
    const { stepStartedAt } = viewOf(code);
    expect(controlsOf(code)).toEqual([{ from: stepStartedAt, sent: false }, ...Array(5).fill(null)]);
    expect(await act(code, 1, { type: 'ballot', target: 3 })).toBeNull();
    expect(controlsOf(code)).toEqual([{ from: stepStartedAt, sent: true }, ...Array(5).fill(null)]);
    expect(await skip(code)).toBeNull();
    expect(viewOf(code)).toMatchObject({ blankCount: 5, game: { phase: 'result', result: { totals: [{ id: 3, votes: 1 }] } } });
    expect(await skip(code)).toBe('wrongPhase');
    expect(controlsOf(code)).toEqual(Array(6).fill(null));
  });

  it('without any ballot: nobody is lynched, an election is repeated and then drawn', async () => {
    const vote = await poll('vote');
    expect(await skip(vote)).toBeNull();
    expect(viewOf(vote).game!.result!.outcome).toEqual({ type: 'nobody', reason: 'blank' });

    const election = await poll('election');
    expect(await skip(election)).toBeNull();
    expect(viewOf(election).game!.result!.outcome).toEqual({ type: 'revote' });
    expect(await next(election)).toBeNull();
    expect(await skip(election)).toBeNull();
    expect(viewOf(election).game!.result!.outcome).toMatchObject({ type: 'mayor', random: true });
  });
});

describe('pause', () => {
  /** A game that stands in the wanted step, and a choice that seat 1 could send there. */
  async function at(phase: 'night' | 'lastWords' | 'vote' | 'discussion'): Promise<{ code: string; action: SeatAction }> {
    const code = await started(['werewolf', 'seer', 'guard', 'witch', 'villager', 'villager', 'villager'], { rules: defaultRules() });
    if (phase === 'night') return { code, action: { type: 'inspect', target: 0 } };
    if (phase === 'lastWords') await choose(code, 0, { kind: 'wolf', targets: [1] });
    await sleep(code);
    expect(await next(code)).toBeNull();
    if (phase === 'vote') expect(await next(code)).toBeNull();
    expect(viewOf(code).game!.phase).toBe(phase);
    return { code, action: phase === 'lastWords' ? { type: 'lastWords', shot: null, heir: null } : { type: 'ballot', target: 0 } };
  }
  const PHASES = ['night', 'lastWords', 'vote', 'discussion'] as const;

  it.each(PHASES)('%s: stops the clock and every choice, then goes on with the same time', async (phase) => {
    const { code, action } = await at(phase);
    const { step, deadline } = viewOf(code);
    clock += 7000;
    const left = deadline! - clock;
    expect(await pause(code, true, 1)).toBe('notHost');
    expect(viewOf(code)).toMatchObject({ pausedAt: null, pausedLeft: null });
    expect(await pause(code, true)).toBeNull();
    const pausedAt = clock;
    expect(viewOf(code)).toMatchObject({ step, deadline: null, pausedLeft: left, pausedAt });

    clock += 500_000;
    const stored = store.node(code)!.server;
    expect(await act(code, 1, action)).toBe('paused');
    expect(await skip(code)).toBe('paused');
    expect(await next(code)).toBe('paused');
    expect(await errorOf(uid(1), { op: 'tick', code, step })).toBe('tooEarly');
    expect(await pause(code, true)).toBeNull();
    expect(await errorOf(uid(0), { op: 'skip', code, step: step - 1 })).toBe('staleStep');
    expect(store.node(code)!.server).toBe(stored);

    expect(await pause(code, false)).toBeNull();
    expect(viewOf(code)).toMatchObject({ step, deadline: clock + left, pausedLeft: null, pausedAt: null });
    if (phase !== 'discussion') expect(await act(code, 1, action)).toBeNull();
  });

  it('holds the minimum of the night as well', async () => {
    const { code } = await at('night');
    const choices: NightChoice[] = [{ kind: 'wolf', targets: [] }, { kind: 'seer' }, { kind: 'guard', target: null }];
    for (let seat = 0; seat < 7; seat++) await choose(code, seat, choices[seat] ?? { kind: 'idle' });
    const from = roomOf(code).advanceFrom!;
    clock += 4000;
    await pause(code, true);
    clock += 60_000;
    await pause(code, false);
    expect(seatOf(code, 0).control).toEqual({ from: from + 60_000, sent: true });
    clock = from + 60_000 - 1;
    expect(await skip(code)).toBe('tooEarly');
    clock += 1;
    expect(await skip(code)).toBeNull();
  });

  it.each(PHASES)('%s: somebody else may resume when the host is gone for 60 s', async (phase) => {
    const { code } = await at(phase);
    await pause(code, true);
    const pausedAt = clock;
    // Offline since before the pause: the 60 s start with the pause.
    store.setPresence(code, 'p1', pausedAt - 10 * HOST_AWAY_MS);
    clock = pausedAt + 59_900;
    expect(await pause(code, false, 2)).toBe('notHost');
    store.setPresence(code, 'p1', pausedAt + 5000);
    clock = pausedAt + 64_900;
    expect(await pause(code, false, 2)).toBe('notHost');
    clock = pausedAt + 65_000;
    expect(await errorOf('outsider', { op: 'pause', code, step: viewOf(code).step, paused: false })).toBe('notFound');
    expect(await pause(code, false, 2)).toBeNull();
    expect(viewOf(code).pausedAt).toBeNull();
    // Two players tapped at the same time.
    expect(await pause(code, false, 3)).toBeNull();
    expect(await pause(code, true, 2)).toBe('notHost');
  });

  it('is only ended by the host while the host is online', async () => {
    const { code } = await at('vote');
    await pause(code, true);
    clock += 100 * HOST_AWAY_MS;
    expect(await pause(code, false, 1)).toBe('notHost');
    expect(await pause(code, false)).toBeNull();
  });

  it('does not exist in a step without a clock', async () => {
    const code = await started(VILLAGE);
    await sleep(code);
    expect(viewOf(code).game!.phase).toBe('dawn');
    expect(await pause(code, true)).toBe('wrongPhase');
  });
});

describe('a night that waits for everybody', () => {
  const quiet: NightChoice[] = [{ kind: 'wolf', targets: [4] }, { kind: 'seer' }, { kind: 'guard', target: null }];
  async function confirm(code: string, seats: number[]): Promise<void> {
    for (const seat of seats) expect(await choose(code, seat, quiet[seat] ?? { kind: 'idle' })).toBeNull();
  }
  const ALL = VILLAGE.map((_, seat) => seat);
  const waiting = () => started(VILLAGE, { nightWaitsForAll: true });
  const tick = (code: string, seat = 1) => errorOf(uid(seat), { op: 'tick', code, step: viewOf(code).step });
  const fromOf = (code: string) => roomOf(code).advanceFrom!;

  it('never ends while somebody is missing, and ends with the last confirmation', async () => {
    const code = await waiting();
    const { step } = viewOf(code);
    expect(viewOf(code)).toMatchObject({ deadline: null, pausedLeft: null });
    await confirm(code, ALL.slice(0, -1));
    clock += 60 * 60_000;
    for (const seat of ALL) expect(await tick(code, seat)).toBe('tooEarly');
    expect(await act(code, 1, { type: 'inspect', target: 0 })).toBeNull();
    expect(viewOf(code).step).toBe(step);
    await confirm(code, ALL.slice(-1));
    expect(viewOf(code)).toMatchObject({ step: step + 1, deadline: null, game: { nightRound: { kind: 'witch' } } });
    expect(seatOf(code, 3).view).toMatchObject({ task: { victims: [4] } });
  });

  it('never ends before the random minimum; then the first phone that reports it is enough', async () => {
    for (let game = 0; game < 10; game++) {
      const code = await waiting();
      const { step, stepStartedAt } = viewOf(code);
      const from = fromOf(code);
      expect(from - stepStartedAt).toBeGreaterThanOrEqual(NIGHT_MIN_MS);
      expect(from - stepStartedAt).toBeLessThan(NIGHT_MIN_MAX_MS);
      await confirm(code, ALL);
      clock = from - 1;
      expect(await tick(code)).toBe('tooEarly');
      // A changed choice does not end it either.
      await confirm(code, [0]);
      expect(viewOf(code).step).toBe(step);
      clock = from;
      expect(await tick(code, game % 6)).toBeNull();
      expect(viewOf(code).step).toBe(step + 1);
    }
  });

  it('tells nobody but the host that everybody has confirmed', async () => {
    const code = await waiting();
    const before = store.node(code)!.public;
    await confirm(code, ALL);
    expect(store.node(code)!.public).toBe(before);
    expect(controlsOf(code)).toEqual([{ from: fromOf(code), sent: true }, ...Array(5).fill(null)]);
    expectNoLeak(code);
  });

  it('does not wait for the dead, and announces the deaths after the last round', async () => {
    const code = await waiting();
    await patchRoom(code, (_, game) => void (game.players[5]!.alive = false));
    for (const kind of ['main', 'witch']) {
      expect(viewOf(code).game!.nightRound!.kind).toBe(kind);
      clock = fromOf(code);
      if (kind === 'main') await confirm(code, [0, 1, 2, 3, 4]);
      else for (const seat of [0, 1, 2, 3, 4]) await choose(code, seat, seat === 3 ? { kind: 'witch', heal: null, poison: null } : { kind: 'idle' });
    }
    expect(viewOf(code).game!.announcement).toEqual({ kind: 'dawn', deaths: [4] });
    expect(await next(code)).toBeNull();
    // Last words keep their clock.
    expect(viewOf(code)).toMatchObject({ deadline: clock + 30_000, game: { phase: 'lastWords' } });
  });

  it('stands still in a pause, and the minimum with it', async () => {
    const code = await waiting();
    const { stepStartedAt, step } = viewOf(code);
    const from = fromOf(code);
    await confirm(code, ALL.slice(1));
    clock += 4000;
    expect(await pause(code, true)).toBeNull();
    expect(viewOf(code)).toMatchObject({ deadline: null, pausedLeft: null, pausedAt: clock });
    clock += 100_000;
    expect(await choose(code, 0, { kind: 'wolf', targets: [] })).toBe('paused');
    expect(await skip(code)).toBe('paused');
    expect(await tick(code)).toBe('tooEarly');
    expect(await pause(code, false)).toBeNull();
    expect(viewOf(code)).toMatchObject({ step, deadline: null, pausedLeft: null, pausedAt: null, stepStartedAt: stepStartedAt + 100_000 });
    await confirm(code, [0]);
    clock = from + 100_000 - 1;
    expect(await tick(code)).toBe('tooEarly');
    clock += 1;
    expect(await tick(code)).toBeNull();
  });

  it('can be skipped by the host after the minimum, whoever is missing', async () => {
    const code = await waiting();
    const { step } = viewOf(code);
    await confirm(code, [0]);
    clock = fromOf(code) - 1;
    expect(await skip(code)).toBe('tooEarly');
    clock += 1;
    expect(await skip(code, 1)).toBe('notHost');
    expect(await skip(code)).toBeNull();
    expect(viewOf(code).step).toBe(step + 1);
    expect(seatOf(code, 3).view).toMatchObject({ task: { victims: [4] } });
  });

  it('can be skipped by anybody once the host is gone for 60 s, without the room option', async () => {
    const code = await waiting();
    const begin = clock;
    store.setPresence(code, 'p1', begin - 10 * HOST_AWAY_MS);
    clock = begin + HOST_AWAY_MS - 1;
    expect(await skip(code, 2)).toBe('notHost');
    clock += 1;
    expect(await skip(code, 2)).toBeNull();
    clock += HOST_AWAY_MS;
    expect(await skip(code, 2)).toBeNull();
    // Only the night: at dawn the room option decides.
    clock += HOST_AWAY_MS;
    expect(await skip(code, 2)).toBe('notHost');
    expect(await next(code, 2)).toBe('notHost');
  });

  it('is off by default: the clock runs, and only the host may skip', async () => {
    const code = await started(VILLAGE);
    expect(viewOf(code).deadline).toBe(clock + 30_000);
    await confirm(code, ALL);
    store.setPresence(code, 'p1', clock - 10 * HOST_AWAY_MS);
    await patchRoom(code, (room) => void (room.deadline! += 10 * HOST_AWAY_MS));
    clock += 2 * HOST_AWAY_MS;
    expect(await skip(code, 1)).toBe('notHost');
    expect(await tick(code)).toBe('tooEarly');
    expect(await skip(code)).toBeNull();
  });
});

describe('restart', () => {
  const restart = (code: string, seat = 0, step = viewOf(code).step) => errorOf(uid(seat), { op: 'restart', code, step });

  async function expectLobby(code: string, before: RoomView): Promise<void> {
    expect(viewOf(code)).toMatchObject({
      stage: 'lobby',
      game: null,
      step: before.step + 1,
      stepStartedAt: clock,
      deadline: null,
      pausedLeft: null,
      pausedAt: null,
      players: before.players,
      settings: before.settings,
    });
    before.players.forEach((_, seat) => {
      expect(seatOf(code, seat)).toMatchObject({ step: before.step + 1, role: null, loverId: null, sent: null, view: { kind: 'none' } });
    });
    expect(roomOf(code)).toMatchObject({ drafts: {}, advanceFrom: null });
  }

  it.each(['night', 'paused', 'dawn', 'vote'] as const)('drops the game (%s), keeps people and settings, and a new one can start', async (when) => {
    const patch = { wolfTie: 'none', rules: { ...defaultRules(), mayor: false }, nightWaitsForAll: when === 'paused' } as const;
    const code = await started(VILLAGE, patch);
    await choose(code, 0, { kind: 'wolf', targets: [] });
    clock += 1000;
    if (when === 'paused') expect(await pause(code, true)).toBeNull();
    if (when === 'dawn' || when === 'vote') await sleep(code);
    if (when === 'vote') for (let i = 0; i < 2; i++) expect(await next(code)).toBeNull();
    if (when === 'dawn' || when === 'vote') expect(viewOf(code).game!.phase).toBe(when);

    const before = viewOf(code);
    expect(await restart(code, 1)).toBe('notHost');
    expect(await restart(code, 0, before.step - 1)).toBe('staleStep');
    expect(await restart(code)).toBeNull();
    await expectLobby(code, before);
    expect(await restart(code)).toBe('wrongPhase');

    await ok('late', { op: 'join', code, name: 'Late' });
    await ok(uid(0), { op: 'start', code, settings: { ...before.settings, counts: null } });
    const after = viewOf(code);
    expect(after).toMatchObject({ stage: 'game', step: before.step + 2, game: { phase: 'night', night: 1 } });
    expect(after.players).toHaveLength(7);
    // A phone that still shows the old game cannot touch the new one.
    expect(await act(code, 0, { type: 'night', choice: { kind: 'idle' } }, before.step)).toBe('staleStep');
    expect(await restart(code, 0, before.step)).toBe('staleStep');
  });

  it('takes a finished game back to the lobby too, for the host only', async () => {
    const code = await started(VILLAGE);
    await patchRoom(code, (_, game) => void Object.assign(game, { phase: 'end', winner: 'village' }));
    const before = viewOf(code);
    expect(await restart(code, 1)).toBe('notHost');
    expect(await restart(code)).toBeNull();
    await expectLobby(code, before);
    expect(await errorOf('outsider', { op: 'restart', code, step: viewOf(code).step })).toBe('notFound');
  });
});

describe('data stored by an older version', () => {
  /** Removes everything that was added with the Mayor option and the pause. */
  async function age(code: string): Promise<void> {
    await patchRoom(code, (room, game) => {
      const old = room as Partial<Room>;
      delete old.pausedAt;
      delete old.advanceFrom;
      delete (room.settings.rules as { mayor?: boolean }).mayor;
      delete (room.settings as Partial<RoomSettings>).nightWaitsForAll;
      for (const player of room.players) delete (player as { bot?: boolean }).bot;
      if (game) delete (game.config.rules as { mayor?: boolean }).mayor;
    });
  }

  it('keeps the Mayor of a running game and lets the host continue the night', async () => {
    const code = await started(VILLAGE);
    await age(code);
    const { stepStartedAt, step } = viewOf(code);
    const choices: NightChoice[] = [{ kind: 'wolf', targets: [] }, { kind: 'seer' }, { kind: 'guard', target: null }];
    for (let seat = 0; seat < 6; seat++) expect(await choose(code, seat, choices[seat] ?? { kind: 'idle' })).toBeNull();
    expect(seatOf(code, 0).control).toEqual({ from: stepStartedAt + 15_000, sent: true });
    clock = stepStartedAt + 15_000;
    expect(await skip(code)).toBeNull();
    expect(viewOf(code)).toMatchObject({ step: step + 1, settings: { rules: { mayor: true } }, game: { rules: { mayor: true } } });
    await sleep(code);
    expect(await next(code)).toBeNull();
    expect(viewOf(code).game!.phase).toBe('election');
  });

  it('resumes a discussion that was paused before', async () => {
    const code = await started(VILLAGE, { rules: defaultRules() });
    await sleep(code);
    await next(code);
    await pause(code, true);
    const { pausedLeft } = viewOf(code);
    await age(code);
    clock += 5000;
    expect(await pause(code, false)).toBeNull();
    expect(viewOf(code)).toMatchObject({ deadline: clock + pausedLeft!, pausedLeft: null, pausedAt: null });
  });

  it('starts a waiting room without a Mayor', async () => {
    const code = await lobby(4);
    await age(code);
    await ok(uid(4), { op: 'join', code, name: 'P4' });
    expect(viewOf(code).settings).toEqual(settings());
    expect(viewOf(code).players.map((player) => player.bot)).toEqual(Array(5).fill(false));
  });

  it('completes the views that a phone reads', async () => {
    const code = await started(VILLAGE, { counts: null });
    const now = viewOf(code);
    const old = viewOf(code) as Partial<RoomView> & RoomView;
    delete (old as Partial<RoomView>).pausedAt;
    delete (old.game as { roles?: unknown }).roles;
    delete (old.game as { rules?: unknown }).rules;
    delete (old.settings.rules as { mayor?: boolean }).mayor;
    delete (old.settings as Partial<RoomSettings>).nightWaitsForAll;
    for (const player of old.players) delete (player as { bot?: boolean }).bot;
    expect(upgradeRoomView(old)).toEqual(now);
    expect(upgradeRoomView(now)).toEqual(now);
    expect(upgradeRoomView({ ...old, pausedLeft: 5 }).pausedAt).toBe(now.stepStartedAt);

    const seat = seatOf(code, 0);
    const { control: _control, ...oldSeat } = seat;
    expect(upgradeSeat(oldSeat as SeatState)).toEqual({ ...seat, control: null });
    expect(upgradeSeat(seat)).toEqual(seat);
    expect(upgradeSeat({ kicked: true })).toEqual({ kicked: true });
  });
});

describe('concurrent writes', () => {
  it('loses nothing when phones answer at the same moment', async () => {
    const code = await started(VILLAGE);
    store.forcedConflicts = 2;
    const replies = await Promise.all([
      choose(code, 0, { kind: 'wolf', targets: [4] }),
      choose(code, 1, { kind: 'seer' }),
      choose(code, 2, { kind: 'guard', target: 5 }),
      act(code, 1, { type: 'inspect', target: 0 }),
    ]);
    expect(replies).toEqual([null, null, null, null]);
    expect(Object.keys(roomOf(code).drafts)).toEqual(['0', '1', '2']);
    expect(roomOf(code).game!.nightData.inspected).toBe(0);
  });

  it('keeps both players who join together and gives up after too many conflicts', async () => {
    const code = await lobby(1);
    await Promise.all([ok('a', { op: 'join', code, name: 'A' }), ok('b', { op: 'join', code, name: 'B' })]);
    expect(viewOf(code).players).toHaveLength(3);
    store.forcedConflicts = 1000;
    expect(await errorOf('c', { op: 'join', code, name: 'C' })).toBe('busy');
  });
});

/** Checks the requests against the documented REST interface. A live database is a manual test. */
describe('database requests', () => {
  afterEach(() => void vi.unstubAllGlobals());

  function stub(...answers: Response[]) {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => answers.shift()!);
    vi.stubGlobal('fetch', fetch);
    return fetch;
  }
  const rest = firebaseStore('https://db.example/', async () => 'token');
  const room = createRoom('ABCD', 'u', 'An', 5);

  it('creates and replaces a room only when nobody wrote in between', async () => {
    const fetch = stub(
      new Response('null', { headers: { ETag: 'null_etag' } }),
      new Response('{}'),
      new Response('{}', { status: 412 }),
    );
    expect(await rest.load('ABCD')).toEqual({ room: null, etag: 'null_etag' });
    expect(await rest.save(room, 'null_etag')).toBe(true);
    expect(await rest.save(room, 'old')).toBe(false);
    const [load, save] = fetch.mock.calls;
    expect(load).toMatchObject(['https://db.example/rooms/ABCD.json', { headers: { 'X-Firebase-ETag': 'true' } }]);
    expect(save).toMatchObject([
      'https://db.example/rooms/ABCD.json',
      { method: 'PUT', headers: { 'if-match': 'null_etag', Authorization: 'Bearer token' } },
    ]);
    const node = JSON.parse(save![1].body as string) as { server: string; members: object };
    expect(node.members).toEqual({ u: 'p1' });
    expect(JSON.parse(node.server)).toEqual(room);
  });

  it('reads who is offline and fails loudly when access is refused', async () => {
    stub(new Response('{"p1":true,"p2":77}'), new Response('{"error":"Permission denied"}', { status: 401 }));
    const offlineSince = await rest.offlineSince('ABCD');
    expect(['p1', 'p2', 'p3'].map(offlineSince)).toEqual([null, 77, 0]);
    await expect(rest.load('ABCD')).rejects.toThrow('Database answered 401');
  });

  it('deletes only what is old', async () => {
    const fetch = stub(new Response('{"WXYZ":{}}'), new Response('null'), new Response('null'));
    await rest.purge(1000);
    expect(fetch.mock.calls.map(([url, init]) => [init.method ?? 'GET', url])).toEqual([
      ['GET', 'https://db.example/rooms.json?orderBy=%22createdAt%22&endAt=1000&limitToFirst=10'],
      ['DELETE', 'https://db.example/rooms/WXYZ.json'],
      ['DELETE', 'https://db.example/presence/WXYZ.json'],
    ]);
  });
});

const SECRET_KEYS = [
  'spareCards', 'thiefTook', 'thiefKept', 'lovers', 'guarded', 'wolvesChose', 'wolvesNone', 'inspected', 'healed',
  'poisoned', 'armourUsed', 'died', 'hunterShot', 'tannerSideWin', 'wolvesDouble', 'wolvesBlocked', 'cursedTurned',
  'apprenticeRose',
];

/** Engine state that no client may receive, not even about the own seat. */
const STATE_KEYS = ['biteLimit', 'pending', 'turned', 'changedNight', 'advanceFrom'];

/** Every string value and key in `value`, with the path that leads to it. */
function strings(value: unknown, path = ''): { path: string; text: string }[] {
  if (typeof value === 'string') return [{ path, text: value }];
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([key, inner]) => {
    const here = Array.isArray(value) ? `${path}[]` : `${path}.${key}`;
    return [...(Array.isArray(value) ? [] : [{ path: here, text: key }]), ...strings(inner, here)];
  });
}

/** Searches everything the clients can read for things they must not know. */
function expectNoLeak(code: string): void {
  const node = store.node(code)!;
  const { game } = roomOf(code);
  const view = viewOf(code);
  const isRole = ({ text }: { text: string }) => (ROLE_IDS as string[]).includes(text);
  const { settings: _settings, ...rest } = view;
  expect(node.public).not.toContain('uid');
  expect(node.public).not.toContain('"drafts"');
  const publicTexts = strings(rest);
  // The step name, the roles and the rules depend on the setup only, and a Fool may have shown the card.
  const allowed = ['.game.nightRound.kind', '.game.players[].shownRole', '.game.roles[]', '.game.rules.fool', '.game.rules.tanner'];
  expect(publicTexts.filter(isRole).filter(({ path }) => !allowed.includes(path))).toEqual([]);
  expect(publicTexts.filter(({ text }) => [...SECRET_KEYS, ...STATE_KEYS].includes(text))).toEqual([]);
  expect(view.game!.ending).toBeNull();
  view.game!.players.forEach(({ shownRole, alive }, id) => {
    const player = game!.players[id]!;
    if (shownRole !== null) expect(player.revealed).toBe(true);
    if (!alive) expect(player.alive).toBe(false);
  });

  game!.players.forEach((player, id) => {
    const text = node.secrets[uid(id)]!;
    expect(text).not.toContain('uid');
    const seat = JSON.parse(text) as SeatState;
    expect(seat).toMatchObject({ seat: id, role: player.role, loverId: player.loverId });
    expect(strings(seat).filter((entry) => STATE_KEYS.includes(entry.text))).toEqual([]);
    if (id !== 0) expect(seat.control).toBeNull();
    if (player.turned) expect(seat.role).toBe('cursed');
    const task: NightTask | null = seat.view.kind === 'night' ? seat.view.task : null;
    const { role: _role, ...others } = seat;
    const mayName = ['.view.card', '.view.task.kind', '.sent.choice.kind', ...(player.role === 'thief' ? ['.view.task.cards[]'] : [])];
    expect(strings(others).filter(isRole).filter(({ path }) => !mayName.includes(path))).toEqual([]);
    if (seat.view.kind === 'night' && seat.view.card !== null) expect(seat.view.card).toBe(player.role);
    if (task?.kind === 'wolf') expect(isWolfRole(player.role)).toBe(true);
    else if (task && task.kind !== 'idle') expect(player.role).toBe(task.kind);
    if (task && 'isNew' in task) expect(task.isNew).toBe(player.changedNight === game!.night);
    if (task?.kind === 'wolf') for (const mate of task.pack) expect(isWolfRole(game!.players[mate]!.role)).toBe(true);
    if (seat.packVotes) expect(isWolfRole(player.role)).toBe(true);
    if (seat.potions) expect(player.role).toBe('witch');
    // The secretly dead must not learn it before the announcement.
    if (game!.unannounced.includes(id)) expect(seat.view.kind).toBe('none');
  });
}

describe('full games with all 15 roles', { timeout: 30_000 }, () => {
  const DECK = counts({
    werewolf: 3, wolfCub: 1, seer: 1, apprentice: 1, guard: 1, witch: 1, hunter: 1, cupid: 1, elder: 1, fool: 1, thief: 1,
    tanner: 1, cursed: 1, diseased: 1, villager: 2,
  });
  const PLAYERS = 18;

  const pick = <T>(items: T[]): T => items[Math.floor(rng() * items.length)]!;
  const maybe = <T>(items: T[]): T | null => (items.length === 0 || rng() < 0.2 ? null : pick(items));

  function randomAction(seat: SeatState): SeatAction | null {
    const { view } = seat;
    if (rng() < 0.15) return null;
    switch (view.kind) {
      case 'none':
        return null;
      case 'ballot':
        return { type: 'ballot', target: maybe(view.options.filter((o) => !o.isLover).map((o) => o.id)) };
      case 'lastWords': {
        const heir = view.namesHeir && view.heirs.length > 0 ? pick(view.heirs) : null;
        const shot = view.canShoot ? maybe(view.targets.filter((id) => id !== heir)) : null;
        return { type: 'lastWords', shot, heir };
      }
      case 'night': {
        const { task } = view;
        const night = (choice: NightChoice): SeatAction => ({ type: 'night', choice });
        switch (task.kind) {
          case 'idle':
            return night({ kind: 'idle' });
          case 'thief':
            return night({ kind: 'thief', card: task.forced ? 0 : pick([0, 1, null] as const as (0 | 1 | null)[]) });
          case 'cupid': {
            const first = pick(task.targets);
            return night({ kind: 'cupid', pair: [first, pick(task.targets.filter((id) => id !== first))] });
          }
          case 'guard':
            return night({ kind: 'guard', target: maybe(task.targets) });
          case 'wolf': {
            const picks = Array.from({ length: task.limit }, () => maybe(task.targets)).filter((id) => id !== null);
            return night({ kind: 'wolf', targets: [...new Set(picks)] });
          }
          case 'seer':
            return task.inspected ? night({ kind: 'seer' }) : { type: 'inspect', target: pick(task.targets) };
          case 'witch': {
            const heal = task.healable.length > 0 && rng() < 0.5 ? pick(task.healable) : null;
            const poison = task.poisonLeft && !(heal !== null && !task.bothAllowed) && rng() < 0.4 ? pick(task.targets) : null;
            return night({ kind: 'witch', heal, poison });
          }
        }
      }
    }
  }

  it.each([1, 2, 3, 4, 5, 6, 7, 8])('reaches the end without leaking anything (seed %i)', async (seed) => {
    rng = seededRng(seed);
    const code = await lobby(PLAYERS);
    const rules = { ...defaultRules(), mayor: seed <= 4, tanner: seed % 2 ? 'side' : 'end', wolfWin: seed % 3 ? 'parity' : 'wipe' } as const;
    await ok(uid(0), {
      op: 'start',
      code,
      settings: settings({ counts: DECK, rules, wolfTie: seed % 2 ? 'none' : 'random' }),
    });

    for (let step = 0; viewOf(code).game!.phase !== 'end'; step++) {
      expect(step).toBeLessThan(300);
      const before = viewOf(code);
      for (let seat = 0; seat < PLAYERS && viewOf(code).step === before.step; seat++) {
        const { alive } = before.game!.players[seat]!;
        if (before.game!.phase === 'night' && !alive) continue;
        const action = randomAction(seatOf(code, seat));
        if (action) expect(await act(code, seat, action)).toBeNull();
        if (viewOf(code).game!.phase !== 'end') expectNoLeak(code);
      }
      if (viewOf(code).step !== before.step) continue;
      if (before.deadline === null) expect(await next(code)).toBeNull();
      else await expire(code, step % PLAYERS);
      if (viewOf(code).game!.phase !== 'end') expectNoLeak(code);
    }

    const { ending } = viewOf(code).game!;
    expect(ending!.players.map((p) => p.role)).toEqual(
      roomOf(code).game!.players.map((p) => (p.turned ? 'werewolf' : p.role)),
    );
    expect(viewOf(code).deadline).toBeNull();
    expect(await next(code)).toBe('wrongPhase');
    // The engine agrees that nothing can be done any more.
    expect(applyAction(roomOf(code).game!, { type: 'night', actorId: 0, choice: { kind: 'idle' } }, rng).ok).toBe(false);
  });
});
