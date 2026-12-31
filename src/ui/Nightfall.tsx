import { ROLES } from '../engine';
import type { NightRound, PublicView, RoleId } from '../engine';
import { Icon, ROLE_ICONS } from './icons';
import { T } from './text';

const text = T.night.fall;

const ACTORS: Record<NightRound, (keyof typeof text.acts)[]> = {
  thief: ['thief'],
  cupid: ['cupid'],
  main: ['guard', 'werewolf', 'seer', 'hunter'],
  witch: ['witch'],
};

/** The Wolf Cub may be the whole pack. */
const isInDeck = (roles: RoleId[], role: RoleId) => roles.includes(role) || (role === 'werewolf' && roles.includes('wolfCub'));

interface NightfallProps {
  view: Pick<PublicView, 'roles' | 'nightRound'>;
  /** Below a heading that says the title already. Otherwise one row. */
  large?: boolean;
}

/** Who acts in this night round, for everybody: from the deck only, so it tells nothing about the players. */
export function Nightfall({ view, large = false }: NightfallProps) {
  const roles = ACTORS[view.nightRound!.kind].filter((role) => isInDeck(view.roles, role));
  if (!large) {
    return (
      <div className={roles.length === 1 ? 'nightstrip single' : 'nightstrip'} role="group" aria-label={text.title}>
        <span className="ns-head">
          <Icon name="moon" />
          <b>{text.short}</b>
        </span>
        <ul>
          {roles.map((role) => (
            <li key={role}>
              <span>
                <Icon name={ROLE_ICONS[role]} />
                <b>{ROLES[role].name}</b>
              </span>{' '}
              <small>{text.shortActs[role]}</small>
            </li>
          ))}
        </ul>
      </div>
    );
  }
  return (
    <div className="nightfall large">
      <ul>
        {roles.map((role) => (
          <li key={role}>
            <Icon name={ROLE_ICONS[role]} />
            <div>
              <b>{ROLES[role].name}</b> <span>{text.acts[role]}</span>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
