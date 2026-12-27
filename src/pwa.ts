import { useCallback, useEffect, useState } from 'react';

export type OfflineStatus = 'saving' | 'ready' | 'error';

/**
 * Registers the generated service worker. A new version waits until the app is closed and
 * opened again: the page is never reloaded here, because that would lose the running game.
 */
async function register(report: (status: OfflineStatus) => void): Promise<void> {
  report('saving');
  try {
    const registration = await navigator.serviceWorker.register('/sw.js');
    if (registration.active) {
      report('ready');
      return;
    }
    const worker = registration.installing ?? registration.waiting;
    worker?.addEventListener('statechange', () => {
      if (worker.state === 'activated') report('ready');
      else if (worker.state === 'redundant') report('error');
    });
  } catch {
    // Also covers a missing navigator.serviceWorker (plain http, old browser) and the dev server.
    report('error');
  }
}

export function useOfflineStatus(): { status: OfflineStatus; retry(): void } {
  const [status, setStatus] = useState<OfflineStatus>('saving');
  const retry = useCallback(() => void register(setStatus), []);
  useEffect(retry, [retry]);
  return { status, retry };
}
