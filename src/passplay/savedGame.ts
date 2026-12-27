import { privateView, publicView } from '../engine';
import type { GameState } from '../engine';

const GAME_KEY = 'ma-soi.game';
const CLOCK_KEY = 'ma-soi.clock';
/** Raise it when `GameState` changes: an older save is dropped then. */
const VERSION = 1;

export interface SavedGame {
  state: GameState;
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
export function storeGame(state: GameState | null): void {
  if (state !== null) {
    write(GAME_KEY, { version: VERSION, state });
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

/** The game this device was playing. A record that cannot be played on is removed. */
export function loadGame(): SavedGame | null {
  const saved = read(GAME_KEY) as { version?: unknown; state?: GameState } | null;
  try {
    if (saved?.version === VERSION && saved.state && saved.state.phase !== 'end') {
      const { state } = saved;
      // Throws when something that the screens need is missing.
      for (const { id } of publicView(state).players) privateView(state, id);
      return { state, clockLeft: clockOf(state) };
    }
  } catch {
    // Falls through to the removal.
  }
  storeGame(null);
  return null;
}
