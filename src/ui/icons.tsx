import type { ReactNode } from 'react';
import type { RoleId } from '../engine';

/** Line icons on a 24x24 grid. */
const ICONS = {
  wolf: <path d="M4 3l4.5 4.5h7L20 3l-.5 8 1.5 3-5 3-2 4h-4l-2-4-5-3 1.5-3zM8.5 11.5l2 1.5M15.5 11.5l-2 1.5M10.5 17h3" />,
  eye: (
    <>
      <path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  shield: <path d="M12 3l8 3v5.5c0 5-3.4 8-8 9.5-4.6-1.5-8-4.5-8-9.5V6zM8.5 12l2.5 2.5 4.5-5" />,
  house: <path d="M3 11l9-7 9 7M5.5 9.5V20h13V9.5M10 20v-5h4v5" />,
  flask: <path d="M9 3h6M10 3v6l-5 9a2 2 0 0 0 1.8 3h10.4a2 2 0 0 0 1.8-3l-5-9V3M7.5 15h9" />,
  heart: <path d="M12 20s-8-4.8-8-10.5A4.3 4.3 0 0 1 12 7a4.3 4.3 0 0 1 8 2.5C20 15.2 12 20 12 20z" />,
  cards: <path d="M4 7l9-3 4.5 13-9 3zM15 5l5 1.5-2.5 11" />,
  skull: (
    <path d="M5 11a7 7 0 0 1 14 0c0 2.5-1 3.5-2.5 4.5V19h-9v-3.5C6 14.5 5 13.5 5 11zM9 11h.5M14.5 11h.5M10.5 19v-2M13.5 19v-2" />
  ),
  target: (
    <>
      <circle cx="12" cy="12" r="7" />
      <path d="M12 2v5M12 17v5M2 12h5M17 12h5" />
    </>
  ),
  warn: <path d="M12 4l9.5 16h-19zM12 10v4M12 17v.5" />,
  check: <path d="M4 12.5l5 5L20 6.5" />,
  moon: <path d="M19 15.5A8.5 8.5 0 0 1 8.5 5a8.5 8.5 0 1 0 10.5 10.5z" />,
  star: <path d="M12 4l2.4 5 5.6.7-4 3.8 1 5.5-5-2.7-5 2.7 1-5.5-4-3.8 5.6-.7z" />,
  touch: (
    <path d="M6 19c-1.5-3-2-5-2-7a8 8 0 0 1 16 0v2M8 21c-1.5-3-2-6-2-9a6 6 0 0 1 12 0c0 3 0 4 .5 6M11 21c-1.5-3-2-6-2-9a3 3 0 0 1 6 0c0 4 .3 6 1 8M12 12c0 3 .5 6 1.5 9" />
  ),
  share: <path d="M12 15V4M8 7.5L12 3.5l4 4M6 11H5v9h14v-9h-1" />,
  skip: (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="M8 12h8" />
    </>
  ),
  dice: (
    <>
      <rect x="4" y="4" width="16" height="16" rx="3" />
      <path d="M9 9h.01M15 9h.01M12 12h.01M9 15h.01M15 15h.01" />
    </>
  ),
  soundOn: <path d="M4 9h4l5-4v14l-5-4H4zM16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11" />,
  soundOff: <path d="M4 9h4l5-4v14l-5-4H4zM16 9.5l5 5M21 9.5l-5 5" />,
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof ICONS;

export const ROLE_ICONS: Record<RoleId, IconName> = {
  werewolf: 'wolf',
  wolfCub: 'wolf',
  seer: 'eye',
  apprentice: 'eye',
  guard: 'shield',
  witch: 'flask',
  hunter: 'target',
  cupid: 'heart',
  elder: 'house',
  fool: 'star',
  thief: 'cards',
  tanner: 'skull',
  cursed: 'moon',
  diseased: 'warn',
  villager: 'house',
};

export function Icon({ name }: { name: IconName }) {
  return (
    <svg className="ic" viewBox="0 0 24 24" aria-hidden="true">
      {ICONS[name]}
    </svg>
  );
}
