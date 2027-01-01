import { useEffect, useRef, useState } from 'react';
import type { NightChoice, NightTask, PlayerId } from '../../engine';
import type { RoomClient } from '../../online/client';
import type { RoomView, SeatAction } from '../../online/protocol';
import { saveIdlePick, savedIdlePick } from '../../online/savedRoom';
import type { IdlePick } from '../../online/savedRoom';
import { isWaitingNight } from '../../online/useRoom';
import { Nightfall } from '../Nightfall';
import { Heading, ScrollList } from '../components';
import { T, privateErrorText } from '../text';
import { Choices, useRequest } from './Frame';
import { HostControls, useCanContinue, useHostAway } from './HostControls';
import { NightCard } from './NightCard';
import { NightGrid } from './NightGrid';
import { GameFrame, StepBar, Waiting, gameOf, isPaused, isPractice } from './OnlineGame';
import type { GameProps } from './OnlineGame';
import { TurnFooter } from './TurnCover';
import { PACK_ICONS } from './WolfFace';
import { Icon } from '../icons';
import {
  drawChoice,
  maxPicks,
  moonSteps,
  nightMarks,
  packState,
  pickMode,
  readPack,
  readTurn,
  shownPicks,
  takesNames,
  tapCard,
  tapMoon,
  tapName,
  tapNone,
  tapStar,
  tapsOf,
} from './nightTurn';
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
  return text.steps[gameOf(room).nightRound!.kind];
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

/**
 * For a player without an action: the colour, drawn once per step, and the names that were confirmed. They mean
 * nothing, so they stay on this phone. Returns the names of before a reload, and `keep` for the confirmed ones.
 */
function useIdlePick({ code, step }: RoomView, pid: string, isIdle: boolean) {
  const [{ color, picks }] = useState<IdlePick>(
    () => savedIdlePick({ code, pid, step }) ?? { color: Math.random() < 0.5 ? 'red' : 'green', picks: [] },
  );
  const [kept, setKept] = useState(picks);
  useEffect(() => {
    if (isIdle) saveIdlePick({ code, pid, step }, { color, picks: kept });
  }, [isIdle, code, pid, step, color, kept]);
  return { color, kept, keep: setKept };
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
  // Null until the first tap, also after a reload.
  const [touched, setTouched] = useState<Taps | null>(null);
  /** An accepted check. The answer of the server may still be on its way. */
  const [inspected, setInspected] = useState<PlayerId | null>(null);
  const seen = task.kind === 'seer' ? (task.inspected?.id ?? inspected) : null;
  const own = seat.packVotes?.find(({ by }) => by === seat.seat);
  const picked: NightChoice | undefined = own && { kind: 'wolf', targets: own.targets };
  const isIdle = pickMode(task) === 'idle';
  const idle = useIdlePick(room, seat.pid, isIdle);
  const taps = touched ?? tapsOf(task, stored ?? picked, idle.kept);
  const reading = readTurn(task, touched, stored ?? picked);
  // The words are the same for every role.
  const [toast, setToast] = useState<'ownName' | 'invalid' | null>(null);
  const hasOwnName = game.rules.wolfBiteWolf && shownPicks(task, taps).includes(seat.seat!);

  const change = (next: Taps) => {
    setTouched(next);
    setToast(null);
    ownChange.current = true;
    if (task.kind !== 'wolf' || task.limit === 0) return;
    const { choice } = readTurn(task, next);
    pack.tell(choice?.kind === 'wolf' ? choice.targets : null);
  };
  const isConfirming = useRef(false);
  const confirm = async () => {
    if (isConfirming.current) return;
    if (reading.problem) {
      setToast('invalid');
      return;
    }
    if (hasOwnName && toast !== 'ownName') {
      setToast('ownName');
      return;
    }
    isConfirming.current = true;
    setBusy(true);
    const least = isPractice(room) ? 0 : MIN_BUSY_MS;
    const choice = reading.choice ?? drawChoice(task, Math.random);
    const [isDone] = await Promise.all([sendTurn(choice), least > 0 && new Promise((resolve) => setTimeout(resolve, least))]);
    isConfirming.current = false;
    setBusy(false);
    setToast(null);
    if (!isDone()) return;
    // The app may have drawn the pair.
    if (choice.kind === 'cupid') setTouched({ ...taps, none: false, picks: [...choice.pair] });
    if (isIdle) idle.keep(taps.picks);
    ownChange.current = false;
    setChanging(false);
    setConfirmed(true);
  };
  /** The answer tells whether the choice still stands: a mate may change the pick in the meantime. */
  const sendTurn = async (choice: NightChoice): Promise<() => boolean> => {
    if (task.kind === 'wolf') await pack.settle();
    if (reading.inspect !== null && seen === null) {
      if (!(await act({ type: 'inspect', target: reading.inspect }))) return () => false;
      setInspected(reading.inspect);
    }
    const before = revoked.current;
    const ok = await act({ type: 'night', choice });
    return () => ok && revoked.current === before;
  };

  const paused = isPaused(room);
  const isLocked = confirmed || busy;
  const packIs = practicePack(props, task, reading);
  const turn = { task, taps, confirmed, seen, idleColor: idle.color, labels: room.settings.showNightLabels };
  // Below the card only the names may depend on the role or the task: a neighbour can see it. Nobody can in a practice game.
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
          // An invalid name keeps the button lit, so that a press tells about it.
          locked={packIs !== null && packIs !== 'ok' && !reading.problem}
          status={<SentText {...props} />}
          notice={
            <>
              <div className="toast" role="status">
                {toast && text[toast]}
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
            <button type="button" aria-pressed={taps.moon > 0} disabled={isLocked} onClick={() => change(tapMoon(taps, both, moonSteps(task, cub)))}>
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
            <NightGrid
              players={game.players}
              markOf={(id) => nightMarks(turn, id)}
              locked={isLocked || seen !== null}
              none={kind === 'main' && game.rules.wolfMustBite ? null : taps.none}
              onPick={(id) => (takesNames(task, taps) ? change(tapName(taps, id, maxPicks(task))) : setToast(null))}
              onNone={() => change(tapNone(taps))}
            />
          </ScrollList>
        )}
      </Choices>
    </GameFrame>
  );
}
