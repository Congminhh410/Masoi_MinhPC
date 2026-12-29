import { isWolfRole } from '../../engine';
import type { RoleCounts, RoleId } from '../../engine';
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

/** What the simulated players do. Only what can happen with this role and deck is shown. */
export function PracticeOptionsForm({ options, names, role, counts, isSetup, onChange }: PracticeOptionsFormProps) {
  const usable = usableOptions(role, counts);
  const others = names.map((name, seat): Choice => [seat, name]).slice(1);
  const { target: startTarget } = situationOf(options.start);
  /** A seat comes back from the select as text. */
  const set = (key: keyof PracticeOptions) => (value: string) =>
    onChange({ ...options, [key]: /^\d+$/.test(value) ? Number(value) : value });
  const field = (key: keyof PracticeOptions, label: string, choices: Choice[]) => (
    <Field label={label} value={options[key]} choices={choices} onPick={set(key)} />
  );

  return (
    <>
      {isSetup &&
        field(
          'start',
          text.start,
          situationsFor(role).map(({ id }) => [id, text.starts[id]]),
        )}
      {isSetup &&
        startTarget &&
        field('startWith', role === 'guard' ? text.covered : text.checked, [
          ...(startTarget === 'anyone' ? [[0, text.me] as Choice] : []),
          ...others,
        ])}
      {usable.mates && field('mates', text.mates, Object.entries(text.mateOptions))}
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
    </>
  );
}
