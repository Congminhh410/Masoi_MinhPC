import { isWolfRole } from '../../engine';
import type { HouseRules, RoleCounts, RoleId } from '../../engine';
import { situationOf, situationsFor, usableOptions } from '../../practice/situations';
import type { PracticeOptions } from '../../practice/table';
import { T } from '../text';

const text = T.practice;

interface PracticeOptionsFormProps {
  /** Clean, see `cleanOptions`. */
  options: PracticeOptions;
  /** By seat. The user is the first. */
  names: string[];
  role: RoleId;
  counts: RoleCounts;
  rules: HouseRules;
  /** Before the game: also what is settled in the first night. */
  isSetup: boolean;
  onChange(options: PracticeOptions): void;
}

type Choice = [value: string | number, label: string];

function Field({ label, value, choices, onPick }: { label: string; value: string | number; choices: Choice[]; onPick(value: string): void }) {
  return (
    <label>
      {label}
      <select value={value} onChange={(event) => onPick(event.target.value)}>
        {choices.map(([key, caption]) => (
          <option key={key} value={key}>
            {caption}
          </option>
        ))}
      </select>
    </label>
  );
}

type SelectKey = Exclude<keyof PracticeOptions, 'labels'>;

/** What the simulated players do. Only what can happen with this role and deck is shown. */
export function PracticeOptionsForm({ options, names, role, counts, rules, isSetup, onChange }: PracticeOptionsFormProps) {
  const usable = usableOptions(role, counts, rules);
  const others = names.map((name, seat): Choice => [seat, name]).slice(1);
  const { target: startTarget, preset: isPreset = false } = situationOf(options.start);
  const starts = situationsFor(role);
  const presets = starts.filter(({ preset }) => preset);
  const presetText = text.presets[role];
  /** A seat comes back from the select as text. */
  const set = (key: SelectKey) => (value: string) =>
    onChange({ ...options, [key]: /^\d+$/.test(value) ? Number(value) : value });
  const field = (key: SelectKey, label: string, choices: Choice[]) => (
    <Field label={label} value={options[key]} choices={choices} onPick={set(key)} />
  );

  return (
    <>
      {isSetup && presetText && (
        <Field
          label={presetText[0]}
          value={isPreset ? options.start : 'night1'}
          choices={[['night1', presetText[1]], ...presets.map(({ id }): Choice => [id, text.starts[id]])]}
          onPick={set('start')}
        />
      )}
      {isSetup &&
        !isPreset &&
        field(
          'start',
          text.start,
          starts.filter(({ preset }) => !preset).map(({ id }) => [id, text.starts[id]]),
        )}
      {isSetup &&
        startTarget &&
        field('startWith', text.startWith[role]!, [
          ...(startTarget === 'anyone' ? [[0, text.me] as Choice] : []),
          ...others,
        ])}
      {usable.mates && field('mates', text.mates, Object.entries(text.mateOptions))}
      {usable.matesOnWolf && field('matesOnWolf', text.matesOnWolf, Object.entries(text.matesOnWolfOptions))}
      {field('target', text.target, [
        ['random', text.random],
        ...(isWolfRole(role) ? [] : ([['me', text.me], ['notMe', text.notMe]] as Choice[])),
        ...others,
      ])}
      {usable.guard && field('guard', text.guard, Object.entries(text.guardOptions))}
      {usable.witch && field('witch', text.witch, Object.entries(text.witchOptions))}
      {isSetup && usable.couple && field('couple', text.couple, Object.entries(text.coupleOptions))}
      {field('votes', text.votes, [
        ...Object.entries(text.voteOptions),
        ...others.map(([seat, name]): Choice => [seat, text.voteFor(name)]),
      ])}
      <label className="switch">
        <input type="checkbox" checked={options.labels} onChange={(event) => onChange({ ...options, labels: event.target.checked })} />
        {T.online.lobby.showNightLabels}
      </label>
    </>
  );
}
