# Rotate Gemini API Key — Checklist (1.1)

> Quota theo **PROJECT** (không theo key). Xoay key cùng project KHÔNG tăng quota.
> Vì 3 key hiện tại thuộc 3 project khác nhau, việc tạo key mới + thu hồi key cũ sẽ
> vừa diệt key đã lộ qua Colab vừa giữ đủ 3 project để `rotate_api_key()` xoay.

## Bước 1 — Tạo key mới restricted (trên AI Studio)
Truy cập: https://aistudio.google.com/app/apikey

Với **mỗi** project đang dùng (3 project cho IELTS):
1. `+ Create API key` → chọn đúng project (project 1).
2. Key mới tự động restricted vào **Gemini API** (chuẩn 2026).
3. Copy key (định dạng `AQ.xxxx`). Lưu tạm ra chỗ an toàn.

Lặp lại cho project 2 và project 3 → tổng **3 key mới**.
> Key dùng cho plugin opencode để nguyên, không đụng tới.

## Bước 2 — Cập nhật `.env`
Mở `C:\Users\Duy\IELTS Project\.env`, thay giá trị:
```
GEMINI_API_KEY_1=<key mới project 1>
GEMINI_API_KEY_2=<key mới project 2>
GEMINI_API_KEY_3=<key mới project 3>
```
Giữ nguyên `API_TOKEN`, `NOTION_TOKEN`, `NOTION_DATABASE_ID`.

## Bước 3 — Khởi động lại server
```
Get-Process python | Stop-Process -Force
$env:PYTHONUTF8="1"; .venv\Scripts\python.exe server.py
```

## Bước 4 — Kiểm tra key mới hoạt động
- Mở http://127.0.0.1:8000/status → thấy vocab count = 257.
- Gọi thử 1 lệnh nhẹ đọc (`/vocab-list`) → OK.
- Muốn chắc chắn, gọi `/suggest-words` (nhớ header `Authorization: Bearer <API_TOKEN>`)
  với passage ngắn → trả về suggestions, KHÔNG báo 401/401 key.

## Bước 5 — Thu hồi key cũ (QUAN TRỌNG)
Quay lại https://aistudio.google.com/app/apikey, **xóa/invalidate 3 key cũ**
(đã lộ qua Colab) để chặn người khác dùng. Nếu nghi ngờ Colab lộ luôn các key,
có thể xóa **toàn bộ** và tạo mới.

## Ghi chú
- Đừng commit `.env` (đã gitignore).
- Sau khi đổi key, reload extension (Chrome → Extensions → IELTS Vocab Pro → reload).