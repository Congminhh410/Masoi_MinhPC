import { EXTRA_SECONDS, ROLES } from '../engine';
import type {
  ActionError,
  DeathCause,
  LogEntry,
  NightRound,
  PlayerId,
  PollOutcome,
  PollResult,
  RoleId,
  SetupError,
  Team,
  Timers,
  Winner,
  WolfTie,
} from '../engine';
import type { RoomError } from '../online/protocol';

export const TEAM_NAMES: Record<Team, string> = {
  wolf: 'Phe Ma sói',
  village: 'Phe Dân làng',
  third: 'Phe độc lập',
  special: 'Đặc biệt',
};

const TIMER_NAMES: Record<keyof Timers, string> = {
  night: 'Mỗi lượt đêm',
  discussion: 'Thảo luận',
  vote: 'Bỏ phiếu mỗi người',
  fakeWait: 'Chờ giả',
};

const CAUSES: Record<DeathCause, string> = {
  wolf: 'bị Sói cắn',
  poison: 'trúng độc',
  lover: 'theo Cặp đôi',
  shot: 'bị Thợ săn bắn',
  lynch: 'bị treo cổ',
};

export const WINNER_TEXT: Record<Winner, string> = {
  village: 'Dân làng thắng',
  wolf: 'Ma sói thắng',
  lovers: 'Cặp đôi thắng',
  tanner: 'Kẻ chán đời thắng',
  fool: 'Thằng ngốc thắng',
  draw: 'Hòa: không còn ai sống',
};

const ERRORS: Record<ActionError, string> = {
  wrongPhase: 'Bước này đã qua.',
  wrongActor: 'Chưa đến lượt người này.',
  alreadySubmitted: 'Bạn đã xong lượt này rồi.',
  wrongAction: 'Bạn không làm được việc này.',
  badTarget: 'Không chọn được người này.',
  guardSelf: 'Luật nhóm không cho tự bảo vệ.',
  guardRepeat: 'Không được che một người 2 đêm liền.',
  alreadyInspected: 'Đêm nay bạn đã soi rồi.',
  thiefForced: 'Cả 2 lá dư là Sói: bắt buộc chọn 1 lá.',
  badPair: 'Hãy chọn 2 người khác nhau.',
  noHeal: 'Bình cứu đã dùng.',
  noPoison: 'Bình độc đã dùng.',
  noVictim: 'Đêm nay không có ai để cứu.',
  selfHeal: 'Luật nhóm không cho tự cứu lúc này.',
  onePotion: 'Mỗi đêm chỉ được dùng 1 bình.',
  cannotShoot: 'Bạn không được bắn.',
  heirRequired: 'Hãy chỉ định Thị trưởng mới.',
  loverVote: 'Không được bỏ phiếu treo người trong Cặp đôi của mình.',
};

export function errorText(error: ActionError): string {
  return ERRORS[error];
}

const ROOM_ERRORS: Record<RoomError | 'network', string> = {
  badRequest: 'Yêu cầu không hợp lệ. Hãy tải lại trang rồi thử lại.',
  unauthorized: 'Máy chủ không xác nhận được máy này. Hãy tải lại trang.',
  notConfigured: 'Máy chủ chưa được cấu hình chơi Online.',
  busy: 'Phòng đang bận. Hãy thử lại.',
  server: 'Máy chủ gặp lỗi. Hãy thử lại sau ít phút.',
  network: 'Không kết nối được máy chủ. Kiểm tra Wi-Fi hoặc 4G rồi thử lại.',
  notFound: 'Không tìm thấy phòng. Hãy kiểm tra lại mã.',
  badName: 'Hãy nhập tên của bạn, tối đa 16 ký tự.',
  nameTaken: 'Tên này đã có người dùng. Hãy chọn tên khác.',
  full: 'Phòng đã đầy (30/30 người).',
  started: 'Ván đã bắt đầu, không vào thêm được.',
  notHost: 'Chỉ chủ phòng làm được việc này.',
  staleStep: 'Bước này đã qua. Lựa chọn của bạn không được ghi.',
  tooEarly: 'Chưa sang bước tiếp được. Hãy thử lại sau ít giây.',
  paused: 'Ván đang tạm dừng. Hãy thử lại khi ván chạy tiếp.',
  badSetup: 'Thiết lập ván chưa hợp lệ.',
};

export function requestErrorText(error: RoomError | ActionError | 'network'): string {
  return error in ROOM_ERRORS ? ROOM_ERRORS[error as RoomError] : ERRORS[error as ActionError];
}

/** For the open night screen: a refused choice could name the role, so all of them read the same. */
export function privateErrorText(error: RoomError | ActionError | 'network'): string {
  return error in ROOM_ERRORS ? ROOM_ERRORS[error as RoomError] : 'Lựa chọn chưa được ghi. Hãy chọn lại rồi xác nhận.';
}

export function setupErrorText(error: SetupError): string {
  switch (error.code) {
    case 'playerCount':
      return 'Cần từ 4 đến 30 người chơi.';
    case 'emptyName':
      return 'Có người chơi chưa có tên.';
    case 'duplicateName':
      return 'Có tên bị trùng.';
    case 'cardSum': {
      const gap = error.players - error.cards;
      return `Có ${error.cards} lá bài cho ${error.players} người. ${gap > 0 ? `Thiếu ${gap}` : `Thừa ${-gap}`} lá.`;
    }
    case 'specialCount':
      return `Số lá ${ROLES[error.role].name} không hợp lệ.`;
    case 'noWolf':
      return 'Cần ít nhất 1 lá thuộc phe Ma sói.';
    case 'wolvesAlreadyWin':
      return 'Sói đã đủ thắng ngay từ đầu. Hãy giảm Sói.';
    case 'timerRange':
      return `Thời gian "${TIMER_NAMES[error.timer]}" nằm ngoài khoảng cho phép.`;
  }
}

export function formatLog({ key, params }: LogEntry, names: string[]): string {
  const name = (id: unknown) => names[id as PlayerId] ?? '?';
  const list = (ids: unknown) => (ids as PlayerId[]).map(name).join(', ');
  const role = (id: unknown) => ROLES[id as RoleId].name;
  switch (key) {
    case 'gameStarted':
      return `Bắt đầu ván mới với ${params.count} người.`;
    case 'spareCards':
      return `2 lá dư: ${(params.roles as string[]).map(role).join(', ')}.`;
    case 'thiefTook':
      return `${name(params.id)} (Ăn trộm) đổi thành ${role(params.role)}.`;
    case 'thiefKept':
      return `${name(params.id)} (Ăn trộm) giữ nguyên lá bài.`;
    case 'lovers':
      return `Cupid ghép đôi ${list(params.ids)}.`;
    case 'nightStarted':
      return `Đêm ${params.night} bắt đầu.`;
    case 'guarded':
      return `Bảo vệ che cho ${name(params.id)}.`;
    case 'wolvesChose':
      return `Bầy Sói chọn ${list(params.ids)}.`;
    case 'wolvesNone':
      return 'Bầy Sói không cắn ai.';
    case 'wolvesDouble':
      return 'Sói con đã chết: đêm nay bầy Sói được cắn 2 người.';
    case 'wolvesBlocked':
      return 'Bầy Sói đã cắn Người bệnh: đêm nay không cắn được ai.';
    case 'cursedTurned':
      return `${name(params.id)} (Kẻ bị nguyền) bị cắn và thành Ma sói.`;
    case 'apprenticeRose':
      return `${name(params.id)} (Tiên tri tập sự) lên thay Tiên tri.`;
    case 'inspected':
      return `Tiên tri soi ${name(params.id)}: ${params.isWolf ? 'là Ma sói' : 'không phải Sói'}.`;
    case 'healed':
      return `Phù thủy cứu ${name(params.id)}.`;
    case 'poisoned':
      return `Phù thủy đầu độc ${name(params.id)}.`;
    case 'armourUsed':
      return `Giáp của Già làng ${name(params.id)} đỡ được một lần cắn.`;
    case 'died':
      return `${name(params.id)} chết: ${CAUSES[params.cause as DeathCause]}.`;
    case 'dawnDeaths':
      return `Sáng ngày ${params.day}: ${list(params.ids)} đã chết.`;
    case 'dawnPeace':
      return `Sáng ngày ${params.day}: không ai chết.`;
    case 'extraDeaths':
      return `Có thêm người chết: ${list(params.ids)}.`;
    case 'hunterShot':
      return `Thợ săn ${name(params.by)} bắn ${name(params.id)}.`;
    case 'mayorElected':
      return `${name(params.id)} làm Thị trưởng${params.random ? ' (chọn ngẫu nhiên vì hòa phiếu)' : ''}.`;
    case 'mayorRevote':
      return 'Bầu Thị trưởng hòa phiếu, bầu lại một lần.';
    case 'mayorNamed':
      return `${name(params.id)} là Thị trưởng mới.`;
    case 'mayorNone':
      return 'Làng không còn Thị trưởng.';
    case 'lynched':
      return `Ngày ${params.day}: dân làng treo cổ ${name(params.id)}. Đã chết: ${list(params.ids)}.`;
    case 'nobodyLynched':
      return `Ngày ${params.day}: không ai bị treo.`;
    case 'foolRevealed':
      return `${name(params.id)} lật bài Thằng ngốc và được sống.`;
    case 'tannerSideWin':
      return `${name(params.id)} (Kẻ chán đời) thắng phụ vì bị treo cổ.`;
    case 'gameEnded':
      return `Ván kết thúc: ${WINNER_TEXT[params.winner as Winner]}.`;
  }
}

const NOBODY_LYNCHED: Record<Extract<PollOutcome, { type: 'nobody' }>['reason'], string> = {
  tie: 'Hòa phiếu: không ai bị treo.',
  blank: 'Toàn phiếu trắng: không ai bị treo.',
  agreed: 'Không ai bị treo.',
};

export function resultText({ outcome }: PollResult, names: string[]): string {
  switch (outcome.type) {
    case 'revote':
      return 'Hòa phiếu. Bầu lại một lần.';
    case 'mayor':
      return `${outcome.random ? 'Vẫn hòa, app chọn ngẫu nhiên. ' : ''}${names[outcome.id]} là Thị trưởng. Phiếu treo cổ tính 2.`;
    case 'nobody':
      return NOBODY_LYNCHED[outcome.reason];
    case 'lynched': {
      const others = outcome.deaths.filter((id) => id !== outcome.id).map((id) => names[id]);
      return `${names[outcome.id]} bị treo cổ.${others.length > 0 ? ` ${others.join(', ')} cũng đã chết.` : ''}`;
    }
    case 'foolRevealed':
      return `${names[outcome.id]} lật bài: Thằng ngốc! Được sống${outcome.losesVote ? ' nhưng mất quyền bỏ phiếu' : ''}.`;
  }
}

export const T = {
  appName: 'Ma Sói',
  close: 'Đóng',
  done: 'Xong',
  doneIn: (seconds: number) => `Xong (${seconds})`,
  continue: 'Tiếp tục',
  log: 'Nhật ký',
  rules: 'Luật',

  home: {
    title: 'Ma Sói · 1 máy chuyền tay',
    intro: 'Không cần Quản trò. Cả nhóm chơi trên một chiếc điện thoại.',
    offline: {
      ready: 'Đã sẵn sàng chơi khi mất mạng.',
      saving: 'Đang lưu bản ngoại tuyến…',
      error: 'Chưa lưu được bản ngoại tuyến.',
      hint: 'Hãy kết nối mạng rồi thử lại trước khi tắt mạng. Trang cần được mở bằng HTTPS.',
    },
    retry: 'Thử lại',
    newGame: 'Ván mới',
    wiki: 'Luật chơi và thứ tự đêm',
  },

  setup: {
    title: 'Thiết lập ván',
    back: 'Trang chủ',
    steps: ['1. Người chơi', '2. Vai', '3. Luật'],
    players: (count: number) => `Người chơi (${count})`,
    playersHint: 'Nhập theo thứ tự chỗ ngồi. Từ 4 đến 30 người.',
    noPlayers: 'Chưa có người chơi nào. Bấm "Thêm người".',
    defaultName: (n: number) => `Người ${n}`,
    nameLabel: (n: number) => `Tên người ${n}`,
    namePlaceholder: 'Tên người chơi',
    remove: (n: number) => `Xóa người ${n}`,
    add: '+ Thêm người',
    toRoles: 'Tiếp: chia vai',
    roles: 'Chia vai',
    suggested: (count: number) => `Đang dùng gợi ý cho ${count} người.`,
    manual: 'Đã chỉnh tay.',
    mayorHint: 'Thị trưởng được bầu, không tốn lá bài.',
    summary: 'Tổng hợp vai',
    cardTotal: (cards: number, players: number) => `${cards}/${players} lá`,
    /** `gap` is the number of players minus the number of cards. */
    cardGap: (gap: number) => (gap === 0 ? 'Đủ' : gap > 0 ? `Thiếu ${gap} lá` : `Thừa ${-gap} lá`),
    noRoles: 'Chưa chọn vai nào',
    roleCount: (name: string, count: number) => `${name} × ${count}`,
    less: (role: string) => `Bớt ${role}`,
    more: (role: string) => `Thêm ${role}`,
    thiefHint: 'Có Ăn trộm: app tự thêm 2 lá Dân vào bộ rồi để dư 2 lá ngẫu nhiên.',
    useSuggestion: 'Dùng lại gợi ý',
    toRules: 'Tiếp: luật và thời gian',
    start: 'Bắt đầu ván',
    houseRules: 'Luật nhóm',
    mayorCard: 'Thị trưởng',
    mayor: 'Chơi có Thị trưởng',
    mayorOn: 'Bầu trước ngày đầu. Phiếu treo cổ tính 2, chết thì chỉ định người kế.',
    mayorOff: 'Không bầu: ngày đầu vào thẳng thảo luận, mỗi người 1 phiếu.',
    guard: 'Bảo vệ',
    guardSelf: 'Được tự bảo vệ',
    guardNoRepeat: 'Không che 1 người 2 đêm liền',
    witch: 'Phù thủy',
    witchHideVictim: 'Ẩn nạn nhân khi hết bình cứu',
    witchSkipEmpty: 'Bỏ lượt khi hết cả 2 bình',
    witchBothPotions: 'Được dùng 2 bình trong 1 đêm',
    witchSelfHeal: 'Tự cứu',
    witchSelfHealOptions: { off: 'Tắt', first: 'Chỉ đêm 1', always: 'Mọi đêm' },
    others: 'Vai khác',
    fool: 'Thằng ngốc bị treo',
    foolOptions: {
      noVote: 'Sống, mất quyền bỏ phiếu',
      noMayor: 'Sống, vẫn bỏ phiếu, không ứng cử',
      win: 'Thắng độc lập',
    },
    /** Instead of `noMayor` in a game without a Mayor. */
    foolKeepsVote: 'Sống, vẫn bỏ phiếu',
    tanner: 'Kẻ chán đời bị treo',
    tannerOptions: { end: 'Thắng ngay, hết ván', side: 'Thắng phụ, chơi tiếp' },
    elderArmour: 'Giáp Già làng',
    elderArmourOptions: { 1: 'Đỡ 1 lần cắn', 2: 'Đỡ 2 lần cắn' },
    hunterAlwaysShoots: 'Thợ săn được bắn khi chết vì độc / cặp đôi',
    wolfWin: 'Sói thắng khi',
    wolfWinOptions: { parity: 'Số Sói ≥ số người còn lại', wipe: 'Hết Dân' },
    timers: 'Thời gian',
    timerNames: TIMER_NAMES,
    seconds: 'giây',
    minutes: 'phút',
    restarted: 'Đã xóa ván cũ. Kiểm tra lại rồi bắt đầu.',
  },

  lock: {
    pass: 'Chuyền máy cho',
    hint: 'Người khác không nhìn màn hình.',
    unlock: (name: string) => `Tôi là ${name} – mở khóa`,
    reopened: 'Đã mở lại ván đang chơi.',
  },

  reveal: {
    first: 'Đây là lá bài của bạn.',
    again: 'Xem lại lá bài hiện tại trước khi chuyền máy.',
    hidden: 'Lá bài đang úp',
    hold: 'Nhấn giữ để xem, thả ra để úp',
    toTurn: 'Đã nhớ vai, làm lượt đêm',
    next: 'Đã nhớ vai, chuyền tiếp',
  },

  night: {
    title: (night: number) => `Đêm ${night}`,
    turn: (night: number, index: number, total: number) => `Đêm ${night} · Lượt ${index}/${total}`,
    first: 'Trời tối, cả làng đi ngủ',
    again: 'Chuyền thêm một vòng',
    round: (index: number, total: number) => `Vòng ${index}/${total}. Chuyền máy cho tất cả mọi người theo chỗ ngồi, kể cả người đã chết.`,
    withCards: 'Vòng này mỗi người xem lá bài của mình rồi làm lượt đêm luôn, không chuyền máy ở giữa.',
    sameForAll: 'Ai cũng phải bấm và chờ như nhau.',
    startRound: 'Bắt đầu vòng',
    yourTurn: (name: string) => `Đến lượt bạn, ${name}`,
    timeUp: 'Hết giờ gợi ý, hãy chọn nhanh. App không tự chọn thay.',
    lover: (name: string) => `Bạn thuộc Cặp đôi với ${name}. Một người chết, người kia chết theo.`,
    noLover: 'Bạn không thuộc Cặp đôi. Không ai được ghép với bạn.',
    decoys: ['☾ Trăng', '★ Sao'],
    idle: ['Đêm yên tĩnh.', 'Bạn không có việc ở lượt này.', 'Cứ chạm một ô bất kỳ (không có tác dụng) rồi chờ để bấm Xong.'],
    thief: 'Ăn trộm: đổi lá bài.',
    thiefFree: 'Chọn 1 lá, hoặc không chọn để giữ nguyên.',
    thiefForced: 'Cả 2 lá dư là Sói: bắt buộc chọn 1.',
    thiefKeep: 'Giữ nguyên thì tính như Dân.',
    cupid: 'Cupid: chọn đúng 2 người.',
    cupidPicked: (count: number) => `Đã chọn ${count}/2.`,
    cupidSelf: 'Có thể chọn chính mình.',
    guard: 'Bảo vệ: chọn người cần che.',
    guardHint: 'Người được che không chết vì Sói cắn đêm nay.',
    guardNone: 'Không chọn thì đêm nay không che ai.',
    lastNight: 'Đêm trước',
    /** By the number of bites this night. */
    wolf: ['Ma sói: đêm nay không cắn được.', 'Ma sói: chọn nạn nhân.', 'Ma sói: chọn tối đa 2 nạn nhân.'] as const,
    wolfNews: ['Bầy đã cắn Người bệnh nên đêm nay không cắn được ai.', '', 'Sói con đã chết nên đêm nay được cắn 2 người.'] as const,
    newWolf: 'Bạn đã thành Ma sói.',
    pack: (names: string) => `Đồng bọn: ${names || 'không có'}.`,
    packChose: (names: string) => `Bầy đang chọn ${names}. Giữ nguyên hoặc đổi.`,
    packNone: 'Bầy chưa chọn ai.',
    wolfTag: 'Sói',
    seer: 'Tiên tri: soi 1 người.',
    newSeer: 'Bạn đã thành Tiên tri.',
    seerHint: 'Chạm vào một người để xem kết quả.',
    seerOnce: 'Mỗi đêm chỉ soi được 1 người.',
    seerWolf: (name: string) => `${name} LÀ MA SÓI.`,
    seerSafe: (name: string) => `${name} không phải Sói.`,
    witch: 'Phù thủy',
    witchVictims: (names: string) => `Đêm nay Sói cắn ${names}.`,
    witchHealOne: 'Bấm "Bình cứu" lần nữa để đổi người.',
    healedTag: 'Được cứu',
    witchNoVictim: 'Đêm nay không có ai bị Sói cắn.',
    witchHidden: 'Bạn đã hết bình cứu nên không được biết nạn nhân.',
    witchPotions: (heal: boolean, poison: boolean) =>
      `Bình cứu: ${heal ? 'còn' : 'đã dùng'} · Bình độc: ${poison ? 'còn' : 'đã dùng'}. Muốn đầu độc: bật "Bình độc" rồi chọn người.`,
    healPotion: 'Bình cứu',
    poisonPotion: 'Bình độc',
  },

  dawn: {
    title: (day: number) => `Sáng ngày ${day}`,
    heading: 'Trời sáng',
    died: 'Đêm qua đã chết:',
    secret: 'Vai của người chết được giữ kín đến hết ván.',
    peace: 'Bình yên',
    nobody: 'Đêm qua không ai chết.',
    extraTitle: 'Công bố',
    extra: 'Có thêm người chết',
    toLastWords: 'Người chết nói lời cuối',
  },

  lastWords: {
    title: 'Lời cuối',
    demotedTitle: 'Chuyển chức Thị trưởng',
    idle: ['Bạn không còn việc gì.', 'Cứ chạm một ô bất kỳ (không có tác dụng), chờ rồi bấm Xong.'],
    hunter: ['Thợ săn: chọn người bị kéo theo.', 'Không chọn ai nghĩa là không bắn.'],
    mayor: 'Thị trưởng: chỉ định người kế nhiệm.',
    done: 'Xong, chuyền máy lại',
  },

  day: {
    discussionTitle: (day: number) => `Ngày ${day} · Thảo luận`,
    discussion: 'Cả làng thảo luận',
    alive: (count: number) => `Còn sống (${count})`,
    mayorTag: 'Thị trưởng',
    foolTag: 'Thằng ngốc',
    noVoteTag: 'mất quyền bầu',
    lastNight: 'Bị loại đêm qua',
    nobodyLastNight: 'Đêm qua không ai bị loại',
    pause: 'Tạm dừng',
    paused: 'Đang tạm dừng',
    resume: 'Tiếp tục',
    addTime: `+${EXTRA_SECONDS} giây`,
    added: (seconds: number) => `Đã cộng ${seconds} giây`,
    toVote: 'Bỏ phiếu ngay',
    reopened: 'Đã mở lại ván. Đồng hồ đang tạm dừng, bấm "Tiếp tục" khi cả bàn sẵn sàng.',
  },

  poll: {
    election: 'Bầu Thị trưởng',
    lynch: 'Bỏ phiếu treo cổ',
    title: (day: number, poll: string) => `Ngày ${day} · ${poll}`,
    electionHint: 'Thị trưởng có phiếu treo cổ tính 2.',
    lynchHint: 'Hòa phiếu thì không ai bị treo.',
    second: 'Đây là lượt bầu lại.',
    double: 'Bạn là Thị trưởng: phiếu tính 2.',
    lover: 'Cặp đôi',
    timeout: 'Hết giờ tính là phiếu trắng.',
    confirm: 'Xác nhận phiếu',
    blank: 'Bỏ phiếu trắng',
    resultTitle: 'Kết quả',
    count: 'Kiểm phiếu',
    player: 'Người',
    votesColumn: 'Số phiếu',
    noVotes: 'Không có phiếu nào.',
    blankRow: 'Phiếu trắng',
    again: 'Bầu lại',
  },

  /** The table votes by hand on a shared device. The reminders depend on the group's rules only, so they tell nothing. */
  tableVote: {
    election: {
      heading: 'Ai làm Thị trưởng?',
      hint: 'Cả làng giơ tay. Một người bấm người được chọn, rồi xác nhận.',
      reminder: 'Thị trưởng có phiếu treo cổ tính 2. Được tự bầu mình. Hoà thì cả bàn bầu lại, rồi mới bấm.',
      confirm: (name: string) => `Xác nhận: ${name} làm Thị trưởng`,
    },
    lynch: {
      heading: 'Cả làng giơ tay',
      hint: 'Một người bấm người bị treo cổ, rồi xác nhận.',
      reminder: 'Được tự bầu mình. Người mất quyền bầu không giơ tay. Hai người yêu nhau không bầu treo cổ nhau.',
      confirm: (name: string) => `Xác nhận: treo cổ ${name}`,
    },
    mayorVote: 'Phiếu Thị trưởng tính 2.',
    nobody: 'Không treo ai',
    nobodyHint: '(hoà hoặc cả bàn bỏ qua)',
    confirmNobody: 'Xác nhận: không treo ai',
    confirm: 'Xác nhận',
    back: (clock: string) => `Quay lại thảo luận (${clock})`,
  },

  end: {
    title: 'Kết thúc',
    open: 'Toàn bộ vai được lật. Nhật ký đầy đủ đã mở.',
    sideWin: (names: string) => `${names} (Kẻ chán đời) thắng phụ.`,
    role: 'Vai',
    status: 'Trạng thái',
    alive: 'Sống',
    dead: 'Chết',
    lover: 'Cặp đôi',
    changed: (from: string, to: string) => `${from} → ${to}`,
    fullLog: 'Xem nhật ký đầy đủ',
    replay: 'Chơi lại với nhóm này',
    home: 'Về trang chủ',
  },

  sheets: {
    log: 'Nhật ký ván đấu',
    publicOnly: 'Chỉ hiện thông tin công khai. Chi tiết mở khi ván kết thúc.',
    secret: '(bí mật)',
    quit: 'Thoát ván…',
    quitTitle: 'Thoát ván đang chơi?',
    quitBody: 'Ván hiện tại sẽ mất và không khôi phục được.',
    quitConfirm: 'Thoát ván',
    restart: '↺ Chơi lại ván…',
    restartTitle: 'Chơi lại từ đầu?',
    restartBody: 'Ván đang lưu trên máy sẽ bị xóa. Tên người chơi và cài đặt được điền sẵn.',
    restartConfirm: 'Chơi lại',
    restartDismiss: 'Chơi tiếp ván này',
    wiki: 'Luật chơi',
    nightOrder: 'Thứ tự đêm',
    nightSteps: [
      'Ăn trộm (chỉ đêm 1)',
      'Cupid (chỉ đêm 1)',
      'Cặp đôi nhận mặt (chỉ đêm 1)',
      'Bảo vệ',
      'Ma sói (cả bầy tối đa 1 nạn nhân, 2 ở đêm ngay sau khi Sói con chết)',
      'Tiên tri',
      'Phù thủy',
      'Thợ săn (chỉ khi bị loại)',
    ],
    roles: 'Vai',
    skill: 'Kỹ năng',
    mayor: 'Thị trưởng',
    mayorTeam: 'Chức danh',
    mayorSkill: 'Được bầu trước ngày đầu, phiếu treo cổ tính 2, chết thì chỉ định người kế.',
    byCount: 'Gợi ý theo số người',
    wolves: 'Sói',
    specials: 'Vai chức năng',
    villagers: 'Dân',
  },

  roleSheet: {
    title: 'Luật vai',
    intro: 'Các vai có trong ván này. Ai mở cũng thấy như nhau, không cho biết ai giữ vai nào.',
    flow: 'Một đêm và một ngày diễn ra thế nào',
    night: 'Đêm, theo thứ tự',
    day: 'Ban ngày',
    winning: 'Thắng thua',
    firstTime: 'Mới chơi lần đầu?',
    advice: [
      'Đừng cho ai xem màn hình của mình.',
      'Không có việc ban đêm vẫn bấm như mọi người để không bị lộ.',
      'Đã chết thì không nói gì về điều mình biết.',
    ],
    what: 'Làm gì',
    when: 'Khi nào',
    tip: 'Người mới:',
    mayor: 'Thị trưởng',
    mayorTeam: 'Chức danh, không phải lá bài',
    mayorWhat: 'Phiếu treo cổ tính 2. Khi chết thì chỉ định người kế.',
    mayorWhen: 'Được cả làng bầu trước ngày đầu.',
  },

  online: {
    notConfigured: 'Chưa cấu hình chơi Online. Bạn vẫn chơi 1 máy bình thường.',
    intro: 'Không cần Quản trò. Mỗi người một máy, hoặc cả nhóm chơi chung một máy.',
    create: 'Tạo phòng',
    join: 'Vào phòng',
    local: 'Chơi 1 máy',
    home: 'Trang chủ',
    toHome: 'Về trang chủ',
    retry: 'Thử lại',
    you: 'Bạn',
    host: 'Chủ phòng',
    offline: 'Mất kết nối',
    bot: 'Máy',

    form: {
      createTitle: 'Tạo phòng mới',
      createHint: 'Bạn là chủ phòng và cũng là một người chơi.',
      joinHint: 'Nhập mã 4 ký tự trên máy chủ phòng. Nếu quét mã QR bằng camera điện thoại, mã được điền sẵn.',
      code: 'Mã phòng',
      name: 'Tên của bạn',
      namePlaceholder: 'Ví dụ: Minh',
      creating: 'Đang tạo phòng…',
      joining: 'Đang vào phòng…',
      codeLength: 'Mã phòng gồm 4 ký tự.',
      nameMissing: 'Hãy nhập tên của bạn.',
    },

    status: {
      connecting: 'Đang kết nối…',
      entering: 'Đang vào phòng…',
      seatKept: 'Ghế của bạn được giữ nguyên.',
      leaving: 'Đang rời phòng…',
      failed: 'Chưa vào lại được',
      failedHint: 'Không kết nối được máy chủ. Kiểm tra Wi-Fi hoặc 4G rồi thử lại. Ghế của bạn vẫn được giữ.',
      notLoaded: 'Chưa mở được chơi Online',
      notLoadedHint: 'Kiểm tra Wi-Fi hoặc 4G, rồi tải lại trang.',
      kicked: 'Bạn đã bị mời ra',
      kickedHint: 'Chủ phòng đã đưa bạn ra khỏi phòng.',
      gone: 'Phòng không còn nữa',
      goneHint: 'Phòng đã đóng hoặc đã hết hạn.',
      lost: 'Mất kết nối. Đang kết nối lại… Ghế của bạn được giữ.',
      back: 'Đã kết nối lại.',
    },

    lobby: {
      title: (code: string) => `Sảnh chờ · Phòng ${code}`,
      leave: 'Thoát',
      tabs: 'Mục của sảnh chờ',
      players: (count: number) => `Người chơi (${count})`,
      roles: 'Roles',
      rules: 'Luật & giờ',
      scan: 'Quét để vào phòng',
      qr: (code: string) => `Mã QR để vào phòng ${code}`,
      copy: 'Copy link mời',
      copied: 'Đã copy link',
      copyFailed: 'Không copy được. Hãy nhấn giữ đường link ở trên để chọn.',
      inRoom: (count: number, max: number) => `Trong phòng (${count}/${max})`,
      alone: 'Chưa có ai vào. Hãy đưa mã QR cho bạn bè.',
      restarted: 'Cả phòng đã về sảnh chờ.',
      bots: 'Máy chơi cho đủ người',
      botsHint: 'Máy tự chọn ngẫu nhiên. Một người thật là chơi được.',
      lessBots: 'Bớt máy',
      moreBots: 'Thêm máy',
      kick: 'Mời ra',
      kickName: (name: string) => `Mời ${name} ra khỏi phòng`,
      kickTitle: (name: string) => `Mời ${name} ra khỏi phòng?`,
      kickBody: 'Người này có thể vào lại bằng mã phòng.',
      leaveTitle: 'Rời phòng?',
      leaveHost: 'Bạn là chủ phòng. Phòng sẽ đóng cho mọi người.',
      leavePlayer: 'Bạn sẽ mất chỗ trong sảnh chờ.',
      leaveConfirm: 'Rời phòng',
      start: 'Bắt đầu ván',
      starting: 'Đang chia vai…',
      wolves: 'Ma sói',
      wolfTie: 'Khi phiếu cắn bị hòa',
      wolfTieOptions: { random: 'Ngẫu nhiên trong nhóm hòa', none: 'Không cắn ai' } satisfies Record<WolfTie, string>,
      room: 'Phòng',
      continueWithoutHost: 'Chủ phòng mất mạng quá 60 giây: ai cũng bấm tiếp được',
      keepAwake: 'Giữ màn hình luôn sáng',
      nightWaitsForAll: 'Đêm đợi mọi người chọn xong',
      waitsHint: 'Lời cuối, thảo luận và bỏ phiếu vẫn tính giờ. Có người không chọn thì chủ phòng bấm "Bỏ qua".',
      fullTime: 'Đêm không tự chuyển bước. Mọi người Xác nhận xong, chủ phòng mới có nút "Tiếp tục" (sau ít nhất 10–15 giây).',
      waitsTime: 'Đêm không đếm ngược. Đủ người chọn xong (sau ít nhất 10–15 giây) thì tự sang bước sau.',
      hello: (name: string) => `Chào ${name}!`,
      waiting: 'Bạn đã vào phòng. Chờ chủ phòng bắt đầu ván.',
      roomRules: 'Luật của phòng',
      summary: (night: number, discussion: number, vote: number, tie: WolfTie) =>
        `Đêm ${night} giây · Thảo luận ${discussion / 60} phút · Bỏ phiếu ${vote} giây · Sói hòa phiếu: ${
          tie === 'random' ? 'cắn ngẫu nhiên trong nhóm hòa' : 'không cắn ai'
        }.`,
      withMayor: 'Có Thị trưởng.',
      withWait: 'Đêm không đếm ngược, đợi mọi người chọn xong.',
    },

    game: {
      players: 'Người chơi',
      aliveCount: (count: number) => `Còn sống ${count}`,
      out: 'Đã loại',
      alive: 'Sống',
      leave: 'Rời máy này khỏi ván',
      leaveHint: (code: string) => `Ghế vẫn được giữ: vào lại bằng mã phòng ${code}.`,
      card: (name: string) => `Lá bài của ${name}`,
      lover: (name: string) => `Cặp đôi với ${name}.`,
      potions: (heal: boolean, poison: boolean) =>
        `Bình cứu: ${heal ? 'còn' : 'đã dùng'} · Bình độc: ${poison ? 'còn' : 'đã dùng'}.`,
      lastCheck: (name: string, isWolf: boolean) => `Đêm qua soi: ${name} ${isWolf ? 'LÀ MA SÓI' : 'không phải Sói'}.`,
      confirm: 'Xác nhận',
      change: 'Đổi lựa chọn',
      stillCounts: 'Chưa xác nhận lại thì lựa chọn cũ vẫn được tính.',
      sent: 'Đã ghi nhận. Chờ hết giờ để sang bước tiếp.',
      paused: '❚❚ Đang tạm dừng',
      pausedHost: 'Mọi máy đang đứng yên. Bấm "Chạy tiếp" để chơi tiếp.',
      pausedGuest: 'Đồng hồ đứng yên, chưa chọn được. Chờ chủ phòng.',
      waitHost: 'Chờ chủ phòng bấm tiếp tục…',
      hostAway: 'Chủ phòng đang mất mạng.',
      standIn: 'Tiếp tục thay chủ phòng',
      restart: '↺ Chơi lại',
      restartTitle: 'Chơi lại từ đầu?',
      restartBody:
        'Ván đang chơi sẽ bị hủy. Cả phòng về sảnh chờ, giữ nguyên người và cài đặt. Bạn bấm "Bắt đầu ván" để chia bài mới.',
      restartConfirm: 'Chơi lại',
      restartDismiss: 'Chơi tiếp ván này',
    },

    /** Covers a last-words turn. Must be the same for every role. */
    cover: {
      lastWords: 'Lượt của bạn đang che',
      hint: 'Bấm "Mở lượt của tôi" ở dưới, hoặc "Mở để xem hoặc đổi" nếu đã chọn.',
      open: 'Mở lượt của tôi',
      reopen: 'Mở để xem hoặc đổi',
      close: 'Che lại',
    },

    control: {
      label: 'Điều khiển của chủ phòng',
      pause: '❚❚ Tạm dừng',
      resume: '▶ Chạy tiếp',
      sending: 'Đang gửi…',
      waitResume: 'Chờ chủ phòng chạy tiếp…',
      waitStandIn: 'Chủ phòng đang mất mạng. Quá 60 giây thì bạn chạy tiếp được.',
      standIn: 'Chạy tiếp thay chủ phòng',
      skip: 'Bỏ qua',
      skipTitle: 'Bỏ qua lượt này?',
      skipBody: 'Chưa ai chọn. Ai chưa gửi coi như không làm gì (phiếu trắng).',
      skipElection: 'Bầu Thị trưởng không ai bỏ phiếu thì bầu lại một lần, rồi app chọn ngẫu nhiên.',
      continueTitle: 'Sang bước tiếp theo?',
      continueBody: 'Lựa chọn đã gửi vẫn được tính. Ai chưa gửi coi như không làm gì (phiếu trắng).',
      wait: 'Chờ thêm',
      /** A night that waits for everybody. Must not tell whether somebody is missing. */
      skipIn: (seconds: number) => `Bỏ qua (${seconds})`,
      skipNightTitle: 'Bỏ qua bước này?',
      skipNightBody: 'Ai chưa gửi lựa chọn coi như không làm gì.',
      skipStandIn: 'Bỏ qua thay chủ phòng',
    },

    night: {
      title: (night: number, step: string) => `Đêm ${night} · ${step}`,
      /** Must not tell who has finished. */
      sent: 'Đã ghi nhận. Chờ hết giờ hoặc chủ phòng bấm "Tiếp tục".',
      allSent: 'Mọi người đã xác nhận.',
      sentWaiting: 'Đã ghi nhận. Chờ mọi người chọn xong.',
      noClock: 'Đêm này đợi mọi người chọn xong, không đếm ngược.',
      steps: {
        thief: 'Bước Ăn trộm',
        cupid: 'Bước Cupid',
        main: 'Bước Bảo vệ, Sói, Tiên tri',
        witch: 'Bước Phù thủy',
      } satisfies Record<NightRound, string>,
      moon: '① Trăng',
      star: '② Sao',
      spare: (index: number) => `Lá ${index + 1}`,
      /** The held card. Everything here is seen by its owner only, except `hold`. */
      card: {
        hold: 'Giữ để xem',
        isNew: 'Vai mới',
        lover: 'Cặp đôi với',
        ignored: (names: string) => `${names}: không tính`,
        idle: 'Đêm yên tĩnh',
        idleName: 'Chạm 1 tên cho giống mọi người',
        idleSpare: 'Chạm 1 lá cho giống mọi người',
        lastCheck: 'Đêm nay bạn đã soi',
        thiefKeep: 'Không chọn: giữ nguyên, tính như Dân',
        thiefForced: 'Bắt buộc đổi: không chọn thì bốc ngẫu nhiên',
        tapName: 'chạm 1 tên',
        cupid: 'Đủ 2 người mới tính, thiếu thì ghép ngẫu nhiên. Được chọn mình.',
        guard: 'Chạm 1 tên để che',
        guardHint: 'Chặn Sói cắn đêm nay',
        guardNone: 'Không che ai',
        lastNight: 'Đêm trước',
        seer: 'Chạm 1 tên để soi',
        seerConfirm: 'Xác nhận để xem kết quả',
        seerNone: 'Chưa soi ai',
        seerOnce: 'Mỗi đêm soi 1 người',
        isWolf: 'LÀ MA SÓI',
        isSafe: 'Không phải Sói',
        noBite: 'Đêm nay không cắn được',
        noBiteHint: 'Chạm 1 tên rồi Xác nhận',
        /** By the number of bites this night. */
        wolf: ['', 'Chọn nạn nhân', 'Chọn tối đa 2 nạn nhân'] as const,
        wolfHint: 'Chạm tên bên dưới',
        wolfNone: 'Không cắn',
        me: 'Bạn',
        waiting: 'Chưa chọn',
        disagree: 'Bầy chưa thống nhất',
        tie: { random: 'Hòa: cắn ngẫu nhiên', none: 'Hòa: không cắn ai trong nhóm hòa' } satisfies Record<WolfTie, string>,
        victims: 'Sói cắn',
        victimHidden: 'ẩn vì đã hết bình cứu',
        nobody: 'không ai',
        heal: 'Cứu',
        poison: 'Độc',
        used: 'đã dùng',
        unused: 'không',
        nextVictim: 'bấm để đổi người',
        needsStar: 'Bật Sao để tính',
        noSelfHeal: 'Không được tự cứu',
        onePotion: 'Mỗi đêm 1 bình',
      },
      deadTitle: 'Bạn đã bị loại',
      dead: 'Cả làng đang ngủ. Bạn chỉ xem, không thao tác.',
      deadHint: 'Đừng tiết lộ điều bạn biết cho người còn sống.',
    },

    lastWords: {
      title: (day: number) => `Ngày ${day} · Lời cuối`,
      heading: 'Lời cuối',
      own: 'Lời cuối của bạn',
      speaking: 'Người này đang nói lời cuối.',
      left: (count: number) => `Còn ${count} người nói lời cuối.`,
      naming: 'Người này đang chọn Thị trưởng mới.',
      same: 'Ai cũng được chờ như nhau.',
      idleHint: 'Cứ chạm một ô bất kỳ (không có tác dụng) rồi bấm Xong.',
      wait: 'Chờ lượt lời cuối kết thúc…',
    },

    day: {
      waitVote: 'Chủ phòng sẽ mở bỏ phiếu.',
      elect: 'Chọn Thị trưởng',
      lynch: 'Bạn muốn treo cổ ai?',
      voting: 'Cả làng đang bỏ phiếu',
      deadNoVote: 'Người đã chết không bỏ phiếu.',
      lostVote: 'Bạn đã mất quyền bỏ phiếu.',
      voted: (count: number, total: number) => `Đã bỏ phiếu: ${count}/${total} người`,
      sent: 'Phiếu của bạn đã gửi. Chờ mọi người.',
      waitResult: 'Chờ kết quả…',
    },
  },
};
