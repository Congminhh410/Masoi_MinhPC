import { resultStage, rolesInGame, suggestRoles, upgradeRules } from '../engine';
import type { PrivateView, PublicView } from '../engine';
import { pidAvatar } from './protocol';
import type { RoomSettings, RoomView, SeatView } from './protocol';

/*
 * Rooms live for a day, so the app may read data that an older version stored. The types describe
 * the current version; here the fields that were added later may still be missing.
 */

export function upgradeSettings(settings: RoomSettings, running: boolean): RoomSettings {
  return {
    ...settings,
    rules: upgradeRules(settings.rules, running),
    nightWaitsForAll: settings.nightWaitsForAll ?? false,
    showNightLabels: settings.showNightLabels ?? true,
  };
}

export function upgradeRoomView(room: RoomView): RoomView {
  const { stepStartedAt, pausedLeft } = room;
  const players = room.players.map((player) => ({
    ...player,
    bot: player.bot ?? false,
    avatarId: player.avatarId ?? pidAvatar(player.pid),
    version: player.version ?? null,
  }));
  const settings = upgradeSettings(room.settings, room.stage === 'game');
  const { game: old } = room;
  const game: PublicView | null = old && {
    ...old,
    roles: old.roles ?? rolesInGame(settings.counts ?? suggestRoles(players.length)),
    rules: old.rules ? upgradeRules(old.rules, true) : settings.rules,
    mayorDouble: old.mayorDouble ?? old.players.some((player) => player.isMayor),
    announcement: old.announcement && { deaths: old.announcement.deaths, mayorLost: old.announcement.mayorLost ?? false },
    trial: old.trial ?? null,
    result: old.result && {
      ...old.result,
      stage: resultStage(old.result),
      verdict: old.result.verdict ?? null,
      mayorLost: old.result.mayorLost ?? false,
    },
    ending: old.ending && {
      ...old.ending,
      last: old.ending.last ?? null,
      players: old.ending.players.map((player) => ({ ...player, cause: player.cause ?? null, won: player.won ?? false })),
    },
  };
  return {
    ...room,
    players,
    settings,
    game,
    pausedAt: room.pausedAt ?? (pausedLeft === null ? null : stepStartedAt),
    lastGame: room.lastGame ?? null,
  };
}

function upgradeView(view: PrivateView): PrivateView {
  if (view.kind !== 'night' || view.task.kind !== 'wolf') return view;
  const { task } = view;
  return { ...view, task: { ...task, cubDied: task.cubDied ?? (task.limit === 2 || (task.cubLost ?? false)) } };
}

export function upgradeSeat(seat: SeatView): SeatView {
  if (seat.kicked || seat.claim) return seat;
  // Last words used to be a private turn.
  const isOldTurn = (value: { kind: string } | { type: string } | null) =>
    value !== null && ('kind' in value ? value.kind : value.type) === 'lastWords';
  return {
    ...seat,
    order: seat.order ?? null,
    view: isOldTurn(seat.view) ? { kind: 'none' } : upgradeView(seat.view),
    sent: isOldTurn(seat.sent) ? null : seat.sent,
    packVotes: seat.packVotes && seat.packVotes.map((vote) => ({ ...vote, confirmed: vote.confirmed ?? true })),
    control: seat.control ?? null,
    pack: seat.pack ?? null,
    claims: seat.claims ?? [],
  };
}
