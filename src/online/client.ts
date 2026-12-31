import type { OnlineConfig } from './config';
import type { ApiReply, RoomRequest, RoomView, SeatView } from './protocol';
import { upgradeRoomView, upgradeSeat } from './upgrade';

/** true: online. Otherwise the server time of the disconnect. Missing: never seen. */
export type Presence = Record<string, true | number>;

export interface RoomListener {
  /** null: the room does not exist, or this player is not in it. Nothing else follows a claim until the host agrees. */
  onSeat(seat: SeatView | null): void;
  onRoom(room: RoomView): void;
  onPresence(presence: Presence): void;
  onConnected(connected: boolean): void;
  /** Server clock minus device clock, in milliseconds. */
  onClockOffset(offset: number): void;
  /** Reading was refused. */
  onError(): void;
}

export interface RoomClient {
  /** Never rejects: a network problem is the error `network`. */
  send(request: RoomRequest): Promise<ClientReply>;
  /** Also reports this player as online while it runs. Returns the stop function. */
  watch(code: string, listener: RoomListener): () => void;
}

export type ClientReply = ApiReply | { ok: false; error: 'network'; setupErrors?: undefined };

const REQUEST_TIMEOUT_MS = 15_000;

async function connect(config: OnlineConfig): Promise<RoomClient> {
  // Loaded on demand: playing on one device must not need Firebase.
  const [{ initializeApp }, { getAuth, signInAnonymously }, database] = await Promise.all([
    import('firebase/app'),
    import('firebase/auth'),
    import('firebase/database'),
  ]);
  const { getDatabase, onDisconnect, onValue, ref, serverTimestamp, set } = database;
  const app = initializeApp(config);
  const auth = getAuth(app);
  await auth.authStateReady();
  const user = auth.currentUser ?? (await signInAnonymously(auth)).user;
  const db = getDatabase(app);

  return {
    async send(request) {
      try {
        const response = await fetch('/api/room', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await user.getIdToken()}` },
          body: JSON.stringify(request),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        return (await response.json()) as ApiReply;
      } catch {
        return { ok: false, error: 'network' };
      }
    },

    watch(code, listener) {
      let stopped = false;
      let connected = false;
      let pid: string | null = null;
      const stops: (() => void)[] = [];
      const listen = (path: string, onChange: (value: unknown) => void, onRefused?: () => void) => {
        stops.push(onValue(ref(db, path), (snapshot) => onChange(snapshot.val()), onRefused));
      };
      const presenceOf = (id: string) => ref(db, `presence/${code}/${id}`);
      const ignore = () => undefined;

      function reportOnline() {
        if (stopped || !connected || pid === null) return;
        const node = presenceOf(pid);
        // The disconnect handler first: the other order could leave a player online for ever.
        onDisconnect(node)
          .set(serverTimestamp())
          .then(() => (stopped ? undefined : set(node, true)))
          .catch(ignore);
      }

      listen('.info/connected', (value) => {
        connected = value === true;
        listener.onConnected(connected);
        reportOnline();
      });
      listen('.info/serverTimeOffset', (value) => listener.onClockOffset(Number(value) || 0));
      listen(
        `rooms/${code}/secrets/${user.uid}`,
        (value) => {
          const seat = typeof value === 'string' ? upgradeSeat(JSON.parse(value) as SeatView) : null;
          listener.onSeat(seat);
          // Only members may read the rest, so it is opened after the own seat is known.
          if (!seat || seat.kicked || seat.claim || pid !== null) return;
          const own = seat.pid;
          pid = own;
          listen(
            `rooms/${code}/public`,
            (room) => {
              if (typeof room === 'string') listener.onRoom(upgradeRoomView(JSON.parse(room) as RoomView));
            },
            () => listener.onError(),
          );
          listen(
            `presence/${code}`,
            (presence) => {
              const all = (presence ?? {}) as Presence;
              listener.onPresence(all);
              // An old connection that times out late reports this player as gone.
              if (all[own] !== true) reportOnline();
            },
            ignore,
          );
          reportOnline();
        },
        () => listener.onError(),
      );

      return () => {
        stopped = true;
        for (const stop of stops) stop();
        if (pid === null) return;
        const node = presenceOf(pid);
        onDisconnect(node).cancel().catch(ignore);
        set(node, serverTimestamp()).catch(ignore);
      };
    },
  };
}

let shared: Promise<RoomClient> | null = null;

/** One connection per page: signing in twice at the same time would create two players. */
export function firebaseClient(config: OnlineConfig): Promise<RoomClient> {
  shared ??= connect(config).catch((error: unknown) => {
    shared = null;
    throw error;
  });
  return shared;
}
