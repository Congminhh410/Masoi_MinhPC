import { useState } from 'react';
import type { Action, ActionError, PlayerId, PrivateView, PublicView } from '../engine';
import { PublicMenu } from './PublicScreens';
import type { LeaveGame } from './PublicScreens';
import { RolesButton } from './RolesSheet';
import { Heading, LockScreen, Notice, PlayerGrid, ScrollList, Shell } from './components';
import { T, errorText } from './text';

const text = T.successor;

interface SuccessorScreenProps extends LeaveGame {
  view: PublicView;
  /** The former Mayor. */
  seat: PlayerId;
  mine: Extract<PrivateView, { kind: 'successor' }>;
  reopened: boolean;
  dispatch(action: Action): ActionError | null;
}

export function SuccessorScreen({ view, seat, mine, reopened, dispatch, onQuit, onRestart }: SuccessorScreenProps) {
  const [locked, setLocked] = useState(true);
  const [picked, setPicked] = useState<PlayerId | null>(null);
  const [error, setError] = useState<ActionError | null>(null);
  const title = text.title(view.night);
  if (locked) {
    return (
      <LockScreen
        title={title}
        seat={seat}
        menu={<PublicMenu view={view} onQuit={onQuit} onRestart={onRestart} />}
        name={view.players[seat]!.name}
        reopened={reopened}
        onUnlock={() => setLocked(false)}
      />
    );
  }
  return (
    <Shell
      key="turn"
      title={title}
      menu={<RolesButton game={view} />}
      footer={
        <button
          type="button"
          className="primary"
          disabled={picked === null}
          onClick={() => setError(dispatch({ type: 'heir', actorId: seat, target: picked }))}
        >
          {picked === null ? text.pickOne : text.give(view.players[picked]!.name)}
        </button>
      }
    >
      <Heading>{text.choose}</Heading>
      <p className="muted">{text.hint}</p>
      <ScrollList>
        <PlayerGrid
          players={mine.heirs.map((id) => view.players[id]!)}
          picked={picked === null ? [] : [picked]}
          onPick={(id) => setPicked(picked === id ? null : id)}
        />
      </ScrollList>
      {error && <Notice kind="err">{errorText(error)}</Notice>}
    </Shell>
  );
}
