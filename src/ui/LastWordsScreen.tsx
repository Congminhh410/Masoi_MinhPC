import { useState } from 'react';
import type { Action, ActionError, PlayerId, PrivateView, PublicView } from '../engine';
import { PublicMenu } from './PublicScreens';
import type { LeaveGame } from './PublicScreens';
import { RolesButton } from './RolesSheet';
import { DoneButton, Heading, LockScreen, Notice, PlayerGrid, Shell } from './components';
import { T, errorText } from './text';

const text = T.lastWords;

interface LastWordsScreenProps extends LeaveGame {
  view: PublicView;
  seat: PlayerId;
  mine: Extract<PrivateView, { kind: 'lastWords' }>;
  reopened: boolean;
  dispatch(action: Action): ActionError | null;
}

export function LastWordsScreen(props: LastWordsScreenProps) {
  const [locked, setLocked] = useState(true);
  const player = props.view.players[props.seat]!;
  // Only a Fool who lost the Mayor title takes this turn alive.
  const title = player.alive ? text.demotedTitle : text.title;
  if (locked) {
    return (
      <LockScreen
        title={title}
        menu={<PublicMenu view={props.view} onQuit={props.onQuit} onRestart={props.onRestart} />}
        name={player.name}
        reopened={props.reopened}
        onUnlock={() => setLocked(false)}
      />
    );
  }
  return <LastWordsTurn {...props} title={title} />;
}

function LastWordsTurn({ view, seat, mine, dispatch, title }: LastWordsScreenProps & { title: string }) {
  const [picked, setPicked] = useState<PlayerId | null>(null);
  const [heir, setHeir] = useState<PlayerId | null>(null);
  const [error, setError] = useState<ActionError | null>(null);

  const shot = mine.canShoot ? picked : null;
  const targets = view.players.filter(({ id }) => mine.targets.includes(id));
  const heirMissing = heir === null && mine.heirs.some((id) => id !== shot);
  const [heading, hint] = mine.canShoot ? text.hunter : text.idle;

  function pick(id: PlayerId) {
    setPicked(picked === id ? null : id);
    if (mine.canShoot && heir === id) setHeir(null);
  }

  return (
    <Shell
      title={title}
      menu={<RolesButton game={view} />}
      footer={
        <DoneButton
          minWait={view.timers.fakeWait}
          disabled={heirMissing}
          label={text.done}
          onDone={() => setError(dispatch({ type: 'lastWords', actorId: seat, shot, heir }))}
        />
      }
    >
      <Heading>{view.players[seat]!.name}</Heading>
      {mine.namesHeir && (
        <>
          <Notice kind="warn">{text.mayor}</Notice>
          <PlayerGrid
            players={targets}
            picked={heir === null ? [] : [heir]}
            onPick={setHeir}
            isDisabled={(id) => id === shot || !mine.heirs.includes(id)}
          />
        </>
      )}
      <div className="card info">
        <b>{heading}</b>
        <p>{hint}</p>
      </div>
      <PlayerGrid players={targets} picked={picked === null ? [] : [picked]} onPick={pick} />
      {error && <Notice kind="err">{errorText(error)}</Notice>}
    </Shell>
  );
}
