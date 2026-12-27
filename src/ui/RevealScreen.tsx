import { useState } from 'react';
import { ROLES } from '../engine';
import type { RoleId } from '../engine';
import { Heading, HoldToReveal, LockScreen, Shell } from './components';
import { T, TEAM_NAMES } from './text';

interface RevealScreenProps {
  name: string;
  role: RoleId;
  index: number;
  total: number;
  onDone(): void;
}

export function RevealScreen({ name, role, index, total, onDone }: RevealScreenProps) {
  const [locked, setLocked] = useState(true);
  const [seen, setSeen] = useState(false);
  const title = T.reveal.title(index + 1, total);
  if (locked) return <LockScreen title={title} name={name} onUnlock={() => setLocked(false)} />;

  const { name: roleName, team, description } = ROLES[role];
  return (
    <Shell
      title={title}
      footer={
        <button type="button" className="primary" disabled={!seen} onClick={onDone}>
          {T.reveal.next}
        </button>
      }
    >
      <Heading>{name}</Heading>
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
