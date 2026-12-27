import { useState } from 'react';
import { ROLES } from '../engine';
import type { NightChoice, NightRound, NightTask, PlayerId } from '../engine';
import { T } from './text';

const text = T.night;

/** A heading and exactly two lines for every task, so that the card looks alike for everybody. */
export function taskText(task: NightTask, name: (id: PlayerId) => string, pickedCount: number): string[] {
  switch (task.kind) {
    case 'idle':
      return text.idle;
    case 'thief':
      return [text.thief, task.forced ? text.thiefForced : text.thiefFree, task.forced ? '' : text.thiefKeep];
    case 'cupid':
      return [text.cupid, text.cupidPicked(pickedCount), text.cupidSelf];
    case 'guard':
      return [text.guard, text.guardHint, text.guardNone];
    case 'wolf':
      return [
        text.wolf,
        text.pack(task.pack.map(name).join(', ')),
        task.current === null ? text.packNone : text.packChose(name(task.current)),
      ];
    case 'seer': {
      const { inspected } = task;
      if (!inspected) return [text.seer, text.seerHint, text.seerOnce];
      return [text.seer, (inspected.isWolf ? text.seerWolf : text.seerSafe)(name(inspected.id)), text.seerOnce];
    }
    case 'witch': {
      const victim = task.victim === null ? text.witchNoVictim : text.witchVictim(name(task.victim));
      return [
        text.witch,
        task.victimHidden ? text.witchHidden : victim,
        text.witchPotions(task.healLeft, task.poisonLeft),
      ];
    }
  }
}

interface NightPickInput {
  task: NightTask;
  round: NightRound;
  seat: PlayerId;
  players: { alive: boolean }[];
  /** A choice made earlier in this turn, to start from. */
  initial?: NightChoice;
  onInspect(target: PlayerId): void;
}

function initialPicks(task: NightTask, initial?: NightChoice): PlayerId[] {
  switch (initial?.kind) {
    case 'cupid':
      return initial.pair;
    case 'guard':
    case 'wolf':
      return initial.target === null ? [] : [initial.target];
    case 'witch':
      return initial.poison === null ? [] : [initial.poison];
    default:
      return task.kind === 'wolf' && task.current !== null ? [task.current] : [];
  }
}

function initialOptions(initial?: NightChoice): [boolean, boolean] {
  if (initial?.kind === 'thief') return [initial.card === 0, initial.card === 1];
  if (initial?.kind === 'witch') return [initial.heal, initial.poison !== null];
  return [false, false];
}

/** What a player has tapped in one night turn, and which buttons can be tapped. */
export function useNightPick({ task, round, seat, players, initial, onInspect }: NightPickInput) {
  const [picked, setPicked] = useState(() => initialPicks(task, initial));
  /** The two cards of the thief round, or the two extra buttons of the witch round. */
  const [options, setOptions] = useState(() => initialOptions(initial));
  const [target = null] = picked;
  const [heal, poison] = options;

  function pick(id: PlayerId) {
    if (task.kind === 'seer') {
      onInspect(id);
      return;
    }
    const max = task.kind === 'cupid' ? 2 : 1;
    setPicked(picked.includes(id) ? picked.filter((other) => other !== id) : [...picked, id].slice(-max));
  }

  function pickOption(index: 0 | 1) {
    const next: [boolean, boolean] = round === 'thief' ? [false, false] : [...options];
    next[index] = !options[index];
    setOptions(next);
    if (task.kind === 'witch' && !next[1]) setPicked([]);
  }

  function choice(): NightChoice {
    switch (task.kind) {
      case 'thief':
        return { kind: 'thief', card: options[0] ? 0 : options[1] ? 1 : null };
      case 'cupid':
        return { kind: 'cupid', pair: [picked[0]!, picked[1]!] };
      case 'guard':
      case 'wolf':
        return { kind: task.kind, target };
      case 'witch':
        return { kind: 'witch', heal, poison: poison ? target : null };
      default:
        return { kind: task.kind };
    }
  }

  function isDisabled(id: PlayerId): boolean {
    if (task.kind === 'idle' || task.kind === 'thief') return !players[id]!.alive;
    if (task.kind === 'seer' && task.inspected) return id !== task.inspected.id;
    if (task.kind === 'witch' && !poison) return true;
    return !task.targets.includes(id);
  }

  function tag(id: PlayerId): string {
    if (task.kind === 'wolf' && (id === seat || task.pack.includes(id))) return text.wolfTag;
    if (task.kind === 'guard' && id === task.lastGuarded) return text.lastNight;
    return '';
  }

  function optionLabel(index: 0 | 1): string {
    if (task.kind === 'thief') return ROLES[task.cards[index]!].name;
    if (task.kind === 'witch') return index === 0 ? text.healPotion : text.poisonPotion;
    return text.decoys[index]!;
  }

  function isOptionDisabled(index: 0 | 1): boolean {
    if (task.kind !== 'witch') return false;
    const usable = index === 0 ? task.canHeal : task.poisonLeft;
    return !usable || (!task.bothAllowed && options[1 - index]!);
  }

  const incomplete =
    (task.kind === 'cupid' && picked.length !== 2) ||
    (task.kind === 'thief' && task.forced && !options.includes(true)) ||
    (task.kind === 'witch' && poison && target === null);

  return {
    picked: task.kind === 'seer' && task.inspected ? [task.inspected.id] : picked,
    options,
    incomplete,
    pick,
    pickOption,
    choice,
    isDisabled,
    tag,
    optionLabel,
    isOptionDisabled,
  };
}
