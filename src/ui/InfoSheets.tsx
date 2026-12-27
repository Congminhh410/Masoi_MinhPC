import { useState } from 'react';
import { MAX_PLAYERS, MIN_PLAYERS, ROLES, ROLE_IDS, isUnique, suggestRoles } from '../engine';
import type { LogEntry } from '../engine';
import { Sheet } from './components';
import { T, TEAM_NAMES, formatLog } from './text';

const text = T.sheets;
const PLAYER_COUNTS = Array.from({ length: MAX_PLAYERS - MIN_PLAYERS + 1 }, (_, i) => MIN_PLAYERS + i);

export function WikiContent() {
  return (
    <>
      <h2>{text.nightOrder}</h2>
      <ol>
        {text.nightSteps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      <h2>{text.roles}</h2>
      <table>
        <thead>
          <tr>
            <th>{text.roles}</th>
            <th>{text.skill}</th>
          </tr>
        </thead>
        <tbody>
          {ROLE_IDS.map((id) => {
            const { name, team, description, houseRuleNotes } = ROLES[id];
            return (
              <tr key={id}>
                <td>
                  {name}
                  <br />
                  <span className="muted">{TEAM_NAMES[team]}</span>
                </td>
                <td>
                  {description}
                  {houseRuleNotes && <p className="muted">{houseRuleNotes}</p>}
                </td>
              </tr>
            );
          })}
          <tr>
            <td>
              {text.mayor}
              <br />
              <span className="muted">{text.mayorTeam}</span>
            </td>
            <td>{text.mayorSkill}</td>
          </tr>
        </tbody>
      </table>
      <h2>{text.byCount}</h2>
      <table>
        <thead>
          <tr>
            <th>{T.poll.player}</th>
            <th>{text.wolves}</th>
            <th>{text.specials}</th>
            <th>{text.villagers}</th>
          </tr>
        </thead>
        <tbody>
          {PLAYER_COUNTS.map((players) => {
            const counts = suggestRoles(players);
            const specials = ROLE_IDS.filter((role) => isUnique(role) && counts[role] > 0);
            return (
              <tr key={players}>
                <td>{players}</td>
                <td>{counts.werewolf}</td>
                <td>{specials.map((role) => ROLES[role].name).join(', ')}</td>
                <td>{counts.villager}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </>
  );
}

export function WikiSheet({ onClose }: { onClose(): void }) {
  return (
    <Sheet label={text.wiki} onClose={onClose}>
      <WikiContent />
    </Sheet>
  );
}

export function WikiButton({ label, small = false }: { label: string; small?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={small ? 'small ghost' : ''} onClick={() => setOpen(true)}>
        {label}
      </button>
      {open && <WikiSheet onClose={() => setOpen(false)} />}
    </>
  );
}

export interface LogProps {
  log: LogEntry[];
  names: string[];
  /** The game has ended: secret entries are included and there is nothing left to quit. */
  over: boolean;
  onQuit(): void;
}

export function LogList({ log, names, over }: Omit<LogProps, 'onQuit'>) {
  return (
    <>
      {!over && <p className="muted">{text.publicOnly}</p>}
      <ol>
        {log.map((entry, i) => (
          <li key={i}>
            {formatLog(entry, names)}
            {entry.visibility === 'secret' && <span className="muted"> {text.secret}</span>}
          </li>
        ))}
      </ol>
    </>
  );
}

export function LogSheet({ log, names, over, onQuit, onClose }: LogProps & { onClose(): void }) {
  const [quitting, setQuitting] = useState(false);
  if (quitting) {
    return (
      <Sheet key="quit" label={text.quitTitle} onClose={onClose}>
        <h2>{text.quitTitle}</h2>
        <p>{text.quitBody}</p>
        <button type="button" onClick={onQuit}>
          {text.quitConfirm}
        </button>
      </Sheet>
    );
  }
  return (
    <Sheet key="log" label={text.log} onClose={onClose}>
      <h2>{text.log}</h2>
      <LogList log={log} names={names} over={over} />
      {!over && (
        <button type="button" className="ghost" onClick={() => setQuitting(true)}>
          {text.quit}
        </button>
      )}
    </Sheet>
  );
}

export function LogButton({ label, small = false, ...props }: LogProps & { label: string; small?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={small ? 'small ghost' : ''} onClick={() => setOpen(true)}>
        {label}
      </button>
      {open && <LogSheet {...props} onClose={() => setOpen(false)} />}
    </>
  );
}
