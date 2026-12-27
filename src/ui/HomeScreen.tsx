import type { OfflineStatus } from '../pwa';
import { WikiButton } from './InfoSheets';
import { Heading, Notice, Shell } from './components';
import { T } from './text';

interface HomeScreenProps {
  offline: { status: OfflineStatus; retry(): void };
  onNewGame(): void;
}

export function HomeScreen({ offline, onNewGame }: HomeScreenProps) {
  const text = T.home.offline;
  return (
    <Shell
      title={T.home.title}
      footer={
        <>
          <button type="button" className="primary" onClick={onNewGame}>
            {T.home.newGame}
          </button>
          <WikiButton label={T.home.wiki} />
        </>
      }
    >
      <div className="grow center">
        <Heading>{T.appName}</Heading>
        <p className="muted">{T.home.intro}</p>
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
