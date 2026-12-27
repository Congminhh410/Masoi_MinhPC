import { decidePoll, startPoll, submitBallot } from './day';
import { announceDeaths, submitLastWords } from './deaths';
import { emptyNightData, inspect, noPending, startNight, submitNight } from './night';
import { dealRoles, validateSetup } from './setup';
import { addLog } from './state';
import type { Action, ActionError, ActionResult, GameConfig, GameState, Rng, SetupError } from './types';
import { checkWin } from './win';

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function createGame(
  config: GameConfig,
  rng: Rng,
): { ok: true; state: GameState } | { ok: false; errors: SetupError[] } {
  const errors = validateSetup(config);
  if (errors.length > 0) return { ok: false, errors };

  const { hands, spares } = dealRoles(config.counts, rng);
  const names = config.names.map((name) => name.trim());
  const state: GameState = {
    config: { ...clone(config), names },
    phase: 'night',
    night: 0,
    players: names.map((name, id) => ({
      id,
      name,
      dealtRole: hands[id]!,
      role: hands[id]!,
      alive: true,
      canVote: true,
      loverId: null,
      armour: config.rules.elderArmour,
      revealed: false,
      turned: false,
      changedNight: null,
    })),
    spares,
    mayorId: null,
    healLeft: true,
    poisonLeft: true,
    lastGuarded: null,
    rounds: [],
    roundIndex: 0,
    nightData: emptyNightData(),
    biteLimit: 1,
    pending: noPending(),
    submitted: [],
    queue: [],
    unannounced: [],
    announcement: null,
    afterQueue: 'day',
    poll: null,
    result: null,
    instantWinner: null,
    sideWinners: [],
    winner: null,
    log: [],
  };
  addLog(state, 'gameStarted', { count: names.length });
  if (spares.length > 0) addLog(state, 'spareCards', { roles: spares }, 'secret');
  startNight(state);
  return { ok: true, state };
}

/** Next step after an announcement, a result or a last-words turn. */
function settle(state: GameState): void {
  // Everybody already announced speaks first: an announcement in between would expose the Hunter.
  const speaker = state.queue[0];
  if (speaker && !state.unannounced.includes(speaker.id)) {
    state.phase = 'lastWords';
    return;
  }
  if (state.unannounced.length > 0) {
    announceDeaths(state, 'extra');
    return;
  }

  const winner = checkWin(state);
  if (winner) {
    state.winner = winner;
    state.phase = 'end';
    addLog(state, 'gameEnded', { winner });
  } else if (state.afterQueue === 'night') {
    startNight(state);
  } else if (state.night === 1 && state.config.rules.mayor) {
    startPoll(state, 'election');
  } else {
    startDiscussion(state);
  }
}

function startDiscussion(state: GameState): void {
  state.phase = 'discussion';
  state.poll = null;
  state.result = null;
  state.announcement = null;
}

function leavePublicScreen(state: GameState): void {
  if (state.phase === 'discussion') {
    startPoll(state, 'lynch');
  } else if (state.phase === 'result' && state.result!.kind === 'election') {
    if (state.result!.outcome.type === 'revote') startPoll(state, 'election', state.poll!.candidates);
    else startDiscussion(state);
  } else {
    settle(state);
  }
}

function reduce(state: GameState, action: Action, rng: Rng): ActionError | null {
  if (!state.players[action.actorId]) return 'wrongActor';
  switch (action.type) {
    case 'inspect':
      if (state.phase !== 'night') return 'wrongPhase';
      return inspect(state, action.actorId, action.target);
    case 'night':
      if (state.phase !== 'night') return 'wrongPhase';
      return submitNight(state, action.actorId, action.choice);
    case 'lastWords': {
      if (state.phase !== 'lastWords') return 'wrongPhase';
      const error = submitLastWords(state, action.actorId, action.shot, action.heir, rng);
      if (!error) settle(state);
      return error;
    }
    case 'ballot':
      if (state.phase !== 'election' && state.phase !== 'vote') return 'wrongPhase';
      return submitBallot(state, action.actorId, action.target, rng);
    case 'decide':
      if (state.phase !== 'election' && state.phase !== 'vote') return 'wrongPhase';
      return decidePoll(state, action.target, rng);
    case 'reopen':
      if (state.phase !== 'vote') return 'wrongPhase';
      if (state.poll!.ballots.length > 0) return 'alreadySubmitted';
      startDiscussion(state);
      return null;
    case 'continue':
      if (state.phase !== action.from) return 'wrongPhase';
      leavePublicScreen(state);
      return null;
  }
}

/** Never changes `state`: works on a copy and drops it when the action is rejected. */
export function applyAction(state: GameState, action: Action, rng: Rng): ActionResult {
  const next = clone(state);
  const error = reduce(next, action, rng);
  return error ? { ok: false, error } : { ok: true, state: next };
}
