import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { roomView, seatView } from '../../../server/views';
import { ROLES, ROLE_IDS, isWolfRole } from '../../engine';
import type { GameState, PlayerId, RoleId, Rng } from '../../engine';
import type { RoomClient } from '../../online/client';
import { godView, ownCheck, situationFacts } from '../../practice/insight';
import type { Fact } from '../../practice/insight';
import { USER } from '../../practice/simulate';
import { cleanOptions, practiceProblem } from '../../practice/situations';
import { isNightStep, stepOf } from '../../practice/steps';
import type { Step } from '../../practice/steps';
import { createTable, defaultOptions, practiceNow } from '../../practice/table';
import type { JumpStop, PracticeOptions, PracticeSetup, PracticeTable } from '../../practice/table';
import { AvatarContext, SeatAvatar } from '../Avatar';
import { LogList } from '../InfoSheets';
import { SetupScreen, initialSetup, toConfig } from '../SetupScreen';
import type { SetupDraft } from '../SetupScreen';
import { Notice, Sheet, TAP_GUARD_MS } from '../components';
import { OnlineGame } from '../online/OnlineGame';
import { T } from '../text';
import { GodView } from './GodView';
import { PracticeOptionsForm } from './PracticeOptions';
import { AccusedSheet, StepSheet, StopSheet } from './StepPicker';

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
    return { config, avatars: draft.avatars, role, options: cleanOptions(wanted, role, config) };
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
              rules={setup.config.rules}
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

/** What the step picker shows: the list, the question who is accused, or why a jump stopped. */
type Picker = { kind: 'steps' } | { kind: 'accused'; target: Step } | { kind: 'stop'; stop: JumpStop };

/** The screens of a room, without its clock and its connection. */
function PracticeGame({ table, onAgain, onSetup, onExit }: PracticeGameProps) {
  const room = useSyncExternalStore(table.subscribe, table.room);
  const { labels } = useSyncExternalStore(table.subscribe, table.options);
  const [isOpen, setIsOpen] = useState(false);
  const [isGod, setIsGod] = useState(false);
  const [picker, setPicker] = useState<Picker | null>(null);
  // The screens compare these by identity.
  const view = useMemo(() => {
    const shown = roomView(room);
    // From the options, not from the room: a step back must not bring an old value.
    const settings = { ...shown.settings, showNightLabels: labels };
    return { room: { ...shown, settings }, seat: seatView(room, USER), check: ownCheck(room.game!) };
  }, [room, labels]);
  const now = useCallback(() => practiceNow(table.room()), [table]);
  // The bar outlives the steps, so it guards itself: a double tap must not skip the step that has just begun,
  // or name somebody in the sheet that has just opened.
  const shownAt = useRef(0);
  useEffect(() => {
    shownAt.current = Date.now();
  }, [room.step, picker]);
  const guarded = (action: () => void) => () => {
    if (Date.now() - shownAt.current >= TAP_GUARD_MS) action();
  };
  const jump = (target: Step, accused?: PlayerId | 'random') => {
    const stop = table.jumpTo(target, accused);
    setPicker(stop && { kind: 'stop', stop });
  };
  const closePicker = () => setPicker(null);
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
        <span className="splitbtn">
          <button type="button" className="small primary" disabled={room.game!.phase === 'end'} onClick={guarded(table.nextStep)}>
            {text.next}
          </button>
          <button
            type="button"
            className="small primary"
            aria-haspopup="dialog"
            aria-label={text.pickStep}
            onClick={guarded(() => setPicker({ kind: 'steps' }))}
          >
            ▾
          </button>
        </span>
      </div>
      <OnlineGame client={client} {...view} presence={null} now={now} onExit={onExit} />
      {isOpen && (
        <AvatarContext value={room.players.map((player) => player.avatarId)}>
          <PracticeSheet
            table={table}
            isGod={isGod}
            onGod={setIsGod}
            onAgain={onAgain}
            onExit={onExit}
            onClose={() => setIsOpen(false)}
          />
        </AvatarContext>
      )}
      {picker?.kind === 'steps' && (
        <StepSheet
          table={table}
          onBack={(index) => {
            table.goBack(index);
            closePicker();
          }}
          onGo={(target) => (table.needsAccused(target) ? setPicker({ kind: 'accused', target }) : jump(target))}
          onClose={closePicker}
        />
      )}
      {picker?.kind === 'accused' && (
        <AvatarContext value={room.players.map((player) => player.avatarId)}>
          <AccusedSheet
            players={room.game!.players}
            onPick={(accused) => guarded(() => jump(picker.target, accused))()}
            onBack={() => setPicker({ kind: 'steps' })}
            onClose={closePicker}
          />
        </AvatarContext>
      )}
      {picker?.kind === 'stop' && <StopSheet stop={picker.stop} onClose={closePicker} />}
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

function factText(fact: Fact, name: (id: PlayerId) => string): string {
  const { facts } = text;
  switch (fact.kind) {
    case 'potions':
      return facts.potions(fact.heal, fact.poison);
    case 'covered':
    case 'aimed':
      return facts[fact.kind](fact.id === null ? null : name(fact.id));
    case 'checks':
      return facts.checks(fact.checks.map(({ id, isWolf }) => facts.check(name(id), isWolf)).join(', '));
    case 'armour':
      return facts.armour(fact.left);
    case 'foolShown':
      return facts.foolShown(fact.canVote);
    case 'becameWolf':
      return facts.becameWolf;
    case 'wolves':
      return facts.wolves(fact.count);
    case 'double':
    case 'blocked':
    case 'cubLost':
      return facts[fact.kind](fact.tonight);
  }
}

interface InsightProps {
  table: PracticeTable;
  isGod: boolean;
  onGod(isGod: boolean): void;
}

/** Where the game stands, what it hides, and whom the wolves have to bite. */
function InsightDrawer({ table, isGod, onGod }: InsightProps) {
  const room = useSyncExternalStore(table.subscribe, table.room);
  const options = useSyncExternalStore(table.subscribe, table.options);
  const forced = useSyncExternalStore(table.subscribe, table.forced);
  // The simulated players choose again after each of these.
  const view = useMemo(() => (isGod ? godView(room, table.preview()) : null), [isGod, table, room, options, forced]);
  const game = room.game!;
  const { players } = game;
  const { wolfBiteWolf, wolfMustBite } = game.config.rules;
  const { night, id } = stepOf(game);
  const facts = situationFacts(room, isGod).map((fact) => factText(fact, (seat) => players[seat]!.name));
  const problem = table.forceProblem();
  // Only a player who cannot be bitten is replaced.
  const gone = forced?.filter((seat) => !wolfBiteWolf && isWolfRole(players[seat]!.role)) ?? [];
  return (
    <details className="flow drawer" open>
      <summary>
        <span className="fill">
          {[isNightStep(id) ? text.night(night) : text.day(night), ...facts].join(' · ')}
          <small>{text.drawer}</small>
        </span>
      </summary>
      <div>
        <label className="switch">
          <input type="checkbox" checked={isGod} onChange={(event) => onGod(event.target.checked)} />
          {text.god}
        </label>
        {view && <GodView view={view} />}
        <div className="force">
          <label>
            {text.force}
            <select
              value={forced === null ? 'none' : (forced[0] ?? 'nobody')}
              disabled={problem !== null}
              onChange={({ target: { value } }) => {
                if (value === 'none') table.forceVictim(null);
                else table.forceVictim(value === 'nobody' ? [] : [Number(value)]);
              }}
            >
              <option value="none">{text.forceNone}</option>
              {!wolfMustBite && <option value="nobody">{text.forceNobody}</option>}
              {players
                .filter(({ alive }) => alive)
                .map(({ id: seat, name }) => (
                  <option key={seat} value={seat}>
                    {seat === USER ? text.you(name) : name}
                  </option>
                ))}
            </select>
          </label>
        </div>
        {problem && <p className="muted">{text.forceProblems[problem]}</p>}
        {gone.map((seat) => (
          <p key={seat} className="muted">
            {text.targetGone(players[seat]!.name)}
          </p>
        ))}
      </div>
    </details>
  );
}

type PracticeSheetProps = Omit<PracticeGameProps, 'onSetup'> & InsightProps & { onClose(): void };

function PracticeSheet({ table, isGod, onGod, onAgain, onExit, onClose }: PracticeSheetProps) {
  const game = useSyncExternalStore(table.subscribe, table.room).game!;
  const options = useSyncExternalStore(table.subscribe, table.options);
  const [revealed, setRevealed] = useState(false);
  const names = game.players.map((player) => player.name);
  const { note } = table;
  const news = note && text.note(note.start, note.seats.map((seat) => names[seat]!), note.isWolf);
  return (
    <Sheet label={text.options} onClose={onClose}>
      <h2>{text.options}</h2>
      <InsightDrawer table={table} isGod={isGod} onGod={onGod} />
      {news && <Notice>{news}</Notice>}
      <div className="card">
        <PracticeOptionsForm
          options={options}
          names={names}
          role={game.players[0]!.role}
          counts={game.config.counts}
          rules={game.config.rules}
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
