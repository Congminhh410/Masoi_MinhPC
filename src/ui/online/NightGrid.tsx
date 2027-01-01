import { useCallback, useContext, useEffect, useLayoutEffect, useRef } from 'react';
import type { PlayerId, PublicPlayer } from '../../engine';
import { SeatAvatar } from '../Avatar';
import { ViewerContext, YouTag, useViewer } from '../Viewer';
import { Icon } from '../icons';
import { T } from '../text';
import { NO_MARK } from './nightTurn';
import type { TileMark, TileTag } from './nightTurn';

const text = T.online.night;

/** Free for labels on the right of a tile that has one. */
const LABEL_ROOM_PX = 50;
/** From a label to the border (3) and to the name (2). */
const LABEL_GAP_PX = 5;

interface NightGridProps {
  players: PublicPlayer[];
  /** Asked for living players only. */
  markOf(id: PlayerId): TileMark;
  /** Still readable, but deaf. */
  locked: boolean;
  /** Whether "nobody" is lit. Null: not offered. */
  none: boolean | null;
  onPick(id: PlayerId): void;
  onNone(): void;
}

/** The names of a night step, with labels for the eyes of the owner. A tile never changes its size. */
export function NightGrid({ players, markOf, locked, none, onPick, onNone }: NightGridProps) {
  const { sorted } = useViewer();
  const me = useContext(ViewerContext)?.seat;
  const grid = useRef<HTMLDivElement>(null);
  const ownName = useRef<HTMLSpanElement>(null);
  const own = players.find(({ id }) => id === me)?.name;
  const fit = useCallback(() => {
    fitLabels(grid.current!);
    if (ownName.current && own !== undefined) fitOwnName(ownName.current, own);
  }, [own]);
  // After every render: the labels may have changed.
  useLayoutEffect(fit);
  useEffect(() => {
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [fit]);

  return (
    <div ref={grid} className="ngrid">
      {sorted(players, ({ id }) => id).map(({ id, name, alive }) => {
        const { border, tags } = alive ? markOf(id) : NO_MARK;
        const title = id === me ? `${name} ${T.online.you}` : name;
        return (
          <button
            key={id}
            type="button"
            className={border ? `tile sel-${border}` : 'tile'}
            aria-pressed={border !== null}
            aria-disabled={locked}
            aria-label={[title, ...(alive ? tags.map(spoken) : [T.online.game.out])].join(', ')}
            disabled={!alive}
            onClick={() => !locked && onPick(id)}
          >
            <SeatAvatar seat={id} />
            <span className="who">
              <span className="nm">
                <span ref={id === me ? ownName : undefined}>{name}</span>
                <YouTag seat={id} />
              </span>
              {!alive && <span className="sub">{T.online.game.out}</span>}
            </span>
            {tags.map((tag) => (
              <span key={tag.corner} className={`tag ${tag.corner === 'top' ? 'tr' : 'br'} ${tag.color}`}>
                {tag.heart && <Icon name="heart" />}
                {tag.text}
              </span>
            ))}
          </button>
        );
      })}
      {none !== null && (
        <button
          type="button"
          className={none ? 'tile none sel-plain' : 'tile none'}
          aria-pressed={none}
          aria-disabled={locked}
          onClick={() => !locked && onNone()}
        >
          {text.none}
        </button>
      )}
    </div>
  );
}

const spoken = ({ heart, text: label }: TileTag) => (heart ? `${text.heart} ${label}` : label);

/** Only a labelled tile gives room from its name, and more of it to a wider label. */
function fitLabels(grid: HTMLElement): void {
  const tiles = [...grid.querySelectorAll<HTMLElement>('.tile')];
  const rooms = tiles.map((tile) => {
    const widths = [...tile.querySelectorAll<HTMLElement>('.tag')].map((tag) => tag.offsetWidth);
    return widths.length > 0 ? Math.max(LABEL_ROOM_PX, ...widths.map((width) => width + LABEL_GAP_PX)) : 0;
  });
  tiles.forEach((tile, i) => (tile.style.paddingRight = rooms[i] ? `${rooms[i]}px` : ''));
}

/** Shortens the own name until the tag behind it is inside the two lines. */
function fitOwnName(label: HTMLElement, name: string): void {
  const box = label.parentElement!;
  const letters = [...name];
  label.textContent = name;
  while (box.scrollHeight > box.clientHeight + 1 && letters.length > 1) {
    letters.pop();
    label.textContent = `${letters.join('').trimEnd()}…`;
  }
}
