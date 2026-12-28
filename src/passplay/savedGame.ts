import { privateView, publicView, upgradeState } from '../engine';
import type { GameState } from '../engine';
import { AVATAR_COUNT } from '../online/protocol';

const GAME_KEY = 'ma-soi.game';
const CLOCK_KEY = 'ma-soi.clock';
/** Raise it only when `upgradeState` cannot bring an older save up to date: such a save is dropped. */
const VERSION = 1;

export interface SavedGame {
  state: GameState;
  /** By seat. */
  avatars: number[];
  /** Milliseconds left of the discussion of this day, null when it has not started. */
  clockLeft: number | null;
}

function read(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null');
  } catch {
    return null;
  }
}

function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage may be blocked or full. Only the return after a reload is lost.
  }
}

/** The running game. null forgets it together with its clock. */
export function storeGame(game: Pick<SavedGame, 'state' | 'avatars'> | null): void {
  if (game !== null) {
    write(GAME_KEY, { version: VERSION, ...game });
    return;
  }
  try {
    localStorage.removeItem(GAME_KEY);
    localStorage.removeItem(CLOCK_KEY);
  } catch {
    // See `write`.
  }
}

/** The discussion clock changes without an action, so it has a small record of its own. */
export function storeClock(night: number, left: number): void {
  write(CLOCK_KEY, { night, left });
}

function clockOf(state: GameState): number | null {
  const clock = read(CLOCK_KEY) as { night?: unknown; left?: unknown } | null;
  return clock?.night === state.night && typeof clock.left === 'number' && clock.left >= 0 ? clock.left : null;
}

/** An older version stored none. */
function avatarsOf(saved: unknown, players: number): number[] {
  return Array.from({ length: players }, (_, seat) => {
    const id: unknown = Array.isArray(saved) ? saved[seat] : null;
    return typeof id === 'number' && Number.isInteger(id) && id >= 0 && id < AVATAR_COUNT ? id : seat % AVATAR_COUNT;
  });
}

/** The game this device was playing. A record that cannot be played on is removed. */
export function loadGame(): SavedGame | null {
  const saved = read(GAME_KEY) as { version?: unknown; state?: GameState; avatars?: unknown } | null;
  try {
    if (saved?.version === VERSION && saved.state && saved.state.phase !== 'end') {
      const state = upgradeState(saved.state);
      // Throws when something that the screens need is missing.
      for (const { id } of publicView(state).players) privateView(state, id);
      return { state, avatars: avatarsOf(saved.avatars, state.players.length), clockLeft: clockOf(state) };
    }
  } catch {
    // Falls through to the removal.
  }
  storeGame(null);
  return null;
}
