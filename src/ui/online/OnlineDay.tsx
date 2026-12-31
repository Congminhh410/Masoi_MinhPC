import { useState } from 'react';
import { hasFateNext } from '../../engine';
import type { JudgeVote, PlayerId, PollResult } from '../../engine';
import { SeatAvatar } from '../Avatar';
import { LogButton } from '../InfoSheets';
import {
  DawnDetails,
  EndDetails,
  FateDetails,
  GallowsArt,
  LastNight,
  MayorLost,
  ReplayButton,
  Roster,
  VoteTable,
  afterDawn,
  afterFate,
  useResultCue,
} from '../PublicScreens';
import { RolesButton } from '../RolesSheet';
import { useViewer } from '../Viewer';
import { Heading, Notice, Person, PlayerGrid, Portrait, ScrollList } from '../components';
import { Icon } from '../icons';
import type { IconName } from '../icons';
import { T, resultText, verdictText } from '../text';
import { Choices, Frame, useRequest } from './Frame';
import { HostControls } from './HostControls';
import { GameFrame, NextControl, StepBar, StepClock, gameOf, isPaused } from './OnlineGame';
import type { GameProps } from './OnlineGame';
import { HomeButton } from './StatusScreen';

const text = T.online;

export function Dawn(props: GameProps) {
  const game = gameOf(props.room);
  const [run, setRun] = useState(0);
  return (
    <GameFrame
      game={props}
      label={T.dawn.title(game.night)}
      hasCard
      ownFooter={
        game.announcement!.deaths.length > 0 && <ReplayButton label={T.dawn.replay} onReplay={() => setRun(run + 1)} />
      }
      footer={<NextControl {...props} label={afterDawn(game)} />}
    >
      <DawnDetails view={game} run={run} />
    </GameFrame>
  );
}

/** One of the dead speaks. A public screen, the same for everybody but the speaker. */
export function LastWords(props: GameProps) {
  const { room, seat, now } = props;
  const game = gameOf(room);
  const speaker = game.waitingFor[0]!;
  const mine = seat.seat === speaker;
  return (
    <GameFrame game={props} label={T.lastWords.title(game.night)} hasCard footer={<HostControls {...props} waiting={T.lastWords.wait} />}>
      <StepBar room={room} now={now} seconds={game.timers.night} />
      <div className="grow center">
        <Portrait seat={speaker} />
        <Heading>{mine ? T.lastWords.own : T.lastWords.heading(game.players[speaker]!.name)}</Heading>
        <p>{mine ? T.lastWords.speak : T.lastWords.listen}</p>
        {room.speakersLeft > 1 && <p className="muted">{T.lastWords.left(room.speakersLeft)}</p>}
      </div>
    </GameFrame>
  );
}

/** Only the former Mayor has the list of names. */
export function Successor(props: GameProps) {
  const { client, room, seat, now } = props;
  const game = gameOf(room);
  const { view } = seat;
  const [picked, setPicked] = useState<PlayerId | null>(null);
  const { busy, notice, send } = useRequest(client);
  const label = T.successor.title(game.night);
  const bar = <StepBar room={room} now={now} seconds={game.timers.night} />;
  if (view.kind !== 'successor') {
    return (
      <GameFrame game={props} label={label} hasCard footer={<HostControls {...props} />}>
        {bar}
        <div className="grow center">
          <Heading>{T.successor.wait}</Heading>
          <p className="muted">{T.successor.random}</p>
        </div>
      </GameFrame>
    );
  }

  const paused = isPaused(room);
  const confirm = () => void send({ op: 'act', code: room.code, step: room.step, action: { type: 'heir', target: picked } });
  return (
    <GameFrame
      game={props}
      label={label}
      footer={
        <>
          {notice}
          <Choices paused={paused}>
            <button type="button" className="primary" disabled={busy || picked === null} onClick={confirm}>
              {picked === null ? T.successor.pickOne : T.successor.give(game.players[picked]!.name)}
            </button>
          </Choices>
          <HostControls {...props} split />
        </>
      }
    >
      {bar}
      <Heading>{T.successor.choose}</Heading>
      <p className="muted">{T.successor.hint}</p>
      <Choices paused={paused}>
        <ScrollList>
          <PlayerGrid
            players={view.heirs.map((id) => game.players[id]!)}
            picked={picked === null ? [] : [picked]}
            onPick={(id) => setPicked(picked === id ? null : id)}
          />
        </ScrollList>
      </Choices>
    </GameFrame>
  );
}

export function Discussion(props: GameProps) {
  const { client, room, seat, now } = props;
  const game = gameOf(room);
  const { busy, notice, send } = useRequest(client);
  const { code, step } = room;
  return (
    <GameFrame
      game={props}
      label={T.day.discussionTitle(game.night)}
      hasCard
      footer={
        <>
          <HostControls {...props} waiting={text.day.waitVote} />
          {room.hostPid === seat.pid && !isPaused(room) && (
            <>
              {notice}
              <button type="button" disabled={busy} onClick={() => void send({ op: 'extend', code, step })}>
                {T.day.addTime}
              </button>
              <button type="button" className="primary" disabled={busy} onClick={() => void send({ op: 'next', code, step })}>
                {T.day.toVote}
              </button>
            </>
          )}
        </>
      }
    >
      <div className="clockwrap center">
        <Heading>{T.day.discussion}</Heading>
        <div className="big">
          <StepClock room={room} now={now} />
        </div>
      </div>
      <StepBar room={room} now={now} seconds={game.timers.discussion} />
      <LastNight view={game} />
      <Roster view={game} />
    </GameFrame>
  );
}

export function Poll(props: GameProps) {
  const { client, room, seat, now } = props;
  const game = gameOf(room);
  const { kind, round, voterCount } = game.poll!;
  const [picked, setPicked] = useState<PlayerId | null>(seat.sent?.type === 'ballot' ? seat.sent.target : null);
  const { busy, notice, send } = useRequest(client);

  const { view } = seat;
  const label = T.poll.title(game.night, T.poll[kind]);
  const paused = isPaused(room);
  const count = (
    <p className="center" role="status">
      {text.day.voted(room.votedCount, voterCount)}
    </p>
  );
  const bar = <StepBar room={room} now={now} seconds={game.timers.vote} />;
  if (view.kind !== 'ballot') {
    return (
      <GameFrame game={props} label={label} footer={<HostControls {...props} waiting={text.day.waitResult} />}>
        <div className="grow center">
          <Heading>{text.day.voting}</Heading>
          <p>{game.players[seat.seat!]!.alive ? text.day.lostVote : text.day.deadNoVote}</p>
          {count}
        </div>
        {bar}
      </GameFrame>
    );
  }

  const sent = seat.sent !== null;
  const cast = (target: PlayerId | null) =>
    void send({ op: 'act', code: room.code, step: room.step, action: { type: 'ballot', target } });
  return (
    <GameFrame
      game={props}
      label={label}
      hasCard
      footer={
        <>
          {sent ? (
            <p className="center" role="status">
              {text.day.sent}
            </p>
          ) : (
            <Choices paused={paused}>
              <div className="footrow">
                <button type="button" className="ghost" disabled={busy} onClick={() => cast(null)}>
                  {T.poll.blank}
                </button>
                <button type="button" className="primary" disabled={busy || picked === null} onClick={() => cast(picked)}>
                  {T.poll.confirm}
                </button>
              </div>
            </Choices>
          )}
          <HostControls {...props} split />
        </>
      }
    >
      {bar}
      <Heading>{kind === 'election' ? text.day.elect : text.day.lynch}</Heading>
      <p className="muted">
        {kind === 'election' ? T.poll.electionHint : T.poll.lynchHint} {round === 2 && T.poll.second}
      </p>
      {view.weight === 2 && <Notice kind="warn">{T.poll.double}</Notice>}
      <Choices paused={paused}>
        <PlayerGrid
          players={view.options.map(({ id }) => game.players[id]!)}
          picked={picked === null ? [] : [picked]}
          onPick={(id) => setPicked(picked === id ? null : id)}
          isDisabled={() => sent || busy}
        />
      </Choices>
      {count}
      <p className="muted">{T.poll.timeout}</p>
      {notice}
    </GameFrame>
  );
}

/** The accused speaks. A public screen, the same for everybody but the accused. */
export function Gallows(props: GameProps) {
  const { room, seat, now } = props;
  const game = gameOf(room);
  const { id, totals } = game.trial!;
  const { name } = game.players[id]!;
  const mine = seat.seat === id;
  const rows = totals.map((entry) => `${game.players[entry.id]!.name} ${entry.votes}`);
  if (room.blankCount > 0) rows.push(T.trial.blank(room.blankCount));
  return (
    <GameFrame
      game={props}
      label={T.trial.speechTitle(game.night)}
      hasCard
      footer={<HostControls {...props} waiting={T.trial.wait} />}
    >
      <StepBar room={room} now={now} seconds={game.timers.night} />
      <div className="grow center">
        <GallowsArt seat={id} />
        <Heading>{mine ? T.trial.accusedMe : T.trial.accused(name)}</Heading>
        <p>{mine ? T.trial.speak : T.trial.listen}</p>
        <p className="muted">{T.trial.totals(rows)}</p>
      </div>
    </GameFrame>
  );
}

/** Everybody with a vote decides on the life of the accused. Only the number of votes is public until the close. */
export function Verdict(props: GameProps) {
  const { client, room, seat, now } = props;
  const game = gameOf(room);
  const { id, voterCount } = game.trial!;
  const { name } = game.players[id]!;
  const sent = seat.sent?.type === 'judge' ? seat.sent.vote : null;
  const [picked, setPicked] = useState<JudgeVote | null>(sent);
  const { busy, notice, send } = useRequest(client);

  const { view } = seat;
  const label = T.trial.title(game.night);
  const paused = isPaused(room);
  const count = (
    <p className="center" role="status">
      {text.day.voted(room.votedCount, voterCount)}
    </p>
  );
  const bar = <StepBar room={room} now={now} seconds={game.timers.vote} />;
  if (view.kind !== 'verdict') {
    return (
      <GameFrame game={props} label={label} footer={<HostControls {...props} waiting={text.day.waitResult} />}>
        <div className="grow center">
          <Portrait seat={id} />
          <Heading>{T.trial.heading(name)}</Heading>
          <p>{game.players[seat.seat!]!.alive ? text.day.lostVote : text.day.deadNoVote}</p>
          {count}
        </div>
        {bar}
      </GameFrame>
    );
  }

  const choice = (vote: JudgeVote, icon: IconName, caption: string, hint: string) => (
    <button
      type="button"
      className={vote}
      aria-pressed={picked === vote}
      disabled={sent !== null || busy}
      onClick={() => setPicked(picked === vote ? null : vote)}
    >
      <Icon name={icon} />
      <span>
        {caption}
        <small>{hint}</small>
      </span>
    </button>
  );
  const confirm = () => {
    if (picked === null) return;
    void send({ op: 'act', code: room.code, step: room.step, action: { type: 'judge', vote: picked } });
  };
  return (
    <GameFrame
      game={props}
      label={label}
      hasCard
      footer={
        <>
          {sent !== null ? (
            <p className="center" role="status">
              {text.day.sent}
            </p>
          ) : (
            <Choices paused={paused}>
              <button type="button" className="primary" disabled={busy || picked === null} onClick={confirm}>
                {T.poll.confirm}
              </button>
            </Choices>
          )}
          <HostControls {...props} split />
        </>
      }
    >
      {bar}
      <div className="row">
        <SeatAvatar seat={id} />
        <Heading>{T.trial.heading(name)}</Heading>
      </div>
      <p className="muted">
        {T.trial.rule} {game.mayorDouble && T.trial.mayor} {T.trial.secret}
      </p>
      {view.weight === 2 && <Notice kind="warn">{T.poll.double}</Notice>}
      <Choices paused={paused}>
        <div className="verdict" role="group" aria-label={T.trial.own}>
          {choice('live', 'heart', T.trial.live, T.trial.liveHint(name))}
          {choice('die', 'skull', T.trial.die, T.trial.dieHint(name))}
          {choice('skip', 'skip', T.trial.skip, T.trial.skipHint)}
        </div>
      </Choices>
      {count}
      <p className="muted">{T.trial.timeout}</p>
      {notice}
    </GameFrame>
  );
}

/** Who voted what on life or death. */
function VerdictGroups({ verdict, names }: { verdict: NonNullable<PollResult['verdict']>; names: string[] }) {
  const { sorted } = useViewer();
  return (
    <>
      <p className="muted center">{verdictText(verdict)}</p>
      {(['live', 'die', 'skip'] as const).map((group) => (
        <section key={group} className={`card group ${group}`} aria-label={T.trial.groups[group]}>
          <h3>
            <span>{T.trial.groups[group]}</span>
            <span>{T.trial.people(verdict[group].length)}</span>
          </h3>
          {verdict[group].length === 0 && <p className="muted">{T.trial.nobody}</p>}
          <div className="people">
            {sorted(verdict[group], (id) => id).map((id) => (
              <Person key={id} seat={id} name={names[id]!} you />
            ))}
          </div>
        </section>
      ))}
    </>
  );
}

export function Result(props: GameProps) {
  const { room } = props;
  const game = gameOf(room);
  const result = game.result!;
  const names = game.players.map((player) => player.name);
  const isSuccession = result.kind === 'succession';
  const { outcome } = result;
  useResultCue(result);
  if (result.stage === 'fate') {
    return (
      <GameFrame game={props} label={T.fate.title(game.night)} footer={<NextControl {...props} label={afterFate(game)} />}>
        <FateDetails view={game} />
      </GameFrame>
    );
  }
  // The next screen tells it.
  const isOpen = hasFateNext(result);
  return (
    <GameFrame
      game={props}
      label={T.poll.resultTitle}
      footer={<NextControl {...props} label={outcome.type === 'revote' ? T.poll.again : T.continue} />}
    >
      <Heading>{isSuccession ? T.successor.announced : T.poll.count}</Heading>
      {!result.verdict && !isSuccession && <VoteTable totals={result.totals} names={names} blank={room.blankCount} />}
      {(outcome.type === 'mayor' || outcome.type === 'heir') && <Portrait seat={outcome.id} />}
      {!isOpen && (
        <Notice kind="warn">
          <b>{resultText(result, names)}</b>
        </Notice>
      )}
      <MayorLost view={game} lost={!isOpen && result.mayorLost} />
      {result.verdict && <VerdictGroups verdict={result.verdict} names={names} />}
    </GameFrame>
  );
}

export function End({ client, room, seat, onExit }: GameProps) {
  const { busy, notice, send } = useRequest(client);
  const [run, setRun] = useState(0);
  const game = gameOf(room);
  const isHost = room.hostPid === seat.pid;
  const names = game.players.map((player) => player.name);
  return (
    <Frame
      code={room.code}
      title={T.end.title}
      menu={<RolesButton game={game} ownPhone />}
      footer={
        <>
          <ReplayButton label={T.end.flip} onReplay={() => setRun(run + 1)} />
          <div className="footrow">
            <LogButton label={T.end.fullLog} log={game.log} names={names} over onQuit={onExit} />
            <HomeButton primary={!isHost} onExit={onExit} />
          </div>
          {isHost && (
            <>
              {notice}
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={() => void send({ op: 'restart', code: room.code, step: room.step })}
              >
                {T.online.game.restartConfirm}
              </button>
            </>
          )}
        </>
      }
    >
      <EndDetails view={game} run={run} />
    </Frame>
  );
}
