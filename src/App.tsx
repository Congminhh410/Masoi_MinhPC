import { useState } from 'react';
import type { ReactNode } from 'react';
import type { Rng } from './engine';
import { useGame } from './passplay/useGame';
import type { GameApi } from './passplay/useGame';
import { useOfflineStatus } from './pwa';
import { BallotScreen } from './ui/BallotScreen';
import { HomeScreen } from './ui/HomeScreen';
import { LastWordsScreen } from './ui/LastWordsScreen';
import { NightScreen } from './ui/NightScreen';
import { Dawn, Discussion, EndScreen, PollIntro, PollResult, RoundIntro } from './ui/PublicScreens';
import { RevealScreen } from './ui/RevealScreen';
import { SetupScreen, initialSetup, toConfig } from './ui/SetupScreen';

export function App({ rng = Math.random }: { rng?: Rng }) {
  const offline = useOfflineStatus();
  const game = useGame(rng);
  const [screen, setScreen] = useState<'home' | 'setup'>('home');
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
  return <HomeScreen offline={offline} onNewGame={() => setScreen('setup')} />;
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
    case 'reveal':
      return mine.kind === 'reveal' ? (
        <RevealScreen
          key={seat}
          name={view.players[seat]!.name}
          role={mine.role}
          index={seat}
          total={view.players.length}
          onDone={() => dispatch({ type: 'ready', actorId: seat })}
        />
      ) : null;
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
