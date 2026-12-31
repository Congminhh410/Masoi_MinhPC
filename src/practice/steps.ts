import { hasFateNext } from '../engine';
import type { GameState, NightRound, RoleId } from '../engine';
import { nightRounds } from '../engine/night';

export type StepId =
  | NightRound
  | 'dawn'
  | 'lastWords'
  | 'successor'
  | 'heirResult'
  | 'election'
  | 'electionResult'
  | 'discussion'
  | 'vote'
  | 'gallows'
  | 'verdict'
  | 'result'
  | 'fate'
  | 'end';

export interface Step {
  /** Number of the night, and of the day that follows it. */
  night: number;
  id: StepId;
}

/** One night and its day. The death of a Mayor may add the steps of the heir after the last one, see `rankOf`. */
const ORDER: StepId[] = [
  'thief',
  'cupid',
  'main',
  'witch',
  'dawn',
  'lastWords',
  'successor',
  'heirResult',
  'election',
  'electionResult',
  'discussion',
  'vote',
  'gallows',
  'verdict',
  'result',
  'fate',
  'end',
];
const rankOfId = (id: StepId) => ORDER.indexOf(id);

const RESULTS = { election: 'electionResult', lynch: 'result', succession: 'heirResult' } as const;

export function stepOf({ phase, night, rounds, roundIndex, result }: GameState): Step {
  if (phase === 'night') return { night, id: rounds[roundIndex]! };
  if (phase !== 'result') return { night, id: phase };
  return { night, id: result!.stage === 'fate' ? 'fate' : RESULTS[result!.kind] };
}

export const isNightStep = (id: StepId): boolean => rankOfId(id) < rankOfId('dawn');

function rankOf(game: GameState): number {
  const { id } = stepOf(game);
  const isExtra = id === 'lastWords' || id === 'successor' || id === 'heirResult';
  return isExtra && game.afterQueue === 'night' ? rankOfId('fate') + 0.5 : rankOfId(id);
}

/** The game has not come to `target` yet. */
export function isBefore(game: GameState, target: Step): boolean {
  return game.night < target.night || (game.night === target.night && rankOf(game) < rankOfId(target.id));
}

/** What the deck and the rules always have. Steps that only some deaths bring are missing. */
function plannedSteps({ config: { counts, rules } }: GameState, night: number): StepId[] {
  const election: StepId[] = night === 1 && rules.mayor ? ['election', 'electionResult'] : [];
  return [...nightRounds(counts, night), 'dawn', ...election, 'discussion', 'vote', 'gallows', 'verdict', 'result', 'fate'];
}

/** One round ahead, up to the same step of the next night. */
export function comingSteps(game: GameState): Step[] {
  if (game.phase === 'end') return [];
  const { night } = game;
  const rank = rankOf(game);
  // Thief and Cupid have no step in the next night.
  const last = Math.max(rank, rankOfId('main'));
  // A result without an accused, such as a tie, ends the day.
  const isLast = game.phase === 'result' && game.result!.kind === 'lynch' && !hasFateNext(game.result!);
  return [
    ...plannedSteps(game, night).filter((id) => rankOfId(id) > rank && !(isLast && id === 'fate')).map((id) => ({ night, id })),
    ...plannedSteps(game, night + 1).filter((id) => rankOfId(id) <= last).map((id) => ({ night: night + 1, id })),
  ];
}

/** The night step in which a role has something to do. */
export function ownRound(role: RoleId): NightRound | null {
  switch (role) {
    case 'thief':
    case 'cupid':
    case 'witch':
      return role;
    case 'werewolf':
    case 'wolfCub':
    case 'seer':
    case 'guard':
    case 'hunter':
      return 'main';
    default:
      return null;
  }
}
