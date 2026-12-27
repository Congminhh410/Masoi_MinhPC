import { useState } from 'react';
import { rankWolfVotes } from '../../engine';
import type { NightTask, PlayerId } from '../../engine';
import type { SeatAction, SeatState } from '../../online/protocol';
import { isWaitingNight } from '../../online/useRoom';
import { Heading, PlayerGrid } from '../components';
import { taskText, useNightPick } from '../nightPick';
import { T } from '../text';
import { Choices, useRequest } from './Frame';
import { HostControls, useCanContinue, useHostAway } from './HostControls';
import { GameFrame, SecretCard, StepBar, Waiting, gameOf, isPaused } from './OnlineGame';
import type { GameProps } from './OnlineGame';
import { CoveredTurn, TurnFooter, useTurnCover } from './TurnCover';

const text = T.online.night;

export function OnlineNight(props: GameProps) {
  const { room, seat } = props;
  const { view } = seat;
  if (gameOf(room).players[seat.seat!]!.alive && view.kind === 'night') return <Turn {...props} task={view.task} />;
  return <Watching {...props} />;
}

function Watching(props: GameProps) {
  const { room, seat } = props;
  const away = useHostAway(props, room.stepStartedAt);
  // Otherwise there is nothing to press.
  const hasControls = room.hostPid === seat.pid || isPaused(room) || (isWaitingNight(room) && away);
  return (
    <GameFrame game={props} label={stepLabel(props)} footer={hasControls && <HostControls {...props} />}>
      <div className="grow center">
        <Heading>{text.deadTitle}</Heading>
        <p>{text.dead}</p>
        <p className="muted">{text.deadHint}</p>
      </div>
    </GameFrame>
  );
}

function stepLabel({ room }: GameProps): string {
  const { night, nightRound } = gameOf(room);
  return text.title(night, text.steps[nightRound!.kind]);
}

function SentText(props: GameProps) {
  const canContinue = useCanContinue(props);
  let sent = canContinue ? text.allSent : text.sent;
  if (isWaitingNight(props.room)) sent = text.sentWaiting;
  return (
    <p className="center" role="status">
      {sent}
    </p>
  );
}

function countVotes(votes: NonNullable<SeatState['packVotes']>): Map<PlayerId, number> {
  const counts = new Map<PlayerId, number>();
  for (const target of votes.flatMap(({ targets }) => targets)) counts.set(target, (counts.get(target) ?? 0) + 1);
  return counts;
}

function Turn(props: GameProps & { task: NightTask }) {
  const { client, room, seat, now, task } = props;
  const game = gameOf(room);
  const round = game.nightRound!;
  const me = seat.seat!;
  const { busy, notice, send } = useRequest(client);
  const act = (action: SeatAction) => send({ op: 'act', code: room.code, step: room.step, action });
  const stored = seat.sent?.type === 'night' ? seat.sent.choice : undefined;
  const [confirmed, setConfirmed] = useState(stored !== undefined);
  // The picks live here, so covering the turn does not lose them.
  const cover = useTurnCover();
  const night = useNightPick({
    task,
    round: round.kind,
    seat: me,
    players: game.players,
    initial: stored,
    onInspect: (target) => void act({ type: 'inspect', target }),
  });

  const name = (id: PlayerId) => game.players[id]!.name;
  const votes = seat.packVotes ?? [];
  const counts = countVotes(votes);

  function lines(): string[] {
    const common = taskText(task, name, night.picked.length);
    if (task.kind === 'idle') return text.idle;
    if (task.kind === 'cupid') return [common[0]!, common[1]!, text.cupidTimeout];
    if (task.kind !== 'wolf') return common;
    if (task.limit === 0) return [common[0]!, common[1]!, text.idle[2]!];
    const mates = votes
      .filter(({ by }) => by !== me)
      .map(({ by, targets }) => text.mateVote(name(by), targets.map(name).join(', ')));
    const { sure, tied } = rankWolfVotes(votes.map(({ targets }) => targets), task.limit);
    const state = [
      sure.length > 0 && text.leading(sure.map((id) => ({ name: name(id), votes: counts.get(id)! }))),
      tied.length > 0 && text.tied(tied.map(name).join(', '), task.limit - sure.length, room.settings.wolfTie),
    ].filter(Boolean);
    return [common[0]!, [common[1]!, ...mates].join(' '), state.join(' ') || text.noVotes];
  }

  const tag = (id: PlayerId) => (counts.has(id) ? text.votes(counts.get(id)!) : night.tag(id));
  const confirm = async () => {
    if (!(await act({ type: 'night', choice: night.choice() }))) return;
    setConfirmed(true);
    cover.hide();
  };

  const [heading, first, second] = lines();
  const { loverId } = seat;
  const paused = isPaused(room);
  return (
    <GameFrame
      game={props}
      label={stepLabel(props)}
      ownFooter={
        <TurnFooter
          cover={cover}
          paused={paused}
          busy={busy}
          confirmed={confirmed}
          stored={stored !== undefined}
          incomplete={night.incomplete}
          status={<SentText {...props} />}
          notice={notice}
          confirmLabel={T.online.game.confirm}
          onConfirm={() => void confirm()}
          onChange={() => setConfirmed(false)}
        />
      }
      footer={<HostControls {...props} split editing={!confirmed} />}
    >
      {isWaitingNight(room) ? <Waiting>{text.noClock}</Waiting> : <StepBar room={room} now={now} seconds={game.timers.night} />}
      <SecretCard room={room} seat={seat} />
      {cover.open ? (
        <>
          <div className="card night open" role="status">
            <b>{heading}</b>
            <p>{first}</p>
            <p>{second}</p>
            {game.night === 1 && round.kind === 'main' && round.loversInDeck && (
              <p className="muted">{loverId === null ? T.night.noLover : T.night.lover(name(loverId))}</p>
            )}
          </div>
          <Choices paused={paused}>
            {(round.kind === 'thief' || round.kind === 'witch') && (
              <div className="grid options">
                {([0, 1] as const).map((index) => (
                  <button
                    key={index}
                    type="button"
                    aria-pressed={night.options[index]}
                    disabled={confirmed || night.isOptionDisabled(index)}
                    onClick={() => night.pickOption(index)}
                  >
                    {night.optionLabel(index)}
                  </button>
                ))}
              </div>
            )}
            {round.kind !== 'thief' && (
              <PlayerGrid
                players={game.players}
                picked={night.picked}
                onPick={night.pick}
                isDisabled={(id) => confirmed || night.isDisabled(id)}
                tag={tag}
              />
            )}
          </Choices>
        </>
      ) : (
        <CoveredTurn kind="night" players={game.players} />
      )}
    </GameFrame>
  );
}
