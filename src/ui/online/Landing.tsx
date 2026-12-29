import { Logo } from '../Logo';
import { WikiButton } from '../InfoSheets';
import { Heading, Shell } from '../components';
import { T } from '../text';

interface LandingProps {
  onCreate(): void;
  onJoin(): void;
  onLocal(): void;
  onPractice(): void;
}

export function Landing({ onCreate, onJoin, onLocal, onPractice }: LandingProps) {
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
          <div className="footrow">
            <button type="button" className="small ghost" onClick={onPractice}>
              {T.practice.title}
            </button>
            <WikiButton label={T.home.wiki} small />
          </div>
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
