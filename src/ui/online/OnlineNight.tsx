import { useEffect, useRef, useState } from 'react';
import type { NightChoice, NightTask, PlayerId } from '../../engine';
import type { RoomClient } from '../../online/client';
import type { RoomView, SeatAction } from '../../online/protocol';
import { isWaitingNight } from '../../online/useRoom';
import { Nightfall } from '../Nightfall';
import { Heading, PlayerGrid, ScrollList } from '../components';
import { T, privateErrorText } from '../text';
import { Choices, useRequest } from './Frame';
import { HostControls, useCanContinue, useHostAway } from './HostControls';
import { NightCard, PACK_ICONS } from './NightCard';
import { GameFrame, StepBar, Waiting, gameOf, isPaused, isPractice } from './OnlineGame';
import type { GameProps } from './OnlineGame';
import { TurnFooter } from './TurnCover';
import { Icon } from '../icons';
import { NO_TAPS, drawChoice, packState, readPack, readTurn, tapCard, tapMoon, tapName, tapNone, tapStar } from './nightTurn';
import type { PackState, Taps, TurnReading } from './nightTurn';

const text = T.online.night;
/** A confirmation takes at least this long: some roles need more requests than others, and a neighbour could count. */
const MIN_BUSY_MS = 700;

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
      <div className="grow center nightsky">
        <Icon name="moon" />
        <Heading>{T.night.fall.title}</Heading>
        <Nightfall view={gameOf(room)} large />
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
  const { notice, send } = useRequest(client, privateErrorText);
  const [busy, setBusy] = useState(false);
  const pack = usePackPick(client, room);
  const act = (action: SeatAction) => send({ op: 'act', code: room.code, step: room.step, action });
  const stored = seat.sent?.type === 'night' ? seat.sent.choice : undefined;
  const isStored = stored !== undefined;
  const [confirmed, setConfirmed] = useState(isStored);
  const [changing, setChanging] = useState(false);
  // A changed pick of a mate takes back the confirmations of the whole pack. Only the card tells why.
  const revoked = useRef(0);
  const wasStored = useRef(false);
  const ownChange = useRef(false);
  const [packChanged, setPackChanged] = useState(false);
  useEffect(() => {
    if (isStored) {
      wasStored.current = true;
      ownChange.current = false;
      setPackChanged(false);
      return;
    }
    revoked.current += 1;
    setConfirmed(false);
    setPackChanged(wasStored.current && !ownChange.current);
  }, [isStored]);
  // Null after a reload: lighting the stored names would tell a neighbour which taps count.
  const [touched, setTouched] = useState<Taps | null>(null);
  const [inspected, setInspected] = useState(false);
  const taps = touched ?? NO_TAPS;
  // The same for every role, so that it tells nothing about a wolf that bites itself.
  const [askedOwnName, setAskedOwnName] = useState(false);
  const hasOwnName = game.rules.wolfBiteWolf && taps.picks.includes(seat.seat!);
  const own = seat.packVotes?.find(({ by }) => by === seat.seat);
  const picked: NightChoice | undefined = own && { kind: 'wolf', targets: own.targets };
  const reading = readTurn(task, touched, stored ?? picked);

  const change = (next: Taps) => {
    setTouched(next);
    setAskedOwnName(false);
    ownChange.current = true;
    if (task.kind !== 'wolf' || task.limit === 0) return;
    const { choice } = readTurn(task, next);
    pack.tell(choice?.kind === 'wolf' ? choice.targets : null);
  };
  const isConfirming = useRef(false);
  const confirm = async () => {
    if (isConfirming.current) return;
    if (hasOwnName && !askedOwnName) {
      setAskedOwnName(true);
      return;
    }
    isConfirming.current = true;
    setBusy(true);
    const least = isPractice(room) ? 0 : MIN_BUSY_MS;
    const [isDone] = await Promise.all([sendTurn(), least > 0 && new Promise((resolve) => setTimeout(resolve, least))]);
    isConfirming.current = false;
    setBusy(false);
    setAskedOwnName(false);
    if (!isDone()) return;
    ownChange.current = false;
    setChanging(false);
    setConfirmed(true);
  };
  /** The answer tells whether the choice still stands: a mate may change the pick in the meantime. */
  const sendTurn = async (): Promise<() => boolean> => {
    if (task.kind === 'wolf') await pack.settle();
    if (reading.inspect !== null && !inspected) {
      if (!(await act({ type: 'inspect', target: reading.inspect }))) return () => false;
      setInspected(true);
    }
    const before = revoked.current;
    const ok = await act({ type: 'night', choice: reading.choice ?? drawChoice(task, Math.random) });
    return () => ok && revoked.current === before;
  };

  const paused = isPaused(room);
  const isLocked = confirmed || busy;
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
          changing={changing}
          locked={packIs !== null && packIs !== 'ok'}
          status={<SentText {...props} />}
          notice={
            <>
              <div className="toast" role="status">
                {askedOwnName && text.ownName}
              </div>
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
          onChange={() => {
            setChanging(true);
            setConfirmed(false);
          }}
        />
      }
      footer={<HostControls {...props} split editing={!confirmed} />}
    >
      {isWaitingNight(room) ? <Waiting>{text.noClock}</Waiting> : <StepBar room={room} now={now} seconds={game.timers.night} />}
      <Nightfall view={game} />
      <NightCard
        room={room}
        seat={seat}
        check={check}
        task={task}
        taps={taps}
        reading={reading}
        confirmed={confirmed}
        changing={changing}
        stored={stored}
        packChanged={packChanged}
      />
      <Choices paused={paused}>
        {kind === 'witch' && (
          <div className="nightpick footrow">
            <button type="button" aria-pressed={taps.moon > 0} disabled={isLocked} onClick={() => change(tapMoon(taps, both, cub))}>
              {text.moon} <Icon name="moon" />
              {taps.moon > 0 && <span className="dots"> {'•'.repeat(taps.moon)}</span>}
            </button>
            <button type="button" aria-pressed={taps.star} disabled={isLocked} onClick={() => change(tapStar(taps, both))}>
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
                disabled={isLocked}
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
              isDisabled={(id) => isLocked || !game.players[id]!.alive}
              tag={(id) => (game.players[id]!.alive ? '' : T.online.game.out)}
            >
              {!(kind === 'main' && game.rules.wolfMustBite) && (
                <button
                  type="button"
                  className="last"
                  aria-pressed={taps.none}
                  disabled={isLocked}
                  onClick={() => change(tapNone(taps))}
                >
                  {text.none}
                </button>
              )}
            </PlayerGrid>
          </ScrollList>
        )}
      </Choices>
    </GameFrame>
  );
}
