import { useCallback, useEffect, useRef, useState } from 'react';
import type { Presence, RoomClient } from './client';
import { GRACE_MS } from './protocol';
import type { RoomView, SeatState } from './protocol';

const GIVE_UP_MS = 12_000;
const TICK_CHECK_MS = 250;
const TICK_RETRY_MS = 2000;
/** The host reports the end of a step first, the others only when nothing happened. */
const TICK_SPREAD_MS = 2000;

export interface RoomSnapshot {
  room: RoomView;
  seat: SeatState;
}

export interface RoomState {
  status: 'loading' | 'ready' | 'failed' | 'gone' | 'kicked';
  /** Room and own seat of the same step. Null until both arrived. */
  snapshot: RoomSnapshot | null;
  /** Null until it is known. */
  presence: Presence | null;
  connected: boolean;
  /** Server clock. */
  now(): number;
  retry(): void;
}

export function useRoom(client: RoomClient, code: string): RoomState {
  const [status, setStatus] = useState<RoomState['status']>('loading');
  const [snapshot, setSnapshot] = useState<RoomSnapshot | null>(null);
  const [presence, setPresence] = useState<Presence | null>(null);
  const [connected, setConnected] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const offset = useRef(0);
  const now = useCallback(() => Date.now() + offset.current, []);

  useEffect(() => {
    let seat: SeatState | null = null;
    let room: RoomView | null = null;
    let over = false;
    const finish = (result: 'gone' | 'kicked') => {
      over = true;
      setStatus(result);
    };
    const update = () => {
      // The two nodes arrive one after the other: never mix two steps.
      if (over || !seat || !room || seat.step !== room.step) return;
      clearTimeout(giveUp);
      setSnapshot({ room, seat });
      setStatus('ready');
    };
    const fail = () => setStatus((old) => (old === 'loading' ? 'failed' : old));
    const giveUp = setTimeout(fail, GIVE_UP_MS);

    setStatus('loading');
    const stop = client.watch(code, {
      onSeat(next) {
        if (next === null) finish('gone');
        else if (next.kicked) finish('kicked');
        else {
          seat = next;
          update();
        }
      },
      onRoom(next) {
        room = next;
        update();
      },
      onPresence: setPresence,
      onConnected: setConnected,
      onClockOffset(value) {
        offset.current = value;
      },
      onError: fail,
    });
    return () => {
      clearTimeout(giveUp);
      stop();
    };
  }, [client, code, attempt]);

  useTick(client, status === 'ready' ? snapshot : null, now);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { status, snapshot, presence, connected, now, retry };
}

/** Tells the server that the time is up. The server checks its own clock and the step. */
function useTick(client: RoomClient, snapshot: RoomSnapshot | null, now: () => number): void {
  const room = snapshot?.room;
  const code = room?.code;
  const step = room?.step ?? 0;
  const deadline = room?.deadline ?? null;
  const isHost = room !== undefined && room.hostPid === snapshot?.seat.pid;

  useEffect(() => {
    if (code === undefined || deadline === null) return;
    let due = deadline + GRACE_MS + 50 + (isHost ? 0 : 300 + Math.random() * TICK_SPREAD_MS);
    // Polls the clock, because a long timer is late after the phone slept.
    const timer = setInterval(() => {
      if (now() < due) return;
      due = now() + TICK_RETRY_MS;
      void client.send({ op: 'tick', code, step });
    }, TICK_CHECK_MS);
    return () => clearInterval(timer);
  }, [client, code, step, deadline, isHost, now]);
}

/** Server time that refreshes the component several times per second. */
export function useNow(now: () => number): number {
  const [value, setValue] = useState(now);
  useEffect(() => {
    const timer = setInterval(() => setValue(now()), 250);
    return () => clearInterval(timer);
  }, [now]);
  return value;
}
