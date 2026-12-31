import { Fragment, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import type { PlayerId, PublicView } from '../../engine';
import type { Presence, RoomClient } from '../../online/client';
import { orderFor } from '../../online/nameOrder';
import { HOST_AWAY_MS } from '../../online/protocol';
import type { RoomView, SeatState } from '../../online/protocol';
import { useNow } from '../../online/useRoom';
import { useWakeLock } from '../../online/useWakeLock';
import { AvatarContext, SeatAvatar } from '../Avatar';
import { LogList } from '../InfoSheets';
import { RolesSheet } from '../RolesSheet';
import { VersionLine, useHasUpdate } from '../Update';
import { ViewerContext, YouTag, useViewer } from '../Viewer';
import { HoldToReveal, Sheet, TimerBar, clockText } from '../components';
import { dayGoal } from '../roleGuide';
import { T } from '../text';
import { Banner, CardCover, CardFace, CheckHero, Chip, Chips, Hero, LoverChip, LoverHero } from './CardFace';
import { Frame, useRequest } from './Frame';
import { Dawn, Discussion, End, Gallows, LastWords, Poll, Result, Successor, Verdict } from './OnlineDay';
import { OnlineNight } from './OnlineNight';

const text = T.online.game;
const card = T.online.card;

export interface GameProps {
  client: RoomClient;
  room: RoomView;
  seat: SeatState;
  presence: Presence | null;
  /** Server clock. */
  now(): number;
  onExit(): void;
  /** What the Seer learned in this night or the one before this day. Private: for the held card only. */
  check: Check | null;
}

export interface Check {
  id: PlayerId;
  isWolf: boolean;
}

/** The server tells the answer in the Seer's own step only, so this phone remembers it until the next night. */
function useCheck(seat: SeatState, night: number): Check | null {
  const [last, setLast] = useState<(Check & { night: number }) | null>(null);
  const task = seat.view.kind === 'night' && seat.view.task.kind === 'seer' ? seat.view.task : null;
  useEffect(() => {
    if (task) setLast(task.inspected && { ...task.inspected, night });
  }, [task, night]);
  return seat.role === 'seer' && last?.night === night ? last : null;
}

/** A practice game can go back and forth, so it brings its own `check`. */
export function OnlineGame(game: Omit<GameProps, 'check'> & { check?: Check | null }) {
  const { room, seat } = game;
  const { phase, night, players } = room.game!;
  const own = seat.seat!;
  const seen = useCheck(seat, night);
  const props: GameProps = { ...game, check: game.check === undefined ? seen : game.check };
  useWakeLock(room.settings.keepAwake && phase !== 'end');
  return (
    <AvatarContext value={room.players.map((player) => player.avatarId)}>
      <ViewerContext value={{ seat: own, order: orderFor(seat.order, own, players.length) }}>
        <StepScreen {...props} />
      </ViewerContext>
    </AvatarContext>
  );
}

function StepScreen(props: GameProps) {
  // A new key per step: every step starts with a fresh screen and a covered card.
  const key = props.room.step;
  switch (gameOf(props.room).phase) {
    case 'night':
      return <OnlineNight key={key} {...props} />;
    case 'dawn':
      return <Dawn key={key} {...props} />;
    case 'lastWords':
      return <LastWords key={key} {...props} />;
    case 'successor':
      return <Successor key={key} {...props} />;
    case 'election':
    case 'vote':
      return <Poll key={key} {...props} />;
    case 'gallows':
      return <Gallows key={key} {...props} />;
    case 'verdict':
      return <Verdict key={key} {...props} />;
    case 'discussion':
      return <Discussion key={key} {...props} />;
    case 'result':
      return <Result key={key} {...props} />;
    case 'end':
      return <End key={key} {...props} />;
  }
}

export const gameOf = (room: RoomView): PublicView => room.game!;
/** Only a practice game has no code. */
export const isPractice = (room: RoomView): boolean => room.code === '';
export const isPaused = (room: RoomView): boolean => room.pausedAt !== null;

interface GameFrameProps {
  game: GameProps;
  /** Name of the step. */
  label: string;
  /** The secret card, on top of the footer. It works without a connection. */
  hasCard?: boolean;
  /** The player's own buttons, above `footer`. They must lock themselves without a connection. */
  ownFooter?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
}

/** Every screen of a running game: step and clock, the menu, and the news that the game is paused. */
export function GameFrame({ game, label, hasCard = false, ownFooter, footer, children }: GameFrameProps) {
  const { room, now } = game;
  return (
    <Frame
      code={room.code}
      title={<StepTitle room={room} now={now} label={label} />}
      menu={<GameMenu {...game} />}
      banner={isPaused(room) && <PauseBanner {...game} />}
      ownFooter={
        (hasCard || ownFooter) && (
          <>
            {hasCard && <SecretCard {...game} />}
            {ownFooter}
          </>
        )
      }
      footer={footer}
    >
      {children}
    </Frame>
  );
}

function PauseBanner({ room, seat, presence }: GameProps) {
  let hint = text.pausedGuest;
  if (room.hostPid === seat.pid) hint = text.pausedHost;
  else if (presence && presence[room.hostPid] !== true) hint = text.hostAway;
  return (
    <div className="pausebar" role="status">
      <b>{text.paused}</b>
      <span>{hint}</span>
    </div>
  );
}

function useTimeLeft(room: RoomView, now: () => number): number {
  const time = useNow(now);
  return room.pausedLeft ?? (room.deadline === null ? 0 : Math.max(0, room.deadline - time));
}

export function StepClock({ room, now }: Pick<GameProps, 'room' | 'now'>) {
  return <span role="timer">{clockText(useTimeLeft(room, now))}</span>;
}

export function StepBar({ room, now, seconds }: Pick<GameProps, 'room' | 'now'> & { seconds: number }) {
  return <TimerBar left={Math.min(useTimeLeft(room, now), seconds * 1000)} seconds={seconds} />;
}

/** Step name and clock, the same for everybody. */
function StepTitle({ room, now, label }: Pick<GameProps, 'room' | 'now'> & { label: string }) {
  const timed = room.deadline !== null || room.pausedLeft !== null;
  const { phase, night, players } = gameOf(room);
  const isNight = phase === 'night';
  const alive = players.filter((player) => player.alive).length;
  return (
    <>
      <b className={isNight ? 'nightstep' : undefined}>{label}</b>
      <br />
      {isNight && `${text.nightLine(night)} · `}
      {timed && (
        <>
          <StepClock room={room} now={now} /> ·{' '}
        </>
      )}
      {isNight ? text.aliveShort(alive) : text.aliveCount(alive)}
    </>
  );
}

interface SheetProps extends GameProps {
  onClose(): void;
}

/** Drops the game for everybody, after a question. The sheet stays open until the server has answered. */
function RestartSheet({ client, room, onClose }: SheetProps) {
  const { busy, notice, send } = useRequest(client);
  const { code, step } = room;
  return (
    <Sheet label={text.restartTitle} dismiss={text.restartDismiss} onClose={onClose}>
      <h2>{text.restartTitle}</h2>
      <p>{isPractice(room) ? T.practice.restartBody : text.restartBody}</p>
      {notice}
      <button type="button" className="primary" disabled={busy} onClick={() => void send({ op: 'restart', code, step })}>
        {text.restartConfirm}
      </button>
    </Sheet>
  );
}

function PlayersSheet({ room, seat, presence, onClose }: SheetProps) {
  const { sorted } = useViewer();
  return (
    <Sheet label={text.players} onClose={onClose}>
      <h2>{text.players}</h2>
      <ul className="plist">
        {sorted(gameOf(room).players, ({ id }) => id).map(({ id, name, alive, canVote, isMayor, shownRole }) => {
          const { pid, bot } = room.players[id]!;
          return (
            <li key={id}>
              <SeatAvatar seat={id} />
              <div className="who">
                {name}
                <YouTag seat={id} />
                <div className="tags">
                  {pid === room.hostPid && <span className="badge">{T.online.host}</span>}
                  {isMayor && <span className="badge warn">{T.day.mayorTag}</span>}
                  {shownRole && <span className="badge warn">{T.day.foolTag}</span>}
                  {!canVote && <span className="badge">{T.day.noVoteTag}</span>}
                  {bot && <span className="badge info">{T.online.bot}</span>}
                  {!bot && presence && pid !== seat.pid && presence[pid] !== true && (
                    <span className="badge">{T.online.offline}</span>
                  )}
                  <span className={alive ? 'badge ok' : 'badge dead'}>{alive ? text.alive : text.out}</span>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </Sheet>
  );
}

function LogSheet({ room, onExit, onClose }: SheetProps) {
  const game = gameOf(room);
  return (
    <Sheet label={T.sheets.log} onClose={onClose}>
      <h2>{T.sheets.log}</h2>
      <LogList log={game.log} names={game.players.map((player) => player.name)} over={game.ending !== null} />
      {!isPractice(room) && <p className="muted">{text.leaveHint(room.code)}</p>}
      <button type="button" className="ghost" onClick={onExit}>
        {text.leave}
      </button>
    </Sheet>
  );
}

/** One button for all, so that the header stays a single row. Each choice replaces the list of choices. */
function GameMenu(props: GameProps) {
  const { room, seat } = props;
  const hasUpdate = useHasUpdate();
  const [sheet, setSheet] = useState<'menu' | 'players' | 'log' | 'roles' | 'restart' | null>(null);
  const close = () => setSheet(null);
  return (
    <>
      <button type="button" className={hasUpdate ? 'small ghost dot' : 'small ghost'} aria-haspopup="dialog" onClick={() => setSheet('menu')}>
        {text.menu}
      </button>
      {sheet === 'menu' && (
        <Sheet label={text.menu} onClose={close}>
          <button type="button" onClick={() => setSheet('players')}>
            {text.players}
          </button>
          <button type="button" onClick={() => setSheet('log')}>
            {T.log}
          </button>
          <button type="button" onClick={() => setSheet('roles')}>
            {T.roleSheet.title}
          </button>
          {room.hostPid === seat.pid && (
            <button type="button" onClick={() => setSheet('restart')}>
              {text.restart}
            </button>
          )}
          <VersionLine />
        </Sheet>
      )}
      {sheet === 'players' && <PlayersSheet {...props} onClose={close} />}
      {sheet === 'log' && <LogSheet {...props} onClose={close} />}
      {sheet === 'roles' && <RolesSheet game={gameOf(room)} ownPhone onClose={close} />}
      {sheet === 'restart' && <RestartSheet {...props} onClose={close} />}
    </>
  );
}

/** Own role and the news of the night, only while pressed. Sits on the buttons and opens upwards, so that nothing moves. */
export function SecretCard({ room, seat, check }: Pick<GameProps, 'room' | 'seat' | 'check'>) {
  const role = seat.role!;
  const { players, rules } = gameOf(room);
  const { view, potions, pack } = seat;
  const name = (id: PlayerId) => players[id]!.name;
  const lover = seat.loverId === null ? null : name(seat.loverId);
  const isLoverUp = view.kind === 'ballot' && view.options.some(({ isLover }) => isLover);
  const { goal, fact } = dayGoal(role, rules);
  const hasPack = pack !== null && pack.length > 0;

  let hero: ReactNode = (
    <Hero tone="gold" label={card.goal}>
      {goal}
    </Hero>
  );
  if (check) hero = <CheckHero check={check} label={card.lastCheck} name={name(check.id)} />;
  else if (hasPack) {
    hero = (
      <Hero tone="red" label={card.wolf.pack}>
        {pack.map((id, i) => (
          <Fragment key={id}>
            {i > 0 && ', '}
            {players[id]!.alive ? name(id) : <s>{name(id)}</s>}
          </Fragment>
        ))}
      </Hero>
    );
  } else if (lover !== null) hero = <LoverHero name={lover} />;
  const isLoverHero = !check && !hasPack;
  return (
    <div className="dock">
      <HoldToReveal onSeen={() => undefined} cover={<CardCover title={card.own} hint={card.holdDay} />}>
        <CardFace role={role} isDay>
          {hero}
          {lover !== null && view.kind === 'verdict' && !view.canDie && <Banner tone="blue">{card.loverTrial(lover)}</Banner>}
          <Chips>
            {hasPack && <Chip>{card.keepSecret}</Chip>}
            {fact && <Chip>{fact}</Chip>}
            {potions && (
              <>
                <Chip tone={potions.heal ? 'green' : undefined} used={!potions.heal}>
                  {potions.heal ? card.healLeft : card.healUsed}
                </Chip>
                <Chip tone={potions.poison ? 'green' : undefined} used={!potions.poison}>
                  {potions.poison ? card.poisonLeft : card.poisonUsed}
                </Chip>
              </>
            )}
            {isLoverUp && <Chip tone="blue">{card.loverBallot}</Chip>}
            {lover !== null && !isLoverHero && <LoverChip name={lover} />}
          </Chips>
        </CardFace>
      </HoldToReveal>
    </div>
  );
}

/** Leaves dawn or result: the host, or anybody when the room allows it and the host is gone long enough. */
export function NextControl({ client, room, seat, presence, now, label }: GameProps & { label: string }) {
  const { busy, notice, send } = useRequest(client);
  const time = useNow(now);
  const next = () => void send({ op: 'next', code: room.code, step: room.step });
  const button = (caption: string) => (
    <button type="button" className="primary" disabled={busy} onClick={next}>
      {caption}
    </button>
  );

  let content: ReactNode = <Waiting>{text.waitHost}</Waiting>;
  if (room.hostPid === seat.pid) {
    content = button(label);
  } else if (room.settings.continueWithoutHost && presence && presence[room.hostPid] !== true) {
    const since = Number(presence[room.hostPid] ?? 0);
    const allowed = time - Math.max(room.stepStartedAt, since) >= HOST_AWAY_MS;
    content = (
      <>
        <Waiting>{text.hostAway}</Waiting>
        {allowed && button(text.standIn)}
      </>
    );
  }
  return (
    <>
      {notice}
      {content}
    </>
  );
}

export function Waiting({ children }: { children: ReactNode }) {
  return (
    <p className="muted center" role="status">
      {children}
    </p>
  );
}
