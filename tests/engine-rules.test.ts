import { describe, expect, it } from 'vitest';
import { applyAction, createGame, defaultRules, defaultTimers, nightDeaths, privateView, publicView, rankWolfVotes, resolveWolfVotes, ROLE_IDS, rolesInGame } from '../src/engine';
import type {
  Action,
  ActionError,
  GameState,
  HouseRules,
  NightChoice,
  NightTask,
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
  must(state, { type: 'continue', actorId: 0, from: state.phase as 'dawn' | 'discussion' | 'result' });

const deadIds = (state: GameState) => state.players.filter((p) => !p.alive).map((p) => p.id);

/** Every voter votes for `target` when allowed, otherwise blank. */
function voteAll(start: GameState, target: PlayerId | null | ((voter: PlayerId) => PlayerId | null)): GameState {
  let state = start;
  while (state.phase === 'election' || state.phase === 'vote') {
    const voter = publicView(state).waitingFor[0]!;
    let choice = typeof target === 'function' ? target(voter) : target;
    if (state.phase === 'vote' && choice !== null && state.players[voter]!.loverId === choice) choice = null;
    state = must(state, { type: 'ballot', actorId: voter, target: choice });
  }
  return state;
}

/** For a step that must not draw a random number. */
const noRng = (): number => {
  throw new Error('unexpected random draw');
};

const lastWords = (state: GameState, actorId: PlayerId, shot: PlayerId | null = null, heir: PlayerId | null = null) =>
  must(state, { type: 'lastWords', actorId, shot, heir });

/** Leaves announcements and last words (no shot, lowest seat inherits) until something else starts. */
function settle(start: GameState): GameState {
  let state = start;
  while (state.phase === 'dawn' || state.phase === 'lastWords' || state.phase === 'result') {
    if (state.phase !== 'lastWords') {
      state = next(state);
      continue;
    }
    const id = state.queue[0]!.id;
    const view = privateView(state, id);
    state = lastWords(state, id, null, view.kind === 'lastWords' ? (view.heirs[0] ?? null) : null);
  }
  return state;
}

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
    expect(errorOf(state, { type: 'inspect', actorId: SEER, target: SEER })).toBe('badTarget');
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
    let state = playNight(started(['werewolf', 'cupid', 'hunter', 'villager']), { cupid: [0, 3], wolf: 1 });
    state = next(voteAll(toVote(state, 0), 2));
    state = settle(lastWords(state, 2, 0));
    expect(deadIds(state)).toEqual([0, 1, 2, 3]);
    expect(state.winner).toBe('draw');
  });

  it('checks the win only after the whole death chain', () => {
    const start = toNight(playNight(started(['werewolf', 'hunter', 'villager', 'villager']), { wolf: 2 }));
    const state = next(playNight(start, { wolf: 1 }));
    expect(state.phase).toBe('lastWords');
    expect(settle(state).winner).toBe('wolf');
    const heir = state.mayorId === 1 ? 3 : null;
    expect(settle(lastWords(state, 1, 0, heir)).winner).toBe('village');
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
    const shot = lastWords(next(playNight(started(DECK), { wolf: HUNTER })), HUNTER, ELDER);
    expect(deadIds(shot)).toEqual([ELDER, HUNTER]);
  });
});

describe('GĐ-5 Hunter and death chains', () => {
  const mayShoot = (state: GameState, id: PlayerId) => {
    const view = privateView(state, id);
    return view.kind === 'lastWords' && view.canShoot;
  };
  const LOVE: RoleId[] = [
    ...(['werewolf', 'werewolf', 'cupid', 'hunter', 'witch'] as const),
    ...Array<RoleId>(5).fill('villager'),
  ];

  /** `id` speaks now, and the table still believes that `secretlyDead` are alive. */
  function expectSpeaker(state: GameState, id: PlayerId, secretlyDead: PlayerId[] = []) {
    expect(state.phase).toBe('lastWords');
    const { waitingFor, players } = publicView(state);
    expect(waitingFor).toEqual([id]);
    expect(players[id]!.alive).toBe(false);
    expect(privateView(state, id)).toMatchObject({ targets: expect.arrayContaining(secretlyDead) });
    for (const other of secretlyDead) expect(players[other]!.alive).toBe(true);
  }

  function expectExtra(state: GameState, deaths: PlayerId[]) {
    expect(state.phase).toBe('dawn');
    const { announcement, players } = publicView(state);
    expect(announcement).toEqual({ kind: 'extra', deaths });
    for (const id of deaths) expect(players[id]!.alive).toBe(false);
  }

  it('may shoot or decline; others may not shoot', () => {
    const state = next(playNight(started(BASE), { wolf: HUNTER, poison: V1 }));
    expect(errorOf(state, { type: 'lastWords', actorId: V1, shot: W1, heir: null })).toBe('wrongActor');
    expect(errorOf(state, { type: 'lastWords', actorId: HUNTER, shot: V1, heir: null })).toBe('badTarget');
    const declined = lastWords(state, HUNTER);
    expect(deadIds(declined)).toEqual([HUNTER, V1]);
    expect(errorOf(declined, { type: 'lastWords', actorId: V1, shot: W1, heir: null })).toBe('cannotShoot');
  });

  it('shoots after any death by default, but not after poison or a lover with the rule off', () => {
    const poisoned = (rules: Partial<HouseRules>) => next(playNight(started(BASE, rules), { poison: HUNTER }));
    expect(mayShoot(poisoned({}), HUNTER)).toBe(true);
    expect(mayShoot(poisoned({ hunterAlwaysShoots: false }), HUNTER)).toBe(false);
    const follows = (rules: Partial<HouseRules>) => next(playNight(started(LOVE, rules), { cupid: [3, 5], poison: 5 }));
    expect(mayShoot(follows({}), 3)).toBe(true);
    expect(mayShoot(follows({ hunterAlwaysShoots: false }), 3)).toBe(false);
    const bitten = next(playNight(started(BASE, { hunterAlwaysShoots: false }), { wolf: HUNTER }));
    expect(mayShoot(bitten, HUNTER)).toBe(true);
  });

  it('counts bitten and poisoned in one night as bitten (D2)', () => {
    const state = next(playNight(started(BASE, { hunterAlwaysShoots: false }), { wolf: HUNTER, poison: HUNTER }));
    expect(state.queue).toEqual([{ id: HUNTER, cause: 'wolf' }]);
    expect(mayShoot(state, HUNTER)).toBe(true);
  });

  it('resolves Hunter, lover and Mayor in one chain', () => {
    // Hunter 3 is Mayor and in love with 5: he shoots 6 and names 7.
    let state = voteAll(toVote(playNight(started(LOVE), { cupid: [3, 5] }), 3), 3);
    expect(state.result?.outcome).toEqual({ type: 'lynched', id: 3, deaths: [3, 5] });
    state = next(state);
    expect(errorOf(state, { type: 'lastWords', actorId: 3, shot: 6, heir: null })).toBe('heirRequired');
    expect(errorOf(state, { type: 'lastWords', actorId: 3, shot: 6, heir: 6 })).toBe('badTarget');
    expect(errorOf(state, { type: 'lastWords', actorId: 3, shot: 6, heir: 5 })).toBe('badTarget');
    state = lastWords(state, 3, 6, 7);
    expect(state.mayorId).toBe(7);
    // 5 was announced with 3, so he speaks first and still sees 6 among the living.
    expectSpeaker(state, 5, [6]);
    state = lastWords(state, 5);
    expectExtra(state, [6]);
    state = next(state);
    expectSpeaker(state, 6);
    state = lastWords(state, 6);
    expect(state).toMatchObject({ phase: 'night', night: 2 });
  });

  it('lets every announced player speak before a shot is announced, so nothing exposes the Hunter', () => {
    let state = next(playNight(started(BASE), { wolf: HUNTER, poison: V2 }));
    expectSpeaker(state, HUNTER, [V1]);
    state = lastWords(state, HUNTER, V1);
    expect(deadIds(state)).toEqual([HUNTER, V1, V2]);
    expectSpeaker(state, V2, [V1]);
    state = lastWords(state, V2);
    expectExtra(state, [V1]);
    state = next(state);
    expectSpeaker(state, V1);
    expect(lastWords(state, V1).phase).toBe('election');
  });

  it('announces a shot at once when the Hunter speaks last', () => {
    let state = next(playNight(started(BASE), { wolf: HUNTER, poison: GUARD }));
    state = lastWords(state, GUARD);
    state = lastWords(state, HUNTER, V1);
    expectExtra(state, [V1]);
    state = next(state);
    expectSpeaker(state, V1);
    expect(lastWords(state, V1).phase).toBe('election');
  });

  it('announces the lover of a shot player together with him', () => {
    let state = next(playNight(started(LOVE), { cupid: [6, 7], wolf: 3, poison: 5 }));
    state = lastWords(state, 3, 6);
    expectSpeaker(state, 5, [6, 7]);
    state = lastWords(state, 5);
    expectExtra(state, [6, 7]);
    state = next(state);
    expectSpeaker(state, 6);
    state = lastWords(state, 6);
    expectSpeaker(state, 7);
    expect(lastWords(state, 7).phase).toBe('election');
  });

  it('checks the win only after the shot player has spoken', () => {
    const roles: RoleId[] = ['werewolf', 'hunter', 'witch', 'villager', 'villager', 'villager'];
    let state = lastWords(next(playNight(started(roles), { wolf: 1, poison: 3 })), 1, 0);
    expect(state).toMatchObject({ phase: 'lastWords', winner: null });
    state = lastWords(state, 3);
    expect(state).toMatchObject({ phase: 'dawn', winner: null });
    state = next(state);
    expect(state).toMatchObject({ phase: 'lastWords', winner: null });
    expect(lastWords(state, 0)).toMatchObject({ phase: 'end', winner: 'village' });
  });

  it('draws a living heir when the Mayor names somebody who was just shot', () => {
    const start = toNight(toVote(playNight(started(LOVE), { cupid: [8, 9] }), 5));
    const state = lastWords(next(playNight(start, { wolf: 3, poison: 5 })), 3, 6);
    expect(privateView(state, 5)).toMatchObject({ namesHeir: true, heirs: [0, 1, 2, 4, 6, 7, 8, 9] });
    expect(errorOf(state, { type: 'lastWords', actorId: 5, shot: null, heir: null })).toBe('heirRequired');

    const name = (heir: PlayerId, random: () => number) => {
      const result = applyAction(state, { type: 'lastWords', actorId: 5, shot: null, heir }, random);
      if (!result.ok) throw new Error(result.error);
      return result.state;
    };
    for (const [value, heir] of [[0, 0], [0.999, 9]] as const) {
      const named = name(6, () => value);
      expect(named.mayorId).toBe(heir);
      // The shot is announced right after this turn, so its entry comes last.
      expect(named.log.slice(-2)).toEqual([
        { key: 'mayorNamed', params: { id: heir }, visibility: 'public' },
        { key: 'extraDeaths', params: { ids: [6] }, visibility: 'public' },
      ]);
    }
    expect(name(7, noRng).mayorId).toBe(7);
  });

  it('leaves the village without a Mayor when no living heir is left', () => {
    const start = playNight(started(['hunter', 'werewolf', 'cupid', 'fool']), { cupid: [0, 2] });
    let state = next(voteAll(toVote(start, 2), 3));
    expect(state).toMatchObject({ phase: 'night', night: 2, mayorId: 2 });
    state = lastWords(next(playNight(state, { wolf: 0 })), 0, 1);
    expect(privateView(state, 2)).toMatchObject({ namesHeir: true, heirs: [1] });
    const result = applyAction(state, { type: 'lastWords', actorId: 2, shot: null, heir: 1 }, noRng);
    if (!result.ok) throw new Error(result.error);
    expect(result.state.mayorId).toBeNull();
    expect(result.state.log.at(-2)).toEqual({ key: 'mayorNone', params: {}, visibility: 'public' });
  });

  it('never draws a revealed Fool as heir', () => {
    const roles: RoleId[] = ['werewolf', 'fool', 'hunter', 'witch', ...Array<RoleId>(4).fill('villager')];
    let state = next(voteAll(toVote(playNight(started(roles)), 4), 1));
    expect(state.players[1]).toMatchObject({ alive: true, revealed: true });
    state = lastWords(next(playNight(state, { wolf: 2, poison: 4 })), 2, 5);
    const drawn = [0, 0.25, 0.5, 0.75].map((value) => {
      const result = applyAction(state, { type: 'lastWords', actorId: 4, shot: null, heir: 5 }, () => value);
      return result.ok ? result.state.mayorId : result.error;
    });
    expect(drawn).toEqual([0, 3, 6, 7]);
  });

  it('lets an heir who dies in the same chain name the next Mayor', () => {
    // Mayor 2 is poisoned and names 5; Hunter 3 is bitten and shoots 5; 5 then names 6.
    const start = toNight(toVote(playNight(started(LOVE), { cupid: [8, 9] }), 2));
    let state = next(playNight(start, { wolf: 3, poison: 2 }));
    state = lastWords(state, 2, null, 5);
    state = next(lastWords(state, 3, 5));
    expect(state.queue).toEqual([{ id: 5, cause: 'shot' }]);
    state = lastWords(state, 5, null, 6);
    expect(state.mayorId).toBe(6);
  });

  it('announces deaths sorted by seat and without a cause', () => {
    const state = playNight(started(LOVE), { cupid: [3, 5], wolf: 5, poison: 1 });
    expect(publicView(state).announcement).toEqual({ kind: 'dawn', deaths: [1, 3, 5] });
    expect(publicView(state).log.at(-1)).toEqual({
      key: 'dawnDeaths',
      params: { day: 1, ids: [1, 3, 5] },
      visibility: 'public',
    });
    expect(next(state).queue.map((turn) => turn.id)).toEqual([1, 3, 5]);
  });
});

describe('GĐ-6 Fool and Tanner', () => {
  const FOOL_DECK: RoleId[] = ['werewolf', 'fool', 'villager', 'villager', 'villager', 'villager'];
  const TANNER_DECK: RoleId[] = ['werewolf', 'tanner', 'villager', 'villager', 'villager', 'villager'];

  it('the Fool survives the first lynch, loses the vote and hands over the title', () => {
    let state = voteAll(toVote(playNight(started(FOOL_DECK)), 1), 1);
    expect(state.result?.outcome).toEqual({ type: 'foolRevealed', id: 1, losesVote: true });
    expect(publicView(state).players[1]).toMatchObject({ alive: true, shownRole: 'fool', canVote: false });
    state = next(state);
    expect(state.queue).toEqual([{ id: 1, cause: 'demoted' }]);
    expect(privateView(state, 1)).toMatchObject({ canShoot: false, namesHeir: true, heirs: [0, 2, 3, 4, 5] });
    state = lastWords(state, 1, null, 2);
    expect(state.mayorId).toBe(2);
    state = toVote(playNight(state), 0);
    expect(state.poll!.voters).toEqual([0, 2, 3, 4, 5]);
    expect(deadIds(voteAll(state, 1))).toEqual([1]);
  });

  it('with "noMayor" he keeps the vote but can never become Mayor', () => {
    let state = voteAll(toVote(playNight(started(FOOL_DECK, { fool: 'noMayor' })), 2), 1);
    expect(state.result?.outcome).toMatchObject({ type: 'foolRevealed', losesVote: false });
    state = toVote(playNight(settle(state)), 0);
    expect(state.poll!.voters).toContain(1);
    state = next(voteAll(state, 2));
    expect(privateView(state, 2)).toMatchObject({ namesHeir: true, heirs: [0, 3, 4, 5] });
    expect(errorOf(state, { type: 'lastWords', actorId: 2, shot: null, heir: 1 })).toBe('badTarget');
  });

  it('with "win" the lynched Fool wins at once', () => {
    const state = next(voteAll(toVote(playNight(started(FOOL_DECK, { fool: 'win' })), 0), 1));
    expect(state).toMatchObject({ phase: 'end', winner: 'fool' });
  });

  it('the Fool has no protection at night', () => {
    expect(deadIds(playNight(started(FOOL_DECK), { wolf: 1 }))).toEqual([1]);
  });

  it('the lynched Tanner wins at once, before anybody else', () => {
    const voted = voteAll(toVote(playNight(started(TANNER_DECK)), 0), 1);
    expect(publicView(voted).result?.outcome).toEqual({ type: 'lynched', id: 1, deaths: [1] });
    expect(next(voted)).toMatchObject({ phase: 'end', winner: 'tanner' });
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
      totals: [{ id: V1, votes: 3 }],
      outcome: { type: 'mayor', id: V1, random: false },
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

  it('counts the Mayor twice in a lynch and publishes totals only', () => {
    const vote = toVote(playNight(started(BASE)), V1);
    const state = voteAll(vote, (voter) => (voter === V1 ? W1 : voter === W1 ? V1 : null));
    expect(publicView(state).result).toEqual({
      kind: 'lynch',
      totals: [
        { id: W1, votes: 2 },
        { id: V1, votes: 1 },
      ],
      outcome: { type: 'lynched', id: W1, deaths: [W1] },
    });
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

  it('forbids lovers to lynch each other, but not to elect each other (D2)', () => {
    const roles: RoleId[] = ['werewolf', 'cupid', 'villager', 'villager', 'villager'];
    const state = next(playNight(started(roles), { cupid: [2, 3] }));
    const ballot: Action = { type: 'ballot', actorId: 2, target: 3 };
    expect(errorOf(state, ballot)).toBeNull();
    const vote = toVote(voteAll(state, 0), 0);
    expect(errorOf(vote, ballot)).toBe('loverVote');
    expect(privateView(vote, 2)).toMatchObject({ options: expect.arrayContaining([{ id: 3, isLover: true }]) });
  });

  it('does not let the dead vote or be voted for', () => {
    const vote = toVote(playNight(started(BASE), { wolf: V3 }), V1);
    expect(errorOf(vote, { type: 'ballot', actorId: V3, target: W1 })).toBe('wrongActor');
    expect(errorOf(vote, { type: 'ballot', actorId: V1, target: V3 })).toBe('badTarget');
  });
});

describe('table vote', () => {
  const FOOL_DECK: RoleId[] = ['werewolf', 'fool', 'villager', 'villager', 'villager', 'villager'];
  const election = (roles = BASE, moves: Moves = {}) => settle(playNight(started(roles), moves));

  /** Also proves that a table vote never draws. */
  function decide(state: GameState, target: PlayerId | null): GameState {
    const result = applyAction(state, { type: 'decide', actorId: 0, target }, noRng);
    if (!result.ok) throw new Error(`decide rejected: ${result.error}`);
    return result.state;
  }
  const refused = (state: GameState, target: PlayerId | null) => errorOf(state, { type: 'decide', actorId: 0, target });
  const reopen: Action = { type: 'reopen', actorId: 0 };
  /** The lynch vote of day 1, with every vote of the day decided by the table. */
  const lynchVote = (start: GameState, mayor: PlayerId) => next(next(decide(settle(start), mayor)));

  it('elects the Mayor at once, without totals, a revote or a draw', () => {
    const state = decide(election(), V1);
    expect(state).toMatchObject({ phase: 'result', mayorId: V1 });
    expect(publicView(state).result).toEqual({ kind: 'election', totals: [], outcome: { type: 'mayor', id: V1, random: false } });
    expect(next(state).phase).toBe('discussion');
  });

  it('lynches with the same consequences as counted ballots', () => {
    const vote = lynchVote(playNight(started(BASE)), V1);
    expect(publicView(vote).poll!.candidates).toEqual([W1, W2, SEER, GUARD, WITCH, HUNTER, V1, V2, V3]);
    let state = decide(vote, HUNTER);
    expect(publicView(state).result).toEqual({ kind: 'lynch', totals: [], outcome: { type: 'lynched', id: HUNTER, deaths: [HUNTER] } });
    state = lastWords(next(state), HUNTER, W1);
    expect(state.announcement).toEqual({ kind: 'extra', deaths: [W1] });
    expect(settle(state)).toMatchObject({ phase: 'night', night: 2 });

    state = next(decide(vote, V1));
    expect(privateView(state, V1)).toMatchObject({ kind: 'lastWords', namesHeir: true });
    expect(lastWords(state, V1, null, V2)).toMatchObject({ phase: 'night', mayorId: V2 });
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
    expect(state.mayorId).toBe(fool === 'noVote' ? 0 : 1);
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
    expect(state.result).toEqual({ kind: 'lynch', totals: [], outcome: { type: 'nobody', reason: 'agreed' } });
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
    const shot = lastWords(next(playNight(started(BASE), { wolf: HUNTER })), HUNTER, SEER);
    expect(deaths(settle(shot))).toEqual([SEER, HUNTER]);

    // The lynched Hunter takes somebody along: both belong to the day before.
    const lynched = next(decide(lynchVote(playNight(started(BASE), { wolf: V3 }), V1), HUNTER));
    const night2 = settle(lastWords(lynched, HUNTER, V2));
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
    const killed = next(playNight(started(BASE, rules), { wolf: V1 }));
    expect(privateView(killed, V1)).toMatchObject({ kind: 'lastWords', namesHeir: false, heirs: [] });
    expect(lastWords(killed, V1)).toMatchObject({ phase: 'discussion', mayorId: null });
  });

  it.each(['noVote', 'noMayor'] as const)('gives a revealed Fool (%s) no turn and has no Mayor up to the end', (fool) => {
    const roles: RoleId[] = ['werewolf', 'fool', 'villager', 'villager', 'villager', 'villager'];
    let state = voteAll(toVote(playNight(started(roles, { mayor: false, fool })), 0), 1);
    expect(state.result?.outcome).toMatchObject({ type: 'foolRevealed', id: 1, losesVote: fool === 'noVote' });
    expect(state.queue).toEqual([]);
    state = next(state);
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
    expect(errorOf(night, { type: 'lastWords', actorId: 0, shot: null, heir: null })).toBe('wrongPhase');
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

  it('plays random games to an end and shows no role or secret in public before it', () => {
    const roles: RoleId[] = ['werewolf', ...ROLE_IDS];
    const counts = Object.fromEntries(ROLE_IDS.map((role) => [role, role === 'werewolf' ? 2 : 1])) as RoleCounts;
    const names = roles.map((_, i) => `P${i}`);
    const winners = new Set<string>();

    for (let seed = 1; seed <= 40; seed++) {
      const random = seededRng(seed);
      const pick = <T,>(items: T[]): T | null => items[Math.floor(random() * items.length)] ?? null;
      const game = createGame({ names, counts, rules: { ...defaultRules(), mayor: seed % 2 === 0, tanner: 'side' }, timers: defaultTimers() }, random);
      if (!game.ok) throw new Error('setup rejected');
      let state = game.state;

      for (let step = 0; state.phase !== 'end'; step++) {
        if (step > 5000) throw new Error(`seed ${seed} does not end`);
        const view = publicView(state);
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
            bites:
              task.kind === 'wolf'
                ? task.targets.map((id) => ({ id, rank: random() })).sort((a, b) => a.rank - b.rank).slice(0, task.limit).map(({ id }) => id)
                : undefined,
            heal: isWitch && random() < 0.5 ? (pick(task.healable) ?? undefined) : undefined,
            poison: isWitch && task.poisonLeft && random() < 0.3 ? target : undefined,
          };
          action = { type: 'night', actorId, choice: choiceFor(task, moves, 0) };
        } else if (mine.kind === 'lastWords') {
          expect(state.unannounced).not.toContain(actorId);
          const others = view.players.filter((p) => p.alive && p.id !== actorId).map((p) => p.id);
          expect(mine.targets).toEqual(others);
          const shot = mine.canShoot ? pick(mine.targets) : null;
          action = { type: 'lastWords', actorId, shot, heir: pick(mine.heirs.filter((id) => id !== shot)) };
        } else if (mine.kind === 'ballot') {
          action = { type: 'ballot', actorId, target: pick(mine.options.filter((o) => !o.isLover).map((o) => o.id)) };
        } else {
          action = { type: 'continue', actorId, from: state.phase as 'dawn' | 'discussion' | 'result' };
        }
        state = must(state, action);
      }

      winners.add(state.winner!);
      const { ending, log } = publicView(state);
      expect(ending!.players).toHaveLength(names.length);
      expect(log.some((entry) => entry.visibility === 'secret')).toBe(true);
    }
    expect(winners).toContain('village');
    expect(winners).toContain('wolf');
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
    expect(taskOf(state, CUB)).toMatchObject({ kind: 'wolf', pack: [WOLF], limit: 1, isNew: false });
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
    ['shot', () => toNight(lastWords(next(night1({ wolf: GUN })), GUN, CUB))],
    ['lover', () => toNight(night1({ cupid: [CUB, A], poison: A }))],
  ])('gives two bites in the very next night after death by %s', (_label, start) => {
    const state = settle(start());
    expect(state).toMatchObject({ phase: 'night', night: 2 });
    expect(bitesTonight(state)).toBe(2);
    expect(taskOf(state, WOLF)).toMatchObject({ limit: 2 });
    expect(secretKeys(state)).toContain('wolvesDouble');
    const later = playNight(state, { bites: [B, C] });
    expect(deadIds(later)).toEqual(expect.arrayContaining([B, C]));
    expect(bitesTonight(toNight(later))).toBe(1);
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
    expect(state.queue).toEqual(LOVERS.map((id) => ({ id, cause: 'wolf' })));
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
    expect(taskOf(state, WOLF)).toMatchObject({ kind: 'wolf', limit: 0 });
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
    expect(bitesTonight(toNight(lastWords(next(playNight(started(DECK), { wolf: GUN })), GUN, SICK)))).toBe(1);
    expect(bitesTonight(settle(voteAll(toVote(playNight(started(DECK)), A), SICK)))).toBe(1);
  });

  it('takes the double bite away for good', () => {
    const state = after({ wolf: SICK, poison: CUB });
    expect(bitesTonight(state)).toBe(0);
    expect(secretKeys(state)).not.toContain('wolvesDouble');
    expect(bitesTonight(toNight(playNight(state)))).toBe(1);
  });

  it('is bitten together with a lover in a double night and still blocks the next one', () => {
    const roles: RoleId[] = [...DECK, 'cupid', 'villager'];
    const start = toNight(playNight(started(roles), { cupid: [SICK, A], poison: CUB }));
    expect(bitesTonight(toNight(playNight(start, { bites: [A, SICK] })))).toBe(0);
    // Only following the lover is no bite.
    expect(bitesTonight(toNight(playNight(start, { bites: [A, B] })))).toBe(1);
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
    expect(publicView(day).announcement).toEqual({ kind: 'dawn', deaths: [] });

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
    expect(poisoned.queue).toEqual([{ id: CURSED, cause: 'poison' }]);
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
