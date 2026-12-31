import { drawOne } from '../../server/bots';
import { ROLES, ROLE_IDS, isWolfRole, privateView, validateSetup } from '../engine';
import type { GameConfig, GameState, HouseRules, NightChoice, NightTask, PlayerId, RoleCounts, RoleId, Rng } from '../engine';
import { dealRoles } from '../engine/setup';
import type { SeatAction } from '../online/protocol';
import type { Desk, PracticeOptions, PracticeSetup } from './table';

export type SituationId =
  | 'night1'
  | 'justDied'
  | 'mayor'
  | 'cubDead'
  | 'diseasedBitten'
  | 'seerChecked'
  | 'seerDead'
  | 'guarded'
  | 'usedHeal'
  | 'usedPoison'
  | 'usedBoth'
  | 'twoBites'
  | 'noHeal'
  | 'noPoison'
  | 'noPotions'
  | 'hunterAimed'
  | 'elderBitten'
  | 'foolShown'
  | 'spareWolves0'
  | 'spareWolves1'
  | 'spareWolves2'
  | 'turned'
  | 'pairVillage'
  | 'pairWolf';

/** Why a setup cannot be played. */
export type PracticeProblem =
  /** Told by `validateSetup`. */
  | 'setup'
  | 'roleMissing'
  | 'mayorOff'
  | 'noCub'
  | 'noDiseased'
  | 'noSeer'
  | 'fewWolves'
  /** One more death would end the game. */
  | 'gameOver'
  | 'guardSelf'
  | 'coupleYou'
  | 'coupleWolf'
  /** The hanged Fool wins, and never shows the card. */
  | 'foolWins'
  /** The bitten Cursed makes the wolves win. */
  | 'turnedWins'
  | 'noDeal';

/** What is left out does not happen: no bite, no potion, nobody covered. */
interface NightPlan {
  bites?: PlayerId[];
  guard?: PlayerId;
  inspect?: PlayerId;
  heal?: PlayerId;
  poison?: PlayerId;
  hunter?: PlayerId;
}

interface DayPlan {
  elect?: PlayerId;
  lynch?: PlayerId;
}

interface Plan {
  nights?: NightPlan[];
  days?: DayPlan[];
  stop: { phase: 'night' | 'dawn' | 'discussion' | 'result'; night: number };
  /** Everybody who dies on the way. */
  dies?: PlayerId[];
  about?: PlayerId[];
  /** In this night a random Guard stays away from the victims. */
  guardAvoidsNight?: number;
  /** The couple of the Cupid. Missing: as the options say. */
  pair?: [PlayerId, PlayerId];
  /** What the user has already confirmed at the start. */
  confirm?: SeatAction;
}

export interface Script extends Required<Omit<Plan, 'guardAvoidsNight' | 'pair' | 'confirm'>> {
  guardAvoidsNight: number | null;
  confirm: SeatAction | null;
  /** For the Cupid, who may not pick somebody who dies on the way. */
  pair: [PlayerId, PlayerId] | null;
  isWolf(seat: PlayerId): boolean;
}

/** What the Witch still has. */
interface Potions {
  heal: boolean;
  poison: boolean;
}

export interface Deal {
  hands: RoleId[];
  spares: RoleId[];
  potions: Potions;
  script: Script | null;
}

interface Situation {
  id: SituationId;
  /** Missing: for every role. */
  roles?: RoleId[];
  /** The user names a player: another one, or anybody. */
  target?: 'other' | 'anyone';
  /** A state of the own role, chosen apart from the common situations. */
  preset?: true;
  /** How many of the two spare cards are wolves. */
  spareWolves?: 0 | 1 | 2;
  /** Missing: both. */
  potions?: Potions;
  problem?(setup: PracticeSetup): PracticeProblem | null;
  /** Null: not with these cards at these seats. */
  script?(hands: RoleId[], setup: PracticeSetup, rng: Rng): Plan | null;
}

export function shuffled<T>(items: T[], rng: Rng): T[] {
  const rest = [...items];
  return items.map(() => rest.splice(Math.floor(rng() * rest.length), 1)[0]!);
}

const cardsOf = (counts: RoleCounts, fits: (role: RoleId) => boolean) =>
  ROLE_IDS.reduce((sum, role) => sum + (fits(role) ? counts[role] : 0), 0);
const isVillage = (role: RoleId) => ROLES[role].team === 'village';

/** The game goes on after the death of one player who is no wolf. */
function survivesDeath({ config: { names, counts, rules } }: PracticeSetup, victim: RoleId): boolean {
  if (rules.wolfWin === 'wipe') return cardsOf(counts, isVillage) - (isVillage(victim) ? 1 : 0) > 0;
  const wolves = cardsOf(counts, isWolfRole);
  return names.length - 1 - wolves > wolves;
}

const seatsWith = (hands: RoleId[], fits: (role: RoleId) => boolean): PlayerId[] =>
  hands.flatMap((role, seat) => (seat > 0 && fits(role) ? [seat] : []));

/** A villager first. A wolf only when another death would end the game, never the Cub. */
function poisonVictim(hands: RoleId[], setup: PracticeSetup, rng: Rng, except: PlayerId | null): PlayerId | null {
  const pick = (fits: (role: RoleId) => boolean) => shuffled(seatsWith(hands, fits), rng).filter((seat) => seat !== except);
  const others = survivesDeath(setup, 'villager')
    ? [...pick((role) => role === 'villager'), ...pick((role) => !isWolfRole(role))]
    : [];
  return [...others, ...pick((role) => role === 'werewolf')][0] ?? null;
}

const healVictim = (hands: RoleId[], rng: Rng): PlayerId | null =>
  shuffled(seatsWith(hands, (role) => !isWolfRole(role)), rng)[0] ?? null;

/** These survive a bite, or cannot be bitten. */
const isHanged = (role: RoleId) => isWolfRole(role) || role === 'elder' || role === 'cursed';

export const SITUATIONS: Situation[] = [
  { id: 'night1' },
  {
    id: 'justDied',
    problem(setup) {
      const { role, options, config } = setup;
      if (options.couple === 'meVillage' || options.couple === 'meWolf') return 'coupleYou';
      if (isWolfRole(role)) return cardsOf(config.counts, isWolfRole) < 2 ? 'fewWolves' : null;
      return survivesDeath(setup, role) ? null : 'gameOver';
    },
    script: ([own]) =>
      isHanged(own!)
        ? { days: [{ lynch: 0 }], stop: { phase: 'result', night: 1 }, dies: [0] }
        : { nights: [{ bites: [0] }], stop: { phase: 'dawn', night: 1 }, dies: [0] },
  },
  {
    id: 'mayor',
    problem: ({ config }) => (config.rules.mayor ? null : 'mayorOff'),
    script: () => ({ days: [{ elect: 0 }], stop: { phase: 'discussion', night: 1 } }),
  },
  {
    id: 'cubDead',
    roles: ['werewolf'],
    problem({ config: { counts }, options }) {
      if (counts.wolfCub === 0) return 'noCub';
      return options.couple === 'meWolf' && counts.werewolf < 2 ? 'coupleWolf' : null;
    },
    script: (hands) => hangCub(hands),
  },
  {
    id: 'diseasedBitten',
    roles: ['werewolf'],
    problem: (setup) => bittenProblem(setup, 'diseased', 'noDiseased'),
    script: (hands) => biteRole(hands, 'diseased'),
  },
  {
    id: 'seerChecked',
    roles: ['seer'],
    target: 'other',
    script: (_, { options: { startWith } }) => ({
      nights: [{ inspect: startWith }],
      stop: { phase: 'night', night: 2 },
      about: [startWith],
    }),
  },
  {
    id: 'seerDead',
    roles: ['apprentice'],
    problem: (setup) => bittenProblem(setup, 'seer', 'noSeer'),
    script: (hands) => biteRole(hands, 'seer'),
  },
  {
    id: 'guarded',
    roles: ['guard'],
    target: 'anyone',
    problem: ({ config, options }) => (options.startWith === 0 && !config.rules.guardSelf ? 'guardSelf' : null),
    script: (_, { options: { startWith } }) => ({
      nights: [{ guard: startWith }],
      stop: { phase: 'night', night: 2 },
      about: [startWith],
    }),
  },
  {
    id: 'usedHeal',
    roles: ['witch'],
    script(hands, _, rng) {
      const heal = healVictim(hands, rng);
      return heal === null ? null : { nights: [{ bites: [heal], heal }], stop: { phase: 'night', night: 2 }, about: [heal] };
    },
  },
  {
    id: 'usedPoison',
    roles: ['witch'],
    script(hands, setup, rng) {
      const poison = poisonVictim(hands, setup, rng, null);
      return poison === null
        ? null
        : { nights: [{ poison }], stop: { phase: 'night', night: 2 }, dies: [poison], about: [poison] };
    },
  },
  {
    id: 'usedBoth',
    roles: ['witch'],
    script(hands, setup, rng) {
      const heal = healVictim(hands, rng);
      const poison = poisonVictim(hands, setup, rng, heal);
      if (heal === null || poison === null) return null;
      const both = setup.config.rules.witchBothPotions;
      return {
        nights: both ? [{ bites: [heal], heal, poison }] : [{ bites: [heal], heal }, { poison }],
        stop: { phase: 'night', night: both ? 2 : 3 },
        dies: [poison],
        about: [heal, poison],
      };
    },
  },
  {
    id: 'twoBites',
    roles: ['witch'],
    problem({ config: { counts } }) {
      if (counts.wolfCub === 0) return 'noCub';
      return counts.werewolf === 0 ? 'fewWolves' : null;
    },
    script(hands) {
      // The Witch and one more, or there are no two victims.
      return seatsWith(hands, (role) => !isWolfRole(role)).length === 0 ? null : { ...hangCub(hands), guardAvoidsNight: 2 };
    },
  },
  { id: 'noHeal', roles: ['witch'], preset: true, potions: { heal: false, poison: true } },
  { id: 'noPoison', roles: ['witch'], preset: true, potions: { heal: true, poison: false } },
  { id: 'noPotions', roles: ['witch'], preset: true, potions: { heal: false, poison: false } },
  {
    id: 'hunterAimed',
    roles: ['hunter'],
    preset: true,
    target: 'other',
    // A new night drops the pick of the last one, so the same pick is confirmed again.
    script: (_, { options: { startWith } }) => ({
      nights: [{ hunter: startWith }],
      stop: { phase: 'night', night: 2 },
      about: [startWith],
      confirm: { type: 'night', choice: { kind: 'hunter', target: startWith } },
    }),
  },
  {
    id: 'elderBitten',
    roles: ['elder'],
    preset: true,
    script: () => ({ nights: [{ bites: [0] }], stop: { phase: 'night', night: 2 } }),
  },
  {
    id: 'foolShown',
    roles: ['fool'],
    preset: true,
    problem: ({ config }) => (config.rules.fool === 'win' ? 'foolWins' : null),
    script: () => ({ days: [{ lynch: 0 }], stop: { phase: 'night', night: 2 } }),
  },
  { id: 'spareWolves0', roles: ['thief'], preset: true, spareWolves: 0 },
  { id: 'spareWolves1', roles: ['thief'], preset: true, spareWolves: 1, problem: spareWolfProblem },
  { id: 'spareWolves2', roles: ['thief'], preset: true, spareWolves: 2, problem: spareWolfProblem },
  {
    id: 'turned',
    roles: ['cursed'],
    preset: true,
    problem({ config: { names, counts, rules } }) {
      const wolves = cardsOf(counts, isWolfRole) + 1;
      const wins = rules.wolfWin === 'wipe' ? cardsOf(counts, isVillage) === 1 : wolves >= names.length - wolves;
      return wins ? 'turnedWins' : null;
    },
    script: () => ({ nights: [{ bites: [0] }], stop: { phase: 'night', night: 2 } }),
  },
  { id: 'pairVillage', roles: ['cupid'], preset: true, script: (hands, _, rng) => pairOthers(hands, isVillage, rng) },
  { id: 'pairWolf', roles: ['cupid'], preset: true, script: (hands, _, rng) => pairOthers(hands, isWolfRole, rng) },
];

/** A Thief who keeps the card must not leave a game without wolves. */
function spareWolfProblem({ config }: PracticeSetup): PracticeProblem | null {
  return cardsOf(config.counts, isWolfRole) < 2 ? 'fewWolves' : null;
}

/** Another player of the village, and one who `fits`. */
function pairOthers(hands: RoleId[], fits: (role: RoleId) => boolean, rng: Rng): Plan | null {
  const first = shuffled(seatsWith(hands, isVillage), rng)[0];
  const second = shuffled(seatsWith(hands, fits), rng).find((seat) => seat !== first);
  if (first === undefined || second === undefined) return null;
  return { pair: [first, second], stop: { phase: 'night', night: 2 }, about: [first, second] };
}

function hangCub(hands: RoleId[]): Plan {
  const cub = hands.indexOf('wolfCub');
  return { days: [{ lynch: cub }], stop: { phase: 'night', night: 2 }, dies: [cub], about: [cub] };
}

function biteRole(hands: RoleId[], role: RoleId): Plan {
  const seat = hands.indexOf(role);
  return { nights: [{ bites: [seat] }], stop: { phase: 'night', night: 2 }, dies: [seat], about: [seat] };
}

function bittenProblem(setup: PracticeSetup, role: RoleId, missing: PracticeProblem): PracticeProblem | null {
  if (setup.config.counts[role] === 0) return missing;
  return survivesDeath(setup, role) ? null : 'gameOver';
}

export const situationOf = (id: SituationId): Situation => SITUATIONS.find((situation) => situation.id === id)!;

export const situationsFor = (role: RoleId): Situation[] => SITUATIONS.filter(({ roles }) => !roles || roles.includes(role));

/** Which options mean something for this role and deck. */
export function usableOptions(role: RoleId, counts: RoleCounts, rules: HouseRules) {
  const isWolf = isWolfRole(role);
  const mates = isWolf && cardsOf(counts, isWolfRole) > 1;
  return {
    targetMe: !isWolf,
    mates,
    matesOnWolf: mates && rules.wolfBiteWolf,
    guard: counts.guard > 0 && role !== 'guard',
    witch: counts.witch > 0 && role !== 'witch',
    couple: counts.cupid > 0 && role !== 'cupid',
  };
}

/** Puts what does not apply, and so is not shown, back to its default. */
export function cleanOptions(options: PracticeOptions, role: RoleId, { counts, rules }: Pick<GameConfig, 'counts' | 'rules'>): PracticeOptions {
  const usable = usableOptions(role, counts, rules);
  const { target, guard, witch, mates, matesOnWolf, couple, startWith } = options;
  const start = situationsFor(role).some(({ id }) => id === options.start) ? options.start : 'night1';
  return {
    ...options,
    target: usable.targetMe || typeof target === 'number' ? target : 'random',
    guard: usable.guard ? guard : 'random',
    witch: usable.witch ? witch : 'random',
    mates: usable.mates ? mates : 'follow',
    matesOnWolf: usable.matesOnWolf ? matesOnWolf : 'random',
    couple: usable.couple ? couple : 'random',
    start,
    startWith: startWith === 0 && situationOf(start).target !== 'anyone' ? 1 : startWith,
  };
}

/** Null: impossible with these cards at these seats. */
function drawPair(hands: RoleId[], couple: PracticeOptions['couple'], dies: PlayerId[], rng: Rng): [PlayerId, PlayerId] | null {
  const free = shuffled([...hands.keys()], rng).filter((seat) => !dies.includes(seat));
  const others = free.filter((seat) => seat !== 0);
  const withMe = (fits: (role: RoleId) => boolean) => [0, others.find((seat) => fits(hands[seat]!))];
  const [a, b] = {
    random: () => free,
    withoutMe: () => others,
    meVillage: () => withMe(isVillage),
    meWolf: () => withMe(isWolfRole),
  }[couple]();
  return a === undefined || b === undefined || dies.includes(a) ? null : [a, b];
}

/** A role that may lie in the spare cards of the Thief could not do its part. */
function needsWholeDeck({ options }: PracticeSetup): boolean {
  const { start, guard, witch, mates, couple } = options;
  return start !== 'night1' || guard !== 'random' || witch !== 'random' || mates !== 'follow' || couple !== 'random';
}

function drawHands(setup: PracticeSetup, rng: Rng): Pick<Deal, 'hands' | 'spares'> {
  const { counts } = setup.config;
  if (!needsWholeDeck(setup)) return dealRoles(counts, rng);
  const deck = ROLE_IDS.flatMap((role) => Array<RoleId>(counts[role]).fill(role));
  const hands = shuffled(deck, rng);
  const spares: RoleId[] = counts.thief > 0 ? ['villager', 'villager'] : [];
  const { spareWolves = 0 } = situationOf(setup.options.start);
  for (let i = 0; i < spareWolves; i++) {
    const seat = hands.findIndex(isWolfRole);
    [hands[seat], spares[i]] = [spares[i]!, hands[seat]!];
  }
  return { hands, spares };
}

const MAX_DEALS = 500;

/** Cards for all, with the role of the user at seat 0, and how to reach the situation. Null: none was found. */
export function dealFor(setup: PracticeSetup, rng: Rng): Deal | null {
  const { role, options } = setup;
  const situation = situationOf(options.start);
  const { potions = { heal: true, poison: true } } = situation;
  const named = [options.target, options.votes, ...(situation.target ? [options.startWith] : [])];
  for (let i = 0; i < MAX_DEALS; i++) {
    const { hands, spares } = drawHands(setup, rng);
    const seat = hands.indexOf(role);
    if (seat < 0) continue;
    [hands[0], hands[seat]] = [hands[seat]!, hands[0]!];
    if (typeof options.target === 'number' && isWolfRole(hands[options.target]!)) continue;

    const plan = situation.script ? situation.script(hands, setup, rng) : null;
    if (situation.script && !plan) continue;
    const dies = plan?.dies ?? [];
    if (dies.some((id) => named.includes(id))) continue;
    const pair = hands.includes('cupid') ? (plan?.pair ?? drawPair(hands, options.couple, dies, rng)) : null;
    if (hands.includes('cupid') && !pair) continue;
    if (!plan) return { hands, spares, potions, script: null };
    const script: Script = {
      nights: [],
      days: [],
      about: [],
      guardAvoidsNight: null,
      confirm: null,
      ...plan,
      dies,
      pair,
      isWolf: (id) => isWolfRole(hands[id]!),
    };
    return { hands, spares, potions, script };
  }
  return null;
}

const SEED_LIMIT = 2147483647;

/** The same seed always gives the same numbers. */
export function seededBy(seed: number): Rng {
  return () => {
    seed = (seed * 48271) % SEED_LIMIT;
    return seed / SEED_LIMIT;
  };
}

/** For `seededBy`, which cannot start with 0. */
export const drawSeed = (rng: Rng): number => 1 + Math.floor(rng() * (SEED_LIMIT - 1));

/** Expects clean options, see `cleanOptions`. */
export function practiceProblem(setup: PracticeSetup): PracticeProblem | null {
  const { config, role, options } = setup;
  if (validateSetup(config).length > 0) return 'setup';
  if (config.counts[role] === 0) return 'roleMissing';
  const otherWolves = cardsOf(config.counts, isWolfRole) - (isWolfRole(role) ? 1 : 0);
  if (options.couple === 'meWolf' && otherWolves === 0) return 'coupleWolf';
  const problem = situationOf(options.start).problem?.(setup) ?? null;
  // Always the same seed, so that the answer does not change from one render to the next.
  return problem ?? (dealFor(setup, seededBy(1)) ? null : 'noDeal');
}

function plannedChoice(task: NightTask, plan: NightPlan, pair: Script['pair']): NightChoice {
  switch (task.kind) {
    case 'idle':
    case 'seer':
      return { kind: task.kind };
    case 'thief':
      return { kind: 'thief', card: null };
    case 'cupid':
      return { kind: 'cupid', pair: pair! };
    case 'guard':
      return { kind: 'guard', target: plan.guard ?? null };
    case 'hunter':
      return { kind: 'hunter', target: plan.hunter ?? null };
    case 'wolf':
      return { kind: 'wolf', targets: plan.bites ?? [] };
    case 'witch':
      return { kind: 'witch', heal: plan.heal ?? null, poison: plan.poison ?? null };
  }
}

/** For moves made here for a simulated player: a rejection is a bug. */
export function must(error: string | null): void {
  if (error) throw new Error(`Practice move rejected: ${error}`);
}

function playNight(desk: Desk, { nights, pair }: Script): void {
  const { step } = desk.room;
  const game = desk.room.game!;
  const plan = nights[game.night - 1] ?? {};
  const living = game.players.filter((player) => player.alive);
  // The whole pack has to point at the same players before the first wolf may confirm.
  for (const { id } of living) {
    const view = privateView(game, id);
    if (view.kind === 'night' && view.task.kind === 'wolf') must(desk.act(id, { type: 'wolfPick', targets: plan.bites ?? [] }));
  }
  for (const { id } of living) {
    const view = privateView(desk.room.game!, id);
    if (view.kind !== 'night') break;
    const { task } = view;
    if (task.kind === 'seer' && plan.inspect !== undefined) must(desk.act(id, { type: 'inspect', target: plan.inspect }));
    must(desk.act(id, { type: 'night', choice: plannedChoice(task, plan, pair) }));
  }
  if (desk.room.step === step) must(desk.leave('skip'));
}

function playPoll(desk: Desk, game: GameState, { days, dies }: Script): void {
  const plan = days[game.night - 1] ?? {};
  const survivor = () => drawOne(game.players.filter(({ id, alive }) => id > 0 && alive && !dies.includes(id)), desk.rng).id;
  const elected = plan.elect ?? survivor();
  const action = (loverId: PlayerId | null): SeatAction => {
    if (game.phase === 'verdict') return { type: 'judge', vote: loverId === game.trial!.id ? 'skip' : 'die' };
    if (game.phase === 'election') return { type: 'ballot', target: elected };
    // Lovers may not vote against each other.
    return { type: 'ballot', target: plan.lynch === undefined || plan.lynch === loverId ? null : plan.lynch };
  };
  for (const { id, alive, loverId } of game.players) if (alive) must(desk.act(id, action(loverId)));
}

function atStop({ phase, night, result }: GameState, { stop }: Script): boolean {
  // The election of a Mayor has a result as well.
  return phase === stop.phase && night === stop.night && (phase !== 'result' || result!.kind === 'lynch');
}

/** Plays every seat by the rules, from the first night up to the situation. */
export function playScript(desk: Desk, script: Script): void {
  for (;;) {
    const game = desk.room.game!;
    if (atStop(game, script)) {
      if (script.confirm) must(desk.act(0, script.confirm));
      return;
    }
    if (game.phase === 'end' || game.night > script.stop.night) throw new Error('Practice situation missed');
    switch (game.phase) {
      case 'night':
        playNight(desk, script);
        break;
      case 'election':
      case 'vote':
      case 'verdict':
        playPoll(desk, game, script);
        break;
      case 'dawn':
      case 'discussion':
      case 'result':
        must(desk.leave('next'));
        break;
      default:
        must(desk.leave('skip'));
    }
  }
}
