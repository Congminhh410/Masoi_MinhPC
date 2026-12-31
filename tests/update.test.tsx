// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDevRoom } from '../server/devRoom';
import { App } from '../src/App';
import type { RoomClient } from '../src/online/client';
import type { RoomRequest } from '../src/online/protocol';
import { savedRoom } from '../src/online/savedRoom';
import { page } from '../src/pwa';
import { UpdateProvider } from '../src/ui/Update';
import { OnlineApp } from '../src/ui/online/OnlineApp';
import type { OnlineStart } from '../src/ui/online/OnlineApp';
import { versionText } from '../src/version';
import { seededRng } from './helpers';

/** Tests run without a build, so the version is given here. */
const OWN = '20270101-010000';
const NEXT = '20270102-030405';
vi.mock('../src/version', async (original) => ({ ...(await original<typeof import('../src/version')>()), APP_VERSION: '20270101-010000' }));

const VEIL = 'Đang cập nhật bản mới…';
const WAITING = 'Có bản mới. Sẽ tự cập nhật ở trang chủ hoặc sảnh chờ.';
const TRIED_KEY = 'ma-soi.update';
const VEIL_MS = 1500;
const CHECK_MS = 2 * 60_000;
const TAP_GUARD = 400;

let deployed: () => Response;
let reload: ReturnType<typeof vi.spyOn>;
const checks = vi.fn();

const deploy = (version: string) => (deployed = () => new Response(JSON.stringify({ version })));
const reloads = () => reload.mock.calls.length;
const pageText = () => document.body.textContent!;
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
async function press(name: string | RegExp) {
  await wait(TAP_GUARD);
  fireEvent.click(screen.getByRole('button', { name }));
  await wait(0);
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  sessionStorage.clear();
  deploy(OWN);
  checks.mockClear();
  vi.stubGlobal('fetch', async (url: string, options: unknown) => {
    checks(url, options);
    return deployed();
  });
  reload = vi.spyOn(page, 'reload').mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, 'serviceWorker');
});

/** A new service worker that is installed and waits. */
function waitingWorker() {
  const container = new EventTarget();
  const worker = Object.assign(new EventTarget(), { state: 'installed', postMessage: vi.fn() });
  const registration = { active: {}, waiting: worker, installing: null, update: vi.fn(async () => undefined) };
  Object.assign(container, { register: async () => registration, getRegistration: async () => registration });
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: container });
  return { worker, takeOver: () => act(async () => void container.dispatchEvent(new Event('controllerchange'))) };
}

describe('a new version on the home screen', () => {
  it('starts by itself: a short notice, the waiting service worker, then one reload', async () => {
    const { worker, takeOver } = waitingWorker();
    deploy(NEXT);
    render(<App />);
    await wait(0);
    expect(checks).toHaveBeenCalledWith('/version.json', { cache: 'no-store' });
    expect(pageText()).toContain(VEIL);
    expect(worker.postMessage).not.toHaveBeenCalled();
    await wait(VEIL_MS);
    expect(worker.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
    expect(reloads()).toBe(0);
    await takeOver();
    await takeOver();
    await wait(20_000);
    expect(reloads()).toBe(1);
  });

  it('reloads without a service worker, and when the service worker does not answer', async () => {
    deploy(NEXT);
    render(<App />);
    await wait(0);
    await wait(VEIL_MS);
    expect(reloads()).toBe(1);

    cleanup();
    sessionStorage.clear();
    reload.mockClear();
    waitingWorker();
    render(<App />);
    await wait(0);
    await wait(VEIL_MS);
    expect(reloads()).toBe(0);
    await wait(10_000);
    expect(reloads()).toBe(1);
  });

  it.each<[string, () => Response]>([
    ['the same version', () => new Response(JSON.stringify({ version: OWN }))],
    ['a page instead of the file', () => new Response('<!doctype html>')],
    ['another text', () => new Response(JSON.stringify({ version: 'latest' }))],
    ['no version', () => new Response('{}')],
    ['no connection', () => { throw new TypeError('offline'); }],
  ])('does nothing for %s', async (_, reply) => {
    deployed = reply;
    render(<App />);
    await wait(3 * CHECK_MS);
    expect(checks.mock.calls.length).toBeGreaterThan(2);
    expect(pageText()).not.toContain(VEIL);
    expect(reloads()).toBe(0);
  });

  it('looks again every two minutes and whenever the app comes back', async () => {
    render(<App />);
    await wait(0);
    checks.mockClear();
    await wait(CHECK_MS);
    expect(checks).toHaveBeenCalledTimes(1);
    deploy(NEXT);
    fireEvent(document, new Event('visibilitychange'));
    await wait(0);
    expect(checks).toHaveBeenCalledTimes(2);
    expect(pageText()).toContain(VEIL);
  });

  it('does not reload in a loop when the reload brought the old files again', async () => {
    sessionStorage.setItem(TRIED_KEY, JSON.stringify({ version: NEXT, at: Date.now() }));
    deploy(NEXT);
    render(<App />);
    await wait(2 * CHECK_MS);
    expect(reloads()).toBe(0);
    expect(pageText()).not.toContain(VEIL);
    await wait(CHECK_MS);
    await wait(VEIL_MS);
    expect(reloads()).toBe(1);
  });

  it('never reloads where that cannot be remembered', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    deploy(NEXT);
    render(<App />);
    await wait(4 * CHECK_MS);
    expect(reloads()).toBe(0);
  });

  it('says once that it is there, after the reload', async () => {
    sessionStorage.setItem(TRIED_KEY, JSON.stringify({ version: OWN, at: Date.now() }));
    render(
      <UpdateProvider>
        <OnlineApp start={{ screen: 'create' }} connect={async () => devClient('host')} onExit={() => undefined} />
      </UpdateProvider>,
    );
    await wait(0);
    expect(pageText()).toContain('Đã cập nhật bản mới.');
    expect(sessionStorage.getItem(TRIED_KEY)).toBeNull();
    await wait(6000);
    expect(pageText()).not.toContain('Đã cập nhật bản mới.');
  });

  it('waits while a game on one device is set up', async () => {
    render(<App />);
    await wait(0);
    await press('Ván mới');
    deploy(NEXT);
    await wait(CHECK_MS + 20_000);
    expect(pageText()).not.toContain(VEIL);
    expect(reloads()).toBe(0);
  });
});

let room: ReturnType<typeof createDevRoom>;
function devClient(uid: string): RoomClient {
  return {
    send: (request) => room.post(uid, request),
    watch(code, listener) {
      listener.onConnected(true);
      listener.onClockOffset(0);
      return room.watch(uid, code, (update) => {
        listener.onSeat(update.seat);
        if (!update.room) return;
        listener.onRoom(update.room);
        listener.onPresence(update.presence);
      });
    },
  };
}

describe('a new version in a room', () => {
  const show = async (uid: string, start: OnlineStart) => {
    cleanup();
    const client = devClient(uid);
    const connect = async () => client;
    render(
      <UpdateProvider>
        <OnlineApp start={start} connect={connect} onExit={() => undefined} />
      </UpdateProvider>,
    );
    await wait(0);
  };
  /** A room with bots, where the host is in the lobby. */
  async function lobby(): Promise<string> {
    room = createDevRoom(seededRng(4));
    await show('host', { screen: 'create' });
    fireEvent.change(screen.getByLabelText('Tên của bạn'), { target: { value: 'An' } });
    await press('Tạo phòng');
    const code = savedRoom()!;
    await act(async () => void (await room.post('host', { op: 'bots', code, count: 5 } satisfies RoomRequest)));
    await wait(0);
    return code;
  }

  it('waits for the end of the game: a short note, a dot on the menu, and the reload in the lobby', async () => {
    await lobby();
    await press('Tiếp: chia roles');
    await press('Bắt đầu ván');
    expect(pageText()).toContain('Đêm 1');
    deploy(NEXT);
    await wait(CHECK_MS);
    expect(pageText()).toContain(WAITING);
    await wait(6000);
    expect(pageText()).not.toContain(WAITING);
    expect(screen.getByRole('button', { name: 'Menu' }).className).toContain('dot');
    await press('Menu');
    expect(pageText()).toContain(WAITING);
    expect(pageText()).toContain(`Phiên bản ${versionText(OWN)}`);
    await wait(2 * CHECK_MS);
    expect(reloads()).toBe(0);

    await press('↺ Chơi lại');
    await press('Chơi lại');
    expect(pageText()).toContain(VEIL);
    await wait(VEIL_MS);
    expect(reloads()).toBe(1);
  });

  it('leaves somebody alone who is typing a name', async () => {
    room = createDevRoom(seededRng(4));
    await show('host', { screen: 'create' });
    deploy(NEXT);
    await wait(CHECK_MS);
    // No game runs here.
    expect(pageText()).toContain(WAITING);
    expect(pageText()).not.toContain('sau ván này');
    await wait(20_000);
    expect(reloads()).toBe(0);
  });

  it('is told to the room, so that the host starts only with one version', async () => {
    const code = await lobby();
    await act(async () => {
      expect(await room.post('guest', { op: 'join', code, name: 'Lan' })).toEqual({ ok: true });
      expect(await room.post('guest', { op: 'hello', code, version: NEXT })).toEqual({ ok: true });
    });
    await wait(100);
    // The host is the one with the old app.
    expect(pageText()).toContain('Bản cũ');
    await press('Tiếp: chia roles');
    expect(pageText()).toContain('Chưa bắt đầu được: An đang dùng bản cũ.');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Bắt đầu ván' }).disabled).toBe(true);
  });

  it('is looked for at once in the lobby: on the way in, and when another phone comes with a newer app', async () => {
    const code = await lobby();
    await room.post('guest', { op: 'join', code, name: 'Lan' });
    await room.post('guest', { op: 'hello', code, version: OWN });
    await wait(100);
    checks.mockClear();
    await wait(1000);
    expect(checks).not.toHaveBeenCalled();
    deploy(NEXT);
    await act(async () => void (await room.post('guest', { op: 'hello', code, version: NEXT })));
    await wait(100);
    expect(checks).toHaveBeenCalledTimes(1);
    expect(pageText()).toContain(VEIL);
    await wait(VEIL_MS);
    expect(reloads()).toBe(1);

    // The way back from a game.
    cleanup();
    sessionStorage.clear();
    deploy(OWN);
    await act(async () => {
      await room.post('guest', { op: 'hello', code, version: OWN });
      await room.post('guest', { op: 'leave', code });
    });
    await show('host', { screen: 'room', code });
    await wait(100);
    await press('Tiếp: chia roles');
    await press('Bắt đầu ván');
    expect(pageText()).toContain('Đêm 1');
    checks.mockClear();
    deploy(NEXT);
    await press('Menu');
    await press('↺ Chơi lại');
    await press('Chơi lại');
    expect(checks).toHaveBeenCalledTimes(1);
    expect(pageText()).toContain(VEIL);
  });

  it('shows the time of the build as the version', () => {
    expect(versionText(OWN)).toBe('2027.01.01 · 010000');
    expect(versionText('dev')).toBe('chạy thử');
  });
});
