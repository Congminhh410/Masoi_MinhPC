import { useState } from 'react';
import type { ReactNode } from 'react';
import { EXTRA_SECONDS, ROLES, nightDeaths } from '../engine';
import type { PollResult as Result, PublicPlayer, PublicView } from '../engine';
import type { Countdown } from '../passplay/useCountdown';
import { LogButton } from './InfoSheets';
import { RolesButton } from './RolesSheet';
import { Heading, Notice, Shell, TimerBar, clockText } from './components';
import { T, WINNER_TEXT, resultText } from './text';

/** Ways out of a running game on this device. */
export interface LeaveGame {
  onQuit(): void;
  /** Drops the game and goes back to its setup. */
  onRestart(): void;
}

interface PublicProps extends LeaveGame {
  view: PublicView;
  onNext(): void;
}

function logProps(view: PublicView, onQuit: () => void) {
  return { log: view.log, names: view.players.map((p) => p.name), over: view.ending !== null, onQuit };
}

/** Header buttons of the screens that everybody may see, the lock screens included. */
export function PublicMenu({ view, onQuit, onRestart }: LeaveGame & { view: PublicView }) {
  return (
    <>
      <LogButton label={T.log} small {...logProps(view, onQuit)} onRestart={onRestart} />
      <RolesButton game={view} />
    </>
  );
}

interface PublicShellProps extends LeaveGame {
  view: PublicView;
  title: string;
  footer: ReactNode;
  children: ReactNode;
}

export function PublicShell({ view, onQuit, onRestart, title, footer, children }: PublicShellProps) {
  return (
    <Shell title={title} footer={footer} menu={<PublicMenu view={view} onQuit={onQuit} onRestart={onRestart} />}>
      {children}
    </Shell>
  );
}

function NextButton({ label = T.continue, onNext }: { label?: string; onNext(): void }) {
  return (
    <button type="button" className="primary" onClick={onNext}>
      {label}
    </button>
  );
}

export function RoundIntro({ view, onNext, onQuit, onRestart }: PublicProps) {
  const { index, total } = view.nightRound!;
  return (
    <PublicShell
      view={view}
      onQuit={onQuit}
      onRestart={onRestart}
      title={T.night.title(view.night)}
      footer={<NextButton label={T.night.startRound} onNext={onNext} />}
    >
      <div className="grow center">
        <Heading>{index === 0 ? T.night.first : T.night.again}</Heading>
        <p>{T.night.round(index + 1, total)}</p>
        {view.night === 1 && index === 0 && <p>{T.night.withCards}</p>}
        <p className="muted">{T.night.sameForAll}</p>
      </div>
    </PublicShell>
  );
}

export function DawnDetails({ view }: { view: PublicView }) {
  const { kind, deaths } = view.announcement!;
  const extra = kind === 'extra';
  return (
    <div className="grow center">
      <Heading>{extra ? T.dawn.extra : T.dawn.heading}</Heading>
      {deaths.length > 0 ? (
        <>
          {!extra && <p>{T.dawn.died}</p>}
          {deaths.map((id) => (
            <div key={id} className="big">
              {view.players[id]!.name}
            </div>
          ))}
          <p className="muted">{T.dawn.secret}</p>
        </>
      ) : (
        <>
          <div className="big">{T.dawn.peace}</div>
          <p>{T.dawn.nobody}</p>
        </>
      )}
    </div>
  );
}

export function Dawn({ view, onNext, onQuit, onRestart }: PublicProps) {
  const { kind, deaths } = view.announcement!;
  const extra = kind === 'extra';
  return (
    <PublicShell
      view={view}
      onQuit={onQuit}
      onRestart={onRestart}
      title={extra ? T.dawn.extraTitle : T.dawn.title(view.night)}
      footer={<NextButton label={deaths.length > 0 ? T.dawn.toLastWords : T.continue} onNext={onNext} />}
    >
      <DawnDetails view={view} />
    </PublicShell>
  );
}

export function playerTags({ isMayor, shownRole, canVote }: PublicPlayer): string[] {
  return [isMayor && T.day.mayorTag, shownRole && T.day.foolTag, !canVote && T.day.noVoteTag].filter((tag) => typeof tag === 'string');
}

/** Names only: neither the cause nor the role is public. */
export function LastNight({ view }: { view: PublicView }) {
  const deaths = nightDeaths(view.log);
  if (deaths.length === 0) {
    return (
      <div className="card gone none">
        <p>{T.day.nobodyLastNight}</p>
      </div>
    );
  }
  return (
    <div className="card gone">
      <p className="muted">{T.day.lastNight}</p>
      <p className="names">{deaths.map((id) => view.players[id]!.name).join(', ')}</p>
    </div>
  );
}

export function Roster({ view }: { view: PublicView }) {
  const alive = view.players.filter((p) => p.alive);
  return (
    <>
      <h2>{T.day.alive(alive.length)}</h2>
      <ul className="roster">
        {alive.map((player) => (
          <li key={player.id}>
            <span>{player.name}</span>
            {playerTags(player).map((tag) => (
              <span key={tag} className={tag === T.day.noVoteTag ? 'badge' : 'badge warn'}>
                {tag}
              </span>
            ))}
          </li>
        ))}
      </ul>
    </>
  );
}

interface DiscussionProps extends PublicProps {
  clock: Countdown;
  /** After a reload, until the clock runs again. */
  reopened: boolean;
}

export function Discussion({ view, clock, reopened, onNext, onQuit, onRestart }: DiscussionProps) {
  const { left, paused, togglePause, add } = clock;
  const [added, setAdded] = useState(0);
  return (
    <PublicShell
      view={view}
      onQuit={onQuit}
      onRestart={onRestart}
      title={T.day.discussionTitle(view.night)}
      footer={
        <>
          <div className="footrow">
            <button type="button" onClick={togglePause}>
              {paused ? T.day.resume : T.day.pause}
            </button>
            <button
              type="button"
              onClick={() => {
                add(EXTRA_SECONDS);
                setAdded(added + EXTRA_SECONDS);
              }}
            >
              {T.day.addTime}
            </button>
          </div>
          <NextButton label={T.day.toVote} onNext={onNext} />
        </>
      }
    >
      {reopened && (
        <div className="card notice ok" role="status">
          {T.day.reopened}
        </div>
      )}
      <div className="clockwrap center">
        <Heading>{T.day.discussion}</Heading>
        <div className="big" role="timer">
          {clockText(left)}
        </div>
        {paused && <span className="badge warn">{T.day.paused}</span>}
      </div>
      <TimerBar left={left} seconds={view.timers.discussion} />
      {/* The total, because an unchanged text would not be read out again. */}
      <p className="sr" role="status">
        {added > 0 && T.day.added(added)}
      </p>
      <LastNight view={view} />
      <Roster view={view} />
    </PublicShell>
  );
}

/** `blank` adds a row for blank ballots. */
export function VoteTable({ totals, names, blank = 0 }: { totals: Result['totals']; names: string[]; blank?: number }) {
  const rows = totals.map(({ id, votes }) => ({ label: names[id]!, votes }));
  if (blank > 0) rows.push({ label: T.poll.blankRow, votes: blank });
  if (rows.length === 0) return <Notice>{T.poll.noVotes}</Notice>;
  return (
    <table>
      <thead>
        <tr>
          <th>{T.poll.player}</th>
          <th>{T.poll.votesColumn}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(({ label, votes }, i) => (
          <tr key={i}>
            <td>{label}</td>
            <td>{votes}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** After a table vote: there are no counts to show. */
export function PollResult({ view, onNext, onQuit, onRestart }: PublicProps) {
  const names = view.players.map((p) => p.name);
  return (
    <PublicShell
      view={view}
      onQuit={onQuit}
      onRestart={onRestart}
      title={T.poll.resultTitle}
      footer={<NextButton onNext={onNext} />}
    >
      <div className="grow center">
        <Heading>{T.poll.resultTitle}</Heading>
        <Notice kind="warn">
          <b>{resultText(view.result!, names)}</b>
        </Notice>
      </div>
    </PublicShell>
  );
}

export function EndDetails({ view }: { view: PublicView }) {
  const { winner, sideWinners, players } = view.ending!;
  const names = view.players.map((p) => p.name);
  return (
    <>
      <Heading>{WINNER_TEXT[winner]}</Heading>
      {sideWinners.length > 0 && (
        <Notice kind="warn">{T.end.sideWin(sideWinners.map((id) => names[id]).join(', '))}</Notice>
      )}
      <Notice kind="ok">{T.end.open}</Notice>
      <table>
        <thead>
          <tr>
            <th>{T.poll.player}</th>
            <th>{T.end.role}</th>
            <th>{T.end.status}</th>
          </tr>
        </thead>
        <tbody>
          {players.map(({ id, dealtRole, role, loverId }) => (
            <tr key={id}>
              <td>{names[id]}</td>
              <td>
                {dealtRole === role ? ROLES[role].name : T.end.changed(ROLES[dealtRole].name, ROLES[role].name)}
                {loverId !== null && ` · ${T.end.lover}`}
              </td>
              <td>{view.players[id]!.alive ? T.end.alive : T.end.dead}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

export function EndScreen({ view, onReplay, onQuit, onRestart }: LeaveGame & { view: PublicView; onReplay(): void }) {
  return (
    <PublicShell
      view={view}
      onQuit={onQuit}
      onRestart={onRestart}
      title={T.end.title}
      footer={
        <>
          <LogButton label={T.end.fullLog} {...logProps(view, onQuit)} />
          <button type="button" className="ghost" onClick={onQuit}>
            {T.end.home}
          </button>
          <NextButton label={T.end.replay} onNext={onReplay} />
        </>
      }
    >
      <EndDetails view={view} />
    </PublicShell>
  );
}
