import { ROLES } from '../engine';
import type { ActionError, DeathCause, LogEntry, PlayerId, PollResult, RoleId, SetupError, Team, Timers, Winner } from '../engine';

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
      return 'Cần ít nhất 1 Ma sói.';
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
      return `Bầy Sói chọn ${name(params.id)}.`;
    case 'wolvesNone':
      return 'Bầy Sói không cắn ai.';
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

export function resultText({ outcome }: PollResult, names: string[]): string {
  switch (outcome.type) {
    case 'revote':
      return 'Hòa phiếu. Bầu lại một lần.';
    case 'mayor':
      return `${outcome.random ? 'Vẫn hòa, app chọn ngẫu nhiên. ' : ''}${names[outcome.id]} là Thị trưởng. Phiếu treo cổ tính 2.`;
    case 'nobody':
      return outcome.reason === 'tie' ? 'Hòa phiếu: không ai bị treo.' : 'Toàn phiếu trắng: không ai bị treo.';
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
    less: (role: string) => `Bớt ${role}`,
    more: (role: string) => `Thêm ${role}`,
    thiefHint: 'Có Ăn trộm: app tự thêm 2 lá Dân vào bộ rồi để dư 2 lá ngẫu nhiên.',
    useSuggestion: 'Dùng lại gợi ý',
    toRules: 'Tiếp: luật và thời gian',
    start: 'Bắt đầu ván',
    houseRules: 'Luật nhóm',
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
  },

  lock: {
    pass: 'Chuyền máy cho',
    hint: 'Người khác không nhìn màn hình.',
    ballotHint: 'Phiếu của bạn là bí mật.',
    unlock: (name: string) => `Tôi là ${name} – mở khóa`,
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
    wolf: 'Ma sói: chọn nạn nhân.',
    pack: (names: string) => `Đồng bọn: ${names || 'không có'}.`,
    packChose: (name: string) => `Bầy đang chọn ${name}. Giữ nguyên hoặc đổi.`,
    packNone: 'Bầy chưa chọn ai.',
    wolfTag: 'Sói',
    seer: 'Tiên tri: soi 1 người.',
    seerHint: 'Chạm vào một người để xem kết quả.',
    seerOnce: 'Mỗi đêm chỉ soi được 1 người.',
    seerWolf: (name: string) => `${name} LÀ MA SÓI.`,
    seerSafe: (name: string) => `${name} không phải Sói.`,
    witch: 'Phù thủy',
    witchVictim: (name: string) => `Đêm nay Sói cắn ${name}.`,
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
    title: (day: number) => `Ngày ${day}`,
    discussionTitle: (day: number) => `Ngày ${day} · Thảo luận`,
    discussion: 'Cả làng thảo luận',
    alive: (count: number) => `Còn sống (${count})`,
    mayorTag: 'Thị trưởng',
    foolTag: 'Thằng ngốc',
    noVoteTag: 'không được bỏ phiếu',
    pause: 'Tạm dừng',
    resume: 'Tiếp tục đếm',
    toVote: 'Sang bỏ phiếu',
  },

  poll: {
    election: 'Bầu Thị trưởng',
    lynch: 'Bỏ phiếu treo cổ',
    turn: (label: string, index: number, total: number) => `${label} · ${index}/${total}`,
    electionHint: 'Thị trưởng có phiếu treo cổ tính 2.',
    lynchHint: 'Hòa phiếu thì không ai bị treo.',
    second: 'Đây là lượt bầu lại.',
    voters: (count: number) => `Bỏ phiếu kín, ${count} người lần lượt cầm máy. Được bỏ phiếu trắng.`,
    start: 'Bắt đầu bỏ phiếu',
    votes: (name: string) => `${name} bỏ phiếu`,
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
    again: 'Bầu lại',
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
    wiki: 'Luật chơi',
    nightOrder: 'Thứ tự đêm',
    nightSteps: [
      'Ăn trộm (chỉ đêm 1)',
      'Cupid (chỉ đêm 1)',
      'Cặp đôi nhận mặt (chỉ đêm 1)',
      'Bảo vệ',
      'Ma sói (cả bầy tối đa 1 nạn nhân)',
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
};
