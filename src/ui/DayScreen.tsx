import { useEffect, useRef, useState } from 'react';
import type { PlayerId, PublicView } from '../engine';
import { storeClock } from '../passplay/savedGame';
import type { GameApi, Restored } from '../passplay/useGame';
import { useCountdown } from '../passplay/useCountdown';
import { Discussion, PublicShell, playerTags } from './PublicScreens';
import type { LeaveGame } from './PublicScreens';
import { Heading, Notice, PlayerGrid, clockText } from './components';
import { T } from './text';

const text = T.tableVote;

interface DayProps extends LeaveGame {
  view: PublicView;
  dispatch: GameApi['dispatch'];
}

interface TableVoteProps extends DayProps {
  /** Left out when no discussion came before the vote. */
  back?: { label: string; onBack(): void };
}

/** The table votes by hand and one person enters the result. */
export function TableVote({ view, dispatch, onQuit, onRestart, back }: TableVoteProps) {
  const [picked, setPicked] = useState<PlayerId | 'nobody' | null>(null);
  const { kind, candidates } = view.poll!;
  const pick = (choice: PlayerId | 'nobody') => setPicked(picked === choice ? null : choice);
  const players = candidates.map((id) => view.players[id]!);

  let label = text.confirm;
  if (picked === 'nobody') label = text.confirmNobody;
  else if (picked !== null) label = text[kind].confirm(view.players[picked]!.name);

  return (
    <PublicShell
      view={view}
      onQuit={onQuit}
      onRestart={onRestart}
      title={T.poll.title(view.night, T.poll[kind])}
      footer={
        <>
          {kind === 'lynch' && (
            <button type="button" className="ghost" aria-pressed={picked === 'nobody'} onClick={() => pick('nobody')}>
              {text.nobody} <span className="muted">{text.nobodyHint}</span>
            </button>
          )}
          <button
            type="button"
            className="primary"
            disabled={picked === null}
            onClick={() => void dispatch({ type: 'decide', actorId: 0, target: picked === 'nobody' ? null : picked })}
          >
            {label}
          </button>
        </>
      }
    >
      {back && (
        <button type="button" className="ghost" onClick={back.onBack}>
          {back.label}
        </button>
      )}
      <Heading>{text[kind].heading}</Heading>
      <p>{text[kind].hint}</p>
      <Notice kind="warn">
        <p className="muted">
          {kind === 'lynch' && view.rules.mayor && `${text.mayorVote} `}
          {text[kind].reminder}
        </p>
      </Notice>
      <PlayerGrid
        players={players}
        picked={picked === null || picked === 'nobody' ? [] : [picked]}
        onPick={pick}
        tag={(id) => playerTags(view.players[id]!).join(', ')}
      />
    </PublicShell>
  );
}

/** Discussion and lynch vote of one day. Owns the clock, which stands still during the vote and after a reload. */
export function DayScreen({ view, dispatch, onQuit, onRestart, restored }: DayProps & { restored: Restored | null }) {
  const fullTime = view.timers.discussion;
  const clock = useCountdown(fullTime, toVote, restored && (restored.clockLeft ?? fullTime * 1000));
  const wasRunning = useRef(false);
  const [reopened, setReopened] = useState(restored !== null);
  if (reopened && !clock.paused) setReopened(false);

  const { left, paused } = clock;
  const seconds = Math.ceil(left / 1000);
  // Once per second is enough, and the exact time when the clock stops.
  useEffect(() => storeClock(view.night, left), [view.night, seconds, paused]);

  function toVote() {
    wasRunning.current = !clock.paused;
    clock.pause();
    dispatch({ type: 'continue', actorId: 0, from: 'discussion' });
  }

  function back() {
    dispatch({ type: 'reopen', actorId: 0 });
    // After a time-out the clock stays at 0:00, otherwise the vote would open again at once.
    if (wasRunning.current && clock.left > 0) clock.togglePause();
  }

  if (view.phase === 'discussion') {
    return (
      <Discussion view={view} clock={clock} reopened={reopened} onNext={toVote} onQuit={onQuit} onRestart={onRestart} />
    );
  }
  return (
    <TableVote
      view={view}
      dispatch={dispatch}
      onQuit={onQuit}
      onRestart={onRestart}
      back={{ label: text.back(clockText(clock.left)), onBack: back }}
    />
  );
}
