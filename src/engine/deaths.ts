import { addLog, playerOf } from './state';
import type { ActionError, DeathCause, GameState, PlayerId, Rng } from './types';
import { endIfWon } from './win';

/** Whether a dying Hunter takes the picked player along. */
function takesAlong(state: GameState, cause: DeathCause): boolean {
  const { hunterAlwaysShoots, hunterLynch } = state.config.rules;
  if ((cause === 'poison' || cause === 'lover') && !hunterAlwaysShoots) return false;
  return state.phase === 'night' || hunterLynch;
}

/**
 * Kills the living among `ids` (all different) at once, then those who follow: two bitten lovers both
 * die from the bite. Returns all new deaths.
 */
export function killPlayers(state: GameState, ids: PlayerId[], cause: DeathCause): PlayerId[] {
  const dying = ids.map((id) => playerOf(state, id)).filter((player) => player.alive);
  const deaths = dying.map((player) => player.id);
  for (const player of dying) {
    const { id, role } = player;
    player.alive = false;
    addLog(state, 'died', { id, cause }, 'secret');
    if (role === 'wolfCub') state.pending.double = true;
    if (role === 'diseased' && cause === 'wolf') state.pending.blocked = true;
    if (role === 'seer') state.pending.seerDied = true;
  }
  for (const { id, role, loverId } of dying) {
    if (loverId !== null) deaths.push(...killPlayers(state, [loverId], 'lover'));
    const pick = state.hunterPick;
    if (role === 'hunter' && pick !== null && playerOf(state, pick).alive && takesAlong(state, cause)) {
      addLog(state, 'hunterShot', { by: id, id: pick }, 'secret');
      deaths.push(...killPlayers(state, [pick], 'shot'));
    }
  }
  return deaths;
}

/** By seat, so that the order does not hint at the cause. */
export function bySeat(ids: PlayerId[]): PlayerId[] {
  return [...ids].sort((a, b) => a - b);
}

export function announceDeaths(state: GameState, ids: PlayerId[]): void {
  const deaths = bySeat(ids);
  state.phase = 'dawn';
  state.queue = state.config.rules.nightLastWords ? [...deaths] : [];
  if (deaths.length > 0) addLog(state, 'dawnDeaths', { day: state.night, ids: deaths });
  else addLog(state, 'dawnPeace', { day: state.night });
  state.announcement = { deaths, mayorLost: loseTitle(state) };
  endIfWon(state);
}

/** Takes the title from a Mayor who died or lost the vote. Call it after the announcement in the log. */
export function loseTitle(state: GameState): boolean {
  const mayor = state.mayorId === null ? null : playerOf(state, state.mayorId);
  if (!mayor || (mayor.alive && mayor.canVote)) return false;
  state.mayorId = null;
  if (state.config.rules.mayorSuccessor) state.heirFrom = mayor.id;
  addLog(state, 'mayorNone', {});
  return true;
}

/** A revealed Fool can never become Mayor. */
export function eligibleHeirs(state: GameState): PlayerId[] {
  return state.players.filter((p) => p.alive && !p.revealed).map((p) => p.id);
}

/** The vote of the heir counts twice from the next round on. */
export function submitHeir(state: GameState, actorId: PlayerId, target: PlayerId | null, rng: Rng): ActionError | null {
  if (state.heirFrom !== actorId) return 'wrongActor';
  const heirs = eligibleHeirs(state);
  if (target !== null && !heirs.includes(target)) return 'badTarget';
  const id = target ?? heirs[Math.floor(rng() * heirs.length)]!;
  state.mayorId = id;
  state.mayorSince = state.night + 1;
  state.heirFrom = null;
  addLog(state, 'mayorNamed', { id });
  state.phase = 'result';
  state.result = {
    kind: 'succession',
    stage: 'count',
    totals: [],
    outcome: { type: 'heir', id, random: target === null },
    verdict: null,
    mayorLost: false,
  };
  return null;
}
