import { useEffect, useState } from 'react';
import type { RoomClient } from '../../online/client';
import { saveRoom, savedRoom } from '../../online/savedRoom';
import { useRoom } from '../../online/useRoom';
import { APP_VERSION } from '../../version';
import { AutoUpdate, useUpdateCheck } from '../Update';
import { Notice } from '../components';
import { T } from '../text';
import { ConnectionContext, useConnection } from './Frame';
import { HostClaims } from './HostClaims';
import { CreateRoom, JoinRoom } from './JoinScreens';
import { HostLobby, PlayerLobby } from './Lobby';
import { OnlineGame } from './OnlineGame';
import { HomeButton, Loading, StatusScreen } from './StatusScreen';

const text = T.online.status;

export type OnlineStart = { screen: 'create' } | { screen: 'join'; code: string } | { screen: 'room'; code: string };

export interface OnlineAppProps {
  start: OnlineStart;
  connect(): Promise<RoomClient>;
  onExit(): void;
}

function Failed({ onRetry, onExit }: { onRetry(): void; onExit(): void }) {
  return (
    <StatusScreen
      heading={text.failed}
      footer={
        <>
          <button type="button" className="primary" onClick={onRetry}>
            {T.online.retry}
          </button>
          <HomeButton onExit={onExit} />
        </>
      }
    >
      <Notice kind="err">{text.failedHint}</Notice>
    </StatusScreen>
  );
}

/** Removes `/join?room=...`, so that a reload does not ask for the name again. */
function clearAddress() {
  if (location.pathname !== '/') history.replaceState(null, '', '/');
}

export function OnlineApp({ start, connect, onExit }: OnlineAppProps) {
  const [screen, setScreen] = useState(start);
  const [client, setClient] = useState<RoomClient | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    setFailed(false);
    connect().then(
      (connected) => current && setClient(connected),
      () => current && setFailed(true),
    );
    return () => {
      current = false;
    };
  }, [connect, attempt]);

  const exit = () => {
    clearAddress();
    onExit();
  };
  const enter = (code: string) => {
    saveRoom(code);
    clearAddress();
    setScreen({ screen: 'room', code });
  };
  if (failed) return <Failed onRetry={() => setAttempt(attempt + 1)} onExit={exit} />;
  if (!client) return <Loading />;
  switch (screen.screen) {
    case 'create':
      return <CreateRoom client={client} onEntered={enter} onExit={exit} />;
    case 'join':
      return <JoinRoom client={client} initialCode={screen.code} onEntered={enter} onExit={exit} />;
    case 'room':
      return <RoomScreen client={client} code={screen.code} onExit={exit} />;
  }
}

function RoomScreen({ client, code, onExit }: { client: RoomClient; code: string; onExit(): void }) {
  const state = useRoom(client, code);
  const { status, snapshot, presence, now } = state;
  const connection = useConnection(state.connected || status !== 'ready');
  const [leaving, setLeaving] = useState(false);
  const [hasPlayed, setHasPlayed] = useState(false);
  if (snapshot?.room.stage === 'game' && !hasPlayed) setHasPlayed(true);
  const over = status === 'gone' || status === 'kicked' || status === 'moved';

  useEffect(() => {
    if (over) saveRoom(null);
  }, [over]);

  const isLobby = snapshot?.room.stage === 'lobby';
  const told = snapshot?.room.players.find(({ pid }) => pid === snapshot.seat.pid)?.version;
  const isLive = status === 'ready' && state.connected;
  // The host cannot start while the version of somebody is not known.
  useEffect(() => {
    if (isLobby && isLive && told !== APP_VERSION) void client.send({ op: 'hello', code, version: APP_VERSION });
  }, [client, code, isLobby, isLive, told]);
  // On the way into the lobby, and when a phone comes back with another version: the start waits for the last one.
  const versions = new Set(snapshot?.room.players.flatMap(({ version }) => version ?? []));
  useUpdateCheck(isLobby && isLive ? [...versions].sort().join() : null);

  /** For good: this device does not come back by itself. */
  const forget = () => {
    saveRoom(null);
    onExit();
  };
  const leave = async () => {
    setLeaving(true);
    const reply = await client.send({ op: 'leave', code });
    if (reply.ok || reply.error === 'notFound') forget();
    else setLeaving(false);
    return reply;
  };

  if (leaving) return <Loading heading={text.leaving} />;
  if (over) {
    return (
      <StatusScreen heading={text[status]} footer={<HomeButton primary onExit={onExit} />}>
        <p>{text[`${status}Hint`]}</p>
      </StatusScreen>
    );
  }
  if (status === 'failed') return <Failed onRetry={state.retry} onExit={onExit} />;
  if (!snapshot) return <Loading heading={text.entering} hint={text.seatKept} />;

  const { room, seat } = snapshot;
  const isHost = room.hostPid === seat.pid;
  const Lobby = isHost ? HostLobby : PlayerLobby;
  return (
    <ConnectionContext value={connection}>
      {room.stage === 'lobby' ? (
        <Lobby client={client} room={room} pid={seat.pid} presence={presence} restarted={hasPlayed} onLeave={leave} />
      ) : (
        <OnlineGame client={client} room={room} seat={seat} presence={presence} now={now} onExit={forget} />
      )}
      {isHost && <HostClaims client={client} code={code} claims={seat.claims} />}
      {/* Only where a reload comes back to this room, and nothing is running. */}
      {isLobby && isLive && !leaving && savedRoom() === code && <AutoUpdate />}
    </ConnectionContext>
  );
}
