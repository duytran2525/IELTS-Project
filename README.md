# IELTS Vocab Pro

Hệ thống tự động hóa học từ vựng IELTS: lấy từ từ Notion → Gemini sinh dữ liệu đầy đủ
(nghĩa, IPA, collocation, band level, topic...) → kiểm duyệt 3 lớp → ghi ngược về Notion,
kèm hệ thống Spaced Repetition review ngay trong Notion.

## Kiến trúc pipeline

```
Notion (từ trống) → Gemini sinh nghĩa → Audit (kiểm tra chéo)
→ Recheck (xác minh sâu) → ghi về Notion → ôn tập bằng flashcard SRS
```

## Cài đặt

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
copy .env.example .env   # rồi điền key thật vào .env
```

Key cần thiết (đặt trong `.env`, không commit):
- `NOTION_TOKEN` — Notion Integration Token
- `NOTION_DATABASE_ID` — ID database từ vựng
- `GEMINI_API_KEY_1..3` — Google Gemini API keys (hỗ trợ xoay vòng khi rate limit)

## Sử dụng

Mở `Vocab Pro.ipynb` (chọn kernel `.venv`), chạy lần lượt:

1. **Cell 0 — Config**: nạp key từ `.env`, khởi tạo client
2. **Cell 1 — Test**: kiểm tra rate limit còn lại của key
3. **Cell 2 — Schema**: xuất cấu trúc database ra JSON
4. **Cell 3 — Pipeline chính**: chạy toàn bộ pipeline

### Các chế độ (sửa flag ở đầu cell 3)

| Flag | Chức năng |
|---|---|
| `FORCE_OVERWRITE_ALL = True` | Sinh lại dữ liệu cho toàn bộ từ (mặc định chỉ sinh từ trống) |
| `SEPARATE_AUDIT_MODE = True` | Chỉ Audit + Recheck các từ đã có nghĩa |
| `SEPARATE_RECHECK_MODE = True` | Chỉ Recheck lần cuối |
| `TEST_LIMIT = 3` | Chỉ xử lý N từ đầu tiên (dùng để test an toàn) |
| `ENABLE_CONFUSABLE_PAIR_SCANNER` | Pipeline tìm cặp từ dễ nhầm lẫn |
| `ENABLE_CONFUSABLE_MERGE_PIPELINE` | Pipeline gom/tái cấu trúc set từ nhầm lẫn |

## Tính năng ổn định

- **Retry Notion API** (`notion_request`): tự thử lại 3 lần khi gặp 429/5xx hoặc lỗi mạng
- **Checkpoint** (`checkpoint.json`): nhớ tiến độ, chạy lại không mất quota Gemini
- **Xoay vòng 3 Gemini key** khi bị rate limit
- **Log tự động** ra `pipeline.log` kèm mốc thời gian

## Quy trình học

1. Làm bài Reading → dò từ chưa hiểu → lưu vào Notion (web clipper)
2. Chạy pipeline → từ được điền đầy đủ dữ liệu tự động
3. Ôn hàng ngày bằng flashcard trong Notion (nút Đúng/Sai, SRS tự tính lịch)
