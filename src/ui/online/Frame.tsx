import { createContext, useContext, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { ClientReply, RoomClient } from '../../online/client';
import type { RoomRequest } from '../../online/protocol';
import { Notice, Shell } from '../components';
import { T, requestErrorText } from '../text';
import { CodeChip } from './ShareCode';

const BACK_NOTICE_MS = 2500;

export type Connection = 'ok' | 'lost' | 'back';
export const ConnectionContext = createContext<Connection>('ok');

export function useConnection(connected: boolean): Connection {
  const [state, setState] = useState<Connection>('ok');
  const wasLost = useRef(false);
  useEffect(() => {
    if (!connected) {
      wasLost.current = true;
      setState('lost');
      return;
    }
    if (!wasLost.current) return;
    wasLost.current = false;
    setState('back');
    const timer = setTimeout(() => setState('ok'), BACK_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [connected]);
  return state;
}

/** What a player chooses or confirms: locked without a connection and while the game is paused. */
export function Choices({ paused, children }: { paused: boolean; children: ReactNode }) {
  const lost = useContext(ConnectionContext) === 'lost';
  return (
    <fieldset className="live" disabled={lost || paused}>
      {children}
    </fieldset>
  );
}

/** Buttons that need the server. The secret card stays outside, so it works without a connection. */
export function Live({ children }: { children: ReactNode }) {
  return <Choices paused={false}>{children}</Choices>;
}

interface FrameProps {
  /** Of the room. Empty in a practice game. */
  code: string;
  title: ReactNode;
  menu?: ReactNode;
  /** Shown below the message about the connection. */
  banner?: ReactNode;
  /** Shown above `footer` and not locked without a connection. */
  ownFooter?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
}

/** Screen inside a room: tells when the connection is lost. */
export function Frame({ code, title, menu, banner, ownFooter, footer, children }: FrameProps) {
  const connection = useContext(ConnectionContext);
  return (
    <Shell
      title={title}
      brand={code ? <CodeChip code={code} /> : undefined}
      menu={menu}
      banner={
        <>
          {connection !== 'ok' && (
            <div className={connection === 'back' ? 'net back' : 'net'} role="status">
              {connection === 'back' ? T.online.status.back : T.online.status.lost}
            </div>
          )}
          {banner}
        </>
      }
      footer={
        (ownFooter || footer) && (
          <>
            {ownFooter}
            {footer && <Live>{footer}</Live>}
          </>
        )
      }
    >
      {children}
    </Shell>
  );
}

type Refusal = Extract<ClientReply, { ok: false }>;

/**
 * Sends one request at a time and keeps the last refusal to show, in the words of `toText`.
 * `isHandled` may show a refusal in another way.
 */
export function useRequest(client: RoomClient, toText = requestErrorText, isHandled?: (error: Refusal['error']) => boolean) {
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function send(request: RoomRequest): Promise<boolean> {
    if (busy) return false;
    setBusy(true);
    setRefusal(null);
    const reply = await client.send(request);
    // The next step may already have replaced this screen.
    if (!mounted.current) return reply.ok;
    setBusy(false);
    if (!reply.ok && !isHandled?.(reply.error)) setRefusal(reply);
    return reply.ok;
  }

  const notice = (
    <div role="alert">{refusal && <Notice kind="err">{toText(refusal.error)}</Notice>}</div>
  );
  return { busy, notice, send };
}
