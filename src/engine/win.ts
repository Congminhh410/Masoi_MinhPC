import { teamOf } from './roles';
import { addLog } from './state';
import type { GameState, Winner } from './types';

/** Call only when all deaths of a chain are done. */
export function checkWin(state: GameState): Winner | null {
  if (state.instantWinner) return state.instantWinner;

  const alive = state.players.filter((p) => p.alive);
  if (alive.length === 0) return 'draw';
  const wolves = alive.filter((p) => teamOf(p) === 'wolf').length;
  const [a, b] = alive;
  if (alive.length === 2 && a!.loverId === b!.id && wolves === 1) return 'lovers';
  if (wolves === 0) return 'village';
  if (state.config.rules.wolfWin === 'parity') return wolves >= alive.length - wolves ? 'wolf' : null;
  return alive.some((p) => teamOf(p) === 'village') ? null : 'wolf';
}

/** Ends a decided game at once: no last words, no new Mayor, no day. The deaths stay in `announcement` or `result`. */
export function endIfWon(state: GameState): boolean {
  const winner = checkWin(state);
  if (!winner) return false;
  state.winner = winner;
  state.phase = 'end';
  state.queue = [];
  state.heirFrom = null;
  addLog(state, 'gameEnded', { winner });
  return true;
}
