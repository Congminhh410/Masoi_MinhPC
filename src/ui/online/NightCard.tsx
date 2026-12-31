import type { ReactNode } from 'react';
import { ROLES } from '../../engine';
import type { NightChoice, NightTask, PlayerId } from '../../engine';
import { SeatAvatar } from '../Avatar';
import { HoldToReveal } from '../components';
import { witchGuide } from '../roleGuide';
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
  changing: boolean;
  /** The choice that the server has. */
  stored: NightChoice | undefined;
  /** A mate took back the confirmations of the pack. */
  packChanged: boolean;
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
  const oldChoice = oldChoiceText(props);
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
        {oldChoice && task.kind !== 'wolf' && <span className="nc-note">{oldChoice}</span>}
      </Fit>
      <span className="nc-strip">
        <Icon name="touch" />
      </span>
    </span>
  );
}

/** Whether the confirmed choice still counts while the player changes it. */
function oldChoiceText({ confirmed, changing, stored, packChanged }: NightCardProps): string | null {
  return changing && !confirmed && !packChanged ? text.oldChoice[stored ? 'kept' : 'lost'] : null;
}

function Alert({ kind = '', children }: { kind?: '' | 'bad'; children: ReactNode }) {
  return (
    <span className={`nc-alert ${kind}`.trim()}>
      <Icon name="warn" />
      {children}
    </span>
  );
}

function Body(props: NightCardProps) {
  const { room, seat, check, task, taps, reading, confirmed, stored, packChanged } = props;
  // Nobody was chosen on purpose, or it is too late to choose.
  const isNobody = confirmed || taps.none;
  const { players, nightRound, roles, rules } = gameOf(room);
  const name = (id: PlayerId) => players[id]!.name;
  // The stored choice may differ from the taps: a missing one was drawn.
  const choice = confirmed && stored ? stored : reading.choice;
  const ignored = reading.ignored.length > 0 && (
    <span className="nc-note warn">{text.ignored(reading.ignored.map(name).join(', '))}</span>
  );
  const problem = reading.problem && <Alert>{text.problems[reading.problem]}</Alert>;

  switch (task.kind) {
    case 'idle':
      if (check) return <CheckResult check={check} name={name} note={text.lastCheck} />;
      if (nightRound!.kind === 'main' && (seat.potions?.heal || seat.potions?.poison)) {
        return (
          <>
            <Big icon="moon" title={text.idle} hint={text.idleName} />
            <span className="nc-note guide">{text.witchWait}</span>
          </>
        );
      }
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
          {problem}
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
          {problem}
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
          {problem}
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
      const cubNews = task.cubDied && (
        <span className="nc-cub">
          <Icon name="wolf" />
          <span>
            {T.night.cubNews[task.limit]}
            {task.limit < 2 && <small>{T.night.sickBitten}</small>}
          </span>
        </span>
      );
      if (task.limit === 0) {
        return (
          <>
            {cubNews}
            <Big icon="moon" title={text.noBite} hint={text.noBiteHint} />
            {mates.length > 0 && <Row label={<Icon name="wolf" />}>{mateChips(mates)}</Row>}
          </>
        );
      }

      const mine = choice?.kind === 'wolf' ? choice.targets : null;
      const slot = (title: string, face?: PlayerId) => <Big slot icon="target" face={face} title={title} hint={text.wolfHint} />;
      const me = seat.seat!;
      const isWolf = (id: PlayerId | null) => id === me || (id !== null && task.pack.includes(id));
      const isMissing = rules.wolfMustBite && !mine?.length;
      const isSelfBite = mine?.includes(me) ?? false;
      // Only the card of a wolf in love tells this, like the rest of its private news.
      const lover = seat.loverId !== null && players[seat.loverId]!.alive ? seat.loverId : null;
      const bitesLover = lover !== null && (mine?.includes(lover) ?? false);
      const isLoverAimed =
        lover !== null && (seat.packVotes ?? []).some(({ by, targets }) => by !== me && mates.includes(by) && targets?.includes(lover));
      const loverNews = bitesLover ? text.loverBite : isLoverAimed ? text.loverAimed : null;
      const oldChoice = oldChoiceText(props);
      const news = (
        <>
          {cubNews}
          {isSelfBite && <Alert kind="bad">{text.selfBite}</Alert>}
          {loverNews && <Alert kind="bad">{loverNews}</Alert>}
          {packChanged && <Alert>{text.packChanged}</Alert>}
          {isMissing && <span className="nc-note warn">{text.mustBite}</span>}
        </>
      );
      if (mates.length === 0) {
        const names = mine && (mine.map(name).join(', ') || text.wolfNone);
        return (
          <>
            {news}
            {slot(names ?? text.wolf[task.limit]!, mine?.[0])}
            {oldChoice && <span className="nc-note">{oldChoice}</span>}
            {ignored}
          </>
        );
      }

      const board = readPack(seat.packVotes ?? [], mates, me, mine, task.limit, rules.wolfMustBite);
      const { rows, tied, waiting, sure } = board;
      const agreed = board.agreed && !isMissing;
      const practice = isPractice(room) ? packState(board, mine) : null;
      // One text: a line each would shrink the card until it cannot be read.
      const isSplitNote = (isSelfBite || loverNews !== null) && !agreed && !practice && !packChanged;
      const notes = [
        isSplitNote && rows.length > 0 && `${text.disagree}.`,
        oldChoice,
        rows.some(({ target }) => isWolf(target)) && text.wholePack,
        tied.length > 0 && `${text.tie[rules.wolfMustBite ? 'random' : room.settings.wolfTie]}.`,
        rows.length > 0 && (sure > 0 ? text.wolvesSure(sure, mates.length + 1) : !oldChoice && !packChanged && text.wolfChange),
      ].filter(Boolean);
      return (
        <>
          {news}
          {rows.length > 0 && practice && (
            <span className={`nc-alert ${practice === 'empty' ? 'wait' : practice}`}>
              <Icon name={PACK_ICONS[practice]} />
              {T.practice.packCard[practice]}
            </span>
          )}
          {rows.length > 0 && !practice && !isSplitNote && (agreed || !packChanged) && (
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
                    {isWolf(target) && <span className="nc-chip bad">{text.wolfTag}</span>}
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
          {notes.length > 0 && <span className="nc-note">{notes.join(' ')}</span>}
          {ignored}
        </>
      );
    }

    case 'witch': {
      const { victims, victimHidden, healable, healLeft, poisonLeft } = task;
      const guide = witchGuide({ heal: healLeft, poison: poisonLeft }, rules, roles);
      const { heal, poison } = choice?.kind === 'witch' ? choice : { heal: null, poison: null };
      let poisonHint = text.unused;
      if (!confirmed && taps.star) poisonHint = text.tapName;
      else if (!confirmed && taps.picks.length > 0) poisonHint = text.needsStar;
      const isSelfBarred = healLeft && victims.includes(seat.seat!) && !healable.includes(seat.seat!);
      // A button cannot be locked for this, a neighbour would see it: the card says so instead.
      const warnings = [
        taps.moon > 0 && heal === null && !reading.problem && (!healLeft ? text.healUsed : healable.length > 0 ? text.healSkipped : text.healNobody),
        taps.star && !poisonLeft && text.poisonUsed,
      ].filter(Boolean);
      return (
        <>
          {problem}
          {warnings.map((warning) => (
            <Alert key={String(warning)}>{warning}</Alert>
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
          {isSelfBarred && <span className="nc-note">{text.noSelfHeal}</span>}
          {guide && <span className="nc-note guide">{guide}</span>}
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
