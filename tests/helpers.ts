import type { Room } from '../server/room';
import type { RoomStore } from '../server/store';
import { toNode } from '../server/views';
import type { RoomNode } from '../server/views';
import type { Rng } from '../src/engine';

/** mulberry32: small deterministic generator for repeatable games. */
export function seededRng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * In-memory stand-in for the Realtime Database. Stores the same nodes as JSON text, so that
 * nothing can be shared by reference, and checks etags like the real one.
 */
export class MemoryStore implements RoomStore {
  readonly nodes = new Map<string, string>();
  readonly presence = new Map<string, Record<string, true | number>>();
  /** The next writes that fail as if somebody else had been faster. */
  forcedConflicts = 0;
  writes = 0;
  private readonly etags = new Map<string, number>();
  private readonly watchers = new Set<() => void>();

  node(code: string): RoomNode | null {
    const text = this.nodes.get(code);
    return text === undefined ? null : (JSON.parse(text) as RoomNode);
  }

  watch(listener: () => void): () => void {
    this.watchers.add(listener);
    return () => void this.watchers.delete(listener);
  }

  setPresence(code: string, pid: string, value: true | number): void {
    this.presence.set(code, { ...this.presence.get(code), [pid]: value });
    this.changed();
  }

  async load(code: string) {
    const node = this.node(code);
    return { room: node && (JSON.parse(node.server) as Room), etag: this.etag(code) };
  }

  async save(room: Room, etag: string) {
    return this.write(room.code, etag, () => this.nodes.set(room.code, JSON.stringify(toNode(room))));
  }

  async remove(code: string, etag: string) {
    return this.write(code, etag, () => this.nodes.delete(code));
  }

  async offlineSince(code: string) {
    const presence = this.presence.get(code);
    return (pid: string) => {
      const value = presence?.[pid] ?? 0;
      return value === true ? null : value;
    };
  }

  async purge(before: number) {
    for (const code of [...this.nodes.keys()]) {
      if (this.node(code)!.createdAt <= before) this.nodes.delete(code);
    }
  }

  private etag(code: string): string {
    return String(this.etags.get(code) ?? 'null_etag');
  }

  private write(code: string, etag: string, change: () => void): boolean {
    if (this.forcedConflicts > 0) {
      this.forcedConflicts -= 1;
      return false;
    }
    if (etag !== this.etag(code)) return false;
    change();
    this.writes += 1;
    this.etags.set(code, this.writes);
    this.changed();
    return true;
  }

  private changed(): void {
    for (const listener of [...this.watchers]) listener();
  }
}
