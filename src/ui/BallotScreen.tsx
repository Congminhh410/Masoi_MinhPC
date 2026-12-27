import { useState } from 'react';
import type { Action, ActionError, PlayerId, PrivateView, PublicView } from '../engine';
import { useCountdown } from '../passplay/useCountdown';
import { Heading, LockScreen, Notice, PlayerGrid, Shell, TimerBar, clockText } from './components';
import { T, errorText } from './text';

const text = T.poll;

interface BallotScreenProps {
  view: PublicView;
  seat: PlayerId;
  mine: Extract<PrivateView, { kind: 'ballot' }>;
  dispatch(action: Action): ActionError | null;
}

export function BallotScreen(props: BallotScreenProps) {
  const [locked, setLocked] = useState(true);
  const { view, seat } = props;
  const { kind, voterCount } = view.poll!;
  const title = text.turn(text[kind], voterCount - view.waitingFor.length + 1, voterCount);
  if (locked) {
    return (
      <LockScreen
        title={title}
        name={view.players[seat]!.name}
        hint={T.lock.ballotHint}
        onUnlock={() => setLocked(false)}
      />
    );
  }
  return <Ballot {...props} title={title} />;
}

function Ballot({ view, seat, mine, dispatch, title }: BallotScreenProps & { title: string }) {
  const [picked, setPicked] = useState<PlayerId | null>(null);
  const [error, setError] = useState<ActionError | null>(null);
  const cast = (target: PlayerId | null) => setError(dispatch({ type: 'ballot', actorId: seat, target }));
  const { left } = useCountdown(view.timers.vote, () => cast(null));

  const lover = mine.options.find((option) => option.isLover)?.id;
  return (
    <Shell
      title={title}
      footer={
        <>
          <button type="button" className="ghost" onClick={() => cast(null)}>
            {text.blank}
          </button>
          <button type="button" className="primary" disabled={picked === null} onClick={() => cast(picked)}>
            {text.confirm}
          </button>
        </>
      }
    >
      <TimerBar left={left} seconds={view.timers.vote} />
      <div className="row">
        <div className="fill">
          <Heading>{text.votes(view.players[seat]!.name)}</Heading>
        </div>
        <b role="timer">{clockText(left)}</b>
      </div>
      {mine.weight === 2 && <Notice kind="warn">{text.double}</Notice>}
      <PlayerGrid
        players={mine.options.map(({ id }) => view.players[id]!)}
        picked={picked === null ? [] : [picked]}
        onPick={(id) => setPicked(picked === id ? null : id)}
        isDisabled={(id) => id === lover}
        tag={(id) => (id === lover ? text.lover : '')}
      />
      <p className="muted">{text.timeout}</p>
      {error && <Notice kind="err">{errorText(error)}</Notice>}
    </Shell>
  );
}
