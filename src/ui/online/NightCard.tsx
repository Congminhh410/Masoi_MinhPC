import type { ReactNode } from 'react';
import { ROLES } from '../../engine';
import type { NightChoice, NightTask, PlayerId } from '../../engine';
import { SeatAvatar } from '../Avatar';
import { HoldToReveal } from '../components';
import { T, TEAM_NAMES } from '../text';
import { Fit } from './Fit';
import { gameOf, isPractice } from './OnlineGame';
import type { Check, GameProps } from './OnlineGame';
import { Icon, ROLE_ICONS } from '../icons';
import type { IconName } from '../icons';
import { packState, readPack, shortNames } from './nightTurn';
import type { PackState, Taps, TurnReading } from './nightTurn';

const text = T.online.night.card;

/** For a practice game. The styles go by the state. */
export const PACK_ICONS: Record<PackState, IconName> = { empty: 'target', split: 'warn', wait: 'moon', ok: 'check' };

interface NightCardProps extends Pick<GameProps, 'room' | 'seat' | 'check'> {
  task: NightTask;
  taps: Taps;
  reading: TurnReading;
  confirmed: boolean;
  /** The choice that the server has. */
  stored: NightChoice | undefined;
}

/** Role and everything private of a night step, only while held. The back must be the same for every role. */
export function NightCard(props: NightCardProps) {
  const { room, seat } = props;
  return (
    <HoldToReveal
      onSeen={() => undefined}
      cover={
        <span className="nc-card">
          <span className="nc-cover">
            <SeatAvatar seat={seat.seat!} />
            <b>
              <span className="sr">{T.online.game.card('')}</span>
              {gameOf(room).players[seat.seat!]!.name}
            </b>
          </span>
          <span className="nc-strip">
            <Icon name="touch" />
            {text.hold}
          </span>
        </span>
      }
    >
      <Front {...props} />
    </HoldToReveal>
  );
}

function Front(props: NightCardProps) {
  const { room, seat, task } = props;
  const role = seat.role!;
  const { name, team } = ROLES[role];
  return (
    <span className={`nc-card nc-front ${team}`}>
      <Fit>
        <span className="nc-head">
          <span className="nc-emblem">
            <Icon name={ROLE_ICONS[role]} />
          </span>
          <span className="nc-who">
            <b>{name}</b>
            <span className="nc-vals">
              <Chip kind="side">{TEAM_NAMES[team]}</Chip>
              {'isNew' in task && task.isNew && <Chip kind="new">{text.isNew}</Chip>}
              {seat.loverId !== null && (
                <Chip kind="love">
                  <Icon name="heart" />
                  <span className="sr">{text.lover}</span> {gameOf(room).players[seat.loverId]!.name}
                </Chip>
              )}
            </span>
          </span>
        </span>
        <Body {...props} />
      </Fit>
      <span className="nc-strip">
        <Icon name="touch" />
      </span>
    </span>
  );
}

function Body({ room, seat, check, task, taps, reading, confirmed, stored }: NightCardProps) {
  // Nobody was chosen on purpose, or it is too late to choose.
  const isNobody = confirmed || taps.none;
  const { players, nightRound } = gameOf(room);
  const name = (id: PlayerId) => players[id]!.name;
  // The stored choice may differ from the taps: a missing one was drawn.
  const choice = confirmed && stored ? stored : reading.choice;
  const ignored = reading.ignored.length > 0 && (
    <span className="nc-note warn">{text.ignored(reading.ignored.map(name).join(', '))}</span>
  );

  switch (task.kind) {
    case 'idle':
      if (check) return <CheckResult check={check} name={name} note={text.lastCheck} />;
      return <Big icon="moon" title={text.idle} hint={nightRound!.kind === 'thief' ? text.idleSpare : text.idleName} />;

    case 'thief': {
      const card = choice?.kind === 'thief' ? choice.card : null;
      return (
        <>
          <span className="nc-tiles">
            {task.cards.map((role, index) => (
              <span key={index} className={card === index ? 'nc-tile on' : 'nc-tile'}>
                <span>{T.online.night.spare(index)}</span>
                <Icon name={ROLE_ICONS[role]} />
                <b>{ROLES[role].name}</b>
              </span>
            ))}
          </span>
          <span className="nc-note">{task.forced ? text.thiefForced : text.thiefKeep}</span>
        </>
      );
    }

    case 'cupid': {
      const pair = choice?.kind === 'cupid' ? choice.pair : taps.picks;
      const slot = (id: PlayerId | undefined) =>
        id === undefined ? <Chip kind="empty">{text.tapName}</Chip> : <Chip kind="love">{name(id)}</Chip>;
      return (
        <>
          <span className="nc-pair">
            {slot(pair[0])}
            <Icon name="heart" />
            {slot(pair[1])}
          </span>
          <span className="nc-note">{text.cupid}</span>
        </>
      );
    }

    case 'guard': {
      const target = choice?.kind === 'guard' ? choice.target : null;
      const none = isNobody ? text.guardNone : text.guard;
      return (
        <>
          <Big slot icon="shield" face={target} title={target === null ? none : name(target)} hint={text.guardHint} />
          {task.lastGuarded !== null && (
            <Row label={text.lastNight}>
              <Chip>{name(task.lastGuarded)}</Chip>
            </Row>
          )}
          {ignored}
        </>
      );
    }

    case 'hunter': {
      const target = choice?.kind === 'hunter' ? choice.target : null;
      const none = isNobody ? text.hunterNone : text.hunter;
      return (
        <>
          <Big slot icon="target" face={target} title={target === null ? none : name(target)} hint={text.hunterHint} />
          {ignored}
        </>
      );
    }

    case 'seer': {
      if (task.inspected) return <CheckResult check={task.inspected} name={name} note={text.seerOnce} />;
      const { inspect } = reading;
      const none = isNobody ? text.seerNone : text.seer;
      return (
        <>
          <Big
            slot
            icon="eye"
            face={inspect}
            title={inspect === null ? none : name(inspect)}
            hint={inspect === null ? text.seerOnce : text.seerConfirm}
          />
          {ignored}
        </>
      );
    }

    case 'wolf': {
      const mates = task.pack.filter((id) => players[id]!.alive);
      const short = shortNames(players.map((player) => player.name));
      const mateChips = (ids: PlayerId[], kind?: ChipKind) =>
        ids.map((id) => (
          <Chip key={id} kind={kind}>
            {short[id]}
          </Chip>
        ));
      if (task.limit === 0) {
        return (
          <>
            <Big icon="moon" title={text.noBite} hint={text.noBiteHint} />
            {mates.length > 0 && <Row label={<Icon name="wolf" />}>{mateChips(mates)}</Row>}
          </>
        );
      }

      const mine = choice?.kind === 'wolf' ? choice.targets : null;
      const slot = (title: string, face?: PlayerId) => <Big slot icon="target" face={face} title={title} hint={text.wolfHint} />;
      if (mates.length === 0) {
        const names = mine && (mine.map(name).join(', ') || text.wolfNone);
        return (
          <>
            {slot(names ?? text.wolf[task.limit]!, mine?.[0])}
            {ignored}
          </>
        );
      }

      const me = seat.seat!;
      const board = readPack(seat.packVotes ?? [], mates, me, mine, task.limit);
      const { rows, tied, waiting, agreed, sure } = board;
      const practice = isPractice(room) ? packState(board, mine) : null;
      return (
        <>
          {rows.length > 0 && practice && (
            <span className={`nc-alert ${practice === 'empty' ? 'wait' : practice}`}>
              <Icon name={PACK_ICONS[practice]} />
              {T.practice.packCard[practice]}
            </span>
          )}
          {rows.length > 0 && !practice && (
            <span className={agreed ? 'nc-alert ok' : 'nc-alert'}>
              <Icon name={agreed ? 'check' : 'warn'} />
              {agreed ? text.agreed : text.disagree}
            </span>
          )}
          {rows.length === 0 && slot(text.wolf[task.limit])}
          {rows.length > 0 && (
            <span className={rows.length > 4 ? 'nc-board two' : 'nc-board'}>
              {rows.map(({ target, voters, lead }) => (
                <span key={target} className={lead ? 'nc-vote lead' : 'nc-vote'}>
                  <b>
                    {target === null ? <Icon name="skip" /> : <SeatAvatar seat={target} />}
                    {target === null ? text.wolfNone : name(target)}
                  </b>
                  <span className="nc-voters">
                    {voters.map(({ by, confirmed: isSure }) => (
                      <span key={by} className={['nc-tag', by === me && 'me', !isSure && 'draft'].filter(Boolean).join(' ')}>
                        {by === me ? text.me : short[by]}
                      </span>
                    ))}
                  </span>
                </span>
              ))}
            </span>
          )}
          {rows.length > 0 && mine === null && !practice && <Chip kind="empty">{text.meWaiting}</Chip>}
          {waiting.length > 0 && <Row label={text.waiting}>{mateChips(waiting, 'empty')}</Row>}
          {tied.length > 0 && <span className="nc-note">{text.tie[room.settings.wolfTie]}</span>}
          {rows.length > 0 && <span className="nc-note">{sure > 0 ? text.wolvesSure(sure, mates.length + 1) : text.wolfChange}</span>}
          {ignored}
        </>
      );
    }

    case 'witch': {
      const { victims, victimHidden, healable, healLeft, poisonLeft, bothAllowed } = task;
      const { heal, poison } = choice?.kind === 'witch' ? choice : { heal: null, poison: null };
      let poisonHint = text.unused;
      if (!confirmed && taps.star) poisonHint = text.tapName;
      else if (!confirmed && taps.picks.length > 0) poisonHint = text.needsStar;
      const notes = [
        healLeft && victims.includes(seat.seat!) && !healable.includes(seat.seat!) && text.noSelfHeal,
        healLeft && poisonLeft && !bothAllowed && text.onePotion,
      ].filter(Boolean);
      // A button cannot be locked for this, a neighbour would see it: the card says so instead.
      const warnings = [
        taps.moon > 0 && heal === null && (!healLeft ? text.healUsed : healable.length > 0 ? text.healSkipped : text.healNobody),
        taps.star && !poisonLeft && text.poisonUsed,
      ].filter(Boolean);
      return (
        <>
          {warnings.map((warning) => (
            <span key={String(warning)} className="nc-alert">
              <Icon name="warn" />
              {warning}
            </span>
          ))}
          <Row label={text.victims}>
            {victims.map((id) => (
              <Chip key={id} kind="bad">
                {name(id)}
              </Chip>
            ))}
            {victims.length === 0 && <Chip kind="empty">{victimHidden ? text.victimHidden : text.nobody}</Chip>}
          </Row>
          <span className="nc-tiles">
            <Potion
              symbol={T.online.night.moon}
              icon="flask"
              title={text.heal}
              used={!healLeft}
              target={heal === null ? null : name(heal)}
              hint={!confirmed && healable.length > 1 ? text.nextVictim : text.unused}
            />
            <Potion
              symbol={T.online.night.star}
              icon="skull"
              title={text.poison}
              used={!poisonLeft}
              target={poison === null ? null : name(poison)}
              hint={poisonHint}
            />
          </span>
          {notes.length > 0 && <span className="nc-note">{notes.join(' · ')}</span>}
          {taps.star && poisonLeft && ignored}
        </>
      );
    }
  }
}

type ChipKind = 'side' | 'new' | 'bad' | 'love' | 'empty';

function Chip({ kind, children }: { kind?: ChipKind; children: ReactNode }) {
  return <span className={kind ? `nc-chip ${kind}` : 'nc-chip'}>{children}</span>;
}

function Row({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <span className="nc-row">
      <span className="nc-label">{label}</span>
      <span className="nc-vals">{children}</span>
    </span>
  );
}

interface BigProps {
  icon: IconName;
  title: string;
  hint: string;
  /** Shown instead of the icon. */
  face?: PlayerId | null;
  /** Something to fill in. */
  slot?: boolean;
  result?: 'good' | 'bad';
}

function Big({ icon, face = null, title, hint, slot = false, result }: BigProps) {
  return (
    <span className={['nc-big', slot && 'slot', result].filter(Boolean).join(' ')}>
      {face === null ? <Icon name={icon} /> : <SeatAvatar seat={face} />}
      <span>
        <b>{title}</b>
        <small>{hint}</small>
      </span>
    </span>
  );
}

function CheckResult({ check, name, note }: { check: Check; name(id: PlayerId): string; note: string }) {
  const { id, isWolf } = check;
  return (
    <>
      <Big
        icon={isWolf ? 'wolf' : 'check'}
        title={name(id)}
        hint={isWolf ? text.isWolf : text.isSafe}
        result={isWolf ? 'bad' : 'good'}
      />
      <span className="nc-note">{note}</span>
    </>
  );
}

interface PotionProps {
  /** The public button that stands for this potion. */
  symbol: string;
  icon: IconName;
  title: string;
  used: boolean;
  target: string | null;
  hint: string;
}

function Potion({ symbol, icon, title, used, target, hint }: PotionProps) {
  const state = used ? ' used' : target === null ? '' : ' on';
  return (
    <span className={`nc-tile${state}`}>
      <span>
        {symbol} = <Icon name={icon} /> {title}
      </span>
      <b>{used ? text.used : (target ?? hint)}</b>
    </span>
  );
}
