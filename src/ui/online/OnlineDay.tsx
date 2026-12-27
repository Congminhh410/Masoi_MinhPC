import { useState } from 'react';
import type { ReactNode } from 'react';
import type { PlayerId, PrivateView } from '../../engine';
import { LogButton } from '../InfoSheets';
import { DawnDetails, EndDetails, LastNight, Roster, VoteTable } from '../PublicScreens';
import { Heading, Notice, PlayerGrid, Sheet } from '../components';
import { T, resultText } from '../text';
import { Frame, Live, useRequest } from './Frame';
import { GameMenu, NextControl, SecretCard, StepBar, StepClock, StepTitle, Waiting, gameOf } from './OnlineGame';
import type { GameProps } from './OnlineGame';
import { HomeButton } from './StatusScreen';

const text = T.online;

export function Dawn(props: GameProps) {
  const { room, seat, now } = props;
  const game = gameOf(room);
  const { kind, deaths } = game.announcement!;
  return (
    <Frame
      title={<StepTitle room={room} now={now} label={kind === 'extra' ? T.dawn.extraTitle : T.dawn.title(game.night)} />}
      menu={<GameMenu {...props} />}
      footer={<NextControl {...props} label={deaths.length > 0 ? T.dawn.toLastWords : T.continue} />}
    >
      <DawnDetails view={game} />
      <SecretCard room={room} seat={seat} />
    </Frame>
  );
}

export function LastWords(props: GameProps) {
  const { room, seat, now } = props;
  const game = gameOf(room);
  const speaker = game.players[game.waitingFor[0]!]!;
  // Only a Fool who lost the Mayor title takes this turn alive.
  const demoted = speaker.alive;
  const title = (
    <StepTitle room={room} now={now} label={demoted ? T.lastWords.demotedTitle : text.lastWords.title(game.night)} />
  );
  if (seat.view.kind === 'lastWords') return <OwnLastWords {...props} title={title} mine={seat.view} demoted={demoted} />;
  return (
    <Frame title={title} menu={<GameMenu {...props} />} footer={<SkipControl {...props} speakerId={speaker.id} />}>
      <div className="grow center">
        <Heading>{demoted ? T.lastWords.demotedTitle : text.lastWords.heading}</Heading>
        <div className="big">{speaker.name}</div>
        <p>{demoted ? text.lastWords.naming : text.lastWords.speaking}</p>
        {room.speakersLeft > 1 && <p>{text.lastWords.left(room.speakersLeft)}</p>}
        <p className="muted">{text.lastWords.same}</p>
      </div>
      <StepBar room={room} now={now} seconds={game.timers.night} />
      <SecretCard room={room} seat={seat} />
    </Frame>
  );
}

function SkipControl({ client, room, seat, presence, speakerId }: GameProps & { speakerId: PlayerId }) {
  const [asking, setAsking] = useState(false);
  const { busy, notice, send } = useRequest(client);
  const away = presence !== null && presence[room.players[speakerId]!.pid] !== true;
  if (!away || room.hostPid !== seat.pid) return <Waiting>{text.lastWords.wait}</Waiting>;
  return (
    <>
      {notice}
      <Waiting>{text.lastWords.away}</Waiting>
      <button type="button" className="ghost" disabled={busy} onClick={() => setAsking(true)}>
        {text.lastWords.skip}
      </button>
      {asking && (
        <Sheet label={text.lastWords.skipTitle} onClose={() => setAsking(false)}>
          <h2>{text.lastWords.skipTitle}</h2>
          <p>{text.lastWords.skipBody}</p>
          <button
            type="button"
            onClick={() => {
              setAsking(false);
              void send({ op: 'skip', code: room.code, step: room.step });
            }}
          >
            {text.lastWords.skipConfirm}
          </button>
        </Sheet>
      )}
    </>
  );
}

interface OwnLastWordsProps extends GameProps {
  title: ReactNode;
  mine: Extract<PrivateView, { kind: 'lastWords' }>;
  demoted: boolean;
}

function OwnLastWords(props: OwnLastWordsProps) {
  const { client, room, seat, now, title, mine, demoted } = props;
  const game = gameOf(room);
  const stored = seat.sent?.type === 'lastWords' ? seat.sent : null;
  const [picked, setPicked] = useState<PlayerId | null>(stored?.shot ?? null);
  const [heir, setHeir] = useState<PlayerId | null>(stored?.heir ?? null);
  const [confirmed, setConfirmed] = useState(stored !== null);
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
    if (await send({ op: 'act', code: room.code, step: room.step, action })) setConfirmed(true);
  };

  return (
    <Frame
      title={title}
      menu={<GameMenu {...props} />}
      footer={
        confirmed ? (
          <>
            <p className="center" role="status">
              {text.game.sent}
            </p>
            <button type="button" className="ghost" onClick={() => setConfirmed(false)}>
              {text.game.change}
            </button>
          </>
        ) : (
          <>
            {stored && !busy && <Waiting>{text.game.stillCounts}</Waiting>}
            <button type="button" className="primary" disabled={heirMissing || busy} onClick={confirm}>
              {T.done}
            </button>
          </>
        )
      }
    >
      <StepBar room={room} now={now} seconds={game.timers.night} />
      <Heading>{demoted ? T.lastWords.demotedTitle : text.lastWords.own}</Heading>
      <Live>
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
      </Live>
      {notice}
    </Frame>
  );
}

export function Discussion(props: GameProps) {
  const { client, room, seat, now } = props;
  const game = gameOf(room);
  const { busy, notice, send } = useRequest(client);
  const { code, step } = room;
  const paused = room.pausedLeft !== null;
  return (
    <Frame
      title={<StepTitle room={room} now={now} label={T.day.discussionTitle(game.night)} />}
      menu={<GameMenu {...props} />}
      footer={
        room.hostPid === seat.pid ? (
          <>
            {notice}
            <div className="footrow">
              <button type="button" disabled={busy} onClick={() => void send({ op: 'pause', code, step, paused: !paused })}>
                {paused ? T.day.resume : T.day.pause}
              </button>
              <button type="button" disabled={busy} onClick={() => void send({ op: 'extend', code, step })}>
                {T.day.addTime}
              </button>
            </div>
            <button type="button" className="primary" disabled={busy} onClick={() => void send({ op: 'next', code, step })}>
              {T.day.toVote}
            </button>
          </>
        ) : (
          <Waiting>{text.day.waitVote}</Waiting>
        )
      }
    >
      <div className="clockwrap center">
        <Heading>{T.day.discussion}</Heading>
        <div className="big">
          <StepClock room={room} now={now} />
        </div>
        {paused && <span className="badge warn">{T.day.paused}</span>}
      </div>
      <StepBar room={room} now={now} seconds={game.timers.discussion} />
      <SecretCard room={room} seat={seat} />
      <LastNight view={game} />
      <Roster view={game} />
    </Frame>
  );
}

export function Poll(props: GameProps) {
  const { client, room, seat, now } = props;
  const game = gameOf(room);
  const { kind, round, voterCount } = game.poll!;
  const [picked, setPicked] = useState<PlayerId | null>(seat.sent?.type === 'ballot' ? seat.sent.target : null);
  const { busy, notice, send } = useRequest(client);

  const { view } = seat;
  const title = <StepTitle room={room} now={now} label={T.poll.title(game.night, T.poll[kind])} />;
  const count = (
    <p className="center" role="status">
      {text.day.voted(room.votedCount, voterCount)}
    </p>
  );
  const bar = <StepBar room={room} now={now} seconds={game.timers.vote} />;
  if (view.kind !== 'ballot') {
    return (
      <Frame title={title} menu={<GameMenu {...props} />} footer={<Waiting>{text.day.waitResult}</Waiting>}>
        <div className="grow center">
          <Heading>{text.day.voting}</Heading>
          <p>{game.players[seat.seat!]!.alive ? text.day.lostVote : text.day.deadNoVote}</p>
          {count}
        </div>
        {bar}
      </Frame>
    );
  }

  const sent = seat.sent !== null;
  const lover = view.options.find((option) => option.isLover)?.id;
  const cast = (target: PlayerId | null) =>
    void send({ op: 'act', code: room.code, step: room.step, action: { type: 'ballot', target } });
  return (
    <Frame
      title={title}
      menu={<GameMenu {...props} />}
      footer={
        sent ? (
          <p className="center" role="status">
            {text.day.sent}
          </p>
        ) : (
          <>
            <button type="button" className="ghost" disabled={busy} onClick={() => cast(null)}>
              {T.poll.blank}
            </button>
            <button type="button" className="primary" disabled={busy || picked === null} onClick={() => cast(picked)}>
              {T.poll.confirm}
            </button>
          </>
        )
      }
    >
      {bar}
      <Heading>{kind === 'election' ? text.day.elect : text.day.lynch}</Heading>
      <p className="muted">
        {kind === 'election' ? T.poll.electionHint : T.poll.lynchHint} {round === 2 && T.poll.second}
      </p>
      <SecretCard room={room} seat={seat} />
      {view.weight === 2 && <Notice kind="warn">{T.poll.double}</Notice>}
      <Live>
        <PlayerGrid
          players={view.options.map(({ id }) => game.players[id]!)}
          picked={picked === null ? [] : [picked]}
          onPick={(id) => setPicked(picked === id ? null : id)}
          isDisabled={(id) => sent || busy || id === lover}
          tag={(id) => (id === lover ? T.poll.lover : '')}
        />
      </Live>
      {count}
      <p className="muted">{T.poll.timeout}</p>
      {notice}
    </Frame>
  );
}

export function Result(props: GameProps) {
  const { room, now } = props;
  const game = gameOf(room);
  const result = game.result!;
  const names = game.players.map((player) => player.name);
  return (
    <Frame
      title={<StepTitle room={room} now={now} label={T.poll.resultTitle} />}
      menu={<GameMenu {...props} />}
      footer={<NextControl {...props} label={result.outcome.type === 'revote' ? T.poll.again : T.continue} />}
    >
      <Heading>{T.poll.count}</Heading>
      <VoteTable totals={result.totals} names={names} blank={room.blankCount} />
      <Notice kind="warn">
        <b>{resultText(result, names)}</b>
      </Notice>
    </Frame>
  );
}

export function End({ room, onExit }: GameProps) {
  const game = gameOf(room);
  const names = game.players.map((player) => player.name);
  return (
    <Frame
      title={T.end.title}
      footer={
        <>
          <LogButton label={T.end.fullLog} log={game.log} names={names} over onQuit={onExit} />
          <HomeButton primary onExit={onExit} />
        </>
      }
    >
      <EndDetails view={game} />
    </Frame>
  );
}
