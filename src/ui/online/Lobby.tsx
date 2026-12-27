import { useEffect, useRef, useState } from 'react';
import { MAX_PLAYERS, rolesInGame, suggestRoles, validateSetup } from '../../engine';
import type { WolfTie } from '../../engine';
import type { Presence, RoomClient } from '../../online/client';
import type { RoomSettings, RoomView } from '../../online/protocol';
import { WikiButton } from '../InfoSheets';
import { RolesButton } from '../RolesSheet';
import { RolesStep, RulesStep } from '../SetupScreen';
import type { SetupDraft } from '../SetupScreen';
import { Heading, Notice, Sheet } from '../components';
import { T, setupErrorText } from '../text';
import { Frame, Live, useRequest } from './Frame';
import { Qr } from './Qr';

const text = T.online.lobby;
const SAVE_DELAY_MS = 400;

interface LobbyProps {
  client: RoomClient;
  room: RoomView;
  pid: string;
  presence: Presence | null;
  onLeave(): void;
}

function LeaveButton({ isHost, onLeave }: { isHost: boolean; onLeave(): void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="small ghost" onClick={() => setOpen(true)}>
        {text.leave}
      </button>
      {open && (
        <Sheet label={text.leaveTitle} onClose={() => setOpen(false)}>
          <h2>{text.leaveTitle}</h2>
          <p>{isHost ? text.leaveHost : text.leavePlayer}</p>
          <button type="button" onClick={onLeave}>
            {text.leaveConfirm}
          </button>
        </Sheet>
      )}
    </>
  );
}

interface PlayerListProps extends Pick<LobbyProps, 'room' | 'pid' | 'presence'> {
  onKick?(player: RoomView['players'][number]): void;
}

function PlayerList({ room, pid, presence, onKick }: PlayerListProps) {
  return (
    <>
      <h2>{text.inRoom(room.players.length, MAX_PLAYERS)}</h2>
      {onKick && room.players.length < 2 && <Notice>{text.alone}</Notice>}
      <ul className="plist">
        {room.players.map((player) => (
          <li key={player.pid}>
            <span className="fill">{player.name}</span>
            {player.pid === room.hostPid && <span className="badge warn">{T.online.host}</span>}
            {player.pid === pid && <span className="badge ok">{T.online.you}</span>}
            {presence && player.pid !== pid && presence[player.pid] !== true && (
              <span className="badge dead">{T.online.offline}</span>
            )}
            {onKick && player.pid !== room.hostPid && (
              <Live>
                <button
                  type="button"
                  className="small ghost"
                  aria-label={text.kickName(player.name)}
                  onClick={() => onKick(player)}
                >
                  {text.kick}
                </button>
              </Live>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}

function Invitation({ code }: { code: string }) {
  const [copied, setCopied] = useState<'ok' | 'failed' | null>(null);
  const link = `${location.origin}/join?room=${code}`;

  async function copy() {
    try {
      // Missing on plain http.
      await navigator.clipboard.writeText(link);
      setCopied('ok');
    } catch {
      setCopied('failed');
    }
  }

  return (
    <div className="grow center">
      <p className="muted">{text.scan}</p>
      <Qr text={link} label={text.qr(code)} />
      <p className="muted">{T.online.form.code}</p>
      <div className="code">{code}</div>
      <p className="link">{link}</p>
      <button type="button" className="small" onClick={copy}>
        {copied === 'ok' ? text.copied : text.copy}
      </button>
      <div role="alert">{copied === 'failed' && <Notice kind="err">{text.copyFailed}</Notice>}</div>
    </div>
  );
}

interface SettingsProps {
  settings: RoomSettings;
  onChange(settings: RoomSettings): void;
}

/** The two parts of the rules form that only exist online. */
function RoomRules({ settings, onChange }: SettingsProps) {
  const toggle = (key: 'continueWithoutHost' | 'keepAwake') => (
    <label className="switch">
      <input
        type="checkbox"
        checked={settings[key]}
        onChange={(event) => onChange({ ...settings, [key]: event.target.checked })}
      />
      {text[key]}
    </label>
  );
  return (
    <>
      <p className="muted">{text.fullTime}</p>
      <div className="card">
        <h2>{text.wolves}</h2>
        <label>
          {text.wolfTie}
          <select
            value={settings.wolfTie}
            onChange={(event) => onChange({ ...settings, wolfTie: event.target.value as WolfTie })}
          >
            {Object.entries(text.wolfTieOptions).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="card">
        <h2>{text.room}</h2>
        {toggle('continueWithoutHost')}
        {toggle('keepAwake')}
      </div>
    </>
  );
}

export function HostLobby({ client, room, pid, presence, onLeave }: LobbyProps) {
  const { code, players } = room;
  const [tab, setTab] = useState<'players' | 'roles' | 'rules'>('players');
  const [settings, setSettings] = useState(room.settings);
  const [kicking, setKicking] = useState<RoomView['players'][number] | null>(null);
  const saving = useRef<ReturnType<typeof setTimeout>>(undefined);
  const { busy, notice, send } = useRequest(client);
  useEffect(() => () => clearTimeout(saving.current), []);

  function change(next: RoomSettings) {
    setSettings(next);
    clearTimeout(saving.current);
    // Only informs the others: the start request carries the settings again.
    saving.current = setTimeout(() => void client.send({ op: 'settings', code, settings: next }), SAVE_DELAY_MS);
  }

  function start() {
    clearTimeout(saving.current);
    void send({ op: 'start', code, settings });
  }

  const counts = settings.counts ?? suggestRoles(players.length);
  const { rules, timers } = settings;
  const errors = validateSetup({ names: players.map((player) => player.name), counts, rules, timers }).map(setupErrorText);
  const draft: SetupDraft = { names: [], manualCounts: settings.counts, rules, timers };
  const onDraft = (next: SetupDraft) =>
    change({ ...settings, counts: next.manualCounts, rules: next.rules, timers: next.timers });
  const tabs = { players: text.players(players.length), roles: text.roles, rules: text.rules };

  return (
    <Frame
      title={text.title(code)}
      menu={
        <>
          <LeaveButton isHost onLeave={onLeave} />
          <RolesButton game={{ roles: rolesInGame(counts), rules }} />
        </>
      }
      footer={
        <>
          <div role="alert">
            {errors.length > 0 && (
              <Notice kind="err">
                {errors.map((message) => (
                  <p key={message}>{message}</p>
                ))}
              </Notice>
            )}
          </div>
          {notice}
          <button type="button" className="primary" disabled={errors.length > 0 || busy} onClick={start}>
            {busy ? text.starting : text.start}
          </button>
        </>
      }
    >
      <div className="row" role="group" aria-label={text.tabs}>
        {(Object.keys(tabs) as (keyof typeof tabs)[]).map((id) => (
          <button key={id} type="button" className="small fill" aria-pressed={tab === id} onClick={() => setTab(id)}>
            {tabs[id]}
          </button>
        ))}
      </div>
      {tab === 'players' && (
        <>
          <Invitation code={code} />
          <PlayerList room={room} pid={pid} presence={presence} onKick={setKicking} />
        </>
      )}
      {tab === 'roles' && <RolesStep draft={draft} playerCount={players.length} counts={counts} onChange={onDraft} />}
      {tab === 'rules' && (
        <RulesStep draft={draft} hiddenTimer="fakeWait" onChange={onDraft} extra={<RoomRules settings={settings} onChange={change} />} />
      )}
      {kicking && (
        <Sheet label={text.kickTitle(kicking.name)} onClose={() => setKicking(null)}>
          <h2>{text.kickTitle(kicking.name)}</h2>
          <p>{text.kickBody}</p>
          <button
            type="button"
            onClick={() => {
              setKicking(null);
              void send({ op: 'kick', code, pid: kicking.pid });
            }}
          >
            {text.kick}
          </button>
        </Sheet>
      )}
    </Frame>
  );
}

export function PlayerLobby({ room, pid, presence, onLeave }: LobbyProps) {
  const { settings, players } = room;
  const { night, discussion, vote } = settings.timers;
  const roles = rolesInGame(settings.counts ?? suggestRoles(players.length));
  return (
    <Frame
      title={text.title(room.code)}
      menu={
        <>
          <LeaveButton isHost={false} onLeave={onLeave} />
          <RolesButton game={{ roles, rules: settings.rules }} />
        </>
      }
      footer={<WikiButton label={T.home.wiki} />}
    >
      <Heading>{text.hello(players.find((player) => player.pid === pid)?.name ?? '')}</Heading>
      <Notice kind="ok">{text.waiting}</Notice>
      <PlayerList room={room} pid={pid} presence={presence} />
      <div className="card">
        <b>{text.roomRules}</b>
        <p className="muted">
          {text.summary(night, discussion, vote, settings.wolfTie)} {settings.rules.mayor && text.withMayor}
        </p>
      </div>
    </Frame>
  );
}
