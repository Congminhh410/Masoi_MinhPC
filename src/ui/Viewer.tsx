import { createContext, useContext } from 'react';
import type { PlayerId } from '../engine';
import { T } from './text';

interface Viewer {
  seat: PlayerId;
  /** All players in the order this viewer sees them. */
  order: readonly PlayerId[];
}

/** Whose private screen this is. null on screens for the whole table: seat order, and nobody is "you". */
export const ViewerContext = createContext<Viewer | null>(null);

export function useViewer() {
  const viewer = useContext(ViewerContext);
  return {
    /** The same items in the order of the viewer. */
    sorted<Item>(items: readonly Item[], idOf: (item: Item) => PlayerId): Item[] {
      if (!viewer) return [...items];
      return [...items].sort((a, b) => viewer.order.indexOf(idOf(a)) - viewer.order.indexOf(idOf(b)));
    },
  };
}

/** Goes right after a name. Empty for everybody but the viewer. */
export function YouTag({ seat }: { seat: PlayerId }) {
  if (useContext(ViewerContext)?.seat !== seat) return null;
  return (
    <>
      {' '}
      <span className="you">{T.online.you}</span>
    </>
  );
}
