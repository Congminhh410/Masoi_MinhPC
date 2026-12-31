import { useRef, useState } from 'react';
import { applyAction, createGame, privateView, publicView } from '../engine';
import type { Action, ActionError, GameConfig, GameState, PlayerId, PrivateView, PublicView, Rng, SetupError } from '../engine';
import { drawOrders } from '../online/nameOrder';
import { loadGame, storeGame } from './savedGame';

/** A game that was reopened after a reload. */
export interface Restored {
  config: GameConfig;
  /** Milliseconds left of the discussion, null for the full time. */
  clockLeft: number | null;
}

export interface GameApi {
  view: PublicView | null;
  /** By seat. */
  avatars: number[];
  /** The order of the names for each seat, for the private screens. */
  orders: PlayerId[][];
  /** The player who must hold the device now, null on public screens. */
  seat: PlayerId | null;
  /** Set after a reload until the next action. */
  restored: Restored | null;
  privateFor(id: PlayerId): PrivateView;
  start(config: GameConfig, avatars: number[]): SetupError[];
  dispatch(action: Action): ActionError | null;
  quit(): void;
}

/**
 * Holds the only copy of the full state. The engine runs in event handlers and not in a
 * React reducer, because StrictMode runs reducers twice and would draw random numbers twice.
 */
export function useGame(rng: Rng): GameApi {
  const [saved] = useState(loadGame);
  const latest = useRef<GameState | null>(saved?.state ?? null);
  const [state, setState] = useState(latest.current);
  const [avatars, setAvatars] = useState(saved?.avatars ?? []);
  const [orders, setOrders] = useState(saved?.orders ?? []);
  const [restored, setRestored] = useState<Restored | null>(
    saved && { config: saved.state.config, clockLeft: saved.clockLeft },
  );

  function save(next: GameState | null, faces = avatars, nameOrders = orders) {
    latest.current = next;
    setState(next);
    setRestored(null);
    setAvatars(faces);
    setOrders(nameOrders);
    storeGame(next === null || next.phase === 'end' ? null : { state: next, avatars: faces, orders: nameOrders });
  }

  const view = state && publicView(state);
  return {
    view,
    avatars,
    orders,
    seat: view?.waitingFor[0] ?? null,
    restored,
    privateFor: (id) => (state ? privateView(state, id) : { kind: 'none' }),
    start(config, faces) {
      const game = createGame(config, rng);
      if (!game.ok) return game.errors;
      // Also forgets the clock of the game before.
      storeGame(null);
      save(game.state, faces, drawOrders(config.names.length, rng));
      return [];
    },
    dispatch(action) {
      if (!latest.current) return 'wrongPhase';
      const result = applyAction(latest.current, action, rng);
      if (!result.ok) return result.error;
      save(result.state);
      return null;
    },
    quit: () => save(null),
  };
}
