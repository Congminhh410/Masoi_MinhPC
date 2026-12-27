import type { Rng } from '../src/engine';
import type { Presence } from '../src/online/client';
import type { ApiReply, RoomView, SeatView } from '../src/online/protocol';
import { handleRequest } from './handler';
import { MemoryStore } from './memoryStore';

const HOST_SEAT = 0;
const MAX_DEALS = 500;

/** What one player may read, like the nodes of the real database. */
export interface DevUpdate {
  seat: SeatView | null;
  /** Null for somebody who is not a member. */
  room: RoomView | null;
  presence: Presence;
}

/** Online rooms without Firebase, for a playtest on one computer. The login is the word of the client. */
export function createDevRoom(rng: Rng = Math.random) {
  const store = new MemoryStore();
  const send = (uid: string, body: unknown) => handleRequest({ store, now: Date.now, rng }, uid, body);
  /** Open pages by player: a reload may open the new one before the old one is closed. */
  const pages = new Map<string, number>();

  /** Deals again until the host has the wanted role, or the limit is reached. */
  async function dealUntil(role: unknown, uid: string, body: { code: string }): Promise<void> {
    const code = body.code.trim().toUpperCase();
    for (let deals = 1; deals < MAX_DEALS; deals++) {
      const { room } = await store.load(code);
      if (!room?.game || room.game.players[HOST_SEAT]!.role === role) return;
      await send(uid, { op: 'restart', code, step: room.step });
      await send(uid, body);
    }
  }

  return {
    /** `role`: what the host wants to play. Used when a game starts. */
    async post(uid: string, body: unknown, role?: unknown): Promise<ApiReply> {
      const reply = await send(uid, body);
      if (reply.ok && role && (body as { op: string }).op === 'start') await dealUntil(role, uid, body as { code: string });
      return reply;
    },

    /** Reports the player as online until the returned function is called. */
    watch(uid: string, code: string, push: (update: DevUpdate) => void): () => void {
      let pid: string | null = null;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const pageKey = () => `${code}/${pid}`;

      function update() {
        timer = undefined;
        const node = store.node(code);
        const seat = node?.secrets[uid];
        const member = node?.members[uid];
        if (member !== undefined && pid === null) {
          pid = member;
          pages.set(pageKey(), (pages.get(pageKey()) ?? 0) + 1);
          store.setPresence(code, pid, true);
        }
        push({
          seat: seat === undefined ? null : (JSON.parse(seat) as SeatView),
          room: node && member !== undefined ? (JSON.parse(node.public) as RoomView) : null,
          presence: { ...store.presence.get(code) },
        });
      }
      /** Several changes at once are one update. */
      function schedule() {
        timer ??= setTimeout(update, 0);
      }

      const unwatch = store.watch(schedule);
      schedule();
      return () => {
        unwatch();
        clearTimeout(timer);
        if (pid === null) return;
        const left = pages.get(pageKey())! - 1;
        pages.set(pageKey(), left);
        if (left === 0) store.setPresence(code, pid, Date.now());
      };
    },
  };
}
