import type { Room } from './room';
import { toNode } from './views';
import type { RoomNode } from './views';

/** Rooms with optimistic locking: a write only succeeds when nobody wrote since the load. */
export interface RoomStore {
  /** The etag of a missing room can be used to create it. */
  load(code: string): Promise<{ room: Room | null; etag: string }>;
  /** false: somebody else was faster, load again. */
  save(room: Room, etag: string): Promise<boolean>;
  remove(code: string, etag: string): Promise<boolean>;
  /** Per player: null when online, 0 when never seen, else the server time of the disconnect. */
  offlineSince(code: string): Promise<(pid: string) => number | null>;
  /** Deletes rooms created before this time. */
  purge(before: number): Promise<void>;
}

/** Its message is safe to log: it never quotes stored data. */
export class DatabaseError extends Error {}

const TIMEOUT_MS = 8000;
const PURGE_LIMIT = 10;

/** REST instead of the admin SDK: a websocket goes stale while a serverless function is frozen. */
export function firebaseStore(databaseUrl: string, accessToken: () => Promise<string>): RoomStore {
  const base = databaseUrl.replace(/\/+$/, '');

  async function call(path: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
    const response = await fetch(`${base}/${path}`, {
      ...init,
      headers: { ...init.headers, Authorization: `Bearer ${await accessToken()}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok && response.status !== 412) throw new DatabaseError(`Database answered ${response.status}`);
    return response;
  }

  async function write(code: string, etag: string, method: 'PUT' | 'DELETE', body?: string): Promise<boolean> {
    const response = await call(`rooms/${code}.json`, { method, headers: { 'if-match': etag }, body });
    return response.status !== 412;
  }

  const forget = (code: string) => call(`presence/${code}.json`, { method: 'DELETE' });

  return {
    async load(code) {
      const response = await call(`rooms/${code}.json`, { headers: { 'X-Firebase-ETag': 'true' } });
      const node = (await response.json()) as RoomNode | null;
      const etag = response.headers.get('ETag');
      if (!etag) throw new DatabaseError('Database sent no ETag');
      return { room: node && (JSON.parse(node.server) as Room), etag };
    },
    save: (room, etag) => write(room.code, etag, 'PUT', JSON.stringify(toNode(room))),
    async remove(code, etag) {
      const removed = await write(code, etag, 'DELETE');
      if (removed) await forget(code);
      return removed;
    },
    async offlineSince(code) {
      const presence = (await (await call(`presence/${code}.json`)).json()) as Record<string, true | number> | null;
      return (pid) => {
        const value = presence?.[pid] ?? 0;
        return value === true ? null : value;
      };
    },
    async purge(before) {
      const query = `orderBy="createdAt"&endAt=${before}&limitToFirst=${PURGE_LIMIT}`;
      const old = (await (await call(`rooms.json?${encodeURI(query)}`)).json()) as Record<string, unknown> | null;
      for (const code of Object.keys(old ?? {})) {
        await call(`rooms/${code}.json`, { method: 'DELETE' });
        await forget(code);
      }
    },
  };
}
