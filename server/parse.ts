import { MAX_PLAYERS, ROLE_IDS, defaultRules, defaultTimers } from '../src/engine';
import type { HouseRules, NightChoice, PlayerId, RoleCounts, Timers } from '../src/engine';
import { AVATAR_COUNT, CODE_LENGTH, VERSION_FORMAT } from '../src/online/protocol';
import type { RoomRequest, RoomSettings, SeatAction } from '../src/online/protocol';

class BadRequest extends Error {}

type Fields = Record<string, unknown>;

/** Exactly these keys: the engine trusts the shape of its input. */
function fields(value: unknown, keys: string[]): Fields {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new BadRequest();
  const own = Object.keys(value);
  if (own.length !== keys.length || !keys.every((key) => Object.hasOwn(value, key))) throw new BadRequest();
  return value as Fields;
}

function integer(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) throw new BadRequest();
  return value;
}

function boolean(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new BadRequest();
  return value;
}

function oneOf<T>(value: unknown, allowed: readonly T[]): T {
  if (!allowed.includes(value as T)) throw new BadRequest();
  return value as T;
}

function text(value: unknown, maxLength: number): string {
  if (typeof value !== 'string' || value.length > maxLength) throw new BadRequest();
  return value;
}

const player = (value: unknown): PlayerId => integer(value, 0, MAX_PLAYERS - 1);
const playerOrNull = (value: unknown): PlayerId | null => (value === null ? null : player(value));

function parseCode(value: unknown): string {
  const code = text(value, 20).trim().toUpperCase();
  // Also keeps the code safe inside a database path.
  if (code.length !== CODE_LENGTH || !/^[A-Z0-9]+$/.test(code)) throw new BadRequest();
  return code;
}

function parseBites(value: unknown): PlayerId[] {
  if (!Array.isArray(value) || value.length > 2) throw new BadRequest();
  return value.map(player);
}

function parseChoice(value: unknown): NightChoice {
  const kind = typeof value === 'object' && value !== null ? (value as Fields).kind : undefined;
  switch (kind) {
    case 'idle':
    case 'seer':
      fields(value, ['kind']);
      return { kind };
    case 'thief':
      return { kind, card: oneOf(fields(value, ['kind', 'card']).card, [0, 1, null] as const) };
    case 'cupid': {
      const { pair } = fields(value, ['kind', 'pair']);
      if (!Array.isArray(pair) || pair.length !== 2) throw new BadRequest();
      return { kind, pair: [player(pair[0]), player(pair[1])] };
    }
    case 'guard':
    case 'hunter':
      return { kind, target: playerOrNull(fields(value, ['kind', 'target']).target) };
    case 'wolf':
      return { kind, targets: parseBites(fields(value, ['kind', 'targets']).targets) };
    case 'witch': {
      const { heal, poison } = fields(value, ['kind', 'heal', 'poison']);
      return { kind, heal: playerOrNull(heal), poison: playerOrNull(poison) };
    }
    default:
      throw new BadRequest();
  }
}

function parseAction(value: unknown): SeatAction {
  const type = typeof value === 'object' && value !== null ? (value as Fields).type : undefined;
  switch (type) {
    case 'inspect':
      return { type, target: player(fields(value, ['type', 'target']).target) };
    case 'night':
      return { type, choice: parseChoice(fields(value, ['type', 'choice']).choice) };
    case 'wolfPick': {
      const { targets } = fields(value, ['type', 'targets']);
      return { type, targets: targets === null ? null : parseBites(targets) };
    }
    case 'heir':
    case 'ballot':
      return { type, target: playerOrNull(fields(value, ['type', 'target']).target) };
    case 'judge':
      return { type, vote: oneOf(fields(value, ['type', 'vote']).vote, ['live', 'die', 'skip'] as const) };
    default:
      throw new BadRequest();
  }
}

const RULES: { [K in keyof HouseRules]: readonly HouseRules[K][] } = {
  mayor: [true, false],
  guardSelf: [true, false],
  guardNoRepeat: [true, false],
  witchHideVictim: [true, false],
  witchSkipEmpty: [true, false],
  witchSelfHeal: ['off', 'first', 'always'],
  witchBothPotions: [true, false],
  fool: ['noVote', 'noMayor', 'win'],
  tanner: ['end', 'side'],
  elderArmour: [1, 2],
  hunterAlwaysShoots: [true, false],
  hunterLynch: [true, false],
  nightLastWords: [true, false],
  mayorSuccessor: [true, false],
  wolfWin: ['parity', 'wipe'],
  wolfBiteWolf: [true, false],
  wolfMustBite: [true, false],
  diseasedCub: ['block', 'cubOnly'],
};

/** An app that was opened before `key` became an option does not send it: `value` counts then. */
function withOption(options: unknown, key: string, value: unknown): unknown {
  return typeof options === 'object' && options !== null && !Object.hasOwn(options, key) ? { ...options, [key]: value } : options;
}

const LATER_RULES: (keyof HouseRules)[] = [
  'mayor',
  'hunterLynch',
  'nightLastWords',
  'mayorSuccessor',
  'wolfBiteWolf',
  'wolfMustBite',
  'diseasedCub',
];

function withLaterRules(rules: unknown): unknown {
  const defaults = defaultRules();
  return LATER_RULES.reduce((all, key) => withOption(all, key, defaults[key]), rules);
}

function parseSettings(value: unknown): RoomSettings {
  const keys = ['counts', 'rules', 'timers', 'wolfTie', 'continueWithoutHost', 'keepAwake', 'nightWaitsForAll', 'showNightLabels'];
  const all = fields(withOption(withOption(value, 'nightWaitsForAll', false), 'showNightLabels', true), keys);
  const rules = fields(withLaterRules(all.rules), Object.keys(defaultRules()));
  for (const [key, allowed] of Object.entries(RULES)) oneOf<unknown>(rules[key], allowed);
  const timers = fields(all.timers, Object.keys(defaultTimers()));
  // The exact limits are checked by `validateSetup`, which can explain them.
  for (const seconds of Object.values(timers)) integer(seconds, 0, 3600);
  if (all.counts !== null) {
    for (const count of Object.values(fields(all.counts, ROLE_IDS))) integer(count, 0, MAX_PLAYERS);
  }
  return {
    counts: all.counts as RoleCounts | null,
    rules: rules as unknown as HouseRules,
    timers: timers as unknown as Timers,
    wolfTie: oneOf(all.wolfTie, ['random', 'none'] as const),
    continueWithoutHost: boolean(all.continueWithoutHost),
    keepAwake: boolean(all.keepAwake),
    nightWaitsForAll: boolean(all.nightWaitsForAll),
    showNightLabels: boolean(all.showNightLabels),
  };
}

/** An app of an older version sends no avatar. */
function parseAvatar(value: object): { avatarId?: number } {
  return 'avatarId' in value ? { avatarId: integer(value.avatarId, 0, AVATAR_COUNT - 1) } : {};
}

function parseVersion(value: unknown): string {
  const version = text(value, 20);
  if (!VERSION_FORMAT.test(version)) throw new BadRequest();
  return version;
}

function parse(value: unknown): RoomRequest {
  const op = typeof value === 'object' && value !== null ? (value as Fields).op : undefined;
  const read = (...keys: string[]) => {
    const all = fields(value, ['op', 'code', ...keys]);
    return { ...all, code: parseCode(all.code) } as Fields & { code: string };
  };
  const step = (all: Fields) => integer(all.step, 0, Number.MAX_SAFE_INTEGER);
  switch (op) {
    case 'create': {
      const avatar = parseAvatar(value as object);
      const all = fields(value, ['op', 'name', ...Object.keys(avatar)]);
      return { op, name: text(all.name, 200), ...avatar };
    }
    case 'join': {
      const avatar = parseAvatar(value as object);
      const all = read('name', ...Object.keys(avatar));
      return { op, code: all.code, name: text(all.name, 200), ...avatar };
    }
    case 'leave':
    case 'lookup':
    case 'unclaim':
      return { op, code: read().code };
    case 'hello': {
      const all = read('version');
      return { op, code: all.code, version: parseVersion(all.version) };
    }
    case 'answer': {
      const all = read('claim', 'approve');
      return { op, code: all.code, claim: integer(all.claim, 1, Number.MAX_SAFE_INTEGER), approve: boolean(all.approve) };
    }
    case 'claim':
    case 'kick': {
      const all = read('pid');
      return { op, code: all.code, pid: text(all.pid, 20) };
    }
    case 'settings': {
      const all = read('settings');
      return { op, code: all.code, settings: parseSettings(all.settings) };
    }
    case 'start': {
      const isNew = 'version' in (value as object);
      const all = read('settings', ...(isNew ? ['version'] : []));
      const version = isNew ? { version: parseVersion(all.version) } : {};
      return { op, code: all.code, settings: parseSettings(all.settings), ...version };
    }
    case 'bots': {
      const all = read('count');
      return { op, code: all.code, count: integer(all.count, 0, MAX_PLAYERS) };
    }
    case 'act': {
      const all = read('step', 'action');
      return { op, code: all.code, step: step(all), action: parseAction(all.action) };
    }
    case 'pause': {
      const all = read('step', 'paused');
      return { op, code: all.code, step: step(all), paused: boolean(all.paused) };
    }
    case 'next':
    case 'extend':
    case 'skip':
    case 'tick':
    case 'restart': {
      const all = read('step');
      return { op, code: all.code, step: step(all) };
    }
    default:
      throw new BadRequest();
  }
}

/** null: the body is not a valid request. */
export function parseRequest(value: unknown): RoomRequest | null {
  try {
    return parse(value);
  } catch (error) {
    if (error instanceof BadRequest) return null;
    throw error;
  }
}
