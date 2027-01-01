// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleRequest } from '../server/handler';
import type { Room } from '../server/room';
import { ROLES } from '../src/engine';
import type { NightChoice, NightTask, PlayerId, RoleId } from '../src/engine';
import type { ClientReply, RoomClient, RoomListener } from '../src/online/client';
import { GRACE_MS, HOST_AWAY_MS, NIGHT_MIN_MAX_MS, NIGHT_MIN_MS, NIGHT_MIN_SPREAD_MS } from '../src/online/protocol';
import type { RoomRequest, RoomView, SeatAction, SeatState, SeatView } from '../src/online/protocol';
import { saveIdlePick, savedIdlePick, savedRoom } from '../src/online/savedRoom';
import { OnlineApp } from '../src/ui/online/OnlineApp';
import { setSound } from '../src/ui/sound';
import type { OnlineStart } from '../src/ui/online/OnlineApp';
import {
  NO_TAPS,
  drawChoice,
  maxPicks,
  moonSteps,
  nightMarks,
  pickMode,
  readPack,
  readTurn,
  shortNames,
  tapCard,
  tapMoon,
  tapName,
  tapNone,
  tapStar,
  tapsOf,
} from '../src/ui/online/nightTurn';
import { MemoryStore, seededRng } from './helpers';

const TAP_GUARD = 400;
/** Every night confirmation keeps the button busy for so long. */
const MIN_BUSY = 700;
const FALL = 'Đêm xuống, mọi người đi ngủ';
const CONFIRM_AGAIN = 'Nhớ bấm Xác nhận lại. Giữ lá bài để xem lựa chọn nào đang tính.';
const OLD_COUNTS = 'Chưa xác nhận: cũ vẫn tính';
const OLD_LOST = 'Cũ không còn tính';
const INVALID = 'Lựa chọn không hợp lệ. Hãy chọn lại.';
let store: MemoryStore;
let rng = seededRng(3);

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Element.prototype, 'setPointerCapture').mockImplementation(() => undefined);
  localStorage.clear();
  store = new MemoryStore();
  rng = seededRng(3);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, 'wakeLock');
});

const post = (uid: string, body: RoomRequest): Promise<ClientReply> =>
  handleRequest({ store, now: Date.now, rng }, uid, body);

/** Reads only what the database rules let this player read. */
class MemoryClient implements RoomClient {
  readonly sent: RoomRequest[] = [];
  listener: RoomListener | null = null;
  constructor(private readonly uid: string) {}

  send(request: RoomRequest) {
    this.sent.push(request);
    return post(this.uid, request);
  }

  watch(code: string, listener: RoomListener) {
    this.listener = listener;
    let pid: string | null = null;
    const push = () => {
      const node = store.node(code);
      const secret = node?.secrets[this.uid];
      listener.onSeat(secret === undefined ? null : (JSON.parse(secret) as SeatView));
      const member = node?.members[this.uid];
      if (!node || !member) return;
      if (pid === null) {
        pid = member;
        store.setPresence(code, pid, true);
      }
      listener.onRoom(JSON.parse(node.public) as RoomView);
      listener.onPresence({ ...store.presence.get(code) });
    };
    listener.onConnected(true);
    listener.onClockOffset(0);
    const stop = store.watch(push);
    push();
    return () => {
      stop();
      if (pid !== null) store.setPresence(code, pid, Date.now());
    };
  }
}

const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const find = (name: string | RegExp) => screen.queryByRole<HTMLButtonElement>('button', { name });
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
const pageText = () => document.body.textContent!;
const heading = () => screen.getByRole('heading', { level: 1 }).textContent!;

async function press(name: string | RegExp) {
  await wait(TAP_GUARD);
  fireEvent.click(button(name));
  await wait(name === 'Xác nhận' ? MIN_BUSY : 0);
}

const uid = (seat: number) => `uid-${seat}`;

async function open(seat: number, start: OnlineStart) {
  cleanup();
  const client = new MemoryClient(uid(seat));
  const connect = async () => client;
  const onExit = vi.fn();
  render(
    <StrictMode>
      <OnlineApp start={start} connect={connect} onExit={onExit} />
    </StrictMode>,
  );
  await wait(0);
  return { client, onExit };
}
const reopen = (seat: number, code: string) => open(seat, { screen: 'room', code });
const viewOf = (code: string) => JSON.parse(store.node(code)!.public) as RoomView;
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

/** The host creates the room on screen; the others join through the server and stay online. */
async function createRoom(others: number): Promise<string> {
  await open(0, { screen: 'create' });
  type('Tên của bạn', 'P0');
  await press('Tạo phòng');
  const code = savedRoom()!;
  await act(async () => {
    for (let i = 1; i <= others; i++) {
      expect(await post(uid(i), { op: 'join', code, name: `P${i}` })).toEqual({ ok: true });
      expect(await post(uid(i), { op: 'hello', code, version: 'dev' })).toEqual({ ok: true });
      store.setPresence(code, `p${i + 1}`, true);
    }
  });
  return code;
}

async function patchRoom(code: string, change: (room: Room) => void) {
  await act(async () => {
    const { room, etag } = await store.load(code);
    change(room!);
    expect(await store.save(room!, etag)).toBe(true);
  });
}

const DEAL: RoleId[] = ['villager', 'werewolf', 'seer', 'guard', 'witch', 'villager'];

/** Started from the lobby screen with a timed night unless `change` turns the waiting one on, then dealt as in `deal`. */
async function startGame(change?: () => Promise<void>, deal = DEAL, mayor = true): Promise<string> {
  const code = await createRoom(deal.length - 1);
  await press('Luật & giờ');
  fireEvent.click(screen.getByLabelText('Đêm đợi mọi người chọn xong'));
  await change?.();
  if (mayor) {
    await press('Luật & giờ');
    fireEvent.click(screen.getByLabelText('Chơi có Thị trưởng'));
  }
  await press('Bắt đầu ván');
  expect(pageText()).toContain('Lượt đêm chungĐêm 1');
  await patchRoom(code, ({ game }) => game!.players.forEach((player, i) => (player.role = player.dealtRole = deal[i]!)));
  return code;
}

/** Phones other than the host's wait up to 2.3 s more before they report the end. */
const stepEnds = () => wait(30_000 + GRACE_MS + 2600);

/** Another phone sends this without a screen. */
const sendAs = (seat: number, code: string, action: SeatAction) =>
  act(async () => {
    expect(await post(uid(seat), { op: 'act', code, step: viewOf(code).step, action })).toEqual({ ok: true });
  });

/** Runs the day up to night 2. All living players vote for `lynched`, or nobody votes. */
async function toNight2(code: string, lynched: PlayerId | null = null) {
  for (let i = 0; viewOf(code).game!.phase !== 'night'; i++) {
    expect(i).toBeLessThan(30);
    const { game, deadline, step } = viewOf(code);
    if ((game!.phase === 'vote' || game!.phase === 'verdict') && lynched !== null) {
      const action: SeatAction = game!.phase === 'vote' ? { type: 'ballot', target: lynched } : { type: 'judge', vote: 'die' };
      for (const { id, alive } of game!.players) if (alive) await sendAs(id, code, action);
    } else if (deadline === null) {
      await act(async () => void (await post(uid(0), { op: 'next', code, step })));
    } else {
      await wait(deadline - Date.now() + GRACE_MS + 2600);
    }
  }
  expect(viewOf(code).game!.night).toBe(2);
}

/** Everybody alive confirms the night step, except `seats`, without a screen. */
async function confirmNight(code: string, except: number[] = []) {
  for (const { id } of viewOf(code).game!.players) {
    const { view } = seatOf(code, id);
    if (view.kind === 'night' && view.task.kind === 'wolf') await sendAs(id, code, { type: 'wolfPick', targets: [] });
  }
  for (const { id, alive } of viewOf(code).game!.players) {
    if (!alive || except.includes(id)) continue;
    const { view } = JSON.parse(store.node(code)!.secrets[uid(id)]!) as SeatState;
    const kind = view.kind === 'night' ? view.task.kind : 'idle';
    const choices: Record<string, NightChoice> = {
      wolf: { kind: 'wolf', targets: [] },
      guard: { kind: 'guard', target: null },
      hunter: { kind: 'hunter', target: null },
      witch: { kind: 'witch', heal: null, poison: null },
      seer: { kind: 'seer' },
      thief: { kind: 'thief', card: null },
      cupid: { kind: 'cupid', pair: [2, 3] },
    };
    await sendAs(id, code, { type: 'night', choice: choices[kind] ?? { kind: 'idle' } });
  }
}

const RESTART = '↺ Chơi lại';
/** A switch for `startGame`. */
const withRule = (label: string) => async () => {
  await press('Luật & giờ');
  fireEvent.click(screen.getByLabelText(label));
};
const LAST_WORDS = 'Người chết ban đêm được trăng trối';

const CARD = /Lá bài của/;
/** How long a finger must rest on a card. */
const HOLD = 250;

/** Reads the night card or the day card while it is held, and expects its back again after the release. */
function hold<R>(read: (card: HTMLElement) => R): R {
  const card = button(CARD);
  fireEvent.pointerDown(card, { button: 0 });
  act(() => void vi.advanceTimersByTime(HOLD));
  const result = read(card);
  fireEvent.pointerUp(card);
  expect(card.textContent).toMatch(CARD);
  return result;
}
const held = () => hold((card) => card.textContent!);
const heldParts = (selector: string) => hold((card) => [...card.querySelectorAll(selector)].map((node) => node.textContent!));

/** The wolves on the card with what each one bites. `✓`: confirmed. */
const pack = () =>
  hold((card) =>
    [...card.querySelectorAll('.wf-row')].map((row) => {
      const [name, bite] = ['.wf-name', '.wf-bite, .wf-none'].map((part) => row.querySelector(part)?.textContent ?? '');
      return `${name}${row.querySelector('.wf-mark.sure') ? ' ✓' : ''}: ${bite}`;
    }),
  );
/** What the pack bites as it stands: title, the names with their notes, and what to do. */
const target = () =>
  hold((card) => {
    const box = card.querySelector('.wf-target')!;
    const preys = [...box.querySelectorAll('.wf-prey, .wf-ask')].map((prey) => {
      const note = prey.querySelector('em')?.textContent;
      return (prey.querySelector('b') ?? prey).textContent + (note ? ` (${note})` : '');
    });
    return [box.querySelector('small')!.textContent, ...preys, box.querySelector(':scope > strong')?.textContent ?? ''];
  });

const tap = (...names: (string | RegExp)[]) => names.forEach((name) => fireEvent.click(button(name)));
/** What a button or a name says without the labels of the night. */
function plainText(node: Element): string {
  const copy = node.cloneNode(true) as Element;
  copy.querySelectorAll('.tag').forEach((tag) => tag.remove());
  return copy.textContent!.trim();
}
const lit = () => screen.queryAllByRole('button', { pressed: true }).map(plainText);
/** Every name with a border or a label, in seat order: "P3 red: top red sói, bottom red cắn". */
const marks = () =>
  [...document.querySelectorAll('.ngrid .tile')]
    .filter((tile) => /sel-/.test(tile.className) || tile.querySelector('.tag'))
    .map((tile) => {
      const tags = [...tile.querySelectorAll('.tag')].map((tag) => {
        const [, corner, color] = tag.className.split(' ');
        return ` ${corner === 'tr' ? 'top' : 'bottom'} ${color} ${tag.querySelector('.ic') ? '♥' : ''}${tag.textContent}`;
      });
      const border = /sel-(\w+)/.exec(tile.className)?.[1] ?? 'off';
      return `${plainText(tile).replace(' Bạn', '')} ${border}${tags.length > 0 ? `:${tags.join()}` : ''}`;
    })
    .sort();
const toast = () => document.querySelector('.toast')!.textContent;
const setLabels = (code: string, on: boolean) => patchRoom(code, (room) => void (room.settings.showNightLabels = on));
const seatOf = (code: string, seat: number) => JSON.parse(store.node(code)!.secrets[uid(seat)]!) as SeatState;
const sentChoice = (code: string, seat: number) => {
  const { sent } = seatOf(code, seat);
  return sent?.type === 'night' ? sent.choice : null;
};
const actions = (client: MemoryClient) => client.sent.flatMap((request) => (request.op === 'act' ? [request.action.type] : []));

/** All names in the order that this seat got from the server. */
const orderOf = (code: string, seat: number) => seatOf(code, seat).order!.map((id) => `P${id}`);
const NAME_CELLS = 'main .grid button, main .ngrid .tile:not(.none)';
const namesIn = (selector: string) => [...document.querySelectorAll(selector)].map((node) => /P\d/.exec(node.textContent!)![0]);
/** The names with the tag "Bạn". */
const taggedIn = (selector: string) =>
  [...document.querySelectorAll(selector)].filter((node) => node.querySelector('.you')).map((node) => /P\d/.exec(node.textContent!)![0]);

/**
 * Everything a neighbour could notice while no card is held, without the own name and what only the host has.
 * Every viewer has an own order of the names and an own tag: both are left out, everything else has to match.
 * `names`: with the names of a night step. Once they are tapped they depend on the role.
 */
function publicLook(names = true) {
  const page = document.body.cloneNode(true) as HTMLElement;
  if (!names) page.querySelectorAll('.nightpick').forEach((node) => node.remove());
  // The clock is public, but it runs on between two screens.
  page.querySelectorAll('.hostbar, [role="timer"], .bar').forEach((node) => node.remove());
  // An avatar is as public as the name next to it.
  page.querySelectorAll('.ava > *').forEach((node) => node.remove());
  page.querySelectorAll('.you').forEach((node) => {
    // The space before it.
    node.previousSibling!.remove();
    node.remove();
  });
  page.querySelectorAll('.grid, .ngrid, .roster').forEach((list) => {
    const cells = [...list.children].filter((cell) => cell.querySelector('.who'));
    // "Nobody" stays behind the names.
    list.prepend(...cells.sort((a, b) => a.textContent!.localeCompare(b.textContent!)));
  });
  // Two rooms may be compared: the code is on every screen.
  const own = (value: string) => value.replace(/Lá bài của P\d+/, '').replace(/Phòng [A-Z0-9]{4}/, '');
  return {
    /** The announcement of the night. */
    fall: page.querySelector('.nightstrip, .nightfall')?.textContent ?? '',
    text: own(page.textContent!),
    classes: [...page.querySelectorAll('main *, .foot *')].map((node) => node.getAttribute('class')),
    buttons: [...page.querySelectorAll('button')].map((b) => [own(b.textContent!), b.getAttribute('aria-pressed'), b.disabled, b.className]),
  };
}

/** Opens every seat in turn at night and expects the same screen without the labels. Returns the text of each held card. */
async function sameScreens(code: string, seats: number[]): Promise<Record<number, string>> {
  await setLabels(code, false);
  const texts: Record<number, string> = {};
  const looks = [];
  for (const seat of seats) {
    await reopen(seat, code);
    looks.push(publicLook());
    texts[seat] = held();
  }
  for (const other of looks) expect(other).toEqual(looks[0]);
  await setLabels(code, true);
  return texts;
}

const PAUSE = /Tạm dừng$/;
const RESUME = /Chạy tiếp$/;

/** During a game everything besides the step is behind one button. */
async function openMenu(item: string) {
  await press('Menu');
  await press(item);
}

/** Opens "Luật vai", returns its text and closes it. */
async function readRoles(): Promise<string> {
  if (find('Menu')) await openMenu('Luật vai');
  else await press('Luật vai');
  const content = screen.getByRole('dialog', { name: 'Luật vai' }).textContent!;
  fireEvent.click(screen.getAllByRole('button', { name: 'Đóng' })[0]!);
  return content;
}

describe('lobby screens', () => {
  it('creates a room, shows who joins, blocks a bad setup and removes a player', async () => {
    const code = await createRoom(2);
    expect(pageText()).toContain('Sảnh chờ3 người');
    expect(pageText()).toContain('Trong phòng (3/30)');
    expect(pageText()).toContain(`/join?room=${code}`);
    expect(screen.getByRole('img', { name: `Mã QR để vào phòng ${code}` }).querySelector('path')!.getAttribute('d')).toMatch(/^M2 2h1v1h-1z/);
    expect(find('Bắt đầu ván')).toBeNull();
    expect(button('Tiếp: chia roles').disabled).toBe(true);
    expect(pageText()).toContain('Cần từ 4 người. Còn thiếu 1.');
    for (const tab of ['Roles', 'Luật & giờ']) {
      await press(tab);
      expect(button('Bắt đầu ván').disabled).toBe(true);
      expect(screen.getAllByRole('alert').map((node) => node.textContent).join('')).toContain('Cần từ 4 đến 30 người chơi.');
    }
    await press(/^Người chơi/);

    await press('Mời P1 ra khỏi phòng');
    await press('Mời ra');
    expect(viewOf(code).players.map((player) => player.name)).toEqual(['P0', 'P2']);
    await reopen(1, code);
    expect(heading()).toBe('Bạn đã bị mời ra');
    expect(savedRoom()).toBeNull();
  });

  it('sends the picked avatar when creating and joining', async () => {
    const { client } = await open(0, { screen: 'create' });
    type('Tên của bạn', 'P0');
    fireEvent.click(button('Lọ độc'));
    expect(lit()).toEqual(['Lọ độc']);
    fireEvent.click(button('Ngẫu nhiên'));
    expect(lit()).toHaveLength(1);
    expect(lit()).not.toEqual(['Lọ độc']);
    fireEvent.click(button('Mũ săn'));
    await press('Tạo phòng');
    expect(client.sent[0]).toEqual({ op: 'create', name: 'P0', avatarId: 11 });
    const code = savedRoom()!;
    await open(1, { screen: 'join', code });
    expect(heading()).toBe('Bạn tên gì?');
    type('Tên của bạn', 'P1');
    fireEvent.click(button('Quạ đen'));
    await press('Vào phòng');
    expect(viewOf(code).players.map((player) => player.avatarId)).toEqual([11, 1]);
  });

  it('has no clipboard on plain http and says so', async () => {
    await createRoom(0);
    await press('Copy link mời');
    expect(pageText()).toContain('Không copy được.');
  });

  it('prefills the invited code and explains refusals', async () => {
    const code = await createRoom(1);
    await open(2, { screen: 'join', code: code.toLowerCase() });
    // The invitation has asked for the code already.
    expect(pageText()).toContain(`Bạn đang vào phòng ${code}.`);
    await press('Vào phòng');
    expect(screen.getByRole('alert').textContent).toBe('Hãy nhập tên của bạn.');
    type('Tên của bạn', 'p1');
    await press('Vào phòng');
    expect(screen.getByRole('alert').textContent).toContain('đã có người dùng');
    await press('Đổi mã phòng');
    expect(screen.getByLabelText<HTMLInputElement>('Mã phòng').value).toBe(code);
    type('Mã phòng', '00');
    await press('Tiếp tục');
    expect(screen.getByRole('alert').textContent).toBe('Mã phòng gồm 4 ký tự.');
    type('Mã phòng', '0000');
    await press('Tiếp tục');
    expect(screen.getByRole('alert').textContent).toContain('Không tìm thấy phòng');
    type('Mã phòng', code);
    await press('Tiếp tục');
    type('Tên của bạn', 'An');
    await press('Vào phòng');
    expect(heading()).toBe('Chào An!');
    expect(savedRoom()).toBe(code);
  });

  it('sends changed settings after a short pause and shows them to the players', async () => {
    const code = await createRoom(3);
    await press('Luật & giờ');
    expect(pageText()).not.toContain('Chờ giả');
    expect(pageText()).toContain('Bỏ phiếu mỗi người');
    const standIn = screen.getByLabelText<HTMLInputElement>(/^Chủ phòng mất mạng quá 60 giây/);
    const awake = screen.getByLabelText<HTMLInputElement>('Giữ màn hình luôn sáng');
    expect([standIn.checked, awake.checked]).toEqual([false, true]);
    fireEvent.click(standIn);
    fireEvent.change(screen.getByLabelText('Khi phiếu cắn bị hòa'), { target: { value: 'none' } });
    expect(viewOf(code).settings.wolfTie).toBe('random');
    await wait(400);
    expect(viewOf(code).settings).toMatchObject({ wolfTie: 'none', continueWithoutHost: true });
    await reopen(1, code);
    expect(pageText()).toContain('Sói hòa phiếu: không cắn ai.');
  });

  it('offers the rules of the wolves in one card, locks the tie, and tells the players', async () => {
    const code = await createRoom(4);
    await press('Luật & giờ');
    const box = (label: string) => screen.getByLabelText<HTMLInputElement>(label);
    const tie = () => screen.getByLabelText<HTMLSelectElement>('Khi phiếu cắn bị hòa');
    const cub = screen.getByLabelText<HTMLSelectElement>('Khi Người bệnh trùng Sói con');
    expect([box('Sói được cắn Sói').checked, box('Sói phải cắn 1 người').checked, cub.value]).toEqual([false, false, 'block']);
    expect(cub.closest('.card')).toBe(tie().closest('.card'));
    fireEvent.change(tie(), { target: { value: 'none' } });
    await wait(400);
    await reopen(1, code);
    expect(pageText()).not.toMatch(/Sói phải cắn|Sói được cắn|Người bệnh trùng/);
    expect(await readRoles()).toContain('Sói biết nhau và không cắn được Sói.');

    await reopen(0, code);
    await press('Luật & giờ');
    fireEvent.click(box('Sói được cắn Sói'));
    fireEvent.click(box('Sói phải cắn 1 người'));
    fireEvent.change(screen.getByLabelText('Khi Người bệnh trùng Sói con'), { target: { value: 'cubOnly' } });
    expect([tie().value, tie().disabled]).toEqual(['random', true]);
    await wait(400);
    // The choice of the host comes back when the rule is switched off again.
    expect(viewOf(code).settings).toMatchObject({ wolfTie: 'none', rules: { wolfBiteWolf: true, wolfMustBite: true, diseasedCub: 'cubOnly' } });
    await reopen(1, code);
    expect(pageText()).toContain('Sói hòa phiếu: cắn ngẫu nhiên trong nhóm hòa.');
    for (const line of ['Sói phải cắn 1 người.', 'Sói được cắn Sói khi cả bầy cùng xác nhận.', 'Người bệnh trùng Sói con: Sói vẫn cắn được 1 người.']) {
      expect(pageText()).toContain(line);
    }
    const guide = await readRoles();
    expect(guide).toContain('đêm nào cũng phải cắn');
    expect(guide).toContain('khi mọi Sói còn sống cùng chọn và xác nhận người đó');
  });

  it('switches the Mayor on and explains the chosen roles in both lobbies', async () => {
    const code = await createRoom(3);
    await press('Luật & giờ');
    const mayor = screen.getByLabelText<HTMLInputElement>('Chơi có Thị trưởng');
    expect(mayor.checked).toBe(false);
    expect(await readRoles()).not.toContain('Thị trưởng');
    await reopen(1, code);
    expect(pageText()).not.toContain('Thị trưởng');

    await reopen(0, code);
    await press('Luật & giờ');
    fireEvent.click(screen.getByLabelText('Chơi có Thị trưởng'));
    expect(await readRoles()).toContain('Thị trưởng');
    await wait(400);
    await reopen(1, code);
    expect(pageText()).toContain('Có Thị trưởng.');
    const content = await readRoles();
    expect(content).toContain('Tiên tri');
    expect(content).not.toContain('Phù thủy');
  });

  it('keeps the role summary in step with the cards and the players', async () => {
    const code = await createRoom(3);
    await press('Roles');
    const total = () => screen.getByRole('region', { name: 'Tổng hợp vai' }).querySelector('.count')!.textContent;
    const gap = () => document.querySelector('.fits')!.textContent!.trim();
    expect([total(), gap()]).toEqual(['4/4', 'Đủ lá cho 4 người']);
    await press('Bớt Dân thường');
    expect([total(), gap()]).toEqual(['3/4', '3 lá cho 4 người. Thiếu 1 lá.']);
    expect(button('Bắt đầu ván').disabled).toBe(true);
    await act(async () => {
      expect(await post(uid(4), { op: 'join', code, name: 'P4' })).toEqual({ ok: true });
      expect(await post(uid(4), { op: 'hello', code, version: 'dev' })).toEqual({ ok: true });
    });
    expect([total(), gap()]).toEqual(['3/5', '3 lá cho 5 người. Thiếu 2 lá.']);
    await press('Chia cân bằng nhanh');
    expect([total(), gap()]).toEqual(['5/5', 'Đủ lá cho 5 người']);
    expect(button('Bắt đầu ván').disabled).toBe(false);
  });

  it('closes the room when the host leaves', async () => {
    const code = await createRoom(1);
    await press('Thoát');
    await press('Rời phòng');
    expect(store.node(code)).toBeNull();
    expect(savedRoom()).toBeNull();
    await reopen(1, code);
    expect(heading()).toBe('Phòng không còn nữa');
  });
});

describe('game screens', () => {
  it('plays night 1 and brings a reloaded player back to the seat and the choice', async () => {
    const code = await startGame();
    await reopen(1, code);
    expect(target()).toEqual(['BẠN CẮN AI?', 'Chạm 1 tên bên dưới', '']);
    tap(/^P5/);
    expect(target()).toEqual(['BẠN CẮN', 'P5', 'Bấm Xác nhận']);
    await press('Xác nhận');
    expect(target()).toEqual(['BẠN CẮN', 'P5', '']);

    await reopen(1, code);
    expect(find('Đổi lựa chọn')).not.toBeNull();
    expect(marks()).toEqual(['P5 red: bottom red đã cắn']);
    expect(target()).toEqual(['BẠN CẮN', 'P5', '']);
    expect(button(/^P4/).getAttribute('aria-disabled')).toBe('true');
    tap(/^P4/);
    expect(lit()).toEqual(['P5']);
    expect(pageText()).not.toContain(CONFIRM_AGAIN);
    await press('Đổi lựa chọn');
    expect(pageText()).toContain(CONFIRM_AGAIN);
    await press('Xác nhận');
    expect(sentChoice(code, 1)).toEqual({ kind: 'wolf', targets: [5] });
    await press('Đổi lựa chọn');
    tap(/^P0/);
    await press('Xác nhận');
    expect(pageText()).not.toContain(CONFIRM_AGAIN);
    expect(sentChoice(code, 1)).toEqual({ kind: 'wolf', targets: [0] });

    await stepEnds();
    expect(pageText()).toContain('Bước Phù thủyĐêm 1');
    await reopen(4, code);
    expect(held()).toContain('Sói cắnP0');
    await stepEnds();
    expect(heading()).toBe('Trời sáng');
    expect(document.querySelector('.corpse b')!.textContent).toBe('P0 đã chết');
    expect(find('Người chết nói lời cuối')).toBeNull();
    expect(pageText()).toContain('Chờ chủ phòng bấm tiếp tục…');
  });

  it('gives idle and busy seats the same screen and hides the role until the card is held', async () => {
    const code = await startGame();
    const texts = await sameScreens(code, DEAL.map((_, seat) => seat));
    DEAL.forEach((role, seat) => expect(texts[seat]).toContain(ROLES[role].name));
    expect(document.querySelectorAll('.nightpick .ngrid button')).toHaveLength(DEAL.length + 1);
  });

  it('plays a night with two bites, a turned Cursed and a new Seer', { timeout: 30_000 }, async () => {
    const deal: RoleId[] = ['villager', 'werewolf', 'seer', 'apprentice', 'witch', 'cursed', 'wolfCub', 'villager'];
    const code = await startGame(undefined, deal);
    // The deal is patched in after the start: the public deck must name the Cub too.
    await patchRoom(code, ({ game }) => (game!.config.counts.wolfCub = 1));
    for (const seat of [1, 6]) await sendAs(seat, code, { type: 'wolfPick', targets: [5] });
    for (const seat of [1, 6]) await sendAs(seat, code, { type: 'night', choice: { kind: 'wolf', targets: [5] } });
    await stepEnds();
    await sendAs(4, code, { type: 'night', choice: { kind: 'witch', heal: null, poison: 6 } });
    await stepEnds();
    await toNight2(code, 2);

    const alive = [0, 1, 3, 4, 5, 7];
    const texts = await sameScreens(code, alive);
    expect(texts[5]).toMatch(/Ma sóiPhe Sói.*P1chưa chọn.*Vai mới/);
    expect(texts[3]).toMatch(/Tiên triPhe Dân.*Vai mới/);
    for (const seat of [0, 1, 4, 7]) expect(texts[seat]).not.toContain('Vai mới');
    for (const seat of [1, 5]) expect(texts[seat]).toContain('Chạm tối đa 2 tên');
    for (const seat of [0, 3, 4, 7]) expect(texts[seat]).not.toMatch(/tối đa|Đồng bọn/);

    await reopen(1, code);
    tap(/^P0/, /^P7/);
    const MATE_WAITS = ['P5: chưa chọn', 'P6: đã chết'];
    expect(pack()).toEqual(['Bạn: cắn → P0, P7', ...MATE_WAITS]);
    await press('Xác nhận');
    expect(pageText()).toContain('Đã ghi nhận.');
    expect(pack()).toEqual(['Bạn ✓: cắn → P0, P7', ...MATE_WAITS]);
    expect(target()).toEqual(['BẦY CẮN AI?', 'P0 (1 phiếu)', 'P7 (1 phiếu)', 'Chờ đồng bọn chọn']);
    await reopen(5, code);
    tap(/^P0/, /^P3/);
    await wait(0);
    expect(pack()).toEqual(['Bạn: cắn → P0, P3', 'P1: cắn → P0, P7', 'P6: đã chết']);
    expect(target()).toEqual(['CHƯA KHỚP', 'P0 (2 phiếu)', 'P7 (1 phiếu)', 'P3 (1 phiếu)', 'Chọn giống nhau']);
    expect(held()).toContain('Hòa: cắn ngẫu nhiên');
    await press('Xác nhận');
    expect(sentChoice(code, 5)).toEqual({ kind: 'wolf', targets: [0, 3] });
    // The same two as the mate, in the other order.
    tap('Đổi lựa chọn');
    tap(/^P3/, /^P0/, /^P7/, /^P0/);
    await press('Xác nhận');
    expect(sentChoice(code, 5)).toEqual({ kind: 'wolf', targets: [7, 0] });
    expect(pack()).toEqual(['Bạn ✓: cắn → P7, P0', 'P1: cắn → P0, P7', 'P6: đã chết']);
    expect(target()).toEqual(['BẦY CẮN 2 NGƯỜI', 'P7', 'P0', 'Đã khớp']);
    expect(held()).not.toMatch(/CHƯA KHỚP|Hòa/);
    // The pick of the mate is still there after a reload.
    await reopen(1, code);
    expect(lit().sort()).toEqual(['P0', 'P7']);
    await press('Xác nhận');
    expect(sentChoice(code, 1)).toEqual({ kind: 'wolf', targets: [0, 7] });
    expect(pack()).toEqual(['Bạn ✓: cắn → P0, P7', 'P5 ✓: cắn → P7, P0', 'P6: đã chết']);

    await stepEnds();
    expect((await sameScreens(code, alive))[4]).toContain('Sói cắnP0, P7');
    await reopen(4, code);
    const healed = () => heldParts('.kf-potion b')[0];
    expect(healed()).toBe('Chạm ①');
    for (const [name, dots] of [['P0', '•'], ['P7', '••'], ['Chạm ①', ''], ['P0', '•'], ['P7', '••']] as const) {
      tap(/^① Trăng/);
      expect(healed()).toBe(name);
      expect(button(/^① Trăng/).textContent!.replace('① Trăng', '').trim()).toBe(dots);
    }
    await press('Xác nhận');
    await reopen(4, code);
    expect(lit()).toEqual(['① Trăng  ••', 'P7']);
    expect(healed()).toBe('P7');
    await stepEnds();
    expect(viewOf(code).game!.announcement).toEqual({ deaths: [0], mayorLost: false });
  });

  it('plays a night without a bite after the Diseased was bitten', { timeout: 30_000 }, async () => {
    const code = await startGame(undefined, [...DEAL.slice(0, 5), 'diseased']);
    await sendAs(1, code, { type: 'night', choice: { kind: 'wolf', targets: [5] } });
    await stepEnds();
    await stepEnds();
    await toNight2(code);

    const alive = [0, 1, 2, 3, 4];
    const texts = await sameScreens(code, alive);
    expect(texts[1]).toContain('KHÔNG CẮN ĐƯỢC');
    for (const seat of [0, 2, 3, 4]) expect(texts[seat]).not.toContain('KHÔNG CẮN ĐƯỢC');
    await reopen(1, code);
    tap(/^P0/);
    await press('Xác nhận');
    expect(pageText()).toContain('Đã ghi nhận.');
    expect(sentChoice(code, 1)).toEqual({ kind: 'wolf', targets: [] });
    expect(target()).toEqual(['ĐÊM NAY', 'KHÔNG CẮN ĐƯỢC', 'Bầy đã cắn Người bệnh']);
    expect(held()).not.toMatch(/chưa chọn|CHƯA KHỚP|P0/i);
    await stepEnds();
    expect((await sameScreens(code, alive))[4]).toContain('Sói cắnKhông ai');
    await stepEnds();
    expect(viewOf(code).game!.announcement).toEqual({ deaths: [], mayorLost: false });
  });

  it('lets the dead only watch, and runs a day up to the ballots', async () => {
    const code = await startGame(withRule(LAST_WORDS));
    await act(async () => {
      await post(uid(1), { op: 'act', code, step: 1, action: { type: 'night', choice: { kind: 'wolf', targets: [5] } } });
    });
    await stepEnds();
    await stepEnds();
    await press('Người chết nói lời cuối');
    expect(heading()).toBe('Lời cuối của P5');
    expect(screen.getByRole('timer').textContent).toBe('0:30');
    await reopen(5, code);
    expect(heading()).toBe('Lời cuối của bạn');
    expect(document.querySelector('main .grid')).toBeNull();
    await stepEnds();
    expect(pageText()).toContain('Người đã chết không bỏ phiếu.');
    await reopen(0, code);
    expect(heading()).toBe('Chọn Thị trưởng');
    await press(/^P2/);
    await press('Xác nhận phiếu');
    expect(pageText()).toContain('Đã bỏ phiếu: 1/5 người');
    expect(find('Xác nhận phiếu')).toBeNull();
    await wait(60_000 + GRACE_MS + 500);
    expect(screen.getByRole('table').textContent).toBe('NgườiSố phiếuP21Phiếu trắng4');
    await press('Tiếp tục');
    expect(heading()).toBe('Cả làng thảo luận');
    const before = viewOf(code).deadline!;
    await press('+30 giây');
    expect(viewOf(code).deadline).toBe(before + 30_000);
    await press(PAUSE);
    expect(pageText()).toContain('Đang tạm dừng');
    expect([find('+30 giây'), find('Bỏ phiếu ngay')]).toEqual([null, null]);

    await reopen(1, code);
    expect(heading()).toBe('Cả làng thảo luận');
    expect(document.querySelector('.gone')!.textContent).toBe('Bị loại đêm quaP5');
    expect([...document.querySelectorAll('.roster li')].map((item) => item.textContent)).toEqual(
      orderOf(code, 1).filter((name) => name !== 'P5').map((name) => ({ P1: 'P1 Bạn', P2: 'P2Thị trưởng' })[name] ?? name),
    );
    for (const name of [PAUSE, RESUME, 'Tiếp tục', '+30 giây', 'Bỏ phiếu ngay']) expect(find(name)).toBeNull();

    await reopen(0, code);
    await press(RESUME);
    await reopen(1, code);
    expect(pageText()).toContain('Chủ phòng sẽ mở bỏ phiếu.');
    await reopen(0, code);
    await press('Bỏ phiếu ngay');
    expect(heading()).toBe('Bạn muốn treo cổ ai?');
    expect(find(/^Quay lại/)).toBeNull();
  });

  it('disables the buttons without a connection, but not the card', async () => {
    const code = await startGame();
    const { client } = await reopen(0, code);
    act(() => client.listener!.onConnected(false));
    expect(pageText()).toContain('Mất kết nối. Đang kết nối lại…');
    expect(button('Xác nhận').matches(':disabled')).toBe(true);
    expect(button(/^P2/).matches(':disabled')).toBe(true);
    expect(button(CARD).matches(':disabled')).toBe(false);
    expect(held()).toContain('Dân thường');
    act(() => client.listener!.onConnected(true));
    expect(pageText()).toContain('Đã kết nối lại.');
    expect(button('Xác nhận').matches(':disabled')).toBe(false);
    await wait(2500);
    expect(pageText()).not.toContain('Đã kết nối lại.');
  });

  it('without a Mayor goes from the dawn to the discussion and names no Mayor anywhere', async () => {
    const code = await startGame(undefined, DEAL, false);
    const expectNoMayor = async () => {
      for (const seat of [0, 1]) {
        await reopen(seat, code);
        expect(await readRoles()).not.toContain('Thị trưởng');
        for (const sheet of ['Nhật ký', 'Người chơi']) {
          await openMenu(sheet);
          expect(pageText()).not.toContain('Thị trưởng');
          expect(pageText()).not.toContain('Thứ tự đêm');
          await press('Đóng');
        }
      }
    };
    await expectNoMayor();
    await stepEnds();
    await stepEnds();
    await reopen(0, code);
    await press('Vào thảo luận');
    expect(heading()).toBe('Cả làng thảo luận');
    await expectNoMayor();
    await reopen(0, code);
    await press('Bỏ phiếu ngay');
    expect(heading()).toBe('Bạn muốn treo cổ ai?');
    await expectNoMayor();
  });

  it('shows the same role rules to every seat and keeps the picked tile', async () => {
    const code = await startGame();
    const texts = new Set<string>();
    for (let seat = 0; seat < DEAL.length; seat++) {
      await reopen(seat, code);
      texts.add(await readRoles());
    }
    expect(texts.size).toBe(1);
    await press(/^P2/);
    await readRoles();
    expect(button(/^P2/).getAttribute('aria-pressed')).toBe('true');
  });

  describe('the host ends a step', () => {
    it('at night only after everybody confirmed and the minimum has passed', async () => {
      const code = await startGame();
      const begin = viewOf(code).stepStartedAt;
      await confirmNight(code, [0]);
      expect(find('Tiếp tục')).toBeNull();
      await press(/^P2/);
      await press('Xác nhận');
      expect(find('Tiếp tục')).toBeNull();
      expect(find('Bỏ qua')).toBeNull();
      expect(pageText()).toContain('Đã ghi nhận. Giữ lá bài để kiểm tra. Chờ hết giờ hoặc chủ phòng bấm "Tiếp tục".');
      await wait(begin + NIGHT_MIN_MS - 100 - Date.now());
      expect(find('Tiếp tục')).toBeNull();
      await wait(NIGHT_MIN_SPREAD_MS + 500);
      expect(find('Tiếp tục')).not.toBeNull();
      expect(pageText()).toContain('Mọi người đã xác nhận.');
      expect(pageText()).toContain('Lượt đêm chungĐêm 1');
      await press('Đổi lựa chọn');
      expect(find('Tiếp tục')).toBeNull();

      await reopen(1, code);
      expect(find('Tiếp tục')).toBeNull();
      expect(find(PAUSE)).toBeNull();
      expect(pageText()).not.toContain('Mọi người đã xác nhận.');

      await reopen(0, code);
      await press('Tiếp tục');
      expect(pageText()).toContain('Bước Phù thủyĐêm 1');
    });

    it('at night also when the host is dead', async () => {
      const code = await startGame();
      await patchRoom(code, ({ game }) => (game!.players[0]!.alive = false));
      expect(heading()).toBe('Đêm xuống, mọi người đi ngủ');
      expect(find(PAUSE)).not.toBeNull();
      await confirmNight(code);
      await wait(NIGHT_MIN_MS + NIGHT_MIN_SPREAD_MS + 500);
      await press('Tiếp tục');
      expect(pageText()).toContain('Bước Phù thủyĐêm 1');
      await patchRoom(code, ({ game }) => (game!.players[5]!.alive = false));
      await reopen(5, code);
      expect(heading()).toBe('Đêm xuống, mọi người đi ngủ');
      expect(document.querySelector('.foot')).toBeNull();
    });

    it('asks first in last words and polls, and names the button after what was sent', async () => {
      const code = await startGame(withRule(LAST_WORDS));
      await sendAs(1, code, { type: 'night', choice: { kind: 'wolf', targets: [5] } });
      await stepEnds();
      await stepEnds();
      await press('Người chết nói lời cuối');
      await press('Bỏ qua');
      expect(screen.getByRole('dialog', { name: 'Kết thúc lời cuối?' }).textContent).not.toContain('Chưa ai chọn.');
      await press('Chờ thêm');
      expect(viewOf(code).game!.phase).toBe('lastWords');
      await press('Bỏ qua');
      fireEvent.click(screen.getAllByRole('button', { name: 'Bỏ qua' }).at(-1)!);
      await wait(0);

      expect(heading()).toBe('Chọn Thị trưởng');
      await press('Bỏ qua');
      expect(screen.getByRole('dialog').textContent).toContain('rồi app chọn ngẫu nhiên');
      await press('Chờ thêm');
      await reopen(1, code);
      for (const name of ['Bỏ qua', 'Tiếp tục', PAUSE]) expect(find(name)).toBeNull();
      await press(/^P2/);
      await press('Xác nhận phiếu');
      await reopen(0, code);
      await press('Tiếp tục');
      fireEvent.click(screen.getAllByRole('button', { name: 'Tiếp tục' }).at(-1)!);
      await wait(0);
      expect(viewOf(code)).toMatchObject({ blankCount: 4, game: { phase: 'result' } });
    });
  });

  describe('pause', () => {
    const STAND_IN = 'Chạy tiếp thay chủ phòng';

    it('locks the choices on every phone, keeps them, and leaves the card and the rules open', async () => {
      const code = await startGame();
      await press(/^P2/);
      await press(PAUSE);
      expect(pageText()).toContain('Mọi máy đang đứng yên.');
      expect(find(PAUSE)).toBeNull();
      expect(button('Xác nhận').matches(':disabled')).toBe(true);
      expect(button(/^P3/).matches(':disabled')).toBe(true);
      const clock = screen.getByRole('timer').textContent;
      await wait(100_000);
      expect(screen.getByRole('timer').textContent).toBe(clock);
      expect(viewOf(code).step).toBe(1);
      await press(RESUME);
      expect(button(/^P2/).getAttribute('aria-pressed')).toBe('true');
      expect(button('Xác nhận').matches(':disabled')).toBe(false);
      expect(pageText()).not.toContain('Đang tạm dừng');

      await press(PAUSE);
      await reopen(1, code);
      act(() => store.setPresence(code, 'p1', true));
      expect(pageText()).toContain('Đang tạm dừng');
      expect(pageText()).toContain('Chờ chủ phòng chạy tiếp…');
      expect(button('Xác nhận').matches(':disabled')).toBe(true);
      expect(button(CARD).matches(':disabled')).toBe(false);
      expect(held()).toContain('Ma sói');
      expect(await readRoles()).toContain('Ma sói');
      await wait(3 * HOST_AWAY_MS);
      expect(find(STAND_IN)).toBeNull();
    });

    it('can be ended by another player 60 s after the host went offline, without the room option', async () => {
      const code = await startGame();
      await press(PAUSE);
      await reopen(1, code);
      expect(pageText()).toContain('Chủ phòng đang mất mạng. Quá 60 giây thì bạn chạy tiếp được.');
      await wait(HOST_AWAY_MS - 1000);
      expect(find(STAND_IN)).toBeNull();
      await wait(1500);
      await press(STAND_IN);
      expect(viewOf(code).pausedAt).toBeNull();
      expect(pageText()).not.toContain('Đang tạm dừng');
      expect(button('Xác nhận').matches(':disabled')).toBe(false);
    });
  });

  describe('stand-in for the host', () => {
    const STAND_IN = 'Tiếp tục thay chủ phòng';
    async function atDawn(option: boolean): Promise<string> {
      const code = await startGame(async () => {
        await press('Luật & giờ');
        if (option) fireEvent.click(screen.getByLabelText(/^Chủ phòng mất mạng quá 60 giây/));
      });
      await stepEnds();
      await stepEnds();
      expect(heading()).toBe('Trời sáng');
      return code;
    }

    it('appears 60 s after the host went offline when the room allows it', async () => {
      const code = await atDawn(true);
      // Opening another seat closes the host's page: the host goes offline now.
      await reopen(1, code);
      expect(pageText()).toContain('Chủ phòng đang mất mạng.');
      await wait(HOST_AWAY_MS - 1000);
      expect(find(STAND_IN)).toBeNull();
      await wait(1500);
      await press(STAND_IN);
      expect(heading()).toBe('Chọn Thị trưởng');
    });

    it('never appears while the host is online or the option is off', async () => {
      const code = await atDawn(true);
      await reopen(1, code);
      act(() => store.setPresence(code, 'p1', true));
      await wait(3 * HOST_AWAY_MS);
      expect(find(STAND_IN)).toBeNull();
      expect(pageText()).toContain('Chờ chủ phòng bấm tiếp tục…');
      const off = await atDawn(false);
      await reopen(1, off);
      await wait(3 * HOST_AWAY_MS);
      expect(find(STAND_IN)).toBeNull();
    });
  });
});

describe('gallows and verdict', () => {
  /** P2 is on the gallows of day 1 without a Mayor; P5 died in the night. */
  async function gallows(change?: (room: Room) => void): Promise<string> {
    const code = await startGame(undefined, DEAL, false);
    await patchRoom(code, (room) => {
      Object.assign(room.game!.players[5]!, { alive: false });
      Object.assign(room.game!, { phase: 'discussion' });
      change?.(room);
    });
    await press('Bỏ phiếu ngay');
    for (const seat of [0, 1, 2, 3]) await sendAs(seat, code, { type: 'ballot', target: 2 });
    await sendAs(4, code, { type: 'ballot', target: null });
    expect(viewOf(code).game!.phase).toBe('gallows');
    return code;
  }
  const groups = () => ['Vote Sống', 'Vote Chết', 'Không vote'].map((name) => screen.getByRole('region', { name }).textContent);

  it('lets the accused speak on the clock, and the host end the speech after a question', async () => {
    const code = await gallows();
    expect(heading()).toBe('P2 đang trên giàn');
    expect(pageText()).toContain('Ngày 1 · Trăng trối');
    expect(pageText()).toContain('Phiếu đưa lên giàn: P2 4, phiếu trắng 1.');
    expect(screen.getAllByRole('timer')[0]!.textContent).toBe('0:30');
    await reopen(1, code);
    expect(pageText()).toContain('Chờ lời cuối kết thúc…');
    expect(find('Bỏ qua')).toBeNull();
    await reopen(2, code);
    expect(heading()).toBe('Bạn đang trên giàn');
    await reopen(0, code);
    await press('Bỏ qua');
    expect(screen.getByRole('dialog', { name: 'Kết thúc lời cuối?' }).textContent).not.toMatch(/Chưa ai chọn|phiếu trắng/);
    fireEvent.click(screen.getAllByRole('button', { name: 'Bỏ qua' }).at(-1)!);
    await wait(0);
    expect(heading()).toBe('Số phận của P2');
  });

  it('goes on to the vote by itself when the time is up', async () => {
    const code = await gallows();
    await stepEnds();
    expect(viewOf(code).game!.phase).toBe('verdict');
    expect(heading()).toBe('Số phận của P2');
  });

  it('takes one confirmed vote per phone, shows only the count, then three groups of names', async () => {
    const code = await gallows();
    await stepEnds();
    expect(button('Xác nhận phiếu').disabled).toBe(true);
    tap(/^Chết/, /^Sống/);
    expect(lit()).toEqual(['SốngTha cho P2']);
    expect(viewOf(code).votedCount).toBe(0);
    await press('Xác nhận phiếu');
    expect(seatOf(code, 0).sent).toEqual({ type: 'judge', vote: 'live' });
    expect(pageText()).toContain('Đã bỏ phiếu: 1/5 người');
    expect(button(/^Chết/).disabled).toBe(true);
    await reopen(0, code);
    expect(lit()).toEqual(['SốngTha cho P2']);
    expect(find('Xác nhận phiếu')).toBeNull();

    await sendAs(1, code, { type: 'judge', vote: 'die' });
    await sendAs(2, code, { type: 'judge', vote: 'live' });
    await sendAs(3, code, { type: 'judge', vote: 'die' });
    expect(pageText()).toContain('Đã bỏ phiếu: 4/5 người');
    await reopen(5, code);
    expect(pageText()).toContain('Người đã chết không bỏ phiếu.');
    expect(find(/^Sống/)).toBeNull();
    await sendAs(4, code, { type: 'judge', vote: 'skip' });
    expect(groups()).toEqual(['Vote Sống2 ngườiP0P2', 'Vote Chết2 ngườiP1P3', 'Không vote1 ngườiP4']);
    // The count does not tell the fate yet: it is the next step.
    expect(pageText()).not.toMatch(/thoát|SỐNG|CHẾT/);
    expect(pageText()).toContain('Hòa 2 – 2: Chết phải nhiều hơn Sống');
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('counts a silent phone as no vote and tells it beforehand', async () => {
    const code = await gallows();
    await stepEnds();
    tap(/^Chết/);
    expect(pageText()).toContain('Hết giờ mà chưa xác nhận thì tính là Không vote.');
    await wait(60_000 + GRACE_MS + 500);
    expect(viewOf(code).game!.result!.verdict).toMatchObject({ die: [], skip: [0, 1, 2, 3, 4] });
    expect(groups()[0]).toBe('Vote Sống0 ngườiKhông có ai.');
    expect(pageText()).toContain('Không ai bỏ phiếu Sống hay Chết');
  });

  it('shows a double vote of the Mayor in the sum only', async () => {
    const code = await gallows(({ game }) => {
      game!.config.rules.mayor = true;
      game!.mayorId = 0;
    });
    await stepEnds();
    expect(pageText()).toContain('Bạn là Thị trưởng: phiếu tính 2.');
    tap(/^Chết/);
    await press('Xác nhận phiếu');
    for (const seat of [1, 2, 3, 4]) await sendAs(seat, code, { type: 'judge', vote: seat === 2 ? 'live' : 'skip' });
    expect(groups()[1]).toBe('Vote Chết1 ngườiP0 Bạn');
    expect(pageText()).toContain('Chết 2 (Thị trưởng tính 2), Sống 1');
    expect(pageText()).not.toContain('bị treo cổ');
  });

  /** From the speech to the count: the seats in `die` vote for the death. */
  async function count(code: string, die: number[]) {
    await stepEnds();
    for (const { id, alive } of viewOf(code).game!.players) if (alive) await sendAs(id, code, { type: 'judge', vote: die.includes(id) ? 'die' : 'live' });
    expect(viewOf(code).game).toMatchObject({ phase: 'result', result: { stage: 'count' } });
  }

  it.each([
    [[0, 1, 3], 'CHẾT P2', 'Bị dân làng treo cổ.'],
    [[1], 'SỐNG P2', 'Thoát giàn treo.'],
  ])('shows the fate after the count on every phone, votes of %j: %s', async (die, title, note) => {
    const code = await gallows();
    await count(code, die);
    // Neither the header nor the log tells it early.
    expect(pageText()).toContain('Còn sống 5');
    await openMenu('Nhật ký');
    expect(screen.getByRole('dialog').textContent).not.toMatch(/P2 (bị treo|thoát)/);
    await press('Đóng');
    await press('Tiếp tục');
    for (const seat of [0, 1, 2, 5]) {
      await reopen(seat, code);
      expect(heading()).toBe(title);
      expect(document.querySelector('.fate')!.className).toBe(die.length > 1 ? 'fate dead' : 'fate alive');
      expect(pageText()).toContain('Ngày 1 · Phán quyết');
      expect(pageText()).toContain(note);
      expect(pageText()).not.toMatch(/Vote Sống|Cũng đã chết/);
      // Names only: no role of the accused, and nobody else can go on.
      for (const { name } of Object.values(ROLES)) expect(document.querySelector('main')!.textContent).not.toContain(name);
      expect(find('Sang đêm 2') !== null).toBe(seat === 0);
    }
    await reopen(0, code);
    await press('Sang đêm 2');
    expect(viewOf(code).game).toMatchObject({ phase: 'night', night: 2 });
  });

  it('names who died with the accused, and who is saved by the Fool', async () => {
    const lovers = await gallows(({ game }) => {
      game!.players[2]!.loverId = 0;
      game!.players[0]!.loverId = 2;
    });
    await count(lovers, [1, 3, 4]);
    await press('Tiếp tục');
    expect(heading()).toBe('CHẾT P2');
    expect(screen.getByRole('group', { name: 'Cũng đã chết' }).textContent).toBe('Cũng đã chếtP0');

    const fool = await gallows(({ game }) => {
      game!.players[2]!.role = 'fool';
    });
    await count(fool, [0, 1, 3, 4]);
    await press('Tiếp tục');
    expect(heading()).toBe('SỐNG P2');
    expect(pageText()).toContain('Lật bài Thằng ngốc: được sống');
  });

  it.each([/^Sống/, /^Chết/])('lets a lover of the accused tap %s like anybody, and counts it for life', async (name) => {
    const code = await gallows(({ game }) => {
      game!.players[0]!.loverId = 1;
      game!.players[1]!.loverId = 0;
    });
    await patchRoom(code, ({ game }) => (game!.trial!.id = 1));
    await stepEnds();
    expect([button(/^Sống/).disabled, button(/^Chết/).disabled]).toEqual([false, false]);
    expect(button(/^Chết/).textContent).toBe('ChếtTreo cổ P1');
    expect(pageText()).not.toContain('Cặp đôi');
    expect(held()).toContain('CHỌN GÌ CHO P1 CŨNG TÍNH SỐNG');
    tap(name);
    const tapped = lit();
    await press('Xác nhận phiếu');
    expect(pageText()).toContain('Phiếu của bạn đã gửi.');
    await reopen(0, code);
    expect(lit()).toEqual(tapped);
    for (const seat of [1, 2, 3, 4]) await sendAs(seat, code, { type: 'judge', vote: 'skip' });
    const names = orderOf(code, 0).filter((other) => other !== 'P5');
    expect(groups()[0]).toBe('Vote Sống1 ngườiP0 Bạn');
    expect(groups()[2]).toBe(`Không vote4 người${names.filter((other) => other !== 'P0').join('')}`);
  });
});

describe('the end of the game', () => {
  const SMALL: RoleId[] = ['villager', 'werewolf', 'seer', 'villager'];

  it('follows the deciding night at once and names the dead', async () => {
    const code = await startGame(withRule(LAST_WORDS), SMALL);
    await patchRoom(code, ({ game }) => {
      game!.rounds = ['main'];
      game!.players[3]!.alive = false;
    });
    await sendAs(1, code, { type: 'night', choice: { kind: 'wolf', targets: [2] } });
    await stepEnds();
    for (const seat of [0, 2]) {
      await reopen(seat, code);
      expect(heading()).toBe('Ma sói thắng');
      expect(pageText()).toContain('Đêm qua: P2 đã chết.');
    }
  });

  it('follows the deciding lynch at once and tells the votes', async () => {
    const code = await startGame(undefined, SMALL, false);
    await patchRoom(code, (room) => Object.assign(room.game!, { phase: 'discussion' }));
    await press('Bỏ phiếu ngay');
    for (const seat of [0, 1, 2, 3]) await sendAs(seat, code, { type: 'ballot', target: 1 });
    await stepEnds();
    for (const seat of [0, 1, 2, 3]) await sendAs(seat, code, { type: 'judge', vote: seat === 1 ? 'live' : 'die' });
    expect(heading()).toBe('Dân làng thắng');
    expect(pageText()).toContain('P1 bị treo cổ. Chết 3, Sống 1.');
  });

  it('says nothing about the last deaths when an older version did not store them', async () => {
    const code = await startGame();
    await patchRoom(code, ({ game }) => Object.assign(game!, { phase: 'end', winner: 'village' }));
    expect(heading()).toBe('Dân làng thắng');
    expect(pageText()).not.toContain('Đêm qua');
  });
});

describe('private turns', () => {
  const ROLE_NAMES = Object.values(ROLES).map((role) => role.name);
  /** All night rounds, with every night role on some phone. */
  const NIGHT_DEAL: RoleId[] = ['hunter', 'werewolf', 'seer', 'guard', 'witch', 'cupid', 'thief', 'wolfCub'];

  async function firstNight(): Promise<string> {
    const code = await startGame(undefined, NIGHT_DEAL);
    await patchRoom(code, ({ game }) =>
      Object.assign(game!, {
        rounds: ['thief', 'cupid', 'main', 'witch'],
        spares: ['villager', 'cursed'],
        config: { ...game!.config, counts: { ...game!.config.counts, thief: 1, cupid: 1, wolfCub: 1 } },
      }),
    );
    return code;
  }

  const ACTORS: Record<string, string> = {
    'Bước Ăn trộm': 'Ăn trộm đổi bài',
    'Bước Cupid': 'Cupid ghép đôi',
    'Lượt đêm chung': 'Bảo vệ che một ngườiMa sói chọn nạn nhânTiên tri soi một ngườiThợ săn chọn người đi cùng',
    'Bước Phù thủy': 'Phù thủy cứu hoặc độc',
  };
  /** In one row above the names. */
  const STRIP: Record<string, string> = {
    ...ACTORS,
    'Lượt đêm chung': 'Bảo vệ cheMa sói cắnTiên tri soiThợ săn nhắm',
  };

  it('announce the night to the living and the dead alike, also for a role whose player is dead', { timeout: 30_000 }, async () => {
    const code = await firstNight();
    // The Guard, the only one, and a wolf.
    await patchRoom(code, ({ game }) => [3, 7].forEach((seat) => (game!.players[seat]!.alive = false)));
    for (const label of Object.keys(ACTORS)) {
      for (let seat = 0; seat < NIGHT_DEAL.length; seat++) {
        const isDead = seat === 3 || seat === 7;
        await reopen(seat, code);
        expect(pageText()).toContain(`${label}Đêm 1`);
        expect(document.querySelectorAll('.nightfall, .nightstrip')).toHaveLength(1);
        if (isDead) {
          // Without a card the title is the heading of the screen.
          expect(heading() + document.querySelector('.nightfall')!.textContent).toBe(FALL + ACTORS[label]);
        } else {
          expect(screen.getByRole('group', { name: FALL }).textContent).toBe(`Đêm${STRIP[label]}`);
        }
        expect(pageText().includes('Bạn đã chết.')).toBe(isDead);
        if (isDead) expect(pageText()).toContain('Giữ im lặng và chờ trời sáng.');
      }
      await wait(viewOf(code).deadline! - Date.now() + GRACE_MS + 2600);
    }
    expect(viewOf(code).game!.phase).toBe('dawn');
  });

  /**
   * One seat makes the same taps as every other one. The looks: untouched, tapped, refused, confirmed, reloaded.
   * Without the labels. Tapped names tell about the role, so all but the first look are without them.
   */
  async function playSeat(code: string, seat: number, label: string) {
    const { client } = await reopen(seat, code);
    const looks = [publicLook()];
    const isThief = label === 'Bước Ăn trộm';
    if (isThief) tap('Lá 1', 'Lá 2');
    else tap(/^P2/, /^P0/, /^P4/);
    if (label === 'Bước Phù thủy') tap(/^① Trăng/, /^① Trăng/, /^② Sao/);
    looks.push(publicLook(isThief));

    const refuse = vi.spyOn(client, 'send').mockResolvedValue({ ok: false, error: 'guardSelf' });
    await press('Xác nhận');
    looks.push(publicLook(isThief));
    refuse.mockRestore();
    await press('Xác nhận');
    looks.push(publicLook(isThief));
    await reopen(seat, code);
    looks.push(publicLook(isThief));
    return looks;
  }

  it('look the same for all roles in every step of the night, whatever the player does', { timeout: 120_000 }, async () => {
    const code = await firstNight();
    await setLabels(code, false);
    for (const label of Object.keys(ACTORS)) {
      const expected = label === 'Bước Ăn trộm' ? ['Lá 2'] : [];
      const first = await playSeat(code, 0, label);
      for (let seat = 1; seat < NIGHT_DEAL.length; seat++) expect(await playSeat(code, seat, label)).toEqual(first);

      const [untouched, tapped, refused, confirmed, reloaded] = first;
      const on = (look = untouched) => look!.buttons.filter(([, pressed]) => pressed === 'true').map(([name]) => String(name).trim());
      expect([on(), on(tapped), on(confirmed), on(reloaded)]).toEqual([[], expected, expected, []]);
      expect(refused!.text).toContain('Lựa chọn chưa được ghi.');
      expect(confirmed!.text).toContain('Đã ghi nhận.');
      expect(reloaded!.text).toContain('Đã ghi nhận.');
      for (const { text: all, fall } of first) {
        expect(all).toContain(label);
        // By the deck, the same for every seat, and without a player.
        expect(fall).toBe(`Đêm${STRIP[label]}`);
        const text = all.replace(fall, '');
        for (const name of ROLE_NAMES) expect(text.replace(label, '')).not.toContain(name);
        expect(text).not.toMatch(/Cặp đôi|Bình|phiếu|cắn|soi|Cứu|Độc|Mở|Che/);
      }

      if (label === 'Lượt đêm chung') {
        // The proof that there was something to hide.
        await reopen(2, code);
        expect(held()).toMatch(/Tiên tri.*P4KHÔNG PHẢI SÓI/);
        await reopen(4, code);
        expect(held()).toContain('Người yêu: P0');
      }
      // From the deadline: a fixed wait would start every step later, until its last seats are too late.
      await wait(viewOf(code).deadline! - Date.now() + GRACE_MS + 2600);
    }
    expect(viewOf(code).game!.phase).toBe('dawn');
  });

  it('have nothing private in the last words of a Hunter, a Mayor and a villager', async () => {
    const looks = [];
    for (const speaker of ['hunter', 'mayor', 'villager'] as const) {
      const code = await startGame();
      await patchRoom(code, ({ game }) => {
        Object.assign(game!.players[3]!, { alive: false, role: speaker === 'hunter' ? 'hunter' : 'villager' });
        Object.assign(game!, { phase: 'lastWords', queue: [3], heirFrom: speaker === 'mayor' ? 3 : null });
      });
      await reopen(3, code);
      expect(heading()).toBe('Lời cuối của bạn');
      looks.push(publicLook());
      await reopen(4, code);
      expect(heading()).toBe('Lời cuối của P3');
      looks.push(publicLook());
    }
    for (const [i, look] of looks.entries()) expect(look).toEqual(looks[i % 2]);
    for (const { text } of looks) expect(text).not.toMatch(/Thợ săn|Thị trưởng|kéo theo|kế nhiệm/);
  });

  it('give the list of successors to the former Mayor only', async () => {
    const code = await startGame();
    await patchRoom(code, ({ game }) => {
      game!.players[3]!.alive = false;
      game!.config.rules.mayorSuccessor = true;
      Object.assign(game!, { phase: 'successor', night: 2, heirFrom: 3 });
    });
    await press('Bỏ qua');
    expect(screen.getByRole('dialog').textContent).toContain('App chọn một người còn sống.');
    await press('Chờ thêm');
    const looks = [];
    for (const seat of [0, 1, 5]) {
      await reopen(seat, code);
      expect(heading()).toBe('Chờ Thị trưởng chọn người kế nhiệm…');
      looks.push(publicLook());
    }
    for (const look of looks) expect(look).toEqual(looks[0]);
    expect(document.querySelector('main .grid')).toBeNull();

    await reopen(3, code);
    expect(heading()).toBe('Chọn người kế nhiệm');
    expect([...document.querySelectorAll('main .grid button')].map((node) => node.textContent!.trim())).toEqual(
      orderOf(code, 3).filter((name) => name !== 'P3'),
    );
    expect(button('Chọn một người').disabled).toBe(true);
    await press(/^P4/);
    await press('Trao chức cho P4');
    for (const seat of [3, 0]) {
      await reopen(seat, code);
      expect(heading()).toBe('Thị trưởng mới');
      expect(pageText()).toContain('P4 là Thị trưởng mới. Phiếu treo cổ tính 2 từ vòng sau.');
      expect(screen.queryByRole('table')).toBeNull();
    }
    await press('Tiếp tục');
    expect(heading()).toBe('Cả làng thảo luận');
  });

  it('do not open the card for a tap or a swipe, and never scroll an open one', async () => {
    const code = await startGame();
    await reopen(4, code);
    const card = button(CARD);
    const isOpen = () => card.textContent!.includes('Phù thủy');
    const advance = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
    const move = (x: number, y: number) => fireEvent.pointerMove(card, { clientX: x, clientY: y });
    /** False when the page may not scroll. */
    const mayScroll = () => fireEvent.touchMove(card, { cancelable: true });

    fireEvent.pointerDown(card, { button: 0, clientX: 100, clientY: 100 });
    advance(HOLD - 1);
    expect(isOpen()).toBe(false);
    fireEvent.pointerUp(card);
    advance(HOLD);
    expect(isOpen()).toBe(false);

    fireEvent.pointerDown(card, { button: 0, clientX: 100, clientY: 100 });
    move(100, 109);
    expect(mayScroll()).toBe(true);
    advance(2 * HOLD);
    expect(isOpen()).toBe(false);
    fireEvent.pointerCancel(card);

    fireEvent.pointerDown(card, { button: 0, clientX: 100, clientY: 100 });
    move(103, 106);
    advance(HOLD);
    expect(isOpen()).toBe(true);
    move(100, 160);
    expect(isOpen()).toBe(true);
    expect(mayScroll()).toBe(false);
    fireEvent.pointerUp(card);
    expect(isOpen()).toBe(false);
    expect(mayScroll()).toBe(true);
  });

  it('show the night card by touch and keyboard, only while it is held', async () => {
    const code = await startGame();
    await reopen(4, code);
    const card = () => button(/Lá bài của|Phù thủy/);
    const isOpen = () => card().textContent!.includes('Phù thủy');
    const touch = () => {
      fireEvent.pointerDown(card(), { button: 0 });
      act(() => void vi.advanceTimersByTime(HOLD));
    };
    const holds: [() => void, () => void][] = [
      [touch, () => fireEvent.pointerUp(card())],
      [touch, () => fireEvent.pointerCancel(card())],
      [() => fireEvent.keyDown(card(), { key: ' ' }), () => fireEvent.keyUp(card(), { key: ' ' })],
      [() => fireEvent.keyDown(card(), { key: 'Enter' }), () => fireEvent.keyUp(card(), { key: 'Enter' })],
      [touch, () => fireEvent.blur(window)],
      [
        touch,
        () => {
          const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
          fireEvent(document, new Event('visibilitychange'));
          hidden.mockRestore();
        },
      ],
    ];
    const check = () => {
      for (const [begin, end] of holds) {
        expect(isOpen()).toBe(false);
        begin();
        expect(isOpen()).toBe(true);
        end();
      }
      expect(isOpen()).toBe(false);
    };
    check();
    await press('Xác nhận');
    check();

    touch();
    await stepEnds();
    expect(pageText()).toContain('Bước Phù thủy');
    expect(isOpen()).toBe(false);
  });
});

describe('night turns', () => {
  it('check for the Seer on confirming, once, and keep the answer for the held card', async () => {
    const code = await startGame();
    const { client } = await reopen(2, code);
    tap(/^P3/, /^P1/);
    expect(actions(client)).toEqual([]);
    expect(held()).toContain('SoiP1Xác nhận để xem');
    await press('Xác nhận');
    expect(actions(client)).toEqual(['inspect', 'night']);
    expect(pageText()).not.toContain('SÓI');
    expect(held()).toContain('Bạn soiP1SÓI');

    await press('Đổi lựa chọn');
    tap(/^P1/, /^P4/);
    expect(held()).toContain('Bạn soiP1SÓI');
    await press('Xác nhận');
    expect(actions(client)).toEqual(['inspect', 'night', 'night']);

    await stepEnds();
    expect(pageText()).toContain('Bước Phù thủy');
    expect(held()).toContain('Bạn soiP1SÓI');
  });

  it('do not check twice when only the confirmation failed, nor without a name', async () => {
    const code = await startGame();
    const { client } = await reopen(2, code);
    await press('Xác nhận');
    expect(actions(client)).toEqual(['night']);
    await press('Đổi lựa chọn');
    tap(/^P0/);
    expect(heldParts('.kf-banner')).toEqual([]);

    const send = client.send.bind(client);
    const flaky = vi.spyOn(client, 'send').mockImplementation(async (request) =>
      request.op === 'act' && request.action.type === 'night' ? { ok: false, error: 'network' } : send(request),
    );
    await press('Xác nhận');
    expect(pageText()).toContain('Không kết nối được máy chủ.');
    expect(find('Xác nhận')).not.toBeNull();
    flaky.mockRestore();
    await press('Xác nhận');
    expect(actions(client)).toEqual(['night', 'inspect', 'night']);
    expect(held()).toContain('P0KHÔNG PHẢI SÓI');
  });

  it('do not repeat an accepted check whose answer has not arrived yet', async () => {
    const code = await startGame();
    const { client } = await reopen(2, code);
    tap(/^P1/);
    const asked: string[] = [];
    vi.spyOn(client, 'send').mockImplementation(async (request) => {
      if (request.op === 'act') asked.push(request.action.type);
      return request.op === 'act' && request.action.type === 'inspect' ? { ok: true } : { ok: false, error: 'network' };
    });
    await press('Xác nhận');
    await press('Xác nhận');
    expect(asked).toEqual(['inspect', 'night', 'night']);
  });

  it.each([[[]], [[/^P4/]], [[/^P1/, /^P4/]]])('of Cupid with the names %j', async (names: RegExp[]) => {
    const code = await startGame(undefined, ['villager', 'werewolf', 'seer', 'guard', 'witch', 'cupid']);
    await patchRoom(code, ({ game }) => (game!.rounds = ['cupid', 'main', 'witch']));
    await reopen(5, code);
    tap(...names);
    const slots = () => heldParts('.kf-hero > b')[0]!.trim().split(/\s+/);
    expect(slots().filter((slot) => slot === '?')).toHaveLength(2 - names.length);
    expect(heldParts('.kf-chip')).toEqual(['Chạm 2 tên', 'Được chọn mình', 'Thiếu: ngẫu nhiên']);
    await press('Xác nhận');
    const choice = sentChoice(code, 5);
    const pair = choice?.kind === 'cupid' ? choice.pair : [];
    expect(new Set(pair).size).toBe(2);
    if (names.length === 2) expect(pair).toEqual([1, 4]);
    // Also when the app has drawn them.
    expect(slots()).toEqual(pair.map((id) => `P${id}`));
  });

  it('of a Thief who must swap: draws a card when none is chosen, and shows it', async () => {
    const code = await startGame(undefined, ['villager', 'werewolf', 'seer', 'guard', 'witch', 'thief']);
    await patchRoom(code, ({ game }) => Object.assign(game!, { rounds: ['thief', 'main'], spares: ['werewolf', 'wolfCub'] }));
    await reopen(5, code);
    expect(document.querySelector('.grid')).toBeNull();
    expect(held()).toContain('Bắt buộc đổi');
    expect(heldParts('.kf-potion')).toEqual(['LÁ 1Ma sói', 'LÁ 2Sói con']);
    await press('Xác nhận');
    const choice = sentChoice(code, 5);
    const card = choice?.kind === 'thief' ? choice.card : null;
    expect(card).not.toBeNull();
    expect(heldParts('.kf-potion small')).toEqual([0, 1].map((i) => (i === card ? `LÁ ${i + 1} · ĐÃ CHỌN` : `LÁ ${i + 1}`)));

    await press('Đổi lựa chọn');
    tap('Lá 1', 'Lá 2');
    await press('Xác nhận');
    expect(sentChoice(code, 5)).toEqual({ kind: 'thief', card: 1 });
  });

  it('of the Guard: a name that is not allowed cannot be confirmed', async () => {
    const code = await startGame();
    await patchRoom(code, ({ game }) => (game!.lastGuarded = 4));
    await reopen(3, code);
    tap(/^P2/, /^P4/);
    await press('Xác nhận');
    expect([lit(), toast(), sentChoice(code, 3)]).toEqual([['P4'], INVALID, null]);
    expect(heldParts('.kf-banner')).toEqual(['ĐÊM TRƯỚC ĐÃ CHE · CHỌN LẠI']);
    // The question, not "nobody".
    expect(heldParts('.kf-hero')).toEqual(['Che ai?Chạm 1 tên']);
    expect(held()).toContain('Đêm trước: P4');
    expect(held()).toContain('P4: không tính');
    tap(/^P2/);
    expect(heldParts('.kf-hero > b')).toEqual(['P2']);
    await press('Xác nhận');
    expect(sentChoice(code, 3)).toEqual({ kind: 'guard', target: 2 });
  });

  const PACK: RoleId[] = ['villager', 'werewolf', 'seer', 'wolfCub', 'witch', 'werewolf'];

  it('of a pack: every pick is shared at once, and confirming looks the same while the pack is split', async () => {
    const code = await startGame(undefined, PACK);
    await patchRoom(code, (room) => {
      room.settings.wolfTie = 'none';
      room.game!.players[5]!.alive = false;
    });
    const { client } = await reopen(1, code);
    expect(pack()).toEqual(['Bạn: chưa chọn', 'P3: chưa chọn', 'P5: đã chết']);
    const accepted = () => {
      expect(pageText()).toContain('Đã ghi nhận.');
      expect(document.querySelector('.toast')!.textContent).toBe('');
      expect(screen.queryAllByRole('alert').map((node) => node.textContent).join('')).toBe('');
    };
    await press('Xác nhận');
    accepted();
    expect(actions(client)).toEqual(['night']);
    expect(sentChoice(code, 1)).toEqual({ kind: 'wolf', targets: [] });

    tap('Đổi lựa chọn');
    tap(/^P3/);
    expect(held()).toContain('P3: không tính');
    expect(heldParts('.kf-banner')).toEqual(['KHÔNG CẮN ĐƯỢC SÓI · CHỌN LẠI']);
    tap(/^P0/);
    await wait(0);
    expect(seatOf(code, 3).packVotes).toEqual([{ by: 1, targets: [0], confirmed: false }]);
    expect(pack()).toEqual(['Bạn: cắn → P0', 'P3: chưa chọn', 'P5: đã chết']);
    expect(target()).toEqual(['BẦY CẮN AI?', 'P0 (1 phiếu)', 'Chờ đồng bọn chọn']);

    await sendAs(3, code, { type: 'wolfPick', targets: [] });
    expect(pack()).toEqual(['Bạn: cắn → P0', 'P3: không cắn ai', 'P5: đã chết']);
    expect(target()).toEqual(['CHƯA KHỚP', 'P0 (1 phiếu)', 'Không cắn (1 phiếu)', 'Chọn giống nhau']);
    await press('Xác nhận');
    accepted();
    expect(sentChoice(code, 1)).toEqual({ kind: 'wolf', targets: [0] });

    await sendAs(3, code, { type: 'wolfPick', targets: [2] });
    expect(held()).toContain('Hòa: không cắn');
    tap('Không chọn ai');
    expect(lit()).toEqual(['Không chọn ai']);
    await wait(0);
    await sendAs(3, code, { type: 'wolfPick', targets: [] });
    expect(pack()).toEqual(['Bạn: không cắn ai', 'P3: không cắn ai', 'P5: đã chết']);
    // It was confirmed once before.
    expect(target()).toEqual(['BẦY CẮN', 'KHÔNG AI', 'Xác nhận lại']);
    await press('Xác nhận');
    accepted();
    expect(sentChoice(code, 1)).toEqual({ kind: 'wolf', targets: [] });
    expect(held()).toContain('Xác nhận 1/2');
    expect(pageText()).toContain('Đã ghi nhận.');

    // The mate has another idea: the own confirmation is gone, the own pick stays.
    await sendAs(3, code, { type: 'wolfPick', targets: [0] });
    expect(pageText()).not.toContain('Đã ghi nhận.');
    expect(button('Xác nhận').disabled).toBe(false);
    expect(pack()).toEqual(['Bạn: không cắn ai', 'P3: cắn → P0', 'P5: đã chết']);
    expect(heldParts('.kf-banner')).toEqual(['BẦY ĐỔI Ý · XÁC NHẬN LẠI']);
    tap(/^P0/);
    expect(lit()).toEqual(['P0']);
    await press('Xác nhận');
    expect(sentChoice(code, 1)).toEqual({ kind: 'wolf', targets: [0] });
  });

  it('of a pack: a reply that arrives after a mate changed the pick does not confirm', async () => {
    const code = await startGame(undefined, PACK);
    await patchRoom(code, (room) => void (room.game!.players[5]!.alive = false));
    await sendAs(3, code, { type: 'wolfPick', targets: [0] });
    const { client } = await reopen(1, code);
    tap(/^P0/);
    await wait(0);
    const send = client.send.bind(client);
    vi.spyOn(client, 'send').mockImplementation(async (request) => {
      const reply = await send(request);
      await new Promise((resolve) => setTimeout(resolve, 1200));
      return reply;
    });
    await press('Xác nhận');
    expect(sentChoice(code, 1)).toEqual({ kind: 'wolf', targets: [0] });
    await sendAs(3, code, { type: 'wolfPick', targets: [2] });
    await wait(1200);
    expect(sentChoice(code, 1)).toBeNull();
    expect(pageText()).not.toContain('Đã ghi nhận.');
    expect(button('Xác nhận').disabled).toBe(false);
  });

  it('of a pack: sends one pick at a time, the newest wins, and confirming waits for it', async () => {
    const code = await startGame(undefined, [...PACK.slice(0, 5), 'villager']);
    await sendAs(3, code, { type: 'wolfPick', targets: [4] });
    const { client } = await reopen(1, code);
    const send = client.send.bind(client);
    vi.spyOn(client, 'send').mockImplementation(async (request) => {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      return send(request);
    });
    const quiet = document.querySelector('.foot')!.textContent;
    tap(/^P0/, /^P2/, /^P4/);
    expect(document.querySelector('.foot')!.textContent).toBe(quiet);
    expect(button('Xác nhận').disabled).toBe(false);
    await press('Xác nhận');
    await wait(3000);
    expect(client.sent.map((request) => request.op === 'act' && request.action)).toEqual([
      { type: 'wolfPick', targets: [0] },
      { type: 'wolfPick', targets: [4] },
      { type: 'night', choice: { kind: 'wolf', targets: [4] } },
    ]);
    expect(sentChoice(code, 1)).toEqual({ kind: 'wolf', targets: [4] });
  });

  it('of a pack: a pick that got lost is sent again on confirming', async () => {
    const code = await startGame(undefined, [...PACK.slice(0, 5), 'villager']);
    await sendAs(3, code, { type: 'wolfPick', targets: [4] });
    const { client } = await reopen(1, code);
    const lost = vi.spyOn(client, 'send').mockResolvedValue({ ok: false, error: 'network' });
    tap(/^P4/);
    await wait(0);
    lost.mockRestore();
    expect(seatOf(code, 1).packVotes).toHaveLength(1);
    await press('Xác nhận');
    expect(actions(client)).toEqual(['wolfPick', 'night']);
    expect(sentChoice(code, 1)).toEqual({ kind: 'wolf', targets: [4] });
  });

  it('of the Hunter: one other player or nobody', async () => {
    const code = await startGame(undefined, [...DEAL.slice(0, 5), 'hunter']);
    const { client } = await reopen(5, code);
    expect(held()).toContain('Kéo theo ai?Chạm 1 tênNếu bạn chết đêm nay');
    tap(/^P5/);
    await press('Xác nhận');
    expect([lit(), toast(), actions(client), sentChoice(code, 5)]).toEqual([['P5 Bạn'], INVALID, [], null]);
    expect(held()).toContain('KHÔNG CHỌN ĐƯỢC MÌNH');
    tap(/^P1/);
    expect(heldParts('.kf-hero > b')).toEqual(['P1']);
    await press('Xác nhận');
    expect(held()).not.toContain('KHÔNG CHỌN ĐƯỢC');
    expect(sentChoice(code, 5)).toEqual({ kind: 'hunter', target: 1 });
    await press('Đổi lựa chọn');
    tap('Không chọn ai');
    expect([lit(), heldParts('.kf-hero > b')]).toEqual([['Không chọn ai'], ['Không ai']]);
    await press('Xác nhận');
    expect(sentChoice(code, 5)).toEqual({ kind: 'hunter', target: null });
  });

  async function witchStep(both: boolean, bitten = 5): Promise<string> {
    const code = await startGame();
    await patchRoom(code, ({ game }) => (game!.config.rules.witchBothPotions = both));
    await sendAs(1, code, { type: 'night', choice: { kind: 'wolf', targets: [bitten] } });
    await stepEnds();
    return code;
  }

  it('of the Witch: heal first, then poison one name, both in one request', async () => {
    const code = await witchStep(true);
    const { client } = await reopen(4, code);
    const symbols = [...document.querySelectorAll('.nightpick button')].slice(0, 2).map((node) => node.textContent!.trim());
    expect(symbols).toEqual(['① Trăng', '② Sao']);
    const tiles = () => heldParts('.kf-potion');
    expect(tiles()).toEqual(['① CỨUChạm ①', '② ĐỘCChạm ② + tên']);
    // Without the star a name does nothing.
    tap(/^P1/, /^P2/);
    expect(lit()).toEqual([]);
    expect(tiles()[1]).toBe('② ĐỘCChạm ② + tên');
    await press('Xác nhận');
    expect(sentChoice(code, 4)).toEqual({ kind: 'witch', heal: null, poison: null });

    await press('Đổi lựa chọn');
    tap(/^① Trăng/, /^② Sao/, /^P2/);
    expect(tiles()).toEqual(['① CỨUP5', '② ĐỘCP2']);
    tap(/^② Sao/);
    expect(tiles()).toEqual(['① CỨUP5', '② ĐỘCChạm ② để tính']);
    tap(/^② Sao/);
    expect(tiles()).toEqual(['① CỨUP5', '② ĐỘCP2']);
    tap(/^P4/);
    expect(heldParts('.kf-banner')).toEqual(['KHÔNG ĐỘC ĐƯỢC MÌNH · CHỌN LẠI']);
    expect(tiles()[1]).toBe('② ĐỘCChạm 1 tên');
    expect(held()).toContain('P4: không tính');
    tap(/^P2/);
    const before = client.sent.length;
    await press('Xác nhận');
    expect(client.sent.slice(before)).toMatchObject([
      { op: 'act', action: { type: 'night', choice: { kind: 'witch', heal: 5, poison: 2 } } },
    ]);
  });

  it('of the Witch: does not take one player for both potions, and tells only her card why', async () => {
    const code = await witchStep(true);
    await reopen(4, code);
    tap(/^① Trăng/, /^② Sao/, /^P5/);
    await press('Xác nhận');
    expect(pageText()).not.toMatch(/cùng (một|1) người/i);
    expect([toast(), sentChoice(code, 4)]).toEqual([INVALID, null]);
    expect(heldParts('.kf-banner')).toEqual(['CỨU VÀ ĐỘC CÙNG 1 NGƯỜI · CHỌN LẠI']);
    // With one victim the moon is plain on and off.
    tap(/^① Trăng/);
    expect(lit()).toEqual(['② Sao', 'P5']);
    await press('Xác nhận');
    expect(sentChoice(code, 4)).toEqual({ kind: 'witch', heal: null, poison: 5 });
  });

  it('of the Witch who may not heal herself', async () => {
    const code = await witchStep(true, 4);
    await patchRoom(code, ({ game }) => (game!.config.rules.witchSelfHeal = 'off'));
    await reopen(4, code);
    tap(/^① Trăng/);
    expect(held()).toContain('Không được tự cứu');
    await press('Xác nhận');
    expect(sentChoice(code, 4)).toEqual({ kind: 'witch', heal: null, poison: null });
  });

  it('allow one potion per night when the room says so, with the same symbols for every role', async () => {
    const code = await witchStep(false);
    for (const seat of [4, 0]) {
      await reopen(seat, code);
      tap(/^② Sao/, /^P2/);
      expect(lit()).toEqual(['② Sao', 'P2']);
      tap(/^① Trăng/);
      // The Witch sees whom she heals, the others their name without a meaning.
      expect(lit()).toEqual(['① Trăng  •', seat === 4 ? 'P5' : 'P2']);
      tap(/^② Sao/);
      expect(lit()).toEqual(['② Sao', 'P2']);
      tap(/^① Trăng/);
      if (seat === 4) expect(held()).toContain('1 bình/đêm');
      await press('Xác nhận');
    }
    expect(sentChoice(code, 4)).toEqual({ kind: 'witch', heal: 5, poison: null });
  });

  const warnings = () => heldParts('.kf-banner');
  const WAIT_RULE = 'Lúc Sói chọn thì chưa tới lượt bạn: chạm 1 tên rồi Xác nhận cho giống mọi người. Lượt của bạn ở bước kế tiếp.';

  it('guide the Witch inside her card only, by the potions, the rules and the deck', { timeout: 30_000 }, async () => {
    const code = await startGame();
    /** The highlight, the potions, then the chips. */
    const guides = () => heldParts('.kf-hero, .kf-potion, .kf-chip');
    const alive = [0, 1, 2, 3, 4, 5];
    const potions = async (heal: boolean, poison: boolean) => {
      await patchRoom(code, ({ game }) => Object.assign(game!, { healLeft: heal, poisonLeft: poison }));
      const texts = await sameScreens(code, alive);
      for (const seat of [0, 1, 2, 3, 5]) expect(texts[seat]).not.toMatch(/Chờ Sói|CỨU|ĐỘC|bình/);
      await reopen(4, code);
      expect(pageText()).not.toMatch(/Chờ Sói|CỨU|ĐỘC|bình/);
      return guides();
    };
    const WAIT = ['Chờ SóiLượt sau', 'Chạm 1 tên + Xác nhận'];
    expect(await potions(true, true)).toEqual(WAIT);
    expect(await potions(false, true)).toEqual(WAIT);
    expect(await potions(true, false)).toEqual(WAIT);
    expect(await potions(false, false)).toEqual(['Ngủ yên', 'Chạm 1 tên cho giống mọi người']);

    await stepEnds();
    // Nobody was bitten.
    const SAFE = 'Sói cắnKhông ai';
    const END = 'Không dùng: bấm Xác nhận';
    expect(await potions(true, true)).toEqual([SAFE, '① CỨUKhông dùng', '② ĐỘCChạm ② + tên', END]);
    expect(await potions(true, false)).toEqual([SAFE, '① CỨUKhông dùng', '② ĐỘCĐã dùng', END]);
    expect(await potions(false, true)).toEqual([SAFE, '① CỨUĐã dùng', '② ĐỘCChạm ② + tên', END]);
    expect(await potions(false, false)).toEqual([SAFE, '① CỨUĐã dùng', '② ĐỘCĐã dùng', 'Chạm 1 tên cho giống mọi người']);
    await patchRoom(code, ({ game }) => {
      game!.config.rules.witchBothPotions = false;
      game!.config.counts.wolfCub = 1;
    });
    expect(await potions(true, true)).toEqual([SAFE, '① CỨUKhông dùng', '② ĐỘCChạm ② + tên', '1 bình/đêm', END]);
    await patchRoom(code, ({ game }) => (game!.nightData.bites = [0, 5]));
    expect(await potions(true, true)).toEqual([
      'Sói cắnP0, P5', '① CỨUChạm ①', '② ĐỘCChạm ② + tên', '1 bình/đêm', '① lần nữa: người thứ 2', END,
    ]);
  });

  it('are explained for the Witch in "Luật vai" to everybody alike', async () => {
    const code = await startGame();
    // The deck of the game has no Witch until here.
    await patchRoom(code, ({ game }) => (game!.config.counts.witch = 1));
    const texts = new Set<string>();
    for (const seat of [0, 4]) {
      await reopen(seat, code);
      texts.add(await readRoles());
    }
    expect(texts.size).toBe(1);
    expect([...texts][0]).toContain(`Bấm thế nào${WAIT_RULE}① Trăng = cứu. ② Sao = độc`);
  });

  it('warn the Witch on her card only about a used potion, and the screen stays like every other', async () => {
    const code = await witchStep(true);
    await patchRoom(code, ({ game }) => (game!.healLeft = game!.poisonLeft = false));
    await setLabels(code, false);
    const looks = [];
    for (const seat of [4, 0]) {
      await reopen(seat, code);
      tap(/^① Trăng/, /^② Sao/);
      looks.push(publicLook());
      if (seat !== 4) {
        expect(warnings()).toEqual([]);
        continue;
      }
      // Without a name too.
      const both = ['TRĂNG KHÔNG CỨU AI', 'SAO KHÔNG TÍNH'];
      expect(warnings()).toEqual(both);
      tap(/^P2/);
      expect(warnings()).toEqual(both);
      tap(/^P2/);
      tap(/^① Trăng/, /^② Sao/);
      expect(warnings()).toEqual([]);
      tap(/^① Trăng/, /^② Sao/);
    }
    expect(looks[1]).toEqual(looks[0]);
  });

  it('give the moon of the Witch as many steps as there are victims to heal, whatever the deck has', async () => {
    const code = await witchStep(true);
    await patchRoom(code, ({ game }) => (game!.config.counts.wolfCub = 1));
    await reopen(4, code);
    tap(/^① Trăng/);
    expect([lit(), warnings()]).toEqual([['① Trăng  •', 'P5'], []]);
    tap(/^① Trăng/);
    expect([lit(), warnings()]).toEqual([[], []]);
  });

  it('warn the Witch when nobody can be healed', async () => {
    const code = await witchStep(true, 4);
    await patchRoom(code, ({ game }) => (game!.config.rules.witchSelfHeal = 'off'));
    await reopen(4, code);
    expect(warnings()).toEqual([]);
    tap(/^① Trăng/);
    expect(warnings()).toEqual(['TRĂNG KHÔNG CỨU AI']);
  });
});

describe('nothing outside the card tells the role', () => {
  const ROLES_HERE: RoleId[] = ['villager', 'werewolf', 'seer', 'guard', 'witch', 'hunter', 'wolfCub', 'cupid'];
  const LATENCY = 60;

  /** What a neighbour sees besides the lit names. */
  function outside() {
    return {
      toast: toast(),
      alerts: screen.queryAllByRole('alert').map((node) => node.textContent).join(''),
      foot: [...document.querySelectorAll('.foot .sent, .foot .primary:not(.hostbar *), .foot p')].map((node) => node.textContent),
      names: [...document.querySelectorAll<HTMLButtonElement>('.nightpick button')].map((node) => node.disabled),
    };
  }

  /** Every request takes a while, as on a real network. */
  function slowly(client: MemoryClient) {
    const send = client.send.bind(client);
    return vi.spyOn(client, 'send').mockImplementation(async (request) => {
      await new Promise((resolve) => setTimeout(resolve, LATENCY));
      return send(request);
    });
  }

  /** Presses "Xác nhận" and returns the looks every 50 ms, until a second has passed. */
  async function confirming() {
    await wait(TAP_GUARD);
    fireEvent.click(button('Xác nhận'));
    const looks = [outside()];
    for (let ms = 0; ms < 1000; ms += 50) {
      await wait(50);
      looks.push(outside());
    }
    return looks;
  }

  async function allAlike(code: string, seats: number[], taps: (seat: number) => void): Promise<ReturnType<typeof outside>[]> {
    const all = [];
    for (const seat of seats) {
      const { client } = await reopen(seat, code);
      slowly(client);
      taps(seat);
      await wait(200);
      const looks = [outside(), ...(await confirming())];
      if (find('Xác nhận')) looks.push(...(await confirming()));
      all.push(looks);
    }
    for (const looks of all) expect(looks).toEqual(all[0]);
    return all[0]!;
  }

  const everyone = ROLES_HERE.map((_, seat) => seat);
  const RECORDED = /^Đã ghi nhận\. Giữ lá bài để kiểm tra\./;

  it.each([false, true])('for the own name, when wolves may bite wolves: %s', { timeout: 60_000 }, async (wolfBiteWolf) => {
    const code = await startGame(undefined, ROLES_HERE);
    await patchRoom(code, ({ game }) => (game!.config.rules.wolfBiteWolf = wolfBiteWolf));
    const own = (seat: number) => tap(new RegExp(`^P${seat}`));
    // The Seer and the Hunter never may, the wolves only with the option.
    const barred = wolfBiteWolf ? [2, 5] : [1, 2, 5, 6];
    for (const { foot, alerts } of await allAlike(code, barred, own)) expect([foot[0], alerts]).toEqual(['Xác nhận', '']);
    for (const seat of barred) expect(sentChoice(code, seat)).toBeNull();
    const looks = await allAlike(code, everyone.filter((seat) => !barred.includes(seat)), own);
    expect(looks.at(-1)!.foot[0]).toMatch(RECORDED);
    const ASK = 'Bạn đang chọn tên mình. Bấm lần nữa để xác nhận.';
    expect(looks.filter(({ toast }) => toast === ASK).length > 0).toBe(wolfBiteWolf);
    expect(new Set(looks.map(({ alerts }) => alerts))).toEqual(new Set(['']));
  });

  it('asks twice in the other night steps too, and forgets it after another tap', async () => {
    const code = await startGame();
    await patchRoom(code, ({ game }) => (game!.config.rules.wolfBiteWolf = true));
    await stepEnds();
    // A name means nothing to the Witch without the star.
    const witch = await reopen(4, code);
    tap(/^P4/);
    await press('Xác nhận');
    expect(actions(witch.client)).toEqual(['night']);
    for (const seat of [3, 0]) {
      const { client } = await reopen(seat, code);
      tap(new RegExp(`^P${seat}`));
      await press('Xác nhận');
      expect([document.querySelector('.toast')!.textContent, client.sent]).toEqual(['Bạn đang chọn tên mình. Bấm lần nữa để xác nhận.', []]);
      tap(/^P2/, new RegExp(`^P${seat}`));
      expect(document.querySelector('.toast')!.textContent).toBe('');
      await press('Xác nhận');
      expect(client.sent).toEqual([]);
      await press('Xác nhận');
      expect(actions(client)).toEqual(['night']);
    }
  });

  it('for the name that the Guard covered last night', { timeout: 60_000 }, async () => {
    const code = await startGame(undefined, ROLES_HERE);
    await patchRoom(code, ({ game }) => (game!.lastGuarded = 0));
    await allAlike(code, [1, 2, 4, 5, 6, 7], () => tap(/^P0/));
    // Only the block tells about the Guard, in words that name no role.
    const looks = await allAlike(code, [3], () => tap(/^P0/));
    expect(looks.at(-1)).toMatchObject({ toast: INVALID, alerts: '', foot: ['Xác nhận'] });
    expect(sentChoice(code, 3)).toBeNull();
  });

  it('for both symbols and one name in the step of the Witch', { timeout: 60_000 }, async () => {
    const code = await startGame(undefined, ROLES_HERE);
    await sendAs(1, code, { type: 'night', choice: { kind: 'wolf', targets: [0] } });
    await stepEnds();
    await allAlike(code, everyone.slice(1), () => tap(/^① Trăng/, /^② Sao/, /^P2/));
    expect(sentChoice(code, 4)).toEqual({ kind: 'witch', heal: 0, poison: 2 });
  });

  it('while the pack is split', { timeout: 60_000 }, async () => {
    const code = await startGame(undefined, ROLES_HERE);
    await sendAs(6, code, { type: 'wolfPick', targets: [2] });
    await allAlike(code, [1, 3, 4, 5, 7], () => tap(/^P0/));
    expect(sentChoice(code, 1)).toEqual({ kind: 'wolf', targets: [0] });
  });

  it('with no name at all', { timeout: 60_000 }, async () => {
    const code = await startGame(undefined, ROLES_HERE);
    await sendAs(6, code, { type: 'wolfPick', targets: [2] });
    await allAlike(code, [1, 3, 4, 5, 7], () => undefined);
  });

  it('when a mate moves: the button comes back without a sound or a word, and the card tells why', async () => {
    const code = await startGame(undefined, ROLES_HERE);
    await sendAs(6, code, { type: 'wolfPick', targets: [0] });
    await reopen(1, code);
    const vibrate = vi.fn();
    Object.defineProperty(navigator, 'vibrate', { value: vibrate, configurable: true });
    tap(/^P0/);
    const before = [outside(), marks()];
    await press('Xác nhận');
    await sendAs(6, code, { type: 'wolfPick', targets: [2] });
    expect([outside(), marks()]).toEqual(before);
    expect(vibrate).not.toHaveBeenCalled();
    Reflect.deleteProperty(navigator, 'vibrate');
    expect(pageText()).not.toMatch(/bầy/i);
    expect(held()).toContain('BẦY ĐỔI Ý · XÁC NHẬN LẠI');
    await press('Xác nhận');
    expect(held()).not.toContain('BẦY ĐỔI Ý');
    // The own change is no news.
    await press('Đổi lựa chọn');
    tap(/^P0/, /^P2/);
    await wait(0);
    expect(held()).not.toContain('BẦY ĐỔI Ý');
  });

  it('when a confirmed wolf taps its lit name again: nothing is taken back', async () => {
    const code = await startGame(undefined, ROLES_HERE);
    for (const seat of [6, 1]) await sendAs(seat, code, { type: 'night', choice: { kind: 'wolf', targets: [0] } });
    await reopen(1, code);
    await press('Đổi lựa chọn');
    tap(/^P0/, /^P0/);
    await wait(0);
    expect(sentChoice(code, 6)).toEqual({ kind: 'wolf', targets: [0] });
    expect(sentChoice(code, 1)).toEqual({ kind: 'wolf', targets: [0] });
    // Confirmed once more, so the next move of a mate is news again.
    await press('Xác nhận');
    await sendAs(6, code, { type: 'wolfPick', targets: [2] });
    expect(sentChoice(code, 1)).toBeNull();
    expect(held()).toContain('BẦY ĐỔI Ý · XÁC NHẬN LẠI');
  });

  it('while a confirmed choice is changed, also when a mate moves meanwhile', { timeout: 60_000 }, async () => {
    for (const mateMoves of [false, true]) {
      const code = await startGame(undefined, ROLES_HERE);
      const all = [];
      for (const seat of [3, 1, 2, 4, 5]) {
        // The mate confirms the same first, so that a later move is a real one.
        if (seat === 1) await sendAs(6, code, { type: 'night', choice: { kind: 'wolf', targets: [0] } });
        await reopen(seat, code);
        tap(/^P0/);
        await press('Xác nhận');
        await press('Đổi lựa chọn');
        const looks = [outside()];
        if (seat === 1) expect(held()).toContain(OLD_COUNTS);
        if (mateMoves) await sendAs(6, code, { type: 'wolfPick', targets: [seat === 1 ? 5 : 0] });
        looks.push(outside());
        if (seat === 1) expect(held()).toContain(mateMoves ? 'BẦY ĐỔI Ý' : OLD_COUNTS);
        tap(/^P0/, /^P7/);
        await wait(200);
        looks.push(outside());
        expect(looks[2]!.foot).toContain(CONFIRM_AGAIN);
        // Only the card tells what counts: a move of a wolf takes its confirmation back at once.
        const isWolf = seat === 1;
        expect(sentChoice(code, seat) === null).toBe(isWolf);
        const card = held();
        if (!isWolf) expect(card).toContain(OLD_COUNTS);
        else expect(card).toContain(mateMoves ? 'BẦY ĐỔI Ý' : OLD_LOST);
        expect(pageText()).not.toMatch(/cũ vẫn tính|Cũ không còn/);
        await press('Xác nhận');
        looks.push(outside());
        all.push(looks);
      }
      for (const looks of all) expect(looks).toEqual(all[0]);
    }
  });

  it('for a vote to lynch the own lover', async () => {
    const code = await startGame(undefined, DEAL, false);
    await patchRoom(code, ({ game }) => {
      game!.players[0]!.loverId = 5;
      game!.players[5]!.loverId = 0;
      game!.phase = 'discussion';
    });
    await reopen(0, code);
    await press('Bỏ phiếu ngay');
    const looks = [];
    for (const seat of [5, 3]) {
      await reopen(seat, code);
      const own = [publicLook()];
      expect(pageText()).not.toContain('Cặp đôi');
      expect(held().includes('Treo người yêu = Không vote')).toBe(seat === 5);
      tap(/^P0/);
      own.push(publicLook());
      await press('Xác nhận phiếu');
      own.push(publicLook());
      await reopen(seat, code);
      own.push(publicLook());
      looks.push(own.map((look) => JSON.stringify(look).replace(/Đã bỏ phiếu: \d/g, 'Đã bỏ phiếu: n')));
    }
    expect(looks[1]).toEqual(looks[0]);
    for (const seat of [0, 1, 2, 4]) await sendAs(seat, code, { type: 'ballot', target: null });
    expect(viewOf(code).game!.trial).toMatchObject({ id: 0, totals: [{ id: 0, votes: 1 }] });
    expect(viewOf(code).blankCount).toBe(5);
  });
});

describe('the labels of the night', () => {
  const DEAL8: RoleId[] = ['villager', 'werewolf', 'seer', 'guard', 'witch', 'hunter', 'wolfCub', 'villager'];
  const play = (change: (room: Room) => void = () => undefined, deal = DEAL8) =>
    startGame(undefined, deal).then(async (code) => {
      await patchRoom(code, change);
      return code;
    });
  /** The step of the Witch, seat 4, with these bites. */
  const witchStep = (bites: PlayerId[], more: object = {}) =>
    play(({ game }) => {
      Object.assign(game!, { roundIndex: game!.rounds.indexOf('witch'), ...more });
      game!.nightData.bites = bites;
    });
  /** What everybody else could read about this room. */
  const nodes = (code: string) => JSON.stringify([store.node(code)!.public, store.node(code)!.secrets, store.node(code)!.server]);

  it.each([
    [2, 'green', 'soi'],
    [3, 'green', 'che'],
    [5, 'green', 'bắn'],
  ] as const)('of seat %i: one %s name "%s", moved, cleared, confirmed, and back after a reload', async (seat, color, verb) => {
    const code = await play();
    await reopen(seat, code);
    expect(marks()).toEqual([]);
    tap(/^P0/);
    expect(marks()).toEqual([`P0 ${color}: bottom ${color} ${verb}`]);
    tap(/^P7/);
    expect(marks()).toEqual([`P7 ${color}: bottom ${color} ${verb}`]);
    tap(/^P7/);
    expect(marks()).toEqual([]);
    tap(/^P7/);
    await press('Xác nhận');
    const done = [`P7 ${color}: bottom ${color} đã ${verb}`];
    expect(marks()).toEqual(done);
    await reopen(seat, code);
    expect(marks()).toEqual(done);
    // The name is read out with its labels.
    expect(button(`P7, đã ${verb}`).getAttribute('aria-pressed')).toBe('true');
    if (seat === 2) return;
    await press('Đổi lựa chọn');
    expect(marks()).toEqual([`P7 ${color}: bottom ${color} ${verb}`]);
    // The next tap goes on from the stored name.
    tap(/^P7/);
    expect(marks()).toEqual([]);
  });

  it('of the Seer: nothing moves once a player is checked, also after a reload', async () => {
    const code = await play();
    await reopen(2, code);
    tap(/^P1/);
    await press('Xác nhận');
    const done = ['P1 green: bottom green đã soi'];
    for (const again of [false, true]) {
      if (again) await reopen(2, code);
      await press('Đổi lựa chọn');
      tap(/^P0/, /^P1/, 'Không chọn ai');
      expect([marks(), lit()]).toEqual([done, ['P1']]);
      expect(pageText()).not.toContain('Không đổi được');
      expect(held()).toContain('Không đổi được');
      await press('Xác nhận');
      expect(marks()).toEqual(done);
    }
  });

  it('of the Seer: an accepted check stands while the confirmation fails', async () => {
    const code = await play();
    const { client } = await reopen(2, code);
    tap(/^P1/);
    vi.spyOn(client, 'send').mockImplementation(async (request) =>
      request.op === 'act' && request.action.type === 'inspect' ? { ok: true } : { ok: false, error: 'network' },
    );
    await press('Xác nhận');
    expect(find('Xác nhận')).not.toBeNull();
    tap(/^P0/);
    expect(marks()).toEqual(['P1 green: bottom green đã soi']);
  });

  it.each([
    [0.1, 'red'],
    [0.9, 'green'],
  ])('of somebody without an action: "chọn" in a colour that stays for the step and on this phone (%f)', async (drawn, color) => {
    const code = await play();
    // This phone has drawn a colour already.
    localStorage.removeItem('ma-soi.pick');
    vi.spyOn(Math, 'random').mockReturnValue(drawn);
    const { client } = await reopen(0, code);
    tap(/^P3/, /^P5/);
    expect(marks()).toEqual([`P5 ${color}: bottom ${color} chọn`]);
    await press('Xác nhận');
    const done = [`P5 ${color}: bottom ${color} đã chọn`];
    expect(marks()).toEqual(done);
    expect(client.sent.filter(({ op }) => op === 'act')).toMatchObject([{ action: { type: 'night', choice: { kind: 'idle' } } }]);
    expect(sentChoice(code, 0)).toEqual({ kind: 'idle' });

    vi.spyOn(Math, 'random').mockReturnValue(1 - drawn);
    await reopen(0, code);
    expect(marks()).toEqual(done);
    await press('Đổi lựa chọn');
    expect(marks()).toEqual([`P5 ${color}: bottom ${color} chọn`]);
    expect(nodes(code)).not.toMatch(/chọn|color|label(?!s\\*":true)/i);
    // Another phone with the same seat knows nothing about it.
    localStorage.removeItem('ma-soi.pick');
    await reopen(0, code);
    expect(marks()).toEqual([]);
  });

  it('of somebody without an action: no name is needed', async () => {
    const code = await play();
    await reopen(0, code);
    await press('Xác nhận');
    expect([marks(), sentChoice(code, 0)]).toEqual([[], { kind: 'idle' }]);
  });

  it('of the Cupid: two hearts, a third name replaces the oldest, and a drawn pair gets its labels', async () => {
    const code = await play(({ game }) => (game!.rounds = ['cupid', 'main', 'witch']), [...DEAL8.slice(0, 7), 'cupid']);
    await reopen(7, code);
    tap(/^P1/, /^P2/);
    expect(marks()).toEqual(['P1 green: top green ♥1', 'P2 green: top green ♥2']);
    tap(/^P3/);
    expect(marks()).toEqual(['P2 green: top green ♥1', 'P3 green: top green ♥2']);
    await press('Xác nhận');
    expect(marks()).toEqual(['P2 green: top green ♥1, bottom green đã ghép', 'P3 green: top green ♥2, bottom green đã ghép']);
    await press('Đổi lựa chọn');
    tap(/^P2/);
    expect(marks()).toEqual(['P3 green: top green ♥1']);
    await press('Xác nhận');
    const choice = sentChoice(code, 7);
    const drawn = choice?.kind === 'cupid' ? choice.pair : [];
    expect(drawn).toHaveLength(2);
    for (const again of [false, true]) {
      if (again) await reopen(7, code);
      expect(lit().map((name) => name.replace(' Bạn', '')).sort()).toEqual(drawn.map((id) => `P${id}`).sort());
      drawn.forEach((id, i) => expect(marks().find((mark) => mark.startsWith(`P${id} `))).toMatch(new RegExp(`♥${i + 1},.*đã ghép$`)));
    }
  });

  it('of the wolves: mates are marked, two bites keep two names, and a mate who moves takes "đã" away', async () => {
    const code = await play(({ game }) => (game!.biteLimit = 2));
    await reopen(1, code);
    const MATE = 'P6 off: top red sói';
    expect(marks()).toEqual([MATE]);
    tap(/^P0/, /^P3/, /^P5/);
    expect(marks()).toEqual(['P3 red: bottom red cắn', 'P5 red: bottom red cắn', MATE]);
    await press('Xác nhận');
    expect(marks()).toEqual(['P3 red: bottom red đã cắn', 'P5 red: bottom red đã cắn', MATE]);
    await sendAs(6, code, { type: 'wolfPick', targets: [3] });
    await sendAs(6, code, { type: 'wolfPick', targets: [0] });
    expect(marks()).toEqual(['P3 red: bottom red cắn', 'P5 red: bottom red cắn', MATE]);
    // A dead mate has no label.
    await patchRoom(code, ({ game }) => (game!.players[6]!.alive = false));
    expect(marks()).toEqual(['P3 red: bottom red cắn', 'P5 red: bottom red cắn']);
  });

  it('of a wolf who cannot bite tonight: a pick without an effect', async () => {
    const code = await play(({ game }) => (game!.biteLimit = 0));
    await reopen(1, code);
    tap(/^P6/);
    expect(marks()[0]).toMatch(/^P6 (red|green): top red sói, bottom \1 chọn$/);
    tap(/^P0/);
    expect(marks()[0]).toMatch(/^P0 (red|green): bottom \1 chọn$/);
    await press('Xác nhận');
    expect(marks()[0]).toMatch(/đã chọn$/);
    expect(sentChoice(code, 1)).toEqual({ kind: 'wolf', targets: [] });
  });

  it('of the Witch: the moon goes through the victims, the star opens the names, and both come back', async () => {
    const code = await witchStep([0, 5]);
    await reopen(4, code);
    tap(/^P2/);
    expect(marks()).toEqual([]);
    for (const expected of [['P0 green: bottom green cứu'], ['P5 green: bottom green cứu'], [], ['P0 green: bottom green cứu']]) {
      tap(/^① Trăng/);
      expect(marks()).toEqual(expected);
    }
    tap(/^② Sao/, /^P2/, /^P3/);
    expect(marks()).toEqual(['P0 green: bottom green cứu', 'P3 red: bottom red độc']);
    tap(/^② Sao/);
    expect(marks()).toEqual(['P0 green: bottom green cứu']);
    tap(/^② Sao/);
    await press('Xác nhận');
    const done = ['P0 green: bottom green đã cứu', 'P3 red: bottom red đã độc'];
    expect(marks()).toEqual(done);
    await reopen(4, code);
    expect([marks(), sentChoice(code, 4)]).toEqual([done, { kind: 'witch', heal: 0, poison: 3 }]);
    await press('Đổi lựa chọn');
    tap(/^① Trăng/);
    expect(marks()).toEqual(['P3 red: bottom red độc', 'P5 green: bottom green cứu']);
  });

  it('keep room on the right of a name only while it has a label', async () => {
    const code = await witchStep([0, 5]);
    await reopen(4, code);
    const rooms = () =>
      [...document.querySelectorAll<HTMLElement>('.ngrid .tile')].filter((tile) => tile.style.paddingRight).map((tile) => `${plainText(tile)} ${tile.style.paddingRight}`);
    expect(rooms()).toEqual([]);
    tap(/^① Trăng/);
    expect(rooms()).toEqual(['P0 50px']);
    tap(/^① Trăng/);
    expect(rooms()).toEqual(['P5 50px']);
    tap(/^① Trăng/);
    expect(rooms()).toEqual([]);
  });

  /** Every name that a role cannot choose: the seat, the taps, the marked name, the reason on the card, and a legal name. */
  const BARRED: [name: string, () => Promise<string>, seat: number, taps: RegExp[], bad: string, why: string, legal: RegExp][] = [
    ['the Seer herself', () => play(), 2, [/^P2/], 'P2', 'KHÔNG CHỌN ĐƯỢC MÌNH', /^P0/],
    ['the Hunter himself', () => play(), 5, [/^P5/], 'P5', 'KHÔNG CHỌN ĐƯỢC MÌNH', /^P0/],
    ['the player of the Guard last night', () => play(({ game }) => (game!.lastGuarded = 0)), 3, [/^P0/], 'P0', 'ĐÊM TRƯỚC ĐÃ CHE', /^P7/],
    ['the Guard himself', () => play(({ game }) => (game!.config.rules.guardSelf = false)), 3, [/^P3/], 'P3', 'KHÔNG CHỌN ĐƯỢC MÌNH', /^P0/],
    ['a wolf', () => play(), 1, [/^P6/], 'P6', 'KHÔNG CẮN ĐƯỢC SÓI', /^P0/],
    ['a wolf beside a legal bite', () => play(({ game }) => (game!.biteLimit = 2)), 1, [/^P6/, /^P0/], 'P6', 'KHÔNG CẮN ĐƯỢC SÓI', /^P6/],
    ['the Witch who poisons herself', () => witchStep([0]), 4, [/^② Sao/, /^P4/], 'P4', 'KHÔNG ĐỘC ĐƯỢC MÌNH', /^P2/],
    ['heal and poison for one player', () => witchStep([0]), 4, [/^① Trăng/, /^② Sao/, /^P0/], 'P0', 'CỨU VÀ ĐỘC CÙNG 1 NGƯỜI', /^P2/],
  ];
  it.each(BARRED)('block the confirmation of %s, with and without labels', { timeout: 30_000 }, async (name, start, seat, taps, bad, why, legal) => {
    const code = await start();
    const isBoth = name.startsWith('heal');
    for (const on of [true, false]) {
      await setLabels(code, on);
      const { client } = await reopen(seat, code);
      tap(...taps);
      await wait(0);
      const mark = marks().find((line) => line.startsWith(`${bad} `))!;
      if (!on) expect(mark).toBe(`${bad} plain`);
      else if (isBoth) expect(mark).toBe(`${bad} red: bottom green cứu, top red độc`);
      else expect(mark).toMatch(new RegExp(`^${bad} red: .*bottom red không hợp lệ$`));
      for (const again of [false, true]) {
        await press('Xác nhận');
        expect([again, toast(), actions(client).filter((type) => type !== 'wolfPick')]).toEqual([again, INVALID, []]);
        expect(button('Xác nhận').disabled).toBe(false);
      }
      expect(sentChoice(code, seat)).toBeNull();
      expect(heldParts('.kf-banner').join()).toContain(why);
      expect(pageText()).not.toContain(why);
      // Any tap takes the message away.
      tap('Không chọn ai');
      expect(toast()).toBe('');
      tap('Không chọn ai');
      // Nobody, or a legal name.
      await press('Xác nhận');
      expect(pageText()).toContain('Đã ghi nhận.');
      await press('Đổi lựa chọn');
      tap(...taps, legal);
      await press('Xác nhận');
      expect(pageText()).toContain('Đã ghi nhận.');
      expect(lit()).not.toContain(bad);
      // For the second round.
      await patchRoom(code, (room) => {
        Object.assign(room, { drafts: {}, wolfPicks: {}, lastPicks: {} });
        room.game!.nightData.inspected = null;
      });
    }
  });

  it('of an illegal name when the time is up: what was confirmed before stands, else nobody', { timeout: 30_000 }, async () => {
    for (const before of [false, true]) {
      const code = await play(({ game }) => (game!.lastGuarded = 0));
      await reopen(3, code);
      if (before) {
        tap(/^P7/);
        await press('Xác nhận');
        await press('Đổi lựa chọn');
      }
      tap(/^P0/);
      await press('Xác nhận');
      expect([toast(), sentChoice(code, 3)]).toEqual([INVALID, before ? { kind: 'guard', target: 7 } : null]);
      await stepEnds();
      expect(pageText()).toContain('Bước Phù thủy');
      const guarded = (JSON.parse(store.node(code)!.server) as Room).game!.nightData.guard;
      expect(guarded).toBe(before ? 7 : null);
    }
  });

  it('can be turned off in the lobby: one quiet border for every role, and the same way to pick', async () => {
    const code = await startGame(async () => {
      await press('Luật & giờ');
      const option = screen.getByLabelText<HTMLInputElement>('Hiện nhãn hành động ngoài lá bài');
      expect(option.checked).toBe(true);
      fireEvent.click(option);
    }, DEAL8);
    expect(viewOf(code).settings.showNightLabels).toBe(false);
    for (const [seat, expected] of [[1, ['P3 plain']], [3, ['P3 plain']], [0, ['P3 plain']]] as const) {
      await reopen(seat, code);
      expect(marks()).toEqual([]);
      tap(/^P5/, /^P3/);
      expect(marks()).toEqual(expected);
      await press('Xác nhận');
      expect(marks()).toEqual(expected);
      expect(document.querySelector('.ngrid .tag')).toBeNull();
    }
  });

  it('are told to the guests in the lobby only when they are off', async () => {
    const code = await createRoom(3);
    const OFF = 'Ban đêm không hiện nhãn hành động ngoài lá bài.';
    await reopen(1, code);
    expect(pageText()).not.toContain(OFF);
    await setLabels(code, false);
    expect(pageText()).toContain(OFF);
  });

  it('remembers a pick without an effect for one seat and step only, and never for a practice game', () => {
    const place = { code: 'ABCD', pid: 'p1', step: 3 };
    const pick = { color: 'red', picks: [2] } as const;
    expect(savedIdlePick(place)).toBeNull();
    saveIdlePick(place, { ...pick, picks: [2] });
    expect(savedIdlePick(place)).toEqual(pick);
    for (const other of [{ code: 'ABCE' }, { pid: 'p2' }, { step: 4 }]) expect(savedIdlePick({ ...place, ...other })).toBeNull();
    for (const broken of ['{', 'null', JSON.stringify({ ...place, color: 'blue', picks: [] }), JSON.stringify({ ...place, color: 'red', picks: ['x'] })]) {
      localStorage.setItem('ma-soi.pick', broken);
      expect(savedIdlePick(place)).toBeNull();
    }
    localStorage.clear();
    saveIdlePick({ ...place, code: '' }, { ...pick, picks: [2] });
    expect(localStorage).toHaveLength(0);
  });
});

describe('the wolves and their options on the card', () => {
  const PACK: RoleId[] = ['villager', 'werewolf', 'seer', 'wolfCub', 'witch', 'villager', 'villager'];
  const play = async (rules: object, more: object = {}) => {
    const code = await startGame(undefined, PACK);
    await patchRoom(code, ({ game }) => {
      Object.assign(game!.config.rules, rules);
      Object.assign(game!, more);
    });
    return code;
  };

  it('marks a bite of itself in red and says that the whole pack must confirm a wolf', { timeout: 30_000 }, async () => {
    const code = await play({ wolfBiteWolf: true });
    await reopen(1, code);
    expect(held()).not.toContain('CHÍNH MÌNH');
    tap(/^P1/);
    expect(heldParts('.kf-banner.red, .kf-banner.blue')).toEqual(['BẠN ĐANG CẮN CHÍNH MÌNH']);
    expect(target()).toEqual(['BẦY CẮN AI?', 'P1 (1 phiếu · Sói)', 'Chờ đồng bọn chọn']);
    expect(held()).toContain('Cắn Sói: cần cả bầy');
    expect(pageText()).not.toContain('CHÍNH MÌNH');
    tap(/^P1/, /^P3/);
    expect(heldParts('.kf-banner.red, .kf-banner.blue')).toEqual([]);
    expect(target()[1]).toBe('P3 (1 phiếu · Sói)');
    tap(/^P3/, /^P0/);
    expect(held()).not.toContain('Cắn Sói:');
    // Otherwise two requests meet and back off, which needs the fake clock.
    await wait(200);
    await sendAs(3, code, { type: 'night', choice: { kind: 'wolf', targets: [3] } });
    tap(/^P0/, /^P3/);
    await press('Xác nhận');
    expect(sentChoice(code, 1)).toEqual({ kind: 'wolf', targets: [3] });
    // P1 moved to another name, which took the confirmation of the mate back.
    expect(sentChoice(code, 3)).toBeNull();
    await sendAs(3, code, { type: 'night', choice: { kind: 'wolf', targets: [3] } });
    await stepEnds();
    await stepEnds();
    expect(viewOf(code).game!.players[3]!.alive).toBe(false);
  });

  it('hides "nobody" from everybody in the step of the wolves when they must bite, and warns on the card', { timeout: 30_000 }, async () => {
    const code = await play({ wolfMustBite: true });
    const WARNING = 'Phải cắn 1';
    const texts = await sameScreens(code, [0, 1, 2, 3, 4, 5, 6]);
    for (const seat of [0, 2, 4, 5, 6]) expect(texts[seat]).not.toContain(WARNING);
    expect(texts[1]).toContain(WARNING);
    await reopen(1, code);
    expect(find('Không chọn ai')).toBeNull();
    await press('Xác nhận');
    expect(pageText()).toContain('Đã ghi nhận.');
    expect(pageText()).not.toContain(WARNING);
    expect(held()).toContain(WARNING);
    expect(held()).not.toContain('Đã khớp');
    await stepEnds();
    expect(find('Không chọn ai')).not.toBeNull();
    await stepEnds();
    expect(viewOf(code).game!.announcement!.deaths).toHaveLength(1);
  });

  it.each([
    [0, 'SÓI CON CHẾT', true],
    [1, 'SÓI CON CHẾT · CHỈ CẮN 1', true],
    [2, 'SÓI CON CHẾT · CẮN 2', false],
  ])('tells the wolves only that the Wolf Cub died, with %i bites left', { timeout: 30_000 }, async (biteLimit, news, isSick) => {
    // Seat 6 is another wolf, seat 3 the dead Cub.
    const code = await play({}, { biteLimit, cubLost: biteLimit === 1, cubDied: true });
    await patchRoom(code, ({ game }) => {
      game!.players[6]!.role = 'werewolf';
      game!.players[3]!.alive = false;
    });
    const texts = await sameScreens(code, [0, 1, 2, 4, 5, 6]);
    expect(Object.keys(texts).filter((seat) => /Sói con|Người bệnh/i.test(texts[Number(seat)]!))).toEqual(['1', '6']);
    // A wolf with a mate, then a lone one: first on the card, and nothing next to it.
    for (const alone of [false, true]) {
      if (alone) await patchRoom(code, ({ game }) => (game!.players[6]!.alive = false));
      await reopen(1, code);
      expect(pageText()).not.toMatch(/Sói con|Người bệnh/i);
      expect(hold((card) => card.querySelector('.kf-id')!.nextElementSibling!.textContent)).toBe(news);
      expect(held().includes('cắn Người bệnh')).toBe(isSick);
      tap(/^P0/);
      await wait(200);
      expect(heldParts('.kf-banner')).toEqual([news]);
      expect(pageText()).not.toMatch(/Sói con|Người bệnh/i);
      tap(/^P0/);
      await wait(200);
    }
    // The dead Cub learns nothing on its screen.
    await reopen(3, code);
    expect(pageText()).not.toMatch(/Sói con|Người bệnh/i);
  });

  it('tells it in the night after the death, and not in the next one', { timeout: 60_000 }, async () => {
    const code = await startGame(undefined, [...PACK, 'villager'], false);
    await stepEnds();
    await stepEnds();
    await toNight2(code, 3);
    await reopen(1, code);
    expect(heldParts('.kf-banner')).toEqual(['SÓI CON CHẾT · CẮN 2']);
    const night = () => viewOf(code).game!.night;
    for (let i = 0; night() === 2; i++) {
      expect(i).toBeLessThan(30);
      const { deadline, step } = viewOf(code);
      if (deadline === null) await act(async () => void (await post(uid(0), { op: 'next', code, step })));
      else await wait(deadline - Date.now() + GRACE_MS + 2600);
    }
    await reopen(1, code);
    expect(held()).toContain('Ma sói');
    expect(heldParts('.kf-banner')).toEqual([]);
    expect(held()).not.toMatch(/Sói con/i);
  });
});

describe('a wolf in love on the card', () => {
  const PACK: RoleId[] = ['villager', 'werewolf', 'werewolf', 'werewolf', 'seer', 'villager'];
  const OWN = 'BẠN ĐANG CẮN NGƯỜI YÊU';
  const AIMED = 'BẦY ĐANG NHẮM NGƯỜI YÊU';
  /** The wolf P1 loves P0. */
  const play = async () => {
    const code = await startGame(undefined, PACK);
    await patchRoom(code, ({ game }) => {
      game!.players[0]!.loverId = 1;
      game!.players[1]!.loverId = 0;
    });
    return code;
  };
  const lines = () => heldParts('.kf-banner.red, .kf-banner.blue');

  it('warns of its own bite first, else of the bite of a mate', { timeout: 30_000 }, async () => {
    const code = await play();
    await reopen(1, code);
    expect(lines()).toEqual([]);
    await sendAs(2, code, { type: 'wolfPick', targets: [0] });
    expect(lines()).toEqual([AIMED]);
    expect(pageText()).not.toMatch(/người yêu/i);
    tap(/^P0/);
    expect(lines()).toEqual([OWN]);
    expect(pageText()).not.toMatch(/người yêu/i);
    // The warning stays when the whole pack agrees.
    await wait(200);
    await sendAs(3, code, { type: 'wolfPick', targets: [0] });
    expect(lines()).toEqual([OWN]);
    tap(/^P0/, /^P5/);
    expect(lines()).toEqual([AIMED]);
    await wait(200);
    for (const mate of [2, 3]) await sendAs(mate, code, { type: 'wolfPick', targets: [5] });
    expect(lines()).toEqual([]);
  });

  it('tells nobody else, and leaves the screens alike', { timeout: 30_000 }, async () => {
    const code = await play();
    await sameScreens(code, [0, 1, 2, 3, 4, 5]);
    await sendAs(2, code, { type: 'wolfPick', targets: [0] });
    // The own pick of P2 is lit again on its phone.
    const texts = await sameScreens(code, [0, 1, 3, 4, 5]);
    expect(Object.entries(texts).filter(([, card]) => card.includes(AIMED)).map(([seat]) => seat)).toEqual(['1']);
    for (const seat of [0, 2, 3, 4, 5]) {
      await reopen(seat, code);
      tap(/^P0/);
      // P0 has a lover as well, but no news about the pack.
      if (seat === 0) expect(held()).not.toMatch(/cắn|nhắm/i);
      else expect(held()).not.toMatch(/người yêu/i);
      await wait(200);
    }
  });

  it('names the wolves and their bites shortly, but in full when two would look the same', async () => {
    const code = await play();
    const names = ['Nguyễn Thị Hương', 'Minh', 'Nguyễn Hoàng Anh', 'Trần Khôi', 'Lan Anh', 'Đức'];
    await patchRoom(code, ({ game }) => game!.players.forEach((player, i) => (player.name = names[i]!)));
    await sendAs(2, code, { type: 'wolfPick', targets: [0] });
    await sendAs(3, code, { type: 'wolfPick', targets: [4] });
    await reopen(1, code);
    expect(pack()).toEqual(['Bạn: chưa chọn', 'Nguyễn Hoàng Anh: cắn → Hương', 'Khôi: cắn → Lan Anh']);
  });

  it('says nothing once the lover is dead', async () => {
    const code = await play();
    await sendAs(2, code, { type: 'wolfPick', targets: [0] });
    await patchRoom(code, ({ game }) => (game!.players[0]!.alive = false));
    await reopen(1, code);
    expect(lines()).toEqual([]);
  });
});

describe('what the Seer learned last night', () => {
  const LINE = 'Đêm qua soiP1SÓI';
  const GOAL = 'Mục tiêu';
  const next = async (code: string) => {
    await act(async () => {
      expect(await post(uid(0), { op: 'next', code, step: viewOf(code).step })).toEqual({ ok: true });
    });
  };

  it('is on the held card all day, until the next night', { timeout: 30_000 }, async () => {
    const code = await startGame(undefined, DEAL, false);
    await reopen(2, code);
    tap(/^P1/);
    await press('Xác nhận');
    await stepEnds();
    await stepEnds();
    for (const phase of ['dawn', 'discussion', 'vote']) {
      expect(viewOf(code).game!.phase).toBe(phase);
      expect(pageText()).not.toContain('soi');
      expect(held()).toContain(LINE);
      // Takes the place of the goal.
      expect(held()).not.toContain(GOAL);
      if (phase !== 'vote') await next(code);
    }
    await toNight2(code);
    expect(held()).toMatch(/Tiên tri.*Soi ai\?Chạm 1 tên/);
    expect(held()).not.toContain('P1');
    await stepEnds();
    expect(held()).toContain('Ngủ yên');
    await stepEnds();
    expect(viewOf(code).game!.phase).toBe('dawn');
    expect(held()).toContain(GOAL);
  });

  it('is gone on the second day of a Seer who died on the first', { timeout: 30_000 }, async () => {
    const code = await startGame(undefined, DEAL, false);
    await reopen(2, code);
    tap(/^P1/);
    await press('Xác nhận');
    await stepEnds();
    await stepEnds();
    expect(held()).toContain(LINE);
    await toNight2(code, 2);
    expect(heading()).toBe('Đêm xuống, mọi người đi ngủ');
    await stepEnds();
    await stepEnds();
    expect(viewOf(code).game!).toMatchObject({ phase: 'dawn', night: 2 });
    expect(held()).toContain(GOAL);
    expect(held()).not.toContain('Đêm qua soi');
  });

  it('does not change the card that is not held, and is lost after a reload', async () => {
    const code = await startGame(undefined, DEAL, false);
    await reopen(2, code);
    tap(/^P1/);
    await press('Xác nhận');
    await stepEnds();
    await stepEnds();
    await next(code);
    const seer = publicLook();
    expect(held()).toContain(LINE);
    for (const seat of [1, 3, 4, 2]) {
      await reopen(seat, code);
      expect(publicLook()).toEqual(seer);
      expect(held()).not.toContain('Đêm qua soi');
      expect(held()).toContain(ROLES[DEAL[seat]!].name);
    }
  });

  it('is kept when the confirmation ends the last step of the night at once', async () => {
    const code = await startGame(async () => {
      await press('Luật & giờ');
      fireEvent.click(screen.getByLabelText('Đêm đợi mọi người chọn xong'));
    });
    await patchRoom(code, ({ game }) => (game!.rounds = ['main']));
    const { client } = await reopen(2, code);
    // A request takes some time on a real network, so the answer arrives before the next step.
    const send = client.send.bind(client);
    vi.spyOn(client, 'send').mockImplementation(async (request) => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      return send(request);
    });
    await confirmNight(code, [2]);
    await wait(NIGHT_MIN_MAX_MS);
    tap(/^P1/);
    await wait(TAP_GUARD);
    fireEvent.click(button('Xác nhận'));
    for (let i = 0; i < 3; i++) await wait(60);
    expect(heading()).toBe('Trời sáng');
    expect(held()).toContain(LINE);
  });
});

describe('night turn logic', () => {
  /** Seat 4, with the victims 0 and 5. */
  const witchTask = (more: Partial<Extract<NightTask, { kind: 'witch' }>> = {}): Extract<NightTask, { kind: 'witch' }> => ({
    kind: 'witch',
    targets: [0, 1, 2, 3, 5],
    healLeft: true,
    poisonLeft: true,
    victimHidden: false,
    bothAllowed: true,
    victims: [0, 5],
    healable: [0, 5],
    ...more,
  });
  const wolf = { kind: 'wolf', targets: [0, 2, 3], pack: [1], current: [], isNew: false } as const;
  const task = (limit: 0 | 1 | 2) => ({ ...wolf, targets: [...wolf.targets], pack: [1], current: [], limit, cubLost: false, cubDied: limit === 2 });

  it('keeps the newest names and toggles the symbols', () => {
    const two = tapName(tapName(tapName(NO_TAPS, 1, 2), 2, 2), 3, 2);
    expect(two.picks).toEqual([2, 3]);
    expect(tapName(two, 2, 2).picks).toEqual([3]);
    expect(tapName(two, 4, 1).picks).toEqual([4]);
    const moons = (steps: number) =>
      [1, 2, 3].map((n) => Array.from({ length: n }).reduce<typeof NO_TAPS>((taps) => tapMoon(taps, true, steps), NO_TAPS).moon);
    expect([moons(2), moons(1)]).toEqual([
      [1, 2, 0],
      [1, 0, 1],
    ]);
    expect(tapMoon(tapStar(NO_TAPS, true), true, 1)).toMatchObject({ moon: 1, star: true });
    expect(tapMoon(tapStar(NO_TAPS, false), false, 1)).toMatchObject({ moon: 1, star: false });
    expect(tapStar(tapMoon(two, false, 1), false)).toEqual({ ...two, moon: 0, star: true });
    // Two bites tonight or one: the second step heals the second victim, or nobody.
    const witch = { kind: 'witch', targets: [0, 1], healLeft: true, poisonLeft: true, victimHidden: false, bothAllowed: true } as const;
    const healed = (healable: number[]) =>
      readTurn({ ...witch, targets: [0, 1], victims: healable, healable }, { ...NO_TAPS, moon: 2 }).choice;
    expect(healed([0, 1])).toMatchObject({ heal: 1 });
    expect(healed([0])).toMatchObject({ heal: null });
    expect(tapCard(tapCard(NO_TAPS, 0), 1).card).toBe(1);
    expect(tapCard(tapCard(NO_TAPS, 1), 1).card).toBeNull();
  });

  it('drops invalid names before the newest one counts', () => {
    const taps = { ...NO_TAPS, picks: [2, 1] };
    expect(readTurn(task(1), taps)).toEqual({ choice: { kind: 'wolf', targets: [2] }, inspect: null, ignored: [1], problem: 'wolf' });
    expect(readTurn(task(0), taps).choice).toEqual({ kind: 'wolf', targets: [] });
    expect(readTurn(task(2), { ...NO_TAPS, picks: [3, 0] }).choice).toEqual({ kind: 'wolf', targets: [3, 0] });
    const stored: NightChoice = { kind: 'wolf', targets: [3] };
    expect(readTurn(task(1), null, stored).choice).toEqual(stored);
    expect(readTurn(task(1), NO_TAPS, stored).choice).toBeNull();
    expect(readTurn(task(1), tapNone(taps)).choice).toEqual({ kind: 'wolf', targets: [] });
  });

  it('knows nobody as a choice of its own', () => {
    const nobody = tapNone({ ...NO_TAPS, picks: [1, 2] });
    expect(nobody).toMatchObject({ picks: [], none: true });
    expect(tapNone(nobody).none).toBe(false);
    expect(tapName(nobody, 3, 2)).toMatchObject({ picks: [3], none: false });
  });

  it('finds every lit name that is not allowed, and tells the card why', () => {
    const read = (of: NightTask, ...picks: number[]) => {
      const { choice, inspect, problem } = readTurn(of, { ...NO_TAPS, picks });
      return [problem, choice && 'target' in choice ? choice.target : inspect];
    };
    const guard: NightTask = { kind: 'guard', targets: [2, 3], lastGuarded: 4 };
    expect([read(guard), read(guard, 2)]).toEqual([[null, null], [null, 2]]);
    expect([read(guard, 4), read(guard, 1)]).toEqual([['repeat', null], ['self', null]]);
    expect(read({ kind: 'hunter', targets: [2] }, 1)).toEqual(['self', null]);
    const seer = { kind: 'seer', targets: [2], isNew: false } as const;
    expect(read({ ...seer, targets: [2], inspected: null }, 1)).toEqual(['self', null]);
    expect(read({ ...seer, targets: [2], inspected: { id: 2, isWolf: true } }, 1)).toEqual([null, null]);
    // Of two bites also the older one.
    expect([read(task(2), 1, 2)[0], read(task(2), 2, 1)[0], read(task(0), 1)[0], read({ kind: 'idle' }, 1)[0]]).toEqual(['wolf', 'wolf', null, null]);
    const poison = (star: boolean, poisonLeft = true) => readTurn(witchTask({ poisonLeft }), { ...NO_TAPS, star, picks: [4] }).problem;
    expect([poison(true), poison(false), poison(true, false)]).toEqual(['poisonSelf', null, null]);
  });

  it('knows who acts, how many names may be lit, and the steps of the moon', () => {
    const noPotion = witchTask({ healLeft: false, poisonLeft: false, healable: [] });
    const tasks: NightTask[] = [{ kind: 'idle' }, task(0), task(1), task(2), { kind: 'cupid', targets: [1, 2] }, witchTask(), noPotion];
    expect(tasks.map((of) => [pickMode(of), maxPicks(of)])).toEqual([
      ['idle', 1], ['idle', 1], ['act', 1], ['act', 2], ['act', 2], ['act', 1], ['idle', 1],
    ]);
    expect([witchTask(), witchTask({ healable: [5] }), noPotion].map((of) => moonSteps(of, true))).toEqual([2, 1, 1]);
    expect([moonSteps({ kind: 'idle' }, true), moonSteps({ kind: 'idle' }, false)]).toEqual([2, 1]);
  });

  it('builds the taps of a stored choice, so that the next tap goes on from there', () => {
    expect(tapsOf(witchTask(), { kind: 'witch', heal: 5, poison: 2 }, [])).toEqual({ ...NO_TAPS, moon: 2, star: true, picks: [2] });
    expect(tapsOf(witchTask(), { kind: 'witch', heal: null, poison: null }, [])).toEqual(NO_TAPS);
    expect(tapsOf(task(2), { kind: 'wolf', targets: [2, 0] }, [])).toEqual({ ...NO_TAPS, picks: [2, 0] });
    expect(tapsOf(task(1), { kind: 'wolf', targets: [] }, [])).toEqual({ ...NO_TAPS, none: true });
    expect(tapsOf(task(0), { kind: 'wolf', targets: [] }, [3])).toEqual({ ...NO_TAPS, picks: [3] });
    expect(tapsOf({ kind: 'seer', targets: [1, 2], inspected: { id: 2, isWolf: false }, isNew: false }, { kind: 'seer' }, [1])).toEqual({ ...NO_TAPS, picks: [2] });
  });

  it('puts heal and poison of one player in two corners, and marks no name while the star has no poison', () => {
    const marksOf = (of: NightTask, taps: Partial<typeof NO_TAPS>, id: number, confirmed = false) =>
      nightMarks({ task: of, taps: { ...NO_TAPS, ...taps }, confirmed, seen: null, idleColor: 'red', labels: true }, id);
    expect(marksOf(witchTask(), { moon: 1, star: true, picks: [0] }, 0)).toEqual({
      border: 'red',
      tags: [
        { corner: 'bottom', color: 'green', text: 'cứu' },
        { corner: 'top', color: 'red', text: 'độc' },
      ],
    });
    expect(marksOf(witchTask({ poisonLeft: false }), { star: true, picks: [2] }, 2)).toEqual({ border: null, tags: [] });
  });

  it('draws only what the rules allow', () => {
    const random = seededRng(1);
    for (let i = 0; i < 50; i++) {
      const drawn = drawChoice({ kind: 'cupid', targets: [1, 4, 5] }, random);
      if (drawn.kind !== 'cupid') throw new Error('Not a pair');
      expect(new Set(drawn.pair).size).toBe(2);
      for (const id of drawn.pair) expect([1, 4, 5]).toContain(id);
    }
  });

  it('reads the votes of the pack', () => {
    const vote = (by: number, ...targets: number[]) => ({ by, targets, confirmed: by === 2 });
    expect(readPack([], [2], 1, null, 1)).toEqual({ rows: [], tied: [], waiting: [2], agreed: false, sure: 0 });
    expect(readPack([vote(1, 5, 6), vote(2, 6, 5)], [2, 3], 1, [5, 6], 2)).toMatchObject({ tied: [], waiting: [3], agreed: false });
    expect(readPack([vote(1, 5, 6), vote(2, 6, 5)], [2], 1, [5, 6], 2)).toMatchObject({ waiting: [], agreed: true, sure: 1 });
    expect(readPack([vote(1, 5), vote(2)], [2], 1, [5], 1).agreed).toBe(false);
    expect(readPack([vote(2, 5)], [2], 1, null, 1).agreed).toBe(false);
    // The own pick may be newer than the answer of the server.
    expect(readPack([vote(1, 6), vote(2, 5)], [2], 1, [5], 1)).toMatchObject({ rows: [{ target: 5 }], agreed: true });
  });

  it('shortens names only while they stay clear', () => {
    expect(shortNames(['Nguyễn Hoàng Anh', 'Trần Bình', 'Lê bình', 'Máy 1', 'Vũ A', 'Khoa'])).toEqual([
      'Anh', 'Trần Bình', 'Lê bình', 'Máy 1', 'Vũ A', 'Khoa',
    ]);
  });
});

describe('a night that waits for everybody', () => {
  const switchOn = async () => {
    await press('Luật & giờ');
    fireEvent.click(screen.getByLabelText('Đêm đợi mọi người chọn xong'));
  };
  const start = () => startGame(switchOn);
  const NO_CLOCK = 'Đợi mọi người chọn xong, không đếm ngược.';
  const WITCH = 'Bước Phù thủyĐêm 1';
  const ticks = (client: MemoryClient) => client.sent.filter((request) => request.op === 'tick').length;

  it('is an option of the lobby that explains itself to everybody', async () => {
    const code = await createRoom(3);
    await press('Luật & giờ');
    expect(screen.getByLabelText<HTMLInputElement>('Đêm đợi mọi người chọn xong').checked).toBe(true);
    expect(pageText()).toContain('Đêm không đếm ngược. Đủ người chọn xong');
    fireEvent.click(screen.getByLabelText('Đêm đợi mọi người chọn xong'));
    expect(pageText()).toContain('Đêm không tự chuyển bước.');
    fireEvent.click(screen.getByLabelText('Đêm đợi mọi người chọn xong'));
    await wait(400);
    await reopen(1, code);
    expect(pageText()).toContain('Đêm không đếm ngược, đợi mọi người chọn xong.');
  });

  it('goes on by itself once everybody has confirmed, but not before the minimum', async () => {
    const code = await start();
    const begin = viewOf(code).stepStartedAt;
    expect(pageText()).toContain(NO_CLOCK);
    expect(screen.queryByRole('timer')).toBeNull();
    await confirmNight(code, [0]);
    await press('Xác nhận');
    expect(pageText()).toContain('Đã ghi nhận. Giữ lá bài để kiểm tra. Chờ mọi người chọn xong.');
    await wait(begin + NIGHT_MIN_MS - 100 - Date.now());
    expect(viewOf(code).step).toBe(1);
    await wait(NIGHT_MIN_SPREAD_MS + 500);
    expect(pageText()).toContain(WITCH);
  });

  it('goes on when the phone of the host is away', async () => {
    const code = await start();
    await reopen(1, code);
    await confirmNight(code);
    await wait(NIGHT_MIN_MAX_MS + 3000);
    expect(pageText()).toContain(WITCH);
  });

  it('waits for ever while somebody is missing, and the phones ask less and less often', async () => {
    const code = await start();
    const { client } = await reopen(1, code);
    await confirmNight(code, [2]);
    await wait(10 * 60_000);
    expect(viewOf(code).step).toBe(1);
    expect(ticks(client)).toBeGreaterThan(10);
    expect(ticks(client)).toBeLessThan(30);

    const host = (await reopen(0, code)).client;
    await wait(60_000);
    expect(ticks(host)).toBe(0);
    await sendAs(2, code, { type: 'night', choice: { kind: 'seer' } });
    expect(pageText()).toContain(WITCH);
  });

  it('lets the host skip after a public countdown that tells nothing about the others', async () => {
    const code = await start();
    const bar = () => document.querySelector('.hostbar')!.textContent;
    const quiet = bar();
    expect(quiet).toMatch(/Bỏ qua \(1\d\)$/);
    expect(button(/^Bỏ qua/).disabled).toBe(true);
    await confirmNight(code);
    await wait(0);
    expect(bar()).toBe(quiet);
    await patchRoom(code, (room) => (room.drafts = {}));
    await wait(NIGHT_MIN_MAX_MS + 300);
    await press('Bỏ qua');
    expect(screen.getByRole('dialog').textContent).toContain('Ai chưa gửi lựa chọn coi như không làm gì.');
    await press('Chờ thêm');
    expect(viewOf(code).step).toBe(1);
    await press('Bỏ qua');
    fireEvent.click(screen.getAllByRole('button', { name: 'Bỏ qua' }).at(-1)!);
    await wait(0);
    expect(pageText()).toContain(WITCH);
  });

  it('lets others skip 60 s after the host went offline, the dead included', async () => {
    const STAND_IN = 'Bỏ qua thay chủ phòng';
    const code = await start();
    await patchRoom(code, ({ game }) => (game!.players[5]!.alive = false));
    await reopen(5, code);
    expect(heading()).toBe('Đêm xuống, mọi người đi ngủ');
    await wait(HOST_AWAY_MS - 1000);
    expect(find(STAND_IN)).toBeNull();
    expect(document.querySelector('.foot')).toBeNull();
    await wait(1500);
    expect(find(STAND_IN)).not.toBeNull();
    await reopen(1, code);
    await press(STAND_IN);
    await press('Bỏ qua');
    expect(pageText()).toContain(WITCH);
    act(() => store.setPresence(code, 'p1', true));
    await wait(2 * HOST_AWAY_MS);
    expect(find(STAND_IN)).toBeNull();
  });

  it('can be paused, which also stops the minimum', async () => {
    const code = await start();
    await confirmNight(code);
    await press(PAUSE);
    expect(pageText()).toContain('Đang tạm dừng');
    expect(button('Xác nhận').matches(':disabled')).toBe(true);
    await wait(5 * 60_000);
    expect(viewOf(code).step).toBe(1);
    await press(RESUME);
    expect(pageText()).toContain(NO_CLOCK);
    expect(pageText()).not.toContain('Đang tạm dừng');
    await wait(NIGHT_MIN_MAX_MS + 500);
    expect(pageText()).toContain(WITCH);
  });
});

describe('the own order of names', () => {
  const EIGHT: RoleId[] = ['villager', 'werewolf', 'seer', 'guard', 'witch', 'villager', 'wolfCub', 'villager'];
  const SEAT_ORDER = EIGHT.map((_, seat) => `P${seat}`);
  const without = (names: string[], ...out: string[]) => names.filter((name) => !out.includes(name));

  /** The viewer comes first with the tag, the others follow in the order of this viewer. */
  function expectOwnOrder(selector: string, names: string[], own: string) {
    expect(namesIn(selector)).toEqual(names);
    expect(names[0]).toBe(own);
    expect(taggedIn(selector)).toEqual([own]);
  }

  it('starts with the viewer, differs between two viewers and stays for the game, the dead included', { timeout: 30_000 }, async () => {
    const code = await startGame(undefined, EIGHT);
    const orders = SEAT_ORDER.map((_, seat) => orderOf(code, seat));
    for (const order of orders) expect([...order].sort()).toEqual(SEAT_ORDER);
    expect(without(orders[0]!, 'P0', 'P4')).not.toEqual(without(orders[4]!, 'P0', 'P4'));
    expect(without(orders[0]!, 'P0')).not.toEqual(without(SEAT_ORDER, 'P0'));

    const expectNight = async () => {
      for (const seat of [0, 4]) {
        await reopen(seat, code);
        expectOwnOrder(NAME_CELLS, orders[seat]!, `P${seat}`);
        expect(document.querySelector('main .ngrid')!.lastElementChild!.textContent).toBe('Không chọn ai');
      }
    };
    await expectNight();
    await openMenu('Người chơi');
    expectOwnOrder('.plist li', orders[4]!, 'P4');
    expect(screen.getByRole('dialog').querySelector('li')!.textContent).toBe('P4 BạnSống');
    await press('Đóng');

    await stepEnds();
    expect(pageText()).toContain('Bước Phù thủy');
    await expectNight();
    await stepEnds();
    await toNight2(code, 5);
    await expectNight();
    expect([...document.querySelectorAll<HTMLButtonElement>(NAME_CELLS)].filter((cell) => cell.disabled).map((cell) => cell.textContent)).toEqual(['P5Đã loại']);
  });

  it('is the same by day: the living, the ballot, the verdict and the cards at the end', { timeout: 30_000 }, async () => {
    const code = await startGame(undefined, EIGHT, false);
    await patchRoom(code, ({ game }) => {
      game!.players[5]!.alive = false;
      game!.phase = 'discussion';
    });
    const order = orderOf(code, 3);
    const living = without(order, 'P5');
    await reopen(3, code);
    expectOwnOrder('.roster li', living, 'P3');
    await act(async () => void (await post(uid(0), { op: 'next', code, step: viewOf(code).step })));
    expectOwnOrder(NAME_CELLS, living, 'P3');
    for (const seat of [0, 1, 2, 3, 4, 6, 7]) await sendAs(seat, code, { type: 'ballot', target: 2 });
    await stepEnds();
    for (const seat of [0, 1, 2, 3, 4, 6, 7]) await sendAs(seat, code, { type: 'judge', vote: 'live' });
    expectOwnOrder('.group.live .person', living, 'P3');
    await patchRoom(code, ({ game }) => Object.assign(game!, { phase: 'end', winner: 'village' }));
    expectOwnOrder('.face b', order, 'P3');
    // The cards turn over from the first to the last one on the screen.
    const delays = [...document.querySelectorAll<HTMLElement>('.flip')].map((card) => parseFloat(card.style.getPropertyValue('--delay')));
    expect(delays).toEqual([...delays].sort((a, b) => a - b));
  });

  it('holds for the heirs, without a tag when the viewer is not one of them', async () => {
    const code = await startGame(undefined, EIGHT);
    await patchRoom(code, ({ game }) => {
      game!.players[3]!.alive = false;
      game!.config.rules.mayorSuccessor = true;
      Object.assign(game!, { phase: 'successor', night: 2, heirFrom: 3 });
    });
    await reopen(3, code);
    expect(namesIn(NAME_CELLS)).toEqual(without(orderOf(code, 3), 'P3'));
    expect(document.querySelector('.you')).toBeNull();
  });

  it('sends the player whose name is on the tapped cell', { timeout: 30_000 }, async () => {
    const code = await startGame(undefined, EIGHT, false);
    await reopen(3, code);
    const cell = (index: number) => document.querySelectorAll<HTMLButtonElement>(NAME_CELLS)[index]!;
    for (const index of [0, 1, 4, 7]) {
      const id = Number(namesIn(NAME_CELLS)[index]!.slice(1));
      fireEvent.click(cell(index));
      await press('Xác nhận');
      expect(sentChoice(code, 3)).toEqual({ kind: 'guard', target: id });
      await press('Đổi lựa chọn');
      fireEvent.click(cell(index));
    }
    await patchRoom(code, ({ game }) => (game!.phase = 'discussion'));
    await act(async () => void (await post(uid(0), { op: 'next', code, step: viewOf(code).step })));
    const voted = namesIn(NAME_CELLS)[5]!;
    fireEvent.click(cell(5));
    await press('Xác nhận phiếu');
    expect(seatOf(code, 3).sent).toEqual({ type: 'ballot', target: Number(voted.slice(1)) });
  });

  it('is drawn again for the next game', async () => {
    const code = await startGame(undefined, EIGHT);
    const before = orderOf(code, 0);
    expect(namesIn(NAME_CELLS)).toEqual(before);
    await openMenu(RESTART);
    await press('Chơi lại');
    expect(seatOf(code, 0).order).toBeNull();
    await press('Luật & giờ');
    await press('Bắt đầu ván');
    expect(orderOf(code, 0)).not.toEqual(before);
    expectOwnOrder(NAME_CELLS, orderOf(code, 0), 'P0');
  });

  it('puts the viewer before the seat order in a game that started without one', async () => {
    const code = await startGame(undefined, EIGHT);
    await patchRoom(code, (room) => (room.orders = []));
    await reopen(3, code);
    expect(seatOf(code, 3).order).toBeNull();
    expectOwnOrder(NAME_CELLS, ['P3', ...without(SEAT_ORDER, 'P3')], 'P3');
  });
});

describe('restart', () => {
  it('brings everybody back to the lobby, where the host can start again', async () => {
    const code = await startGame();
    await openMenu(RESTART);
    expect(screen.getByRole('dialog', { name: 'Chơi lại từ đầu?' }).textContent).toContain('Ván đang chơi sẽ bị hủy.');
    await press('Chơi tiếp ván này');
    expect(viewOf(code).stage).toBe('game');
    await press(PAUSE);
    await openMenu(RESTART);
    await press('Chơi lại');
    expect(pageText()).toContain('Cả phòng đã về sảnh chờ.');
    expect(pageText()).toContain('Trong phòng (6/30)');
    await press('Luật & giờ');
    expect(screen.getByLabelText<HTMLInputElement>('Chơi có Thị trưởng').checked).toBe(true);
    await press('Bắt đầu ván');
    expect(pageText()).toContain('Lượt đêm chungĐêm 1');
    expect(viewOf(code).stage).toBe('game');
  });

  it('is offered to the host only, and tells the others what happened', async () => {
    const code = await startGame();
    await reopen(1, code);
    await press('Menu');
    expect(find('Luật vai')).not.toBeNull();
    expect(find(RESTART)).toBeNull();
    await press('Đóng');
    await act(async () => void (await post(uid(0), { op: 'restart', code, step: viewOf(code).step })));
    expect(heading()).toBe('Chào P1!');
    expect(pageText()).toContain('Cả phòng đã về sảnh chờ.');
    await reopen(1, code);
    expect(pageText()).not.toContain('Cả phòng đã về sảnh chờ.');
  });

  it('lets the host play again from the end screen, with the same room', async () => {
    const code = await startGame();
    await patchRoom(code, ({ game }) => Object.assign(game!, { phase: 'end', winner: 'village' }));
    await press('Chơi lại');
    expect(viewOf(code).stage).toBe('lobby');
    expect(pageText()).toContain('Cả phòng đã về sảnh chờ.');
    expect(pageText()).toContain('Trong phòng (6/30)');
  });

  it('has no play again button for the others', async () => {
    const code = await startGame();
    await patchRoom(code, ({ game }) => Object.assign(game!, { phase: 'end', winner: 'village' }));
    await reopen(1, code);
    expect(pageText()).toContain('Toàn bộ vai được lật');
    expect(find('Chơi lại')).toBeNull();
  });

  it('is offered in the menu of every step until the game is over', async () => {
    const code = await startGame();
    await stepEnds();
    await stepEnds();
    expect(heading()).toBe('Trời sáng');
    await press('Menu');
    expect(find(RESTART)).not.toBeNull();
    await press('Đóng');
    await patchRoom(code, ({ game }) => Object.assign(game!, { phase: 'end', winner: 'village' }));
    expect(pageText()).toContain('Toàn bộ vai được lật');
    expect(find('Menu')).toBeNull();
    expect(find(RESTART)).toBeNull();
  });
});

describe('the way back to a seat from another phone', () => {
  const NEW = 99;
  const gone = (code: string, ...pids: string[]) => act(async () => pids.forEach((pid) => store.setPresence(code, pid, Date.now())));
  const request = async (from: number, body: RoomRequest) => {
    let reply: ClientReply | undefined;
    await act(async () => void (reply = await post(uid(from), body)));
    expect(reply).toMatchObject({ ok: true });
  };
  const join = (code: string) => {
    // Another phone knows no room.
    localStorage.clear();
    return open(NEW, { screen: 'join', code });
  };
  const offered = () => [...screen.getByRole('group', { name: 'Ghế đang mất kết nối' }).querySelectorAll('b')].map((node) => node.textContent);

  it('offers the offline seats of a running game, waits for the host, and then shows the seat', async () => {
    const code = await startGame();
    await gone(code, 'p3', 'p5');
    const { client } = await join(code);
    expect(heading()).toBe('Bạn là ai trong ván này?');
    expect(offered()).toEqual(['P2', 'P4']);
    expect(find('Tôi là người mới')).toBeNull();
    await press(/^P2/);
    expect(heading()).toBe('Chờ chủ phòng duyệt…');
    expect(pageText()).toContain('Bạn xin vào lại ghế của P2. Vai chỉ hiện sau khi được duyệt.');
    for (const { name } of Object.values(ROLES)) expect(pageText()).not.toContain(name);
    expect(client.sent.map(({ op }) => op)).toEqual(expect.arrayContaining(['lookup', 'claim']));
    expect(savedRoom()).toBeNull();

    await request(0, { op: 'answer', code, claim: 1, approve: true });
    expect(pageText()).toContain('Lượt đêm chungĐêm 1');
    expect(held()).toContain('Tiên tri');
    expect(savedRoom()).toBe(code);

    await open(2, { screen: 'room', code });
    expect(heading()).toBe('Ghế đã chuyển sang máy khác');
    expect(savedRoom()).toBeNull();
  });

  it('tells about a refusal, and lets the player choose again or take the request back', async () => {
    const code = await startGame();
    await gone(code, 'p3', 'p5');
    await join(code);
    await press(/^P2/);
    await request(0, { op: 'answer', code, claim: 1, approve: false });
    expect(heading()).toBe('Chủ phòng đã từ chối');
    await press('Chọn lại');
    await press(/^P4/);
    expect(pageText()).toContain('ghế của P4');
    // A reload of the page comes back to the wait.
    await join(code);
    expect(heading()).toBe('Chờ chủ phòng duyệt…');
    await press('Hủy yêu cầu');
    expect(offered()).toEqual(['P2', 'P4']);
    expect(seatOf(code, 0).claims).toEqual([]);
    // Its player came back meanwhile.
    await act(async () => store.setPresence(code, 'p5', true));
    await press(/^P4/);
    expect(screen.getByRole('alert').textContent).not.toBe('');
    await press('Thử lại');
    expect(offered()).toEqual(['P2']);
  });

  it('says that a running game has no free seat', async () => {
    const code = await startGame();
    await join(code);
    expect(screen.getByRole('alert').textContent).toBe('Ván đã bắt đầu và không có ghế nào đang mất kết nối.');
    await gone(code, 'p2');
    await press('Thử lại');
    expect(offered()).toEqual(['P1']);
  });

  it('in the lobby also lets somebody in who is new', async () => {
    const code = await createRoom(2);
    await gone(code, 'p2');
    await join(code);
    expect(heading()).toBe('Bạn đã ở phòng này?');
    await press('Tôi là người mới');
    type('Tên của bạn', 'An');
    await press('Vào phòng');
    expect(heading()).toBe('Chào An!');
  });

  it('asks the host over every screen, one request at a time, and nobody else', async () => {
    const code = await startGame();
    await gone(code, 'p3', 'p5');
    const look = publicLook();
    const main = document.querySelector('main')!.innerHTML;
    await request(NEW, { op: 'claim', code, pid: 'p3' });
    await request(98, { op: 'claim', code, pid: 'p5' });
    const dialog = () => screen.getByRole('alertdialog');
    expect(dialog().getAttribute('aria-label')).toBe('Có người xin vào lại ghế của P2');
    expect(dialog().textContent).toContain('Hỏi P2 trước khi cho vào. Còn 1 yêu cầu nữa.');
    // It floats: the names below stay where they are.
    expect(document.querySelector('main')!.innerHTML).toBe(main);

    // A tap that was meant for the screen below.
    fireEvent.click(button('Cho vào'));
    await wait(0);
    expect(seatOf(code, 0).claims).toHaveLength(2);
    await press('Cho vào');
    expect(dialog().getAttribute('aria-label')).toBe('Có người xin vào lại ghế của P4');
    fireEvent.click(button('Từ chối'));
    await wait(0);
    expect(seatOf(code, 0).claims).toHaveLength(1);
    await press('Từ chối');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(publicLook()).toEqual(look);
    expect(JSON.parse(store.node(code)!.secrets[uid(NEW)]!)).toMatchObject({ role: 'seer' });
    expect(JSON.parse(store.node(code)!.secrets[uid(98)]!)).toMatchObject({ claim: 'rejected' });

    await gone(code, 'p5');
    await request(98, { op: 'claim', code, pid: 'p5' });
    for (const seat of [1, 5]) {
      await reopen(seat, code);
      expect(screen.queryByRole('alertdialog')).toBeNull();
    }
    await reopen(0, code);
    expect(dialog()).toBeTruthy();
  });
});

describe('the room code', () => {
  const link = (code: string) => `${location.origin}/join?room=${code}`;
  const chip = (code: string) => button(`Chia sẻ link vào phòng ${code}`);
  const offer = (name: 'share' | 'clipboard', value: unknown) => Object.defineProperty(navigator, name, { configurable: true, value });
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'share');
    Reflect.deleteProperty(navigator, 'clipboard');
  });

  it('is on every screen of the room and shares the link', async () => {
    const share = vi.fn(async () => undefined);
    offer('share', share);
    const code = await startGame();
    for (const seat of [0, 1]) {
      await reopen(seat, code);
      expect(chip(code).textContent).toContain(code);
    }
    fireEvent.click(chip(code));
    await wait(0);
    expect(share).toHaveBeenCalledWith({ title: `Ma Sói · Phòng ${code}`, url: link(code) });
    expect(pageText()).not.toContain('Đã copy');
    for (const phase of ['discussion', 'end'] as const) {
      await patchRoom(code, ({ game }) => Object.assign(game!, { phase, winner: phase === 'end' ? 'village' : null }));
      expect(chip(code)).toBeTruthy();
    }
    await reopen(0, code);
    await press('Chơi lại');
    expect(chip(code)).toBeTruthy();
    share.mockClear();
    await press(code);
    expect(share).toHaveBeenCalledTimes(1);
  });

  it('copies the link where nothing can be shared, and shows it where nothing can be copied', async () => {
    const code = await startGame();
    const writeText = vi.fn(async () => undefined);
    offer('clipboard', { writeText });
    // Refused by the phone, not closed by the player.
    offer('share', async () => Promise.reject(new DOMException('refused', 'NotAllowedError')));
    fireEvent.click(chip(code));
    await wait(0);
    expect(writeText).toHaveBeenCalledWith(link(code));
    expect(pageText()).toContain('Đã copy link mời');
    await wait(2500);
    expect(pageText()).not.toContain('Đã copy link mời');

    offer('share', async () => Promise.reject(new DOMException('closed', 'AbortError')));
    writeText.mockClear();
    fireEvent.click(chip(code));
    await wait(0);
    expect(writeText).not.toHaveBeenCalled();

    Reflect.deleteProperty(navigator, 'share');
    Reflect.deleteProperty(navigator, 'clipboard');
    fireEvent.click(chip(code));
    await wait(0);
    expect(screen.getByRole('dialog', { name: 'Link vào phòng' }).textContent).toContain(link(code));
  });
});

describe('the lobby after a game and before the next one', () => {
  it('shows the whole log of the finished game to everybody until the next start', async () => {
    const code = await startGame();
    await sendAs(1, code, { type: 'wolfPick', targets: [5] });
    await sendAs(1, code, { type: 'night', choice: { kind: 'wolf', targets: [5] } });
    await stepEnds();
    await stepEnds();
    await patchRoom(code, ({ game }) => Object.assign(game!, { phase: 'end', winner: 'wolf' }));
    await press('Chơi lại');
    for (const seat of [0, 1]) {
      await reopen(seat, code);
      expect(pageText()).toContain('Ván vừa xong: Ma sói thắng');
      await press('Xem nhật ký ván vừa xong');
      const sheet = screen.getByRole('dialog', { name: 'Nhật ký ván vừa xong' });
      expect(sheet.textContent).toContain('P5');
      expect(sheet.textContent).toMatch(/Ma sói|Sói/);
    }
    await reopen(0, code);
    await press('Luật & giờ');
    await press('Bắt đầu ván');
    await openMenu(RESTART);
    await press('Chơi lại');
    // A dropped game is not shown: the same people play on.
    expect(pageText()).not.toContain('Ván vừa xong');
  });

  it('does not start while somebody has an old app, and names who', async () => {
    const code = await createRoom(3);
    await act(async () => void (await post(uid(4), { op: 'join', code, name: 'Cũ' })));
    await act(async () => store.setPresence(code, 'p5', true));
    expect([...document.querySelectorAll('.plist li')].filter((row) => row.textContent!.includes('Bản cũ')).map((row) => row.textContent)).toEqual([
      'CũBản cũ✕',
    ]);
    await press('Roles');
    expect(button('Bắt đầu ván').disabled).toBe(true);
    expect(pageText()).toContain('Chưa bắt đầu được: Cũ đang dùng bản cũ.');
    // The page tells its version by itself.
    await reopen(4, code);
    expect(viewOf(code).players.at(-1)).toMatchObject({ name: 'Cũ', version: 'dev' });
    await reopen(0, code);
    await press('Roles');
    expect(pageText()).not.toContain('bản cũ');
    expect(button('Bắt đầu ván').disabled).toBe(false);
  });
});

describe('the secret card by day', () => {
  const DAY_DEAL: RoleId[] = ['villager', 'werewolf', 'seer', 'guard', 'witch', 'hunter', 'wolfCub', 'cupid'];
  const OTHERS: RoleId[] = ['tanner', 'werewolf', 'fool', 'elder', 'cursed', 'apprentice', 'diseased', 'thief'];
  /** Everybody sees the same closed card in the same place, the host above two buttons more. Returns the open ones. */
  async function dayCards(code: string) {
    const looks = [];
    const closed = new Set<string>();
    const cards: string[] = [];
    for (const seat of DAY_DEAL.keys()) {
      await reopen(seat, code);
      looks.push(publicLook());
      closed.add(document.querySelector('.dock')!.outerHTML);
      cards.push(held());
    }
    expect(closed.size).toBe(1);
    for (const look of looks.slice(1)) expect(look).toEqual(looks[1]);
    return cards;
  }

  it('is closed alike for all roles, and tells each its own part in few words', { timeout: 60_000 }, async () => {
    const code = await startGame(undefined, DAY_DEAL, false);
    await patchRoom(code, ({ game }) => {
      Object.assign(game!, { phase: 'discussion', healLeft: false, poisonLeft: true });
      for (const [a, b] of [[7, 1], [1, 7]] as const) game!.players[a]!.loverId = b;
    });
    const cards = await dayCards(code);
    DAY_DEAL.forEach((role, seat) => expect(cards[seat]).toContain(ROLES[role].name));
    // The wolves see each other, nobody else does.
    expect(cards[1]).toMatch(/Đồng bọnP6.*Đừng để lộ.*Người yêu: P7/);
    expect(cards[6]).toContain('Đồng bọnP1');
    cards.forEach((card, seat) => expect(card.includes('Đồng bọn')).toBe(seat === 1 || seat === 6));
    expect(cards[7]).toContain('Người yêu P1');
    expect(cards[4]).toMatch(/Cứu: đã dùng.*Độc: còn/);
    for (const seat of [0, 2, 3, 5]) expect(cards[seat]).toContain('Mục tiêu');
    // To look at, not to read.
    const LONGEST = 120;
    cards.forEach((card) => expect(card.length).toBeLessThan(LONGEST));

    await patchRoom(code, ({ game }) => (game!.players[6]!.alive = false));
    await reopen(1, code);
    expect(hold((card) => card.querySelector('.kf-hero s')!.textContent)).toBe('P6');

    await patchRoom(code, ({ game }) =>
      game!.players.forEach((player, seat) => Object.assign(player, { role: OTHERS[seat], alive: true, loverId: null })),
    );
    const others = await dayCards(code);
    OTHERS.forEach((role, seat) => {
      expect(others[seat]).toContain(ROLES[role].name);
      expect(others[seat]).toContain('Mục tiêu');
      expect(others[seat]!.length).toBeLessThan(LONGEST);
    });
  });
});

describe('one person and bots', () => {
  it('fills the room in the lobby', async () => {
    const code = await createRoom(1);
    expect(button('Bớt máy').disabled).toBe(true);
    for (let i = 0; i < 3; i++) await press('Thêm máy');
    await press('Bớt máy');
    expect(viewOf(code).players.map((player) => player.name)).toEqual(['P0', 'P1', 'Máy 1', 'Máy 2']);
    expect([...document.querySelectorAll('.plist li')].map((item) => item.textContent)).toEqual([
      'P0Chủ phòngBạn', 'P1✕', 'Máy 1Máy', 'Máy 2Máy',
    ]);
    await press('Tiếp: chia roles');
    expect(button('Bắt đầu ván').disabled).toBe(false);
    await reopen(1, code);
    expect(pageText()).toContain('Máy 2Máy');
    expect(find('Thêm máy')).toBeNull();
  });

  it.each([1, 3, 4])('plays on screen to the end (seed %i)', { timeout: 60_000 }, async (seed) => {
    rng = seededRng(seed);
    const code = await createRoom(0);
    for (let i = 0; i < 5; i++) await press('Thêm máy');
    await press('Luật & giờ');
    if (seed === 1) fireEvent.click(screen.getByLabelText('Đêm đợi mọi người chọn xong'));
    for (const rule of ['Chơi có Thị trưởng', LAST_WORDS, 'Treo cổ Thợ săn vẫn kéo theo']) fireEvent.click(screen.getByLabelText(rule));
    fireEvent.click(screen.getByLabelText('Thị trưởng chọn người kế nhiệm'));
    await press('Bắt đầu ván');
    await openMenu('Người chơi');
    expect(screen.getByRole('dialog').textContent).toContain('Máy 5MáySống');
    expect(screen.getByRole('dialog').textContent).not.toContain('Mất kết nối');
    await press('Đóng');

    const tiles = () => [...document.querySelectorAll<HTMLButtonElement>('main .grid:not(.options) button:not(:disabled)')];
    for (let turn = 0; !pageText().includes('Toàn bộ vai được lật'); turn++) {
      expect(turn, pageText()).toBeLessThan(300);
      const onward = ['Người chết nói lời cuối', 'Vào thảo luận', 'Bỏ phiếu ngay', 'Bầu lại', 'Tiếp tục', /^Sang đêm/].find((name) => find(name));
      if (find('Xác nhận')) {
        // Not always the first one: some roles may not choose themselves.
        if (tiles()[0]) fireEvent.click(tiles()[turn % tiles().length]!);
        await wait(0);
        await press('Xác nhận');
        expect(screen.queryAllByRole('alert').map((node) => node.textContent).join('')).toBe('');
      } else if (find('Xác nhận phiếu')) {
        fireEvent.click((heading().startsWith('Số phận') && find(/^Chết/)) || tiles()[0]!);
        await press('Xác nhận phiếu');
      } else if (find('Chọn một người')) {
        fireEvent.click(tiles()[0]!);
        await press(/^Trao chức cho /);
      } else if (onward && viewOf(code).deadline === null) {
        await press(onward);
      } else {
        await wait(5000);
      }
    }
    expect(viewOf(code).game!.ending).not.toBeNull();
  });
});

describe('sound', () => {
  afterEach(() => {
    setSound(false);
    vi.unstubAllGlobals();
    Reflect.deleteProperty(navigator, 'vibrate');
  });

  it('comes only with the deaths of the dawn, the fate of the accused and the end', async () => {
    const vibrate = vi.fn(() => true);
    Object.defineProperty(navigator, 'vibrate', { configurable: true, value: vibrate });
    const code = await startGame();
    await reopen(1, code);
    expect(button('Bật âm thanh và rung')).toBeTruthy();
    await press('Bật âm thanh và rung');
    expect(find('Tắt âm thanh và rung')).not.toBeNull();
    expect(vibrate).toHaveBeenCalled();
    vibrate.mockClear();

    // The bite, its confirmation and the steps of the night are silent.
    tap(/^P5/);
    await press('Xác nhận');
    held();
    await stepEnds();
    await stepEnds();
    expect(document.querySelector('.corpse')).not.toBeNull();
    // The development mode of React runs every effect twice.
    expect(vibrate).toHaveBeenCalledWith([60, 40, 90]);
    vibrate.mockClear();
    await press('Xem lại dấu đóng');
    expect(vibrate).toHaveBeenCalledWith([60, 40, 90]);

    vibrate.mockClear();
    const next = () => act(async () => void (await post(uid(0), { op: 'next', code, step: viewOf(code).step })));
    while (viewOf(code).game!.phase !== 'gallows') {
      const { game, deadline } = viewOf(code);
      if (game!.phase === 'vote') for (const { id, alive } of game!.players) if (alive) await sendAs(id, code, { type: 'ballot', target: 4 });
      if (viewOf(code).game!.phase !== game!.phase) continue;
      if (deadline === null || game!.phase === 'discussion') await next();
      else await stepEnds();
    }
    await stepEnds();
    expect(viewOf(code).game!.phase).toBe('verdict');
    for (const { id, alive } of viewOf(code).game!.players) if (alive) await sendAs(id, code, { type: 'judge', vote: 'live' });
    // The count is silent, the fate is not.
    expect(vibrate).not.toHaveBeenCalled();
    await next();
    expect(heading()).toBe('SỐNG P4');
    expect(vibrate).toHaveBeenCalled();
    vibrate.mockClear();
    await patchRoom(code, ({ game }) => Object.assign(game!, { phase: 'end', winner: 'village' }));
    expect(pageText()).toContain('Dân làng thắng');
    expect(vibrate).toHaveBeenCalled();
  });
});

describe('screen wake lock', () => {
  function fakeWakeLock(request: () => Promise<unknown>) {
    const spy = vi.fn(request);
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request: spy } });
    return spy;
  }

  it('is held during the game, asked for again when the page returns, and released', async () => {
    const release = vi.fn(async () => undefined);
    const request = fakeWakeLock(async () => ({ release }));
    await createRoom(0);
    expect(request).not.toHaveBeenCalled();
    const code = await startGame();
    expect(request).toHaveBeenCalled();
    const before = request.mock.calls.length;
    fireEvent(document, new Event('visibilitychange'));
    await wait(0);
    expect(request.mock.calls.length).toBe(before + 1);
    release.mockClear();
    await reopen(1, code);
    expect(release).toHaveBeenCalled();
  });

  it('is not asked for when the room turned it off', async () => {
    const request = fakeWakeLock(async () => ({ release: async () => undefined }));
    await startGame(async () => {
      await press('Luật & giờ');
      fireEvent.click(screen.getByLabelText('Giữ màn hình luôn sáng'));
    });
    expect(request).not.toHaveBeenCalled();
  });

  it('shows no error when it is missing or refused', async () => {
    await startGame();
    expect(screen.queryAllByRole('alert').map((node) => node.textContent).join('')).toBe('');
    const request = fakeWakeLock(async () => {
      throw new DOMException('refused', 'NotAllowedError');
    });
    await startGame();
    expect(request).toHaveBeenCalled();
    expect(screen.queryAllByRole('alert').map((node) => node.textContent).join('')).toBe('');
  });
});
