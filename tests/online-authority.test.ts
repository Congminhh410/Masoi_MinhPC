import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleRequest } from '../server/handler';
import { parseRequest } from '../server/parse';
import { createRoom, upgradeRoom } from '../server/room';
import type { Room } from '../server/room';
import { firebaseStore } from '../server/store';
import { ROLE_IDS, applyAction, defaultRules, defaultTimers, isWolfRole } from '../src/engine';
import type { GameState, HouseRules, JudgeVote, NightChoice, NightTask, PlayerId, RoleCounts, RoleId } from '../src/engine';
import { AVATAR_COUNT, GRACE_MS, HOST_AWAY_MS, NIGHT_MIN_MAX_MS, NIGHT_MIN_MS, NIGHT_MIN_SPREAD_MS, outdatedPids } from '../src/online/protocol';
import type { RoomRequest, RoomSettings, RoomView, SeatAction, SeatState, SeatView } from '../src/online/protocol';
import { drawOrders, orderFor } from '../src/online/nameOrder';
import { upgradeRoomView, upgradeSeat } from '../src/online/upgrade';
import { AVATARS } from '../src/ui/Avatar';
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
    showNightLabels: true,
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
  const reply = await post(uid(0), { op: 'create', name: 'P0', avatarId: 0 });
  if (!reply.ok) throw new Error(reply.error);
  const code = reply.code!;
  store.setPresence(code, 'p1', true);
  for (let i = 1; i < players; i++) {
    await ok(uid(i), { op: 'join', code, name: `P${i}`, avatarId: i % AVATAR_COUNT });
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
/** What a wolf points at, without confirming it. */
const pick = (code: string, seat: number, targets: PlayerId[] | null) => act(code, seat, { type: 'wolfPick', targets });
/** The whole pack points at the same players, then confirms. */
async function agree(code: string, wolves: number[], targets: PlayerId[]): Promise<void> {
  for (const seat of wolves) expect(await pick(code, seat, targets)).toBeNull();
  for (const seat of wolves) expect(await choose(code, seat, { kind: 'wolf', targets })).toBeNull();
}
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
    expect(view.players.map(({ avatarId: _, ...player }) => player)).toEqual([
      { pid: 'p1', name: 'P0', bot: false, version: null },
      { pid: 'p2', name: 'P1', bot: false, version: null },
      { pid: 'p3', name: 'P2', bot: false, version: null },
    ]);
    expect(store.node(code)!.members).toEqual({ [uid(0)]: 'p1', [uid(1)]: 'p2', [uid(2)]: 'p3' });
    expect(view.settings).toEqual(settings({ nightWaitsForAll: true }));
  });

  it('keeps the chosen avatar, draws a missing one and shows both to everybody', async () => {
    const reply = await post(uid(0), { op: 'create', name: 'P0', avatarId: 7 });
    const { code } = reply as { code: string };
    await ok(uid(1), { op: 'join', code, name: 'P1', avatarId: 11 });
    await ok(uid(2), { op: 'join', code, name: 'P2' });
    await ok(uid(0), { op: 'bots', code, count: 1 });
    const avatars = () => viewOf(code).players.map((player) => player.avatarId);
    const [first, second, drawn, bot] = avatars();
    expect([first, second, bot]).toEqual([7, 11, 4]);
    expect(drawn).toBeGreaterThanOrEqual(0);
    expect(drawn).toBeLessThan(AVATAR_COUNT);
    expect(AVATARS).toHaveLength(AVATAR_COUNT);

    const before = avatars();
    await ok(uid(0), { op: 'start', code, settings: settings() });
    expect(avatars()).toEqual(before);
    await ok(uid(0), { op: 'restart', code, step: viewOf(code).step });
    expect(avatars()).toEqual(before);
  });

  it('gives players of an older room the avatar of their pid', async () => {
    const code = await lobby(2);
    const { avatarId: _, ...old } = viewOf(code).players[1]!;
    const view = { ...viewOf(code), players: [{ ...old, pid: 'p14' } as RoomView['players'][number]] };
    expect(upgradeRoomView(view).players[0]!.avatarId).toBe(2);
    const room = roomOf(code);
    for (const player of room.players) Reflect.deleteProperty(player, 'avatarId');
    expect(upgradeRoom(room).players.map((player) => player.avatarId)).toEqual([1, 2]);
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
      { op: 'create', name: 'An', avatarId: 0 },
      { op: 'join', code: 'ABCD', name: 'An', avatarId: 11 },
      { op: 'leave', code: 'ABCD' },
      { op: 'kick', code: 'ABCD', pid: 'p2' },
      { op: 'settings', code: 'ABCD', settings: settings() },
      { op: 'start', code: 'ABCD', settings: settings({ counts: counts({ werewolf: 1 }) }) },
      { op: 'start', code: 'ABCD', settings: settings(), version: '20270101-021500' },
      { op: 'hello', code: 'ABCD', version: '20270101-021500' },
      { op: 'hello', code: 'ABCD', version: 'dev' },
      { op: 'lookup', code: 'ABCD' },
      { op: 'claim', code: 'ABCD', pid: 'p2' },
      { op: 'unclaim', code: 'ABCD' },
      { op: 'answer', code: 'ABCD', claim: 1, approve: true },
      { op: 'answer', code: 'ABCD', claim: 7, approve: false },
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
      act_({ type: 'heir', target: 3 }),
      act_({ type: 'heir', target: null }),
      act_({ type: 'wolfPick', targets: null }),
      act_({ type: 'wolfPick', targets: [] }),
      act_({ type: 'wolfPick', targets: [1, 2] }),
      night({ kind: 'hunter', target: 3 }),
      night({ kind: 'hunter', target: null }),
      act_({ type: 'ballot', target: null }),
      act_({ type: 'judge', vote: 'live' }),
      act_({ type: 'judge', vote: 'die' }),
      act_({ type: 'judge', vote: 'skip' }),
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
      { op: 'create', name: 'An', avatarId: 12 },
      { op: 'create', name: 'An', avatarId: undefined },
      { op: 'join', code: 'ABCD', name: 'An', avatarId: -1 },
      { op: 'join', code: 'ABCD', name: 'An', avatarId: '1' },
      { op: 'create', name: 'An', uid: 'x' },
      { op: 'leave', code: 'AB/D' },
      { op: 'leave', code: 'ABCDE' },
      { op: 'leave', code: ['ABCD'] },
      { op: 'start', code: 'ABCD', settings: all, version: undefined },
      { op: 'start', code: 'ABCD', settings: all, version: 'latest' },
      { op: 'hello', code: 'ABCD' },
      { op: 'hello', code: 'ABCD', version: '' },
      { op: 'hello', code: 'ABCD', version: '20270101-0215' },
      { op: 'hello', code: 'ABCD', version: '20270101-021500x' },
      { op: 'hello', code: 'ABCD', version: '20270101-021500\n' },
      { op: 'hello', code: 'ABCD', version: 20270101 },
      { op: 'lookup', code: 'ABCD', pid: 'p2' },
      { op: 'claim', code: 'ABCD' },
      { op: 'claim', code: 'ABCD', pid: 2 },
      { op: 'claim', code: 'ABCD', pid: 'p2', name: 'An' },
      { op: 'answer', code: 'ABCD', claim: 1 },
      { op: 'answer', code: 'ABCD', claim: 0, approve: true },
      { op: 'answer', code: 'ABCD', claim: '1', approve: true },
      { op: 'answer', code: 'ABCD', claim: 1, approve: 'yes' },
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
      withSettings({ showNightLabels: 'yes' }),
      withSettings({ showNightLabels: null }),
      act_({ type: 'continue', from: 'dawn' }),
      act_({ type: 'decide', target: 1 }),
      act_({ type: 'reopen' }),
      act_({ type: 'sentence', hang: true }),
      act_({ type: 'judge' }),
      act_({ type: 'judge', vote: 'hang' }),
      act_({ type: 'judge', vote: null }),
      act_({ type: 'judge', vote: 'die', actorId: 2 }),
      act_({ type: 'ballot', target: 1, actorId: 2 }),
      act_({ type: 'ballot' }),
      act_({ type: 'ballot', target: -1 }),
      act_({ type: 'ballot', target: '1' }),
      act_({ type: 'inspect', target: null }),
      act_({ type: 'lastWords', shot: null, heir: null }),
      act_({ type: 'heir' }),
      act_({ type: 'heir', target: -1 }),
      act_({ type: 'wolfPick' }),
      act_({ type: 'wolfPick', targets: 1 }),
      act_({ type: 'wolfPick', targets: [1, 2, 3] }),
      act_({ type: 'wolfPick', targets: [null] }),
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

  it('accepts rules without the options for the Hunter, the Mayor and last words', () => {
    const { hunterLynch: _lynch, nightLastWords: _words, mayorSuccessor: _heir, ...old } = defaultRules();
    const body = (rules: object) => ({ op: 'settings', code: 'ABCD', settings: { ...settings(), rules } });
    expect(parseRequest(body(old))).toEqual(body(defaultRules()));
    const on = { ...defaultRules(), hunterLynch: true, nightLastWords: true, mayorSuccessor: true };
    expect(parseRequest(body(on))).toEqual(body(on));
    for (const key of ['hunterLynch', 'nightLastWords', 'mayorSuccessor']) {
      expect(parseRequest(body({ ...old, [key]: 'yes' }))).toBeNull();
    }
  });

  it('accepts settings without the waiting night from an app that does not know the option yet', () => {
    const { nightWaitsForAll: _waits, ...old } = settings();
    const body = (all: object) => ({ op: 'settings', code: 'ABCD', settings: all });
    expect(parseRequest(body(old))).toEqual(body(settings()));
    const { keepAwake: _awake, ...missing } = old;
    expect(parseRequest(body(missing))).toBeNull();
  });

  it('accepts settings without the night labels from an app that does not know the option yet: they are on', () => {
    const { showNightLabels: _labels, ...old } = settings();
    const body = (all: object) => ({ op: 'settings', code: 'ABCD', settings: all });
    expect(parseRequest(body(old))).toEqual(body(settings({ showNightLabels: true })));
    const off = body(settings({ showNightLabels: false }));
    expect(parseRequest(off)).toEqual(off);
  });

  it('refuses a choice that carries a label or a colour', () => {
    const body = (choice: object) => ({ op: 'act', code: 'ABCD', step: 1, action: { type: 'night', choice } });
    for (const choice of [{ kind: 'idle' }, { kind: 'guard', target: 1 }, { kind: 'wolf', targets: [1] }]) {
      expect(parseRequest(body(choice))).toEqual(body(choice));
      for (const extra of [{ label: 'đã chọn' }, { color: 'red' }, { picks: [1] }]) expect(parseRequest(body({ ...choice, ...extra }))).toBeNull();
    }
  });

  it('reports a malformed body without touching the room', async () => {
    const code = await lobby(4);
    const { writes } = store;
    expect(await errorOf(uid(0), { op: 'start', code })).toBe('badRequest');
    expect(store.writes).toBe(writes);
  });
});

describe('who may do what, and when', () => {
  it('stores nothing about the labels besides the setting of the room', async () => {
    const code = await started(VILLAGE, { showNightLabels: true });
    for (const { id } of viewOf(code).game!.players) {
      const { view } = seatOf(code, id);
      const { task } = view as Extract<SeatState['view'], { kind: 'night' }>;
      if (task.kind === 'wolf') await act(code, id, { type: 'wolfPick', targets: [1] });
      const choices: Record<string, NightChoice> = { wolf: { kind: 'wolf', targets: [1] }, seer: { kind: 'seer' }, guard: { kind: 'guard', target: 1 } };
      expect(await choose(code, id, choices[task.kind] ?? { kind: 'idle' })).toBeNull();
      expectNoLeak(code);
    }
    const { server, public: shared, secrets } = store.node(code)!;
    const keys = new Set<string>();
    for (const node of [server, shared, ...Object.values(secrets)]) JSON.parse(node, (key, value: unknown) => (keys.add(key), value));
    expect([...keys].filter((key) => /label|colou?r|mark/i.test(key))).toEqual(['showNightLabels']);
  });

  it('rejects outsiders, wrong roles, wrong phases and old steps', async () => {
    const code = await started(VILLAGE);
    const { step } = viewOf(code);
    expect(await errorOf('outsider', { op: 'tick', code, step })).toBe('notFound');
    expect(await choose(code, 4, { kind: 'wolf', targets: [1] })).toBe('wrongAction');
    expect(await act(code, 4, { type: 'inspect', target: 0 })).toBe('wrongAction');
    expect(await choose(code, 0, { kind: 'wolf', targets: [0] })).toBe('badTarget');
    expect(await act(code, 0, { type: 'ballot', target: 1 })).toBe('wrongPhase');
    expect(await act(code, 0, { type: 'heir', target: 1 })).toBe('wrongPhase');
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
  it('settles a tie of the picks by the room rule', async () => {
    const roles: RoleId[] = ['werewolf', 'werewolf', 'seer', 'villager', 'villager', 'villager', 'villager'];
    for (const wolfTie of ['random', 'none'] as const) {
      const victims = new Set<PlayerId | null>();
      for (let game = 0; game < 12; game++) {
        const code = await started(roles, { wolfTie });
        expect(await pick(code, 0, [3])).toBeNull();
        expect(await pick(code, 1, [4])).toBeNull();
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
    expect(await pick(code, 1, [3])).toBeNull();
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
      expect(await pick(code, 0, [6, 7])).toBe('badTarget');
      await setLimit(code, 2);
      expect(await pick(code, 0, [6, 7])).toBeNull();
      expect(await pick(code, 1, [6, 8])).toBeNull();
      expect(await pick(code, 2, [6])).toBeNull();
      expect(seatOf(code, 2).packVotes).toEqual([
        { by: 0, targets: [6, 7], confirmed: false },
        { by: 1, targets: [6, 8], confirmed: false },
        { by: 2, targets: [6], confirmed: false },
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
    await agree(code, WOLVES, [6, 7]);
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
      if (target !== null) await agree(code, WOLVES, [target]);
      await sleep(code);
      return code;
    }
    const quiet = await dawnAfter(null);
    const code = await dawnAfter(4);
    expect(roomOf(code).game!.players[4]!.turned).toBe(true);
    expect(viewOf(code).game).toEqual(viewOf(quiet).game);
    PACK.forEach((role, seat) => {
      // Drawn at the start, so different in every game whatever happens later.
      const { order } = seatOf(code, seat);
      expect(seatOf(code, seat)).toEqual({ ...seatOf(quiet, seat), order });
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
    for (const action of [{ type: 'decide', target: 3 }, { type: 'reopen' }, { type: 'sentence', hang: true }]) {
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
  const RULES = { ...WITH_MAYOR, nightLastWords: true };
  const HUNT: RoleId[] = ['werewolf', 'hunter', 'villager', 'villager', 'villager', 'villager', 'villager'];
  /** The Hunter 1 is bitten in night 1 and takes 4 along. The dawn is over. */
  async function speaking(rules = RULES): Promise<string> {
    const code = await started(HUNT, { rules });
    expect(await choose(code, 0, { kind: 'wolf', targets: [1] })).toBeNull();
    expect(await choose(code, 1, { kind: 'hunter', target: 4 })).toBeNull();
    await sleep(code);
    expect(viewOf(code).game!.announcement).toEqual({ deaths: [1, 4], mayorLost: false });
    expectNoLeak(code);
    expect(await next(code)).toBeNull();
    return code;
  }

  it('do not exist unless the room wants them', async () => {
    expect(viewOf(await speaking(WITH_MAYOR)).game!.phase).toBe('election');
  });

  it('are a public step with a clock for each of the dead, with nothing to send', async () => {
    const code = await speaking();
    for (const [speaker, left] of [[1, 2], [4, 1]] as const) {
      expect(viewOf(code)).toMatchObject({ speakersLeft: left, deadline: clock + 30_000, game: { phase: 'lastWords', waitingFor: [speaker] } });
      HUNT.forEach((_, seat) => expect(seatOf(code, seat)).toMatchObject({ view: { kind: 'none' }, sent: null }));
      expect(await act(code, speaker, { type: 'heir', target: null })).toBe('wrongPhase');
      expect(await next(code)).toBe('wrongPhase');
      await expire(code);
    }
    expect(viewOf(code)).toMatchObject({ speakersLeft: 0, game: { phase: 'election' } });
  });

  it('can be skipped by the host only, one speaker at a time', async () => {
    const code = await speaking();
    const { step, stepStartedAt } = viewOf(code);
    expect(controlsOf(code)).toEqual([{ from: stepStartedAt, sent: false }, ...Array(6).fill(null)]);
    expect(await skip(code, 1)).toBe('notHost');
    expect(await skip(code)).toBeNull();
    expect(await errorOf(uid(0), { op: 'skip', code, step })).toBe('staleStep');
    expect(viewOf(code).game).toMatchObject({ phase: 'lastWords', waitingFor: [4] });
    expect(await skip(code)).toBeNull();
    expect(viewOf(code).game!.phase).toBe('election');
  });
});

describe('the successor of the Mayor', () => {
  /** The Mayor 3 is bitten in night 2. */
  async function naming(patch: Partial<RoomSettings['rules']> = {}): Promise<string> {
    const code = await started([...VILLAGE, 'villager'], { rules: { ...WITH_MAYOR, mayorSuccessor: true, ...patch } });
    await patchRoom(code, (_, game) => void Object.assign(game, { mayorId: 3, night: 2, rounds: ['main'] }));
    expect(await choose(code, 0, { kind: 'wolf', targets: [3] })).toBeNull();
    await expire(code);
    expect(viewOf(code).game!.announcement).toEqual({ deaths: [3], mayorLost: true });
    expect(viewOf(code).game!.players.some((player) => player.isMayor)).toBe(false);
    expect(await next(code)).toBeNull();
    return code;
  }

  it('is not asked for when the rule is off', async () => {
    expect(viewOf(await naming({ mayorSuccessor: false })).game!.phase).toBe('discussion');
  });

  it('is chosen on the screen of the former Mayor only, then told to everybody', async () => {
    const code = await naming();
    expect(viewOf(code)).toMatchObject({ deadline: clock + 30_000, game: { phase: 'successor', waitingFor: [3] } });
    for (let seat = 0; seat < 7; seat++) {
      const view = seat === 3 ? { kind: 'successor', heirs: [0, 1, 2, 4, 5, 6] } : { kind: 'none' };
      expect(seatOf(code, seat).view).toEqual(view);
    }
    expectNoLeak(code);
    expect(await act(code, 4, { type: 'heir', target: 4 })).toBe('wrongActor');
    expect(await act(code, 3, { type: 'heir', target: 3 })).toBe('badTarget');
    expect(await act(code, 3, { type: 'heir', target: 5 })).toBeNull();
    expect(viewOf(code)).toMatchObject({
      deadline: null,
      game: { phase: 'result', mayorDouble: false, result: { kind: 'succession', outcome: { type: 'heir', id: 5, random: false } } },
    });
    expect(viewOf(code).game!.players[5]!.isMayor).toBe(true);
    expect(await next(code)).toBeNull();
    expect(viewOf(code).game!.phase).toBe('discussion');
    expect(await next(code)).toBeNull();
    expect(seatOf(code, 5).view).toMatchObject({ kind: 'ballot', weight: 1 });
  });

  it.each(['time', 'host'] as const)('is drawn among the living when it is ended by the %s', async (by) => {
    const drawn = new Set<number>();
    for (let game = 0; game < 25; game++) {
      const code = await naming();
      if (by === 'time') await expire(code);
      else {
        expect(await skip(code, 3)).toBe('notHost');
        expect(await skip(code)).toBeNull();
      }
      const { outcome } = viewOf(code).game!.result!;
      if (outcome.type !== 'heir') throw new Error(outcome.type);
      expect(outcome.random).toBe(true);
      drawn.add(outcome.id);
    }
    expect(drawn.size).toBeGreaterThan(2);
    expect(drawn).not.toContain(3);
  });
});

describe('a pack that must agree', () => {
  const PACK: RoleId[] = ['werewolf', 'werewolf', 'seer', 'wolfCub', 'villager', 'villager', 'villager', 'villager', 'villager'];
  const WOLVES = [0, 1, 3];
  const confirm = (code: string, seat: number, targets: PlayerId[]) => choose(code, seat, { kind: 'wolf', targets });
  const votes = (code: string, seat = 0) => seatOf(code, seat).packVotes!.map(({ by, targets, confirmed }) => [by, targets, confirmed]);

  it('sees every pick at once, and nobody else sees any', async () => {
    const code = await started(PACK);
    const others = () => PACK.flatMap((_, seat) => (WOLVES.includes(seat) ? [] : [store.node(code)!.secrets[uid(seat)]]));
    const before = [store.node(code)!.public, ...others()];
    expect(votes(code)).toEqual([]);
    expect(await pick(code, 0, [4])).toBeNull();
    expect(await pick(code, 3, [])).toBeNull();
    for (const seat of WOLVES) expect(votes(code, seat)).toEqual([[0, [4], false], [3, [], false]]);
    expect(seatOf(code, 0).sent).toBeNull();
    expect(await pick(code, 0, null)).toBeNull();
    expect(votes(code)).toEqual([[3, [], false]]);
    expect([store.node(code)!.public, ...others()]).toEqual(before);
    expectNoLeak(code);
  });

  it('refuses picks that are not legal, not in time or not by a wolf', async () => {
    const code = await started(PACK);
    expect(await pick(code, 0, [1])).toBe('badTarget');
    expect(await pick(code, 0, [4, 5])).toBe('badTarget');
    expect(await pick(code, 2, [4])).toBe('wrongAction');
    expect(await pick(code, 4, null)).toBe('wrongAction');
    await patchRoom(code, (_, game) => void (game.players[1]!.alive = false));
    expect(await pick(code, 1, [4])).toBe('wrongActor');
    await expire(code);
    expect(await pick(code, 0, [4])).toBe('staleStep');
    await next(code);
    expect(await pick(code, 0, [4])).toBe('wrongPhase');
  });

  /** Everybody outside the pack confirms, and the minimum of the step is over. */
  async function onlyThePackIsMissing(code: string): Promise<void> {
    expect(await choose(code, 2, { kind: 'seer' })).toBeNull();
    for (const seat of [4, 5, 6, 7, 8]) expect(await choose(code, seat, { kind: 'idle' })).toBeNull();
    clock = roomOf(code).advanceFrom!;
  }
  const tick = (code: string) => errorOf(uid(1), { op: 'tick', code, step: viewOf(code).step });

  it('takes every confirmation like that of any other role, but the night waits until all are the same', async () => {
    const code = await started(PACK, { nightWaitsForAll: true });
    await onlyThePackIsMissing(code);
    // Nobody else has picked yet, then the picks differ: no refusal tells the neighbours who is a wolf.
    expect(await confirm(code, 0, [4])).toBeNull();
    expect(await confirm(code, 1, [5])).toBeNull();
    expect(await confirm(code, 3, [])).toBeNull();
    expect(votes(code, 1)).toEqual([[0, [4], true], [1, [5], true], [3, [], true]]);
    expect(seatOf(code, 0)).toMatchObject({ sent: { choice: { targets: [4] } }, control: { sent: false } });
    expect(await tick(code)).toBe('tooEarly');
    for (const seat of WOLVES) expect(await confirm(code, seat, [6])).toBeNull();
    // The last two changed a pick, so the first wolf has to confirm again.
    expect(await tick(code)).toBe('tooEarly');
    expect(votes(code)).toEqual([[0, [6], false], [1, [6], false], [3, [6], true]]);
    for (const seat of [0, 1]) expect(await confirm(code, seat, [6])).toBeNull();
    expect(viewOf(code).game!.announcement!.deaths).toEqual([6]);
  });

  it('settles on nobody too, and never waits for a dead wolf', async () => {
    const code = await started(PACK, { nightWaitsForAll: true });
    await patchRoom(code, (_, game) => void (game.players[3]!.alive = false));
    await onlyThePackIsMissing(code);
    for (const seat of [0, 1]) expect(await confirm(code, seat, [])).toBeNull();
    expect(viewOf(code).game!.announcement!.deaths).toEqual([]);
  });

  it('keeps the confirmation of a mate when another wolf picks for the first time', async () => {
    const code = await started(PACK);
    expect(await confirm(code, 0, [4])).toBeNull();
    expect(await pick(code, 1, [5])).toBeNull();
    expect(await confirm(code, 3, [4])).toBeNull();
    expect(votes(code)).toEqual([[0, [4], true], [1, [5], false], [3, [4], true]]);
    expect(await pick(code, 1, [4])).toBeNull();
    expect(votes(code).map(([, , confirmed]) => confirmed)).toEqual([false, false, false]);
  });

  it('compares two bites without their order', async () => {
    const code = await started(PACK, { nightWaitsForAll: true });
    await patchRoom(code, (_, game) => void (game.biteLimit = 2));
    await onlyThePackIsMissing(code);
    expect(await confirm(code, 0, [4, 5])).toBeNull();
    expect(await confirm(code, 1, [5, 4])).toBeNull();
    expect(await tick(code)).toBe('tooEarly');
    expect(await confirm(code, 3, [5, 4])).toBeNull();
    expect(viewOf(code).game!.announcement!.deaths).toEqual([4, 5]);
  });

  it('loses every confirmation with a changed pick, but not with the same one', async () => {
    const code = await started(PACK, { nightWaitsForAll: true });
    await agree(code, WOLVES, [4]);
    expect(Object.keys(roomOf(code).drafts)).toEqual(['0', '1', '3']);
    expect(await choose(code, 2, { kind: 'seer' })).toBeNull();
    expect(await pick(code, 1, [4])).toBeNull();
    expect(votes(code).every(([, , confirmed]) => confirmed)).toBe(true);
    expect(await pick(code, 1, [5])).toBeNull();
    expect(Object.keys(roomOf(code).drafts)).toEqual(['2']);
    for (const seat of WOLVES) expect(seatOf(code, seat).sent).toBeNull();
    clock = roomOf(code).advanceFrom!;
    for (const seat of [4, 5, 6, 7, 8]) expect(await choose(code, seat, { kind: 'idle' })).toBeNull();
    // Everybody else is done: the night waits for the pack.
    expect(await errorOf(uid(1), { op: 'tick', code, step: viewOf(code).step })).toBe('tooEarly');
    await agree(code, WOLVES, [5]);
    expect(viewOf(code).game!.announcement!.deaths).toEqual([5]);
  });

  it('keeps every confirmation when a wolf lets go of the name, until it moves to another one', async () => {
    const code = await started(PACK, { nightWaitsForAll: true });
    await onlyThePackIsMissing(code);
    clock -= 1;
    for (const seat of WOLVES) expect(await confirm(code, seat, [4])).toBeNull();
    const all = [[0, [4], true], [1, [4], true], [3, [4], true]];
    // A confirmed wolf: its choice counts until there is another one, like that of any other role.
    expect(await pick(code, 1, null)).toBeNull();
    expect(votes(code)).toEqual(all);
    expect(await pick(code, 1, [4])).toBeNull();
    expect(votes(code)).toEqual(all);
    expect(await pick(code, 1, null)).toBeNull();
    expect(await pick(code, 1, [5])).toBeNull();
    expect(votes(code)).toEqual([[0, [4], false], [1, [5], false], [3, [4], false]]);

    // A wolf that has not confirmed: the mates keep theirs, but the night waits for this one.
    for (const seat of [0, 3]) expect(await confirm(code, seat, [4])).toBeNull();
    expect(await pick(code, 1, null)).toBeNull();
    clock += 1;
    expect(votes(code)).toEqual([[0, [4], true], [3, [4], true]]);
    expect(await tick(code)).toBe('tooEarly');
    // From 5 to 4 is another name, also with a pause in between.
    expect(await pick(code, 1, [4])).toBeNull();
    expect(votes(code).map(([, , confirmed]) => confirmed)).toEqual([false, false, false]);
    for (const seat of WOLVES) expect(await confirm(code, seat, [4])).toBeNull();
    expect(viewOf(code).game!.announcement!.deaths).toEqual([4]);
  });

  it('drops every confirmation when a wolf that let go confirms something else', async () => {
    const code = await started(PACK);
    for (const seat of WOLVES) expect(await confirm(code, seat, [4])).toBeNull();
    expect(await pick(code, 1, null)).toBeNull();
    expect(await confirm(code, 1, [])).toBeNull();
    expect(votes(code)).toEqual([[0, [4], false], [1, [], true], [3, [4], false]]);
  });

  it('keeps the first person confirmed when a bot follows the first pick of a second one', async () => {
    const code = await started(PACK, { nightWaitsForAll: true });
    await patchRoom(code, (room) => void (room.players[3]!.bot = true));
    await onlyThePackIsMissing(code);
    expect(await confirm(code, 0, [4])).toBeNull();
    expect(votes(code)).toEqual([[0, [4], true], [3, [4], true]]);
    expect(await pick(code, 1, [5])).toBeNull();
    expect(votes(code)).toEqual([[0, [4], true], [1, [5], false], [3, [5], false]]);
    // 4 against 5 and 5: the stored choices differ, so nothing is settled.
    expect(await confirm(code, 1, [5])).toBeNull();
    expect(votes(code)).toEqual([[0, [4], true], [1, [5], true], [3, [5], true]]);
    expect(await tick(code)).toBe('tooEarly');
    expect(await confirm(code, 0, [5])).toBeNull();
    expect(await confirm(code, 1, [5])).toBeNull();
    expect(viewOf(code).game!.announcement!.deaths).toEqual([5]);
  });

  it('needs no agreement in a blocked night', async () => {
    const code = await started(PACK);
    await patchRoom(code, (_, game) => void (game.biteLimit = 0));
    expect(await confirm(code, 0, [])).toBeNull();
    expect(await pick(code, 1, [])).toBeNull();
    expect(Object.keys(roomOf(code).drafts)).toEqual(['0']);
  });

  it('counts picks that were never confirmed when the host skips', async () => {
    const code = await started(PACK, { nightWaitsForAll: true, wolfTie: 'none' });
    await pick(code, 0, [4]);
    await pick(code, 1, [4]);
    await pick(code, 3, [5]);
    clock = roomOf(code).advanceFrom!;
    expect(await skip(code)).toBeNull();
    expect(viewOf(code).game!.announcement!.deaths).toEqual([4]);
  });
});

describe('the bites when the pack is not settled', () => {
  const PACK: RoleId[] = ['werewolf', 'werewolf', 'seer', 'wolfCub', 'villager', 'villager', 'villager', 'villager', 'villager'];
  const WOLVES = [0, 1, 3];
  const wolf = (targets: PlayerId[]): NightChoice => ({ kind: 'wolf', targets });

  /** Ends the main step; the deaths follow at dawn. */
  async function ended(code: string, by: 'skip' | 'time'): Promise<PlayerId[]> {
    if (by === 'time') await expire(code);
    else {
      clock = roomOf(code).advanceFrom!;
      expect(await skip(code)).toBeNull();
    }
    expect(viewOf(code).game!.phase).toBe('dawn');
    return viewOf(code).game!.announcement!.deaths;
  }
  const night = (by: 'skip' | 'time', rules: Partial<HouseRules>, wolfTie: 'random' | 'none' = 'none') =>
    started(PACK, { nightWaitsForAll: by === 'skip', wolfTie, rules: { ...defaultRules(), ...rules } });

  describe.each(['skip', 'time'] as const)('by the %s', (by) => {
    it.each([false, true])('are the name that most wolves point at, must bite: %s', async (wolfMustBite) => {
      const code = await night(by, { wolfMustBite });
      await pick(code, 0, [4]);
      await pick(code, 1, [5]);
      expect(await choose(code, 3, wolf([4]))).toBeNull();
      expect(await ended(code, by)).toEqual([4]);
    });

    it('are nobody of a tie, or a random one of it, as the host set it', async () => {
      const tied = async (wolfMustBite: boolean, wolfTie: 'random' | 'none') => {
        const code = await night(by, { wolfMustBite }, wolfTie);
        await pick(code, 0, [4]);
        expect(await choose(code, 1, wolf([5]))).toBeNull();
        return ended(code, by);
      };
      expect(await tied(false, 'none')).toEqual([]);
      const drawn = new Set<number>();
      for (let game = 0; game < 12; game++) {
        for (const [must, tie] of [[false, 'random'], [true, 'none']] as const) {
          const deaths = await tied(must, tie);
          expect(deaths).toHaveLength(1);
          drawn.add(deaths[0]!);
        }
      }
      expect([...drawn].sort()).toEqual([4, 5]);
    });

    it('are nobody without a pick, or a random player who is no wolf', async () => {
      expect(await ended(await night(by, {}), by)).toEqual([]);
      const drawn = new Set<number>();
      for (let game = 0; game < 30; game++) {
        const code = await night(by, { wolfMustBite: true, wolfBiteWolf: true });
        if (game % 2) for (const seat of WOLVES) expect(await choose(code, seat, wolf([]))).toBeNull();
        const deaths = await ended(code, by);
        expect(deaths).toHaveLength(1);
        drawn.add(deaths[0]!);
      }
      expect(drawn.size).toBeGreaterThan(3);
      for (const seat of WOLVES) expect(drawn).not.toContain(seat);
    });

    it('are nobody in a night that the Diseased blocks', async () => {
      const code = await night(by, { wolfMustBite: true });
      await patchRoom(code, (_, game) => void (game.biteLimit = 0));
      expect(await ended(code, by)).toEqual([]);
    });

    it('leave out a wolf whom one living wolf did not confirm, and take the next name', async () => {
      const code = await night(by, { wolfBiteWolf: true });
      for (const seat of [0, 1]) expect(await choose(code, seat, wolf([3]))).toBeNull();
      await pick(code, 3, [4]);
      expect(await ended(code, by)).toEqual([4]);
      // Picked by all, but the bitten wolf itself did not confirm.
      const open = await night(by, { wolfBiteWolf: true });
      for (const seat of WOLVES) await pick(open, seat, [3]);
      for (const seat of [0, 1]) expect(await choose(open, seat, wolf([3]))).toBeNull();
      expect(await ended(open, by)).toEqual([]);
    });
  });

  it('do not let a pack that must bite settle on nobody', async () => {
    const code = await night('skip', { wolfMustBite: true });
    expect(await choose(code, 2, { kind: 'seer' })).toBeNull();
    for (const seat of [4, 5, 6, 7, 8]) expect(await choose(code, seat, { kind: 'idle' })).toBeNull();
    for (const seat of WOLVES) expect(await choose(code, seat, wolf([]))).toBeNull();
    clock = roomOf(code).advanceFrom!;
    expect(await errorOf(uid(1), { op: 'tick', code, step: viewOf(code).step })).toBe('tooEarly');
  });

  it('are a wolf once every living wolf has confirmed it, the bitten one included', async () => {
    const code = await night('time', { wolfBiteWolf: true });
    await agree(code, WOLVES, [3]);
    expect(await ended(code, 'time')).toEqual([3]);
    // The Wolf Cub counts like in any other death: two bites next night.
    expect(roomOf(code).game!.pending).toMatchObject({ double: true });
  });

  it('follow the default rules when an older app does not send the new ones', async () => {
    const code = await lobby(4);
    const { wolfBiteWolf: _a, wolfMustBite: _b, diseasedCub: _c, ...rules } = defaultRules();
    expect(await errorOf(uid(0), { op: 'start', code, settings: { ...settings(), rules } })).toBeNull();
    expect(viewOf(code).game!.rules).toEqual(defaultRules());
    const wrong = { ...settings(), rules: { ...defaultRules(), diseasedCub: false } };
    expect(await errorOf(uid(0), { op: 'start', code, settings: wrong })).toBe('badRequest');
  });

  it('may be a wolf only with the rule', async () => {
    const code = await night('time', {});
    for (const target of WOLVES) {
      expect(await pick(code, 0, [target])).toBe('badTarget');
      expect(await choose(code, 0, wolf([target]))).toBe('badTarget');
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
    const totals = [{ id: 3, votes: 1 }];
    const game = kind === 'election' ? { phase: 'result', result: { totals } } : { phase: 'gallows', trial: { id: 3, totals } };
    expect(viewOf(code)).toMatchObject({ blankCount: 5, game });
    if (kind === 'election') {
      expect(await skip(code)).toBe('wrongPhase');
      expect(controlsOf(code)).toEqual(Array(6).fill(null));
    }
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

describe('gallows and verdict', () => {
  /** Seat `accused` is on the gallows of day 1. */
  async function gallows(accused: PlayerId, roles = VILLAGE): Promise<string> {
    const code = await started(roles, { rules: defaultRules() });
    await sleep(code);
    for (let i = 0; i < 2; i++) expect(await next(code)).toBeNull();
    for (let seat = 0; seat < roles.length; seat++) expect(await act(code, seat, { type: 'ballot', target: accused })).toBeNull();
    expect(viewOf(code).game!.phase).toBe('gallows');
    return code;
  }
  async function verdict(accused: PlayerId, roles?: RoleId[]): Promise<string> {
    const code = await gallows(accused, roles);
    expect(await skip(code)).toBeNull();
    expect(viewOf(code).game!.phase).toBe('verdict');
    return code;
  }
  const judge = (code: string, seat: number, vote: JudgeVote) => act(code, seat, { type: 'judge', vote });

  it('gives the accused the time of a night turn, then everybody the time of a vote', async () => {
    const code = await gallows(4);
    expect(viewOf(code)).toMatchObject({ deadline: clock + 30_000, blankCount: 0, game: { trial: { id: 4, totals: [{ id: 4, votes: 6 }] } } });
    expectNoLeak(code);
    expect(await judge(code, 0, 'die')).toBe('wrongPhase');
    expect(await next(code)).toBe('wrongPhase');
    expect(await skip(code, 4)).toBe('notHost');
    expect(controlsOf(code)[0]).toEqual({ from: viewOf(code).stepStartedAt, sent: false });
    await expire(code);
    expect(viewOf(code)).toMatchObject({ deadline: clock + 60_000, votedCount: 0, game: { phase: 'verdict', trial: { id: 4, voterCount: 6 } } });
  });

  it('shows only how many have voted until the last vote closes the step', async () => {
    const seen = async (votes: JudgeVote[]) => {
      const code = await verdict(4);
      for (const [seat, vote] of votes.entries()) expect(await judge(code, seat, vote)).toBeNull();
      expect(viewOf(code)).toMatchObject({ votedCount: votes.length, game: { phase: 'verdict', waitingFor: [] } });
      expectNoLeak(code);
      votes.forEach((vote, seat) => expect(seatOf(code, seat).sent).toEqual({ type: 'judge', vote }));
      expect(seatOf(code, 5).sent).toBeNull();
      const { code: _code, stepStartedAt: _start, deadline: _end, ...rest } = viewOf(code);
      return { code, rest };
    };
    const first = await seen(['die', 'die', 'die', 'live', 'skip']);
    expect(await judge(first.code, 0, 'live')).toBe('alreadySubmitted');
    expect(await judge(first.code, 5, 'skip')).toBeNull();
    expect(viewOf(first.code)).toMatchObject({
      deadline: null,
      blankCount: 0,
      game: {
        phase: 'result',
        trial: null,
        result: {
          outcome: { type: 'lynched', id: 4 },
          verdict: { live: [3], die: [0, 1, 2], skip: [4, 5], liveVotes: 1, dieVotes: 3 },
        },
      },
    });
    const second = await seen(['live', 'skip', 'live', 'die', 'live']);
    expect(second.rest).toEqual(first.rest);
  });

  it.each(['time', 'host'] as const)('counts missing votes as no vote when it is ended by the %s', async (by) => {
    const code = await verdict(4);
    expect(await judge(code, 0, 'die')).toBeNull();
    expect(controlsOf(code)[0]).toMatchObject({ sent: true });
    expect(await skip(code, 1)).toBe('notHost');
    if (by === 'time') await expire(code);
    else expect(await skip(code)).toBeNull();
    expect(viewOf(code).game!.result).toMatchObject({ outcome: { type: 'lynched', id: 4 }, verdict: { die: [0], skip: [1, 2, 3, 4, 5] } });

    const silent = await verdict(4);
    await expire(silent);
    expect(viewOf(silent).game!.result!.outcome).toEqual({ type: 'spared', id: 4 });
    const { step } = viewOf(silent);
    expect(await next(silent)).toBeNull();
    // The fate is a step of its own: a double tap on the count does not skip it.
    expect(viewOf(silent)).toMatchObject({ step: step + 1, game: { phase: 'result', result: { stage: 'fate' } } });
    expect(await errorOf(uid(0), { op: 'next', code: silent, step })).toBe('staleStep');
    expect(await next(silent)).toBeNull();
    expect(viewOf(silent).game).toMatchObject({ phase: 'night', night: 2 });
  });

  it('refuses the vote of the dead, and counts that of a lover of the accused for life', async () => {
    const code = await verdict(4);
    await patchRoom(code, (_, game) => {
      Object.assign(game.players[5]!, { alive: false });
      game.trial!.voters = [0, 1, 2, 3, 4];
      game.players[4]!.loverId = 1;
      game.players[1]!.loverId = 4;
    });
    expect(seatOf(code, 5).view).toEqual({ kind: 'none' });
    expect(await judge(code, 5, 'die')).toBe('wrongActor');
    expect(seatOf(code, 1).view).toEqual({ kind: 'verdict', canDie: false, weight: 1 });
    expect(await judge(code, 1, 'die')).toBeNull();
    // The own phone keeps what was tapped, the others learn only the count.
    expect(seatOf(code, 1).sent).toEqual({ type: 'judge', vote: 'die' });
    expectNoLeak(code);
    for (const seat of [0, 2, 3, 4]) expect(await judge(code, seat, 'skip')).toBeNull();
    expect(viewOf(code).game!.result!.verdict).toMatchObject({ live: [1], die: [], skip: [0, 2, 3, 4], liveVotes: 1, dieVotes: 0 });
  });
});

describe('pause', () => {
  /** A game that stands in the wanted step, and a choice that seat 1 could send there. */
  async function at(phase: 'night' | 'lastWords' | 'vote' | 'discussion' | 'gallows' | 'verdict'): Promise<{ code: string; action: SeatAction }> {
    const rules = { ...defaultRules(), nightLastWords: true };
    const code = await started(['werewolf', 'seer', 'guard', 'witch', 'villager', 'villager', 'villager'], { rules });
    if (phase === 'night') return { code, action: { type: 'inspect', target: 0 } };
    if (phase === 'lastWords') await choose(code, 0, { kind: 'wolf', targets: [1] });
    await sleep(code);
    expect(await next(code)).toBeNull();
    if (phase === 'vote' || phase === 'gallows' || phase === 'verdict') expect(await next(code)).toBeNull();
    if (phase === 'gallows' || phase === 'verdict') {
      expect(await act(code, 0, { type: 'ballot', target: 4 })).toBeNull();
      expect(await skip(code)).toBeNull();
    }
    if (phase === 'verdict') expect(await skip(code)).toBeNull();
    expect(viewOf(code).game!.phase).toBe(phase);
    if (phase === 'verdict') return { code, action: { type: 'judge', vote: 'live' } };
    return { code, action: { type: 'ballot', target: 0 } };
  }
  const PHASES = ['night', 'lastWords', 'vote', 'discussion', 'gallows', 'verdict'] as const;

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
    if (phase === 'night' || phase === 'vote' || phase === 'verdict') expect(await act(code, 1, action)).toBeNull();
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
  const waiting = () => started(VILLAGE, { nightWaitsForAll: true, rules: { ...WITH_MAYOR, nightLastWords: true } });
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
    expect(viewOf(code).game!.announcement).toEqual({ deaths: [4], mayorLost: false });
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
    expect(roomOf(code)).toMatchObject({ drafts: {}, wolfPicks: {}, advanceFrom: null });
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

  it('keeps the whole log of a finished game in the lobby, until the next one starts', async () => {
    const code = await started(['werewolf', 'seer', 'villager', 'villager']);
    expect(viewOf(code).lastGame).toBeNull();
    expect(await agree(code, [0], [2])).toBeUndefined();
    await sleep(code);
    await patchRoom(code, (_, game) => void Object.assign(game, { phase: 'end', winner: 'wolf' }));
    const { log } = viewOf(code).game!;
    expect(log.some(({ visibility }) => visibility === 'secret')).toBe(true);
    expect(await restart(code)).toBeNull();
    const kept = { names: ['P0', 'P1', 'P2', 'P3'], avatarIds: [0, 1, 2, 3], winner: 'wolf', log };
    expect(viewOf(code).lastGame).toEqual(kept);

    // It belongs to the game: people come and go.
    await ok(uid(0), { op: 'kick', code, pid: 'p2' });
    await ok('late', { op: 'join', code, name: 'Late' });
    expect(viewOf(code).lastGame).toEqual(kept);
    await ok(uid(0), { op: 'start', code, settings: settings() });
    expect(viewOf(code).lastGame).toBeNull();
  });

  it('keeps no log of a game that was dropped: it holds the secrets of people who will play on', async () => {
    const code = await started(VILLAGE);
    await agree(code, [0], [2]);
    await sleep(code);
    expect(await restart(code)).toBeNull();
    expect(viewOf(code).lastGame).toBeNull();
    expect(roomOf(code).lastGame).toBeNull();
  });
});

describe('the version of the apps', () => {
  const [OLD, NEW] = ['20270101-010000', '20270102-010000'];
  const hello = (code: string, seat: number, version: string) => ok(uid(seat), { op: 'hello', code, version });
  const start = (code: string, version?: string) =>
    errorOf(uid(0), { op: 'start', code, settings: settings(), ...(version && { version }) });
  const versions = (code: string) => viewOf(code).players.map(({ version }) => version);

  it('is told by every member for the own seat, and written only when it changes', async () => {
    const code = await lobby(3);
    await hello(code, 1, OLD);
    expect(versions(code)).toEqual([null, OLD, null]);
    const { writes } = store;
    await hello(code, 1, OLD);
    expect(store.writes).toBe(writes);
    await hello(code, 1, NEW);
    expect(versions(code)).toEqual([null, NEW, null]);
    expect(await errorOf('outsider', { op: 'hello', code, version: NEW })).toBe('notFound');
  });

  it('must be the newest one on every phone before the host can start', async () => {
    const code = await lobby(4);
    await ok(uid(0), { op: 'bots', code, count: 1 });
    await hello(code, 1, NEW);
    await hello(code, 2, OLD);
    expect(await start(code, NEW)).toBe('outdated');
    await hello(code, 2, NEW);
    // Seat 3 has an app from before this rule: it never tells its version.
    expect(await start(code, NEW)).toBe('outdated');
    await ok(uid(0), { op: 'kick', code, pid: 'p4' });
    // The host counts as well.
    expect(await start(code, OLD)).toBe('outdated');
    expect(viewOf(code).stage).toBe('lobby');
    expect(await start(code, NEW)).toBeNull();
    expect(versions(code)).toEqual([NEW, NEW, NEW, null]);
  });

  it('is not checked for the app of a host that does not know the rule', async () => {
    const code = await lobby(4);
    await hello(code, 1, NEW);
    expect(await start(code)).toBeNull();
  });

  it('finds the outdated seats: people only, and nobody when no version is known', () => {
    const player = (pid: string, version: string | null, bot = false) => ({ pid, version, bot });
    expect(outdatedPids([player('p1', null), player('p2', null)])).toEqual([]);
    expect(outdatedPids([player('p1', NEW), player('p2', NEW), player('p3', null, true)])).toEqual([]);
    expect(outdatedPids([player('p1', NEW), player('p2', OLD), player('p3', null)])).toEqual(['p2', 'p3']);
    expect(outdatedPids([player('p1', OLD), player('p2', NEW)])).toEqual(['p1']);
  });
});

describe('a seat that comes back on another device', () => {
  const NEW = 'uid-of-a-new-phone-end';
  const claim = (code: string, pid: string, who = NEW) => errorOf(who, { op: 'claim', code, pid });
  const answer = (code: string, approve: boolean, seat = 0, id = seatOf(code, 0).claims[0]?.id ?? 1) =>
    errorOf(uid(seat), { op: 'answer', code, claim: id, approve });
  const lookUp = async (code: string, who = NEW) => {
    const { writes } = store;
    const reply = await post(who, { op: 'lookup', code });
    expect(store.writes).toBe(writes);
    if (!reply.ok) throw new Error(reply.error);
    return reply.entry!;
  };
  const drop = (code: string, pid: string) => store.setPresence(code, pid, clock);
  const EVERYBODY = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'];

  it('is offered by the lookup: only seats of people who are offline, never the host or a bot', async () => {
    const code = await lobby(3);
    await ok(uid(0), { op: 'bots', code, count: 3 });
    expect(await lookUp(code)).toEqual({ state: 'lobby', seats: [] });
    expect(await lookUp(code, uid(1))).toEqual({ state: 'member', seats: [] });
    drop(code, 'p1');
    drop(code, 'p3');
    expect(await lookUp(code)).toEqual({ state: 'lobby', seats: [{ pid: 'p3', name: 'P2', avatarId: 2 }] });
    await ok(uid(0), { op: 'start', code, settings: settings() });
    expect(await lookUp(code)).toEqual({ state: 'started', seats: [{ pid: 'p3', name: 'P2', avatarId: 2 }] });
    expect(await claim(code, 'p3')).toBeNull();
    expect(await lookUp(code)).toEqual({ state: 'waiting', seats: [] });
    expect(await errorOf(NEW, { op: 'lookup', code: 'ZZZZ' })).toBe('notFound');
  });

  it('is refused for a seat in use, the host, a bot and a seat that does not exist', async () => {
    const code = await lobby(3);
    await ok(uid(0), { op: 'bots', code, count: 1 });
    drop(code, 'p1');
    const { writes } = store;
    expect(await claim(code, 'p2')).toBe('seatOnline');
    for (const pid of ['p1', 'p4', 'p9']) expect(await claim(code, pid)).toBe('badRequest');
    // A member keeps the own seat.
    drop(code, 'p3');
    expect(await claim(code, 'p3', uid(1))).toBeNull();
    expect(store.writes).toBe(writes);
  });

  it('tells the claimer nothing but the wait, and only the host who asks', async () => {
    const code = await started(VILLAGE);
    drop(code, 'p2');
    expect(await claim(code, 'p2')).toBeNull();
    expect(secretOf(code, NEW)).toEqual({ claim: 'waiting', name: 'P1', avatarId: 1 });
    expect(store.node(code)!.members[NEW]).toBeUndefined();
    expect(seatOf(code, 0).claims).toEqual([{ id: 1, pid: 'p2', name: 'P1', avatarId: 1 }]);
    for (let seat = 1; seat < VILLAGE.length; seat++) expect(seatOf(code, seat).claims).toEqual([]);
    const node = store.node(code)!;
    expect(node.public).not.toContain(NEW);
    expect(JSON.stringify(node.secrets[uid(0)])).not.toContain(NEW);
    // Not a member yet.
    for (const op of ['tick', 'next'] as const) expect(await errorOf(NEW, { op, code, step: viewOf(code).step })).toBe('notFound');
  });

  it('gets everything of the seat once the host agrees, and the old device is out', async () => {
    const code = await started(VILLAGE);
    expect(await choose(code, 1, { kind: 'seer' })).toBeNull();
    drop(code, 'p2');
    await claim(code, 'p2');
    await claim(code, 'p2', 'uid-of-a-rival-end');
    const before = { seat: seatOf(code, 1), room: viewOf(code) };
    expect(await answer(code, true, 1)).toBe('notHost');
    expect(await answer(code, true)).toBeNull();

    expect(secretOf(code, NEW)).toEqual(before.seat);
    expect(secretOf(code, NEW)).toMatchObject({ role: 'seer', sent: { type: 'night', choice: { kind: 'seer' } } });
    expect(viewOf(code)).toEqual(before.room);
    expect(store.node(code)!.members).toMatchObject({ [NEW]: 'p2' });
    // The rival asked for the same seat.
    expect(secretOf(code, 'uid-of-a-rival-end')).toBeNull();
    expect(seatOf(code, 0).claims).toEqual([]);

    expect(secretOf(code, uid(1))).toEqual({ kicked: true, moved: true });
    expect(store.node(code)!.members[uid(1)]).toBeUndefined();
    expect(await errorOf(uid(1), { op: 'tick', code, step: viewOf(code).step })).toBe('notFound');
    // The old device may ask like anybody else.
    drop(code, 'p2');
    expect(await claim(code, 'p2', uid(1))).toBeNull();
    expect(secretOf(code, uid(1))).toEqual({ claim: 'waiting', name: 'P1', avatarId: 1 });
    expect(await answer(code, true)).toBeNull();
    expect(secretOf(code, uid(1))).toMatchObject({ role: 'seer' });
    expect(secretOf(code, NEW)).toEqual({ kicked: true, moved: true });
  });

  it('stays where it is when the host says no, or when its player is back', async () => {
    const code = await started(VILLAGE);
    drop(code, 'p2');
    await claim(code, 'p2');
    store.setPresence(code, 'p2', true);
    const { writes } = store;
    expect(await answer(code, true)).toBe('seatOnline');
    expect(store.writes).toBe(writes);
    expect(await answer(code, false)).toBeNull();
    expect(secretOf(code, NEW)).toEqual({ claim: 'rejected', name: 'P1', avatarId: 1 });
    expect(secretOf(code, uid(1))).toMatchObject({ role: 'seer' });
    expect(seatOf(code, 0).claims).toEqual([]);
    // An answer to a request that is gone does nothing.
    expect(await answer(code, true, 0, 1)).toBeNull();
    expect(secretOf(code, NEW)).toMatchObject({ claim: 'rejected' });
    // Asking again is allowed.
    drop(code, 'p2');
    expect(await claim(code, 'p2')).toBeNull();
    expect(seatOf(code, 0).claims).toMatchObject([{ id: 2, pid: 'p2' }]);
  });

  it('can be asked for once per device: the newest request counts, and it can be taken back', async () => {
    const code = await started(VILLAGE);
    for (const pid of EVERYBODY) drop(code, pid);
    await claim(code, 'p2');
    const { writes } = store;
    await claim(code, 'p2');
    expect(store.writes).toBe(writes);
    await claim(code, 'p3');
    expect(seatOf(code, 0).claims).toEqual([{ id: 2, pid: 'p3', name: 'P2', avatarId: 2 }]);
    // A late answer to the first request must not give the second seat away.
    expect(await answer(code, true, 0, 1)).toBeNull();
    expect(secretOf(code, NEW)).toMatchObject({ claim: 'waiting' });
    await ok(NEW, { op: 'unclaim', code });
    expect(secretOf(code, NEW)).toBeNull();
    expect(await errorOf('stranger', { op: 'unclaim', code })).toBeNull();
  });

  it('takes ten waiting requests, and forgets the oldest refusals first', async () => {
    const code = await started(VILLAGE);
    drop(code, 'p2');
    for (let i = 0; i < 10; i++) expect(await claim(code, 'p2', `d${i}`)).toBeNull();
    expect(await claim(code, 'p2', 'd10')).toBe('busy');
    for (let i = 0; i < 2; i++) expect(await answer(code, false)).toBeNull();
    expect(await claim(code, 'p2', 'd10')).toBeNull();
    expect(roomOf(code).claims).toHaveLength(10);
    expect(secretOf(code, 'd0')).toBeNull();
    expect(secretOf(code, 'd1')).toMatchObject({ claim: 'rejected' });
  });

  it('is forgotten with the seat in the lobby, and by joining as somebody new', async () => {
    const code = await lobby(3);
    drop(code, 'p2');
    drop(code, 'p3');
    await claim(code, 'p2');
    await claim(code, 'p3', 'other');
    await ok(uid(0), { op: 'kick', code, pid: 'p2' });
    expect(secretOf(code, NEW)).toBeNull();
    await ok('other', { op: 'join', code, name: 'Other' });
    expect(secretOf(code, 'other')).toMatchObject({ pid: 'p4', seat: null });
    expect(roomOf(code).claims).toEqual([]);
    // The seat of a member can be claimed in the lobby as well.
    await claim(code, 'p3');
    expect(await answer(code, true)).toBeNull();
    expect(secretOf(code, NEW)).toMatchObject({ pid: 'p3', role: null });
    await ok(uid(2), { op: 'join', code, name: 'Again' });
    expect(roomOf(code).moved).toEqual([]);
  });
});

describe('the pack on the card by day', () => {
  it('is told to living wolves only, between two nights, with the dead ones', async () => {
    const roles: RoleId[] = ['villager', 'werewolf', 'wolfCub', 'werewolf', 'cursed', 'seer', 'witch', 'hunter'];
    const code = await started(roles);
    const packs = () => roles.map((_, seat) => seatOf(code, seat).pack);
    expect(packs()).toEqual(Array(8).fill(null));
    await sleep(code);
    await patchRoom(code, (_, game) => void Object.assign(game.players[3]!, { alive: false }));
    for (const phase of ['dawn', 'lastWords', 'successor', 'election', 'discussion', 'vote', 'gallows', 'verdict', 'result'] as const) {
      const { step } = viewOf(code);
      await patchRoom(code, (_, game) => {
        game.phase = phase;
        // What the public part needs in these steps.
        game.queue = [0];
        game.heirFrom = 0;
        game.poll = { kind: 'lynch', round: 1, voters: [0], candidates: [1], ballots: [] } as unknown as GameState['poll'];
        game.trial = { id: 1, voters: [0], votes: [], totals: [] } as unknown as GameState['trial'];
        game.result = { kind: 'lynch', stage: 'count', totals: [], outcome: { type: 'nobody', reason: 'tie' }, verdict: null, mayorLost: false };
      });
      expect(viewOf(code).step).toBe(step);
      expect(packs(), phase).toEqual([null, [2, 3], [1, 3], null, null, null, null, null]);
    }
    for (const phase of ['night', 'end'] as const) {
      await patchRoom(code, (_, game) => void Object.assign(game, { phase, winner: phase === 'end' ? 'wolf' : null }));
      expect(packs(), phase).toEqual(Array(8).fill(null));
    }
  });

  it('is empty for a wolf without mates, and keeps a bitten Cursed unknown until the next night', async () => {
    const roles: RoleId[] = ['werewolf', 'cursed', 'villager', 'villager', 'villager', 'villager'];
    const code = await started(roles);
    await agree(code, [0], [1]);
    await sleep(code);
    expect(viewOf(code).game!.phase).toBe('dawn');
    expect([seatOf(code, 0).pack, seatOf(code, 1).pack]).toEqual([[], null]);
  });
});

describe('data stored by an older version', () => {
  const LATER = ['hunterLynch', 'nightLastWords', 'mayorSuccessor'];
  const drop = (value: object, keys: string[]) => keys.forEach((key) => delete (value as Record<string, unknown>)[key]);
  /** The shape of the last version, which had a private last-words turn and no verdict. */
  function ageOneVersion(code: string, change: object = {}): void {
    const room = roomOf(code);
    const game = room.game!;
    drop(room, ['wolfPicks', 'orders', 'moved', 'claims', 'nextClaim', 'lastGame']);
    for (const player of room.players) drop(player, ['version']);
    drop(room.settings.rules, LATER);
    drop(game.config.rules, LATER);
    drop(game, ['trial', 'mayorSince', 'heirFrom', 'hunterPick']);
    drop(game.nightData, ['hunter']);
    if (game.result) drop(game.result, ['stage', 'verdict', 'mayorLost']);
    if (game.announcement) Object.assign(game, { announcement: { kind: 'dawn', deaths: game.announcement.deaths } });
    Object.assign(game, { unannounced: [], queue: [] }, change);
    // Past `save`, which would already derive the views of the current version.
    const { nodes } = store as unknown as { nodes: Map<string, string> };
    nodes.set(code, JSON.stringify({ ...store.node(code)!, server: JSON.stringify(room) }));
    expect(roomOf(code)).not.toHaveProperty('wolfPicks');
  }

  it('brings the night choices along, also of a Hunter who had nothing to do then', async () => {
    const roles: RoleId[] = ['werewolf', 'wolfCub', 'hunter', 'seer', 'villager', 'villager', 'villager', 'villager'];
    const code = await started(roles);
    await patchRoom(code, (room) => {
      const wolf = (target: number): SeatAction => ({ type: 'night', choice: { kind: 'wolf', targets: [target] } });
      room.drafts = { 0: wolf(4), 1: wolf(5), 2: { type: 'night', choice: { kind: 'idle' } }, 4: { type: 'night', choice: { kind: 'idle' } } };
    });
    ageOneVersion(code);
    expect(await choose(code, 3, { kind: 'seer' })).toBeNull();
    expect(roomOf(code)).toMatchObject({
      wolfPicks: { 0: [4], 1: [5] },
      drafts: { 2: { choice: { kind: 'hunter', target: null } }, 4: { choice: { kind: 'idle' } } },
    });
    expect(seatOf(code, 0).packVotes).toEqual([
      { by: 0, targets: [4], confirmed: true },
      { by: 1, targets: [5], confirmed: true },
    ]);
    expect(await choose(code, 2, { kind: 'hunter', target: 5 })).toBeNull();
    expectNoLeak(code);
    await sleep(code);
    expect(viewOf(code).game!.announcement!.deaths).toHaveLength(1);
  });

  it('plays on from a last-words turn, without its draft', async () => {
    const code = await started(VILLAGE);
    await choose(code, 0, { kind: 'wolf', targets: [4] });
    await sleep(code);
    await patchRoom(code, (room) => {
      Object.assign(room, { drafts: { 4: { type: 'lastWords', shot: 5, heir: null } }, deadline: clock + 30_000 });
    });
    ageOneVersion(code, { phase: 'lastWords', announcement: null, queue: [{ id: 4, cause: 'wolf' }] });
    for (const paused of [true, false]) expect(await pause(code, paused)).toBeNull();
    expect(viewOf(code).game).toMatchObject({ phase: 'lastWords', waitingFor: [4] });
    expect(seatOf(code, 4)).toMatchObject({ view: { kind: 'none' }, sent: null });
    await expire(code);
    expect(viewOf(code).game!.phase).toBe('election');
    expect(viewOf(code).game!.players.filter((p) => !p.alive).map((p) => p.id)).toEqual([4]);
    expect(viewOf(code).game!.rules).toMatchObject({ hunterLynch: false, nightLastWords: false, mayorSuccessor: false });
  });

  it.each(['dawn', 'election', 'result', 'discussion', 'vote'] as const)('plays on from the step %s to the next night', async (phase) => {
    const code = await started(VILLAGE);
    await choose(code, 0, { kind: 'wolf', targets: [4] });
    await sleep(code);
    const go = async () => {
      if (viewOf(code).deadline === null) expect(await next(code)).toBeNull();
      else await expire(code);
    };
    while (viewOf(code).game!.phase !== phase) await go();
    ageOneVersion(code);
    for (let step = 0; viewOf(code).game!.phase !== 'night'; step++) {
      expect(step).toBeLessThan(20);
      await go();
      expectNoLeak(code);
    }
    expect(viewOf(code).game!.night).toBe(2);
  });

  it('takes a request for a seat', async () => {
    const code = await started(VILLAGE);
    ageOneVersion(code);
    expect(roomOf(code)).not.toHaveProperty('claims');
    store.setPresence(code, 'p2', clock);
    await ok('new-phone', { op: 'claim', code, pid: 'p2' });
    await ok(uid(0), { op: 'answer', code, claim: 1, approve: true });
    expect(secretOf(code, 'new-phone')).toMatchObject({ role: 'seer' });
    expect(secretOf(code, uid(1))).toEqual({ kicked: true, moved: true });
  });

  it('plays on without the orders of the names, and draws them for the next game', async () => {
    const code = await started(VILLAGE);
    ageOneVersion(code);
    expect(roomOf(code)).not.toHaveProperty('orders');
    expect(await choose(code, 1, { kind: 'seer' })).toBeNull();
    expect(seatOf(code, 1).order).toBeNull();
    await sleep(code);
    expect(viewOf(code).game!.phase).toBe('dawn');
    expectNoLeak(code);
    await ok(uid(0), { op: 'restart', code, step: viewOf(code).step });
    await ok(uid(0), { op: 'start', code, settings: settings() });
    expect(seatOf(code, 1).order).toHaveLength(VILLAGE.length);
    expectNoLeak(code);
  });

  /** Removes everything that was added with the Mayor option and the pause. */
  async function age(code: string): Promise<void> {
    await patchRoom(code, (room, game) => {
      const old = room as Partial<Room>;
      delete old.pausedAt;
      delete old.advanceFrom;
      delete (room.settings.rules as { mayor?: boolean }).mayor;
      delete (room.settings as Partial<RoomSettings>).nightWaitsForAll;
      delete (room.settings as Partial<RoomSettings>).showNightLabels;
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
    expect(viewOf(code)).toMatchObject({ step: step + 1, settings: { rules: { mayor: true }, showNightLabels: true }, game: { rules: { mayor: true } } });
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
    drop(old.game!, ['trial', 'mayorDouble']);
    drop(old.settings.rules, LATER);
    delete (old.settings.rules as { mayor?: boolean }).mayor;
    delete (old.settings as Partial<RoomSettings>).nightWaitsForAll;
    delete (old.settings as Partial<RoomSettings>).showNightLabels;
    for (const player of old.players) drop(player, ['bot', 'version']);
    drop(old, ['lastGame']);
    expect(upgradeRoomView(old)).toEqual(now);
    expect(upgradeRoomView(now)).toEqual(now);
    const { verdict: _verdict, ...oldResult } = { kind: 'lynch', totals: [], outcome: { type: 'nobody', reason: 'tie' }, verdict: null, mayorLost: false } as const;
    const atResult = { ...old, game: { ...old.game!, result: oldResult as unknown as null } };
    expect(upgradeRoomView(atResult).game!.result).toEqual({ ...oldResult, stage: 'count', verdict: null });
    const { mayorLost: _lost, ...noTitle } = oldResult;
    expect(upgradeRoomView({ ...old, game: { ...old.game!, result: noTitle as unknown as null } }).game!.result).toMatchObject({ mayorLost: false });
    const oldRules = { ...defaultRules() };
    drop(oldRules, LATER);
    const atDawn = { ...old.game!, rules: oldRules, announcement: { kind: 'dawn', deaths: [1] } as unknown as null };
    expect(upgradeRoomView({ ...old, game: atDawn }).game).toMatchObject({ rules: defaultRules(), announcement: { deaths: [1], mayorLost: false } });
    expect(upgradeRoomView({ ...old, pausedLeft: 5 }).pausedAt).toBe(now.stepStartedAt);

    const seat = seatOf(code, 0);
    const { control: _control, order: _order, pack: _pack, claims: _claims, ...oldSeat } = seat;
    expect(upgradeSeat(oldSeat as SeatState)).toEqual({ ...seat, control: null, order: null, pack: null, claims: [] });
    expect(upgradeSeat(seat)).toEqual(seat);
    for (const other of [{ kicked: true }, { kicked: true, moved: true }, { claim: 'waiting', name: 'An', avatarId: 1 }] as const) {
      expect(upgradeSeat(other)).toEqual(other);
    }
    const wolfSeat = (task: object) => ({ ...seat, view: { kind: 'night', card: null, loverId: null, task: { kind: 'wolf', ...task } } }) as unknown as SeatState;
    for (const [task, cubDied] of [
      [{ limit: 2, cubLost: false }, true],
      [{ limit: 1, cubLost: true }, true],
      [{ limit: 1, cubLost: false }, false],
      [{ limit: 0 }, false],
    ] as const) {
      expect(upgradeSeat(wolfSeat(task))).toEqual(wolfSeat({ ...task, cubDied }));
    }
    const current = wolfSeat({ limit: 0, cubLost: false, cubDied: true });
    expect(upgradeSeat(current)).toEqual(current);
    const speaking = { ...seat, view: { kind: 'lastWords', heirs: [] }, sent: { type: 'lastWords', shot: 1, heir: null }, packVotes: [{ by: 1, targets: [2] }] };
    expect(upgradeSeat(speaking as unknown as SeatState)).toMatchObject({
      view: { kind: 'none' },
      sent: null,
      packVotes: [{ by: 1, targets: [2], confirmed: true }],
    });
  });
});

describe('the orders of the names', () => {
  const SEATS = Array.from({ length: 8 }, (_, seat) => seat);

  it('hold everybody once, the viewer first and the rest at random', () => {
    const orders = drawOrders(8, seededRng(1));
    expect(orders).toHaveLength(8);
    orders.forEach((order, seat) => {
      expect(order[0]).toBe(seat);
      expect([...order].sort()).toEqual(SEATS);
      expect(orderFor(order, seat, 8)).toEqual(order);
    });
    expect(new Set(orders.map((order) => order.slice(1).join())).size).toBe(8);
  });

  it('fall back to the viewer and the seat order when the stored one cannot be used', () => {
    for (const stored of [undefined, null, 'x', [], [2, 0, 1], [0, 1, 2, 3], [2, 0, 1, 1], [2, 0, 1, 4], [2, 0, 1, 3, 3]]) {
      expect(orderFor(stored, 2, 4)).toEqual([2, 0, 1, 3]);
    }
  });

  it('are drawn at the start, kept in every step and drawn again after a restart', async () => {
    const code = await lobby(8);
    expect(seatOf(code, 3)).toMatchObject({ seat: null, order: null });
    const start = () => ok(uid(0), { op: 'start', code, settings: settings() });
    const orders = () => SEATS.map((seat) => seatOf(code, seat).order);
    await start();
    const first = orders();
    expect(first).toEqual(roomOf(code).orders);
    expectNoLeak(code);
    await sleep(code);
    expect(await next(code)).toBeNull();
    expect(orders()).toEqual(first);
    await ok(uid(0), { op: 'restart', code, step: viewOf(code).step });
    expect(orders()).toEqual(SEATS.map(() => null));
    await start();
    expect(orders()).not.toEqual(first);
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
  const room = createRoom('ABCD', 'u', 'An', 3, 5);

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
  'apprenticeRose', 'wolvesCubLost',
];

/** Engine state that no client may receive, not even about the own seat. */
const STATE_KEYS = ['wolfPicks', 'lastPicks', 'botVotes', 'hunterPick', 'mayorSince', 'heirFrom', 'biteLimit', 'pending', 'turned', 'changedNight', 'advanceFrom', 'orders'];
/** For wolves only. */
const WOLF_KEYS = ['cubDied', 'cubLost'];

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
  // Whoever knows the order of a player can tell from the place of a tap who was chosen.
  expect(node.public).not.toContain('"order"');
  const publicTexts = strings(rest);
  // The step name, the roles and the rules depend on the setup only, and a Fool may have shown the card.
  const allowed = ['.game.nightRound.kind', '.game.players[].shownRole', '.game.roles[]', '.game.rules.fool', '.game.rules.tanner'];
  expect(publicTexts.filter(isRole).filter(({ path }) => !allowed.includes(path))).toEqual([]);
  expect(publicTexts.filter(({ text }) => [...SECRET_KEYS, ...STATE_KEYS, ...WOLF_KEYS].includes(text))).toEqual([]);
  expect(view.game!.ending).toBeNull();
  // Before the close only the number of votes is public, and everybody knows only the own one.
  if (view.game!.trial) expect(Object.keys(view.game!.trial)).toEqual(['id', 'totals', 'voterCount']);
  if (game!.phase === 'verdict') {
    for (const { id } of game!.players) {
      const own = game!.trial!.votes.find(({ by }) => by === id);
      expect((JSON.parse(node.secrets[uid(id)]!) as SeatState).sent).toEqual(own ? { type: 'judge', vote: own.vote } : null);
    }
  }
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
    expect(seat.order).toEqual(roomOf(code).orders[id] ?? null);
    if (seat.order) expect(seat.order[0]).toBe(id);
    expect(strings(seat).filter((entry) => STATE_KEYS.includes(entry.text))).toEqual([]);
    if (!isWolfRole(player.role)) expect(strings(seat).filter((entry) => WOLF_KEYS.includes(entry.text))).toEqual([]);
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
    if (seat.view.kind === 'successor') expect(view.game!.waitingFor).toEqual([id]);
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

  /** A wolf follows the pack half of the time, and confirms when all of it points at the same. */
  function wolfAction(seat: SeatState, targets: PlayerId[], pack: PlayerId[], limit: number, players: RoomView['game']): SeatAction {
    const votes = seat.packVotes!;
    const own = votes.find(({ by }) => by === seat.seat);
    const living = pack.filter((id) => players!.players[id]!.alive).length + 1;
    const same = own && votes.length === living && votes.every((vote) => [...vote.targets].sort().join() === [...own.targets].sort().join());
    if (same || limit === 0) return { type: 'night', choice: { kind: 'wolf', targets: own?.targets ?? [] } };
    if (votes.length > 0 && rng() < 0.7) return { type: 'wolfPick', targets: votes[0]!.targets };
    const picks = Array.from({ length: limit }, () => maybe(targets)).filter((id) => id !== null);
    return { type: 'wolfPick', targets: [...new Set(picks)] };
  }

  function randomAction(seat: SeatState, game: RoomView['game']): SeatAction | null {
    const { view } = seat;
    if (rng() < 0.15) return null;
    switch (view.kind) {
      case 'none':
        return null;
      case 'ballot':
        return { type: 'ballot', target: maybe(view.options.filter((o) => !o.isLover).map((o) => o.id)) };
      case 'verdict':
        return { type: 'judge', vote: pick<JudgeVote>(view.canDie ? ['live', 'die', 'die', 'skip'] : ['live', 'skip']) };
      case 'successor':
        return { type: 'heir', target: maybe(view.heirs) };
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
          case 'hunter':
            return night({ kind: task.kind, target: maybe(task.targets) });
          case 'wolf':
            return wolfAction(seat, task.targets, task.pack, task.limit, game);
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
    const rules = { ...defaultRules(), mayor: seed <= 4, tanner: seed % 2 ? 'side' : 'end', wolfWin: seed % 3 ? 'parity' : 'wipe',
      nightLastWords: seed % 2 === 0, hunterLynch: seed % 4 < 2, mayorSuccessor: seed !== 1 } as const;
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
        const action = randomAction(seatOf(code, seat), viewOf(code).game);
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
