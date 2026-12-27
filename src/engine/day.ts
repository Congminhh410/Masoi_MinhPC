import { killPlayers, publishDeaths } from './deaths';
import { addLog, playerOf } from './state';
import type { ActionError, GameState, PlayerId, PollOutcome, PollResult, Rng } from './types';

export function startPoll(state: GameState, kind: 'election' | 'lynch', candidates?: PlayerId[]): void {
  const alive = state.players.filter((p) => p.alive);
  state.phase = kind === 'election' ? 'election' : 'vote';
  state.result = null;
  state.announcement = null;
  state.poll = {
    round: candidates ? 2 : 1,
    candidates: candidates ?? alive.filter((p) => kind === 'lynch' || !p.revealed).map((p) => p.id),
    voters: alive.filter((p) => kind === 'election' || p.canVote).map((p) => p.id),
    ballots: [],
  };
}

/** Lovers may not lynch each other, but may vote for each other as Mayor. */
export function isLoverVote(state: GameState, voter: PlayerId, target: PlayerId): boolean {
  return state.phase === 'vote' && playerOf(state, voter).loverId === target;
}

export function submitBallot(
  state: GameState,
  actorId: PlayerId,
  target: PlayerId | null,
  rng: Rng,
): ActionError | null {
  const poll = state.poll!;
  if (!poll.voters.includes(actorId)) return 'wrongActor';
  if (poll.ballots.some((ballot) => ballot.by === actorId)) return 'alreadySubmitted';
  if (target !== null) {
    if (!poll.candidates.includes(target)) return 'badTarget';
    if (isLoverVote(state, actorId, target)) return 'loverVote';
  }
  poll.ballots.push({ by: actorId, to: target });
  if (poll.ballots.length === poll.voters.length) closePoll(state, rng);
  return null;
}

/** The table voted by hand: one choice instead of ballots, so there are no totals. */
export function decidePoll(state: GameState, target: PlayerId | null, rng: Rng): ActionError | null {
  const poll = state.poll!;
  if (poll.ballots.length > 0) return 'alreadySubmitted';
  if (target === null ? state.phase === 'election' : !poll.candidates.includes(target)) return 'badTarget';
  endPoll(state, [], target === null ? [] : [target], 'agreed', rng);
  return null;
}

function closePoll(state: GameState, rng: Rng): void {
  const votes = new Map<PlayerId, number>();
  for (const { by, to } of state.poll!.ballots) {
    if (to === null) continue;
    const weight = state.phase === 'vote' && by === state.mayorId ? 2 : 1;
    votes.set(to, (votes.get(to) ?? 0) + weight);
  }
  const totals = [...votes].map(([id, count]) => ({ id, votes: count })).sort((a, b) => b.votes - a.votes || a.id - b.id);
  const leaders = totals.filter((entry) => entry.votes === totals[0]!.votes).map((entry) => entry.id);
  endPoll(state, totals, leaders, 'blank', rng);
}

/** `none` is the reason when a lynch has no leader. */
function endPoll(
  state: GameState,
  totals: PollResult['totals'],
  leaders: PlayerId[],
  none: 'blank' | 'agreed',
  rng: Rng,
): void {
  const kind = state.phase === 'election' ? 'election' : 'lynch';
  const outcome = kind === 'election' ? electMayor(state, leaders, rng) : lynch(state, leaders, none);
  state.phase = 'result';
  state.result = { kind, totals, outcome };
}

function electMayor(state: GameState, leaders: PlayerId[], rng: Rng): PollOutcome {
  const poll = state.poll!;
  const tied = leaders.length > 0 ? leaders : poll.candidates;
  if (leaders.length !== 1 && poll.round === 1) {
    poll.candidates = tied;
    addLog(state, 'mayorRevote', {});
    return { type: 'revote' };
  }
  const random = leaders.length !== 1;
  const id = tied[random ? Math.floor(rng() * tied.length) : 0]!;
  state.mayorId = id;
  addLog(state, 'mayorElected', { id, random });
  return { type: 'mayor', id, random };
}

function lynch(state: GameState, leaders: PlayerId[], none: 'blank' | 'agreed'): PollOutcome {
  const { rules } = state.config;
  const day = state.night;
  state.afterQueue = 'night';
  if (leaders.length !== 1) {
    const reason = leaders.length > 1 ? 'tie' : none;
    addLog(state, 'nobodyLynched', { day, reason });
    return { type: 'nobody', reason };
  }

  const player = playerOf(state, leaders[0]!);
  const { id } = player;
  if (player.role === 'fool' && !player.revealed && rules.fool !== 'win') {
    const losesVote = rules.fool === 'noVote';
    player.revealed = true;
    if (losesVote) {
      player.canVote = false;
      if (state.mayorId === id) state.queue.push({ id, cause: 'demoted' });
    }
    addLog(state, 'foolRevealed', { id, losesVote });
    return { type: 'foolRevealed', id, losesVote };
  }

  if ((player.role === 'fool' && rules.fool === 'win') || (player.role === 'tanner' && rules.tanner === 'end')) {
    // The game is over: no lover follows and nobody gets last words.
    player.alive = false;
    state.instantWinner = player.role;
    addLog(state, 'lynched', { day, id, ids: [id] });
    return { type: 'lynched', id, deaths: [id] };
  }

  if (player.role === 'tanner') {
    state.sideWinners.push(id);
    addLog(state, 'tannerSideWin', { id }, 'secret');
  }
  killPlayers(state, [id], 'lynch');
  const deaths = publishDeaths(state);
  addLog(state, 'lynched', { day, id, ids: deaths });
  return { type: 'lynched', id, deaths };
}
