import { useState } from 'react';
import type { ReactNode } from 'react';
import { HOST_AWAY_MS, NIGHT_MIN_MAX_MS } from '../../online/protocol';
import { isWaitingNight, useNow } from '../../online/useRoom';
import { Sheet } from '../components';
import { T } from '../text';
import { useRequest } from './Frame';
import { Waiting, gameOf, isPaused, isPractice } from './OnlineGame';
import type { GameProps } from './OnlineGame';

const text = T.online.control;

/** Everybody alive has confirmed and the minimum of the night step is over. Only the host ever learns this. */
export function useCanContinue({ room, seat, now }: Pick<GameProps, 'room' | 'seat' | 'now'>): boolean {
  const time = useNow(now);
  const from = seat.control?.from ?? null;
  return !isPaused(room) && from !== null && time >= from;
}

/** The host has been offline long enough for others to stand in, counted from `begin` at the earliest. */
export function useHostAway({ room, presence, now }: Pick<GameProps, 'room' | 'presence' | 'now'>, begin: number): boolean {
  const time = useNow(now);
  if (!presence || presence[room.hostPid] === true) return false;
  return time - Math.max(begin, Number(presence[room.hostPid] ?? 0)) >= HOST_AWAY_MS;
}

interface HostControlsProps extends GameProps {
  /** Shown below own buttons of the player: draws a line between the two. */
  split?: boolean;
  /** The host is changing the own choice: do not offer to leave the night step meanwhile. */
  editing?: boolean;
  /** What the others read here while the game runs. */
  waiting?: ReactNode;
}

/** Pause and early end of a step for the host; for the others only what they need during a pause. */
export function HostControls(props: HostControlsProps) {
  const { client, room, seat, split = false, editing = false, waiting } = props;
  const { busy, notice, send } = useRequest(client);
  const canContinue = useCanContinue(props);
  const paused = isPaused(room);
  const { code, step } = room;
  const setPaused = (value: boolean) => void send({ op: 'pause', code, step, paused: value });
  const leaveStep = () => void send({ op: 'skip', code, step });
  const resume = (label: string) => (
    <button type="button" className="primary" disabled={busy} onClick={() => setPaused(false)}>
      {busy ? text.sending : label}
    </button>
  );

  const waitingNight = isWaitingNight(room);
  if (room.hostPid !== seat.pid) {
    if (!paused && !waitingNight) return waiting && <Waiting>{waiting}</Waiting>;
    return (
      <>
        {notice}
        {paused ? (
          <StandIn {...props}>{resume(text.standIn)}</StandIn>
        ) : (
          <SkipForHost {...props} busy={busy} onLeave={leaveStep} />
        )}
      </>
    );
  }

  const isNight = gameOf(room).phase === 'night';
  return (
    <div className={split ? 'hostbar split' : 'hostbar'}>
      {split && <span className="label">{text.label}</span>}
      {notice}
      {paused ? (
        resume(text.resume)
      ) : (
        <div className="footrow">
          <button type="button" disabled={busy} onClick={() => setPaused(true)}>
            {text.pause}
          </button>
          {waitingNight && <SkipNight {...props} busy={busy} onLeave={leaveStep} />}
          {isNight && !waitingNight && canContinue && !editing && (
            <button type="button" className="primary" disabled={busy} onClick={leaveStep}>
              {T.continue}
            </button>
          )}
          {!isNight && seat.control && <LeaveStep {...props} busy={busy} onLeave={leaveStep} />}
        </div>
      )}
    </div>
  );
}

/** The host is gone long enough: anybody may resume. */
function StandIn({ children, ...props }: GameProps & { children: ReactNode }) {
  const { room, presence } = props;
  const away = useHostAway(props, room.pausedAt ?? 0);
  if (!presence || presence[room.hostPid] === true) return <Waiting>{text.waitResume}</Waiting>;
  return away ? children : <Waiting>{text.waitStandIn}</Waiting>;
}

type LeaveProps = GameProps & { busy: boolean; onLeave(): void };

/** Ends a day step early, after a question. */
function LeaveStep({ room, seat, busy, onLeave }: LeaveProps) {
  const { sent } = seat.control!;
  const { phase } = gameOf(room);
  if (phase === 'gallows' || phase === 'lastWords' || phase === 'successor') {
    const isSpeech = phase !== 'successor';
    const title = isSpeech ? text.skipSpeechTitle : text.skipHeirTitle;
    return (
      <AskToLeave label={text.skip} primary disabled={busy} title={title} onLeave={onLeave}>
        <p>{isSpeech ? text.skipSpeechBody : text.skipHeirBody}</p>
      </AskToLeave>
    );
  }
  return (
    <AskToLeave
      label={sent ? T.continue : text.skip}
      primary
      disabled={busy}
      title={sent ? text.continueTitle : text.skipTitle}
      onLeave={onLeave}
    >
      <p>{isPractice(room) ? T.practice.skipBody : sent ? text.continueBody : text.skipBody}</p>
      {!isPractice(room) && !sent && phase === 'election' && <p className="muted">{text.skipElection}</p>}
    </AskToLeave>
  );
}

/** Ends a night that waits for everybody. The countdown is public, so it does not tell who has confirmed. */
function SkipNight({ room, now, busy, onLeave }: LeaveProps) {
  const left = room.stepStartedAt + NIGHT_MIN_MAX_MS - useNow(now);
  return (
    <AskToLeave
      label={text.skip}
      caption={left > 0 ? text.skipIn(Math.ceil(left / 1000)) : text.skip}
      disabled={busy || left > 0}
      title={text.skipNightTitle}
      onLeave={onLeave}
    >
      <p>{isPractice(room) ? T.practice.skipBody : text.skipNightBody}</p>
    </AskToLeave>
  );
}

/** Without it a night that waits for everybody would be stuck when the host is gone. */
function SkipForHost(props: LeaveProps) {
  const { room, busy, onLeave } = props;
  if (!useHostAway(props, room.stepStartedAt)) return null;
  return (
    <AskToLeave label={text.skip} caption={text.skipStandIn} disabled={busy} title={text.skipNightTitle} onLeave={onLeave}>
      <p>{text.skipNightBody}</p>
    </AskToLeave>
  );
}

interface AskToLeaveProps {
  /** The answer that ends the step, and the button that asks unless there is a `caption`. */
  label: string;
  caption?: string;
  primary?: boolean;
  disabled: boolean;
  title: string;
  onLeave(): void;
  children: ReactNode;
}

function AskToLeave({ label, caption = label, primary = false, disabled, title, onLeave, children }: AskToLeaveProps) {
  const [asking, setAsking] = useState(false);
  return (
    <>
      <button type="button" className={primary ? 'primary' : ''} disabled={disabled} onClick={() => setAsking(true)}>
        {caption}
      </button>
      {asking && (
        <Sheet label={title} dismiss={text.wait} onClose={() => setAsking(false)}>
          <h2>{title}</h2>
          {children}
          <button
            type="button"
            className="primary"
            onClick={() => {
              setAsking(false);
              onLeave();
            }}
          >
            {label}
          </button>
        </Sheet>
      )}
    </>
  );
}
