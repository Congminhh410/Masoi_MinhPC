import { useCallback, useEffect, useRef, useState } from 'react';
import type { KeyboardEvent, MouseEvent, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useCountdown } from '../passplay/useCountdown';
import { T } from './text';

/** Taps right after a screen change belong to the previous screen, e.g. a double tap on "Xong". */
const TAP_GUARD_MS = 400;

interface ShellProps {
  title: ReactNode;
  /** Buttons of the header. Must be the same for every seat on private screens. */
  menu?: ReactNode;
  /** Gives the menu a row of its own. */
  wrap?: boolean;
  /** Shown right below the header. */
  banner?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
}

export function Shell({ title, menu, wrap = false, banner, footer, children }: ShellProps) {
  const [shownAt] = useState(() => Date.now());
  function guard(event: MouseEvent) {
    if (Date.now() - shownAt < TAP_GUARD_MS) event.stopPropagation();
  }
  useEffect(() => {
    document.documentElement.scrollTop = 0;
  }, []);
  return (
    <div className="app">
      <header className={wrap ? 'top wrap' : 'top'}>
        <span className="title">{title}</span>
        {menu}
      </header>
      {banner}
      <main>{children}</main>
      {footer && (
        <div className="foot" onClickCapture={guard}>
          {footer}
        </div>
      )}
    </div>
  );
}

/** Screen heading. Takes the focus so that screen readers announce the new screen. */
export function Heading({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => ref.current?.focus({ preventScroll: true }), []);
  return (
    <h1 ref={ref} tabIndex={-1}>
      {children}
    </h1>
  );
}

export function Notice({ kind = '', children }: { kind?: '' | 'ok' | 'warn' | 'err'; children: ReactNode }) {
  return <div className={`card notice ${kind}`}>{children}</div>;
}

interface LockScreenProps {
  title: string;
  name: string;
  menu: ReactNode;
  /** The first screen after a reload. */
  reopened: boolean;
  onUnlock(): void;
}

export function LockScreen({ title, name, menu, reopened, onUnlock }: LockScreenProps) {
  return (
    <Shell
      title={title}
      menu={menu}
      banner={
        reopened && (
          <div className="card notice ok reopened" role="status">
            {T.lock.reopened}
          </div>
        )
      }
      footer={
        <button type="button" className="primary" onClick={onUnlock}>
          {T.lock.unlock(name)}
        </button>
      }
    >
      <div className="grow center">
        <p className="muted">{T.lock.pass}</p>
        <Heading>
          <span className="big">{name}</span>
        </Heading>
        <p className="muted">{T.lock.hint}</p>
      </div>
    </Shell>
  );
}

interface PlayerGridProps {
  players: { id: number; name: string }[];
  picked: number[];
  onPick(id: number): void;
  isDisabled?(id: number): boolean;
  tag?(id: number): string;
}

export function PlayerGrid({ players, picked, onPick, isDisabled, tag }: PlayerGridProps) {
  return (
    <div className="grid">
      {players.map(({ id, name }) => (
        <button
          key={id}
          type="button"
          aria-pressed={picked.includes(id)}
          disabled={isDisabled?.(id)}
          onClick={() => onPick(id)}
        >
          {name}
          <span className="sub">{tag?.(id) || '\u00a0'}</span>
        </button>
      ))}
    </div>
  );
}

/** Added time may exceed `seconds`: the bar stays full until then. */
export function TimerBar({ left, seconds }: { left: number; seconds: number }) {
  return (
    <div className="bar" aria-hidden="true">
      <i style={{ width: `${Math.min(1, left / (seconds * 1000)) * 100}%` }} />
    </div>
  );
}

export function clockText(left: number): string {
  const seconds = Math.ceil(left / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

interface DoneButtonProps {
  /** Same wait for everybody, counted from the moment the screen opens. */
  minWait: number;
  disabled?: boolean;
  label?: string;
  onDone(): void;
}

export function DoneButton({ minWait, disabled = false, label = T.done, onDone }: DoneButtonProps) {
  const { left } = useCountdown(minWait);
  return (
    <button type="button" className="primary" disabled={disabled || left > 0} onClick={onDone}>
      {left > 0 ? T.doneIn(Math.ceil(left / 1000)) : label}
    </button>
  );
}

/** Calls `hide` as soon as the player leaves the app: another tab, another app, a locked phone. */
export function useHideOnLeave(hide: () => void): void {
  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) hide();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('blur', hide);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('blur', hide);
    };
  }, [hide]);
}

interface HoldToRevealProps {
  cover: ReactNode;
  children: ReactNode;
  onSeen(): void;
}

/** Shows the children only while pressed, and hides them as soon as the press may have ended. */
export function HoldToReveal({ cover, children, onSeen }: HoldToRevealProps) {
  const [held, setHeld] = useState(false);
  const hide = useCallback(() => setHeld(false), []);
  const show = () => {
    setHeld(true);
    onSeen();
  };
  useHideOnLeave(hide);

  const isHoldKey = (event: KeyboardEvent) => event.key === ' ' || event.key === 'Enter';
  return (
    <button
      type="button"
      className="hold"
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        // Keeps the release event even when the finger slides off the card.
        event.currentTarget.setPointerCapture(event.pointerId);
        show();
      }}
      onPointerUp={hide}
      onPointerCancel={hide}
      onLostPointerCapture={hide}
      onKeyDown={(event) => {
        if (!isHoldKey(event)) return;
        event.preventDefault();
        if (!event.repeat) show();
      }}
      onKeyUp={(event) => {
        if (isHoldKey(event)) hide();
      }}
      onBlur={hide}
      onContextMenu={(event) => event.preventDefault()}
    >
      {held ? children : cover}
    </button>
  );
}

const FOCUSABLE = 'button:not(:disabled), input, select, a[href], summary';

interface SheetProps {
  label: string;
  /** For a question: the text of a quiet close button, so that the answer in `children` stands out. */
  dismiss?: string;
  onClose(): void;
  children: ReactNode;
}

export function Sheet({ label, dismiss, onClose, children }: SheetProps) {
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    panel.current?.focus();
    return () => {
      if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
    };
  }, []);

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      onClose();
      return;
    }
    if (event.key !== 'Tab') return;
    const items = [...panel.current!.querySelectorAll<HTMLElement>(FOCUSABLE)];
    const first = items[0]!;
    const last = items.at(-1)!;
    const active = document.activeElement;
    if (event.shiftKey && (active === first || active === panel.current)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  }

  return createPortal(
    <div
      className="backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div ref={panel} className="panel" role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} onKeyDown={onKeyDown}>
        {children}
        <button type="button" className={dismiss ? 'ghost' : 'primary'} onClick={onClose}>
          {dismiss ?? T.close}
        </button>
      </div>
    </div>,
    document.body,
  );
}
