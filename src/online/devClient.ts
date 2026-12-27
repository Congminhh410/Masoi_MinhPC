import type { DevUpdate } from '../../server/devRoom';
import type { ClientReply, RoomClient } from './client';

const PATH = '/api/dev-room';
const UID_KEY = 'ma-soi.dev-uid';

/** One player per tab. Survives a reload. */
function tabUid(): string {
  const uid = sessionStorage.getItem(UID_KEY) ?? `tab-${Math.random().toString(36).slice(2)}`;
  sessionStorage.setItem(UID_KEY, uid);
  return uid;
}

/** Talks to the rooms inside the dev server (`npm run dev:room`). Never part of a build. */
export async function devClient(): Promise<RoomClient> {
  const uid = tabUid();
  return {
    async send(request) {
      // `/?role=seer`: the host gets this role.
      const role = request.op === 'start' ? new URLSearchParams(location.search).get('role') : null;
      try {
        const response = await fetch(PATH, { method: 'POST', body: JSON.stringify({ uid, request, role }) });
        return (await response.json()) as ClientReply;
      } catch {
        return { ok: false, error: 'network' };
      }
    },

    watch(code, listener) {
      const events = new EventSource(`${PATH}?${new URLSearchParams({ uid, code })}`);
      events.onopen = () => listener.onConnected(true);
      // The browser connects again by itself.
      events.onerror = () => listener.onConnected(false);
      events.onmessage = ({ data }) => {
        const { seat, room, presence } = JSON.parse(data as string) as DevUpdate;
        listener.onSeat(seat);
        if (room) listener.onRoom(room);
        listener.onPresence(presence);
      };
      return () => events.close();
    },
  };
}
