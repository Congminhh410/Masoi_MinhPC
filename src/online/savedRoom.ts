const KEY = 'ma-soi.room';

/** The room this device plays in, so that a reload returns to the seat. */
export function savedRoom(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function saveRoom(code: string | null): void {
  try {
    if (code === null) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, code);
  } catch {
    // Storage may be blocked. Only the return after a reload is lost.
  }
}
