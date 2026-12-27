// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { ROLES } from '../src/engine';
import { seededRng } from './helpers';

const TAP_GUARD = 400;
const PLAYERS = 8;
const NAMES = Array.from({ length: PLAYERS }, (_, i) => `Người ${i + 1}`);

beforeEach(() => {
  vi.useFakeTimers();
  // jsdom rejects capture for simulated pointers.
  vi.spyOn(Element.prototype, 'setPointerCapture').mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));
const find = (name: string | RegExp) => screen.queryByRole<HTMLButtonElement>('button', { name });
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
const tap = (name: string | RegExp) => fireEvent.click(button(name));
const heading = () => screen.getByRole('heading', { level: 1 }).textContent!;
const pageText = () => document.body.textContent!;

/** Waits out the double-tap guard first. */
function press(name: string | RegExp) {
  wait(TAP_GUARD);
  tap(name);
}

/** `extra` roles replace `removed` ones, or villagers, in the suggested deck. */
function startGame(seed = 5, extra: string[] = [], removed = extra.map(() => 'Dân thường')) {
  render(
    <StrictMode>
      <App rng={seededRng(seed)} />
    </StrictMode>,
  );
  press('Ván mới');
  press('Tiếp: chia vai');
  extra.forEach((role, i) => {
    tap(`Thêm ${role}`);
    tap(`Bớt ${removed[i]}`);
  });
  press('Bắt đầu ván');
}

/** Presses the card and returns the role name on it. */
function holdCard(): string {
  const card = button(/Lá bài đang úp/);
  fireEvent.pointerDown(card, { button: 0 });
  const shown = card.querySelector('.name')!.textContent!;
  fireEvent.pointerUp(card);
  return shown;
}

function expectNoSecret() {
  const names = Object.values(ROLES).map((role) => role.name);
  expect(names.filter((name) => pageText().includes(name))).toEqual([]);
  expect(pageText()).not.toMatch(/Sói chọn|Sói cắn|soi |bí mật\)/);
}

function expectCleanPublicScreen() {
  expectNoSecret();
  tap('Nhật ký');
  expect(screen.getByRole('dialog')).toBeTruthy();
  expectNoSecret();
  tap('Đóng');
  expect(screen.queryByRole('dialog')).toBeNull();
}

interface ScreenShape {
  buttons: number;
  paragraphs: number;
  headings: number;
}

/** What people around the table could notice. Must be equal for all seats of a round. */
interface Turn {
  screens: ScreenShape[];
  /** Full text of the face-down card screens, without name and seat number. */
  cardTexts: string[];
  waited: number;
}

interface Played {
  turn: Turn;
  /** Role names seen on the card screens, in order. */
  cards: string[];
  /** Text of the turn screen before acting. */
  task: string;
}

function shape(): ScreenShape {
  return {
    buttons: screen.getAllByRole('button').length,
    paragraphs: document.querySelectorAll('main p').length,
    headings: document.querySelectorAll('main h1, main b, main .notice').length,
  };
}

/** One private turn: unlock, look at the card if there is one, act, count until "Xong" can be pressed. */
function waitTurn(name: string, act_: () => void): Played {
  expect(heading()).toBe(name);
  expect(find('Nhật ký')).toBeNull();
  press(`Tôi là ${name} – mở khóa`);
  expect(find('Nhật ký')).toBeNull();
  expect(find('Luật')).toBeNull();
  const turn: Turn = { screens: [], cardTexts: [], waited: 0 };
  const cards: string[] = [];
  const look = (next: string) => {
    turn.screens.push(shape());
    turn.cardTexts.push(pageText().replaceAll(name, '').replace(/Lượt \d+/, ''));
    cards.push(holdCard());
    press(next);
  };

  if (find(/Lá bài đang úp/)) look('Đã nhớ vai, làm lượt đêm');
  turn.screens.push(shape());
  const task = pageText();
  act_();
  while (button(/^Xong/).disabled) {
    wait(200);
    turn.waited += 200;
    if (turn.waited > 10_000) throw new Error('turn never ends');
  }
  tap(/^Xong/);
  if (find(/Lá bài đang úp/)) look('Đã nhớ vai, chuyền tiếp');
  return { turn, cards, task };
}

/** Wolves bite the first possible player; everybody else taps something harmless. */
function nightAction() {
  const text = pageText();
  const tiles = [...document.querySelectorAll<HTMLButtonElement>('main .grid button')].filter((b) => !b.disabled);
  if (text.includes('Ma sói: chọn nạn nhân.')) {
    if (text.includes('Bầy chưa chọn ai.')) fireEvent.click(tiles[0]!);
  } else if (text.includes('Cupid: chọn đúng 2 người.')) {
    fireEvent.click(tiles[0]!);
    fireEvent.click(tiles[1]!);
  } else if (text.includes('Đêm yên tĩnh.') || text.includes('Tiên tri: soi')) {
    fireEvent.click(tiles[0]!);
  }
}

function playRound(act_ = nightAction): Played[] {
  expectCleanPublicScreen();
  press('Bắt đầu vòng');
  return NAMES.map((name) => waitTurn(name, act_));
}

function expectSameTurns(played: Played[]) {
  const turns = played.map(({ turn }) => turn);
  expect(turns).toHaveLength(PLAYERS);
  for (const turn of turns) expect(turn).toEqual(turns[0]);
  expect(turns[0]!.waited).toBe(3000);
}

/** One step of the day. All vote blank, or in a lynch for `lynched`. */
function dayStep(lynched?: string) {
  if (find('Người chết nói lời cuối')) {
    press('Người chết nói lời cuối');
  } else if (pageText().includes('Lời cuối')) {
    const { turn } = waitTurn(heading(), () => {
      const heir = document.querySelector<HTMLButtonElement>('main .grid button:not(:disabled)');
      if (pageText().includes('chỉ định người kế nhiệm')) fireEvent.click(heir!);
    });
    expect(turn.waited).toBe(3000);
  } else if (find('Bắt đầu bỏ phiếu')) {
    expectCleanPublicScreen();
    press('Bắt đầu bỏ phiếu');
  } else if (find(/mở khóa$/)) {
    press(/mở khóa$/);
    expect(find('Nhật ký')).toBeNull();
    if (lynched && pageText().includes('Bỏ phiếu treo cổ')) {
      fireEvent.click(tile(lynched));
      press('Xác nhận phiếu');
    } else {
      press('Bỏ phiếu trắng');
    }
  } else if (find('Sang bỏ phiếu')) {
    expectCleanPublicScreen();
    press('Sang bỏ phiếu');
  } else {
    expectCleanPublicScreen();
    press(/^(Tiếp tục|Bầu lại)$/);
  }
}

const tile = (name: string) => button(new RegExp(`^${name}`));

describe('full Pass & Play game', () => {
  it('gives every seat the same turns, leaks nothing in public and reaches the end', { timeout: 30_000 }, () => {
    startGame();
    let nights = 0;
    let nightsWithDeadPlayers = 0;
    let deaths = 0;
    for (let step = 0; !pageText().includes('Toàn bộ vai được lật'); step++) {
      if (step > 200) throw new Error(`stuck at ${pageText()}`);
      if (find('Bắt đầu vòng')) {
        nights += 1;
        if (deaths > 0) nightsWithDeadPlayers += 1;
        expect(pageText()).toContain('Vòng 1/2');
        const first = playRound();
        expectSameTurns(first);
        // Cards are shown in night 1 only.
        expect(first.flatMap(({ cards }) => cards)).toHaveLength(nights === 1 ? PLAYERS : 0);
        if (nights === 1) expect(first.filter(({ cards }) => cards[0] === 'Ma sói')).toHaveLength(2);
        expect(pageText()).toContain('Vòng 2/2');
        expectSameTurns(playRound());
        expect(heading()).toBe('Trời sáng');
        expectCleanPublicScreen();
        deaths += document.querySelectorAll('main .big').length - (pageText().includes('Bình yên') ? 1 : 0);
      } else {
        dayStep();
      }
    }

    expect(nights).toBeGreaterThanOrEqual(3);
    expect(nightsWithDeadPlayers).toBeGreaterThanOrEqual(2);
    expect(heading()).toBe('Ma sói thắng');
    press('Xem nhật ký đầy đủ');
    expect(pageText()).toContain('Bầy Sói chọn');
    tap('Đóng');

    press('Chơi lại với nhóm này');
    expect(pageText()).toContain('Đêm 1');
    expect(find('Bắt đầu vòng')).not.toBeNull();
  });
});

describe('nights changed by a death', () => {
  interface Script {
    bite?: string[];
    /** Taps on the healing potion. */
    healTaps?: number;
    poison?: string;
  }

  /** Wolves and Witch follow the script; everybody else taps something harmless. */
  function scripted({ bite = [], healTaps = 0, poison }: Script) {
    return () => {
      const text = pageText();
      if (text.includes('Ma sói: chọn')) {
        // Later wolves start with the choice of the others.
        for (const name of bite) if (tile(name).getAttribute('aria-pressed') !== 'true') fireEvent.click(tile(name));
      } else if (text.includes('Bình cứu: ')) {
        for (let i = 0; i < healTaps; i++) tap('Bình cứu');
        if (poison) {
          tap('Bình độc');
          fireEvent.click(tile(poison));
        }
      } else {
        fireEvent.click(document.querySelector<HTMLButtonElement>('main .grid button:not(:disabled)')!);
      }
    };
  }

  /** Starts the same game twice: the first time only to read who has which card. */
  function startKnown(extra: string[], removed?: string[]): (role: string) => string[] {
    startGame(5, extra, removed);
    const cards = playRound().map((played) => played.cards[0]!);
    cleanup();
    startGame(5, extra, removed);
    return (role) => NAMES.filter((_, i) => cards[i] === role);
  }

  function toNight2(lynched?: string) {
    for (let step = 0; !find('Bắt đầu vòng'); step++) {
      if (step > 60) throw new Error(`stuck at ${pageText()}`);
      dayStep(lynched);
    }
    expect(pageText()).toContain('Đêm 2');
  }
  const taskOf = (played: Played[], name: string) => played[NAMES.indexOf(name)]!.task;
  const shownDead = () => [...document.querySelectorAll('main .big')].map((node) => node.textContent);

  it('two bites, a turned Cursed and a new Seer look like any other night', { timeout: 30_000 }, () => {
    const who = startKnown(['Sói con', 'Tiên tri tập sự', 'Kẻ bị nguyền'], ['Ma sói', 'Bảo vệ', 'Thợ săn']);
    const [wolf, cub, seer, pupil, witch, cursed] = ['Ma sói', 'Sói con', 'Tiên tri', 'Tiên tri tập sự', 'Phù thủy', 'Kẻ bị nguyền'].map(
      (role) => who(role)[0]!,
    ) as [string, string, string, string, string, string];
    const [a, b] = who('Dân thường') as [string, string];
    expectSameTurns(playRound(scripted({ bite: [cursed] })));
    expectSameTurns(playRound(scripted({ poison: cub })));
    expect(shownDead()).toEqual([cub]);
    toNight2(seer);

    const main = playRound(scripted({ bite: [a, b] }));
    expectSameTurns(main);
    expect(taskOf(main, cursed)).toContain('Bạn đã thành Ma sói. Đồng bọn: ');
    expect(taskOf(main, pupil)).toContain('Bạn đã thành Tiên tri.');
    for (const name of NAMES.filter((other) => other !== cursed && other !== pupil)) {
      expect(taskOf(main, name)).not.toContain('Bạn đã thành');
    }
    const [early, late] = [wolf, cursed].sort() as [string, string];
    expect(taskOf(main, early)).toContain('Sói con đã chết nên đêm nay được cắn 2 người.');
    expect(taskOf(main, early)).toContain('Bầy chưa chọn ai.');
    expect(taskOf(main, late)).toContain(`Bầy đang chọn ${a}, ${b}.`);
    for (const name of NAMES.filter((other) => other !== wolf && other !== cursed)) {
      expect(taskOf(main, name)).toContain(name === pupil ? 'Tiên tri: soi' : 'Đêm yên tĩnh.');
    }

    // The second tap moves the potion from the first victim to the second.
    const last = playRound(scripted({ healTaps: 2 }));
    expectSameTurns(last);
    expect(taskOf(last, witch)).toContain(`Đêm nay Sói cắn ${a}, ${b}.`);
    expect(shownDead()).toEqual([a]);
    expectCleanPublicScreen();
  });

  it('a night without a bite looks like any other night', { timeout: 30_000 }, () => {
    const who = startKnown(['Người bệnh']);
    const [sick] = who('Người bệnh') as [string];
    const [witch] = who('Phù thủy') as [string];
    expectSameTurns(playRound(scripted({ bite: [sick] })));
    expectSameTurns(playRound(scripted({})));
    expect(shownDead()).toEqual([sick]);
    toNight2();

    const main = playRound(scripted({}));
    expectSameTurns(main);
    for (const name of NAMES) {
      const blocked = expect(taskOf(main, name));
      if (who('Ma sói').includes(name)) blocked.toContain('Bầy đã cắn Người bệnh nên đêm nay không cắn được ai.');
      else blocked.not.toMatch(/Người bệnh|không cắn được/);
    }
    const last = playRound(scripted({}));
    expectSameTurns(last);
    expect(taskOf(last, witch)).toContain('Đêm nay không có ai bị Sói cắn.');
    expect(pageText()).toContain('Bình yên');
    expectCleanPublicScreen();
  });
});

describe('role cards in the first round of night 1', () => {
  const CARD_HINT = 'Vòng này mỗi người xem lá bài của mình rồi làm lượt đêm luôn';
  /** Text that starts the task of a role in the round where it acts. */
  const TASKS: Record<string, Record<string, string>> = {
    main: { 'Ma sói': 'Ma sói: chọn', 'Bảo vệ': 'Bảo vệ: chọn', 'Tiên tri': 'Tiên tri: soi' },
    cupid: { Cupid: 'Cupid: chọn' },
    thief: { 'Ăn trộm': 'Ăn trộm: đổi' },
  };

  function startFirstRound(extra: string[]) {
    startGame(5, extra);
    // No separate pass-around for the cards: the game opens with night 1.
    expect(heading()).toBe('Trời tối, cả làng đi ngủ');
    expect(pageText()).toContain('Đêm 1');
    expect(pageText()).toContain(CARD_HINT);
  }

  it.each([
    ['main', [], 2, 1],
    ['cupid', ['Cupid'], 3, 1],
    ['thief', ['Ăn trộm'], 3, 2],
  ] as const)('first round %s: every seat sees the card and acts in one hold', (kind, extra, rounds, looks) => {
    startFirstRound([...extra]);
    expect(pageText()).toContain(`Vòng 1/${rounds}`);
    const first = playRound();
    expectSameTurns(first);
    for (const { turn, cards, task } of first) {
      expect(turn.screens).toHaveLength(looks + 1);
      expect(cards).toHaveLength(looks);
      expect(task).toContain(TASKS[kind]![cards[0]!] ?? 'Đêm yên tĩnh.');
    }
    const actors = first.filter(({ task }) => !task.includes('Đêm yên tĩnh.'));
    expect(actors.length).toBeGreaterThan(0);

    expect(pageText()).toContain(`Vòng 2/${rounds}`);
    expect(pageText()).not.toContain(CARD_HINT);
    const second = playRound();
    expectSameTurns(second);
    expect(second.flatMap(({ cards }) => cards)).toEqual([]);
  });

  it.each([0, 1, null])('shows every seat the current card after the thief round (spare %s)', (spare) => {
    startFirstRound(['Ăn trộm']);
    let taken = 'Ăn trộm';
    const played = playRound(() => {
      if (!pageText().includes('Ăn trộm: đổi lá bài.') || spare === null) return;
      const tile = document.querySelectorAll<HTMLButtonElement>('main .grid button')[spare]!;
      taken = tile.textContent!;
      fireEvent.click(tile);
    });
    expectSameTurns(played);
    expect(played.filter(({ cards }) => cards[0] === 'Ăn trộm')).toHaveLength(1);
    if (spare !== null) expect(taken).not.toBe('Ăn trộm');
    for (const { cards } of played) expect(cards[1]).toBe(cards[0] === 'Ăn trộm' ? taken : cards[0]);
  });

  it('starts the night timer and the wait only after the card', () => {
    startFirstRound([]);
    press('Bắt đầu vòng');
    press(/mở khóa$/);
    wait(60_000);
    holdCard();
    press('Đã nhớ vai, làm lượt đêm');
    expect(document.querySelector<HTMLElement>('.bar i')!.style.width).toBe('100%');
    expect(pageText()).not.toContain('Hết giờ gợi ý');
    expect(button('Xong (3)').disabled).toBe(true);
  });
});

describe('private screens', () => {
  it('shows the card only while it is pressed and needs one look before passing on', () => {
    startGame();
    press('Bắt đầu vòng');
    press(/mở khóa$/);
    const card = button(/Lá bài đang úp/);
    const isHidden = () => card.textContent!.includes('Lá bài đang úp');
    expect(button('Đã nhớ vai, làm lượt đêm').disabled).toBe(true);

    fireEvent.pointerDown(card, { button: 0 });
    expect(isHidden()).toBe(false);
    fireEvent.pointerCancel(card);
    expect(isHidden()).toBe(true);
    fireEvent.pointerDown(card, { button: 0 });
    fireEvent.blur(window);
    expect(isHidden()).toBe(true);
    for (const key of [' ', 'Enter']) {
      fireEvent.keyDown(card, { key });
      expect(isHidden()).toBe(false);
      fireEvent.keyUp(card, { key });
      expect(isHidden()).toBe(true);
    }
    expect(fireEvent.contextMenu(card)).toBe(false);
    expect(button('Đã nhớ vai, làm lượt đêm').disabled).toBe(false);
  });

  it('does not unlock the next player with a double tap', () => {
    startGame();
    press('Bắt đầu vòng');
    waitTurn('Người 1', () => undefined);
    tap('Tôi là Người 2 – mở khóa');
    expect(find('Tôi là Người 2 – mở khóa')).not.toBeNull();
    press('Tôi là Người 2 – mở khóa');
    expect(find(/Lá bài đang úp/)).not.toBeNull();
  });
});

describe('timers', () => {
  function toElection() {
    startGame();
    // Nobody acts: a peaceful night.
    for (let round = 0; round < 2; round++) {
      press('Bắt đầu vòng');
      for (const name of NAMES) waitTurn(name, () => undefined);
    }
    press('Tiếp tục');
    press('Bắt đầu bỏ phiếu');
  }

  it('only reminds at night, casts a blank ballot after 60s and opens the vote after the discussion', () => {
    toElection();
    press('Tôi là Người 1 – mở khóa');
    wait(59_800);
    expect(heading()).toBe('Người 1 bỏ phiếu');
    wait(200);
    // The next player gets a locked screen, however long the phone was asleep.
    expect(heading()).toBe('Người 2');
    wait(600_000);
    expect(heading()).toBe('Người 2');

    for (const name of NAMES.slice(1)) {
      press(`Tôi là ${name} – mở khóa`);
      tap(/^Người 3/);
      press('Xác nhận phiếu');
    }
    expect(pageText()).toContain('Người 3 là Thị trưởng');
    expect(screen.getByRole('table').textContent).toBe('NgườiSố phiếuNgười 37');
    press('Tiếp tục');

    wait(60_000);
    press('Tạm dừng');
    wait(600_000);
    expect(heading()).toBe('Cả làng thảo luận');
    press('Tiếp tục đếm');
    wait(120_000);
    expect(heading()).toBe('Bỏ phiếu treo cổ');
  });

  it('never submits a night turn by itself', () => {
    startGame();
    press('Bắt đầu vòng');
    press(/mở khóa$/);
    holdCard();
    press('Đã nhớ vai, làm lượt đêm');
    expect(pageText()).not.toContain('Hết giờ gợi ý');
    wait(120_000);
    expect(heading()).toBe('Đến lượt bạn, Người 1');
    expect(pageText()).toContain('Hết giờ gợi ý');
  });
});

describe('setup and sheets', () => {
  it('blocks an invalid setup with a reason', () => {
    render(<App rng={seededRng(1)} />);
    press('Ván mới');
    for (let i = 0; i < 5; i++) tap('Xóa người 1');
    press('Tiếp: chia vai');
    expect(screen.getByRole('alert').textContent).toContain('Cần từ 4 đến 30 người chơi.');
    expect(button('Bắt đầu ván').disabled).toBe(true);
  });

  it('follows the suggestion until roles are edited by hand', () => {
    render(<App rng={seededRng(1)} />);
    press('Ván mới');
    press('Tiếp: chia vai');
    expect(button('Bắt đầu ván').disabled).toBe(false);
    tap('Thêm Kẻ chán đời');
    expect(screen.getByRole('alert').textContent).toBe('Có 9 lá bài cho 8 người. Thừa 1 lá.');
    tap('Bớt Dân thường');
    expect(button('Bắt đầu ván').disabled).toBe(false);
    tap('Dùng lại gợi ý');
    expect(find('Bớt Kẻ chán đời')!.disabled).toBe(true);
  });

  it('closes a sheet with Esc, keeps Tab inside and asks before quitting', () => {
    startGame();
    tap('Nhật ký');
    const dialog = screen.getByRole('dialog');
    expect(document.activeElement).toBe(dialog);
    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(button('Đóng'));
    fireEvent.keyDown(button('Đóng'), { key: 'Tab' });
    expect(document.activeElement).toBe(button('Thoát ván…'));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();

    tap('Nhật ký');
    tap('Thoát ván…');
    expect(pageText()).toContain('không khôi phục được');
    tap('Thoát ván');
    expect(heading()).toBe('Ma Sói');
  });
});
