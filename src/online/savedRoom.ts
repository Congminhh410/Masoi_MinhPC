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

const PICK_KEY = 'ma-soi.pick';

/** One seat in one step of a room. */
export interface PickPlace {
  /** Empty in a practice game, where nothing is stored. */
  code: string;
  pid: string;
  step: number;
}

/** What a player without an action has confirmed: it means nothing, so only this device knows it. */
export interface IdlePick {
  color: 'green' | 'red';
  picks: number[];
}

/** Null for another place. */
export function savedIdlePick({ code, pid, step }: PickPlace): IdlePick | null {
  if (code === '') return null;
  try {
    const saved = JSON.parse(storage().getItem(PICK_KEY)!) as Partial<PickPlace & IdlePick> | null;
    if (saved?.code !== code || saved.pid !== pid || saved.step !== step) return null;
    const { color, picks } = saved;
    if ((color !== 'green' && color !== 'red') || !Array.isArray(picks) || !picks.every(Number.isInteger)) return null;
    return { color, picks };
  } catch {
    return null;
  }
}

export function saveIdlePick({ code, pid, step }: PickPlace, { color, picks }: IdlePick): void {
  if (code === '') return;
  try {
    storage().setItem(PICK_KEY, JSON.stringify({ code, pid, step, color, picks }));
  } catch {
    // Only the label after a reload is lost.
  }
}
