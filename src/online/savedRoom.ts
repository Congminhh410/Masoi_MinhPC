const KEY = 'ma-soi.room';

/** In the local playtest every tab is another player, so every tab remembers its own room. */
const storage = () => (import.meta.env.DEV && import.meta.env.MODE === 'devroom' ? sessionStorage : localStorage);

/** The room this device plays in, so that a reload returns to the seat. */
export function savedRoom(): string | null {
  try {
    return storage().getItem(KEY);
  } catch {
    return null;
  }
}

export function saveRoom(code: string | null): void {
  try {
    if (code === null) storage().removeItem(KEY);
    else storage().setItem(KEY, code);
  } catch {
    // Storage may be blocked. Only the return after a reload is lost.
  }
}
