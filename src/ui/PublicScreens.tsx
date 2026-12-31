import { useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { EXTRA_SECONDS, ROLES, isFate, nightDeaths } from '../engine';
import type { PlayerId, PollResult as Result, PublicPlayer, PublicView, Winner } from '../engine';
import type { Countdown } from '../passplay/useCountdown';
import { SeatAvatar } from './Avatar';
import { LogButton } from './InfoSheets';
import { Logo } from './Logo';
import { Nightfall } from './Nightfall';
import { RolesButton } from './RolesSheet';
import { YouTag, useViewer } from './Viewer';
import { Heading, Notice, Person, Portrait, Shell, TimerBar, clockText } from './components';
import { Icon } from './icons';
import type { IconName } from './icons';
import { useCue } from './sound';
import { T, WINNER_STORY, WINNER_TEXT, causeText, mayorLostText, resultText, verdictText } from './text';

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
      <div className="grow center nightsky">
        <Icon name="moon" />
        <Heading>{T.night.fall.title}</Heading>
        <p className="muted">{T.night.round(index + 1, total)}</p>
        <Nightfall view={view} large />
        <p>{T.night.pass}</p>
        {view.night === 1 && index === 0 && <p>{T.night.withCards}</p>}
        <p className="muted">{T.night.sameForAll}</p>
      </div>
    </PublicShell>
  );
}

/** The title is gone, by death or because a revealed Fool may not keep it. */
export function MayorLost({ view, lost }: { view: PublicView; lost: boolean }) {
  if (!lost) return null;
  return <Notice kind="warn">{mayorLostText(view.rules, view.result?.outcome.type === 'foolRevealed')}</Notice>;
}

/** Between two stamps, and between two cards at the end. */
const STAMP_GAP_S = 0.5;
const FLIP_START_S = 0.3;
const FLIP_GAP_S = 0.18;
const delay = (seconds: number) => ({ '--delay': `${seconds.toFixed(2)}s` }) as CSSProperties;

/** Shows an animation again. Hidden where animations are off. */
export function ReplayButton({ label, onReplay }: { label: string; onReplay(): void }) {
  return (
    <button type="button" className="ghost small replay" onClick={onReplay}>
      {label}
    </button>
  );
}

/** `run`: a new number stamps the dead again. */
export function DawnDetails({ view, run }: { view: PublicView; run: number }) {
  const { deaths, mayorLost } = view.announcement!;
  useCue(deaths.length > 0 ? 'stamp' : null, run);
  if (deaths.length === 0) {
    return (
      <div className="grow center peace">
        <Heading>{T.dawn.heading}</Heading>
        <Icon name="moon" />
        <div className="big">{T.dawn.peace}</div>
        <p>{T.dawn.nobody}</p>
      </div>
    );
  }
  return (
    <>
      <div className="center">
        <Heading>{T.dawn.heading}</Heading>
      </div>
      {deaths.map((id, i) => (
        <div key={`${id}-${run}`} className="card corpse" style={delay(i * STAMP_GAP_S)}>
          <div className="ink" />
          <SeatAvatar seat={id} />
          <b>{T.dawn.dead(view.players[id]!.name)}</b>
          <span className="stamp" aria-hidden="true">
            {T.dawn.stamp}
          </span>
        </div>
      ))}
      <p className="muted center">{T.dawn.secret}</p>
      <MayorLost view={view} lost={mayorLost} />
    </>
  );
}

/** Caption of the button that leaves the dawn. */
export function afterDawn({ announcement, rules, night }: PublicView): string {
  const { deaths, mayorLost } = announcement!;
  if (rules.nightLastWords && deaths.length > 0) return T.dawn.toLastWords;
  const hasMayorStep = (rules.mayor && night === 1) || (mayorLost && rules.mayorSuccessor);
  return hasMayorStep ? T.continue : T.dawn.toDiscussion;
}

export function Dawn({ view, onNext, onQuit, onRestart }: PublicProps) {
  const [run, setRun] = useState(0);
  return (
    <PublicShell
      view={view}
      onQuit={onQuit}
      onRestart={onRestart}
      title={T.dawn.title(view.night)}
      footer={
        <>
          {view.announcement!.deaths.length > 0 && <ReplayButton label={T.dawn.replay} onReplay={() => setRun(run + 1)} />}
          <NextButton label={afterDawn(view)} onNext={onNext} />
        </>
      }
    >
      <DawnDetails view={view} run={run} />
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
      <div className="people">
        {deaths.map((id) => (
          <Person key={id} seat={id} name={view.players[id]!.name} />
        ))}
      </div>
    </div>
  );
}

export function Roster({ view }: { view: PublicView }) {
  const { sorted } = useViewer();
  const alive = sorted(view.players.filter((p) => p.alive), ({ id }) => id);
  return (
    <>
      <h2>{T.day.alive(alive.length)}</h2>
      <ul className="roster">
        {alive.map((player) => (
          <li key={player.id}>
            <SeatAvatar seat={player.id} />
            <div className="who">
              <span>{player.name}</span>
              <YouTag seat={player.id} />
              {playerTags(player).map((tag) => (
                <span key={tag} className={tag === T.day.noVoteTag ? 'badge' : 'badge warn'}>
                  {tag}
                </span>
              ))}
            </div>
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
  const rows: { label: ReactNode; votes: number }[] = totals.map(({ id, votes }) => ({
    label: <Person seat={id} name={names[id]!} />,
    votes,
  }));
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

/** The accused under the gallows. The heading next to it says who it is. */
export function GallowsArt({ seat }: { seat: PlayerId }) {
  return (
    <div className="gallows">
      <svg className="frame" viewBox="0 0 220 220" aria-hidden="true">
        <path d="M20 208h180M45 208V20h95M45 62l40-42M138 20v56" />
      </svg>
      <SeatAvatar seat={seat} />
    </div>
  );
}

/** Sounds when the fate of an accused is shown, not with the count before it, an election or a tied nomination. */
export function useResultCue({ stage }: Result): void {
  useCue(stage === 'fate' ? 'verdict' : null);
}

/** Whether the accused lives, and who else died: by name only, because the cause would tell a role. */
export function FateDetails({ view }: { view: PublicView }) {
  const { outcome, mayorLost } = view.result!;
  if (!isFate(outcome) || !('id' in outcome)) return null;
  const { id } = outcome;
  const text = T.fate;
  const isDead = outcome.type === 'lynched';
  const others = outcome.type === 'lynched' ? outcome.deaths.filter((other) => other !== id) : [];
  let note = isDead ? text.hanged : text.spared;
  if (outcome.type === 'foolRevealed') note = text.fool(outcome.losesVote);
  return (
    <div className="grow">
      <div className={isDead ? 'fate dead' : 'fate alive'}>
        <SeatAvatar seat={id} />
        <Heading>
          <span className="word">{isDead ? text.dead : text.alive}</span> <span className="name">{view.players[id]!.name}</span>
        </Heading>
        <p>{note}</p>
      </div>
      {others.length > 0 && (
        <div className="card gone" role="group" aria-label={text.others}>
          <p className="muted">{text.others}</p>
          {others.map((other) => (
            <div key={other} className="follow">
              <SeatAvatar seat={other} />
              <b>{view.players[other]!.name}</b>
            </div>
          ))}
        </div>
      )}
      <MayorLost view={view} lost={mayorLost} />
    </div>
  );
}

/** Caption of the button that leaves the fate. A new Mayor may be named before the night. */
export function afterFate({ result, rules, night }: PublicView): string {
  return result!.mayorLost && rules.mayorSuccessor ? T.continue : T.fate.toNight(night + 1);
}

/** After a table vote: there are no counts to show. Needs a new key per stage. */
export function PollResult({ view, onNext, onQuit, onRestart }: PublicProps) {
  const names = view.players.map((p) => p.name);
  const result = view.result!;
  useResultCue(result);
  if (result.stage === 'fate') {
    return (
      <PublicShell
        view={view}
        onQuit={onQuit}
        onRestart={onRestart}
        title={T.fate.title(view.night)}
        footer={<NextButton label={afterFate(view)} onNext={onNext} />}
      >
        <FateDetails view={view} />
      </PublicShell>
    );
  }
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
        {'id' in result.outcome && <Portrait seat={result.outcome.id} />}
        <Notice kind="warn">
          <b>{resultText(result, names)}</b>
        </Notice>
        <MayorLost view={view} lost={result.mayorLost} />
      </div>
    </PublicShell>
  );
}

const WINNER_ART: Record<Winner, { icon: IconName; team: string }> = {
  village: { icon: 'house', team: 'village' },
  wolf: { icon: 'wolf', team: 'wolf' },
  lovers: { icon: 'heart', team: 'third' },
  tanner: { icon: 'skull', team: 'third' },
  fool: { icon: 'star', team: 'third' },
  draw: { icon: 'moon', team: 'third' },
};

/** Who died last: the end follows at once, without the screen of the dawn or of the vote. */
function LastEvent({ view, names }: { view: PublicView; names: string[] }) {
  const { last } = view.ending!;
  if (!last) return null;
  if (last.kind === 'night') {
    const dead = last.deaths.map((id) => names[id]).join(', ');
    return <Notice>{dead ? T.end.nightDeaths(dead) : T.end.nightPeace}</Notice>;
  }
  const { verdict } = last.result;
  return (
    <Notice>
      {resultText(last.result, names)} {verdict && `${verdictText(verdict)}.`}
    </Notice>
  );
}

/** `run`: a new number turns the cards over again. */
export function EndDetails({ view, run }: { view: PublicView; run: number }) {
  const { winner, sideWinners, players } = view.ending!;
  const names = view.players.map((p) => p.name);
  const { sorted } = useViewer();
  const { icon, team } = WINNER_ART[winner];
  useCue('end', run);
  return (
    <>
      <div className={`win ${team}`}>
        <Icon name={icon} />
        <Heading>{WINNER_TEXT[winner]}</Heading>
        <p>{WINNER_STORY[winner]}</p>
      </div>
      <LastEvent view={view} names={names} />
      {sideWinners.length > 0 && (
        <Notice kind="warn">{T.end.sideWin(sideWinners.map((id) => names[id]).join(', '))}</Notice>
      )}
      <p className="muted center">{T.end.open}</p>
      <div className="reveal">
        {sorted(players, ({ id }) => id).map(({ id, dealtRole, role, loverId, cause, won }, i) => (
          <div key={`${id}-${run}`} className="flip" style={delay(FLIP_START_S + i * FLIP_GAP_S)}>
            <div className={`face ${ROLES[role].team} ${won ? 'won' : 'lost'}`}>
              <SeatAvatar seat={id} />
              <b>
                {names[id]}
                <YouTag seat={id} />
              </b>
              <span className="is">
                {dealtRole === role ? ROLES[role].name : T.end.changed(ROLES[dealtRole].name, ROLES[role].name)}
                {loverId !== null && ` · ${T.end.lover}`}
              </span>
              {view.players[id]!.alive ? (
                <span className="badge ok">{T.end.alive}</span>
              ) : (
                <span className="badge dead">{cause ? causeText(cause) : T.end.dead}</span>
              )}
            </div>
            <div className="face back" aria-hidden="true">
              <Logo className="" />
            </div>
          </div>
        ))}
      </div>
    </>
  );
}

export function EndScreen({ view, onReplay, onQuit, onRestart }: LeaveGame & { view: PublicView; onReplay(): void }) {
  const [run, setRun] = useState(0);
  return (
    <PublicShell
      view={view}
      onQuit={onQuit}
      onRestart={onRestart}
      title={T.end.title}
      footer={
        <>
          <ReplayButton label={T.end.flip} onReplay={() => setRun(run + 1)} />
          <div className="footrow">
            <LogButton label={T.end.fullLog} {...logProps(view, onQuit)} />
            <button type="button" className="ghost" onClick={onQuit}>
              {T.end.home}
            </button>
          </div>
          <NextButton label={T.end.replay} onNext={onReplay} />
        </>
      }
    >
      <EndDetails view={view} run={run} />
    </PublicShell>
  );
}
