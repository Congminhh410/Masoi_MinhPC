import { useEffect, useRef } from 'react';
import type { GameState, PlayerId } from '../../engine';
import { USER } from '../../practice/simulate';
import { comingSteps, isNightStep, ownRound, stepOf } from '../../practice/steps';
import type { Step } from '../../practice/steps';
import type { JumpStop, PracticeTable } from '../../practice/table';
import { PlayerGrid, Sheet } from '../components';
import { T } from '../text';

const text = T.practice;

/** Coming: no `index`. Otherwise the place in the history. */
interface Item {
  step: Step;
  index?: number;
  isNow: boolean;
  isOwn: boolean;
}

function hasTurn(game: GameState, { id }: Step): boolean {
  const { alive, role } = game.players[USER]!;
  return alive && ownRound(role) === id;
}

function groupsOf(table: PracticeTable): { title: string; items: Item[] }[] {
  const history = table.history();
  const game = table.room().game!;
  const passed = history.map(({ game: past }, index): Item => {
    const step = stepOf(past!);
    return { step, index, isNow: index === history.length - 1, isOwn: hasTurn(past!, step) };
  });
  const coming = comingSteps(game).map((step): Item => ({ step, isNow: false, isOwn: hasTurn(game, step) }));
  const groups: { title: string; items: Item[] }[] = [];
  for (const item of [...passed, ...coming]) {
    const { night, id } = item.step;
    const title = isNightStep(id) ? text.night(night) : text.day(night);
    if (groups.at(-1)?.title !== title) groups.push({ title, items: [] });
    groups.at(-1)!.items.push(item);
  }
  return groups;
}

interface StepSheetProps {
  table: PracticeTable;
  onBack(index: number): void;
  onGo(target: Step): void;
  onClose(): void;
}

/** Passed steps go back, coming ones go on. */
export function StepSheet({ table, onBack, onGo, onClose }: StepSheetProps) {
  const current = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // The browser of the tests does not have it. Its result must not be returned: some browsers give a promise.
    current.current?.scrollIntoView?.({ block: 'center' });
  }, []);
  return (
    <Sheet label={text.pickStep} onClose={onClose}>
      <h2>{text.pickStep}</h2>
      <p className="muted">{text.pickStepHint}</p>
      {groupsOf(table).map(({ title, items }) => (
        <section key={title} className="stepgroup" aria-label={title}>
          <h3>{title}</h3>
          <div className="steps">
            {items.map(({ step, index, isNow, isOwn }) => {
              const tags = [isNow && text.stepHere, !isNow && index !== undefined && text.stepBack, !isNow && isOwn && text.stepOwn];
              return (
                <button
                  key={index ?? step.id}
                  ref={isNow ? current : undefined}
                  type="button"
                  className={index !== undefined && !isNow ? 'past' : ''}
                  aria-current={isNow ? 'step' : undefined}
                  disabled={isNow}
                  onClick={() => (index === undefined ? onGo(step) : onBack(index))}
                >
                  <b>{text.steps[step.id]}</b> <small>{tags.filter(Boolean).join(' · ')}</small>
                </button>
              );
            })}
          </div>
        </section>
      ))}
    </Sheet>
  );
}

interface AccusedSheetProps {
  players: GameState['players'];
  onPick(accused: PlayerId | 'random'): void;
  onBack(): void;
  onClose(): void;
}

/** Who shall stand on the gallows. */
export function AccusedSheet({ players, onPick, onBack, onClose }: AccusedSheetProps) {
  const living = players.filter(({ alive }) => alive);
  return (
    <Sheet label={text.accused} onClose={onClose}>
      <h2>{text.accused}</h2>
      <PlayerGrid
        players={living.map(({ id, name }) => ({ id, name: id === USER ? text.you(name) : name }))}
        picked={[]}
        onPick={onPick}
      >
        <button type="button" className="last" onClick={() => onPick('random')}>
          {text.random}
        </button>
      </PlayerGrid>
      <button type="button" className="ghost" onClick={onBack}>
        {text.back}
      </button>
    </Sheet>
  );
}

export function StopSheet({ stop: { reason, name = '' }, onClose }: { stop: JumpStop; onClose(): void }) {
  return (
    <Sheet label={text.stopped} onClose={onClose}>
      <h2>{text.stopped}</h2>
      <p>{text.stops[reason](name)}</p>
    </Sheet>
  );
}
