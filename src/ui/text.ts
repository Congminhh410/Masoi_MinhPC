import { EXTRA_SECONDS, MIN_PLAYERS, ROLES } from '../engine';
import type {
  ActionError,
  DeathCause,
  HouseRules,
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
  shot: 'bị Thợ săn kéo theo',
  lynch: 'bị treo cổ',
};

/** For the end screen, where it stands alone. */
export function causeText(cause: DeathCause): string {
  const text = CAUSES[cause];
  return text[0]!.toUpperCase() + text.slice(1);
}

export const WINNER_TEXT: Record<Winner, string> = {
  village: 'Dân làng thắng',
  wolf: 'Ma sói thắng',
  lovers: 'Cặp đôi thắng',
  tanner: 'Kẻ chán đời thắng',
  fool: 'Thằng ngốc thắng',
  draw: 'Hòa: không còn ai sống',
};

export const WINNER_STORY: Record<Winner, string> = {
  village: 'Trời hửng sáng. Con sói cuối cùng đã gục.',
  wolf: 'Trăng lên. Ngôi làng thuộc về bầy sói.',
  lovers: 'Hai người yêu nhau sống sót sau cùng.',
  tanner: 'Bị treo cổ, đúng như ý muốn.',
  fool: 'Cả làng đã treo nhầm người.',
  draw: 'Ngôi làng không còn một bóng người.',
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
  selfTarget: 'Không chọn được chính mình.',
  samePlayer: 'Không chọn cùng một người cho cả hai. Hãy chọn lại.',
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
  outdated: 'Chưa bắt đầu được: có người đang dùng bản cũ.',
  seatOnline: 'Ghế này đang có người dùng. Hãy chọn tên khác hoặc thử lại.',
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
    case 'wolvesCubLost':
      return 'Sói con đã chết, nhưng bầy Sói đã cắn Người bệnh: đêm nay chỉ cắn được 1 người.';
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
      return `Thợ săn ${name(params.by)} kéo ${name(params.id)} chết theo.`;
    case 'mayorElected':
      return `${name(params.id)} làm Thị trưởng${params.random ? ' (chọn ngẫu nhiên vì hòa phiếu)' : ''}.`;
    case 'mayorRevote':
      return 'Bầu Thị trưởng hòa phiếu, bầu lại một lần.';
    case 'mayorNamed':
      return `${name(params.id)} là Thị trưởng mới.`;
    case 'mayorNone':
      return 'Chức Thị trưởng bỏ trống.';
    case 'accused':
      return `Ngày ${params.day}: ${name(params.id)} bị đưa lên giàn.`;
    case 'spared':
      return `Ngày ${params.day}: ${name(params.id)} được tha.`;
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
    case 'heir':
      return `${outcome.random ? 'App chọn ngẫu nhiên. ' : ''}${names[outcome.id]} là Thị trưởng mới. Phiếu treo cổ tính 2 từ vòng sau.`;
    case 'nobody':
      return NOBODY_LYNCHED[outcome.reason];
    case 'spared':
      return `${names[outcome.id]} thoát treo cổ.`;
    case 'lynched': {
      const others = outcome.deaths.filter((id) => id !== outcome.id).map((id) => names[id]);
      return `${names[outcome.id]} bị treo cổ.${others.length > 0 ? ` ${others.join(', ')} cũng đã chết.` : ''}`;
    }
    case 'foolRevealed':
      return `${names[outcome.id]} lật bài: Thằng ngốc! Được sống${outcome.losesVote ? ' nhưng mất quyền bỏ phiếu' : ''}.`;
  }
}

/** `alive`: a revealed Fool keeps living without the title. */
export function mayorLostText({ mayorSuccessor }: HouseRules, alive: boolean): string {
  const news = alive ? 'Thằng ngốc không còn là Thị trưởng.' : 'Thị trưởng đã chết.';
  return mayorSuccessor ? news : `${news} Làng không còn phiếu tính 2.`;
}

/** Why the accused was hanged or spared. */
export function verdictText({ live, die, liveVotes, dieVotes }: NonNullable<PollResult['verdict']>): string {
  const votes = (count: number, ids: PlayerId[]) => `${count}${count > ids.length ? ' (Thị trưởng tính 2)' : ''}`;
  if (liveVotes + dieVotes === 0) return 'Không ai bỏ phiếu Sống hay Chết';
  if (liveVotes === dieVotes) return `Hòa ${votes(liveVotes, live)} – ${votes(dieVotes, die)}: Chết phải nhiều hơn Sống`;
  return `Chết ${votes(dieVotes, die)}, Sống ${votes(liveVotes, live)}`;
}

export const T = {
  appName: 'Ma Sói',
  close: 'Đóng',
  done: 'Xong',
  doneIn: (seconds: number) => `Xong (${seconds})`,
  continue: 'Tiếp tục',
  log: 'Nhật ký',
  soundOn: 'Bật âm thanh và rung',
  soundOff: 'Tắt âm thanh và rung',
  rules: 'Luật',

  update: {
    applying: 'Đang cập nhật bản mới…',
    applyingHint: 'Vài giây. Ghế của bạn được giữ.',
    waiting: 'Có bản mới. Sẽ tự cập nhật ở trang chủ hoặc sảnh chờ.',
    done: 'Đã cập nhật bản mới.',
    version: (version: string) => `Phiên bản ${version}`,
    dev: 'chạy thử',
  },

  avatar: {
    title: 'Chọn avatar',
    random: 'Ngẫu nhiên',
    /** In the order of `AVATARS`. */
    names: [
      'Sói trăng',
      'Quạ đen',
      'Đèn lồng',
      'Mắt tiên tri',
      'Khiên sắt',
      'Lọ độc',
      'Nến đỏ',
      'Mặt nạ',
      'Chìa khóa',
      'Chuông đồng',
      'Hoa hồng',
      'Mũ săn',
    ],
  },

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
    avatarLabel: (n: number) => `Avatar người ${n}`,
    namePlaceholder: 'Tên người chơi',
    remove: (n: number) => `Xóa người ${n}`,
    add: '+ Thêm người',
    toRoles: 'Tiếp: chia vai',
    roles: 'Chia vai',
    suggested: (count: number) => `Đang dùng gợi ý cho ${count} người.`,
    manual: 'Đã chỉnh tay.',
    mayorHint: 'Thị trưởng được bầu, không tốn lá bài.',
    summary: 'Tổng hợp vai',
    cardTotal: (cards: number, players: number) => `${cards}/${players}`,
    cardGap(cards: number, players: number) {
      const gap = players - cards;
      if (gap === 0) return `Đủ lá cho ${players} người`;
      return `${cards} lá cho ${players} người. ${gap > 0 ? `Thiếu ${gap}` : `Thừa ${-gap}`} lá.`;
    },
    noRoles: 'Chưa chọn vai nào',
    roleCount: (name: string, count: number) => `${name} × ${count}`,
    less: (role: string) => `Bớt ${role}`,
    more: (role: string) => `Thêm ${role}`,
    thiefHint: 'Có Ăn trộm: app tự thêm 2 lá Dân vào bộ rồi để dư 2 lá ngẫu nhiên.',
    balance: 'Chia cân bằng nhanh',
    toRules: 'Tiếp: luật và thời gian',
    start: 'Bắt đầu ván',
    houseRules: 'Luật nhóm',
    mayorCard: 'Thị trưởng',
    mayor: 'Chơi có Thị trưởng',
    mayorOn: 'Bầu trước ngày đầu. Phiếu treo cổ tính 2.',
    mayorOff: 'Không bầu: ngày đầu vào thẳng thảo luận, mỗi người 1 phiếu.',
    mayorSuccessor: 'Thị trưởng chọn người kế nhiệm',
    mayorSuccessorHint: 'Tắt: Thị trưởng chết thì chức mất.',
    night: 'Đêm',
    nightLastWords: 'Người chết ban đêm được trăng trối',
    nightLastWordsHint: 'Tắt: công bố xong vào thẳng thảo luận.',
    guard: 'Bảo vệ',
    guardSelf: 'Được tự bảo vệ',
    guardNoRepeat: 'Không che 1 người 2 đêm liền',
    witch: 'Phù thủy',
    witchHideVictim: 'Ẩn nạn nhân khi hết bình cứu',
    witchSkipEmpty: 'Bỏ lượt khi hết cả 2 bình',
    witchBothPotions: 'Được dùng 2 bình trong 1 đêm',
    witchSelfHeal: 'Tự cứu',
    witchSelfHealOptions: { off: 'Tắt', first: 'Chỉ đêm 1', always: 'Mọi đêm' },
    hunter: 'Thợ săn',
    hunterLynch: 'Treo cổ Thợ săn vẫn kéo theo',
    hunterLynchHint: 'Kéo theo người đã chọn đêm liền trước.',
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
    hunterAlwaysShoots: 'Thợ săn kéo theo cả khi chết vì độc / cặp đôi',
    wolfBiteWolf: 'Sói được cắn Sói',
    wolfMustBite: 'Sói phải cắn 1 người',
    wolves: 'Ma sói',
    wolfBiteWolfHint: 'Cả bầy phải cùng chọn và xác nhận. Ai chọn tên mình ban đêm đều phải bấm Xác nhận 2 lần.',
    wolfMustBiteHint: 'Ẩn "Không chọn ai" với mọi người ở bước Sói. Bầy chưa chọn ai thì cắn ngẫu nhiên 1 người không phải Sói.',
    diseasedCub: 'Khi Người bệnh trùng Sói con',
    diseasedCubOptions: { block: 'Sói không được cắn', cubOnly: 'Chỉ mất chức năng Sói con' },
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
    /** Public, by the roles of the deck only: never who holds one, or whether that player is alive. */
    fall: {
      title: 'Đêm xuống, mọi người đi ngủ',
      acts: {
        thief: 'đổi bài',
        cupid: 'ghép đôi',
        guard: 'che một người',
        werewolf: 'chọn nạn nhân',
        seer: 'soi một người',
        hunter: 'chọn người đi cùng',
        witch: 'cứu hoặc độc',
      },
      /** For the one-row announcement above the names. */
      short: 'Đêm',
      shortActs: {
        thief: 'đổi bài',
        cupid: 'ghép đôi',
        guard: 'che',
        werewolf: 'cắn',
        seer: 'soi',
        hunter: 'nhắm',
        witch: 'cứu hoặc độc',
      },
    },
    round: (index: number, total: number) => `Vòng ${index}/${total} · Những vai hành động ở vòng này:`,
    pass: 'Chuyền máy cho tất cả mọi người theo chỗ ngồi, kể cả người đã chết.',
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
    hunter: ['Thợ săn: chọn người đi cùng.', 'Nếu đêm nay bạn chết, người này chết theo.', 'Không chọn thì không kéo theo ai.'],
    lastNight: 'Đêm trước',
    /** By the number of bites this night. */
    wolf: ['Ma sói: đêm nay không cắn được.', 'Ma sói: chọn nạn nhân.', 'Ma sói: chọn tối đa 2 nạn nhân.'] as const,
    sickNews: 'Bầy đã cắn Người bệnh nên đêm nay không cắn được ai.',
    /** For living wolves only, in the night after the Wolf Cub died. By the number of bites, like `wolf`. */
    cubNews: [
      'Sói con đã chết. Đêm nay không cắn được ai.',
      'Sói con đã chết. Đêm nay chỉ cắn được 1 người.',
      'Sói con đã chết. Đêm nay bầy được cắn 2 người.',
    ] as const,
    sickBitten: 'Bầy đã cắn Người bệnh.',
    newWolf: 'Bạn đã thành Ma sói.',
    pack: (names: string) => `Đồng bọn: ${names || 'không có'}.`,
    packChose: (names: string) => `Bầy đang chọn ${names}. Giữ nguyên hoặc đổi.`,
    packNone: 'Bầy chưa chọn ai.',
    deadMate: (name: string) => `${name} (đã chết)`,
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
    dead: (name: string) => `${name} đã chết`,
    stamp: 'ĐÃ CHẾT',
    replay: 'Xem lại dấu đóng',
    secret: 'Vai của người chết được giữ kín đến hết ván.',
    peace: 'Bình yên',
    nobody: 'Đêm qua không ai chết.',
    toLastWords: 'Người chết nói lời cuối',
    toDiscussion: 'Vào thảo luận',
  },

  /** Public: the dead speak one after another. */
  lastWords: {
    title: (day: number) => `Ngày ${day} · Lời cuối`,
    heading: (name: string) => `Lời cuối của ${name}`,
    own: 'Lời cuối của bạn',
    listen: 'Cả làng lắng nghe.',
    speak: 'Hãy nói lời cuối. Đừng nói vai của mình.',
    left: (count: number) => `Còn ${count} người nói lời cuối.`,
    wait: 'Chờ lượt lời cuối kết thúc…',
  },

  successor: {
    title: (day: number) => `Ngày ${day} · Thị trưởng`,
    choose: 'Chọn người kế nhiệm',
    hint: 'Chỉ màn hình của bạn có danh sách này. Người được chọn làm Thị trưởng từ vòng sau.',
    pickOne: 'Chọn một người',
    give: (name: string) => `Trao chức cho ${name}`,
    wait: 'Chờ Thị trưởng chọn người kế nhiệm…',
    random: 'Hết giờ hoặc chủ phòng bỏ qua thì app chọn ngẫu nhiên.',
    announced: 'Thị trưởng mới',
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
    lynchHint: 'Người nhiều phiếu nhất lên giàn, rồi cả làng chọn sống hay chết. Hòa phiếu thì không ai lên giàn.',
    second: 'Đây là lượt bầu lại.',
    double: 'Bạn là Thị trưởng: phiếu tính 2.',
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

  /** Last words on the gallows, then the vote on life or death. */
  trial: {
    speechTitle: (day: number) => `Ngày ${day} · Trăng trối`,
    accused: (name: string) => `${name} đang trên giàn`,
    accusedMe: 'Bạn đang trên giàn',
    listen: 'Lắng nghe lời cuối trước khi quyết định.',
    speak: 'Hãy nói lời cuối. Sau đó cả làng quyết định sống chết.',
    totals: (rows: string[]) => `Phiếu đưa lên giàn: ${rows.join(', ')}.`,
    blank: (count: number) => `phiếu trắng ${count}`,
    wait: 'Chờ lời cuối kết thúc…',
    title: (day: number) => `Ngày ${day} · Sống hay chết`,
    heading: (name: string) => `Số phận của ${name}`,
    own: 'Phiếu của bạn',
    live: 'Sống',
    liveHint: (name: string) => `Tha cho ${name}`,
    die: 'Chết',
    dieHint: (name: string) => `Treo cổ ${name}`,
    skip: 'Không vote',
    skipHint: 'Không bỏ phiếu cho ai',
    rule: 'Chỉ bị treo khi phiếu Chết nhiều hơn phiếu Sống.',
    mayor: 'Phiếu Thị trưởng tính 2.',
    secret: 'Ai chọn gì chỉ hiện sau khi chốt.',
    timeout: 'Hết giờ mà chưa xác nhận thì tính là Không vote.',
    groups: { live: 'Vote Sống', die: 'Vote Chết', skip: 'Không vote' },
    people: (count: number) => `${count} người`,
    nobody: 'Không có ai.',
  },

  /** After the count: names only, never why the others died. */
  fate: {
    title: (day: number) => `Ngày ${day} · Phán quyết`,
    dead: 'CHẾT',
    alive: 'SỐNG',
    hanged: 'Bị dân làng treo cổ.',
    spared: 'Thoát giàn treo.',
    fool: (losesVote: boolean) => `Lật bài Thằng ngốc: được sống${losesVote ? ', mất quyền bỏ phiếu' : ''}.`,
    others: 'Cũng đã chết',
    toNight: (night: number) => `Sang đêm ${night}`,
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
      hint: 'Một người bấm người bị đưa lên giàn, rồi xác nhận.',
      reminder: 'Được tự bầu mình. Người mất quyền bầu không giơ tay. Hai người yêu nhau không bầu treo cổ nhau.',
      confirm: (name: string) => `Xác nhận: đưa ${name} lên giàn`,
    },
    mayorVote: 'Phiếu Thị trưởng tính 2.',
    nobody: 'Không treo ai',
    nobodyHint: '(hoà hoặc cả bàn bỏ qua)',
    trialHeading: (name: string) => `Treo cổ ${name}?`,
    trialHint: 'Cả làng giơ tay, rồi một người bấm kết quả.',
    trialRule: 'Chỉ treo khi số tay Chết nhiều hơn số tay Sống. Người đang trên giàn cũng được giơ tay. Hai người yêu nhau không chọn Chết cho nhau.',
    hang: 'Treo',
    spare: 'Tha',
    toVerdict: 'Quyết định sống chết',
    confirmNobody: 'Xác nhận: không treo ai',
    confirm: 'Xác nhận',
    back: (clock: string) => `Quay lại thảo luận (${clock})`,
  },

  end: {
    title: 'Kết thúc',
    nightDeaths: (names: string) => `Đêm qua: ${names} đã chết.`,
    nightPeace: 'Đêm qua không ai chết.',
    open: 'Toàn bộ vai được lật. Nhật ký đầy đủ đã mở.',
    sideWin: (names: string) => `${names} (Kẻ chán đời) thắng phụ.`,
    alive: 'Sống sót',
    dead: 'Chết',
    lover: 'Cặp đôi',
    changed: (from: string, to: string) => `${from} → ${to}`,
    fullLog: 'Xem nhật ký đầy đủ',
    replay: 'Chơi lại với nhóm này',
    flip: 'Lật lại bài',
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
      'Thợ săn (chọn người đi cùng)',
      'Phù thủy',
    ],
    roles: 'Vai',
    skill: 'Kỹ năng',
    mayor: 'Thị trưởng',
    mayorTeam: 'Chức danh',
    mayorSkill: 'Được bầu trước ngày đầu, phiếu treo cổ tính 2. Chết thì mất chức, hoặc chọn người kế nhiệm nếu nhóm bật luật này.',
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
    card: 'Đọc lá bài thế nào',
    /** Everybody has an own phone. */
    cardHelp: [
      'Nhấn và giữ lá bài để xem. Thả tay là úp lại.',
      'Đỏ: Sói hoặc chết. Xanh lá: an toàn, đã khớp. Vàng: cần bạn chọn. Xanh dương: người yêu. Xám: không có việc.',
      'Lá của Sói: ô trên là người bầy đang cắn. "Đồng bọn" ở dưới cho biết từng Sói cắn ai, dấu tích là đã xác nhận.',
      'Ban ngày lá bài nằm ngay trên các nút bấm. Tiên tri giữ lá bài để xem lại kết quả soi.',
    ],
    witchWait: 'Lúc Sói chọn thì chưa tới lượt bạn: chạm 1 tên rồi Xác nhận cho giống mọi người. Lượt của bạn ở bước kế tiếp.',
    what: 'Làm gì',
    when: 'Khi nào',
    how: 'Bấm thế nào',
    tip: 'Người mới:',
    mayor: 'Thị trưởng',
    mayorTeam: 'Chức danh, không phải lá bài',
    mayorWhat: 'Phiếu treo cổ tính 2. Khi chết thì mất chức, hoặc chọn người kế nhiệm nếu nhóm bật luật này.',
    mayorWhen: 'Được cả làng bầu trước ngày đầu.',
  },

  practice: {
    title: 'Phòng tập',
    setup: 'Phòng tập · Thiết lập',
    role: (name: string) => `Vai của bạn (${name})`,
    options: 'Tùy chọn',
    next: 'Qua bước',
    start: 'Bắt đầu ở',
    starts: {
      night1: 'Đêm 1',
      justDied: 'Bạn vừa chết',
      mayor: 'Bạn đang là Thị trưởng',
      cubDead: 'Sói con đã chết, đêm nay cắn 2',
      diseasedBitten: 'Người bệnh đã bị cắn, đêm nay không cắn được',
      seerChecked: 'Đêm 2, đêm 1 đã soi một người',
      seerDead: 'Tiên tri vừa chết, đêm nay bạn lên thay',
      guarded: 'Đêm 2, đêm 1 đã che một người',
      usedHeal: 'Đêm 2, đã dùng bình cứu',
      usedPoison: 'Đêm 2, đã dùng bình độc',
      usedBoth: 'Đã dùng cả hai bình',
      twoBites: 'Đêm Sói cắn 2 người',
      noHeal: 'Hết bình cứu',
      noPoison: 'Hết bình độc',
      noPotions: 'Hết cả hai',
      hunterAimed: 'Đêm 2, đã nhắm một người',
      elderBitten: 'Đêm 2, đã mất 1 giáp',
      foolShown: 'Đêm 2, đã lật bài',
      spareWolves0: '0 Sói',
      spareWolves1: '1 Sói',
      spareWolves2: '2 Sói, bắt buộc đổi',
      turned: 'Đêm 2, đã bị cắn và thành Sói',
      pairVillage: 'Đêm 2, đã ghép 2 người cùng phe',
      pairWolf: 'Đêm 2, đã ghép 1 Dân + 1 Sói',
    },
    /** The state of the own role: the label, and what it is without a change. */
    presets: {
      witch: ['Bình của bạn', 'Còn cả hai'],
      hunter: ['Đã nhắm sẵn', 'Chưa nhắm'],
      elder: ['Giáp', 'Còn nguyên'],
      fool: ['Lá bài', 'Chưa lật'],
      thief: ['2 lá dư', 'Ngẫu nhiên'],
      cursed: ['Trạng thái', 'Chưa bị cắn'],
      cupid: ['Cặp đôi', 'Tự ghép ở đêm 1'],
    } as Partial<Record<RoleId, [label: string, none: string]>>,
    /** Whom the situation is about, by the own role. */
    startWith: { seer: 'Đêm 1 đã soi', guard: 'Đêm 1 đã che', hunter: 'Người đã nhắm' } as Partial<Record<RoleId, string>>,
    me: 'Bạn',
    random: 'Ngẫu nhiên',
    target: 'Sói nhắm vào',
    notMe: 'Không cắn bạn',
    mates: 'Đồng bọn',
    mateOptions: { follow: 'Theo bạn', differ: 'Chọn khác bạn', silent: 'Chưa chọn' },
    matesOnWolf: 'Khi bạn chọn cắn Sói, đồng bọn',
    matesOnWolfOptions: { random: 'Đồng ý hoặc từ chối ngẫu nhiên', agree: 'Luôn đồng ý', refuse: 'Luôn từ chối' },
    guard: 'Bảo vệ',
    guardOptions: { random: 'Ngẫu nhiên', cover: 'Đỡ đúng nạn nhân' },
    witch: 'Phù thủy',
    witchOptions: { random: 'Ngẫu nhiên', none: 'Không dùng bình', heal: 'Cứu nạn nhân', poisonMe: 'Độc bạn' },
    votes: 'Phiếu ban ngày',
    voteOptions: { random: 'Ngẫu nhiên', follow: 'Theo phiếu của bạn', me: 'Dồn vào bạn', tie: 'Hòa phiếu' },
    voteFor: (name: string) => `Dồn vào ${name}`,
    couple: 'Cặp đôi',
    coupleOptions: { random: 'Ngẫu nhiên', meVillage: 'Bạn + Dân', meWolf: 'Bạn + Sói', withoutMe: 'Không có bạn' },
    /** Why this cannot be played. */
    problems: {
      roleMissing: 'Bộ vai chưa có vai của bạn. Hãy thêm lá này.',
      mayorOff: 'Hãy bật "Chơi có Thị trưởng" ở mục Luật.',
      noCub: 'Tình huống này cần lá Sói con.',
      noDiseased: 'Tình huống này cần lá Người bệnh.',
      noSeer: 'Tình huống này cần lá Tiên tri.',
      fewWolves: 'Tình huống này cần thêm 1 Sói.',
      gameOver: 'Chết thêm 1 người là Sói thắng ngay. Hãy thêm người hoặc bớt Sói.',
      guardSelf: 'Luật đang tắt "Được tự bảo vệ".',
      coupleYou: 'Bạn vừa chết thì Cặp đôi không được có bạn.',
      coupleWolf: 'Không còn Sói nào khác để ghép với bạn.',
      foolWins: 'Luật đang để Thằng ngốc bị treo thì thắng, nên không có trạng thái đã lật.',
      turnedWins: 'Bạn thành Sói là phe Sói thắng ngay. Hãy thêm người hoặc bớt Sói.',
      noDeal: 'Bộ vai này không dựng được tình huống. Hãy đổi bộ vai hoặc tùy chọn.',
    },
    /** What happened before the first step. */
    note(start: string, names: string[], isWolf: boolean): string | null {
      const [first, second] = names;
      switch (start) {
        case 'seerChecked':
          return `Đêm 1 bạn đã soi ${first}: ${isWolf ? 'LÀ MA SÓI' : 'không phải Sói'}.`;
        case 'guarded':
          return `Đêm 1 bạn đã che ${first}.`;
        case 'usedHeal':
          return `Đêm 1 bạn đã cứu ${first}.`;
        case 'usedPoison':
          return `Đêm 1 bạn đã đầu độc ${first}.`;
        case 'usedBoth':
          return `Bạn đã cứu ${first} và đầu độc ${second}.`;
        case 'cubDead':
        case 'twoBites':
          return `Ngày 1 làng đã treo cổ ${first} (Sói con).`;
        case 'diseasedBitten':
          return `Đêm 1 bầy đã cắn ${first} (Người bệnh).`;
        case 'seerDead':
          return `Đêm 1 Sói đã cắn ${first} (Tiên tri).`;
        case 'hunterAimed':
          return `Đêm 1 bạn đã nhắm ${first}. Đêm nay đã xác nhận sẵn người này, vẫn đổi được.`;
        case 'elderBitten':
          return 'Đêm 1 bạn bị Sói cắn, giáp đã đỡ.';
        case 'foolShown':
          return 'Ngày 1 bạn bị treo cổ và đã lật bài.';
        case 'turned':
          return 'Đêm 1 bạn bị Sói cắn. Từ đêm nay bạn là Ma sói.';
        case 'pairVillage':
        case 'pairWolf':
          return `Đêm 1 bạn đã ghép ${first} và ${second}.`;
        default:
          return null;
      }
    },
    targetGone: (name: string) => `Không cắn được ${name} nữa: Sói chọn ngẫu nhiên.`,
    voteGone: (name: string) => `${name} đã bị loại: phiếu ngẫu nhiên.`,
    /** Instead of the texts of a real room. */
    skipBody: 'Người khác chọn theo "Tùy chọn". Bạn chưa xác nhận thì tính như hết giờ.',
    restartBody: 'Ván đang chơi sẽ bị hủy. Bạn về phần thiết lập, vai và tùy chọn được giữ nguyên.',
    notLoaded: 'Chưa mở được Phòng tập',
    reveal: 'Lật bài mọi người',
    again: 'Chơi lại',
    exit: 'Thoát',

    /** The state of the pack above the button, then on the held card. */
    packBar: {
      empty: 'Chạm một tên để chọn',
      split: 'Lệch mục tiêu · trao đổi lại',
      wait: 'Đang chờ Sói khác',
      ok: 'Đã đồng thuận',
    },
    packCard: { empty: 'Bạn chưa chọn', split: 'Lệch mục tiêu', wait: 'Đang chờ Sói khác', ok: 'Đã đồng thuận' },

    pickStep: 'Chọn bước',
    pickStepHint: 'Quay lại sẽ hủy các lựa chọn từ bước đó.',
    night: (night: number) => `Đêm ${night}`,
    day: (day: number) => `Ngày ${day}`,
    steps: {
      thief: 'Ăn trộm',
      cupid: 'Cupid',
      main: 'Sói · Tiên tri · Bảo vệ',
      witch: 'Phù thủy',
      dawn: 'Trời sáng',
      lastWords: 'Lời cuối',
      successor: 'Chọn Thị trưởng mới',
      heirResult: 'Thị trưởng mới',
      election: 'Bầu Thị trưởng',
      electionResult: 'Kết quả bầu Thị trưởng',
      discussion: 'Thảo luận',
      vote: 'Bầu treo cổ',
      gallows: 'Trăng trối',
      verdict: 'Vote Sống/Chết',
      result: 'Kết quả vote',
      fate: 'Sống hay chết',
      end: 'Tổng kết',
    },
    stepHere: 'Đang ở đây',
    stepBack: '↩ quay lại',
    stepOwn: 'lượt của bạn',
    accused: 'Ai lên giàn?',
    back: 'Quay lại',
    you: (name: string) => `${name} (bạn)`,
    stopped: 'Đã dừng lại',
    stops: {
      ended: () => 'Ván đã kết thúc trước khi tới bước bạn chọn.',
      accusedDead: (name: string) => `${name} đã chết trước khi bị đưa lên giàn.`,
      notAccused: (name: string) => `${name} không đủ phiếu để lên giàn.`,
      missed: () => 'Ván đã đi qua bước bạn chọn.',
    },

    drawer: 'Soi ván và ép kịch bản',
    force: 'Sói cắn đêm này',
    forceNone: 'Không ép',
    forceNobody: 'Không cắn ai',
    forceProblems: {
      day: 'Chỉ ép được ban đêm.',
      noBite: 'Đêm nay Sói không cắn được ai.',
      confirmed: 'Lựa chọn bạn đã xác nhận được giữ nguyên.',
      bitten: 'Bầy của bạn đã cắn xong đêm nay.',
    },
    facts: {
      potions: (heal: boolean, poison: boolean) => `Còn ${heal ? 1 : 0} bình cứu / ${poison ? 1 : 0} bình độc`,
      covered: (name: string | null) => (name === null ? 'Chưa che ai' : `Đã che ${name}`),
      aimed: (name: string | null) => (name === null ? 'Chưa nhắm ai' : `Đã nhắm ${name}`),
      checks: (names: string) => (names === '' ? 'Chưa soi ai' : `Đã soi ${names}`),
      check: (name: string, isWolf: boolean) => `${name} (${isWolf ? 'Sói' : 'không phải Sói'})`,
      armour: (left: number) => (left === 0 ? 'Đã hết giáp' : `Còn ${left} giáp`),
      foolShown: (canVote: boolean) => `Đã lật bài, ${canVote ? 'vẫn được bỏ phiếu' : 'mất quyền bỏ phiếu'}`,
      becameWolf: 'Đã thành Sói',
      wolves: (count: number) => `Còn ${count} Sói`,
      double: (tonight: boolean) => `Sói con đã chết: ${tonight ? 'đêm nay' : 'đêm tới'} cắn 2`,
      blocked: (tonight: boolean) => `${tonight ? 'Đêm nay' : 'Đêm tới'} Sói không cắn được`,
      cubLost: (tonight: boolean) => `Sói con chết trùng Người bệnh: ${tonight ? 'đêm nay' : 'đêm tới'} chỉ cắn 1`,
    },

    god: 'Nhìn xuyên bài',
    godTabs: { seats: 'Người chơi', night: 'Đêm', log: 'Nhật ký' },
    godAimed: 'Sói nhắm',
    godTurned: 'Sắp thành Sói',
    godLover: (name: string) => `♥ ${name}`,
    godDead: (cause: string) => `† ${cause}`,
    godOrder: 'Thứ tự đêm',
    godWorkers: {
      thief: 'Ăn trộm',
      cupid: 'Cupid',
      guard: 'Bảo vệ',
      wolf: 'Sói',
      seer: 'Tiên tri',
      hunter: 'Thợ săn',
      witch: 'Phù thủy',
    },
    godChoices: 'Lựa chọn',
    godBallots: 'Phiếu',
    godDeaths: 'Chết từ đêm qua',
    godNothing: 'Bước này chưa có lựa chọn nào.',
    godActs: {
      thief: 'đổi bài',
      cupid: 'ghép',
      guard: 'che',
      wolf: 'cắn',
      seer: 'soi',
      hunter: 'nhắm',
      witch: 'bình',
      heir: 'chọn Thị trưởng',
    },
    godNobody: 'không ai',
    godKeeps: 'giữ nguyên',
    godHeal: (name: string) => `cứu ${name}`,
    godPoison: (name: string) => `độc ${name}`,
    godNoPotion: 'không dùng',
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
      joinHint: 'Nhập mã 4 ký tự trên máy chủ phòng. Nếu máy còn nhớ ghế, bạn vào thẳng.',
      newTitle: 'Bạn tên gì?',
      newHint: (code: string) => `Bạn đang vào phòng ${code}.`,
      next: 'Tiếp tục',
      checking: 'Đang tìm phòng…',
      noSeat: 'Ván đã bắt đầu và không có ghế nào đang mất kết nối.',
      otherCode: 'Đổi mã phòng',
      code: 'Mã phòng',
      name: 'Tên của bạn',
      namePlaceholder: 'Ví dụ: Minh',
      creating: 'Đang tạo phòng…',
      joining: 'Đang vào phòng…',
      codeLength: 'Mã phòng gồm 4 ký tự.',
      nameMissing: 'Hãy nhập tên của bạn.',
    },

    /** Back to the own seat from a device that the room does not know. */
    claim: {
      title: 'Vào lại ván',
      whoGame: 'Bạn là ai trong ván này?',
      whoLobby: 'Bạn đã ở phòng này?',
      hintGame: 'Chọn đúng tên của bạn, chủ phòng sẽ duyệt.',
      hintLobby: 'Chọn tên của bạn để nhận lại ghế. Chủ phòng sẽ duyệt.',
      seats: 'Ghế đang mất kết nối',
      newPlayer: 'Tôi là người mới',
      waiting: 'Chờ chủ phòng duyệt…',
      waitingHint: (name: string) => `Bạn xin vào lại ghế của ${name}. Vai chỉ hiện sau khi được duyệt.`,
      cancel: 'Hủy yêu cầu',
      rejected: 'Chủ phòng đã từ chối',
      rejectedHint: (name: string) => `Ghế của ${name} được giữ nguyên. Hãy hỏi lại chủ phòng.`,
      gone: 'Yêu cầu không còn hiệu lực',
      goneHint: 'Ghế này đã có người nhận, hoặc phòng đã đóng.',
      again: 'Chọn lại',
      /** For the host. */
      ask: (name: string) => `Có người xin vào lại ghế của ${name}`,
      askHint: (name: string, left: number) => `Hỏi ${name} trước khi cho vào.${left > 0 ? ` Còn ${left} yêu cầu nữa.` : ''}`,
      reject: 'Từ chối',
      approve: 'Cho vào',
    },

    share: {
      room: 'Phòng',
      label: (code: string) => `Chia sẻ link vào phòng ${code}`,
      title: (code: string) => `Ma Sói · Phòng ${code}`,
      copied: 'Đã copy link mời',
      link: 'Link vào phòng',
      linkHint: 'Nhấn giữ đường link để copy.',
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
      moved: 'Ghế đã chuyển sang máy khác',
      movedHint: 'Chủ phòng đã duyệt cho một máy khác nhận ghế của bạn. Nếu không phải bạn, hãy báo chủ phòng.',
      gone: 'Phòng không còn nữa',
      goneHint: 'Phòng đã đóng hoặc đã hết hạn.',
      lost: 'Mất kết nối. Đang kết nối lại… Ghế của bạn được giữ.',
      back: 'Đã kết nối lại.',
    },

    lobby: {
      title: 'Sảnh chờ',
      people: (count: number) => `${count} người`,
      lastGame: (winner: string) => `Ván vừa xong: ${winner}`,
      lastGameHint: 'Xem được tới khi ván mới bắt đầu.',
      lastLog: 'Xem nhật ký ván vừa xong',
      lastLogTitle: 'Nhật ký ván vừa xong',
      old: 'Bản cũ',
      outdated: (names: string) => `Chưa bắt đầu được: ${names} đang dùng bản cũ.`,
      outdatedHint: 'Máy họ sẽ tự cập nhật trong giây lát. Nếu không, nhờ họ đóng rồi mở lại app, hoặc mời ra (✕) ở mục Người chơi.',
      codeHint: 'Mã phòng · chạm để chia sẻ',
      leave: 'Thoát',
      tabs: 'Mục của sảnh chờ',
      players: (count: number) => `Người chơi (${count})`,
      roles: 'Roles',
      rules: 'Luật & giờ',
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
      toRoles: 'Tiếp: chia roles',
      missing: (count: number) => `Cần từ ${MIN_PLAYERS} người. Còn thiếu ${count}.`,
      start: 'Bắt đầu ván',
      starting: 'Đang chia vai…',
      wolfTie: 'Khi phiếu cắn bị hòa',
      wolfTieOptions: { random: 'Ngẫu nhiên trong nhóm hòa', none: 'Không cắn ai' } satisfies Record<WolfTie, string>,
      room: 'Phòng',
      continueWithoutHost: 'Chủ phòng mất mạng quá 60 giây: ai cũng bấm tiếp được',
      keepAwake: 'Giữ màn hình luôn sáng',
      nightWaitsForAll: 'Đêm đợi mọi người chọn xong',
      showNightLabels: 'Hiện nhãn hành động ngoài lá bài',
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
      withWolfBite: 'Sói được cắn Sói khi cả bầy cùng xác nhận.',
      withMustBite: 'Sói phải cắn 1 người.',
      withCubOnly: 'Người bệnh trùng Sói con: Sói vẫn cắn được 1 người.',
      withWait: 'Đêm không đếm ngược, đợi mọi người chọn xong.',
      withoutLabels: 'Ban đêm không hiện nhãn hành động ngoài lá bài.',
    },

    game: {
      menu: 'Menu',
      players: 'Người chơi',
      aliveCount: (count: number) => `Còn sống ${count}`,
      /** The second line of the header at night. */
      nightLine: (night: number) => `Đêm ${night}`,
      aliveShort: (count: number) => `Còn ${count}`,
      out: 'Đã loại',
      alive: 'Sống',
      leave: 'Rời máy này khỏi ván',
      leaveHint: (code: string) => `Ghế vẫn được giữ: vào lại bằng mã phòng ${code}.`,
      confirm: 'Xác nhận',
      change: 'Đổi lựa chọn',
      /** For every role alike. What counts may depend on the pack, so only the card tells it. */
      confirmAgain: 'Nhớ bấm Xác nhận lại. Giữ lá bài để xem lựa chọn nào đang tính.',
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
      skipSpeechTitle: 'Kết thúc lời cuối?',
      skipSpeechBody: 'Người đang nói sẽ dừng ở đây, ván sang bước tiếp theo.',
      skipHeirTitle: 'Chọn người kế nhiệm ngẫu nhiên?',
      skipHeirBody: 'Thị trưởng không chọn nữa. App chọn một người còn sống.',
      wait: 'Chờ thêm',
      /** A night that waits for everybody. Must not tell whether somebody is missing. */
      skipIn: (seconds: number) => `Bỏ qua (${seconds})`,
      skipNightTitle: 'Bỏ qua bước này?',
      skipNightBody:
        'Ai chưa gửi lựa chọn coi như không làm gì. Bầy Sói chưa thống nhất thì tính theo số phiếu.',
      skipStandIn: 'Bỏ qua thay chủ phòng',
    },

    night: {
      /** Must not tell who has finished. */
      sent: 'Đã ghi nhận. Giữ lá bài để kiểm tra. Chờ hết giờ hoặc chủ phòng bấm "Tiếp tục".',
      allSent: 'Mọi người đã xác nhận.',
      sentWaiting: 'Đã ghi nhận. Giữ lá bài để kiểm tra. Chờ mọi người chọn xong.',
      noClock: 'Đợi mọi người chọn xong, không đếm ngược.',
      steps: {
        thief: 'Bước Ăn trộm',
        cupid: 'Bước Cupid',
        main: 'Lượt đêm chung',
        witch: 'Bước Phù thủy',
      } satisfies Record<NightRound, string>,
      moon: '① Trăng',
      star: '② Sao',
      none: 'Không chọn ai',
      /** For every role, when a wolf may bite itself. */
      ownName: 'Bạn đang chọn tên mình. Bấm lần nữa để xác nhận.',
      /** For every role, whatever makes the choice invalid. */
      invalid: 'Lựa chọn không hợp lệ. Hãy chọn lại.',
      /** The labels on the names: while picking, then once confirmed. */
      labels: {
        wolf: ['cắn', 'đã cắn'],
        seer: ['soi', 'đã soi'],
        guard: ['che', 'đã che'],
        hunter: ['bắn', 'đã bắn'],
        heal: ['cứu', 'đã cứu'],
        poison: ['độc', 'đã độc'],
        idle: ['chọn', 'đã chọn'],
      } as const,
      coupled: 'đã ghép',
      mate: 'sói',
      notAllowed: 'không hợp lệ',
      /** Spoken for the heart. */
      heart: 'tim',
      spare: (index: number) => `Lá ${index + 1}`,
      dead: 'Bạn đã chết.',
      deadHint: 'Giữ im lặng và chờ trời sáng.',
    },

    /**
     * The own card. The cover is the same for every role. Everything else is seen by its owner only, while held:
     * one highlight and short chips, the full texts are in the role sheet.
     */
    card: {
      cover: (name: string) => `Lá bài của ${name}`,
      own: 'Lá bài của bạn',
      hold: 'Nhấn và giữ',
      holdNight: 'để xem.',
      holdDay: 'để xem vai và tin riêng đêm qua.',
      thumb: 'Giữ ngón tay ở đây',
      teams: { wolf: 'Phe Sói', village: 'Phe Dân', third: 'Độc lập', special: 'Đặc biệt' } satisfies Record<Team, string>,

      isNew: 'Vai mới',
      lover: 'Người yêu',
      loverIs: (name: string) => `Người yêu: ${name}`,
      tapName: 'Chạm 1 tên',
      tapLikeAll: 'Chạm 1 tên cho giống mọi người',
      tapSpare: 'Chạm 1 lá cho giống mọi người',
      ignored: (names: string) => `${names}: không tính`,
      /** While the player changes a confirmed choice. */
      oldChoice: { kept: 'Chưa xác nhận: cũ vẫn tính', lost: 'Cũ không còn tính' },
      /** Why the choice cannot be confirmed. Only here: outside the reason is not told. */
      problems: {
        self: 'KHÔNG CHỌN ĐƯỢC MÌNH · CHỌN LẠI',
        repeat: 'ĐÊM TRƯỚC ĐÃ CHE · CHỌN LẠI',
        wolf: 'KHÔNG CẮN ĐƯỢC SÓI · CHỌN LẠI',
        poisonSelf: 'KHÔNG ĐỘC ĐƯỢC MÌNH · CHỌN LẠI',
        samePlayer: 'CỨU VÀ ĐỘC CÙNG 1 NGƯỜI · CHỌN LẠI',
      },
      counts: 'Đang tính',

      idle: 'Ngủ yên',
      witchWait: ['Chờ Sói', 'Lượt sau'] as const,
      witchWaitTap: 'Chạm 1 tên + Xác nhận',

      checked: 'Bạn soi',
      lastCheck: 'Đêm qua soi',
      isWolf: 'SÓI',
      isSafe: 'KHÔNG PHẢI SÓI',
      seer: 'Soi ai?',
      seerPick: 'Soi',
      seerConfirm: 'Xác nhận để xem',
      seerNone: 'Chưa soi ai',
      seerLocked: 'Không đổi được',

      guard: 'Che ai?',
      guardPick: 'Che',
      guardNone: 'Không che ai',
      lastNight: 'Đêm trước:',

      hunter: 'Kéo theo ai?',
      hunterPick: 'Kéo theo',
      hunterNone: 'Không ai',
      hunterHint: 'Nếu bạn chết đêm nay',

      cupid: 'Ghép đôi',
      cupidHints: ['Chạm 2 tên', 'Được chọn mình', 'Thiếu: ngẫu nhiên'] as const,

      spare: (index: number) => `LÁ ${index + 1}`,
      sparePicked: (index: number) => `LÁ ${index + 1} · ĐÃ CHỌN`,
      thiefKeep: 'Không chọn = Dân',
      thiefForced: 'Bắt buộc đổi',

      victims: 'Sói cắn',
      victimHidden: 'Đã ẩn',
      nobody: 'Không ai',
      heal: '① CỨU',
      poison: '② ĐỘC',
      used: 'Đã dùng',
      unused: 'Không dùng',
      healTap: 'Chạm ①',
      poisonTap: 'Chạm ② + tên',
      needsStar: 'Chạm ② để tính',
      /** The lit symbol does nothing. */
      moonIdle: 'TRĂNG KHÔNG CỨU AI',
      starIdle: 'SAO KHÔNG TÍNH',
      onePotion: '1 bình/đêm',
      noPotion: 'Không dùng: bấm Xác nhận',
      secondVictim: '① lần nữa: người thứ 2',
      noSelfHeal: 'Không được tự cứu',

      goal: 'Mục tiêu',
      healLeft: 'Cứu: còn',
      healUsed: 'Cứu: đã dùng',
      poisonLeft: 'Độc: còn',
      poisonUsed: 'Độc: đã dùng',
      loverTrial: (name: string) => `CHỌN GÌ CHO ${name.toLocaleUpperCase('vi')} CŨNG TÍNH SỐNG`,
      loverBallot: 'Treo người yêu = Không vote',
      keepSecret: 'Đừng để lộ',

      wolf: {
        /** By the number of bites, in the night after the Wolf Cub died. */
        cub: ['SÓI CON CHẾT', 'SÓI CON CHẾT · CHỈ CẮN 1', 'SÓI CON CHẾT · CẮN 2'] as const,
        sick: 'Đã cắn Người bệnh',
        tonight: 'ĐÊM NAY',
        noBite: 'KHÔNG CẮN ĐƯỢC',
        noBiteWhy: 'Bầy đã cắn Người bệnh',
        ask: 'BẦY CẮN AI?',
        askAlone: 'BẠN CẮN AI?',
        /** By the number of bites. */
        tap: ['', 'Chạm 1 tên bên dưới', 'Chạm tối đa 2 tên'] as const,
        split: 'CHƯA KHỚP',
        bites: (count: number) => (count > 1 ? `BẦY CẮN ${count} NGƯỜI` : 'BẦY CẮN'),
        bitesAlone: (count: number) => (count > 1 ? `BẠN CẮN ${count} NGƯỜI` : 'BẠN CẮN'),
        nobody: 'KHÔNG AI',
        nobodyVote: 'Không cắn',
        or: 'hay',
        votes: (count: number) => `${count} phiếu`,
        isLover: 'người yêu',
        isWolf: 'Sói',
        pickSame: 'Chọn giống nhau',
        waitMates: 'Chờ đồng bọn chọn',
        meWaiting: 'Bạn chưa chọn',
        press: 'Bấm Xác nhận',
        agreed: 'Đã khớp',
        agreedPress: 'Đã khớp · bấm Xác nhận',
        again: 'Xác nhận lại',
        changed: 'BẦY ĐỔI Ý · XÁC NHẬN LẠI',
        selfBite: 'BẠN ĐANG CẮN CHÍNH MÌNH',
        loverBite: 'BẠN ĐANG CẮN NGƯỜI YÊU',
        loverAimed: 'BẦY ĐANG NHẮM NGƯỜI YÊU',
        mustBite: 'Phải cắn 1',
        wholePack: 'Cắn Sói: cần cả bầy',
        tie: { random: 'Hòa: cắn ngẫu nhiên', none: 'Hòa: không cắn' } satisfies Record<WolfTie, string>,
        sure: (count: number, total: number) => `Xác nhận ${count}/${total}`,
        pack: 'Đồng bọn',
        sureKey: 'đã xác nhận',
        isSure: 'đã xác nhận',
        isDraft: 'chưa xác nhận',
        me: 'Bạn',
        rowBite: 'cắn →',
        rowNobody: 'không cắn ai',
        rowWaiting: 'chưa chọn',
        dead: 'đã chết',
        alone: 'Không có: chỉ mình bạn là Sói',
      },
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
