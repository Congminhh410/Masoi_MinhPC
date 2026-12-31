import { announceDeaths, killPlayers } from './deaths';
import { isWolfRole, teamOf } from './roles';
import { addLog, isAlive, playerOf } from './state';
import type {
  ActionError,
  GameState,
  NightChoice,
  NightData,
  NightJob,
  NightRound,
  PlayerId,
  Rng,
  RoleCounts,
  WolfTie,
} from './types';

const MAIN_JOBS: Partial<Record<string, NightJob>> = { seer: 'seer', guard: 'guard', hunter: 'hunter' };

/** Depends on the configured deck only: a missing or dead role must not change the flow. */
export function nightRounds(counts: RoleCounts, night: number): NightRound[] {
  const rounds: NightRound[] = [];
  if (night === 1 && counts.thief > 0) rounds.push('thief');
  if (night === 1 && counts.cupid > 0) rounds.push('cupid');
  rounds.push('main');
  if (counts.witch > 0) rounds.push('witch');
  return rounds;
}

export function emptyNightData(): NightData {
  return { guard: null, bites: [], inspected: null, hunter: null, heal: null, poison: null };
}

export function noPending(): GameState['pending'] {
  return { double: false, blocked: false, seerDied: false };
}

/** What the deaths since the last night change. A blocked double bite is lost, not postponed; `diseasedCub` may leave one bite. */
function applyPending(state: GameState): void {
  const { double, blocked, seerDied } = state.pending;
  state.pending = noPending();
  state.cubDied = double;
  state.cubLost = blocked && double && state.config.rules.diseasedCub === 'cubOnly';
  state.biteLimit = state.cubLost ? 1 : blocked ? 0 : double ? 2 : 1;
  if (state.cubLost) addLog(state, 'wolvesCubLost', {}, 'secret');
  else if (blocked) addLog(state, 'wolvesBlocked', {}, 'secret');
  else if (double) addLog(state, 'wolvesDouble', {}, 'secret');

  for (const player of state.players) {
    if (!player.alive) continue;
    if (player.turned) {
      player.role = 'werewolf';
      player.turned = false;
      player.changedNight = state.night;
    } else if (seerDied && player.role === 'apprentice') {
      player.role = 'seer';
      player.changedNight = state.night;
      addLog(state, 'apprenticeRose', { id: player.id }, 'secret');
    }
  }
}

export function startNight(state: GameState): void {
  state.night += 1;
  state.phase = 'night';
  state.rounds = nightRounds(state.config.counts, state.night);
  state.roundIndex = 0;
  state.nightData = emptyNightData();
  state.submitted = [];
  state.poll = null;
  state.trial = null;
  state.result = null;
  state.announcement = null;
  addLog(state, 'nightStarted', { night: state.night });
  applyPending(state);
}

export function currentRound(state: GameState): NightRound {
  return state.rounds[state.roundIndex]!;
}

export function jobOf(state: GameState, id: PlayerId): NightJob {
  const player = playerOf(state, id);
  if (!player.alive) return 'idle';
  const round = currentRound(state);
  if (round === 'main') return isWolfRole(player.role) ? 'wolf' : (MAIN_JOBS[player.role] ?? 'idle');
  if (player.role !== round) return 'idle';
  if (round === 'witch' && state.config.rules.witchSkipEmpty && !state.healLeft && !state.poisonLeft) return 'idle';
  return round;
}

/** Tonight's bitten players as the Witch may know them: without the one the Guard saved. */
export function tonightsVictims(state: GameState): PlayerId[] {
  const { bites, guard } = state.nightData;
  return bites.filter((id) => id !== guard);
}

export function nightTargets(state: GameState, id: PlayerId, job: NightJob): PlayerId[] {
  const { rules } = state.config;
  const alive = state.players.filter((p) => p.alive);
  switch (job) {
    case 'cupid':
      return alive.map((p) => p.id);
    case 'guard':
      return alive
        .filter((p) => (rules.guardSelf || p.id !== id) && !(rules.guardNoRepeat && p.id === state.lastGuarded))
        .map((p) => p.id);
    case 'wolf':
      return alive.filter((p) => rules.wolfBiteWolf || teamOf(p) !== 'wolf').map((p) => p.id);
    case 'seer':
    case 'hunter':
    case 'witch':
      return alive.filter((p) => p.id !== id).map((p) => p.id);
    default:
      return [];
  }
}

/** Why the Witch cannot heal this player now, or null when she can. */
export function healProblem(state: GameState, witchId: PlayerId, victim: PlayerId): ActionError | null {
  const { witchSelfHeal } = state.config.rules;
  if (!state.healLeft) return 'noHeal';
  if (!tonightsVictims(state).includes(victim)) return 'noVictim';
  if (victim === witchId && (witchSelfHeal === 'off' || (witchSelfHeal === 'first' && state.night > 1))) return 'selfHeal';
  return null;
}

export function thiefForced(state: GameState): boolean {
  return state.spares.every(isWolfRole);
}

export function inspect(state: GameState, actorId: PlayerId, target: PlayerId): ActionError | null {
  if (state.submitted.includes(actorId)) return 'alreadySubmitted';
  if (jobOf(state, actorId) !== 'seer') return 'wrongAction';
  if (state.nightData.inspected !== null) return 'alreadyInspected';
  if (target === actorId) return 'selfTarget';
  if (!nightTargets(state, actorId, 'seer').includes(target)) return 'badTarget';
  state.nightData.inspected = target;
  addLog(state, 'inspected', { id: target, isWolf: teamOf(playerOf(state, target)) === 'wolf' }, 'secret');
  return null;
}

function applyChoice(state: GameState, actorId: PlayerId, choice: NightChoice): ActionError | null {
  const data = state.nightData;
  const targets = nightTargets(state, actorId, choice.kind);
  switch (choice.kind) {
    case 'idle':
    case 'seer':
      return null;
    case 'thief': {
      if (choice.card === null) {
        if (thiefForced(state)) return 'thiefForced';
        addLog(state, 'thiefKept', { id: actorId }, 'secret');
        return null;
      }
      const role = state.spares[choice.card];
      if (role === undefined) return 'badTarget';
      playerOf(state, actorId).role = role;
      addLog(state, 'thiefTook', { id: actorId, role }, 'secret');
      return null;
    }
    case 'cupid': {
      const [a, b] = choice.pair;
      if (a === b) return 'badPair';
      if (!targets.includes(a) || !targets.includes(b)) return 'badTarget';
      playerOf(state, a).loverId = b;
      playerOf(state, b).loverId = a;
      addLog(state, 'lovers', { ids: [a, b] }, 'secret');
      return null;
    }
    case 'guard': {
      const { target } = choice;
      const { rules } = state.config;
      if (target !== null) {
        if (!rules.guardSelf && target === actorId) return 'guardSelf';
        if (rules.guardNoRepeat && target === state.lastGuarded) return 'guardRepeat';
        if (!targets.includes(target)) return 'badTarget';
      }
      data.guard = target;
      return null;
    }
    case 'wolf': {
      const bites = [...new Set(choice.targets)];
      if (bites.length !== choice.targets.length || bites.length > state.biteLimit) return 'badTarget';
      if (!bites.every((id) => targets.includes(id))) return 'badTarget';
      // Shared by the pack: the last wolf's choice counts.
      data.bites = bites;
      return null;
    }
    case 'hunter': {
      const { target } = choice;
      if (target === actorId) return 'selfTarget';
      if (target !== null && !targets.includes(target)) return 'badTarget';
      data.hunter = target;
      return null;
    }
    case 'witch': {
      if (choice.heal !== null) {
        const problem = healProblem(state, actorId, choice.heal);
        if (problem) return problem;
      }
      if (choice.poison !== null) {
        if (!state.poisonLeft) return 'noPoison';
        if (!targets.includes(choice.poison)) return 'badTarget';
        if (choice.heal !== null && !state.config.rules.witchBothPotions) return 'onePotion';
        if (choice.heal === choice.poison) return 'samePlayer';
      }
      data.heal = choice.heal;
      data.poison = choice.poison;
      return null;
    }
  }
}

export function submitNight(state: GameState, actorId: PlayerId, choice: NightChoice): ActionError | null {
  if (state.submitted.includes(actorId)) return 'alreadySubmitted';
  if (choice.kind !== jobOf(state, actorId)) return 'wrongAction';
  const error = applyChoice(state, actorId, choice);
  if (error) return error;

  state.submitted.push(actorId);
  if (state.submitted.length < state.players.length) return null;
  state.submitted = [];
  state.roundIndex += 1;
  if (state.roundIndex >= state.rounds.length) resolveNight(state);
  return null;
}

/**
 * Ranks the votes of a pack where every wolf has a device. `sure` are bitten for certain; `tied` have equal
 * votes and are too many for the bites that are left. `nobody` wolves vote against a bite: names with fewer
 * votes are not bitten, and names with as many are tied with it (null).
 */
export function rankWolfVotes(votes: PlayerId[][], limit: number, nobody = 0): { sure: PlayerId[]; tied: (PlayerId | null)[] } {
  const counts = new Map<PlayerId, number>();
  for (const target of votes.flat()) counts.set(target, (counts.get(target) ?? 0) + 1);
  const levels = [...new Set([...counts.values(), ...(nobody > 0 ? [nobody] : [])])].sort((a, b) => b - a);
  const sure: PlayerId[] = [];
  for (const level of levels) {
    if (sure.length === limit) break;
    const equal = [...counts.keys()].filter((id) => counts.get(id) === level);
    if (level === nobody) return { sure, tied: equal.length > 0 ? [...equal, null] : [] };
    if (sure.length + equal.length > limit) return { sure, tied: equal };
    sure.push(...equal);
  }
  return { sure, tied: [] };
}

/** The bites of the pack. Only the contested ones are drawn, or lost with the tie rule `none`. */
export function resolveWolfVotes(votes: PlayerId[][], limit: number, tie: WolfTie, rng: Rng, nobody = 0): PlayerId[] {
  const { sure, tied } = rankWolfVotes(votes, limit, nobody);
  if (tie === 'none') return sure;
  const bites = [...sure];
  while (tied.length > 0 && bites.length < limit) {
    const [drawn] = tied.splice(Math.floor(rng() * tied.length), 1);
    // Nobody ends the drawing.
    if (drawn === null) break;
    bites.push(drawn!);
  }
  return bites;
}

/** How many wolves have confirmed an empty choice. A pack that must bite has no such vote. */
export function nobodyVotes(votes: Pick<PackVote, 'targets' | 'confirmed'>[], mustBite: boolean): number {
  return mustBite ? 0 : votes.filter(({ targets, confirmed }) => confirmed && targets.length === 0).length;
}

/** What one living wolf points at, where every wolf has a device. []: nobody, or not picked yet. */
export interface PackVote {
  by: PlayerId;
  targets: PlayerId[];
  confirmed: boolean;
}

export const samePick = (a: PlayerId[], b: PlayerId[]): boolean => a.length === b.length && a.every((id) => b.includes(id));

/** Every living wolf has confirmed the same. Before that the night step does not end by itself. */
export function packSettled({ biteLimit, config }: GameState, votes: PackVote[]): boolean {
  const [first] = votes;
  if (biteLimit === 0 || !first) return true;
  if (config.rules.wolfMustBite && first.targets.length === 0) return false;
  return votes.every(({ targets, confirmed }) => confirmed && samePick(targets, first.targets));
}

/**
 * Whom the pack bites when the step ends, settled or not. Picks count without a confirmation, except for a wolf:
 * that one is bitten only when every living wolf has confirmed the name. An empty choice counts as a vote for no
 * bite only when confirmed, see `nobodyVotes`.
 */
export function settleBites(state: GameState, votes: PackVote[], tie: WolfTie, rng: Rng): PlayerId[] {
  const { biteLimit, players, config } = state;
  const { wolfMustBite } = config.rules;
  if (biteLimit === 0) return [];
  const isWolf = (id: PlayerId) => isWolfRole(playerOf(state, id).role);
  const byAll = (id: PlayerId) => votes.every(({ targets, confirmed }) => confirmed && targets.includes(id));
  const counted = votes.map(({ targets }) => targets.filter((id) => !isWolf(id) || byAll(id)));
  const bites = resolveWolfVotes(counted, biteLimit, wolfMustBite ? 'random' : tie, rng, nobodyVotes(votes, wolfMustBite));
  if (bites.length > 0 || !wolfMustBite) return bites;
  const others = players.filter(({ id, alive }) => alive && !isWolf(id));
  return others.slice(Math.floor(rng() * others.length)).slice(0, 1).map(({ id }) => id);
}

export function resolveNight(state: GameState): void {
  const { guard, bites, hunter, heal, poison } = state.nightData;
  // Before the deaths: a Hunter who dies tonight takes tonight's pick along.
  state.hunterPick = hunter;
  if (guard !== null) addLog(state, 'guarded', { id: guard }, 'secret');
  if (bites.length > 0) addLog(state, 'wolvesChose', { ids: bites }, 'secret');
  else if (state.biteLimit > 0) addLog(state, 'wolvesNone', {}, 'secret');

  // The bite is settled first, so bitten and poisoned in one night counts as bitten.
  if (heal !== null) {
    state.healLeft = false;
    addLog(state, 'healed', { id: heal }, 'secret');
  }
  if (poison !== null) {
    state.poisonLeft = false;
    addLog(state, 'poisoned', { id: poison }, 'secret');
  }
  const killed: PlayerId[] = [];
  const cursed: PlayerId[] = [];
  for (const id of tonightsVictims(state)) {
    const player = playerOf(state, id);
    if (id === heal) continue;
    if (player.role === 'elder' && player.armour > 0) {
      player.armour -= 1;
      addLog(state, 'armourUsed', { id }, 'secret');
    } else if (player.role === 'cursed') {
      cursed.push(id);
    } else {
      killed.push(id);
    }
  }
  const deaths = killPlayers(state, killed, 'wolf');
  if (poison !== null) deaths.push(...killPlayers(state, [poison], 'poison'));
  // Poison, a dying lover or the Hunter still kills a bitten Cursed.
  for (const id of cursed) {
    if (!isAlive(state, id)) continue;
    playerOf(state, id).turned = true;
    addLog(state, 'cursedTurned', { id }, 'secret');
  }

  state.lastGuarded = guard;
  state.nightData = emptyNightData();
  state.roundIndex = 0;
  state.rounds = [];
  state.afterQueue = 'day';
  announceDeaths(state, deaths);
}
