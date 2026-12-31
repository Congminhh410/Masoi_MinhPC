import type { ReactNode } from 'react';
import { ROLES } from '../../engine';
import type { PlayerId, RoleId } from '../../engine';
import { SeatAvatar } from '../Avatar';
import { Icon, ROLE_ICONS } from '../icons';
import { T } from '../text';
import { Fit } from './Fit';
import type { Check } from './OnlineGame';

const text = T.online.card;

/** Red: wolves and death. Green: safe. Gold: something to do. Blue: the lover. Grey: nothing to do. Words always say it too. */
export type Tone = 'red' | 'green' | 'gold' | 'blue' | 'grey';

/** A name that would not fit in the usual size. */
const LONG_TITLE = 20;

/** The closed card. Must be the same for every role. */
export function CardCover({ title, hint, night = false }: { title: string; hint: string; night?: boolean }) {
  return (
    <span className={night ? 'daycard nightcard pulse' : 'daycard pulse'}>
      <span className="back">
        <Icon name="touch" />
      </span>
      <span className="lines">
        <b className={title.length > LONG_TITLE ? 't long' : 't'}>{title}</b>
        <span>
          <b>{text.hold}</b> {hint}
        </span>
      </span>
    </span>
  );
}

interface CardFaceProps {
  role: RoleId;
  /** The finger rests at the bottom, because the face opens upwards. */
  isDay?: boolean;
  children: ReactNode;
}

/** The open card: role and team, then one highlight and short chips. */
export function CardFace({ role, isDay = false, children }: CardFaceProps) {
  const { name, team } = ROLES[role];
  const thumb = (
    <span className="kf-thumb">
      <Icon name="touch" /> {text.thumb}
    </span>
  );
  return (
    <span className={`kf ${team}`}>
      {!isDay && thumb}
      <Fit>
        <span className="kf-id">
          <span className="kf-emblem">
            <Icon name={ROLE_ICONS[role]} />
          </span>
          <b>{name}</b>
          <span className="kf-team">{text.teams[team]}</span>
        </span>
        {children}
      </Fit>
      {isDay && thumb}
    </span>
  );
}

interface HeroProps {
  tone: Tone;
  label?: string;
  /** Shown with the value. */
  face?: PlayerId | null;
  /** A second line in the colour of the tone. */
  tag?: ReactNode;
  children: ReactNode;
}

/** The one thing to look at. */
export function Hero({ tone, label, face = null, tag, children }: HeroProps) {
  return (
    <span className={`kf-hero ${tone}`}>
      {label && <small>{label}</small>}
      <b>
        {face !== null && <SeatAvatar seat={face} />}
        <span>{children}</span>
      </b>
      {tag && <strong>{tag}</strong>}
    </span>
  );
}

export function CheckHero({ check: { id, isWolf }, label, name }: { check: Check; label: string; name: string }) {
  return (
    <Hero
      tone={isWolf ? 'red' : 'green'}
      label={label}
      face={id}
      tag={
        <>
          <Icon name={isWolf ? 'wolf' : 'check'} />
          {isWolf ? text.isWolf : text.isSafe}
        </>
      }
    >
      {name}
    </Hero>
  );
}

export function LoverHero({ name }: { name: string }) {
  return (
    <Hero tone="blue" label={text.lover}>
      <Icon name="heart" /> {name}
    </Hero>
  );
}

export function Banner({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <span className={`kf-banner ${tone}`}>{children}</span>;
}

export function Chips({ children }: { children: ReactNode }) {
  return <span className="kf-chips">{children}</span>;
}

export function Chip({ tone, used = false, children }: { tone?: Tone; used?: boolean; children: ReactNode }) {
  return <span className={['kf-chip', tone, used && 'used'].filter(Boolean).join(' ')}>{children}</span>;
}

export function LoverChip({ name }: { name: string }) {
  return (
    <Chip tone="blue">
      <Icon name="heart" />
      {text.loverIs(name)}
    </Chip>
  );
}

/** A potion of the Witch or a spare card of the Thief. */
export function Tile({ title, tone, used = false, children }: { title: string; tone?: Tone; used?: boolean; children: ReactNode }) {
  return (
    <span className={['kf-potion', tone, used && 'used'].filter(Boolean).join(' ')}>
      <small>{title}</small>
      <b>{children}</b>
    </span>
  );
}
