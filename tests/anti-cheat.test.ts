import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHandler } from '../server/handler';
import type { Backend } from '../server/handler';
import type { Room } from '../server/room';
import { DatabaseError } from '../server/store';
import { ROLE_IDS, defaultRules, defaultTimers } from '../src/engine';
import type { GameState, HouseRules, NightChoice, RoleCounts, RoleId } from '../src/engine';
import type { ApiReply, RoomSettings, SeatAction } from '../src/online/protocol';
import { MemoryStore } from './helpers';

/** Everything here goes through the HTTP request of the API, like a cheater without the app would send it. */
let store: MemoryStore;
let handler: ReturnType<typeof createHandler>;

const uid = (seat: number) => `uid-${seat}`;
const auth: Backend['auth'] = {
  async verifyIdToken(token) {
    if (!token.startsWith('token-of-')) throw new Error('bad token');
    return { uid: token.slice('token-of-'.length) };
  },
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: 1_800_000_000_000 });
  store = new MemoryStore();
  handler = createHandler({}, { auth, store });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const request = (body: string, headers: Record<string, string>) =>
  new Request('http://localhost/api/room', { method: 'POST', headers, body });
const call = async (who: string, body: unknown): Promise<{ status: number; reply: ApiReply }> => {
  const response = await handler(request(JSON.stringify(body), { Authorization: `Bearer token-of-${who}` }));
  return { status: response.status, reply: (await response.json()) as ApiReply };
};
/** null: accepted. */
const errorOf = async (seat: number, body: unknown) => {
  const { reply } = await call(uid(seat), body);
  return reply.ok ? null : reply.error;
};

const roomOf = (code: string) => JSON.parse(store.node(code)!.server) as Room;

async function lobby(players: number): Promise<string> {
  const { reply } = await call(uid(0), { op: 'create', name: 'P0' });
  if (!reply.ok) throw new Error(reply.error);
  const code = reply.code!;
  for (let i = 1; i < players; i++) expect(await errorOf(i, { op: 'join', code, name: `P${i}` })).toBeNull();
  return code;
}

async function patch(code: string, change: (game: GameState, room: Room) => void): Promise<void> {
  const { room, etag } = await store.load(code);
  change(room!.game!, room!);
  // Only the night runs without a clock here.
  if (room!.game!.phase !== 'night') room!.deadline = Date.now() + 30_000;
  expect(await store.save(room!, etag)).toBe(true);
}

/** A running game with `roles` by seat, in the main step of night 1. */
async function started(roles: RoleId[], rules: Partial<HouseRules> = {}): Promise<string> {
  const code = await lobby(roles.length);
  const counts = Object.fromEntries(ROLE_IDS.map((role) => [role, 0])) as RoleCounts;
  for (const role of roles) counts[role] += 1;
  const settings: RoomSettings = {
    counts,
    rules: { ...defaultRules(), ...rules },
    timers: defaultTimers(),
    wolfTie: 'random',
    continueWithoutHost: false,
    keepAwake: true,
    nightWaitsForAll: true,
    showNightLabels: true,
  };
  expect(await errorOf(0, { op: 'start', code, settings })).toBeNull();
  await patch(code, (game) => {
    game.players.forEach((player, i) => (player.role = player.dealtRole = roles[i]!));
    game.rounds = ['main', 'witch'];
  });
  return code;
}

const act = (code: string, seat: number, action: SeatAction, step = roomOf(code).step) =>
  errorOf(seat, { op: 'act', code, step, action });
const choose = (code: string, seat: number, choice: NightChoice) => act(code, seat, { type: 'night', choice });

/** Expects the refusal and that nothing was written. */
async function refused(code: string, error: string, send: () => Promise<string | null>): Promise<void> {
  const before = store.nodes.get(code);
  expect(await send()).toBe(error);
  expect(store.nodes.get(code)).toBe(before);
}

const DEAL: RoleId[] = ['villager', 'werewolf', 'seer', 'guard', 'witch', 'hunter', 'villager', 'villager'];
const [VILLAGER, WOLF, SEER, GUARD, WITCH, HUNTER] = [0, 1, 2, 3, 4, 5];

/** The Witch step, after the wolves have bitten `victim`. */
async function witchStep(victim: number, rules: Partial<HouseRules> = {}): Promise<string> {
  const code = await started(DEAL, rules);
  await patch(code, (game) => {
    game.roundIndex = 1;
    game.nightData.bites = [victim];
  });
  return code;
}

describe('the login', () => {
  it('is needed for everything', async () => {
    const code = await lobby(4);
    const body = JSON.stringify({ op: 'join', code, name: 'X' });
    for (const headers of [{}, { Authorization: '' }, { Authorization: 'token-of-uid-0' }, { Authorization: 'Bearer ' }, { Authorization: 'Bearer forged' }]) {
      const response = await handler(request(body, headers as Record<string, string>));
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ ok: false, error: 'unauthorized' });
    }
    expect(roomOf(code).players).toHaveLength(4);
  });

  it('decides the seat: a request cannot name another one', async () => {
    const code = await started(DEAL);
    const { step } = roomOf(code);
    const action = { type: 'night', choice: { kind: 'wolf', targets: [0] } };
    for (const body of [
      { op: 'act', code, step, action, actorId: WOLF },
      { op: 'act', code, step, action, uid: uid(WOLF) },
      { op: 'act', code, step, action: { ...action, actorId: WOLF } },
      { op: 'act', code, step, action: { ...action, choice: { ...action.choice, actorId: WOLF } } },
      { op: 'act', code, step, action: { type: 'judge', vote: 'die', actorId: WOLF } },
    ]) {
      await refused(code, 'badRequest', () => errorOf(VILLAGER, body));
    }
    // Without the extra field it counts for the own seat only.
    await refused(code, 'wrongAction', () => errorOf(VILLAGER, { op: 'act', code, step, action }));
  });

  it('tells an outsider nothing about a room', async () => {
    const code = await started(DEAL);
    const { step } = roomOf(code);
    for (const op of ['tick', 'next', 'skip', 'extend', 'restart']) await refused(code, 'notFound', () => errorOf(99, { op, code, step }));
    await refused(code, 'notFound', () => errorOf(99, { op: 'hello', code, version: 'dev' }));
    await refused(code, 'notFound', () => errorOf(99, { op: 'answer', code, claim: 1, approve: true }));
    expect(await errorOf(99, { op: 'tick', code: '0000', step })).toBe('notFound');
  });
});

describe('the answers', () => {
  it('have the status 400 for a malformed body, whoever sends it', async () => {
    for (const body of ['', '{', 'null', '[]', '{"op":"cheat"}', JSON.stringify({ op: 'create', name: 'x'.repeat(20_000) })]) {
      const response = await handler(request(body, { Authorization: `Bearer token-of-${uid(0)}` }));
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ ok: false, error: 'badRequest' });
    }
  });

  it('have the status 503 without a configuration', async () => {
    const response = await createHandler({})(request('{}', { Authorization: 'Bearer x' }));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ ok: false, error: 'notConfigured' });
  });

  it('have the status 500 for a failure, without a word about the game in the reply or the log', async () => {
    const code = await started(DEAL);
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const secret = store.node(code)!.server;
    for (const failure of [new Error(secret), new DatabaseError('Database answered 500'), secret]) {
      vi.spyOn(store, 'load').mockRejectedValueOnce(failure);
      const { status, reply } = await call(uid(0), { op: 'tick', code, step: 1 });
      expect([status, reply]).toEqual([500, { ok: false, error: 'server' }]);
    }
    expect(log.mock.calls.map((args) => args.join(' '))).toEqual([
      'Room request failed: Error',
      'Room request failed: Database answered 500',
      'Room request failed: unknown',
    ]);
  });

  it('are the same for every role that sends a legal choice', async () => {
    const code = await started(DEAL);
    const choices: NightChoice[] = [
      { kind: 'idle' },
      { kind: 'wolf', targets: [6] },
      { kind: 'seer' },
      { kind: 'guard', target: 6 },
      { kind: 'idle' },
      { kind: 'hunter', target: 6 },
    ];
    for (const [seat, choice] of choices.entries()) {
      const answer = await call(uid(seat), { op: 'act', code, step: roomOf(code).step, action: { type: 'night', choice } });
      expect(answer).toEqual({ status: 200, reply: { ok: true } });
    }
  });
});

describe('a request for the seat of somebody else', () => {
  /** Seats by their presence: only `pid` is offline. */
  function onlyOffline(code: string, pid: string): void {
    for (const player of roomOf(code).players) store.setPresence(code, player.pid, player.pid === pid ? 1 : true);
  }

  it('never shows a role or a uid to somebody who is not in the room', async () => {
    const code = await started(DEAL);
    onlyOffline(code, `p${WOLF + 1}`);
    const { status, reply } = await call(uid(99), { op: 'lookup', code });
    const seat = { pid: 'p2', name: 'P1', avatarId: roomOf(code).players[WOLF]!.avatarId };
    expect([status, reply]).toEqual([200, { ok: true, entry: { state: 'started', seats: [seat] } }]);
    expect(await errorOf(99, { op: 'claim', code, pid: 'p2' })).toBeNull();
    const { secrets, members } = store.node(code)!;
    expect(JSON.parse(secrets[uid(99)]!)).toEqual({ claim: 'waiting', name: 'P1', avatarId: seat.avatarId });
    expect(members[uid(99)]).toBeUndefined();
  });

  it('cannot be approved by a guest, by the claimer, or by the host while the seat is in use', async () => {
    const code = await started(DEAL);
    onlyOffline(code, 'p2');
    expect(await errorOf(99, { op: 'claim', code, pid: 'p2' })).toBeNull();
    const yes = { op: 'answer', code, claim: 1, approve: true };
    await refused(code, 'notHost', () => errorOf(2, yes));
    await refused(code, 'notFound', () => errorOf(99, yes));
    await refused(code, 'badRequest', () => errorOf(0, { ...yes, uid: uid(99) }));
    onlyOffline(code, 'p3');
    await refused(code, 'seatOnline', () => errorOf(0, yes));
    expect(roomOf(code).players[WOLF]!.uid).toBe(uid(WOLF));
  });

  it('cannot take a seat in use, nor the seat of the host', async () => {
    const code = await started(DEAL);
    onlyOffline(code, 'p1');
    await refused(code, 'seatOnline', () => errorOf(99, { op: 'claim', code, pid: 'p2' }));
    await refused(code, 'badRequest', () => errorOf(99, { op: 'claim', code, pid: 'p1' }));
  });
});

describe('the commands of the host', () => {
  it('are refused in the lobby when a guest sends them', async () => {
    const code = await lobby(5);
    const { settings } = roomOf(code);
    const commands = [
      { op: 'kick', code, pid: 'p3' },
      { op: 'kick', code, pid: 'p1' },
      { op: 'bots', code, count: 3 },
      { op: 'settings', code, settings: { ...settings, keepAwake: false } },
      { op: 'start', code, settings },
    ];
    for (const body of commands) await refused(code, 'notHost', () => errorOf(1, body));
    for (const body of commands) await refused(code, 'notFound', () => errorOf(99, body));
    expect(await errorOf(0, commands[0])).toBeNull();
    expect(roomOf(code).players.map(({ pid }) => pid)).toEqual(['p1', 'p2', 'p4', 'p5']);
  });

  it('are refused during the game when a guest sends them', async () => {
    const code = await started(DEAL);
    const { step, settings } = roomOf(code);
    store.setPresence(code, 'p1', true);
    vi.setSystemTime(Date.now() + 3_600_000);
    const commands: object[] = [
      { op: 'skip', code, step },
      { op: 'pause', code, step, paused: true },
      { op: 'extend', code, step },
      { op: 'restart', code, step },
      { op: 'next', code, step },
      { op: 'kick', code, pid: 'p3' },
      { op: 'bots', code, count: 3 },
      { op: 'settings', code, settings },
      { op: 'start', code, settings },
    ];
    for (const body of commands) await refused(code, 'notHost', () => errorOf(1, body));
    // The rules are fixed once the game runs, for the host as well.
    await refused(code, 'started', () => errorOf(0, { op: 'settings', code, settings }));
    await refused(code, 'started', () => errorOf(0, { op: 'kick', code, pid: 'p3' }));
  });
});

describe('an illegal action is refused and changes nothing', () => {
  it('of the wrong role', async () => {
    const code = await started(DEAL);
    const actions: SeatAction[] = [
      { type: 'night', choice: { kind: 'wolf', targets: [6] } },
      { type: 'wolfPick', targets: [6] },
      { type: 'inspect', target: 1 },
      { type: 'night', choice: { kind: 'guard', target: 0 } },
      { type: 'night', choice: { kind: 'hunter', target: 1 } },
      { type: 'night', choice: { kind: 'witch', heal: null, poison: 1 } },
      { type: 'night', choice: { kind: 'cupid', pair: [0, 1] } },
      { type: 'night', choice: { kind: 'thief', card: 0 } },
    ];
    for (const action of actions) await refused(code, 'wrongAction', () => act(code, VILLAGER, action));
    // Pretending to have nothing to do is no way out either.
    await refused(code, 'wrongAction', () => choose(code, WOLF, { kind: 'idle' }));
  });

  it('in the wrong step', async () => {
    const code = await started(DEAL);
    const { step } = roomOf(code);
    await refused(code, 'wrongAction', () => choose(code, WITCH, { kind: 'witch', heal: null, poison: 1 }));
    await refused(code, 'wrongPhase', () => act(code, WOLF, { type: 'ballot', target: 2 }));
    await refused(code, 'wrongPhase', () => act(code, WOLF, { type: 'judge', vote: 'die' }));
    await refused(code, 'wrongPhase', () => act(code, WOLF, { type: 'heir', target: 2 }));
    for (const other of [step - 1, step + 1]) {
      await refused(code, 'staleStep', () => act(code, WOLF, { type: 'night', choice: { kind: 'wolf', targets: [6] } }, other));
    }
    await patch(code, (game) => (game.roundIndex = 1));
    await refused(code, 'wrongAction', () => choose(code, WOLF, { kind: 'wolf', targets: [6] }));
    await patch(code, (game) => (game.phase = 'discussion'));
    await refused(code, 'wrongPhase', () => act(code, SEER, { type: 'inspect', target: 1 }));
  });

  it('of the dead, except the former Mayor who names the next one', async () => {
    const code = await started(DEAL);
    await patch(code, (game) => {
      for (const seat of [VILLAGER, WOLF, SEER]) game.players[seat]!.alive = false;
    });
    await refused(code, 'wrongActor', () => choose(code, WOLF, { kind: 'wolf', targets: [6] }));
    await refused(code, 'wrongActor', () => act(code, WOLF, { type: 'wolfPick', targets: [6] }));
    await refused(code, 'wrongActor', () => act(code, SEER, { type: 'inspect', target: 6 }));
    await refused(code, 'wrongActor', () => choose(code, VILLAGER, { kind: 'idle' }));
    await patch(code, (game) => {
      game.phase = 'vote';
      game.poll = { round: 1, candidates: [3, 4, 5, 6, 7], voters: [3, 4, 5, 6, 7], ballots: [] };
    });
    await refused(code, 'wrongActor', () => act(code, WOLF, { type: 'ballot', target: 3 }));
    await patch(code, (game) => {
      game.phase = 'verdict';
      game.trial = { id: 3, totals: [], voters: [3, 4, 5, 6, 7], votes: [] };
    });
    await refused(code, 'wrongActor', () => act(code, WOLF, { type: 'judge', vote: 'die' }));
    await patch(code, (game) => Object.assign(game, { phase: 'successor', heirFrom: WOLF }));
    await refused(code, 'wrongActor', () => act(code, VILLAGER, { type: 'heir', target: 3 }));
    await refused(code, 'badTarget', () => act(code, WOLF, { type: 'heir', target: SEER }));
    expect(await act(code, WOLF, { type: 'heir', target: 3 })).toBeNull();
  });

  it('on the wrong target', async () => {
    const code = await started(DEAL);
    await patch(code, (game) => (game.players[7]!.alive = false));
    for (const seat of [7, 20]) {
      await refused(code, 'badTarget', () => choose(code, WOLF, { kind: 'wolf', targets: [seat] }));
      await refused(code, 'badTarget', () => act(code, WOLF, { type: 'wolfPick', targets: [seat] }));
      await refused(code, 'badTarget', () => act(code, SEER, { type: 'inspect', target: seat }));
      await refused(code, 'badTarget', () => choose(code, GUARD, { kind: 'guard', target: seat }));
      await refused(code, 'badTarget', () => choose(code, HUNTER, { kind: 'hunter', target: seat }));
    }
    await refused(code, 'selfTarget', () => act(code, SEER, { type: 'inspect', target: SEER }));
    await refused(code, 'selfTarget', () => choose(code, HUNTER, { kind: 'hunter', target: HUNTER }));
    await refused(code, 'badTarget', () => choose(code, WOLF, { kind: 'wolf', targets: [0, 6] }));
    expect(await act(code, SEER, { type: 'inspect', target: 1 })).toBeNull();
    await refused(code, 'alreadyInspected', () => act(code, SEER, { type: 'inspect', target: 0 }));
  });

  it('of the Guard against the options', async () => {
    const code = await started(DEAL, { guardSelf: false, guardNoRepeat: true });
    await patch(code, (game) => (game.lastGuarded = 6));
    await refused(code, 'guardSelf', () => choose(code, GUARD, { kind: 'guard', target: GUARD }));
    await refused(code, 'guardRepeat', () => choose(code, GUARD, { kind: 'guard', target: 6 }));
    expect(await choose(code, GUARD, { kind: 'guard', target: 7 })).toBeNull();
  });

  it('of the Witch with a potion that is gone, or against the options', async () => {
    const used = await witchStep(6);
    await patch(used, (game) => (game.healLeft = game.poisonLeft = false));
    await refused(used, 'noHeal', () => choose(used, WITCH, { kind: 'witch', heal: 6, poison: null }));
    await refused(used, 'noPoison', () => choose(used, WITCH, { kind: 'witch', heal: null, poison: 1 }));

    const code = await witchStep(6, { witchBothPotions: false });
    await refused(code, 'noVictim', () => choose(code, WITCH, { kind: 'witch', heal: 7, poison: null }));
    await refused(code, 'badTarget', () => choose(code, WITCH, { kind: 'witch', heal: null, poison: WITCH }));
    await refused(code, 'onePotion', () => choose(code, WITCH, { kind: 'witch', heal: 6, poison: 1 }));
    const both = await witchStep(6);
    await refused(both, 'samePlayer', () => choose(both, WITCH, { kind: 'witch', heal: 6, poison: 6 }));

    const self = await witchStep(WITCH, { witchSelfHeal: 'off' });
    await refused(self, 'selfHeal', () => choose(self, WITCH, { kind: 'witch', heal: WITCH, poison: null }));
    const second = await witchStep(WITCH, { witchSelfHeal: 'first' });
    await patch(second, (game) => (game.night = 2));
    await refused(second, 'selfHeal', () => choose(second, WITCH, { kind: 'witch', heal: WITCH, poison: null }));
  });

  it('of a player who lost the vote, or who votes twice', async () => {
    const code = await started(DEAL);
    await patch(code, (game) => {
      game.players[6]!.canVote = false;
      game.phase = 'vote';
      game.poll = { round: 1, candidates: [0, 1, 2, 3, 4, 5, 6, 7], voters: [0, 1, 2, 3, 4, 5, 7], ballots: [] };
    });
    await refused(code, 'wrongActor', () => act(code, 6, { type: 'ballot', target: 1 }));
    expect(await act(code, 0, { type: 'ballot', target: 1 })).toBeNull();
    await refused(code, 'alreadySubmitted', () => act(code, 0, { type: 'ballot', target: 2 }));
    await patch(code, (game) => {
      game.phase = 'verdict';
      game.trial = { id: 1, totals: [], voters: [0, 1, 2, 3, 4, 5, 7], votes: [] };
    });
    await refused(code, 'wrongActor', () => act(code, 6, { type: 'judge', vote: 'die' }));
    expect(await act(code, 0, { type: 'judge', vote: 'die' })).toBeNull();
    await refused(code, 'alreadySubmitted', () => act(code, 0, { type: 'judge', vote: 'live' }));
  });

  it('of a wolf who bites a wolf', async () => {
    const code = await started(['werewolf', 'wolfCub', 'seer', ...Array<RoleId>(5).fill('villager')]);
    for (const targets of [[0], [1]]) {
      await refused(code, 'badTarget', () => act(code, 0, { type: 'wolfPick', targets }));
      await refused(code, 'badTarget', () => choose(code, 0, { kind: 'wolf', targets }));
    }
  });

  it('of wolves who bite a wolf without the whole pack: taken like any choice, but the wolf lives', async () => {
    for (const isComplete of [false, true]) {
      const code = await started(['werewolf', 'wolfCub', 'seer', ...Array<RoleId>(6).fill('villager')], { wolfBiteWolf: true });
      expect(await choose(code, 0, { kind: 'wolf', targets: [1] })).toBeNull();
      // The bitten wolf points at itself, but confirms only in the second game.
      expect(await act(code, 1, { type: 'wolfPick', targets: [1] })).toBeNull();
      if (isComplete) expect(await choose(code, 1, { kind: 'wolf', targets: [1] })).toBeNull();
      for (let i = 0; roomOf(code).game!.phase === 'night'; i++) {
        expect(i).toBeLessThan(3);
        vi.setSystemTime(roomOf(code).advanceFrom!);
        expect(await errorOf(0, { op: 'skip', code, step: roomOf(code).step })).toBeNull();
      }
      expect(roomOf(code).game!.players[1]!.alive).toBe(!isComplete);
    }
  });
});
