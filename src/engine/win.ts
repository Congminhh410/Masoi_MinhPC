import { ROLES } from './roles';
import type { GameState, Winner } from './types';

/** Call only when the last-words queue is empty. */
export function checkWin(state: GameState): Winner | null {
  if (state.instantWinner) return state.instantWinner;

  const alive = state.players.filter((p) => p.alive);
  if (alive.length === 0) return 'draw';
  const wolves = alive.filter((p) => p.role === 'werewolf').length;
  const [a, b] = alive;
  if (alive.length === 2 && a!.loverId === b!.id && wolves === 1) return 'lovers';
  if (wolves === 0) return 'village';
  if (state.config.rules.wolfWin === 'parity') return wolves >= alive.length - wolves ? 'wolf' : null;
  return alive.some((p) => ROLES[p.role].team === 'village') ? null : 'wolf';
}
