import { useEffect, useRef, useState } from 'react';

const TICK_MS = 200;

export interface Countdown {
  /** Milliseconds left, never negative. */
  left: number;
  paused: boolean;
  /** Has no effect when already paused. */
  pause(): void;
  togglePause(): void;
  /** More time, running or paused. */
  add(seconds: number): void;
}

/**
 * Counts down from mount against a clock deadline, so it is correct after the phone slept.
 * `pausedAt`: starts paused with this many milliseconds left.
 */
export function useCountdown(seconds: number, onEnd?: () => void, pausedAt: number | null = null): Countdown {
  const [deadline, setDeadline] = useState(() => Date.now() + seconds * 1000);
  const [now, setNow] = useState(() => Date.now());
  const [pausedLeft, setPausedLeft] = useState(pausedAt);
  const fired = useRef(false);
  const latestOnEnd = useRef(onEnd);
  useEffect(() => {
    latestOnEnd.current = onEnd;
  });

  useEffect(() => {
    if (pausedLeft !== null) return;
    const tick = () => {
      const time = Date.now();
      setNow(time);
      if (time < deadline || fired.current) return;
      fired.current = true;
      latestOnEnd.current?.();
    };
    const timer = setInterval(tick, TICK_MS);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [deadline, pausedLeft]);

  function pause() {
    if (pausedLeft === null) setPausedLeft(Math.max(0, deadline - Date.now()));
  }

  return {
    left: pausedLeft ?? Math.max(0, deadline - now),
    paused: pausedLeft !== null,
    pause,
    togglePause() {
      if (pausedLeft === null) {
        pause();
        return;
      }
      const time = Date.now();
      fired.current = false;
      setDeadline(time + pausedLeft);
      setNow(time);
      setPausedLeft(null);
    },
    add(seconds) {
      const time = Date.now();
      fired.current = false;
      if (pausedLeft === null) {
        setDeadline(Math.max(deadline, time) + seconds * 1000);
        setNow(time);
      } else {
        setPausedLeft(pausedLeft + seconds * 1000);
      }
    },
  };
}
