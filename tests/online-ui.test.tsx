// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleRequest } from '../server/handler';
import type { Room } from '../server/room';
import { ROLES } from '../src/engine';
import type { NightChoice, PlayerId, RoleId } from '../src/engine';
import type { ClientReply, RoomClient, RoomListener } from '../src/online/client';
import { GRACE_MS, HOST_AWAY_MS, NIGHT_MIN_MS, NIGHT_MIN_SPREAD_MS } from '../src/online/protocol';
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
    };
    await sendAs(id, code, { type: 'night', choice: choices[kind] ?? { kind: 'idle' } });
  }
}

/** Opens every seat in turn and expects the same screen. Returns the text of each. */
async function sameScreens(code: string, seats: number[]): Promise<Record<number, string>> {
  const texts: Record<number, string> = {};
  const shapes = [];
  for (const seat of seats) {
    await reopen(seat, code);
    shapes.push(shape());
    texts[seat] = pageText();
  }
  for (const other of shapes) expect(other).toEqual(shapes[0]);
  return texts;
}

function shape() {
  return {
    // The host has buttons of his own, whatever his role is.
    buttons: [...document.querySelectorAll('button')].filter((b) => !b.closest('.hostbar')).map((b) => b.closest('.grid') ? 'tile' : b.textContent!.replace(/P\d/, 'P')),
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
    expect(pageText()).toContain('Ma sói: chọn nạn nhân.');
    await press(/^P5/);
    await press('Xác nhận');
    expect(pageText()).toContain('Đang dẫn: P5 (1 phiếu).');

    await reopen(1, code);
    expect(find('Đổi lựa chọn')).not.toBeNull();
    expect(button(/^P5/).getAttribute('aria-pressed')).toBe('true');
    expect(button(/^P4/).disabled).toBe(true);
    expect(pageText()).not.toContain(STILL_COUNTS);
    await press('Đổi lựa chọn');
    expect(pageText()).toContain(STILL_COUNTS);
    await press(/^P0/);
    await press('Xác nhận');
    expect(pageText()).not.toContain(STILL_COUNTS);
    expect(pageText()).toContain('Đang dẫn: P0 (1 phiếu).');

    await stepEnds();
    expect(pageText()).toContain('Đêm 1 · Bước Phù thủy');
    await reopen(4, code);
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
    await press(/^P1/);
    expect(pageText()).toContain('P1 LÀ MA SÓI.');
  });

  it('gives idle and busy seats the same screen and hides the role until the card is held', async () => {
    const code = await startGame();
    const shapes = [];
    for (let seat = 0; seat < DEAL.length; seat++) {
      await reopen(seat, code);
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
    await press(/^P0/);
    await press(/^P7/);
    await press('Xác nhận');
    expect(pageText()).toContain('Đang dẫn: P0 (1 phiếu), P7 (1 phiếu).');
    await reopen(5, code);
    await press(/^P0/);
    await press(/^P3/);
    await press('Xác nhận');
    expect(pageText()).toContain('P1 chọn P0, P7.');
    expect(pageText()).toContain('Đang dẫn: P0 (2 phiếu). Đang hòa: P7, P3. Hết giờ sẽ cắn ngẫu nhiên 1 người trong nhóm hòa.');
    await press('Đổi lựa chọn');
    await press(/^P3/);
    await press(/^P7/);
    await press('Xác nhận');
    expect(pageText()).toContain('Đang dẫn: P0 (2 phiếu), P7 (2 phiếu).');

    await stepEnds();
    expect((await sameScreens(code, alive))[4]).toContain('Đêm nay Sói cắn P0, P7.');
    await reopen(4, code);
    await press('Bình cứu');
    expect(button(/^P0/).textContent).toContain('Được cứu');
    await press('Bình cứu');
    expect(button(/^P0/).textContent).not.toContain('Được cứu');
    await press('Xác nhận');
    await reopen(4, code);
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
    await press(/^P0/);
    await press('Xác nhận');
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
    expect(pageText()).not.toContain(STILL_COUNTS);
    await press('Xong');
    expect(pageText()).toContain('Đã ghi nhận.');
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
    act(() => client.listener!.onConnected(false));
    expect(pageText()).toContain('Mất kết nối. Đang kết nối lại…');
    expect(button('Xác nhận').matches(':disabled')).toBe(true);
    expect(button(/Lá bài của/).matches(':disabled')).toBe(false);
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
      expect(pageText()).toContain('Đã ghi nhận. Chờ hết giờ hoặc chủ phòng bấm "Tiếp tục".');
      await wait(begin + NIGHT_MIN_MS - 100 - Date.now());
      expect(find('Tiếp tục')).toBeNull();
      await wait(NIGHT_MIN_SPREAD_MS + 500);
      expect(find('Tiếp tục')).not.toBeNull();
      expect(pageText()).toContain('Mọi người đã xác nhận.');
      expect(pageText()).toContain('Đêm 1 · Bước Bảo vệ, Sói, Tiên tri');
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
