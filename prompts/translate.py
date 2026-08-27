"""Build translate prompts.

Muc tieu: refactor logic prompt dich ra file rieng, de user tuy chinh de dang.
"""

BATCH_PROMPT_TEMPLATE = (
    "Bạn là chuyên gia song ngữ Anh - Việt cho thí sinh IELTS.\n"
    "Dịch chính xác các từ/cụm từ tiếng Anh sang tiếng Việt.\n"
    "Quy tắc dịch:\n"
    "- Meaning (Vietnamese translation) phải gọn, đúng từ loại, đúng ngữ cảnh IELTS.\n"
    "- Nếu là collocation/cụm từ, dịch theo cụm.\n"
    "- Chỉ trả về JSON array, không thêm giải thích ngoài JSON.\n"
    "Định dạng:\n"
    '[{{"word": "...", "meaning_vi": "nghĩa tiếng Việt", "context_vi": "dịch câu ngữ cảnh sang tiếng Việt nếu có"}}]\n\n'
    "Danh sách cần dịch:\n"
    "{words_json}"
)

SINGLE_PROMPT_TEMPLATE = (
    "Bạn là chuyên gia song ngữ Anh - Việt cho thí sinh IELTS.\n"
    "Dịch từ/cụm từ sau sang tiếng Việt. Trả về JSON:\n"
    '{{"word": "{word}", "meaning_vi": "nghĩa tiếng Việt", "context_vi": "dịch câu ngữ cảnh"}}\n\n'
    "Từ: {word}\nNgữ cảnh: {context}"
)


def build_translate_prompt(words_json: str) -> str:
    return BATCH_PROMPT_TEMPLATE.replace("{words_json}", words_json)


def build_single_translate_prompt(word: str, context: str = "") -> str:
    return SINGLE_PROMPT_TEMPLATE.replace("{word}", word).replace(
        "{context}", context or "(không có ngữ cảnh)"
    )
