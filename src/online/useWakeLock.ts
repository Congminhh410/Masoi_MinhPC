import { useEffect } from 'react';

/** Keeps the screen on while `active`. Does nothing on devices that cannot, or on plain http. */
export function useWakeLock(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    let stopped = false;
    let lock: WakeLockSentinel | null = null;

    async function request() {
      if (document.visibilityState !== 'visible') return;
      try {
        const granted = await navigator.wakeLock.request('screen');
        if (stopped) await granted.release();
        else lock = granted;
      } catch {
        // Missing or refused, e.g. battery saver.
      }
    }

    // The system releases the lock whenever the page is hidden.
    const onVisibility = () => void request();
    void request();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stopped = true;
      document.removeEventListener('visibilitychange', onVisibility);
      lock?.release().catch(() => undefined);
    };
  }, [active]);
}
