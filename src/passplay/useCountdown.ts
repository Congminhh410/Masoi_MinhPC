import { useEffect, useRef, useState } from 'react';

const TICK_MS = 200;

export interface Countdown {
  /** Milliseconds left, never negative. */
  left: number;
  paused: boolean;
  togglePause(): void;
}

/** Counts down from mount against a clock deadline, so it is correct after the phone slept. */
export function useCountdown(seconds: number, onEnd?: () => void): Countdown {
  const [deadline, setDeadline] = useState(() => Date.now() + seconds * 1000);
  const [now, setNow] = useState(() => Date.now());
  const [pausedLeft, setPausedLeft] = useState<number | null>(null);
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

  return {
    left: pausedLeft ?? Math.max(0, deadline - now),
    paused: pausedLeft !== null,
    togglePause() {
      const time = Date.now();
      if (pausedLeft === null) {
        setPausedLeft(Math.max(0, deadline - time));
      } else {
        setDeadline(time + pausedLeft);
        setNow(time);
        setPausedLeft(null);
      }
    },
  };
}
