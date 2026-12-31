import {
  EXTRA_SECONDS,
  MAX_PLAYERS,
  applyAction,
  createGame,
  defaultRules,
  defaultTimers,
  isWolfRole,
  packSettled,
  privateView,
  publicView,
  samePick,
  settleBites,
  suggestRoles,
  upgradeState,
} from '../src/engine';
import type { Action, GameState, NightChoice, NightTask, PackVote, PlayerId, Rng, SetupError } from '../src/engine';
import { drawOrders } from '../src/online/nameOrder';
import {
  AVATAR_COUNT,
  CODE_LENGTH,
  GRACE_MS,
  HOST_AWAY_MS,
  NAME_LENGTH,
  NIGHT_MIN_MAX_MS,
  NIGHT_MIN_MS,
  NIGHT_MIN_SPREAD_MS,
  botName,
  pidAvatar,
} from '../src/online/protocol';
import type { ApiError, RoomRequest, RoomSettings, SeatAction } from '../src/online/protocol';
import { upgradeSettings } from '../src/online/upgrade';
import { botAction, drawBites, drawOne } from './bots';

/** Plain JSON. The whole room is only ever read by the server. */
export interface Room {
  code: string;
  createdAt: number;
  /** The first one is the host. The order becomes the seat order. The server plays for a `bot`. */
  players: { uid: string; pid: string; name: string; bot: boolean; avatarId: number }[];
  nextPid: number;
  kicked: string[];
  settings: RoomSettings;
  game: GameState | null;
  /** The order of the names for each seat, drawn at the start. Empty in the lobby. A player may see only the own one. */
  orders: PlayerId[][];
  step: number;
  stepStartedAt: number;
  deadline: number | null;
  pausedLeft: number | null;
  pausedAt: number | null;
  /** Night only: the step may not end early before. No client may see it before everybody has confirmed. */
  advanceFrom: number | null;
  /** Confirmed night choices by seat. The engine gets them at the deadline. */
  drafts: Record<PlayerId, SeatAction>;
  /** What the living wolves point at in this step, confirmed or not. A wolf who has not picked is missing. */
  wolfPicks: Record<PlayerId, PlayerId[]>;
  /** Like `wolfPicks`, but kept when a wolf lets go of the names: only other names count as a change. */
  lastPicks: Record<PlayerId, PlayerId[]>;
  /** Whether a bot agrees to bite a wolf, by `bot:target`. Drawn once per step, so that asking again does not help. */
  botVotes: Record<string, boolean>;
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

export const drawAvatar = (rng: Rng): number => Math.floor(rng() * AVATAR_COUNT);

function defaultSettings(): RoomSettings {
  return {
    counts: null,
    rules: defaultRules(),
    timers: defaultTimers(),
    wolfTie: 'random',
    continueWithoutHost: false,
    keepAwake: true,
    nightWaitsForAll: true,
  };
}

/** null when the name cannot be used. */
export function cleanName(raw: string): string | null {
  const name = raw.trim();
  return name.length >= 1 && name.length <= NAME_LENGTH ? name : null;
}

/** Same comparison as `validateSetup`. */
const nameKey = (name: string) => name.normalize('NFC').toLowerCase();

export function createRoom(code: string, uid: string, name: string, avatarId: number, now: number): Room {
  return {
    code,
    createdAt: now,
    players: [{ uid, pid: 'p1', name, bot: false, avatarId }],
    nextPid: 2,
    kicked: [],
    settings: defaultSettings(),
    game: null,
    orders: [],
    step: 0,
    stepStartedAt: now,
    deadline: null,
    pausedLeft: null,
    pausedAt: null,
    advanceFrom: null,
    drafts: {},
    wolfPicks: {},
    lastPicks: {},
    botVotes: {},
  };
}

/** Last words used to be a private turn, and the Hunter idle at night. */
function upgradeDrafts(drafts: Room['drafts'], game: GameState | null): Room['drafts'] {
  const kept = Object.entries(drafts).filter(([, draft]) => (draft.type as string) !== 'lastWords');
  return Object.fromEntries(
    kept.map(([seat, draft]): [string, SeatAction] => {
      const view = draft.type === 'night' && draft.choice.kind === 'idle' ? privateView(game!, Number(seat)) : null;
      const missed = view?.kind === 'night' && view.task.kind === 'hunter';
      return [seat, missed ? { type: 'night', choice: { kind: 'hunter', target: null } } : draft];
    }),
  );
}

function confirmedPicks(drafts: Room['drafts']): Room['wolfPicks'] {
  return Object.fromEntries(
    Object.entries(drafts).flatMap(([seat, draft]) =>
      draft.type === 'night' && draft.choice.kind === 'wolf' ? [[seat, draft.choice.targets]] : [],
    ),
  );
}

/** Rooms live for a day: fills what a room stored by an older version lacks. */
export function upgradeRoom(room: Room): Room {
  const { settings, stepStartedAt, pausedLeft } = room;
  const game = room.game && upgradeState(room.game);
  const drafts = upgradeDrafts(room.drafts, game);
  return {
    ...room,
    players: room.players.map((player) => ({
      ...player,
      bot: player.bot ?? false,
      avatarId: player.avatarId ?? pidAvatar(player.pid),
    })),
    settings: upgradeSettings(settings, game !== null),
    game,
    orders: room.orders ?? [],
    drafts,
    wolfPicks: room.wolfPicks ?? confirmedPicks(drafts),
    lastPicks: room.lastPicks ?? room.wolfPicks ?? confirmedPicks(drafts),
    botVotes: room.botVotes ?? {},
    pausedAt: room.pausedAt ?? (pausedLeft === null ? null : stepStartedAt),
    advanceFrom:
      room.advanceFrom ?? (game?.phase === 'night' ? stepStartedAt + NIGHT_MIN_MAX_MS : null),
  };
}

function join(room: Room, uid: string, rawName: string, avatarId: number): RoomResult {
  if (room.players.some((player) => player.uid === uid)) return done(room);
  if (room.game) return fail('started');
  const name = cleanName(rawName);
  if (name === null) return fail('badName');
  if (room.players.length >= MAX_PLAYERS) return fail('full');
  if (room.players.some((player) => nameKey(player.name) === nameKey(name))) return fail('nameTaken');
  return done({
    ...room,
    players: [...room.players, { uid, pid: `p${room.nextPid}`, name, bot: false, avatarId }],
    nextPid: room.nextPid + 1,
    kicked: room.kicked.filter((other) => other !== uid),
  });
}

/** Adds bots, or removes the last ones, until there are `count`. */
function setBots(room: Room, count: number): RoomResult {
  const bots = room.players.filter((player) => player.bot);
  if (count === bots.length) return done(room);
  if (room.players.length - bots.length + count > MAX_PLAYERS) return fail('full');
  const removed = bots.slice(count);
  const players = room.players.filter((player) => !removed.includes(player));
  let { nextPid } = room;
  for (let n = 1; nextPid < room.nextPid + count - bots.length; n++) {
    const name = botName(n);
    if (players.some((player) => nameKey(player.name) === nameKey(name))) continue;
    const pid = `p${nextPid++}`;
    players.push({ uid: `bot:${pid}`, pid, name, bot: true, avatarId: pidAvatar(pid) });
  }
  return done({ ...room, players, nextPid });
}

/** How long a step lasts, null when somebody has to end it by hand. */
function stepSeconds(game: GameState): number | null {
  const { night, vote, discussion } = game.config.timers;
  switch (game.phase) {
    case 'night':
    case 'lastWords':
    case 'successor':
    case 'gallows':
      return night;
    case 'election':
    case 'vote':
    case 'verdict':
      return vote;
    case 'discussion':
      return discussion;
    default:
      return null;
  }
}

/** This step has no clock: it ends when every living player has confirmed. */
function waitsForAll(room: Room, game: GameState): boolean {
  return game.phase === 'night' && room.settings.nightWaitsForAll;
}

const livingWolves = (game: GameState): PlayerId[] =>
  game.players.filter((player) => player.alive && isWolfRole(player.role)).map((player) => player.id);

const isMainRound = (game: GameState) => game.phase === 'night' && game.rounds[game.roundIndex] === 'main';

function packVotes(room: Room, game: GameState): PackVote[] {
  return livingWolves(game).map((by) => {
    const draft = room.drafts[by];
    const confirmed = draft?.type === 'night' && draft.choice.kind === 'wolf' ? draft.choice.targets : null;
    return { by, targets: confirmed ?? room.wolfPicks[by] ?? [], confirmed: confirmed !== null };
  });
}

/**
 * Stores what a wolf points at. When a person moves to other names, the whole pack has to confirm again. A first
 * pick, or letting go of the names (null), takes nothing back: what this wolf has confirmed counts until then.
 * The bots follow the last person who picked, but each of them may refuse a wolf: then it stays with its last
 * pick, or has none.
 */
function pickBites(room: Room, game: GameState, seat: PlayerId, targets: PlayerId[] | null, rng: Rng): Room {
  const pack = livingWolves(game);
  const bots = pack.filter((id) => room.players[id]!.bot);
  const wolfPicks = { ...room.wolfPicks };
  if (targets === null) {
    if (room.drafts[seat]) return room;
    for (const id of [seat, ...bots]) if (!room.drafts[id]) delete wolfPicks[id];
    return { ...room, wolfPicks };
  }
  const old = room.wolfPicks[seat];
  if (old && samePick(old, targets)) return room;

  const drafts = { ...room.drafts };
  const last = room.lastPicks[seat];
  if (last && !samePick(last, targets)) for (const id of pack) delete drafts[id];
  wolfPicks[seat] = targets;
  const botVotes = { ...room.botVotes };
  for (const id of bots) {
    const agreed = targets.filter((target) => !pack.includes(target) || (botVotes[`${id}:${target}`] ??= rng() < 0.5));
    if (agreed.length === 0 && targets.length > 0) continue;
    // A bot confirms with a person only, so its own confirmation goes with its old pick.
    if (wolfPicks[id] && !samePick(wolfPicks[id], agreed)) delete drafts[id];
    wolfPicks[id] = agreed;
  }
  return { ...room, wolfPicks, lastPicks: { ...room.lastPicks, [seat]: targets }, botVotes, drafts };
}

/** Always taken, also while the pack disagrees: a refusal would tell the neighbours who is a wolf. */
function confirmBites(room: Room, game: GameState, seat: PlayerId, action: SeatAction, targets: PlayerId[], rng: Rng): Room {
  const picked = pickBites(room, game, seat, targets, rng);
  const drafts = { ...picked.drafts, [seat]: action };
  for (const id of livingWolves(game)) {
    const own = picked.wolfPicks[id];
    if (room.players[id]!.bot && own && samePick(own, targets)) drafts[id] = { type: 'night', choice: { kind: 'wolf', targets } };
  }
  return { ...picked, drafts };
}

/** The bots answer the moment a step begins, from what their seats may see. Their answer may end the step. */
function playBots(room: Room, game: GameState, rng: Rng): Pick<Room, 'drafts'> & { game: GameState } {
  const drafts: Room['drafts'] = {};
  const pack = game.phase === 'night' ? livingWolves(game) : [];
  // With a person in the pack its bots wait for that person, see `pickBites` and `confirmBites`.
  const packWaits = game.biteLimit > 0 && pack.some((id) => !room.players[id]!.bot);
  let bites: SeatAction | null = null;
  room.players.forEach(({ bot }, seat) => {
    if (!bot || (game.phase === 'night' && !game.players[seat]!.alive)) return;
    const view = privateView(game, seat);
    if (view.kind === 'night' && view.task.kind === 'wolf') {
      if (packWaits) return;
      // Bots alone never bite a wolf.
      const targets = view.task.targets.filter((id) => !pack.includes(id));
      bites ??= { type: 'night', choice: { kind: 'wolf', targets: drawBites(targets, game.biteLimit, game.config.rules.wolfMustBite, rng) } };
      drafts[seat] = bites;
      return;
    }
    let action = botAction(privateView(game, seat), rng);
    if (action?.type === 'inspect') {
      game = must(game, { ...action, actorId: seat }, rng);
      action = botAction(privateView(game, seat), rng);
    }
    if (action?.type === 'ballot' || action?.type === 'judge' || action?.type === 'heir') game = must(game, { ...action, actorId: seat }, rng);
    else if (action) drafts[seat] = action;
  });
  return { game, drafts };
}

function advance(room: Room, begun: GameState, { now, rng }: RoomContext): Room {
  const { game, drafts } = playBots(room, begun, rng);
  const seconds = waitsForAll(room, game) ? null : stepSeconds(game);
  return {
    ...room,
    game,
    step: room.step + 1,
    stepStartedAt: now,
    deadline: seconds === null ? null : now + seconds * 1000,
    pausedLeft: null,
    pausedAt: null,
    advanceFrom: game.phase === 'night' ? now + NIGHT_MIN_MS + Math.floor(rng() * NIGHT_MIN_SPREAD_MS) : null,
    drafts,
    wolfPicks: {},
    lastPicks: {},
    botVotes: {},
  };
}

/** Back to the lobby with the same people and settings. The step goes on: phones pair their data by it. */
function restart(room: Room, now: number): RoomResult {
  return done({
    ...room,
    game: null,
    orders: [],
    step: room.step + 1,
    stepStartedAt: now,
    deadline: null,
    pausedLeft: null,
    pausedAt: null,
    advanceFrom: null,
    drafts: {},
    wolfPicks: {},
    lastPicks: {},
    botVotes: {},
  });
}

function start(room: Room, settings: RoomSettings, ctx: RoomContext): RoomResult {
  const names = room.players.map((player) => player.name);
  const { rules, timers } = settings;
  const created = createGame({ names, counts: settings.counts ?? suggestRoles(names.length), rules, timers }, ctx.rng);
  if (!created.ok) return { ok: false, error: 'badSetup', setupErrors: created.errors };
  const started = advance({ ...room, settings }, created.state, ctx);
  return done({ ...started, orders: drawOrders(names.length, ctx.rng) });
}

/** For actions the server builds itself: a rejection is a bug. */
function must(game: GameState, action: Action, rng: Rng): GameState {
  const result = applyAction(game, action, rng);
  if (!result.ok) throw new Error(`Default action rejected: ${action.type} ${result.error}`);
  return result.state;
}

/** Leaves only what may be stored for `seat` in this phase; the engine checks everything else. */
function submit(room: Room, game: GameState, seat: PlayerId, action: SeatAction, ctx: RoomContext): RoomResult {
  const waiting = waitsForAll(room, game);
  if (room.deadline === null ? !waiting : ctx.now > room.deadline + GRACE_MS) return fail('staleStep');
  // The dead only watch the night.
  if (game.phase === 'night' && !game.players[seat]!.alive) return fail('wrongActor');
  if (action.type === 'wolfPick') {
    // An empty pick is always legal, so this also checks the phase and the role.
    const choice: NightChoice = { kind: 'wolf', targets: action.targets ?? [] };
    const allowed = applyAction(game, { type: 'night', actorId: seat, choice }, ctx.rng);
    if (!allowed.ok) return fail(allowed.error);
    // Nothing to agree on when the pack cannot bite.
    return done(game.biteLimit === 0 ? room : pickBites(room, game, seat, action.targets, ctx.rng));
  }
  const result = applyAction(game, { ...action, actorId: seat }, ctx.rng);
  if (!result.ok) return fail(result.error);

  switch (action.type) {
    case 'night': {
      const { choice } = action;
      // Only a dry run: the choice may change until the step ends.
      const stored =
        choice.kind === 'wolf' && game.biteLimit > 0
          ? confirmBites(room, game, seat, action, choice.targets, ctx.rng)
          : { ...room, drafts: { ...room.drafts, [seat]: action } };
      return done(waiting && canLeaveNight(stored, game, ctx.now) ? endStep(stored, game, ctx) : stored);
    }
    case 'inspect':
      return done({ ...room, game: result.state });
    case 'ballot':
    case 'judge':
    case 'heir':
      // The last vote closes the step.
      return done(
        result.state.phase !== game.phase ? advance(room, result.state, ctx) : { ...room, game: result.state },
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
    case 'hunter':
      return { kind: task.kind, target: null };
    case 'wolf':
      return { kind: 'wolf', targets: [] };
    case 'witch':
      return { kind: 'witch', heal: null, poison: null };
  }
}

/** Every living player has confirmed a night choice, and the pack the same one. The dead only watch. */
export function allConfirmed(room: Room, game: GameState): boolean {
  if (!game.players.every(({ id, alive }) => !alive || room.drafts[id]?.type === 'night')) return false;
  return !isMainRound(game) || packSettled(game, packVotes(room, game));
}

/** Everybody has confirmed and the minimum is over. */
function canLeaveNight(room: Room, game: GameState, now: number): boolean {
  return allConfirmed(room, game) && now >= room.advanceFrom!;
}

/** The same for the end of the time and for a skip. */
function endNightRound(room: Room, game: GameState, rng: Rng): GameState {
  const choices = game.players.map(({ id }) => {
    const draft = room.drafts[id];
    if (draft?.type === 'night') return draft.choice;
    const view = privateView(game, id);
    if (view.kind !== 'night') throw new Error('No night turn');
    return defaultChoice(view.task, rng);
  });
  const targets = isMainRound(game) ? settleBites(game, packVotes(room, game), room.settings.wolfTie, rng) : [];
  return choices.reduce(
    (state, choice, actorId) =>
      must(state, { type: 'night', actorId, choice: choice.kind === 'wolf' ? { kind: 'wolf', targets } : choice }, rng),
    game,
  );
}

/** What happens when the time is up, or when the host ends the step. */
function timeUp(room: Room, game: GameState, rng: Rng): GameState {
  switch (game.phase) {
    case 'night':
      return endNightRound(room, game, rng);
    case 'successor':
      return must(game, { type: 'heir', actorId: game.heirFrom!, target: null }, rng);
    case 'election':
    case 'vote':
      return publicView(game).waitingFor.reduce(
        (state, actorId) => must(state, { type: 'ballot', actorId, target: null }, rng),
        game,
      );
    case 'verdict':
      return publicView(game).waitingFor.reduce(
        (state, actorId) => must(state, { type: 'judge', actorId, vote: 'skip' }, rng),
        game,
      );
    case 'lastWords':
    case 'discussion':
    case 'gallows':
      return must(game, { type: 'continue', actorId: 0, from: game.phase }, rng);
    default:
      throw new Error(`No end of time in ${game.phase}`);
  }
}

function endStep(room: Room, game: GameState, ctx: RoomContext): Room {
  return advance(room, timeUp(room, game, ctx.rng), ctx);
}

function tick(room: Room, game: GameState, ctx: RoomContext): RoomResult {
  if (room.pausedAt !== null) return fail('tooEarly');
  const isOver = waitsForAll(room, game)
    ? canLeaveNight(room, game, ctx.now)
    : room.deadline !== null && ctx.now > room.deadline + GRACE_MS;
  return isOver ? done(endStep(room, game, ctx)) : fail('tooEarly');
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
  if (paused) {
    const pausedLeft = room.deadline === null ? null : Math.max(0, room.deadline - now);
    return done({ ...room, deadline: null, pausedLeft, pausedAt: now });
  }

  const pausedAt = room.pausedAt!;
  if (!isHost && !hostAway(room, pausedAt, ctx)) return fail('notHost');
  const { pausedLeft } = room;
  return done({
    ...room,
    deadline: pausedLeft === null ? null : now + pausedLeft,
    // Without a clock the phones count the minimum from the start of the step.
    stepStartedAt: pausedLeft === null ? room.stepStartedAt + now - pausedAt : room.stepStartedAt,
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

/**
 * The host ends the step. Like the end of the time: a choice that is already stored still counts.
 * A night without a clock could wait for ever, so there anybody may do it once the host is gone.
 */
function skip(room: Room, game: GameState, isHost: boolean, ctx: RoomContext): RoomResult {
  const waiting = waitsForAll(room, game);
  if (!isHost && !(waiting && hostAway(room, room.stepStartedAt, ctx))) return fail('notHost');
  switch (game.phase) {
    case 'night':
      if (waiting ? ctx.now < room.advanceFrom! : !canLeaveNight(room, game, ctx.now)) return fail('tooEarly');
      break;
    case 'lastWords':
    case 'successor':
    case 'election':
    case 'vote':
    case 'gallows':
    case 'verdict':
      break;
    default:
      return fail('wrongPhase');
  }
  return done(endStep(room, game, ctx));
}

/** Never changes `room`. `uid` comes from the verified login, never from the request. */
export function applyRequest(
  room: Room,
  uid: string,
  request: Exclude<RoomRequest, { op: 'create' }>,
  ctx: RoomContext,
): RoomResult {
  if (request.op === 'join') return join(room, uid, request.name, request.avatarId ?? drawAvatar(ctx.rng));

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
        kicked: target.bot ? room.kicked : [...room.kicked, target.uid],
      });
    }
    case 'bots':
      if (!isHost) return fail('notHost');
      return game ? fail('started') : setBots(room, request.count);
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
      return skip(room, game, isHost, ctx);
    case 'restart':
      return isHost ? restart(room, ctx.now) : fail('notHost');
  }
}
