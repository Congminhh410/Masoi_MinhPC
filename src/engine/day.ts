import { bySeat, killPlayers, loseTitle } from './deaths';
import { addLog, playerOf } from './state';
import type { ActionError, GameState, JudgeVote, PlayerId, PollOutcome, PollResult, Rng } from './types';
import { endIfWon } from './win';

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

/** A new Mayor who was named by the last one has the double vote from the next round on. */
export function voteWeight(state: GameState, id: PlayerId): 1 | 2 {
  return id === state.mayorId && state.night >= state.mayorSince ? 2 : 1;
}

/** Lovers cannot lynch each other: such a vote is taken like any other, but counts as blank. As Mayor it counts. */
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
  if (target !== null && !poll.candidates.includes(target)) return 'badTarget';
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
  const poll = state.poll!;
  // Not before the close: until then the voter's own screen shows the name, like everybody's.
  poll.ballots = poll.ballots.map(({ by, to }) => ({ by, to: to !== null && isLoverVote(state, by, to) ? null : to }));
  const votes = new Map<PlayerId, number>();
  for (const { by, to } of poll.ballots) {
    if (to === null) continue;
    const weight = state.phase === 'vote' ? voteWeight(state, by) : 1;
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
  if (state.phase === 'election') {
    const outcome = electMayor(state, leaders, rng);
    showResult(state, { kind: 'election', stage: 'count', totals, outcome, verdict: null, mayorLost: false });
  } else {
    nominate(state, totals, leaders, none);
  }
}

function showResult(state: GameState, result: PollResult): void {
  state.phase = 'result';
  state.result = result;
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
  state.mayorSince = state.night;
  addLog(state, 'mayorElected', { id, random });
  return { type: 'mayor', id, random };
}

/** One leader goes to the gallows. Without one the day ends here. */
function nominate(state: GameState, totals: PollResult['totals'], leaders: PlayerId[], none: 'blank' | 'agreed'): void {
  state.afterQueue = 'night';
  if (leaders.length !== 1) {
    const reason = leaders.length > 1 ? 'tie' : none;
    addLog(state, 'nobodyLynched', { day: state.night, reason });
    const outcome: PollOutcome = { type: 'nobody', reason };
    showResult(state, { kind: 'lynch', stage: 'count', totals, outcome, verdict: null, mayorLost: false });
    return;
  }
  const id = leaders[0]!;
  state.phase = 'gallows';
  state.trial = { id, totals, voters: [], votes: [] };
  addLog(state, 'accused', { day: state.night, id });
}

export function startVerdict(state: GameState): void {
  state.phase = 'verdict';
  state.trial!.voters = state.players.filter((p) => p.alive && p.canVote).map((p) => p.id);
}

/** A lover of the accused cannot condemn: their choice of death is counted as one for life. */
export function canCondemn(state: GameState, voter: PlayerId): boolean {
  return playerOf(state, voter).loverId !== state.trial!.id;
}

export function submitJudgement(state: GameState, actorId: PlayerId, vote: JudgeVote): ActionError | null {
  const { voters, votes } = state.trial!;
  if (!voters.includes(actorId)) return 'wrongActor';
  if (votes.some((entry) => entry.by === actorId)) return 'alreadySubmitted';
  votes.push({ by: actorId, vote });
  if (votes.length === voters.length) closeVerdict(state);
  return null;
}

function closeVerdict(state: GameState): void {
  // By seat: the order of the votes is nobody's business.
  const votes = state.trial!.votes
    .map(({ by, vote }): { by: PlayerId; vote: JudgeVote } => ({ by, vote: vote === 'die' && !canCondemn(state, by) ? 'live' : vote }))
    .sort((a, b) => a.by - b.by);
  const group = (vote: JudgeVote) => votes.filter((entry) => entry.vote === vote).map((entry) => entry.by);
  const weigh = (ids: PlayerId[]) => ids.reduce((sum, id) => sum + voteWeight(state, id), 0);
  const live = group('live');
  const die = group('die');
  const liveVotes = weigh(live);
  const dieVotes = weigh(die);
  endTrial(state, dieVotes > liveVotes, { live, die, skip: group('skip'), liveVotes, dieVotes });
}

/** The table voted by hand: only the decision, so nobody's vote is known. */
export function sentence(state: GameState, hang: boolean): ActionError | null {
  if (state.trial!.votes.length > 0) return 'alreadySubmitted';
  endTrial(state, hang, null);
  return null;
}

function endTrial(state: GameState, hang: boolean, verdict: PollResult['verdict']): void {
  const { id, totals } = state.trial!;
  const outcome = hang ? execute(state, id) : spare(state, id);
  // Without counts there is only the fate to show.
  const stage = verdict ? 'count' : 'fate';
  showResult(state, { kind: 'lynch', stage, totals, outcome, verdict, mayorLost: loseTitle(state) });
  endIfWon(state);
}

/** The accused was hanged, spared, or turned out to be the Fool. */
export function isFate({ type }: PollOutcome): boolean {
  return type === 'lynched' || type === 'spared' || type === 'foolRevealed';
}

/** The count of a verdict that is still followed by the fate of the accused. */
export function hasFateNext({ stage, outcome }: PollResult): boolean {
  return stage === 'count' && isFate(outcome);
}

/** For results of an older version, which had one screen for both. */
export function resultStage({ stage, verdict, outcome }: Omit<PollResult, 'stage'> & { stage?: PollResult['stage'] }): PollResult['stage'] {
  return stage ?? (!verdict && isFate(outcome) ? 'fate' : 'count');
}

function spare(state: GameState, id: PlayerId): PollOutcome {
  addLog(state, 'spared', { day: state.night, id });
  return { type: 'spared', id };
}

function execute(state: GameState, id: PlayerId): PollOutcome {
  const { rules } = state.config;
  const day = state.night;
  const player = playerOf(state, id);
  if (player.role === 'fool' && !player.revealed && rules.fool !== 'win') {
    const losesVote = rules.fool === 'noVote';
    player.revealed = true;
    if (losesVote) player.canVote = false;
    addLog(state, 'foolRevealed', { id, losesVote });
    return { type: 'foolRevealed', id, losesVote };
  }

  if ((player.role === 'fool' && rules.fool === 'win') || (player.role === 'tanner' && rules.tanner === 'end')) {
    // The game is over: nobody follows.
    player.alive = false;
    addLog(state, 'died', { id, cause: 'lynch' }, 'secret');
    state.instantWinner = player.role;
    addLog(state, 'lynched', { day, id, ids: [id] });
    return { type: 'lynched', id, deaths: [id] };
  }

  if (player.role === 'tanner') {
    state.sideWinners.push(id);
    addLog(state, 'tannerSideWin', { id }, 'secret');
  }
  const deaths = bySeat(killPlayers(state, [id], 'lynch'));
  addLog(state, 'lynched', { day, id, ids: deaths });
  return { type: 'lynched', id, deaths };
}
