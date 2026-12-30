import type { ReactNode } from 'react';
import { T } from '../text';
import { Choices } from './Frame';
import { Waiting } from './OnlineGame';

const text = T.online.game;

interface TurnFooterProps {
  paused: boolean;
  busy: boolean;
  /** The current choice is the one that the server has. */
  confirmed: boolean;
  /** The player is changing a confirmed choice. Not what the server has: that would differ for a wolf. */
  changing: boolean;
  /** The choice cannot be confirmed yet. */
  locked?: boolean;
  /** Shown once confirmed. The same for every role. */
  status: ReactNode;
  notice: ReactNode;
  onConfirm(): void;
  onChange(): void;
}

/** The player's own buttons. */
export function TurnFooter({ paused, busy, confirmed, changing, locked = false, status, notice, onConfirm, onChange }: TurnFooterProps) {
  return (
    <>
      {notice}
      {!confirmed && changing && !busy && <Waiting>{text.confirmAgain}</Waiting>}
      <Choices paused={paused}>
        {confirmed ? (
          <div className="sent">
            {status}
            <button type="button" className="ghost small" onClick={onChange}>
              {text.change}
            </button>
          </div>
        ) : (
          <button type="button" className="primary" disabled={busy || locked} onClick={onConfirm}>
            {text.confirm}
          </button>
        )}
      </Choices>
    </>
  );
}
