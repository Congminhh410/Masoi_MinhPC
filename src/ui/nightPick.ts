import { useState } from 'react';
import { ROLES } from '../engine';
import type { NightChoice, NightRound, NightTask, PlayerId } from '../engine';
import { T } from './text';

const text = T.night;

/** A heading and exactly two lines for every task, so that the card looks alike for everybody. */
export function taskText(
  task: NightTask,
  name: (id: PlayerId) => string,
  pickedCount: number,
  players: { alive: boolean }[],
): string[] {
  switch (task.kind) {
    case 'idle':
      return text.idle;
    case 'thief':
      return [text.thief, task.forced ? text.thiefForced : text.thiefFree, task.forced ? '' : text.thiefKeep];
    case 'cupid':
      return [text.cupid, text.cupidPicked(pickedCount), text.cupidSelf];
    case 'guard':
      return [text.guard, text.guardHint, text.guardNone];
    case 'hunter':
      return text.hunter;
    case 'wolf': {
      const { current, limit, cubDied } = task;
      const mates = task.pack.map((id) => (players[id]!.alive ? name(id) : text.deadMate(name(id))));
      const sick = limit === 0 && !cubDied && text.sickNews;
      const cub = cubDied && [text.wolf[limit], limit < 2 && text.sickBitten].filter(Boolean).join(' ');
      const news = [cub, task.isNew && text.newWolf, text.pack(mates.join(', ')), sick];
      const state = current.length === 0 ? text.packNone : text.packChose(current.map(name).join(', '));
      return [cubDied ? text.cubNews[limit] : text.wolf[limit], news.filter(Boolean).join(' '), limit === 0 ? text.idle[2]! : state];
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
  onInspect(target: PlayerId): void;
}

/** What a player has tapped in one night turn, and which buttons can be tapped. */
export function useNightPick({ task, round, seat, players, onInspect }: NightPickInput) {
  const [picked, setPicked] = useState(task.kind === 'wolf' ? task.current : []);
  /** The two cards of the thief round, or the two extra buttons of the witch round. */
  const [options, setOptions] = useState<[boolean, boolean]>([false, false]);
  const [healed, setHealed] = useState<PlayerId | null>(null);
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
      case 'hunter':
        return { kind: task.kind, target };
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
