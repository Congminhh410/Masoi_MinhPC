/** Seat index, also the passing order on a shared device. */
export type PlayerId = number;

/** Random source in [0, 1). Injected so that games can be replayed in tests. */
export type Rng = () => number;

export type RoleId =
  | 'werewolf'
  | 'wolfCub'
  | 'seer'
  | 'apprentice'
  | 'guard'
  | 'witch'
  | 'hunter'
  | 'cupid'
  | 'elder'
  | 'fool'
  | 'thief'
  | 'tanner'
  | 'cursed'
  | 'diseased'
  | 'villager';

export type Team = 'village' | 'wolf' | 'third' | 'special';

export type ActionType = 'none' | 'pickOne' | 'pickTwo' | 'pickCard' | 'potions';

export interface RoleDef {
  id: RoleId;
  name: string;
  team: Team;
  description: string;
  /** Step 1-8 of the night order, null when the role never wakes up. */
  nightStep: number | null;
  onlyNightOne: boolean;
  actionType: ActionType;
  defaultCount: number;
  /** Smallest group for which the role is suggested. */
  minPlayers: number;
  houseRuleNotes: string;
}

export type RoleCounts = Record<RoleId, number>;

export interface HouseRules {
  /** Day 1 opens with the election of a Mayor. */
  mayor: boolean;
  guardSelf: boolean;
  guardNoRepeat: boolean;
  /** Hide the victim once the healing potion is used. */
  witchHideVictim: boolean;
  /** No witch turn once both potions are used. */
  witchSkipEmpty: boolean;
  witchSelfHeal: 'off' | 'first' | 'always';
  witchBothPotions: boolean;
  fool: 'noVote' | 'noMayor' | 'win';
  tanner: 'end' | 'side';
  elderArmour: 1 | 2;
  /** The Hunter also takes the picked player along when killed by poison or by following a lover. */
  hunterAlwaysShoots: boolean;
  /** The Hunter also takes the player picked last night along when he dies by day. */
  hunterLynch: boolean;
  /** Players who died at night speak before the day starts. */
  nightLastWords: boolean;
  /** A Mayor who loses the title names the next one. Off: the title is gone. */
  mayorSuccessor: boolean;
  /** parity: wolves >= everyone else. wipe: no village-team player left. */
  wolfWin: 'parity' | 'wipe';
  /** The pack may bite a wolf, if every living wolf has confirmed that name. Not on a shared device. */
  wolfBiteWolf: boolean;
  /** A night in which the pack can bite never ends without a bite. Not on a shared device. */
  wolfMustBite: boolean;
  /** When the Wolf Cub and the Diseased change the same night. block: no bite. cubOnly: one bite instead of two. */
  diseasedCub: 'block' | 'cubOnly';
}

/** Online only: what a tied pack does. */
export type WolfTie = 'random' | 'none';

/** All values are seconds. */
export interface Timers {
  night: number;
  discussion: number;
  vote: number;
  fakeWait: number;
}

export interface GameConfig {
  names: string[];
  counts: RoleCounts;
  rules: HouseRules;
  timers: Timers;
}

export type SetupError =
  | { code: 'playerCount' }
  | { code: 'emptyName' }
  | { code: 'duplicateName' }
  | { code: 'cardSum'; cards: number; players: number }
  | { code: 'specialCount'; role: RoleId }
  | { code: 'noWolf' }
  | { code: 'wolvesAlreadyWin' }
  | { code: 'timerRange'; timer: keyof Timers };

export type Phase =
  | 'night'
  /** Public death announcement. */
  | 'dawn'
  /** A player who died at night speaks. */
  | 'lastWords'
  /** The former Mayor names the next one. */
  | 'successor'
  | 'election'
  | 'discussion'
  /** Nominates one player for the gallows. */
  | 'vote'
  /** The accused speaks. */
  | 'gallows'
  /** Live or die for the accused. */
  | 'verdict'
  | 'result'
  | 'end';

export type NightRound = 'thief' | 'cupid' | 'main' | 'witch';
export type NightJob = 'idle' | 'thief' | 'cupid' | 'guard' | 'wolf' | 'seer' | 'hunter' | 'witch';
export type DeathCause = 'wolf' | 'poison' | 'lover' | 'shot' | 'lynch';
export type Winner = 'tanner' | 'fool' | 'lovers' | 'village' | 'wolf' | 'draw';

export interface Player {
  id: PlayerId;
  name: string;
  dealtRole: RoleId;
  role: RoleId;
  alive: boolean;
  canVote: boolean;
  loverId: PlayerId | null;
  armour: number;
  /** A Fool who survived a lynch and showed the card. */
  revealed: boolean;
  /** A bitten Cursed: a wolf for the win check only, until the next night starts. Never shown before. */
  turned: boolean;
  /** Night in which the player became a wolf or the Seer, so that the turn can tell it. */
  changedNight: number | null;
}

export interface NightData {
  guard: PlayerId | null;
  bites: PlayerId[];
  inspected: PlayerId | null;
  hunter: PlayerId | null;
  heal: PlayerId | null;
  poison: PlayerId | null;
}

export interface Poll {
  round: 1 | 2;
  candidates: PlayerId[];
  voters: PlayerId[];
  ballots: { by: PlayerId; to: PlayerId | null }[];
}

export type JudgeVote = 'live' | 'die' | 'skip';

/** The nominated player, until the village decided on life or death. */
export interface Trial {
  id: PlayerId;
  /** Of the nomination. */
  totals: PollResult['totals'];
  voters: PlayerId[];
  votes: { by: PlayerId; vote: JudgeVote }[];
}

export type PollOutcome =
  | { type: 'revote' }
  | { type: 'mayor'; id: PlayerId; random: boolean }
  | { type: 'heir'; id: PlayerId; random: boolean }
  | { type: 'nobody'; reason: 'tie' | 'blank' | 'agreed' }
  | { type: 'lynched'; id: PlayerId; deaths: PlayerId[] }
  | { type: 'spared'; id: PlayerId }
  | { type: 'foolRevealed'; id: PlayerId; losesVote: boolean };

export interface PollResult {
  kind: 'election' | 'lynch' | 'succession';
  /** 'count': the votes. 'fate': whether the accused lives, shown after the count of a verdict. */
  stage: 'count' | 'fate';
  totals: { id: PlayerId; votes: number }[];
  outcome: PollOutcome;
  /** Who voted what on life or death. null: no such vote, or the table decided by hand. */
  verdict: { live: PlayerId[]; die: PlayerId[]; skip: PlayerId[]; liveVotes: number; dieVotes: number } | null;
  /** The Mayor died, or is a Fool who lost the vote. */
  mayorLost: boolean;
}

export type LogKey =
  | 'gameStarted'
  | 'spareCards'
  | 'thiefTook'
  | 'thiefKept'
  | 'lovers'
  | 'nightStarted'
  | 'guarded'
  | 'wolvesChose'
  | 'wolvesNone'
  | 'wolvesDouble'
  | 'wolvesBlocked'
  | 'wolvesCubLost'
  | 'cursedTurned'
  | 'apprenticeRose'
  | 'inspected'
  | 'healed'
  | 'poisoned'
  | 'armourUsed'
  | 'died'
  | 'dawnDeaths'
  | 'dawnPeace'
  | 'extraDeaths'
  | 'hunterShot'
  | 'mayorElected'
  | 'mayorRevote'
  | 'mayorNamed'
  | 'mayorNone'
  | 'accused'
  | 'spared'
  | 'lynched'
  | 'nobodyLynched'
  | 'foolRevealed'
  | 'tannerSideWin'
  | 'gameEnded';

export interface LogEntry {
  key: LogKey;
  params: Record<string, string | number | boolean | number[] | string[]>;
  visibility: 'public' | 'secret';
}

export interface Announcement {
  deaths: PlayerId[];
  /** The Mayor is among them. */
  mayorLost: boolean;
}

/** Plain JSON data only, so that it can be cloned and later sent or stored. */
export interface GameState {
  config: GameConfig;
  phase: Phase;
  /** Number of the current night, and of the day that follows it. */
  night: number;
  players: Player[];
  spares: RoleId[];
  mayorId: PlayerId | null;
  /** First day on which the vote of the Mayor counts twice. */
  mayorSince: number;
  /** The former Mayor who still has to name the next one. */
  heirFrom: PlayerId | null;
  healLeft: boolean;
  poisonLeft: boolean;
  lastGuarded: PlayerId | null;
  rounds: NightRound[];
  roundIndex: number;
  nightData: NightData;
  /** Whom the Hunter takes along: picked in the last finished night, valid until the next one ends. */
  hunterPick: PlayerId | null;
  /** How many players the wolves may bite this night. */
  biteLimit: 0 | 1 | 2;
  /** The Diseased took the second bite of the Wolf Cub away tonight, see `diseasedCub`. */
  cubLost: boolean;
  /** The Wolf Cub died since the last night started, whatever the wolves may bite tonight. */
  cubDied: boolean;
  /** Deaths since the last night started that change the next one: Wolf Cub, Diseased, Seer. */
  pending: { double: boolean; blocked: boolean; seerDied: boolean };
  /** Players who finished the current night round. */
  submitted: PlayerId[];
  /** Players who still have to say their last words, by seat. */
  queue: PlayerId[];
  /** Also kept at the end of the game, like `result`: it tells who died last. */
  announcement: Announcement | null;
  /** What follows once nobody has to speak or to name a Mayor. */
  afterQueue: 'day' | 'night';
  poll: Poll | null;
  trial: Trial | null;
  result: PollResult | null;
  instantWinner: 'tanner' | 'fool' | null;
  sideWinners: PlayerId[];
  winner: Winner | null;
  log: LogEntry[];
}

export type NightChoice =
  | { kind: 'idle' }
  | { kind: 'thief'; card: 0 | 1 | null }
  | { kind: 'cupid'; pair: [PlayerId, PlayerId] }
  | { kind: 'guard'; target: PlayerId | null }
  | { kind: 'wolf'; targets: PlayerId[] }
  | { kind: 'seer' }
  | { kind: 'hunter'; target: PlayerId | null }
  | { kind: 'witch'; heal: PlayerId | null; poison: PlayerId | null };

export type Action =
  /** Seer check: the answer appears in the private view before the turn is submitted. */
  | { type: 'inspect'; actorId: PlayerId; target: PlayerId }
  | { type: 'night'; actorId: PlayerId; choice: NightChoice }
  /** The former Mayor names the next one. null: the app draws. */
  | { type: 'heir'; actorId: PlayerId; target: PlayerId | null }
  | { type: 'ballot'; actorId: PlayerId; target: PlayerId | null }
  /** Closes the open poll with the choice of the whole table. null: nobody is lynched. */
  | { type: 'decide'; actorId: PlayerId; target: PlayerId | null }
  | { type: 'judge'; actorId: PlayerId; vote: JudgeVote }
  /** Closes the verdict with the choice of the whole table. */
  | { type: 'sentence'; actorId: PlayerId; hang: boolean }
  /** Goes back from an untouched lynch vote to the discussion. */
  | { type: 'reopen'; actorId: PlayerId }
  /** Leaves a public screen. `from` makes a double tap or a late timer harmless. */
  | { type: 'continue'; actorId: PlayerId; from: 'dawn' | 'lastWords' | 'discussion' | 'gallows' | 'result' };

export type ActionError =
  | 'wrongPhase'
  | 'wrongActor'
  | 'alreadySubmitted'
  | 'wrongAction'
  | 'badTarget'
  | 'selfTarget'
  | 'guardSelf'
  | 'guardRepeat'
  | 'alreadyInspected'
  | 'thiefForced'
  | 'badPair'
  | 'noHeal'
  | 'noPoison'
  | 'noVictim'
  | 'selfHeal'
  | 'onePotion'
  | 'samePlayer';

export type ActionResult = { ok: true; state: GameState } | { ok: false; error: ActionError };
