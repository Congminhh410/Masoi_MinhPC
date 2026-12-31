import { useState } from 'react';
import { MAX_PLAYERS, MIN_PLAYERS, ROLES, ROLE_IDS, isUnique, suggestRoles } from '../engine';
import type { LogEntry, PlayerId } from '../engine';
import { SeatAvatar } from './Avatar';
import { VersionLine } from './Update';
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
  onRestart?(): void;
}

/** Everybody an entry names, in the order of its text. */
const seatsIn = ({ params: { by, id, ids } }: LogEntry): PlayerId[] =>
  [by, id, ids].flat().filter((seat) => typeof seat === 'number');

export function LogList({ log, names, over }: Omit<LogProps, 'onQuit' | 'onRestart'>) {
  return (
    <>
      {!over && <p className="muted">{text.publicOnly}</p>}
      <ol className="log">
        {log.map((entry, i) => (
          <li key={i}>
            {seatsIn(entry).map((seat, k) => (
              <SeatAvatar key={k} seat={seat} />
            ))}
            {formatLog(entry, names)}
            {entry.visibility === 'secret' && <span className="muted"> {text.secret}</span>}
          </li>
        ))}
      </ol>
    </>
  );
}

export function LogSheet({ log, names, over, onQuit, onRestart, onClose }: LogProps & { onClose(): void }) {
  const [asking, setAsking] = useState<'quit' | 'restart' | null>(null);
  if (asking === 'restart') {
    return (
      <Sheet key="restart" label={text.restartTitle} dismiss={text.restartDismiss} onClose={onClose}>
        <h2>{text.restartTitle}</h2>
        <p>{text.restartBody}</p>
        <button type="button" className="primary" onClick={onRestart}>
          {text.restartConfirm}
        </button>
      </Sheet>
    );
  }
  if (asking === 'quit') {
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
      {!over && onRestart && (
        <button type="button" className="ghost" onClick={() => setAsking('restart')}>
          {text.restart}
        </button>
      )}
      {!over && (
        <button type="button" className="ghost" onClick={() => setAsking('quit')}>
          {text.quit}
        </button>
      )}
      <VersionLine />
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
