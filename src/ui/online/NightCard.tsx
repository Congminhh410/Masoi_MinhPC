import { ROLES } from '../../engine';
import type { NightChoice, NightTask, PlayerId } from '../../engine';
import { HoldToReveal } from '../components';
import { Icon, ROLE_ICONS } from '../icons';
import { T } from '../text';
import { Banner, CardCover, CardFace, CheckHero, Chip, Chips, Hero, LoverChip, LoverHero, Tile } from './CardFace';
import type { Tone } from './CardFace';
import { gameOf } from './OnlineGame';
import type { GameProps } from './OnlineGame';
import { WolfFace } from './WolfFace';
import type { Taps, TurnReading } from './nightTurn';

const text = T.online.card;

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

/** Role and everything private of a night step, only while held. The face covers the names and moves nothing. */
export function NightCard(props: NightCardProps) {
  const { room, seat } = props;
  const { name } = gameOf(room).players[seat.seat!]!;
  return (
    <div className="ncwrap">
      <HoldToReveal onSeen={() => undefined} cover={<CardCover night title={text.cover(name)} hint={text.holdNight} />}>
        <CardFace role={seat.role!}>
          <Body {...props} />
        </CardFace>
      </HoldToReveal>
    </div>
  );
}

function Body(props: NightCardProps) {
  const { room, seat, check, task, taps, reading, confirmed, changing, stored, packChanged } = props;
  const { players, nightRound, rules } = gameOf(room);
  const name = (id: PlayerId) => players[id]!.name;
  // The stored choice may differ from the taps: a missing one was drawn.
  const choice = confirmed && stored ? stored : reading.choice;
  const lover = seat.loverId === null ? null : name(seat.loverId);
  const isIdleLover = task.kind === 'idle' && lover !== null && !check;
  /** Chips that any role may have. `counts`: ignored names matter now. */
  const common = (counts = true) => (
    <>
      {'isNew' in task && task.isNew && <Chip tone="gold">{text.isNew}</Chip>}
      {changing && !confirmed && !packChanged && <Chip tone="gold">{text.oldChoice[stored ? 'kept' : 'lost']}</Chip>}
      {counts && reading.ignored.length > 0 && <Chip tone="gold">{text.ignored(reading.ignored.map(name).join(', '))}</Chip>}
      {lover !== null && !isIdleLover && <LoverChip name={lover} />}
    </>
  );
  const problem = reading.problem && <Banner tone="red">{text.problems[reading.problem]}</Banner>;

  /** For a role that points at one name. */
  const pick = (target: PlayerId | null, tone: Tone, texts: { ask: string; picked: string; none: string }, tag?: string) => {
    if (target !== null) {
      return (
        <Hero tone={tone} label={texts.picked} face={target} tag={tag}>
          {name(target)}
        </Hero>
      );
    }
    // Nobody was chosen on purpose, or it is too late to choose.
    const isNobody = confirmed || taps.none;
    return (
      <Hero tone={isNobody ? 'grey' : 'gold'} label={isNobody ? text.counts : texts.ask}>
        {isNobody ? texts.none : text.tapName}
      </Hero>
    );
  };

  switch (task.kind) {
    case 'idle': {
      const isWitchWaiting = nightRound!.kind === 'main' && (seat.potions?.heal || seat.potions?.poison);
      const tap = nightRound!.kind === 'thief' ? text.tapSpare : text.tapLikeAll;
      let hero = <Hero tone="grey">{text.idle}</Hero>;
      if (check) hero = <CheckHero check={check} label={text.checked} name={name(check.id)} />;
      else if (isWitchWaiting) {
        hero = (
          <Hero tone="grey" label={text.witchWait[0]}>
            {text.witchWait[1]}
          </Hero>
        );
      } else if (lover !== null) hero = <LoverHero name={lover} />;
      return (
        <>
          {hero}
          <Chips>
            {!confirmed && <Chip tone="gold">{isWitchWaiting ? text.witchWaitTap : tap}</Chip>}
            {isWitchWaiting && lover !== null && !check ? <LoverChip name={lover} /> : null}
            {common(false)}
          </Chips>
        </>
      );
    }

    case 'thief': {
      const card = choice?.kind === 'thief' ? choice.card : null;
      return (
        <>
          <span className="kf-potions tall">
            {task.cards.map((role, index) => (
              <Tile
                key={index}
                title={card === index ? text.sparePicked(index) : text.spare(index)}
                tone={ROLES[role].team === 'wolf' ? 'red' : card === index ? 'gold' : undefined}
              >
                <Icon name={ROLE_ICONS[role]} />
                {ROLES[role].name}
              </Tile>
            ))}
          </span>
          <Chips>
            <Chip tone={task.forced ? 'gold' : undefined}>{task.forced ? text.thiefForced : text.thiefKeep}</Chip>
            {common()}
          </Chips>
        </>
      );
    }

    case 'cupid': {
      const [first, second] = choice?.kind === 'cupid' ? choice.pair : taps.picks;
      const slot = (id: PlayerId | undefined) => (id === undefined ? '?' : name(id));
      return (
        <>
          <Hero tone="blue" label={text.cupid}>
            {slot(first)} <Icon name="heart" /> {slot(second)}
          </Hero>
          <Chips>
            {!confirmed &&
              text.cupidHints.map((hint, i) => (
                <Chip key={hint} tone={i === 0 && second === undefined ? 'gold' : undefined}>
                  {hint}
                </Chip>
              ))}
            {common()}
          </Chips>
        </>
      );
    }

    case 'guard':
      return (
        <>
          {problem}
          {pick(choice?.kind === 'guard' ? choice.target : null, 'green', {
            ask: text.guard,
            picked: text.guardPick,
            none: text.guardNone,
          })}
          <Chips>
            {task.lastGuarded !== null && (
              <Chip>
                {text.lastNight} <s>{name(task.lastGuarded)}</s>
              </Chip>
            )}
            {common()}
          </Chips>
        </>
      );

    case 'hunter':
      return (
        <>
          {problem}
          {pick(choice?.kind === 'hunter' ? choice.target : null, 'red', {
            ask: text.hunter,
            picked: text.hunterPick,
            none: text.hunterNone,
          })}
          <Chips>
            <Chip>{text.hunterHint}</Chip>
            {common()}
          </Chips>
        </>
      );

    case 'seer':
      return (
        <>
          {problem}
          {task.inspected ? (
            <CheckHero check={task.inspected} label={text.checked} name={name(task.inspected.id)} />
          ) : (
            pick(reading.inspect, 'gold', { ask: text.seer, picked: text.seerPick, none: text.seerNone }, text.seerConfirm)
          )}
          <Chips>
            {task.inspected && <Chip tone="gold">{text.seerLocked}</Chip>}
            {common(!task.inspected)}
          </Chips>
        </>
      );

    case 'wolf':
      return (
        <WolfFace
          room={room}
          seat={seat}
          task={task}
          mine={choice?.kind === 'wolf' ? choice.targets : null}
          confirmed={confirmed}
          changing={changing}
          packChanged={packChanged}
          problem={problem}
          chips={common(task.limit > 0)}
        />
      );

    case 'witch': {
      const { victims, victimHidden, healable, healLeft, poisonLeft } = task;
      const { heal, poison } = choice?.kind === 'witch' ? choice : { heal: null, poison: null };
      const isSelfBarred = healLeft && victims.includes(seat.seat!) && !healable.includes(seat.seat!);
      let healHint: string = text.unused;
      if (!healLeft) healHint = text.used;
      else if (!confirmed && healable.length > 0) healHint = text.healTap;
      let poisonHint: string = text.unused;
      if (!poisonLeft) poisonHint = text.used;
      else if (!confirmed && taps.star) poisonHint = text.tapName;
      else if (!confirmed) poisonHint = taps.picks.length > 0 ? text.needsStar : text.poisonTap;
      return (
        <>
          {problem}
          {/* A button cannot be locked for these, a neighbour would see it: the card says so instead. */}
          {taps.moon > 0 && heal === null && reading.problem !== 'samePlayer' && <Banner tone="gold">{text.moonIdle}</Banner>}
          {taps.star && !poisonLeft && <Banner tone="gold">{text.starIdle}</Banner>}
          <Hero tone={victims.length > 0 ? 'red' : 'grey'} label={text.victims}>
            {victims.map(name).join(', ') || (victimHidden ? text.victimHidden : text.nobody)}
          </Hero>
          <span className="kf-potions">
            <Tile title={text.heal} used={!healLeft} tone={heal === null ? undefined : 'green'}>
              {heal === null ? healHint : name(heal)}
            </Tile>
            <Tile title={text.poison} used={!poisonLeft} tone={poison === null ? undefined : 'red'}>
              {poison === null ? poisonHint : name(poison)}
            </Tile>
          </span>
          <Chips>
            {healLeft && poisonLeft && !rules.witchBothPotions && <Chip>{text.onePotion}</Chip>}
            {!confirmed && healable.length > 1 && <Chip>{text.secondVictim}</Chip>}
            {!confirmed && <Chip>{healLeft || poisonLeft ? text.noPotion : text.tapLikeAll}</Chip>}
            {isSelfBarred && <Chip tone="gold">{text.noSelfHeal}</Chip>}
            {common(taps.star && poisonLeft)}
          </Chips>
        </>
      );
    }
  }
}
