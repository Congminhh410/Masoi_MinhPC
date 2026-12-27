/** Seat index, also the passing order on a shared device. */
export type PlayerId = number;

/** Random source in [0, 1). Injected so that games can be replayed in tests. */
export type Rng = () => number;

export type RoleId =
  | 'werewolf'
  | 'seer'
  | 'guard'
  | 'witch'
  | 'hunter'
  | 'cupid'
  | 'elder'
  | 'fool'
  | 'thief'
  | 'tanner'
  | 'villager';

export type Team = 'village' | 'wolf' | 'third' | 'special';

export type ActionType = 'none' | 'pickOne' | 'pickTwo' | 'pickCard' | 'potions' | 'onDeath';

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
  /** The Hunter also shoots when killed by poison or by following a lover. */
  hunterAlwaysShoots: boolean;
  /** parity: wolves >= everyone else. wipe: no village-team player left. */
  wolfWin: 'parity' | 'wipe';
}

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
  | 'reveal'
  | 'night'
  /** Public death announcement: at dawn, and again for deaths caused by last words. */
  | 'dawn'
  | 'lastWords'
  | 'election'
  | 'discussion'
  | 'vote'
  | 'result'
  | 'end';

export type NightRound = 'thief' | 'cupid' | 'main' | 'witch';
export type NightJob = 'idle' | 'thief' | 'cupid' | 'guard' | 'wolf' | 'seer' | 'witch';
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
}

export interface NightData {
  guard: PlayerId | null;
  wolf: PlayerId | null;
  inspected: PlayerId | null;
  heal: boolean;
  poison: PlayerId | null;
}

export interface LastWordsTurn {
  id: PlayerId;
  /** demoted: a living Fool who must hand over the Mayor title. */
  cause: DeathCause | 'demoted';
}

export interface Poll {
  round: 1 | 2;
  candidates: PlayerId[];
  voters: PlayerId[];
  ballots: { by: PlayerId; to: PlayerId | null }[];
}

export type PollOutcome =
  | { type: 'revote' }
  | { type: 'mayor'; id: PlayerId; random: boolean }
  | { type: 'nobody'; reason: 'tie' | 'blank' }
  | { type: 'lynched'; id: PlayerId; deaths: PlayerId[] }
  | { type: 'foolRevealed'; id: PlayerId; losesVote: boolean };

export interface PollResult {
  kind: 'election' | 'lynch';
  totals: { id: PlayerId; votes: number }[];
  outcome: PollOutcome;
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
  kind: 'dawn' | 'extra';
  deaths: PlayerId[];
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
  healLeft: boolean;
  poisonLeft: boolean;
  lastGuarded: PlayerId | null;
  rounds: NightRound[];
  roundIndex: number;
  nightData: NightData;
  /** Players who finished the current reveal or night round. */
  submitted: PlayerId[];
  queue: LastWordsTurn[];
  /** Dead players whose death was not announced yet. */
  unannounced: PlayerId[];
  announcement: Announcement | null;
  /** What follows once the last-words queue is empty. */
  afterQueue: 'day' | 'night';
  poll: Poll | null;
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
  | { kind: 'wolf'; target: PlayerId | null }
  | { kind: 'seer' }
  | { kind: 'witch'; heal: boolean; poison: PlayerId | null };

export type Action =
  /** Role card seen. */
  | { type: 'ready'; actorId: PlayerId }
  /** Seer check: the answer appears in the private view before the turn is submitted. */
  | { type: 'inspect'; actorId: PlayerId; target: PlayerId }
  | { type: 'night'; actorId: PlayerId; choice: NightChoice }
  | { type: 'lastWords'; actorId: PlayerId; shot: PlayerId | null; heir: PlayerId | null }
  | { type: 'ballot'; actorId: PlayerId; target: PlayerId | null }
  /** Leaves a public screen. `from` makes a double tap or a late timer harmless. */
  | { type: 'continue'; actorId: PlayerId; from: 'dawn' | 'discussion' | 'result' };

export type ActionError =
  | 'wrongPhase'
  | 'wrongActor'
  | 'alreadySubmitted'
  | 'wrongAction'
  | 'badTarget'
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
  | 'cannotShoot'
  | 'heirRequired'
  | 'loverVote';

export type ActionResult = { ok: true; state: GameState } | { ok: false; error: ActionError };
