import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { PlayerId, PublicView } from '../engine';
import { storeClock } from '../passplay/savedGame';
import type { GameApi, Restored } from '../passplay/useGame';
import { useCountdown } from '../passplay/useCountdown';
import { Discussion, GallowsArt, PublicShell, playerTags } from './PublicScreens';
import type { LeaveGame } from './PublicScreens';
import { Heading, Notice, PlayerGrid, Portrait, TimerBar, clockText } from './components';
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
          {kind === 'lynch' && view.mayorDouble && `${text.mayorVote} `}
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

interface SpeechProps extends LeaveGame {
  view: PublicView;
  title: string;
  art: ReactNode;
  heading: string;
  hint: string;
  nextLabel: string;
  onNext(): void;
}

/** Somebody speaks to the table. The end of the time or the button goes on. */
function Speech({ view, title, art, heading, hint, nextLabel, onNext, onQuit, onRestart }: SpeechProps) {
  const seconds = view.timers.night;
  const { left } = useCountdown(seconds, onNext);
  return (
    <PublicShell
      view={view}
      onQuit={onQuit}
      onRestart={onRestart}
      title={title}
      footer={
        <button type="button" className="primary" onClick={onNext}>
          {nextLabel}
        </button>
      }
    >
      <div className="grow center">
        {art}
        <Heading>{heading}</Heading>
        <div className="big" role="timer">
          {clockText(left)}
        </div>
        <p>{hint}</p>
      </div>
      <TimerBar left={left} seconds={seconds} />
    </PublicShell>
  );
}

export function TableGallows({ view, dispatch, ...exits }: DayProps) {
  return (
    <Speech
      view={view}
      title={T.trial.speechTitle(view.night)}
      art={<GallowsArt seat={view.trial!.id} />}
      heading={T.trial.accused(view.players[view.trial!.id]!.name)}
      hint={T.trial.listen}
      nextLabel={text.toVerdict}
      onNext={() => void dispatch({ type: 'continue', actorId: 0, from: 'gallows' })}
      {...exits}
    />
  );
}

/** Last words of one of the dead. Needs a new key per speaker. */
export function SpeakerScreen({ view, dispatch, ...exits }: DayProps) {
  return (
    <Speech
      view={view}
      title={T.lastWords.title(view.night)}
      art={<Portrait seat={view.waitingFor[0]!} />}
      heading={T.lastWords.heading(view.players[view.waitingFor[0]!]!.name)}
      hint={T.lastWords.listen}
      nextLabel={T.continue}
      onNext={() => void dispatch({ type: 'continue', actorId: 0, from: 'lastWords' })}
      {...exits}
    />
  );
}

/** The table decides by hand and one person enters the decision, so there are no counts and no names. */
export function TableVerdict({ view, dispatch, onQuit, onRestart }: DayProps) {
  const judge = (hang: boolean) => () => void dispatch({ type: 'sentence', actorId: 0, hang });
  return (
    <PublicShell
      view={view}
      onQuit={onQuit}
      onRestart={onRestart}
      title={T.trial.title(view.night)}
      footer={
        <div className="footrow">
          <button type="button" className="primary" onClick={judge(true)}>
            {text.hang}
          </button>
          <button type="button" onClick={judge(false)}>
            {text.spare}
          </button>
        </div>
      }
    >
      <div className="grow center">
        <Portrait seat={view.trial!.id} />
        <Heading>{text.trialHeading(view.players[view.trial!.id]!.name)}</Heading>
        <p>{text.trialHint}</p>
        <p className="muted">
          {text.trialRule} {view.mayorDouble && text.mayorVote}
        </p>
      </div>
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
