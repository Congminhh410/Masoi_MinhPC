// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { roomView, seatView } from '../server/views';
import { App } from '../src/App';
import { ROLES, ROLE_IDS, defaultRules, defaultTimers, isWolfRole, validateSetup } from '../src/engine';
import type { DeathCause, HouseRules, NightChoice, PlayerId, RoleCounts, RoleId } from '../src/engine';
import type { RoomRequest, SeatAction } from '../src/online/protocol';
import { SITUATIONS, cleanOptions, practiceProblem, situationsFor } from '../src/practice/situations';
import type { PracticeProblem, SituationId } from '../src/practice/situations';
import { godView, ownCheck, situationFacts } from '../src/practice/insight';
import { comingSteps, stepOf } from '../src/practice/steps';
import type { Step, StepId } from '../src/practice/steps';
import { createTable, defaultOptions } from '../src/practice/table';
import type { PracticeOptions, PracticeSetup, PracticeTable, SeatMove } from '../src/practice/table';
import { OnlineGame } from '../src/ui/online/OnlineGame';
import { packState, readPack } from '../src/ui/online/nightTurn';
import { seededRng } from './helpers';

interface Wanted {
  players?: number;
  role: RoleId;
  /** Beside the role of the user and the wolves. The rest are villagers. */
  cards?: RoleId[];
  wolves?: number;
  rules?: Partial<HouseRules>;
  options?: Partial<PracticeOptions>;
}

/** `wolves` counts every wolf card, the Cub included. */
function setupOf({ players = 8, role, cards = [], wolves = 2, rules, options }: Wanted): PracticeSetup {
  const counts = Object.fromEntries(ROLE_IDS.map((id) => [id, 0])) as RoleCounts;
  for (const id of new Set([role, ...cards])) counts[id] += 1;
  counts.werewolf = Math.max(0, wolves - counts.wolfCub);
  counts.villager = 0;
  counts.villager = players - ROLE_IDS.reduce((sum, id) => sum + counts[id], 0);
  return {
    config: {
      names: Array.from({ length: players }, (_, i) => `P${i}`),
      counts,
      rules: { ...defaultRules(), ...rules },
      timers: defaultTimers(),
    },
    avatars: Array.from({ length: players }, (_, i) => i % 12),
    role,
    options: cleanOptions({ ...defaultOptions(), ...options }, role, { counts, rules: { ...defaultRules(), ...rules } }),
  };
}

const gameOf = (table: PracticeTable) => table.room().game!;
const deadOf = (table: PracticeTable) => gameOf(table).players.filter(({ alive }) => !alive).map(({ id }) => id);
const seatWith = (table: PracticeTable, role: RoleId) => gameOf(table).players.find((player) => player.dealtRole === role)!.id;

describe('prepared situations', () => {
  const RULES: Partial<HouseRules>[] = [
    {},
    { mayor: true },
    { mayor: true, mayorSuccessor: true, nightLastWords: true },
    { wolfWin: 'wipe' },
    { witchBothPotions: false },
    { witchHideVictim: true, witchSkipEmpty: true, witchSelfHeal: 'off', guardSelf: false, hunterLynch: true },
    { fool: 'win' },
    { fool: 'noMayor', elderArmour: 2 },
    { wolfBiteWolf: true, wolfMustBite: true, diseasedCub: 'cubOnly' },
  ];
  const NEEDED: Partial<Record<SituationId, RoleId[]>> = {
    cubDead: ['wolfCub'],
    twoBites: ['wolfCub', 'guard'],
    diseasedBitten: ['diseased'],
    seerDead: ['seer'],
  };

  /** What must be true at the start, beside the phase and the deaths. */
  function expectSituation(table: PracticeTable, id: SituationId, setup: PracticeSetup) {
    const game = gameOf(table);
    const me = game.players[0]!;
    const { startWith } = setup.options;
    const dead = deadOf(table);
    const at = (phase: string, night: number) => expect([game.phase, game.night]).toEqual([phase, night]);
    switch (id) {
      case 'night1':
        at('night', 1);
        expect(dead).toEqual([]);
        break;
      case 'justDied': {
        const hanged = isWolfRole(setup.role) || setup.role === 'elder' || setup.role === 'cursed';
        at(hanged ? 'result' : 'dawn', 1);
        expect(dead).toEqual([0]);
        break;
      }
      case 'mayor':
        at('discussion', 1);
        expect(game.mayorId).toBe(0);
        expect(dead).toEqual([]);
        break;
      case 'cubDead':
      case 'twoBites':
        at('night', 2);
        expect(game.biteLimit).toBe(2);
        expect(dead).toEqual([seatWith(table, 'wolfCub')]);
        break;
      case 'diseasedBitten':
        at('night', 2);
        expect(game.biteLimit).toBe(0);
        expect(dead).toEqual([seatWith(table, 'diseased')]);
        break;
      case 'seerChecked': {
        at('night', 2);
        expect(dead).toEqual([]);
        const isWolf = isWolfRole(game.players[startWith]!.role);
        expect(game.log).toContainEqual({ key: 'inspected', params: { id: startWith, isWolf }, visibility: 'secret' });
        expect(table.note).toEqual({ start: id, seats: [startWith], isWolf });
        break;
      }
      case 'seerDead':
        at('night', 2);
        expect([me.role, me.changedNight]).toEqual(['seer', 2]);
        expect(dead).toEqual([seatWith(table, 'seer')]);
        break;
      case 'guarded':
        at('night', 2);
        expect(game.lastGuarded).toBe(startWith);
        expect(dead).toEqual([]);
        break;
      case 'usedHeal':
        at('night', 2);
        expect([game.healLeft, game.poisonLeft]).toEqual([false, true]);
        expect(dead).toEqual([]);
        break;
      case 'usedPoison':
        at('night', 2);
        expect([game.healLeft, game.poisonLeft]).toEqual([true, false]);
        expect(dead).toHaveLength(1);
        break;
      case 'usedBoth':
        at('night', setup.config.rules.witchBothPotions ? 2 : 3);
        expect([game.healLeft, game.poisonLeft]).toEqual([false, false]);
        expect(dead).toHaveLength(1);
        break;
      case 'noHeal':
      case 'noPoison':
      case 'noPotions':
        at('night', 1);
        expect([game.healLeft, game.poisonLeft]).toEqual([id === 'noPoison', id === 'noHeal']);
        expect(dead).toEqual([]);
        break;
      case 'hunterAimed':
        at('night', 2);
        expect(game.hunterPick).toBe(startWith);
        expect(table.room().drafts[0]).toEqual({ type: 'night', choice: { kind: 'hunter', target: startWith } });
        expect(dead).toEqual([]);
        break;
      case 'elderBitten':
        at('night', 2);
        expect(me.armour).toBe(setup.config.rules.elderArmour - 1);
        expect(dead).toEqual([]);
        break;
      case 'foolShown':
        at('night', 2);
        expect([me.revealed, me.canVote]).toEqual([true, setup.config.rules.fool === 'noMayor']);
        expect(dead).toEqual([]);
        break;
      case 'spareWolves0':
      case 'spareWolves1':
      case 'spareWolves2':
        at('night', 1);
        expect(game.spares).toHaveLength(2);
        expect(game.spares.filter(isWolfRole)).toHaveLength(Number(id.at(-1)));
        expect(game.players.filter(({ role }) => isWolfRole(role)).length + Number(id.at(-1))).toBe(
          setup.config.counts.werewolf + setup.config.counts.wolfCub,
        );
        expect(game.log).toContainEqual({ key: 'spareCards', params: { roles: game.spares }, visibility: 'secret' });
        break;
      case 'turned':
        at('night', 2);
        expect([me.role, me.changedNight]).toEqual(['werewolf', 2]);
        expect(dead).toEqual([]);
        break;
      case 'pairVillage':
      case 'pairWolf': {
        at('night', 2);
        const lovers = game.players.filter(({ loverId }) => loverId !== null);
        expect(lovers.map((player) => player.id)).not.toContain(0);
        expect(lovers.map(({ role }) => ROLES[role].team).sort()).toEqual(['village', id === 'pairWolf' ? 'wolf' : 'village']);
        expect(dead).toEqual([]);
        break;
      }
    }
    if (id !== 'justDied') expect(me.alive).toBe(true);
    if (id !== 'seerDead' && id !== 'turned') expect(me.role).toBe(setup.role);
  }

  /** Each refusal must be true. The deck always has the cards that the situation needs, a Cupid too when there is a couple. */
  function expectRefusal(problem: PracticeProblem, id: SituationId, { role, config, options }: PracticeSetup, wolves: number) {
    const { rules, counts } = config;
    const players = config.names.length;
    const context = JSON.stringify({ problem, id, role, counts, rules, options });
    const others = players - wolves;
    /** Without the user. */
    const villagers = others - counts.tanner - 1;
    const wolvesInSpares = id.startsWith('spareWolves') ? Number(id.at(-1)) : 0;
    const noDeal =
      (id === 'pairVillage' && villagers < 2) ||
      (id === 'pairWolf' && villagers < 1) ||
      (options.couple === 'meWolf' && wolves === wolvesInSpares);
    const checks: Partial<Record<PracticeProblem, boolean>> = {
      roleMissing: counts[role] === 0,
      mayorOff: id === 'mayor' && !rules.mayor,
      guardSelf: id === 'guarded' && options.startWith === 0 && !rules.guardSelf,
      fewWolves: wolves < 2,
      gameOver: rules.wolfWin === 'wipe' ? others - counts.tanner <= 1 : wolves >= others - 1,
      coupleYou: id === 'justDied',
      coupleWolf: wolves - (isWolfRole(role) ? 1 : 0) - (id === 'cubDead' ? 1 : 0) < 1,
      foolWins: id === 'foolShown' && rules.fool === 'win',
      turnedWins: id === 'turned' && (rules.wolfWin === 'wipe' ? villagers === 0 : players <= 2 * wolves + 2),
      // Hardly anybody but wolves around the user, or no two cards for the couple.
      noDeal: noDeal || (rules.wolfWin === 'wipe' && others <= 2),
    };
    expect(checks[problem], context).toBe(true);
  }

  it.each(SITUATIONS.map(({ id }) => id))('%s is reached by the rules, or refused', (id) => {
    let reached = 0;
    let seed = 0;
    let combination = 0;
    const situation = SITUATIONS.find((entry) => entry.id === id)!;
    for (const players of [4, 5, 6, 8, 9, 12, 30]) {
      for (const role of situation.roles ?? ROLE_IDS) {
        for (const extra of [[], ['thief', 'cupid'], ['hunter', 'tanner']] as RoleId[][]) {
          for (const wolves of new Set([1, 2, Math.ceil(players / 2) - 1, players - 1])) {
            combination += 1;
            // The situations of all roles have fifteen times as many cases: one set of rules for each deck is enough.
            for (const rules of situation.roles ? RULES : [RULES[combination % RULES.length]!]) {
              for (const couple of extra.includes('cupid') ? (['random', 'meVillage', 'meWolf', 'withoutMe'] as const) : (['random'] as const)) {
                const setup = setupOf({
                  players,
                  role,
                  cards: [...(NEEDED[id] ?? []), ...extra],
                  wolves,
                  rules,
                  options: { start: id, couple, startWith: id === 'guarded' && seed % 2 === 0 ? 0 : 2 },
                });
                seed += 1;
                if (validateSetup(setup.config).length > 0) {
                  expect(practiceProblem(setup)).toBe('setup');
                  continue;
                }
                const problem = practiceProblem(setup);
                if (problem !== null) {
                  expectRefusal(problem, id, setup, wolves);
                  continue;
                }
                const table = createTable(setup, seededRng(seed));
                expectSituation(table, id, setup);
                reached += 1;
              }
            }
          }
        }
      }
    }
    expect(reached).toBeGreaterThan(20);
  }, 120_000);

  it('offers each role the common situations and its own', () => {
    const own = (role: RoleId) => situationsFor(role).map(({ id }) => id).slice(3);
    expect(situationsFor('villager').map(({ id }) => id)).toEqual(['night1', 'justDied', 'mayor']);
    expect(own('werewolf')).toEqual(['cubDead', 'diseasedBitten']);
    expect(own('seer')).toEqual(['seerChecked']);
    expect(own('apprentice')).toEqual(['seerDead']);
    expect(own('guard')).toEqual(['guarded']);
    expect(own('witch')).toEqual(['usedHeal', 'usedPoison', 'usedBoth', 'twoBites', 'noHeal', 'noPoison', 'noPotions']);
    expect(own('hunter')).toEqual(['hunterAimed']);
    expect(own('elder')).toEqual(['elderBitten']);
    expect(own('fool')).toEqual(['foolShown']);
    expect(own('thief')).toEqual(['spareWolves0', 'spareWolves1', 'spareWolves2']);
    expect(own('cursed')).toEqual(['turned']);
    expect(own('cupid')).toEqual(['pairVillage', 'pairWolf']);
    expect(own('wolfCub')).toEqual([]);
  });
});

const start = (wanted: Wanted, seed = 1) => createTable(setupOf(wanted), seededRng(seed));
const send = (table: PracticeTable, action: SeatAction) =>
  table.send({ op: 'act', code: '', step: table.room().step, action });
const confirm = (table: PracticeTable, choice: NightChoice) => send(table, { type: 'night', choice });
const lastLog = (table: PracticeTable, key: string) => gameOf(table).log.findLast((entry) => entry.key === key)?.params;
const roundOf = (table: PracticeTable) => gameOf(table).rounds[gameOf(table).roundIndex];
const isWolfSeat = (table: PracticeTable, id: PlayerId) => isWolfRole(gameOf(table).players[id]!.role);
const biteable = (table: PracticeTable) => gameOf(table).players.filter(({ id, alive }) => alive && !isWolfSeat(table, id)).map(({ id }) => id);
const mateOf = (table: PracticeTable) => gameOf(table).players.find(({ id }) => id > 0 && isWolfSeat(table, id))!.id;

/** Presses "Qua bước" until the phase is reached. */
function goTo(table: PracticeTable, phase: string) {
  for (let i = 0; gameOf(table).phase !== phase; i++) {
    expect(i, `never came to ${phase}`).toBeLessThan(40);
    table.nextStep();
  }
}

/** Runs the check with several random sources. */
const forSeeds = (check: (seed: number) => void, count = 25) => Array.from({ length: count }, (_, i) => check(i + 1));

describe('options of the night', () => {
  it('the wolves aim at whom the option names', () => {
    forSeeds((seed) => {
      const bitten = (target: PracticeOptions['target']) => {
        const table = start({ role: 'villager', options: { target } }, seed);
        table.nextStep();
        return (lastLog(table, 'wolvesChose')!.ids as PlayerId[])[0];
      };
      expect(bitten('me')).toBe(0);
      expect(bitten('notMe')).not.toBe(0);
      expect(bitten(5)).toBe(5);
    });
  });

  it('a named target who is dead is replaced by a random one', () => {
    const table = start({ role: 'seer', cards: [], wolves: 1, options: { target: 3, votes: 'tie' } });
    table.nextStep();
    expect(deadOf(table)).toEqual([3]);
    goTo(table, 'night');
    table.nextStep();
    expect(deadOf(table)).toHaveLength(2);
  });

  it('the Guard covers the victim when asked to, two nights in a row only if the rules allow it', () => {
    forSeeds((seed) => {
      const table = start({ role: 'villager', cards: ['guard'], options: { target: 'me', guard: 'cover', votes: 'tie' } }, seed);
      table.nextStep();
      expect(lastLog(table, 'guarded')).toEqual({ id: 0 });
      expect(deadOf(table)).toEqual([]);
      goTo(table, 'night');
      table.nextStep();
      expect(deadOf(table)).toContain(0);
    });
  });

  it('the Witch does what the option says', () => {
    forSeeds((seed) => {
      const night = (witch: PracticeOptions['witch']) => {
        const table = start({ role: 'villager', cards: ['witch'], options: { target: 5, witch } }, seed);
        table.nextStep();
        table.nextStep();
        expect(gameOf(table).phase).toBe('dawn');
        return [deadOf(table), gameOf(table).healLeft, gameOf(table).poisonLeft];
      };
      expect(night('none')).toEqual([[5], true, true]);
      expect(night('heal')).toEqual([[], false, true]);
      expect(night('poisonMe')).toEqual([[0, 5], true, false]);
    });
  });

  it('the Cupid makes the wanted couple', () => {
    forSeeds((seed) => {
      /** The role of the user's lover, null without one. */
      const partner = (couple: PracticeOptions['couple'], role: RoleId = 'villager') => {
        const table = start({ role, cards: ['cupid', 'thief', 'tanner'], options: { couple } }, seed);
        while (roundOf(table) !== 'main') table.nextStep();
        const { players } = gameOf(table);
        expect(players.filter(({ loverId }) => loverId !== null)).toHaveLength(2);
        const { loverId } = players[0]!;
        return loverId === null ? null : players[loverId]!.role;
      };
      expect(partner('withoutMe')).toBeNull();
      expect(partner('meWolf')).toBe('werewolf');
      expect(partner('meWolf', 'werewolf')).toBe('werewolf');
      expect(['villager', 'cupid', 'thief']).toContain(partner('meVillage'));
    });
  });

  it('mates follow the pick at once, and the pack can confirm', () => {
    const table = start({ role: 'werewolf', wolves: 3, players: 9 });
    const [a, b] = biteable(table);
    expect(table.room().wolfPicks).toEqual({});
    send(table, { type: 'wolfPick', targets: [a!] });
    expect(Object.values(table.room().wolfPicks)).toEqual([[a], [a], [a]]);
    send(table, { type: 'wolfPick', targets: [b!] });
    expect(Object.values(table.room().wolfPicks)).toEqual([[b], [b], [b]]);
    expect(confirm(table, { kind: 'wolf', targets: [b!] })).toEqual({ ok: true });
    table.nextStep();
    expect(lastLog(table, 'wolvesChose')).toEqual({ ids: [b] });
  });

  it('mates who differ or stay silent are not bound by what the user confirms', () => {
    forSeeds((seed) => {
      const table = start({ role: 'wolfCub', wolves: 3, players: 9, options: { mates: 'differ' } }, seed);
      const mates = () => Object.entries(table.room().wolfPicks).filter(([id]) => id !== '0').map(([, picks]) => picks);
      expect(mates()[0]).toHaveLength(1);
      for (const target of biteable(table)) {
        send(table, { type: 'wolfPick', targets: [target] });
        expect(mates()).toHaveLength(2);
        expect(mates()[0]).toEqual(mates()[1]);
        expect(mates()[0]).not.toContain(target);
        expect(confirm(table, { kind: 'wolf', targets: [target] })).toEqual({ ok: true });
      }
      // Two against one.
      const wanted = mates()[0];
      table.nextStep();
      expect(lastLog(table, 'wolvesChose')).toEqual({ ids: wanted });

      const silent = start({ role: 'werewolf', options: { mates: 'silent' } }, seed);
      const [target] = biteable(silent);
      expect(confirm(silent, { kind: 'wolf', targets: [target!] })).toEqual({ ok: true });
      expect(silent.room().wolfPicks).toEqual({ 0: [target] });
      silent.nextStep();
      expect(lastLog(silent, 'wolvesChose')).toEqual({ ids: [target] });
    });
  });

  it('mates agree to bite a wolf, refuse, or draw once per step', () => {
    const rules = { wolfBiteWolf: true };
    const pack = (table: PracticeTable) => gameOf(table).players.filter(({ id }) => isWolfSeat(table, id)).map(({ id }) => id);
    const bite = (matesOnWolf: PracticeOptions['matesOnWolf'], isConfirmed: boolean, seed: number) => {
      const table = start({ role: 'werewolf', wolves: 3, players: 12, rules, options: { matesOnWolf } }, seed);
      const mate = pack(table)[1]!;
      send(table, { type: 'wolfPick', targets: [mate] });
      const picks = JSON.stringify(table.room().wolfPicks);
      send(table, { type: 'wolfPick', targets: null });
      send(table, { type: 'wolfPick', targets: [mate] });
      expect(JSON.stringify(table.room().wolfPicks)).toBe(picks);
      if (isConfirmed) confirm(table, { kind: 'wolf', targets: [mate] });
      table.nextStep();
      const chosen = gameOf(table).log.findLast(({ key }) => key === 'wolvesChose')?.params.ids;
      expect([undefined, JSON.stringify([mate])]).toContain(chosen && JSON.stringify(chosen));
      return chosen !== undefined;
    };
    const drawn = new Set<boolean>();
    forSeeds((seed) => {
      expect([bite('agree', true, seed), bite('refuse', true, seed)]).toEqual([true, false]);
      // Without the confirmation of the user the pack is not complete.
      expect(bite('agree', false, seed)).toBe(false);
      drawn.add(bite('random', true, seed));
    });
    expect(drawn.size).toBe(2);
  });

  it('forces a wolf only with the rule, and a bite when there must be one', () => {
    forSeeds((seed) => {
      for (const role of ['werewolf', 'villager'] as const) {
        const force = (rules: Partial<HouseRules>, bites: (wolf: PlayerId) => PlayerId[]) => {
          const table = start({ role, wolves: 3, players: 12, rules }, seed);
          const wolf = gameOf(table).players.findLast(({ id }) => isWolfSeat(table, id))!.id;
          table.forceVictim(bites(wolf));
          table.nextStep();
          const ids = (gameOf(table).log.findLast(({ key }) => key === 'wolvesChose')?.params.ids ?? []) as PlayerId[];
          return ids.map((id) => (id === wolf ? 'forced' : isWolfSeat(table, id) ? 'wolf' : 'other'));
        };
        expect(force({ wolfBiteWolf: true }, (wolf) => [wolf])).toEqual(['forced']);
        expect(force({}, (wolf) => [wolf])).toEqual(['other']);
        expect(force({}, () => [])).toEqual([]);
        expect(force({ wolfMustBite: true, wolfBiteWolf: true }, () => [])).toEqual(['other']);
      }
    });
  });

  it('tells about the one bite that is left when the Diseased and the Wolf Cub fall together', () => {
    const table = start({ role: 'werewolf', cards: ['wolfCub', 'diseased'], wolves: 3, players: 12, rules: { diseasedCub: 'cubOnly' } });
    table.forceVictim([seatWith(table, 'diseased')]);
    const cub = seatWith(table, 'wolfCub');
    table.setOptions({ ...table.options(), votes: cub });
    expect(goToStep(table, 1, 'result', cub)).toBeNull();
    expect(situationFacts(table.room(), false)).toContainEqual({ kind: 'cubLost', tonight: false });
    expect(goToStep(table, 2, 'main')).toBeNull();
    expect(gameOf(table).biteLimit).toBe(1);
    expect(situationFacts(table.room(), false)).toContainEqual({ kind: 'cubLost', tonight: true });
  });

  it('a confirmed bite survives a change of the options and the next step', () => {
    const table = start({ role: 'werewolf' });
    const [a, b] = biteable(table);
    send(table, { type: 'wolfPick', targets: [a!] });
    confirm(table, { kind: 'wolf', targets: [a!] });
    table.setOptions({ ...table.options(), mates: 'differ', target: b! });
    expect(table.room().drafts[0]).toEqual({ type: 'night', choice: { kind: 'wolf', targets: [a] } });
    table.nextStep();
    expect(lastLog(table, 'wolvesChose')).toEqual({ ids: [a] });
    // The new option counts from the next night on.
    table.setOptions({ ...table.options(), votes: 'tie' });
    goTo(table, 'night');
    expect(table.room().wolfPicks[mateOf(table)]).toEqual([b]);
  });

  it('a pack without a pick of the user bites whom the option names, twice after the death of the Cub', () => {
    const table = start({ role: 'werewolf', cards: ['wolfCub'], wolves: 3, players: 10, options: { target: 4, start: 'cubDead' } });
    table.nextStep();
    const { ids } = lastLog(table, 'wolvesChose')!;
    expect(ids).toHaveLength(2);
    expect(ids).toContain(4);
  });

  it('after the Diseased nobody can be bitten', () => {
    const table = start({ role: 'werewolf', cards: ['diseased'], options: { start: 'diseasedBitten' } });
    expect(confirm(table, { kind: 'wolf', targets: [biteable(table)[0]!] })).toMatchObject({ ok: false });
    expect(confirm(table, { kind: 'wolf', targets: [] })).toEqual({ ok: true });
    table.nextStep();
    expect(deadOf(table)).toHaveLength(1);
  });
});

describe('the own night choice', () => {
  it('the Seer may check the same player again, or another one', () => {
    for (const target of [3, 4]) {
      const table = start({ role: 'seer', options: { start: 'seerChecked', startWith: 3 } });
      expect(send(table, { type: 'inspect', target })).toEqual({ ok: true });
      expect(gameOf(table).nightData.inspected).toBe(target);
    }
  });

  it('the Guard may not cover the same player again, unless the rules allow it', () => {
    const night2 = (guardNoRepeat: boolean, startWith: PlayerId) =>
      start({ role: 'guard', rules: { guardNoRepeat }, options: { start: 'guarded', startWith } });
    for (const seat of [0, 3]) {
      expect(confirm(night2(true, seat), { kind: 'guard', target: seat })).toEqual({ ok: false, error: 'guardRepeat' });
      expect(confirm(night2(false, seat), { kind: 'guard', target: seat })).toEqual({ ok: true });
      expect(confirm(night2(true, seat), { kind: 'guard', target: 4 })).toEqual({ ok: true });
    }
  });

  it('the Witch cannot use a potion twice', () => {
    const witch = (id: SituationId) => {
      const table = start({ role: 'witch', options: { start: id, target: 3 } });
      table.nextStep();
      expect(roundOf(table)).toBe('witch');
      return table;
    };
    const heal: NightChoice = { kind: 'witch', heal: 3, poison: null };
    const poison: NightChoice = { kind: 'witch', heal: null, poison: 3 };
    expect(confirm(witch('usedHeal'), heal)).toEqual({ ok: false, error: 'noHeal' });
    expect(confirm(witch('usedHeal'), poison)).toEqual({ ok: true });
    expect(confirm(witch('usedPoison'), poison)).toEqual({ ok: false, error: 'noPoison' });
    expect(confirm(witch('usedPoison'), heal)).toEqual({ ok: true });
    expect(confirm(witch('usedBoth'), heal)).toEqual({ ok: false, error: 'noHeal' });
    expect(confirm(witch('usedBoth'), poison)).toEqual({ ok: false, error: 'noPoison' });
  });

  it('the Witch has two victims to choose from in the night of two bites', () => {
    forSeeds((seed) => {
      const table = start({ role: 'witch', cards: ['wolfCub', 'guard'], options: { start: 'twoBites' } }, seed);
      table.nextStep();
      const { bites, guard } = gameOf(table).nightData;
      expect(bites).toHaveLength(2);
      expect(bites).not.toContain(guard);
      expect(confirm(table, { kind: 'witch', heal: bites[1]!, poison: null })).toEqual({ ok: true });
    });
  });

  it.each([
    ['off', false, false],
    ['first', true, false],
    ['always', true, true],
  ] as const)('the Witch as the victim, self-heal %s', (witchSelfHeal, first, second) => {
    const heal = (options: Partial<PracticeOptions>) => {
      const table = start({ role: 'witch', rules: { witchSelfHeal }, options: { target: 'me', ...options } });
      table.nextStep();
      const reply = confirm(table, { kind: 'witch', heal: 0, poison: null });
      table.nextStep();
      expect(gameOf(table).players[0]!.alive).toBe(reply.ok);
      return reply.ok;
    };
    expect(heal({})).toBe(first);
    expect(heal({ start: 'usedPoison' })).toBe(second);
  });
});

describe('options of the votes', () => {
  const day = (votes: PracticeOptions['votes'], seed = 1, wanted: Partial<Wanted> = {}) =>
    start({ role: 'villager', players: 10, rules: { mayor: true }, ...wanted, options: { votes, target: 'notMe', ...wanted.options } }, seed);

  it('everybody votes for the user, or for the named player', () => {
    for (const [votes, seat] of [['me', 0], [5, 5]] as const) {
      const table = day(votes, 1, { options: { target: 3 } });
      goTo(table, 'election');
      table.nextStep();
      expect(gameOf(table).mayorId).toBe(seat);
      goTo(table, 'verdict');
      expect(gameOf(table).trial!.id).toBe(seat);
      table.nextStep();
      expect(deadOf(table)).toContain(seat);
    }
  });

  it('everybody copies the vote of the user', () => {
    const table = day('follow', 1, { options: { target: 3 } });
    goTo(table, 'election');
    send(table, { type: 'ballot', target: 6 });
    table.nextStep();
    expect(gameOf(table).mayorId).toBe(6);
    goTo(table, 'vote');
    send(table, { type: 'ballot', target: 7 });
    table.nextStep();
    expect(gameOf(table).trial!.id).toBe(7);
    goTo(table, 'verdict');
    send(table, { type: 'judge', vote: 'live' });
    table.nextStep();
    expect(gameOf(table).result!.verdict).toMatchObject({ die: [], skip: [] });
    expect(deadOf(table)).toEqual([3]);
  });

  it('every vote ends in a tie, with and without a vote of the user', () => {
    forSeeds((seed) => {
      for (const vote of [true, false]) {
        for (const start of ['night1', 'mayor'] as const) {
          const table = day('tie', seed, { options: { start } });
          if (start === 'night1') {
            goTo(table, 'election');
            if (vote) send(table, { type: 'ballot', target: 0 });
            table.nextStep();
            expect(gameOf(table).result!.outcome).toEqual({ type: 'revote' });
          }
          goTo(table, 'vote');
          if (vote) send(table, { type: 'ballot', target: 4 });
          table.nextStep();
          expect(gameOf(table).result!.outcome).toEqual({ type: 'nobody', reason: 'tie' });
        }
      }
    });
  });

  it('a verdict ends in a tie as well, whatever the user votes', () => {
    forSeeds((seed) => {
      for (const vote of ['live', 'die', 'skip', null] as const) {
        for (const start of ['night1', 'mayor'] as const) {
          const table = day(5, seed, { options: { start, target: 3 } });
          goTo(table, 'verdict');
          table.setOptions({ ...table.options(), votes: 'tie' });
          if (vote) send(table, { type: 'judge', vote });
          table.nextStep();
          const { verdict, outcome } = gameOf(table).result!;
          expect(outcome).toEqual({ type: 'spared', id: 5 });
          expect(verdict!.liveVotes).toBe(verdict!.dieVotes);
          expect(verdict!.liveVotes).toBeGreaterThan(0);
        }
      }
    });
  });

  it('keeps a vote that was sent', () => {
    const table = day('me', 1, { options: { target: 3 } });
    goTo(table, 'vote');
    send(table, { type: 'ballot', target: 5 });
    table.setOptions({ ...table.options(), votes: 7 });
    table.nextStep();
    expect(gameOf(table).poll!.ballots).toContainEqual({ by: 0, to: 5 });
    expect(gameOf(table).trial!.id).toBe(7);
  });
});

describe('a table', () => {
  it('plays any deck to the end, whatever the options are', () => {
    const pick = <T,>(items: readonly T[], rng: () => number) => items[Math.floor(rng() * items.length)]!;
    forSeeds((seed) => {
      const rng = seededRng(seed);
      const setup = setupOf({
        players: pick([8, 12, 30], rng),
        role: pick(ROLE_IDS, rng),
        cards: ROLE_IDS.filter((id) => id !== 'werewolf' && id !== 'villager' && rng() < 0.4).slice(0, 5),
        rules: { mayor: rng() < 0.5, mayorSuccessor: true, nightLastWords: true, fool: pick(['noVote', 'noMayor', 'win'], rng) },
        options: { couple: pick(['random', 'meVillage', 'withoutMe'], rng) },
      });
      expect(practiceProblem(setup)).toBeNull();
      const table = createTable(setup, rng);
      for (let i = 0; gameOf(table).phase !== 'end'; i++) {
        expect(i).toBeLessThan(1000);
        const { step } = table.room();
        table.setOptions({
          ...table.options(),
          target: pick(['random', 'me', 'notMe', 3], rng),
          guard: pick(['random', 'cover'], rng),
          witch: pick(['random', 'none', 'heal', 'poisonMe'], rng),
          votes: pick(['random', 'follow', 'me', 'tie', 4], rng),
          mates: pick(['follow', 'differ', 'silent'], rng),
        });
        expect(table.room().step).toBe(step);
        table.nextStep();
        expect(table.room().step).toBeGreaterThan(step);
      }
      const { step } = table.room();
      table.nextStep();
      expect(table.room().step).toBe(step);
    }, 60);
  }, 60_000);

  it('refuses a late request, and goes on from a pause', () => {
    const table = start({ role: 'villager' });
    const { step } = table.room();
    table.nextStep();
    expect(table.send({ op: 'next', code: '', step })).toEqual({ ok: false, error: 'staleStep' });
    goTo(table, 'discussion');
    table.send({ op: 'pause', code: '', step: table.room().step, paused: true });
    expect(table.room().pausedAt).not.toBeNull();
    table.nextStep();
    expect([gameOf(table).phase, table.room().pausedAt]).toEqual(['vote', null]);
  });

  it('says why a setup cannot be played', () => {
    const problem = (wanted: Wanted) => practiceProblem(setupOf(wanted));
    expect(problem({ role: 'villager', players: 3 })).toBe('setup');
    const missing = setupOf({ role: 'villager' });
    expect(practiceProblem({ ...missing, role: 'seer' })).toBe('roleMissing');
    expect(problem({ role: 'villager', options: { start: 'mayor' } })).toBe('mayorOff');
    expect(problem({ role: 'werewolf', options: { start: 'cubDead' } })).toBe('noCub');
    expect(problem({ role: 'witch', options: { start: 'twoBites' } })).toBe('noCub');
    expect(problem({ role: 'witch', cards: ['wolfCub'], wolves: 1, options: { start: 'twoBites' } })).toBe('fewWolves');
    expect(problem({ role: 'werewolf', options: { start: 'diseasedBitten' } })).toBe('noDiseased');
    expect(problem({ role: 'apprentice', options: { start: 'seerDead' } })).toBe('noSeer');
    expect(problem({ role: 'werewolf', wolves: 1, options: { start: 'justDied' } })).toBe('fewWolves');
    expect(problem({ role: 'villager', players: 5, options: { start: 'justDied' } })).toBe('gameOver');
    expect(problem({ role: 'thief', wolves: 1, options: { start: 'spareWolves1' } })).toBe('fewWolves');
    expect(problem({ role: 'fool', rules: { fool: 'win' }, options: { start: 'foolShown' } })).toBe('foolWins');
    expect(problem({ role: 'cursed', players: 6, options: { start: 'turned' } })).toBe('turnedWins');
    expect(problem({ role: 'cursed', players: 7, options: { start: 'turned' } })).toBeNull();
    expect(problem({ role: 'cupid', players: 4, cards: ['tanner'], wolves: 1, options: { start: 'pairVillage' } })).toBe('noDeal');
    expect(problem({ role: 'guard', rules: { guardSelf: false }, options: { start: 'guarded', startWith: 0 } })).toBe('guardSelf');
    expect(problem({ role: 'villager', cards: ['cupid'], options: { start: 'justDied', couple: 'meVillage' } })).toBe('coupleYou');
    expect(problem({ role: 'werewolf', cards: ['cupid'], wolves: 1, options: { couple: 'meWolf' } })).toBe('coupleWolf');
    expect(problem({ role: 'villager', players: 4, wolves: 3, rules: { wolfWin: 'wipe' }, options: { target: 1 } })).toBe('noDeal');
  });
});

const idOf = (table: PracticeTable) => stepOf(gameOf(table)).id;
const goToStep = (table: PracticeTable, night: number, id: StepId, accused?: PlayerId | 'random') => table.jumpTo({ night, id }, accused);

describe('the preview', () => {
  /** What the game knows about the played step. */
  function expectPlayed(table: PracticeTable, before: Step, moves: SeatMove[]) {
    const game = gameOf(table);
    const choices = moves.flatMap(({ action }) => (action.type === 'night' ? [action.choice] : []));
    const find = <K extends NightChoice['kind']>(kind: K) => choices.find((choice) => choice.kind === kind) as Extract<NightChoice, { kind: K }> | undefined;
    switch (before.id) {
      case 'election':
      case 'vote': {
        const ballots = moves.map(({ seat, action }) => ({ by: seat, to: action.type === 'ballot' ? action.target : -1 }));
        expect(game.poll!.ballots.filter(({ by }) => by !== 0)).toEqual(ballots);
        break;
      }
      case 'verdict': {
        const votes = moves.map(({ seat, action }) => ({ by: seat, vote: action.type === 'judge' ? action.vote : null }));
        expect(game.trial!.votes.filter(({ by }) => by !== 0)).toEqual(votes);
        break;
      }
      case 'successor':
        if (moves.length > 0) expect(moves[0]!.action).toEqual({ type: 'heir', target: game.mayorId });
        break;
      case 'cupid':
        if (find('cupid')) expect(lastLog(table, 'lovers')).toEqual({ ids: find('cupid')!.pair });
        break;
      case 'main': {
        // The Witch is in this deck.
        const { guard, bites, hunter, inspected } = game.nightData;
        if (find('guard')) expect(guard).toBe(find('guard')!.target);
        if (find('wolf')) expect(bites).toEqual(find('wolf')!.targets);
        if (find('hunter')) expect(hunter).toBe(find('hunter')!.target);
        const check = moves.find(({ action }) => action.type === 'inspect');
        if (check) expect(check.action).toEqual({ type: 'inspect', target: inspected });
        break;
      }
      case 'witch': {
        const witch = find('witch');
        const last = game.log.slice(game.log.findLastIndex(({ key }) => key === 'nightStarted'));
        const used = (key: string) => last.find((entry) => entry.key === key)?.params.id ?? null;
        if (witch) expect([used('healed'), used('poisoned')]).toEqual([witch.heal, witch.poison]);
        break;
      }
    }
  }

  it('tells what the others do when the step ends, in every phase', () => {
    const seen = new Set<StepId>();
    forSeeds((seed) => {
      const table = start(
        {
          role: (['villager', 'werewolf', 'seer'] as const)[seed % 3]!,
          players: 14,
          wolves: 3,
          cards: ['guard', 'witch', 'hunter', 'cupid', 'thief', ...(seed % 3 === 2 ? [] : ['seer' as const])],
          rules: { mayor: true, mayorSuccessor: true },
          options: { mates: (['follow', 'differ', 'silent'] as const)[seed % 3]! },
        },
        seed,
      );
      while (gameOf(table).phase !== 'end') {
        const before = stepOf(gameOf(table));
        const { step } = table.room();
        const moves = table.preview();
        expect(table.preview()).toEqual(moves);
        expect(table.room().step).toBe(step);
        table.nextStep();
        expectPlayed(table, before, moves);
        seen.add(before.id);
      }
      expect(table.preview()).toEqual([]);
    });
    for (const id of ['thief', 'cupid', 'main', 'witch', 'election', 'vote', 'verdict', 'successor'] as const) expect(seen).toContain(id);
  });

  it('also works while the game is paused', () => {
    const table = start({ role: 'villager' });
    const moves = table.preview();
    table.send({ op: 'pause', code: '', step: table.room().step, paused: true });
    expect(table.preview()).toEqual(moves);
    expect(table.room().pausedAt).not.toBeNull();
  });
});

describe('a forced victim', () => {
  const bitesOf = (table: PracticeTable) => gameOf(table).nightData.bites;

  it('is bitten, or nobody, whatever the options say', () => {
    forSeeds((seed) => {
      for (const role of ['villager', 'werewolf'] as const) {
        for (const mates of role === 'werewolf' ? (['follow', 'differ', 'silent'] as const) : (['follow'] as const)) {
          for (const nobody of [true, false]) {
            const table = start({ role, options: { target: 'me', mates } }, seed);
            const bites = nobody ? [] : [biteable(table).at(-1)!];
            table.forceVictim(bites);
            // A choice of the user that is not confirmed does not count.
            if (role === 'werewolf') send(table, { type: 'wolfPick', targets: [biteable(table)[0]!] });
            table.nextStep();
            expect(deadOf(table)).toEqual(bites);
            expect(table.forced()).toBeNull();
            expect(table.forceProblem()).toBe('day');
          }
        }
      }
    });
  });

  it('never replaces a confirmed bite', () => {
    const table = start({ role: 'werewolf', wolves: 1 });
    const [a, b] = biteable(table);
    table.forceVictim([b!]);
    expect(confirm(table, { kind: 'wolf', targets: [a!] })).toEqual({ ok: true });
    expect(table.forceProblem()).toBe('confirmed');
    table.forceVictim([]);
    expect(table.forced()).toEqual([b]);
    table.nextStep();
    expect(deadOf(table)).toEqual([a]);
  });

  it('is the only one, even when two bites are allowed', () => {
    const table = start({ role: 'witch', cards: ['wolfCub'], options: { start: 'twoBites' } });
    table.forceVictim([biteable(table)[1]!]);
    table.nextStep();
    expect(bitesOf(table)).toEqual([biteable(table)[1]]);
  });

  it('is a random one when the wolves cannot bite that player', () => {
    forSeeds((seed) => {
      const table = start({ role: 'witch' }, seed);
      const wolf = mateOf(table);
      table.forceVictim([wolf]);
      table.nextStep();
      expect(bitesOf(table)).toHaveLength(1);
      expect(biteable(table)).toContain(bitesOf(table)[0]);
      table.forceVictim([]);
      table.forceVictim([wolf]);
      expect(biteable(table)).toContain(bitesOf(table)[0]);
    });
  });

  it('can still be changed while the Witch chooses, and taken back', () => {
    const table = start({ role: 'witch', options: { target: 3 } });
    table.nextStep();
    expect(bitesOf(table)).toEqual([3]);
    table.forceVictim([5]);
    expect(confirm(table, { kind: 'witch', heal: 3, poison: null })).toMatchObject({ ok: false });
    table.forceVictim([]);
    expect(bitesOf(table)).toEqual([]);
    table.forceVictim(null);
    expect(bitesOf(table)).toEqual([3]);
    table.forceVictim([5]);
    expect(confirm(table, { kind: 'witch', heal: 5, poison: null })).toEqual({ ok: true });
    expect(table.forceProblem()).toBe('confirmed');
    table.nextStep();
    expect(deadOf(table)).toEqual([]);
    expect(lastLog(table, 'healed')).toEqual({ id: 5 });
  });

  it('is refused after the own bite, and after the Diseased', () => {
    const wolf = start({ role: 'werewolf', cards: ['witch'] });
    wolf.nextStep();
    expect(wolf.forceProblem()).toBe('bitten');
    const sick = start({ role: 'werewolf', cards: ['diseased'], options: { start: 'diseasedBitten' } });
    expect(sick.forceProblem()).toBe('noBite');
    sick.forceVictim([biteable(sick)[0]!]);
    sick.nextStep();
    expect(deadOf(sick)).toHaveLength(1);
  });
});

describe('the step picker', () => {
  const RULES: Partial<HouseRules>[] = [
    {},
    { mayor: true, mayorSuccessor: true, nightLastWords: true },
    { wolfWin: 'wipe', hunterLynch: true, tanner: 'side' },
    { fool: 'win', witchSkipEmpty: true },
  ];

  it('lists the coming steps from the deck and the rules only', () => {
    const table = start({ role: 'villager', cards: ['thief', 'cupid', 'witch'], rules: { mayor: true } });
    const ids = () => comingSteps(gameOf(table)).map(({ night, id }) => `${id}${night}`);
    const day = ['discussion1', 'vote1', 'gallows1', 'verdict1', 'result1', 'fate1'];
    expect(ids()).toEqual(['cupid1', 'main1', 'witch1', 'dawn1', 'election1', 'electionResult1', ...day, 'main2']);
    goToStep(table, 1, 'dawn');
    expect(ids()).toEqual(['election1', 'electionResult1', ...day, 'main2', 'witch2', 'dawn2']);
  });

  it('comes to every coming step from every phase, or stops with a true reason', () => {
    let arrived = 0;
    let stopped = 0;
    for (const players of [4, 8, 30]) {
      for (const [index, rules] of RULES.entries()) {
        for (const role of players === 30 ? (['witch'] as const) : (['villager', 'werewolf'] as const)) {
          const cards: RoleId[] = players === 4 ? [] : ['thief', 'cupid', 'guard', 'tanner', 'seer', ...(role === 'witch' ? [] : ['witch' as const])];
          const table = start({ players, role, cards, wolves: { 4: 1, 8: 2, 30: 7 }[players]!, rules }, index + 1);
          for (let i = 0; i < 14 && gameOf(table).phase !== 'end'; i++) {
            const here = table.history().length - 1;
            const { game } = table.history()[here]!;
            for (const target of comingSteps(gameOf(table))) {
              const stop = table.jumpTo(target);
              const now = gameOf(table);
              if (!stop) {
                expect(stepOf(now)).toEqual(target);
                arrived += 1;
              } else {
                stopped += 1;
                const accused = now.players.find(({ name }) => name === stop.name);
                if (stop.reason === 'ended') expect(now.phase).toBe('end');
                else if (stop.reason === 'accusedDead') expect(accused!.alive).toBe(false);
                else expect([stop.reason, now.trial?.id === accused!.id]).toEqual(['notAccused', false]);
              }
              expect(table.history().at(-1)!.game).toEqual(now);
              expect(table.history().length).toBeGreaterThan(here + 1);
              table.goBack(here);
              expect(gameOf(table)).toEqual(game);
            }
            table.nextStep();
          }
        }
      }
    }
    expect(arrived).toBeGreaterThan(stopped * 5);
  }, 240_000);

  it('brings the named player to the gallows from the night, and hangs only with more votes for death', () => {
    forSeeds((seed) => {
      const table = start({ role: 'villager', players: 10, options: { target: 3, votes: 'tie' } }, seed);
      expect(table.needsAccused({ night: 1, id: 'gallows' })).toBe(true);
      expect(table.needsAccused({ night: 1, id: 'vote' })).toBe(false);
      expect(goToStep(table, 1, 'gallows', 5)).toBeNull();
      expect(gameOf(table).trial!.id).toBe(5);
      expect(table.needsAccused({ night: 1, id: 'result' })).toBe(false);
      expect(table.needsAccused({ night: 2, id: 'gallows' })).toBe(true);
      expect(goToStep(table, 1, 'verdict')).toBeNull();
      const verdict = table.history().length - 1;
      table.nextStep();
      expect(gameOf(table).result!.outcome).toEqual({ type: 'spared', id: 5 });
      const { live, die, skip, liveVotes, dieVotes } = gameOf(table).result!.verdict!;
      expect(liveVotes).toBe(dieVotes);
      expect([...live, ...die, ...skip].sort((a, b) => a - b)).toEqual([0, 1, 2, 4, 5, 6, 7, 8, 9]);
      table.goBack(verdict);
      table.setOptions({ ...table.options(), votes: 5 });
      table.nextStep();
      expect(gameOf(table).result!.outcome).toMatchObject({ type: 'lynched', id: 5 });
    });
  });

  it('draws somebody for the gallows when nobody is named', () => {
    const accused = new Set<PlayerId>();
    forSeeds((seed) => {
      const table = start({ role: 'villager' }, seed);
      expect(goToStep(table, 1, 'gallows', 'random')).toBeNull();
      accused.add(gameOf(table).trial!.id);
    });
    expect(accused.size).toBeGreaterThan(3);
  });

  it('keeps what the user has confirmed', () => {
    forSeeds((seed) => {
      const table = start({ role: 'werewolf', cards: ['witch'], options: { witch: 'none' } }, seed);
      const [a, b] = biteable(table);
      send(table, { type: 'wolfPick', targets: [a!] });
      confirm(table, { kind: 'wolf', targets: [a!] });
      expect(goToStep(table, 1, 'vote')).toBeNull();
      expect(lastLog(table, 'wolvesChose')).toEqual({ ids: [a] });
      send(table, { type: 'ballot', target: b! });
      expect(goToStep(table, 1, 'gallows', 0)).toBeNull();
      expect(gameOf(table).poll!.ballots).toContainEqual({ by: 0, to: b });
      expect(gameOf(table).trial!.id).toBe(0);
    });
  });

  it('tells why it stopped', () => {
    const dead = start({ role: 'villager', players: 10, options: { target: 3 } });
    expect(goToStep(dead, 1, 'gallows', 3)).toEqual({ reason: 'accusedDead', name: 'P3' });
    expect(idOf(dead)).toBe('dawn');
    const over = start({ role: 'tanner', players: 10, options: { target: 3, votes: 'me' } });
    expect(goToStep(over, 2, 'main')).toEqual({ reason: 'ended' });
    expect(gameOf(over).winner).toBe('tanner');
  });

  it('starts from a pause, and tells the screen once', () => {
    const table = start({ role: 'villager' });
    const listener = vi.fn();
    table.send({ op: 'pause', code: '', step: table.room().step, paused: true });
    table.subscribe(listener);
    expect(goToStep(table, 1, 'dawn')).toBeNull();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(table.room().pausedAt).toBeNull();
  });
});

describe('going back', () => {
  it('restores every step, drops what came later, and the game goes on to an end', () => {
    forSeeds((seed) => {
      const table = start(
        {
          role: (['witch', 'werewolf', 'seer'] as const)[seed % 3]!,
          players: 10,
          cards: ['cupid', 'guard', 'elder', ...(seed % 3 === 0 ? [] : ['witch' as const])],
          rules: { mayor: true, mayorSuccessor: true },
          options: { mates: 'differ' },
        },
        seed,
      );
      const finish = () => {
        for (let i = 0; gameOf(table).phase !== 'end'; i++) {
          expect(i).toBeLessThan(300);
          table.nextStep();
        }
      };
      finish();
      const played = table.history();
      expect(idOf(table)).toBe('end');
      for (let index = played.length - 1; index >= 0; index--) {
        const { step } = table.room();
        table.goBack(index);
        expect(gameOf(table)).toEqual(played[index]!.game);
        expect(table.room().drafts).toEqual(played[index]!.drafts);
        expect(table.room().step).toBe(step + 1);
        expect(table.history()).toHaveLength(index + 1);
        expect(table.send({ op: 'next', code: '', step })).toEqual({ ok: false, error: 'staleStep' });
      }
      finish();
    }, 9);
  });

  it('gives the potion, the victim and the vote back', () => {
    const table = start({ role: 'witch', options: { target: 3 } });
    table.nextStep();
    const witch = table.history().length - 1;
    confirm(table, { kind: 'witch', heal: 3, poison: 4 });
    table.nextStep();
    expect([deadOf(table), gameOf(table).healLeft, gameOf(table).poisonLeft]).toEqual([[4], false, false]);
    table.goBack(witch);
    expect([deadOf(table), gameOf(table).healLeft, gameOf(table).poisonLeft]).toEqual([[], true, true]);
    expect(table.room().drafts[0]).toBeUndefined();
    table.nextStep();
    expect(deadOf(table)).toEqual([3]);
    goToStep(table, 1, 'vote');
    const vote = table.history().length - 1;
    send(table, { type: 'ballot', target: 5 });
    table.nextStep();
    table.goBack(vote);
    expect(gameOf(table).poll!.ballots).toEqual([]);
    expect(send(table, { type: 'ballot', target: 6 })).toEqual({ ok: true });
  });

  it('forgets the forced victim', () => {
    const table = start({ role: 'villager', cards: ['cupid'] });
    table.forceVictim([]);
    table.nextStep();
    expect(table.forced()).toEqual([]);
    table.goBack(0);
    expect(table.forced()).toBeNull();
  });
});

describe('the prepared roles play by the rules', () => {
  it('the potions of the Witch', () => {
    const at = (wanted: Partial<Wanted> = {}) => {
      const table = start({ role: 'witch', ...wanted, options: { target: 3, ...wanted.options } });
      expect(goToStep(table, 1, 'witch')).toBeNull();
      const { view } = seatView(table.room(), 0);
      return { table, task: view.kind === 'night' && view.task.kind === 'witch' ? view.task : null };
    };
    const heal: NightChoice = { kind: 'witch', heal: 3, poison: null };
    const poison: NightChoice = { kind: 'witch', heal: null, poison: 4 };
    expect(confirm(at({ options: { start: 'noHeal' } }).table, heal)).toEqual({ ok: false, error: 'noHeal' });
    expect(confirm(at({ options: { start: 'noHeal' } }).table, poison)).toEqual({ ok: true });
    expect(confirm(at({ options: { start: 'noPoison' } }).table, poison)).toEqual({ ok: false, error: 'noPoison' });
    expect(confirm(at({ options: { start: 'noPoison' } }).table, heal)).toEqual({ ok: true });
    expect(confirm(at({ options: { start: 'noPotions' } }).table, heal)).toEqual({ ok: false, error: 'noHeal' });

    const { table } = at();
    expect(confirm(table, { kind: 'witch', heal: 3, poison: 4 })).toEqual({ ok: true });
    table.nextStep();
    expect(deadOf(table)).toEqual([4]);
    // Only the victims of this night.
    expect(goToStep(table, 2, 'witch')).toBeNull();
    const { view } = seatView(table.room(), 0);
    expect(view).toMatchObject({ task: { victims: gameOf(table).nightData.bites } });
    expect(gameOf(table).nightData.bites).not.toContain(4);

    expect(at({ cards: ['guard'], options: { guard: 'cover' } }).task!.victims).toEqual([]);
    expect(at({ options: { start: 'noHeal' } }).task).toMatchObject({ victims: [3], victimHidden: false });
    expect(at({ rules: { witchHideVictim: true }, options: { start: 'noHeal' } }).task).toMatchObject({ victims: [], victimHidden: true });
  });

  it.each([true, false])('the Hunter who has aimed takes the player along (always %s)', (hunterAlwaysShoots) => {
    for (const hunterLynch of [true, false]) {
      forSeeds((seed) => {
        const die = (cause: DeathCause) => {
          const table = start(
            {
              role: 'hunter',
              players: 12,
              cards: ['witch', 'cupid'],
              rules: { hunterAlwaysShoots, hunterLynch },
              options: { start: 'hunterAimed', startWith: 3, couple: cause === 'lover' ? 'meVillage' : 'withoutMe', witch: cause === 'poison' ? 'poisonMe' : 'none', votes: 'me' },
            },
            seed,
          );
          const { loverId } = gameOf(table).players[0]!;
          // The lover would be shot and mourned at once.
          if (loverId === 3) return null;
          if (cause === 'lynch') {
            table.forceVictim([]);
            expect(goToStep(table, 2, 'result', 0)).toBeNull();
          } else {
            table.forceVictim(cause === 'wolf' ? [0] : cause === 'lover' ? [loverId!] : []);
            expect(goToStep(table, 2, 'dawn')).toBeNull();
          }
          expect(gameOf(table).log).toContainEqual({ key: 'died', params: { id: 0, cause }, visibility: 'secret' });
          return deadOf(table).includes(3);
        };
        expect(die('wolf')).toBe(true);
        expect(die('poison')).toBe(hunterAlwaysShoots);
        expect([hunterAlwaysShoots, null]).toContain(die('lover'));
        expect(die('lynch')).toBe(hunterLynch);
      }, 5);
    }
  });

  it('the Elder dies as soon as the armour is gone, and on the gallows', () => {
    const elder = (elderArmour: 1 | 2) => start({ role: 'elder', players: 10, rules: { elderArmour }, options: { start: 'elderBitten', votes: 'me' } });
    const bite = (table: PracticeTable) => {
      table.forceVictim([0]);
      table.nextStep();
      return deadOf(table);
    };
    expect(bite(elder(1))).toEqual([0]);
    const strong = elder(2);
    expect(bite(strong)).toEqual([]);
    strong.setOptions({ ...strong.options(), votes: 'tie' });
    expect(goToStep(strong, 3, 'main')).toBeNull();
    expect(bite(strong)).toContain(0);
    const hanged = elder(2);
    hanged.forceVictim([]);
    expect(goToStep(hanged, 2, 'result', 0)).toBeNull();
    expect(deadOf(hanged)).toEqual([0]);
  });

  it.each(['noVote', 'noMayor'] as const)('the Fool who has shown the card, rule %s', (fool) => {
    const table = start({ role: 'fool', players: 10, rules: { fool }, options: { start: 'foolShown', votes: 'me' } });
    table.forceVictim([]);
    expect(goToStep(table, 2, 'vote')).toBeNull();
    expect(seatView(table.room(), 0).view.kind).toBe(fool === 'noVote' ? 'none' : 'ballot');
    expect(goToStep(table, 2, 'result', 0)).toBeNull();
    expect(gameOf(table).result!.outcome).toEqual({ type: 'lynched', id: 0, deaths: [0] });
  });

  it('the Thief has to swap only when both spare cards are wolves', () => {
    for (const start_ of ['spareWolves0', 'spareWolves1', 'spareWolves2'] as const) {
      const table = start({ role: 'thief', wolves: 3, players: 10, options: { start: start_ } });
      const forced = start_ === 'spareWolves2';
      expect(confirm(table, { kind: 'thief', card: null })).toEqual(forced ? { ok: false, error: 'thiefForced' } : { ok: true });
      expect(confirm(table, { kind: 'thief', card: 0 })).toEqual({ ok: true });
      const [card] = gameOf(table).spares;
      table.nextStep();
      expect(gameOf(table).players[0]!.role).toBe(card);
      expect(seatView(table.room(), 0).view).toMatchObject({ task: { kind: isWolfRole(card!) ? 'wolf' : 'idle' } });
    }
  });

  it('the turned Cursed hunts with the pack, and nothing public tells it', () => {
    const table = start({ role: 'cursed', players: 10, options: { target: 'me' } });
    table.nextStep();
    expect(gameOf(table).players[0]).toMatchObject({ role: 'cursed', turned: true });
    const views = [table.room()];
    while (gameOf(table).night === 1) {
      table.nextStep();
      views.push(table.room());
    }
    for (const room of views) {
      const text = JSON.stringify(roomView(room));
      expect(text).not.toContain('cursedTurned');
      expect(text).not.toContain('turned');
      if (room.game!.phase === 'verdict' || room.game!.phase === 'vote') {
        const { view } = seatView(room, 0);
        expect(view).toMatchObject({ weight: 1 });
      }
    }

    const ready = start({ role: 'cursed', players: 10, options: { start: 'turned' } });
    const publicGame = roomView(ready.room()).game!;
    expect(publicGame.players[0]).toEqual({ id: 0, name: 'P0', alive: true, canVote: true, isMayor: false, shownRole: null });
    expect(publicGame.log.every(({ visibility }) => visibility === 'public')).toBe(true);
    const mates = gameOf(ready).players.filter(({ id }) => id > 0 && isWolfSeat(ready, id)).map(({ id }) => id);
    expect(seatView(ready.room(), 0).view).toMatchObject({ task: { kind: 'wolf', pack: mates, isNew: true } });
    const [victim] = biteable(ready);
    send(ready, { type: 'wolfPick', targets: [victim!] });
    expect(seatView(ready.room(), 0).packVotes!.map(({ by, targets }) => [by, targets])).toEqual([0, ...mates].map((id) => [id, [victim]]));
    expect(confirm(ready, { kind: 'wolf', targets: [victim!] })).toEqual({ ok: true });
    ready.nextStep();
    expect(deadOf(ready)).toEqual([victim]);
  });

  it('both couples of the Cupid die together', () => {
    forSeeds((seed) => {
      for (const id of ['pairVillage', 'pairWolf'] as const) {
        const table = start({ role: 'cupid', players: 10, options: { start: id } }, seed);
        const [a, b] = table.note!.seats as [PlayerId, PlayerId];
        table.forceVictim([a]);
        table.nextStep();
        expect(deadOf(table)).toEqual([a, b].sort((x, y) => x - y));
        table.goBack(0);
        table.setOptions({ ...table.options(), votes: b });
        table.forceVictim([]);
        expect(goToStep(table, 2, 'result', b)).toBeNull();
        expect(deadOf(table)).toEqual([a, b].sort((x, y) => x - y));
      }
    }, 5);
  });

  it('the hanged Tanner ends the game, or wins beside', () => {
    const hang = (tanner: 'end' | 'side') => {
      const table = start({ role: 'tanner', players: 10, rules: { tanner }, options: { target: 'notMe', votes: 'me' } });
      expect(goToStep(table, 1, 'verdict', 0)).toBeNull();
      table.nextStep();
      if (tanner === 'side') {
        // The count, then the fate.
        expect(gameOf(table).result!.stage).toBe('count');
        table.nextStep();
        expect(gameOf(table).result!.stage).toBe('fate');
        table.nextStep();
      }
      return gameOf(table);
    };
    expect(hang('end')).toMatchObject({ phase: 'end', winner: 'tanner' });
    expect(hang('side')).toMatchObject({ phase: 'night', night: 2, sideWinners: [0] });
  });

  it('the bitten Diseased blocks the next night', () => {
    const table = start({ role: 'diseased', players: 10, options: { target: 'me' } });
    expect(goToStep(table, 2, 'main')).toBeNull();
    expect([gameOf(table).biteLimit, deadOf(table).includes(0)]).toEqual([0, true]);
    expect(table.forceProblem()).toBe('noBite');
  });

  it('a Villager wins with the village once the wolves are hanged', () => {
    const table = start({ role: 'villager', players: 10 });
    for (const night of [1, 2]) {
      table.forceVictim([]);
      const wolf = gameOf(table).players.find(({ id, alive }) => alive && isWolfSeat(table, id))!.id;
      table.setOptions({ ...table.options(), votes: wolf });
      // The last hanging ends the game at once, so there is no result to stop at.
      if (night === 1) expect(goToStep(table, night, 'result', wolf)).toBeNull();
      else expect(goToStep(table, night, 'result', wolf)).toEqual({ reason: 'ended' });
    }
    expect(gameOf(table)).toMatchObject({ phase: 'end', winner: 'village' });
    expect(roomView(table.room()).game!.ending!.players[0]!.won).toBe(true);
  });
});

describe('what the person who practises may see', () => {
  const see = (table: PracticeTable) => godView(table.room(), table.preview());
  const facts = (table: PracticeTable, all = false) => situationFacts(table.room(), all);

  it('shows the aim, the choices and the causes of the night', () => {
    const table = start({ role: 'villager', cards: ['guard', 'seer', 'hunter', 'witch', 'cupid'], players: 12, options: { witch: 'poisonMe', votes: 'tie' } });
    expect(see(table).order).toEqual(
      (['cupid', 'guard', 'wolf', 'seer', 'hunter', 'witch'] as const).map((worker) => ({ worker, now: worker === 'cupid' })),
    );
    table.nextStep();
    table.forceVictim([5]);
    const main = see(table);
    expect(main.seats.filter(({ aimed }) => aimed).map(({ id }) => id)).toEqual([5]);
    expect(main.choices.length).toBeGreaterThanOrEqual(5);
    expect(main.order.filter(({ now }) => now).map(({ worker }) => worker)).toEqual(['guard', 'wolf', 'seer', 'hunter']);
    table.nextStep();
    const witch = see(table);
    // The same choices, now settled, and those of the Witch.
    const bySeat = (moves: SeatMove[]) => [...moves].sort((a, b) => a.seat - b.seat);
    expect(bySeat(witch.choices.filter(({ action }) => action.type !== 'night' || action.choice.kind !== 'witch'))).toEqual(bySeat(main.choices));
    expect(witch.seats[5]!.aimed).toBe(true);
    expect(witch.choices).toContainEqual({ seat: seatWith(table, 'witch'), action: { type: 'night', choice: { kind: 'witch', heal: null, poison: 0 } } });
    table.nextStep();
    const dawn = see(table);
    expect(dawn.deaths).toContainEqual({ id: 0, cause: 'poison' });
    expect(dawn.seats[0]).toMatchObject({ alive: false, cause: 'poison' });
    expect(dawn.seats.some(({ aimed }) => aimed)).toBe(false);
    expect(goToStep(table, 1, 'vote')).toBeNull();
    const ballots = see(table).ballots;
    expect(ballots).toHaveLength(gameOf(table).poll!.voters.length);
    table.nextStep();
    expect(see(table).ballots).toEqual(ballots);
  });

  it('tells the situation of the own role', () => {
    expect(facts(start({ role: 'witch', options: { start: 'noPoison' } }))).toEqual([{ kind: 'potions', heal: true, poison: false }]);
    expect(facts(start({ role: 'guard', options: { start: 'guarded', startWith: 3 } }))).toEqual([{ kind: 'covered', id: 3 }]);
    expect(facts(start({ role: 'hunter', options: { start: 'hunterAimed', startWith: 3 } }))).toEqual([{ kind: 'aimed', id: 3 }]);
    expect(facts(start({ role: 'elder', options: { start: 'elderBitten' } }))).toEqual([{ kind: 'armour', left: 0 }]);
    expect(facts(start({ role: 'fool', options: { start: 'foolShown' } }))).toEqual([{ kind: 'foolShown', canVote: false }]);
    expect(facts(start({ role: 'cursed', players: 10, options: { start: 'turned' } }))).toEqual([{ kind: 'becameWolf' }, { kind: 'wolves', count: 3 }]);
    expect(facts(start({ role: 'werewolf', cards: ['wolfCub'], options: { start: 'cubDead' } }))).toContainEqual({ kind: 'double', tonight: true });
    expect(facts(start({ role: 'werewolf', cards: ['diseased'], options: { start: 'diseasedBitten' } }))).toContainEqual({ kind: 'blocked', tonight: true });
  });

  it('tells about the two bites of the next night as soon as the Cub is dead, to others only on request', () => {
    for (const role of ['werewolf', 'villager'] as const) {
      const table = start({ role, cards: ['wolfCub'], players: 12, wolves: 3 });
      table.forceVictim([]);
      const cub = seatWith(table, 'wolfCub');
      table.setOptions({ ...table.options(), votes: cub });
      expect(goToStep(table, 1, 'result', cub)).toBeNull();
      const double = { kind: 'double', tonight: false };
      expect(facts(table, true)).toContainEqual(double);
      if (role === 'werewolf') expect(facts(table)).toContainEqual(double);
      else expect(facts(table)).toEqual([]);
    }
  });

  it('does not tell a bitten Cursed before the next night', () => {
    const table = start({ role: 'cursed', players: 10, options: { target: 'me' } });
    table.nextStep();
    expect(facts(table)).toEqual([]);
    expect(see(table).seats[0]!.turned).toBe(true);
  });

  it('remembers the check of the Seer right through a jump and a rewind', () => {
    const table = start({ role: 'seer', options: { target: 3 } });
    send(table, { type: 'inspect', target: 4 });
    const isWolf = isWolfSeat(table, 4);
    expect(goToStep(table, 1, 'vote')).toBeNull();
    expect(ownCheck(gameOf(table))).toEqual({ id: 4, isWolf });
    expect(facts(table)).toEqual([{ kind: 'checks', checks: [{ id: 4, isWolf }] }]);
    table.goBack(0);
    expect(ownCheck(gameOf(table))).toBeNull();
    const checked = start({ role: 'seer', options: { start: 'seerChecked', startWith: 3 } });
    expect(ownCheck(gameOf(checked))).toBeNull();
    expect(facts(checked)).toMatchObject([{ checks: [{ id: 3 }] }]);
  });

  it('keeps the checks of the next Seer from a dead one', () => {
    const table = start({ role: 'seer', players: 12, cards: ['apprentice'], options: { target: 'me' } });
    send(table, { type: 'inspect', target: 4 });
    table.nextStep();
    expect(ownCheck(gameOf(table))).toMatchObject({ id: 4 });
    table.setOptions({ ...table.options(), votes: 'tie' });
    expect(goToStep(table, 2, 'dawn')).toBeNull();
    expect(gameOf(table).log.filter(({ key }) => key === 'inspected')).toHaveLength(2);
    expect(ownCheck(gameOf(table))).toBeNull();
    expect(facts(table)).toMatchObject([{ checks: [{ id: 4 }] }]);
  });

  it('reads the state of the pack', () => {
    const state = (mine: PlayerId[] | null, ...mates: (PlayerId[] | null)[]) => {
      const votes = mates.flatMap((targets, i) => (targets ? [{ by: i + 1, targets, confirmed: false }] : []));
      return packState(readPack(votes, mates.map((_, i) => i + 1), 0, mine, 2), mine);
    };
    expect(state(null, null)).toBe('empty');
    expect(state(null, [5], [5])).toBe('empty');
    expect(state([5], [6], [5])).toBe('split');
    expect(state([5], [6], null)).toBe('split');
    expect(state([5], [], [5])).toBe('split');
    expect(state([5, 6], [5], [5])).toBe('split');
    expect(state([5], null, [5])).toBe('wait');
    expect(state([5, 6], [6, 5])).toBe('ok');
    expect(state([], [], [])).toBe('ok');
  });
});

describe('the practice screens', () => {
  const TAP_GUARD = 400;
  const MIN_BUSY = 700;
  let request: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Element.prototype, 'setPointerCapture').mockImplementation(() => undefined);
    localStorage.clear();
    request = vi.fn();
    vi.stubGlobal('fetch', request);
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  const find = (name: string | RegExp) => screen.queryByRole<HTMLButtonElement>('button', { name });
  const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
  const pageText = () => document.body.textContent!;
  const select = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  async function press(name: string | RegExp) {
    await wait(TAP_GUARD);
    fireEvent.click(button(name));
    await wait(0);
  }
  /** The practice files are loaded on demand. */
  async function open(seed = 5) {
    render(
      <StrictMode>
        <App rng={seededRng(seed)} />
      </StrictMode>,
    );
    await press('Phòng tập');
    await act(async () => void (await vi.dynamicImportSettled()));
    await wait(0);
  }
  const ROLE = /^Vai của bạn/;
  const LABELS = 'Hiện nhãn hành động ngoài lá bài';
  const INVALID = 'Lựa chọn không hợp lệ. Hãy chọn lại.';
  const toast = () => document.querySelector('.toast')!.textContent;

  it('plays a whole game from one seat, without the network and without a clock', async () => {
    await open();
    localStorage.setItem('ma-soi.game', 'kept');
    localStorage.setItem('ma-soi.room', 'KEPT');
    const before = { ...localStorage };
    expect(pageText()).toContain('Người chơi (8)');
    await press('Tiếp: chia vai');
    await press('Bắt đầu ván');
    expect(pageText()).toContain('Đêm 1');
    const shown = pageText();
    await wait(10 * 60_000);
    expect(pageText()).toBe(shown);
    for (let i = 0; !find('Lật lại bài'); i++) {
      expect(i).toBeLessThan(200);
      await press('Qua bước');
    }
    expect(button('Qua bước').disabled).toBe(true);
    expect({ ...localStorage }).toEqual(before);
    expect(request).not.toHaveBeenCalled();
    // The setup is kept for the next game.
    await press('Chơi lại');
    expect(pageText()).toContain('Phòng tập · Thiết lập');
    await press('Trang chủ');
    expect(find('Phòng tập')).not.toBeNull();
  }, 60_000);

  it('shows the names in an own order that stays for the game, and draws it again for the next one', async () => {
    await open();
    await press('Tiếp: chia vai');
    await press('Bắt đầu ván');
    const names = (selector: string) => [...document.querySelectorAll(selector)].map((node) => /Người \d/.exec(node.textContent!)![0]);
    const CELLS = 'main .grid button:not(.last), main .ngrid .tile:not(.none)';
    const first = names(CELLS);
    const seats = Array.from({ length: 8 }, (_, seat) => `Người ${seat + 1}`);
    expect(document.querySelector(CELLS)!.textContent).toBe('Người 1 Bạn');
    expect([...first].sort()).toEqual(seats);
    expect(first).not.toEqual(seats);
    await press('Menu');
    await press('Người chơi');
    expect(names('.plist li')).toEqual(first);
    await press('Đóng');
    while (!pageText().includes('Bỏ phiếu treo cổ')) await press('Qua bước');
    const voters = names(CELLS);
    expect(voters.length).toBeGreaterThan(0);
    expect(voters).toEqual(first.filter((name) => voters.includes(name)));
    // The tools of the practice room stay in seat order.
    await press('Tùy chọn');
    fireEvent.click(screen.getByLabelText('Lật bài mọi người'));
    expect(names('[role="dialog"] .plist li')).toEqual(seats);
    expect(screen.getByRole('dialog').querySelector('.you')).toBeNull();
    await press('Chơi lại');
    expect(document.querySelector(CELLS)!.textContent).toBe('Người 1 Bạn');
    expect(names(CELLS)).not.toEqual(first);
  });

  it('shows only the options of the role, and why a situation cannot start', async () => {
    await open();
    await press('Tiếp: chia vai');
    const starts = () => within(screen.getByLabelText('Bắt đầu ở')).getAllByRole('option').map((node) => (node as HTMLOptionElement).value);
    expect(starts()).toEqual(['night1', 'justDied', 'mayor', 'cubDead', 'diseasedBitten']);
    expect(screen.queryByLabelText('Đồng bọn')).not.toBeNull();
    expect(screen.queryByLabelText('Cặp đôi')).toBeNull();
    select('Bắt đầu ở', 'cubDead');
    expect(screen.getByRole('alert').textContent).toContain('cần lá Sói con');
    expect(button('Bắt đầu ván').disabled).toBe(true);
    select(ROLE, 'guard');
    expect(screen.getByRole('alert').textContent).toBe('');
    expect(screen.queryByLabelText('Đồng bọn')).toBeNull();
    expect(screen.queryByLabelText('Bảo vệ')).toBeNull();
    expect(starts()).toEqual(['night1', 'justDied', 'mayor', 'guarded']);
  });

  it('offers the rules of the wolves, and the answer of the mates only when wolves may be bitten', async () => {
    const MATES = 'Khi bạn chọn cắn Sói, đồng bọn';
    await open();
    await press('Tiếp: chia vai');
    expect(screen.queryByLabelText(MATES)).toBeNull();
    await press('3. Luật');
    fireEvent.click(screen.getByLabelText('Sói được cắn Sói'));
    fireEvent.click(screen.getByLabelText('Sói phải cắn 1 người'));
    select('Khi Người bệnh trùng Sói con', 'cubOnly');
    await press('2. Vai');
    expect((screen.getByLabelText(MATES) as HTMLSelectElement).value).toBe('random');
    select(MATES, 'agree');
    await press('Bắt đầu ván');
    expect(find('Không chọn ai')).toBeNull();
    // The own name asks twice here too.
    fireEvent.click(button('Người 1 Bạn'));
    await press('Xác nhận');
    expect(pageText()).toContain('Bạn đang chọn tên mình. Bấm lần nữa để xác nhận.');
    await press('Xác nhận');
    expect(find('Đổi lựa chọn')).not.toBeNull();
    await press('Tùy chọn');
    const force = screen.getByLabelText('Sói cắn đêm này') as HTMLSelectElement;
    expect([...force.options].map(({ value }) => value)).not.toContain('nobody');
  });

  it('forgets a named player when somebody leaves the setup', async () => {
    await open();
    await press('Tiếp: chia vai');
    select('Sói nhắm vào', '7');
    await press('1. Người chơi');
    fireEvent.click(button('Xóa người 3'));
    await press('Tiếp: chia vai');
    expect((screen.getByLabelText('Sói nhắm vào') as HTMLSelectElement).value).toBe('random');
  });

  it('gives the answer of the real game to a Guard who repeats, and tells about night 1', async () => {
    await open();
    await press('Tiếp: chia vai');
    select(ROLE, 'guard');
    select('Bắt đầu ở', 'guarded');
    select('Đêm 1 đã che', '2');
    await press('Bắt đầu ván');
    expect(pageText()).toContain('Đêm 2');
    fireEvent.click(button('Người 3'));
    await press('Xác nhận');
    expect(toast()).toBe(INVALID);
    expect(pageText()).not.toContain('Đã ghi nhận.');
    expect(pageText()).not.toContain('đêm trước');
    fireEvent.keyDown(button(/^Lá bài của/), { key: 'Enter' });
    expect(document.querySelector('.kf-banner')!.textContent).toBe('ĐÊM TRƯỚC ĐÃ CHE · CHỌN LẠI');
    fireEvent.keyUp(button(/Bảo vệ/), { key: 'Enter' });
    await press('Không chọn ai');
    await press('Xác nhận');
    expect(pageText()).toContain('Đã ghi nhận.');
    await press('Tùy chọn');
    expect(screen.getByRole('dialog').textContent).toContain('Đêm 1 bạn đã che Người 3.');
  });

  /** The state of the pack above the button. */
  const bar = () => document.querySelector('.packbar')?.textContent;

  it('lets a wolf see the pack disagree, then agree after a change of the option', async () => {
    await open();
    await press('Tiếp: chia vai');
    select('Đồng bọn', 'silent');
    await press('Bắt đầu ván');
    const setMates = async (value: string) => {
      await press('Tùy chọn');
      select('Đồng bọn', value);
      await press('Đóng');
    };
    const canConfirm = () => !button('Xác nhận').disabled;
    expect([bar(), canConfirm()]).toEqual(['Chạm một tên để chọn', false]);
    // A mate cannot be bitten: only a legal name reaches the pack.
    for (const node of screen.getAllByRole<HTMLButtonElement>('button', { name: /^Người \d/ })) {
      fireEvent.click(node);
      await wait(0);
      if (bar() !== 'Chạm một tên để chọn') break;
      fireEvent.click(node);
      await wait(0);
    }
    expect([bar(), canConfirm()]).toEqual(['Đang chờ Sói khác', false]);
    await setMates('differ');
    expect([bar(), canConfirm()]).toEqual(['Lệch mục tiêu · trao đổi lại', false]);
    fireEvent.keyDown(button(/^Lá bài của/), { key: 'Enter' });
    expect(document.querySelector('.wf-target > strong')!.textContent).toBe('Lệch mục tiêu');
    fireEvent.keyUp(button(/Lệch mục tiêu/), { key: 'Enter' });
    await setMates('follow');
    expect([bar(), canConfirm()]).toEqual(['Đã đồng thuận', true]);
    await press('Không chọn ai');
    expect([bar(), canConfirm()]).toEqual(['Đã đồng thuận', true]);
    await press('Xác nhận');
    expect(find('Đổi lựa chọn')).not.toBeNull();
    await press('Qua bước');
    expect(find('Đổi lựa chọn')).toBeNull();
  });

  it('lights the button of a wolf for a name that cannot be bitten, so that the press explains itself', async () => {
    const table = start({ role: 'werewolf', options: { mates: 'silent' } });
    const mate = gameOf(table).players.find(({ id, role }) => id !== 0 && isWolfRole(role))!.name;
    const client = { send: async (request: RoomRequest) => table.send(request), watch: () => () => undefined };
    const show = () => (
      <OnlineGame client={client} room={roomView(table.room())} seat={seatView(table.room(), 0)} presence={null} now={() => 0} onExit={() => undefined} />
    );
    const { rerender } = render(show());
    const tapName = async (name: string) => {
      fireEvent.click(button(new RegExp(`^${name}\\b`)));
      await wait(0);
      rerender(show());
    };
    expect(button('Xác nhận').disabled).toBe(true);
    await tapName(mate);
    expect(button('Xác nhận').disabled).toBe(false);
    await press('Xác nhận');
    expect([toast(), table.room().drafts]).toEqual([INVALID, {}]);
    // The lock of the pack is back once the name is legal.
    await tapName(gameOf(table).players[biteable(table)[0]!]!.name);
    expect([toast(), button('Xác nhận').disabled]).toEqual(['', true]);
  });

  it('switches the labels at once, and a step back does not bring them back', async () => {
    await begin('guard', () => {
      expect((screen.getByLabelText(LABELS) as HTMLInputElement).checked).toBe(true);
    });
    fireEvent.click(button('Người 2'));
    const tags = () => [...document.querySelectorAll('.ngrid .tag')].map((node) => node.textContent);
    expect(tags()).toEqual(['che']);
    await press('Tùy chọn');
    fireEvent.click(screen.getByLabelText(LABELS));
    await press('Đóng');
    expect(tags()).toEqual([]);
    expect(document.querySelector('.tile.sel-plain')!.textContent).toBe('Người 2');
    await press('Qua bước');
    await press('Chọn bước');
    fireEvent.click(within(dialog()).getAllByText(/quay lại/)[0]!.closest('button')!);
    await wait(0);
    fireEvent.click(button('Người 2'));
    expect([document.querySelectorAll('.tile.sel-plain').length, tags()]).toEqual([1, []]);
  });

  it('leaves the button of a wolf in a real room lit while the pack disagrees', async () => {
    const table = start({ role: 'werewolf', options: { mates: 'differ' } });
    send(table, { type: 'wolfPick', targets: [biteable(table)[0]!] });
    const client = { send: vi.fn().mockResolvedValue({ ok: true }), watch: () => () => undefined };
    const show = (code: string) => {
      const room = { ...table.room(), code };
      return <OnlineGame client={client} room={roomView(room)} seat={seatView(room, 0)} presence={null} now={() => 0} onExit={() => undefined} />;
    };
    const { rerender } = render(show('ABCD'));
    expect(button('Xác nhận').disabled).toBe(false);
    expect(bar()).toBeUndefined();
    await press('Xác nhận');
    await wait(MIN_BUSY);
    expect(screen.queryAllByRole('alert').map((node) => node.textContent).join('')).toBe('');
    fireEvent.keyDown(button(/^Lá bài của/), { key: 'Enter' });
    expect(document.querySelector('.wf-target.split')!.textContent).toMatch(/^CHƯA KHỚP.*Chọn giống nhau$/);
    await press(/Đổi lựa chọn/);
    rerender(show(''));
    expect(button('Xác nhận').disabled).toBe(true);
  });

  const label = () => document.querySelector('.top .title b')!.textContent;
  const dialog = () => screen.getByRole('dialog');

  async function begin(role: RoleId, choose: () => void = () => undefined) {
    await open();
    await press('Tiếp: chia vai');
    select(ROLE, role);
    choose();
    await press('Bắt đầu ván');
  }

  it('jumps to a step, asks who is accused, and goes back', async () => {
    // New browsers return a promise here. An effect that passes it on breaks the page.
    const scroll = vi.fn(() => Promise.resolve());
    Object.assign(Element.prototype, { scrollIntoView: scroll });
    await begin('seer');
    await press('Chọn bước');
    expect(within(dialog()).getByText('Đang ở đây').closest('button')!.disabled).toBe(true);
    await press(/^Trăng trối/);
    expect(dialog().textContent).toContain('Ai lên giàn?');
    await press('Quay lại');
    await press(/^Vote Sống\/Chết/);
    // The second tap of a double tap names nobody.
    fireEvent.click(button('Ngẫu nhiên'));
    expect(dialog().textContent).toContain('Ai lên giàn?');
    await press('Người 1 (bạn)');
    if (screen.queryByRole('dialog')) throw new Error(dialog().textContent!);
    expect(label()).toBe('Ngày 1 · Sống hay chết');
    expect(pageText()).toContain('Số phận của Người 1');
    // Somebody is accused already: no question.
    await press('Chọn bước');
    await press(/^Kết quả/);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(label()).toBe('Kết quả');
    await press('Chọn bước');
    await press(/^Sống hay chết/);
    expect(label()).toBe('Ngày 1 · Phán quyết');
    expect(document.querySelector('.fate h1')!.textContent).toMatch(/^(CHẾT|SỐNG) Người 1$/);
    await press('Chọn bước');
    expect(within(dialog()).getAllByText(/↩ quay lại/).length).toBeGreaterThan(4);
    await press(/^Sói · Tiên tri · Bảo vệ ↩ quay lại · lượt của bạn/);
    expect(label()).toBe('Lượt đêm chung');
    expect(document.querySelector('.top .title')!.textContent).toContain('Đêm 1');
    await press('Chọn bước');
    expect(within(dialog()).queryByText(/↩ quay lại/)).toBeNull();
    expect(scroll).toHaveBeenCalled();
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  });

  it('says why a jump stopped, and still goes back after the end', async () => {
    await open();
    await press('Tiếp: chia vai');
    // Nobody may save the victim, or another try gets there.
    for (const name of ['Bảo vệ', 'Phù thủy']) {
      await press(`Bớt ${name}`);
      await press('Thêm Dân thường');
    }
    select(ROLE, 'villager');
    await press('Bắt đầu ván');
    await press('Tùy chọn');
    select('Sói cắn đêm này', '0');
    await press('Đóng');
    await press('Chọn bước');
    await press(/^Trăng trối/);
    await wait(TAP_GUARD);
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Người 1 (bạn)' }));
    await wait(0);
    expect(dialog().textContent).toContain('Người 1 đã chết trước khi bị đưa lên giàn.');
    await press('Đóng');
    for (let i = 0; !find('Lật lại bài'); i++) {
      expect(i).toBeLessThan(200);
      await press('Qua bước');
    }
    expect(button('Qua bước').disabled).toBe(true);
    await press('Chọn bước');
    fireEvent.click(within(within(dialog()).getByRole('region', { name: 'Ngày 1' })).getByRole('button', { name: /^Thảo luận/ }));
    await wait(0);
    expect(label()).toBe('Ngày 1 · Thảo luận');
    expect(button('Qua bước').disabled).toBe(false);
  });

  it('sees through the cards only while the switch is on, and dawn never names a cause', async () => {
    await begin('villager');
    await press('Tùy chọn');
    const god = () => dialog().querySelector('.gv');
    expect(dialog().querySelector('summary')!.textContent).toContain('Đêm 1');
    expect(dialog().textContent).not.toContain('Ma sói');
    expect(god()).toBeNull();
    fireEvent.click(screen.getByLabelText('Nhìn xuyên bài'));
    select('Sói cắn đêm này', '1');
    const seat = () => [...god()!.querySelectorAll('.plist li')].find((node) => node.textContent!.startsWith('Người 2'))!.textContent;
    const isWolf = seat()!.includes('Ma sói');
    if (isWolf) expect(dialog().textContent).toContain('Không cắn được Người 2 nữa');
    else expect(seat()).toContain('Sói nhắm');
    await press('Đêm');
    expect(god()!.textContent).toContain('Thứ tự đêm');
    expect(god()!.textContent).toContain('(cắn)');
    select('Sói cắn đêm này', 'nobody');
    expect(god()!.textContent).toContain('không ai');
    await press('Người chơi');
    expect(god()!.textContent).not.toContain('Sói nhắm');
    select('Sói cắn đêm này', '0');
    await press('Đóng');
    while (label() !== 'Sáng ngày 1') await press('Qua bước');
    await press('Tùy chọn');
    expect((screen.getByLabelText('Sói cắn đêm này') as HTMLSelectElement).disabled).toBe(true);
    expect(dialog().textContent).toContain('Chỉ ép được ban đêm.');
    await press('Nhật ký');
    expect(god()!.textContent).toContain('Đêm 1 bắt đầu.');
    fireEvent.click(screen.getByLabelText('Nhìn xuyên bài'));
    expect(god()).toBeNull();
    await press('Đóng');
    expect(pageText()).not.toMatch(/cắn|độc/);
  });

  it('offers the state of the own role instead of the common situations', async () => {
    await open();
    await press('Tiếp: chia vai');
    select(ROLE, 'witch');
    select('Bình của bạn', 'noPotions');
    expect(screen.queryByLabelText('Bắt đầu ở')).toBeNull();
    select('Bình của bạn', 'night1');
    expect(screen.queryByLabelText('Bắt đầu ở')).not.toBeNull();
    select('Bình của bạn', 'noHeal');
    await press('Bắt đầu ván');
    await press('Tùy chọn');
    expect(dialog().querySelector('summary')!.textContent).toContain('Đêm 1 · Còn 0 bình cứu / 1 bình độc');
  });

  it('starts the Hunter with a confirmed pick, and refuses the Seer who checks herself', async () => {
    await open();
    await press('Tiếp: chia vai');
    select(ROLE, 'hunter');
    select('Đã nhắm sẵn', 'hunterAimed');
    select('Người đã nhắm', '3');
    await press('Bắt đầu ván');
    expect(find('Đổi lựa chọn')).not.toBeNull();
    await press('Tùy chọn');
    expect(dialog().textContent).toContain('Đã nhắm Người 4');
    await press('Đóng');
    await press('Menu');
    await press('↺ Chơi lại');
    await press('Chơi lại');
    if (find('Tiếp: chia vai')) await press('Tiếp: chia vai');
    select(ROLE, 'seer');
    await press('Bắt đầu ván');
    while (!label()!.includes('Lượt đêm chung')) await press('Qua bước');
    fireEvent.click(button('Người 1 Bạn'));
    await press('Xác nhận');
    expect(toast()).toBe(INVALID);
    fireEvent.click(button('Người 2'));
    await press('Xác nhận');
    expect(find('Đổi lựa chọn')).not.toBeNull();
  });

  it('turns the cards over only when asked, plays again, and leaves', async () => {
    await open();
    await press('Tiếp: chia vai');
    await press('Bắt đầu ván');
    await press('Tùy chọn');
    const dialog = () => screen.getByRole('dialog');
    expect(dialog().querySelectorAll('.plist li')).toHaveLength(0);
    fireEvent.click(screen.getByLabelText('Lật bài mọi người'));
    expect(dialog().querySelectorAll('.plist li')).toHaveLength(8);
    expect(dialog().querySelector('.plist li')!.textContent).toContain('Ma sói');
    await press('Chơi lại');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(pageText()).toContain('Đêm 1');
    // Nothing about coming back to a room.
    await press('Menu');
    await press('Nhật ký');
    expect(pageText()).not.toContain('Ghế vẫn được giữ');
    await press('Đóng');
    await press('Tùy chọn');
    await press('Thoát');
    expect(find('Ván mới')).not.toBeNull();
  });

  it('ignores the second tap of a double tap on the bar', async () => {
    await open();
    await press('Tiếp: chia vai');
    await press('Bắt đầu ván');
    const label = () => document.querySelector('.top .title b')!.textContent;
    while (label() !== 'Ngày 1 · Thảo luận') await press('Qua bước');
    await press('Qua bước');
    expect(label()).toBe('Ngày 1 · Bỏ phiếu treo cổ');
    await wait(150);
    fireEvent.click(button('Qua bước'));
    await wait(0);
    expect(label()).toBe('Ngày 1 · Bỏ phiếu treo cổ');
    await press('Qua bước');
    expect(label()).not.toBe('Ngày 1 · Bỏ phiếu treo cổ');
  });

  it('asks in its own words before it skips or starts again', async () => {
    await open();
    await press('Tiếp: chia vai');
    await press('Bắt đầu ván');
    const skipText = async () => {
      await press('Bỏ qua');
      const { textContent } = screen.getByRole('dialog');
      await press('Chờ thêm');
      return textContent;
    };
    expect(await skipText()).toContain('Người khác chọn theo "Tùy chọn".');
    while (!pageText().includes('Bỏ phiếu treo cổ')) await press('Qua bước');
    expect(await skipText()).toContain('Người khác chọn theo "Tùy chọn".');
    expect(pageText()).not.toContain('coi như không làm gì');
    await press('Menu');
    await press('↺ Chơi lại');
    const { textContent } = screen.getByRole('dialog');
    expect(textContent).toContain('Bạn về phần thiết lập');
    expect(textContent).not.toContain('sảnh chờ');
  });

  it('names the practice room when its file cannot be loaded', async () => {
    vi.resetModules();
    vi.doMock('../src/ui/practice/PracticeApp', () => {
      throw new Error('offline');
    });
    try {
      const { App: FreshApp } = await import('../src/App');
      render(<FreshApp />);
      await press('Phòng tập');
      await act(async () => void (await vi.dynamicImportSettled()));
      await wait(0);
      expect(pageText()).toContain('Chưa mở được Phòng tập');
      expect(pageText()).not.toContain('chơi Online');
      await press('Về trang chủ');
      expect(find('Phòng tập')).not.toBeNull();
    } finally {
      vi.doUnmock('../src/ui/practice/PracticeApp');
      vi.resetModules();
    }
  });

  it('is not part of a game on one device', async () => {
    render(<App rng={seededRng(5)} />);
    await press('Ván mới');
    expect(pageText()).toContain('Thiết lập ván');
    expect(pageText()).not.toContain('Phòng tập');
    await press('Tiếp: chia vai');
    expect(screen.queryByLabelText(ROLE)).toBeNull();
    await press('Bắt đầu ván');
    expect(find('Qua bước')).toBeNull();
    expect(pageText()).not.toContain('Phòng tập');
  });
});
