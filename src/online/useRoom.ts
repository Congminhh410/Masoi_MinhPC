import { useCallback, useEffect, useRef, useState } from 'react';
import type { Presence, RoomClient } from './client';
import { GRACE_MS, NIGHT_MIN_MAX_MS } from './protocol';
import type { RoomView, SeatState } from './protocol';

const GIVE_UP_MS = 12_000;
const TICK_CHECK_MS = 250;
const TICK_RETRY_MS = 2000;
/** While a night waits for everybody, most phones cannot know whether somebody is missing: they ask less and less often. */
const WAIT_RETRY_MAX_MS = 30_000;
/** The host reports the end of a step first, the others only when nothing happened. */
const TICK_SPREAD_MS = 2000;

export interface RoomSnapshot {
  room: RoomView;
  seat: SeatState;
}

export interface RoomState {
  /** `moved`: another device has the seat now. */
  status: 'loading' | 'ready' | 'failed' | 'gone' | 'kicked' | 'moved';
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
    const finish = (result: 'gone' | 'kicked' | 'moved') => {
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
        // Somebody who only asks for a seat has none.
        if (next === null || next.claim) finish('gone');
        else if (next.kicked) finish(next.moved ? 'moved' : 'kicked');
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

/** This night step has no clock: it ends when every living player has confirmed. */
export function isWaitingNight({ game, settings }: RoomView): boolean {
  return game?.phase === 'night' && settings.nightWaitsForAll;
}

/**
 * Tells the server that the time is up, or that a night without a clock may be over. The server checks its own
 * clock, the confirmations and the step.
 */
function useTick(client: RoomClient, snapshot: RoomSnapshot | null, now: () => number): void {
  const room = snapshot?.room;
  const code = room?.code;
  const step = room?.step ?? 0;
  const deadline = room?.deadline ?? null;
  const isHost = room !== undefined && room.hostPid === snapshot?.seat.pid;

  const waits = room !== undefined && isWaitingNight(room) && room.pausedAt === null;
  const minimumOver = (room?.stepStartedAt ?? 0) + NIGHT_MIN_MAX_MS;
  // Only the host learns when everybody has confirmed; before that there is nothing to report.
  const from = snapshot?.seat.control?.from ?? null;

  useEffect(() => {
    let begin = deadline === null ? null : deadline + GRACE_MS;
    if (waits) begin = isHost ? from : minimumOver;
    if (code === undefined || begin === null) return;
    let due = begin + 50 + (isHost ? 0 : 300 + Math.random() * TICK_SPREAD_MS);
    let retry = TICK_RETRY_MS;
    // Polls the clock, because a long timer is late after the phone slept.
    const timer = setInterval(() => {
      if (now() < due) return;
      due = now() + retry;
      if (waits) retry = Math.min(2 * retry, WAIT_RETRY_MAX_MS);
      void client.send({ op: 'tick', code, step });
    }, TICK_CHECK_MS);
    return () => clearInterval(timer);
  }, [client, code, step, deadline, isHost, waits, minimumOver, from, now]);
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
