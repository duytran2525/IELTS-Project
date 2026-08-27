# IELTS Vocab Pro — Kế hoạch / Đề xuất đã thảo luận nhưng chưa triển khai

> Tài liệu này tổng hợp toàn bộ các hướng đi, đề xuất và quyết định đã cùng thảo luận
> giữa user (Duy) và assistant, nhưng **chưa được triển khai**. Dùng làm roadmap.
> Cập nhật thủ công hoặc gộp vào commit khi có thay đổi.

---

## 1. Bảo mật & vận hành (ưu tiên cao)

### 1.1 Rotate key Gemini/Notion bị lộ qua Colab
- Key đã lộ qua link chia sẻ Colab trước đây. **Chưa thực hiện rotate.**
- Rủi ro: người ngoài biết key có thể tiêu quota / truy cập Notion DB.
- Hành động: tạo key mới (restricted) trong AI Studio, cập nhật `.env`, vô hiệu key cũ.
- Lưu ý 2026: từ **19/06/2026** Gemini API chặn key *unrestricted* — key tạo bằng AI Studio
  mặc định restricted vào Gemini API (an toàn). Key cũ unrestricted cần restrict lại hoặc tạo mới.

### 1.2 Thêm auth cho `/run-pipeline` (và các endpoint ghi)
- Hiện server `0.0.0.0`/localhost không có auth; bất kỳ process local nào cũng có thể
  kích hoạt pipeline ghi đè/archive Notion.
- Đề xuất: token nhẹ trong header, hoặc giới hạn host là localhost.

---

## 2. Trải nghiệm người dùng (extension + web page)

### 2.1 Số từ gợi ý theo trình độ người dùng
- Hiện `max_words` mặc định = **15** (`SuggestRequest`).
- Đề xuất: thêm bậc chọn trình độ trong sidepanel:
  - **Cơ bản** (ít vốn từ): **20–25 từ/passage** (học rộng, bắt kịp).
  - **Trung bình**: **15 từ/passage** (mặc định).
  - **Nâng cao** (nhiều vốn từ): **8–12 từ/passage** chất lượng cao, chọn lọc band cao.
- Lưu ý người dùng MỞ: `duplicates_skipped` đã loại từ có trong Notion → tự giảm dần.

### 2.2 Import passage chạy pipeline 3 lớp ngay khi tạo
- Hiện từ import vào bị để trống "Meaning (VN)" rồi mới bấm "Dịch" thủ công.
- Đề xuất: sau khi `/create-rows`, tự động chạy dịch 3 lớp (nếu còn quota).

### 2.3 Batch progress chi tiết trong sidepanel
- Hiện chỉ hiện "% từng batch", chưa hiện số batch còn lại / từ còn lại.

### 2.4 Undo/rollback cho Merge Pair
- Merge archive Notion page (tác vụ phá hủy). Đề xuất ghi log "trước khi merge"
  (page_id, relations) để có thể khôi phục thủ công.

### 2.5 Giữ context khi ghi đè (tinh chỉnh Choice B)
- Hiện "Dịch" (Choice B) ghi đè MỌI field gồm cả context.
- Đề xuất: chỉ ghi đè field nghĩa, giữ context cũ nếu câu bối cảnh cũ tốt hơn.

---

## 3. Cải tiến pipeline / dữ liệu

### 3.1 Resume pipeline từ checkpoint
- Notebook có `checkpoint.json`. Server chưa tận dụng → pipeline chết giữa chừng
  sẽ chạy lại từ đầu, phí quota.

### 3.2 Tự động cảnh báo & linh hoạt quota (UI)
- Không có API đọc "quota còn lại" thời gian thực → chỉ nhận 429.
- Giải pháp đề xuất: server **đếm nội bộ số call** Gemini/ngày, hiển thị
  "đã dùng X / ước tính Y", parse `limit:` từ lỗi 429 để cập nhật giới hạn thật,
  và đề xuất "chuyển sang nhập tay" khi gần cạn.

### 3.3 Hỗ trợ đa model/project, map tác vụ → model
- Map tác vụ "nhẹ" (tách câu, scan, dedup) qua Flash-Lite; tác vụ "nặng"
  (dịch, audit, recheck) giữ Flash — không giảm chất lượng, tiết kiệm quota nặng.
- Nền tảng để scale (xem mục 5.bên dưới).

---

## 4. Mở rộng sản phẩm

### 4.1 Tự động phát hiện từ mới qua passage mỗi lần duyệt
- Đã có placeholder; chưa hoàn thiện luồng full.

### 4.2 Xuất flashcards / Anki từ dữ liệu Notion

---

## 5. Nghiên cứu & đề xuất về QUOTA Gemini (đã research 2026)

### 5.1 Dữ liệu tài liệu free tier (dao động theo nguồn, NÊN đo trên project thật)
| Model | RPD ước tính | Ghi chú |
|---|---|---|
| Gemini 3.6 Flash (đang dùng) | **20** (số thật từ lỗi 429) | con số thấp bất thường so với tài liệu |
| Gemini 3.5 Flash | ~1,500 | |
| Gemini 3.1 Flash-Lite | ~1,500 | |
| Gemini 2.5 Flash | 250–1,500 | |
| Gemini 2.5 Flash-Lite / 3.1 Flash-Lite | 1,000–1,500 | |

Giá trị chênh lệch lớn giữa các nguồn → **không tin số tuyệt đối; đo trên AI Studio**

### 5.2 Quy tắc quota: PER PROJECT + PER MODEL (quan trọng)
- **Quota áp theo PROJECT, không theo key.** Nhiều key trong CÙNG 1 project KHÔNG cộng dồn.
- **Quota áp theo MODEL** (không cộng gộp giữa các model): dùng Flash + Flash-Lite
  trong cùng project → có RPD riêng cho mỗi model.
- RPD reset lúc **midnight Pacific Time**.
- Để scale bằng nhiều "key" thật sự → phải **nhiều PROJECT riêng**, mỗi project 1 key.

### 5.3 Giới hạn số project/account
- Default quota tạo **~20 project/account** (có thể yêu cầu tăng).
- "Nếu còn < 30 project trong quota thì thấy số còn lại trên trang New Project."

### 5.4 Nhu cầu ước tính (15 passage/ngày, 5 đề Reading)
- Tìm từ: 2 call/passage → **30 call/ngày**.
- Dịch 3 lớp: 3 call/batch(20 từ); tùy số từ mới:
  - 150 từ/ngày (10×15) → 24 call → **tổng ~54**
  - 225 từ (15×15) → 36 call → **tổng ~66**
  - 300 từ (20×15) → 45 call → **tổng ~75**
- Scan + Merge: thêm ~10–20 call (giảm dần theo thời gian, tự ổn định).
- **Khuyến nghị mục tiêu ~80–100 RPD/ngày**, cần nhiều project × nhiều model.

### 5.5 Đề xuất triển khai scale (miễn phí)
1. **Chia nhiều project** (mỗi project 1 key restricted).
2. **Đa model trong mỗi project**: Flash (3.6/3.7) cho dịch/gợi ý/3-lớp; Flash-Lite cho tác vụ nhẹ.
3. Với ~4–5 project × (Flash + Flash-Lite) → đủ thoải mái 15 passage + scan/merge mỗi ngày.
4. Khi mở rộng thành sản phẩm nhiều người / commercial → **bắt buộc Tier 1 trả phí**
   (free tier: data bị Google dùng + quota thấp).

---

## 6. Pilot giai đoạn 2 — so sánh 8 tổ hợp model (đã xong, dữ liệu đầy đủ)

> Dữ liệu thô: `docs/pilot_stage2_full.json` + `docs/pilot_stage2_results.json`
> (không commit — file test data). Báo cáo tham khảo: `docs/pilot_stage2_report.md`.

### Bối cảnh
Giả lập pipeline thật: batch 10 từ, mỗi từ điền **17 cột** đúng `VocabAnalysis`
(Type, Topic, Band, Register, Word Family, 2 loại Collocation, Preposition, Grammar
Pattern, Common Mistakes, IPA & Stress, Mnemonic, Synonyms, Antonyms, Context, meaning VN).
So sánh **8 tổ hợp** L/F × 3 lớp (gen → audit → recheck) dùng đúng 3 hàm thật
(đã tham số hóa `model=`).

### Kết quả định lượng (LLM-as-judge, judge CHÉO model khác model sản xuất)
Tổng TB 16 cột, chỉ dùng **judge Flash** (cùng 1 judge để không thiên kiến):

| Tổ hợp | gen / audit / recheck | Judge-Flash TB | Thời gian |
|--------|----------------------|----------------|-----------|
| **FLL** | Flash / Lite / Lite | **4.86** | ~100s |
| FLF | Flash / Lite / Flash | **4.91** | ~141s |
| FFF | Flash / Flash / Flash | **4.86** | ~189s |
| LLF | Lite / Lite / Flash | **4.83** | ~96s |
| LFL | Lite / Flash / Lite | **4.69** | ~77s |
| LFF | Lite / Flash / Flash | **4.50** | ~86s |
| FFL | Flash / Flash / Lite | **4.51** | ~151s |
| **LLL** | Lite / Lite / Lite | **4.34** | ~38s |

### 3 phát hiện then chốt
1. **JUDGE BIAS lớn**: judge **Lite luôn chấm ~5.0** mọi tổ hợp; judge **Flash nghiêm
   khắc hơn** (4.3–4.9). → Các điểm "5.0" tuyệt đối trước đây là do judge Lite dễ tính,
   KHÔNG phản ánh chất lượng thật. So sánh công bằng PHẢI dùng cùng 1 judge (Flash).
2. **Lớp GEN quyết định chất lượng**: tổ hợp gen bằng **Flash** (FLL/FLF/FFF) đứng
   đầu (4.86–4.91) > gen bằng Lite (LLL 4.34, LFL 4.69). Kiểm chứng bằng mắt trên
   "mitigate": Flash-gen cho Word Family đắt giá hơn (unmitigated), Collocation tự
   nhiên hơn (mitigating factor/strategy), Grammar Pattern đầy đủ hơn (dạng bị động).
3. **Flash ở audit/recheck KHÔNG sinh lợi**: FLL (audit+recheck Lite) 4.86 ≈ FFF (toàn
   Flash) 4.86, thậm chí FFL (Flash audit) thấp (4.51). → dùng Lite cho 2 lớp sau là
   đủ và rẻ/nhanh.

### QUYẾT ĐỊNH ĐÃ CHỐT: **FLL**
- **Lớp gen** = `gemini-3.6-flash` (chất lượng cao nhất, nhưng chỉ 1 Flash call/batch).
- **Lớp audit + recheck** = `gemini-3.5-flash-lite` (đủ tốt, nhanh, quota gần như vô hạn).
- Đã áp dụng:
  - Notebook `Vocab Pro.ipynb`: default 3 hàm = gen Flash, audit/recheck Lite.
  - `server.py`: các task nhẹ (suggest-words, /translate, /batch-translate,
    `_translate_loop`) chuyển hẳn sang Flash-Lite (không còn Flash 3.6 trực tiếp).
- Vận hành FLL: 15 passage/ngày → **15 Flash gen/batch** (~15 RPD) đúng trong quota
  Flash 20RPD/key nhưng cần đủ key gen (xem mục 5).

---

## 7. Trạng thái triển khai hiện tại (đã LÀM)
- Chia passage thông minh (câu/đoạn, không cắt giữa câu) + gọi song song trong `/suggest-words`.
- Retry + `rotate_api_key()` tự động khi 429 trong suggest.
- content.js: try/catch mọi `sendMessage` (hết lỗi "Extension context invalidated").
- Heuristic detect passage theo container + MutationObserver cho SPA + hỗ trợ `thiieltstrenmay.com`.
- Nút Dịch(3 lớp)/Scan Pair/Merge Pair + hover-hủy chọn.
