import { privateView, publicView } from '../src/engine';
import type { GameState, PlayerId, PublicView } from '../src/engine';
import type { RoomView, SeatAction, SeatState, SeatView } from '../src/online/protocol';
import { allConfirmed } from './room';
import type { Room } from './room';

function gameView(game: GameState): PublicView {
  const view = publicView(game);
  // Elsewhere it would show who has not voted yet.
  return game.phase === 'lastWords' || game.phase === 'successor' ? view : { ...view, waitingFor: [] };
}

function votedCount(game: GameState): number {
  switch (game.phase) {
    case 'election':
    case 'vote':
      return game.poll!.ballots.length;
    case 'verdict':
      return game.trial!.votes.length;
    default:
      return 0;
  }
}

/** Belongs to the totals of an election or a nomination, so not to the votes on life or death. */
function blankCount(game: GameState): number {
  const result = game.phase === 'result' && game.result!.kind !== 'succession' ? game.result : null;
  return game.phase === 'gallows' || result?.verdict === null ? game.poll!.ballots.filter((ballot) => ballot.to === null).length : 0;
}

export function roomView(room: Room): RoomView {
  const { code, settings, step, stepStartedAt, deadline, pausedLeft, pausedAt, game } = room;
  return {
    code,
    stage: game ? 'game' : 'lobby',
    hostPid: room.players[0]!.pid,
    players: room.players.map(({ pid, name, bot, avatarId }) => ({ pid, name, bot, avatarId })),
    settings,
    step,
    stepStartedAt,
    deadline,
    pausedLeft,
    pausedAt,
    game: game && gameView(game),
    votedCount: game ? votedCount(game) : 0,
    blankCount: game ? blankCount(game) : 0,
    speakersLeft: game?.phase === 'lastWords' ? game.queue.length : 0,
  };
}

function sentAction(room: Room, game: GameState, seat: PlayerId): SeatAction | null {
  if (game.phase === 'election' || game.phase === 'vote') {
    const ballot = game.poll!.ballots.find(({ by }) => by === seat);
    return ballot ? { type: 'ballot', target: ballot.to } : null;
  }
  if (game.phase === 'verdict') {
    const vote = game.trial!.votes.find(({ by }) => by === seat);
    return vote ? { type: 'judge', vote: vote.vote } : null;
  }
  return room.drafts[seat] ?? null;
}

function packVotes(room: Room, game: GameState): SeatState['packVotes'] {
  return game.players.flatMap(({ id }) => {
    const targets = room.wolfPicks[id];
    return targets ? [{ by: id, targets, confirmed: room.drafts[id] !== undefined }] : [];
  });
}

function hostControl(room: Room, game: GameState): SeatState['control'] {
  switch (game.phase) {
    case 'night': {
      const sent = allConfirmed(room, game);
      return { from: sent ? room.advanceFrom : null, sent };
    }
    case 'election':
    case 'vote':
    case 'verdict':
      return { from: room.stepStartedAt, sent: votedCount(game) > 0 };
    case 'lastWords':
    case 'successor':
    case 'gallows':
      return { from: room.stepStartedAt, sent: false };
    default:
      return null;
  }
}

export function seatView(room: Room, seat: PlayerId): SeatState {
  const { game, step } = room;
  const { pid } = room.players[seat]!;
  if (!game) {
    const view = { kind: 'none' } as const;
    return { step, pid, seat: null, order: null, role: null, loverId: null, potions: null, view, sent: null, packVotes: null, control: null };
  }
  const { role, loverId } = game.players[seat]!;
  const view = privateView(game, seat);
  return {
    step,
    pid,
    seat,
    order: room.orders[seat] ?? null,
    role,
    // Set by the engine when the Cupid round ends.
    loverId,
    potions: role === 'witch' ? { heal: game.healLeft, poison: game.poisonLeft } : null,
    view,
    sent: sentAction(room, game, seat),
    packVotes: view.kind === 'night' && view.task.kind === 'wolf' ? packVotes(room, game) : null,
    // Seat 0 is the host.
    control: seat === 0 ? hostControl(room, game) : null,
  };
}

/** `rooms/{code}` as stored. JSON strings, because the database drops nulls and empty arrays. */
export interface RoomNode {
  createdAt: number;
  /** Full state. Never readable by clients. */
  server: string;
  members: Record<string, string>;
  public: string;
  secrets: Record<string, string>;
}

export function toNode(room: Room): RoomNode {
  const kicked: SeatView = { kicked: true };
  // Nobody reads the seat of a bot, so its secrets are not written.
  const people = room.players.map(({ uid, pid, bot }, seat) => ({ uid, pid, bot, seat })).filter(({ bot }) => !bot);
  return {
    createdAt: room.createdAt,
    server: JSON.stringify(room),
    members: Object.fromEntries(people.map(({ uid, pid }) => [uid, pid])),
    public: JSON.stringify(roomView(room)),
    secrets: Object.fromEntries([
      ...room.kicked.map((uid) => [uid, JSON.stringify(kicked)]),
      ...people.map(({ uid, seat }) => [uid, JSON.stringify(seatView(room, seat))]),
    ]),
  };
}
