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

function startGame(seed = 5) {
  render(
    <StrictMode>
      <App rng={seededRng(seed)} />
    </StrictMode>,
  );
  press('Ván mới');
  press('Tiếp: chia vai');
  press('Bắt đầu ván');
}

function holdCard(): string {
  const card = button(/Lá bài đang úp/);
  fireEvent.pointerDown(card, { button: 0 });
  const shown = card.textContent!;
  fireEvent.pointerUp(card);
  return shown;
}

function revealAll(): string[] {
  return NAMES.map((name) => {
    expect(heading()).toBe(name);
    press(`Tôi là ${name} – mở khóa`);
    const role = holdCard();
    press('Đã nhớ vai, chuyền tiếp');
    return role;
  });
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

interface Turn {
  buttons: number;
  paragraphs: number;
  headings: number;
  waited: number;
}

/** One private turn with a wait: unlock, act, count until "Xong" can be pressed. */
function waitTurn(name: string, act_: () => void): Turn {
  expect(heading()).toBe(name);
  expect(find('Nhật ký')).toBeNull();
  press(`Tôi là ${name} – mở khóa`);
  expect(find('Nhật ký')).toBeNull();
  expect(find('Luật')).toBeNull();
  const turn = {
    buttons: screen.getAllByRole('button').length,
    paragraphs: document.querySelectorAll('main p').length,
    headings: document.querySelectorAll('main h1, main b, main .notice').length,
    waited: 0,
  };
  act_();
  while (button(/^Xong/).disabled) {
    wait(200);
    turn.waited += 200;
    if (turn.waited > 10_000) throw new Error('turn never ends');
  }
  tap(/^Xong/);
  return turn;
}

/** Wolves bite the first possible player; everybody else taps something harmless. */
function nightAction() {
  const text = pageText();
  const tiles = [...document.querySelectorAll<HTMLButtonElement>('main .grid button')].filter((b) => !b.disabled);
  if (text.includes('Ma sói: chọn nạn nhân.')) {
    if (text.includes('Bầy chưa chọn ai.')) fireEvent.click(tiles[0]!);
  } else if (text.includes('Đêm yên tĩnh.') || text.includes('Tiên tri: soi')) {
    fireEvent.click(tiles[0]!);
  }
}

function playRound(): Turn[] {
  expectCleanPublicScreen();
  press('Bắt đầu vòng');
  return NAMES.map((name) => waitTurn(name, nightAction));
}

function expectSameTurns(turns: Turn[]) {
  expect(turns).toHaveLength(PLAYERS);
  for (const turn of turns) expect(turn).toEqual(turns[0]);
  expect(turns[0]!.waited).toBe(3000);
}

describe('full Pass & Play game', () => {
  it('gives every seat the same turns, leaks nothing in public and reaches the end', { timeout: 30_000 }, () => {
    startGame();
    const roles = revealAll();
    expect(roles.filter((text) => text.includes('Ma sói'))).toHaveLength(2);

    let nights = 0;
    let nightsWithDeadPlayers = 0;
    let deaths = 0;
    for (let step = 0; !pageText().includes('Toàn bộ vai được lật'); step++) {
      if (step > 200) throw new Error(`stuck at ${pageText()}`);
      if (find('Bắt đầu vòng')) {
        nights += 1;
        if (deaths > 0) nightsWithDeadPlayers += 1;
        expect(pageText()).toContain('Vòng 1/2');
        expectSameTurns(playRound());
        expect(pageText()).toContain('Vòng 2/2');
        expectSameTurns(playRound());
        expect(heading()).toBe('Trời sáng');
        expectCleanPublicScreen();
        deaths += document.querySelectorAll('main .big').length - (pageText().includes('Bình yên') ? 1 : 0);
      } else if (find('Người chết nói lời cuối')) {
        press('Người chết nói lời cuối');
      } else if (pageText().includes('Lời cuối')) {
        const turn = waitTurn(heading(), () => {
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
        press('Bỏ phiếu trắng');
      } else if (find('Sang bỏ phiếu')) {
        expectCleanPublicScreen();
        press('Sang bỏ phiếu');
      } else {
        expectCleanPublicScreen();
        press(/^(Tiếp tục|Bầu lại)$/);
      }
    }

    expect(nights).toBeGreaterThanOrEqual(3);
    expect(nightsWithDeadPlayers).toBeGreaterThanOrEqual(2);
    expect(heading()).toBe('Ma sói thắng');
    press('Xem nhật ký đầy đủ');
    expect(pageText()).toContain('Bầy Sói chọn');
    tap('Đóng');

    press('Chơi lại với nhóm này');
    expect(pageText()).toContain('Xem vai · 1/8');
    expect(heading()).toBe('Người 1');
  });
});

describe('private screens', () => {
  it('shows the card only while it is pressed and needs one look before passing on', () => {
    startGame();
    press(/mở khóa$/);
    const card = button(/Lá bài đang úp/);
    const isHidden = () => card.textContent!.includes('Lá bài đang úp');
    expect(button('Đã nhớ vai, chuyền tiếp').disabled).toBe(true);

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
    expect(button('Đã nhớ vai, chuyền tiếp').disabled).toBe(false);
  });

  it('does not unlock the next player with a double tap', () => {
    startGame();
    press(/mở khóa$/);
    holdCard();
    press('Đã nhớ vai, chuyền tiếp');
    tap('Tôi là Người 2 – mở khóa');
    expect(find('Tôi là Người 2 – mở khóa')).not.toBeNull();
    press('Tôi là Người 2 – mở khóa');
    expect(find(/Lá bài đang úp/)).not.toBeNull();
  });
});

describe('timers', () => {
  function toElection() {
    startGame();
    revealAll();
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
    revealAll();
    press('Bắt đầu vòng');
    press(/mở khóa$/);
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
    revealAll();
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
