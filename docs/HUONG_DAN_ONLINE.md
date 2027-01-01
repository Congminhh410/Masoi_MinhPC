# Hướng dẫn bật chơi Online

Chơi Online cần một project Firebase (miễn phí) và, khi muốn chơi qua Internet, một project Vercel.
Chưa làm các bước này thì app vẫn mở được và chơi 1 máy bình thường.

## 1. Tạo project Firebase

1. Mở https://console.firebase.google.com, bấm tạo project mới. Không cần Google Analytics.
2. Vào **Realtime Database** > **Create Database**, chọn vùng **Singapore (asia-southeast1)**, chọn **locked mode**.
   Vùng không đổi được về sau.
3. Trong Realtime Database, mở tab **Rules**, xóa hết nội dung cũ, dán toàn bộ nội dung file `database.rules.json` của repo rồi bấm **Publish**.
   Bước này bắt buộc: luật sai thì người chơi có thể đọc được vai của nhau, hoặc không vào được phòng.
4. Vào **Authentication** > **Get started** > **Sign-in method**, bật **Anonymous**.
5. Vào **Project settings** (biểu tượng bánh răng) > **General** > **Your apps**, thêm một app **Web** (`</>`). Không cần Firebase Hosting.
   Giữ lại các giá trị trong `firebaseConfig`.
6. Vào **Project settings** > **Service accounts** > **Generate new private key** để tải file JSON.
   **Đây là khóa bí mật.** Ai có nó đọc và sửa được toàn bộ dữ liệu. Không gửi qua chat, không đưa lên GitHub.

## 2. Điền biến môi trường trên máy

Sao chép `.env.example` thành `.env.local` (cùng thư mục) rồi điền:

| Biến | Lấy ở đâu |
|---|---|
| `VITE_FIREBASE_API_KEY` | `apiKey` trong `firebaseConfig` |
| `VITE_FIREBASE_AUTH_DOMAIN` | `authDomain` |
| `VITE_FIREBASE_PROJECT_ID` | `projectId` |
| `VITE_FIREBASE_APP_ID` | `appId` |
| `VITE_FIREBASE_DATABASE_URL` | `databaseURL`, có dạng `https://<tên>-default-rtdb.asia-southeast1.firebasedatabase.app`. Nếu không thấy, chép ở đầu trang Realtime Database |
| `FIREBASE_SERVICE_ACCOUNT` | Toàn bộ nội dung file JSON ở bước 1.6, viết trên **một dòng**, đặt trong **dấu nháy đơn** `'{...}'` |

- Năm biến `VITE_` nằm trong trang web nên ai cũng thấy được, điều đó là bình thường.
- **Không bao giờ** thêm `VITE_` vào trước `FIREBASE_SERVICE_ACCOUNT`: làm vậy là công khai khóa bí mật.
- `.env.local` và file JSON của khóa (tên có `firebase-adminsdk` hoặc `service-account`) đã được `.gitignore` bỏ qua. Tốt nhất vẫn để file JSON ngoài thư mục repo.

## 3. Chạy thử trên máy

```
npm ci
npm run dev -- --host
```

- Trên máy tính: mở địa chỉ **Local** hiện trong cửa sổ lệnh.
- Trên điện thoại cùng Wi-Fi: mở địa chỉ **Network**. Muốn quét QR thì chủ phòng cũng phải mở app bằng địa chỉ Network, vì QR dùng đúng địa chỉ đang mở.
- Không vào được từ điện thoại: cho phép Node.js qua tường lửa Windows (mạng riêng).
- Địa chỉ Wi-Fi là `http://`, nên trên điện thoại hai việc sau không chạy: giữ màn hình luôn sáng và nút copy link. Khi lên Vercel (`https://`) thì chạy.

### Thử nhanh một mình, không cần Firebase

```
npm run dev:room
```

- Phòng chỉ nằm trong bộ nhớ của máy đang chạy lệnh: tắt lệnh là mất phòng. Cách này không có trong bản build và không đọc khóa nào.
- Mở địa chỉ **Local**, bấm **Tạo phòng**, bấm **+** ở "Máy chơi cho đủ người" đến khi đủ 4 người trở lên, bấm **Tiếp: chia roles**, rồi **Bắt đầu ván**.
- Mỗi **tab** là một người chơi. Mở tab mới bằng link mời để thêm người thật; đừng nhân đôi tab đang chơi, vì tab đó sẽ thành cùng một người. Trình duyệt chỉ giữ được khoảng 5 tab cùng lúc, còn lại hãy thêm Máy.
- Muốn chủ phòng nhận đúng một vai: mở app bằng `/?role=seer` rồi mới tạo phòng. Tên vai: `werewolf`, `wolfCub`, `seer`, `apprentice`, `guard`, `witch`, `hunter`, `cupid`, `elder`, `fool`, `thief`, `tanner`, `cursed`, `diseased`, `villager`. Vai đó phải có trong bộ bài của ván.
- `npm test` cũng tự chơi trọn nhiều ván với Máy, qua đủ các vai. Phần kiểm luật Firebase cần Java 21; cách chạy, danh sách test và các bước thử tay ở `docs/KIEM_THU.md`.

### Thử một ván với 4 người

Với `npm run dev` (có Firebase), mỗi người chơi phải là một **hồ sơ trình duyệt (profile) riêng**, hoặc trình duyệt khác, hoặc điện thoại khác. Nhiều tab trong cùng một hồ sơ bị tính là **cùng một người**.

1. Người 1 bấm **Tạo phòng**. Ba người còn lại quét QR hoặc nhập mã.
2. Bấm **Tiếp: chia roles**, rồi **Bắt đầu ván** và chơi đến màn **Kết thúc**.
3. Giữa ván, tải lại trang ở một máy: phải về đúng ghế, đúng vai. Vào từ máy hoặc trình duyệt khác thì xem mục "Vào lại đúng ghế" bên dưới.
4. Tắt mạng một máy vài giây rồi bật lại: hiện "Mất kết nối" rồi tự nối lại.

### Thử đọc trộm vai (nên làm trước khi chơi thật)

1. Khi ván đang chạy, ở trình duyệt người 2 bấm F12, mở tab **Network**, bấm **Xác nhận** trong game rồi chọn yêu cầu `room`.
   Trong **Request Headers**, chép phần sau chữ `Bearer` của `Authorization`.
2. Trong Firebase Console > Realtime Database > **Data**, mở `rooms` > mã phòng > `members` để lấy uid của một người khác.
3. Trong tab **Console** của người 2, điền 4 giá trị rồi chạy:

```js
const db = 'https://<databaseURL>', code = '<MÃ PHÒNG>', other = '<uid người khác>', token = '<chuỗi vừa chép>';
for (const path of [`rooms/${code}/public`, `rooms/${code}/secrets/${other}`, `rooms/${code}/secrets`, `rooms/${code}/server`, `rooms/${code}`, 'rooms']) {
  const answer = await fetch(`${db}/${path}.json?auth=${token}`);
  console.log(path, answer.status);
}
```

Kết quả đúng: dòng `public` là **200**, tất cả dòng còn lại là **401**. Nếu dòng khác cũng là 200, hãy publish lại `database.rules.json` và chưa chơi thật.

## 4. Đưa lên Vercel

1. Chạy `npm run build` rồi commit cả file `api/room.js`. File này được sinh tự động từ thư mục `server/`, không sửa tay.
2. Trong project Vercel > **Settings** > **Environment Variables**, thêm **đủ 6 biến** như trong `.env.local`.
   Với `FIREBASE_SERVICE_ACCOUNT`, dán nguyên JSON và **không** đặt trong dấu nháy. Không thêm `VITE_`.
3. **Redeploy** sau khi thêm hoặc sửa biến: bản đã deploy trước đó không tự nhận giá trị mới.
4. Chơi bằng **tên miền chính (Production)**. Link preview có thể bắt đăng nhập Vercel nên bạn bè không vào được.
5. Chơi thử lại một ván như mục 3 trên tên miền thật.

### Khi đưa bản mới lên

- Mọi máy đang mở app tự kiểm tra bản mới: lúc mở, lúc quay lại app, lúc vào sảnh chờ, khi trong phòng có máy vừa lên bản khác, và mỗi 2 phút. Ở **trang chủ** và **sảnh chờ**, app hiện "Đang cập nhật bản mới…" rồi tự tải lại, ghế vẫn giữ. Không cần thoát ra quét lại.
- **Đang trong ván thì không tải lại.** App báo "Có bản mới. Sẽ tự cập nhật ở trang chủ hoặc sảnh chờ.", nút **Menu** có chấm nhỏ, và cập nhật khi cả phòng về sảnh chờ. Đang nhập tên hoặc đang chơi 1 máy cũng không bị tải lại.
- Có máy dùng bản cũ thì sảnh chờ ghi **Bản cũ** cạnh tên và nút **Bắt đầu ván** bị khóa cho đến khi máy đó tự cập nhật xong, thường là vài giây. Nếu không tự cập nhật, nhờ người đó đóng rồi mở lại app, hoặc mời ra.
- Số phiên bản nằm cuối **Menu** trong ván và cuối **Nhật ký** khi chơi 1 máy.
- **Riêng lần đưa lên đầu tiên có tính năng này**: bản cũ chưa biết tự cập nhật, nên mỗi người phải đóng hẳn app hoặc tab rồi mở lại **một lần**. Từ lần sau thì tự động.

## 5. Tùy chọn và quyền của chủ phòng

Trong sảnh chờ, chủ phòng mở **Luật & giờ**:

- Thẻ **Thị trưởng**, công tắc **Chơi có Thị trưởng** (mặc định tắt). Tắt thì ngày đầu vào thẳng thảo luận, mỗi người 1 phiếu.
  Khi bật, có thêm **Thị trưởng chọn người kế nhiệm** (mặc định tắt): Thị trưởng chết thì chỉ máy người đó hiện danh sách để chọn, chọn xong cả phòng được báo. Hết giờ thì app chọn ngẫu nhiên. Tắt thì Thị trưởng chết là mất chức.
- Thẻ **Đêm**, công tắc **Người chết ban đêm được trăng trối** (mặc định tắt). Tắt thì công bố người chết xong vào thẳng thảo luận.
- Thẻ **Thợ săn**, công tắc **Treo cổ Thợ săn vẫn kéo theo** (mặc định tắt). Bật thì Thợ săn bị treo kéo theo người đã chọn đêm liền trước.
- Thẻ **Ma sói**:
  - **Sói được cắn Sói** (mặc định tắt). Bật thì Sói chọn được đồng bọn hoặc chính mình, nhưng chỉ cắn được khi mọi Sói còn sống cùng chọn và xác nhận người đó. Khi bật, ai chọn tên mình ban đêm cũng phải bấm **Xác nhận** 2 lần, trừ vai không được chọn chính mình: tên đó không hợp lệ.
  - **Sói phải cắn 1 người** (mặc định tắt). Bật thì bước Sói không có "Không chọn ai", hòa phiếu luôn cắn ngẫu nhiên trong nhóm hòa. Hết giờ hoặc chủ phòng bấm **Bỏ qua** mà chưa Sói nào chọn thì cắn ngẫu nhiên 1 người không phải Sói.
  - **Khi phiếu cắn bị hòa**: ngẫu nhiên trong nhóm hòa, hoặc không cắn ai.
  - **Khi Người bệnh trùng Sói con**: Sói không được cắn (mặc định), hoặc chỉ mất chức năng Sói con, tức vẫn cắn được 1 người.

Thẻ **Phòng**:

- **Đêm đợi mọi người chọn xong** (mặc định bật). Bật thì đêm không đếm ngược: khi mọi người còn sống đã Xác nhận và bước đã chạy được 10–15 giây (ngẫu nhiên) thì tự sang bước sau. Lời cuối, thảo luận và bỏ phiếu vẫn tính giờ.
  Có người không chọn: chủ phòng bấm **Bỏ qua**. Chủ phòng mất mạng quá 60 giây thì người khác bấm **Bỏ qua thay chủ phòng** được.
- **Chủ phòng mất mạng quá 60 giây: ai cũng bấm tiếp được** (mặc định tắt). Chỉ áp dụng ở màn buổi sáng và màn kết quả phiếu.
- **Hiện nhãn hành động ngoài lá bài** (mặc định bật). Bật thì ô tên đang chọn ban đêm có viền màu và nhãn như "cắn", "soi", "che"; Sói thấy nhãn "sói" ở đồng bọn. Người ngồi cạnh nhìn vào máy có thể đoán ra vai. Tắt thì không có nhãn nào, ô đang chọn chỉ có viền xám ở mọi vai.
- **Giữ màn hình luôn sáng** (mặc định bật). Máy không hỗ trợ thì tự bỏ qua.

Trong mục **Roles**, ô tổng hợp báo thiếu hoặc thừa lá; **Chia cân bằng nhanh** đưa bộ bài về gợi ý cho số người đang có.

Thiếu người thì trong mục **Người chơi**, chủ phòng bấm **+** ở "Máy chơi cho đủ người". Máy chọn ngẫu nhiên và có nhãn **Máy**. Một người thật là chơi được.

Trong ván, chỉ chủ phòng có các nút sau:

- **↺ Chơi lại** (trong **Menu**): hủy ván đang chơi, cả phòng về sảnh chờ, giữ nguyên người và cài đặt.
- **Chơi lại** (màn Kết thúc, chỉ chủ phòng): cả phòng về sảnh chờ để bắt đầu ván mới, không cần tạo phòng khác.
- **Tiếp tục** ban đêm (khi không bật "Đêm đợi mọi người chọn xong"): chỉ hiện khi mọi người còn sống đã Xác nhận và bước đã chạy được 10–15 giây (ngẫu nhiên). Thiếu người xác nhận thì chờ hết giờ.
- **Bỏ qua** / **Tiếp tục** ở lời cuối, lúc chọn người kế nhiệm và các lượt bỏ phiếu: bấm được bất cứ lúc nào. Nút là **Tiếp tục** khi đã có người chọn. Lựa chọn đã gửi vẫn tính, ai chưa gửi coi như không làm gì (phiếu trắng, hoặc Không vote ở lượt sống chết).
- **Tạm dừng** / **Chạy tiếp** ở đêm, lời cuối, bỏ phiếu và thảo luận: đồng hồ đứng yên, không ai chọn được.
  Chủ phòng mất mạng quá 60 giây khi đang tạm dừng thì người khác bấm **Chạy tiếp thay chủ phòng** được, không cần bật tùy chọn nào.

### Vào lại đúng ghế

Dùng khi một người lỡ thoát, đổi máy, hoặc mở link bằng trình duyệt khác (ví dụ trình duyệt trong Messenger).

1. Người đó mở link hoặc nhập mã phòng. Máy còn nhớ ghế thì vào thẳng, không hỏi tên.
2. Máy không nhớ thì app hiện các ghế **đang mất kết nối**. Chạm đúng tên của mình. Trong sảnh chờ còn có nút **Tôi là người mới**.
3. Máy chủ phòng hiện "Có người xin vào lại ghế của …". **Hãy hỏi người đó trước** rồi mới bấm **Cho vào**: ai được duyệt sẽ thấy vai của ghế đó.
4. Được duyệt thì vào đúng ghế, đúng vai, giữ lựa chọn đã gửi. Máy cũ báo "Ghế đã chuyển sang máy khác" và không vào được nữa.

Không xin được ghế đang có người dùng, ghế của Máy và ghế của chủ phòng. Chủ phòng phải mở lại đúng máy và trình duyệt cũ.

## 6. Cần biết khi chơi

- Mặc định đêm không đếm ngược: đủ người còn sống Xác nhận thì tự sang bước sau. Tắt "Đêm đợi mọi người chọn xong" thì đêm chờ hết đồng hồ hoặc chủ phòng bấm **Tiếp tục**.
- Ban đêm: **nhấn giữ yên lá bài** khoảng 1/4 giây để xem vai và thông tin đêm, thả ra là úp lại. Vuốt qua lá bài thì chỉ cuộn, không mở bài. Ban ngày lá bài nằm ngay trên các nút bấm, cũng nhấn giữ để xem. Ban đêm chạm tên ngay bên dưới rồi bấm **Xác nhận**. Đổi lại được đến khi sang bước mới.
- Nhãn trên ô tên ban đêm: "cắn", "độc" màu đỏ; "soi", "che", "bắn", "cứu" và tim 1, 2 của Cupid màu xanh lá. Bấm **Xác nhận** xong thì thành "đã cắn", "đã soi"... Người không có việc ở bước đó vẫn chạm tên được: nhãn "chọn" với màu xanh lá hoặc đỏ ngẫu nhiên, không có tác dụng. Chạm lại tên đang sáng thì bỏ chọn.
- **Người ngồi cạnh nhìn vào máy có thể đoán ra vai** từ nhãn. Hãy che màn hình, hoặc chủ phòng tắt **Hiện nhãn hành động ngoài lá bài**.
- Tên không hợp lệ (Tiên tri hoặc Thợ săn chọn chính mình, Bảo vệ che lại người đêm trước, Sói chọn Sói khi luật không cho, Phù thủy cứu và độc cùng một người) sáng đỏ. Bấm **Xác nhận** thì hiện "Lựa chọn không hợp lệ. Hãy chọn lại." và chưa gửi gì: phải chọn tên khác, hoặc bỏ chọn, rồi mới Xác nhận được. Lý do ghi trong lá bài. Hết giờ hoặc bị **Bỏ qua** trước đó thì lựa chọn đã xác nhận lần trước vẫn tính; chưa có thì tính là không chọn ai.
- Trong lá bài chỉ có vai, một ô lớn cần nhìn và vài nhãn ngắn. Đỏ: Sói hoặc chết. Xanh lá: an toàn, đã khớp. Vàng: cần bạn chọn. Xanh dương: người yêu. Xám: không có việc. Cách đọc đầy đủ ở **Menu** > **Luật vai**.
- Bước Phù thủy: ai cũng có nút **① Trăng** và **② Sao**. Phù thủy bấm **① Trăng** để cứu trước (đêm Sói cắn 2 người: bấm lần nữa để cứu người thứ 2, bấm tiếp để thôi), rồi **② Sao** và 1 tên để đầu độc; tên chỉ tính khi **Sao** bật. Một lần **Xác nhận** gửi cả hai.
- Tiên tri chạm 1 tên, bấm **Xác nhận** rồi giữ lá bài để xem kết quả. Đã soi thì không đổi sang người khác được. Ban ngày giữ lá bài vẫn đọc lại được kết quả đêm qua; tải lại trang thì mất dòng này.
- Ma sói giữ lá bài: ô trên là người bầy đang cắn (**CHƯA KHỚP** nếu mỗi Sói chọn một người), mục **Đồng bọn** ở dưới cho biết từng Sói cắn ai, dấu tích là đã xác nhận. Ban ngày lá bài của Sói cũng ghi tên đồng bọn. Sói **Xác nhận** được cả khi bầy chưa thống nhất, nhưng đêm chỉ tự sang bước khi cả bầy xác nhận giống nhau. Đồng bọn chuyển sang tên khác thì mọi Sói phải xác nhận lại, lá bài sẽ báo. Hết giờ hoặc bị **Bỏ qua** mà chưa thống nhất thì cắn người bị nhắm nhiều nhất, hòa thì theo luật "Khi phiếu cắn bị hòa". Khi không bật **Sói phải cắn 1 người**, Sói còn sống đã **Xác nhận** mà không chọn tên nào là 1 phiếu không cắn: tên phải nhiều phiếu hơn phiếu không cắn mới bị cắn, bằng nhau thì cũng theo luật hòa phiếu (ngẫu nhiên có thể ra không cắn ai). Sói chưa chọn hoặc chưa xác nhận thì không tính.
- Thợ săn chọn sẵn người đi cùng vào ban đêm. Nếu chết trong đêm đó, người này chết theo.
- Ban ngày: người nhiều phiếu nhất **lên giàn**, nói lời cuối, rồi cả làng chọn **Sống / Chết / Không vote**. Chỉ bị treo khi phiếu Chết nhiều hơn phiếu Sống. Ai chọn gì chỉ hiện sau khi chốt. Chủ phòng bấm **Tiếp tục** thì hiện màn **CHẾT** hoặc **SỐNG** kèm tên, có ai chết theo cũng ghi ở đó, không nói vai. Phiếu treo người trong Cặp đôi của mình tính là Không vote; khi người đó trên giàn, chọn Sống hay Chết đều tính là Sống.
- Có phe thắng sau đêm hoặc sau treo cổ thì vào thẳng màn **Kết thúc**, có ghi ai vừa chết; bỏ qua thảo luận, bỏ phiếu, trăng trối và chọn Thị trưởng mới.
- **Mã phòng** luôn nằm ở góc trên bên trái, trong sảnh chờ và trong ván. Chạm vào để gửi link mời; máy không gửi được thì copy link, không copy được thì hiện link để nhấn giữ.
- Xong ván và về sảnh chờ, ai cũng đọc lại được **Nhật ký ván vừa xong** cho đến khi ván mới bắt đầu. Ván bị hủy giữa chừng thì không có.
- Nút **Menu** trên cùng có ở mọi bước trong ván: danh sách người chơi, nhật ký, luật vai. Nội dung luật vai giống nhau cho mọi người.
- Avatar chọn lúc vào phòng, ai cũng thấy và không đổi được sau đó.
- Nút loa trên cùng bật âm thanh và rung (mặc định tắt, máy tự nhớ). Chỉ kêu ở ba lúc công khai: công bố người chết, màn CHẾT / SỐNG và kết thúc ván.
- Phiếu bầu đã gửi thì không đổi được. Lựa chọn ban đêm đổi được đến khi sang bước mới.
- Hết giờ mà mọi máy đều tắt màn hình thì ván chờ đến khi có một máy mở lại.
- Phòng quá 24 giờ bị xóa khi có người tạo phòng mới.

## 7. Khi có trục trặc

| Hiện tượng | Kiểm tra |
|---|---|
| Không thấy nút **Tạo phòng**, có dòng "Chưa cấu hình chơi Online" | Thiếu một trong 5 biến `VITE_`. Chạy lại `npm run dev`, hoặc redeploy trên Vercel |
| "Máy chủ chưa được cấu hình chơi Online" | `FIREBASE_SERVICE_ACCOUNT` thiếu hoặc không phải JSON hợp lệ (thiếu nháy đơn, bị xuống dòng) |
| "Máy chủ không xác nhận được máy này" | Khóa bí mật thuộc project Firebase khác với các biến `VITE_` |
| "Chưa vào lại được" | Chưa bật Anonymous, chưa publish rules, hoặc sai `VITE_FIREBASE_DATABASE_URL` |
| Nút **Bắt đầu ván** bị khóa, có tên ghi **Bản cũ** | Người đó đóng hẳn app rồi mở lại. Vẫn vậy thì mời ra rồi vào lại |
| "Ván đã bắt đầu và không có ghế nào đang mất kết nối" | Máy cũ vẫn đang mở phòng. Đóng app hoặc tab ở máy cũ, chờ vài giây rồi bấm **Thử lại** |

## 8. Nếu lộ khóa bí mật

1. Mở https://console.cloud.google.com/iam-admin/serviceaccounts, chọn đúng project, mở tài khoản `firebase-adminsdk…`, tab **Keys**, **xóa** khóa bị lộ. Khóa mất tác dụng ngay.
2. Tạo khóa mới (bước 1.6), thay trong `.env.local` và trên Vercel, rồi redeploy.
3. Xóa file hoặc commit chứa khóa thôi là chưa đủ: phải xóa khóa trên Google Cloud.
