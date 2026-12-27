import { useState } from 'react';
import { ROLES } from '../engine';
import type { Action, ActionError, NightChoice, NightTask, PlayerId, PrivateView, PublicView } from '../engine';
import { useCountdown } from '../passplay/useCountdown';
import { RevealScreen } from './RevealScreen';
import { DoneButton, Heading, LockScreen, Notice, PlayerGrid, Shell, TimerBar } from './components';
import { T, errorText } from './text';

const text = T.night;

interface NightScreenProps {
  view: PublicView;
  seat: PlayerId;
  mine: Extract<PrivateView, { kind: 'night' }>;
  dispatch(action: Action): ActionError | null;
}

export function NightScreen(props: NightScreenProps) {
  const { view, seat, mine, dispatch } = props;
  const [step, setStep] = useState<'locked' | 'card' | 'turn' | 'cardAgain'>('locked');
  const [chosen, setChosen] = useState<NightChoice>({ kind: 'idle' });
  const [rejected, setRejected] = useState<ActionError | null>(null);
  const { name } = view.players[seat]!;
  const title = text.turn(view.night, seat + 1, view.players.length);
  const send = (choice: NightChoice) => dispatch({ type: 'night', actorId: seat, choice });

  if (step === 'locked') {
    return <LockScreen title={title} name={name} onUnlock={() => setStep(mine.card === null ? 'turn' : 'card')} />;
  }
  if (step === 'card') {
    return (
      <RevealScreen
        title={title}
        name={name}
        role={mine.card!}
        hint={T.reveal.first}
        label={T.reveal.toTurn}
        onDone={() => setStep('turn')}
      />
    );
  }
  if (step === 'cardAgain') {
    const { task } = mine;
    const tookCard = task.kind === 'thief' && chosen.kind === 'thief' && chosen.card !== null;
    return (
      <RevealScreen
        title={title}
        name={name}
        role={tookCard ? task.cards[chosen.card!]! : mine.card!}
        hint={T.reveal.again}
        label={T.reveal.next}
        onDone={() => {
          const error = send(chosen);
          if (!error) return;
          setRejected(error);
          setStep('turn');
        }}
      />
    );
  }

  /** Everybody looks again in the thief round, so that the Thief's new card does not stand out. */
  function submit(choice: NightChoice): ActionError | null {
    if (view.nightRound!.kind !== 'thief') return send(choice);
    setChosen(choice);
    setStep('cardAgain');
    return null;
  }
  return <NightTurn {...props} title={title} initialError={rejected} onSubmit={submit} />;
}

/** A heading and exactly two lines for every task, so that the card looks alike for everybody. */
function taskText(task: NightTask, name: (id: PlayerId) => string, pickedCount: number): string[] {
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

interface NightTurnProps extends NightScreenProps {
  title: string;
  initialError: ActionError | null;
  onSubmit(choice: NightChoice): ActionError | null;
}

function NightTurn({ view, seat, mine, dispatch, title, initialError, onSubmit }: NightTurnProps) {
  const { task, loverId } = mine;
  const [picked, setPicked] = useState<PlayerId[]>(task.kind === 'wolf' && task.current !== null ? [task.current] : []);
  /** The two cards of the thief round, or the two extra buttons of the witch round. */
  const [options, setOptions] = useState<[boolean, boolean]>([false, false]);
  const [error, setError] = useState(initialError);
  const { left } = useCountdown(view.timers.night);

  const round = view.nightRound!;
  const name = (id: PlayerId) => view.players[id]!.name;
  const [target = null] = picked;
  const [heal, poison] = options;

  function pick(id: PlayerId) {
    if (task.kind === 'seer') {
      setError(dispatch({ type: 'inspect', actorId: seat, target: id }));
      return;
    }
    const max = task.kind === 'cupid' ? 2 : 1;
    setPicked(picked.includes(id) ? picked.filter((other) => other !== id) : [...picked, id].slice(-max));
  }

  function pickOption(index: 0 | 1) {
    const next: [boolean, boolean] = round.kind === 'thief' ? [false, false] : [...options];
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
    if (task.kind === 'idle' || task.kind === 'thief') return !view.players[id]!.alive;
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
  const [heading, first, second] = taskText(task, name, picked.length);
  const showsLovers = round.kind === 'main' && view.night === 1 && round.loversInDeck;

  return (
    <Shell
      title={title}
      footer={
        <DoneButton
          minWait={view.timers.fakeWait}
          disabled={incomplete}
          onDone={() => setError(onSubmit(choice()))}
        />
      }
    >
      <TimerBar left={left} seconds={view.timers.night} />
      <Heading>{text.yourTurn(name(seat))}</Heading>
      {showsLovers && <Notice kind="warn">{loverId === null ? text.noLover : text.lover(name(loverId))}</Notice>}
      <div className="card info night" role="status">
        <b>{heading}</b>
        <p>{first}</p>
        <p>{second}</p>
      </div>
      {(round.kind === 'thief' || round.kind === 'witch') && (
        <div className="grid">
          {([0, 1] as const).map((index) => (
            <button
              key={index}
              type="button"
              aria-pressed={options[index]}
              disabled={isOptionDisabled(index)}
              onClick={() => pickOption(index)}
            >
              {optionLabel(index)}
            </button>
          ))}
        </div>
      )}
      {round.kind !== 'thief' && (
        <PlayerGrid
          players={view.players}
          picked={task.kind === 'seer' && task.inspected ? [task.inspected.id] : picked}
          onPick={pick}
          isDisabled={isDisabled}
          tag={tag}
        />
      )}
      <p className="muted" role="status">
        {left === 0 ? text.timeUp : ''}
      </p>
      {error && <Notice kind="err">{errorText(error)}</Notice>}
    </Shell>
  );
}
