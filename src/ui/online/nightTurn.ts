import { nobodyVotes, rankWolfVotes } from '../../engine';
import type { NightChoice, NightTask, PlayerId, Rng } from '../../engine';
import type { SeatState } from '../../online/protocol';
import type { IdlePick } from '../../online/savedRoom';
import { T } from '../text';

const text = T.online.night;

/** What was tapped below the card. */
export interface Taps {
  /** Lit names, the newest last. */
  picks: PlayerId[];
  /** The cell "nobody", for every role. A name switches it off, and it clears the names. */
  none: boolean;
  /** Off, first victim, second victim: see `tapMoon`. */
  moon: 0 | 1 | 2;
  star: boolean;
  card: 0 | 1 | null;
}

export const NO_TAPS: Taps = { picks: [], none: false, moon: 0, star: false, card: null };

/** `idle`: nothing that this player picks has an effect now. */
export function pickMode(task: NightTask): 'act' | 'idle' {
  switch (task.kind) {
    case 'idle':
      return 'idle';
    case 'wolf':
      return task.limit === 0 ? 'idle' : 'act';
    case 'witch':
      return task.healLeft || task.poisonLeft ? 'act' : 'idle';
    default:
      return 'act';
  }
}

/** How many names may be lit. */
export const maxPicks = (task: NightTask): 1 | 2 => (task.kind === 'cupid' || (task.kind === 'wolf' && task.limit === 2) ? 2 : 1);

/** A Witch with a potion picks names for the poison only, so they need the star. */
export const takesNames = (task: NightTask, { star }: Taps): boolean =>
  task.kind !== 'witch' || pickMode(task) === 'idle' || (star && task.poisonLeft);

/** The names that are lit. */
export const shownPicks = (task: NightTask, taps: Taps): PlayerId[] => (takesNames(task, taps) ? taps.picks : []);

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
 * `both`: the room allows two potions in one night. Otherwise one symbol switches the other off.
 * `steps`: how many victims the moon goes through before it is off.
 */
export function tapMoon(taps: Taps, both: boolean, steps: number): Taps {
  const moon = ((taps.moon + 1) % (steps + 1)) as Taps['moon'];
  return { ...taps, moon, star: taps.star && (both || moon === 0) };
}

/** For the Witch the victims she can heal, for the others what the deck allows. */
export function moonSteps(task: NightTask, hasCub: boolean): number {
  if (task.kind === 'witch') return Math.max(1, task.healable.length);
  return hasCub ? 2 : 1;
}

export function tapStar(taps: Taps, both: boolean): Taps {
  const star = !taps.star;
  return { ...taps, star, moon: star && !both ? 0 : taps.moon };
}

export function tapCard(taps: Taps, card: 0 | 1): Taps {
  return { ...taps, card: taps.card === card ? null : card };
}

export interface TurnReading {
  /** The legal part. Null while something the rules require is missing, or a wolf has not picked: see `drawChoice`. */
  choice: NightChoice | null;
  /** Whom the Seer checks on confirming. */
  inspect: PlayerId | null;
  /** Lit names that the role cannot choose. */
  ignored: PlayerId[];
  /** Why this cannot be confirmed. The reason is for the held card only. */
  problem: 'self' | 'repeat' | 'wolf' | 'poisonSelf' | 'samePlayer' | null;
}

/** `taps` is null until the first tap: then a choice the server has still stands. */
export function readTurn(task: NightTask, taps: Taps | null, stored?: NightChoice): TurnReading {
  const picks = shownPicks(task, taps ?? NO_TAPS);
  const ignored = picks.filter((id) => isRefused(task, id));
  const valid = picks.filter((id) => !ignored.includes(id));
  let problem = refusedPick(task, ignored);
  let choice = taps === null && stored ? stored : draft(task, taps ?? NO_TAPS, valid);
  if (taps && choice?.kind === 'witch' && choice.heal !== null && choice.heal === choice.poison) {
    problem = 'samePlayer';
    choice = { kind: 'witch', heal: null, poison: null };
  }
  return {
    choice,
    inspect: task.kind === 'seer' && !task.inspected && !problem ? (valid.at(-1) ?? null) : null,
    ignored,
    problem,
  };
}

/** A name that the role cannot choose now. */
function isRefused(task: NightTask, id: PlayerId): boolean {
  if (pickMode(task) === 'idle' || (task.kind === 'seer' && task.inspected)) return false;
  return 'targets' in task && !task.targets.includes(id);
}

function refusedPick(task: NightTask, [id]: PlayerId[]): TurnReading['problem'] {
  if (id === undefined) return null;
  if (task.kind === 'wolf') return 'wolf';
  if (task.kind === 'witch') return 'poisonSelf';
  return task.kind === 'guard' && id === task.lastGuarded ? 'repeat' : 'self';
}

/** The taps behind a choice that the server has, so that the next tap goes on from there. `saved`: for a player without an action. */
export function tapsOf(task: NightTask, stored: NightChoice | undefined, saved: PlayerId[]): Taps {
  const lit = (...ids: (PlayerId | null)[]): Taps => ({ ...NO_TAPS, picks: ids.filter((id) => id !== null) });
  if (pickMode(task) === 'idle') return lit(...saved);
  if (task.kind === 'seer') return lit(task.inspected?.id ?? null);
  switch (stored?.kind) {
    case 'cupid':
      return lit(...stored.pair);
    case 'guard':
    case 'hunter':
      return lit(stored.target);
    case 'wolf':
      return { ...lit(...stored.targets), none: stored.targets.length === 0 };
    case 'witch': {
      const victim = task.kind === 'witch' && stored.heal !== null ? task.healable.indexOf(stored.heal) : -1;
      return { ...lit(stored.poison), moon: (victim + 1) as Taps['moon'], star: stored.poison !== null };
    }
    default:
      return NO_TAPS;
  }
}

export interface TileTag {
  corner: 'top' | 'bottom';
  color: 'green' | 'red';
  text: string;
  /** With a heart before the text. */
  heart?: boolean;
}

/** How a name looks: the border (null: not lit) and the labels. */
export interface TileMark {
  border: 'green' | 'red' | 'plain' | null;
  tags: TileTag[];
}

export const NO_MARK: TileMark = { border: null, tags: [] };

interface MarkedTurn {
  task: NightTask;
  taps: Taps;
  confirmed: boolean;
  /** Whom the Seer has checked: this stands, whatever is changed afterwards. */
  seen: PlayerId | null;
  /** For a pick that has no effect. */
  idleColor: IdlePick['color'];
  /** The room setting. Without it every lit name looks alike. */
  labels: boolean;
}

/** For a living player. Made on this phone from what its owner knows and taps, for the eyes of the owner only. */
export function nightMarks(turn: MarkedTurn, id: PlayerId): TileMark {
  const mark = markOf(turn, id);
  return turn.labels ? mark : { border: mark.border && 'plain', tags: [] };
}

function markOf({ task, taps, confirmed, seen, idleColor }: MarkedTurn, id: PlayerId): TileMark {
  const step = confirmed ? 1 : 0;
  const tags: TileTag[] = [];
  if (task.kind === 'wolf' && task.pack.includes(id)) tags.push({ corner: 'top', color: 'red', text: text.mate });
  if (seen !== null) return id === seen ? { border: 'green', tags: [{ corner: 'bottom', color: 'green', text: text.labels.seer[1] }] } : NO_MARK;

  const isHealed = task.kind === 'witch' && taps.moon > 0 && task.healable[taps.moon - 1] === id;
  if (isHealed) tags.push({ corner: 'bottom', color: 'green', text: text.labels.heal[step] });
  const picks = shownPicks(task, taps);
  if (!picks.includes(id)) return { border: isHealed ? 'green' : null, tags };

  /** The heal of the same player has the lower corner. */
  const corner = isHealed ? 'top' : 'bottom';
  if (isRefused(task, id)) return { border: 'red', tags: [...tags, { corner, color: 'red', text: text.notAllowed }] };
  if (task.kind === 'cupid') {
    tags.push({ corner: 'top', color: 'green', text: String(picks.indexOf(id) + 1), heart: true });
    if (confirmed) tags.push({ corner: 'bottom', color: 'green', text: text.coupled });
    return { border: 'green', tags };
  }
  const [job, color] = jobOf(task, idleColor);
  return { border: color, tags: [...tags, { corner, color, text: text.labels[job][step] }] };
}

function jobOf(task: NightTask, idleColor: IdlePick['color']): [keyof typeof text.labels, IdlePick['color']] {
  if (pickMode(task) === 'act') {
    if (task.kind === 'wolf') return ['wolf', 'red'];
    if (task.kind === 'witch') return ['poison', 'red'];
    if (task.kind === 'seer' || task.kind === 'guard' || task.kind === 'hunter') return [task.kind, 'green'];
  }
  return ['idle', idleColor];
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
