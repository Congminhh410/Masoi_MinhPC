import { Logo } from '../Logo';
import { WikiButton } from '../InfoSheets';
import { Heading, Shell } from '../components';
import { T } from '../text';

export function Landing({ onCreate, onJoin, onLocal }: { onCreate(): void; onJoin(): void; onLocal(): void }) {
  return (
    <Shell
      title={T.appName}
      footer={
        <>
          <button type="button" className="primary" onClick={onCreate}>
            {T.online.create}
          </button>
          <div className="footrow">
            <button type="button" onClick={onJoin}>
              {T.online.join}
            </button>
            <button type="button" onClick={onLocal}>
              {T.online.local}
            </button>
          </div>
          <WikiButton label={T.home.wiki} small />
        </>
      }
    >
      <div className="grow center">
        <Logo className="hero" />
        <Heading>
          <span className="wordmark">{T.appName}</span>
        </Heading>
        <p className="muted">{T.online.intro}</p>
      </div>
    </Shell>
  );
}
