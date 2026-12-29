import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { roomView, seatView } from '../../../server/views';
import { ROLES, ROLE_IDS, isWolfRole } from '../../engine';
import type { GameState, RoleId, Rng } from '../../engine';
import type { RoomClient } from '../../online/client';
import { cleanOptions, practiceProblem } from '../../practice/situations';
import { createTable, defaultOptions, practiceNow } from '../../practice/table';
import type { PracticeOptions, PracticeSetup, PracticeTable } from '../../practice/table';
import { AvatarContext, SeatAvatar } from '../Avatar';
import { LogList } from '../InfoSheets';
import { SetupScreen, initialSetup, toConfig } from '../SetupScreen';
import type { SetupDraft } from '../SetupScreen';
import { Notice, Sheet, TAP_GUARD_MS } from '../components';
import { OnlineGame } from '../online/OnlineGame';
import { T } from '../text';
import { PracticeOptionsForm } from './PracticeOptions';

const text = T.practice;

export interface PracticeAppProps {
  rng: Rng;
  onExit(): void;
}

/** The seats have moved: nobody may stay named by a number. */
function forgetNames(options: PracticeOptions): PracticeOptions {
  const { target, votes, startWith } = defaultOptions();
  return {
    ...options,
    target: typeof options.target === 'number' ? target : options.target,
    votes: typeof options.votes === 'number' ? votes : options.votes,
    startWith,
  };
}

/** One person tries roles and situations, everybody else is simulated. Nothing is stored or sent. */
export function PracticeApp({ rng, onExit }: PracticeAppProps) {
  const [draft, setDraft] = useState(initialSetup);
  const [role, setRole] = useState<RoleId>('werewolf');
  const [picked, setPicked] = useState(defaultOptions);
  const [game, setGame] = useState<{ table: PracticeTable; id: number } | null>(null);

  const setupWith = (wanted: PracticeOptions): PracticeSetup => {
    const config = toConfig(draft);
    return { config, avatars: draft.avatars, role, options: cleanOptions(wanted, role, config.counts) };
  };
  const play = (wanted: PracticeOptions) => {
    const setup = setupWith(wanted);
    setPicked(wanted);
    // The options changed during the last game may not fit its start any more: the setup tells why.
    setGame(practiceProblem(setup) ? null : { table: createTable(setup, rng), id: (game?.id ?? 0) + 1 });
  };

  if (game) {
    return (
      <PracticeGame
        key={game.id}
        table={game.table}
        onAgain={play}
        onSetup={(options) => {
          setPicked(options);
          setGame(null);
        }}
        onExit={onExit}
      />
    );
  }

  const setup = setupWith(picked);
  const problem = practiceProblem(setup);
  const change = (next: SetupDraft) => {
    if (next.names.length < draft.names.length) setPicked(forgetNames);
    setDraft(next);
  };
  return (
    <SetupScreen
      draft={draft}
      restarted={false}
      onChange={change}
      onStart={() => play(picked)}
      onBack={onExit}
      practice={{
        title: text.setup,
        // The screen itself tells what is wrong with the setup.
        error: problem === null || problem === 'setup' ? null : text.problems[problem],
        options: (
          <div className="card">
            <label>
              {text.role(draft.names[0] ?? text.me)}
              <select value={role} onChange={(event) => setRole(event.target.value as RoleId)}>
                {ROLE_IDS.map((id) => (
                  <option key={id} value={id}>
                    {ROLES[id].name}
                  </option>
                ))}
              </select>
            </label>
            <PracticeOptionsForm
              options={setup.options}
              names={draft.names}
              role={role}
              counts={setup.config.counts}
              isSetup
              onChange={setPicked}
            />
          </div>
        ),
      }}
    />
  );
}

interface PracticeGameProps {
  table: PracticeTable;
  /** Plays the same setup again, with the options as they are now. */
  onAgain(options: PracticeOptions): void;
  onSetup(options: PracticeOptions): void;
  onExit(): void;
}

/** The screens of a room, without its clock and its connection. */
function PracticeGame({ table, onAgain, onSetup, onExit }: PracticeGameProps) {
  const room = useSyncExternalStore(table.subscribe, table.room);
  const [isOpen, setIsOpen] = useState(false);
  // The screens compare these by identity.
  const view = useMemo(() => ({ room: roomView(room), seat: seatView(room, 0) }), [room]);
  const now = useCallback(() => practiceNow(table.room()), [table]);
  // The bar outlives the steps, so it guards itself: a double tap must not skip the step that has just begun.
  const shownAt = useRef(0);
  useEffect(() => {
    shownAt.current = Date.now();
  }, [room.step]);
  const next = () => {
    if (Date.now() - shownAt.current >= TAP_GUARD_MS) table.nextStep();
  };
  const client: RoomClient = {
    async send(request) {
      if (request.op !== 'restart') return table.send(request);
      onSetup(table.options());
      return { ok: true };
    },
    watch: () => () => undefined,
  };
  return (
    <div className="practice">
      <div className="practicebar">
        <span className="badge info">{text.title}</span>
        <button type="button" className="small" aria-haspopup="dialog" onClick={() => setIsOpen(true)}>
          {text.options}
        </button>
        <button type="button" className="small primary" disabled={room.game!.phase === 'end'} onClick={next}>
          {text.next}
        </button>
      </div>
      <OnlineGame client={client} {...view} presence={null} now={now} onExit={onExit} />
      {isOpen && (
        <AvatarContext value={room.players.map((player) => player.avatarId)}>
          <PracticeSheet table={table} onAgain={onAgain} onExit={onExit} onClose={() => setIsOpen(false)} />
        </AvatarContext>
      )}
    </div>
  );
}

/** A named player who cannot be meant any more. */
function goneTexts({ players }: GameState, { target, votes }: PracticeOptions): string[] {
  const gone: string[] = [];
  if (typeof target === 'number') {
    const { name, alive, role } = players[target]!;
    if (!alive || isWolfRole(role)) gone.push(text.targetGone(name));
  }
  if (typeof votes === 'number' && !players[votes]!.alive) gone.push(text.voteGone(players[votes]!.name));
  return gone;
}

function PracticeSheet({ table, onAgain, onExit, onClose }: Omit<PracticeGameProps, 'onSetup'> & { onClose(): void }) {
  const game = useSyncExternalStore(table.subscribe, table.room).game!;
  const options = useSyncExternalStore(table.subscribe, table.options);
  const [revealed, setRevealed] = useState(false);
  const names = game.players.map((player) => player.name);
  const { note } = table;
  const news = note && text.note(note.start, note.seats.map((seat) => names[seat]!), note.isWolf);
  return (
    <Sheet label={text.options} onClose={onClose}>
      <h2>{text.options}</h2>
      {news && <Notice>{news}</Notice>}
      <div className="card">
        <PracticeOptionsForm
          options={options}
          names={names}
          role={game.players[0]!.role}
          counts={game.config.counts}
          isSetup={false}
          onChange={table.setOptions}
        />
        {goneTexts(game, options).map((message) => (
          <p key={message} className="muted">
            {message}
          </p>
        ))}
      </div>
      <label className="switch">
        <input type="checkbox" checked={revealed} onChange={(event) => setRevealed(event.target.checked)} />
        {text.reveal}
      </label>
      {revealed && (
        <>
          <ul className="plist">
            {game.players.map(({ id, name, role, alive }) => (
              <li key={id}>
                <SeatAvatar seat={id} />
                <div className="who">
                  {name}
                  <div className="tags">
                    <span className={isWolfRole(role) ? 'badge dead' : 'badge'}>{ROLES[role].name}</span>
                    {!alive && <span className="badge">{T.online.game.out}</span>}
                  </div>
                </div>
              </li>
            ))}
          </ul>
          <LogList log={game.log} names={names} over />
        </>
      )}
      <div className="footrow">
        <button type="button" onClick={() => onAgain(table.options())}>
          {text.again}
        </button>
        <button type="button" onClick={onExit}>
          {text.exit}
        </button>
      </div>
    </Sheet>
  );
}
