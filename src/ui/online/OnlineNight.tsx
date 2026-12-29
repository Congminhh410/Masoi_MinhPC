import { useEffect, useRef, useState } from 'react';
import type { NightChoice, NightTask, PlayerId } from '../../engine';
import type { RoomClient } from '../../online/client';
import type { RoomView, SeatAction } from '../../online/protocol';
import { isWaitingNight } from '../../online/useRoom';
import { Heading, PlayerGrid, ScrollList } from '../components';
import { T, errorText, privateErrorText } from '../text';
import { Choices, useRequest } from './Frame';
import { HostControls, useCanContinue, useHostAway } from './HostControls';
import { NightCard, PACK_ICONS } from './NightCard';
import { GameFrame, StepBar, Waiting, gameOf, isPaused, isPractice } from './OnlineGame';
import type { GameProps } from './OnlineGame';
import { TurnFooter } from './TurnCover';
import { Icon } from '../icons';
import { NO_TAPS, drawChoice, packState, readPack, readTurn, refusedPick, tapCard, tapMoon, tapName, tapNone, tapStar } from './nightTurn';
import type { PackState, Taps, TurnReading } from './nightTurn';

const text = T.online.night;
const TOAST_MS = 3500;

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
    <p role="status">
      {sent}
    </p>
  );
}

/** A short message that goes away by itself. */
function useToast() {
  const [toast, setToast] = useState<{ message: string } | null>(null);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), TOAST_MS);
    return () => clearTimeout(timer);
  }, [toast]);
  return {
    toast: (
      <div className="toast" role="status">
        {toast?.message}
      </div>
    ),
    show: (message: string | null) => setToast(message === null ? null : { message }),
  };
}

type Pick = PlayerId[] | null;

/** Tells the pack what this wolf points at: one request at a time, the newest pick wins, nothing shows on the screen. */
function usePackPick(client: RoomClient, { code, step }: RoomView) {
  const wanted = useRef<Pick | undefined>(undefined);
  const known = useRef<Pick | undefined>(undefined);
  const running = useRef<Promise<void> | null>(null);

  async function sendNewest() {
    while (wanted.current !== known.current) {
      const targets = wanted.current!;
      const reply = await client.send({ op: 'act', code, step, action: { type: 'wolfPick', targets } });
      // `settle` tries again.
      if (!reply.ok) return;
      known.current = targets;
    }
  }
  /** Ends when the server has the newest pick, or refuses it. */
  function settle(): Promise<void> {
    running.current ??= sendNewest().finally(() => (running.current = null));
    return running.current;
  }
  return {
    settle,
    tell(targets: Pick) {
      wanted.current = targets;
      void settle();
    },
  };
}

/** Only a practice game tells the state of the pack openly. Null: online, no wolf, or nobody to agree with. */
function practicePack({ room, seat }: GameProps, task: NightTask, { choice }: TurnReading): PackState | null {
  if (!isPractice(room) || task.kind !== 'wolf' || task.limit === 0) return null;
  const mates = task.pack.filter((id) => gameOf(room).players[id]!.alive);
  if (mates.length === 0) return null;
  const mine = choice?.kind === 'wolf' ? choice.targets : null;
  return packState(readPack(seat.packVotes ?? [], mates, seat.seat!, mine, task.limit), mine);
}

function Turn(props: GameProps & { task: NightTask }) {
  const { client, room, seat, now, check, task } = props;
  const game = gameOf(room);
  const { kind } = game.nightRound!;
  const both = game.rules.witchBothPotions;
  const cub = game.roles.includes('wolfCub');
  const { toast, show } = useToast();
  const { busy, notice, send } = useRequest(client, privateErrorText, (error) => {
    if (error === 'packDisagrees') show(privateErrorText(error));
    if (error === 'samePlayer') show(errorText(error));
    return error === 'packDisagrees' || error === 'samePlayer';
  });
  const pack = usePackPick(client, room);
  const act = (action: SeatAction) => send({ op: 'act', code: room.code, step: room.step, action });
  const stored = seat.sent?.type === 'night' ? seat.sent.choice : undefined;
  const isStored = stored !== undefined;
  const [confirmed, setConfirmed] = useState(isStored);
  // A changed pick of a mate takes back the confirmations of the whole pack.
  const revoked = useRef(0);
  useEffect(() => {
    if (isStored) return;
    revoked.current += 1;
    setConfirmed(false);
  }, [isStored]);
  // Null after a reload: lighting the stored names would tell a neighbour which taps count.
  const [touched, setTouched] = useState<Taps | null>(null);
  const [inspected, setInspected] = useState(false);
  const taps = touched ?? NO_TAPS;
  const own = seat.packVotes?.find(({ by }) => by === seat.seat);
  const picked: NightChoice | undefined = own && { kind: 'wolf', targets: own.targets };
  const reading = readTurn(task, touched, stored ?? picked);

  const change = (next: Taps) => {
    setTouched(next);
    if (task.kind !== 'wolf' || task.limit === 0) return;
    const { choice } = readTurn(task, next);
    pack.tell(choice?.kind === 'wolf' ? choice.targets : null);
  };
  const isConfirming = useRef(false);
  const confirm = async () => {
    if (isConfirming.current) return;
    isConfirming.current = true;
    await sendTurn();
    isConfirming.current = false;
  };
  const sendTurn = async () => {
    show(null);
    const reason = refusedPick(task, taps);
    if (reason) {
      show(text.refused[reason]);
      setTouched({ ...taps, picks: [] });
      return;
    }
    if (task.kind === 'wolf') {
      const hasMates = task.pack.some((id) => game.players[id]!.alive);
      if (reading.choice === null && (hasMates || taps.picks.length > 0)) {
        show(privateErrorText('packDisagrees'));
        return;
      }
      await pack.settle();
    }
    if (reading.inspect !== null && !inspected) {
      if (!(await act({ type: 'inspect', target: reading.inspect }))) return;
      setInspected(true);
    }
    const before = revoked.current;
    const ok = await act({ type: 'night', choice: reading.choice ?? drawChoice(task, Math.random) });
    // A mate may have changed the pick while the reply was still on its way.
    if (ok && revoked.current === before) setConfirmed(true);
  };

  const paused = isPaused(room);
  const packIs = practicePack(props, task, reading);
  // Below the card nothing may depend on the role or the task: a neighbour can see it. Nobody can in a practice game.
  return (
    <GameFrame
      game={props}
      label={stepLabel(props)}
      ownFooter={
        <TurnFooter
          paused={paused}
          busy={busy}
          confirmed={confirmed}
          stored={isStored}
          locked={packIs !== null && packIs !== 'ok'}
          status={<SentText {...props} />}
          notice={
            <>
              {toast}
              {notice}
              {packIs && (
                <div className={`packbar ${packIs === 'empty' ? 'wait' : packIs}`} role="status">
                  <Icon name={PACK_ICONS[packIs]} />
                  {T.practice.packBar[packIs]}
                </div>
              )}
            </>
          }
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
        {kind === 'witch' && (
          <div className="nightpick footrow">
            <button type="button" aria-pressed={taps.moon > 0} disabled={confirmed} onClick={() => change(tapMoon(taps, both, cub))}>
              {text.moon} <Icon name="moon" />
              {taps.moon > 0 && <span className="dots"> {'•'.repeat(taps.moon)}</span>}
            </button>
            <button type="button" aria-pressed={taps.star} disabled={confirmed} onClick={() => change(tapStar(taps, both))}>
              {text.star} <Icon name="star" />
            </button>
          </div>
        )}
        {kind === 'thief' ? (
          <div className="nightpick footrow">
            {([0, 1] as const).map((card) => (
              <button
                key={card}
                type="button"
                aria-pressed={taps.card === card}
                disabled={confirmed}
                onClick={() => change(tapCard(taps, card))}
              >
                {text.spare(card)}
              </button>
            ))}
          </div>
        ) : (
          <ScrollList className="nightpick">
            <PlayerGrid
              players={game.players}
              picked={taps.picks}
              onPick={(id) => change(tapName(taps, id, kind === 'witch' ? 1 : 2))}
              isDisabled={(id) => confirmed || !game.players[id]!.alive}
              tag={(id) => (game.players[id]!.alive ? '' : T.online.game.out)}
            >
              <button
                type="button"
                className="last"
                aria-pressed={taps.none}
                disabled={confirmed}
                onClick={() => change(tapNone(taps))}
              >
                {text.none}
              </button>
            </PlayerGrid>
          </ScrollList>
        )}
      </Choices>
    </GameFrame>
  );
}
