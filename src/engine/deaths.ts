import { addLog, isAlive, playerOf } from './state';
import type { ActionError, Announcement, DeathCause, GameState, PlayerId } from './types';

/** Kills one living player and the lover who follows. Each death gets a last-words turn. */
export function killPlayers(state: GameState, id: PlayerId, cause: DeathCause): void {
  const player = playerOf(state, id);
  if (!player.alive) return;
  player.alive = false;
  state.queue.push({ id, cause });
  state.unannounced.push(id);
  addLog(state, 'died', { id, cause }, 'secret');
  if (player.loverId !== null) killPlayers(state, player.loverId, 'lover');
}

/** Returns the new deaths by seat, so that neither the order nor the turns hint at the cause. */
export function publishDeaths(state: GameState): PlayerId[] {
  const deaths = [...state.unannounced].sort((a, b) => a - b);
  state.unannounced = [];
  state.queue.sort((a, b) => a.id - b.id);
  return deaths;
}

export function announceDeaths(state: GameState, kind: Announcement['kind']): void {
  const deaths = publishDeaths(state);
  state.phase = 'dawn';
  state.announcement = { kind, deaths };
  if (kind === 'extra') addLog(state, 'extraDeaths', { ids: deaths });
  else if (deaths.length > 0) addLog(state, 'dawnDeaths', { day: state.night, ids: deaths });
  else addLog(state, 'dawnPeace', { day: state.night });
}

export function canShoot(state: GameState, id: PlayerId): boolean {
  const turn = state.queue.find((entry) => entry.id === id);
  if (!turn || turn.cause === 'demoted' || playerOf(state, id).role !== 'hunter') return false;
  return state.config.rules.hunterAlwaysShoots || (turn.cause !== 'poison' && turn.cause !== 'lover');
}

export function shotTargets(state: GameState): PlayerId[] {
  return state.players.filter((p) => p.alive).map((p) => p.id);
}

/** A revealed Fool can never become Mayor. */
export function eligibleHeirs(state: GameState, id: PlayerId): PlayerId[] {
  return state.players.filter((p) => p.alive && !p.revealed && p.id !== id).map((p) => p.id);
}

export function submitLastWords(
  state: GameState,
  actorId: PlayerId,
  shot: PlayerId | null,
  heir: PlayerId | null,
): ActionError | null {
  if (state.queue[0]?.id !== actorId) return 'wrongActor';
  if (shot !== null) {
    if (!canShoot(state, actorId)) return 'cannotShoot';
    if (!isAlive(state, shot)) return 'badTarget';
  }

  if (state.mayorId === actorId) {
    const heirs = eligibleHeirs(state, actorId).filter((id) => id !== shot);
    if (heir === null && heirs.length > 0) return 'heirRequired';
    if (heir !== null && !heirs.includes(heir)) return 'badTarget';
    state.mayorId = heir;
    if (heir === null) addLog(state, 'mayorNone', {});
    else addLog(state, 'mayorNamed', { id: heir });
  } else if (heir !== null) {
    return 'wrongAction';
  }

  state.queue.shift();
  if (shot !== null) {
    addLog(state, 'hunterShot', { by: actorId, id: shot }, 'secret');
    killPlayers(state, shot, 'shot');
  }
  return null;
}
