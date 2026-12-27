import { useState } from 'react';
import type { NightTask } from '../../engine';
import type { SeatAction } from '../../online/protocol';
import { isWaitingNight } from '../../online/useRoom';
import { Heading, PlayerGrid } from '../components';
import { T, privateErrorText } from '../text';
import { Choices, useRequest } from './Frame';
import { HostControls, useCanContinue, useHostAway } from './HostControls';
import { NightCard } from './NightCard';
import { GameFrame, StepBar, Waiting, gameOf, isPaused } from './OnlineGame';
import type { GameProps } from './OnlineGame';
import { TurnFooter } from './TurnCover';
import { Icon } from './icons';
import { NO_TAPS, drawChoice, readTurn, tapCard, tapMoon, tapName, tapStar } from './nightTurn';
import type { Taps } from './nightTurn';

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

function Turn(props: GameProps & { task: NightTask }) {
  const { client, room, seat, now, check, task } = props;
  const game = gameOf(room);
  const { kind } = game.nightRound!;
  const both = game.rules.witchBothPotions;
  const { busy, notice, send } = useRequest(client, privateErrorText);
  const act = (action: SeatAction) => send({ op: 'act', code: room.code, step: room.step, action });
  const stored = seat.sent?.type === 'night' ? seat.sent.choice : undefined;
  const [confirmed, setConfirmed] = useState(stored !== undefined);
  // Null after a reload: lighting the stored names would tell a neighbour which taps count.
  const [touched, setTouched] = useState<Taps | null>(null);
  const [inspected, setInspected] = useState(false);
  const taps = touched ?? NO_TAPS;
  const reading = readTurn(task, touched, stored);

  const confirm = async () => {
    if (reading.inspect !== null && !inspected) {
      if (!(await act({ type: 'inspect', target: reading.inspect }))) return;
      setInspected(true);
    }
    if (await act({ type: 'night', choice: reading.choice ?? drawChoice(task, Math.random) })) setConfirmed(true);
  };

  const paused = isPaused(room);
  // Below the card nothing may depend on the role or the task: a neighbour can see it.
  return (
    <GameFrame
      game={props}
      label={stepLabel(props)}
      ownFooter={
        <TurnFooter
          paused={paused}
          busy={busy}
          confirmed={confirmed}
          stored={stored !== undefined}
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
      <NightCard
        room={room}
        seat={seat}
        check={check}
        task={task}
        taps={taps}
        reading={reading}
        confirmed={confirmed}
        stored={stored}
      />
      <Choices paused={paused}>
        <div className="nightpick">
          {kind === 'witch' && (
            <div className="footrow">
              <button type="button" aria-pressed={taps.moon > 0} disabled={confirmed} onClick={() => setTouched(tapMoon(taps, both))}>
                {text.moon} <Icon name="moon" />
                {taps.moon > 0 && <span className="dots"> {'•'.repeat(taps.moon)}</span>}
              </button>
              <button type="button" aria-pressed={taps.star} disabled={confirmed} onClick={() => setTouched(tapStar(taps, both))}>
                {text.star} <Icon name="star" />
              </button>
            </div>
          )}
          {kind === 'thief' ? (
            <div className="footrow">
              {([0, 1] as const).map((card) => (
                <button
                  key={card}
                  type="button"
                  aria-pressed={taps.card === card}
                  disabled={confirmed}
                  onClick={() => setTouched(tapCard(taps, card))}
                >
                  {text.spare(card)}
                </button>
              ))}
            </div>
          ) : (
            <PlayerGrid
              players={game.players}
              picked={taps.picks}
              onPick={(id) => setTouched(tapName(taps, id, kind === 'witch' ? 1 : 2))}
              isDisabled={(id) => confirmed || !game.players[id]!.alive}
              tag={(id) => (game.players[id]!.alive ? '' : T.online.game.out)}
            />
          )}
        </div>
      </Choices>
    </GameFrame>
  );
}
