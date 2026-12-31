import type {
  ActionError,
  HouseRules,
  JudgeVote,
  NightChoice,
  PlayerId,
  PrivateView,
  PublicView,
  RoleCounts,
  RoleId,
  SetupError,
  Timers,
  WolfTie,
} from '../engine';

/** Input is still accepted this long after a deadline, and `tick` only after it. */
export const GRACE_MS = 1000;
/** How long the host must be offline before others may continue (room option) or end a pause (always). */
export const HOST_AWAY_MS = 60_000;
/** The host may end a night step only after this time plus a random part, so that the step of a dead role does not stand out. */
export const NIGHT_MIN_MS = 10_000;
export const NIGHT_MIN_SPREAD_MS = 5_000;
/** After this time the minimum of every night step is over. */
export const NIGHT_MIN_MAX_MS = NIGHT_MIN_MS + NIGHT_MIN_SPREAD_MS;
export const NAME_LENGTH = 16;
export const CODE_LENGTH = 4;
export const AVATAR_COUNT = 12;

/** For bots and for players of an older version, who never chose an avatar. */
export const pidAvatar = (pid: string) => Number(pid.slice(1)) % AVATAR_COUNT;

export interface RoomSettings {
  /** null: follow the suggestion for the current number of players. */
  counts: RoleCounts | null;
  rules: HouseRules;
  timers: Timers;
  wolfTie: WolfTie;
  continueWithoutHost: boolean;
  keepAwake: boolean;
  /** Night steps have no deadline and end by themselves once every living player has confirmed. */
  nightWaitsForAll: boolean;
}

/** Name of the n-th player that the server plays. */
export const botName = (n: number) => `Máy ${n}`;

/** An engine action without `actorId`: the server takes the seat from the login. */
export type SeatAction =
  | { type: 'inspect'; target: PlayerId }
  | { type: 'night'; choice: NightChoice }
  /** What a wolf points at before the confirmation. The pack sees it at once. []: nobody. null: nothing yet. */
  | { type: 'wolfPick'; targets: PlayerId[] | null }
  | { type: 'heir'; target: PlayerId | null }
  | { type: 'ballot'; target: PlayerId | null }
  | { type: 'judge'; vote: JudgeVote };

/** Body of `POST /api/room`. `step` makes late and double requests harmless. */
export type RoomRequest =
  /** Without `avatarId` the server draws one. */
  | { op: 'create'; name: string; avatarId?: number }
  | { op: 'join'; code: string; name: string; avatarId?: number }
  | { op: 'leave'; code: string }
  | { op: 'kick'; code: string; pid: string }
  | { op: 'settings'; code: string; settings: RoomSettings }
  /** The wanted number of bots, not a change: a double tap is harmless. */
  | { op: 'bots'; code: string; count: number }
  | { op: 'start'; code: string; settings: RoomSettings }
  | { op: 'act'; code: string; step: number; action: SeatAction }
  | { op: 'next'; code: string; step: number }
  | { op: 'pause'; code: string; step: number; paused: boolean }
  | { op: 'extend'; code: string; step: number }
  | { op: 'skip'; code: string; step: number }
  | { op: 'tick'; code: string; step: number }
  /** Drops the running game and goes back to the lobby. */
  | { op: 'restart'; code: string; step: number };

export type RoomError =
  | 'badRequest'
  | 'unauthorized'
  | 'notConfigured'
  | 'busy'
  | 'server'
  | 'notFound'
  | 'badName'
  | 'nameTaken'
  | 'full'
  | 'started'
  | 'notHost'
  | 'staleStep'
  | 'tooEarly'
  | 'paused'
  | 'badSetup';

export type ApiError = RoomError | ActionError;

export type ApiReply = { ok: true; code?: string } | { ok: false; error: ApiError; setupErrors?: SetupError[] };

/** Everything a member may read. Never contains a uid. */
export interface RoomView {
  code: string;
  stage: 'lobby' | 'game';
  hostPid: string;
  /** In seat order once the game runs. */
  players: { pid: string; name: string; bot: boolean; avatarId: number }[];
  settings: RoomSettings;
  step: number;
  /** Server clock, like `deadline`. */
  stepStartedAt: number;
  deadline: number | null;
  /** Time left while the game is paused, otherwise null. */
  pausedLeft: number | null;
  /** When the pause began. */
  pausedAt: number | null;
  /** `waitingFor` is filled for last words and for the choice of a successor only. */
  game: PublicView | null;
  /** Votes cast in the open poll or verdict. */
  votedCount: number;
  /** Blank ballots of the shown totals. */
  blankCount: number;
  /** Players who still say their last words, the speaker included. */
  speakersLeft: number;
}

/** What one player may read besides the room. */
export interface SeatState {
  kicked?: false;
  /** Same as in the matching RoomView: the two are delivered separately. */
  step: number;
  pid: string;
  seat: PlayerId | null;
  /** The order in which this player sees the names. Null in the lobby and in a game of an older version. */
  order: PlayerId[] | null;
  role: RoleId | null;
  loverId: PlayerId | null;
  /** Potions left, for the Witch only. */
  potions: { heal: boolean; poison: boolean } | null;
  view: PrivateView;
  /** The choice of this step the server has stored. */
  sent: SeatAction | null;
  /** What the pack has picked, for living wolves in their round only. */
  packVotes: { by: PlayerId; targets: PlayerId[]; confirmed: boolean }[] | null;
  /**
   * Ending the step early, for the host only: it tells whether the others have chosen.
   * `from`: server time from which it is possible. Null at night until every living player has confirmed.
   */
  control: { from: number | null; sent: boolean } | null;
}

export type SeatView = SeatState | { kicked: true };
