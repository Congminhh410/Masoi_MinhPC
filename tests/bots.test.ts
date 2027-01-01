import { beforeEach, describe, expect, it } from 'vitest';
import { botAction } from '../server/bots';
import { handleRequest } from '../server/handler';
import type { Room } from '../server/room';
import { MAX_PLAYERS, MIN_PLAYERS, ROLE_IDS, defaultRules, defaultTimers } from '../src/engine';
import type { NightChoice, NightTask, PrivateView, RoleCounts, RoleId } from '../src/engine';
import { GRACE_MS } from '../src/online/protocol';
import type { RoomRequest, RoomSettings, RoomView, SeatAction, SeatState } from '../src/online/protocol';
import { MemoryStore, seededRng } from './helpers';

const HOST = 'host-uid';
let store: MemoryStore;
let clock: number;
let rng = seededRng(1);

beforeEach(() => {
  store = new MemoryStore();
  clock = 1_800_000_000_000;
  rng = seededRng(1);
});

async function errorOf(who: string, body: RoomRequest): Promise<string | null> {
  const reply = await handleRequest({ store, now: () => clock, rng }, who, body);
  return reply.ok ? null : reply.error;
}
async function create(): Promise<string> {
  const reply = await handleRequest({ store, now: () => clock, rng }, HOST, { op: 'create', name: 'Minh' });
  if (!reply.ok) throw new Error(reply.error);
  store.setPresence(reply.code!, 'p1', true);
  return reply.code!;
}
const roomOf = (code: string) => JSON.parse(store.node(code)!.server) as Room;
const viewOf = (code: string) => JSON.parse(store.node(code)!.public) as RoomView;
const seatOf = (code: string) => JSON.parse(store.node(code)!.secrets[HOST]!) as SeatState;
const setBots = (code: string, count: number, who = HOST) => errorOf(who, { op: 'bots', code, count });
const names = (code: string) => viewOf(code).players.map((player) => player.name);

function settings(patch: Partial<RoomSettings> = {}): RoomSettings {
  return {
    counts: null,
    rules: defaultRules(),
    timers: defaultTimers(),
    wolfTie: 'random',
    continueWithoutHost: false,
    keepAwake: true,
    nightWaitsForAll: false,
    showNightLabels: true,
    ...patch,
  };
}

/** Nothing about a bot may be stored where a phone could read it. */
function expectNoBotSecrets(code: string): void {
  const node = store.node(code)!;
  expect(node.members).toEqual({ [HOST]: 'p1' });
  expect(Object.keys(node.secrets)).toEqual([HOST]);
  expect(node.public).not.toContain('bot:');
}

describe('bots in the lobby', () => {
  it('are added and removed by the host only, up to the wanted number', async () => {
    const code = await create();
    expect(await errorOf('guest', { op: 'join', code, name: 'Lan' })).toBeNull();
    expect(await setBots(code, 3, 'guest')).toBe('notHost');
    expect(await setBots(code, 3, 'outsider')).toBe('notFound');
    expect(await setBots(code, 3)).toBeNull();
    expect(viewOf(code).players).toEqual([
      { pid: 'p1', name: 'Minh', bot: false, avatarId: expect.any(Number), version: null },
      { pid: 'p2', name: 'Lan', bot: false, avatarId: expect.any(Number), version: null },
      { pid: 'p3', name: 'Máy 1', bot: true, avatarId: 3, version: null },
      { pid: 'p4', name: 'Máy 2', bot: true, avatarId: 4, version: null },
      { pid: 'p5', name: 'Máy 3', bot: true, avatarId: 5, version: null },
    ]);
    const { writes } = store;
    expect(await setBots(code, 3)).toBeNull();
    expect(store.writes).toBe(writes);
    expect(await setBots(code, 1)).toBeNull();
    expect(names(code)).toEqual(['Minh', 'Lan', 'Máy 1']);
    expect(await setBots(code, 0)).toBeNull();
    expect(names(code)).toEqual(['Minh', 'Lan']);
  });

  it('take free names and never more seats than there are', async () => {
    const code = await create();
    expect(await errorOf('guest', { op: 'join', code, name: 'máy 1' })).toBeNull();
    expect(await setBots(code, 2)).toBeNull();
    expect(names(code)).toEqual(['Minh', 'máy 1', 'Máy 2', 'Máy 3']);
    expect(await setBots(code, MAX_PLAYERS - 1)).toBe('full');
    expect(await setBots(code, MAX_PLAYERS - 2)).toBeNull();
    expect(new Set(names(code)).size).toBe(MAX_PLAYERS);
    expect(await errorOf('late', { op: 'join', code, name: 'Late' })).toBe('full');
  });

  it('leave no trace when they are removed one by one, and stay out of a running game', async () => {
    const code = await create();
    await setBots(code, 4);
    expect(await errorOf(HOST, { op: 'kick', code, pid: 'p3' })).toBeNull();
    expect(names(code)).toEqual(['Minh', 'Máy 1', 'Máy 3', 'Máy 4']);
    expect(roomOf(code).kicked).toEqual([]);
    expectNoBotSecrets(code);
    expect(await setBots(code, 4)).toBeNull();
    expect(names(code).at(-1)).toBe('Máy 2');
    expect(await errorOf(HOST, { op: 'start', code, settings: settings() })).toBeNull();
    expect(await setBots(code, 5)).toBe('started');
  });
});

describe('one bot move', () => {
  const draws = Array.from({ length: 200 }, (_, i) => i);
  const night = (task: NightTask): PrivateView => ({ kind: 'night', card: null, loverId: null, task });
  function choices(task: NightTask): NightChoice[] {
    return draws.map(() => {
      const action = botAction(night(task), rng);
      if (action?.type !== 'night') throw new Error('no night choice');
      return action.choice;
    });
  }

  it('is a card for a forced Thief', () => {
    const cards = (forced: boolean) =>
      new Set(choices({ kind: 'thief', cards: ['werewolf', 'werewolf'], forced }).map((choice) => choice.kind === 'thief' && choice.card));
    expect(cards(true)).toEqual(new Set([0, 1]));
    expect(cards(false)).toEqual(new Set([0, 1, null]));
  });

  it.each([0, 1, 2] as const)('bites at most %i different players', (limit) => {
    const task: NightTask = { kind: 'wolf', targets: [3, 4, 5], pack: [], current: [], limit, cubLost: false, cubDied: limit === 2, isNew: false };
    const bites = choices(task).map((choice) => (choice.kind === 'wolf' ? choice.targets : []));
    expect(Math.max(...bites.map((targets) => targets.length))).toBe(limit);
    for (const targets of bites) expect(new Set(targets).size).toBe(targets.length);
  });

  it('uses only the potions that the rules allow', () => {
    const witch = (patch: object) =>
      choices({
        kind: 'witch', targets: [1, 2], victimHidden: false, victims: [1, 2], healLeft: true, poisonLeft: true, healable: [1, 2], bothAllowed: true, ...patch,
      }).flatMap((choice) => (choice.kind === 'witch' ? [choice] : []));
    expect(witch({}).some(({ heal, poison }) => heal !== null && poison !== null)).toBe(true);
    expect(witch({ bothAllowed: false }).some(({ heal, poison }) => heal !== null && poison !== null)).toBe(false);
    expect(witch({ poisonLeft: false }).every(({ poison }) => poison === null)).toBe(true);
    expect(witch({ healable: [] }).every(({ heal }) => heal === null)).toBe(true);
  });

  it('names an heir, never votes for the own lover, and is nothing without a turn', () => {
    const ballot: PrivateView = { kind: 'ballot', options: [{ id: 1, isLover: true }, { id: 2, isLover: false }], weight: 1 };
    for (const _ of draws) {
      const heir = botAction({ kind: 'successor', heirs: [1, 2] }, rng);
      expect(heir?.type === 'heir' && [1, 2].includes(heir.target!)).toBe(true);
      expect(botAction(ballot, rng)).not.toMatchObject({ target: 1 });
    }
    expect(botAction({ kind: 'none' }, rng)).toBeNull();
  });

  it('of the Hunter is anybody he may take along, or nobody', () => {
    const picks = choices({ kind: 'hunter', targets: [1, 2] }).map((choice) => choice.kind === 'hunter' && choice.target);
    expect(new Set(picks)).toEqual(new Set([null, 1, 2]));
  });

  it('is any vote on life or death, but never the death of the own lover', () => {
    const votes = (canDie: boolean) =>
      new Set(draws.map(() => {
        const action = botAction({ kind: 'verdict', canDie, weight: 1 }, rng);
        return action?.type === 'judge' && action.vote;
      }));
    expect(votes(true)).toEqual(new Set(['live', 'die', 'skip']));
    expect(votes(false)).toEqual(new Set(['live', 'skip']));
  });
});

describe('bot wolves', () => {
  /** The host and the first bots are wolves as in `roles`; everybody else is a villager. */
  async function dealt(roles: RoleId[], rules = {}): Promise<string> {
    const code = await create();
    await setBots(code, 7);
    const counts = { ...(Object.fromEntries(ROLE_IDS.map((role) => [role, 0])) as RoleCounts), werewolf: 2, villager: 6 };
    expect(await errorOf(HOST, { op: 'start', code, settings: settings({ counts, rules: { ...defaultRules(), ...rules } }) })).toBeNull();
    // Deals again at the end of a day: the bots answer with their new roles when the next night starts.
    const { room, etag } = await store.load(code);
    room!.game!.players.forEach((player, i) => (player.role = player.dealtRole = roles[i] ?? 'villager'));
    Object.assign(room!.game!, { phase: 'dawn', announcement: { deaths: [], mayorLost: false }, afterQueue: 'night' });
    expect(await store.save(room!, etag)).toBe(true);
    expect(await errorOf(HOST, { op: 'next', code, step: viewOf(code).step })).toBeNull();
    return code;
  }
  const act = (code: string, action: SeatAction) => errorOf(HOST, { op: 'act', code, step: viewOf(code).step, action });
  const wolf = (targets: number[]): SeatAction => ({ type: 'night', choice: { kind: 'wolf', targets } });

  it('wait for a person in the pack, copy the pick and confirm with the person', async () => {
    const code = await dealt(['werewolf', 'werewolf', 'wolfCub']);
    expect(roomOf(code).wolfPicks).toEqual({});
    expect(Object.keys(roomOf(code).drafts)).toEqual(['3', '4', '5', '6', '7']);
    expect(await act(code, { type: 'wolfPick', targets: [4] })).toBeNull();
    expect(roomOf(code).wolfPicks).toEqual({ 0: [4], 1: [4], 2: [4] });
    expect(seatOf(code).packVotes!.map(({ by, confirmed }) => [by, confirmed])).toEqual([[0, false], [1, false], [2, false]]);
    expect(await act(code, wolf([4]))).toBeNull();
    expect(seatOf(code).packVotes!.map(({ confirmed }) => confirmed)).toEqual([true, true, true]);
    expect(await act(code, { type: 'wolfPick', targets: [5] })).toBeNull();
    expect(seatOf(code).packVotes!.map(({ confirmed }) => confirmed)).toEqual([false, false, false]);
    expect(roomOf(code).wolfPicks).toEqual({ 0: [5], 1: [5], 2: [5] });
    expect(await act(code, { type: 'wolfPick', targets: null })).toBeNull();
    expect(roomOf(code).wolfPicks).toEqual({});
    expect(roomOf(code).drafts[1]).toBeUndefined();
    // Confirming alone is enough: the pick comes with it.
    expect(await act(code, wolf([6]))).toBeNull();
    clock = viewOf(code).deadline! + GRACE_MS + 1;
    expect(await errorOf(HOST, { op: 'tick', code, step: viewOf(code).step })).toBeNull();
    expect(viewOf(code).game!.announcement!.deaths).toEqual([6]);
  });

  it('agree to bite a wolf or refuse, once for the whole step', async () => {
    const rules = { wolfBiteWolf: true };
    const outcomes = new Set<string>();
    for (let game = 0; game < 40; game++) {
      const code = await dealt(['werewolf', 'werewolf', 'wolfCub'], rules);
      expect(await act(code, { type: 'wolfPick', targets: [4] })).toBeNull();
      const target = game % 3;
      expect(await act(code, wolf([target]))).toBeNull();
      const { wolfPicks, botVotes, drafts } = roomOf(code);
      const agreed = [1, 2].filter((bot) => botVotes[`${bot}:${target}`]);
      // Who refuses stays with the last other name, and does not confirm.
      for (const bot of [1, 2]) {
        expect(wolfPicks[bot]).toEqual(agreed.includes(bot) ? [target] : [4]);
        expect(drafts[bot] !== undefined).toBe(agreed.includes(bot));
      }
      for (const again of [[5], [target]]) expect(await act(code, wolf(again))).toBeNull();
      expect(roomOf(code).botVotes).toEqual(botVotes);
      expect(store.node(code)!.public + store.node(code)!.secrets[HOST]).not.toContain('botVotes');
      clock = viewOf(code).deadline! + GRACE_MS + 1;
      expect(await errorOf(HOST, { op: 'tick', code, step: viewOf(code).step })).toBeNull();
      expect(viewOf(code).game!.announcement!.deaths).toEqual([agreed.length === 2 ? target : 5]);
      expect(roomOf(code).botVotes).toEqual({});
      outcomes.add(String(agreed.length));
    }
    expect([...outcomes].sort()).toEqual(['0', '1', '2']);
  });

  it('without a person never bite a wolf, and always bite somebody when they must', async () => {
    let quiet = 0;
    for (let game = 0; game < 60; game++) {
      const wolfMustBite = game % 2 === 0;
      const { drafts } = roomOf(await dealt(['villager', 'werewolf', 'wolfCub', 'werewolf'], { wolfBiteWolf: true, wolfMustBite }));
      const draft = drafts[1];
      if (draft?.type !== 'night' || draft.choice.kind !== 'wolf') throw new Error('no bite');
      const { targets } = draft.choice;
      for (const id of [1, 2, 3]) expect(targets).not.toContain(id);
      if (wolfMustBite) expect(targets).toHaveLength(1);
      else if (targets.length === 0) quiet += 1;
    }
    expect(quiet).toBeGreaterThan(0);
  });

  it('without a person agree on one choice', async () => {
    const bitten = new Set<string>();
    for (let game = 0; game < 20; game++) {
      const { drafts } = roomOf(await dealt(['villager', 'werewolf', 'wolfCub', 'werewolf']));
      const picks = [1, 2, 3].map((seat) => JSON.stringify(drafts[seat]));
      expect(new Set(picks).size).toBe(1);
      bitten.add(picks[0]!);
    }
    expect(bitten.size).toBeGreaterThan(1);
  });
});

/** The host plays like a bot, from the own seat only. Returns the roles that were dealt. */
async function playToEnd(bots: number, patch: Partial<RoomSettings>): Promise<RoleId[]> {
  const code = await create();
  expect(await setBots(code, bots)).toBeNull();
  expect(await errorOf(HOST, { op: 'start', code, settings: settings(patch) })).toBeNull();

  for (let turns = 0; viewOf(code).game!.phase !== 'end'; turns++) {
    expect(turns).toBeLessThan(500);
    expectNoBotSecrets(code);
    const { game, step, deadline } = viewOf(code);
    for (let moves = 0; moves < 2 && viewOf(code).step === step; moves++) {
      if (game!.phase === 'night' && !game!.players[0]!.alive) break;
      const action = botAction(seatOf(code).view, rng);
      if (!action) break;
      expect(await errorOf(HOST, { op: 'act', code, step, action })).toBeNull();
      if (action.type !== 'inspect') break;
    }
    if (viewOf(code).step !== step) continue;
    if (deadline !== null) {
      clock = deadline + GRACE_MS + 1;
      expect(await errorOf(HOST, { op: 'tick', code, step })).toBeNull();
    } else if (game!.phase === 'night') {
      expect(patch.nightWaitsForAll).toBe(true);
      // Nobody is missing: the bots have answered at once.
      clock = seatOf(code).control!.from!;
      expect(await errorOf(HOST, { op: 'tick', code, step })).toBeNull();
    } else {
      expect(await errorOf(HOST, { op: 'next', code, step })).toBeNull();
    }
  }
  expect(viewOf(code).game!.ending!.winner).toBeTruthy();
  return roomOf(code).game!.players.map((player) => player.dealtRole);
}

describe('full games of one person and bots', { timeout: 60_000 }, () => {
  it('reach the end for every group size with the suggested roles', async () => {
    for (let players = MIN_PLAYERS; players <= MAX_PLAYERS; players++) {
      const rules = { ...defaultRules(), mayor: players % 2 === 0, nightLastWords: players % 3 === 0, mayorSuccessor: true };
      const dealt = await playToEnd(players - 1, { rules, nightWaitsForAll: players % 4 < 2 });
      expect(dealt).toHaveLength(players);
    }
  });

  it('reach the end with all 15 roles, each of them dealt to a bot and to the host', async () => {
    const DECK: RoleCounts = {
      werewolf: 2, wolfCub: 1, seer: 1, apprentice: 1, guard: 1, witch: 1, hunter: 1, cupid: 1, elder: 1, fool: 1, thief: 1, tanner: 1,
      cursed: 1, diseased: 1, villager: 1,
    };
    const byHost = new Set<RoleId>();
    const byBots = new Set<RoleId>();
    for (let seed = 1; seed <= 90; seed++) {
      rng = seededRng(seed);
      const rules = {
        ...defaultRules(),
        mayor: seed % 2 === 0,
        witchBothPotions: seed % 3 === 0,
        nightLastWords: seed % 4 === 0,
        hunterLynch: seed % 3 === 1,
        mayorSuccessor: seed % 4 > 1,
        tanner: seed % 5 === 0 ? 'end' : 'side',
        wolfWin: seed % 7 === 0 ? 'wipe' : 'parity',
      } as const;
      const [own, ...others] = await playToEnd(15, { counts: DECK, rules, nightWaitsForAll: seed % 4 < 2 });
      byHost.add(own!);
      for (const role of others) byBots.add(role);
    }
    expect([...byBots].sort()).toEqual([...ROLE_IDS].sort());
    expect([...byHost].sort()).toEqual([...ROLE_IDS].sort());
  });
});
