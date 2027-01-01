import type { ReactNode } from 'react';
import type { NightTask, PlayerId } from '../../engine';
import { SeatAvatar } from '../Avatar';
import { Icon } from '../icons';
import type { IconName } from '../icons';
import { T } from '../text';
import { Banner, Chip, Chips } from './CardFace';
import type { Tone } from './CardFace';
import { gameOf, isPractice } from './OnlineGame';
import type { GameProps } from './OnlineGame';
import { packRows, packState, readPack, shortNames } from './nightTurn';
import type { PackMember, PackState } from './nightTurn';

const text = T.online.card.wolf;

/** For a practice game. The styles go by the state. */
export const PACK_ICONS: Record<PackState, IconName> = { empty: 'target', split: 'warn', wait: 'moon', ok: 'check' };

interface WolfFaceProps extends Pick<GameProps, 'room' | 'seat'> {
  task: Extract<NightTask, { kind: 'wolf' }>;
  /** The own pick. Null: not yet. */
  mine: PlayerId[] | null;
  confirmed: boolean;
  changing: boolean;
  /** A mate took back the confirmations of the pack. */
  packChanged: boolean;
  /** A banner about a name that cannot be bitten. */
  problem: ReactNode;
  /** Chips that every role may have. */
  chips: ReactNode;
}

/** Above: whom the pack bites as it stands. Below: every wolf with its own pick. */
export function WolfFace({ room, seat, task, mine, confirmed, changing, packChanged, problem, chips }: WolfFaceProps) {
  const { players, rules } = gameOf(room);
  const me = seat.seat!;
  const name = (id: PlayerId) => players[id]!.name;
  const isAlive = (id: PlayerId) => players[id]!.alive;
  const mates = task.pack.filter((id) => id !== me && isAlive(id));
  const isAlone = mates.length === 0;
  const members = packRows(seat.packVotes ?? [], task.pack, me, mine, isAlive);
  const pack = <PackList members={members} names={players.map((player) => player.name)} me={me} isBiting={task.limit > 0} />;
  const cub = task.cubDied && <Banner tone={task.limit === 2 ? 'red' : 'gold'}>{text.cub[task.limit]}</Banner>;

  if (task.limit === 0) {
    return (
      <>
        {cub}
        <Target tone="grey" title={text.tonight} status={text.noBiteWhy}>
          <b className="wf-ask">{text.noBite}</b>
        </Target>
        {pack}
        <Chips>
          {!confirmed && <Chip tone="gold">{T.online.card.tapLikeAll}</Chip>}
          {chips}
        </Chips>
      </>
    );
  }

  const board = readPack(seat.packVotes ?? [], mates, me, mine, task.limit, rules.wolfMustBite);
  const { rows, tied, waiting, sure } = board;
  const isWolf = (id: PlayerId | null) => id === me || (id !== null && task.pack.includes(id));
  // Only the card of a wolf in love tells this, like the rest of its private news.
  const lover = seat.loverId !== null && isAlive(seat.loverId) ? seat.loverId : null;
  const isMissing = rules.wolfMustBite && !mine?.length;
  const isLoverAimed =
    lover !== null && (seat.packVotes ?? []).some(({ by, targets }) => mates.includes(by) && targets?.includes(lover));
  const loverNews = lover !== null && mine?.includes(lover) ? text.loverBite : isLoverAimed ? text.loverAimed : null;

  const prey = (id: PlayerId | null, votes = 0) => {
    const tags = [votes > 0 && text.votes(votes), id !== null && id === lover && text.isLover, isWolf(id) && text.isWolf];
    const note = tags.filter(Boolean).join(' · ');
    return (
      <span key={id} className="wf-prey">
        {id !== null && <SeatAvatar seat={id} />}
        <b>{id === null ? text.nobodyVote : name(id)}</b>
        {note && <em>{note}</em>}
      </span>
    );
  };
  const agreedStatus = (
    <>
      {(confirmed || !changing) && <Icon name="check" />}
      {confirmed ? text.agreed : changing || packChanged ? text.again : text.agreedPress}
    </>
  );
  const status = () => {
    if (isPractice(room)) {
      const state = packState(board, mine);
      return (
        <>
          <Icon name={PACK_ICONS[state]} />
          {T.practice.packCard[state]}
        </>
      );
    }
    if (mine === null) return text.meWaiting;
    if (waiting.length > 0 && !isSplit) return text.waitMates;
    return board.agreed ? agreedStatus : text.pickSame;
  };
  const picks = new Set(rows.flatMap(({ voters }) => voters).map(({ targets }) => [...targets].sort((a, b) => a - b).join()));
  const isSplit = picks.size > 1;

  let target: ReactNode;
  if (rows.length === 0 || (isMissing && !isSplit && rows.every((row) => row.target === null))) {
    target = (
      <Target tone="gold" title={isAlone ? text.askAlone : text.ask}>
        <b className="wf-ask">{text.tap[task.limit]}</b>
      </Target>
    );
  } else if (isAlone || (board.agreed && !isSplit)) {
    const bitten = mine ?? [];
    target = (
      <Target
        tone={bitten.length > 0 ? 'red' : 'grey'}
        title={(isAlone ? text.bitesAlone : text.bites)(bitten.length)}
        status={isAlone ? !confirmed && text.press : status()}
      >
        {bitten.length > 0 ? bitten.map((id) => prey(id)) : <b className="wf-ask">{text.nobody}</b>}
      </Target>
    );
  } else {
    target = (
      <Target tone="gold" split title={isSplit ? text.split : text.ask} status={status()}>
        {rows.map((row, i) => (
          <span key={row.target} className="wf-or">
            {isSplit && i > 0 && <i>{text.or}</i>}
            {prey(row.target, row.voters.length)}
          </span>
        ))}
      </Target>
    );
  }

  return (
    <>
      {cub}
      {problem}
      {mine?.includes(me) && <Banner tone="red">{text.selfBite}</Banner>}
      {loverNews && (
        <Banner tone="blue">
          <Icon name="heart" />
          {loverNews}
        </Banner>
      )}
      {packChanged && <Banner tone="gold">{text.changed}</Banner>}
      {target}
      {pack}
      <Chips>
        {isMissing && <Chip tone="gold">{text.mustBite}</Chip>}
        {tied.length > 0 && <Chip>{text.tie[rules.wolfMustBite ? 'random' : room.settings.wolfTie]}</Chip>}
        {!isAlone && rows.some((row) => isWolf(row.target)) && <Chip tone="gold">{text.wholePack}</Chip>}
        {!isAlone && sure > 0 && <Chip>{text.sure(sure, mates.length + 1)}</Chip>}
        {task.cubDied && task.limit < 2 && <Chip>{text.sick}</Chip>}
        {chips}
      </Chips>
    </>
  );
}

interface TargetProps {
  tone: Tone;
  split?: boolean;
  title: string;
  status?: ReactNode;
  children: ReactNode;
}

function Target({ tone, split = false, title, status, children }: TargetProps) {
  return (
    <span className={split ? `wf-target ${tone} split` : `wf-target ${tone}`}>
      <small>{title}</small>
      <span className="wf-preys">{children}</span>
      {status && <strong>{status}</strong>}
    </span>
  );
}

/** With more wolves the rows stand in two columns. */
const ONE_COLUMN = 4;

interface PackListProps {
  members: PackMember[];
  names: string[];
  me: PlayerId;
  isBiting: boolean;
}

function PackList({ members, names, me, isBiting }: PackListProps) {
  const short = shortNames(names);
  const isAlone = members.length === 1;
  const bite = ({ isDead, targets }: PackMember) => {
    if (isDead) return <span className="wf-none">{text.dead}</span>;
    if (!isBiting) return <span />;
    if (targets === null) return <span className="wf-none">{text.rowWaiting}</span>;
    if (targets.length === 0) return <span className="wf-none">{text.rowNobody}</span>;
    return (
      <span className="wf-bite">
        {text.rowBite} <b>{targets.map((id) => short[id]).join(', ')}</b>
      </span>
    );
  };
  return (
    <span className="wf-pack">
      <span className="wf-title">
        <Icon name="wolf" />
        {text.pack}
        {!isAlone && isBiting && (
          <small>
            <Icon name="check" />
            {text.sureKey}
          </small>
        )}
      </span>
      {isAlone ? (
        <span className="wf-none">{text.alone}</span>
      ) : (
        <span className={members.length > ONE_COLUMN ? 'wf-rows two' : 'wf-rows'}>
          {members.map((member) => (
            <span key={member.id} className={['wf-row', member.id === me && 'me', member.isDead && 'dead'].filter(Boolean).join(' ')}>
              <SeatAvatar seat={member.id} />
              <b className="wf-name">{member.id === me ? text.me : short[member.id]}</b>
              {bite(member)}
              {isBiting && !member.isDead && (
                <span className={member.isSure ? 'wf-mark sure' : 'wf-mark'} role="img" aria-label={member.isSure ? text.isSure : text.isDraft}>
                  {member.isSure && <Icon name="check" />}
                </span>
              )}
            </span>
          ))}
        </span>
      )}
    </span>
  );
}
