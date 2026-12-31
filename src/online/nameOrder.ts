import { shuffled } from '../engine';
import type { PlayerId, Rng } from '../engine';

/*
 * Every viewer has an own order of the names, so that a neighbour cannot tell from the place of a tap who was
 * chosen. An order must stay secret: whoever knows it can read the taps again.
 */

const othersOf = (seat: PlayerId, count: number): PlayerId[] =>
  Array.from({ length: count }, (_, id) => id).filter((id) => id !== seat);

/** One order per seat, for a whole game: the viewer first, then the others at random. */
export function drawOrders(count: number, rng: Rng): PlayerId[][] {
  return Array.from({ length: count }, (_, seat) => [seat, ...shuffled(othersOf(seat, count), rng)]);
}

/** `stored` if it is a usable order for `seat`. A game of an older version has none: the others stay in seat order. */
export function orderFor(stored: unknown, seat: PlayerId, count: number): PlayerId[] {
  const others = othersOf(seat, count);
  const isUsable =
    Array.isArray(stored) && stored.length === count && stored[0] === seat && others.every((id) => stored.includes(id));
  return isUsable ? stored : [seat, ...others];
}
