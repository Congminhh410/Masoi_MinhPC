import { botAction, drawOne } from '../../server/bots';
import { ROLES, isWolfRole, privateView, settleBites } from '../engine';
import type { GameState, JudgeVote, NightChoice, NightTask, PlayerId, Rng } from '../engine';
import type { SeatAction } from '../online/protocol';
import { must, shuffled } from './situations';
import type { Desk, PracticeOptions } from './table';

/** The seat of the person who practises. All others are played here. */
export const USER: PlayerId = 0;

const without = (ids: PlayerId[], ...removed: PlayerId[]) => ids.filter((id) => !removed.includes(id));

const livingWolves = ({ players }: GameState) => players.filter(({ alive, role }) => alive && isWolfRole(role)).map(({ id }) => id);
const biteable = ({ players }: GameState) => players.filter(({ alive, role }) => alive && !isWolfRole(role)).map(({ id }) => id);

/** What the user may force: also a wolf, or nobody, if the rules allow it. */
function canForce(game: GameState, ids: PlayerId[]): boolean {
  const { wolfBiteWolf, wolfMustBite } = game.config.rules;
  if (ids.length === 0) return !wolfMustBite;
  return ids.every((id) => (wolfBiteWolf ? game.players[id]!.alive : biteable(game).includes(id)));
}

/** Whether a mate joins the user in biting the wolf `target`. */
export type MateAnswer = (mate: PlayerId, target: PlayerId) => boolean;

/** As many bites as the night allows, the wanted player first. */
function drawBites(pool: PlayerId[], target: PracticeOptions['target'], limit: number, rng: Rng): PlayerId[] {
  const wanted = target === 'me' ? USER : target;
  const rest = shuffled(target === 'notMe' ? without(pool, USER) : pool, rng);
  const first = typeof wanted === 'number' && pool.includes(wanted) ? [wanted] : [];
  return [...first, ...without(rest, ...first)].slice(0, limit);
}

/** Whom the wolves bite when the user forces it. A player who cannot be bitten is replaced by a random one. */
export function forcedBites(game: GameState, forced: PlayerId[], rng: Rng): PlayerId[] {
  return canForce(game, forced) ? forced : drawBites(biteable(game), 'random', game.biteLimit, rng);
}

/** The forced bites go before the options. Null: nothing is forced, or it cannot be done. */
function wantedBites(game: GameState, { target }: PracticeOptions, forced: PlayerId[] | null) {
  const bites = forced && canForce(game, forced) ? forced : null;
  return { bites, target: forced && !bites ? ('random' as const) : target };
}

/** What the mates point at when they want something else than the user. They keep their pick as long as they can. */
function otherBites(game: GameState, mine: PlayerId[], current: PlayerId[] | undefined, target: PracticeOptions['target'], rng: Rng) {
  const pool = without(biteable(game), ...mine);
  const wanted = typeof target === 'number' && pool.includes(target) ? target : null;
  const stays = current !== undefined && current.length > 0 && current.every((id) => pool.includes(id));
  if (stays && (wanted === null || current.includes(wanted))) return current;
  return drawBites(pool, target, game.biteLimit, rng);
}

/** The other wolves react at once while the user is choosing. A confirmed choice is never touched. */
export function syncPack(desk: Desk, options: PracticeOptions, forced: PlayerId[] | null, agrees: MateAnswer): void {
  const { room, rng } = desk;
  const game = room.game!;
  if (game.phase !== 'night' || game.rounds[game.roundIndex] !== 'main' || game.biteLimit === 0 || room.pausedAt !== null) return;
  const pack = livingWolves(game);
  if (!pack.includes(USER) || room.drafts[USER]) return;
  const others = without(pack, USER);
  const mine = room.wolfPicks[USER] ?? null;
  const { mates } = options;
  const { bites, target } = wantedBites(game, options, forced);
  let targets = bites ?? (mates === 'follow' ? mine : null);
  if (!bites && mates === 'differ' && others.length > 0) targets = otherBites(game, mine ?? [], room.wolfPicks[others[0]!], target, rng);
  for (const id of others) {
    // A mate who refuses a wolf stays with the last other name, or has none.
    const joined = bites ?? targets?.filter((target) => !pack.includes(target) || agrees(id, target)) ?? null;
    if (joined?.length === 0 && targets!.length > 0) continue;
    must(desk.act(id, { type: 'wolfPick', targets: joined }));
  }
}

/** Confirms for the simulated wolves, and returns whom the pack bites. */
function answerPack(desk: Desk, options: PracticeOptions, forced: PlayerId[] | null): PlayerId[] {
  const { room, rng } = desk;
  const game = room.game!;
  const pack = livingWolves(game);
  const others = without(pack, USER);
  const isWolf = pack.includes(USER);
  let targets: PlayerId[] = [];
  if (game.biteLimit > 0 && pack.length > 0) {
    const hasConfirmed = isWolf && room.drafts[USER] !== undefined;
    const waits = isWolf && options.mates === 'follow' && others.length > 0 && room.wolfPicks[USER] === undefined;
    // The mates confirm what they point at. Without the user's own confirmation no wolf is bitten.
    const votes = pack.map((id) => ({ by: id, targets: room.wolfPicks[id] ?? [], confirmed: id === USER ? hasConfirmed : room.wolfPicks[id] !== undefined }));
    const { bites, target } = wantedBites(game, options, forced);
    // What the user has confirmed is one vote, also when the mates want something else.
    const isForced = bites !== null && !hasConfirmed;
    if (isForced) targets = bites;
    else if (!isWolf || waits) targets = drawBites(biteable(game), target, game.biteLimit, rng);
    else targets = settleBites(game, votes, room.settings.wolfTie, rng);
    // Settled now, so that the Guard may know the victims.
    for (const id of pack) must(desk.act(id, { type: 'wolfPick', targets }));
    // A forced wolf needs every confirmation, also that of the user.
    if (isForced && isWolf && targets.some((id) => pack.includes(id))) {
      must(desk.act(USER, { type: 'night', choice: { kind: 'wolf', targets } }));
    }
  }
  for (const id of others) must(desk.act(id, { type: 'night', choice: { kind: 'wolf', targets } }));
  return targets;
}

function couplePair(game: GameState, couple: PracticeOptions['couple'], targets: PlayerId[], rng: Rng): [PlayerId, PlayerId] | null {
  const others = shuffled(without(targets, USER), rng);
  const partner = (team: 'village' | 'wolf') => others.find((id) => ROLES[game.players[id]!.role].team === team);
  let pair: (PlayerId | undefined)[] = [];
  if (couple === 'withoutMe') pair = others;
  if (couple === 'meVillage') pair = [USER, partner('village')];
  if (couple === 'meWolf') pair = [USER, partner('wolf')];
  const [a, b] = pair;
  return a === undefined || b === undefined ? null : [a, b];
}

interface NightPlan {
  options: PracticeOptions;
  victims: PlayerId[];
  guardAvoids: boolean;
}

/** What the options ask for. Null: a random choice. */
function wantedChoice(game: GameState, task: NightTask, { options, victims, guardAvoids }: NightPlan, rng: Rng): NightChoice | null {
  switch (task.kind) {
    case 'cupid': {
      const pair = couplePair(game, options.couple, task.targets, rng);
      return pair && { kind: 'cupid', pair };
    }
    case 'guard': {
      const covered = task.targets.filter((id) => victims.includes(id));
      if (options.guard === 'cover') return covered.length > 0 ? { kind: 'guard', target: drawOne(covered, rng) } : null;
      return guardAvoids ? { kind: 'guard', target: drawOne([null, ...without(task.targets, ...victims)], rng) } : null;
    }
    case 'witch': {
      if (options.witch === 'random') return null;
      const { healable, poisonLeft, targets } = task;
      const heal = options.witch !== 'heal' || healable.length === 0 ? null : healable.includes(USER) ? USER : drawOne(healable, rng);
      const poison = options.witch === 'poisonMe' && poisonLeft && targets.includes(USER) ? USER : null;
      return { kind: 'witch', heal, poison };
    }
    default:
      return null;
  }
}

/** Every simulated player confirms this night step. The last answer may end it. */
export function answerNight(desk: Desk, options: PracticeOptions, forced: PlayerId[] | null, guardAvoids: boolean): void {
  const { step } = desk.room;
  const { players, rounds, roundIndex } = desk.room.game!;
  const victims = rounds[roundIndex] === 'main' ? answerPack(desk, options, forced) : [];
  const plan = { options, victims, guardAvoids };
  for (const { id, alive } of players) {
    if (desk.room.step !== step) return;
    if (id === USER || !alive || desk.room.drafts[id]) continue;
    const game = desk.room.game!;
    const view = privateView(game, id);
    const choice = view.kind === 'night' ? wantedChoice(game, view.task, plan, desk.rng) : null;
    const action: SeatAction | null = choice ? { type: 'night', choice } : botAction(view, desk.rng);
    if (action) must(desk.act(id, action));
    if (action?.type === 'inspect') must(desk.act(id, { type: 'night', choice: { kind: 'seer' } }));
  }
}

const weightOf = (game: GameState, id: PlayerId) => {
  const view = privateView(game, id);
  return view.kind === 'ballot' || view.kind === 'verdict' ? view.weight : 0;
};

/** Lovers may not nominate each other. */
const mayVote = ({ phase, players }: GameState, id: PlayerId, target: PlayerId) =>
  phase !== 'vote' || players[id]!.loverId !== target;

/** The few votes that make it even, all others stay blank. Null: impossible with these voters. */
function tieBallots(game: GameState, sims: PlayerId[], rng: Rng): Map<PlayerId, PlayerId> | null {
  const { candidates, ballots } = game.poll!;
  const mine = ballots.find(({ by }) => by === USER)?.to ?? null;
  const names = shuffled(candidates, rng);
  // The double vote of a Mayor is left out: single votes always do.
  const voters = shuffled(sims, rng).filter((id) => weightOf(game, id) === 1);
  if (mine !== null) {
    const weight = weightOf(game, USER);
    for (const rival of without(names, mine)) {
      const against = voters.filter((id) => mayVote(game, id, rival)).slice(0, weight);
      if (against.length === weight) return new Map(against.map((id) => [id, rival]));
    }
    return null;
  }
  for (const first of names) {
    for (const second of without(names, first)) {
      const a = voters.find((id) => mayVote(game, id, first));
      const b = voters.find((id) => id !== a && mayVote(game, id, second));
      if (a !== undefined && b !== undefined) return new Map([[a, first], [b, second]]);
    }
  }
  return null;
}

function tieJudgements(game: GameState, sims: PlayerId[], rng: Rng): Map<PlayerId, JudgeVote> | null {
  const { id: accused, votes } = game.trial!;
  const canDie = (id: PlayerId) => game.players[id]!.loverId !== accused;
  const cast = votes.find(({ by }) => by === USER)?.vote ?? 'skip';
  const mine = cast === 'die' && !canDie(USER) ? 'live' : cast;
  const voters = shuffled(sims, rng).filter((id) => weightOf(game, id) === 1);
  const hanging = voters.filter(canDie);
  if (mine === 'skip') {
    const [a] = hanging;
    const b = voters.find((id) => id !== a);
    return a === undefined || b === undefined ? null : new Map([[a, 'die'], [b, 'live']]);
  }
  const weight = weightOf(game, USER);
  const against = (mine === 'live' ? hanging : voters).slice(0, weight);
  return against.length < weight ? null : new Map(against.map((id) => [id, mine === 'live' ? 'die' : 'live']));
}

/** The answer of one simulated voter. Null: a random one. */
function pollAnswers(game: GameState, { votes }: PracticeOptions, sims: PlayerId[], rng: Rng): (id: PlayerId) => SeatAction | null {
  const wanted = votes === 'me' ? USER : votes;
  if (game.phase === 'verdict') {
    const { id: accused, voters, votes: cast } = game.trial!;
    const judge = (vote: JudgeVote): SeatAction => ({ type: 'judge', vote });
    if (votes === 'tie') {
      const tie = tieJudgements(game, sims, rng);
      return (id) => tie && judge(tie.get(id) ?? 'skip');
    }
    if (votes === 'follow' && voters.includes(USER)) {
      const mine = cast.find(({ by }) => by === USER)?.vote ?? 'skip';
      return () => judge(mine);
    }
    return (id) => (wanted === accused ? judge(game.players[id]!.loverId === accused ? 'skip' : 'die') : null);
  }

  const { candidates, voters, ballots } = game.poll!;
  const ballot = (id: PlayerId, target: PlayerId | null): SeatAction => ({
    type: 'ballot',
    target: target !== null && mayVote(game, id, target) ? target : null,
  });
  if (votes === 'tie') {
    const tie = tieBallots(game, sims, rng);
    return (id) => tie && ballot(id, tie.get(id) ?? null);
  }
  if (votes === 'follow' && voters.includes(USER)) {
    const mine = ballots.find(({ by }) => by === USER)?.to ?? null;
    return (id) => ballot(id, mine);
  }
  return (id) => (typeof wanted === 'number' && candidates.includes(wanted) ? ballot(id, wanted) : null);
}

/**
 * Every simulated player votes: election, nomination, or life and death. With `accused` all of them nominate
 * that player, and so does the user who has not voted yet.
 */
export function answerPoll(desk: Desk, options: PracticeOptions, accused?: PlayerId): void {
  const game = desk.room.game!;
  const { voters } = game.phase === 'verdict' ? game.trial! : game.poll!;
  const sims = without(voters, USER);
  if (accused !== undefined && game.phase === 'vote') {
    const hasVoted = game.poll!.ballots.some(({ by }) => by === USER);
    const named = voters.includes(USER) && !hasVoted && mayVote(game, USER, accused) ? [USER, ...sims] : sims;
    for (const id of named) must(desk.act(id, { type: 'ballot', target: mayVote(game, id, accused) ? accused : null }));
    return;
  }
  const answerOf = pollAnswers(game, options, sims, desk.rng);
  for (const id of sims) {
    const action = answerOf(id) ?? botAction(privateView(game, id), desk.rng);
    if (action) must(desk.act(id, action));
  }
}

/** A simulated Mayor names the next one. The user does it alone. */
export function answerHeir(desk: Desk): void {
  const game = desk.room.game!;
  const from = game.heirFrom!;
  const action = from === USER ? null : botAction(privateView(game, from), desk.rng);
  if (action) must(desk.act(from, action));
}
