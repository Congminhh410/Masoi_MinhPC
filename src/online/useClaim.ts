import { useEffect, useState } from 'react';
import type { RoomClient } from './client';

export interface Claim {
  /** `gone`: the claim was dropped, or nothing can be read. */
  status: 'waiting' | 'rejected' | 'approved' | 'gone';
  /** Whose seat it is. Null until the server has told it. */
  seat: { name: string; avatarId: number } | null;
}

/** What became of the own request for a seat. */
export function useClaim(client: RoomClient, code: string): Claim {
  const [claim, setClaim] = useState<Claim>({ status: 'waiting', seat: null });
  useEffect(() => {
    const ignore = () => undefined;
    const finish = (status: Claim['status']) => setClaim(({ seat }) => ({ status, seat }));
    return client.watch(code, {
      onSeat(next) {
        if (next === null || next.kicked) finish('gone');
        else if (next.claim) setClaim({ status: next.claim, seat: { name: next.name, avatarId: next.avatarId } });
        else finish('approved');
      },
      onRoom: ignore,
      onPresence: ignore,
      onConnected: ignore,
      onClockOffset: ignore,
      onError: () => finish('gone'),
    });
  }, [client, code]);
  return claim;
}
