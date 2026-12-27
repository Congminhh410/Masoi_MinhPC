import { useState } from 'react';
import type { ReactNode } from 'react';
import { ROLES } from '../engine';
import type { RoleId } from '../engine';
import { Heading, HoldToReveal, Shell } from './components';
import { T, TEAM_NAMES } from './text';

interface RevealScreenProps {
  title: string;
  menu: ReactNode;
  name: string;
  role: RoleId;
  hint: string;
  label: string;
  onDone(): void;
}

export function RevealScreen({ title, menu, name, role, hint, label, onDone }: RevealScreenProps) {
  const [seen, setSeen] = useState(false);
  const { name: roleName, team, description } = ROLES[role];
  return (
    <Shell
      title={title}
      menu={menu}
      footer={
        <button type="button" className="primary" disabled={!seen} onClick={onDone}>
          {label}
        </button>
      }
    >
      <Heading>{name}</Heading>
      <p>{hint}</p>
      <HoldToReveal
        onSeen={() => setSeen(true)}
        cover={
          <span className="rolecard">
            <span className="glyph" aria-hidden="true">
              ?
            </span>
            <span>{T.reveal.hidden}</span>
            <span className="muted">{T.reveal.hold}</span>
          </span>
        }
      >
        <span className={`rolecard ${team}`}>
          <span className="name">{roleName}</span>
          <b>{TEAM_NAMES[team]}</b>
          <span className="muted">{description}</span>
        </span>
      </HoldToReveal>
    </Shell>
  );
}
