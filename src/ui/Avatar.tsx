import { createContext, useContext } from 'react';
import type { ReactNode } from 'react';
import type { PlayerId } from '../engine';
import { Icon } from './icons';
import { T } from './text';

/** Drawn on a 48x48 disc. The order is stored in rooms and saved games. Names: `T.avatar.names`. */
export const AVATARS: { color: string; art: ReactNode }[] = [
  {
    color: '#312e81',
    art: (
      <>
        <circle cx="33" cy="15" r="8" fill="#fde68a" />
        <path d="M11 40l5-14-2-10 8 7h4l6-7-1 12 4 12-9-4-4 5-4-5z" fill="#cbd5e1" />
      </>
    ),
  },
  {
    color: '#475569',
    art: (
      <>
        <path d="M10 33c2-12 9-21 19-19 3 .5 5 2 6 4l8 3-8 3c0 9-7 14-15 13l-7 6 2-8z" fill="#0b0f19" />
        <circle cx="30" cy="20" r="2" fill="#f5b942" />
      </>
    ),
  },
  {
    color: '#7c2d12',
    art: (
      <>
        <path d="M18 13h12M24 7v6M18 35h12M24 35v7" stroke="#fde68a" strokeWidth="3" />
        <ellipse cx="24" cy="24" rx="12" ry="11" fill="#f59e0b" />
        <path d="M24 14c-7 6-7 15 0 20 7-5 7-14 0-20z" fill="#fde68a" />
      </>
    ),
  },
  {
    color: '#4c1d95',
    art: (
      <>
        <path d="M7 24s6-11 17-11 17 11 17 11-6 11-17 11S7 24 7 24z" fill="#ede9fe" />
        <circle cx="24" cy="24" r="8" fill="#7c3aed" />
        <circle cx="24" cy="24" r="3.5" fill="#0b0f19" />
      </>
    ),
  },
  {
    color: '#134e4a',
    art: (
      <>
        <path d="M24 7l14 5v11c0 9-6 15-14 18-8-3-14-9-14-18V12z" fill="#94a3b8" />
        <path d="M24 12v24M15 21h18" stroke="#1e293b" strokeWidth="3" />
      </>
    ),
  },
  {
    color: '#14532d',
    art: (
      <>
        <path d="M19 8h10v3h-2v8l9 15c2 4-1 7-4 7H16c-3 0-6-3-4-7l9-15v-8h-2z" fill="#d1fae5" />
        <path d="M15 31h18l3 5c1 2 0 3-2 3H14c-2 0-3-1-2-3z" fill="#22c55e" />
      </>
    ),
  },
  {
    color: '#3f1d2b',
    art: (
      <>
        <path d="M24 6c6 7 4 12 0 13-4-1-6-6 0-13z" fill="#fbbf24" />
        <rect x="18" y="21" width="12" height="17" rx="2" fill="#e11d48" />
        <path d="M12 40h24" stroke="#f5b942" strokeWidth="3" strokeLinecap="round" />
      </>
    ),
  },
  {
    color: '#831843',
    art: (
      <>
        <path d="M8 15c11 5 21 5 32 0 0 15-6 25-16 25S8 30 8 15z" fill="#fce7f3" />
        <path
          d="M13 23q5-4 8 1-4 3-8-1zM35 23q-5-4-8 1 4 3 8-1zM18 32q6 4 12 0"
          fill="#831843"
          stroke="#831843"
          strokeWidth="1.5"
        />
      </>
    ),
  },
  {
    color: '#1e3a8a',
    art: (
      <g fill="none" stroke="#f5b942" strokeWidth="4" strokeLinecap="round">
        <circle cx="17" cy="17" r="8" />
        <path d="M23 23l16 16M32 32l5-5M37 37l4-4" />
      </g>
    ),
  },
  {
    color: '#422006',
    art: (
      <>
        <path d="M12 34c4-4 3-9 4-15 1-5 4-8 8-8s7 3 8 8c1 6 0 11 4 15z" fill="#d97706" />
        <circle cx="24" cy="39" r="4" fill="#fbbf24" />
        <path d="M24 11V7" stroke="#fbbf24" strokeWidth="3" />
      </>
    ),
  },
  {
    color: '#064e3b',
    art: (
      <>
        <path d="M24 28v14M24 36q-8 1-10-6 8-1 10 6" stroke="#34d399" strokeWidth="2.5" fill="#34d399" />
        <circle cx="24" cy="19" r="11" fill="#f43f5e" />
        <path d="M19 17c3-5 11-4 11 2s-8 7-9 2 5-6 6-2" fill="none" stroke="#881337" strokeWidth="2" />
      </>
    ),
  },
  {
    color: '#365314',
    art: (
      <>
        <path d="M6 34c8-3 28-3 36 0-4 5-32 5-36 0zM13 32c0-13 4-21 11-21s11 8 11 21z" fill="#a16207" />
        <path d="M13 28h22" stroke="#422006" strokeWidth="3" />
        <path d="M33 26c0-10 4-15 9-17-1 8-3 13-9 17z" fill="#f87171" />
      </>
    ),
  },
];

/** Always next to the name of the player, so it says nothing to a screen reader. */
export function Avatar({ id }: { id: number }) {
  const { color, art } = AVATARS[id] ?? AVATARS[0]!;
  return (
    <svg className="ava" viewBox="0 0 48 48" aria-hidden="true">
      <circle cx="24" cy="24" r="24" fill={color} />
      {art}
    </svg>
  );
}

/** Avatar ids by seat. */
export const AvatarContext = createContext<readonly number[]>([]);

export function SeatAvatar({ seat }: { seat: PlayerId }) {
  return <Avatar id={useContext(AvatarContext)[seat] ?? seat % AVATARS.length} />;
}

/** Never the same one again, so that a tap always shows something. */
export function randomAvatar(current?: number): number {
  if (current === undefined) return Math.floor(Math.random() * AVATARS.length);
  return (current + 1 + Math.floor(Math.random() * (AVATARS.length - 1))) % AVATARS.length;
}

interface AvatarPickerProps {
  value: number;
  disabled?: boolean;
  onPick(id: number): void;
}

export function AvatarPicker({ value, disabled = false, onPick }: AvatarPickerProps) {
  return (
    <>
      <div className="row">
        <h2 className="fill">{T.avatar.title}</h2>
        <button type="button" className="small" disabled={disabled} onClick={() => onPick(randomAvatar(value))}>
          <Icon name="dice" /> {T.avatar.random}
        </button>
      </div>
      <div className="avatars" role="group" aria-label={T.avatar.title}>
        {AVATARS.map((_, id) => (
          <button key={id} type="button" aria-pressed={value === id} disabled={disabled} onClick={() => onPick(id)}>
            <Avatar id={id} />
            <span>{T.avatar.names[id]}</span>
          </button>
        ))}
      </div>
    </>
  );
}
