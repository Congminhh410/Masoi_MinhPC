import { describe, expect, it } from 'vitest';
import { applyAction, createGame, defaultRules, defaultTimers, nightDeaths, packSettled, privateView, publicView, rankWolfVotes, resolveWolfVotes, ROLE_IDS, rolesInGame, settleBites, upgradeState } from '../src/engine';
import type {
  Action,
  ActionError,
  DeathCause,
  GameState,
  HouseRules,
  JudgeVote,
  NightChoice,
  NightTask,
  PackVote,
  PlayerId,
  RoleCounts,
  RoleId,
} from '../src/engine';
import { seededRng } from './helpers';

const rng = seededRng(42);

interface Moves {
  thief?: 0 | 1 | null;
  cupid?: [PlayerId, PlayerId];
  guard?: PlayerId;
  /** One target for the pack, or one per living wolf in seat order. */
  wolf?: PlayerId | (PlayerId | null)[];
  /** All targets of the pack, for a night with two bites. */
  bites?: PlayerId[];
  seer?: PlayerId;
  hunter?: PlayerId;
  /** true: the first victim. */
  heal?: boolean | PlayerId;
  poison?: PlayerId;
}

function must(state: GameState, action: Action): GameState {
  const result = applyAction(state, action, rng);
  if (!result.ok) throw new Error(`${action.type} rejected: ${result.error}`);
  return result.state;
}

function errorOf(state: GameState, action: Action): ActionError | null {
  const result = applyAction(state, action, rng);
  return result.ok ? null : result.error;
}

/** A game at the start of night 1 with known roles by seat. It has a Mayor unless `rules` says otherwise. */
function started(roles: RoleId[], rules: Partial<HouseRules> = {}, spares: RoleId[] = []): GameState {
  const counts = Object.fromEntries(ROLE_IDS.map((role) => [role, 0])) as RoleCounts;
  for (const role of roles) counts[role] += 1;
  const names = roles.map((_, i) => `P${i}`);
  const game = createGame({ names, counts, rules: { ...defaultRules(), mayor: true, ...rules }, timers: defaultTimers() }, rng);
  if (!game.ok) throw new Error(JSON.stringify(game.errors));
  game.state.players.forEach((player, i) => {
    player.role = roles[i]!;
    player.dealtRole = roles[i]!;
  });
  if (counts.thief > 0) game.state.spares = spares;
  return game.state;
}

function taskOf(state: GameState, id: PlayerId): NightTask {
  const view = privateView(state, id);
  if (view.kind !== 'night') throw new Error(`no night view, phase ${state.phase}`);
  return view.task;
}

function choiceFor(task: NightTask, moves: Moves, wolfIndex: number): NightChoice {
  switch (task.kind) {
    case 'thief':
      return { kind: 'thief', card: moves.thief ?? null };
    case 'cupid':
      return { kind: 'cupid', pair: moves.cupid ?? [task.targets[0]!, task.targets[1]!] };
    case 'guard':
      return { kind: 'guard', target: moves.guard ?? null };
    case 'wolf': {
      const target = Array.isArray(moves.wolf) ? moves.wolf[wolfIndex]! : (moves.wolf ?? null);
      return { kind: 'wolf', targets: moves.bites ?? (target === null ? [] : [target]) };
    }
    case 'hunter':
      return { kind: 'hunter', target: moves.hunter ?? null };
    case 'witch': {
      const heal = moves.heal === true ? task.victims[0]! : moves.heal === false ? null : (moves.heal ?? null);
      return { kind: 'witch', heal, poison: moves.poison ?? null };
    }
    default:
      return { kind: task.kind };
  }
}

function playRound(start: GameState, moves: Moves = {}): GameState {
  let state = start;
  let wolfIndex = 0;
  for (const { id } of start.players) {
    if (start.submitted.includes(id)) continue;
    const task = taskOf(state, id);
    if (task.kind === 'seer' && moves.seer !== undefined) {
      state = must(state, { type: 'inspect', actorId: id, target: moves.seer });
    }
    state = must(state, { type: 'night', actorId: id, choice: choiceFor(task, moves, wolfIndex) });
    if (task.kind === 'wolf') wolfIndex += 1;
  }
  return state;
}

function playNight(start: GameState, moves: Moves = {}): GameState {
  let state = start;
  while (state.phase === 'night') state = playRound(state, moves);
  return state;
}

/** Plays rounds until the wanted one starts. */
function toRound(start: GameState, kind: string, moves: Moves = {}): GameState {
  let state = start;
  while (publicView(state).nightRound!.kind !== kind) state = playRound(state, moves);
  return state;
}

const next = (state: GameState): GameState =>
  must(state, { type: 'continue', actorId: 0, from: state.phase as Extract<Action, { type: 'continue' }>['from'] });

/** Leaves the count of a vote and, if there is one, the fate after it. */
function leaveResult(start: GameState): GameState {
  const state = next(start);
  return state.phase === 'result' ? next(state) : state;
}

const deadIds = (state: GameState) => state.players.filter((p) => !p.alive).map((p) => p.id);

/** Every voter votes for `target` when allowed, otherwise blank. */
function nominateAll(start: GameState, target: PlayerId | null | ((voter: PlayerId) => PlayerId | null)): GameState {
  let state = start;
  while (state.phase === 'election' || state.phase === 'vote') {
    const voter = publicView(state).waitingFor[0]!;
    let choice = typeof target === 'function' ? target(voter) : target;
    if (state.phase === 'vote' && choice !== null && state.players[voter]!.loverId === choice) choice = null;
    state = must(state, { type: 'ballot', actorId: voter, target: choice });
  }
  return state;
}

/** The verdict on the player on the gallows. */
function judgeAll(start: GameState, vote: (voter: PlayerId) => JudgeVote): GameState {
  let state = start.phase === 'gallows' ? next(start) : start;
  while (state.phase === 'verdict') {
    const actorId = publicView(state).waitingFor[0]!;
    state = must(state, { type: 'judge', actorId, vote: vote(actorId) });
  }
  return state;
}

/** An election, or a lynch up to its result: everybody who may do so condemns the nominated player. */
function voteAll(start: GameState, target: Parameters<typeof nominateAll>[1]): GameState {
  const state = nominateAll(start, target);
  const { trial } = state;
  return state.phase === 'gallows' ? judgeAll(state, (voter) => (state.players[voter]!.loverId === trial!.id ? 'skip' : 'die')) : state;
}

/** For a step that must not draw a random number. */
const noRng = (): number => {
  throw new Error('unexpected random draw');
};

const nameHeir = (state: GameState, target: PlayerId | null): GameState =>
  must(state, { type: 'heir', actorId: state.heirFrom!, target });

const heirsOf = (state: GameState): PlayerId[] => {
  const view = privateView(state, state.heirFrom!);
  if (view.kind !== 'successor') throw new Error('no successor turn');
  return view.heirs;
};

/** Leaves announcements, last words and the choice of a successor (the lowest seat) until something else starts. */
function settle(start: GameState): GameState {
  let state = start;
  while (state.phase === 'dawn' || state.phase === 'lastWords' || state.phase === 'result' || state.phase === 'successor') {
    state = state.phase === 'successor' ? nameHeir(state, heirsOf(state)[0]!) : next(state);
  }
  return state;
}

const causeOf = (state: GameState, id: PlayerId) =>
  state.log.find((entry) => entry.key === 'died' && entry.params.id === id)?.params.cause as DeathCause | undefined;

/** Runs from dawn to the lynch vote. `mayor` wins the election. */
function toVote(start: GameState, mayor: PlayerId): GameState {
  let state = start;
  while (state.phase !== 'vote') {
    if (state.phase === 'election') state = voteAll(state, mayor);
    else if (state.phase === 'discussion') state = next(state);
    else state = settle(state);
  }
  return state;
}

function toNight(start: GameState): GameState {
  let state = start;
  if (state.phase !== 'vote') state = toVote(state, 0);
  state = next(voteAll(state, null));
  expect(state.phase).toBe('night');
  return state;
}

const BASE: RoleId[] = ['werewolf', 'werewolf', 'seer', 'guard', 'witch', 'hunter', 'villager', 'villager', 'villager'];
const [W1, W2, SEER, GUARD, WITCH, HUNTER, V1, V2, V3] = [0, 1, 2, 3, 4, 5, 6, 7, 8];

describe('night order (§2B)', () => {
  it('runs thief, cupid, main, witch on night 1 and only main, witch later', () => {
    const roles: RoleId[] = ['werewolf', 'thief', 'cupid', 'witch', 'villager', 'villager', 'villager'];
    let state = started(roles, {}, ['villager', 'villager']);
    expect(state.rounds).toEqual(['thief', 'cupid', 'main', 'witch']);
    state = toNight(playNight(state, { cupid: [4, 5] }));
    expect(state.rounds).toEqual(['main', 'witch']);
  });

  it('keeps the rounds of a role that is dead or lies in the spares', () => {
    const roles: RoleId[] = ['werewolf', 'thief', 'cupid', 'witch', 'villager', 'villager', 'villager'];
    const state = started(roles, {}, ['villager', 'villager']);
    state.players[2]!.role = 'villager';
    state.players[3]!.role = 'villager';
    expect(state.rounds).toEqual(['thief', 'cupid', 'main', 'witch']);
    const later = toNight(playNight(state));
    later.players[3]!.alive = false;
    expect(later.rounds).toEqual(['main', 'witch']);
  });

  it('skips the rounds of roles that are not in the deck', () => {
    expect(started(['werewolf', 'seer', 'villager', 'villager']).rounds).toEqual(['main']);
  });

  it('closes a round only when every player, dead or alive, has submitted', () => {
    let state = toNight(playNight(started(BASE), { wolf: V1 }));
    expect(deadIds(state)).toEqual([V1]);
    for (let id = 0; id < 8; id++) {
      expect(publicView(state).waitingFor[0]).toBe(id);
      const choice = choiceFor(taskOf(state, id), {}, 0);
      state = must(state, { type: 'night', actorId: id, choice });
      expect(state.roundIndex).toBe(0);
    }
    state = must(state, { type: 'night', actorId: 8, choice: { kind: 'idle' } });
    expect(publicView(state).nightRound?.kind).toBe('witch');
  });

  it('tells the lovers about each other in the main round of night 1 only', () => {
    const roles: RoleId[] = ['werewolf', 'cupid', 'villager', 'villager', 'villager', 'villager'];
    let state = started(roles);
    expect(privateView(state, 2)).toMatchObject({ loverId: null });
    state = toRound(state, 'main', { cupid: [2, 3] });
    expect(privateView(state, 2)).toMatchObject({ loverId: 3 });
    expect(privateView(state, 3)).toMatchObject({ loverId: 2 });
    expect(privateView(state, 4)).toMatchObject({ loverId: null });
    state = toNight(playNight(state));
    expect(privateView(state, 2)).toMatchObject({ loverId: null });
  });
});

describe('wolves (§2A)', () => {
  it('stores one victim: the last wolf decides and sees the current choice', () => {
    let state = started(BASE);
    state = must(state, { type: 'night', actorId: W1, choice: { kind: 'wolf', targets: [V1] } });
    expect(taskOf(state, W2)).toMatchObject({ kind: 'wolf', pack: [W1], current: [V1], limit: 1, isNew: false });
    expect(deadIds(playNight(started(BASE), { wolf: [V1, V2] }))).toEqual([V2]);
    expect(deadIds(playNight(started(BASE), { wolf: [V1, null] }))).toEqual([]);
  });

  it('cannot bite wolves or the dead', () => {
    const state = started(BASE);
    const bite = (from: GameState, target: PlayerId) =>
      errorOf(from, { type: 'night', actorId: W1, choice: { kind: 'wolf', targets: [target] } });
    expect(bite(state, W2)).toBe('badTarget');
    expect(bite(state, W1)).toBe('badTarget');
    const later = toNight(playNight(state, { wolf: V1 }));
    expect(bite(later, V1)).toBe('badTarget');
  });
});

describe('Seer', () => {
  it('learns the team of one living player per night, before finishing the turn', () => {
    const state = started(BASE);
    const seen = must(state, { type: 'inspect', actorId: SEER, target: W1 });
    expect(taskOf(seen, SEER)).toMatchObject({ inspected: { id: W1, isWolf: true } });
    expect(errorOf(seen, { type: 'inspect', actorId: SEER, target: V1 })).toBe('alreadyInspected');
    expect(taskOf(must(state, { type: 'inspect', actorId: SEER, target: V1 }), SEER)).toMatchObject({
      inspected: { id: V1, isWolf: false },
    });
    expect(errorOf(state, { type: 'inspect', actorId: SEER, target: SEER })).toBe('selfTarget');
    expect(errorOf(state, { type: 'inspect', actorId: V1, target: W1 })).toBe('wrongAction');
  });
});

describe('GĐ-1 win conditions', () => {
  const SMALL: RoleId[] = ['werewolf', 'seer', 'villager', 'villager'];
  const PAIR: RoleId[] = ['werewolf', 'cupid', 'villager', 'villager'];

  it('wolves win at parity', () => {
    const state = settle(playNight(toNight(playNight(started(SMALL), { wolf: 2 })), { wolf: 3 }));
    expect(state).toMatchObject({ phase: 'end', winner: 'wolf' });
  });

  it('with "wipe", wolves need every village player dead', () => {
    let state = started(SMALL, { wolfWin: 'wipe' });
    state = settle(playNight(toNight(playNight(state, { wolf: 2 })), { wolf: 3 }));
    expect(state.phase).toBe('discussion');
    state = settle(playNight(toNight(state), { wolf: 1 }));
    expect(state.winner).toBe('wolf');
  });

  it('village wins when the last wolf is gone', () => {
    const state = voteAll(toVote(playNight(started(SMALL)), 1), 0);
    expect(settle(state).winner).toBe('village');
  });

  it('mixed lovers win as the last two, before the wolves', () => {
    const state = playNight(started(PAIR), { cupid: [0, 2], wolf: 1 });
    expect(settle(voteAll(toVote(state, 0), 3)).winner).toBe('lovers');
  });

  it('lovers of the same team win with their team only', () => {
    const state = playNight(started(PAIR), { cupid: [2, 3], wolf: 1 });
    expect(settle(voteAll(toVote(state, 2), 0)).winner).toBe('village');
  });

  it('is a draw when nobody is left', () => {
    const roles: RoleId[] = ['werewolf', 'cupid', 'hunter', 'villager'];
    let state = playNight(started(roles, { hunterLynch: true }), { cupid: [0, 3], wolf: 1, hunter: 0 });
    state = settle(voteAll(toVote(state, 0), 2));
    expect(deadIds(state)).toEqual([0, 1, 2, 3]);
    expect(state.winner).toBe('draw');
  });

  it('checks the win only after the whole death chain', () => {
    const start = toNight(playNight(started(['werewolf', 'hunter', 'villager', 'villager']), { wolf: 2 }));
    expect(settle(playNight(start, { wolf: 1 })).winner).toBe('wolf');
    expect(settle(playNight(start, { wolf: 1, hunter: 0 })).winner).toBe('village');
  });

  it('Cupid may choose himself, but needs two different players', () => {
    const state = started(PAIR);
    const early = must(state, { type: 'night', actorId: 0, choice: { kind: 'idle' } });
    const pair = (a: PlayerId, b: PlayerId): Action => ({
      type: 'night',
      actorId: 1,
      choice: { kind: 'cupid', pair: [a, b] },
    });
    expect(must(early, pair(1, 2)).players[1]!.loverId).toBe(2);
    expect(errorOf(early, pair(2, 2))).toBe('badPair');
    expect(errorOf(early, pair(2, 9))).toBe('badTarget');
  });
});

describe('GĐ-2 Guard', () => {
  const guard = (state: GameState, target: PlayerId) =>
    errorOf(state, { type: 'night', actorId: GUARD, choice: { kind: 'guard', target } });

  it('stops the bite and the Witch hears that there is no victim (§2C)', () => {
    const state = toRound(started(BASE), 'witch', { guard: V1, wolf: V1 });
    expect(taskOf(state, WITCH)).toMatchObject({ victims: [], victimHidden: false, healable: [] });
    const heal: Action = { type: 'night', actorId: WITCH, choice: { kind: 'witch', heal: V1, poison: null } };
    expect(errorOf(state, heal)).toBe('noVictim');
    expect(deadIds(playNight(state))).toEqual([]);
  });

  it('does not stop poison', () => {
    expect(deadIds(playNight(started(BASE), { guard: V1, poison: V1 }))).toEqual([V1]);
  });

  it('may protect himself unless the rule is off', () => {
    expect(guard(started(BASE), GUARD)).toBeNull();
    expect(guard(started(BASE, { guardSelf: false }), GUARD)).toBe('guardSelf');
  });

  it('may not repeat last night, but may return after a break', () => {
    let state = toNight(playNight(started(BASE), { guard: V1 }));
    expect(guard(state, V1)).toBe('guardRepeat');
    expect(taskOf(state, GUARD)).toMatchObject({ lastGuarded: V1 });
    state = toNight(playNight(state, { guard: V2 }));
    expect(guard(state, V1)).toBeNull();
    const free = toNight(playNight(started(BASE, { guardNoRepeat: false }), { guard: V1 }));
    expect(guard(free, V1)).toBeNull();
  });
});

describe('GĐ-3 Witch', () => {
  const witch = (state: GameState, heal: PlayerId | null, poison: PlayerId | null) =>
    errorOf(state, { type: 'night', actorId: WITCH, choice: { kind: 'witch', heal, poison } });

  it('sees the victim of this night only', () => {
    let state = toRound(started(BASE), 'witch', { wolf: V1 });
    expect(taskOf(state, WITCH)).toMatchObject({ victims: [V1], healable: [V1] });
    state = toRound(toNight(playNight(state)), 'witch');
    expect(taskOf(state, WITCH)).toMatchObject({ victims: [] });
  });

  it('heals once, and still sees the victim without the potion', () => {
    let state = playNight(started(BASE), { wolf: V1, heal: true });
    expect(deadIds(state)).toEqual([]);
    state = toRound(toNight(state), 'witch', { wolf: V2 });
    expect(taskOf(state, WITCH)).toMatchObject({ victims: [V2], healLeft: false, healable: [] });
    expect(witch(state, V2, null)).toBe('noHeal');
  });

  it('can hide the victim once the healing potion is used', () => {
    let state = toRound(started(BASE, { witchHideVictim: true }), 'witch', { wolf: V1 });
    expect(taskOf(state, WITCH)).toMatchObject({ victims: [V1], victimHidden: false });
    state = toRound(toNight(playNight(state, { heal: true })), 'witch', { wolf: V2 });
    expect(taskOf(state, WITCH)).toMatchObject({ victims: [], victimHidden: true });
  });

  it('poisons once, never herself (D2) or the dead', () => {
    const state = toRound(started(BASE), 'witch');
    expect(witch(state, null, WITCH)).toBe('badTarget');
    const later = toRound(toNight(playNight(state, { poison: V1 })), 'witch');
    expect(deadIds(later)).toEqual([V1]);
    expect(witch(later, null, V2)).toBe('noPoison');
    const other = toRound(toNight(playNight(started(BASE), { wolf: V1 })), 'witch');
    expect(witch(other, null, V1)).toBe('badTarget');
  });

  it('may use both potions in one night unless the rule is off', () => {
    expect(deadIds(playNight(started(BASE), { wolf: V1, heal: true, poison: W1 }))).toEqual([W1]);
    const strict = toRound(started(BASE, { witchBothPotions: false }), 'witch', { wolf: V1 });
    expect(witch(strict, V1, W1)).toBe('onePotion');
  });

  it('cannot heal and poison the same player in one night', () => {
    const state = toRound(started(BASE), 'witch', { wolf: V1 });
    expect(witch(state, V1, V1)).toBe('samePlayer');
    expect(witch(state, V1, W1)).toBeNull();
  });

  it.each([
    ['always', null, null],
    ['first', null, 'selfHeal'],
    ['off', 'selfHeal', 'selfHeal'],
  ] as const)('self-heal rule "%s"', (witchSelfHeal, first, second) => {
    const game = started(BASE, { witchSelfHeal });
    expect(witch(toRound(game, 'witch', { wolf: WITCH }), WITCH, null)).toBe(first);
    const later = toNight(playNight(game));
    expect(witch(toRound(later, 'witch', { wolf: WITCH }), WITCH, null)).toBe(second);
  });

  it('keeps her turn with no potion left, unless the rule skips it', () => {
    const empty = { wolf: V1, heal: true, poison: V2 };
    expect(taskOf(toRound(toNight(playNight(started(BASE), empty)), 'witch'), WITCH).kind).toBe('witch');
    const skipping = toRound(toNight(playNight(started(BASE, { witchSkipEmpty: true }), empty)), 'witch');
    expect(taskOf(skipping, WITCH)).toEqual({ kind: 'idle' });
    expect(skipping.rounds).toEqual(['main', 'witch']);
  });
});

describe('GĐ-4 Elder', () => {
  const DECK: RoleId[] = ['werewolf', 'werewolf', 'elder', 'guard', 'witch', 'hunter', 'villager', 'villager', 'villager'];
  const ELDER = 2;
  const armour = (state: GameState) => state.players[ELDER]!.armour;

  it('survives the first bite and dies from the second', () => {
    let state = playNight(started(DECK), { wolf: ELDER });
    expect(deadIds(state)).toEqual([]);
    expect(armour(state)).toBe(0);
    state = playNight(toNight(state), { wolf: ELDER });
    expect(deadIds(state)).toEqual([ELDER]);
  });

  it('survives two bites with the 2-armour rule', () => {
    let state = playNight(started(DECK, { elderArmour: 2 }), { wolf: ELDER });
    state = playNight(toNight(state), { wolf: ELDER });
    expect(deadIds(state)).toEqual([]);
    expect(deadIds(playNight(toNight(state), { wolf: ELDER }))).toEqual([ELDER]);
  });

  it('is shown to the Witch, and keeps the armour when guarded or healed', () => {
    expect(taskOf(toRound(started(DECK), 'witch', { wolf: ELDER }), WITCH)).toMatchObject({ victims: [ELDER] });
    expect(armour(playNight(started(DECK), { wolf: ELDER, heal: true }))).toBe(1);
    expect(armour(playNight(started(DECK), { wolf: ELDER, guard: ELDER }))).toBe(1);
  });

  it('has no armour against poison, rope or gun', () => {
    expect(deadIds(playNight(started(DECK), { poison: ELDER }))).toEqual([ELDER]);
    expect(deadIds(voteAll(toVote(playNight(started(DECK)), 0), ELDER))).toEqual([ELDER]);
    expect(deadIds(playNight(started(DECK), { wolf: HUNTER, hunter: ELDER }))).toEqual([ELDER, HUNTER]);
  });
});

describe('GĐ-5 Hunter and death chains', () => {
  const LOVE: RoleId[] = [
    ...(['werewolf', 'werewolf', 'cupid', 'hunter', 'witch'] as const),
    ...Array<RoleId>(5).fill('villager'),
  ];
  const pick = (state: GameState, target: PlayerId | null) =>
    errorOf(state, { type: 'night', actorId: HUNTER, choice: { kind: 'hunter', target } });

  it('picks one other living player every night, or nobody', () => {
    const state = started(BASE);
    expect(taskOf(state, HUNTER)).toEqual({ kind: 'hunter', targets: [W1, W2, SEER, GUARD, WITCH, V1, V2, V3] });
    expect(pick(state, W1)).toBeNull();
    expect(pick(state, null)).toBeNull();
    expect(pick(state, HUNTER)).toBe('selfTarget');
    expect(pick(state, 99)).toBe('badTarget');
    const later = toNight(playNight(state, { wolf: V1, hunter: V2 }));
    expect(pick(later, V1)).toBe('badTarget');
    // The same player again is allowed.
    expect(pick(later, V2)).toBeNull();
    expect(errorOf(state, { type: 'night', actorId: V1, choice: { kind: 'hunter', target: V2 } })).toBe('wrongAction');
  });

  it('takes the pick along when he dies that night, and nobody without a pick', () => {
    const state = playNight(started(BASE), { wolf: HUNTER, hunter: V1 });
    expect(publicView(state).announcement).toEqual({ deaths: [HUNTER, V1], mayorLost: false });
    expect([causeOf(state, HUNTER), causeOf(state, V1)]).toEqual(['wolf', 'shot']);
    expect(deadIds(playNight(started(BASE), { wolf: HUNTER }))).toEqual([HUNTER]);
    expect(deadIds(playNight(started(BASE), { wolf: V2, hunter: V1 }))).toEqual([V2]);
  });

  it('goes through the Guard, but not when the Hunter himself was guarded or healed', () => {
    expect(deadIds(playNight(started(BASE), { wolf: HUNTER, hunter: V1, guard: V1 }))).toEqual([HUNTER, V1]);
    expect(deadIds(playNight(started(BASE), { wolf: HUNTER, hunter: V1, guard: HUNTER }))).toEqual([]);
    expect(deadIds(playNight(started(BASE), { wolf: HUNTER, hunter: V1, heal: true }))).toEqual([]);
  });

  it('adds nobody when the pick dies anyway', () => {
    const state = playNight(started(BASE), { wolf: HUNTER, hunter: V1, poison: V1 });
    expect(publicView(state).announcement!.deaths).toEqual([HUNTER, V1]);
    expect(state.log.filter((entry) => entry.key === 'died')).toHaveLength(2);
  });

  it('takes the lover of the pick along, and follows the own lover', () => {
    const moves: Moves = { cupid: [6, 7], hunter: 6 };
    const state = playNight(started(LOVE), { ...moves, wolf: 3 });
    expect(publicView(state).announcement!.deaths).toEqual([3, 6, 7]);
    expect([3, 6, 7].map((id) => causeOf(state, id))).toEqual(['wolf', 'shot', 'lover']);
    // In love with his own pick: both die once.
    expect(publicView(playNight(started(LOVE), { cupid: [3, 6], hunter: 6, wolf: 6 })).announcement!.deaths).toEqual([3, 6]);
  });

  it('works after poison or a lover by default, but not with the rule off', () => {
    const poisoned = (rules: Partial<HouseRules>) => deadIds(playNight(started(BASE, rules), { poison: HUNTER, hunter: V1 }));
    expect(poisoned({})).toEqual([HUNTER, V1]);
    expect(poisoned({ hunterAlwaysShoots: false })).toEqual([HUNTER]);
    const follows = (rules: Partial<HouseRules>) =>
      deadIds(playNight(started(LOVE, rules), { cupid: [3, 5], poison: 5, hunter: 8 }));
    expect(follows({})).toEqual([3, 5, 8]);
    expect(follows({ hunterAlwaysShoots: false })).toEqual([3, 5]);
    const bitten = playNight(started(BASE, { hunterAlwaysShoots: false }), { wolf: HUNTER, hunter: V1 });
    expect(deadIds(bitten)).toEqual([HUNTER, V1]);
  });

  it('counts bitten and poisoned in one night as bitten (D2)', () => {
    const state = playNight(started(BASE, { hunterAlwaysShoots: false }), { wolf: HUNTER, poison: HUNTER, hunter: V1 });
    expect(causeOf(state, HUNTER)).toBe('wolf');
    expect(deadIds(state)).toEqual([HUNTER, V1]);
  });

  it('takes last night\'s pick along when lynched only with the rule on', () => {
    const lynched = (rules: Partial<HouseRules>, moves: Moves = { hunter: V1 }) =>
      voteAll(toVote(playNight(started(BASE, rules), moves), V2), HUNTER).result!.outcome;
    expect(lynched({})).toEqual({ type: 'lynched', id: HUNTER, deaths: [HUNTER] });
    expect(lynched({ hunterLynch: true })).toEqual({ type: 'lynched', id: HUNTER, deaths: [HUNTER, V1] });
    // The rule for poison and lovers does not matter for the rope.
    expect(lynched({ hunterLynch: true, hunterAlwaysShoots: false })).toMatchObject({ deaths: [HUNTER, V1] });
    expect(lynched({ hunterLynch: true }, {})).toMatchObject({ deaths: [HUNTER] });
    expect(lynched({ hunterLynch: true }, { hunter: V1, wolf: V1 })).toMatchObject({ deaths: [HUNTER] });
  });

  it.each([
    [false, true, [3, 5]],
    [true, false, [3, 5]],
    [true, true, [3, 5, 8]],
  ])('follows a hanged lover (rope %s, always %s)', (hunterLynch, hunterAlwaysShoots, deaths) => {
    const start = playNight(started(LOVE, { hunterLynch, hunterAlwaysShoots }), { cupid: [3, 5], hunter: 8 });
    expect(voteAll(toVote(start, 9), 5).result!.outcome).toEqual({ type: 'lynched', id: 5, deaths });
  });

  it('forgets the pick of an earlier night', () => {
    const night2 = toNight(playNight(started(BASE, { hunterLynch: true }), { hunter: V1 }));
    expect(deadIds(playNight(night2, { wolf: HUNTER }))).toEqual([HUNTER]);
    const day2 = toVote(playNight(night2), V2);
    expect(voteAll(day2, HUNTER).result!.outcome).toMatchObject({ deaths: [HUNTER] });
  });

  it('tells nobody else about the pick', () => {
    const picked = (hunter?: PlayerId) => playNight(started(BASE), { hunter });
    const [one, other] = [picked(V1), picked()];
    expect(publicView(one)).toEqual(publicView(other));
    for (const { id } of one.players) expect(privateView(one, id)).toEqual(privateView(other, id));
  });

  it('announces deaths sorted by seat and without a cause', () => {
    const state = playNight(started(LOVE), { cupid: [3, 5], wolf: 5, poison: 1 });
    expect(publicView(state).announcement).toEqual({ deaths: [1, 3, 5], mayorLost: false });
    expect(publicView(state).log.at(-1)).toEqual({
      key: 'dawnDeaths',
      params: { day: 1, ids: [1, 3, 5] },
      visibility: 'public',
    });
  });
});

describe('last words', () => {
  it('are left out by default: the day starts right after the announcement', () => {
    expect(next(playNight(started(BASE), { wolf: V1, poison: V2 })).phase).toBe('election');
  });

  it('go through everybody who died at night, by seat, on a public screen', () => {
    let state = next(playNight(started(BASE, { nightLastWords: true }), { wolf: HUNTER, hunter: SEER, poison: V2 }));
    for (const id of [SEER, HUNTER, V2]) {
      expect(state.phase).toBe('lastWords');
      expect(publicView(state).waitingFor).toEqual([id]);
      for (const player of state.players) expect(privateView(state, player.id)).toEqual({ kind: 'none' });
      state = next(state);
    }
    expect(state.phase).toBe('election');
  });

  it('are left out when the deaths of the night decide the game', () => {
    const roles: RoleId[] = ['werewolf', 'seer', 'villager', 'villager'];
    const start = toNight(playNight(started(roles, { nightLastWords: true }), { wolf: 2 }));
    expect(playNight(start, { wolf: 3 })).toMatchObject({ phase: 'end', winner: 'wolf', queue: [] });
  });

  it('are not given to the executed and those who die with them', () => {
    const roles: RoleId[] = ['werewolf', 'cupid', ...Array<RoleId>(5).fill('villager')];
    const state = voteAll(toVote(playNight(started(roles, { nightLastWords: true }), { cupid: [2, 3] }), 4), 2);
    expect(state.result!.outcome).toMatchObject({ deaths: [2, 3] });
    expect(leaveResult(state)).toMatchObject({ phase: 'night', night: 2 });
  });
});

describe('the end of the game', () => {
  const ALL_STEPS = { nightLastWords: true, mayorSuccessor: true, hunterLynch: true } as const;
  const lastOf = (state: GameState) => publicView(state).ending!.last;
  const keysOf = (state: GameState) => state.log.map(({ key }) => key);

  it('comes right after a deciding night: no announcement, last words, new Mayor or day', () => {
    const roles: RoleId[] = ['werewolf', 'seer', 'witch', 'villager', 'villager'];
    // The Mayor 1 dies too, and would name the next one.
    const start = toNight(toVote(playNight(started(roles, ALL_STEPS), { wolf: 4 }), 1));
    const state = playNight(start, { wolf: 1, poison: 3 });
    expect(state).toMatchObject({ phase: 'end', winner: 'wolf', queue: [], heirFrom: null, mayorId: null });
    expect(lastOf(state)).toEqual({ kind: 'night', deaths: [1, 3] });
    expect(keysOf(state).slice(-3)).toEqual(['dawnDeaths', 'mayorNone', 'gameEnded']);
    for (const { id } of state.players) expect(privateView(state, id)).toEqual({ kind: 'none' });
    expect(errorOf(state, { type: 'continue', actorId: 0, from: 'dawn' })).toBe('wrongPhase');
  });

  it('comes right after a deciding lynch, with the votes', () => {
    const state = voteAll(toVote(playNight(started(['werewolf', 'seer', 'villager', 'villager'], ALL_STEPS)), 0), 0);
    expect(state).toMatchObject({ phase: 'end', winner: 'village', heirFrom: null, mayorId: null });
    expect(lastOf(state)).toMatchObject({
      kind: 'lynch',
      result: { outcome: { type: 'lynched', id: 0, deaths: [0] }, verdict: { die: [0, 1, 2, 3], dieVotes: 5, liveVotes: 0 } },
    });
  });

  it('waits for the lovers and the Hunter who follow, by night and by day', () => {
    const roles: RoleId[] = ['werewolf', 'cupid', 'hunter', 'villager', 'villager', 'villager'];
    // The bite of 3 kills the lover 2, the Hunter, who takes the last wolf along.
    const night = playNight(started(roles, ALL_STEPS), { cupid: [2, 3], wolf: 3, hunter: 0 });
    expect(night).toMatchObject({ phase: 'end', winner: 'village' });
    expect(lastOf(night)).toEqual({ kind: 'night', deaths: [0, 2, 3] });

    const day = voteAll(toVote(playNight(started(roles, ALL_STEPS), { cupid: [2, 3], hunter: 0 }), 1), 3);
    expect(day).toMatchObject({ phase: 'end', winner: 'village' });
    expect(lastOf(day)).toMatchObject({ kind: 'lynch', result: { outcome: { id: 3, deaths: [0, 2, 3] } } });
  });

  it('can follow a night without a death: a bitten Cursed counts as a wolf at once', () => {
    const state = playNight(started(['werewolf', 'cursed', 'villager', 'villager']), { wolf: 1 });
    expect(state).toMatchObject({ phase: 'end', winner: 'wolf' });
    expect(lastOf(state)).toEqual({ kind: 'night', deaths: [] });
  });

  it('leaves an undecided game as it was: dawn, last words, successor, day', () => {
    const state = playNight(toNight(toVote(playNight(started(BASE, ALL_STEPS)), V1)), { wolf: V1 });
    expect(state).toMatchObject({ phase: 'dawn', queue: [V1], heirFrom: V1, winner: null });
    expect(next(state).phase).toBe('lastWords');
    expect(next(next(state)).phase).toBe('successor');
  });

  it('comes with the next tap in a game that an older version stored at the dawn or the result', () => {
    const night = playNight(toNight(playNight(started(['werewolf', 'seer', 'villager', 'villager']), { wolf: 2 })), { wolf: 3 });
    const atDawn: GameState = { ...night, phase: 'dawn', winner: null, log: night.log.slice(0, -1) };
    expect(next(atDawn)).toEqual(night);
    const lynched = voteAll(toVote(playNight(started(['werewolf', 'seer', 'villager', 'villager'])), 1), 0);
    const atResult: GameState = { ...lynched, phase: 'result', winner: null, log: lynched.log.slice(0, -1) };
    expect(next(atResult)).toEqual(lynched);
  });
});

describe('the Mayor loses the title', () => {
  const MAYOR = V1;
  const night2 = (rules: Partial<HouseRules> = {}) => toNight(toVote(playNight(started(BASE, rules)), MAYOR));
  const isMayor = (state: GameState) => publicView(state).players.filter((p) => p.isMayor).map((p) => p.id);

  it('at night: the title is gone, everybody hears it, and nobody votes twice', () => {
    const dawn = playNight(night2(), { wolf: MAYOR });
    expect(publicView(dawn)).toMatchObject({ announcement: { deaths: [MAYOR], mayorLost: true }, mayorDouble: false });
    expect(publicView(dawn).log.slice(-2).map((entry) => entry.key)).toEqual(['dawnDeaths', 'mayorNone']);
    expect(isMayor(dawn)).toEqual([]);
    const vote = next(next(dawn));
    expect(vote.phase).toBe('vote');
    for (const id of vote.poll!.voters) expect(privateView(vote, id)).toMatchObject({ weight: 1 });
  });

  it('on the gallows as well, after the own vote has counted twice', () => {
    const vote = toVote(playNight(started(BASE)), MAYOR);
    const state = judgeAll(nominateAll(vote, MAYOR), (voter) => (voter === MAYOR ? 'die' : voter === W1 ? 'live' : 'skip'));
    expect(state.result).toMatchObject({ outcome: { type: 'lynched', id: MAYOR }, verdict: { liveVotes: 1, dieVotes: 2 }, mayorLost: true });
    expect(leaveResult(state)).toMatchObject({ phase: 'night', mayorId: null });
  });

  it('names a successor with the rule on, whose vote counts twice from the next round', () => {
    const on = { mayorSuccessor: true };
    let state = next(playNight(night2(on), { wolf: MAYOR, poison: V3 }));
    expect(state).toMatchObject({ phase: 'successor', heirFrom: MAYOR, mayorId: null });
    expect(publicView(state).waitingFor).toEqual([MAYOR]);
    const heirs = [W1, W2, SEER, GUARD, WITCH, HUNTER, V2];
    expect(privateView(state, MAYOR)).toEqual({ kind: 'successor', heirs });
    for (const id of heirs) expect(privateView(state, id)).toEqual({ kind: 'none' });
    expect(errorOf(state, { type: 'heir', actorId: V2, target: V2 })).toBe('wrongActor');
    expect(errorOf(state, { type: 'heir', actorId: MAYOR, target: V3 })).toBe('badTarget');
    expect(errorOf(state, { type: 'heir', actorId: MAYOR, target: MAYOR })).toBe('badTarget');

    state = nameHeir(state, V2);
    expect(publicView(state).result).toEqual({
      kind: 'succession',
      stage: 'count',
      totals: [],
      outcome: { type: 'heir', id: V2, random: false },
      verdict: null,
      mayorLost: false,
    });
    expect(publicView(state).log.at(-1)).toEqual({ key: 'mayorNamed', params: { id: V2 }, visibility: 'public' });
    expect([isMayor(state), publicView(state).mayorDouble]).toEqual([[V2], false]);

    let vote = next(next(state));
    expect(vote).toMatchObject({ phase: 'vote', night: 2 });
    expect(privateView(vote, V2)).toMatchObject({ weight: 1 });
    const verdict = next(nominateAll(vote, W1));
    expect(privateView(verdict, V2)).toMatchObject({ weight: 1 });
    vote = toVote(playNight(toNight(vote)), V2);
    expect(vote.night).toBe(3);
    expect(publicView(vote).mayorDouble).toBe(true);
    expect(privateView(vote, V2)).toMatchObject({ weight: 2 });
    expect(nominateAll(vote, (voter) => (voter === V2 ? W1 : null)).trial!.totals).toEqual([{ id: W1, votes: 2 }]);
  });

  it('draws among the possible heirs when none is named', () => {
    const state = next(playNight(night2({ mayorSuccessor: true }), { wolf: MAYOR }));
    const heirs = heirsOf(state);
    const drawn = heirs.map((_, i) => {
      const result = applyAction(state, { type: 'heir', actorId: MAYOR, target: null }, () => i / heirs.length);
      if (!result.ok) throw new Error(result.error);
      expect(result.state.result!.outcome).toMatchObject({ type: 'heir', random: true });
      return result.state.mayorId;
    });
    expect(drawn).toEqual(heirs);
    expect(applyAction(state, { type: 'heir', actorId: MAYOR, target: V2 }, noRng).ok).toBe(true);
  });

  it('names the successor after the last words, and also after an execution', () => {
    const both = { mayorSuccessor: true, nightLastWords: true };
    const speaking = next(playNight(night2(both), { wolf: MAYOR }));
    expect(speaking.phase).toBe('lastWords');
    expect(next(speaking).phase).toBe('successor');

    const vote = toVote(playNight(started(BASE, both)), MAYOR);
    const executed = leaveResult(voteAll(vote, MAYOR));
    expect(executed.phase).toBe('successor');
    expect(next(nameHeir(executed, V2))).toMatchObject({ phase: 'night', night: 2, mayorId: V2, mayorSince: 2 });
  });

  it('gives an heir who dies the same choice', () => {
    let state = settle(playNight(night2({ mayorSuccessor: true }), { wolf: MAYOR }));
    expect(state.mayorId).toBe(W1);
    state = leaveResult(voteAll(next(state), W1));
    expect(state).toMatchObject({ phase: 'successor', heirFrom: W1 });
    expect(nameHeir(state, V2).mayorId).toBe(V2);
  });

  it('asks for no successor when the game is over or only a revealed Fool could follow', () => {
    const roles: RoleId[] = ['werewolf', 'seer', 'villager', 'villager'];
    const start = toNight(toVote(playNight(started(roles, { mayorSuccessor: true }), { wolf: 2 }), 3));
    expect(next(playNight(start, { wolf: 3 }))).toMatchObject({ phase: 'end', winner: 'wolf' });

    const state = next(playNight(night2({ mayorSuccessor: true }), { wolf: MAYOR }));
    for (const player of state.players) if (player.alive) player.revealed = true;
    expect(heirsOf(state)).toEqual([]);
    expect(next({ ...state, phase: 'dawn' })).toMatchObject({ phase: 'discussion', heirFrom: null, mayorId: null });
  });
});

describe('GĐ-6 Fool and Tanner', () => {
  const FOOL_DECK: RoleId[] = ['werewolf', 'fool', 'villager', 'villager', 'villager', 'villager'];
  const TANNER_DECK: RoleId[] = ['werewolf', 'tanner', 'villager', 'villager', 'villager', 'villager'];

  it('the Fool survives the first lynch, loses the vote and the title', () => {
    let state = voteAll(toVote(playNight(started(FOOL_DECK, { mayorSuccessor: true })), 1), 1);
    expect(state.result).toMatchObject({ mayorLost: true });
    expect(state.result?.outcome).toEqual({ type: 'foolRevealed', id: 1, losesVote: true });
    expect(publicView(next(state)).players[1]).toMatchObject({ alive: true, shownRole: 'fool', canVote: false });
    state = leaveResult(state);
    expect(state).toMatchObject({ phase: 'successor', heirFrom: 1 });
    expect(heirsOf(state)).toEqual([0, 2, 3, 4, 5]);
    state = next(nameHeir(state, 2));
    expect(state.mayorId).toBe(2);
    const off = leaveResult(voteAll(toVote(playNight(started(FOOL_DECK)), 1), 1));
    expect(off).toMatchObject({ phase: 'night', mayorId: null });
    state = toVote(playNight(state), 0);
    expect(state.poll!.voters).toEqual([0, 2, 3, 4, 5]);
    expect(deadIds(voteAll(state, 1))).toEqual([1]);
  });

  it('with "noMayor" he keeps the vote but can never become Mayor', () => {
    let state = voteAll(toVote(playNight(started(FOOL_DECK, { fool: 'noMayor', mayorSuccessor: true })), 2), 1);
    expect(state.result?.outcome).toMatchObject({ type: 'foolRevealed', losesVote: false });
    state = toVote(playNight(settle(state)), 0);
    expect(state.poll!.voters).toContain(1);
    state = leaveResult(voteAll(state, 2));
    expect(heirsOf(state)).toEqual([0, 3, 4, 5]);
    expect(errorOf(state, { type: 'heir', actorId: 2, target: 1 })).toBe('badTarget');
  });

  it('with "win" the lynched Fool wins at once', () => {
    const state = voteAll(toVote(playNight(started(FOOL_DECK, { fool: 'win' })), 0), 1);
    expect(state).toMatchObject({ phase: 'end', winner: 'fool' });
  });

  it('the Fool has no protection at night', () => {
    expect(deadIds(playNight(started(FOOL_DECK), { wolf: 1 }))).toEqual([1]);
  });

  it('the lynched Tanner wins at once, before anybody else', () => {
    const voted = voteAll(toVote(playNight(started(TANNER_DECK)), 0), 1);
    expect(voted).toMatchObject({ phase: 'end', winner: 'tanner', result: { outcome: { type: 'lynched', id: 1, deaths: [1] } } });
  });

  it('with "side" the Tanner is a side winner and the game goes on', () => {
    const state = settle(voteAll(toVote(playNight(started(TANNER_DECK, { tanner: 'side' })), 0), 1));
    expect(state).toMatchObject({ phase: 'night', sideWinners: [1], winner: null });
    // Only the setup may name him.
    expect(JSON.stringify({ ...publicView(state), roles: null, rules: null })).not.toMatch(/tanner/i);
  });

  it('the Tanner gets nothing from a night death', () => {
    const state = settle(playNight(started(TANNER_DECK), { wolf: 1 }));
    expect(state).toMatchObject({ phase: 'election', sideWinners: [], winner: null });
  });
});

describe('GĐ-7 Little Girl', () => {
  it('is not part of the game', () => {
    expect(ROLE_IDS).not.toContain('littleGirl');
  });
});

describe('GĐ-8 Thief', () => {
  const DECK: RoleId[] = ['werewolf', 'werewolf', 'thief', 'villager', 'villager', 'villager', 'villager'];
  const steal = (card: 0 | 1 | null): Action => ({ type: 'night', actorId: 2, choice: { kind: 'thief', card } });

  it('takes the chosen card and plays it the same night', () => {
    let state = started(DECK, {}, ['seer', 'villager']);
    expect(taskOf(state, 2)).toEqual({ kind: 'thief', cards: ['seer', 'villager'], forced: false });
    state = playRound(state, { thief: 0 });
    expect(state.players[2]).toMatchObject({ role: 'seer', dealtRole: 'thief' });
    expect(taskOf(state, 2).kind).toBe('seer');
  });

  it('may keep the card and then plays as a villager', () => {
    const state = playRound(started(DECK, {}, ['seer', 'werewolf']), { thief: null });
    expect(state.players[2]!.role).toBe('thief');
    expect(taskOf(state, 2)).toEqual({ kind: 'idle' });
  });

  it('must take a wolf when both spares are wolves', () => {
    const state = started(DECK, {}, ['werewolf', 'werewolf']);
    expect(taskOf(state, 2)).toMatchObject({ forced: true });
    expect(errorOf(state, steal(null))).toBe('thiefForced');
    expect(must(state, steal(1)).players[2]!.role).toBe('werewolf');
  });

  it('never starts a game that could end up without wolves (D1)', () => {
    const { config } = started(['werewolf', 'seer', 'thief', 'villager', 'villager'], {}, ['villager', 'villager']);
    for (let seed = 0; seed < 200; seed++) {
      const game = createGame(config, seededRng(seed));
      if (!game.ok) throw new Error('setup rejected');
      expect(game.state.players.some((p) => p.role === 'werewolf')).toBe(true);
      expect(game.state.spares).not.toContain('thief');
    }
  });
});

describe('GĐ-9 day votes', () => {
  const election = () => next(playNight(started(BASE)));

  it('elects the Mayor before the first discussion, with blank votes allowed', () => {
    const state = voteAll(election(), (voter) => (voter < 3 ? V1 : null));
    expect(state.result).toEqual({
      kind: 'election',
      stage: 'count',
      totals: [{ id: V1, votes: 3 }],
      outcome: { type: 'mayor', id: V1, random: false },
      verdict: null,
      mayorLost: false,
    });
    expect(next(state).phase).toBe('discussion');
  });

  it('votes again once among the tied, then draws one of them', () => {
    const split = (voter: PlayerId) => (voter === 0 ? V1 : voter === 1 ? V2 : null);
    let state = voteAll(election(), split);
    expect(state.result?.outcome).toEqual({ type: 'revote' });
    expect(state.mayorId).toBeNull();
    state = next(state);
    expect(state).toMatchObject({ phase: 'election', poll: { round: 2, candidates: [V1, V2] } });
    expect(errorOf(state, { type: 'ballot', actorId: 0, target: V3 })).toBe('badTarget');
    state = voteAll(state, split);
    expect(state.result?.outcome).toMatchObject({ type: 'mayor', random: true });
    expect([V1, V2]).toContain(state.mayorId);
  });

  it('after two all-blank rounds draws among everybody alive', () => {
    let state = voteAll(election(), null);
    expect(state.result?.outcome).toEqual({ type: 'revote' });
    state = voteAll(next(state), null);
    expect(state.result?.outcome).toMatchObject({ type: 'mayor', random: true });
  });

  it('counts the Mayor twice in the nomination and publishes totals only', () => {
    const vote = toVote(playNight(started(BASE)), V1);
    const state = nominateAll(vote, (voter) => (voter === V1 ? W1 : voter === W1 ? V1 : null));
    const totals = [
      { id: W1, votes: 2 },
      { id: V1, votes: 1 },
    ];
    expect(state).toMatchObject({ phase: 'gallows', result: null });
    expect(deadIds(state)).toEqual([]);
    expect(publicView(state)).toMatchObject({ trial: { id: W1, totals, voterCount: 0 }, poll: null, waitingFor: [] });
    expect(publicView(state).log.at(-1)).toEqual({ key: 'accused', params: { day: 1, id: W1 }, visibility: 'public' });
  });

  it('lynches nobody on a tie or on blank votes', () => {
    const vote = toVote(playNight(started(BASE)), V1);
    const tie = voteAll(vote, (voter) => (voter === W1 ? V2 : voter === W2 ? V3 : null));
    expect(tie.result?.outcome).toEqual({ type: 'nobody', reason: 'tie' });
    expect(deadIds(tie)).toEqual([]);
    expect(voteAll(vote, null).result?.outcome).toEqual({ type: 'nobody', reason: 'blank' });
  });

  it('allows a self-vote and rejects a second ballot', () => {
    const vote = toVote(playNight(started(BASE)), V1);
    const voted = must(vote, { type: 'ballot', actorId: V2, target: V2 });
    expect(errorOf(voted, { type: 'ballot', actorId: V2, target: V1 })).toBe('alreadySubmitted');
  });

  it('counts a vote to lynch the own lover as blank, but lets lovers elect each other (D2)', () => {
    const roles: RoleId[] = ['werewolf', 'cupid', 'villager', 'villager', 'villager'];
    const state = next(playNight(started(roles), { cupid: [2, 3] }));
    const ballot: Action = { type: 'ballot', actorId: 2, target: 3 };
    expect(errorOf(state, ballot)).toBeNull();
    const vote = toVote(voteAll(state, 0), 0);
    // Taken like any other: the voter's own screen still shows the name.
    expect(must(vote, ballot).poll!.ballots).toEqual([{ by: 2, to: 3 }]);
    const closed = voteAll(vote, (voter) => (voter === 2 ? 3 : null));
    expect(closed.result).toMatchObject({ totals: [], outcome: { type: 'nobody', reason: 'blank' } });
    expect(closed.poll!.ballots).toContainEqual({ by: 2, to: null });
    // The others can still bring that player to the gallows.
    expect(voteAll(vote, 3).trial).toMatchObject({ id: 3, totals: [{ id: 3, votes: 5 }] });
    expect(privateView(vote, 2)).toMatchObject({ options: expect.arrayContaining([{ id: 3, isLover: true }]) });
  });

  it('does not let the dead vote or be voted for', () => {
    const vote = toVote(playNight(started(BASE), { wolf: V3 }), V1);
    expect(errorOf(vote, { type: 'ballot', actorId: V3, target: W1 })).toBe('wrongActor');
    expect(errorOf(vote, { type: 'ballot', actorId: V1, target: V3 })).toBe('badTarget');
  });
});

describe('gallows and verdict', () => {
  /** `accused` is on the gallows of day 1. */
  const onTrial = (accused: PlayerId, mayor = V1, start = playNight(started(BASE))) => nominateAll(toVote(start, mayor), accused);
  const votes = (live: PlayerId[], die: PlayerId[]) => (voter: PlayerId): JudgeVote =>
    live.includes(voter) ? 'live' : die.includes(voter) ? 'die' : 'skip';

  it('lets the accused speak first, then everybody with a vote decides, the accused included', () => {
    const gallows = onTrial(W1);
    expect(errorOf(gallows, { type: 'judge', actorId: V2, vote: 'die' })).toBe('wrongPhase');
    expect(privateView(gallows, W1)).toEqual({ kind: 'none' });
    const verdict = next(gallows);
    expect(verdict.phase).toBe('verdict');
    expect(publicView(verdict)).toMatchObject({ trial: { id: W1, voterCount: 9 }, waitingFor: [0, 1, 2, 3, 4, 5, 6, 7, 8] });
    expect(privateView(verdict, W1)).toEqual({ kind: 'verdict', canDie: true, weight: 1 });
    expect(privateView(verdict, V1)).toEqual({ kind: 'verdict', canDie: true, weight: 2 });
    expect(errorOf(verdict, { type: 'continue', actorId: 0, from: 'gallows' })).toBe('wrongPhase');
  });

  it('hangs only with more votes for the death, and names all three groups after the close', () => {
    const state = judgeAll(onTrial(W1), votes([W1, W2], [V1, V2]));
    expect(publicView(state).result).toEqual({
      kind: 'lynch',
      stage: 'count',
      totals: [{ id: W1, votes: 10 }],
      outcome: { type: 'lynched', id: W1, deaths: [W1] },
      verdict: { live: [W1, W2], die: [V1, V2], skip: [SEER, GUARD, WITCH, HUNTER, V3], liveVotes: 2, dieVotes: 3 },
      mayorLost: false,
    });
    expect(deadIds(state)).toEqual([W1]);
    expect(publicView(state).trial).toBeNull();
  });

  it.each<[string, PlayerId[], PlayerId[], number, number]>([
    ['a tie', [W1, W2], [V2, V3], 2, 2],
    ['a tie made by the Mayor', [V1], [V2, V3], 2, 2],
    ['no vote at all', [], [], 0, 0],
    ['more votes for the life', [W1, W2, SEER], [V1], 3, 2],
  ])('spares on %s', (_label, live, die, liveVotes, dieVotes) => {
    const state = judgeAll(onTrial(W1), votes(live, die));
    expect(state.result).toMatchObject({ outcome: { type: 'spared', id: W1 }, verdict: { live, die, liveVotes, dieVotes } });
    expect(deadIds(state)).toEqual([]);
    expect(state.log.at(-1)).toEqual({ key: 'spared', params: { day: 1, id: W1 }, visibility: 'public' });
    expect(leaveResult(state)).toMatchObject({ phase: 'night', night: 2, trial: null });
  });

  it.each([
    ['live', 'live'],
    ['die', 'live'],
    ['skip', 'skip'],
  ] as const)('takes the %s vote of a lover of the accused and counts it as %s', (vote, counted) => {
    const roles: RoleId[] = ['werewolf', 'cupid', 'villager', 'villager', 'villager'];
    const verdict = next(onTrial(3, 0, playNight(started(roles), { cupid: [2, 3] })));
    let state = must(verdict, { type: 'judge', actorId: 2, vote });
    for (const actorId of [0, 1, 3, 4]) state = must(state, { type: 'judge', actorId, vote: 'skip' });
    const live = counted === 'live' ? [2] : [];
    const skip = counted === 'live' ? [0, 1, 3, 4] : [0, 1, 2, 3, 4];
    expect(state.result).toMatchObject({ verdict: { live, die: [], skip, liveVotes: live.length, dieVotes: 0 } });
    expect(privateView(verdict, 2)).toMatchObject({ canDie: false });
    // His own death is allowed.
    expect(privateView(verdict, 3)).toMatchObject({ canDie: true });
    expect(errorOf(verdict, { type: 'judge', actorId: 3, vote: 'die' })).toBeNull();
  });

  it('refuses a second vote and a dead voter, and shows no vote before the close', () => {
    const verdict = next(onTrial(W1, V1, playNight(started(BASE), { wolf: V3 })));
    expect(errorOf(verdict, { type: 'judge', actorId: V3, vote: 'die' })).toBe('wrongActor');
    expect(privateView(verdict, V3)).toEqual({ kind: 'none' });
    const voted = must(verdict, { type: 'judge', actorId: V2, vote: 'die' });
    expect(errorOf(voted, { type: 'judge', actorId: V2, vote: 'live' })).toBe('alreadySubmitted');
    const other = must(verdict, { type: 'judge', actorId: V2, vote: 'live' });
    expect(publicView(voted)).toEqual(publicView(other));
  });

  it('lets the table hang or spare without any votes', () => {
    const verdict = next(onTrial(V2));
    const decide = (hang: boolean) => must(verdict, { type: 'sentence', actorId: 0, hang });
    expect(decide(true).result).toMatchObject({ outcome: { type: 'lynched', id: V2, deaths: [V2] }, verdict: null });
    expect(decide(false).result).toMatchObject({ outcome: { type: 'spared', id: V2 }, verdict: null });
    const voted = must(verdict, { type: 'judge', actorId: V2, vote: 'live' });
    expect(errorOf(voted, { type: 'sentence', actorId: 0, hang: true })).toBe('alreadySubmitted');
    expect(errorOf(onTrial(V2), { type: 'sentence', actorId: 0, hang: true })).toBe('wrongPhase');
  });

  it.each([
    ['hanged', votes([], [V2]), { type: 'lynched', id: W1, deaths: [W1] }],
    ['spared', votes([V2], []), { type: 'spared', id: W1 }],
  ] as const)('shows the count first, then the fate, then the night: %s', (_label, vote, outcome) => {
    const count = judgeAll(onTrial(W1), vote);
    expect(count).toMatchObject({ phase: 'result', result: { stage: 'count', outcome } });
    const fate = next(count);
    // The same step of the day: nothing but the stage is new.
    expect(fate).toEqual({ ...count, result: { ...count.result!, stage: 'fate' } });
    expect(publicView(fate).result!.stage).toBe('fate');
    expect(next(fate)).toMatchObject({ phase: 'night', night: 2 });
  });

  it('tells nothing about the fate in public while the count is shown', () => {
    const roles: RoleId[] = ['werewolf', 'fool', 'hunter', 'villager', 'villager', 'villager', 'villager', 'villager'];
    const trialOf = (id: PlayerId, title: PlayerId | null) => {
      const state = structuredClone(onTrial(id, 3, playNight(started(roles))));
      state.players[1]!.loverId = 2;
      state.players[2]!.loverId = 1;
      state.config.rules.mayorSuccessor = true;
      if (title !== null) {
        state.mayorId = title;
        state.log.push({ key: 'mayorElected', params: { id: title, random: false }, visibility: 'public' });
        state.log.push({ key: 'accused', params: { day: 1, id }, visibility: 'public' });
      }
      return next(state);
    };
    // The Hunter dies with the title and the lover, the Fool shows the card and may not vote any more, P4 is spared.
    for (const [id, title, vote] of [[2, 2, 'die'], [1, 1, 'die'], [1, null, 'die'], [4, 4, 'live']] as const) {
      const verdict = trialOf(id, title);
      const count = judgeAll(verdict, () => vote);
      expect(count.result!.stage).toBe('count');
      const [before, shown, fate] = [verdict, count, next(count)].map((state) => publicView(state));
      expect(shown!.players).toEqual(before!.players);
      expect(shown!.log).toEqual(before!.log);
      expect(fate!.log.length).toBeGreaterThan(shown!.log.length);
      expect(fate!.players.filter(({ alive }) => !alive).map((player) => player.id)).toEqual(deadIds(count));
      if (id === 1) expect(fate!.players[1]).toMatchObject({ shownRole: 'fool', canVote: false, isMayor: false });
      if (id === 2) expect(deadIds(count)).toEqual(expect.arrayContaining([1, 2]));
    }
  });

  it('shows the revealed Fool and those who die along as a fate', () => {
    const roles: RoleId[] = ['werewolf', 'fool', 'villager', 'villager', 'villager', 'villager'];
    const fool = next(judgeAll(onTrial(1, 2, playNight(started(roles))), () => 'die'));
    expect(fool).toMatchObject({ phase: 'result', result: { stage: 'fate', outcome: { type: 'foolRevealed', id: 1 } } });
    const pair: RoleId[] = ['werewolf', 'cupid', ...Array<RoleId>(5).fill('villager')];
    const lovers = next(judgeAll(onTrial(3, 0, playNight(started(pair), { cupid: [2, 3] })), () => 'die'));
    expect(lovers).toMatchObject({ phase: 'result', result: { stage: 'fate', outcome: { deaths: [2, 3] } } });
  });

  it('has no fate without an accused, nor when the vote decides the game', () => {
    const tie = nominateAll(toVote(playNight(started(BASE)), V1), null);
    expect(tie).toMatchObject({ phase: 'result', result: { stage: 'count', outcome: { type: 'nobody' } } });
    expect(next(tie).phase).toBe('night');
    const won = voteAll(toVote(playNight(started(['werewolf', 'seer', 'villager', 'villager'])), 1), 0);
    expect(won).toMatchObject({ phase: 'end', winner: 'village', result: { stage: 'count' } });
  });

  it('shows only the fate after a decision of the table: there is no count', () => {
    const verdict = next(onTrial(V2));
    for (const hang of [true, false]) {
      const state = must(verdict, { type: 'sentence', actorId: 0, hang });
      expect(state).toMatchObject({ phase: 'result', result: { stage: 'fate' } });
      expect(next(state).phase).toBe('night');
    }
  });

  it.each<[RoleId, Partial<HouseRules>]>([
    ['fool', {}],
    ['fool', { fool: 'win' }],
    ['tanner', {}],
    ['tanner', { tanner: 'side' }],
  ])('a spared %s gets nothing (%o)', (role, rules) => {
    const roles: RoleId[] = ['werewolf', role, 'villager', 'villager', 'villager', 'villager'];
    const state = judgeAll(onTrial(1, 2, playNight(started(roles, rules))), () => 'live');
    expect(state).toMatchObject({ instantWinner: null, sideWinners: [] });
    expect(state.players[1]).toMatchObject({ alive: true, revealed: false, canVote: true });
    expect(leaveResult(state)).toMatchObject({ phase: 'night', winner: null });
  });

});

describe('a state stored by an older version', () => {
  const clone = (state: GameState) => JSON.parse(JSON.stringify(state)) as GameState;
  type Turn = { id: PlayerId; cause: string };
  /** Brings a current state into the shape that the last version stored. */
  function age(state: GameState, queue: Turn[] = [], unannounced: PlayerId[] = []): GameState {
    const old = clone(state) as unknown as Record<string, unknown> & { config: { rules: Record<string, unknown> } };
    for (const key of ['trial', 'mayorSince', 'heirFrom', 'hunterPick']) delete old[key];
    for (const key of ['hunterLynch', 'nightLastWords', 'mayorSuccessor']) delete old.config.rules[key];
    delete (old.nightData as Record<string, unknown>).hunter;
    if (state.result) for (const key of ['stage', 'verdict', 'mayorLost']) delete (old.result as Record<string, unknown>)[key];
    if (state.announcement) old.announcement = { kind: 'dawn', deaths: state.announcement.deaths };
    return Object.assign(old, { queue, unannounced }) as unknown as GameState;
  }
  it.each([
    [2, false, true],
    [1, true, true],
    [1, false, false],
    [0, false, false],
    // Before `cubLost` was stored.
    [2, undefined, true],
    [1, undefined, false],
  ] as const)('tells the pack about the Wolf Cub with %i bites and cubLost %s: %s', (biteLimit, cubLost, cubDied) => {
    const { cubDied: _, ...old } = { ...started(BASE), biteLimit, cubLost };
    const state = upgradeState(old as GameState);
    expect(state.cubDied).toBe(cubDied);
    expect(upgradeState(state)).toEqual(state);
    // What was stored wins.
    expect(upgradeState({ ...state, biteLimit: 0, cubLost: false, cubDied: true }).cubDied).toBe(true);
  });

  /** It must be complete, stay as it is afterwards, and be playable to the end. */
  function revive(old: GameState): GameState {
    const before = JSON.stringify(old);
    const state = upgradeState(old);
    expect(JSON.stringify(old)).toBe(before);
    expect(upgradeState(state)).toEqual(state);
    expect(clone(state)).toEqual(state);
    expect(state).not.toHaveProperty('unannounced');
    const { rules } = state.config;
    expect([rules.hunterLynch, rules.nightLastWords, rules.mayorSuccessor]).toEqual([false, false, false]);
    let play = state;
    for (let step = 0; play.phase !== 'end'; step++) {
      expect(step).toBeLessThan(100);
      if (play.phase === 'night') play = playNight(play, { wolf: play.players.findLast((p) => p.alive && !p.role.startsWith('w'))!.id });
      else if (play.phase === 'election' || play.phase === 'vote') play = voteAll(play, null);
      else play = next(play);
    }
    return state;
  }
  const day = () => playNight(started(BASE), { wolf: V3 });

  it('goes on from every step', () => {
    const vote = toVote(day(), V1);
    const main = started(BASE);
    expect(taskOf(revive(age(main)), HUNTER).kind).toBe('hunter');
    // The Hunter has confirmed his idle turn already.
    expect(revive(age({ ...main, submitted: [W1, W2, SEER, GUARD, WITCH, HUNTER] })).nightData.hunter).toBeNull();
    revive(age(toRound(started(BASE), 'witch', { wolf: V3 })));
    revive(age(day(), [{ id: V3, cause: 'wolf' }]));
    revive(age(next(day())));
    revive(age(voteAll(next(day()), V1)));
    revive(age(next(voteAll(next(day()), V1))));
    revive(age(vote));
    expect(revive(age(voteAll(vote, null))).result).toMatchObject({ verdict: null, mayorLost: false });
  });

  it('gives a result its stage: the fate only where there is no count', () => {
    const count = voteAll(toVote(day(), V1), HUNTER);
    const stageless = (state: GameState) => {
      const old = clone(state);
      delete (old.result as { stage?: string }).stage;
      return old;
    };
    expect(upgradeState(stageless(count))).toEqual(count);
    const table = must(next(nominateAll(toVote(day(), V1), HUNTER)), { type: 'sentence', actorId: 0, hang: true });
    expect(upgradeState(stageless(table))).toEqual(table);
    expect(upgradeState(stageless(voteAll(toVote(day(), V1), null))).result!.stage).toBe('count');
  });

  it('skips last words that have not begun, and turns one in progress into plain speech', () => {
    const lynched = voteAll(toVote(day(), V1), HUNTER);
    expect(revive(age(lynched, [{ id: HUNTER, cause: 'lynch' }]))).toMatchObject({ phase: 'result', queue: [] });
    const speaking = { ...lynched, phase: 'lastWords' as const };
    const state = revive(age(speaking, [{ id: HUNTER, cause: 'lynch' }]));
    expect(state).toMatchObject({ phase: 'lastWords', queue: [HUNTER] });
    expect(next(state)).toMatchObject({ phase: 'night', night: 2 });
  });

  it('announces a shot that was still secret, once', () => {
    const start = day();
    start.players[HUNTER]!.alive = false;
    start.players[V2]!.alive = false;
    const old = age({ ...start, phase: 'lastWords' }, [{ id: V3, cause: 'wolf' }, { id: V2, cause: 'shot' }], [V2]);
    const state = revive(old);
    expect(state.queue).toEqual([V3, V2]);
    expect(state.log.filter((entry) => entry.key === 'extraDeaths')).toEqual([
      { key: 'extraDeaths', params: { ids: [V2] }, visibility: 'public' },
    ]);
  });

  it('takes the title from a Mayor who died or lost the vote', () => {
    const vote = toVote(day(), V1);
    const dead = clone(vote);
    dead.players[V1]!.alive = false;
    const fool = clone(vote);
    Object.assign(fool.players[V1]!, { canVote: false, revealed: true });
    for (const old of [age({ ...dead, phase: 'lastWords' }, [{ id: V1, cause: 'lynch' }]), age(fool)]) {
      const state = revive(old);
      expect(state).toMatchObject({ mayorId: null, heirFrom: null });
      expect(state.log.filter((entry) => entry.key === 'mayorNone')).toHaveLength(1);
    }
    expect(revive(age(vote)).mayorId).toBe(V1);
  });
});

describe('the end', () => {
  const FIVE: RoleId[] = ['werewolf', 'tanner', 'fool', 'villager', 'villager', 'villager'];
  const ended = (state: GameState) => publicView(settle(state)).ending!.players;

  it('tells the cause of every death and who has won', () => {
    const state = playNight(started(BASE), { wolf: HUNTER, hunter: W1, poison: W2 });
    const players = ended(state);
    expect(players.map(({ cause }) => cause)).toEqual(['shot', 'poison', null, null, null, 'wolf', null, null, null]);
    expect(players.map(({ won }) => won)).toEqual([false, false, true, true, true, true, true, true, true]);
  });

  it.each([1, 2])('names the winner of a hanging (seat %i)', (seat) => {
    const start = toVote(playNight(started(FIVE, { fool: 'win', mayorSuccessor: true })), seat);
    const players = ended(voteAll(start, seat));
    expect(players.filter(({ won }) => won).map(({ id }) => id)).toEqual([seat]);
    expect(players[seat]!.cause).toBe('lynch');
  });

  it('counts side winners and the pair of lovers', () => {
    const side = settle(voteAll(toVote(playNight(started(FIVE, { tanner: 'side' })), 0), 1));
    expect(ended(voteAll(toVote(playNight(side), 0), 0)).map(({ won }) => won)).toEqual([false, true, true, true, true, true]);
    const pair = playNight(started(['werewolf', 'cupid', 'villager', 'villager']), { cupid: [0, 2], wolf: 1 });
    expect(ended(voteAll(toVote(pair, 0), 3)).map(({ won }) => won)).toEqual([true, false, true, false]);
  });
});

describe('table vote', () => {
  const FOOL_DECK: RoleId[] = ['werewolf', 'fool', 'villager', 'villager', 'villager', 'villager'];
  const election = (roles = BASE, moves: Moves = {}) => settle(playNight(started(roles), moves));

  /** Also proves that a table vote never draws. */
  function decide(state: GameState, target: PlayerId | null): GameState {
    const result = applyAction(state, { type: 'decide', actorId: 0, target }, noRng);
    if (!result.ok) throw new Error(`decide rejected: ${result.error}`);
    if (result.state.phase !== 'gallows') return result.state;
    const hanged = applyAction(next(result.state), { type: 'sentence', actorId: 0, hang: true }, noRng);
    if (!hanged.ok) throw new Error(`sentence rejected: ${hanged.error}`);
    return hanged.state;
  }
  const refused = (state: GameState, target: PlayerId | null) => errorOf(state, { type: 'decide', actorId: 0, target });
  const reopen: Action = { type: 'reopen', actorId: 0 };
  /** The lynch vote of day 1, with every vote of the day decided by the table. */
  const lynchVote = (start: GameState, mayor: PlayerId) => next(next(decide(settle(start), mayor)));

  it('elects the Mayor at once, without totals, a revote or a draw', () => {
    const state = decide(election(), V1);
    expect(state).toMatchObject({ phase: 'result', mayorId: V1 });
    expect(publicView(state).result).toEqual({ kind: 'election', stage: 'count', totals: [], outcome: { type: 'mayor', id: V1, random: false }, verdict: null, mayorLost: false });
    expect(next(state).phase).toBe('discussion');
  });

  it('lynches with the same consequences as counted ballots', () => {
    const vote = lynchVote(playNight(started(BASE)), V1);
    expect(publicView(vote).poll!.candidates).toEqual([W1, W2, SEER, GUARD, WITCH, HUNTER, V1, V2, V3]);
    const lynched = (id: PlayerId, mayorLost: boolean) =>
      ({ kind: 'lynch', stage: 'fate', totals: [], outcome: { type: 'lynched', id, deaths: [id] }, verdict: null, mayorLost });
    const state = decide(vote, HUNTER);
    expect(publicView(state).result).toEqual(lynched(HUNTER, false));
    expect(next(state)).toMatchObject({ phase: 'night', night: 2, mayorId: V1 });

    expect(publicView(decide(vote, V1)).result).toEqual(lynched(V1, true));
    expect(next(decide(vote, V1))).toMatchObject({ phase: 'night', mayorId: null });
  });

  it('takes the lover along and gives the wolves two bites after the Wolf Cub', () => {
    const roles: RoleId[] = ['werewolf', 'wolfCub', 'cupid', ...Array<RoleId>(6).fill('villager')];
    const vote = lynchVote(playNight(started(roles), { cupid: [1, 5] }), 3);
    const state = decide(vote, 1);
    expect(state.result!.outcome).toEqual({ type: 'lynched', id: 1, deaths: [1, 5] });
    expect(settle(state)).toMatchObject({ phase: 'night', biteLimit: 2 });
  });

  it('ends the game with the Tanner, or makes him a side winner', () => {
    const roles: RoleId[] = ['werewolf', 'tanner', 'villager', 'villager', 'villager', 'villager'];
    const lynched = (tanner: 'end' | 'side') => settle(decide(lynchVote(playNight(started(roles, { tanner })), 2), 1));
    expect(lynched('end')).toMatchObject({ phase: 'end', winner: 'tanner' });
    expect(lynched('side')).toMatchObject({ phase: 'night', sideWinners: [1], winner: null });
  });

  it.each(['noVote', 'noMayor'] as const)('reveals the Fool (%s) and lynches him the second time', (fool) => {
    let state = decide(lynchVote(playNight(started(FOOL_DECK, { fool })), 1), 1);
    expect(state.result!.outcome).toEqual({ type: 'foolRevealed', id: 1, losesVote: fool === 'noVote' });
    expect(state.players[1]).toMatchObject({ alive: true, revealed: true, canVote: fool === 'noMayor' });
    state = settle(state);
    expect(state.mayorId).toBe(fool === 'noVote' ? null : 1);
    state = next(settle(playNight(state)));
    expect(publicView(state).poll!.candidates).toContain(1);
    expect(deadIds(decide(state, 1))).toEqual([1]);
  });

  it('lets the lynched Fool win with the "win" rule', () => {
    const state = next(decide(lynchVote(playNight(started(FOOL_DECK, { fool: 'win' })), 0), 1));
    expect(state).toMatchObject({ phase: 'end', winner: 'fool' });
  });

  it('lynches nobody when the table agrees on it, then the night starts', () => {
    const state = decide(lynchVote(playNight(started(BASE)), V1), null);
    expect(state.result).toEqual({ kind: 'lynch', stage: 'count', totals: [], outcome: { type: 'nobody', reason: 'agreed' }, verdict: null, mayorLost: false });
    expect(state.log.at(-1)).toEqual({ key: 'nobodyLynched', params: { day: 1, reason: 'agreed' }, visibility: 'public' });
    expect(deadIds(state)).toEqual([]);
    expect(next(state)).toMatchObject({ phase: 'night', night: 2 });
  });

  it('refuses an impossible choice, a wrong phase and a poll that has ballots', () => {
    const night = started(BASE);
    expect(refused(night, V1)).toBe('wrongPhase');
    const elect = election(BASE, { wolf: V3 });
    expect(refused(elect, null)).toBe('badTarget');
    expect(refused(elect, V3)).toBe('badTarget');
    expect(refused(elect, 99)).toBe('badTarget');
    const elected = decide(elect, V1);
    expect(refused(elected, V1)).toBe('wrongPhase');
    const discussion = next(elected);
    expect(refused(discussion, V1)).toBe('wrongPhase');
    const vote = next(discussion);
    expect(refused(vote, V3)).toBe('badTarget');
    const ballot: Action = { type: 'ballot', actorId: V1, target: null };
    expect(refused(must(elect, ballot), V1)).toBe('alreadySubmitted');
    expect(refused(must(vote, ballot), V1)).toBe('alreadySubmitted');
    expect(errorOf(must(vote, ballot), reopen)).toBe('alreadySubmitted');
  });

  it('goes back from the lynch vote to the discussion only', () => {
    const elect = election();
    expect(errorOf(elect, reopen)).toBe('wrongPhase');
    const discussion = next(decide(elect, V1));
    expect(errorOf(discussion, reopen)).toBe('wrongPhase');
    const vote = next(discussion);
    expect(must(vote, reopen)).toEqual(discussion);
    expect(next(must(vote, reopen))).toEqual(vote);
    expect(errorOf(decide(vote, null), reopen)).toBe('wrongPhase');
  });

  it('tells who died last night, a chain included, but not who died by day', () => {
    const deaths = (state: GameState) => nightDeaths(publicView(state).log);
    expect(deaths(election())).toEqual([]);
    expect(deaths(election(BASE, { wolf: V3 }))).toEqual([V3]);
    expect(deaths(election(BASE, { wolf: HUNTER, hunter: SEER }))).toEqual([SEER, HUNTER]);

    // The lynched Hunter takes somebody along: both belong to the day before.
    const day1 = playNight(started(BASE, { hunterLynch: true }), { wolf: V3, hunter: V2 });
    const night2 = next(decide(lynchVote(day1, V1), HUNTER));
    expect(deadIds(night2)).toEqual([HUNTER, V2, V3]);
    expect(deaths(night2)).toEqual([]);
    const day2 = settle(playNight(night2));
    expect(day2).toMatchObject({ phase: 'discussion', night: 2 });
    expect(deaths(day2)).toEqual([]);
    expect(deaths(settle(playNight(night2, { wolf: SEER })))).toEqual([SEER]);
  });
});

describe('a game without a Mayor', () => {
  it('is the default', () => {
    expect(defaultRules().mayor).toBe(false);
  });

  it('starts day 1 with the discussion, also after last words', () => {
    const rules = { mayor: false };
    expect(next(playNight(started(BASE, rules)))).toMatchObject({ phase: 'discussion', night: 1, mayorId: null });
    const killed = next(playNight(started(BASE, { ...rules, nightLastWords: true, mayorSuccessor: true }), { wolf: V1 }));
    expect(killed.phase).toBe('lastWords');
    expect(next(killed)).toMatchObject({ phase: 'discussion', mayorId: null });
  });

  it.each(['noVote', 'noMayor'] as const)('gives a revealed Fool (%s) no turn and has no Mayor up to the end', (fool) => {
    const roles: RoleId[] = ['werewolf', 'fool', 'villager', 'villager', 'villager', 'villager'];
    let state = voteAll(toVote(playNight(started(roles, { mayor: false, fool })), 0), 1);
    expect(state.result?.outcome).toMatchObject({ type: 'foolRevealed', id: 1, losesVote: fool === 'noVote' });
    expect(state.queue).toEqual([]);
    state = leaveResult(state);
    expect(state).toMatchObject({ phase: 'night', night: 2 });
    while (state.phase !== 'end') {
      expect(state.mayorId).toBeNull();
      state = settle(playNight(state, { wolf: state.players.findLast((p) => p.alive)!.id }));
      if (state.phase === 'end') break;
      expect(state.phase).toBe('discussion');
      state = settle(voteAll(next(state), null));
    }
    expect(state).toMatchObject({ mayorId: null, winner: 'wolf' });
    expect(state.log.filter(({ key }) => key.startsWith('mayor'))).toEqual([]);
  });
});

describe('public roles and rules', () => {
  const deck = (roles: Partial<RoleCounts>): RoleCounts => ({
    ...(Object.fromEntries(ROLE_IDS.map((role) => [role, 0])) as RoleCounts),
    ...roles,
  });

  it('lists the chosen roles, and villagers when the Thief brings them in', () => {
    expect(rolesInGame(deck({ witch: 1, werewolf: 2, seer: 1 }))).toEqual(['werewolf', 'seer', 'witch']);
    expect(rolesInGame(deck({ thief: 1, werewolf: 1 }))).toEqual(['werewolf', 'thief', 'villager']);
  });

  it('is the same for every deal of one setup', () => {
    const counts = deck({ thief: 1, werewolf: 1, seer: 1, guard: 1 });
    const config = { names: ['A', 'B', 'C', 'D'], counts, rules: defaultRules(), timers: defaultTimers() };
    const spares = new Set<string>();
    for (let seed = 1; seed <= 20; seed++) {
      const game = createGame(config, seededRng(seed));
      if (!game.ok) throw new Error('setup rejected');
      spares.add(game.state.spares.join());
      const { roles, rules } = publicView(game.state);
      expect(roles).toEqual(['werewolf', 'seer', 'guard', 'thief', 'villager']);
      expect(rules).toEqual(defaultRules());
    }
    expect(spares.size).toBeGreaterThan(1);
  });
});

describe('engine contract', () => {
  it('rejects a wrong phase, a wrong actor and a repeated action', () => {
    const night = started(BASE);
    expect(errorOf(night, { type: 'ballot', actorId: 0, target: null })).toBe('wrongPhase');
    expect(errorOf(night, { type: 'heir', actorId: 0, target: null })).toBe('wrongPhase');
    expect(errorOf(night, { type: 'continue', actorId: 0, from: 'lastWords' })).toBe('wrongPhase');
    expect(errorOf(night, { type: 'night', actorId: 99, choice: { kind: 'idle' } })).toBe('wrongActor');
    expect(errorOf(night, { type: 'night', actorId: V1, choice: { kind: 'wolf', targets: [V2] } })).toBe('wrongAction');
    expect(errorOf(night, { type: 'night', actorId: W1, choice: { kind: 'idle' } })).toBe('wrongAction');
    const acted = must(night, { type: 'night', actorId: V1, choice: { kind: 'idle' } });
    expect(errorOf(acted, { type: 'night', actorId: V1, choice: { kind: 'idle' } })).toBe('alreadySubmitted');
  });

  it('ignores a double tap or a late timer on a public screen', () => {
    const discussion = next(voteAll(next(playNight(started(BASE))), V1));
    const vote = next(discussion);
    expect(vote.phase).toBe('vote');
    expect(errorOf(vote, { type: 'continue', actorId: 0, from: 'discussion' })).toBe('wrongPhase');
    expect(errorOf(discussion, { type: 'continue', actorId: 0, from: 'result' })).toBe('wrongPhase');
  });

  it('never changes the input state', () => {
    const state = toRound(started(BASE), 'witch', { wolf: V1 });
    const before = JSON.stringify(state);
    must(state, { type: 'night', actorId: 0, choice: { kind: 'idle' } });
    errorOf(state, { type: 'night', actorId: WITCH, choice: { kind: 'witch', heal: V1, poison: WITCH } });
    expect(JSON.stringify(state)).toBe(before);
  });

  it('gives idle and dead players the same private view', () => {
    const state = toNight(playNight(started(BASE), { wolf: V1 }));
    expect(state.players[V1]!.alive).toBe(false);
    expect(privateView(state, V1)).toEqual({ kind: 'night', card: null, loverId: null, task: { kind: 'idle' } });
    expect(privateView(state, V1)).toEqual(privateView(state, V2));
  });

  it('starts in night 1 and shows every player the own card in its first round only', () => {
    const roles: RoleId[] = ['werewolf', 'thief', 'cupid', 'witch', 'villager', 'villager', 'villager'];
    let state = started(roles, {}, ['seer', 'villager']);
    expect(state).toMatchObject({ phase: 'night', night: 1, roundIndex: 0 });
    expect(state.log.map((entry) => entry.key)).toEqual(['gameStarted', 'spareCards', 'nightStarted']);
    const cards = () =>
      state.players.map(({ id }) => {
        const view = privateView(state, id);
        return view.kind === 'night' ? view.card : view.kind;
      });
    const none = roles.map(() => null);
    expect(cards()).toEqual(roles);
    for (const kind of ['cupid', 'main', 'witch']) {
      state = playRound(state, { thief: 0, cupid: [4, 5] });
      expect(publicView(state).nightRound!.kind).toBe(kind);
      expect(cards()).toEqual(none);
    }
    state = toNight(playNight(state));
    expect(state.night).toBe(2);
    expect(cards()).toEqual(none);
  });

  it('plays random games to an end and shows no role or secret in public before it', { timeout: 30_000 }, () => {
    const roles: RoleId[] = ['werewolf', ...ROLE_IDS];
    const counts = Object.fromEntries(ROLE_IDS.map((role) => [role, role === 'werewolf' ? 2 : 1])) as RoleCounts;
    const names = roles.map((_, i) => `P${i}`);
    const winners = new Set<string>();
    const phases = new Set<string>();
    /** Every combination of the options that change the flow. */
    const randomRules = (seed: number): HouseRules => ({
      ...defaultRules(),
      mayor: seed % 2 === 0,
      nightLastWords: seed % 4 < 2,
      hunterLynch: seed % 8 < 4,
      mayorSuccessor: seed % 16 < 8,
      tanner: 'side',
    });

    for (let seed = 1; seed <= 48; seed++) {
      const random = seededRng(seed);
      const pick = <T,>(items: T[]): T | null => items[Math.floor(random() * items.length)] ?? null;
      const game = createGame({ names, counts, rules: randomRules(seed), timers: defaultTimers() }, random);
      if (!game.ok) throw new Error('setup rejected');
      let state = game.state;

      for (let step = 0; state.phase !== 'end'; step++) {
        if (step > 5000) throw new Error(`seed ${seed} does not end`);
        const view = publicView(state);
        phases.add(state.phase);
        const { rules } = state.config;
        if (state.phase === 'lastWords') expect(rules.nightLastWords).toBe(true);
        if (state.phase === 'successor') expect(rules.mayor && rules.mayorSuccessor).toBe(true);
        for (const p of view.players) if (p.isMayor) expect(p).toMatchObject({ alive: true, canVote: true });
        expect(upgradeState(state)).toEqual(state);
        expect(view.ending).toBeNull();
        expect(view.log.every((entry) => entry.visibility === 'public')).toBe(true);
        for (const p of view.players) if (p.shownRole) expect(p.shownRole).toBe('fool');
        // The roles and rules of the game are public: they come from the setup only.
        const rest = { ...view, nightRound: null, roles: null, rules: null, players: view.players.map((p) => ({ ...p, shownRole: null })) };
        expect(JSON.stringify(rest)).not.toMatch(
          new RegExp(`"(${ROLE_IDS.join('|')})"|"(dealtRole|role|loverId|cause|armour|spares|biteLimit|pending|turned|changedNight)"`),
        );

        const actorId = view.waitingFor[0] ?? 0;
        const mine = privateView(state, actorId);
        let action: Action;
        if (mine.kind === 'night') {
          const { task } = mine;
          const target = ('targets' in task ? pick(task.targets) : null) ?? undefined;
          const isWitch = task.kind === 'witch';
          const moves: Moves = {
            thief: 0,
            guard: target,
            hunter: target,
            bites:
              task.kind === 'wolf'
                ? task.targets.map((id) => ({ id, rank: random() })).sort((a, b) => a.rank - b.rank).slice(0, task.limit).map(({ id }) => id)
                : undefined,
            heal: isWitch && random() < 0.5 ? (pick(task.healable) ?? undefined) : undefined,
            poison: isWitch && task.poisonLeft && random() < 0.3 ? target : undefined,
          };
          action = { type: 'night', actorId, choice: choiceFor(task, moves, 0) };
        } else if (mine.kind === 'successor') {
          action = { type: 'heir', actorId, target: pick<PlayerId | null>([null, ...mine.heirs]) };
        } else if (mine.kind === 'ballot') {
          action = { type: 'ballot', actorId, target: pick(mine.options.filter((o) => !o.isLover).map((o) => o.id)) };
        } else if (mine.kind === 'verdict') {
          action = { type: 'judge', actorId, vote: pick<JudgeVote>(mine.canDie ? ['live', 'die', 'die', 'skip'] : ['live', 'skip'])! };
        } else {
          action = { type: 'continue', actorId, from: state.phase as Extract<Action, { type: 'continue' }>['from'] };
        }
        state = must(state, action);
      }

      winners.add(state.winner!);
      const { ending, log } = publicView(state);
      expect(ending!.players).toHaveLength(names.length);
      for (const { id, cause } of ending!.players) expect(cause === null).toBe(state.players[id]!.alive);
      expect(log.some((entry) => entry.visibility === 'secret')).toBe(true);
    }
    expect(winners).toContain('village');
    expect(winners).toContain('wolf');
    for (const phase of ['lastWords', 'successor', 'gallows', 'verdict']) expect(phases).toContain(phase);
  });
});

describe('wolf votes when every wolf has a device', () => {
  const never = () => {
    throw new Error('no draw expected');
  };

  it('takes the most voted target and ignores wolves without a target', () => {
    expect(resolveWolfVotes([[4], [2], [4], []], 1, 'random', never)).toEqual([4]);
    expect(resolveWolfVotes([[], [3], []], 1, 'none', never)).toEqual([3]);
  });

  it('bites nobody without a vote', () => {
    expect(resolveWolfVotes([], 1, 'random', never)).toEqual([]);
    expect(resolveWolfVotes([[], []], 1, 'random', never)).toEqual([]);
    expect(resolveWolfVotes([[], []], 0, 'random', never)).toEqual([]);
  });

  it('settles a tie among the leaders only, or bites nobody', () => {
    const votes = [[5], [1], [5], [1], [7]];
    expect(resolveWolfVotes(votes, 1, 'random', () => 0)).toEqual([5]);
    expect(resolveWolfVotes(votes, 1, 'random', () => 0.999)).toEqual([1]);
    expect(resolveWolfVotes(votes, 1, 'none', never)).toEqual([]);
  });

  it('fills two bites from the most voted down', () => {
    const clear = [[4, 2], [4, 2], [4, 7]];
    expect(rankWolfVotes(clear, 2)).toEqual({ sure: [4, 2], tied: [] });
    expect(resolveWolfVotes(clear, 2, 'random', never)).toEqual([4, 2]);
    expect(resolveWolfVotes([[3], [3]], 2, 'none', never)).toEqual([3]);
    expect(resolveWolfVotes([[3], [6]], 2, 'none', never)).toEqual([3, 6]);
  });

  it('draws or loses only the contested one of two bites', () => {
    const second = [[4, 1], [4, 2], [4, 3]];
    expect(rankWolfVotes(second, 2)).toEqual({ sure: [4], tied: [1, 2, 3] });
    expect(resolveWolfVotes(second, 2, 'random', () => 0.5)).toEqual([4, 2]);
    expect(resolveWolfVotes(second, 2, 'none', never)).toEqual([4]);

    const both = [[1], [2], [3]];
    expect(rankWolfVotes(both, 2)).toEqual({ sure: [], tied: [1, 2, 3] });
    expect(resolveWolfVotes(both, 2, 'random', () => 0)).toEqual([1, 2]);
    expect(resolveWolfVotes(both, 2, 'random', () => 0.999)).toEqual([3, 2]);
    expect(resolveWolfVotes(both, 2, 'none', never)).toEqual([]);
  });
});

const secretKeys = (state: GameState) => state.log.filter((entry) => entry.visibility === 'secret').map((entry) => entry.key);
const bitesTonight = (state: GameState) => state.biteLimit;

describe('Wolf Cub', () => {
  const DECK: RoleId[] = ['werewolf', 'wolfCub', 'seer', 'guard', 'witch', 'hunter', 'elder', 'cupid', ...Array<RoleId>(6).fill('villager')];
  const [WOLF, CUB, EYE, HEALER, GUN, OLD, A, B, C] = [0, 1, 2, 4, 5, 6, 8, 9, 10];
  const LOVERS: [PlayerId, PlayerId] = [12, 13];
  const night1 = (moves: Moves = {}, rules: Partial<HouseRules> = {}) => playNight(started(DECK, rules), { cupid: LOVERS, ...moves });
  /** Night 2 with two bites: the Cub was poisoned, so only the healing potion is left. */
  const double = (rules: Partial<HouseRules> = {}) => toNight(night1({ poison: CUB }, rules));

  it('wakes with the pack, cannot be bitten and is seen as a wolf', () => {
    const state = toRound(started(DECK), 'main', { cupid: LOVERS });
    expect(taskOf(state, CUB)).toMatchObject({ kind: 'wolf', pack: [WOLF], limit: 1, cubDied: false, isNew: false });
    expect(taskOf(state, WOLF)).toMatchObject({ pack: [CUB] });
    expect(errorOf(state, { type: 'night', actorId: WOLF, choice: { kind: 'wolf', targets: [CUB] } })).toBe('badTarget');
    expect(taskOf(must(state, { type: 'inspect', actorId: EYE, target: CUB }), EYE)).toMatchObject({ inspected: { isWolf: true } });
  });

  it('counts as a wolf for parity and for the village win', () => {
    const only = started(['wolfCub', 'villager', 'villager', 'villager']);
    expect(settle(voteAll(toVote(playNight(only), 0), 0)).winner).toBe('village');
    const four = playNight(toNight(playNight(started(['wolfCub', 'villager', 'villager', 'villager']), { wolf: 1 })), { wolf: 2 });
    expect(settle(four).winner).toBe('wolf');
  });

  it.each<[string, () => GameState]>([
    ['rope', () => next(voteAll(toVote(night1(), A), CUB))],
    ['poison', () => double()],
    ['shot', () => toNight(night1({ wolf: GUN, hunter: CUB }))],
    ['lover', () => toNight(night1({ cupid: [CUB, A], poison: A }))],
  ])('gives two bites in the very next night after death by %s', (_label, start) => {
    const state = settle(start());
    expect(state).toMatchObject({ phase: 'night', night: 2 });
    expect(bitesTonight(state)).toBe(2);
    expect(taskOf(state, WOLF)).toMatchObject({ limit: 2, cubDied: true });
    expect(secretKeys(state)).toContain('wolvesDouble');
    const later = playNight(state, { bites: [B, C] });
    expect(deadIds(later)).toEqual(expect.arrayContaining([B, C]));
    expect(toNight(later)).toMatchObject({ biteLimit: 1, cubDied: false });
  });

  it('allows up to two different living targets and lets the later wolf change both', () => {
    const state = double();
    const bite = (targets: PlayerId[]) => errorOf(state, { type: 'night', actorId: WOLF, choice: { kind: 'wolf', targets } });
    expect(bite([A, B])).toBeNull();
    expect(bite([A])).toBeNull();
    expect(bite([])).toBeNull();
    expect(bite([A, A])).toBe('badTarget');
    expect(bite([A, B, C])).toBe('badTarget');
    expect(bite([A, CUB])).toBe('badTarget');
    expect(errorOf(started(BASE), { type: 'night', actorId: W1, choice: { kind: 'wolf', targets: [V1, V2] } })).toBe('badTarget');

    const pack = double();
    pack.players[C]!.role = 'werewolf';
    const chosen = must(pack, { type: 'night', actorId: WOLF, choice: { kind: 'wolf', targets: [A, B] } });
    let after = chosen;
    for (let id = 1; id < C; id++) after = must(after, { type: 'night', actorId: id, choice: choiceFor(taskOf(after, id), {}, 0) });
    expect(taskOf(after, C)).toMatchObject({ current: [A, B] });
    expect(must(after, { type: 'night', actorId: C, choice: { kind: 'wolf', targets: [EYE] } }).nightData.bites).toEqual([EYE]);
  });

  it('applies Guard, Elder and lovers to each victim', () => {
    const dead = (moves: Moves) => deadIds(playNight(double(), moves)).filter((id) => id !== CUB);
    expect(dead({ bites: [A, B], guard: A })).toEqual([B]);
    expect(dead({ bites: [OLD, B] })).toEqual([B]);
    expect(dead({ bites: [LOVERS[0], B] })).toEqual([B, ...LOVERS]);
    const state = playNight(double(), { bites: [...LOVERS] });
    expect(LOVERS.map((id) => causeOf(state, id))).toEqual(['wolf', 'wolf']);
  });

  it('shows both victims to the Witch, who can heal one of them', () => {
    const state = toRound(double(), 'witch', { bites: [A, B] });
    expect(taskOf(state, HEALER)).toMatchObject({ victims: [A, B], healable: [A, B] });
    expect(deadIds(playNight(state, { heal: A }))).toEqual([CUB, B]);
    expect(deadIds(playNight(state, { heal: B }))).toEqual([CUB, A]);
    const heal = (target: PlayerId) => errorOf(state, { type: 'night', actorId: HEALER, choice: { kind: 'witch', heal: target, poison: null } });
    expect(heal(C)).toBe('noVictim');
    const guarded = toRound(double(), 'witch', { bites: [A, B], guard: B });
    expect(taskOf(guarded, HEALER)).toMatchObject({ victims: [A], healable: [A] });
    const self = toRound(double({ witchSelfHeal: 'off' }), 'witch', { bites: [HEALER, B] });
    expect(taskOf(self, HEALER)).toMatchObject({ victims: [HEALER, B], healable: [B] });
  });

  it('forces the Thief to take one of two wolf spares, and the taken Cub counts', () => {
    const state = started(['werewolf', 'wolfCub', 'thief', ...Array<RoleId>(5).fill('villager')], {}, ['wolfCub', 'werewolf']);
    expect(taskOf(state, 2)).toMatchObject({ forced: true });
    expect(taskOf(playRound(state, { thief: 0 }), 2)).toMatchObject({ kind: 'wolf' });
  });
});

describe('Diseased', () => {
  const DECK: RoleId[] = ['werewolf', 'wolfCub', 'diseased', 'guard', 'witch', 'hunter', ...Array<RoleId>(6).fill('villager')];
  const [WOLF, CUB, SICK, HEALER, GUN, A, B] = [0, 1, 2, 4, 5, 6, 7];
  const after = (moves: Moves) => toNight(playNight(started(DECK), moves));

  it('blocks the bite of the next night only', () => {
    const state = after({ wolf: SICK });
    expect(bitesTonight(state)).toBe(0);
    expect(taskOf(state, WOLF)).toMatchObject({ kind: 'wolf', limit: 0, cubDied: false });
    expect(errorOf(state, { type: 'night', actorId: WOLF, choice: { kind: 'wolf', targets: [A] } })).toBe('badTarget');
    expect(taskOf(toRound(state, 'witch'), HEALER)).toMatchObject({ victims: [], victimHidden: false, healable: [] });
    const quiet = playNight(state);
    expect(deadIds(quiet)).toEqual([SICK]);
    expect(secretKeys(quiet)).toContain('wolvesBlocked');
    expect(secretKeys(quiet)).not.toContain('wolvesNone');
    expect(bitesTonight(toNight(quiet))).toBe(1);
  });

  it('counts when bitten and poisoned, but not when guarded, healed or killed otherwise', () => {
    expect(bitesTonight(after({ wolf: SICK, poison: SICK }))).toBe(0);
    expect(bitesTonight(after({ wolf: SICK, guard: SICK }))).toBe(1);
    expect(bitesTonight(after({ wolf: SICK, heal: true }))).toBe(1);
    expect(bitesTonight(after({ poison: SICK }))).toBe(1);
    expect(bitesTonight(after({ wolf: GUN, hunter: SICK }))).toBe(1);
    expect(bitesTonight(settle(voteAll(toVote(playNight(started(DECK)), A), SICK)))).toBe(1);
  });

  it('takes the double bite away for good', () => {
    const state = after({ wolf: SICK, poison: CUB });
    expect(bitesTonight(state)).toBe(0);
    expect(secretKeys(state)).not.toContain('wolvesDouble');
    // The pack is told all the same, in this night only.
    expect(taskOf(state, WOLF)).toMatchObject({ limit: 0, cubLost: false, cubDied: true });
    expect(toNight(playNight(state))).toMatchObject({ biteLimit: 1, cubDied: false });
  });

  it('leaves one bite of the double with "cubOnly", for that night only', () => {
    const cubOnly = (moves: Moves) => toNight(playNight(started(DECK, { diseasedCub: 'cubOnly' }), moves));
    const state = cubOnly({ wolf: SICK, poison: CUB });
    expect(state).toMatchObject({ biteLimit: 1, cubLost: true });
    expect(taskOf(state, WOLF)).toMatchObject({ limit: 1, cubLost: true, cubDied: true });
    expect(secretKeys(state)).toContain('wolvesCubLost');
    expect(secretKeys(state)).not.toContain('wolvesBlocked');
    const later = playNight(state, { wolf: A });
    expect(deadIds(later)).toEqual([CUB, SICK, A]);
    expect(toNight(later)).toMatchObject({ biteLimit: 1, cubLost: false, cubDied: false });
    // One of the two alone is as before.
    expect(cubOnly({ wolf: SICK })).toMatchObject({ biteLimit: 0, cubLost: false, cubDied: false });
    expect(cubOnly({ poison: CUB })).toMatchObject({ biteLimit: 2, cubLost: false, cubDied: true });
  });

  it.each([['block', 0], ['cubOnly', 1]] as const)('counts a Wolf Cub hanged on the next day too, with "%s"', (diseasedCub, limit) => {
    const day = toVote(playNight(started(DECK, { diseasedCub }), { wolf: SICK }), A);
    expect(settle(voteAll(day, CUB))).toMatchObject({ phase: 'night', night: 2, biteLimit: limit, cubLost: limit === 1, cubDied: true });
  });

  it('is bitten together with a lover in a double night and still blocks the next one', () => {
    const roles: RoleId[] = [...DECK, 'cupid', 'villager'];
    const start = toNight(playNight(started(roles), { cupid: [SICK, A], poison: CUB }));
    expect(bitesTonight(toNight(playNight(start, { bites: [A, SICK] })))).toBe(0);
    // Only following the lover is no bite.
    expect(bitesTonight(toNight(playNight(start, { bites: [A, B] })))).toBe(1);
  });
});

describe('a pack that may bite wolves', () => {
  const DECK: RoleId[] = ['werewolf', 'wolfCub', 'guard', 'witch', ...Array<RoleId>(6).fill('villager')];
  const [WOLF, CUB, KEEPER, BREWER, A, B] = [0, 1, 2, 3, 4, 5];
  const rules = { wolfBiteWolf: true };
  const votes = (...list: [PlayerId[], boolean][]): PackVote[] => list.map(([targets, confirmed], by) => ({ by, targets, confirmed }));
  const never = () => {
    throw new Error('no draw');
  };

  it('may choose a mate or itself, only with the rule', () => {
    const targets = (patch: Partial<HouseRules>) => taskOf(toRound(started(DECK, patch), 'main'), WOLF);
    expect(targets(rules)).toMatchObject({ targets: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] });
    expect(targets({})).toMatchObject({ targets: [2, 3, 4, 5, 6, 7, 8, 9] });
  });

  it('kills the wolf like anybody: Guard and Witch help, and the Wolf Cub gives two bites', () => {
    const bitten = playNight(started(DECK, rules), { wolf: CUB });
    expect([deadIds(bitten), causeOf(bitten, CUB)]).toEqual([[CUB], 'wolf']);
    expect(bitesTonight(toNight(bitten))).toBe(2);
    expect(deadIds(playNight(started(DECK, rules), { wolf: CUB, guard: CUB }))).toEqual([]);
    expect(deadIds(playNight(started(DECK, rules), { wolf: CUB, heal: true }))).toEqual([]);
    expect(taskOf(toRound(started(DECK, rules), 'witch', { wolf: WOLF }), BREWER)).toMatchObject({ victims: [WOLF], healable: [WOLF] });
  });

  it('settles only when every wolf has confirmed the same', () => {
    const state = started(DECK, rules);
    expect(packSettled(state, votes([[A], true], [[A], true]))).toBe(true);
    expect(packSettled(state, votes([[A], true], [[A], false]))).toBe(false);
    expect(packSettled(state, votes([[A], true], [[B], true]))).toBe(false);
    expect(packSettled(state, votes([[], true], [[], true]))).toBe(true);
    expect(packSettled(started(DECK, { wolfMustBite: true }), votes([[], true], [[], true]))).toBe(false);
    expect(packSettled({ ...state, biteLimit: 0 }, votes([[], false], [[], true]))).toBe(true);
    expect(packSettled(state, [])).toBe(true);
  });

  it('bites a wolf only with every confirmation, else the next name', () => {
    const state = started(DECK, rules);
    expect(settleBites(state, votes([[CUB], true], [[CUB], true]), 'none', never)).toEqual([CUB]);
    expect(settleBites(state, votes([[CUB], true], [[CUB], false]), 'none', never)).toEqual([]);
    expect(settleBites(state, votes([[CUB], true], [[A], false]), 'none', never)).toEqual([A]);
    // Two bites: the shared wolf counts beside a name that only one has.
    const two: GameState = { ...state, biteLimit: 2 };
    expect(settleBites(two, votes([[WOLF, A], true], [[WOLF], true]), 'none', never)).toEqual([WOLF, A]);
  });

  it('counts a confirmed empty choice as a vote for no bite', () => {
    const state = started(DECK, rules);
    const bite = (list: [PlayerId[], boolean][], tie: 'random' | 'none', draw: () => number = never) =>
      settleBites(state, votes(...list), tie, draw);
    // Two for nobody against one name, and one against two.
    expect(bite([[[], true], [[], true], [[A], true]], 'random')).toEqual([]);
    expect(bite([[[], true], [[A], false], [[A], true]], 'none')).toEqual([A]);
    // One against one follows the tie rule.
    expect(bite([[[], true], [[A], false]], 'none')).toEqual([]);
    expect(bite([[[], true], [[A], false]], 'random', () => 0)).toEqual([A]);
    expect(bite([[[], true], [[A], false]], 'random', () => 0.999)).toEqual([]);
    // A wolf that did not pick or did not confirm has no vote.
    expect(bite([[[], true], [[A], true], [[A], false], [[], false]], 'none')).toEqual([A]);
    expect(bite([[[], false], [[A], false]], 'none')).toEqual([A]);
  });

  it('bites in a double night no name below nobody, and ties an equal one', () => {
    const two: GameState = { ...started(DECK, rules), biteLimit: 2 };
    const below = votes([[A, B], true], [[A], true], [[A], true], [[], true], [[], true]);
    expect(settleBites(two, below, 'random', never)).toEqual([A]);
    const equal = votes([[A, B], true], [[A], true], [[], true]);
    expect(settleBites(two, equal, 'none', never)).toEqual([A]);
    expect(settleBites(two, equal, 'random', () => 0)).toEqual([A, B]);
    expect(settleBites(two, equal, 'random', () => 0.999)).toEqual([A]);
  });

  it('has no vote for nobody when the pack must bite', () => {
    const state = started(DECK, { ...rules, wolfMustBite: true });
    expect(settleBites(state, votes([[], true], [[], true], [[A], false]), 'none', never)).toEqual([A]);
  });

  it('that must bite draws a living player who is no wolf when nobody was picked, one also in a double night', () => {
    const state: GameState = { ...started(DECK, { ...rules, wolfMustBite: true }), biteLimit: 2 };
    state.players[KEEPER]!.alive = false;
    const none = votes([[], true], [[CUB], true]);
    expect(settleBites(state, none, 'none', () => 0)).toEqual([BREWER]);
    expect(settleBites(state, none, 'none', () => 0.999)).toEqual([9]);
    expect(settleBites({ ...state, biteLimit: 0 }, none, 'none', never)).toEqual([]);
  });
});

describe('Apprentice Seer', () => {
  const DECK: RoleId[] = ['werewolf', 'seer', 'apprentice', 'witch', 'guard', 'cupid', ...Array<RoleId>(6).fill('villager')];
  const [WOLF, EYE, PUPIL, A] = [0, 1, 2, 6];
  const COUPLE: [PlayerId, PlayerId] = [10, 11];

  it('becomes the Seer in the night after the death and is told once', () => {
    const start = toRound(started(DECK), 'main', { cupid: COUPLE });
    expect(taskOf(start, PUPIL)).toEqual({ kind: 'idle' });
    const day = playNight(start, { wolf: EYE });
    expect(day.players[PUPIL]!.role).toBe('apprentice');
    let state = toNight(day);
    expect(state.players[PUPIL]).toMatchObject({ role: 'seer', dealtRole: 'apprentice' });
    expect(taskOf(state, PUPIL)).toMatchObject({ kind: 'seer', isNew: true });
    expect(taskOf(must(state, { type: 'inspect', actorId: PUPIL, target: WOLF }), PUPIL)).toMatchObject({ inspected: { isWolf: true } });
    expect(secretKeys(state)).toContain('apprenticeRose');
    state = toNight(playNight(state));
    expect(taskOf(state, PUPIL)).toMatchObject({ kind: 'seer', isNew: false });
  });

  it('also follows a Thief who took the Seer card', () => {
    const roles: RoleId[] = ['werewolf', 'thief', 'apprentice', ...Array<RoleId>(5).fill('villager')];
    const state = toNight(playNight(started(roles, {}, ['seer', 'villager']), { thief: 0, wolf: 1 }));
    expect(state.players[2]!.role).toBe('seer');
  });

  it('does nothing when dead before or together with the Seer, or while the Seer lives', () => {
    expect(toNight(playNight(started(DECK), { cupid: COUPLE, wolf: A })).players[PUPIL]!.role).toBe('apprentice');
    const together = toNight(playNight(started(DECK), { cupid: COUPLE, wolf: EYE, poison: PUPIL }));
    expect(together.players[PUPIL]).toMatchObject({ alive: false, role: 'apprentice' });
    const before = toNight(playNight(started(DECK), { cupid: COUPLE, wolf: PUPIL }));
    const later = toNight(playNight(before, { wolf: EYE }));
    expect(later.players[PUPIL]!.role).toBe('apprentice');
    expect(secretKeys(later)).not.toContain('apprenticeRose');
  });
});

describe('Cursed', () => {
  const DECK: RoleId[] = ['werewolf', 'cursed', 'seer', 'guard', 'witch', 'cupid', ...Array<RoleId>(5).fill('villager')];
  const [WOLF, CURSED, EYE, A, B] = [0, 1, 2, 6, 7];
  const PAIR: [PlayerId, PlayerId] = [CURSED, A];
  const night1 = (moves: Moves) => playNight(started(DECK), { cupid: [B, 8], ...moves });

  it('survives the bite, stays a secret by day and wakes up with the pack the next night', () => {
    const day = night1({ wolf: CURSED, seer: CURSED });
    expect(deadIds(day)).toEqual([]);
    expect(day.log).toContainEqual({ key: 'inspected', params: { id: CURSED, isWolf: false }, visibility: 'secret' });
    expect(day.players[CURSED]).toMatchObject({ role: 'cursed', turned: true, changedNight: null });
    expect(publicView(day).announcement).toEqual({ deaths: [], mayorLost: false });

    let state = toNight(day);
    expect(state.players[CURSED]).toMatchObject({ role: 'werewolf', dealtRole: 'cursed', turned: false });
    expect(taskOf(state, CURSED)).toMatchObject({ kind: 'wolf', pack: [WOLF], isNew: true });
    expect(taskOf(state, WOLF)).toMatchObject({ kind: 'wolf', pack: [CURSED], isNew: false });
    expect(taskOf(must(state, { type: 'inspect', actorId: EYE, target: CURSED }), EYE)).toMatchObject({ inspected: { isWolf: true } });
    state = toNight(playNight(state));
    expect(taskOf(state, CURSED)).toMatchObject({ kind: 'wolf', isNew: false });
  });

  it('does not turn when guarded, healed or poisoned as well', () => {
    for (const moves of [{ guard: CURSED }, { heal: true }]) {
      const state = night1({ wolf: CURSED, ...moves });
      expect(deadIds(state)).toEqual([]);
      expect(state.players[CURSED]!.turned).toBe(false);
      expect(toNight(state).players[CURSED]!.role).toBe('cursed');
    }
    const poisoned = night1({ wolf: CURSED, poison: CURSED });
    expect(deadIds(poisoned)).toEqual([CURSED]);
    expect(causeOf(poisoned, CURSED)).toBe('poison');
    expect(poisoned.players[CURSED]!.turned).toBe(false);
    const follows = night1({ cupid: PAIR, wolf: CURSED, poison: A });
    expect(deadIds(follows)).toEqual([CURSED, A]);
    expect(follows.players[CURSED]!.turned).toBe(false);
  });

  it('dies like anybody else from other causes', () => {
    expect(deadIds(night1({ poison: CURSED }))).toEqual([CURSED]);
    expect(deadIds(voteAll(toVote(night1({}), A), CURSED))).toEqual([CURSED]);
  });

  it('counts as a wolf at once in the win check', () => {
    const roles: RoleId[] = ['werewolf', 'cursed', 'villager', 'villager'];
    const won = settle(playNight(started(roles), { wolf: 1 }));
    expect(won).toMatchObject({ phase: 'end', winner: 'wolf' });
    expect(publicView(won).ending!.players[1]).toMatchObject({ dealtRole: 'cursed', role: 'werewolf' });

    const five: RoleId[] = ['werewolf', 'cursed', ...Array<RoleId>(5).fill('villager')];
    const state = settle(voteAll(toVote(playNight(started(five), { wolf: 1 }), 2), 0));
    expect(state).toMatchObject({ phase: 'night', winner: null });
    expect(taskOf(state, 1)).toMatchObject({ kind: 'wolf', isNew: true });
    expect(settle(voteAll(toVote(playNight(state), 2), 1)).winner).toBe('village');
  });

  it('keeps the lover and the title', () => {
    const state = toNight(toVote(night1({ cupid: PAIR, wolf: CURSED }), CURSED));
    expect(state).toMatchObject({ mayorId: CURSED });
    expect(state.players[CURSED]).toMatchObject({ role: 'werewolf', loverId: A });
    expect(state.players[A]!.loverId).toBe(CURSED);
  });

  it('stays unknown to the pack when lynched before waking up', () => {
    const state = settle(voteAll(toVote(night1({ wolf: CURSED }), A), CURSED));
    expect(state).toMatchObject({ phase: 'night', night: 2 });
    expect(state.players[CURSED]).toMatchObject({ alive: false, role: 'cursed' });
    expect(taskOf(state, WOLF)).toMatchObject({ pack: [] });
  });
});
