import type { GameState, LogEntry, LogKey, Player, PlayerId } from './types';

export function playerOf(state: GameState, id: PlayerId): Player {
  const player = state.players[id];
  if (!player) throw new Error(`Unknown player ${id}`);
  return player;
}

export function isAlive(state: GameState, id: PlayerId): boolean {
  return state.players[id]?.alive === true;
}

export function addLog(
  state: GameState,
  key: LogKey,
  params: LogEntry['params'],
  visibility: LogEntry['visibility'] = 'public',
): void {
  state.log.push({ key, params, visibility });
}
