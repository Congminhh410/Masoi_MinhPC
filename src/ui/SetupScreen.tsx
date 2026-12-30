import { useState } from 'react';
import type { ReactNode } from 'react';
import {
  MAX_PLAYERS,
  MIN_PLAYERS,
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
import { AVATARS, Avatar, AvatarPicker } from './Avatar';
import { WikiButton } from './InfoSheets';
import { Heading, Notice, Sheet, Shell } from './components';
import { Icon } from './icons';
import { T, TEAM_NAMES, setupErrorText } from './text';

export interface SetupDraft {
  names: string[];
  /** By name. */
  avatars: number[];
  /** null: follow the suggestion for the current number of players. */
  manualCounts: RoleCounts | null;
  rules: HouseRules;
  timers: Timers;
}

const text = T.setup;

export function initialSetup(): SetupDraft {
  return {
    names: Array.from({ length: 8 }, (_, i) => text.defaultName(i + 1)),
    avatars: Array.from({ length: 8 }, (_, i) => i),
    manualCounts: null,
    rules: defaultRules(),
    timers: defaultTimers(),
  };
}

/** The setup of a reopened game, for playing again with the same group. */
export function draftOf({ names, counts, rules, timers }: GameConfig, avatars: number[]): SetupDraft {
  const suggested = suggestRoles(names.length);
  const isSuggestion = ROLE_IDS.every((role) => counts[role] === suggested[role]);
  return { names, avatars, manualCounts: isSuggestion ? null : counts, rules, timers };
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
  /** For the practice room: its title, its own cards above the roles, and why it cannot start. */
  practice?: { title: string; error: string | null; options: ReactNode };
}

export function SetupScreen({ draft, restarted, onChange, onStart, onBack, practice }: SetupScreenProps) {
  const [step, setStep] = useState(0);
  const config = toConfig(draft);
  const errors = validateSetup(config);
  // The summary of the roles already tells this one.
  const shown = errors.filter((error) => step !== 1 || error.code !== 'cardSum').map(setupErrorText);
  if (practice?.error && step > 0) shown.push(practice.error);

  return (
    <Shell
      key={step}
      title={practice?.title ?? text.title}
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
            {shown.length > 0 && (
              <Notice kind="err">
                {shown.map((message) => (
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
            <button type="button" className="primary" disabled={errors.length > 0 || Boolean(practice?.error)} onClick={onStart}>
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
      <div className="tabs">
        {text.steps.map((label, i) => (
          <button key={label} type="button" className="small" aria-pressed={step === i} onClick={() => setStep(i)}>
            {label}
          </button>
        ))}
      </div>
      {step === 0 && <PlayersStep draft={draft} onChange={onChange} />}
      {step === 1 && practice?.options}
      {step === 1 && <RolesStep draft={draft} playerCount={draft.names.length} counts={config.counts} onChange={onChange} />}
      {step === 2 && (
        <RulesStep
          draft={draft}
          hiddenTimer={practice ? 'fakeWait' : 'vote'}
          onChange={onChange}
          extra={practice && <WolfRules rules={draft.rules} onChange={(rules) => onChange({ ...draft, rules })} />}
        />
      )}
    </Shell>
  );
}

type StepProps = Pick<SetupScreenProps, 'draft' | 'onChange'>;

function PlayersStep({ draft, onChange }: StepProps) {
  const { names, avatars } = draft;
  const [picking, setPicking] = useState<number | null>(null);
  const setNames = (next: string[]) => onChange({ ...draft, names: next });

  function add() {
    let n = names.length + 1;
    while (names.includes(text.defaultName(n))) n += 1;
    const unused = AVATARS.findIndex((_, id) => !avatars.includes(id));
    const avatar = unused >= 0 ? unused : names.length % AVATARS.length;
    onChange({ ...draft, names: [...names, text.defaultName(n)], avatars: [...avatars, avatar] });
  }

  return (
    <>
      <Heading>{text.players(names.length)}</Heading>
      <p className="muted">{text.playersHint}</p>
      {names.length === 0 && <Notice kind="warn">{text.noPlayers}</Notice>}
      {names.map((name, i) => (
        <div key={i} className="row">
          <span className="muted">{i + 1}</span>
          <button type="button" className="icon ghost" aria-label={text.avatarLabel(i + 1)} onClick={() => setPicking(i)}>
            <Avatar id={avatars[i]!} />
          </button>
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
            onClick={() => onChange({ ...draft, names: names.filter((_, k) => k !== i), avatars: avatars.filter((_, k) => k !== i) })}
          >
            ✕
          </button>
        </div>
      ))}
      <button type="button" disabled={names.length >= MAX_PLAYERS} onClick={add}>
        {text.add}
      </button>
      {picking !== null && (
        <Sheet label={text.avatarLabel(picking + 1)} onClose={() => setPicking(null)}>
          <AvatarPicker
            value={avatars[picking]!}
            onPick={(id) => onChange({ ...draft, avatars: avatars.map((old, k) => (k === picking ? id : old)) })}
          />
        </Sheet>
      )}
    </>
  );
}

interface RolesStepProps extends StepProps {
  playerCount: number;
  counts: RoleCounts;
}

interface RoleSummaryProps extends Pick<RolesStepProps, 'playerCount' | 'counts'> {
  /** Goes back to the suggestion for this number of players. */
  onBalance(): void;
}

/** What is picked so far, pinned above the roles. */
function RoleSummary({ playerCount, counts, onBalance }: RoleSummaryProps) {
  const picked = ROLE_IDS.filter((role) => counts[role] > 0);
  const sum = (roles: readonly RoleId[]) => roles.reduce((total, role) => total + counts[role], 0);
  const cards = sum(picked);
  const isFull = cards === playerCount;

  return (
    <section className={isFull ? 'card rolesum' : 'card rolesum off'} aria-label={text.summary}>
      <div className="row">
        <h2 className="fill">{text.summary}</h2>
        <span className="count">{text.cardTotal(cards, playerCount)}</span>
      </div>
      <div className="pills">
        {(['wolf', 'village', 'third'] as const).map((team) => (
          <div key={team} className={`pill ${team}`}>
            <b>{sum(picked.filter((role) => ROLES[role].team === team))}</b>
            {TEAM_NAMES[team]}
          </div>
        ))}
      </div>
      <div className="picked">
        {picked.length === 0 && <span>{text.noRoles}</span>}
        {picked.map((role) => (
          <span key={role}>{text.roleCount(ROLES[role].name, counts[role])}</span>
        ))}
      </div>
      <p className="fits" role="status">
        <Icon name={isFull ? 'check' : 'warn'} /> {text.cardGap(cards, playerCount)}
      </p>
      <button type="button" className={isFull ? '' : 'primary'} disabled={playerCount < MIN_PLAYERS} onClick={onBalance}>
        {text.balance}
      </button>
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
      <RoleSummary
        playerCount={playerCount}
        counts={counts}
        onBalance={() => onChange({ ...draft, manualCounts: null })}
      />
      <div className="roles">
        {ROLE_IDS.map((role) => {
          const { name } = ROLES[role];
          return (
            <div key={role}>
              <span>{name}</span>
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
          );
        })}
      </div>
      {counts.thief > 0 && <Notice kind="warn">{text.thiefHint}</Notice>}
    </>
  );
}

type BooleanRule = { [K in keyof HouseRules]: HouseRules[K] extends boolean ? K : never }[keyof HouseRules];
type ChoiceRule = Exclude<keyof HouseRules, BooleanRule>;

interface RuleFieldsProps {
  rules: HouseRules;
  onChange(rules: HouseRules): void;
}

function RuleToggle({ rules, onChange, name, hint }: RuleFieldsProps & { name: BooleanRule; hint?: string }) {
  return (
    <>
      <label className="switch">
        <input type="checkbox" checked={rules[name]} onChange={(event) => onChange({ ...rules, [name]: event.target.checked })} />
        {text[name]}
      </label>
      {hint && <p className="muted">{hint}</p>}
    </>
  );
}

interface RuleChoiceProps<K extends ChoiceRule> extends RuleFieldsProps {
  name: K;
  options: Record<HouseRules[K], string>;
}

function RuleChoice<K extends ChoiceRule>({ rules, onChange, name, options }: RuleChoiceProps<K>) {
  return (
    <label>
      {text[name]}
      <select
        value={rules[name]}
        onChange={({ target }) => onChange({ ...rules, [name]: name === 'elderArmour' ? Number(target.value) : target.value })}
      >
        {Object.entries<string>(options).map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Only for wolves with a device each, so never on a shared one. */
export function WolfRules({ rules, onChange, children }: RuleFieldsProps & { children?: ReactNode }) {
  const fields = { rules, onChange };
  return (
    <div className="card">
      <h2>{text.wolves}</h2>
      <RuleToggle {...fields} name="wolfBiteWolf" hint={text.wolfBiteWolfHint} />
      <RuleToggle {...fields} name="wolfMustBite" hint={text.wolfMustBiteHint} />
      {children}
      <RuleChoice {...fields} name="diseasedCub" options={text.diseasedCubOptions} />
    </div>
  );
}

interface RulesStepProps extends StepProps {
  /** Cards shown before the common ones. */
  extra?: ReactNode;
  /** Has no effect in this mode: a shared device has no ballots, online players wait for the clock anyway. */
  hiddenTimer: 'vote' | 'fakeWait';
}

export function RulesStep({ draft, onChange, extra, hiddenTimer }: RulesStepProps) {
  const { rules, timers } = draft;
  const fields = { rules, onChange: (next: HouseRules) => onChange({ ...draft, rules: next }) };
  const toggle = (name: BooleanRule, hint?: string) => <RuleToggle {...fields} name={name} hint={hint} />;
  const choice = <K extends ChoiceRule>(name: K, options: Record<HouseRules[K], string>) => (
    <RuleChoice {...fields} name={name} options={options} />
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
        {toggle('mayor', rules.mayor ? text.mayorOn : text.mayorOff)}
        {rules.mayor && toggle('mayorSuccessor', text.mayorSuccessorHint)}
      </div>
      <div className="card">
        <h2>{text.night}</h2>
        {toggle('nightLastWords', text.nightLastWordsHint)}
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
        <h2>{text.hunter}</h2>
        {toggle('hunterLynch', text.hunterLynchHint)}
        {toggle('hunterAlwaysShoots')}
      </div>
      <div className="card">
        <h2>{text.others}</h2>
        {choice('fool', rules.mayor ? text.foolOptions : { ...text.foolOptions, noMayor: text.foolKeepsVote })}
        {choice('tanner', text.tannerOptions)}
        {choice('elderArmour', text.elderArmourOptions)}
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
