import {
  EXTRA_SECONDS,
  MAX_PLAYERS,
  applyAction,
  createGame,
  defaultRules,
  defaultTimers,
  privateView,
  publicView,
  resolveWolfVotes,
  suggestRoles,
} from '../src/engine';
import type { Action, GameState, NightChoice, NightTask, PlayerId, Rng, SetupError } from '../src/engine';
import {
  CODE_LENGTH,
  GRACE_MS,
  HOST_AWAY_MS,
  NAME_LENGTH,
  NIGHT_MIN_MS,
  NIGHT_MIN_SPREAD_MS,
} from '../src/online/protocol';
import type { ApiError, RoomRequest, RoomSettings, SeatAction } from '../src/online/protocol';
import { upgradeRules } from '../src/online/upgrade';

/** Plain JSON. The whole room is only ever read by the server. */
export interface Room {
  code: string;
  createdAt: number;
  /** The first one is the host. The order becomes the seat order. */
  players: { uid: string; pid: string; name: string }[];
  nextPid: number;
  kicked: string[];
  settings: RoomSettings;
  game: GameState | null;
  step: number;
  stepStartedAt: number;
  deadline: number | null;
  pausedLeft: number | null;
  pausedAt: number | null;
  /** Night only: when the host may end the step. No client may see it before everybody has confirmed. */
  advanceFrom: number | null;
  /** Night and last-words choices by seat. The engine gets them at the deadline. */
  drafts: Record<PlayerId, SeatAction>;
}

export interface RoomContext {
  now: number;
  rng: Rng;
  /** null: online. 0: never seen. Otherwise the server time of the disconnect. */
  offlineSince(pid: string): number | null;
}

export type RoomResult =
  /** The same object means that nothing has to be saved, null that the room is closed. */
  { ok: true; room: Room | null } | { ok: false; error: ApiError; setupErrors?: SetupError[] };

const fail = (error: ApiError): RoomResult => ({ ok: false, error });
const done = (room: Room | null): RoomResult => ({ ok: true, room });

/** Without 0 O 1 I L, which are easy to mix up. */
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export function randomCode(rng: Rng): string {
  return Array.from({ length: CODE_LENGTH }, () => CODE_CHARS[Math.floor(rng() * CODE_CHARS.length)]).join('');
}

function defaultSettings(): RoomSettings {
  return {
    counts: null,
    rules: defaultRules(),
    timers: defaultTimers(),
    wolfTie: 'random',
    continueWithoutHost: false,
    keepAwake: true,
  };
}

/** null when the name cannot be used. */
export function cleanName(raw: string): string | null {
  const name = raw.trim();
  return name.length >= 1 && name.length <= NAME_LENGTH ? name : null;
}

/** Same comparison as `validateSetup`. */
const nameKey = (name: string) => name.normalize('NFC').toLowerCase();

export function createRoom(code: string, uid: string, name: string, now: number): Room {
  return {
    code,
    createdAt: now,
    players: [{ uid, pid: 'p1', name }],
    nextPid: 2,
    kicked: [],
    settings: defaultSettings(),
    game: null,
    step: 0,
    stepStartedAt: now,
    deadline: null,
    pausedLeft: null,
    pausedAt: null,
    advanceFrom: null,
    drafts: {},
  };
}

/** Rooms live for a day: fills what a room stored by an older version lacks. */
export function upgradeRoom(room: Room): Room {
  const { settings, game, stepStartedAt, pausedLeft } = room;
  const running = game !== null;
  return {
    ...room,
    settings: { ...settings, rules: upgradeRules(settings.rules, running) },
    game: game && { ...game, config: { ...game.config, rules: upgradeRules(game.config.rules, running) } },
    pausedAt: room.pausedAt ?? (pausedLeft === null ? null : stepStartedAt),
    advanceFrom:
      room.advanceFrom ?? (game?.phase === 'night' ? stepStartedAt + NIGHT_MIN_MS + NIGHT_MIN_SPREAD_MS : null),
  };
}

function join(room: Room, uid: string, rawName: string): RoomResult {
  if (room.players.some((player) => player.uid === uid)) return done(room);
  if (room.game) return fail('started');
  const name = cleanName(rawName);
  if (name === null) return fail('badName');
  if (room.players.length >= MAX_PLAYERS) return fail('full');
  if (room.players.some((player) => nameKey(player.name) === nameKey(name))) return fail('nameTaken');
  return done({
    ...room,
    players: [...room.players, { uid, pid: `p${room.nextPid}`, name }],
    nextPid: room.nextPid + 1,
    kicked: room.kicked.filter((other) => other !== uid),
  });
}

/** How long a step lasts, null when somebody has to end it by hand. */
function stepSeconds(game: GameState): number | null {
  const { night, vote, discussion } = game.config.timers;
  switch (game.phase) {
    case 'night':
    case 'lastWords':
      return night;
    case 'election':
    case 'vote':
      return vote;
    case 'discussion':
      return discussion;
    default:
      return null;
  }
}

function advance(room: Room, game: GameState, { now, rng }: RoomContext): Room {
  const seconds = stepSeconds(game);
  return {
    ...room,
    game,
    step: room.step + 1,
    stepStartedAt: now,
    deadline: seconds === null ? null : now + seconds * 1000,
    pausedLeft: null,
    pausedAt: null,
    advanceFrom: game.phase === 'night' ? now + NIGHT_MIN_MS + Math.floor(rng() * NIGHT_MIN_SPREAD_MS) : null,
    drafts: {},
  };
}

function start(room: Room, settings: RoomSettings, ctx: RoomContext): RoomResult {
  const names = room.players.map((player) => player.name);
  const { rules, timers } = settings;
  const created = createGame({ names, counts: settings.counts ?? suggestRoles(names.length), rules, timers }, ctx.rng);
  if (!created.ok) return { ok: false, error: 'badSetup', setupErrors: created.errors };
  return done(advance({ ...room, settings }, created.state, ctx));
}

/** For actions the server builds itself: a rejection is a bug. */
function must(game: GameState, action: Action, rng: Rng): GameState {
  const result = applyAction(game, action, rng);
  if (!result.ok) throw new Error(`Default action rejected: ${action.type} ${result.error}`);
  return result.state;
}

function drawOne<T>(items: T[], rng: Rng): T {
  return items[Math.floor(rng() * items.length)]!;
}

/** Leaves only what may be stored for `seat` in this phase; the engine checks everything else. */
function submit(room: Room, game: GameState, seat: PlayerId, action: SeatAction, ctx: RoomContext): RoomResult {
  if (room.deadline === null || ctx.now > room.deadline + GRACE_MS) return fail('staleStep');
  // The dead only watch the night.
  if (game.phase === 'night' && !game.players[seat]!.alive) return fail('wrongActor');
  const result = applyAction(game, { ...action, actorId: seat }, ctx.rng);
  if (!result.ok) return fail(result.error);

  switch (action.type) {
    case 'night':
    case 'lastWords':
      // Only a dry run: the choice may change until the deadline.
      return done({ ...room, drafts: { ...room.drafts, [seat]: action } });
    case 'inspect':
      return done({ ...room, game: result.state });
    case 'ballot':
      return done(
        result.state.phase === 'result' ? advance(room, result.state, ctx) : { ...room, game: result.state },
      );
  }
}

function defaultChoice(task: NightTask, rng: Rng): NightChoice {
  switch (task.kind) {
    case 'idle':
    case 'seer':
      return { kind: task.kind };
    case 'thief':
      return { kind: 'thief', card: task.forced ? drawOne<0 | 1>([0, 1], rng) : null };
    case 'cupid': {
      const first = drawOne(task.targets, rng);
      return { kind: 'cupid', pair: [first, drawOne(task.targets.filter((id) => id !== first), rng)] };
    }
    case 'guard':
      return { kind: 'guard', target: null };
    case 'wolf':
      return { kind: 'wolf', targets: [] };
    case 'witch':
      return { kind: 'witch', heal: null, poison: null };
  }
}

/** Every living player has confirmed a night choice. The dead only watch. */
export function allConfirmed(room: Room, game: GameState): boolean {
  return game.players.every(({ id, alive }) => !alive || room.drafts[id]?.type === 'night');
}

function endNightRound(room: Room, game: GameState, rng: Rng): GameState {
  const choices = game.players.map(({ id }) => {
    const draft = room.drafts[id];
    if (draft?.type === 'night') return draft.choice;
    const view = privateView(game, id);
    if (view.kind !== 'night') throw new Error('No night turn');
    return defaultChoice(view.task, rng);
  });
  const votes = choices.flatMap((choice) => (choice.kind === 'wolf' ? [choice.targets] : []));
  const targets = resolveWolfVotes(votes, game.biteLimit, room.settings.wolfTie, rng);
  return choices.reduce(
    (state, choice, actorId) =>
      must(state, { type: 'night', actorId, choice: choice.kind === 'wolf' ? { kind: 'wolf', targets } : choice }, rng),
    game,
  );
}

/** Ends the turn of a speaker who sent nothing: no shot, and a random heir when one is required. */
function endSilentTurn(game: GameState, rng: Rng): GameState {
  const actorId = game.queue[0]!.id;
  const view = privateView(game, actorId);
  if (view.kind !== 'lastWords') throw new Error('No last-words turn');
  const heir = view.heirs.length > 0 ? drawOne(view.heirs, rng) : null;
  return must(game, { type: 'lastWords', actorId, shot: null, heir }, rng);
}

/** What happens when the time is up, or when the host ends the step. */
function timeUp(room: Room, game: GameState, rng: Rng): GameState {
  switch (game.phase) {
    case 'night':
      return endNightRound(room, game, rng);
    case 'lastWords': {
      const actorId = game.queue[0]!.id;
      const draft = room.drafts[actorId];
      return draft ? must(game, { ...draft, actorId }, rng) : endSilentTurn(game, rng);
    }
    case 'election':
    case 'vote':
      return publicView(game).waitingFor.reduce(
        (state, actorId) => must(state, { type: 'ballot', actorId, target: null }, rng),
        game,
      );
    default:
      return must(game, { type: 'continue', actorId: 0, from: 'discussion' }, rng);
  }
}

function tick(room: Room, game: GameState, ctx: RoomContext): RoomResult {
  if (room.deadline === null || ctx.now <= room.deadline + GRACE_MS) return fail('tooEarly');
  return done(advance(room, timeUp(room, game, ctx.rng), ctx));
}

/** The host has been offline long enough, counted from `begin` at the earliest. */
function hostAway(room: Room, begin: number, { now, offlineSince }: RoomContext): boolean {
  const since = offlineSince(room.players[0]!.pid);
  return since !== null && now - Math.max(begin, since) >= HOST_AWAY_MS;
}

function next(room: Room, game: GameState, isHost: boolean, ctx: RoomContext): RoomResult {
  const from = game.phase;
  if (!isHost) {
    const allowed =
      room.settings.continueWithoutHost &&
      (from === 'dawn' || from === 'result') &&
      hostAway(room, room.stepStartedAt, ctx);
    if (!allowed) return fail('notHost');
  }
  if (from !== 'dawn' && from !== 'discussion' && from !== 'result') return fail('wrongPhase');
  return done(advance(room, must(game, { type: 'continue', actorId: 0, from }, ctx.rng), ctx));
}

/** Only the host pauses. Anybody may resume once the host is gone, or the game would be stuck. */
function pause(room: Room, game: GameState, isHost: boolean, paused: boolean, ctx: RoomContext): RoomResult {
  const { now } = ctx;
  if (!isHost && paused) return fail('notHost');
  if (stepSeconds(game) === null) return fail('wrongPhase');
  if (paused === (room.pausedAt !== null)) return done(room);
  if (paused) return done({ ...room, deadline: null, pausedLeft: Math.max(0, room.deadline! - now), pausedAt: now });

  const pausedAt = room.pausedAt!;
  if (!isHost && !hostAway(room, pausedAt, ctx)) return fail('notHost');
  return done({
    ...room,
    deadline: now + room.pausedLeft!,
    pausedLeft: null,
    pausedAt: null,
    // The minimum stands still as well.
    advanceFrom: room.advanceFrom === null ? null : room.advanceFrom + now - pausedAt,
  });
}

/** The step stays the same, so the screens stay open. */
function extend(room: Room, game: GameState, now: number): RoomResult {
  if (game.phase !== 'discussion') return fail('wrongPhase');
  const extra = EXTRA_SECONDS * 1000;
  return done(
    room.pausedLeft !== null
      ? { ...room, pausedLeft: room.pausedLeft + extra }
      : { ...room, deadline: Math.max(room.deadline!, now) + extra },
  );
}

/** The host ends the step. Like the end of the time: a choice that is already stored still counts. */
function skip(room: Room, game: GameState, ctx: RoomContext): RoomResult {
  switch (game.phase) {
    case 'night':
      if (!allConfirmed(room, game) || ctx.now < room.advanceFrom!) return fail('tooEarly');
      break;
    case 'lastWords':
    case 'election':
    case 'vote':
      break;
    default:
      return fail('wrongPhase');
  }
  return done(advance(room, timeUp(room, game, ctx.rng), ctx));
}

/** Never changes `room`. `uid` comes from the verified login, never from the request. */
export function applyRequest(
  room: Room,
  uid: string,
  request: Exclude<RoomRequest, { op: 'create' }>,
  ctx: RoomContext,
): RoomResult {
  if (request.op === 'join') return join(room, uid, request.name);

  const seat = room.players.findIndex((player) => player.uid === uid);
  // Outsiders learn nothing about the room.
  if (seat < 0) return fail('notFound');
  const isHost = seat === 0;
  const { game } = room;

  switch (request.op) {
    case 'leave':
      if (game) return fail('started');
      return done(isHost ? null : { ...room, players: room.players.filter((player) => player.uid !== uid) });
    case 'kick': {
      if (!isHost) return fail('notHost');
      if (game) return fail('started');
      const target = room.players.find((player) => player.pid === request.pid);
      if (!target) return done(room);
      if (target.uid === uid) return fail('badRequest');
      return done({
        ...room,
        players: room.players.filter((player) => player !== target),
        kicked: [...room.kicked, target.uid],
      });
    }
    case 'settings':
    case 'start':
      if (!isHost) return fail('notHost');
      if (game) return fail('started');
      return request.op === 'start'
        ? start(room, request.settings, ctx)
        : done({ ...room, settings: request.settings });
  }

  if (!game) return fail('wrongPhase');
  if (request.step !== room.step) return fail('staleStep');
  if (room.pausedAt !== null && ['act', 'next', 'skip'].includes(request.op)) return fail('paused');
  switch (request.op) {
    case 'act':
      return submit(room, game, seat, request.action, ctx);
    case 'tick':
      return tick(room, game, ctx);
    case 'next':
      return next(room, game, isHost, ctx);
    case 'pause':
      return pause(room, game, isHost, request.paused, ctx);
    case 'extend':
      return isHost ? extend(room, game, ctx.now) : fail('notHost');
    case 'skip':
      return isHost ? skip(room, game, ctx) : fail('notHost');
  }
}
