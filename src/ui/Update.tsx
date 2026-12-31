import { createContext, useContext, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useUpdate } from '../pwa';
import type { Update } from '../pwa';
import { APP_VERSION, versionText } from '../version';
import { T } from './text';

const text = T.update;
/** Time to read why the page reloads. Leaving the screen in the meantime stops it. */
const VEIL_MS = 1500;
const NOTE_MS = 6000;

const NO_UPDATE: Update & { note: string | null } = {
  isAvailable: false,
  canApply: false,
  isUpdated: false,
  apply: () => undefined,
  check: async () => undefined,
  note: null,
};
const UpdateContext = createContext(NO_UPDATE);

export function UpdateProvider({ children }: { children: ReactNode }) {
  const update = useUpdate();
  const { isAvailable, isUpdated } = update;
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    if (!isAvailable && !isUpdated) return;
    setNote(isAvailable ? text.waiting : text.done);
    const timer = setTimeout(() => setNote(null), NOTE_MS);
    return () => clearTimeout(timer);
  }, [isAvailable, isUpdated]);
  return <UpdateContext value={{ ...update, note }}>{children}</UpdateContext>;
}

export const useHasUpdate = (): boolean => useContext(UpdateContext).isAvailable;

/** Asks for a new version whenever `reason` changes. Null: not now. */
export function useUpdateCheck(reason: string | null): void {
  const { check } = useContext(UpdateContext);
  useEffect(() => {
    if (reason !== null) void check();
  }, [check, reason]);
}

/** Only for a screen where a reload loses nothing: the home screens and the lobby. */
export function AutoUpdate() {
  const { canApply, apply } = useContext(UpdateContext);
  useEffect(() => {
    if (!canApply) return;
    const timer = setTimeout(apply, VEIL_MS);
    return () => clearTimeout(timer);
  }, [canApply, apply]);
  if (!canApply) return null;
  return createPortal(
    <div className="veil" role="status">
      <div className="spin" aria-hidden="true" />
      <h2>{text.applying}</h2>
      <p className="muted">{text.applyingHint}</p>
    </div>,
    document.body,
  );
}

/** A short message over the screen, the same on every seat. The menu keeps telling it. */
export function UpdateNote() {
  const { note } = useContext(UpdateContext);
  return note && (
    <div className="floatnote" role="status">
      {note}
    </div>
  );
}

export function VersionLine() {
  return (
    <>
      {useHasUpdate() && <div className="card notice warn">{text.waiting}</div>}
      <p className="ver">{text.version(versionText(APP_VERSION))}</p>
    </>
  );
}
