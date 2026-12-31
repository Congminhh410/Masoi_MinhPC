// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { ROLES, ROLE_IDS, defaultRules } from '../src/engine';
import type { HouseRules } from '../src/engine';
import { saveRoom, savedRoom } from '../src/online/savedRoom';
import type { SavedGame } from '../src/passplay/savedGame';
import { cue, setSound } from '../src/ui/sound';
import { dayFlow, nightFlow, roleGuide, winText } from '../src/ui/roleGuide';
import { seededRng } from './helpers';

const TAP_GUARD = 400;
/** How long a finger must rest on a card. */
const HOLD = 250;
const PLAYERS = 8;
const NAMES = Array.from({ length: PLAYERS }, (_, i) => `Người ${i + 1}`);

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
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

/** Waits until "Xong" can be pressed. */
function waitDone() {
  wait(3000);
  tap(/^Xong/);
}

/** Leaves a private screen: only public ones can quit, so the round is played to its end. */
function tapQuit() {
  while (!find('Nhật ký')) {
    press(/mở khóa$/);
    if (find(/Lá bài đang úp/)) {
      holdCard();
      press('Đã nhớ vai, làm lượt đêm');
    }
    waitDone();
  }
  tap('Nhật ký');
  tap('Thoát ván…');
  tap('Thoát ván');
}

/** Waits out the double-tap guard first. */
function press(name: string | RegExp) {
  wait(TAP_GUARD);
  tap(name);
}

function open(seed = 5) {
  render(
    <StrictMode>
      <App rng={seededRng(seed)} />
    </StrictMode>,
  );
}

/** The page is closed and opened again. */
function reload() {
  cleanup();
  open();
}

/** `extra` roles replace `removed` ones, or villagers, in the suggested deck. `switches`: rules to turn on. */
function startGame(seed = 5, extra: string[] = [], removed = extra.map(() => 'Dân thường'), mayor = true, switches: string[] = []) {
  open(seed);
  press('Ván mới');
  press('Tiếp: chia vai');
  extra.forEach((role, i) => {
    tap(`Thêm ${role}`);
    tap(`Bớt ${removed[i]}`);
  });
  press('3. Luật');
  for (const rule of [...(mayor ? ['Chơi có Thị trưởng'] : []), ...switches]) fireEvent.click(screen.getByLabelText(rule));
  press('Bắt đầu ván');
}

/** Presses the card and returns the role name on it. */
function holdCard(): string {
  const card = button(/Lá bài đang úp/);
  fireEvent.pointerDown(card, { button: 0 });
  wait(HOLD);
  const shown = card.querySelector('.name')!.textContent!;
  fireEvent.pointerUp(card);
  return shown;
}

/** The announcement of the round. Null: the screen has none. */
const nightfall = () => document.querySelector('.nightfall')?.textContent ?? null;

function expectNoSecret() {
  const names = Object.values(ROLES).map((role) => role.name);
  const page = document.body.cloneNode(true) as HTMLElement;
  // It names the roles of the deck, see "the announcement of the night".
  page.querySelector('.nightfall')?.remove();
  // A Fool who showed the card is public, and stays in the log.
  const secretText = page.textContent!.replace(/Người \d+ lật bài Thằng ngốc và được sống\./g, '');
  expect(names.filter((name) => secretText.includes(name))).toEqual([]);
  expect(page.textContent).not.toMatch(/Sói chọn|Sói cắn|Sói con|soi |bí mật\)/);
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
  // The lock screen is public: the same menu for every seat, and nothing secret in it.
  expectCleanPublicScreen();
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

/** A day screen in the middle of the table: nobody unlocks anything and no votes are counted. */
function expectTableScreen() {
  expectCleanPublicScreen();
  expect(find(/mở khóa$/)).toBeNull();
  expect(screen.queryByRole('table')).toBeNull();
  expect(pageText()).not.toMatch(/Số phiếu|Kiểm phiếu|phiếu trắng/i);
}

/** Picks and confirms on the one screen of a table vote. */
function decide(choice: string) {
  expect(button(/^Xác nhận/).disabled).toBe(true);
  press(new RegExp(`^${choice}`));
  press(/^Xác nhận: /);
  if (heading().endsWith('đang trên giàn')) {
    expectTableScreen();
    press('Quyết định sống chết');
    expectTableScreen();
    press('Treo');
    // The table knows its votes: only the fate is shown.
    expect(heading()).toMatch(/^(CHẾT|SỐNG) /);
    return;
  }
  expect(heading()).toBe('Kết quả');
}

/** One step of the day. The table elects the first player it can, and lynches `lynched` or nobody. */
function dayStep(lynched = 'Không treo ai') {
  if (find(/mở khóa$/)) {
    press(/mở khóa$/);
    fireEvent.click(document.querySelector('main .grid button')!);
    press(/^Trao chức cho /);
  } else if (heading() === 'Ai làm Thị trưởng?') {
    expectTableScreen();
    decide(document.querySelector('main .grid .who')!.firstChild!.textContent!);
  } else if (heading() === 'Cả làng giơ tay') {
    expectTableScreen();
    decide(lynched);
  } else if (find('Bỏ phiếu ngay')) {
    expectTableScreen();
    press('Bỏ phiếu ngay');
  } else {
    expectTableScreen();
    press(/^(Người chết nói lời cuối|Vào thảo luận|Tiếp tục|Sang đêm \d+)$/);
  }
}

/** The names of the open list, from the first cell to the last. */
const shownNames = () => [...document.querySelectorAll('main .grid .who')].map((node) => /Người \d/.exec(node.textContent!)![0]);

const tile = (name: string) => button(new RegExp(`^${name}`));

/** Nobody acts, so nobody dies. */
function quietNight() {
  for (let round = 0; round < 2; round++) {
    press('Bắt đầu vòng');
    for (const name of NAMES) waitTurn(name, () => undefined);
  }
}

interface Script {
  bite?: string[];
  /** Taps on the healing potion. */
  healTaps?: number;
  poison?: string;
  /** Whom the Hunter would take along. */
  drag?: string;
}

/** Wolves, Witch and Hunter follow the script; everybody else taps something harmless. */
function scripted({ bite = [], healTaps = 0, poison, drag }: Script) {
  return () => {
    const text = pageText();
    if (text.includes('Ma sói: chọn')) {
      // Later wolves start with the choice of the others.
      for (const name of bite) if (tile(name).getAttribute('aria-pressed') !== 'true') fireEvent.click(tile(name));
    } else if (text.includes('Thợ săn: chọn')) {
      if (drag) fireEvent.click(tile(drag));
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
function startKnown(extra: string[], removed?: string[], switches?: string[]): (role: string) => string[] {
  startGame(5, extra, removed);
  const cards = playRound().map((played) => played.cards[0]!);
  cleanup();
  localStorage.clear();
  startGame(5, extra, removed, true, switches);
  return (role) => NAMES.filter((_, i) => cards[i] === role);
}

/** Opens "Luật vai", returns its text and closes it. */
function readRoles(): string {
  tap('Luật vai');
  const content = screen.getByRole('dialog', { name: 'Luật vai' }).textContent!;
  fireEvent.click(screen.getAllByRole('button', { name: 'Đóng' })[0]!);
  expect(screen.queryByRole('dialog')).toBeNull();
  return content;
}

describe('the rules for wolves with a phone each', () => {
  it('are not offered on a shared device, nor is the way to tap on an own phone explained', () => {
    // The suggested deck has a Witch.
    open();
    press('Ván mới');
    press('Tiếp: chia vai');
    press('3. Luật');
    expect(pageText()).toContain('Chơi có Thị trưởng');
    expect(pageText()).not.toMatch(/Sói được cắn Sói|Sói phải cắn|trùng Sói con/);
    press('Bắt đầu ván');
    const guide = readRoles();
    expect(guide).toContain('Phù thủy');
    expect(guide).not.toMatch(/Bấm thế nào|Trăng = cứu/);
  });
});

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
        // The last night leads to the end at once.
        if (pageText().includes('Toàn bộ vai được lật')) break;
        expect(heading()).toBe('Trời sáng');
        expectCleanPublicScreen();
        deaths += document.querySelectorAll('.corpse').length;
      } else {
        dayStep();
      }
    }

    expect(nights).toBeGreaterThanOrEqual(3);
    expect(nightsWithDeadPlayers).toBeGreaterThanOrEqual(2);
    expect(heading()).toBe('Ma sói thắng');
    expect(pageText()).toMatch(/Đêm qua: .+ đã chết\./);
    press('Xem nhật ký đầy đủ');
    expect(pageText()).toContain('Bầy Sói chọn');
    tap('Đóng');

    press('Chơi lại với nhóm này');
    expect(pageText()).toContain('Đêm 1');
    expect(find('Bắt đầu vòng')).not.toBeNull();
  });
});

describe('nights changed by a death', () => {
  function toNight2(lynched?: string) {
    for (let step = 0; !find('Bắt đầu vòng'); step++) {
      if (step > 60) throw new Error(`stuck at ${pageText()}`);
      dayStep(lynched);
    }
    expect(pageText()).toContain('Đêm 2');
  }
  /** Who was told that the Wolf Cub died, and how. */
  const cubNewsOf = (played: Played[]) =>
    played.flatMap(({ task }, seat) => {
      const news = /Sói con đã chết\. Đêm nay [^.]*\./.exec(task);
      return news ? [[NAMES[seat], news[0]]] : [];
    });
  /** Edits the stored game and opens it again. */
  function changeSave(change: (state: Record<string, any>) => void) {
    const record = JSON.parse(localStorage.getItem('ma-soi.game')!) as { state: Record<string, any> };
    change(record.state);
    localStorage.setItem('ma-soi.game', JSON.stringify(record));
    reload();
  }
  const taskOf = (played: Played[], name: string) => played[NAMES.indexOf(name)]!.task;
  const shownDead = () => [...document.querySelectorAll('.corpse b')].map((node) => node.textContent!.replace(/ đã chết$/, ''));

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
    expect(cubNewsOf(main)).toEqual([wolf, cursed].sort().map((name) => [name, 'Sói con đã chết. Đêm nay bầy được cắn 2 người.']));
    expect(taskOf(main, early)).toContain('Ma sói: chọn tối đa 2 nạn nhân.');
    expect(taskOf(main, early)).not.toContain('Bầy đã cắn Người bệnh.');
    expect(taskOf(main, early)).toContain('Bầy chưa chọn ai.');
    // A dead mate stays in the line and is marked, a living one is not.
    expect(taskOf(main, wolf)).toContain(`${cub} (đã chết)`);
    expect(taskOf(main, wolf)).not.toContain(`${cursed} (đã chết)`);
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

    // Told in one night only.
    while (!find('Bắt đầu vòng')) dayStep();
    expect(pageText()).toContain('Đêm 3');
    expect(cubNewsOf(playRound(scripted({})))).toEqual([]);
  });

  it.each([
    ['block', 'Sói con đã chết. Đêm nay không cắn được ai.', 'Ma sói: đêm nay không cắn được.'],
    ['cubOnly', 'Sói con đã chết. Đêm nay chỉ cắn được 1 người.', 'Ma sói: chọn nạn nhân.'],
  ])('the Wolf Cub and the Diseased die, "%s": only living wolves are told', { timeout: 30_000 }, (diseasedCub, news, task) => {
    const who = startKnown(['Sói con', 'Người bệnh'], ['Ma sói', 'Bảo vệ']);
    const [wolf, cub, sick] = ['Ma sói', 'Sói con', 'Người bệnh'].map((role) => who(role)[0]!) as [string, string, string];
    // Not offered on a shared device, but the text must be right for it.
    changeSave((state) => (state.config.rules.diseasedCub = diseasedCub));
    // It opens in the first turn, not at the introduction.
    expectSameTurns(NAMES.map((name) => waitTurn(name, scripted({ bite: [sick] }))));
    expectSameTurns(playRound(scripted({ poison: cub })));
    expect(shownDead().sort()).toEqual([cub, sick].sort());
    toNight2();

    const main = playRound(scripted({}));
    expectSameTurns(main);
    expect(cubNewsOf(main)).toEqual([[wolf, news]]);
    expect(taskOf(main, wolf)).toContain(`${task} Bầy đã cắn Người bệnh. Đồng bọn: ${cub} (đã chết).`);
    for (const name of NAMES.filter((other) => other !== wolf)) expect(taskOf(main, name)).not.toMatch(/Sói con|Người bệnh/);
  });

  it('a save from before the news of the Wolf Cub opens and still tells it', { timeout: 30_000 }, () => {
    const who = startKnown(['Sói con'], ['Ma sói']);
    const cub = who('Sói con')[0]!;
    playRound(scripted({}));
    playRound(scripted({ poison: cub }));
    toNight2();
    changeSave((state) => delete state.cubDied);
    const main = NAMES.map((name) => waitTurn(name, scripted({})));
    expect(cubNewsOf(main).map(([name]) => name)).toEqual(who('Ma sói'));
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

describe('the announcement of the night', { timeout: 30_000 }, () => {
  const GUARD = 'Bảo vệ che một người';
  const WOLF = 'Ma sói chọn nạn nhân';
  const SEER = 'Tiên tri soi một người';
  const HUNTER = 'Thợ săn chọn người đi cùng';
  const WITCH = 'Phù thủy cứu hoặc độc';

  /** The introduction of every round up to the morning. Nobody acts. */
  function announced(): string[] {
    const lines: string[] = [];
    while (find('Bắt đầu vòng')) {
      expect(heading()).toBe('Đêm xuống, mọi người đi ngủ');
      expect(pageText()).toContain('Những vai hành động ở vòng này:');
      expect(nightfall()).not.toMatch(/Người \d/);
      lines.push(nightfall()!);
      press('Bắt đầu vòng');
      for (const name of NAMES) {
        expect(nightfall()).toBeNull();
        waitTurn(name, nightAction);
      }
    }
    return lines;
  }

  it('names the acting roles of the deck, round by round', () => {
    startGame(5, ['Cupid']);
    expect(announced()).toEqual(['Cupid ghép đôi', GUARD + WOLF + SEER + HUNTER, WITCH]);
    cleanup();
    localStorage.clear();
    startGame(5, ['Ăn trộm']);
    expect(announced()[0]).toBe('Ăn trộm đổi bài');
  });

  it('leaves out what is not in the deck, and calls a lone Wolf Cub by the name of the pack', () => {
    startGame(5, ['Sói con', 'Tiên tri tập sự', 'Dân thường'], ['Ma sói', 'Bảo vệ', 'Ma sói']);
    expect(announced()).toEqual([WOLF + SEER + HUNTER, WITCH]);
  });

  it('still names the roles of the dead', () => {
    const who = startKnown([]);
    const [seer, guard] = [who('Tiên tri')[0]!, who('Bảo vệ')[0]!];
    playRound(scripted({ bite: [seer] }));
    playRound(scripted({ poison: guard }));
    expect(document.querySelectorAll('.corpse')).toHaveLength(2);
    while (!find('Bắt đầu vòng')) dayStep();
    expect(pageText()).toContain('Đêm 2');
    expect(announced()).toEqual([GUARD + WOLF + SEER + HUNTER, WITCH]);
  });
});

describe('role cards in the first round of night 1', () => {
  const CARD_HINT = 'Vòng này mỗi người xem lá bài của mình rồi làm lượt đêm luôn';
  /** Text that starts the task of a role in the round where it acts. */
  const TASKS: Record<string, Record<string, string>> = {
    main: { 'Ma sói': 'Ma sói: chọn', 'Bảo vệ': 'Bảo vệ: chọn', 'Tiên tri': 'Tiên tri: soi', 'Thợ săn': 'Thợ săn: chọn' },
    cupid: { Cupid: 'Cupid: chọn' },
    thief: { 'Ăn trộm': 'Ăn trộm: đổi' },
  };

  function startFirstRound(extra: string[]) {
    startGame(5, extra);
    // No separate pass-around for the cards: the game opens with night 1.
    expect(heading()).toBe('Đêm xuống, mọi người đi ngủ');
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
    wait(HOLD - 1);
    fireEvent.pointerUp(card);
    wait(HOLD);
    expect(isHidden()).toBe(true);
    // A tap is not a look.
    expect(button('Đã nhớ vai, làm lượt đêm').disabled).toBe(true);
    fireEvent.pointerDown(card, { button: 0 });
    wait(HOLD);
    expect(isHidden()).toBe(false);
    fireEvent.pointerCancel(card);
    expect(isHidden()).toBe(true);
    fireEvent.pointerDown(card, { button: 0 });
    wait(HOLD);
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

describe('day on the table', { timeout: 30_000 }, () => {
  const clock = () => screen.getByRole('timer').textContent;
  const lastNight = () => document.querySelector('.gone')!.textContent;
  const roster = () => [...document.querySelectorAll('.roster li')].map((item) => item.textContent);

  /** Leaves dawn and last words, elects `mayor` and stops at the full clock of the discussion. */
  function toDiscussion(mayor: string) {
    for (let step = 0; heading() !== 'Ai làm Thị trưởng?'; step++) {
      if (step > 10) throw new Error(`stuck at ${pageText()}`);
      dayStep();
    }
    decide(mayor);
    press('Tiếp tục');
    expect([heading(), clock()]).toEqual(['Cả làng thảo luận', '3:00']);
  }
  function quietStart() {
    startGame();
    quietNight();
    toDiscussion('Người 3');
  }

  it('elects and lynches on one screen each, and nobody dies when the table agrees on it', () => {
    startGame();
    quietNight();
    press('Tiếp tục');
    expect(heading()).toBe('Ai làm Thị trưởng?');
    expect(find(/^Không treo ai/)).toBeNull();
    expect(find(/^Quay lại/)).toBeNull();
    // No timer: the table takes as long as it needs.
    wait(600_000);
    tap(/^Người 2/);
    tap(/^Người 2/);
    expect(button('Xác nhận').disabled).toBe(true);
    tap(/^Người 2/);
    tap(/^Người 3/);
    expect(tile('Người 2').getAttribute('aria-pressed')).toBe('false');
    tap('Xác nhận: Người 3 làm Thị trưởng');
    expect(pageText()).toContain('Người 3 là Thị trưởng. Phiếu treo cổ tính 2.');
    expectTableScreen();
    press('Tiếp tục');
    expect(roster()[2]).toBe('Người 3Thị trưởng');

    press('Bỏ phiếu ngay');
    expectTableScreen();
    expect(document.querySelectorAll('main .grid button')).toHaveLength(PLAYERS);
    tap(/^Người 1/);
    expect(find('Xác nhận: đưa Người 1 lên giàn')).not.toBeNull();
    press(/^Không treo ai/);
    expect(tile('Người 1').getAttribute('aria-pressed')).toBe('false');
    press('Xác nhận: không treo ai');
    expect(document.querySelector('main .notice')!.textContent).toBe('Không ai bị treo.');
    expectTableScreen();
    press('Tiếp tục');
    expect(pageText()).toContain('Đêm 2');
    quietNight();
    press('Vào thảo luận');
    expect(roster()).toHaveLength(PLAYERS);
  });

  it('can lynch a revealed Fool, but not elect the dead', () => {
    const who = startKnown(['Thằng ngốc']);
    const [fool, dead, seer] = ['Thằng ngốc', 'Dân thường', 'Tiên tri'].map((role) => who(role)[0]!) as [string, string, string];
    playRound(scripted({ bite: [dead] }));
    playRound(scripted({}));
    for (let step = 0; heading() !== 'Ai làm Thị trưởng?'; step++) {
      if (step > 10) throw new Error(`stuck at ${pageText()}`);
      dayStep();
    }
    expect(find(new RegExp(`^${dead}`))).toBeNull();
    toDiscussion(seer);
    press('Bỏ phiếu ngay');
    decide(fool);
    expect(heading()).toBe(`SỐNG ${fool}`);
    expect(pageText()).toContain('Lật bài Thằng ngốc: được sống, mất quyền bỏ phiếu.');
    press('Sang đêm 2');
    quietNight();
    press('Vào thảo luận');
    expect(roster()).toContain(`${fool}Thằng ngốcmất quyền bầu`);
    press('Bỏ phiếu ngay');
    expect(tile(fool).textContent).toBe(`${fool}Thằng ngốc, mất quyền bầu`);
    decide(fool);
    expect(heading()).toBe(`CHẾT ${fool}`);
  });

  it('lets the accused speak on the clock, then takes only the decision of the table', () => {
    quietStart();
    press('Bỏ phiếu ngay');
    tap(/^Người 1/);
    press('Xác nhận: đưa Người 1 lên giàn');
    expect([heading(), clock()]).toEqual(['Người 1 đang trên giàn', '0:30']);
    expect(pageText()).toContain('Ngày 1 · Trăng trối');
    wait(29_800);
    expect(heading()).toBe('Người 1 đang trên giàn');
    wait(200);
    expect(heading()).toBe('Treo cổ Người 1?');
    expect([...document.querySelectorAll('.foot button')].map((node) => node.textContent)).toEqual(['Treo', 'Tha']);
    expect(document.querySelector('main .grid')).toBeNull();
    expectTableScreen();
    // No timer: the table takes as long as it needs.
    wait(600_000);
    press('Tha');
    expect(heading()).toBe('SỐNG Người 1');
    expect(pageText()).toContain('Thoát giàn treo.');
    expectTableScreen();
    press('Sang đêm 2');
    expect(pageText()).toContain('Đêm 2');
    quietNight();
    press('Vào thảo luận');
    expect(roster()).toHaveLength(PLAYERS);
    press('Bỏ phiếu ngay');
    decide('Người 1');
    expect(heading()).toBe('CHẾT Người 1');
    expect(pageText()).toContain('Bị dân làng treo cổ.');
  });

  it('adds exactly 30 s, running or paused, and opens the vote at the end', () => {
    quietStart();
    wait(60_000);
    expect(clock()).toBe('2:00');
    tap('+30 giây');
    expect(clock()).toBe('2:30');
    expect(screen.getByRole('status').textContent).toBe('Đã cộng 30 giây');
    tap('Tạm dừng');
    expect(pageText()).toContain('Đang tạm dừng');
    wait(600_000);
    expect(clock()).toBe('2:30');
    tap('+30 giây');
    tap('+30 giây');
    expect(clock()).toBe('3:30');
    expect(screen.getByRole('status').textContent).toBe('Đã cộng 90 giây');
    expect(document.querySelector<HTMLElement>('.bar i')!.style.width).toBe('100%');
    tap('Tiếp tục');
    wait(209_800);
    expect([heading(), clock()]).toEqual(['Cả làng thảo luận', '0:01']);
    wait(200);
    expect(heading()).toBe('Cả làng giơ tay');
  });

  it('goes back to the discussion with the time that was left', () => {
    quietStart();
    wait(60_000);
    tap('Bỏ phiếu ngay');
    // The clock stands still, however long the vote was open.
    wait(600_000);
    tap(/^Người 1/);
    tap('Quay lại thảo luận (2:00)');
    expect([heading(), clock()]).toEqual(['Cả làng thảo luận', '2:00']);
    wait(10_000);
    expect(clock()).toBe('1:50');

    tap('Tạm dừng');
    tap('Bỏ phiếu ngay');
    expect(button('Xác nhận').disabled).toBe(true);
    wait(60_000);
    tap('Quay lại thảo luận (1:50)');
    wait(60_000);
    expect(clock()).toBe('1:50');
    expect(find('Tiếp tục')).not.toBeNull();
  });

  it('comes back from a time-out to a clock paused at 0:00', () => {
    quietStart();
    wait(180_000);
    expect(heading()).toBe('Cả làng giơ tay');
    wait(60_000);
    tap('Quay lại thảo luận (0:00)');
    wait(60_000);
    expect([heading(), clock()]).toEqual(['Cả làng thảo luận', '0:00']);
    tap('+30 giây');
    wait(60_000);
    expect(clock()).toBe('0:30');
    tap('Tiếp tục');
    wait(29_800);
    expect(heading()).toBe('Cả làng thảo luận');
    wait(200);
    expect(heading()).toBe('Cả làng giơ tay');

    tap('Quay lại thảo luận (0:00)');
    press('Tiếp tục');
    wait(200);
    expect(heading()).toBe('Cả làng giơ tay');
  });

  it('names who died last night without a cause or a role', () => {
    const who = startKnown([]);
    const [a, b] = who('Dân thường') as [string, string];
    playRound(scripted({ bite: [a] }));
    playRound(scripted({ poison: b }));
    toDiscussion(NAMES.find((name) => name !== a && name !== b)!);
    expect(lastNight()).toBe(`Bị loại đêm qua${[a, b].sort().join('')}`);
    expect(roster()).toHaveLength(PLAYERS - 2);
    expectTableScreen();
    expect(pageText()).not.toMatch(/độc|Sói/);
  });

  it('says that nobody died in a peaceful night', () => {
    quietStart();
    expect(lastNight()).toBe('Đêm qua không ai bị loại');
    expect(roster()).toHaveLength(PLAYERS);
    expectTableScreen();
  });
});

describe('deaths of the night', { timeout: 30_000 }, () => {
  const LAST_WORDS = 'Người chết ban đêm được trăng trối';
  const HEIR = 'Thị trưởng chọn người kế nhiệm';
  const shownDead = () => [...document.querySelectorAll('.corpse b')].map((node) => node.textContent!.replace(/ đã chết$/, ''));

  /** Elects `mayor` after a quiet first night, lynches nobody, then the wolves bite the Mayor. */
  function mayorDies(mayor: string) {
    quietNight();
    press('Tiếp tục');
    decide(mayor);
    while (!find('Bắt đầu vòng')) dayStep();
    playRound(scripted({ bite: [mayor] }));
    playRound(scripted({}));
    expect(shownDead()).toEqual([mayor]);
  }

  it('take along whom the Hunter picked, without a cause, and nobody speaks unless the group wants it', () => {
    const who = startKnown([]);
    const [hunter, seer] = [who('Thợ săn')[0]!, who('Tiên tri')[0]!];
    expectSameTurns(playRound(scripted({ bite: [hunter], drag: seer })));
    expectSameTurns(playRound(scripted({})));
    expect(shownDead()).toEqual([hunter, seer].sort());
    expectTableScreen();
    expect(pageText()).not.toMatch(/kéo theo|chết theo/);
    press('Tiếp tục');
    expect(heading()).toBe('Ai làm Thị trưởng?');
  });

  it('are followed by public last words with a clock, one after another, also after a reload', () => {
    const who = startKnown([], undefined, [LAST_WORDS]);
    const [hunter, seer] = [who('Thợ săn')[0]!, who('Tiên tri')[0]!];
    playRound(scripted({ bite: [hunter], drag: seer }));
    playRound(scripted({}));
    press('Người chết nói lời cuối');
    const [first, second] = [hunter, seer].sort() as [string, string];
    const speaker = () => [heading(), screen.getByRole('timer').textContent];
    expect(speaker()).toEqual([`Lời cuối của ${first}`, '0:30']);
    expectTableScreen();
    wait(10_000);
    press('Tiếp tục');
    expect(speaker()).toEqual([`Lời cuối của ${second}`, '0:30']);
    reload();
    expect(speaker()).toEqual([`Lời cuối của ${second}`, '0:30']);
    wait(29_800);
    expect(heading()).toBe(`Lời cuối của ${second}`);
    wait(200);
    expect(heading()).toBe('Ai làm Thị trưởng?');
  });

  it('take the title of the Mayor away', () => {
    const mayor = startKnown([])('Tiên tri')[0]!;
    mayorDies(mayor);
    expect(pageText()).toContain('Thị trưởng đã chết. Làng không còn phiếu tính 2.');
    press('Vào thảo luận');
    press('Bỏ phiếu ngay');
    expect(pageText()).not.toContain('Phiếu Thị trưởng tính 2.');
  });

  it('let the former Mayor name the next one in private, then tell everybody', () => {
    const who = startKnown([], undefined, [HEIR]);
    const [mayor, heir] = [who('Tiên tri')[0]!, who('Bảo vệ')[0]!];
    mayorDies(mayor);
    expect(pageText()).toContain('Thị trưởng đã chết.');
    expect(pageText()).not.toContain('Làng không còn phiếu tính 2.');
    press('Tiếp tục');
    for (const again of [false, true]) {
      if (again) reload();
      expect(heading()).toBe(mayor);
      expect(find(new RegExp(`^${heir}`))).toBeNull();
      expectCleanPublicScreen();
      press(/mở khóa$/);
      expect(heading()).toBe('Chọn người kế nhiệm');
      expect(find(new RegExp(`^${mayor}`))).toBeNull();
      const { state, orders } = JSON.parse(localStorage.getItem('ma-soi.game')!) as SavedGame;
      const heirs = orders[NAMES.indexOf(mayor)]!.filter((id) => state.players[id]!.alive);
      expect(shownNames()).toEqual(heirs.map((id) => NAMES[id]));
      expect(document.querySelector('.you')).toBeNull();
    }
    expect(button('Chọn một người').disabled).toBe(true);
    tap(new RegExp(`^${heir}`));
    press(`Trao chức cho ${heir}`);
    expect(pageText()).toContain(`${heir} là Thị trưởng mới. Phiếu treo cổ tính 2 từ vòng sau.`);
    expectTableScreen();
    press('Tiếp tục');
    press('Bỏ phiếu ngay');
    expect(tile(heir).textContent).toBe(`${heir}Thị trưởng`);
    expect(pageText()).not.toContain('Phiếu Thị trưởng tính 2.');
    decide('Không treo ai');
    press('Tiếp tục');
    quietNight();
    press('Vào thảo luận');
    press('Bỏ phiếu ngay');
    expect(pageText()).toContain('Phiếu Thị trưởng tính 2.');
  });

  it('have their rules in the setup, all off, the successor only with a Mayor', () => {
    open();
    press('Ván mới');
    press('3. Luật');
    expect(screen.queryByLabelText(HEIR)).toBeNull();
    fireEvent.click(screen.getByLabelText('Chơi có Thị trưởng'));
    for (const label of [HEIR, LAST_WORDS, 'Treo cổ Thợ săn vẫn kéo theo']) {
      expect(screen.getByLabelText<HTMLInputElement>(label).checked).toBe(false);
    }
  });
});

describe('a game without a Mayor', () => {
  it('is the default, and the switch explains itself', () => {
    open();
    press('Ván mới');
    press('2. Vai');
    expect(pageText()).not.toContain('Thị trưởng');
    press('3. Luật');
    const mayor = screen.getByLabelText<HTMLInputElement>('Chơi có Thị trưởng');
    expect(mayor.checked).toBe(false);
    expect(pageText()).toContain('ngày đầu vào thẳng thảo luận');
    const fool = screen.getByLabelText<HTMLSelectElement>('Thằng ngốc bị treo');
    expect(fool.options[1]!.text).toBe('Sống, vẫn bỏ phiếu');
    fireEvent.click(mayor);
    expect(pageText()).toContain('Bầu trước ngày đầu.');
    expect(fool.options[1]!.text).toBe('Sống, vẫn bỏ phiếu, không ứng cử');
    press('2. Vai');
    expect(pageText()).toContain('Thị trưởng được bầu, không tốn lá bài.');
  });

  it('goes from the dawn to the discussion and never mentions a Mayor', { timeout: 30_000 }, () => {
    startGame(5, [], [], false);
    const expectNoMayor = () => {
      expect(pageText()).not.toContain('Thị trưởng');
      expect(readRoles()).not.toContain('Thị trưởng');
    };
    const headings = new Set<string>();
    for (let step = 0; !pageText().includes('Đêm 2'); step++) {
      expect(step).toBeLessThan(30);
      expectNoMayor();
      if (find('Bắt đầu vòng')) {
        playRound(() => {
          expectNoMayor();
          nightAction();
        });
      } else {
        headings.add(heading());
        dayStep('Người 2');
      }
    }
    expect(headings).toContain('Cả làng thảo luận');
    expect(headings).toContain('Cả làng giơ tay');
    expect(headings).not.toContain('Ai làm Thị trưởng?');
  });
});

describe('role rules', () => {
  const rules = (patch: Partial<HouseRules> = {}): HouseRules => ({ ...defaultRules(), ...patch });

  it('explains the roles of this game only, with the same text for every seat', { timeout: 30_000 }, () => {
    startGame(5, [], [], false);
    const intro = readRoles();
    for (const name of ['Ma sói', 'Tiên tri', 'Bảo vệ', 'Phù thủy', 'Thợ săn', 'Dân thường']) expect(intro).toContain(name);
    for (const name of ['Cupid', 'Già làng', 'Ăn trộm', 'Thằng ngốc']) expect(intro).not.toContain(name);
    press('Bắt đầu vòng');
    for (const name of NAMES) {
      expect(readRoles()).toBe(intro);
      waitTurn(name, () => {
        expect(readRoles()).toBe(intro);
        nightAction();
      });
    }
  });

  it('opens on the lock, the card and the turn, and keeps the picked tile', () => {
    startGame();
    press('Bắt đầu vòng');
    readRoles();
    press(/mở khóa$/);
    readRoles();
    holdCard();
    readRoles();
    press('Đã nhớ vai, làm lượt đêm');
    const first = document.querySelector<HTMLButtonElement>('main .grid button:not(:disabled)')!;
    fireEvent.click(first);
    expect(first.getAttribute('aria-pressed')).toBe('true');
    expect(readRoles()).toContain('Chức danh, không phải lá bài');
    expect(first.isConnected).toBe(true);
    expect(first.getAttribute('aria-pressed')).toBe('true');
    expect(heading()).toBe('Đến lượt bạn, Người 1');
  });

  it('starts folded and keeps Tab inside, the folded headings included', () => {
    startGame();
    tap('Luật vai');
    const dialog = screen.getByRole('dialog');
    const folded = [...dialog.querySelectorAll('details')];
    expect(folded.map((node) => node.open)).toEqual([false, false]);
    const [top, bottom] = screen.getAllByRole('button', { name: 'Đóng' });
    bottom!.focus();
    fireEvent.keyDown(bottom!, { key: 'Tab' });
    expect(document.activeElement).toBe(top);
    fireEvent.keyDown(top!, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('follows the rules of the group', () => {
    expect(roleGuide(rules({ guardSelf: false, guardNoRepeat: false })).guard.tip).toBe(
      'Không được tự bảo vệ. Chỉ chống Sói cắn, không chống độc, treo cổ hay Thợ săn kéo theo.',
    );
    expect(roleGuide(rules({ elderArmour: 2 })).elder.what).toBe('Chịu được 2 lần Sói cắn.');
    expect(roleGuide(rules({ fool: 'noMayor' })).fool.what).not.toContain('Thị trưởng');
    expect(roleGuide(rules({ fool: 'noMayor', mayor: true })).fool.what).toContain('không ứng cử Thị trưởng');
    expect(roleGuide(rules({ tanner: 'side' })).tanner.what).toContain('ván vẫn chơi tiếp');
    expect(winText(rules())).toContain('bằng hoặc nhiều hơn');
    expect(winText(rules({ wolfWin: 'wipe' }))).toContain('không còn ai thuộc phe Dân làng');
    expect(nightFlow(['werewolf', 'villager'])).toEqual(['Ma sói']);
    expect(nightFlow(ROLE_IDS)).toEqual(['Ăn trộm (đêm 1)', 'Cupid (đêm 1)', 'Bảo vệ, Ma sói, Tiên tri, Thợ săn', 'Phù thủy']);
    expect(dayFlow(rules({ mayorSuccessor: true })).join()).not.toMatch(/Thị trưởng|chết đêm qua/);
    expect(dayFlow(rules({ mayor: true })).join()).toContain('bầu Thị trưởng');
    expect(dayFlow(rules({ mayor: true })).join()).not.toContain('kế nhiệm');
    expect(dayFlow(rules({ mayor: true, mayorSuccessor: true })).join()).toContain('kế nhiệm');
    expect(dayFlow(rules({ nightLastWords: true })).join()).toContain('Người chết đêm qua lần lượt nói lời cuối.');
    expect(roleGuide(rules()).hunter.tip).toContain('Bị treo cổ thì không kéo theo ai.');
    expect(roleGuide(rules({ hunterLynch: true })).hunter.tip).toContain('kéo theo người đã chọn đêm liền trước');
    // The word of the group is "bảo vệ".
    expect(JSON.stringify(roleGuide(rules()))).not.toMatch(/(^|[^\p{L}])che([^\p{L}]|$)/iu);
  });
});

describe('the own order of names', { timeout: 30_000 }, () => {
  const saved = () => JSON.parse(localStorage.getItem('ma-soi.game')!) as SavedGame;
  const orderOf = (seat: number) => saved().orders[seat]!.map((id) => NAMES[id]!);
  const others = (names: string[], ...out: string[]) => names.filter((name) => !out.includes(name));
  const taggedNames = () => [...document.querySelectorAll('.you')].map((node) => /^Người \d Bạn/.exec(node.closest('.who')!.textContent!)![0]);

  /** Passes the device through a round and returns the names as every holder saw them. */
  function readRound(): string[][] {
    press('Bắt đầu vòng');
    const lists: string[][] = [];
    for (const name of NAMES) {
      waitTurn(name, () => {
        lists.push(shownNames());
        expect(taggedNames()).toEqual([`${name} Bạn`]);
      });
    }
    return lists;
  }

  it('starts with the holder, differs between two holders and stays for the game', () => {
    startGame();
    const first = readRound();
    expect(first).toEqual(NAMES.map((_, seat) => orderOf(seat)));
    first.forEach((names, seat) => {
      expect(names[0]).toBe(NAMES[seat]);
      expect([...names].sort()).toEqual(NAMES);
    });
    expect(others(first[0]!, NAMES[0]!, NAMES[1]!)).not.toEqual(others(first[1]!, NAMES[0]!, NAMES[1]!));
    expect(readRound()).toEqual(first);
    while (!find('Bắt đầu vòng')) dayStep();
    reload();
    // A reload in the night opens at the lock screen of the first player.
    press(/mở khóa$/);
    expect(shownNames()).toEqual(first[0]);
    expect(taggedNames()).toEqual([`${NAMES[0]} Bạn`]);
  });

  it('is not used on the screens of the table, and is drawn again for the next game', () => {
    startGame();
    const before = saved().orders;
    for (let step = 0; !pageText().includes('Toàn bộ vai được lật'); step++) {
      if (step > 200) throw new Error(`stuck at ${pageText()}`);
      expect(document.querySelector('.you')).toBeNull();
      if (!find(/mở khóa$/)) expect(shownNames()).toEqual([...shownNames()].sort());
      const living = [...document.querySelectorAll('.roster .who')].map((node) => node.firstChild!.textContent!);
      expect(living).toEqual([...living].sort());
      if (find('Bắt đầu vòng')) playRound();
      else dayStep();
    }
    expect(document.querySelector('.you')).toBeNull();
    expect([...document.querySelectorAll('.face b')].map((node) => node.textContent)).toEqual(NAMES);
    press('Chơi lại với nhóm này');
    expect(saved().orders).not.toEqual(before);
    expect(readRound()).toEqual(NAMES.map((_, seat) => orderOf(seat)));
  });

  it.each([
    ['no orders', () => undefined],
    ['no list', () => 'x'],
    ['an order that is too short', (orders: number[][]) => orders.map((order) => order.slice(1))],
    ['a name twice', (orders: number[][]) => orders.map((order) => [...order.slice(0, -1), order[0]])],
    ['the orders of other seats', (orders: number[][]) => [...orders].reverse()],
  ])('opens a save with %s, the holder before the seat order', (_label, change) => {
    startGame();
    localStorage.setItem('ma-soi.game', JSON.stringify({ ...saved(), orders: change(saved().orders) }));
    reload();
    for (const name of NAMES) {
      waitTurn(name, () => {
        expect(shownNames()).toEqual([name, ...others(NAMES, name)]);
        expect(taggedNames()).toEqual([`${name} Bạn`]);
      });
    }
  });
});

describe('after a reload', { timeout: 30_000 }, () => {
  const REOPENED = 'Đã mở lại ván đang chơi.';
  const clock = () => screen.getByRole('timer').textContent;
  const isStored = () => localStorage.getItem('ma-soi.game') !== null;

  function toDiscussion() {
    startGame(5, [], [], false);
    quietNight();
    press('Vào thảo luận');
    expect(heading()).toBe('Cả làng thảo luận');
  }

  it('returns to the lock screen of the same turn, and the Seer cannot check twice', () => {
    const seer = startKnown([])('Tiên tri')[0]!;
    press('Bắt đầu vòng');
    for (const name of NAMES.slice(0, NAMES.indexOf(seer))) waitTurn(name, nightAction);
    const toTurn = () => {
      press(`Tôi là ${seer} – mở khóa`);
      holdCard();
      press('Đã nhớ vai, làm lượt đêm');
    };
    toTurn();
    fireEvent.click(document.querySelector<HTMLButtonElement>('main .grid button:not(:disabled)')!);
    const answer = /LÀ MA SÓI|không phải Sói/.exec(pageText())![0];

    reload();
    expect(heading()).toBe(seer);
    expect(pageText()).toContain(REOPENED);
    expectNoSecret();
    expect(pageText()).not.toMatch(/MA SÓI|không phải Sói/);
    toTurn();
    expect(pageText()).toContain(answer);
    expect([...document.querySelectorAll<HTMLButtonElement>('main .grid button')].every((tile) => tile.disabled || tile.getAttribute('aria-pressed') === 'true')).toBe(true);
    waitDone();
    expect(pageText()).not.toContain(REOPENED);
    for (const name of NAMES.slice(NAMES.indexOf(seer) + 1)) waitTurn(name, nightAction);
    // The next round starts with its introduction again.
    expect(pageText()).toContain('Vòng 2/2');
  });

  /** What the last version stored: no verdict, a private last-words turn, an idle Hunter. */
  function ageSave(change: object = {}) {
    const record = JSON.parse(localStorage.getItem('ma-soi.game')!) as { state: Record<string, any> };
    const { state } = record;
    for (const key of ['trial', 'mayorSince', 'heirFrom', 'hunterPick']) delete state[key];
    for (const key of ['hunterLynch', 'nightLastWords', 'mayorSuccessor']) delete state.config.rules[key];
    delete state.nightData.hunter;
    if (state.result) for (const key of ['verdict', 'mayorLost']) delete state.result[key];
    if (state.announcement) state.announcement = { kind: 'dawn', deaths: state.announcement.deaths };
    Object.assign(state, { unannounced: [], queue: [] }, change);
    localStorage.setItem('ma-soi.game', JSON.stringify(record));
  }

  it.each([
    ['Đêm xuống, mọi người đi ngủ', 'night'],
    ['Trời sáng', 'dawn'],
    ['Ai làm Thị trưởng?', 'election'],
    ['Kết quả', 'result'],
    ['Cả làng thảo luận', 'discussion'],
    ['Cả làng giơ tay', 'vote'],
  ])('plays on from an older save at "%s"', (title, phase) => {
    startGame();
    const step = () => (find('Bắt đầu vòng') ? quietNight() : dayStep());
    while (heading() !== title) step();
    ageSave();
    expect(JSON.parse(localStorage.getItem('ma-soi.game')!).state.phase).toBe(phase);
    reload();
    // A night opens at the lock screen of its first player.
    if (phase === 'night') {
      for (const name of NAMES) waitTurn(name, () => undefined);
      press('Bắt đầu vòng');
      for (const name of NAMES) waitTurn(name, () => undefined);
    }
    for (let count = 0; !pageText().includes('Đêm 2'); count++) {
      if (count > 20) throw new Error(`stuck at ${pageText()}`);
      dayStep();
    }
    quietNight();
    expect(heading()).toBe('Trời sáng');
  });

  it('turns the private last words of an older save into a public step', () => {
    const [dead] = startKnown([])('Dân thường') as [string];
    playRound(scripted({ bite: [dead] }));
    playRound(scripted({}));
    ageSave({ phase: 'lastWords', announcement: null, queue: [{ id: NAMES.indexOf(dead), cause: 'wolf' }] });
    reload();
    expect(heading()).toBe(`Lời cuối của ${dead}`);
    expectTableScreen();
    press('Tiếp tục');
    expect(heading()).toBe('Ai làm Thị trưởng?');
  });

  it('returns to the discussion, paused with the time that was left', () => {
    toDiscussion();
    wait(60_000);
    tap('+30 giây');
    wait(10_000);
    expect(clock()).toBe('2:20');
    reload();
    wait(300_000);
    expect([heading(), clock()]).toEqual(['Cả làng thảo luận', '2:20']);
    expect(pageText()).toContain('Đã mở lại ván. Đồng hồ đang tạm dừng');
    tap('Tiếp tục');
    wait(20_000);
    expect(clock()).toBe('2:00');
    expect(pageText()).not.toContain('Đã mở lại ván');
    tap('Tạm dừng');
    tap('+30 giây');
    reload();
    expect(clock()).toBe('2:30');
  });

  it('returns to the vote, and back to a paused discussion', () => {
    toDiscussion();
    wait(60_000);
    tap('Bỏ phiếu ngay');
    wait(5000);
    reload();
    expect(heading()).toBe('Cả làng giơ tay');
    tap('Quay lại thảo luận (2:00)');
    wait(60_000);
    expect([heading(), clock()]).toEqual(['Cả làng thảo luận', '2:00']);
  });

  it('returns to the gallows and to the decision', () => {
    toDiscussion();
    press('Bỏ phiếu ngay');
    tap(/^Người 1/);
    press('Xác nhận: đưa Người 1 lên giàn');
    reload();
    expect(heading()).toBe('Người 1 đang trên giàn');
    press('Quyết định sống chết');
    reload();
    expect(heading()).toBe('Treo cổ Người 1?');
    press('Tha');
    expect(heading()).toBe('SỐNG Người 1');
    reload();
    expect(heading()).toBe('SỐNG Người 1');
  });

  it('starts with the full time when the clock was not stored', () => {
    toDiscussion();
    wait(60_000);
    localStorage.setItem('ma-soi.clock', '{"night":7,"left":1000}');
    reload();
    expect(clock()).toBe('3:00');
  });

  it('keeps names and rules for the next game', () => {
    open();
    press('Ván mới');
    fireEvent.change(screen.getByLabelText('Tên người 1'), { target: { value: 'Minh' } });
    press('3. Luật');
    fireEvent.click(screen.getByLabelText('Chơi có Thị trưởng'));
    press('Bắt đầu ván');
    reload();
    expect(heading()).toBe('Minh');
    tapQuit();
    press('Ván mới');
    expect(screen.getByLabelText<HTMLInputElement>('Tên người 1').value).toBe('Minh');
    press('3. Luật');
    expect(screen.getByLabelText<HTMLInputElement>('Chơi có Thị trưởng').checked).toBe(true);
    // Still the suggestion, not a deck that was edited by hand.
    press('2. Vai');
    expect(pageText()).toContain('Đang dùng gợi ý cho 8 người.');
  });

  it('keeps the avatars for a reload, the next game and a restart', () => {
    const avatars = () => (JSON.parse(localStorage.getItem('ma-soi.game')!) as { avatars: number[] }).avatars;
    open();
    press('Ván mới');
    tap('Avatar người 2');
    tap('Mũ săn');
    expect(button('Mũ săn').getAttribute('aria-pressed')).toBe('true');
    tap('Đóng');
    tap('Xóa người 3');
    tap('+ Thêm người');
    press('3. Luật');
    press('Bắt đầu ván');
    // The added player gets the first avatar that nobody has.
    const chosen = [0, 11, 3, 4, 5, 6, 7, 1];
    expect(avatars()).toEqual(chosen);
    reload();
    expect(avatars()).toEqual(chosen);
    tap('Nhật ký');
    tap('↺ Chơi lại ván…');
    tap('Chơi lại');
    press('3. Luật');
    press('Bắt đầu ván');
    expect(avatars()).toEqual(chosen);
  });

  it('gives every seat an avatar when an older version saved the game', () => {
    startGame();
    const { avatars: _, ...old } = JSON.parse(localStorage.getItem('ma-soi.game')!) as { avatars: number[] };
    localStorage.setItem('ma-soi.game', JSON.stringify(old));
    reload();
    tap('Nhật ký');
    tap('↺ Chơi lại ván…');
    tap('Chơi lại');
    press('3. Luật');
    press('Bắt đầu ván');
    const { avatars } = JSON.parse(localStorage.getItem('ma-soi.game')!) as { avatars: number[] };
    expect(avatars).toEqual(NAMES.map((_name, seat) => seat));
  });

  it('forgets a game that was quit, and one that has ended', () => {
    toDiscussion();
    expect(isStored()).toBe(true);
    tap('Nhật ký');
    tap('Thoát ván…');
    tap('Thoát ván');
    expect(isStored()).toBe(false);
    expect(localStorage.getItem('ma-soi.clock')).toBeNull();
    reload();
    expect(heading()).toBe('Ma Sói');

    cleanup();
    startGame();
    for (let step = 0; !pageText().includes('Toàn bộ vai được lật'); step++) {
      if (step > 200) throw new Error(`stuck at ${pageText()}`);
      if (find('Bắt đầu vòng')) playRound();
      else dayStep();
    }
    expect(isStored()).toBe(false);
    reload();
    expect(heading()).toBe('Ma Sói');
  });

  it.each([
    ['broken text', () => '{"version":1,"state":'],
    ['another version', (text: string) => text.replace('"version":1', '"version":0')],
    ['a missing part', (text: string) => text.replace('"players"', '"people"')],
    ['no state', () => '{"version":1}'],
    ['another value', () => '5'],
  ])('drops a record with %s', (_label, change) => {
    startGame();
    localStorage.setItem('ma-soi.game', change(localStorage.getItem('ma-soi.game')!));
    reload();
    expect(heading()).toBe('Ma Sói');
    expect(isStored()).toBe(false);
  });

  it('works without a storage', () => {
    for (const name of ['getItem', 'setItem', 'removeItem'] as const) {
      vi.spyOn(Storage.prototype, name).mockImplementation(() => {
        throw new DOMException('blocked', 'SecurityError');
      });
    }
    startGame();
    expect(heading()).toBe('Đêm xuống, mọi người đi ngủ');
  });

  it('forgets the online room when a game on this device starts', () => {
    saveRoom('ABCD');
    startGame();
    expect(savedRoom()).toBeNull();
  });

  it('opens the online room before the game on this device', async () => {
    startGame();
    cleanup();
    saveRoom('ABCD');
    vi.resetModules();
    vi.doMock('../src/online/config', () => ({ onlineConfig: () => ({}) }));
    vi.doMock('../src/online/client', () => ({ firebaseClient: () => new Promise(() => undefined) }));
    try {
      const { App: OnlineReady } = await import('../src/App');
      const show = async () => {
        render(<OnlineReady rng={seededRng(1)} />);
        await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
      };
      await show();
      expect(pageText()).toContain('Đang kết nối…');
      cleanup();
      saveRoom(null);
      await show();
      expect(pageText()).toContain(REOPENED);
    } finally {
      vi.doUnmock('../src/online/config');
      vi.doUnmock('../src/online/client');
      vi.resetModules();
    }
  });
});

describe('restart', { timeout: 30_000 }, () => {
  const isStored = () => localStorage.getItem('ma-soi.game') !== null;
  const NOTICE = 'Đã xóa ván cũ. Kiểm tra lại rồi bắt đầu.';
  function restart() {
    tap('Nhật ký');
    tap('↺ Chơi lại ván…');
    tap('Chơi lại');
  }

  it('goes from a lock screen in the first night to the setup, with the names and without the game', () => {
    open();
    press('Ván mới');
    expect(pageText()).not.toContain(NOTICE);
    fireEvent.change(screen.getByLabelText('Tên người 2'), { target: { value: 'Minh' } });
    press('3. Luật');
    fireEvent.click(screen.getByLabelText('Chơi có Thị trưởng'));
    press('Bắt đầu ván');
    press('Bắt đầu vòng');
    waitTurn('Người 1', () => undefined);
    expect(heading()).toBe('Minh');
    expect(isStored()).toBe(true);

    tap('Nhật ký');
    tap('↺ Chơi lại ván…');
    expect(screen.getByRole('dialog', { name: 'Chơi lại từ đầu?' }).textContent).toContain('Ván đang lưu trên máy sẽ bị xóa.');
    tap('Chơi tiếp ván này');
    expect(heading()).toBe('Minh');
    expect(isStored()).toBe(true);

    restart();
    expect(pageText()).toContain(NOTICE);
    expect(screen.getByLabelText<HTMLInputElement>('Tên người 2').value).toBe('Minh');
    expect(isStored()).toBe(false);
    press('3. Luật');
    expect(screen.getByLabelText<HTMLInputElement>('Chơi có Thị trưởng').checked).toBe(true);

    press('Bắt đầu ván');
    expect(heading()).toBe('Đêm xuống, mọi người đi ngủ');
    restart();
    press('Trang chủ');
    press('Ván mới');
    expect(pageText()).not.toContain(NOTICE);
    reload();
    expect(heading()).toBe('Ma Sói');
  });

  it('is offered at the last words and by day, and never on an open private screen or at the end', () => {
    const hunter = startKnown([], undefined, ['Người chết ban đêm được trăng trối'])('Thợ săn')[0]!;
    playRound(() => {
      expect(find('Nhật ký')).toBeNull();
      scripted({ bite: [hunter] })();
    });
    playRound(scripted({}));
    press('Người chết nói lời cuối');
    expect(heading()).toBe(`Lời cuối của ${hunter}`);
    tap('Nhật ký');
    expect(find('↺ Chơi lại ván…')).not.toBeNull();
    tap('Đóng');
    press('Tiếp tục');
    expect(heading()).toBe('Ai làm Thị trưởng?');
    restart();
    expect(pageText()).toContain(NOTICE);

    cleanup();
    localStorage.clear();
    startGame();
    for (let step = 0; !pageText().includes('Toàn bộ vai được lật'); step++) {
      expect(step).toBeLessThan(200);
      if (find('Bắt đầu vòng')) playRound();
      else dayStep();
    }
    tap('Xem nhật ký đầy đủ');
    expect(find('↺ Chơi lại ván…')).toBeNull();
  });
});

describe('sound and motion', { timeout: 30_000 }, () => {
  const tones: number[] = [];
  /** Just enough of Web Audio to hear what would play. */
  class FakeAudio {
    currentTime = 0;
    destination = {};
    resume = async () => undefined;
    createOscillator() {
      const frequency = { value: 0 };
      return { frequency, connect: (node: unknown) => node, start: () => tones.push(frequency.value), stop: () => undefined };
    }
    createGain() {
      const gain = { setValueAtTime: () => undefined, exponentialRampToValueAtTime: () => undefined };
      return { gain, connect: (node: unknown) => node };
    }
  }
  beforeEach(() => {
    tones.length = 0;
    vi.stubGlobal('AudioContext', FakeAudio);
  });
  afterEach(() => {
    setSound(false);
    vi.unstubAllGlobals();
  });

  it('is off until it is turned on, and remembers that', async () => {
    startGame();
    cue('end');
    expect(tones).toEqual([]);
    tap('Bật âm thanh và rung');
    expect(tones).toEqual([220, 165]);
    vi.resetModules();
    const afterReload = async () => (await import('../src/ui/sound')).isSoundOn();
    expect(await afterReload()).toBe(true);
    tap('Tắt âm thanh và rung');
    expect(tones).toEqual([220, 165]);
    vi.resetModules();
    expect(await afterReload()).toBe(false);
  });

  it('never fails for want of a storage or of a device that can play', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    vi.stubGlobal('AudioContext', class {
      constructor() {
        throw new Error('no device');
      }
    });
    expect(() => {
      setSound(true);
      cue('stamp');
    }).not.toThrow();
  });

  it('stamps the dead and turns the cards over with everything readable from the start', () => {
    const wolves = startKnown([])('Ma sói');
    setSound(true);
    // The guard taps the first name.
    const victim = NAMES.slice(1).find((name) => !wolves.includes(name))!;
    playRound(scripted({ bite: [victim] }));
    playRound(scripted({}));
    expect(tones.slice(0, 2)).toEqual([90, 60]);
    expect(document.querySelector('.corpse')!.textContent).toBe(`${victim} đã chếtĐÃ CHẾT`);
    expect(document.querySelector('.stamp')!.getAttribute('aria-hidden')).toBe('true');
    const stamped = document.querySelector('.corpse');
    tones.length = 0;
    press('Xem lại dấu đóng');
    expect(tones).toEqual([90, 60]);
    expect(document.querySelector('.corpse')).not.toBe(stamped);

    for (let step = 0; !pageText().includes('Toàn bộ vai được lật'); step++) {
      expect(step).toBeLessThan(200);
      if (find('Bắt đầu vòng')) playRound();
      else dayStep();
    }
    const cards = () => [...document.querySelectorAll('.flip')];
    expect(cards()).toHaveLength(PLAYERS);
    const roles = Object.values(ROLES).map((role) => role.name);
    cards().forEach((card, seat) => {
      const text = card.querySelector('.face')!.textContent!;
      expect(text.startsWith(NAMES[seat]!)).toBe(true);
      expect(roles.some((role) => text.includes(role))).toBe(true);
      expect(text).toMatch(/Sống sót$|Bị Sói cắn$|Trúng độc$|Theo Cặp đôi$|Bị Thợ săn kéo theo$|Bị treo cổ$/);
    });
    expect(cards()[NAMES.indexOf(victim)]!.textContent).toContain('Bị Sói cắn');
    expect(document.querySelectorAll('.face.won').length).toBeGreaterThan(0);
    expect(document.querySelectorAll('.face.lost').length).toBeGreaterThan(0);
    tones.length = 0;
    press('Lật lại bài');
    expect(tones).toEqual([262, 330, 392]);
  });
});

describe('setup and sheets', () => {
  it('has no time per vote: the table votes by hand', () => {
    render(<App rng={seededRng(1)} />);
    press('Ván mới');
    press('3. Luật');
    expect(pageText()).toContain('Chờ giả');
    expect(pageText()).not.toContain('Bỏ phiếu mỗi người');
  });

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
    expect(document.querySelector('.fits')!.textContent!.trim()).toBe('9 lá cho 8 người. Thừa 1 lá.');
    expect(button('Bắt đầu ván').disabled).toBe(true);
    // On the next step nothing else tells it.
    press('3. Luật');
    expect(screen.getByRole('alert').textContent).toBe('Có 9 lá bài cho 8 người. Thừa 1 lá.');
    press('2. Vai');
    tap('Bớt Dân thường');
    expect(button('Bắt đầu ván').disabled).toBe(false);
    tap('Chia cân bằng nhanh');
    expect(find('Bớt Kẻ chán đời')!.disabled).toBe(true);
  });

  it('sums up the picked roles above the role cards', () => {
    render(<App rng={seededRng(1)} />);
    press('Ván mới');
    press('Tiếp: chia vai');
    const summary = () => screen.getByRole('region', { name: 'Tổng hợp vai' });
    const total = () => `${summary().querySelector('.count')!.textContent} ${summary().querySelector('.fits')!.textContent!.trim()}`;
    const picked = () => [...summary().querySelectorAll('.picked span')].map((node) => node.textContent!);
    const teams = () => [...summary().querySelectorAll('.pill')].map((node) => node.textContent!);
    const teamSum = () => teams().reduce((sum, line) => sum + Number.parseInt(line, 10), 0);

    const firstCard = button(`Bớt ${ROLES[ROLE_IDS[0]!].name}`);
    expect(summary().compareDocumentPosition(firstCard) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const suggested = picked();
    const suggestedTeams = teams();
    expect(total()).toBe('8/8 Đủ lá cho 8 người');
    expect(suggested).toContain('Tiên tri × 1');
    expect(suggestedTeams[2]).toBe('0Phe độc lập');
    expect(teamSum()).toBe(8);

    tap('Thêm Kẻ chán đời');
    expect(total()).toBe('9/8 9 lá cho 8 người. Thừa 1 lá.');
    expect(picked()).toContain('Kẻ chán đời × 1');
    expect(teams()[2]).toBe('1Phe độc lập');
    expect(teamSum()).toBe(9);
    tap('Bớt Dân thường');
    expect(total()).toBe('8/8 Đủ lá cho 8 người');
    expect(teamSum()).toBe(8);

    tap('Chia cân bằng nhanh');
    expect(picked()).toEqual(suggested);
    expect(teams()).toEqual(suggestedTeams);

    for (const role of ROLE_IDS) {
      const less = button(`Bớt ${ROLES[role].name}`);
      while (!less.disabled) fireEvent.click(less);
    }
    expect(total()).toBe('0/8 0 lá cho 8 người. Thiếu 8 lá.');
    expect(picked()).toEqual(['Chưa chọn vai nào']);
    expect(teams()).toEqual(['0Phe Ma sói', '0Phe Dân làng', '0Phe độc lập']);
  });

  it('closes a sheet with Esc, keeps Tab inside and asks before quitting', () => {
    startGame();
    tap('Nhật ký');
    const dialog = screen.getByRole('dialog');
    expect(document.activeElement).toBe(dialog);
    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(button('Đóng'));
    fireEvent.keyDown(button('Đóng'), { key: 'Tab' });
    expect(document.activeElement).toBe(button('↺ Chơi lại ván…'));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();

    tap('Nhật ký');
    tap('Thoát ván…');
    expect(pageText()).toContain('không khôi phục được');
    tap('Thoát ván');
    expect(heading()).toBe('Ma Sói');
  });
});
