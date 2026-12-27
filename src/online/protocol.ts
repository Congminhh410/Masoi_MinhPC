import type {
  ActionError,
  HouseRules,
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
  | { type: 'lastWords'; shot: PlayerId | null; heir: PlayerId | null }
  | { type: 'ballot'; target: PlayerId | null };

/** Body of `POST /api/room`. `step` makes late and double requests harmless. */
export type RoomRequest =
  | { op: 'create'; name: string }
  | { op: 'join'; code: string; name: string }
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
  players: { pid: string; name: string; bot: boolean }[];
  settings: RoomSettings;
  step: number;
  /** Server clock, like `deadline`. */
  stepStartedAt: number;
  deadline: number | null;
  /** Time left while the game is paused, otherwise null. */
  pausedLeft: number | null;
  /** When the pause began. */
  pausedAt: number | null;
  /** `waitingFor` is filled for last words only. */
  game: PublicView | null;
  /** Ballots cast in the open poll. */
  votedCount: number;
  /** Blank ballots of the shown result. */
  blankCount: number;
  /** Announced players who still have a last-words turn, the speaker included. */
  speakersLeft: number;
}

/** What one player may read besides the room. */
export interface SeatState {
  kicked?: false;
  /** Same as in the matching RoomView: the two are delivered separately. */
  step: number;
  pid: string;
  seat: PlayerId | null;
  role: RoleId | null;
  loverId: PlayerId | null;
  /** Potions left, for the Witch only. */
  potions: { heal: boolean; poison: boolean } | null;
  view: PrivateView;
  /** The choice of this step the server has stored. */
  sent: SeatAction | null;
  /** Confirmed votes of the pack, for living wolves in their round only. */
  packVotes: { by: PlayerId; targets: PlayerId[] }[] | null;
  /**
   * Ending the step early, for the host only: it tells whether the others have chosen.
   * `from`: server time from which it is possible. Null at night until every living player has confirmed.
   */
  control: { from: number | null; sent: boolean } | null;
}

export type SeatView = SeatState | { kicked: true };
