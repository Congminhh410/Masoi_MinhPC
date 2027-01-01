import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDevRoom } from '../server/devRoom';
import type { DevUpdate } from '../server/devRoom';
import { defaultRules, defaultTimers } from '../src/engine';
import type { RoleId } from '../src/engine';
import type { RoomRequest, RoomSettings, SeatState } from '../src/online/protocol';
import { seededRng } from './helpers';

const SETTINGS: RoomSettings = {
  counts: null,
  rules: defaultRules(),
  timers: defaultTimers(),
  wolfTie: 'random',
  continueWithoutHost: false,
  keepAwake: true,
  nightWaitsForAll: false,
  showNightLabels: true,
};

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/** The host in one tab, a guest in another, and enough bots to start. */
async function open() {
  const { post, watch } = createDevRoom(seededRng(4));
  const reply = await post('host', { op: 'create', name: 'Minh' });
  if (!reply.ok) throw new Error(reply.error);
  const code = reply.code!;
  const ok = async (uid: string, body: RoomRequest, role?: string) => expect(await post(uid, body, role)).toEqual({ ok: true });
  await ok('guest', { op: 'join', code, name: 'Lan' });
  await ok('host', { op: 'bots', code, count: 6 });
  const seen: Record<string, DevUpdate[]> = {};
  const page = (uid: string) => watch(uid, code, (update) => (seen[uid] ??= []).push(update));
  const last = (uid: string) => seen[uid]!.at(-1)!;
  return { code, ok, page, last, seen };
}

describe('the local playtest', () => {
  it.each(['werewolf', 'seer', 'witch', 'villager'] as RoleId[])('deals the wanted role to the host: %s', async (role) => {
    const { code, ok, page, last, seen } = await open();
    for (const uid of ['host', 'guest', 'stranger']) page(uid);
    vi.runAllTimers();
    const before = seen.host!.length;
    await ok('host', { op: 'start', code, settings: SETTINGS }, role);
    vi.runAllTimers();

    // The deals that were thrown away are never shown.
    expect(seen.host).toHaveLength(before + 1);
    const [host, guest] = [last('host'), last('guest')];
    expect(host.room).toMatchObject({ stage: 'game', game: { phase: 'night', night: 1 } });
    expect(host.seat).toMatchObject({ seat: 0, role, step: host.room!.step });
    expect(guest.seat).toMatchObject({ seat: 1, step: host.room!.step });
    expect(guest.room).toEqual(host.room);
    expect((guest.seat as SeatState).control).toBeNull();
    expect(last('stranger')).toMatchObject({ seat: null, room: null });
  });

  it('gives up on a role that is not in the game', async () => {
    const { code, ok, page, last } = await open();
    page('host');
    await ok('host', { op: 'start', code, settings: SETTINGS }, 'pilot');
    vi.runAllTimers();
    expect(last('host').room!.stage).toBe('game');
  });

  it('shows a page that asks for a seat nothing but its own request, and leaves the player offline', async () => {
    const { code, ok, page, last, seen } = await open();
    page('host');
    const close = page('guest');
    await ok('host', { op: 'start', code, settings: SETTINGS });
    vi.runAllTimers();
    close();
    vi.runAllTimers();
    const gone = last('host').presence;
    expect(gone).toMatchObject({ p2: expect.any(Number) });
    page('new-phone');
    await ok('new-phone', { op: 'claim', code, pid: 'p2' });
    vi.runAllTimers();
    for (const update of seen['new-phone']!) expect(update).toMatchObject({ room: null });
    expect(last('new-phone').seat).toMatchObject({ claim: 'waiting', name: 'Lan' });
    expect(last('host').presence).toEqual(gone);

    await ok('host', { op: 'answer', code, claim: 1, approve: true });
    vi.runAllTimers();
    expect(last('new-phone')).toMatchObject({ seat: { pid: 'p2', seat: 1 }, room: { stage: 'game' }, presence: { p2: true } });
  });

  it('reports a player as gone when the last page is closed, not at a reload', async () => {
    const { page, last } = await open();
    page('host');
    const closeOld = page('guest');
    vi.runAllTimers();
    expect(last('host').presence).toEqual({ p1: true, p2: true });
    const closeNew = page('guest');
    vi.runAllTimers();
    closeOld();
    vi.runAllTimers();
    expect(last('host').presence).toEqual({ p1: true, p2: true });
    closeNew();
    vi.runAllTimers();
    expect(last('host').presence).toEqual({ p1: true, p2: Date.now() });
  });
});
