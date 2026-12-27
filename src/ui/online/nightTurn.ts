import { rankWolfVotes } from '../../engine';
import type { NightChoice, NightTask, PlayerId, Rng } from '../../engine';
import type { SeatState } from '../../online/protocol';

/** What was tapped below the card. Must not depend on the role: a neighbour can see it. */
export interface Taps {
  /** Lit names, the newest last. */
  picks: PlayerId[];
  /** Each tap on the moon goes to the next victim, then back to nobody. */
  moon: 0 | 1 | 2;
  star: boolean;
  card: 0 | 1 | null;
}

export const NO_TAPS: Taps = { picks: [], moon: 0, star: false, card: null };

/** Above `max` the oldest name goes out. */
export function tapName(taps: Taps, id: PlayerId, max: number): Taps {
  const { picks } = taps;
  return { ...taps, picks: picks.includes(id) ? picks.filter((other) => other !== id) : [...picks, id].slice(-max) };
}

/** `both`: the room allows two potions in one night. Otherwise one symbol switches the other off, for every role. */
export function tapMoon(taps: Taps, both: boolean): Taps {
  const moon = ((taps.moon + 1) % 3) as Taps['moon'];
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
  /** Null while something the rules require is missing: see `drawChoice`. */
  choice: NightChoice | null;
  /** Whom the Seer checks on confirming. */
  inspect: PlayerId | null;
  /** Lit names that the role cannot choose. */
  ignored: PlayerId[];
}

/** The legal part of the taps. `taps` is null until the first tap: then a choice the server has still stands. */
export function readTurn(task: NightTask, taps: Taps | null, stored?: NightChoice): TurnReading {
  const { picks } = taps ?? NO_TAPS;
  const targets = 'targets' in task ? task.targets : picks;
  const valid = picks.filter((id) => targets.includes(id));
  return {
    choice: taps === null && stored ? stored : draft(task, taps ?? NO_TAPS, valid),
    inspect: task.kind === 'seer' && !task.inspected ? (valid.at(-1) ?? null) : null,
    ignored: picks.filter((id) => !targets.includes(id)),
  };
}

function draft(task: NightTask, { moon, star, card }: Taps, valid: PlayerId[]): NightChoice | null {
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
      return { kind: 'guard', target: newest };
    case 'wolf':
      return { kind: 'wolf', targets: task.limit === 0 ? [] : valid.slice(-task.limit) };
    case 'witch': {
      const { healable, poisonLeft } = task;
      const heal = moon === 0 ? null : (healable[Math.min(moon, healable.length) - 1] ?? null);
      return { kind: 'witch', heal, poison: star && poisonLeft ? newest : null };
    }
  }
}

/** For a missing choice of Cupid or of a Thief who must swap: random, like the server does when the time is up. */
export function drawChoice(task: NightTask, rng: Rng): NightChoice {
  if (task.kind !== 'cupid') return { kind: 'thief', card: rng() < 0.5 ? 0 : 1 };
  const drawOne = (ids: PlayerId[]) => ids[Math.floor(rng() * ids.length)]!;
  const first = drawOne(task.targets);
  return { kind: 'cupid', pair: [first, drawOne(task.targets.filter((id) => id !== first))] };
}

export interface PackRow {
  /** Null: no bite. */
  target: PlayerId | null;
  /** Wolves whose vote the server has. */
  voters: PlayerId[];
  /** Own target that is not confirmed yet, so it does not count. */
  draft: boolean;
  /** Bitten as it stands, or among the tied ones. */
  lead: boolean;
}

export interface PackBoard {
  rows: PackRow[];
  tied: PlayerId[];
  /** Living mates without a vote. */
  waiting: PlayerId[];
  disagree: boolean;
}

export function readPack(
  votes: NonNullable<SeatState['packVotes']>,
  aliveMates: PlayerId[],
  me: PlayerId,
  myTargets: PlayerId[],
  limit: number,
): PackBoard {
  const { sure, tied } = rankWolfVotes(votes.map(({ targets }) => targets), limit);
  const voters = new Map<PlayerId | null, PlayerId[]>();
  for (const { by, targets } of votes) {
    for (const target of targets.length > 0 ? targets : [null]) voters.set(target, [...(voters.get(target) ?? []), by]);
  }
  for (const target of myTargets) if (!voters.has(target)) voters.set(target, []);
  const rows = [...voters].map(([target, by]) => ({
    target,
    voters: by,
    draft: target !== null && myTargets.includes(target) && !by.includes(me),
    lead: target !== null && (sure.includes(target) || tied.includes(target)),
  }));
  return {
    rows: rows.sort((a, b) => b.voters.length - a.voters.length),
    tied,
    waiting: aliveMates.filter((id) => !votes.some(({ by }) => by === id)),
    disagree: new Set(votes.map(({ targets }) => [...targets].sort((a, b) => a - b).join())).size > 1,
  };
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
