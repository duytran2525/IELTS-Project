Bạn là chuyên gia ngôn ngữ học IELTS. Phân tích đoạn passage bên dưới và trích xuất các từ/cụm từ đáng học.

## Tiêu chí chọn từ:
- Academic vocabulary, C1-C2 level
- Collocations học thuật (verb+noun, adj+noun)
- Phrasal verbs / idioms trong ngữ cảnh học thuật
- Chỉ chọn từ có band level trong khoảng: {band_min}-{band_max}
- **BỎ QUA:** từ phổ thông (the, a, is, go...), tên riêng, con số, từ lặp >3 lần

## Yêu cầu:
- Chỉ lấy từ CÓ MẶT NGUYÊN VĂN trong passage
- Context sentence phải là câu ĐÚNG XÁC từ passage chứa từ đó
- Mỗi từ phải có lý do tại sao đáng học
- Tối đa {max_words} từ

## Đầu ra — chỉ trả về JSON array, KHÔNG giải thích thêm:
```json
[
  {
    "word": "underpins",
    "context_sentence": "The economic system underpins the entire framework...",
    "suggested_type": "Collocation",
    "band_level": "7-8",
    "reason": "Academic verb, frequent in Writing Task 2"
  }
]
```

## Passage:
{passage}

