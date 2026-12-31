import { nobodyVotes, rankWolfVotes } from '../../engine';
import type { NightChoice, NightTask, PlayerId, Rng } from '../../engine';
import type { SeatState } from '../../online/protocol';

/** What was tapped below the card. Must not depend on the role: a neighbour can see it. */
export interface Taps {
  /** Lit names, the newest last. */
  picks: PlayerId[];
  /** The cell "nobody", for every role. A name switches it off, and it clears the names. */
  none: boolean;
  /** On and off. With the Wolf Cub in the deck: first victim, second victim, off. */
  moon: 0 | 1 | 2;
  star: boolean;
  card: 0 | 1 | null;
}

export const NO_TAPS: Taps = { picks: [], none: false, moon: 0, star: false, card: null };

/** Above `max` the oldest name goes out. */
export function tapName(taps: Taps, id: PlayerId, max: number): Taps {
  const { picks } = taps;
  return {
    ...taps,
    none: false,
    picks: picks.includes(id) ? picks.filter((other) => other !== id) : [...picks, id].slice(-max),
  };
}

export function tapNone(taps: Taps): Taps {
  return { ...taps, picks: [], none: !taps.none };
}

/**
 * `both`: the room allows two potions in one night. Otherwise one symbol switches the other off, for every role.
 * `cub`: the deck has the Wolf Cub. The number of steps comes from the public deck only, the same for every seat.
 */
export function tapMoon(taps: Taps, both: boolean, cub: boolean): Taps {
  const moon = ((taps.moon + 1) % (cub ? 3 : 2)) as Taps['moon'];
  return { ...taps, moon, star: taps.star && (both || moon === 0) };
}

export function tapStar(taps: Taps, both: boolean): Taps {
  const star = !taps.star;
  return { ...taps, star, moon: star && !both ? 0 : taps.moon };
}

export function tapCard(taps: Taps, card: 0 | 1): Taps {
  return { ...taps, card: taps.card === card ? null : card };
}

export interface TurnReading {
  /** Null while something the rules require is missing, or a wolf has not picked: see `drawChoice`. */
  choice: NightChoice | null;
  /** Whom the Seer checks on confirming. */
  inspect: PlayerId | null;
  /** Lit names that the role cannot choose. */
  ignored: PlayerId[];
  /** Why the choice is "nobody" in spite of the taps. For the held card only. */
  problem: 'self' | 'repeat' | 'samePlayer' | null;
}

/** The legal part of the taps. `taps` is null until the first tap: then a choice the server has still stands. */
export function readTurn(task: NightTask, taps: Taps | null, stored?: NightChoice): TurnReading {
  const { picks } = taps ?? NO_TAPS;
  const targets = 'targets' in task ? task.targets : picks;
  const valid = picks.filter((id) => targets.includes(id));
  let problem: TurnReading['problem'] = refusedPick(task, picks);
  let choice = taps === null && stored ? stored : draft(task, taps ?? NO_TAPS, problem ? [] : valid);
  if (taps && choice?.kind === 'witch' && choice.heal !== null && choice.heal === choice.poison) {
    problem = 'samePlayer';
    choice = { kind: 'witch', heal: null, poison: null };
  }
  return {
    choice,
    inspect: task.kind === 'seer' && !task.inspected && !problem ? (valid.at(-1) ?? null) : null,
    ignored: picks.filter((id) => !targets.includes(id)),
    problem,
  };
}

/** The newest name decides: one that is not allowed means nobody, not an older name that is still lit. */
function refusedPick(task: NightTask, picks: PlayerId[]): 'self' | 'repeat' | null {
  if (task.kind !== 'seer' && task.kind !== 'guard' && task.kind !== 'hunter') return null;
  const newest = picks.at(-1);
  if (newest === undefined || task.targets.includes(newest) || (task.kind === 'seer' && task.inspected)) return null;
  return task.kind === 'guard' && newest === task.lastGuarded ? 'repeat' : 'self';
}

function draft(task: NightTask, { none, moon, star, card }: Taps, valid: PlayerId[]): NightChoice | null {
  const newest = valid.at(-1) ?? null;
  switch (task.kind) {
    case 'idle':
    case 'seer':
      return { kind: task.kind };
    case 'thief':
      return task.forced && card === null ? null : { kind: 'thief', card };
    case 'cupid': {
      const [first, second] = valid;
      return first === undefined || second === undefined ? null : { kind: 'cupid', pair: [first, second] };
    }
    case 'guard':
    case 'hunter':
      return { kind: task.kind, target: newest };
    case 'wolf':
      if (task.limit === 0) return { kind: 'wolf', targets: [] };
      return valid.length > 0 || none ? { kind: 'wolf', targets: valid.slice(-task.limit) } : null;
    case 'witch': {
      const { healable, poisonLeft } = task;
      const heal = moon === 0 ? null : (healable[moon - 1] ?? null);
      return { kind: 'witch', heal, poison: star && poisonLeft ? newest : null };
    }
  }
}

/** For a missing choice, like the server does when the time is up: random for Cupid and a Thief who must swap. */
export function drawChoice(task: NightTask, rng: Rng): NightChoice {
  if (task.kind === 'wolf') return { kind: 'wolf', targets: [] };
  if (task.kind !== 'cupid') return { kind: 'thief', card: rng() < 0.5 ? 0 : 1 };
  const drawOne = (ids: PlayerId[]) => ids[Math.floor(rng() * ids.length)]!;
  const first = drawOne(task.targets);
  return { kind: 'cupid', pair: [first, drawOne(task.targets.filter((id) => id !== first))] };
}

type PackVote = NonNullable<SeatState['packVotes']>[number];

export interface PackRow {
  /** Null: no bite. */
  target: PlayerId | null;
  voters: PackVote[];
  /** Bitten as it stands, or among the tied ones. */
  lead: boolean;
}

export interface PackBoard {
  rows: PackRow[];
  tied: PlayerId[];
  /** Living mates who have not picked. */
  waiting: PlayerId[];
  /** Everybody points at the same: the pack can confirm. */
  agreed: boolean;
  /** How many have confirmed. */
  sure: number;
}

/** `mine` may be newer than what the server has. Null: not picked yet. */
export function readPack(
  votes: PackVote[],
  aliveMates: PlayerId[],
  me: PlayerId,
  mine: PlayerId[] | null,
  limit: number,
  mustBite = false,
): PackBoard {
  const own = votes.find(({ by }) => by === me);
  const all = votes.filter(({ by }) => by !== me);
  if (mine) all.push({ by: me, targets: mine, confirmed: own?.confirmed ?? false });
  all.sort((a, b) => a.by - b.by);
  const ranked = rankWolfVotes(all.map(({ targets }) => targets), limit, nobodyVotes(all, mustBite));
  const { sure } = ranked;
  const tied = ranked.tied.filter((id) => id !== null);
  const voters = new Map<PlayerId | null, PackVote[]>();
  for (const vote of all) {
    for (const target of vote.targets.length > 0 ? vote.targets : [null]) voters.set(target, [...(voters.get(target) ?? []), vote]);
  }
  const rows = [...voters].map(([target, by]) => ({
    target,
    voters: by,
    lead: target !== null && (sure.includes(target) || tied.includes(target)),
  }));
  const waiting = aliveMates.filter((id) => !votes.some(({ by }) => by === id));
  return {
    rows: rows.sort((a, b) => b.voters.length - a.voters.length),
    tied,
    waiting,
    agreed: mine !== null && waiting.length === 0 && new Set(all.map(({ targets }) => [...targets].sort((a, b) => a - b).join())).size === 1,
    sure: all.filter(({ confirmed }) => confirmed).length,
  };
}

/** A wolf in the list of the pack. */
export interface PackMember {
  id: PlayerId;
  /** Null: not picked yet. */
  targets: PlayerId[] | null;
  isSure: boolean;
  isDead: boolean;
}

/** The own row first, the dead last. `mine`: as for `readPack`. */
export function packRows(
  votes: PackVote[],
  pack: PlayerId[],
  me: PlayerId,
  mine: PlayerId[] | null,
  isAlive: (id: PlayerId) => boolean,
): PackMember[] {
  const row = (id: PlayerId): PackMember => {
    const vote = votes.find(({ by }) => by === id);
    const targets = id === me ? mine : (vote?.targets ?? null);
    return { id, targets, isSure: targets !== null && (vote?.confirmed ?? false), isDead: !isAlive(id) };
  };
  const mates = pack.filter((id) => id !== me).map(row);
  return [row(me), ...mates.filter(({ isDead }) => !isDead), ...mates.filter(({ isDead }) => isDead)];
}

/** How far the pack is, for a practice game. `mine`: as for `readPack`. */
export type PackState = 'empty' | 'split' | 'wait' | 'ok';

export function packState({ rows, waiting }: PackBoard, mine: PlayerId[] | null): PackState {
  if (mine === null) return 'empty';
  const picks = rows.flatMap(({ voters }) => voters).map(({ targets }) => [...targets].sort((a, b) => a - b).join());
  if (new Set(picks).size > 1) return 'split';
  return waiting.length > 0 ? 'wait' : 'ok';
}

/** Given names for small tags. The full name where that would be unclear: a clash, or no real word ("Máy 1"). */
export function shortNames(names: string[]): string[] {
  const last = names.map((name) => name.trim().split(/\s+/).at(-1)!);
  const keys = last.map((word) => word.toLocaleLowerCase('vi'));
  return names.map((name, i) => {
    const isClear = keys.indexOf(keys[i]!) === keys.lastIndexOf(keys[i]!) && (last[i]!.match(/\p{L}/gu)?.length ?? 0) >= 2;
    return isClear ? last[i]! : name;
  });
}
