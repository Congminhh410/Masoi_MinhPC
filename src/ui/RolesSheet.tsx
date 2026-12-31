import { useState } from 'react';
import { ROLES } from '../engine';
import type { PublicView, Team } from '../engine';
import { Sheet } from './components';
import { dayFlow, nightFlow, roleGuide, winText, witchGuide } from './roleGuide';
import { T, TEAM_NAMES } from './text';

const text = T.roleSheet;
const ALL_POTIONS = { heal: true, poison: true };

const TEAM_BADGES: Record<Team, string> = { wolf: 'dead', village: 'warn', third: 'third', special: '' };

/** Only what everybody knows. A seat never comes in here, so the sheet cannot point at the reader's role. */
type GameRules = Pick<PublicView, 'roles' | 'rules'>;

function Steps({ items }: { items: string[] }) {
  return (
    <ol>
      {items.map((item) => (
        <li key={item}>{item}</li>
      ))}
    </ol>
  );
}

interface RolesProps {
  game: GameRules;
  /** Everybody has an own phone: also explains the buttons of the night. */
  ownPhone?: boolean;
}

export function RolesSheet({ game: { roles, rules }, ownPhone = false, onClose }: RolesProps & { onClose(): void }) {
  const guide = roleGuide(rules);
  return (
    <Sheet label={text.title} onClose={onClose}>
      <div className="sheethead">
        <h2>{text.title}</h2>
        <button type="button" className="small" onClick={onClose}>
          {T.close}
        </button>
      </div>
      <p className="muted">{text.intro}</p>
      <details className="flow">
        <summary>{text.flow}</summary>
        <div>
          <b>{text.night}</b>
          <Steps items={nightFlow(roles)} />
          <b>{text.day}</b>
          <Steps items={dayFlow(rules)} />
          <b>{text.winning}</b>
          <p>{winText(rules)}</p>
        </div>
      </details>
      <details className="flow">
        <summary>{text.firstTime}</summary>
        <div>
          <ul>
            {text.advice.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      </details>
      {ownPhone && (
        <details className="flow">
          <summary>{text.card}</summary>
          <div>
            <ul>
              {text.cardHelp.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </div>
        </details>
      )}
      {roles.map((id) => {
        const { name, team } = ROLES[id];
        const { what, when, tip } = guide[id];
        return (
          <section key={id} className={`card role ${team}`}>
            <div className="head">
              <h3>{name}</h3>
              <span className={`badge ${TEAM_BADGES[team]}`}>{TEAM_NAMES[team]}</span>
            </div>
            <dl>
              <dt>{text.what}</dt>
              <dd>{what}</dd>
              <dt>{text.when}</dt>
              <dd>{when}</dd>
              {ownPhone && id === 'witch' && (
                <>
                  <dt>{text.how}</dt>
                  <dd>
                    {text.witchWait}
                    <br />
                    {witchGuide(ALL_POTIONS, rules, roles)}
                  </dd>
                </>
              )}
            </dl>
            <p className="tip">
              <b>{text.tip}</b> {tip}
            </p>
          </section>
        );
      })}
      {rules.mayor && (
        <section className="card role village">
          <div className="head">
            <h3>{text.mayor}</h3>
            <span className="badge warn">{text.mayorTeam}</span>
          </div>
          <dl>
            <dt>{text.what}</dt>
            <dd>{text.mayorWhat}</dd>
            <dt>{text.when}</dt>
            <dd>{text.mayorWhen}</dd>
          </dl>
        </section>
      )}
    </Sheet>
  );
}

export function RolesButton({ game, ownPhone }: RolesProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="small ghost" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        {text.title}
      </button>
      {open && <RolesSheet game={game} ownPhone={ownPhone} onClose={() => setOpen(false)} />}
    </>
  );
}
