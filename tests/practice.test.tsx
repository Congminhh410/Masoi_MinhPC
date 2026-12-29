// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { ROLE_IDS, defaultRules, defaultTimers, isWolfRole, validateSetup } from '../src/engine';
import type { HouseRules, NightChoice, PlayerId, RoleCounts, RoleId } from '../src/engine';
import type { SeatAction } from '../src/online/protocol';
import { SITUATIONS, cleanOptions, practiceProblem, situationsFor } from '../src/practice/situations';
import type { PracticeProblem, SituationId } from '../src/practice/situations';
import { createTable, defaultOptions } from '../src/practice/table';
import type { PracticeOptions, PracticeSetup, PracticeTable } from '../src/practice/table';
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
    options: cleanOptions({ ...defaultOptions(), ...options }, role, counts),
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
    }
    if (id !== 'justDied') expect(me.alive).toBe(true);
    if (id !== 'seerDead') expect(me.role).toBe(setup.role);
  }

  /** Each refusal must be true. The deck always has the cards that the situation needs, a Cupid too when there is a couple. */
  function expectRefusal(problem: PracticeProblem, id: SituationId, { role, config, options }: PracticeSetup, wolves: number) {
    const { rules, counts } = config;
    const players = config.names.length;
    const context = JSON.stringify({ problem, id, role, counts, rules, options });
    const others = players - wolves;
    const checks: Partial<Record<PracticeProblem, boolean>> = {
      roleMissing: counts[role] === 0,
      mayorOff: id === 'mayor' && !rules.mayor,
      guardSelf: id === 'guarded' && options.startWith === 0 && !rules.guardSelf,
      fewWolves: wolves < 2,
      gameOver: rules.wolfWin === 'wipe' ? others - counts.tanner <= 1 : wolves >= others - 1,
      coupleYou: id === 'justDied',
      coupleWolf: wolves - (isWolfRole(role) ? 1 : 0) - (id === 'cubDead' ? 1 : 0) < 1,
      // Hardly anybody but wolves around the user.
      noDeal: rules.wolfWin === 'wipe' && others <= 2,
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
    expect(own('witch')).toEqual(['usedHeal', 'usedPoison', 'usedBoth', 'twoBites']);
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

  it('mates who differ or stay silent keep the user from confirming', () => {
    forSeeds((seed) => {
      const table = start({ role: 'wolfCub', wolves: 3, players: 9, options: { mates: 'differ' } }, seed);
      const mates = () => Object.entries(table.room().wolfPicks).filter(([id]) => id !== '0').map(([, picks]) => picks);
      expect(mates()[0]).toHaveLength(1);
      for (const target of biteable(table)) {
        send(table, { type: 'wolfPick', targets: [target] });
        expect(mates()).toHaveLength(2);
        expect(mates()[0]).toEqual(mates()[1]);
        expect(mates()[0]).not.toContain(target);
        expect(confirm(table, { kind: 'wolf', targets: [target] })).toEqual({ ok: false, error: 'packDisagrees' });
      }
      // Two against one.
      const wanted = mates()[0];
      table.nextStep();
      expect(lastLog(table, 'wolvesChose')).toEqual({ ids: wanted });

      const silent = start({ role: 'werewolf', options: { mates: 'silent' } }, seed);
      const [target] = biteable(silent);
      expect(confirm(silent, { kind: 'wolf', targets: [target!] })).toEqual({ ok: false, error: 'packDisagrees' });
      expect(Object.keys(silent.room().wolfPicks)).toEqual([]);
      send(silent, { type: 'wolfPick', targets: [target!] });
      silent.nextStep();
      expect(lastLog(silent, 'wolvesChose')).toEqual({ ids: [target] });
    });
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
    expect(problem({ role: 'guard', rules: { guardSelf: false }, options: { start: 'guarded', startWith: 0 } })).toBe('guardSelf');
    expect(problem({ role: 'villager', cards: ['cupid'], options: { start: 'justDied', couple: 'meVillage' } })).toBe('coupleYou');
    expect(problem({ role: 'werewolf', cards: ['cupid'], wolves: 1, options: { couple: 'meWolf' } })).toBe('coupleWolf');
    expect(problem({ role: 'villager', players: 4, wolves: 3, rules: { wolfWin: 'wipe' }, options: { target: 1 } })).toBe('noDeal');
  });
});

describe('the practice screens', () => {
  const TAP_GUARD = 400;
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
    expect(pageText()).toContain('Người này đã được chọn đêm trước. Hãy chọn người khác.');
    await press('Tùy chọn');
    expect(screen.getByRole('dialog').textContent).toContain('Đêm 1 bạn đã che Người 3.');
  });

  it('lets a wolf see the pack disagree, then agree after a change of the option', async () => {
    await open();
    await press('Tiếp: chia vai');
    select('Đồng bọn', 'silent');
    await press('Bắt đầu ván');
    const names = () => screen.getAllByRole<HTMLButtonElement>('button', { name: /^Người \d/ });
    const tapVictim = async () => {
      for (const node of names()) {
        fireEvent.click(node);
        await wait(0);
        // A mate cannot be bitten: only a legal name reaches the pack.
        await press('Xác nhận');
        if (find('Đổi lựa chọn')) return true;
        fireEvent.click(node);
      }
      return false;
    };
    expect(await tapVictim()).toBe(false);
    expect(pageText()).toContain('Chưa xác nhận được. Giữ thẻ để xem lại.');
    await press('Tùy chọn');
    select('Đồng bọn', 'follow');
    await press('Đóng');
    expect(await tapVictim()).toBe(true);
    await press('Qua bước');
    expect(find('Đổi lựa chọn')).toBeNull();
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
