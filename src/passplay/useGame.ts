import { useRef, useState } from 'react';
import { applyAction, createGame, privateView, publicView } from '../engine';
import type { Action, ActionError, GameConfig, GameState, PlayerId, PrivateView, PublicView, Rng, SetupError } from '../engine';

export interface GameApi {
  view: PublicView | null;
  /** The player who must hold the device now, null on public screens. */
  seat: PlayerId | null;
  privateFor(id: PlayerId): PrivateView;
  start(config: GameConfig): SetupError[];
  dispatch(action: Action): ActionError | null;
  quit(): void;
}

/**
 * Holds the only copy of the full state. The engine runs in event handlers and not in a
 * React reducer, because StrictMode runs reducers twice and would draw random numbers twice.
 */
export function useGame(rng: Rng): GameApi {
  const latest = useRef<GameState | null>(null);
  const [state, setState] = useState<GameState | null>(null);

  function save(next: GameState | null) {
    latest.current = next;
    setState(next);
  }

  const view = state && publicView(state);
  return {
    view,
    seat: view?.waitingFor[0] ?? null,
    privateFor: (id) => (state ? privateView(state, id) : { kind: 'none' }),
    start(config) {
      const game = createGame(config, rng);
      if (!game.ok) return game.errors;
      save(game.state);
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
