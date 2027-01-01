import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { MAX_PLAYERS, MIN_PLAYERS, rolesInGame, suggestRoles, validateSetup } from '../../engine';
import type { WolfTie } from '../../engine';
import type { Presence, RoomClient } from '../../online/client';
import { outdatedPids } from '../../online/protocol';
import type { LastGame, RoomSettings, RoomView } from '../../online/protocol';
import { APP_VERSION } from '../../version';
import { Avatar, AvatarContext } from '../Avatar';
import { LogList, WikiButton } from '../InfoSheets';
import { RolesButton } from '../RolesSheet';
import { RolesStep, RulesStep, WolfRules } from '../SetupScreen';
import type { SetupDraft } from '../SetupScreen';
import { Heading, Notice, Sheet } from '../components';
import { T, WINNER_TEXT, setupErrorText } from '../text';
import { Frame, Live, useRequest } from './Frame';
import { Qr } from './Qr';
import { roomLink, useShare } from './ShareCode';

const text = T.online.lobby;
const SAVE_DELAY_MS = 400;

interface LobbyProps {
  client: RoomClient;
  room: RoomView;
  pid: string;
  presence: Presence | null;
  /** The host dropped the game that this phone was in. */
  restarted: boolean;
  onLeave(): void;
}

function RestartedNotice() {
  return (
    <div className="card notice ok" role="status">
      {text.restarted}
    </div>
  );
}

/** Everything about the game that has just ended, for everybody. */
function LastGameCard({ game: { names, avatarIds, winner, log } }: { game: LastGame }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="card notice warn">
      <b>{text.lastGame(WINNER_TEXT[winner])}</b>
      <p className="muted">{text.lastGameHint}</p>
      <button type="button" onClick={() => setOpen(true)}>
        {text.lastLog}
      </button>
      {open && (
        <Sheet label={text.lastLogTitle} onClose={() => setOpen(false)}>
          <h2>{text.lastLogTitle}</h2>
          <AvatarContext value={avatarIds}>
            <LogList log={log} names={names} over />
          </AvatarContext>
        </Sheet>
      )}
    </div>
  );
}

function LobbyTitle({ room }: Pick<LobbyProps, 'room'>) {
  return (
    <>
      <b>{text.title}</b>
      <br />
      {text.people(room.players.length)}
    </>
  );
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
  /** Who has an older app. */
  outdated?: string[];
  /** Shown between the heading and the list. */
  children?: ReactNode;
}

function PlayerList({ room, pid, presence, onKick, outdated = [], children }: PlayerListProps) {
  return (
    <>
      <h2>{text.inRoom(room.players.length, MAX_PLAYERS)}</h2>
      {onKick && room.players.length < 2 && <Notice>{text.alone}</Notice>}
      {children}
      <ul className="plist">
        {room.players.map((player) => (
          <li key={player.pid}>
            <Avatar id={player.avatarId} />
            <div className="who">
              {player.name}
              <div className="tags">
                {player.pid === room.hostPid && <span className="badge warn">{T.online.host}</span>}
                {player.pid === pid && <span className="badge ok">{T.online.you}</span>}
                {player.bot && <span className="badge info">{T.online.bot}</span>}
                {outdated.includes(player.pid) && <span className="badge warn">{text.old}</span>}
                {!player.bot && presence && player.pid !== pid && presence[player.pid] !== true && (
                  <span className="badge dead">{T.online.offline}</span>
                )}
              </div>
            </div>
            {onKick && !player.bot && player.pid !== room.hostPid && (
              <Live>
                <button
                  type="button"
                  className="ghost"
                  aria-label={text.kickName(player.name)}
                  onClick={() => onKick(player)}
                >
                  ✕
                </button>
              </Live>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}

/** Sends the wanted number. The shown one comes back from the server. */
function BotStepper({ client, room }: Pick<LobbyProps, 'client' | 'room'>) {
  const { busy, notice, send } = useRequest(client);
  const count = room.players.filter((player) => player.bot).length;
  const button = (change: 1 | -1, label: string, disabled: boolean) => (
    <button
      type="button"
      aria-label={label}
      disabled={disabled || busy}
      onClick={() => void send({ op: 'bots', code: room.code, count: count + change })}
    >
      {change > 0 ? '+' : '−'}
    </button>
  );
  return (
    <Live>
      <div className="card">
        <div className="row">
          <b className="fill">{text.bots}</b>
          <div className="stepper" role="group" aria-label={text.bots}>
            {button(-1, text.lessBots, count === 0)}
            <b>{count}</b>
            {button(1, text.moreBots, room.players.length >= MAX_PLAYERS)}
          </div>
        </div>
        <p className="muted">{text.botsHint}</p>
        {notice}
      </div>
    </Live>
  );
}

function Invitation({ code }: { code: string }) {
  const [copied, setCopied] = useState<'ok' | 'failed' | null>(null);
  const link = roomLink(code);
  const { share, feedback } = useShare(code);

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
    <>
      <div className="invite">
        <Qr text={link} label={text.qr(code)} />
        <div>
          <p className="muted">{text.codeHint}</p>
          <button type="button" className="code" onClick={share}>
            {code}
          </button>
          <button type="button" className="small" onClick={copy}>
            {copied === 'ok' ? text.copied : text.copy}
          </button>
        </div>
      </div>
      {feedback}
      <p className="link center">{link}</p>
      <div role="alert">{copied === 'failed' && <Notice kind="err">{text.copyFailed}</Notice>}</div>
    </>
  );
}

interface SettingsProps {
  settings: RoomSettings;
  onChange(settings: RoomSettings): void;
}

/** The two parts of the rules form that only exist online. */
function RoomRules({ settings, onChange }: SettingsProps) {
  const toggle = (key: 'continueWithoutHost' | 'keepAwake' | 'nightWaitsForAll' | 'showNightLabels') => (
    <label className="switch">
      <input
        type="checkbox"
        checked={settings[key]}
        onChange={(event) => onChange({ ...settings, [key]: event.target.checked })}
      />
      {text[key]}
    </label>
  );
  const { rules } = settings;
  return (
    <>
      <p className="muted">{settings.nightWaitsForAll ? text.waitsTime : text.fullTime}</p>
      <WolfRules rules={rules} onChange={(next) => onChange({ ...settings, rules: next })}>
        <label>
          {text.wolfTie}
          <select
            value={rules.wolfMustBite ? 'random' : settings.wolfTie}
            disabled={rules.wolfMustBite}
            onChange={(event) => onChange({ ...settings, wolfTie: event.target.value as WolfTie })}
          >
            {Object.entries(text.wolfTieOptions).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </WolfRules>
      <div className="card">
        <h2>{text.room}</h2>
        {toggle('nightWaitsForAll')}
        <p className="muted">{text.waitsHint}</p>
        {toggle('showNightLabels')}
        {toggle('continueWithoutHost')}
        {toggle('keepAwake')}
      </div>
    </>
  );
}

export function HostLobby({ client, room, pid, presence, restarted, onLeave }: LobbyProps) {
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
    void send({ op: 'start', code, settings, version: APP_VERSION });
  }

  const counts = settings.counts ?? suggestRoles(players.length);
  const { rules, timers } = settings;
  const errors = validateSetup({ names: players.map((player) => player.name), counts, rules, timers });
  // The summary of the roles already tells this one.
  const shown = errors.filter((error) => tab !== 'roles' || error.code !== 'cardSum').map(setupErrorText);
  const missing = MIN_PLAYERS - players.length;
  // The server may not know the own version yet.
  const outdated = outdatedPids(players.map((player) => (player.pid === pid ? { ...player, version: APP_VERSION } : player)));
  const outdatedNames = players.filter((player) => outdated.includes(player.pid)).map(({ name }) => name);
  const draft: SetupDraft = { names: [], avatars: [], manualCounts: settings.counts, rules, timers };
  const onDraft = (next: SetupDraft) =>
    change({ ...settings, counts: next.manualCounts, rules: next.rules, timers: next.timers });
  const tabs = { players: text.players(players.length), roles: text.roles, rules: text.rules };

  return (
    // A new key per tab: it starts at the top, and a double tap on "Tiếp" does not start the game.
    <Frame
      key={tab}
      code={code}
      title={<LobbyTitle room={room} />}
      menu={
        <>
          <LeaveButton isHost onLeave={onLeave} />
          <RolesButton game={{ roles: rolesInGame(counts), rules }} ownPhone />
        </>
      }
      footer={
        tab === 'players' ? (
          <>
            {notice}
            <button type="button" className="primary" disabled={missing > 0} onClick={() => setTab('roles')}>
              {text.toRoles}
            </button>
            {missing > 0 && <p className="muted center">{text.missing(missing)}</p>}
          </>
        ) : (
          <>
            <div role="alert">
              {shown.length > 0 && (
                <Notice kind="err">
                  {shown.map((message) => (
                    <p key={message}>{message}</p>
                  ))}
                </Notice>
              )}
            </div>
            {notice}
            {outdated.length > 0 && (
              <Notice kind="warn">
                <b>{text.outdated(outdatedNames.join(', '))}</b>
                <p className="muted">{text.outdatedHint}</p>
              </Notice>
            )}
            <button type="button" className="primary" disabled={errors.length > 0 || outdated.length > 0 || busy} onClick={start}>
              {busy ? text.starting : text.start}
            </button>
          </>
        )
      }
    >
      {restarted && <RestartedNotice />}
      {room.lastGame && tab === 'players' && <LastGameCard game={room.lastGame} />}
      <div className="tabs" role="group" aria-label={text.tabs}>
        {(Object.keys(tabs) as (keyof typeof tabs)[]).map((id) => (
          <button key={id} type="button" className="small" aria-pressed={tab === id} onClick={() => setTab(id)}>
            {tabs[id]}
          </button>
        ))}
      </div>
      {tab === 'players' && (
        <>
          <Invitation code={code} />
          <PlayerList room={room} pid={pid} presence={presence} onKick={setKicking} outdated={outdated}>
            <BotStepper client={client} room={room} />
          </PlayerList>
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

export function PlayerLobby({ room, pid, presence, restarted, onLeave }: LobbyProps) {
  const { settings, players } = room;
  const { rules } = settings;
  const { night, discussion, vote } = settings.timers;
  const roles = rolesInGame(settings.counts ?? suggestRoles(players.length));
  return (
    <Frame
      code={room.code}
      title={<LobbyTitle room={room} />}
      menu={
        <>
          <LeaveButton isHost={false} onLeave={onLeave} />
          <RolesButton game={{ roles, rules }} ownPhone />
        </>
      }
      footer={<WikiButton label={T.home.wiki} />}
    >
      {restarted && <RestartedNotice />}
      {room.lastGame && <LastGameCard game={room.lastGame} />}
      <Heading>{text.hello(players.find((player) => player.pid === pid)?.name ?? '')}</Heading>
      <Notice kind="ok">{text.waiting}</Notice>
      <PlayerList room={room} pid={pid} presence={presence} />
      <div className="card">
        <b>{text.roomRules}</b>
        <p className="muted">
          {text.summary(night, discussion, vote, rules.wolfMustBite ? 'random' : settings.wolfTie)} {rules.mayor && text.withMayor}
        </p>
        {rules.wolfMustBite && <p className="muted">{text.withMustBite}</p>}
        {rules.wolfBiteWolf && <p className="muted">{text.withWolfBite}</p>}
        {rules.diseasedCub === 'cubOnly' && <p className="muted">{text.withCubOnly}</p>}
        {settings.nightWaitsForAll && <p className="muted">{text.withWait}</p>}
        {!settings.showNightLabels && <p className="muted">{text.withoutLabels}</p>}
      </div>
    </Frame>
  );
}
