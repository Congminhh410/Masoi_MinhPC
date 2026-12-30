import type { JudgeVote, NightChoice, NightTask, PlayerId, PrivateView, Rng } from '../src/engine';
import type { SeatAction } from '../src/online/protocol';

export function drawOne<T>(items: T[], rng: Rng): T {
  return items[Math.floor(rng() * items.length)]!;
}

/** `null` when there is nothing to draw, and half of the time otherwise. */
function maybeOne<T>(items: T[], rng: Rng): T | null {
  return items.length > 0 && rng() < 0.5 ? drawOne(items, rng) : null;
}

/** Up to `limit` different players for a pack of bots. `mustBite`: at least one. */
export function drawBites(targets: PlayerId[], limit: number, mustBite: boolean, rng: Rng): PlayerId[] {
  const names = Array.from({ length: limit }, (_, i) => drawOne(mustBite && i === 0 ? targets : [null, ...targets], rng));
  return [...new Set(names)].filter((id) => id !== null);
}

function nightChoice(task: NightTask, rng: Rng): NightChoice {
  switch (task.kind) {
    case 'idle':
    case 'seer':
      return { kind: task.kind };
    case 'thief':
      return { kind: 'thief', card: drawOne<0 | 1 | null>(task.forced ? [0, 1] : [0, 1, null], rng) };
    case 'cupid': {
      const first = drawOne(task.targets, rng);
      return { kind: 'cupid', pair: [first, drawOne(task.targets.filter((id) => id !== first), rng)] };
    }
    case 'guard':
    case 'hunter':
      return { kind: task.kind, target: drawOne([null, ...task.targets], rng) };
    case 'wolf':
      return { kind: 'wolf', targets: drawBites(task.targets, task.limit, false, rng) };
    case 'witch': {
      const heal = maybeOne(task.healable, rng);
      const canPoison = task.poisonLeft && (heal === null || task.bothAllowed);
      return { kind: 'witch', heal, poison: canPoison ? maybeOne(task.targets.filter((id) => id !== heal), rng) : null };
    }
  }
}

/** A random legal move for a seat, or null when it has none. It knows no more than a player in that seat. */
export function botAction(view: PrivateView, rng: Rng): SeatAction | null {
  switch (view.kind) {
    case 'none':
      return null;
    case 'night': {
      const { task } = view;
      if (task.kind === 'seer' && !task.inspected && task.targets.length > 0) {
        return { type: 'inspect', target: drawOne(task.targets, rng) };
      }
      return { type: 'night', choice: nightChoice(task, rng) };
    }
    case 'successor':
      return { type: 'heir', target: drawOne(view.heirs, rng) };
    case 'ballot': {
      const options = view.options.filter((option) => !option.isLover).map((option) => option.id);
      return { type: 'ballot', target: drawOne([null, ...options], rng) };
    }
    case 'verdict':
      return { type: 'judge', vote: drawOne<JudgeVote>(view.canDie ? ['live', 'die', 'skip'] : ['live', 'skip'], rng) };
  }
}
