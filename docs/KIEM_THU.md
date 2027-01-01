# Kiểm thử: vai, luật, chống gian lận

## 1. Cách chạy

| Lệnh | Làm gì |
|---|---|
| `npm test` | Chạy mọi test, rồi chạy test luật Firebase trên emulator |
| `npm test -- tests/role-options.test.ts` | Chỉ chạy file này |
| `npm run test:rules` | Chỉ chạy test luật Firebase. Thiếu Java 21 thì báo lỗi |
| `npm run check` | Kiểm kiểu dữ liệu |
| `npm run build` | Build và sinh lại `api/room.js` |

Test luật Firebase cần **Java 21 trở lên**. Không có thì `npm test` in dòng `SKIPPED` và bỏ qua phần này, các test khác vẫn chạy. Bản JDK giải nén ra thư mục là đủ, chỉ cần đặt `JAVA_HOME` cho cửa sổ lệnh đang mở (PowerShell):

```
$env:JAVA_HOME = "$env:USERPROFILE\.jdks\temurin-21\jdk-21.0.13.1+2"
npm test
```

Emulator dùng project giả `demo-masoi`, không chạm project Firebase thật và không cần khóa. Lần đầu chạy cần mạng để tải emulator.

## 2. Bảng vai → test

Mọi vai có một test trong `tests/role-options.test.ts`, nhóm `every role`, chơi bằng đúng yêu cầu mà điện thoại gửi lên API (chạy trên kho dữ liệu trong bộ nhớ).

| Vai | Test trong `every role` | Test chi tiết hơn (`tests/engine-rules.test.ts`) |
|---|---|---|
| Dân thường | `Dân thường: has no action at night, and wins with the village` | `GĐ-1 win conditions` |
| Ma sói | `Ma sói: bites one player a night, and wins at parity` | `wolves (§2A)`, `a pack that may bite wolves` |
| Sói con | `Sói con: hunts with the pack, and its death gives two bites` | `Wolf Cub` |
| Tiên tri | `Tiên tri: learns whether one player is a wolf` | `Seer` |
| Tiên tri tập sự | `Tiên tri tập sự: becomes the Seer in the night after the death` | `Apprentice Seer` |
| Bảo vệ | `Bảo vệ: saves the covered player from the bite` | `GĐ-2 Guard` |
| Phù thủy | `Phù thủy: heals the victim and poisons, each potion once` | `GĐ-3 Witch` |
| Thợ săn | `Thợ săn: takes the picked player along` | `GĐ-5 Hunter and death chains` |
| Cupid | `Cupid: makes a couple that dies together` | `GĐ-1 win conditions` |
| Già làng | `Già làng: survives the first bite only` | `GĐ-4 Elder` |
| Thằng ngốc | `Thằng ngốc: survives the first hanging and shows the card` | `GĐ-6 Fool and Tanner` |
| Ăn trộm | `Ăn trộm: swaps for a spare card and plays it the same night` | `GĐ-8 Thief` |
| Kẻ chán đời | `Kẻ chán đời: wins when hanged` | `GĐ-6 Fool and Tanner` |
| Kẻ bị nguyền | `Kẻ bị nguyền: turns into a wolf when bitten` | `Cursed` |
| Người bệnh | `Người bệnh: blocks the bite of the next night when bitten` | `Diseased` |

Chơi trọn ván với đủ 15 vai: `full games with all 15 roles` (`tests/online-authority.test.ts`), `reach the end with all 15 roles, each of them dealt to a bot and to the host` (`tests/bots.test.ts`).

## 3. Bảng option → test

Nhóm `every house rule` và `every room setting` trong `tests/role-options.test.ts`, mỗi giá trị một test tên `<option> = <giá trị>`. Bảng test được khóa bằng kiểu dữ liệu: thêm vai, option hoặc giá trị mới mà không viết test thì `npm run check` báo lỗi.

| Option trên màn hình | Tên test |
|---|---|
| Chơi có Thị trưởng | `mayor = true`, `mayor = false` |
| Thị trưởng chọn người kế nhiệm | `mayorSuccessor = true`, `mayorSuccessor = false` |
| Bảo vệ: Được tự bảo vệ | `guardSelf = true`, `guardSelf = false` |
| Bảo vệ: Không che 1 người 2 đêm liền | `guardNoRepeat = true`, `guardNoRepeat = false` |
| Phù thủy: Ẩn nạn nhân khi hết bình cứu | `witchHideVictim = true`, `witchHideVictim = false` |
| Phù thủy: Bỏ lượt khi hết cả 2 bình | `witchSkipEmpty = true`, `witchSkipEmpty = false` |
| Phù thủy: Tự cứu | `witchSelfHeal = off`, `witchSelfHeal = first`, `witchSelfHeal = always` |
| Phù thủy: Được dùng 2 bình trong 1 đêm | `witchBothPotions = true`, `witchBothPotions = false` |
| Thằng ngốc bị treo | `fool = noVote`, `fool = noMayor`, `fool = win` |
| Kẻ chán đời bị treo | `tanner = end`, `tanner = side` |
| Giáp Già làng | `elderArmour = 1`, `elderArmour = 2` |
| Thợ săn kéo theo cả khi chết vì độc / cặp đôi | `hunterAlwaysShoots = true`, `hunterAlwaysShoots = false` |
| Treo cổ Thợ săn vẫn kéo theo | `hunterLynch = true`, `hunterLynch = false` |
| Người chết ban đêm được trăng trối | `nightLastWords = true`, `nightLastWords = false` |
| Sói thắng khi | `wolfWin = parity`, `wolfWin = wipe` |
| **Sói được cắn Sói** (mới) | `wolfBiteWolf = true`, `wolfBiteWolf = false` |
| **Sói phải cắn 1 người** (mới) | `wolfMustBite = true`, `wolfMustBite = false` |
| **Khi Người bệnh trùng Sói con** (mới) | `diseasedCub = block`, `diseasedCub = cubOnly` |
| Khi phiếu cắn bị hòa | `wolfTie = random`, `wolfTie = none` |
| Chủ phòng mất mạng quá 60 giây | `continueWithoutHost = true`, `continueWithoutHost = false` |
| **Hiện nhãn hành động ngoài lá bài** (mới) | `showNightLabels = true`, `showNightLabels = false`; chi tiết: `the labels of the night` (`tests/online-ui.test.tsx`) |
| Giữ màn hình luôn sáng | `keepAwake = true`, `keepAwake = false`; hoạt động: `screen wake lock` (`tests/online-ui.test.tsx`) |
| Đêm đợi mọi người chọn xong | `nightWaitsForAll = true`, `nightWaitsForAll = false`; chi tiết: `a night that waits for everybody` (`tests/online-authority.test.ts`) |
| Bộ vai | `counts: the suggestion for the group, or the own deck` |
| Thời gian đêm, thảo luận, bỏ phiếu, chờ giả | `timers.<tên>: the minimum counts…` và `timers.<tên>: the maximum counts…` |

## 4. Bảng tương tác chéo → test

Nhóm `roles and options together` trong `tests/role-options.test.ts`.

| Tương tác | Tên test |
|---|---|
| Bảo vệ + Phù thủy | `Guard and Witch: a covered victim is not shown and needs no potion, but poison goes through` |
| Sói con + Người bệnh | `Wolf Cub and Diseased, "block"…`, `Wolf Cub and Diseased, "cubOnly"…`, `Diseased without the Wolf Cub: no bite with "cubOnly" either`; báo cho bầy: `tells the wolves only that the Wolf Cub died…`, `tells it in the night after the death, and not in the next one` (`tests/online-ui.test.tsx`), `the Wolf Cub and the Diseased die…` (`tests/pass-play.test.tsx`) |
| Cupid + treo cổ | `Cupid and the gallows: the lover follows, and only then the winner is looked for` |
| Thợ săn + độc | `Hunter and poison: bitten and poisoned counts as bitten, so he shoots with every rule`, `hunterAlwaysShoots = …` |
| Kẻ bị nguyền + độc | `Cursed and poison: dies and does not turn` |
| Sói cắn Sói + Bảo vệ / Phù thủy | `a bitten wolf is saved by the Guard and by the Witch` |
| Chết dây chuyền rồi mới xét thắng | `a chain of deaths is finished before the winner is looked for` |
| Bầy chưa chốt (4 tình huống × Bỏ qua / hết giờ × "phải cắn" tắt / bật) | nhóm `the approved table: whom an unsettled pack bites` |

Kết thúc ngay khi phân thắng bại: nhóm `the end of the game` (`tests/engine-rules.test.ts`).

## 4b. Bảng tính năng → test

| Tính năng | Test |
|---|---|
| Màn CHẾT / SỐNG sau kết quả phiếu | `shows the fate after the count on every phone…`, `names who died with the accused, and who is saved by the Fool` (`tests/online-ui.test.tsx`); luật: `tests/engine-rules.test.ts`; chơi 1 máy: `day on the table` (`tests/pass-play.test.tsx`); phòng tập: `tests/practice.test.tsx` |
| Vào lại đúng ghế, chủ phòng duyệt | `a seat that comes back on another device` (`tests/online-authority.test.ts`), `the way back to a seat from another phone` (`tests/online-ui.test.tsx`) |
| Nhật ký ván vừa xong ở sảnh chờ | `keeps the whole log of a finished game in the lobby…` (`tests/online-authority.test.ts`), `shows the whole log of the finished game to everybody until the next start` (`tests/online-ui.test.tsx`) |
| Mã phòng trên mọi màn, chia sẻ link | `the room code` (`tests/online-ui.test.tsx`) |
| Tự cập nhật bản mới, không tải lại giữa ván, không lặp | `tests/update.test.tsx` |
| Mọi máy phải cùng một bản app | `the version of the apps` (`tests/online-authority.test.ts`), `does not start while somebody has an old app, and names who` (`tests/online-ui.test.tsx`) |
| Lá bài ban ngày, đồng bọn của Sói | `the secret card by day` (`tests/online-ui.test.tsx`), `the pack on the card by day` (`tests/online-authority.test.ts`) |
| Lá bài của Sói: khớp, chưa khớp, đổi ý | `night turns`, `the wolves and their options on the card` (`tests/online-ui.test.tsx`) |
| Nhãn trên ô tên ban đêm, chọn 2 tên, tên không hợp lệ bị chặn ở nút Xác nhận | `the labels of the night` (`tests/online-ui.test.tsx`); phòng tập: `switches the labels at once, and a step back does not bring them back` (`tests/practice.test.tsx`) |

## 5. Chống gian lận → test

| Yêu cầu | Test |
|---|---|
| Chỉ đọc được bí mật của mình, kể cả qua cấp cha | `tests/rules/firebase-rules.test.ts`, nhóm `reading` (emulator) |
| Không ghi được ván vào database | `tests/rules/firebase-rules.test.ts`, nhóm `writing` (emulator) |
| Đi trọn đường: đăng nhập ẩn danh, API, database, đọc lại | `plays the first night, and every phone reads only what belongs to it` (`tests/rules/api-path.test.ts`, emulator) |
| Phải đăng nhập, không gửi thay người khác | `tests/anti-cheat.test.ts`, nhóm `the login` |
| Lệnh chủ phòng chỉ chủ phòng gửi được | `tests/anti-cheat.test.ts`, nhóm `the commands of the host` |
| Từ chối hành động trái luật | `tests/anti-cheat.test.ts`, nhóm `an illegal action is refused and changes nothing` |
| Cắn Sói khi chưa đủ đồng thuận | `of wolves who bite a wolf without the whole pack: taken like any choice, but the wolf lives` |
| Phản hồi và lỗi của API không lộ vai | `tests/anti-cheat.test.ts`, nhóm `the answers` |
| Xin ghế không làm lộ vai, chỉ chủ phòng duyệt được, máy cũ mất quyền | `tests/anti-cheat.test.ts`, nhóm `a request for the seat of somebody else`; `tests/online-authority.test.ts`, nhóm `a seat that comes back on another device` |
| Lá bài đang úp giống nhau ở mọi vai, cả ban ngày | `tests/online-ui.test.tsx`, nhóm `the secret card by day` và `private turns` |
| Khi tắt nhãn: màn hình ngoài lá bài không lộ vai trước khi chạm; thời gian bận của nút như nhau. Khi bật nhãn thì nhãn cho thấy hành động, đây là lựa chọn đã duyệt | `tests/online-ui.test.tsx`, nhóm `nothing outside the card tells the role` |
| Nhãn và màu chỉ tính trên máy, không gửi lên máy chủ | `refuses a choice that carries a label or a colour` (`tests/anti-cheat.test.ts`), `stores nothing about the labels besides the setting of the room` (`tests/online-authority.test.ts`) |

## 6. Lỗ hổng tìm thấy và cách vá

| Lỗ hổng | Cách vá |
|---|---|
| Chọn tên không hợp lệ (tên mình, người đã che đêm trước, cứu và độc cùng một người) thì hiện câu báo chỉ vài vai mới có | Đã đổi theo yêu cầu: nút **Xác nhận** báo "Lựa chọn không hợp lệ. Hãy chọn lại." và không gửi gì cho đến khi chọn lại. Câu báo giống nhau ở mọi vai, lý do chỉ nằm trong lá bài. Đổi lại, người ngồi cạnh thấy câu này có thể đoán ra vai có giới hạn chọn |
| Sói bấm Xác nhận khi bầy chưa thống nhất thì bị từ chối, vai khác thì không | Máy chủ luôn ghi nhận. Bước đêm chỉ tự kết thúc khi bầy đã chốt |
| Tiên tri và Sói gửi nhiều yêu cầu hơn nên nút bận lâu hơn | Nút bận tối thiểu 0,7 giây với mọi vai |
| Phiếu treo làm mờ và gắn nhãn người yêu của mình | Hiện và bấm như mọi tên, tính là Không vote khi chốt. Lời giải thích nằm trong lá bài |
| Bấm "Đổi lựa chọn" rồi chạm tên khác: dòng "lựa chọn cũ vẫn được tính" chỉ biến mất ở máy Sói | Mọi vai thấy cùng một dòng "Nhớ bấm Xác nhận lại…", theo thao tác của chính người chơi. Lựa chọn nào đang tính chỉ ghi trong lá bài. Test: `while a confirmed choice is changed, also when a mate moves meanwhile` (`tests/online-ui.test.tsx`) |
| Bấm lại đúng tên đang sáng làm cả bầy mất xác nhận | Chỉ mất xác nhận khi Sói thật sự chuyển sang tên khác |

Không tìm thấy lỗ hổng trong `database.rules.json` nên file này giữ nguyên. Các hành động trái luật và lệnh của người không phải chủ phòng vốn đã bị máy chủ từ chối; nay có test giữ lại điều đó.

## 7. Chưa test được

- **Luật Firebase đã đăng thật** trên project của bạn: test chỉ kiểm file trong repo. Hãy làm mục "Thử đọc trộm vai" trong `docs/HUONG_DAN_ONLINE.md` sau mỗi lần đăng luật.
- Vercel thật, mạng chậm hoặc chập chờn thật, và khóa Firebase thật.
- Cảm nhận trên máy thật: giữ lá bài, rung, âm thanh, chữ có vừa màn nhỏ không. Xem mục 9.
- **Tự cập nhật trên máy thật**: test giả lập service worker và file `version.json`, chưa chạy với hai lần deploy thật. Trình duyệt trong Messenger, Zalo và app đã thêm vào màn hình chính của iPhone cũng chưa thử.
- Thời gian phản hồi thật của máy chủ theo từng vai: test chỉ so nội dung phản hồi và thời gian bận của nút.

## 8. Việc còn lại và rủi ro đã biết

- **Duyệt nhầm người vào ghế**: ai được chủ phòng bấm **Cho vào** sẽ thấy vai của ghế đó. App không biết người xin là ai, nên chủ phòng phải hỏi trước. Người có mã phòng cũng thấy tên các ghế đang mất kết nối.
- Chủ phòng đổi máy thì chưa xin lại ghế được.
- **Nhãn hành động ngoài lá bài** (mặc định bật) cho người ngồi cạnh biết vai. Tắt option thì hết nhãn và màu, nhưng số tên đang sáng, câu "Lựa chọn không hợp lệ" và các ô Tiên tri bị khóa sau khi soi vẫn có thể gợi ý vai.
- **Nút tự đổi về "Xác nhận"**: Sói đã xác nhận mà đồng bọn chuyển sang tên khác thì nút của Sói đó quay về "Xác nhận", không kèm câu báo, rung hay tiếng. Ai nhìn đúng lúc đó vẫn có thể đoán ra Sói. Đây là lựa chọn đã duyệt.
- **Thời điểm hết bước đêm có thể gợi ý Sói**: khi nhiều người cùng đang đổi lựa chọn, bước kết thúc ngay lúc Sói cuối cùng xác nhận lại, vì lựa chọn cũ của vai khác vẫn được tính còn của Sói thì không. Cùng gốc với dòng trên.
- **Sói gửi một yêu cầu mỗi lần chạm tên**, Tiên tri gửi thêm một yêu cầu khi xác nhận. Màn hình không cho thấy, nhưng ai theo dõi lưu lượng Wi-Fi có thể nhận ra. Mạng chậm hơn 0,7 giây thì nút của các vai này có thể bận lâu hơn.
- Chưa giới hạn tần suất gọi API. Mã phòng ngắn.
- Một người mở 2 trình duyệt có thể vào phòng 2 lần và xem 2 lá bài.
- `firebase-tools` giữ ở bản 15.x vì bản 16 cần Java 25.
- `@firebase/rules-unit-testing` cảnh báo `EBADENGINE` khi cài trên Node 22. Test vẫn chạy qua.
- `npm audit` ngày 2026-12-30: **16 cảnh báo (15 vừa, 1 cao)**. Tất cả nằm trong công cụ phát triển: `firebase-tools` (gồm `tar`, mức cao) và `vite-plugin-pwa`. `npm audit --omit=dev`: **0**, nên phần chạy thật không dính. Chưa tự sửa: `npm audit fix` sửa được `tar`; phần còn lại cần `--force`, tức đổi phiên bản lớn.

## 9. Thử tay trên 2-3 máy

Chuẩn bị: chạy `npm run dev:room -- --host`, mở địa chỉ **Network** trên 2-3 điện thoại cùng Wi-Fi, gọi là máy A, B, C. Máy A là chủ phòng. Bấm **+** ở "Máy chơi cho đủ người" đến 8 người. Muốn máy A nhận đúng một vai thì mở app bằng `/?role=witch` hoặc `/?role=werewolf` rồi mới tạo phòng. Vai của máy B, C là ngẫu nhiên: cần B cũng là Sói thì tăng số lá Ma sói rồi **↺ Chơi lại** đến khi được.

### Hướng dẫn Phù thủy

1. Máy A mở bằng `/?role=witch`, tạo phòng, bắt đầu ván. Bộ bài phải có Phù thủy.
2. Bước Sói: chưa giữ lá bài và chưa chạm tên, đặt A cạnh B. Hai màn phải giống nhau (máy Sói có thêm nhãn "sói" ở đồng bọn), không có câu hướng dẫn nào.
3. Giữ lá bài ở A: có ô "Chờ Sói / Lượt sau". Giữ lá bài ở B: không có ô này.
4. A và B cùng chạm 1 tên, cùng bấm **Xác nhận**: nút bận như nhau, dòng "Đã ghi nhận…" giống nhau. Ô tên có nhãn "đã chọn", màu xanh lá hoặc đỏ ngẫu nhiên.
5. Bước Phù thủy: giữ lá bài ở A, có ô "Sói cắn" và hai ô "① CỨU", "② ĐỘC". Đọc hết được trên màn nhỏ nhất.
6. Ở A bấm ①, bấm ②, chạm đúng tên nạn nhân, rồi **Xác nhận**. Hiện "Lựa chọn không hợp lệ. Hãy chọn lại.", chưa gửi. Giữ lá bài: có dòng đỏ "CỨU VÀ ĐỘC CÙNG 1 NGƯỜI · CHỌN LẠI".
7. Tắt ②, chỉ dùng ①, xác nhận: ô nạn nhân ghi "đã cứu". Sang đêm 2 giữ lá bài: ở bước Phù thủy ô ① ghi "Đã dùng".
8. Mở **Menu** > **Luật vai** ở A và B: mục Phù thủy có phần "Bấm thế nào", giống nhau ở hai máy.

### Option Sói

1. Trong **Luật & giờ**, thẻ **Ma sói**, bật **Sói được cắn Sói**. Bắt đầu ván với A mở bằng `/?role=werewolf`.
2. Mọi máy (trừ Tiên tri và Thợ săn: tên mình không hợp lệ) chạm **tên của chính mình** rồi bấm **Xác nhận**: đều hiện "Bạn đang chọn tên mình. Bấm lần nữa để xác nhận." và chưa gửi. Bấm lần hai mới "Đã ghi nhận".
3. Giữ lá bài ở A (Sói): có dòng đỏ "BẠN ĐANG CẮN CHÍNH MÌNH". Máy không phải Sói không có dòng này.
4. Có 2 người thật cùng là Sói (A, B): A chọn và xác nhận B, B chọn người khác. Chủ phòng bấm **Bỏ qua**: B không chết.
5. Ván khác: cả A và B (cùng mọi Sói còn sống) đều chọn và xác nhận B: sáng ra B chết. Bầy có Máy thì Máy tự đồng ý hoặc từ chối.
6. A và B cùng xác nhận 1 người, rồi B bấm **Đổi lựa chọn** và chạm tên khác: nút ở A lặng lẽ quay về **Xác nhận**, không rung, không tiếng. Giữ lá bài ở A: "BẦY ĐỔI Ý · XÁC NHẬN LẠI".
7. Bật **Sói phải cắn 1 người**: ở bước Sói không máy nào có nút "Không chọn ai"; mục hòa phiếu bị khóa ở ngẫu nhiên. Sói không chọn ai, chủ phòng bấm **Bỏ qua**: có đúng 1 người không phải Sói bị cắn.
8. Tắt **Sói phải cắn 1 người**, Sói không chọn ai, chủ phòng bấm **Bỏ qua**: không ai bị cắn.
9. Tắt **Sói phải cắn 1 người**, 3 Sói: 2 Sói bấm "Không chọn ai" rồi **Xác nhận**, 1 Sói chọn tên, chủ phòng bấm **Bỏ qua**: không ai bị cắn. Làm lại nhưng 2 Sói đó không bấm Xác nhận: tên được chọn bị cắn.

### Lá bài và màn CHẾT / SỐNG

1. Trên màn nhỏ nhất: giữ lá bài ở từng bước đêm, đọc được hết, không phải cuộn, ngón tay không che chữ. Tên dài cũng không tràn.
2. Hai máy cùng là Sói: chọn hai người khác nhau, lá bài ghi **CHƯA KHỚP**; chọn giống nhau thì ghi **BẦY CẮN** và tên. Mục **Đồng bọn** có dấu tích khi máy kia xác nhận.
3. Ban ngày: đặt hai máy cạnh nhau, lá bài úp giống hệt. Giữ lá bài của Sói thì thấy tên đồng bọn.
4. Vote xong: hiện số phiếu, chủ phòng bấm **Tiếp tục**, mọi máy hiện **CHẾT** hoặc **SỐNG** kèm tên, không nói vai.

### Vào lại đúng ghế

1. Giữa ván, máy B đóng tab. Mở link mời ở trình duyệt khác hoặc trong **Messenger**: hiện tên của B trong danh sách ghế.
2. Chạm tên B: máy B chờ, chưa thấy vai. Máy A hiện bảng hỏi, không che lá bài đang giữ. Bấm **Từ chối**, máy B báo bị từ chối. Xin lại, bấm **Cho vào**: B về đúng vai.
3. Mở lại tab cũ của B: báo "Ghế đã chuyển sang máy khác".

### Mã phòng và tự cập nhật

1. Chạm mã phòng ở góc trên: trên iPhone (**Safari**) và Android hiện bảng chia sẻ; trong **Messenger** thì copy hoặc hiện link để nhấn giữ.
2. Phần này cần app trên Vercel (`https://`). Mở app ở 3 nơi: Safari, app đã thêm vào màn hình chính, Messenger. Một máy đứng ở sảnh chờ, một máy đang trong ván.
3. Deploy bản mới. Trong khoảng 2 phút, máy ở sảnh chờ tự tải lại và về đúng phòng. Máy trong ván chỉ báo có bản mới, không tải lại; hết ván về sảnh chờ thì tự cập nhật.
4. So số phiên bản ở cuối **Menu**: các máy phải giống nhau. Không máy nào tải lại lặp đi lặp lại.
