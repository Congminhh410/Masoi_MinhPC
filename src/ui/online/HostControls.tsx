import { useState } from 'react';
import type { ReactNode } from 'react';
import { HOST_AWAY_MS } from '../../online/protocol';
import { useNow } from '../../online/useRoom';
import { Sheet } from '../components';
import { T } from '../text';
import { useRequest } from './Frame';
import { Waiting, gameOf, isPaused } from './OnlineGame';
import type { GameProps } from './OnlineGame';

const text = T.online.control;

/** Everybody alive has confirmed and the minimum of the night step is over. Only the host ever learns this. */
export function useCanContinue({ room, seat, now }: Pick<GameProps, 'room' | 'seat' | 'now'>): boolean {
  const time = useNow(now);
  const from = seat.control?.from ?? null;
  return !isPaused(room) && from !== null && time >= from;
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

  if (room.hostPid !== seat.pid) {
    if (!paused) return waiting && <Waiting>{waiting}</Waiting>;
    return (
      <>
        {notice}
        <StandIn {...props}>{resume(text.standIn)}</StandIn>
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
          {isNight && canContinue && !editing && (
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
function StandIn({ room, presence, now, children }: GameProps & { children: ReactNode }) {
  const time = useNow(now);
  if (!presence || presence[room.hostPid] === true) return <Waiting>{text.waitResume}</Waiting>;
  const since = Math.max(room.pausedAt ?? 0, Number(presence[room.hostPid] ?? 0));
  return time - since >= HOST_AWAY_MS ? children : <Waiting>{text.waitStandIn}</Waiting>;
}

/** Ends last words or a poll early, after a question. */
function LeaveStep({ room, seat, busy, onLeave }: GameProps & { busy: boolean; onLeave(): void }) {
  const [asking, setAsking] = useState(false);
  const { sent } = seat.control!;
  const label = sent ? T.continue : text.skip;
  const title = sent ? text.continueTitle : text.skipTitle;
  return (
    <>
      <button type="button" className="primary" disabled={busy} onClick={() => setAsking(true)}>
        {label}
      </button>
      {asking && (
        <Sheet label={title} dismiss={text.wait} onClose={() => setAsking(false)}>
          <h2>{title}</h2>
          <p>{sent ? text.continueBody : text.skipBody}</p>
          {!sent && gameOf(room).phase === 'election' && <p className="muted">{text.skipElection}</p>}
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
