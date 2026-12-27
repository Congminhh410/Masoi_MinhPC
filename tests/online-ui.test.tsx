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
import { NO_TAPS, drawChoice, readPack, readTurn, shortNames, tapCard, tapMoon, tapName, tapStar } from '../src/ui/online/nightTurn';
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

const CARD = /Lá bài của/;

/** Reads the night card or the day card while it is held, and expects its back again after the release. */
function hold<R>(read: (card: HTMLElement) => R): R {
  const card = button(CARD);
  fireEvent.pointerDown(card, { button: 0 });
  const result = read(card);
  fireEvent.pointerUp(card);
  expect(card.textContent).toMatch(CARD);
  return result;
}
const held = () => hold((card) => card.textContent!);
const heldParts = (selector: string) => hold((card) => [...card.querySelectorAll(selector)].map((node) => node.textContent!));

/** The vote board: `*` leads or is tied, `(Bạn)` is not confirmed. */
const board = () =>
  hold((card) =>
    [...card.querySelectorAll('.nc-vote')].map((row) => {
      const tags = [...row.querySelectorAll('.nc-tag')].map((tag) =>
        tag.classList.contains('draft') ? `(${tag.textContent})` : tag.textContent,
      );
      return `${row.querySelector('b')!.textContent}${row.classList.contains('lead') ? '*' : ''}: ${tags.join(' ')}`;
    }),
  );

const tap = (...names: (string | RegExp)[]) => names.forEach((name) => fireEvent.click(button(name)));
const lit = () => screen.queryAllByRole('button', { pressed: true }).map((node) => node.textContent!.trim());
const seatOf = (code: string, seat: number) => JSON.parse(store.node(code)!.secrets[uid(seat)]!) as SeatState;
const sentChoice = (code: string, seat: number) => {
  const { sent } = seatOf(code, seat);
  return sent?.type === 'night' ? sent.choice : null;
};
const actions = (client: MemoryClient) => client.sent.flatMap((request) => (request.op === 'act' ? [request.action.type] : []));

/** Everything a neighbour could notice while no card is held, without the own name and what only the host has. */
function publicLook() {
  const page = document.body.cloneNode(true) as HTMLElement;
  // The clock is public, but it runs on between two screens.
  page.querySelectorAll('.hostbar, [role="timer"], .bar').forEach((node) => node.remove());
  [...page.querySelectorAll('button')].find((b) => b.textContent === RESTART)?.remove();
  const own = (value: string) => value.replace(/Lá bài của P\d+/, '');
  return {
    text: own(page.textContent!),
    classes: [...page.querySelectorAll('main *, .foot *')].map((node) => node.getAttribute('class')),
    buttons: [...page.querySelectorAll('button')].map((b) => [own(b.textContent!), b.getAttribute('aria-pressed'), b.disabled, b.className]),
  };
}

/** Opens every seat in turn at night and expects the same screen. Returns the text of each held card. */
async function sameScreens(code: string, seats: number[]): Promise<Record<number, string>> {
  const texts: Record<number, string> = {};
  const looks = [];
  for (const seat of seats) {
    await reopen(seat, code);
    looks.push(publicLook());
    texts[seat] = held();
  }
  for (const other of looks) expect(other).toEqual(looks[0]);
  return texts;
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

  it('keeps the role summary in step with the cards and the players', async () => {
    const code = await createRoom(3);
    await press('Roles');
    const total = () => screen.getByRole('region', { name: 'Tổng hợp vai' }).querySelector('.row')!.textContent;
    expect(total()).toBe('4/4 láĐủ');
    await press('Bớt Dân thường');
    expect(total()).toBe('3/4 láThiếu 1 lá');
    await act(async () => {
      expect(await post(uid(4), { op: 'join', code, name: 'P4' })).toEqual({ ok: true });
    });
    expect(total()).toBe('3/5 láThiếu 2 lá');
    await press('Dùng lại gợi ý');
    expect(total()).toBe('5/5 láĐủ');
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
    expect(held()).toContain('Chọn nạn nhân');
    tap(/^P5/);
    expect(heldParts('.nc-big b')).toEqual(['P5']);
    await press('Xác nhận');
    expect(heldParts('.nc-big b')).toEqual(['P5']);

    await reopen(1, code);
    expect(find('Đổi lựa chọn')).not.toBeNull();
    // A lit name would tell a neighbour that it counts.
    expect(lit()).toEqual([]);
    expect(heldParts('.nc-big b')).toEqual(['P5']);
    expect(button(/^P4/).disabled).toBe(true);
    expect(pageText()).not.toContain(STILL_COUNTS);
    await press('Đổi lựa chọn');
    expect(pageText()).toContain(STILL_COUNTS);
    await press('Xác nhận');
    expect(sentChoice(code, 1)).toEqual({ kind: 'wolf', targets: [5] });
    await press('Đổi lựa chọn');
    tap(/^P0/);
    await press('Xác nhận');
    expect(pageText()).not.toContain(STILL_COUNTS);
    expect(sentChoice(code, 1)).toEqual({ kind: 'wolf', targets: [0] });

    await stepEnds();
    expect(pageText()).toContain('Đêm 1 · Bước Phù thủy');
    await reopen(4, code);
    expect(held()).toContain('Sói cắnP0');
    await stepEnds();
    expect(heading()).toBe('Trời sáng');
    expect(document.querySelector('main .big')!.textContent).toBe('P0');
    expect(find('Người chết nói lời cuối')).toBeNull();
    expect(pageText()).toContain('Chờ chủ phòng bấm tiếp tục…');
  });

  it('gives idle and busy seats the same screen and hides the role until the card is held', async () => {
    const code = await startGame();
    const texts = await sameScreens(code, DEAL.map((_, seat) => seat));
    DEAL.forEach((role, seat) => expect(texts[seat]).toContain(ROLES[role].name));
    expect(document.querySelectorAll('.nightpick .grid button')).toHaveLength(DEAL.length);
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
    expect(texts[5]).toMatch(/^Ma sói.*Vai mới.*Chưa chọnP1$/);
    expect(texts[3]).toMatch(/^Tiên tri.*Vai mới/);
    for (const seat of [0, 1, 4, 7]) expect(texts[seat]).not.toContain('Vai mới');
    for (const seat of [1, 5]) expect(texts[seat]).toContain('Chọn tối đa 2 nạn nhân');
    for (const seat of [0, 3, 4, 7]) expect(texts[seat]).not.toContain('nạn nhân');

    await reopen(1, code);
    tap(/^P0/, /^P7/);
    expect(board()).toEqual(['P0: (Bạn)', 'P7: (Bạn)']);
    await press('Xác nhận');
    expect(board()).toEqual(['P0*: Bạn', 'P7*: Bạn']);
    expect(held()).toContain('Chưa chọnP5');
    await reopen(5, code);
    tap(/^P0/, /^P3/);
    expect(board()).toEqual(['P0*: (Bạn) P1', 'P7*: P1', 'P3: (Bạn)']);
    expect(held()).not.toMatch(/Chưa chọn|chưa thống nhất|Hòa/);
    await press('Xác nhận');
    expect(board()).toEqual(['P0*: P1 Bạn', 'P7*: P1', 'P3*: Bạn']);
    expect(held()).toContain('Bầy chưa thống nhất');
    expect(held()).toContain('Hòa: cắn ngẫu nhiên');
    await press('Đổi lựa chọn');
    // The same two as the mate, in the other order.
    tap(/^P3/, /^P0/, /^P7/, /^P0/);
    await press('Xác nhận');
    expect(sentChoice(code, 5)).toEqual({ kind: 'wolf', targets: [7, 0] });
    expect(board()).toEqual(['P0*: P1 Bạn', 'P7*: P1 Bạn']);
    expect(held()).not.toMatch(/chưa thống nhất|Hòa/);

    await stepEnds();
    expect((await sameScreens(code, alive))[4]).toContain('Sói cắnP0P7');
    await reopen(4, code);
    const healed = () => heldParts('.nc-tile b')[0];
    expect(healed()).toBe('bấm để đổi người');
    for (const [name, dots] of [['P0', '•'], ['P7', '••'], ['bấm để đổi người', ''], ['P0', '•'], ['P7', '••']] as const) {
      tap(/^① Trăng/);
      expect(healed()).toBe(name);
      expect(button(/^① Trăng/).textContent!.replace('① Trăng', '').trim()).toBe(dots);
    }
    await press('Xác nhận');
    await reopen(4, code);
    expect(lit()).toEqual([]);
    expect(healed()).toBe('P7');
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
    expect(texts[1]).toContain('Đêm nay không cắn được');
    for (const seat of [0, 2, 3, 4]) expect(texts[seat]).not.toContain('không cắn được');
    await reopen(1, code);
    tap(/^P0/);
    await press('Xác nhận');
    expect(pageText()).toContain('Đã ghi nhận.');
    expect(sentChoice(code, 1)).toEqual({ kind: 'wolf', targets: [] });
    expect(board()).toEqual([]);
    expect(held()).not.toMatch(/Chưa chọn|chưa thống nhất|P0/);
    await stepEnds();
    expect((await sameScreens(code, alive))[4]).toContain('Sói cắnkhông ai');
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

describe('private turns', () => {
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

  /**
   * One seat makes the same taps as every other one. The looks: untouched, tapped, refused, confirmed, reloaded.
   */
  async function playSeat(code: string, seat: number, label: string) {
    const { client } = await reopen(seat, code);
    const looks = [publicLook()];
    if (label === 'Bước Ăn trộm') tap('Lá 1', 'Lá 2');
    else tap(/^P2/, /^P0/, /^P4/);
    if (label === 'Bước Phù thủy') tap(/^① Trăng/, /^① Trăng/, /^② Sao/);
    looks.push(publicLook());

    const refuse = vi.spyOn(client, 'send').mockResolvedValue({ ok: false, error: 'guardSelf' });
    await press('Xác nhận');
    looks.push(publicLook());
    refuse.mockRestore();
    await press('Xác nhận');
    looks.push(publicLook());
    await reopen(seat, code);
    looks.push(publicLook());
    return looks;
  }

  it('look the same for all roles in every step of the night, whatever the player does', { timeout: 120_000 }, async () => {
    const code = await firstNight();
    const lights: Record<string, string[]> = {
      'Bước Ăn trộm': ['Lá 2'],
      'Bước Cupid': ['P0', 'P4'],
      'Bước Bảo vệ, Sói, Tiên tri': ['P0', 'P4'],
      'Bước Phù thủy': ['① Trăng  ••', '② Sao', 'P4'],
    };
    for (const [label, expected] of Object.entries(lights)) {
      const first = await playSeat(code, 0, label);
      for (let seat = 1; seat < NIGHT_DEAL.length; seat++) expect(await playSeat(code, seat, label)).toEqual(first);

      const [untouched, tapped, refused, confirmed, reloaded] = first;
      const on = (look = untouched) => look!.buttons.filter(([, pressed]) => pressed === 'true').map(([name]) => String(name).trim());
      expect([on(), on(tapped), on(confirmed), on(reloaded)]).toEqual([[], expected, expected, []]);
      expect(refused!.text).toContain('Lựa chọn chưa được ghi.');
      expect(confirmed!.text).toContain('Đã ghi nhận.');
      expect(reloaded!.text).toContain('Đã ghi nhận.');
      for (const { text } of first) {
        expect(text).toContain(label);
        for (const name of ROLE_NAMES) expect(text.replace(label, '')).not.toContain(name);
        expect(text).not.toMatch(/Cặp đôi|Bình|phiếu|cắn|soi|Cứu|Độc|Mở|Che/);
      }

      if (label.includes('Tiên tri')) {
        // The proof that there was something to hide.
        await reopen(2, code);
        expect(held()).toMatch(/^Tiên tri.*P4Không phải Sói/);
        await reopen(4, code);
        expect(held()).toContain('Cặp đôi với P0');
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
      looks.push(publicLook());
      await openTurn();
      texts.push(pageText());
    }
    for (const look of looks) expect(look).toEqual(looks[0]);
    expect(looks[0]!.text).not.toMatch(/Thợ săn|Thị trưởng|bắn|kế nhiệm|không còn việc/);
    expect(texts[0]).toContain('Thợ săn: chọn người bị kéo theo.');
    expect(texts[1]).toContain('Thị trưởng: chỉ định người kế nhiệm.');
    expect(texts[2]).toContain('Bạn không còn việc gì.');
  });

  it('cover the last words by themselves when the player leaves the app, and keep the picks', async () => {
    const code = await startGame();
    await patchRoom(code, ({ game }) => {
      Object.assign(game!.players[3]!, { alive: false, role: 'hunter' });
      Object.assign(game!, { phase: 'lastWords', queue: [{ id: 3, cause: 'wolf' }] });
    });
    await reopen(3, code);
    const covered = publicLook();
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
    await press(/^P2/);
    for (const leave of leaves) {
      leave();
      expect(publicLook()).toEqual(covered);
      await openTurn();
      expect(button(/^P2/).getAttribute('aria-pressed')).toBe('true');
    }
    await press('Xong');
    expect(find('Xong')).toBeNull();
    expect(seatOf(code, 3).sent).toEqual({ type: 'lastWords', shot: 2, heir: null });
  });

  it('keep the last words open after a refusal, which is hidden with the turn', async () => {
    const code = await startGame();
    await patchRoom(code, ({ game }) => {
      game!.players[3]!.alive = false;
      Object.assign(game!, { phase: 'lastWords', queue: [{ id: 3, cause: 'wolf' }] });
    });
    const { client } = await reopen(3, code);
    await openTurn();
    vi.spyOn(client, 'send').mockResolvedValue({ ok: false, error: 'cannotShoot' });
    await press('Xong');
    expect(pageText()).toContain('Bạn không được bắn.');
    await press('Che lại');
    expect(pageText()).not.toContain('bắn');
    expect(find('Mở lượt của tôi')).not.toBeNull();
  });

  it('show the night card by touch and keyboard, only while it is held', async () => {
    const code = await startGame();
    await reopen(4, code);
    const card = () => button(/Lá bài của|Phù thủy/);
    const isOpen = () => card().textContent!.includes('Phù thủy');
    const touch = () => fireEvent.pointerDown(card(), { button: 0 });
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
    for (const name of [OPEN, 'Che lại']) expect(find(name)).toBeNull();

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
    expect(held()).toContain('P1Xác nhận để xem kết quả');
    await press('Xác nhận');
    expect(actions(client)).toEqual(['inspect', 'night']);
    expect(pageText()).not.toContain('LÀ MA SÓI');
    expect(held()).toContain('P1LÀ MA SÓI');

    await press('Đổi lựa chọn');
    tap(/^P1/, /^P4/);
    expect(held()).toContain('P1LÀ MA SÓI');
    await press('Xác nhận');
    expect(actions(client)).toEqual(['inspect', 'night', 'night']);

    await stepEnds();
    expect(pageText()).toContain('Bước Phù thủy');
    expect(held()).toContain('P1LÀ MA SÓI');
  });

  it('do not check twice when only the confirmation failed, nor without a name', async () => {
    const code = await startGame();
    const { client } = await reopen(2, code);
    tap(/^P2/);
    expect(held()).toContain('P2: không tính');
    await press('Xác nhận');
    expect(actions(client)).toEqual(['night']);
    await press('Đổi lựa chọn');
    tap(/^P0/);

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
    expect(held()).toContain('P0Không phải Sói');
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
    const slots = () => heldParts('.nc-pair .nc-chip');
    expect(slots().filter((slot) => slot === 'chạm 1 tên')).toHaveLength(2 - names.length);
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
    expect(held()).toContain('Bắt buộc đổi: không chọn thì bốc ngẫu nhiên');
    expect(heldParts('.nc-tile')).toEqual(['Lá 1Ma sói', 'Lá 2Sói con']);
    expect(heldParts('.nc-tile.on')).toEqual([]);
    await press('Xác nhận');
    const choice = sentChoice(code, 5);
    const card = choice?.kind === 'thief' ? choice.card : null;
    expect(card).not.toBeNull();
    expect(heldParts('.nc-tile.on b')).toEqual([['Ma sói', 'Sói con'][card!]]);

    await press('Đổi lựa chọn');
    tap('Lá 1', 'Lá 2');
    await press('Xác nhận');
    expect(sentChoice(code, 5)).toEqual({ kind: 'thief', card: 1 });
  });

  it('of the Guard: a name that is not allowed does not count', async () => {
    const code = await startGame();
    await patchRoom(code, ({ game }) => (game!.lastGuarded = 4));
    await reopen(3, code);
    tap(/^P2/, /^P4/);
    expect(heldParts('.nc-big b')).toEqual(['P2']);
    expect(held()).toContain('Đêm trướcP4');
    expect(held()).toContain('P4: không tính');
    await press('Xác nhận');
    expect(sentChoice(code, 3)).toEqual({ kind: 'guard', target: 2 });
  });

  it('of a pack: who has not chosen, no bite, disagreement and the tie rule of the room', async () => {
    const code = await startGame(undefined, ['villager', 'werewolf', 'seer', 'wolfCub', 'witch', 'werewolf']);
    await patchRoom(code, (room) => {
      room.settings.wolfTie = 'none';
      room.game!.players[5]!.alive = false;
    });
    await reopen(1, code);
    expect(held()).toContain('Chưa chọnP3');
    tap(/^P3/, /^P0/);
    expect(held()).toContain('P3: không tính');
    await press('Xác nhận');
    expect(board()).toEqual(['P0*: Bạn']);
    expect(held()).not.toContain('chưa thống nhất');

    await sendAs(3, code, { type: 'night', choice: { kind: 'wolf', targets: [] } });
    expect(board()).toEqual(['P0*: Bạn', 'Không cắn: P3']);
    expect(held()).toContain('Bầy chưa thống nhất');
    expect(held()).not.toMatch(/Chưa chọn|Hòa/);

    await sendAs(3, code, { type: 'night', choice: { kind: 'wolf', targets: [2] } });
    expect(held()).toContain('Hòa: không cắn ai trong nhóm hòa');
    // While the choice is changed, the old vote still counts.
    await press('Đổi lựa chọn');
    tap(/^P2/);
    expect(board()).toEqual(['P0*: Bạn', 'P2*: (Bạn) P3']);
    await press('Xác nhận');
    expect(board()).toEqual(['P2*: Bạn P3']);
    expect(held()).not.toMatch(/chưa thống nhất|Hòa/);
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
    const tiles = () => heldParts('.nc-tile');
    expect(tiles()).toEqual(['① Trăng =  Cứukhông', '② Sao =  Độckhông']);
    tap(/^P1/, /^P2/);
    expect(lit()).toEqual(['P2']);
    expect(tiles()[1]).toBe('② Sao =  ĐộcBật Sao để tính');
    await press('Xác nhận');
    expect(sentChoice(code, 4)).toEqual({ kind: 'witch', heal: null, poison: null });

    await press('Đổi lựa chọn');
    tap(/^① Trăng/, /^② Sao/);
    expect(tiles()).toEqual(['① Trăng =  CứuP5', '② Sao =  ĐộcP2']);
    tap(/^P4/);
    expect(tiles()[1]).toBe('② Sao =  Độcchạm 1 tên');
    expect(held()).toContain('P4: không tính');
    tap(/^P2/);
    const before = client.sent.length;
    await press('Xác nhận');
    expect(client.sent.slice(before)).toMatchObject([
      { op: 'act', action: { type: 'night', choice: { kind: 'witch', heal: 5, poison: 2 } } },
    ]);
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

  it('allow one potion per night when the room says so, with the same lights for every role', async () => {
    const code = await witchStep(false);
    for (const seat of [4, 0]) {
      await reopen(seat, code);
      tap(/^P2/, /^① Trăng/);
      expect(lit()).toEqual(['① Trăng  •', 'P2']);
      tap(/^② Sao/);
      expect(lit()).toEqual(['② Sao', 'P2']);
      tap(/^① Trăng/);
      expect(lit()).toEqual(['① Trăng  •', 'P2']);
      if (seat === 4) expect(held()).toContain('Mỗi đêm 1 bình');
      await press('Xác nhận');
    }
    expect(sentChoice(code, 4)).toEqual({ kind: 'witch', heal: 5, poison: null });
  });
});

describe('what the Seer learned last night', () => {
  const LINE = 'Đêm qua soi: P1 LÀ MA SÓI.';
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
      // Takes the place of the role description.
      expect(held()).not.toContain(ROLES.seer.description);
      if (phase !== 'vote') await next(code);
    }
    await toNight2(code);
    expect(held()).toMatch(/^Tiên tri.*Chạm 1 tên để soi/);
    expect(held()).not.toContain('P1');
    await stepEnds();
    expect(held()).toContain('Đêm yên tĩnh');
    await stepEnds();
    expect(viewOf(code).game!.phase).toBe('dawn');
    expect(held()).toContain(ROLES.seer.description);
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
    expect(heading()).toBe('Bạn đã bị loại');
    await stepEnds();
    await stepEnds();
    expect(viewOf(code).game!).toMatchObject({ phase: 'dawn', night: 2 });
    expect(held()).toContain(ROLES.seer.description);
    expect(held()).not.toContain('soi:');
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
      expect(held()).not.toContain('soi:');
      expect(held()).toContain(ROLES[DEAL[seat]!].description);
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
    await press('Xác nhận');
    await wait(60);
    await wait(60);
    expect(heading()).toBe('Trời sáng');
    expect(held()).toContain(LINE);
  });
});

describe('night turn logic', () => {
  const wolf = { kind: 'wolf', targets: [0, 2, 3], pack: [1], current: [], isNew: false } as const;
  const task = (limit: 0 | 1 | 2) => ({ ...wolf, targets: [...wolf.targets], pack: [1], current: [], limit });

  it('keeps the newest names and toggles the symbols', () => {
    const two = tapName(tapName(tapName(NO_TAPS, 1, 2), 2, 2), 3, 2);
    expect(two.picks).toEqual([2, 3]);
    expect(tapName(two, 2, 2).picks).toEqual([3]);
    expect(tapName(two, 4, 1).picks).toEqual([4]);
    expect([1, 2, 3].map((n) => Array.from({ length: n }).reduce<typeof NO_TAPS>((taps) => tapMoon(taps, true), NO_TAPS).moon)).toEqual([1, 2, 0]);
    expect(tapMoon(tapStar(NO_TAPS, true), true)).toMatchObject({ moon: 1, star: true });
    expect(tapMoon(tapStar(NO_TAPS, false), false)).toMatchObject({ moon: 1, star: false });
    expect(tapStar(tapMoon(two, false), false)).toEqual({ ...two, moon: 0, star: true });
    expect(tapCard(tapCard(NO_TAPS, 0), 1).card).toBe(1);
    expect(tapCard(tapCard(NO_TAPS, 1), 1).card).toBeNull();
  });

  it('drops invalid names before the newest one counts', () => {
    const taps = { ...NO_TAPS, picks: [2, 1] };
    expect(readTurn(task(1), taps)).toEqual({ choice: { kind: 'wolf', targets: [2] }, inspect: null, ignored: [1] });
    expect(readTurn(task(0), taps).choice).toEqual({ kind: 'wolf', targets: [] });
    expect(readTurn(task(2), { ...NO_TAPS, picks: [3, 0] }).choice).toEqual({ kind: 'wolf', targets: [3, 0] });
    const stored: NightChoice = { kind: 'wolf', targets: [3] };
    expect(readTurn(task(1), null, stored).choice).toEqual(stored);
    expect(readTurn(task(1), NO_TAPS, stored).choice).toEqual({ kind: 'wolf', targets: [] });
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
    const vote = (by: number, ...targets: number[]) => ({ by, targets });
    expect(readPack([], [2], 1, [], 1)).toEqual({ rows: [], tied: [], waiting: [2], disagree: false });
    expect(readPack([vote(1, 5, 6), vote(2, 6, 5)], [2, 3], 1, [5, 6], 2)).toMatchObject({ tied: [], waiting: [3], disagree: false });
    expect(readPack([vote(1, 5), vote(2)], [2], 1, [5], 1).disagree).toBe(true);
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
  const NO_CLOCK = 'Đêm này đợi mọi người chọn xong, không đếm ngược.';
  const WITCH = 'Đêm 1 · Bước Phù thủy';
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
    if (seed === 1) fireEvent.click(screen.getByLabelText('Đêm đợi mọi người chọn xong'));
    await press('Bắt đầu ván');
    await press('Người chơi');
    expect(screen.getByRole('dialog').textContent).toContain('Máy 5MáySống');
    expect(screen.getByRole('dialog').textContent).not.toContain('Mất kết nối');
    await press('Đóng');

    const tiles = () => [...document.querySelectorAll<HTMLButtonElement>('main .grid:not(.options) button:not(:disabled)')];
    for (let turn = 0; !pageText().includes('Toàn bộ vai được lật'); turn++) {
      expect(turn, pageText()).toBeLessThan(300);
      const onward = ['Người chết nói lời cuối', 'Bỏ phiếu ngay', 'Bầu lại', 'Tiếp tục'].find((name) => find(name));
      if (find('Mở lượt của tôi') || find('Xác nhận')) {
        if (find('Mở lượt của tôi')) await openTurn();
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
