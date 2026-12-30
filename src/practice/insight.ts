import type { Room } from '../../server/room';
import { isWolfRole } from '../engine';
import type { DeathCause, GameState, JudgeVote, LogEntry, NightChoice, PlayerId, RoleId } from '../engine';
import { USER } from './simulate';
import { stepOf } from './steps';
import type { SeatMove } from './table';

export interface Check {
  id: PlayerId;
  isWolf: boolean;
}

export type NightWorker = 'thief' | 'cupid' | 'guard' | 'wolf' | 'seer' | 'hunter' | 'witch';

export interface GodSeat {
  id: PlayerId;
  name: string;
  role: RoleId;
  loverId: PlayerId | null;
  alive: boolean;
  /** Null for the living. */
  cause: DeathCause | null;
  /** A bitten Cursed, who becomes a wolf when the next night starts. */
  turned: boolean;
  /** The wolves aim at this player now. */
  aimed: boolean;
}

export interface GodView {
  seats: GodSeat[];
  /** Everybody the deck wakes up in this night. */
  order: { worker: NightWorker; now: boolean }[];
  /** What a seat chooses in this step or has chosen in this night, and by day whom the Hunter takes along. */
  choices: SeatMove[];
  ballots: { seat: PlayerId; vote: PlayerId | null | JudgeVote }[];
  /** Since the last night started. */
  deaths: { id: PlayerId; cause: DeathCause }[];
  log: LogEntry[];
}

const deathsIn = (log: LogEntry[]) =>
  log.flatMap(({ key, params }) => (key === 'died' ? [{ id: params.id as PlayerId, cause: params.cause as DeathCause }] : []));

const sinceNight = ({ log }: GameState) => log.slice(log.findLastIndex(({ key }) => key === 'nightStarted') + 1);

const isMainOver = ({ phase, rounds, roundIndex }: GameState) => phase === 'night' && rounds[roundIndex] === 'witch';

/** The choices of the main round while the Witch is awake. By day only the pick of the Hunter still counts. */
function settledChoices(game: GameState): SeatMove[] {
  const { players, nightData, hunterPick } = game;
  const night = isMainOver(game);
  return players
    .filter(({ alive }) => alive)
    .flatMap(({ id: seat, role }): SeatMove[] => {
      const choose = (choice: NightChoice): SeatMove[] => [{ seat, action: { type: 'night', choice } }];
      if (role === 'hunter' && (night || (game.phase !== 'night' && hunterPick !== null))) {
        return choose({ kind: 'hunter', target: night ? nightData.hunter : hunterPick });
      }
      if (!night) return [];
      if (isWolfRole(role)) return game.biteLimit > 0 ? choose({ kind: 'wolf', targets: nightData.bites }) : [];
      if (role === 'guard') return choose({ kind: 'guard', target: nightData.guard });
      if (role === 'seer' && nightData.inspected !== null) return [{ seat, action: { type: 'inspect', target: nightData.inspected } }];
      return [];
    });
}

function nightOrder(game: GameState): GodView['order'] {
  const { counts } = game.config;
  const { id: now } = stepOf(game);
  const entry = (worker: NightWorker, isInDeck: boolean, round: string = 'main') => (isInDeck ? [{ worker, now: now === round }] : []);
  return [
    ...entry('thief', game.night === 1 && counts.thief > 0, 'thief'),
    ...entry('cupid', game.night === 1 && counts.cupid > 0, 'cupid'),
    ...entry('guard', counts.guard > 0),
    ...entry('wolf', true),
    ...entry('seer', counts.seer > 0 || counts.apprentice > 0),
    ...entry('hunter', counts.hunter > 0),
    ...entry('witch', counts.witch > 0, 'witch'),
  ];
}

function castVotes({ phase, poll, trial }: GameState): GodView['ballots'] {
  if (trial && phase !== 'gallows') return trial.votes.map(({ by, vote }) => ({ seat: by, vote }));
  return poll?.ballots.map(({ by, to }) => ({ seat: by, vote: to })) ?? [];
}

/** Everything about the game, for the person who practises. `moves` comes from `preview`. */
export function godView({ game: state, wolfPicks }: Room, moves: SeatMove[]): GodView {
  const game = state!;
  const deaths = deathsIn(game.log);
  // Nothing to tell about a pick that a confirmation repeats, or about somebody without a task.
  const choices = moves.filter(({ action }) => {
    if (action.type === 'night') return action.choice.kind !== 'idle' && action.choice.kind !== 'seer';
    return action.type === 'inspect' || action.type === 'heir';
  });
  const bites = choices.flatMap(({ action }) => (action.type === 'night' && action.choice.kind === 'wolf' ? action.choice.targets : []));
  const aimed = isMainOver(game) ? game.nightData.bites : [...bites, ...(wolfPicks[USER] ?? [])];
  return {
    seats: game.players.map(({ id, name, role, loverId, alive, turned }) => ({
      id,
      name,
      role,
      loverId,
      alive,
      cause: deaths.find((death) => death.id === id)?.cause ?? null,
      turned,
      aimed: aimed.includes(id),
    })),
    order: nightOrder(game),
    choices: [...settledChoices(game), ...choices],
    ballots: [
      ...castVotes(game),
      ...moves.flatMap(({ seat, action }): GodView['ballots'] => {
        if (action.type === 'ballot') return [{ seat, vote: action.target }];
        return action.type === 'judge' ? [{ seat, vote: action.vote }] : [];
      }),
    ].sort((a, b) => a.seat - b.seat),
    deaths: deathsIn(sinceNight(game)),
    log: game.log,
  };
}

/** The checks of the user as the Seer. Somebody else may be the Seer before, or after the death of the user. */
function userChecks({ log, players }: GameState): (Check & { night: number })[] {
  const { role, changedNight } = players[USER]!;
  const checks: (Check & { night: number })[] = [];
  if (role !== 'seer') return checks;
  let night = 0;
  let isDead = false;
  for (const { key, params } of log) {
    if (key === 'nightStarted') {
      if (isDead) break;
      night = params.night as number;
    }
    if (key === 'died' && params.id === USER) isDead = true;
    if (key === 'inspected' && night >= (changedNight ?? 1)) checks.push({ id: params.id as PlayerId, isWolf: params.isWolf as boolean, night });
  }
  return checks;
}

/** What the user as the Seer learned in this night, or in the one before this day. */
export function ownCheck(game: GameState): Check | null {
  const check = userChecks(game).findLast(({ night }) => night === game.night);
  return check ? { id: check.id, isWolf: check.isWolf } : null;
}

export type Fact =
  | { kind: 'potions'; heal: boolean; poison: boolean }
  | { kind: 'covered' | 'aimed'; id: PlayerId | null }
  | { kind: 'checks'; checks: Check[] }
  | { kind: 'armour'; left: number }
  | { kind: 'foolShown'; canVote: boolean }
  | { kind: 'becameWolf' }
  | { kind: 'wolves'; count: number }
  /** Two bites, none, or one instead of two, because of a death. */
  | { kind: 'double' | 'blocked' | 'cubLost'; tonight: boolean };

/** What the user knows about the own role. `all`: also what only the wolves know. */
export function situationFacts({ game: state, drafts }: Room, all: boolean): Fact[] {
  const game = state!;
  const { players, phase, nightData, biteLimit, pending } = game;
  const { role, armour, revealed, canVote, changedNight } = players[USER]!;
  const facts: Fact[] = [];
  switch (role) {
    case 'witch':
      facts.push({ kind: 'potions', heal: game.healLeft, poison: game.poisonLeft });
      break;
    case 'guard':
      facts.push({ kind: 'covered', id: isMainOver(game) ? nightData.guard : game.lastGuarded });
      break;
    case 'seer':
      facts.push({ kind: 'checks', checks: userChecks(game).map(({ id, isWolf }) => ({ id, isWolf })) });
      break;
    case 'hunter': {
      // The pick of the last night is gone as soon as a new one starts.
      const draft = drafts[USER];
      const confirmed = draft?.type === 'night' && draft.choice.kind === 'hunter' ? draft.choice.target : null;
      const tonight = isMainOver(game) ? nightData.hunter : confirmed;
      facts.push({ kind: 'aimed', id: phase === 'night' ? tonight : game.hunterPick });
      break;
    }
    case 'elder':
      facts.push({ kind: 'armour', left: armour });
      break;
    case 'fool':
      if (revealed) facts.push({ kind: 'foolShown', canVote });
      break;
  }
  if (isWolfRole(role) || all) {
    if (isWolfRole(role) && changedNight !== null) facts.push({ kind: 'becameWolf' });
    facts.push({ kind: 'wolves', count: players.filter((player) => player.alive && isWolfRole(player.role)).length });
    const tonight = phase === 'night';
    const keepsOne = game.config.rules.diseasedCub === 'cubOnly' && pending.blocked && pending.double;
    if (tonight ? game.cubLost : keepsOne) facts.push({ kind: 'cubLost', tonight });
    else if (tonight ? biteLimit === 0 : pending.blocked) facts.push({ kind: 'blocked', tonight });
    else if (tonight ? biteLimit === 2 : pending.double) facts.push({ kind: 'double', tonight });
  }
  return facts;
}
