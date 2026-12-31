import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent, MouseEvent, PointerEvent, ReactNode, RefObject } from 'react';
import { createPortal } from 'react-dom';
import type { PlayerId } from '../engine';
import { useCountdown } from '../passplay/useCountdown';
import { SeatAvatar } from './Avatar';
import { Logo } from './Logo';
import { UpdateNote } from './Update';
import { YouTag, useViewer } from './Viewer';
import { Icon } from './icons';
import { cue, isSoundOn, setSound } from './sound';
import { T } from './text';

/** Taps right after a screen change belong to the previous screen, e.g. a double tap on "Xong". */
export const TAP_GUARD_MS = 400;
/** A finger that rests this long opens a card. One that moves further than the slop is swiping. */
const HOLD_MS = 250;
const HOLD_SLOP_PX = 8;

/** Marks a scrolling box with `more` while there is something below. Runs again after every render of its owner. */
function useFade(box: RefObject<HTMLElement | null>): void {
  const update = useCallback(() => {
    const { classList, scrollHeight, scrollTop, clientHeight } = box.current!;
    classList.toggle('more', scrollHeight - scrollTop - clientHeight > 4);
  }, [box]);
  useLayoutEffect(update);
  useEffect(() => {
    const element = box.current!;
    element.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    return () => {
      element.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, [box, update]);
}

interface ShellProps {
  title: ReactNode;
  /** In the place of the logo. */
  brand?: ReactNode;
  /** Buttons of the header. Must be the same for every seat on private screens. */
  menu?: ReactNode;
  /** Shown right below the header. */
  banner?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
}

/** As tall as the phone: only the middle scrolls. */
export function Shell({ title, brand, menu, banner, footer, children }: ShellProps) {
  const [shownAt] = useState(() => Date.now());
  function guard(event: MouseEvent) {
    if (Date.now() - shownAt < TAP_GUARD_MS) event.stopPropagation();
  }
  const main = useRef<HTMLElement>(null);
  useFade(main);
  useEffect(() => {
    main.current!.scrollTop = 0;
  }, []);
  return (
    <div className="app">
      <header className="top">
        {brand ?? <Logo className="brand" />}
        <span className="title">{title}</span>
        {menu}
        <MuteButton />
      </header>
      {banner}
      <UpdateNote />
      <main ref={main}>{children}</main>
      {footer && (
        <div className="foot" onClickCapture={guard}>
          {footer}
        </div>
      )}
    </div>
  );
}

/** Off until somebody turns it on: phones lie on a table at night. */
function MuteButton() {
  const [on, setOn] = useState(isSoundOn);
  function toggle() {
    setSound(!on);
    setOn(!on);
    // Lets the player hear it. The tap also gives the page the right to play.
    cue('verdict');
  }
  return (
    <button type="button" className="icon ghost" aria-label={on ? T.soundOff : T.soundOn} onClick={toggle}>
      <Icon name={on ? 'soundOn' : 'soundOff'} />
    </button>
  );
}

/** The one part of a screen that scrolls, for a long list of names. */
export function ScrollList({ className = '', children }: { className?: string; children: ReactNode }) {
  const list = useRef<HTMLDivElement>(null);
  useFade(list);
  return (
    <div ref={list} className={`scroll ${className}`}>
      {children}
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
  seat: PlayerId;
  name: string;
  menu: ReactNode;
  /** The first screen after a reload. */
  reopened: boolean;
  onUnlock(): void;
}

export function LockScreen({ title, seat, name, menu, reopened, onUnlock }: LockScreenProps) {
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
        <Portrait seat={seat} />
        <p className="muted">{T.lock.pass}</p>
        <Heading>
          <span className="big">{name}</span>
        </Heading>
        <p className="muted">{T.lock.hint}</p>
      </div>
    </Shell>
  );
}

/** Avatar and name, for lists in a sentence or a row. `you` marks the viewer. */
export function Person({ seat, name, you = false }: { seat: PlayerId; name: string; you?: boolean }) {
  return (
    <span className="person">
      <SeatAvatar seat={seat} />
      {name}
      {you && <YouTag seat={seat} />}
    </span>
  );
}

export function Portrait({ seat }: { seat: PlayerId }) {
  return (
    <div className="portrait">
      <SeatAvatar seat={seat} />
    </div>
  );
}

interface PlayerGridProps {
  players: { id: PlayerId; name: string }[];
  picked: PlayerId[];
  onPick(id: PlayerId): void;
  isDisabled?(id: PlayerId): boolean;
  /** A second line. Without a text there is no line, so the cell may be lower. */
  tag?(id: PlayerId): string;
  /** A cell after the last player. */
  children?: ReactNode;
}

/** In the order of the viewer, if there is one. */
export function PlayerGrid({ players, picked, onPick, isDisabled, tag, children }: PlayerGridProps) {
  const { sorted } = useViewer();
  return (
    <div className="grid">
      {sorted(players, ({ id }) => id).map(({ id, name }) => (
        <button
          key={id}
          type="button"
          aria-pressed={picked.includes(id)}
          disabled={isDisabled?.(id)}
          onClick={() => onPick(id)}
        >
          <SeatAvatar seat={id} />
          <span className="who">
            {name}
            <YouTag seat={id} />
            {tag?.(id) && <span className="sub">{tag(id)}</span>}
          </span>
        </button>
      ))}
      {children}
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

/** Shows the children only while pressed, and hides them as soon as the press may have ended. A swipe never opens them. */
export function HoldToReveal({ cover, children, onSeen }: HoldToRevealProps) {
  const [held, setHeld] = useState(false);
  const card = useRef<HTMLButtonElement>(null);
  const isOpen = useRef(false);
  /** A finger that rests on the closed card. */
  const press = useRef<{ x: number; y: number; timer: ReturnType<typeof setTimeout> } | null>(null);
  const cancel = useCallback(() => {
    clearTimeout(press.current?.timer);
    press.current = null;
  }, []);
  const hide = useCallback(() => {
    cancel();
    isOpen.current = false;
    setHeld(false);
  }, [cancel]);
  const show = () => {
    cancel();
    isOpen.current = true;
    setHeld(true);
    onSeen();
  };
  useHideOnLeave(hide);
  useEffect(() => cancel, [cancel]);
  // Once open, a trembling finger must not become a scroll that closes the card. React listens passively only.
  useEffect(() => {
    const button = card.current!;
    const block = (event: TouchEvent) => {
      if (isOpen.current && event.cancelable) event.preventDefault();
    };
    button.addEventListener('touchmove', block, { passive: false });
    return () => button.removeEventListener('touchmove', block);
  }, []);

  function onPointerMove({ clientX, clientY }: PointerEvent) {
    if (press.current && Math.hypot(clientX - press.current.x, clientY - press.current.y) > HOLD_SLOP_PX) cancel();
  }

  const isHoldKey = (event: KeyboardEvent) => event.key === ' ' || event.key === 'Enter';
  return (
    <button
      ref={card}
      type="button"
      className={held ? 'hold open' : 'hold'}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        // Keeps the release event even when the finger slides off the card.
        event.currentTarget.setPointerCapture(event.pointerId);
        cancel();
        press.current = { x: event.clientX, y: event.clientY, timer: setTimeout(show, HOLD_MS) };
      }}
      onPointerMove={onPointerMove}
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
