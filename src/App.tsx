import { Suspense, lazy, useState } from 'react';
import type { ReactNode } from 'react';
import type { Rng } from './engine';
import { firebaseClient } from './online/client';
import { onlineConfig } from './online/config';
import { saveRoom, savedRoom } from './online/savedRoom';
import { useGame } from './passplay/useGame';
import type { GameApi } from './passplay/useGame';
import { useOfflineStatus } from './pwa';
import { AvatarContext } from './ui/Avatar';
import { DayScreen, SpeakerScreen, TableGallows, TableVerdict, TableVote } from './ui/DayScreen';
import { HomeScreen } from './ui/HomeScreen';
import { NightScreen } from './ui/NightScreen';
import { Dawn, EndScreen, PollResult, RoundIntro } from './ui/PublicScreens';
import type { LeaveGame } from './ui/PublicScreens';
import { SetupScreen, draftOf, initialSetup, toConfig } from './ui/SetupScreen';
import { SuccessorScreen } from './ui/SuccessorScreen';
import { AutoUpdate, UpdateProvider } from './ui/Update';
import { T } from './ui/text';
import { ViewerContext } from './ui/Viewer';
import { Landing } from './ui/online/Landing';
import type { OnlineAppProps, OnlineStart } from './ui/online/OnlineApp';
import { LoadFailed, Loading } from './ui/online/StatusScreen';
import type { PracticeAppProps } from './ui/practice/PracticeApp';

/** Separate files, loaded only by players who go online. */
const OnlineApp = lazy(() =>
  import('./ui/online/OnlineApp').then(
    (module) => ({ default: module.OnlineApp }),
    () => ({ default: ({ onExit }: OnlineAppProps) => <LoadFailed onExit={onExit} /> }),
  ),
);

/** Only for trying roles and rules alone, so it is a separate file as well. */
const PracticeApp = lazy(() =>
  import('./ui/practice/PracticeApp').then(
    (module) => ({ default: module.PracticeApp }),
    () => ({ default: ({ onExit }: PracticeAppProps) => <LoadFailed heading={T.practice.notLoaded} onExit={onExit} /> }),
  ),
);

const config = onlineConfig();
// The full test is written out each time, so that a build drops the local playtest.
const hasOnline = config !== null || (import.meta.env.DEV && import.meta.env.MODE === 'devroom');
const connect = () =>
  import.meta.env.DEV && import.meta.env.MODE === 'devroom'
    ? import('./online/devClient').then((module) => module.devClient())
    : firebaseClient(config!);

/** An invitation link wins over the room this device was in. */
function onlineStart(): OnlineStart | null {
  if (!hasOnline) return null;
  const saved = savedRoom();
  const invited = location.pathname === '/join' ? new URLSearchParams(location.search).get('room') : null;
  if (invited !== null && invited.toUpperCase() !== saved) return { screen: 'join', code: invited };
  return saved === null ? null : { screen: 'room', code: saved };
}

export function App(props: { rng?: Rng }) {
  return (
    <UpdateProvider>
      <Screens {...props} />
    </UpdateProvider>
  );
}

function Screens({ rng = Math.random }: { rng?: Rng }) {
  const offline = useOfflineStatus();
  const game = useGame(rng);
  const [online, setOnline] = useState(onlineStart);
  const [screen, setScreen] = useState<'landing' | 'home' | 'setup'>(hasOnline ? 'landing' : 'home');
  const [draft, setDraft] = useState(() => (game.restored ? draftOf(game.restored.config, game.avatars) : initialSetup()));
  const [restarted, setRestarted] = useState(false);
  const [practice, setPractice] = useState(false);
  function start() {
    // A reload must reopen the game that was played last.
    if (game.start(toConfig(draft), draft.avatars).length === 0) saveRoom(null);
  }

  if (practice) {
    return (
      <Suspense fallback={<Loading heading={T.practice.title} />}>
        <PracticeApp rng={rng} onExit={() => setPractice(false)} />
      </Suspense>
    );
  }
  // Before a reopened game: the players of the room are waiting.
  if (online) {
    return (
      <Suspense fallback={<Loading />}>
        <OnlineApp start={online} connect={connect} onExit={() => setOnline(null)} />
      </Suspense>
    );
  }
  if (game.view) {
    const leaveTo = (next: 'home' | 'setup') => () => {
      setScreen(next);
      setRestarted(next === 'setup');
      game.quit();
    };
    return (
      <AvatarContext value={game.avatars}>
        <GameScreen game={game} onReplay={start} onQuit={leaveTo('home')} onRestart={leaveTo('setup')} />
      </AvatarContext>
    );
  }
  if (screen === 'setup') {
    const back = () => {
      setScreen('home');
      setRestarted(false);
    };
    return <SetupScreen draft={draft} restarted={restarted} onChange={setDraft} onStart={start} onBack={back} />;
  }
  if (screen === 'landing') {
    return (
      <>
        <Landing
          onCreate={() => setOnline({ screen: 'create' })}
          onJoin={() => setOnline({ screen: 'join', code: '' })}
          onLocal={() => setScreen('home')}
          onPractice={() => setPractice(true)}
        />
        <AutoUpdate />
      </>
    );
  }
  return (
    <>
      <HomeScreen
        offline={offline}
        onNewGame={() => setScreen('setup')}
        onBack={hasOnline ? () => setScreen('landing') : undefined}
        onPractice={hasOnline ? undefined : () => setPractice(true)}
      />
      <AutoUpdate />
    </>
  );
}

interface AfterIntroProps {
  skip: boolean;
  intro(onNext: () => void): ReactNode;
  children: ReactNode;
}

/** Shows a public introduction once, then the private turns. Needs a new key per night round. */
function AfterIntro({ skip, intro, children }: AfterIntroProps) {
  const [started, setStarted] = useState(skip);
  return started ? children : intro(() => setStarted(true));
}

function GameScreen({ game, onReplay, onQuit, onRestart }: LeaveGame & { game: GameApi; onReplay(): void }) {
  const { dispatch, restored } = game;
  const reopened = restored !== null;
  const view = game.view!;
  // Private screens are keyed by seat: every turn starts locked and with empty state.
  const seat = game.seat ?? 0;
  const mine = game.privateFor(seat);
  const viewer = { seat, order: game.orders[seat]! };
  const leave = (from: 'dawn' | 'result') => () => void dispatch({ type: 'continue', actorId: 0, from });
  const exits = { onQuit, onRestart };

  switch (view.phase) {
    case 'night':
      return (
        <AfterIntro
          key={`night-${view.night}-${view.nightRound!.index}`}
          skip={reopened}
          intro={(onNext) => <RoundIntro view={view} onNext={onNext} {...exits} />}
        >
          {mine.kind === 'night' && (
            <ViewerContext value={viewer}>
              <NightScreen key={seat} view={view} seat={seat} mine={mine} reopened={reopened} dispatch={dispatch} {...exits} />
            </ViewerContext>
          )}
        </AfterIntro>
      );
    case 'dawn':
      return <Dawn view={view} onNext={leave('dawn')} {...exits} />;
    case 'lastWords':
      return <SpeakerScreen key={seat} view={view} dispatch={dispatch} {...exits} />;
    case 'successor':
      return mine.kind === 'successor' ? (
        <ViewerContext value={viewer}>
          <SuccessorScreen view={view} seat={seat} mine={mine} reopened={reopened} dispatch={dispatch} {...exits} />
        </ViewerContext>
      ) : null;
    case 'election':
      return <TableVote view={view} dispatch={dispatch} {...exits} />;
    case 'discussion':
    case 'vote':
      // One element for both phases, so that the clock survives the way to the vote and back.
      return <DayScreen key={view.night} view={view} dispatch={dispatch} restored={restored} {...exits} />;
    case 'gallows':
      return <TableGallows view={view} dispatch={dispatch} {...exits} />;
    case 'verdict':
      return <TableVerdict view={view} dispatch={dispatch} {...exits} />;
    case 'result':
      return <PollResult key={view.result!.stage} view={view} onNext={leave('result')} {...exits} />;
    case 'end':
      return <EndScreen view={view} onReplay={onReplay} {...exits} />;
  }
}
