import { Suspense, lazy, useState } from 'react';
import type { ReactNode } from 'react';
import type { Rng } from './engine';
import { firebaseClient } from './online/client';
import { onlineConfig } from './online/config';
import { savedRoom } from './online/savedRoom';
import { useGame } from './passplay/useGame';
import type { GameApi } from './passplay/useGame';
import { useOfflineStatus } from './pwa';
import { BallotScreen } from './ui/BallotScreen';
import { HomeScreen } from './ui/HomeScreen';
import { LastWordsScreen } from './ui/LastWordsScreen';
import { NightScreen } from './ui/NightScreen';
import { Dawn, Discussion, EndScreen, PollIntro, PollResult, RoundIntro } from './ui/PublicScreens';
import { SetupScreen, initialSetup, toConfig } from './ui/SetupScreen';
import { Landing } from './ui/online/Landing';
import type { OnlineAppProps, OnlineStart } from './ui/online/OnlineApp';
import { LoadFailed, Loading } from './ui/online/StatusScreen';

/** Separate files, loaded only by players who go online. */
const OnlineApp = lazy(() =>
  import('./ui/online/OnlineApp').then(
    (module) => ({ default: module.OnlineApp }),
    () => ({ default: ({ onExit }: OnlineAppProps) => <LoadFailed onExit={onExit} /> }),
  ),
);

const config = onlineConfig();
const connect = () => firebaseClient(config!);

/** An invitation link wins over the room this device was in. */
function onlineStart(): OnlineStart | null {
  if (!config) return null;
  const saved = savedRoom();
  const invited = location.pathname === '/join' ? new URLSearchParams(location.search).get('room') : null;
  if (invited !== null && invited.toUpperCase() !== saved) return { screen: 'join', code: invited };
  return saved === null ? null : { screen: 'room', code: saved };
}

export function App({ rng = Math.random }: { rng?: Rng }) {
  const offline = useOfflineStatus();
  const game = useGame(rng);
  const [online, setOnline] = useState(onlineStart);
  const [screen, setScreen] = useState<'landing' | 'home' | 'setup'>(config ? 'landing' : 'home');
  const [draft, setDraft] = useState(initialSetup);
  const start = () => void game.start(toConfig(draft));

  if (game.view) {
    const quit = () => {
      setScreen('home');
      game.quit();
    };
    return <GameScreen game={game} onReplay={start} onQuit={quit} />;
  }
  if (screen === 'setup') {
    return <SetupScreen draft={draft} onChange={setDraft} onStart={start} onBack={() => setScreen('home')} />;
  }
  if (online) {
    return (
      <Suspense fallback={<Loading />}>
        <OnlineApp start={online} connect={connect} onExit={() => setOnline(null)} />
      </Suspense>
    );
  }
  if (screen === 'landing') {
    return (
      <Landing
        onCreate={() => setOnline({ screen: 'create' })}
        onJoin={() => setOnline({ screen: 'join', code: '' })}
        onLocal={() => setScreen('home')}
      />
    );
  }
  return (
    <HomeScreen
      offline={offline}
      onNewGame={() => setScreen('setup')}
      onBack={config ? () => setScreen('landing') : undefined}
    />
  );
}

/** Shows a public introduction once, then the private turns. Needs a new key per round. */
function AfterIntro({ intro, children }: { intro(onNext: () => void): ReactNode; children: ReactNode }) {
  const [started, setStarted] = useState(false);
  return started ? children : intro(() => setStarted(true));
}

function GameScreen({ game, onReplay, onQuit }: { game: GameApi; onReplay(): void; onQuit(): void }) {
  const { dispatch } = game;
  const view = game.view!;
  // Private screens are keyed by seat: every turn starts locked and with empty state.
  const seat = game.seat ?? 0;
  const mine = game.privateFor(seat);
  const leave = (from: 'dawn' | 'discussion' | 'result') => () => void dispatch({ type: 'continue', actorId: 0, from });

  switch (view.phase) {
    case 'night':
      return (
        <AfterIntro
          key={`night-${view.night}-${view.nightRound!.index}`}
          intro={(onNext) => <RoundIntro view={view} onNext={onNext} onQuit={onQuit} />}
        >
          {mine.kind === 'night' && <NightScreen key={seat} view={view} seat={seat} mine={mine} dispatch={dispatch} />}
        </AfterIntro>
      );
    case 'dawn':
      return <Dawn view={view} onNext={leave('dawn')} onQuit={onQuit} />;
    case 'lastWords':
      return mine.kind === 'lastWords' ? (
        <LastWordsScreen key={seat} view={view} seat={seat} mine={mine} dispatch={dispatch} />
      ) : null;
    case 'election':
    case 'vote':
      return (
        <AfterIntro
          key={`${view.phase}-${view.poll!.round}`}
          intro={(onNext) => <PollIntro view={view} onNext={onNext} onQuit={onQuit} />}
        >
          {mine.kind === 'ballot' && <BallotScreen key={seat} view={view} seat={seat} mine={mine} dispatch={dispatch} />}
        </AfterIntro>
      );
    case 'discussion':
      return <Discussion view={view} onNext={leave('discussion')} onQuit={onQuit} />;
    case 'result':
      return <PollResult view={view} onNext={leave('result')} onQuit={onQuit} />;
    case 'end':
      return <EndScreen view={view} onReplay={onReplay} onQuit={onQuit} />;
  }
}
