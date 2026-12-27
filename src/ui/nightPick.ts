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
    case 'wolf': {
      const { current, limit } = task;
      const news = [task.isNew && text.newWolf, text.pack(task.pack.map(name).join(', ')), text.wolfNews[limit]];
      const state = current.length === 0 ? text.packNone : text.packChose(current.map(name).join(', '));
      return [text.wolf[limit], news.filter(Boolean).join(' '), limit === 0 ? text.idle[2]! : state];
    }
    case 'seer': {
      const { inspected } = task;
      const answer = inspected
        ? (inspected.isWolf ? text.seerWolf : text.seerSafe)(name(inspected.id))
        : text.seerHint;
      return [text.seer, task.isNew ? `${text.newSeer} ${answer}` : answer, text.seerOnce];
    }
    case 'witch': {
      const { victims, healable } = task;
      const bitten = victims.length === 0 ? text.witchNoVictim : text.witchVictims(victims.map(name).join(', '));
      return [
        text.witch,
        task.victimHidden ? text.witchHidden : healable.length > 1 ? `${bitten} ${text.witchHealOne}` : bitten,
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
      return initial.target === null ? [] : [initial.target];
    case 'wolf':
      return initial.targets;
    case 'witch':
      return initial.poison === null ? [] : [initial.poison];
    default:
      return task.kind === 'wolf' ? task.current : [];
  }
}

function initialOptions(initial?: NightChoice): [boolean, boolean] {
  if (initial?.kind === 'thief') return [initial.card === 0, initial.card === 1];
  if (initial?.kind === 'witch') return [initial.heal !== null, initial.poison !== null];
  return [false, false];
}

/** What a player has tapped in one night turn, and which buttons can be tapped. */
export function useNightPick({ task, round, seat, players, initial, onInspect }: NightPickInput) {
  const [picked, setPicked] = useState(() => initialPicks(task, initial));
  /** The two cards of the thief round, or the two extra buttons of the witch round. */
  const [options, setOptions] = useState(() => initialOptions(initial));
  const [healed, setHealed] = useState(() => (initial?.kind === 'witch' ? initial.heal : null));
  const [target = null] = picked;
  const [, poison] = options;

  function pick(id: PlayerId) {
    if (task.kind === 'seer') {
      onInspect(id);
      return;
    }
    const max = task.kind === 'cupid' || (task.kind === 'wolf' && task.limit === 2) ? 2 : 1;
    setPicked(picked.includes(id) ? picked.filter((other) => other !== id) : [...picked, id].slice(-max));
  }

  function pickOption(index: 0 | 1) {
    if (task.kind === 'witch' && index === 0) {
      // Each tap goes to the next player she can heal, then back to nobody.
      const next = task.healable[healed === null ? 0 : task.healable.indexOf(healed) + 1] ?? null;
      setHealed(next);
      setOptions([next !== null, poison]);
      return;
    }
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
        return { kind: 'guard', target };
      case 'wolf':
        return { kind: 'wolf', targets: task.limit === 0 ? [] : picked };
      case 'witch':
        return { kind: 'witch', heal: healed, poison: poison ? target : null };
      default:
        return { kind: task.kind };
    }
  }

  function isDisabled(id: PlayerId): boolean {
    const isIdle = task.kind === 'idle' || (task.kind === 'wolf' && task.limit === 0);
    if (isIdle || task.kind === 'thief') return !players[id]!.alive;
    if (task.kind === 'seer' && task.inspected) return id !== task.inspected.id;
    if (task.kind === 'witch' && !poison) return true;
    return !task.targets.includes(id);
  }

  function tag(id: PlayerId): string {
    if (task.kind === 'wolf' && (id === seat || task.pack.includes(id))) return text.wolfTag;
    if (task.kind === 'guard' && id === task.lastGuarded) return text.lastNight;
    if (task.kind === 'witch' && id === healed) return text.healedTag;
    return '';
  }

  function optionLabel(index: 0 | 1): string {
    if (task.kind === 'thief') return ROLES[task.cards[index]!].name;
    if (task.kind === 'witch') return index === 0 ? text.healPotion : text.poisonPotion;
    return text.decoys[index]!;
  }

  function isOptionDisabled(index: 0 | 1): boolean {
    if (task.kind !== 'witch') return false;
    const usable = index === 0 ? task.healable.length > 0 : task.poisonLeft;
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
