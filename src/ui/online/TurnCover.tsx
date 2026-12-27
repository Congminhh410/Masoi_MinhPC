import { useCallback, useState } from 'react';
import type { ReactNode } from 'react';
import { PlayerGrid, useHideOnLeave } from '../components';
import { T } from '../text';
import { Choices } from './Frame';
import { Waiting } from './OnlineGame';

const text = T.online.cover;

export interface TurnCover {
  open: boolean;
  show(): void;
  hide(): void;
}

/** Whether the last-words turn is on the screen. Needs a new key per step, so that every step starts covered. */
export function useTurnCover(): TurnCover {
  const [open, setOpen] = useState(false);
  const hide = useCallback(() => setOpen(false), []);
  useHideOnLeave(hide);
  return { open, show: () => setOpen(true), hide };
}

/** Shown instead of the last-words turn: nothing here may depend on the role or on what was picked. */
export function CoveredTurn({ players }: { players: { id: number; name: string }[] }) {
  return (
    <>
      <div className="card info covered" role="status">
        <b>{text.lastWords}</b>
        <p className="muted">{text.hint}</p>
      </div>
      <PlayerGrid players={players} picked={[]} onPick={() => undefined} isDisabled={() => true} />
    </>
  );
}

interface TurnFooterProps {
  /** Without it the turn is always open. */
  cover?: TurnCover;
  paused: boolean;
  busy: boolean;
  /** The current choice is the one that the server has. */
  confirmed: boolean;
  /** The server has a choice, maybe an older one. */
  stored: boolean;
  incomplete?: boolean;
  /** Shown once confirmed. The same for every role. */
  status: ReactNode;
  /** A refused request. With a cover it is only shown while the turn is open, because it may name the role. */
  notice: ReactNode;
  confirmLabel: string;
  onConfirm(): void;
  onChange(): void;
}

/** The player's own buttons. Covering and opening work without a connection and during a pause. */
export function TurnFooter(props: TurnFooterProps) {
  const { cover, paused, busy, confirmed, stored, incomplete = false, status, notice, confirmLabel, onConfirm, onChange } = props;
  if (cover && !cover.open) {
    return (
      <>
        {confirmed && status}
        <button type="button" className={confirmed ? '' : 'primary'} onClick={cover.show}>
          {confirmed ? text.reopen : text.open}
        </button>
      </>
    );
  }
  const main = (
    <Choices paused={paused}>
      {confirmed ? (
        <button type="button" className="ghost" onClick={onChange}>
          {T.online.game.change}
        </button>
      ) : (
        <button type="button" className="primary" disabled={incomplete || busy} onClick={onConfirm}>
          {confirmLabel}
        </button>
      )}
    </Choices>
  );
  return (
    <>
      {notice}
      {confirmed ? status : stored && !busy && <Waiting>{T.online.game.stillCounts}</Waiting>}
      {cover ? (
        <div className="footrow">
          <button type="button" onClick={cover.hide}>
            {text.close}
          </button>
          {main}
        </div>
      ) : (
        main
      )}
    </>
  );
}
