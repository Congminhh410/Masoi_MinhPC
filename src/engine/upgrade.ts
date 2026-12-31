import { resultStage } from './day';
import { bySeat, loseTitle } from './deaths';
import { addLog } from './state';
import type { GameState, HouseRules, PlayerId } from './types';

/*
 * Saved games and rooms may come from an older version. The types describe the current version; here the
 * fields that were added later may still be missing. A current state stays as it is.
 */

/** Before the Mayor became an option, every game had one. Later options are off in an older game. */
export function upgradeRules(rules: HouseRules, running: boolean): HouseRules {
  return {
    ...rules,
    mayor: rules.mayor ?? running,
    hunterLynch: rules.hunterLynch ?? false,
    nightLastWords: rules.nightLastWords ?? false,
    mayorSuccessor: rules.mayorSuccessor ?? false,
    wolfBiteWolf: rules.wolfBiteWolf ?? false,
    wolfMustBite: rules.wolfMustBite ?? false,
    diseasedCub: rules.diseasedCub ?? 'block',
  };
}

/** Last words used to be a private turn, also for the executed, with the shot of the Hunter and the heir of the Mayor. */
interface OldState {
  queue: (PlayerId | { id: PlayerId })[];
  /** Dead players whose death was not announced yet. */
  unannounced?: PlayerId[];
}

export function upgradeState(state: GameState): GameState {
  const { unannounced = [], queue, ...rest } = state as Omit<GameState, 'queue'> & OldState;
  const { announcement, result } = state;
  const isOld = queue.some((turn) => typeof turn !== 'number');
  const next: GameState = {
    ...rest,
    config: { ...state.config, rules: upgradeRules(state.config.rules, true) },
    mayorSince: state.mayorSince ?? 0,
    heirFrom: state.heirFrom ?? null,
    nightData: { ...state.nightData, hunter: state.nightData.hunter ?? null },
    hunterPick: state.hunterPick ?? null,
    cubLost: state.cubLost ?? false,
    cubDied: state.cubDied ?? (state.biteLimit === 2 || (state.cubLost ?? false)),
    // A turn in progress becomes plain last words.
    queue: isOld && state.phase !== 'lastWords' ? [] : queue.map((turn) => (typeof turn === 'number' ? turn : turn.id)),
    trial: state.trial ?? null,
    log: [...state.log],
  };
  if (unannounced.length > 0) addLog(next, 'extraDeaths', { ids: bySeat(unannounced) });
  const mayorLost = loseTitle(next);
  next.announcement = announcement && { deaths: announcement.deaths, mayorLost: announcement.mayorLost ?? mayorLost };
  next.result = result && {
    ...result,
    stage: resultStage(result),
    verdict: result.verdict ?? null,
    mayorLost: result.mayorLost ?? mayorLost,
  };
  return next;
}
