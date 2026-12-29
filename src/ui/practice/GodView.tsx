import { useState } from 'react';
import type { ReactNode } from 'react';
import { ROLES, isWolfRole } from '../../engine';
import type { NightChoice, PlayerId } from '../../engine';
import type { GodView as View } from '../../practice/insight';
import type { SeatMove } from '../../practice/table';
import { SeatAvatar } from '../Avatar';
import { LogList } from '../InfoSheets';
import { T, causeText } from '../text';

const text = T.practice;
const TABS = ['seats', 'night', 'log'] as const;

/** Everything that the game hides from the players. */
export function GodView({ view }: { view: View }) {
  const [tab, setTab] = useState<(typeof TABS)[number]>('seats');
  return (
    <div className="gv">
      <div className="tabs">
        {TABS.map((id) => (
          <button key={id} type="button" aria-pressed={tab === id} onClick={() => setTab(id)}>
            {text.godTabs[id]}
          </button>
        ))}
      </div>
      {tab === 'seats' && <Seats view={view} />}
      {tab === 'night' && <Night view={view} />}
      {tab === 'log' && <LogList log={view.log} names={view.seats.map(({ name }) => name)} over />}
    </div>
  );
}

function Seats({ view: { seats } }: { view: View }) {
  return (
    <ul className="plist">
      {seats.map(({ id, name, role, loverId, alive, cause, turned, aimed }) => (
        <li key={id} className={[!alive && 'dead', aimed && 'aim'].filter(Boolean).join(' ')}>
          <SeatAvatar seat={id} />
          <div className="who">
            {name}
            <div className="tags">
              <span className={isWolfRole(role) ? 'badge dead' : 'badge'}>{ROLES[role].name}</span>
              {turned && <span className="badge dead">{text.godTurned}</span>}
              {loverId !== null && <span className="badge info">{text.godLover(seats[loverId]!.name)}</span>}
              {!alive && <span className="badge">{cause ? text.godDead(causeText(cause)) : T.online.game.out}</span>}
              {aimed && <span className="badge dead">{text.godAimed}</span>}
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}

function Night({ view: { seats, order, choices, ballots, deaths } }: { view: View }) {
  const name = (id: PlayerId) => seats[id]!.name;
  const voteText = (vote: View['ballots'][number]['vote']) => {
    if (vote === null) return T.poll.blankRow;
    return typeof vote === 'number' ? name(vote) : T.trial[vote];
  };
  return (
    <>
      <h3>{text.godOrder}</h3>
      <ol className="order">
        {order.map(({ worker, now }) => (
          <li key={worker} className={now ? 'now' : ''}>
            {text.godWorkers[worker]}
          </li>
        ))}
      </ol>
      {deaths.length > 0 && (
        <Rows title={text.godDeaths} rows={deaths.map(({ id, cause }) => [name(id), causeText(cause)])} />
      )}
      {choices.length > 0 && <Rows title={text.godChoices} rows={choices.map((move) => choiceRow(move, seats))} />}
      {ballots.length > 0 && <Rows title={text.godBallots} rows={ballots.map(({ seat, vote }) => [name(seat), voteText(vote)])} />}
      {choices.length + ballots.length === 0 && <p className="muted">{text.godNothing}</p>}
    </>
  );
}

function Rows({ title, rows }: { title: string; rows: [who: string, what: ReactNode][] }) {
  return (
    <>
      <h3>{title}</h3>
      <ul className="picks">
        {rows.map(([who, what], i) => (
          <li key={i}>
            <span>{who}</span>
            <b>{what}</b>
          </li>
        ))}
      </ul>
    </>
  );
}

function choiceRow({ seat, action }: SeatMove, seats: View['seats']): [string, string] {
  const name = (id: PlayerId | null) => (id === null ? text.godNobody : seats[id]!.name);
  const row = (act: keyof typeof text.godActs, what: string): [string, string] => [`${name(seat)} (${text.godActs[act]})`, what];
  const night = (choice: NightChoice): [string, string] => {
    switch (choice.kind) {
      case 'thief':
        return row('thief', choice.card === null ? text.godKeeps : T.online.night.spare(choice.card));
      case 'cupid':
        return row('cupid', choice.pair.map(name).join(', '));
      case 'wolf':
        return row('wolf', choice.targets.map(name).join(', ') || text.godNobody);
      case 'guard':
      case 'hunter':
        return row(choice.kind, name(choice.target));
      case 'witch': {
        const used = [choice.heal !== null && text.godHeal(name(choice.heal)), choice.poison !== null && text.godPoison(name(choice.poison))];
        return row('witch', used.filter(Boolean).join(', ') || text.godNoPotion);
      }
      default:
        return [name(seat), ''];
    }
  };
  switch (action.type) {
    case 'night':
      return night(action.choice);
    case 'inspect': {
      const { role } = seats[action.target]!;
      return row('seer', text.facts.check(name(action.target), isWolfRole(role)));
    }
    case 'heir':
      return row('heir', name(action.target));
    default:
      return [name(seat), ''];
  }
}
