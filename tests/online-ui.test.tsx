// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleRequest } from '../server/handler';
import type { Room } from '../server/room';
import { ROLES } from '../src/engine';
import type { NightChoice, PlayerId, RoleId } from '../src/engine';
import type { ClientReply, RoomClient, RoomListener } from '../src/online/client';
import { GRACE_MS, HOST_AWAY_MS, NIGHT_MIN_MAX_MS, NIGHT_MIN_MS, NIGHT_MIN_SPREAD_MS } from '../src/online/protocol';
import type { RoomRequest, RoomView, SeatAction, SeatState, SeatView } from '../src/online/protocol';
import { savedRoom } from '../src/online/savedRoom';
import { OnlineApp } from '../src/ui/online/OnlineApp';
import type { OnlineStart } from '../src/ui/online/OnlineApp';
import { MemoryStore, seededRng } from './helpers';

const TAP_GUARD = 400;
const STILL_COUNTS = 'Chưa xác nhận lại thì lựa chọn cũ vẫn được tính.';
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
  await wait(0);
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

/** Started from the lobby screen, then dealt as in `deal`. */
async function startGame(change?: () => Promise<void>, deal = DEAL, mayor = true): Promise<string> {
  const code = await createRoom(deal.length - 1);
  await change?.();
  if (mayor) {
    await press('Luật & giờ');
    fireEvent.click(screen.getByLabelText('Chơi có Thị trưởng'));
  }
  await press('Bắt đầu ván');
  expect(pageText()).toContain('Đêm 1 · Bước Bảo vệ, Sói, Tiên tri');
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
    if (game!.phase === 'vote' && lynched !== null) {
      for (const { id, alive } of game!.players) if (alive) await sendAs(id, code, { type: 'ballot', target: lynched });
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
  for (const { id, alive } of viewOf(code).game!.players) {
    if (!alive || except.includes(id)) continue;
    const { view } = JSON.parse(store.node(code)!.secrets[uid(id)]!) as SeatState;
    const kind = view.kind === 'night' ? view.task.kind : 'idle';
    const choices: Record<string, NightChoice> = {
      wolf: { kind: 'wolf', targets: [] },
      guard: { kind: 'guard', target: null },
      witch: { kind: 'witch', heal: null, poison: null },
      seer: { kind: 'seer' },
      thief: { kind: 'thief', card: null },
      cupid: { kind: 'cupid', pair: [2, 3] },
    };
    await sendAs(id, code, { type: 'night', choice: choices[kind] ?? { kind: 'idle' } });
  }
}

const RESTART = '↺ Chơi lại';
const OPEN = /^Mở (lượt của tôi|để xem hoặc đổi)$/;
const openTurn = () => press(OPEN);

/** Everything a neighbour could notice on a covered screen, without the own name and what only the host has. */
function coveredLook() {
  const page = document.body.cloneNode(true) as HTMLElement;
  // The clock is public, but it runs on between two screens.
  page.querySelectorAll('.hostbar, [role="timer"], .bar').forEach((node) => node.remove());
  [...page.querySelectorAll('button')].find((b) => b.textContent === RESTART)?.remove();
  const own = (value: string) => value.replace(/Lá bài của P\d+/, '');
  return {
    text: own(page.textContent!),
    classes: [...page.querySelectorAll('main *, .foot *')].map((node) => node.className),
    buttons: [...page.querySelectorAll('button')].map((b) => [own(b.textContent!), b.getAttribute('aria-pressed'), b.disabled, b.className]),
  };
}

/** Opens every seat in turn and expects the same screen, covered and open. Returns the open text of each. */
async function sameScreens(code: string, seats: number[]): Promise<Record<number, string>> {
  const texts: Record<number, string> = {};
  const looks = [];
  const shapes = [];
  for (const seat of seats) {
    await reopen(seat, code);
    looks.push(coveredLook());
    await openTurn();
    shapes.push(shape());
    texts[seat] = pageText();
  }
  for (const other of looks) expect(other).toEqual(looks[0]);
  for (const other of shapes) expect(other).toEqual(shapes[0]);
  return texts;
}

function shape() {
  return {
    // The host has buttons of his own, whatever his role is.
    buttons: [...document.querySelectorAll('button')].filter((b) => !b.closest('.hostbar') && b.textContent !== RESTART).map((b) => b.closest('.grid') ? 'tile' : b.textContent!.replace(/P\d/, 'P')),
    paragraphs: document.querySelectorAll('main p').length,
    cards: document.querySelectorAll('main .card').length,
  };
}

const PAUSE = /Tạm dừng$/;
const RESUME = /Chạy tiếp$/;

/** Opens "Luật vai", returns its text and closes it. */
async function readRoles(): Promise<string> {
  await press('Luật vai');
  const content = screen.getByRole('dialog', { name: 'Luật vai' }).textContent!;
  fireEvent.click(screen.getAllByRole('button', { name: 'Đóng' })[0]!);
  return content;
}

describe('lobby screens', () => {
  it('creates a room, shows who joins, blocks a bad setup and removes a player', async () => {
    const code = await createRoom(2);
    expect(pageText()).toContain(`Phòng ${code}`);
    expect(pageText()).toContain('Trong phòng (3/30)');
    expect(pageText()).toContain(`/join?room=${code}`);
    expect(screen.getByRole('img', { name: `Mã QR để vào phòng ${code}` }).querySelector('path')!.getAttribute('d')).toMatch(/^M2 2h1v1h-1z/);
    expect(button('Bắt đầu ván').disabled).toBe(true);
    expect(screen.getAllByRole('alert').map((node) => node.textContent).join('')).toContain('Cần từ 4 đến 30 người chơi.');

    await press('Mời P1 ra khỏi phòng');
    await press('Mời ra');
    expect(viewOf(code).players.map((player) => player.name)).toEqual(['P0', 'P2']);
    await reopen(1, code);
    expect(heading()).toBe('Bạn đã bị mời ra');
    expect(savedRoom()).toBeNull();
  });

  it('has no clipboard on plain http and says so', async () => {
    await createRoom(0);
    await press('Copy link mời');
    expect(pageText()).toContain('Không copy được.');
  });

  it('prefills the invited code and explains refusals', async () => {
    const code = await createRoom(1);
    await open(2, { screen: 'join', code: code.toLowerCase() });
    expect(screen.getByLabelText<HTMLInputElement>('Mã phòng').value).toBe(code);
    await press('Vào phòng');
    expect(screen.getByRole('alert').textContent).toBe('Hãy nhập tên của bạn.');
    type('Tên của bạn', 'p1');
    await press('Vào phòng');
    expect(screen.getByRole('alert').textContent).toContain('đã có người dùng');
    type('Mã phòng', '0000');
    await press('Vào phòng');
    expect(screen.getByRole('alert').textContent).toContain('Không tìm thấy phòng');
    type('Mã phòng', code);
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
    await openTurn();
    expect(pageText()).toContain('Ma sói: chọn nạn nhân.');
    await press(/^P5/);
    await press('Xác nhận');
    await openTurn();
    expect(pageText()).toContain('Đang dẫn: P5 (1 phiếu).');

    await reopen(1, code);
    await openTurn();
    expect(find('Đổi lựa chọn')).not.toBeNull();
    expect(button(/^P5/).getAttribute('aria-pressed')).toBe('true');
    expect(button(/^P4/).disabled).toBe(true);
    expect(pageText()).not.toContain(STILL_COUNTS);
    await press('Đổi lựa chọn');
    expect(pageText()).toContain(STILL_COUNTS);
    await press(/^P0/);
    await press('Xác nhận');
    await openTurn();
    expect(pageText()).not.toContain(STILL_COUNTS);
    expect(pageText()).toContain('Đang dẫn: P0 (1 phiếu).');

    await stepEnds();
    expect(pageText()).toContain('Đêm 1 · Bước Phù thủy');
    await reopen(4, code);
    await openTurn();
    expect(pageText()).toContain('Đêm nay Sói cắn P0.');
    await stepEnds();
    expect(heading()).toBe('Trời sáng');
    expect(document.querySelector('main .big')!.textContent).toBe('P0');
    expect(find('Người chết nói lời cuối')).toBeNull();
    expect(pageText()).toContain('Chờ chủ phòng bấm tiếp tục…');
  });

  it('answers the Seer on screen', async () => {
    const code = await startGame();
    await reopen(2, code);
    await openTurn();
    await press(/^P1/);
    expect(pageText()).toContain('P1 LÀ MA SÓI.');
  });

  it('gives idle and busy seats the same screen and hides the role until the card is held', async () => {
    const code = await startGame();
    const shapes = [];
    for (let seat = 0; seat < DEAL.length; seat++) {
      await reopen(seat, code);
      await openTurn();
      shapes.push(shape());
      const card = button(/Lá bài của/);
      const name = ROLES[DEAL[seat]!].name;
      expect(card.textContent).not.toContain(name);
      fireEvent.pointerDown(card, { button: 0 });
      expect(card.textContent).toContain(name);
      fireEvent.pointerUp(card);
      expect(card.textContent).not.toContain(name);
    }
    for (const other of shapes) expect(other).toEqual(shapes[0]);
    expect(shapes[0]!.buttons.filter((label) => label === 'tile')).toHaveLength(DEAL.length);
  });

  it('plays a night with two bites, a turned Cursed and a new Seer', { timeout: 30_000 }, async () => {
    const deal: RoleId[] = ['villager', 'werewolf', 'seer', 'apprentice', 'witch', 'cursed', 'wolfCub', 'villager'];
    const code = await startGame(undefined, deal);
    for (const seat of [1, 6]) await sendAs(seat, code, { type: 'night', choice: { kind: 'wolf', targets: [5] } });
    await stepEnds();
    await sendAs(4, code, { type: 'night', choice: { kind: 'witch', heal: null, poison: 6 } });
    await stepEnds();
    await toNight2(code, 2);

    const alive = [0, 1, 3, 4, 5, 7];
    const texts = await sameScreens(code, alive);
    expect(texts[5]).toContain('Bạn đã thành Ma sói. Đồng bọn: P1');
    expect(texts[3]).toContain('Bạn đã thành Tiên tri.');
    for (const seat of [0, 1, 4, 7]) expect(texts[seat]).not.toContain('Bạn đã thành');
    for (const seat of [1, 5]) expect(texts[seat]).toContain('Sói con đã chết nên đêm nay được cắn 2 người.');
    for (const seat of [0, 3, 4, 7]) expect(texts[seat]).not.toContain('Sói con');

    await reopen(1, code);
    await openTurn();
    await press(/^P0/);
    await press(/^P7/);
    await press('Xác nhận');
    await openTurn();
    expect(pageText()).toContain('Đang dẫn: P0 (1 phiếu), P7 (1 phiếu).');
    await reopen(5, code);
    await openTurn();
    await press(/^P0/);
    await press(/^P3/);
    await press('Xác nhận');
    await openTurn();
    expect(pageText()).toContain('P1 chọn P0, P7.');
    expect(pageText()).toContain('Đang dẫn: P0 (2 phiếu). Đang hòa: P7, P3. Vẫn hòa thì cắn ngẫu nhiên 1 người trong nhóm hòa.');
    await press('Đổi lựa chọn');
    await press(/^P3/);
    await press(/^P7/);
    await press('Xác nhận');
    await openTurn();
    expect(pageText()).toContain('Đang dẫn: P0 (2 phiếu), P7 (2 phiếu).');

    await stepEnds();
    expect((await sameScreens(code, alive))[4]).toContain('Đêm nay Sói cắn P0, P7.');
    await reopen(4, code);
    await openTurn();
    await press('Bình cứu');
    expect(button(/^P0/).textContent).toContain('Được cứu');
    await press('Bình cứu');
    expect(button(/^P0/).textContent).not.toContain('Được cứu');
    await press('Xác nhận');
    await reopen(4, code);
    await openTurn();
    expect(button('Bình cứu').getAttribute('aria-pressed')).toBe('true');
    expect(button(/^P7/).textContent).toContain('Được cứu');
    await stepEnds();
    expect(viewOf(code).game!.announcement).toEqual({ kind: 'dawn', deaths: [0] });
  });

  it('plays a night without a bite after the Diseased was bitten', { timeout: 30_000 }, async () => {
    const code = await startGame(undefined, [...DEAL.slice(0, 5), 'diseased']);
    await sendAs(1, code, { type: 'night', choice: { kind: 'wolf', targets: [5] } });
    await stepEnds();
    await stepEnds();
    await toNight2(code);

    const alive = [0, 1, 2, 3, 4];
    const texts = await sameScreens(code, alive);
    expect(texts[1]).toContain('Bầy đã cắn Người bệnh nên đêm nay không cắn được ai.');
    for (const seat of [0, 2, 3, 4]) expect(texts[seat]).not.toMatch(/Người bệnh|không cắn được/);
    await reopen(1, code);
    await openTurn();
    await press(/^P0/);
    await press('Xác nhận');
    await openTurn();
    expect(pageText()).toContain('Đã ghi nhận.');
    expect(pageText()).not.toMatch(/Đang dẫn|Bầy chưa ai|phiếu/);
    await stepEnds();
    expect((await sameScreens(code, alive))[4]).toContain('Đêm nay không có ai bị Sói cắn.');
    await stepEnds();
    expect(viewOf(code).game!.announcement).toEqual({ kind: 'dawn', deaths: [] });
  });

  it('lets the dead only watch, and runs a day up to the ballots', async () => {
    const code = await startGame();
    await act(async () => {
      await post(uid(1), { op: 'act', code, step: 1, action: { type: 'night', choice: { kind: 'wolf', targets: [5] } } });
    });
    await stepEnds();
    await stepEnds();
    await press('Người chết nói lời cuối');
    expect(heading()).toBe('Lời cuối');
    await reopen(5, code);
    expect(heading()).toBe('Lời cuối của bạn');
    await openTurn();
    expect(pageText()).not.toContain(STILL_COUNTS);
    await press('Xong');
    expect(pageText()).toContain('Đã ghi nhận.');
    await openTurn();
    await press('Đổi lựa chọn');
    expect(pageText()).toContain(STILL_COUNTS);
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
    expect([...document.querySelectorAll('.roster li')].map((item) => item.textContent)).toEqual(['P0', 'P1', 'P2Thị trưởng', 'P3', 'P4']);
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
    await openTurn();
    act(() => client.listener!.onConnected(false));
    expect(pageText()).toContain('Mất kết nối. Đang kết nối lại…');
    expect(button('Xác nhận').matches(':disabled')).toBe(true);
    expect(button(/Lá bài của/).matches(':disabled')).toBe(false);
    // A secret can still be covered.
    await press('Che lại');
    await openTurn();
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
          await press(sheet);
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
    await press('Tiếp tục');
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
    await openTurn();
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
      await openTurn();
      await press(/^P2/);
      await press('Xác nhận');
      expect(find('Tiếp tục')).toBeNull();
      expect(find('Bỏ qua')).toBeNull();
      expect(pageText()).toContain('Đã ghi nhận. Chờ hết giờ hoặc chủ phòng bấm "Tiếp tục".');
      await wait(begin + NIGHT_MIN_MS - 100 - Date.now());
      expect(find('Tiếp tục')).toBeNull();
      await wait(NIGHT_MIN_SPREAD_MS + 500);
      expect(find('Tiếp tục')).not.toBeNull();
      expect(pageText()).toContain('Mọi người đã xác nhận.');
      expect(pageText()).toContain('Đêm 1 · Bước Bảo vệ, Sói, Tiên tri');
      await openTurn();
      await press('Đổi lựa chọn');
      expect(find('Tiếp tục')).toBeNull();

      await reopen(1, code);
      expect(find('Tiếp tục')).toBeNull();
      expect(find(PAUSE)).toBeNull();
      expect(pageText()).not.toContain('Mọi người đã xác nhận.');

      await reopen(0, code);
      await press('Tiếp tục');
      expect(pageText()).toContain('Đêm 1 · Bước Phù thủy');
    });

    it('at night also when the host is dead', async () => {
      const code = await startGame();
      await patchRoom(code, ({ game }) => (game!.players[0]!.alive = false));
      expect(heading()).toBe('Bạn đã bị loại');
      expect(find(PAUSE)).not.toBeNull();
      await confirmNight(code);
      await wait(NIGHT_MIN_MS + NIGHT_MIN_SPREAD_MS + 500);
      await press('Tiếp tục');
      expect(pageText()).toContain('Đêm 1 · Bước Phù thủy');
      await patchRoom(code, ({ game }) => (game!.players[5]!.alive = false));
      await reopen(5, code);
      expect(heading()).toBe('Bạn đã bị loại');
      expect(document.querySelector('.foot')).toBeNull();
    });

    it('asks first in last words and polls, and names the button after what was sent', async () => {
      const code = await startGame();
      await sendAs(1, code, { type: 'night', choice: { kind: 'wolf', targets: [5] } });
      await stepEnds();
      await stepEnds();
      await press('Người chết nói lời cuối');
      await press('Bỏ qua');
      expect(screen.getByRole('dialog').textContent).toContain('Chưa ai chọn.');
      await press('Chờ thêm');
      expect(viewOf(code).game!.phase).toBe('lastWords');
      await sendAs(5, code, { type: 'lastWords', shot: null, heir: null });
      expect(find('Bỏ qua')).toBeNull();
      await press('Tiếp tục');
      expect(screen.getByRole('dialog').textContent).toContain('Lựa chọn đã gửi vẫn được tính.');
      fireEvent.click(screen.getAllByRole('button', { name: 'Tiếp tục' }).at(-1)!);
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
      await openTurn();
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
      await openTurn();
      expect(button('Xác nhận').matches(':disabled')).toBe(true);
      expect(button(/Lá bài của/).matches(':disabled')).toBe(false);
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
      await openTurn();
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

describe('covered turns', () => {
  const ROLE_NAMES = Object.values(ROLES).map((role) => role.name);
  /** All night rounds, with every night role on some phone. */
  const NIGHT_DEAL: RoleId[] = ['villager', 'werewolf', 'seer', 'guard', 'witch', 'cupid', 'thief', 'wolfCub'];

  async function firstNight(): Promise<string> {
    const code = await startGame(undefined, NIGHT_DEAL);
    await patchRoom(code, ({ game }) =>
      Object.assign(game!, {
        rounds: ['thief', 'cupid', 'main', 'witch'],
        spares: ['villager', 'hunter'],
        config: { ...game!.config, counts: { ...game!.config.counts, thief: 1, cupid: 1 } },
      }),
    );
    return code;
  }

  /** The covered screens of all seats, which must be one and the same. Returns its text without the step name. */
  async function sameCovers(code: string, label: string): Promise<string> {
    const looks = [];
    for (let seat = 0; seat < NIGHT_DEAL.length; seat++) {
      await reopen(seat, code);
      looks.push(coveredLook());
    }
    for (const look of looks) expect(look).toEqual(looks[0]);
    expect(looks[0]!.buttons.filter(([, pressed]) => pressed !== null)).toEqual(
      NIGHT_DEAL.map((_, i) => [`P${i}\u00a0`, 'false', true, '']),
    );
    expect(looks[0]!.text).toContain(label);
    return looks[0]!.text.replace(label, '');
  }

  it('look the same for all roles in every round of the night, before and after confirming', { timeout: 60_000 }, async () => {
    const code = await firstNight();
    const labels = ['Bước Ăn trộm', 'Bước Cupid', 'Bước Bảo vệ, Sói, Tiên tri', 'Bước Phù thủy'];
    for (const label of labels) {
      const before = await sameCovers(code, label);
      for (const name of ROLE_NAMES) expect(before).not.toContain(name);
      expect(before).not.toMatch(/Cặp đôi|Bình|phiếu|cắn|soi|Trăng|Sao/);

      if (label.includes('Tiên tri')) {
        await sendAs(2, code, { type: 'inspect', target: 1 });
        await sendAs(1, code, { type: 'night', choice: { kind: 'wolf', targets: [4] } });
      }
      await confirmNight(code, label.includes('Tiên tri') ? [1] : []);
      const after = await sameCovers(code, label);
      expect(after).toContain('Đã ghi nhận.');
      expect(after).toContain('Mở để xem hoặc đổi');
      for (const name of ROLE_NAMES) expect(after).not.toContain(name);
      expect(after).not.toMatch(/Cặp đôi|Bình|phiếu|cắn|soi|Trăng|Sao/);

      if (label.includes('Tiên tri')) {
        // The proof that there was something to hide.
        await reopen(2, code);
        await openTurn();
        expect(pageText()).toContain('P1 LÀ MA SÓI.');
        expect(pageText()).toContain('Bạn thuộc Cặp đôi với P3.');
      }
      await stepEnds();
    }
    expect(viewOf(code).game!.phase).toBe('dawn');
  });

  it('look the same for a Hunter, a Mayor and a villager who speak their last words', async () => {
    const looks = [];
    const texts = [];
    for (const speaker of ['hunter', 'mayor', 'villager'] as const) {
      const code = await startGame();
      await patchRoom(code, ({ game }) => {
        Object.assign(game!.players[3]!, { alive: false, role: speaker === 'hunter' ? 'hunter' : 'villager' });
        Object.assign(game!, { phase: 'lastWords', queue: [{ id: 3, cause: 'wolf' }], mayorId: speaker === 'mayor' ? 3 : null });
      });
      await reopen(3, code);
      expect(heading()).toBe('Lời cuối của bạn');
      looks.push(coveredLook());
      await openTurn();
      texts.push(pageText());
    }
    for (const look of looks) expect(look).toEqual(looks[0]);
    expect(looks[0]!.text).not.toMatch(/Thợ săn|Thị trưởng|bắn|kế nhiệm|không còn việc/);
    expect(texts[0]).toContain('Thợ săn: chọn người bị kéo theo.');
    expect(texts[1]).toContain('Thị trưởng: chỉ định người kế nhiệm.');
    expect(texts[2]).toContain('Bạn không còn việc gì.');
  });

  it('close by themselves when the player leaves the app, and keep the picks', async () => {
    const code = await startGame();
    await reopen(4, code);
    // The Witch: a pick only counts together with her potion.
    await stepEnds();
    const covered = coveredLook();
    const leaves = [
      () => fireEvent.blur(window),
      () => {
        const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
        fireEvent(document, new Event('visibilitychange'));
        hidden.mockRestore();
      },
      () => fireEvent.click(button('Che lại')),
    ];
    await openTurn();
    await press('Bình độc');
    await press(/^P2/);
    for (const leave of leaves) {
      leave();
      expect(coveredLook()).toEqual(covered);
      await openTurn();
      expect(button('Bình độc').getAttribute('aria-pressed')).toBe('true');
      expect(button(/^P2/).getAttribute('aria-pressed')).toBe('true');
    }
    await press('Xác nhận');
    expect(find('Xác nhận')).toBeNull();
    expect(find('Bình độc')).toBeNull();
    const { sent } = JSON.parse(store.node(code)!.secrets[uid(4)]!) as SeatState;
    expect(sent).toEqual({ type: 'night', choice: { kind: 'witch', heal: null, poison: 2 } });
  });

  it('start covered in every step', async () => {
    const code = await startGame();
    await reopen(4, code);
    await openTurn();
    expect(pageText()).toContain('Đêm yên tĩnh.');
    await stepEnds();
    expect(pageText()).toContain('Lượt đêm đang che');
    expect(find('Che lại')).toBeNull();
  });

  it('stay open after a refusal, which is hidden with the turn', async () => {
    const code = await startGame();
    const { client } = await reopen(3, code);
    await openTurn();
    vi.spyOn(client, 'send').mockResolvedValue({ ok: false, error: 'guardSelf' });
    await press('Xác nhận');
    expect(pageText()).toContain('Luật nhóm không cho tự bảo vệ.');
    await press('Che lại');
    expect(pageText()).not.toContain('bảo vệ');
    expect(find('Mở lượt của tôi')).not.toBeNull();
  });
});

describe('a night that waits for everybody', () => {
  const switchOn = async () => {
    await press('Luật & giờ');
    fireEvent.click(screen.getByLabelText('Đêm đợi mọi người chọn xong'));
  };
  const start = () => startGame(switchOn);
  const NO_CLOCK = 'Đêm này đợi mọi người chọn xong, không đếm ngược.';
  const WITCH = 'Đêm 1 · Bước Phù thủy';
  const ticks = (client: MemoryClient) => client.sent.filter((request) => request.op === 'tick').length;

  it('is an option of the lobby that explains itself to everybody', async () => {
    const code = await createRoom(3);
    await press('Luật & giờ');
    expect(screen.getByLabelText<HTMLInputElement>('Đêm đợi mọi người chọn xong').checked).toBe(false);
    expect(pageText()).toContain('Đêm không tự chuyển bước.');
    fireEvent.click(screen.getByLabelText('Đêm đợi mọi người chọn xong'));
    expect(pageText()).toContain('Đêm không đếm ngược. Đủ người chọn xong');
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
    await openTurn();
    await press('Xác nhận');
    expect(pageText()).toContain('Đã ghi nhận. Chờ mọi người chọn xong.');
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
    expect(heading()).toBe('Bạn đã bị loại');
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
    await openTurn();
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

describe('restart', () => {
  it('brings everybody back to the lobby, where the host can start again', async () => {
    const code = await startGame();
    await press(RESTART);
    expect(screen.getByRole('dialog', { name: 'Chơi lại từ đầu?' }).textContent).toContain('Ván đang chơi sẽ bị hủy.');
    await press('Chơi tiếp ván này');
    expect(viewOf(code).stage).toBe('game');
    await press(PAUSE);
    await press(RESTART);
    await press('Chơi lại');
    expect(pageText()).toContain('Cả phòng đã về sảnh chờ.');
    expect(pageText()).toContain('Trong phòng (6/30)');
    await press('Luật & giờ');
    expect(screen.getByLabelText<HTMLInputElement>('Chơi có Thị trưởng').checked).toBe(true);
    await press('Bắt đầu ván');
    expect(pageText()).toContain('Đêm 1 · Bước Bảo vệ, Sói, Tiên tri');
    expect(viewOf(code).stage).toBe('game');
  });

  it('is offered to the host only, and tells the others what happened', async () => {
    const code = await startGame();
    await reopen(1, code);
    expect(find(RESTART)).toBeNull();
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
    expect(find(RESTART)).not.toBeNull();
    await patchRoom(code, ({ game }) => Object.assign(game!, { phase: 'end', winner: 'village' }));
    expect(pageText()).toContain('Toàn bộ vai được lật');
    expect(find(RESTART)).toBeNull();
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
      'P0Chủ phòngBạn', 'P1Mời ra', 'Máy 1Máy', 'Máy 2Máy',
    ]);
    expect(button('Bắt đầu ván').disabled).toBe(false);
    await reopen(1, code);
    expect(pageText()).toContain('Máy 2Máy');
    expect(find('Thêm máy')).toBeNull();
  });

  it.each([1, 2, 3])('plays on screen to the end (seed %i)', { timeout: 60_000 }, async (seed) => {
    rng = seededRng(seed);
    const code = await createRoom(0);
    for (let i = 0; i < 5; i++) await press('Thêm máy');
    await press('Luật & giờ');
    if (seed > 1) fireEvent.click(screen.getByLabelText('Đêm đợi mọi người chọn xong'));
    await press('Bắt đầu ván');
    await press('Người chơi');
    expect(screen.getByRole('dialog').textContent).toContain('Máy 5MáySống');
    expect(screen.getByRole('dialog').textContent).not.toContain('Mất kết nối');
    await press('Đóng');

    const tiles = () => [...document.querySelectorAll<HTMLButtonElement>('main .grid:not(.options) button:not(:disabled)')];
    for (let turn = 0; !pageText().includes('Toàn bộ vai được lật'); turn++) {
      expect(turn, pageText()).toBeLessThan(300);
      const onward = ['Người chết nói lời cuối', 'Bỏ phiếu ngay', 'Bầu lại', 'Tiếp tục'].find((name) => find(name));
      if (find('Mở lượt của tôi')) {
        await openTurn();
        if (tiles()[0]) fireEvent.click(tiles()[0]!);
        await wait(0);
        await press(/^(Xác nhận|Xong)$/);
        expect(screen.queryAllByRole('alert').map((node) => node.textContent).join('')).toBe('');
      } else if (find('Xác nhận phiếu')) {
        fireEvent.click(tiles()[0]!);
        await press('Xác nhận phiếu');
      } else if (onward && viewOf(code).deadline === null) {
        await press(onward);
      } else {
        await wait(5000);
      }
    }
    expect(viewOf(code).game!.ending).not.toBeNull();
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
