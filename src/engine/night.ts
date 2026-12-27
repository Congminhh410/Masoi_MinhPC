import { announceDeaths, killPlayers } from './deaths';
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

const MAIN_JOBS: Partial<Record<string, NightJob>> = { werewolf: 'wolf', seer: 'seer', guard: 'guard' };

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
  return { guard: null, wolf: null, inspected: null, heal: false, poison: null };
}

export function startNight(state: GameState): void {
  state.night += 1;
  state.phase = 'night';
  state.rounds = nightRounds(state.config.counts, state.night);
  state.roundIndex = 0;
  state.nightData = emptyNightData();
  state.submitted = [];
  state.poll = null;
  state.result = null;
  state.announcement = null;
  addLog(state, 'nightStarted', { night: state.night });
}

export function currentRound(state: GameState): NightRound {
  return state.rounds[state.roundIndex]!;
}

export function jobOf(state: GameState, id: PlayerId): NightJob {
  const player = playerOf(state, id);
  if (!player.alive) return 'idle';
  const round = currentRound(state);
  if (round === 'main') return MAIN_JOBS[player.role] ?? 'idle';
  if (player.role !== round) return 'idle';
  if (round === 'witch' && state.config.rules.witchSkipEmpty && !state.healLeft && !state.poisonLeft) return 'idle';
  return round;
}

/** Tonight's bitten player as the Witch may know it: null when the Guard stopped the bite. */
export function tonightsVictim(state: GameState): PlayerId | null {
  const { wolf, guard } = state.nightData;
  return wolf === guard ? null : wolf;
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
      return alive.filter((p) => p.role !== 'werewolf').map((p) => p.id);
    case 'seer':
    case 'witch':
      return alive.filter((p) => p.id !== id).map((p) => p.id);
    default:
      return [];
  }
}

/** Why the Witch cannot heal now, or null when she can. */
export function healProblem(state: GameState, witchId: PlayerId): ActionError | null {
  const victim = tonightsVictim(state);
  const { witchSelfHeal } = state.config.rules;
  if (!state.healLeft) return 'noHeal';
  if (victim === null) return 'noVictim';
  if (victim === witchId && (witchSelfHeal === 'off' || (witchSelfHeal === 'first' && state.night > 1))) return 'selfHeal';
  return null;
}

export function thiefForced(state: GameState): boolean {
  return state.spares.every((role) => role === 'werewolf');
}

export function inspect(state: GameState, actorId: PlayerId, target: PlayerId): ActionError | null {
  if (state.submitted.includes(actorId)) return 'alreadySubmitted';
  if (jobOf(state, actorId) !== 'seer') return 'wrongAction';
  if (state.nightData.inspected !== null) return 'alreadyInspected';
  if (!nightTargets(state, actorId, 'seer').includes(target)) return 'badTarget';
  state.nightData.inspected = target;
  addLog(state, 'inspected', { id: target, isWolf: playerOf(state, target).role === 'werewolf' }, 'secret');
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
    case 'wolf':
      if (choice.target !== null && !targets.includes(choice.target)) return 'badTarget';
      // One shared slot: the last wolf's choice is the only victim.
      data.wolf = choice.target;
      return null;
    case 'witch': {
      if (choice.heal) {
        const problem = healProblem(state, actorId);
        if (problem) return problem;
      }
      if (choice.poison !== null) {
        if (!state.poisonLeft) return 'noPoison';
        if (!targets.includes(choice.poison)) return 'badTarget';
        if (choice.heal && !state.config.rules.witchBothPotions) return 'onePotion';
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

/** One victim out of the votes of a pack where every wolf has a device. Wolves without a target do not count. */
export function resolveWolfVotes(votes: (PlayerId | null)[], tie: WolfTie, rng: Rng): PlayerId | null {
  const counts = new Map<PlayerId, number>();
  for (const target of votes) {
    if (target !== null) counts.set(target, (counts.get(target) ?? 0) + 1);
  }
  const top = Math.max(0, ...counts.values());
  const leaders = [...counts.keys()].filter((id) => counts.get(id) === top);
  if (leaders.length > 1 && tie === 'none') return null;
  return leaders[leaders.length > 1 ? Math.floor(rng() * leaders.length) : 0] ?? null;
}

export function resolveNight(state: GameState): void {
  const { guard, wolf, heal, poison } = state.nightData;
  const victim = tonightsVictim(state);
  if (guard !== null) addLog(state, 'guarded', { id: guard }, 'secret');
  if (wolf !== null) addLog(state, 'wolvesChose', { id: wolf }, 'secret');
  else addLog(state, 'wolvesNone', {}, 'secret');

  // The bite is settled first, so bitten and poisoned in one night counts as bitten.
  if (victim !== null && heal) {
    state.healLeft = false;
    addLog(state, 'healed', { id: victim }, 'secret');
  }
  if (poison !== null) {
    state.poisonLeft = false;
    addLog(state, 'poisoned', { id: poison }, 'secret');
  }
  if (victim !== null && !heal) {
    const player = playerOf(state, victim);
    if (player.role === 'elder' && player.armour > 0) {
      player.armour -= 1;
      addLog(state, 'armourUsed', { id: victim }, 'secret');
    } else {
      killPlayers(state, victim, 'wolf');
    }
  }
  if (poison !== null && isAlive(state, poison)) killPlayers(state, poison, 'poison');

  state.lastGuarded = guard;
  state.nightData = emptyNightData();
  state.roundIndex = 0;
  state.rounds = [];
  state.afterQueue = 'day';
  announceDeaths(state, 'dawn');
}
