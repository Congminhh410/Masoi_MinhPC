import { useState } from 'react';
import type { PlayerId, PrivateView } from '../../engine';
import { LogButton } from '../InfoSheets';
import { DawnDetails, EndDetails, LastNight, Roster, VoteTable } from '../PublicScreens';
import { RolesButton } from '../RolesSheet';
import { Heading, Notice, PlayerGrid } from '../components';
import { T, resultText } from '../text';
import { Choices, Frame, useRequest } from './Frame';
import { HostControls } from './HostControls';
import { GameFrame, NextControl, SecretCard, StepBar, StepClock, gameOf, isPaused } from './OnlineGame';
import type { GameProps } from './OnlineGame';
import { HomeButton } from './StatusScreen';
import { CoveredTurn, TurnFooter, useTurnCover } from './TurnCover';

const text = T.online;

export function Dawn(props: GameProps) {
  const { room, seat } = props;
  const game = gameOf(room);
  const { kind, deaths } = game.announcement!;
  return (
    <GameFrame
      game={props}
      label={kind === 'extra' ? T.dawn.extraTitle : T.dawn.title(game.night)}
      footer={<NextControl {...props} label={deaths.length > 0 ? T.dawn.toLastWords : T.continue} />}
    >
      <DawnDetails view={game} />
      <SecretCard room={room} seat={seat} />
    </GameFrame>
  );
}

export function LastWords(props: GameProps) {
  const { room, seat, now } = props;
  const game = gameOf(room);
  const speaker = game.players[game.waitingFor[0]!]!;
  // Only a Fool who lost the Mayor title takes this turn alive.
  const demoted = speaker.alive;
  const label = demoted ? T.lastWords.demotedTitle : text.lastWords.title(game.night);
  if (seat.view.kind === 'lastWords') return <OwnLastWords game={props} label={label} mine={seat.view} demoted={demoted} />;
  return (
    <GameFrame game={props} label={label} footer={<HostControls {...props} waiting={text.lastWords.wait} />}>
      <div className="grow center">
        <Heading>{demoted ? T.lastWords.demotedTitle : text.lastWords.heading}</Heading>
        <div className="big">{speaker.name}</div>
        <p>{demoted ? text.lastWords.naming : text.lastWords.speaking}</p>
        {room.speakersLeft > 1 && <p>{text.lastWords.left(room.speakersLeft)}</p>}
        <p className="muted">{text.lastWords.same}</p>
      </div>
      <StepBar room={room} now={now} seconds={game.timers.night} />
      <SecretCard room={room} seat={seat} />
    </GameFrame>
  );
}

interface OwnLastWordsProps {
  game: GameProps;
  label: string;
  mine: Extract<PrivateView, { kind: 'lastWords' }>;
  demoted: boolean;
}

function OwnLastWords({ game: props, label, mine, demoted }: OwnLastWordsProps) {
  const { client, room, seat, now } = props;
  const game = gameOf(room);
  const paused = isPaused(room);
  const stored = seat.sent?.type === 'lastWords' ? seat.sent : null;
  const [picked, setPicked] = useState<PlayerId | null>(stored?.shot ?? null);
  const [heir, setHeir] = useState<PlayerId | null>(stored?.heir ?? null);
  const [confirmed, setConfirmed] = useState(stored !== null);
  const cover = useTurnCover();
  const { busy, notice, send } = useRequest(client);

  const shot = mine.canShoot ? picked : null;
  const targets = game.players.filter(({ id }) => mine.targets.includes(id));
  const heirMissing = heir === null && mine.heirs.some((id) => id !== shot);
  const [heading, hint] = mine.canShoot ? T.lastWords.hunter : [T.lastWords.idle[0], text.lastWords.idleHint];

  function pick(id: PlayerId) {
    setPicked(picked === id ? null : id);
    if (mine.canShoot && heir === id) setHeir(null);
  }
  const confirm = async () => {
    const action = { type: 'lastWords', shot, heir } as const;
    if (!(await send({ op: 'act', code: room.code, step: room.step, action }))) return;
    setConfirmed(true);
    cover.hide();
  };

  return (
    <GameFrame
      game={props}
      label={label}
      ownFooter={
        <TurnFooter
          cover={cover}
          paused={paused}
          busy={busy}
          confirmed={confirmed}
          stored={stored !== null}
          incomplete={heirMissing}
          status={
            <p className="center" role="status">
              {text.game.sent}
            </p>
          }
          notice={notice}
          confirmLabel={T.done}
          onConfirm={() => void confirm()}
          onChange={() => setConfirmed(false)}
        />
      }
      footer={<HostControls {...props} split />}
    >
      <StepBar room={room} now={now} seconds={game.timers.night} />
      <Heading>{demoted ? T.lastWords.demotedTitle : text.lastWords.own}</Heading>
      {cover.open ? (
        <Choices paused={paused}>
          {mine.namesHeir && (
            <>
              <Notice kind="warn">{T.lastWords.mayor}</Notice>
              <PlayerGrid
                players={targets}
                picked={heir === null ? [] : [heir]}
                onPick={setHeir}
                isDisabled={(id) => confirmed || id === shot || !mine.heirs.includes(id)}
              />
            </>
          )}
          <div className="card info">
            <b>{heading}</b>
            <p>{hint}</p>
          </div>
          <PlayerGrid
            players={targets}
            picked={picked === null ? [] : [picked]}
            onPick={pick}
            isDisabled={() => confirmed}
          />
        </Choices>
      ) : (
        <CoveredTurn kind="lastWords" players={targets} />
      )}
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
      <SecretCard room={room} seat={seat} />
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
  const lover = view.options.find((option) => option.isLover)?.id;
  const cast = (target: PlayerId | null) =>
    void send({ op: 'act', code: room.code, step: room.step, action: { type: 'ballot', target } });
  return (
    <GameFrame
      game={props}
      label={label}
      footer={
        <>
          {sent ? (
            <p className="center" role="status">
              {text.day.sent}
            </p>
          ) : (
            <Choices paused={paused}>
              <button type="button" className="ghost" disabled={busy} onClick={() => cast(null)}>
                {T.poll.blank}
              </button>
              <button type="button" className="primary" disabled={busy || picked === null} onClick={() => cast(picked)}>
                {T.poll.confirm}
              </button>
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
      <SecretCard room={room} seat={seat} />
      {view.weight === 2 && <Notice kind="warn">{T.poll.double}</Notice>}
      <Choices paused={paused}>
        <PlayerGrid
          players={view.options.map(({ id }) => game.players[id]!)}
          picked={picked === null ? [] : [picked]}
          onPick={(id) => setPicked(picked === id ? null : id)}
          isDisabled={(id) => sent || busy || id === lover}
          tag={(id) => (id === lover ? T.poll.lover : '')}
        />
      </Choices>
      {count}
      <p className="muted">{T.poll.timeout}</p>
      {notice}
    </GameFrame>
  );
}

export function Result(props: GameProps) {
  const { room } = props;
  const game = gameOf(room);
  const result = game.result!;
  const names = game.players.map((player) => player.name);
  return (
    <GameFrame
      game={props}
      label={T.poll.resultTitle}
      footer={<NextControl {...props} label={result.outcome.type === 'revote' ? T.poll.again : T.continue} />}
    >
      <Heading>{T.poll.count}</Heading>
      <VoteTable totals={result.totals} names={names} blank={room.blankCount} />
      <Notice kind="warn">
        <b>{resultText(result, names)}</b>
      </Notice>
    </GameFrame>
  );
}

export function End({ client, room, seat, onExit }: GameProps) {
  const { busy, notice, send } = useRequest(client);
  const game = gameOf(room);
  const isHost = room.hostPid === seat.pid;
  const names = game.players.map((player) => player.name);
  return (
    <Frame
      title={T.end.title}
      menu={<RolesButton game={game} />}
      footer={
        <>
          <LogButton label={T.end.fullLog} log={game.log} names={names} over onQuit={onExit} />
          <HomeButton primary={!isHost} onExit={onExit} />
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
      <EndDetails view={game} />
    </Frame>
  );
}
