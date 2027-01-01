import { beforeEach, describe, expect, it } from 'vitest';
import { handleRequest } from '../server/handler';
import type { Room } from '../server/room';
import { ROLES, ROLE_IDS, TIMER_LIMITS, defaultRules, defaultTimers, isWolfRole } from '../src/engine';
import type { GameState, HouseRules, NightChoice, NightTask, PlayerId, RoleCounts, RoleId, Timers } from '../src/engine';
import { GRACE_MS, HOST_AWAY_MS } from '../src/online/protocol';
import type { RoomSettings, RoomView, SeatAction, SeatState } from '../src/online/protocol';
import { MemoryStore, seededRng } from './helpers';

/**
 * Every role, and every value of every option in "Luật & giờ", played with the requests that the phones send.
 * The tables below are complete by type: a new role, option or value without a test does not compile.
 */
let store: MemoryStore;
let clock: number;
let rng = seededRng(1);
beforeEach(() => {
  store = new MemoryStore();
  clock = 1_800_000_000_000;
  rng = seededRng(1);
});

const uid = (seat: number) => `uid-${seat}`;
const send = async (seat: number, body: unknown): Promise<string | null> => {
  const reply = await handleRequest({ store, now: () => clock, rng }, uid(seat), body);
  return reply.ok ? null : reply.error;
};
const accepted = async (seat: number, body: unknown) => expect(await send(seat, body)).toBeNull();

const roomOf = (code: string) => JSON.parse(store.node(code)!.server) as Room;
const gameOf = (code: string) => roomOf(code).game!;
const viewOf = (code: string) => JSON.parse(store.node(code)!.public) as RoomView;
const seatOf = (code: string, seat: number) => JSON.parse(store.node(code)!.secrets[uid(seat)]!) as SeatState;

async function patch(code: string, change: (game: GameState) => void): Promise<void> {
  const { room, etag } = await store.load(code);
  change(room!.game!);
  expect(await store.save(room!, etag)).toBe(true);
}

type Settings = Partial<Omit<RoomSettings, 'counts'>>;

function settingsOf(cards: RoleId[], { rules, ...more }: Omit<Settings, 'rules'> & { rules?: Partial<HouseRules> } = {}): RoomSettings {
  const counts = Object.fromEntries(ROLE_IDS.map((role) => [role, cards.filter((card) => card === role).length])) as RoleCounts;
  return {
    counts,
    rules: { ...defaultRules(), ...rules },
    timers: defaultTimers(),
    wolfTie: 'random',
    continueWithoutHost: false,
    keepAwake: true,
    nightWaitsForAll: false,
    showNightLabels: true,
    ...more,
  };
}

async function lobby(players: number): Promise<string> {
  const reply = await handleRequest({ store, now: () => clock, rng }, uid(0), { op: 'create', name: 'P0' });
  if (!reply.ok) throw new Error(reply.error);
  for (let i = 1; i < players; i++) await accepted(i, { op: 'join', code: reply.code, name: `P${i}` });
  for (let i = 0; i < players; i++) store.setPresence(reply.code!, `p${i + 1}`, true);
  return reply.code!;
}

/** A running game with `roles` by seat. */
async function started(roles: RoleId[], settings: Parameters<typeof settingsOf>[1] = {}, spares: RoleId[] = []): Promise<string> {
  const code = await lobby(roles.length);
  await accepted(0, { op: 'start', code, settings: settingsOf(roles, settings) });
  await patch(code, (game) => {
    game.players.forEach((player, seat) => (player.role = player.dealtRole = roles[seat]!));
    game.spares = spares;
  });
  return code;
}

/** Seat 0 is a Villager and the host, 1 the only wolf, `roles` start at 2, Villagers fill up to 9 seats. */
const table = (...roles: RoleId[]): RoleId[] => ['villager', 'werewolf', ...roles, ...Array<RoleId>(7 - roles.length).fill('villager')];
const ruled = (rules: Partial<HouseRules>, ...roles: RoleId[]) => started(table(...roles), { rules });
const [HOST, WOLF, A, B, V6, V7, V8] = [0, 1, 2, 3, 6, 7, 8];

const act = (code: string, seat: number, action: SeatAction) => send(seat, { op: 'act', code, step: viewOf(code).step, action });
const choose = (code: string, seat: number, choice: NightChoice) => act(code, seat, { type: 'night', choice });
const next = (code: string) => accepted(HOST, { op: 'next', code, step: viewOf(code).step });
const skip = (code: string) => accepted(HOST, { op: 'skip', code, step: viewOf(code).step });
async function timeUp(code: string): Promise<void> {
  const { deadline, step } = viewOf(code);
  clock = Math.max(clock, deadline! + GRACE_MS + 1);
  await accepted(1, { op: 'tick', code, step });
}

const wolf = (...targets: PlayerId[]): NightChoice => ({ kind: 'wolf', targets });
const guard = (target: PlayerId | null): NightChoice => ({ kind: 'guard', target });
const hunter = (target: PlayerId | null): NightChoice => ({ kind: 'hunter', target });
const witch = (heal: PlayerId | null, poison: PlayerId | null = null): NightChoice => ({ kind: 'witch', heal, poison });

type Moves = [seat: number, choice: NightChoice][];

const taskOf = (code: string, seat: number): NightTask => {
  const { view } = seatOf(code, seat);
  if (view.kind !== 'night') throw new Error(`seat ${seat} has no night turn`);
  return view.task;
};

/** Plays the steps of the night with every move in the step of its role, up to `until` or to the morning. */
async function night(code: string, moves: Moves = [], until?: string): Promise<void> {
  const left = [...moves];
  while (viewOf(code).game!.phase === 'night' && viewOf(code).game!.nightRound!.kind !== until) {
    for (const move of [...left]) {
      const [seat, choice] = move;
      if (taskOf(code, seat).kind !== choice.kind) continue;
      expect([choice.kind, await choose(code, seat, choice)]).toEqual([choice.kind, null]);
      left.splice(left.indexOf(move), 1);
    }
    await timeUp(code);
  }
  expect(left).toEqual([]);
}

/** Goes on by day without a vote until `isDone`. */
async function day(code: string, isDone: (phase: string) => boolean): Promise<void> {
  for (let steps = 0; !isDone(viewOf(code).game!.phase); steps++) {
    expect(steps).toBeLessThan(20);
    const { phase } = viewOf(code).game!;
    if (phase === 'dawn' || phase === 'result' || phase === 'discussion') await next(code);
    else await skip(code);
  }
}
const toNight = (code: string) => day(code, (phase) => phase === 'night');

/** Everybody brings `target` to the gallows and votes for the death. */
async function hang(code: string, target: PlayerId): Promise<void> {
  await day(code, (phase) => phase === 'vote');
  const voters = () => viewOf(code).players.map((_, seat) => seat).filter((seat) => seatOf(code, seat).view.kind !== 'none');
  for (const seat of voters()) expect(await act(code, seat, { type: 'ballot', target })).toBeNull();
  await day(code, (phase) => phase === 'verdict');
  for (const seat of voters()) {
    const { view } = seatOf(code, seat);
    expect(await act(code, seat, { type: 'judge', vote: view.kind === 'verdict' && view.canDie ? 'die' : 'skip' })).toBeNull();
  }
}

const dead = (code: string) => gameOf(code).players.filter(({ alive }) => !alive).map(({ id }) => id);
const phase = (code: string) => viewOf(code).game!.phase;
const winner = (code: string) => viewOf(code).game!.ending?.winner ?? null;

describe('every role', () => {
  const PLAYED: Record<RoleId, [what: string, play: () => Promise<void>]> = {
    villager: ['has no action at night, and wins with the village', async () => {
      const code = await ruled({});
      expect(taskOf(code, V6)).toEqual({ kind: 'idle' });
      expect(await choose(code, V6, guard(V7))).not.toBeNull();
      await night(code);
      await hang(code, WOLF);
      expect([phase(code), winner(code)]).toEqual(['end', 'village']);
    }],
    werewolf: ['bites one player a night, and wins at parity', async () => {
      const code = await started(['villager', 'werewolf', 'villager', 'villager']);
      await night(code, [[WOLF, wolf(A)]]);
      expect([dead(code), phase(code)]).toEqual([[A], 'dawn']);
      await hang(code, B);
      expect([phase(code), winner(code)]).toEqual(['end', 'wolf']);
    }],
    wolfCub: ['hunts with the pack, and its death gives two bites', async () => {
      const code = await ruled({}, 'wolfCub');
      expect(taskOf(code, A)).toMatchObject({ kind: 'wolf', pack: [WOLF] });
      await night(code, [[WOLF, wolf(V6)], [A, wolf(V6)]]);
      await hang(code, A);
      await toNight(code);
      await night(code, [[WOLF, wolf(V7, V8)]]);
      expect(dead(code)).toEqual([A, V6, V7, V8]);
    }],
    seer: ['learns whether one player is a wolf', async () => {
      const code = await ruled({}, 'seer');
      expect(await act(code, A, { type: 'inspect', target: WOLF })).toBeNull();
      expect(taskOf(code, A)).toMatchObject({ kind: 'seer', inspected: { id: WOLF, isWolf: true } });
      expect(await act(code, A, { type: 'inspect', target: V6 })).toBe('alreadyInspected');
    }],
    apprentice: ['becomes the Seer in the night after the death', async () => {
      const code = await ruled({}, 'seer', 'apprentice');
      expect(taskOf(code, B).kind).toBe('idle');
      await night(code, [[WOLF, wolf(A)]]);
      await toNight(code);
      expect(taskOf(code, B).kind).toBe('seer');
    }],
    guard: ['saves the covered player from the bite', async () => {
      const code = await ruled({}, 'guard');
      await night(code, [[A, guard(V6)], [WOLF, wolf(V6)]]);
      expect(dead(code)).toEqual([]);
    }],
    witch: ['heals the victim and poisons, each potion once', async () => {
      const code = await ruled({}, 'witch');
      await night(code, [[WOLF, wolf(V6)], [A, witch(V6, V7)]]);
      expect(dead(code)).toEqual([V7]);
      await toNight(code);
      await night(code, [[WOLF, wolf(V6)]], 'witch');
      expect(await choose(code, A, witch(V6))).toBe('noHeal');
      expect(await choose(code, A, witch(null, V8))).toBe('noPoison');
    }],
    hunter: ['takes the picked player along', async () => {
      const code = await ruled({}, 'hunter');
      await night(code, [[A, hunter(V7)], [WOLF, wolf(A)]]);
      expect(dead(code)).toEqual([A, V7]);
    }],
    cupid: ['makes a couple that dies together', async () => {
      const code = await ruled({}, 'cupid');
      await night(code, [[A, { kind: 'cupid', pair: [V6, V7] }], [WOLF, wolf(V6)]]);
      expect(dead(code)).toEqual([V6, V7]);
    }],
    elder: ['survives the first bite only', async () => {
      const code = await ruled({}, 'elder');
      await night(code, [[WOLF, wolf(A)]]);
      expect(dead(code)).toEqual([]);
      await toNight(code);
      await night(code, [[WOLF, wolf(A)]]);
      expect(dead(code)).toEqual([A]);
    }],
    fool: ['survives the first hanging and shows the card', async () => {
      const code = await ruled({}, 'fool');
      await night(code);
      await hang(code, A);
      expect([dead(code), gameOf(code).players[A]!.revealed]).toEqual([[], true]);
    }],
    thief: ['swaps for a spare card and plays it the same night', async () => {
      const code = await started(table('thief'), {}, ['seer', 'villager']);
      await night(code, [[A, { kind: 'thief', card: 0 }]], 'main');
      expect(taskOf(code, A).kind).toBe('seer');
    }],
    tanner: ['wins when hanged', async () => {
      const code = await ruled({}, 'tanner');
      await night(code);
      await hang(code, A);
      expect([phase(code), winner(code)]).toEqual(['end', 'tanner']);
    }],
    cursed: ['turns into a wolf when bitten', async () => {
      const code = await ruled({}, 'cursed');
      await night(code, [[WOLF, wolf(A)]]);
      expect(dead(code)).toEqual([]);
      await toNight(code);
      expect(taskOf(code, A)).toMatchObject({ kind: 'wolf', pack: [WOLF] });
    }],
    diseased: ['blocks the bite of the next night when bitten', async () => {
      const code = await ruled({}, 'diseased');
      await night(code, [[WOLF, wolf(A)]]);
      await toNight(code);
      expect(await choose(code, WOLF, wolf(V6))).not.toBeNull();
      await night(code);
      expect(dead(code)).toEqual([A]);
      await toNight(code);
      expect(gameOf(code).biteLimit).toBe(1);
    }],
  };
  it.each(ROLE_IDS.map((role) => [ROLES[role].name, PLAYED[role][0], PLAYED[role][1]] as const))('%s: %s', async (_name, _what, play) => {
    await play();
  });
});

/** One test for each value of each option. */
type Values<T> = { [K in keyof T]-?: Record<`${T[K] & (string | number | boolean)}`, () => Promise<void>> };
const testsOf = (options: Record<string, Record<string, () => Promise<void>>>) =>
  Object.entries(options).flatMap(([option, values]) => Object.entries(values).map(([value, play]) => [option, value, play] as const));

describe('every house rule', () => {
  const afterDawn = async (mayor: boolean, expected: string) => {
    const code = await ruled({ mayor });
    await night(code);
    await next(code);
    expect(phase(code)).toBe(expected);
  };
  const guards = async (rules: Partial<HouseRules>, nights: PlayerId[], error: string | null) => {
    const code = await ruled(rules, 'guard');
    for (const target of nights.slice(0, -1)) {
      await night(code, [[A, guard(target)]]);
      await toNight(code);
    }
    expect(await choose(code, A, guard(nights.at(-1)!))).toBe(error);
  };
  const withoutHeal = async (witchHideVictim: boolean, victims: PlayerId[]) => {
    const code = await ruled({ witchHideVictim }, 'witch');
    await night(code, [[WOLF, wolf(V6)], [A, witch(V6)]]);
    await toNight(code);
    await night(code, [[WOLF, wolf(V7)]], 'witch');
    expect(taskOf(code, A)).toMatchObject({ victims, victimHidden: witchHideVictim });
  };
  const withoutPotions = async (witchSkipEmpty: boolean, kind: NightTask['kind']) => {
    const code = await ruled({ witchSkipEmpty }, 'witch');
    await patch(code, (game) => Object.assign(game, { healLeft: false, poisonLeft: false }));
    await night(code, [], 'witch');
    expect(taskOf(code, A).kind).toBe(kind);
  };
  const healsHerself = async (witchSelfHeal: HouseRules['witchSelfHeal'], first: string | null, second: string | null) => {
    const code = await ruled({ witchSelfHeal }, 'witch');
    await night(code, [[WOLF, wolf(A)]], 'witch');
    expect(await choose(code, A, witch(A))).toBe(first);
    // Undone, to try again in the second night.
    expect(await choose(code, A, witch(null))).toBeNull();
    await patch(code, (game) => (game.nightData.bites = []));
    await night(code);
    await toNight(code);
    await night(code, [[WOLF, wolf(A)]], 'witch');
    expect(await choose(code, A, witch(A))).toBe(second);
  };
  const bothPotions = async (witchBothPotions: boolean, error: string | null) => {
    const code = await ruled({ witchBothPotions }, 'witch');
    await night(code, [[WOLF, wolf(V6)]], 'witch');
    expect(await choose(code, A, witch(V6, V7))).toBe(error);
  };
  const shownFool = async (fool: HouseRules['fool'], canVote: boolean) => {
    const code = await ruled({ fool }, 'fool');
    await night(code);
    await hang(code, A);
    await toNight(code);
    await night(code);
    await day(code, (now) => now === 'vote');
    expect(seatOf(code, A).view.kind === 'ballot').toBe(canVote);
  };
  const hangedTanner = async (tanner: HouseRules['tanner'], end: string, sideWinners: PlayerId[]) => {
    const code = await ruled({ tanner }, 'tanner');
    await night(code);
    await hang(code, A);
    expect([phase(code), gameOf(code).sideWinners]).toEqual([end, sideWinners]);
  };
  const bitesForElder = async (elderArmour: HouseRules['elderArmour']) => {
    const code = await ruled({ elderArmour }, 'elder');
    for (let bite = 1; bite <= elderArmour + 1; bite++) {
      expect(dead(code)).toEqual([]);
      await toNight(code);
      await night(code, [[WOLF, wolf(A)]]);
    }
    expect(dead(code)).toEqual([A]);
  };
  const poisonedHunter = async (hunterAlwaysShoots: boolean, deaths: PlayerId[]) => {
    const code = await ruled({ hunterAlwaysShoots }, 'hunter', 'witch');
    await night(code, [[A, hunter(V7)], [B, witch(null, A)]]);
    expect(dead(code)).toEqual(deaths);
  };
  const hangedHunter = async (hunterLynch: boolean, deaths: PlayerId[]) => {
    const code = await ruled({ hunterLynch }, 'hunter');
    await night(code, [[A, hunter(V7)]]);
    await hang(code, A);
    expect(dead(code)).toEqual(deaths);
  };
  const deadSpeaks = async (nightLastWords: boolean, expected: string) => {
    const code = await ruled({ nightLastWords });
    await night(code, [[WOLF, wolf(V6)]]);
    await next(code);
    expect(phase(code)).toBe(expected);
  };
  const bittenMayor = async (mayorSuccessor: boolean, expected: string) => {
    const code = await ruled({ mayor: true, mayorSuccessor });
    await night(code);
    // Day 1 opens with the election.
    await toNight(code);
    await patch(code, (game) => (game.mayorId = V6));
    await night(code, [[WOLF, wolf(V6)]]);
    await next(code);
    expect([phase(code), gameOf(code).mayorId]).toEqual([expected, null]);
  };
  const oneToOne = async (wolfWin: HouseRules['wolfWin'], expected: string, won: string | null) => {
    const code = await started(['villager', 'werewolf', 'villager', 'villager'], { rules: { wolfWin } });
    await night(code, [[WOLF, wolf(A)]]);
    await hang(code, B);
    expect([phase(code), winner(code)]).toEqual([expected, won]);
  };
  const biteMate = async (wolfBiteWolf: boolean, error: string | null, deaths: PlayerId[]) => {
    const code = await ruled({ wolfBiteWolf }, 'wolfCub');
    for (const seat of [WOLF, A]) expect(await choose(code, seat, wolf(A))).toBe(error);
    await night(code);
    expect(dead(code)).toEqual(deaths);
  };
  const noBite = async (wolfMustBite: boolean, deaths: number) => {
    const code = await ruled({ wolfMustBite });
    await night(code, [[WOLF, wolf()]]);
    expect(dead(code)).toHaveLength(deaths);
    expect(dead(code)).not.toContain(WOLF);
  };
  const cubAndDiseased = async (diseasedCub: HouseRules['diseasedCub'], limit: number) => {
    const code = await ruled({ diseasedCub }, 'wolfCub', 'diseased');
    await night(code, [[WOLF, wolf(B)], [A, wolf(B)]]);
    await hang(code, A);
    await toNight(code);
    expect(taskOf(code, WOLF)).toMatchObject({ limit, cubLost: limit === 1, cubDied: true });
  };

  const RULES: Values<HouseRules> = {
    mayor: { true: () => afterDawn(true, 'election'), false: () => afterDawn(false, 'discussion') },
    guardSelf: { true: () => guards({ guardSelf: true }, [A], null), false: () => guards({ guardSelf: false }, [A], 'guardSelf') },
    guardNoRepeat: {
      true: () => guards({ guardNoRepeat: true }, [V6, V6], 'guardRepeat'),
      false: () => guards({ guardNoRepeat: false }, [V6, V6], null),
    },
    witchHideVictim: { true: () => withoutHeal(true, []), false: () => withoutHeal(false, [V7]) },
    witchSkipEmpty: { true: () => withoutPotions(true, 'idle'), false: () => withoutPotions(false, 'witch') },
    witchSelfHeal: {
      off: () => healsHerself('off', 'selfHeal', 'selfHeal'),
      first: () => healsHerself('first', null, 'selfHeal'),
      always: () => healsHerself('always', null, null),
    },
    witchBothPotions: { true: () => bothPotions(true, null), false: () => bothPotions(false, 'onePotion') },
    fool: {
      noVote: () => shownFool('noVote', false),
      noMayor: () => shownFool('noMayor', true),
      win: async () => {
        const code = await ruled({ fool: 'win' }, 'fool');
        await night(code);
        await hang(code, A);
        expect([phase(code), winner(code)]).toEqual(['end', 'fool']);
      },
    },
    tanner: { end: () => hangedTanner('end', 'end', []), side: () => hangedTanner('side', 'result', [A]) },
    elderArmour: { 1: () => bitesForElder(1), 2: () => bitesForElder(2) },
    hunterAlwaysShoots: { true: () => poisonedHunter(true, [A, V7]), false: () => poisonedHunter(false, [A]) },
    hunterLynch: { true: () => hangedHunter(true, [A, V7]), false: () => hangedHunter(false, [A]) },
    nightLastWords: { true: () => deadSpeaks(true, 'lastWords'), false: () => deadSpeaks(false, 'discussion') },
    mayorSuccessor: { true: () => bittenMayor(true, 'successor'), false: () => bittenMayor(false, 'discussion') },
    wolfWin: { parity: () => oneToOne('parity', 'end', 'wolf'), wipe: () => oneToOne('wipe', 'result', null) },
    wolfBiteWolf: { true: () => biteMate(true, null, [A]), false: () => biteMate(false, 'badTarget', []) },
    wolfMustBite: { true: () => noBite(true, 1), false: () => noBite(false, 0) },
    diseasedCub: { block: () => cubAndDiseased('block', 0), cubOnly: () => cubAndDiseased('cubOnly', 1) },
  };
  it.each(testsOf(RULES))('%s = %s', async (_option, _value, play) => {
    await play();
  });
});

describe('every room setting', () => {
  const tie = async (wolfTie: RoomSettings['wolfTie'], deaths: number) => {
    const code = await started(table('werewolf'), { wolfTie });
    await night(code, [[WOLF, wolf(V6)], [A, wolf(V7)]]);
    expect(dead(code)).toHaveLength(deaths);
  };
  const withoutHost = async (continueWithoutHost: boolean, error: string | null) => {
    const code = await started(table(), { continueWithoutHost });
    await night(code);
    store.setPresence(code, 'p1', clock);
    clock += HOST_AWAY_MS + 1;
    expect(await send(1, { op: 'next', code, step: viewOf(code).step })).toBe(error);
  };
  // The wake lock itself belongs to the browser, see "screen wake lock" in online-ui.test.tsx.
  const awake = async (keepAwake: boolean) => expect(viewOf(await started(table(), { keepAwake })).settings.keepAwake).toBe(keepAwake);
  const waits = async (nightWaitsForAll: boolean) => {
    const code = await started(table(), { nightWaitsForAll });
    expect(viewOf(code).deadline === null).toBe(nightWaitsForAll);
  };
  // The labels themselves are drawn by the phone, see "the labels of the night" in online-ui.test.tsx.
  const labels = async (showNightLabels: boolean) =>
    expect(viewOf(await started(table(), { showNightLabels })).settings.showNightLabels).toBe(showNightLabels);
  const SETTINGS: Values<Omit<RoomSettings, 'counts' | 'rules' | 'timers'>> = {
    wolfTie: { random: () => tie('random', 1), none: () => tie('none', 0) },
    continueWithoutHost: { true: () => withoutHost(true, null), false: () => withoutHost(false, 'notHost') },
    keepAwake: { true: () => awake(true), false: () => awake(false) },
    nightWaitsForAll: { true: () => waits(true), false: () => waits(false) },
    showNightLabels: { true: () => labels(true), false: () => labels(false) },
  };
  it.each(testsOf(SETTINGS))('%s = %s', async (_option, _value, play) => {
    await play();
  });

  it('counts: the suggestion for the group, or the own deck', async () => {
    const code = await lobby(8);
    await accepted(HOST, { op: 'start', code, settings: { ...settingsOf([]), counts: null } });
    expect(gameOf(code).players.filter(({ role }) => isWolfRole(role)).length).toBeGreaterThan(0);
    const own = await started(table('tanner'));
    expect(viewOf(own).game!.roles).toContain('tanner');
  });

  const STEPS: Record<Exclude<keyof Timers, 'fakeWait'>, (code: string) => Promise<void>> = {
    night: async () => undefined,
    discussion: async (code) => {
      await night(code);
      await next(code);
    },
    vote: async (code) => {
      await night(code);
      await day(code, (now) => now === 'vote');
    },
  };
  const limits = (Object.keys(TIMER_LIMITS) as (keyof Timers)[]).flatMap((timer) =>
    (['min', 'max'] as const).map((edge) => [timer, edge] as const),
  );
  it.each(limits)('timers.%s: the %simum counts, and one second beyond is refused', async (timer, edge) => {
    const seconds = TIMER_LIMITS[timer][edge];
    const timed = (value: number) => ({ timers: { ...defaultTimers(), [timer]: value } });
    const code = await started(table(), timed(seconds));
    // `fakeWait` belongs to the game on one device; a room only keeps the number.
    if (timer !== 'fakeWait') {
      await STEPS[timer](code);
      expect(viewOf(code).deadline! - clock).toBe(seconds * 1000);
    }
    const other = await lobby(9);
    const beyond = seconds + (edge === 'min' ? -1 : 1);
    expect(await send(HOST, { op: 'start', code: other, settings: settingsOf(table(), timed(beyond)) })).toBe('badSetup');
  });
});

describe('roles and options together', () => {
  it('Guard and Witch: a covered victim is not shown and needs no potion, but poison goes through', async () => {
    const code = await ruled({}, 'guard', 'witch');
    await night(code, [[A, guard(V6)], [WOLF, wolf(V6)]], 'witch');
    expect(taskOf(code, B)).toMatchObject({ victims: [] });
    expect(await choose(code, B, witch(V6))).toBe('noVictim');
    await night(code, [[B, witch(null, V6)]]);
    expect(dead(code)).toEqual([V6]);
  });

  it.each([['block', []], ['cubOnly', [V7]]] as const)('Wolf Cub and Diseased, "%s": the hanged Cub gives no second bite', async (diseasedCub, bitten) => {
    const code = await ruled({ diseasedCub, wolfMustBite: true }, 'wolfCub', 'diseased');
    await night(code, [[WOLF, wolf(B)], [A, wolf(B)]]);
    await hang(code, A);
    await toNight(code);
    expect(taskOf(code, WOLF)).toMatchObject({ limit: bitten.length, cubDied: true });
    if (bitten.length > 0) expect(await choose(code, WOLF, wolf(V7, V8))).toBe('badTarget');
    await night(code, [[WOLF, wolf(...bitten)]]);
    expect(dead(code)).toEqual([A, B, ...bitten]);
    await toNight(code);
    expect(taskOf(code, WOLF)).toMatchObject({ limit: 1, cubDied: false });
  });

  it('Diseased without the Wolf Cub: no bite with "cubOnly" either', async () => {
    const code = await ruled({ diseasedCub: 'cubOnly' }, 'diseased');
    await night(code, [[WOLF, wolf(A)]]);
    await toNight(code);
    expect(taskOf(code, WOLF)).toMatchObject({ limit: 0, cubLost: false, cubDied: false });
  });

  it('Cupid and the gallows: the lover follows, and only then the winner is looked for', async () => {
    const code = await ruled({}, 'cupid');
    await night(code, [[A, { kind: 'cupid', pair: [WOLF, V6] }]]);
    await hang(code, V6);
    expect([dead(code), phase(code), winner(code)]).toEqual([[WOLF, V6], 'end', 'village']);
  });

  it('Hunter and poison: bitten and poisoned counts as bitten, so he shoots with every rule', async () => {
    const code = await ruled({ hunterAlwaysShoots: false }, 'hunter', 'witch');
    await night(code, [[A, hunter(V7)], [WOLF, wolf(A)], [B, witch(null, A)]]);
    expect(dead(code)).toEqual([A, V7]);
  });

  it('Cursed and poison: dies and does not turn', async () => {
    const code = await ruled({}, 'cursed', 'witch');
    await night(code, [[WOLF, wolf(A)], [B, witch(null, A)]]);
    expect(dead(code)).toEqual([A]);
    expect(gameOf(code).players[A]!.role).toBe('cursed');
  });

  it('a bitten wolf is saved by the Guard and by the Witch', async () => {
    const pack: Moves = [[WOLF, wolf(A)], [A, wolf(A)]];
    const covered = await ruled({ wolfBiteWolf: true }, 'wolfCub', 'guard');
    await night(covered, [[B, guard(A)], ...pack]);
    expect(dead(covered)).toEqual([]);
    const healed = await ruled({ wolfBiteWolf: true }, 'wolfCub', 'witch');
    await night(healed, [...pack, [B, witch(A)]]);
    expect(dead(healed)).toEqual([]);
  });

  it('a chain of deaths is finished before the winner is looked for', async () => {
    // After the bite alone the wolf would have parity.
    const code = await started(['villager', 'werewolf', 'villager', 'villager']);
    await patch(code, (game) => {
      game.players[WOLF]!.loverId = A;
      game.players[A]!.loverId = WOLF;
    });
    await night(code, [[WOLF, wolf(B)]]);
    await toNight(code);
    await night(code, [[WOLF, wolf(A)]]);
    expect([dead(code), phase(code), winner(code)]).toEqual([[WOLF, A, B], 'end', 'village']);
  });
});

describe('the approved table: whom an unsettled pack bites', () => {
  const PACK = table('werewolf', 'werewolf');
  /** Picks of the seats 1, 2, 3. Then the names that may die, with "must bite" off and on. */
  type Row = [name: string, picks: PlayerId[][], blocked: boolean, off: PlayerId[], on: PlayerId[]];
  const NOBODY_ELSE = [HOST, 4, 5, V6, V7, V8];
  const ROWS: Row[] = [
    ['the most targeted name', [[V6], [V6], [V7]], false, [V6], [V6]],
    ['a tie, with "none" set in the room', [[V6], [V7]], false, [], [V6, V7]],
    ['no pick at all', [], false, [], NOBODY_ELSE],
    ['a night blocked by the Diseased', [], true, [], []],
  ];
  const cases = ROWS.flatMap(([name, picks, blocked, off, on]) =>
    (['skip', 'time'] as const).flatMap((by) => [[name, by, false, picks, blocked, off] as const, [name, by, true, picks, blocked, on] as const]),
  );
  it.each(cases)('%s, ended by the %s, must bite: %s', async (_name, by, wolfMustBite, picks, blocked, allowed) => {
    const code = await started(PACK, { wolfTie: 'none', nightWaitsForAll: by === 'skip', rules: { wolfMustBite } });
    if (blocked) await patch(code, (game) => (game.biteLimit = 0));
    for (const [i, targets] of picks.entries()) expect(await act(code, i + 1, { type: 'wolfPick', targets })).toBeNull();
    if (by === 'time') await timeUp(code);
    else {
      clock = roomOf(code).advanceFrom!;
      await skip(code);
    }
    expect(phase(code)).toBe('dawn');
    expect(dead(code)).toHaveLength(Math.min(allowed.length, 1));
    for (const id of dead(code)) expect(allowed).toContain(id);
  });
});
