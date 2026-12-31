import { useCallback, useEffect, useState } from 'react';
import { VERSION_FORMAT } from './online/protocol';
import { APP_VERSION } from './version';

export type OfflineStatus = 'saving' | 'ready' | 'error';

/**
 * Registers the generated service worker. A new version waits: only `AutoUpdate` on the home screen and in
 * the lobby starts it, because a reload elsewhere would disturb a running game.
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

const CHECK_MS = 2 * 60_000;
/** The page reloads by then at the latest, with or without a new service worker. */
const APPLY_LIMIT_MS = 10_000;
/** A reload that brought no new version is not tried again before. */
const RETRY_MS = 5 * 60_000;
const TRIED_KEY = 'ma-soi.update';

/** Replaced in tests. */
export const page = { reload: () => location.reload() };

function lastTry(): { version: string; at: number } | null {
  try {
    return JSON.parse(sessionStorage.getItem(TRIED_KEY) ?? 'null') as { version: string; at: number } | null;
  } catch {
    return null;
  }
}

/** null forgets it. False: nothing can be stored, so a reload could repeat for ever. */
function saveTry(tried: { version: string; at: number } | null): boolean {
  try {
    if (tried) sessionStorage.setItem(TRIED_KEY, JSON.stringify(tried));
    else sessionStorage.removeItem(TRIED_KEY);
    return true;
  } catch {
    return false;
  }
}

/** The deployed version when it is another one than this. */
async function findUpdate(): Promise<string | null> {
  try {
    const response = await fetch('/version.json', { cache: 'no-store' });
    const { version } = (await response.json()) as { version?: unknown };
    return typeof version === 'string' && VERSION_FORMAT.test(version) && version !== APP_VERSION ? version : null;
  } catch {
    // Offline, or a page instead of the file. The next check may work.
    return null;
  }
}

/** Starts the waiting service worker, so that the reload brings the new files. */
async function applyUpdate(version: string): Promise<void> {
  saveTry({ version, at: Date.now() });
  let isDone = false;
  const reload = () => {
    if (isDone) return;
    isDone = true;
    page.reload();
  };
  setTimeout(reload, APPLY_LIMIT_MS);
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    if (!registration) return reload();
    navigator.serviceWorker.addEventListener('controllerchange', reload);
    await registration.update();
    const worker = registration.waiting ?? registration.installing;
    // Another tab may have started it already.
    if (!worker) return reload();
    const start = () => {
      if (worker.state === 'installed') worker.postMessage({ type: 'SKIP_WAITING' });
      else if (worker.state === 'activated' || worker.state === 'redundant') reload();
    };
    worker.addEventListener('statechange', start);
    start();
  } catch {
    // No service worker here, e.g. in the browser of some apps.
    reload();
  }
}

export interface Update {
  /** Another version is deployed. */
  isAvailable: boolean;
  /** It may be started now. False for a while after a reload that did not bring it. */
  canApply: boolean;
  /** This page is the result of an update. */
  isUpdated: boolean;
  apply(): void;
  /** Asks now. */
  check(): Promise<void>;
}

/** Asks for a new version at the start, whenever the app comes back, and every two minutes. */
export function useUpdate(): Update {
  const [found, setFound] = useState<{ version: string; canApply: boolean } | null>(null);
  const [isUpdated] = useState(() => lastTry()?.version === APP_VERSION);
  useEffect(() => {
    if (isUpdated) saveTry(null);
  }, [isUpdated]);
  const check = useCallback(async () => {
    if (APP_VERSION === 'dev') return;
    const version = await findUpdate();
    if (version === null) return;
    const tried = lastTry();
    // Writing the last try again only tests the storage.
    const canApply = saveTry(tried) && (tried?.version !== version || Date.now() - tried.at >= RETRY_MS);
    setFound((old) => (old?.version === version && old.canApply === canApply ? old : { version, canApply }));
  }, []);
  useEffect(() => {
    const onVisible = () => {
      if (!document.hidden) void check();
    };
    void check();
    const timer = setInterval(() => void check(), CHECK_MS);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [check]);
  const apply = useCallback(() => {
    if (found) void applyUpdate(found.version);
  }, [found]);
  return { isAvailable: found !== null, canApply: found?.canApply ?? false, isUpdated, apply, check };
}
