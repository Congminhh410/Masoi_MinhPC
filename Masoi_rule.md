# PROMPT: XÂY DỰNG WEB APP GAME MA SÓI (PASS & PLAY + ONLINE VERCEL)

## 1. Vai trò & Mục tiêu
Bạn là một Senior Fullstack Engineer & Game Designer. Hãy xây dựng một ứng dụng web chơi **Ma Sói (The Werewolves of Miller's Hollow)** chuẩn luật, hỗ trợ **không cần Quản trò (Auto-Moderator)** với 2 chế độ chơi:
1. **Pass & Play (1 máy chuyền tay):** Chơi offline hoàn toàn trên 1 điện thoại/tablet (dùng màn hình khóa che danh tính + màn hình giả lập thời gian chờ cho Dân thường để không lộ vai).
2. **Online Multi-device (Vercel + Firebase Realtime Database):** 1 máy Host tạo phòng sinh mã QR, bạn bè dùng 4G/Wi-Fi quét QR nhập tên vào phòng. Mỗi máy nhận vai bí mật riêng và thao tác đồng bộ thời gian thực.

---

## 2. Sửa lỗi Logic Cốt lõi & Thứ tự Gọi Đêm (Bắt buộc tuân thủ)

### A. Luật Bầy Sói cắn (Khắc phục lỗi 2 Sói cắn 2 người)
- **Mỗi đêm Bầy Sói CHỈ ĐƯỢC chọn tối đa 1 nạn nhân duy nhất** (ngoại lệ duy nhất: nếu *Sói con* chết ở ngày/đêm trước và luật nhóm bật hiệu ứng Sói con, đêm sau bầy Sói được chọn **2 nạn nhân**).
- **Cơ chế Online:** Các Sói thấy danh sách vote của nhau theo thời gian thực (và chat riêng nếu muốn). Nạn nhân là người có số vote cao nhất khi hết giờ hoặc khi tất cả Sói cùng xác nhận 1 mục tiêu. Nếu hòa phiếu, ưu tiên random trong nhóm hòa hoặc không cắn ai (tùy cài đặt luật).
- **Cơ chế Pass & Play:** Sói đầu tiên thức dậy chọn nạn nhân → Sói tiếp theo thấy người đã được chọn trước đó và chỉ có thể *Đồng ý* hoặc *Đề xuất đổi mục tiêu* (máy ghi nhận quyết định cuối cùng của cả bầy).

### B. Thứ tự Gọi Đêm Chuẩn (Khắc phục lỗi gọi Phù thủy quá sớm)
Hệ thống Resolver bắt buộc chạy tuần tự theo **5 Phase nhỏ** sau để đảm bảo dữ liệu phụ thuộc chính xác:
1. **Phase 0 (Chỉ Đêm 1):**
   - **Ăn trộm** (nếu có): Chọn 1 trong 2 lá bài dư để đổi vai.
   - **Cupid** (nếu có): Ghép 2 người thành Cặp đôi (hệ thống tự gửi thông báo danh tính Cặp đôi cho 2 người đó ngay sau khi Cupid chọn).
2. **Phase 1 (Hành động phòng thủ & thông tin độc lập):**
   - **Bảo vệ**: Chọn 1 người để bảo vệ khỏi Sói cắn.
   - **Tiên tri**: Soi 1 người để biết phe (*Sói / Không phải Sói* hoặc *Vai trò chính xác* tùy luật).
3. **Phase 2 (Bầy Sói đi săn):**
   - **Ma sói (Sói thường, Sói con, Sói trắng...)**: Thống nhất chọn 1 nạn nhân (`wolfTarget`).
   - **Sói trắng** (nếu có & đúng chu kỳ đêm chẵn): Chọn thêm 1 Sói khác để giết (`whiteWolfTarget`).
4. **Phase 3 (Can thiệp sau khi có nạn nhân):**
   - **Phù thủy** *(Bắt buộc gọi SAU Phase 2)*: Hệ thống hiển thị rõ cho Phù thủy biết **ai là người vừa bị Sói cắn đêm nay (`wolfTarget`)** — kể cả khi người đó được Bảo vệ hay là Già làng còn giáp (tùy cài đặt luật). Sau đó Phù thủy mới quyết định:
     - Có dùng **Bình cứu** (1 lần/ván) không?
     - Có dùng **Bình độc** (1 lần/ván) lên 1 người bất kỳ không?
5. **Phase 4 (Phe thứ ba & Tổng kết đêm):**
   - **Thổi sáo** (nếu có): Chọn 2 người để thôi miên.
   - **Night Resolver** tính toán kết quả cuối cùng của đêm theo độ ưu tiên:
     - *