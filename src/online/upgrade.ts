import { rolesInGame, suggestRoles } from '../engine';
import type { HouseRules, PublicView } from '../engine';
import type { RoomView, SeatView } from './protocol';

/*
 * Rooms live for a day, so the app may read data that an older version stored. The types describe
 * the current version; here the fields that were added later may still be missing.
 */

/** Before the Mayor became an option, every game had one. */
export function upgradeRules(rules: HouseRules, running: boolean): HouseRules {
  return { ...rules, mayor: rules.mayor ?? running };
}

export function upgradeRoomView(room: RoomView): RoomView {
  const { players, stepStartedAt, pausedLeft } = room;
  const settings = { ...room.settings, rules: upgradeRules(room.settings.rules, room.stage === 'game') };
  const game: PublicView | null = room.game && {
    ...room.game,
    roles: room.game.roles ?? rolesInGame(settings.counts ?? suggestRoles(players.length)),
    rules: room.game.rules ?? settings.rules,
  };
  return { ...room, settings, game, pausedAt: room.pausedAt ?? (pausedLeft === null ? null : stepStartedAt) };
}

export function upgradeSeat(seat: SeatView): SeatView {
  return seat.kicked ? seat : { ...seat, control: seat.control ?? null };
}
