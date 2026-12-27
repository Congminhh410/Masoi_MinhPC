import type { ReactNode } from 'react';
import { ROLES } from '../engine';
import type { PollResult as Result, PublicPlayer, PublicView } from '../engine';
import { useCountdown } from '../passplay/useCountdown';
import { LogButton, WikiButton } from './InfoSheets';
import { Heading, Notice, Shell, TimerBar, clockText } from './components';
import { T, WINNER_TEXT, resultText } from './text';

interface PublicProps {
  view: PublicView;
  onNext(): void;
  onQuit(): void;
}

function logProps(view: PublicView, onQuit: () => void) {
  return { log: view.log, names: view.players.map((p) => p.name), over: view.ending !== null, onQuit };
}

interface PublicShellProps {
  view: PublicView;
  onQuit(): void;
  title: string;
  footer: ReactNode;
  children: ReactNode;
}

function PublicShell({ view, onQuit, title, footer, children }: PublicShellProps) {
  return (
    <Shell
      title={title}
      footer={footer}
      menu={
        <>
          <LogButton label={T.log} small {...logProps(view, onQuit)} />
          <WikiButton label={T.rules} small />
        </>
      }
    >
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

export function RoundIntro({ view, onNext, onQuit }: PublicProps) {
  const { index, total } = view.nightRound!;
  return (
    <PublicShell
      view={view}
      onQuit={onQuit}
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

export function Dawn({ view, onNext, onQuit }: PublicProps) {
  const { kind, deaths } = view.announcement!;
  const extra = kind === 'extra';
  return (
    <PublicShell
      view={view}
      onQuit={onQuit}
      title={extra ? T.dawn.extraTitle : T.dawn.title(view.night)}
      footer={<NextButton label={deaths.length > 0 ? T.dawn.toLastWords : T.continue} onNext={onNext} />}
    >
      <DawnDetails view={view} />
    </PublicShell>
  );
}

export function playerLabel({ name, isMayor, shownRole, canVote }: PublicPlayer): string {
  const tags = [isMayor && T.day.mayorTag, shownRole && T.day.foolTag, !canVote && T.day.noVoteTag].filter(Boolean);
  return tags.length > 0 ? `${name} (${tags.join(', ')})` : name;
}

export function Discussion({ view, onNext, onQuit }: PublicProps) {
  const { left, paused, togglePause } = useCountdown(view.timers.discussion, onNext);
  const alive = view.players.filter((p) => p.alive);
  return (
    <PublicShell
      view={view}
      onQuit={onQuit}
      title={T.day.discussionTitle(view.night)}
      footer={
        <>
          <button type="button" onClick={togglePause}>
            {paused ? T.day.resume : T.day.pause}
          </button>
          <NextButton label={T.day.toVote} onNext={onNext} />
        </>
      }
    >
      <div className="grow">
        <div className="center">
          <Heading>{T.day.discussion}</Heading>
          <div className="big" role="timer">
            {clockText(left)}
          </div>
        </div>
        <TimerBar left={left} seconds={view.timers.discussion} />
        <h2>{T.day.alive(alive.length)}</h2>
        <ul>
          {alive.map((player) => (
            <li key={player.id}>{playerLabel(player)}</li>
          ))}
        </ul>
      </div>
    </PublicShell>
  );
}

export function PollIntro({ view, onNext, onQuit }: PublicProps) {
  const { kind, round, voterCount } = view.poll!;
  return (
    <PublicShell
      view={view}
      onQuit={onQuit}
      title={T.day.title(view.night)}
      footer={<NextButton label={T.poll.start} onNext={onNext} />}
    >
      <div className="grow center">
        <Heading>{T.poll[kind]}</Heading>
        <p>{kind === 'election' ? T.poll.electionHint : T.poll.lynchHint}</p>
        {round === 2 && <p>{T.poll.second}</p>}
        <p className="muted">{T.poll.voters(voterCount)}</p>
      </div>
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

export function PollResult({ view, onNext, onQuit }: PublicProps) {
  const result = view.result!;
  const names = view.players.map((p) => p.name);
  return (
    <PublicShell
      view={view}
      onQuit={onQuit}
      title={T.poll.resultTitle}
      footer={<NextButton label={result.outcome.type === 'revote' ? T.poll.again : T.continue} onNext={onNext} />}
    >
      <Heading>{T.poll.count}</Heading>
      <VoteTable totals={result.totals} names={names} />
      <Notice kind="warn">
        <b>{resultText(result, names)}</b>
      </Notice>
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

export function EndScreen({ view, onReplay, onQuit }: { view: PublicView; onReplay(): void; onQuit(): void }) {
  return (
    <PublicShell
      view={view}
      onQuit={onQuit}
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
