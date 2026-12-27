import { useState } from 'react';
import type { ReactNode } from 'react';
import {
  MAX_PLAYERS,
  ROLES,
  ROLE_IDS,
  TIMER_LIMITS,
  defaultRules,
  defaultTimers,
  isUnique,
  suggestRoles,
  validateSetup,
} from '../engine';
import type { GameConfig, HouseRules, RoleCounts, RoleId, Timers } from '../engine';
import { WikiButton } from './InfoSheets';
import { Heading, Notice, Shell } from './components';
import { T, TEAM_NAMES, setupErrorText } from './text';

export interface SetupDraft {
  names: string[];
  /** null: follow the suggestion for the current number of players. */
  manualCounts: RoleCounts | null;
  rules: HouseRules;
  timers: Timers;
}

const text = T.setup;

export function initialSetup(): SetupDraft {
  return {
    names: Array.from({ length: 8 }, (_, i) => text.defaultName(i + 1)),
    manualCounts: null,
    rules: defaultRules(),
    timers: defaultTimers(),
  };
}

/** The setup of a reopened game, for playing again with the same group. */
export function draftOf({ names, counts, rules, timers }: GameConfig): SetupDraft {
  const suggested = suggestRoles(names.length);
  const isSuggestion = ROLE_IDS.every((role) => counts[role] === suggested[role]);
  return { names, manualCounts: isSuggestion ? null : counts, rules, timers };
}

export function toConfig({ names, manualCounts, rules, timers }: SetupDraft): GameConfig {
  return { names, counts: manualCounts ?? suggestRoles(names.length), rules, timers };
}

interface SetupScreenProps {
  draft: SetupDraft;
  /** Opened because the table dropped a running game. */
  restarted: boolean;
  onChange(draft: SetupDraft): void;
  onStart(): void;
  onBack(): void;
}

export function SetupScreen({ draft, restarted, onChange, onStart, onBack }: SetupScreenProps) {
  const [step, setStep] = useState(0);
  const config = toConfig(draft);
  const errors = validateSetup(config).map(setupErrorText);

  return (
    <Shell
      key={step}
      title={text.title}
      menu={
        <>
          <button type="button" className="small ghost" onClick={onBack}>
            {text.back}
          </button>
          <WikiButton label={T.rules} small />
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
          {step < 2 && (
            <button type="button" className={step === 0 ? 'primary' : ''} onClick={() => setStep(step + 1)}>
              {step === 0 ? text.toRoles : text.toRules}
            </button>
          )}
          {step > 0 && (
            <button type="button" className="primary" disabled={errors.length > 0} onClick={onStart}>
              {text.start}
            </button>
          )}
        </>
      }
    >
      {restarted && (
        <div className="card notice ok" role="status">
          {text.restarted}
        </div>
      )}
      <div className="row">
        {text.steps.map((label, i) => (
          <button key={label} type="button" className="small fill" aria-pressed={step === i} onClick={() => setStep(i)}>
            {label}
          </button>
        ))}
      </div>
      {step === 0 && <PlayersStep draft={draft} onChange={onChange} />}
      {step === 1 && <RolesStep draft={draft} playerCount={draft.names.length} counts={config.counts} onChange={onChange} />}
      {step === 2 && <RulesStep draft={draft} hiddenTimer="vote" onChange={onChange} />}
    </Shell>
  );
}

type StepProps = Pick<SetupScreenProps, 'draft' | 'onChange'>;

function PlayersStep({ draft, onChange }: StepProps) {
  const { names } = draft;
  const setNames = (next: string[]) => onChange({ ...draft, names: next });

  function add() {
    let n = names.length + 1;
    while (names.includes(text.defaultName(n))) n += 1;
    setNames([...names, text.defaultName(n)]);
  }

  return (
    <>
      <Heading>{text.players(names.length)}</Heading>
      <p className="muted">{text.playersHint}</p>
      {names.length === 0 && <Notice kind="warn">{text.noPlayers}</Notice>}
      {names.map((name, i) => (
        <div key={i} className="row">
          <span className="muted">{i + 1}</span>
          <input
            className="fill"
            type="text"
            maxLength={16}
            value={name}
            placeholder={text.namePlaceholder}
            aria-label={text.nameLabel(i + 1)}
            onFocus={(event) => event.target.select()}
            onChange={(event) => setNames(names.map((old, k) => (k === i ? event.target.value : old)))}
          />
          <button
            type="button"
            className="small ghost"
            aria-label={text.remove(i + 1)}
            onClick={() => setNames(names.filter((_, k) => k !== i))}
          >
            ✕
          </button>
        </div>
      ))}
      <button type="button" disabled={names.length >= MAX_PLAYERS} onClick={add}>
        {text.add}
      </button>
    </>
  );
}

interface RolesStepProps extends StepProps {
  playerCount: number;
  counts: RoleCounts;
}

/** What is picked so far, pinned above the role cards. */
function RoleSummary({ playerCount, counts }: Pick<RolesStepProps, 'playerCount' | 'counts'>) {
  const picked = ROLE_IDS.filter((role) => counts[role] > 0);
  const sum = (roles: readonly RoleId[]) => roles.reduce((total, role) => total + counts[role], 0);
  const cards = sum(picked);
  const gap = playerCount - cards;

  return (
    <section className="card rolesum" aria-label={text.summary}>
      <div className="row">
        <b>{text.cardTotal(cards, playerCount)}</b>
        <span className={`badge ${gap === 0 ? 'ok' : gap > 0 ? 'warn' : 'dead'}`}>{text.cardGap(gap)}</span>
      </div>
      <div className="picked">
        {picked.length === 0 && <span>{text.noRoles}</span>}
        {picked.map((role) => (
          <span key={role}>{text.roleCount(ROLES[role].name, counts[role])}</span>
        ))}
      </div>
      <div className="muted teams">
        {(['wolf', 'village', 'third'] as const).map((team) => (
          <span key={team}>
            {TEAM_NAMES[team]}: {sum(picked.filter((role) => ROLES[role].team === team))}
          </span>
        ))}
      </div>
    </section>
  );
}

export function RolesStep({ draft, playerCount, counts, onChange }: RolesStepProps) {
  const change = (role: RoleId, by: number) =>
    onChange({ ...draft, manualCounts: { ...counts, [role]: counts[role] + by } });

  return (
    <>
      <Heading>{text.roles}</Heading>
      <p className="muted">
        {draft.manualCounts ? text.manual : text.suggested(playerCount)} {draft.rules.mayor && text.mayorHint}
      </p>
      <RoleSummary playerCount={playerCount} counts={counts} />
      {ROLE_IDS.map((role) => {
        const { name, description } = ROLES[role];
        return (
          <div key={role} className="card">
            <div className="row">
              <div className="fill">
                <b>{name}</b>
                <p className="muted">{description}</p>
              </div>
              <div className="stepper">
                <button
                  type="button"
                  aria-label={text.less(name)}
                  disabled={counts[role] <= 0}
                  onClick={() => change(role, -1)}
                >
                  −
                </button>
                <b>{counts[role]}</b>
                <button
                  type="button"
                  aria-label={text.more(name)}
                  disabled={counts[role] >= (isUnique(role) ? 1 : MAX_PLAYERS)}
                  onClick={() => change(role, 1)}
                >
                  +
                </button>
              </div>
            </div>
          </div>
        );
      })}
      {counts.thief > 0 && <Notice kind="warn">{text.thiefHint}</Notice>}
      <button type="button" className="ghost" onClick={() => onChange({ ...draft, manualCounts: null })}>
        {text.useSuggestion}
      </button>
    </>
  );
}

type BooleanRule = { [K in keyof HouseRules]: HouseRules[K] extends boolean ? K : never }[keyof HouseRules];
type ChoiceRule = Exclude<keyof HouseRules, BooleanRule>;

interface RulesStepProps extends StepProps {
  /** Cards shown before the common ones. */
  extra?: ReactNode;
  /** Has no effect in this mode: a shared device has no ballots, online players wait for the clock anyway. */
  hiddenTimer: 'vote' | 'fakeWait';
}

export function RulesStep({ draft, onChange, extra, hiddenTimer }: RulesStepProps) {
  const { rules, timers } = draft;
  const setRule = (patch: Partial<HouseRules>) => onChange({ ...draft, rules: { ...rules, ...patch } });

  const toggle = (key: BooleanRule) => (
    <label className="switch">
      <input type="checkbox" checked={rules[key]} onChange={(event) => setRule({ [key]: event.target.checked })} />
      {text[key]}
    </label>
  );
  const choice = <K extends ChoiceRule>(key: K, options: Record<HouseRules[K], string>) => (
    <label>
      {text[key]}
      <select
        value={rules[key]}
        onChange={({ target }) => setRule({ [key]: key === 'elderArmour' ? Number(target.value) : target.value })}
      >
        {Object.entries<string>(options).map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
    </label>
  );
  /** `unit` is the number of seconds in one displayed unit. */
  const slider = (key: keyof Timers, step: number, unit: 1 | 60 = 1) => (
    <label>
      {text.timerNames[key]}: <b>{timers[key] / unit}</b> {unit === 1 ? text.seconds : text.minutes}
      <input
        type="range"
        min={TIMER_LIMITS[key].min}
        max={TIMER_LIMITS[key].max}
        step={step}
        value={timers[key]}
        onChange={(event) => onChange({ ...draft, timers: { ...timers, [key]: Number(event.target.value) } })}
      />
    </label>
  );

  return (
    <>
      <Heading>{text.houseRules}</Heading>
      {extra}
      <div className="card">
        <h2>{text.mayorCard}</h2>
        {toggle('mayor')}
        <p className="muted">{rules.mayor ? text.mayorOn : text.mayorOff}</p>
      </div>
      <div className="card">
        <h2>{text.guard}</h2>
        {toggle('guardSelf')}
        {toggle('guardNoRepeat')}
      </div>
      <div className="card">
        <h2>{text.witch}</h2>
        {toggle('witchHideVictim')}
        {toggle('witchSkipEmpty')}
        {toggle('witchBothPotions')}
        {choice('witchSelfHeal', text.witchSelfHealOptions)}
      </div>
      <div className="card">
        <h2>{text.others}</h2>
        {choice('fool', rules.mayor ? text.foolOptions : { ...text.foolOptions, noMayor: text.foolKeepsVote })}
        {choice('tanner', text.tannerOptions)}
        {choice('elderArmour', text.elderArmourOptions)}
        {toggle('hunterAlwaysShoots')}
        {choice('wolfWin', text.wolfWinOptions)}
      </div>
      <div className="card">
        <h2>{text.timers}</h2>
        {slider('night', 5)}
        {slider('discussion', 60, 60)}
        {hiddenTimer === 'vote' ? slider('fakeWait', 1) : slider('vote', 10)}
      </div>
    </>
  );
}
