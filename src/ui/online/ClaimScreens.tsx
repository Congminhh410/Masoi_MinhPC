import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import type { RoomClient } from '../../online/client';
import type { RoomEntry } from '../../online/protocol';
import { useClaim } from '../../online/useClaim';
import { Avatar } from '../Avatar';
import { Heading, Shell } from '../components';
import { T, requestErrorText } from '../text';
import { ErrorNotice, HomeMenu } from './StatusScreen';

const text = T.online.claim;

interface SeatPickProps {
  client: RoomClient;
  code: string;
  entry: RoomEntry;
  /** The request is with the host. */
  onClaimed(): void;
  /** Given in the lobby only. */
  onNew?(): void;
  /** Asks the room again who is offline. */
  onRefresh(): void;
  onOtherCode(): void;
  onExit(): void;
}

/** The names of the offline seats: one of them may be this player's. */
export function SeatPick({ client, code, entry, onClaimed, onNew, onRefresh, onOtherCode, onExit }: SeatPickProps) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function pick(pid: string) {
    if (busy) return;
    setBusy(true);
    setError('');
    const reply = await client.send({ op: 'claim', code, pid });
    setBusy(false);
    if (reply.ok) onClaimed();
    else setError(requestErrorText(reply.error));
  }
  return (
    <Shell
      title={text.title}
      menu={<HomeMenu onExit={onExit} />}
      footer={
        <>
          <ErrorNotice error={error} />
          {onNew && (
            <button type="button" className="primary" disabled={busy} onClick={onNew}>
              {text.newPlayer}
            </button>
          )}
          <div className="footrow">
            <button type="button" className="ghost" disabled={busy} onClick={onOtherCode}>
              {T.online.form.otherCode}
            </button>
            <button type="button" className="ghost" disabled={busy} onClick={onRefresh}>
              {T.online.retry}
            </button>
          </div>
        </>
      }
    >
      <Heading>{onNew ? text.whoLobby : text.whoGame}</Heading>
      <p className="muted">{onNew ? text.hintLobby : text.hintGame}</p>
      <div className="seatpick" role="group" aria-label={text.seats}>
        {entry.seats.map(({ pid, name, avatarId }) => (
          <button key={pid} type="button" disabled={busy} onClick={() => void pick(pid)}>
            <Avatar id={avatarId} />
            <span>
              <b>{name}</b> <span className="muted">{T.online.offline}</span>
            </span>
          </button>
        ))}
      </div>
    </Shell>
  );
}

interface ClaimWaitProps {
  client: RoomClient;
  code: string;
  onApproved(): void;
  /** Back to the seats, once the request is taken back. */
  onAgain(): void;
  onExit(): void;
}

/** The host has to agree. Nothing about the seat is known here but its name. */
export function ClaimWait({ client, code, onApproved, onAgain, onExit }: ClaimWaitProps) {
  const { status, seat } = useClaim(client, code);
  const [busy, setBusy] = useState(false);
  const isApproved = status === 'approved';
  useEffect(() => {
    if (isApproved) onApproved();
    // Once: the parent makes a new function per render.
  }, [isApproved]);

  async function again() {
    setBusy(true);
    await client.send({ op: 'unclaim', code });
    setBusy(false);
    onAgain();
  }
  const name = seat?.name ?? '';
  const screens: Record<typeof status, { heading: string; hint: string; button: ReactNode }> = {
    waiting: { heading: text.waiting, hint: name && text.waitingHint(name), button: text.cancel },
    approved: { heading: T.online.status.entering, hint: T.online.status.seatKept, button: null },
    rejected: { heading: text.rejected, hint: text.rejectedHint(name), button: text.again },
    gone: { heading: text.gone, hint: text.goneHint, button: text.again },
  };
  const { heading, hint, button } = screens[status];
  return (
    <Shell
      key={status}
      title={text.title}
      menu={<HomeMenu onExit={onExit} />}
      footer={
        button && (
          <button type="button" className={status === 'waiting' ? 'ghost' : 'primary'} disabled={busy} onClick={() => void again()}>
            {button}
          </button>
        )
      }
    >
      <div className="grow center">
        {seat && (
          <div className="portrait">
            <Avatar id={seat.avatarId} />
          </div>
        )}
        <Heading>{heading}</Heading>
        {(status === 'waiting' || isApproved) && <div className="spin" aria-hidden="true" />}
        <p className="muted" role="status">
          {hint}
        </p>
      </div>
    </Shell>
  );
}
