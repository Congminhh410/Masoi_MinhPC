import { describe, expect, it } from 'vitest';
import { createGame } from '../src/engine';
import { dealRoles, defaultRules, defaultTimers, suggestRoles, validateSetup } from '../src/engine/setup';
import { ROLES, ROLE_IDS } from '../src/engine/roles';
import type { GameConfig, HouseRules, RoleCounts, RoleId, Timers } from '../src/engine';
import { seededRng } from './helpers';

const FIVE: RoleId[] = ['seer', 'guard', 'witch', 'hunter', 'cupid'];
const SIX: RoleId[] = [...FIVE, 'elder'];
const SEVEN: RoleId[] = [...SIX, 'fool'];

/** Spec table: players, wolves, special roles, villagers. */
const TABLE: [number, number, RoleId[], number][] = [
  [4, 1, ['seer'], 2],
  [5, 1, ['seer', 'guard'], 2],
  [6, 1, ['seer', 'guard', 'witch'], 2],
  [7, 2, ['seer', 'guard', 'witch'], 2],
  [8, 2, ['seer', 'guard', 'witch', 'hunter'], 2],
  [9, 2, FIVE, 2],
  [10, 2, FIVE, 3],
  [11, 2, FIVE, 4],
  [12, 3, SIX, 3],
  [13, 3, SIX, 4],
  [14, 3, SIX, 5],
  [15, 4, SEVEN, 4],
  [16, 4, SEVEN, 5],
  [17, 4, SEVEN, 6],
  [18, 5, SEVEN, 6],
  [19, 5, SEVEN, 7],
  [20, 5, SEVEN, 8],
  [21, 5, SEVEN, 9],
  [22, 5, SEVEN, 10],
  [23, 5, SEVEN, 11],
  [24, 6, SEVEN, 11],
  [25, 6, SEVEN, 12],
  [26, 6, SEVEN, 13],
  [27, 6, SEVEN, 14],
  [28, 7, SEVEN, 14],
  [29, 7, SEVEN, 15],
  [30, 7, SEVEN, 16],
];

function config(players = 8, patch: Partial<RoleCounts> = {}): GameConfig {
  return {
    names: Array.from({ length: players }, (_, i) => `Người ${i + 1}`),
    counts: { ...suggestRoles(players), ...patch },
    rules: defaultRules(),
    timers: defaultTimers(),
  };
}

const codes = (value: GameConfig) => validateSetup(value).map((error) => error.code);

describe('suggested roles', () => {
  it('covers 4 to 30 players', () => {
    expect(TABLE.map((row) => row[0])).toEqual(Array.from({ length: 27 }, (_, i) => i + 4));
  });

  it.each(TABLE)('%i players', (players, wolves, specials, villagers) => {
    const expected = Object.fromEntries(ROLE_IDS.map((role) => [role, specials.includes(role) ? 1 : 0]));
    expect(suggestRoles(players)).toEqual({ ...expected, werewolf: wolves, villager: villagers });
    expect(validateSetup(config(players))).toEqual([]);
  });
});

describe('role schema', () => {
  it('has the 10 fields for every role and no Mayor or Little Girl card', () => {
    const fields = ['id', 'name', 'team', 'description', 'nightStep', 'onlyNightOne', 'actionType', 'defaultCount', 'minPlayers', 'houseRuleNotes'];
    for (const role of Object.values(ROLES)) expect(Object.keys(role)).toEqual(fields);
    expect(ROLE_IDS).toHaveLength(15);
  });
});

describe('roles for manual adding', () => {
  const ADDED = ['wolfCub', 'apprentice', 'cursed', 'diseased'] as const;

  it('are never suggested, exist once at most and fit on the card', () => {
    for (let players = 4; players <= 30; players++) {
      expect(ADDED.map((role) => suggestRoles(players)[role])).toEqual([0, 0, 0, 0]);
    }
    for (const role of ADDED) {
      expect(codes(config(12, { [role]: 1, villager: 2 }))).toEqual([]);
      expect(validateSetup(config(12, { [role]: 2, villager: 1 }))).toEqual([{ code: 'specialCount', role }]);
      expect(ROLES[role].description.length).toBeLessThanOrEqual(76);
    }
    expect(ADDED.map((role) => ROLES[role].team)).toEqual(['wolf', 'village', 'village', 'village']);
  });

  it('counts the Wolf Cub as a wolf, also as the only one', () => {
    expect(codes(config(4, { werewolf: 0, wolfCub: 1 }))).toEqual([]);
    expect(codes(config(4, { werewolf: 1, wolfCub: 1, villager: 1 }))).toEqual(['wolvesAlreadyWin']);
  });
});

describe('setup validation', () => {
  it('accepts a manual edit and deals exactly those cards', () => {
    const edited = config(8, { hunter: 0, tanner: 1, villager: 1, elder: 1 });
    const game = createGame(edited, seededRng(1));
    if (!game.ok) throw new Error('setup rejected');
    const dealt = Object.fromEntries(ROLE_IDS.map((role) => [role, 0])) as RoleCounts;
    for (const player of game.state.players) dealt[player.role] += 1;
    expect(dealt).toEqual(edited.counts);
  });

  it.each([
    ['too few players', config(3, { seer: 0, villager: 2 }), 'playerCount'],
    ['too many players', config(31), 'playerCount'],
    ['missing card', config(8, { villager: 1 }), 'cardSum'],
    ['extra card', config(8, { villager: 3 }), 'cardSum'],
    ['two seers', config(8, { seer: 2, villager: 1 }), 'specialCount'],
    ['negative count', config(8, { seer: -1, villager: 4 }), 'specialCount'],
    ['no wolf', config(8, { werewolf: 0, villager: 4 }), 'noWolf'],
    ['wolves already win', config(8, { werewolf: 4, villager: 0 }), 'wolvesAlreadyWin'],
  ])('rejects %s', (_label, bad, code) => {
    expect(codes(bad)).toEqual([code]);
    expect(createGame(bad, seededRng(1)).ok).toBe(false);
  });

  it('rejects empty and duplicate names', () => {
    const empty = config();
    empty.names[2] = '  ';
    expect(codes(empty)).toEqual(['emptyName']);
    const duplicate = config();
    duplicate.names[2] = ' người 1 ';
    expect(codes(duplicate)).toEqual(['duplicateName']);
  });

  it('uses the chosen wolf win condition for the "already winning" check', () => {
    const wipe = config(8, { werewolf: 4, villager: 0 });
    wipe.rules.wolfWin = 'wipe';
    expect(codes(wipe)).toEqual([]);
    const nobody = config(4, { werewolf: 3, seer: 0, tanner: 1, villager: 0 });
    nobody.rules.wolfWin = 'wipe';
    expect(codes(nobody)).toEqual(['wolvesAlreadyWin']);
  });

  it.each<[keyof Timers, number, number]>([
    ['night', 15, 60],
    ['discussion', 60, 600],
    ['vote', 30, 120],
    ['fakeWait', 3, 5],
  ])('limits the %s timer', (timer, min, max) => {
    const withTimer = (value: number) => codes({ ...config(), timers: { ...defaultTimers(), [timer]: value } });
    expect(withTimer(min)).toEqual([]);
    expect(withTimer(max)).toEqual([]);
    expect(withTimer(min - 1)).toEqual(['timerRange']);
    expect(withTimer(max + 1)).toEqual(['timerRange']);
    expect(withTimer(Number.NaN)).toEqual(['timerRange']);
  });
});

describe('house rules and timers', () => {
  it('has the approved defaults', () => {
    expect(defaultRules()).toEqual({
      mayor: false,
      hunterLynch: false,
      nightLastWords: false,
      mayorSuccessor: false,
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
      wolfWin: 'parity',
      wolfBiteWolf: false,
      wolfMustBite: false,
      diseasedCub: 'block',
    });
    expect(defaultTimers()).toEqual({ night: 30, discussion: 180, vote: 60, fakeWait: 3 });
  });

  it.each<Partial<HouseRules>>([
    { guardSelf: false },
    { guardNoRepeat: false },
    { witchHideVictim: true },
    { witchSkipEmpty: true },
    { witchSelfHeal: 'off' },
    { witchSelfHeal: 'first' },
    { witchBothPotions: false },
    { fool: 'noMayor' },
    { fool: 'win' },
    { tanner: 'side' },
    { elderArmour: 2 },
    { hunterAlwaysShoots: false },
    { wolfWin: 'wipe' },
  ])('keeps %o in the created game', (patch) => {
    const base = config();
    const game = createGame({ ...base, rules: { ...base.rules, ...patch } }, seededRng(1));
    expect(game.ok && game.state.config.rules).toEqual({ ...defaultRules(), ...patch });
  });

  it('keeps every timer in the created game', () => {
    const timers = { night: 45, discussion: 300, vote: 90, fakeWait: 5 };
    const game = createGame({ ...config(), timers }, seededRng(1));
    expect(game.ok && game.state.config.timers).toEqual(timers);
  });
});

describe('Thief deal', () => {
  it('leaves 2 spares, never the Thief, and always keeps a wolf in play (D1)', () => {
    const counts = config(5, { werewolf: 1, seer: 1, guard: 1, thief: 1, villager: 1 }).counts;
    const rng = seededRng(7);
    for (let i = 0; i < 500; i++) {
      const { hands, spares } = dealRoles(counts, rng);
      expect(hands).toHaveLength(5);
      expect(spares).toHaveLength(2);
      expect(spares).not.toContain('thief');
      expect(hands).toContain('thief');
      expect(hands).toContain('werewolf');
      expect([...hands, ...spares].filter((role) => role === 'villager')).toHaveLength(3);
    }
  });

  it('allows both spares to be wolves, since the Thief must then take one', () => {
    const counts = config(5, { werewolf: 2, seer: 1, guard: 0, thief: 1, villager: 1 }).counts;
    const rng = seededRng(3);
    const deals = Array.from({ length: 500 }, () => dealRoles(counts, rng));
    expect(deals.some((deal) => deal.spares.every((role) => role === 'werewolf'))).toBe(true);
    for (const { hands, spares } of deals) {
      expect(hands.includes('werewolf') || spares.every((role) => role === 'werewolf')).toBe(true);
    }
  });

  it.each([
    ['only wolf', { werewolf: 0, wolfCub: 1, seer: 1, guard: 1, thief: 1, villager: 1 }],
    ['second wolf', { werewolf: 1, wolfCub: 1, seer: 1, guard: 0, thief: 1, villager: 1 }],
  ])('keeps a wolf in play with the Wolf Cub as %s', (_label, patch) => {
    const { counts } = config(5, patch);
    const isWolf = (role: RoleId) => role === 'werewolf' || role === 'wolfCub';
    const rng = seededRng(11);
    const deals = Array.from({ length: 500 }, () => dealRoles(counts, rng));
    for (const { hands, spares } of deals) expect(hands.some(isWolf) || spares.every(isWolf)).toBe(true);
    // The Cub alone in the hands is enough, and a pair of spares may be one wolf of each kind.
    if (patch.werewolf === 1) {
      expect(deals.some(({ hands }) => hands.includes('wolfCub') && !hands.includes('werewolf'))).toBe(true);
      expect(deals.some(({ spares }) => spares.every(isWolf))).toBe(true);
    }
  });

  it('has no spares without a Thief', () => {
    expect(dealRoles(suggestRoles(8), seededRng(1)).spares).toEqual([]);
  });
});
