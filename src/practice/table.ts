import { applyRequest, createRoom } from '../../server/room';
import type { Room } from '../../server/room';
import type { GameConfig, PlayerId, RoleId, Rng } from '../engine';
import type { ClientReply } from '../online/client';
import { NIGHT_MIN_MAX_MS } from '../online/protocol';
import type { ApiError, RoomRequest, SeatAction } from '../online/protocol';
import { dealFor, playScript } from './situations';
import type { Deal, SituationId } from './situations';
import { USER, answerHeir, answerNight, answerPoll, syncPack } from './simulate';

/** A number is the seat of a simulated player. The first value of each option is the default. */
export interface PracticeOptions {
  target: 'random' | 'me' | 'notMe' | PlayerId;
  guard: 'random' | 'cover';
  witch: 'random' | 'none' | 'heal' | 'poisonMe';
  votes: 'random' | 'follow' | 'me' | 'tie' | PlayerId;
  /** What the other wolves do while the user is one. */
  mates: 'follow' | 'differ' | 'silent';
  /** Used in night 1 only. */
  couple: 'random' | 'meVillage' | 'meWolf' | 'withoutMe';
  start: SituationId;
  /** Whom the situation is about, for the ones that need a player. */
  startWith: PlayerId;
}

export const defaultOptions = (): PracticeOptions => ({
  target: 'random',
  guard: 'random',
  witch: 'random',
  votes: 'random',
  mates: 'follow',
  couple: 'random',
  start: 'night1',
  startWith: 1,
});

/** The user always sits at seat 0. */
export interface PracticeSetup {
  config: GameConfig;
  avatars: number[];
  role: RoleId;
  options: PracticeOptions;
}

type TableRequest = Exclude<RoomRequest, { op: 'create' }>;

/** The room, and requests to it in the name of any seat: everything goes through the rules of the real server. */
export interface Desk {
  room: Room;
  readonly rng: Rng;
  request(seat: PlayerId, request: TableRequest): ApiError | null;
  act(seat: PlayerId, action: SeatAction): ApiError | null;
  leave(op: 'next' | 'skip'): ApiError | null;
}

/** The clock stands still: a step never runs out, and the minimum of a night step is always over. */
export function practiceNow({ stepStartedAt, game }: Room): number {
  return stepStartedAt + (game?.phase === 'night' ? NIGHT_MIN_MAX_MS : 0);
}

const uidOf = (seat: PlayerId) => `seat-${seat}`;

function createDesk(first: Room, rng: Rng): Desk {
  const desk: Desk = {
    room: first,
    rng,
    request(seat, request) {
      const ctx = { now: practiceNow(desk.room), rng, offlineSince: () => null };
      const result = applyRequest(desk.room, uidOf(seat), request, ctx);
      if (!result.ok) return result.error;
      if (result.room) desk.room = result.room;
      return null;
    },
    act: (seat, action) => desk.request(seat, { op: 'act', code: '', step: desk.room.step, action }),
    leave: (op) => desk.request(USER, { op, code: '', step: desk.room.step }),
  };
  return desk;
}

/** A started game with the cards of `deal`. */
function dealtRoom({ config, avatars }: PracticeSetup, { hands, spares }: Deal, rng: Rng): Room {
  const names = config.names.map((name) => name.trim());
  const lobby = createRoom('', uidOf(USER), names[USER]!, avatars[USER]!, Date.now());
  // Not marked as bots: the server would play those at once and at random.
  const players = names.map((name, seat) => ({ uid: uidOf(seat), pid: `p${seat + 1}`, name, bot: false, avatarId: avatars[seat]! }));
  const desk = createDesk({ ...lobby, players, nextPid: players.length + 1 }, rng);
  const { counts, rules, timers } = config;
  const settings = {
    counts,
    rules,
    timers,
    wolfTie: 'random',
    continueWithoutHost: false,
    keepAwake: false,
    nightWaitsForAll: true,
  } as const;
  const error = desk.request(USER, { op: 'start', code: '', settings });
  if (error) throw new Error(`Practice game not started: ${error}`);

  const game = desk.room.game!;
  return {
    ...desk.room,
    game: {
      ...game,
      players: game.players.map((player) => ({ ...player, role: hands[player.id]!, dealtRole: hands[player.id]! })),
      spares,
      log: game.log.map((entry) => (entry.key === 'spareCards' ? { ...entry, params: { roles: spares } } : entry)),
    },
  };
}

/** What the prepared situation is about, to tell the user. */
export interface PracticeNote {
  start: SituationId;
  seats: PlayerId[];
  /** Of the first seat, at the start. */
  isWolf: boolean;
}

export interface PracticeTable {
  room(): Room;
  options(): PracticeOptions;
  setOptions(options: PracticeOptions): void;
  subscribe(listener: () => void): () => void;
  /** A request of the user, answered like the real server does. */
  send(request: RoomRequest): ClientReply;
  /** The others answer, then the step ends. */
  nextStep(): void;
  note: PracticeNote | null;
}

/** Expects a setup without a `practiceProblem`. */
export function createTable(setup: PracticeSetup, rng: Rng): PracticeTable {
  const deal = dealFor(setup, rng);
  if (!deal) throw new Error('This practice situation cannot be dealt');
  const desk = createDesk(dealtRoom(setup, deal, rng), rng);
  const { script } = deal;
  if (script) playScript(desk, script);

  let { options } = setup;
  const listeners = new Set<() => void>();
  const changed = () => {
    syncPack(desk, options);
    listeners.forEach((listener) => listener());
  };

  function nextStep() {
    if (desk.room.pausedAt !== null) desk.request(USER, { op: 'pause', code: '', step: desk.room.step, paused: false });
    const { step } = desk.room;
    const game = desk.room.game!;
    switch (game.phase) {
      case 'night':
        answerNight(desk, options, script?.guardAvoidsNight === game.night);
        break;
      case 'election':
      case 'vote':
      case 'verdict':
        answerPoll(desk, options);
        break;
      case 'successor':
        answerHeir(desk);
        break;
      case 'dawn':
      case 'discussion':
      case 'result':
        desk.leave('next');
        break;
      case 'lastWords':
      case 'gallows':
        break;
      case 'end':
        return;
    }
    // The last answer may have ended the step already.
    if (desk.room.step === step) desk.leave('skip');
    changed();
  }

  syncPack(desk, options);
  return {
    room: () => desk.room,
    options: () => options,
    setOptions(next) {
      options = next;
      changed();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    send(request) {
      // A new game is a new table.
      if (request.op === 'create' || request.op === 'restart') return { ok: false, error: 'badRequest' };
      if (request.op === 'next' || request.op === 'skip') {
        if (request.step !== desk.room.step) return { ok: false, error: 'staleStep' };
        nextStep();
        return { ok: true };
      }
      const error = desk.request(USER, request);
      changed();
      return error ? { ok: false, error } : { ok: true };
    },
    nextStep,
    note: script && {
      start: setup.options.start,
      seats: script.about,
      isWolf: script.about.length > 0 && script.isWolf(script.about[0]!),
    },
  };
}
