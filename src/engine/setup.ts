import { ROLES, ROLE_IDS, isWolfRole } from './roles';
import type { GameConfig, HouseRules, RoleCounts, RoleId, Rng, SetupError, Timers } from './types';

export const MIN_PLAYERS = 4;
export const MAX_PLAYERS = 30;

export const TIMER_LIMITS: Record<keyof Timers, { min: number; max: number }> = {
  night: { min: 15, max: 60 },
  discussion: { min: 60, max: 600 },
  vote: { min: 30, max: 120 },
  fakeWait: { min: 3, max: 5 },
};

/** What the "more time" button adds to the discussion. */
export const EXTRA_SECONDS = 30;

export function defaultRules(): HouseRules {
  return {
    mayor: false,
    guardSelf: true,
    guardNoRepeat: true,
    witchHideVictim: false,
    witchSkipEmpty: false,
    witchSelfHeal: 'always',
    witchBothPotions: true,
    fool: 'noVote',
    tanner: 'end',
    elderArmour: 1,
    hunterAlwaysShoots: true,
    hunterLynch: false,
    nightLastWords: false,
    mayorSuccessor: false,
    wolfWin: 'parity',
    wolfBiteWolf: false,
    wolfMustBite: false,
    diseasedCub: 'block',
  };
}

export function defaultTimers(): Timers {
  return { night: 30, discussion: 180, vote: 60, fakeWait: 3 };
}

/** Only plain wolves and villagers may appear more than once. */
export function isUnique(role: RoleId): boolean {
  return role !== 'werewolf' && role !== 'villager';
}

function wolfCount(players: number): number {
  if (players <= 6) return 1;
  if (players <= 11) return 2;
  if (players <= 14) return 3;
  if (players <= 17) return 4;
  if (players <= 20) return 5;
  return Math.floor(players / 4);
}

export function suggestRoles(players: number): RoleCounts {
  const counts = Object.fromEntries(ROLE_IDS.map((role) => [role, 0])) as RoleCounts;
  counts.werewolf = wolfCount(players);
  let used = counts.werewolf;
  for (const role of ROLE_IDS) {
    if (isUnique(role) && players >= ROLES[role].minPlayers) {
      counts[role] = ROLES[role].defaultCount;
      used += counts[role];
    }
  }
  counts.villager = Math.max(0, players - used);
  return counts;
}

export function validateSetup(config: GameConfig): SetupError[] {
  const { names, counts, rules, timers } = config;
  const errors: SetupError[] = [];
  const players = names.length;
  const clean = names.map((name) => name.trim().normalize('NFC').toLowerCase());

  if (players < MIN_PLAYERS || players > MAX_PLAYERS) errors.push({ code: 'playerCount' });
  if (clean.some((name) => name === '')) errors.push({ code: 'emptyName' });
  if (clean.some((name, i) => name !== '' && clean.indexOf(name) !== i)) errors.push({ code: 'duplicateName' });

  const cards = ROLE_IDS.reduce((sum, role) => sum + counts[role], 0);
  if (cards !== players) errors.push({ code: 'cardSum', cards, players });
  for (const role of ROLE_IDS) {
    const count = counts[role];
    if (!Number.isInteger(count) || count < 0 || (isUnique(role) && count > 1)) {
      errors.push({ code: 'specialCount', role });
    }
  }

  const wolves = ROLE_IDS.reduce((sum, role) => sum + (isWolfRole(role) ? counts[role] : 0), 0);
  const villageTeam = ROLE_IDS.reduce((sum, role) => sum + (ROLES[role].team === 'village' ? counts[role] : 0), 0);
  if (wolves < 1) errors.push({ code: 'noWolf' });
  else if (rules.wolfWin === 'parity' ? wolves >= players - wolves : villageTeam === 0) {
    errors.push({ code: 'wolvesAlreadyWin' });
  }

  for (const timer of Object.keys(TIMER_LIMITS) as (keyof Timers)[]) {
    const { min, max } = TIMER_LIMITS[timer];
    if (!(timers[timer] >= min && timers[timer] <= max)) errors.push({ code: 'timerRange', timer });
  }
  return errors;
}

/** The roles of this game, which everybody may know. The app adds two villagers when there is a Thief. */
export function rolesInGame(counts: RoleCounts): RoleId[] {
  return ROLE_IDS.filter((role) => counts[role] > 0 || (role === 'villager' && counts.thief > 0));
}

export function shuffled<T>(items: T[], rng: Rng): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [result[i], result[j]] = [result[j]!, result[i]!];
  }
  return result;
}

/** Expects valid counts. `spares` is empty when there is no Thief. */
export function dealRoles(counts: RoleCounts, rng: Rng): { hands: RoleId[]; spares: RoleId[] } {
  const deck = ROLE_IDS.flatMap((role) => Array<RoleId>(counts[role]).fill(role));
  if (counts.thief === 0) return { hands: shuffled(deck, rng), spares: [] };

  const others = [...deck.filter((role) => role !== 'thief'), 'villager', 'villager'] as RoleId[];
  for (;;) {
    const mixed = shuffled(others, rng);
    const spares = mixed.slice(0, 2);
    const hands = mixed.slice(2);
    // The Thief may decline a single spare wolf, which would leave a game without wolves.
    const wolfGuaranteed = hands.some(isWolfRole) || spares.every(isWolfRole);
    if (wolfGuaranteed) return { hands: shuffled([...hands, 'thief'], rng), spares };
  }
}
