import { drawOne } from '../../server/bots';
import { applyRequest, createRoom } from '../../server/room';
import type { Room } from '../../server/room';
import { isWolfRole } from '../engine';
import type { GameConfig, PlayerId, RoleId, Rng } from '../engine';
import type { ClientReply } from '../online/client';
import { NIGHT_MIN_MAX_MS } from '../online/protocol';
import type { ApiError, RoomRequest, SeatAction } from '../online/protocol';
import { dealFor, drawSeed, playScript, seededBy } from './situations';
import type { Deal, Script, SituationId } from './situations';
import { USER, answerHeir, answerNight, answerPoll, forcedBites, syncPack } from './simulate';
import type { MateAnswer } from './simulate';
import { isBefore, stepOf } from './steps';
import type { Step } from './steps';

/** A number is the seat of a simulated player. The first value of each option is the default. */
export interface PracticeOptions {
  target: 'random' | 'me' | 'notMe' | PlayerId;
  guard: 'random' | 'cover';
  witch: 'random' | 'none' | 'heal' | 'poisonMe';
  votes: 'random' | 'follow' | 'me' | 'tie' | PlayerId;
  /** What the other wolves do while the user is one. */
  mates: 'follow' | 'differ' | 'silent';
  /** Whether mates who follow the user also bite a wolf. */
  matesOnWolf: 'random' | 'agree' | 'refuse';
  /** Used in night 1 only. */
  couple: 'random' | 'meVillage' | 'meWolf' | 'withoutMe';
  start: SituationId;
  /** Whom the situation is about, for the ones that need a player. */
  startWith: PlayerId;
  /** The room setting `showNightLabels`. */
  labels: boolean;
}

export const defaultOptions = (): PracticeOptions => ({
  target: 'random',
  guard: 'random',
  witch: 'random',
  votes: 'random',
  mates: 'follow',
  matesOnWolf: 'random',
  couple: 'random',
  start: 'night1',
  startWith: 1,
  labels: true,
});

/** The user always sits at seat 0. */
export interface PracticeSetup {
  config: GameConfig;
  avatars: number[];
  role: RoleId;
  options: PracticeOptions;
}

type TableRequest = Exclude<RoomRequest, { op: 'create' | 'lookup' }>;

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
function dealtRoom({ config, avatars }: PracticeSetup, { hands, spares, potions }: Deal, rng: Rng): Room {
  const names = config.names.map((name) => name.trim());
  const lobby = createRoom('', uidOf(USER), names[USER]!, avatars[USER]!, Date.now());
  // Not marked as bots: the server would play those at once and at random.
  const players = names.map((name, seat) => ({ uid: uidOf(seat), pid: `p${seat + 1}`, name, bot: false, avatarId: avatars[seat]!, version: null }));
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
    showNightLabels: true,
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
      healLeft: potions.heal,
      poisonLeft: potions.poison,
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

/** What one player does in a step. */
export interface SeatMove {
  seat: PlayerId;
  action: SeatAction;
}

/** Why the bites of this night cannot be forced now. */
export type ForceProblem =
  | 'day'
  /** The Diseased was bitten last night. */
  | 'noBite'
  /** The user has confirmed a bite, or a heal that depends on it. */
  | 'confirmed'
  /** The bite of the user is already done. */
  | 'bitten';

/** Why a jump ended before its target. */
export interface JumpStop {
  reason: 'ended' | 'accusedDead' | 'notAccused' | 'missed';
  /** The player who should have been accused. */
  name?: string;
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
  /** What the others will do in `nextStep`, if nothing changes before. */
  preview(): SeatMove[];
  /** The room at the start of every step so far. The last one is the current step. */
  history(): Room[];
  /** Back to the start of a step in `history`. Everything after it is dropped. */
  goBack(index: number): void;
  /** This step needs somebody on the gallows, and nobody is accused yet on its day. */
  needsAccused(target: Step): boolean;
  /** Plays by the rules up to a coming step. Null: it got there. */
  jumpTo(target: Step, accused?: PlayerId | 'random'): JumpStop | null;
  /** Whom the wolves have to bite this night. []: nobody. Null: not forced. */
  forced(): PlayerId[] | null;
  /** Does nothing while there is a `forceProblem`. */
  forceVictim(bites: PlayerId[] | null): void;
  forceProblem(): ForceProblem | null;
  note: PracticeNote | null;
}

/** A jump that fails is played again with other random choices. */
const MAX_TRIES = 12;
/** Far more than one round can have. */
const MAX_STEPS = 200;

/** The past of a situation is settled, so its wolves may stay hungry whatever the rules say. */
function prepare(desk: Desk, script: Script): void {
  const { wolfMustBite } = desk.room.game!.config.rules;
  const withRule = (value: boolean) => {
    const game = desk.room.game!;
    const rules = { ...game.config.rules, wolfMustBite: value };
    desk.room = { ...desk.room, game: { ...game, config: { ...game.config, rules } } };
  };
  withRule(false);
  playScript(desk, script);
  withRule(wolfMustBite);
}

/** Expects a setup without a `practiceProblem`. */
export function createTable(setup: PracticeSetup, rng: Rng): PracticeTable {
  const deal = dealFor(setup, rng);
  if (!deal) throw new Error('This practice situation cannot be dealt');
  const desk = createDesk(dealtRoom(setup, deal, rng), rng);
  const { script } = deal;
  if (script) prepare(desk, script);

  let { options } = setup;
  let history = [desk.room];
  /** For all random choices of the current step, so that `preview` and `playStep` agree. */
  let stepSeed = drawSeed(rng);
  let forced: PlayerId[] | null = null;
  const listeners = new Set<() => void>();
  /** Drawn once per step, so that asking a mate again does not help. */
  const answersOnWolf = new Map<string, boolean>();
  const agrees: MateAnswer = (mate, target) => {
    if (options.matesOnWolf !== 'random') return options.matesOnWolf === 'agree';
    const key = `${desk.room.step}:${mate}:${target}`;
    if (!answersOnWolf.has(key)) answersOnWolf.set(key, rng() < 0.5);
    return answersOnWolf.get(key)!;
  };
  const sync = () => syncPack(desk, options, forced, agrees);
  const changed = () => {
    sync();
    listeners.forEach((listener) => listener());
  };

  /** To be called after everything that may have ended the step `before`. */
  function enterStep(before: number) {
    if (desk.room.step === before) return;
    history = [...history, desk.room];
    stepSeed = drawSeed(rng);
    if (desk.room.game!.phase !== 'night') forced = null;
    sync();
  }

  /** The others answer on a copy. Their last answer may end the step there. */
  function answers(accused?: PlayerId) {
    const copy = createDesk(desk.room, seededBy(stepSeed));
    const moves: SeatMove[] = [];
    const { act } = copy;
    copy.act = (seat, action) => {
      if (seat !== USER) moves.push({ seat, action });
      return act(seat, action);
    };
    if (copy.room.pausedAt !== null) copy.request(USER, { op: 'pause', code: '', step: copy.room.step, paused: false });
    const game = copy.room.game!;
    switch (game.phase) {
      case 'night':
        answerNight(copy, options, forced, script?.guardAvoidsNight === game.night);
        break;
      case 'election':
      case 'vote':
      case 'verdict':
        answerPoll(copy, options, accused);
        break;
      case 'successor':
        answerHeir(copy);
        break;
    }
    return { copy, moves };
  }

  /** With `accused` everybody nominates that player in this vote. */
  function playStep(accused?: PlayerId) {
    const { step, game } = desk.room;
    const { phase } = game!;
    if (phase === 'end') return;
    const { copy } = answers(accused);
    // The last answer may have ended the step already.
    if (copy.room.step === step) copy.leave(phase === 'dawn' || phase === 'discussion' || phase === 'result' ? 'next' : 'skip');
    desk.room = copy.room;
    enterStep(step);
  }

  function nextStep() {
    playStep();
    changed();
  }

  function goBack(index: number) {
    // A new number: the screens start afresh, and a late request for the old step is refused.
    const room = { ...history[index]!, step: desk.room.step + 1 };
    history = [...history.slice(0, index), room];
    desk.room = room;
    forced = null;
    stepSeed = drawSeed(rng);
    changed();
  }

  function needsAccused({ night, id }: Step): boolean {
    const game = desk.room.game!;
    return (id === 'gallows' || id === 'verdict' || id === 'result' || id === 'fate') && !(game.night === night && game.trial);
  }

  /** One try of `jumpTo`. */
  function walk(target: Step, wanted: PlayerId | 'random' | null): JumpStop | null {
    let accused = wanted;
    for (let i = 0; i < MAX_STEPS; i++) {
      const game = desk.room.game!;
      const { id } = stepOf(game);
      const isDay = game.night === target.night;
      if (game.phase === 'end') return { reason: 'ended' };
      if (typeof accused === 'number') {
        const { name, alive } = game.players[accused]!;
        const trial = isDay ? game.trial : null;
        if (trial ? trial.id !== accused : isDay && (id === 'result' || id === 'fate')) return { reason: 'notAccused', name };
        if (!trial && !alive) return { reason: 'accusedDead', name };
      }
      if (isDay && id === target.id) return null;
      if (!isBefore(game, target)) return { reason: 'missed' };
      const isVote = isDay && id === 'vote';
      if (isVote && accused === 'random') accused = drawOne(game.poll!.candidates, rng);
      playStep(isVote && typeof accused === 'number' ? accused : undefined);
    }
    throw new Error('Practice jump does not end');
  }

  function jumpTo(target: Step, accused: PlayerId | 'random' = 'random'): JumpStop | null {
    const wanted = needsAccused(target) ? accused : null;
    const save = () => ({ room: desk.room, history, forced, stepSeed });
    const load = (saved: ReturnType<typeof save>) => {
      desk.room = saved.room;
      ({ history, forced, stepSeed } = saved);
    };
    const start = save();
    let first: { end: ReturnType<typeof save>; stop: JumpStop } | null = null;
    for (let i = 0; i < MAX_TRIES; i++) {
      const stop = walk(target, wanted);
      if (!stop) {
        changed();
        return null;
      }
      first ??= { end: save(), stop };
      load(start);
      stepSeed = drawSeed(rng);
    }
    load(first!.end);
    changed();
    return first!.stop;
  }

  function forceProblem(): ForceProblem | null {
    const { game, drafts } = desk.room;
    const { phase, biteLimit, players, rounds, roundIndex } = game!;
    if (phase !== 'night') return 'day';
    if (biteLimit === 0) return 'noBite';
    const draft = drafts[USER];
    const choice = draft?.type === 'night' ? draft.choice : null;
    if (choice?.kind === 'wolf' || (choice?.kind === 'witch' && choice.heal !== null)) return 'confirmed';
    const { alive, role } = players[USER]!;
    return rounds[roundIndex] === 'witch' && alive && isWolfRole(role) ? 'bitten' : null;
  }

  function forceVictim(bites: PlayerId[] | null) {
    if (forceProblem()) return;
    forced = bites;
    const game = desk.room.game!;
    // The wolves have bitten already: the same as if they had chosen this.
    if (game.rounds[game.roundIndex] === 'witch') {
      const settled = bites ? forcedBites(game, bites, rng) : history.at(-1)!.game!.nightData.bites;
      desk.room = { ...desk.room, game: { ...game, nightData: { ...game.nightData, bites: settled } } };
    }
    changed();
  }

  sync();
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
      if (request.op === 'create' || request.op === 'lookup' || request.op === 'restart') return { ok: false, error: 'badRequest' };
      const { step } = desk.room;
      if (request.op === 'next' || request.op === 'skip') {
        if (request.step !== step) return { ok: false, error: 'staleStep' };
        nextStep();
        return { ok: true };
      }
      const error = desk.request(USER, request);
      enterStep(step);
      changed();
      return error ? { ok: false, error } : { ok: true };
    },
    nextStep,
    preview: () => answers().moves,
    history: () => history,
    goBack,
    needsAccused,
    jumpTo,
    forced: () => forced,
    forceVictim,
    forceProblem,
    note: script && {
      start: setup.options.start,
      seats: script.about,
      isWolf: script.about.length > 0 && script.isWolf(script.about[0]!),
    },
  };
}
