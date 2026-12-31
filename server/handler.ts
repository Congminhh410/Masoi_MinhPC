import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import type { Rng } from '../src/engine';
import type { ApiReply, RoomError, RoomRequest } from '../src/online/protocol';
import { parseRequest } from './parse';
import { applyRequest, cleanName, createRoom, drawAvatar, lookUp, randomCode, upgradeRoom } from './room';
import { DatabaseError, firebaseStore } from './store';
import type { RoomStore } from './store';

const MAX_TRIES = 12;
/** Who is offline matters for these. */
const PRESENCE_OPS: RoomRequest['op'][] = ['next', 'skip', 'lookup', 'claim', 'answer'];
const BACK_OFF_MS = 40;
const ROOM_LIFETIME_MS = 24 * 60 * 60 * 1000;
const MAX_BODY_LENGTH = 10_000;

export interface Deps {
  store: RoomStore;
  now(): number;
  rng: Rng;
}

/** Everything behind the login. Replies never carry game state: clients read it from the database. */
export async function handleRequest({ store, now, rng }: Deps, uid: string, body: unknown): Promise<ApiReply> {
  const request = parseRequest(body);
  if (!request) return { ok: false, error: 'badRequest' };
  // Taken once: a retry must not turn a request that came in time into a late one.
  const arrival = now();

  for (let attempt = 0; attempt < MAX_TRIES; attempt++) {
    // Many phones answer at the same moment; spread the retries.
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, Math.random() * BACK_OFF_MS * attempt));

    if (request.op === 'create') {
      const name = cleanName(request.name);
      if (name === null) return { ok: false, error: 'badName' };
      const code = randomCode(rng);
      const { room, etag } = await store.load(code);
      const avatarId = request.avatarId ?? drawAvatar(rng);
      if (room || !(await store.save(createRoom(code, uid, name, avatarId, arrival), etag))) continue;
      await store.purge(arrival - ROOM_LIFETIME_MS).catch(() => undefined);
      return { ok: true, code };
    }

    const { room: stored, etag } = await store.load(request.code);
    if (!stored) return { ok: false, error: 'notFound' };
    const room = upgradeRoom(stored);
    const needsPresence = PRESENCE_OPS.includes(request.op) || (request.op === 'pause' && !request.paused);
    const offlineSince = needsPresence ? await store.offlineSince(request.code) : () => null;
    if (request.op === 'lookup') return { ok: true, entry: lookUp(room, uid, offlineSince) };
    const result = applyRequest(room, uid, request, { now: arrival, rng, offlineSince });
    if (!result.ok) return result;
    if (result.room === room) return { ok: true };
    const saved = result.room ? await store.save(result.room, etag) : await store.remove(request.code, etag);
    if (saved) return { ok: true };
  }
  return { ok: false, error: 'busy' };
}

export interface ServerEnv {
  VITE_FIREBASE_DATABASE_URL?: string;
  FIREBASE_SERVICE_ACCOUNT?: string;
}

const STATUS: Partial<Record<string, number>> = {
  badRequest: 400,
  unauthorized: 401,
  notConfigured: 503,
  server: 500,
} satisfies Partial<Record<RoomError, number>>;

function reply(body: ApiReply): Response {
  // Game refusals such as "name taken" are normal answers.
  const status = body.ok ? 200 : (STATUS[body.error] ?? 200);
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

/** Strong random numbers: roles must not be predictable from earlier draws. */
const secureRng: Rng = () => crypto.getRandomValues(new Uint32Array(1))[0]! / 2 ** 32;

/** The login and the database behind the API. */
export interface Backend {
  auth: { verifyIdToken(token: string): Promise<{ uid: string }> };
  store: RoomStore;
}

function connect({ VITE_FIREBASE_DATABASE_URL: databaseUrl, FIREBASE_SERVICE_ACCOUNT: account }: ServerEnv): Backend | null {
  if (!databaseUrl || !account) return null;
  let credential: ReturnType<typeof cert>;
  try {
    credential = cert(JSON.parse(account) as object);
  } catch {
    // The error text may quote the key, so it is not logged.
    console.error('FIREBASE_SERVICE_ACCOUNT is not a valid service-account JSON');
    return null;
  }
  const app = getApps()[0] ?? initializeApp({ credential });

  let cached = { token: '', until: 0 };
  async function accessToken(): Promise<string> {
    if (Date.now() >= cached.until) {
      const { access_token, expires_in } = await credential.getAccessToken();
      cached = { token: access_token, until: Date.now() + (expires_in - 300) * 1000 };
    }
    return cached.token;
  }
  return { auth: getAuth(app), store: firebaseStore(databaseUrl, accessToken) };
}

/** `firebase`: only tests pass their own. Null: not configured. */
export function createHandler(env: ServerEnv, firebase: Backend | null = connect(env)): (request: Request) => Promise<Response> {
  return async (request) => {
    if (!firebase) return reply({ ok: false, error: 'notConfigured' });

    const token = /^Bearer (.+)$/.exec(request.headers.get('Authorization') ?? '')?.[1];
    if (!token) return reply({ ok: false, error: 'unauthorized' });
    let uid: string;
    try {
      ({ uid } = await firebase.auth.verifyIdToken(token));
    } catch {
      return reply({ ok: false, error: 'unauthorized' });
    }

    let body: unknown;
    try {
      const text = await request.text();
      body = text.length > MAX_BODY_LENGTH ? null : JSON.parse(text);
    } catch {
      body = null;
    }

    try {
      return reply(await handleRequest({ store: firebase.store, now: Date.now, rng: secureRng }, uid, body));
    } catch (error) {
      // Other messages could quote stored data, and that contains roles.
      const reason = error instanceof DatabaseError ? error.message : error instanceof Error ? error.name : 'unknown';
      console.error('Room request failed:', reason);
      return reply({ ok: false, error: 'server' });
    }
  };
}
