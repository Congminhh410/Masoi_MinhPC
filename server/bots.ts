import type { NightChoice, NightTask, PrivateView, Rng } from '../src/engine';
import type { SeatAction } from '../src/online/protocol';

export function drawOne<T>(items: T[], rng: Rng): T {
  return items[Math.floor(rng() * items.length)]!;
}

/** `null` when there is nothing to draw, and half of the time otherwise. */
function maybeOne<T>(items: T[], rng: Rng): T | null {
  return items.length > 0 && rng() < 0.5 ? drawOne(items, rng) : null;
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
      return { kind: 'guard', target: drawOne([null, ...task.targets], rng) };
    case 'wolf': {
      const targets = Array.from({ length: task.limit }, () => drawOne([null, ...task.targets], rng));
      return { kind: 'wolf', targets: [...new Set(targets)].filter((id) => id !== null) };
    }
    case 'witch': {
      const heal = maybeOne(task.healable, rng);
      const canPoison = task.poisonLeft && (heal === null || task.bothAllowed);
      return { kind: 'witch', heal, poison: canPoison ? maybeOne(task.targets, rng) : null };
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
    case 'lastWords': {
      const heir = view.heirs.length > 0 ? drawOne(view.heirs, rng) : null;
      const targets = view.targets.filter((id) => id !== heir);
      return { type: 'lastWords', shot: view.canShoot ? drawOne([null, ...targets], rng) : null, heir };
    }
    case 'ballot': {
      const options = view.options.filter((option) => !option.isLover).map((option) => option.id);
      return { type: 'ballot', target: drawOne([null, ...options], rng) };
    }
  }
}
