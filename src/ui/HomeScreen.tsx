import type { OfflineStatus } from '../pwa';
import { Logo } from './Logo';
import { WikiButton } from './InfoSheets';
import { Heading, Notice, Shell } from './components';
import { T } from './text';

interface HomeScreenProps {
  offline: { status: OfflineStatus; retry(): void };
  onNewGame(): void;
  /** Given when Online is available. Otherwise the screen says why it is not. */
  onBack?(): void;
  /** Given when no other screen offers it. */
  onPractice?(): void;
}

export function HomeScreen({ offline, onNewGame, onBack, onPractice }: HomeScreenProps) {
  const text = T.home.offline;
  return (
    <Shell
      title={T.home.title}
      menu={
        onBack && (
          <button type="button" className="small ghost" onClick={onBack}>
            {T.online.home}
          </button>
        )
      }
      footer={
        <>
          <button type="button" className="primary" onClick={onNewGame}>
            {T.home.newGame}
          </button>
          {onPractice && (
            <button type="button" onClick={onPractice}>
              {T.practice.title}
            </button>
          )}
          <WikiButton label={T.home.wiki} />
        </>
      }
    >
      <div className="grow center">
        <Logo className="hero" />
        <Heading>
          <span className="wordmark">{T.appName}</span>
        </Heading>
        <p className="muted">{T.home.intro}</p>
        {!onBack && <Notice kind="warn">{T.online.notConfigured}</Notice>}
        <div role="status">
          {offline.status === 'error' ? (
            <Notice kind="err">
              <b>{text.error}</b>
              <p>{text.hint}</p>
              <button type="button" className="small" onClick={offline.retry}>
                {T.home.retry}
              </button>
            </Notice>
          ) : (
            <Notice kind={offline.status === 'ready' ? 'ok' : ''}>{text[offline.status]}</Notice>
          )}
        </div>
      </div>
    </Shell>
  );
}
