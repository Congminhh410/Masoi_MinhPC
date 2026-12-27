import { addLog, isAlive, playerOf } from './state';
import type { ActionError, Announcement, DeathCause, GameState, PlayerId, Rng } from './types';

/** Alive as far as the table knows: a death caused by last words stays private until it is announced. */
export function isPubliclyAlive(state: GameState, id: PlayerId): boolean {
  return isAlive(state, id) || state.unannounced.includes(id);
}

/**
 * Kills the living among `ids` (all different) at once, then the lovers who follow: two bitten lovers both
 * die from the bite. Each death gets a last-words turn.
 */
export function killPlayers(state: GameState, ids: PlayerId[], cause: DeathCause): void {
  const dying = ids.map((id) => playerOf(state, id)).filter((player) => player.alive);
  for (const player of dying) {
    const { id, role } = player;
    player.alive = false;
    state.queue.push({ id, cause });
    state.unannounced.push(id);
    addLog(state, 'died', { id, cause }, 'secret');
    if (role === 'wolfCub') state.pending.double = true;
    if (role === 'diseased' && cause === 'wolf') state.pending.blocked = true;
    if (role === 'seer') state.pending.seerDied = true;
  }
  for (const { loverId } of dying) {
    if (loverId !== null) killPlayers(state, [loverId], 'lover');
  }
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

/** Includes the secretly dead: leaving them out would tell the speaker who was just shot. */
export function shotTargets(state: GameState): PlayerId[] {
  return state.players.filter((p) => isPubliclyAlive(state, p.id)).map((p) => p.id);
}

/** Includes the secretly dead, like `shotTargets`. A revealed Fool can never become Mayor. */
export function eligibleHeirs(state: GameState, id: PlayerId): PlayerId[] {
  return state.players.filter((p) => isPubliclyAlive(state, p.id) && !p.revealed && p.id !== id).map((p) => p.id);
}

export function submitLastWords(
  state: GameState,
  actorId: PlayerId,
  shot: PlayerId | null,
  heir: PlayerId | null,
  rng: Rng,
): ActionError | null {
  if (state.queue[0]?.id !== actorId) return 'wrongActor';
  if (shot !== null) {
    if (!canShoot(state, actorId)) return 'cannotShoot';
    if (!shotTargets(state).includes(shot)) return 'badTarget';
  }

  if (state.mayorId === actorId) {
    const heirs = eligibleHeirs(state, actorId).filter((id) => id !== shot);
    if (heir === null && heirs.length > 0) return 'heirRequired';
    if (heir !== null && !heirs.includes(heir)) return 'badTarget';
    state.mayorId = heir;
    if (heir !== null && !isAlive(state, heir)) {
      // The Mayor could not know that this player is dead, so there is no error: the app draws instead.
      const living = heirs.filter((id) => isAlive(state, id));
      state.mayorId = living.length > 0 ? living[Math.floor(rng() * living.length)]! : null;
    }
    if (state.mayorId === null) addLog(state, 'mayorNone', {});
    else addLog(state, 'mayorNamed', { id: state.mayorId });
  } else if (heir !== null) {
    return 'wrongAction';
  }

  state.queue.shift();
  if (shot !== null) {
    addLog(state, 'hunterShot', { by: actorId, id: shot }, 'secret');
    killPlayers(state, [shot], 'shot');
  }
  return null;
}
