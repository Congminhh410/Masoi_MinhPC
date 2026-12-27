import type { ReactNode } from 'react';
import { Heading, Notice, Shell } from '../components';
import { T } from '../text';

const text = T.online;

interface StatusScreenProps {
  title?: string;
  heading: string;
  children?: ReactNode;
  footer?: ReactNode;
}

export function StatusScreen({ title = T.appName, heading, children, footer }: StatusScreenProps) {
  return (
    <Shell title={title} footer={footer}>
      <div className="grow center">
        <Heading>{heading}</Heading>
        {children}
      </div>
    </Shell>
  );
}

export function Loading({ heading = text.status.connecting, hint }: { heading?: string; hint?: string }) {
  return (
    <StatusScreen heading={heading}>
      <div className="spin" aria-hidden="true" />
      <p className="muted" role="status">
        {hint}
      </p>
    </StatusScreen>
  );
}

export function HomeButton({ onExit, primary = false }: { onExit(): void; primary?: boolean }) {
  return (
    <button type="button" className={primary ? 'primary' : 'ghost'} onClick={onExit}>
      {text.toHome}
    </button>
  );
}

/** The online part of the app could not be downloaded. */
export function LoadFailed({ onExit }: { onExit(): void }) {
  return (
    <StatusScreen heading={text.status.notLoaded} footer={<HomeButton primary onExit={onExit} />}>
      <Notice kind="err">{text.status.notLoadedHint}</Notice>
    </StatusScreen>
  );
}
