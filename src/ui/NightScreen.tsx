import { useState } from 'react';
import type { Action, ActionError, NightChoice, PlayerId, PrivateView, PublicView } from '../engine';
import { useCountdown } from '../passplay/useCountdown';
import { PublicMenu } from './PublicScreens';
import type { LeaveGame } from './PublicScreens';
import { RevealScreen } from './RevealScreen';
import { RolesButton } from './RolesSheet';
import { DoneButton, Heading, LockScreen, Notice, PlayerGrid, ScrollList, Shell, TimerBar } from './components';
import { taskText, useNightPick } from './nightPick';
import { T, errorText } from './text';

const text = T.night;

interface NightScreenProps extends LeaveGame {
  view: PublicView;
  seat: PlayerId;
  mine: Extract<PrivateView, { kind: 'night' }>;
  reopened: boolean;
  dispatch(action: Action): ActionError | null;
}

export function NightScreen(props: NightScreenProps) {
  const { view, seat, mine, dispatch } = props;
  const [step, setStep] = useState<'locked' | 'card' | 'turn' | 'cardAgain'>('locked');
  const [chosen, setChosen] = useState<NightChoice>({ kind: 'idle' });
  const [rejected, setRejected] = useState<ActionError | null>(null);
  const { name } = view.players[seat]!;
  const title = text.turn(view.night, seat + 1, view.players.length);
  const menu = <RolesButton game={view} />;
  const send = (choice: NightChoice) => dispatch({ type: 'night', actorId: seat, choice });

  if (step === 'locked') {
    return (
      <LockScreen
        title={title}
        seat={seat}
        menu={<PublicMenu view={view} onQuit={props.onQuit} onRestart={props.onRestart} />}
        name={name}
        reopened={props.reopened}
        onUnlock={() => setStep(mine.card === null ? 'turn' : 'card')}
      />
    );
  }
  if (step === 'card') {
    return (
      <RevealScreen
        title={title}
        menu={menu}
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
        menu={menu}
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

interface NightTurnProps extends NightScreenProps {
  title: string;
  initialError: ActionError | null;
  onSubmit(choice: NightChoice): ActionError | null;
}

function NightTurn({ view, seat, mine, dispatch, title, initialError, onSubmit }: NightTurnProps) {
  const { task, loverId } = mine;
  const [error, setError] = useState(initialError);
  const { left } = useCountdown(view.timers.night);

  const round = view.nightRound!;
  const name = (id: PlayerId) => view.players[id]!.name;
  const night = useNightPick({
    task,
    round: round.kind,
    seat,
    players: view.players,
    onInspect: (target) => setError(dispatch({ type: 'inspect', actorId: seat, target })),
  });
  const [heading, first, second] = taskText(task, name, night.picked.length, view.players);
  const showsLovers = round.kind === 'main' && view.night === 1 && round.loversInDeck;

  return (
    <Shell
      title={title}
      menu={<RolesButton game={view} />}
      footer={
        <DoneButton
          minWait={view.timers.fakeWait}
          disabled={night.incomplete}
          onDone={() => setError(onSubmit(night.choice()))}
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
        <div className="grid options">
          {([0, 1] as const).map((index) => (
            <button
              key={index}
              type="button"
              aria-pressed={night.options[index]}
              disabled={night.isOptionDisabled(index)}
              onClick={() => night.pickOption(index)}
            >
              {night.optionLabel(index)}
            </button>
          ))}
        </div>
      )}
      {round.kind !== 'thief' && (
        <ScrollList>
          <PlayerGrid
            players={view.players}
            picked={night.picked}
            onPick={night.pick}
            isDisabled={night.isDisabled}
            // Always a second line: the tags belong to the role, so no row may be higher because of one.
            tag={(id) => night.tag(id) || '\u00a0'}
          />
        </ScrollList>
      )}
      <p className="muted" role="status">
        {left === 0 ? text.timeUp : ''}
      </p>
      {error && <Notice kind="err">{errorText(error)}</Notice>}
    </Shell>
  );
}
