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
  /** Below a heading that says the title already. */
  large?: boolean;
}

/** Who acts in this night round, for everybody: from the deck only, so it tells nothing about the players. */
export function Nightfall({ view, large = false }: NightfallProps) {
  const roles = ACTORS[view.nightRound!.kind].filter((role) => isInDeck(view.roles, role));
  return (
    <div className={large ? 'nightfall large' : 'nightfall'}>
      {!large && (
        <div className="nightfall-head">
          <Icon name="moon" />
          {text.title}
        </div>
      )}
      <ul className={roles.length === 1 ? 'one' : undefined}>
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
