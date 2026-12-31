import { canCondemn, hasFateNext, isLoverVote, voteWeight } from './day';
import { eligibleHeirs } from './deaths';
import { currentRound, healProblem, jobOf, nightTargets, thiefForced, tonightsVictims } from './night';
import { isWolfRole, teamOf } from './roles';
import { rolesInGame } from './setup';
import { playerOf } from './state';
import type {
  Announcement,
  DeathCause,
  GameState,
  HouseRules,
  LogEntry,
  NightRound,
  Phase,
  Player,
  PlayerId,
  PollResult,
  RoleId,
  Timers,
  Winner,
} from './types';

export type NightTask =
  | { kind: 'idle' }
  | { kind: 'thief'; cards: RoleId[]; forced: boolean }
  | { kind: 'cupid'; targets: PlayerId[] }
  | { kind: 'guard'; targets: PlayerId[]; lastGuarded: PlayerId | null }
  | {
      kind: 'wolf';
      targets: PlayerId[];
      pack: PlayerId[];
      /** Chosen by the wolves before this one on a shared device. */
      current: PlayerId[];
      /** 0: the Diseased was bitten last night. 2: the Wolf Cub died. */
      limit: 0 | 1 | 2;
      /** The Wolf Cub died, but the bitten Diseased leaves the pack one bite. */
      cubLost: boolean;
      /** The Wolf Cub died since the last night started: the news for the pack, with every `limit`. */
      cubDied: boolean;
      /** The player became a wolf this night. */
      isNew: boolean;
    }
  | {
      kind: 'seer';
      targets: PlayerId[];
      inspected: { id: PlayerId; isWolf: boolean } | null;
      /** The Apprentice became the Seer this night. */
      isNew: boolean;
    }
  | { kind: 'hunter'; targets: PlayerId[] }
  | {
      kind: 'witch';
      targets: PlayerId[];
      victimHidden: boolean;
      victims: PlayerId[];
      healLeft: boolean;
      poisonLeft: boolean;
      healable: PlayerId[];
      bothAllowed: boolean;
    };

export type PrivateView =
  | { kind: 'none' }
  | {
      kind: 'night';
      /** The player's own role, shown before the first turn of the game only. */
      card: RoleId | null;
      loverId: PlayerId | null;
      task: NightTask;
    }
  | { kind: 'successor'; heirs: PlayerId[] }
  | { kind: 'ballot'; options: { id: PlayerId; isLover: boolean }[]; weight: 1 | 2 }
  | {
      kind: 'verdict';
      /** False for the lover of the accused, whose vote for death counts as one for life. */
      canDie: boolean;
      weight: 1 | 2;
    };

export interface PublicPlayer {
  id: PlayerId;
  name: string;
  alive: boolean;
  canVote: boolean;
  isMayor: boolean;
  /** Known to everybody: only a Fool who showed the card. */
  shownRole: RoleId | null;
}

export interface PublicView {
  phase: Phase;
  night: number;
  timers: Timers;
  /** From the setup only: never who holds a role, or which cards lie in the spares. */
  roles: RoleId[];
  rules: HouseRules;
  players: PublicPlayer[];
  /** The vote of the Mayor counts twice in this round. */
  mayorDouble: boolean;
  /** Players who still have to take a turn, in passing order. For last words: the speaker. */
  waitingFor: PlayerId[];
  nightRound: { kind: NightRound; index: number; total: number; loversInDeck: boolean } | null;
  announcement: Announcement | null;
  poll: { kind: 'election' | 'lynch'; round: 1 | 2; voterCount: number; candidates: PlayerId[] } | null;
  /** The player on the gallows, with the totals of the nomination. Never who voted for what. */
  trial: { id: PlayerId; totals: PollResult['totals']; voterCount: number } | null;
  result: PollResult | null;
  log: LogEntry[];
  /** Filled only when the game is over. */
  ending: {
    winner: Winner;
    /** What decided the game. Null: not known, from an older version. */
    last: { kind: 'night'; deaths: PlayerId[] } | { kind: 'lynch'; result: PollResult } | null;
    sideWinners: PlayerId[];
    players: {
      id: PlayerId;
      dealtRole: RoleId;
      role: RoleId;
      loverId: PlayerId | null;
      /** null: alive at the end. */
      cause: DeathCause | null;
      won: boolean;
    }[];
  } | null;
}

function nightTask(state: GameState, id: PlayerId): NightTask {
  const kind = jobOf(state, id);
  const targets = nightTargets(state, id, kind);
  const isNew = playerOf(state, id).changedNight === state.night;
  switch (kind) {
    case 'idle':
      return { kind };
    case 'thief':
      return { kind, cards: [...state.spares], forced: thiefForced(state) };
    case 'cupid':
    case 'hunter':
      return { kind, targets };
    case 'guard':
      return { kind, targets, lastGuarded: state.config.rules.guardNoRepeat ? state.lastGuarded : null };
    case 'wolf': {
      // By role, not by team: a turned Cursed who died before waking up stays unknown to the pack.
      const pack = state.players.filter((p) => isWolfRole(p.role) && p.id !== id).map((p) => p.id);
      const { biteLimit: limit, cubLost, cubDied } = state;
      return { kind, targets, pack, current: [...state.nightData.bites], limit, cubLost, cubDied, isNew };
    }
    case 'seer': {
      const { inspected } = state.nightData;
      return {
        kind,
        targets,
        inspected:
          inspected === null ? null : { id: inspected, isWolf: teamOf(playerOf(state, inspected)) === 'wolf' },
        isNew,
      };
    }
    case 'witch': {
      const { rules } = state.config;
      const victimHidden = rules.witchHideVictim && !state.healLeft;
      const victims = tonightsVictims(state);
      return {
        kind,
        targets,
        victimHidden,
        victims: victimHidden ? [] : victims,
        healLeft: state.healLeft,
        poisonLeft: state.poisonLeft,
        healable: victims.filter((victim) => healProblem(state, id, victim) === null),
        bothAllowed: rules.witchBothPotions,
      };
    }
  }
}

/** What one player may see now. Players without a task and dead players get the same shape. */
export function privateView(state: GameState, playerId: PlayerId): PrivateView {
  const player = playerOf(state, playerId);
  switch (state.phase) {
    case 'night': {
      const meetsLover = state.night === 1 && currentRound(state) === 'main';
      return {
        kind: 'night',
        card: state.night === 1 && state.roundIndex === 0 ? player.role : null,
        loverId: meetsLover ? player.loverId : null,
        task: nightTask(state, playerId),
      };
    }
    case 'successor':
      return state.heirFrom === playerId ? { kind: 'successor', heirs: eligibleHeirs(state) } : { kind: 'none' };
    case 'election':
    case 'vote': {
      const poll = state.poll!;
      if (!poll.voters.includes(playerId)) return { kind: 'none' };
      return {
        kind: 'ballot',
        options: poll.candidates.map((id) => ({ id, isLover: isLoverVote(state, playerId, id) })),
        weight: state.phase === 'vote' ? voteWeight(state, playerId) : 1,
      };
    }
    case 'verdict':
      if (!state.trial!.voters.includes(playerId)) return { kind: 'none' };
      return { kind: 'verdict', canDie: canCondemn(state, playerId), weight: voteWeight(state, playerId) };
    default:
      return { kind: 'none' };
  }
}

function waitingFor(state: GameState): PlayerId[] {
  switch (state.phase) {
    case 'night':
      return state.players.map((p) => p.id).filter((id) => !state.submitted.includes(id));
    case 'lastWords':
      return state.queue.slice(0, 1);
    case 'successor':
      return [state.heirFrom!];
    case 'election':
    case 'vote': {
      const { voters, ballots } = state.poll!;
      return voters.filter((id) => !ballots.some((ballot) => ballot.by === id));
    }
    case 'verdict': {
      const { voters, votes } = state.trial!;
      return voters.filter((id) => !votes.some((entry) => entry.by === id));
    }
    default:
      return [];
  }
}

/** Announced deaths since the last night started, by seat. During the discussion: who died last night. */
export function nightDeaths(log: LogEntry[]): PlayerId[] {
  const start = log.map((entry) => entry.key).lastIndexOf('nightStarted');
  return log
    .slice(start + 1)
    .filter((entry) => entry.key === 'dawnDeaths' || entry.key === 'extraDeaths')
    .flatMap((entry) => entry.params.ids as PlayerId[])
    .sort((a, b) => a - b);
}

function causeOfDeath(state: GameState, id: PlayerId): DeathCause | null {
  const death = state.log.find((entry) => entry.key === 'died' && entry.params.id === id);
  return death ? (death.params.cause as DeathCause) : null;
}

/** Also true for the dead of the winning side. */
function hasWon(state: GameState, player: Player): boolean {
  if (state.sideWinners.includes(player.id)) return true;
  switch (state.winner) {
    case 'village':
    case 'wolf':
      return teamOf(player) === state.winner;
    case 'lovers':
      return player.loverId !== null;
    case 'tanner':
    case 'fool':
      return player.role === state.winner;
    default:
      return false;
  }
}

function lastEvent({ announcement, result }: GameState): NonNullable<PublicView['ending']>['last'] {
  if (result?.kind === 'lynch') return { kind: 'lynch', result };
  return announcement && { kind: 'night', deaths: [...announcement.deaths] };
}

/**
 * While the count of a verdict is shown, the fate of the accused comes next: until then everything looks as it did
 * during the vote.
 */
function beforeFate(state: GameState): Pick<PublicView, 'players' | 'log'> {
  const { outcome, mayorLost } = state.result!;
  const open = state.log.filter((entry) => entry.visibility === 'public');
  const dead = outcome.type === 'lynched' ? outcome.deaths : [];
  const fool = outcome.type === 'foolRevealed' ? outcome : null;
  const titles = open.filter(({ key }) => key === 'mayorElected' || key === 'mayorNamed');
  const mayorId = mayorLost ? titles.at(-1)?.params.id : state.mayorId;
  return {
    players: state.players.map((p) => ({
      id: p.id,
      name: p.name,
      alive: p.alive || dead.includes(p.id),
      canVote: p.canVote || (p.id === fool?.id && fool.losesVote),
      isMayor: mayorId === p.id,
      shownRole: p.revealed && p.id !== fool?.id ? p.role : null,
    })),
    log: open.slice(0, open.map(({ key }) => key).lastIndexOf('accused') + 1),
  };
}

/** What everybody may see. Roles and the secret log appear only at the end. */
export function publicView(state: GameState): PublicView {
  const over = state.phase === 'end';
  const polling = state.phase === 'election' || state.phase === 'vote';
  const isFateNext = state.phase === 'result' && hasFateNext(state.result!);
  return {
    phase: state.phase,
    night: state.night,
    timers: { ...state.config.timers },
    roles: rolesInGame(state.config.counts),
    rules: { ...state.config.rules },
    players: state.players.map((p) => ({
      id: p.id,
      name: p.name,
      alive: p.alive,
      canVote: p.canVote,
      isMayor: state.mayorId === p.id,
      shownRole: p.revealed ? p.role : null,
    })),
    mayorDouble: state.mayorId !== null && voteWeight(state, state.mayorId) === 2,
    waitingFor: waitingFor(state),
    nightRound:
      state.phase === 'night'
        ? {
            kind: currentRound(state),
            index: state.roundIndex,
            total: state.rounds.length,
            loversInDeck: state.config.counts.cupid > 0,
          }
        : null,
    announcement: state.phase === 'dawn' ? state.announcement : null,
    poll: polling
      ? {
          kind: state.phase === 'election' ? 'election' : 'lynch',
          round: state.poll!.round,
          voterCount: state.poll!.voters.length,
          candidates: [...state.poll!.candidates],
        }
      : null,
    trial:
      state.phase === 'gallows' || state.phase === 'verdict'
        ? { id: state.trial!.id, totals: state.trial!.totals, voterCount: state.trial!.voters.length }
        : null,
    result: state.phase === 'result' ? state.result : null,
    log: state.log.filter((entry) => over || entry.visibility === 'public'),
    ending: over
      ? {
          winner: state.winner!,
          last: lastEvent(state),
          sideWinners: [...state.sideWinners],
          players: state.players.map((player) => ({
            id: player.id,
            dealtRole: player.dealtRole,
            role: player.turned ? 'werewolf' : player.role,
            loverId: player.loverId,
            cause: causeOfDeath(state, player.id),
            won: hasWon(state, player),
          })),
        }
      : null,
    ...(isFateNext && beforeFate(state)),
  };
}
