import type { HouseRules, RoleId } from '../engine';

export interface RoleGuide {
  what: string;
  when: string;
  /** Advice for somebody who plays the role for the first time. */
  tip: string;
}

const WITCH_SELF_HEAL: Record<HouseRules['witchSelfHeal'], string> = {
  off: 'Không được tự cứu.',
  first: 'Chỉ được tự cứu ở đêm 1.',
  always: 'Được tự cứu.',
};

function foolText({ fool, mayor }: HouseRules): string {
  if (fool === 'win') return 'Bị treo cổ thì thắng độc lập.';
  if (fool === 'noVote') return 'Bị treo cổ lần đầu thì lật bài và sống tiếp, nhưng mất quyền bỏ phiếu.';
  return mayor
    ? 'Bị treo cổ lần đầu thì lật bài, sống tiếp, vẫn bỏ phiếu nhưng không ứng cử Thị trưởng.'
    : 'Bị treo cổ lần đầu thì lật bài, sống tiếp và vẫn bỏ phiếu.';
}

/** What the Witch taps in her own step. Null without a potion. `roles`: the deck, the same for everybody. */
export function witchGuide(
  { heal, poison }: { heal: boolean; poison: boolean },
  { witchBothPotions }: HouseRules,
  roles: RoleId[],
): string | null {
  if (!heal && !poison) return null;
  return [
    heal && '① Trăng = cứu.',
    heal && roles.includes('wolfCub') && 'Đêm có 2 nạn nhân: bấm ① lần nữa để cứu người thứ hai.',
    poison && '② Sao = độc, chạm ② rồi chạm tên.',
    heal && poison && !witchBothPotions && 'Mỗi đêm chỉ dùng 1 bình.',
    'Xong bấm Xác nhận. Không dùng bình thì bấm Xác nhận luôn.',
  ]
    .filter(Boolean)
    .join(' ');
}

/** Explains every role under the rules of the group. The same for every reader. */
export function roleGuide(rules: HouseRules): Record<RoleId, RoleGuide> {
  const sentences = (...parts: (string | false)[]) => parts.filter(Boolean).join(' ');
  return {
    werewolf: {
      what: sentences(
        rules.wolfMustBite ? 'Cả bầy cùng chọn 1 người để cắn, đêm nào cũng phải cắn.' : 'Cả bầy cùng chọn tối đa 1 người để cắn. Sói xác nhận mà không chọn tên nào là 1 phiếu không cắn: tên phải nhiều phiếu hơn mới bị cắn, bằng nhau thì theo luật hòa phiếu.',
        rules.wolfBiteWolf
          ? 'Sói biết nhau. Chỉ cắn được một Sói (kể cả chính mình) khi mọi Sói còn sống cùng chọn và xác nhận người đó.'
          : 'Sói biết nhau và không cắn được Sói.',
      ),
      when: 'Mỗi đêm, ở bước của Sói.',
      tip: 'Ban ngày hãy cư xử như dân. Đừng bênh đồng bọn quá lộ liễu.',
    },
    wolfCub: {
      what: 'Cắn cùng bầy. Khi Sói con chết (vì bất cứ lý do gì), đêm kế tiếp bầy được cắn 2 người.',
      when: 'Mỗi đêm; quyền cắn 2 chỉ có ở đêm ngay sau khi chết.',
      tip:
        rules.diseasedCub === 'cubOnly'
          ? 'Nếu đêm đó trùng với Người bệnh vừa bị cắn thì bầy chỉ cắn được 1 người, quyền cắn 2 không dời sang đêm sau.'
          : 'Nếu đêm đó bầy bị Người bệnh chặn thì quyền cắn 2 mất luôn, không dời sang đêm sau.',
    },
    seer: {
      what: 'Soi 1 người để biết người đó có phải Sói không.',
      when: 'Mỗi đêm, một người một lần.',
      tip: 'Đừng khai quá sớm, Sói sẽ cắn bạn. Kẻ bị nguyền chưa bị cắn sẽ soi ra không phải Sói.',
    },
    apprentice: {
      what: 'Khi Tiên tri chết, bạn thành Tiên tri và được soi.',
      when: 'Từ đêm kế tiếp sau khi Tiên tri chết.',
      tip: 'Chết trước hoặc cùng lúc với Tiên tri thì không lên thay.',
    },
    guard: {
      what: 'Bảo vệ 1 người khỏi bị Sói cắn trong đêm.',
      when: 'Mỗi đêm.',
      tip: sentences(
        rules.guardSelf ? 'Được tự bảo vệ.' : 'Không được tự bảo vệ.',
        rules.guardNoRepeat && 'Không được bảo vệ cùng một người 2 đêm liền.',
        'Chỉ chống Sói cắn, không chống độc, treo cổ hay Thợ săn kéo theo.',
      ),
    },
    witch: {
      what: 'Có 1 bình cứu và 1 bình độc, mỗi bình dùng một lần cả ván.',
      when: 'Mỗi đêm, sau Sói.',
      tip: sentences(
        rules.witchBothPotions ? 'Được dùng cả 2 bình trong một đêm.' : 'Mỗi đêm chỉ được dùng 1 bình.',
        WITCH_SELF_HEAL[rules.witchSelfHeal],
        rules.witchHideVictim && 'Hết bình cứu thì không được biết ai bị cắn.',
      ),
    },
    hunter: {
      what: 'Chọn 1 người đi cùng, được không chọn. Nếu bạn chết đêm đó, người ấy chết theo.',
      when: 'Mỗi đêm, cùng lúc với Bảo vệ, Sói và Tiên tri.',
      tip: sentences(
        rules.hunterLynch ? 'Bị treo cổ thì kéo theo người đã chọn đêm liền trước.' : 'Bị treo cổ thì không kéo theo ai.',
        rules.hunterAlwaysShoots
          ? 'Chết vì độc hoặc theo Cặp đôi cũng kéo theo.'
          : 'Chết vì độc hoặc theo Cặp đôi thì không kéo theo ai.',
      ),
    },
    cupid: {
      what: 'Ghép 2 người thành Cặp đôi (có thể có chính mình). Một người chết, người kia chết theo.',
      when: 'Chỉ đêm 1.',
      tip: 'Người trong Cặp đôi không treo được nhau: phiếu treo người kia tính là Không vote; khi người kia trên giàn, chọn Sống hay Chết đều tính là Sống. Cặp 1 Sói và 1 người khác phe thắng riêng khi chỉ còn hai người.',
    },
    elder: {
      what: `Chịu được ${rules.elderArmour} lần Sói cắn.`,
      when: 'Tự động, bạn không cần làm gì.',
      tip: 'Độc, treo cổ và Thợ săn kéo theo vẫn giết được Già làng.',
    },
    fool: {
      what: foolText(rules),
      when: 'Khi bị treo cổ.',
      tip: 'Bị Sói cắn hay trúng độc thì vẫn chết như thường.',
    },
    thief: {
      what: 'Được đổi sang 1 trong 2 lá bài dư.',
      when: 'Chỉ đêm 1.',
      tip: 'Giữ nguyên thì tính như Dân. Cả 2 lá dư đều là Sói thì bắt buộc đổi.',
    },
    tanner: {
      what:
        rules.tanner === 'end'
          ? 'Thắng nếu bị dân làng treo cổ, ván kết thúc ngay.'
          : 'Thắng phụ nếu bị dân làng treo cổ, ván vẫn chơi tiếp.',
      when: 'Ban ngày, khi bỏ phiếu.',
      tip: 'Hãy đáng ngờ vừa đủ. Bị Sói cắn thì không thắng.',
    },
    cursed: {
      what: 'Là dân, soi ra không phải Sói. Bị Sói cắn thì không chết mà thành Ma sói.',
      when: 'Được báo ở lượt đêm kế tiếp sau khi bị cắn.',
      tip: 'Được bảo vệ hoặc được cứu thì không biến. Vừa bị cắn vừa trúng độc thì chết.',
    },
    diseased: {
      what: 'Nếu chết vì Sói cắn, đêm kế tiếp Sói không cắn được ai.',
      when: 'Tự động, bạn không cần làm gì.',
      tip: sentences(
        'Chết vì lý do khác thì không có tác dụng.',
        rules.diseasedCub === 'cubOnly' && 'Trùng với Sói con vừa chết: Sói vẫn cắn được 1 người, chỉ mất quyền cắn 2.',
      ),
    },
    villager: {
      what: 'Không có kỹ năng đêm. Suy luận và bỏ phiếu.',
      when: 'Ban ngày.',
      tip: 'Ban đêm vẫn bấm như mọi người. Hãy để ý ai nói mâu thuẫn hoặc đổi phe đột ngột.',
    },
  };
}

/** A few words for the held card by day. `fact`: what to know about the own role, if anything. */
export function dayGoal(role: RoleId, rules: HouseRules): { goal: string; fact: string | null } {
  const village = (fact: string | null = null) => ({ goal: 'Treo cổ Sói', fact });
  switch (role) {
    case 'werewolf':
    case 'wolfCub':
      return { goal: 'Đừng để lộ', fact: null };
    case 'tanner':
      return { goal: 'Bị treo cổ', fact: 'Chết đêm thì không thắng' };
    case 'fool':
      if (rules.fool === 'win') return { goal: 'Bị treo cổ', fact: null };
      return village('Treo lần đầu: được sống');
    case 'elder':
      return village(`Chịu được ${rules.elderArmour} lần Sói cắn`);
    case 'cursed':
      return village('Sói cắn thì hóa Sói');
    case 'diseased':
      return village('Sói cắn: đêm sau bầy bị chặn');
    case 'apprentice':
      return village('Tiên tri chết: bạn lên thay');
    case 'hunter':
      return village(rules.hunterLynch ? 'Bị treo: kéo theo người đã chọn' : 'Bị treo: không kéo theo ai');
    case 'thief':
      return village('Tính như Dân');
    default:
      return village();
  }
}

const present = (items: (string | false)[]) => items.filter((item) => item !== false);

export function nightFlow(roles: RoleId[]): string[] {
  const has = (role: RoleId) => roles.includes(role);
  return present([
    has('thief') && 'Ăn trộm (đêm 1)',
    has('cupid') && 'Cupid (đêm 1)',
    present([has('guard') && 'Bảo vệ', 'Ma sói', has('seer') && 'Tiên tri', has('hunter') && 'Thợ săn']).join(', '),
    has('witch') && 'Phù thủy',
  ]);
}

export function dayFlow(rules: HouseRules): string[] {
  return present([
    'Trời sáng: công bố ai đã chết, không nói vai.',
    rules.nightLastWords && 'Người chết đêm qua lần lượt nói lời cuối.',
    rules.mayor && rules.mayorSuccessor && 'Thị trưởng chết thì chọn người kế nhiệm, có tác dụng từ vòng sau.',
    rules.mayor && 'Ngày đầu: cả làng bầu Thị trưởng (phiếu treo cổ tính 2).',
    'Thảo luận: tìm ra Sói.',
    'Bỏ phiếu: người nhiều phiếu nhất lên giàn nói lời cuối. Hòa phiếu thì không ai lên giàn.',
    'Cả làng chọn sống hay chết: chỉ bị treo khi phiếu Chết nhiều hơn phiếu Sống.',
    'Phán quyết: báo người trên giàn CHẾT hay SỐNG, không nói vai, rồi sang đêm.',
  ]);
}

export function winText({ wolfWin }: HouseRules): string {
  return `Dân thắng khi hết Sói. ${
    wolfWin === 'parity'
      ? 'Sói thắng khi số Sói bằng hoặc nhiều hơn số người còn lại.'
      : 'Sói thắng khi không còn ai thuộc phe Dân làng.'
  }`;
}
