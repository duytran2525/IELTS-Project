"""IELTS Vocab Pro — Local API Server
Chay: python server.py  hoac  uvicorn server:app --reload
"""
import json
import math
import os
import pathlib
import re
import sys
import io
import threading
import time
from concurrent.futures import ThreadPoolExecutor

import requests as http_requests
from dotenv import load_dotenv
from fastapi import FastAPI, Depends, HTTPException, Header
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

load_dotenv()

# ==========================================
# Load notebook functions (config + main)
# ==========================================
PROJECT_DIR = pathlib.Path(__file__).parent
NB_PATH = PROJECT_DIR / "Vocab Pro.ipynb"
PROMPT_FILE = PROJECT_DIR / "prompts" / "extract_words.md"

_ns: dict = {}
for _idx in (0, 3):
    _src = "".join(
        json.loads(NB_PATH.read_text(encoding="utf-8"))["cells"][_idx]["source"]
    )
    _code = compile(_src, f"<cell{_idx}>", "exec")
    _stdout_bak = sys.stdout
    sys.stdout = io.StringIO()
    try:
        exec(_code, _ns)
    finally:
        sys.stdout = _stdout_bak

# Pull out what we need
get_vocab_words = _ns["get_vocab_words"]
notion_request = _ns["notion_request"]
ask_gemini_for_batch_vocab = _ns["ask_gemini_for_batch_vocab"]
audit_and_fix_vocab_batch = _ns["audit_and_fix_vocab_batch"]
final_recheck_vocab_batch = _ns["final_recheck_vocab_batch"]
run_confusable_scanner_pipeline = _ns["run_confusable_scanner_pipeline"]
run_confusable_merge_pipeline = _ns["run_confusable_merge_pipeline"]
rotate_api_key = _ns["rotate_api_key"]
load_checkpoint = _ns["load_checkpoint"]
save_checkpoint = _ns["save_checkpoint"]
clear_checkpoint = _ns["clear_checkpoint"]
client = _ns["client"]
DATABASE_ID = _ns["DATABASE_ID"]
CONFUSABLE_DATABASE_ID = _ns["CONFUSABLE_DATABASE_ID"]
HEADERS = _ns["HEADERS"]
BATCH_SIZE = _ns["BATCH_SIZE"]

# ==========================================
# FastAPI App
# ==========================================
app = FastAPI(title="IELTS Vocab Pro API", version="0.1.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

# ------------------------------------------------------------------
# Simple bearer-token auth for write endpoints (protect against local
# info-leak / accidental pipeline triggers from other local processes).
# API_TOKEN lives in .env. Empty token => auth disabled.
# ------------------------------------------------------------------
API_TOKEN = os.getenv("API_TOKEN", "").strip()


def require_auth(authorization: str | None = Header(default=None)):
    if not API_TOKEN:
        return  # auth disabled
    expected = f"Bearer {API_TOKEN}"
    got = (authorization or "").strip()
    if got != expected:
        raise HTTPException(status_code=401, detail="Unauthorized")


# ==========================================
# Request / Response Models
# ==========================================
class SuggestRequest(BaseModel):
    passage: str
    max_words: int = 15
    band_min: float = 6.0
    band_max: float = 9.0

class SuggestedWord(BaseModel):
    word: str
    context_sentence: str = ""
    suggested_type: str = ""
    band_level: str = ""
    reason: str = ""

class CreateRowRequest(BaseModel):
    word: str
    context_sentence: str = ""
    source: str = ""
    task_type: list[str] = Field(default_factory=list)

class CreateRowsRequest(BaseModel):
    words: list[CreateRowRequest]
    auto_translate: bool = False
    batch_size: int | None = None

class TranslateRequest(BaseModel):
    word: str
    context: str = ""

class BatchTranslateRequest(BaseModel):
    words: list[TranslateRequest]

class PipelineRequest(BaseModel):
    mode: str = "generate"
    limit: int | None = None
    batch_size: int | None = None

# ==========================================
# Pipeline state
# ==========================================
_pipeline_state = {
    "running": False,
    "last_result": None,
    "progress": "",
    "mode": "",
    "total": 0,
    "done": 0,
    "errors": 0,
    "current_batch": 0,
    "total_batches": 0,
    "batch_words": [],
}
_pipeline_lock = threading.Lock()


def _reset_progress(mode, total, batch_size):
    _pipeline_state["mode"] = mode
    _pipeline_state["total"] = total
    _pipeline_state["done"] = 0
    _pipeline_state["errors"] = 0
    _pipeline_state["current_batch"] = 0
    _pipeline_state["total_batches"] = (
        (total + batch_size - 1) // batch_size if total else 0
    )
    _pipeline_state["batch_words"] = []

# ==========================================
# Endpoints
# ==========================================
@app.get("/", response_class=FileResponse)
def index():
    return FileResponse(str(PROJECT_DIR / "static" / "index.html"), media_type="text/html")


@app.get("/health")
def health():
    return {"status": "ok"}


@app.get("/status")
def status():
    items = get_vocab_words(fetch_type="all")
    linked = [it for it in items if it.get("existing_relations")]
    return {
        "vocab_count": len(items),
        "linked_count": len(linked),
        "pipeline_running": _pipeline_state["running"],
        "last_result": _pipeline_state["last_result"],
    }


TARGET_CHUNK_WORDS = 700
CONCURRENT_CHUNKS = 3


def split_passage_into_chunks(text, target_words=TARGET_CHUNK_WORDS):
    """Split a long passage into sentence-aligned chunks (never cut mid-sentence,
    prefer paragraph boundaries) so each chunk stays readable on its own."""
    text = text.strip()
    if not text:
        return []
    # Split into paragraphs first (by blank line / double newline).
    paragraphs = [p.strip() for p in re.split(r"\n\s*\n", text) if p.strip()]

    sent_end = re.compile(r"(?<=[.!?])\s+(?=[\"'\u201c\u201d]?[A-Z\u00C0-\u024F])|\s*$")

    chunks = []
    running = ""
    running_words = 0

    def add(t):
        nonlocal running, running_words
        t = t.strip()
        if not t:
            return
        w = len(t.split())
        if running and running_words + w > target_words and running_words > 0:
            chunks.append(running)
            running = ""
            running_words = 0
        running = f"{running} {t}".strip()
        running_words += w

    for para in paragraphs:
        words = len(para.split())
        if words <= target_words:
            add(para)
        else:
            # Long paragraph -> split by sentence so we never cut mid-sentence,
            # keeping pieces of ~target words.
            pieces = sent_end.split(para)
            piece = ""
            pw = 0
            for s in pieces:
                sw = len(s.split())
                if piece and pw + sw > target_words:
                    add(piece)
                    piece = ""
                    pw = 0
                piece = f"{piece} {s}".strip()
                pw += sw
            if piece:
                add(piece)

    if running:
        chunks.append(running)

    return chunks


@app.post("/suggest-words", dependencies=[Depends(require_auth)])
def suggest_words(req: SuggestRequest):
    if not req.passage.strip():
        raise HTTPException(400, "Passage trong")

    chunks = split_passage_into_chunks(req.passage, TARGET_CHUNK_WORDS)
    if not chunks:
        raise HTTPException(400, "Passage khong the tach thanh chunk nao")

    prompt_tpl = PROMPT_FILE.read_text(encoding="utf-8")
    max_per_chunk = max(1, math.ceil(req.max_words / len(chunks)))

    def gen(passage_text):
        prompt = (
            prompt_tpl.replace("{passage}", passage_text)
            .replace("{max_words}", str(max_per_chunk))
            .replace("{band_min}", str(req.band_min))
            .replace("{band_max}", str(req.band_max))
        )
        # Use the live client (may change after rotate_api_key rebuilds it).
        cli = _ns["client"]
        last_err = None
        attempts = 0
        while attempts < len(_ns.get("GEMINI_API_KEYS", [1])) * 2:
            try:
                response = cli.models.generate_content(
                    model="gemini-3.5-flash-lite",
                    contents=prompt,
                )
                break
            except Exception as e:
                last_err = e
                if "429" in str(e) or "quota" in str(e).lower() or "RESOURCE_EXHAUSTED" in str(e):
                    rotate_api_key()
                    cli = _ns["client"]
                    attempts += 1
                    time.sleep(5)
                else:
                    raise
        else:
            raise last_err
        raw = response.text or ""
        m = re.search(r"\[.*\]", raw, re.DOTALL)
        if not m:
            raise ValueError(f"Gemini khong tra ve JSON: {raw[:300]}")
        return json.loads(m.group(0))

    all_suggestions = []
    if len(chunks) == 1:
        try:
            all_suggestions = gen(chunks[0])
        except Exception as e:
            raise HTTPException(502, f"Gemini loi: {e}")
    else:
        with ThreadPoolExecutor(max_workers=CONCURRENT_CHUNKS) as ex:
            try:
                results = list(ex.map(gen, chunks))
            except Exception as e:
                raise HTTPException(502, f"Gemini loi: {e}")
        for r in results:
            all_suggestions.extend(r if isinstance(r, list) else [])

    # Dedup by word (case-insensitive) — keep first occurrence (most important)
    seen = set()
    deduped = []
    for s in all_suggestions:
        w = str(s.get("word", "")).strip()
        if not w or w.lower() in seen:
            continue
        seen.add(w.lower())
        deduped.append(s)

    # Cap to requested max_words
    suggestions = deduped[: req.max_words]

    # Dedup against existing vocab
    existing_words = {
        it["word"].strip().lower()
        for it in get_vocab_words(fetch_type="all")
    }
    results = []
    duplicates = 0
    for s in suggestions:
        w = s.get("word", "").strip()
        if w.lower() in existing_words:
            duplicates += 1
        else:
            results.append(SuggestedWord(**{
                k: s.get(k, "")
                for k in SuggestedWord.model_fields
            }))

    return {
        "suggestions": results,
        "duplicates_skipped": duplicates,
        "chunks_used": len(chunks),
    }


@app.post("/create-rows", dependencies=[Depends(require_auth)])
def create_rows(req: CreateRowsRequest):
    existing_words = {
        it["word"].strip().lower()
        for it in get_vocab_words(fetch_type="all")
    }

    created = 0
    skipped = 0
    created_ids = []

    for entry in req.words:
        if entry.word.strip().lower() in existing_words:
            skipped += 1
            continue

        props = {
            "Word / Phrase": {"title": [{"text": {"content": entry.word}}]},
        }
        if entry.context_sentence:
            props["Context (Original Sentence)"] = {
                "rich_text": [{"text": {"content": entry.context_sentence[:2000]}}]
            }
        if entry.source:
            props["Source"] = {
                "rich_text": [{"text": {"content": entry.source[:2000]}}]
            }
        if entry.task_type:
            props["Task Type"] = {
                "multi_select": [{"name": t} for t in entry.task_type]
            }

        resp = notion_request(
            "POST",
            "https://api.notion.com/v1/pages",
            json={"parent": {"database_id": DATABASE_ID}, "properties": props},
        )

        if resp.status_code == 200:
            page_id = resp.json().get("id")
            created_ids.append(page_id)
            existing_words.add(entry.word.strip().lower())
            created += 1
        else:
            skipped += 1
        time.sleep(0.35)

    auto_started = False
    if created and req.auto_translate:
        with _pipeline_lock:
            if not _pipeline_state["running"]:
                _pipeline_state["running"] = True
                _pipeline_state["progress"] = "Dang tu dong dich cac tu moi..."
                threading.Thread(
                    target=_auto_translate_worker,
                    args=(req.batch_size or BATCH_SIZE,),
                    daemon=True,
                ).start()
                auto_started = True

    return {
        "created": created,
        "skipped": skipped,
        "created_ids": created_ids,
        "auto_translate_started": auto_started,
    }


@app.post("/translate", dependencies=[Depends(require_auth)])
def translate_word(req: TranslateRequest):
    from prompts.translate import build_single_translate_prompt

    prompt = build_single_translate_prompt(req.word, req.context)
    try:
        resp = client.models.generate_content(model="gemini-3.5-flash-lite", contents=prompt)
        raw = resp.text or ""
        m = re.search(r"\{.*\}", raw, re.DOTALL)
        if m:
            return json.loads(m.group(0))
        return {"word": req.word, "meaning_vi": raw.strip(), "context_vi": ""}
    except Exception as e:
        raise HTTPException(502, f"Lỗi dịch: {e}")


@app.post("/batch-translate", dependencies=[Depends(require_auth)])
def batch_translate(req: BatchTranslateRequest):
    from prompts.translate import build_translate_prompt

    words_json = json.dumps(
        [{"word": w.word, "context": w.context} for w in req.words],
        ensure_ascii=False,
    )
    prompt = build_translate_prompt(words_json)
    try:
        resp = client.models.generate_content(model="gemini-3.5-flash-lite", contents=prompt)
        raw = resp.text or ""
        m = re.search(r"\[.*\]", raw, re.DOTALL)
        if m:
            return {"translations": json.loads(m.group(0))}
        return {"translations": []}
    except Exception as e:
        raise HTTPException(502, f"Lỗi dịch batch: {e}")


def _translate_loop(batch_size, limit=None):
    """Shared translate routine: fetch empty-only words (respecting checkpoint),
    run generate->audit->recheck 3-layer on each batch, write to Notion + checkpoint."""
    items = get_vocab_words(fetch_type="empty_only")
    done_ids = load_checkpoint("translate")
    if done_ids:
        items = [it for it in items if it["page_id"] not in done_ids]
    items = items[:limit] if limit else items
    _reset_progress("translate", len(items), batch_size)
    _pipeline_state["progress"] = (
        f"Tim thay {len(items)} tu trong nghia, batch {batch_size}"
        + (f" (bo qua {len(done_ids)} da xu ly)" if done_ids else "")
    )
    if not items:
        _pipeline_state["last_result"] = {"done": 0, "errors": 0}
        return

    done, errors = 0, 0
    for i in range(0, len(items), batch_size):
        batch = items[i : i + batch_size]
        _pipeline_state["current_batch"] = i // batch_size + 1
        _pipeline_state["batch_words"] = [it["word"] for it in batch]
        _pipeline_state["progress"] = (
            f"Dang dich batch {_pipeline_state['current_batch']}/"
            f"{_pipeline_state['total_batches']}: {_pipeline_state['batch_words']}"
        )
        raw = ask_gemini_for_batch_vocab(batch)
        if not raw:
            errors += len(batch)
            _pipeline_state["errors"] = errors
            continue
        audited = audit_and_fix_vocab_batch(raw)
        final = final_recheck_vocab_batch(audited)
        for item in batch:
            matched = next(
                (
                    r
                    for r in final
                    if r.get("word", "").strip().lower()
                    == item["word"].strip().lower()
                ),
                None,
            )
            if matched:
                try:
                    _ns["update_notion_page"](item["page_id"], matched)
                    save_checkpoint("translate", item["page_id"])
                    done += 1
                    _pipeline_state["done"] = done
                except Exception:
                    errors += 1
                    _pipeline_state["errors"] = errors
            else:
                errors += 1
                _pipeline_state["errors"] = errors
            time.sleep(0.5)
        time.sleep(15)
    if errors == 0:
        clear_checkpoint("translate")
    _pipeline_state["last_result"] = {"done": done, "errors": errors}


def _auto_translate_worker(batch_size):
    try:
        _translate_loop(batch_size)
    except Exception as e:
        _pipeline_state["last_result"] = {"error": str(e)}
    finally:
        _pipeline_state["running"] = False
        _pipeline_state["progress"] = ""


# ==========================================
# Undo confusable merge (2.4) — snapshot-based, no notebook edits
# ==========================================
SNAPSHOT_FILE = PROJECT_DIR / "confusable_snapshot.json"


def _snapshot_confusable():
    """Before running the destructive merge, capture every confusable set and its
    'Words Involved' relations so we can restore them if the user wants to undo."""
    url = f"https://api.notion.com/v1/databases/{CONFUSABLE_DATABASE_ID}/query"
    has_more = True
    cursor = None
    sets = {}
    while has_more:
        payload = {"start_cursor": cursor} if cursor else {}
        r = notion_request("POST", url, json=payload)
        if r.status_code != 200:
            break
        data = r.json()
        for page in data.get("results", []):
            pid = page["id"]
            rels = [
                rel["id"]
                for rel in page["properties"].get("Words Involved", {}).get("relation", [])
            ]
            sets[pid] = rels
        has_more = data.get("has_more", False)
        cursor = data.get("next_cursor", None)
    with open(SNAPSHOT_FILE, "w", encoding="utf-8") as f:
        json.dump({"timestamp": time.time(), "sets": sets}, f, ensure_ascii=False, indent=2)
    return sets


def _undo_merge():
    if not SNAPSHOT_FILE.exists():
        return {"error": "Khong co snapshot de hoan tac. Hay chay Merge truoc."}
    with open(SNAPSHOT_FILE, "r", encoding="utf-8") as f:
        snap = json.load(f)
    sets = snap.get("sets", {})  # set_id -> [vocab_ids]

    if not sets:
        return {"error": "Snapshot trong."}

    # 1) un-archive all previously-archived sets
    for sid in sets.keys():
        notion_request(
            "PATCH",
            f"https://api.notion.com/v1/pages/{sid}",
            json={"archived": False},
        )
        time.sleep(0.25)

    # 2) rebuild word -> its set_ids (from snapshot)
    word_sets = {}
    for sid, vocabs in sets.items():
        for v in vocabs:
            word_sets.setdefault(v, set()).add(sid)

    # 3) restore each word's Confusable Pairs relation to the snapshot state
    for v_id, set_ids in word_sets.items():
        payload = {
            "properties": {
                "⚠️ Confusable Pairs": {
                    "relation": [{"id": s} for s in sorted(set_ids)]
                }
            }
        }
        notion_request("PATCH", f"https://api.notion.com/v1/pages/{v_id}", json=payload)
        time.sleep(0.3)

    return {
        "restored_sets": len(sets),
        "restored_words": len(word_sets),
        "message": "Hoan tac merge thanh cong.",
    }


@app.post("/undo-merge", dependencies=[Depends(require_auth)])
def undo_merge():
    with _pipeline_lock:
        if _pipeline_state["running"]:
            raise HTTPException(409, "Pipeline dang chay")

    def _worker():
        _pipeline_state["running"] = True
        _pipeline_state["progress"] = "Dang hoan tac merge..."
        try:
            _pipeline_state["last_result"] = _undo_merge()
        except Exception as e:
            _pipeline_state["last_result"] = {"error": str(e)}
        finally:
            _pipeline_state["running"] = False
            _pipeline_state["progress"] = ""

    threading.Thread(target=_worker, daemon=True).start()
    return {"status": "started", "mode": "undo-merge"}


@app.post("/run-pipeline", dependencies=[Depends(require_auth)])
def run_pipeline(req: PipelineRequest):
    with _pipeline_lock:
        if _pipeline_state["running"]:
            raise HTTPException(409, "Pipeline dang chay")
        _pipeline_state["running"] = True
        _pipeline_state["progress"] = f"Dang chay {req.mode}..."

    def _run():
        try:
            if req.mode == "generate":
                items = get_vocab_words(fetch_type="empty_only")
                done_ids = load_checkpoint("generate")
                if done_ids:
                    items = [it for it in items if it["page_id"] not in done_ids]
                items = items[: req.limit] if req.limit else items
                _reset_progress("generate", len(items), BATCH_SIZE)
                _pipeline_state["progress"] = f"Tim thay {len(items)} tu trong"
                if not items:
                    _pipeline_state["last_result"] = {"done": 0, "errors": 0}
                    return

                done, errors = 0, 0
                for i in range(0, len(items), BATCH_SIZE):
                    batch = items[i : i + BATCH_SIZE]
                    _pipeline_state["current_batch"] = i // BATCH_SIZE + 1
                    _pipeline_state["batch_words"] = [
                        it["word"] for it in batch
                    ]
                    _pipeline_state["progress"] = (
                        f"Batch {_pipeline_state['current_batch']}/"
                        f"{_pipeline_state['total_batches']}: "
                        f"{_pipeline_state['batch_words']}"
                    )
                    raw = ask_gemini_for_batch_vocab(batch)
                    if not raw:
                        errors += len(batch)
                        _pipeline_state["errors"] = errors
                        continue
                    audited = audit_and_fix_vocab_batch(raw)
                    final = final_recheck_vocab_batch(audited)
                    for item in batch:
                        matched = next(
                            (
                                r
                                for r in final
                                if r.get("word", "").strip().lower()
                                == item["word"].strip().lower()
                            ),
                            None,
                        )
                        if matched:
                            try:
                                _ns["update_notion_page"](item["page_id"], matched)
                                save_checkpoint("generate", item["page_id"])
                                done += 1
                                _pipeline_state["done"] = done
                            except Exception:
                                errors += 1
                                _pipeline_state["errors"] = errors
                        else:
                            errors += 1
                            _pipeline_state["errors"] = errors
                        time.sleep(0.5)
                    time.sleep(15)
                if errors == 0:
                    clear_checkpoint("generate")
                _pipeline_state["last_result"] = {"done": done, "errors": errors}

            elif req.mode == "confusable":
                run_confusable_scanner_pipeline()
                _pipeline_state["last_result"] = {"status": "done"}

            elif req.mode == "merge":
                _snapshot_confusable()
                run_confusable_merge_pipeline()
                _pipeline_state["last_result"] = {"status": "done"}

            elif req.mode == "translate":
                _translate_loop(req.batch_size or BATCH_SIZE, req.limit)

            elif req.mode in ("audit", "recheck"):
                is_audit = req.mode == "audit"
                items = get_vocab_words(fetch_type="filled_only")
                items = items[: req.limit] if req.limit else items
                _pipeline_state["progress"] = f"Tim thay {len(items)} tu filled"
                done, errors = 0, 0
                for i in range(0, len(items), BATCH_SIZE):
                    batch = items[i : i + BATCH_SIZE]
                    raw_data = [it["data"] for it in batch]
                    if is_audit:
                        raw_data = audit_and_fix_vocab_batch(raw_data)
                    final = final_recheck_vocab_batch(raw_data)
                    for item in batch:
                        matched = next(
                            (
                                r
                                for r in final
                                if r.get("word", "").strip().lower()
                                == item["word"].strip().lower()
                            ),
                            None,
                        )
                        if matched:
                            try:
                                _ns["update_notion_page"](item["page_id"], matched)
                                done += 1
                            except Exception:
                                errors += 1
                        else:
                            errors += 1
                        time.sleep(0.5)
                    time.sleep(15)
                _pipeline_state["last_result"] = {"done": done, "errors": errors}

            else:
                raise ValueError(f"Mode khong ho tro: {req.mode}")

        except Exception as e:
            _pipeline_state["last_result"] = {"error": str(e)}
        finally:
            _pipeline_state["running"] = False
            _pipeline_state["progress"] = ""

    t = threading.Thread(target=_run, daemon=True)
    t.start()
    return {"status": "started", "mode": req.mode}


@app.get("/pipeline-status")
def pipeline_status():
    return _pipeline_state


@app.get("/vocab-list")
def vocab_list():
    return {"words": get_vocab_words(fetch_type="all")}


def _get_rich_text(props, name):
    rt = props.get(name, {}).get("rich_text", [])
    return rt[0].get("plain_text", "") if rt else ""


# So tu toi da trong moi batch translate cho /translate-untranslated.
# Giu nho de tranh prompt qua dai -> gemini thieu tu / timeout / ton quota.
TRANSLATE_BATCH_SIZE = 20


@app.post("/translate-untranslated", dependencies=[Depends(require_auth)])
def translate_untranslated(batch_size: int = TRANSLATE_BATCH_SIZE):
    """Query tu chua co Meaning (VN), chia batch (moi batch <= TRANSLATE_BATCH_SIZE),
    translate tung batch va PATCH len Notion."""
    from prompts.translate import build_translate_prompt

    if batch_size < 1:
        batch_size = TRANSLATE_BATCH_SIZE

    # Query pages with empty Meaning (VN)
    payload = {
        "page_size": 100,
        "filter": {"property": "Meaning (VN)", "rich_text": {"is_empty": True}},
    }
    resp = notion_request(
        "POST",
        f"https://api.notion.com/v1/databases/{DATABASE_ID}/query",
        json=payload,
    )
    pages = resp.json().get("results", [])

    if not pages:
        return {"translated": 0, "failed": 0, "message": "Khong con tu nao can dich"}

    # Collect words + context
    pending = []
    for p in pages:
        props = p["properties"]
        title = props.get("Word / Phrase", {}).get("title", [])
        word = title[0].get("plain_text", "") if title else ""
        if not word:
            continue
        context = _get_rich_text(props, "Context (Original Sentence)")
        pending.append({"page_id": p["id"], "word": word, "context": context})

    translated = 0
    failed = 0
    total_batches = 0

    # Split into batches and process each independently
    for i in range(0, len(pending), batch_size):
        batch = pending[i : i + batch_size]
        total_batches += 1
        words_json = json.dumps(
            [{"word": it["word"], "context": it["context"]} for it in batch],
            ensure_ascii=False,
            default=str,
        )
        prompt = build_translate_prompt(words_json)

        try:
            resp = client.models.generate_content(model="gemini-3.5-flash-lite", contents=prompt)
            raw = resp.text or ""
            m = re.search(r"\[.*\]", raw, re.DOTALL)
            if not m:
                failed += len(batch)
                continue
            translations = json.loads(m.group(0))
        except Exception:
            failed += len(batch)
            continue

        trans_by_word = {t.get("word", "").strip().lower(): t for t in translations}
        for item in batch:
            t = trans_by_word.get(item["word"].strip().lower())
            if not t:
                failed += 1
                continue
            meaning = (t.get("meaning_vi") or "").strip()
            if not meaning:
                failed += 1
                continue
            url = f"https://api.notion.com/v1/pages/{item['page_id']}"
            patch = {"properties": {
                "Meaning (VN)": {"rich_text": [{"text": {"content": meaning[:2000]}}]},
            }}
            try:
                r = notion_request("PATCH", url, json=patch)
                if r.status_code == 200:
                    translated += 1
                else:
                    failed += 1
            except Exception:
                failed += 1
            time.sleep(0.35)

        # Nghi giua cac batch, tranh quota
        time.sleep(5)

    return {
        "translated": translated,
        "failed": failed,
        "total_found": len(pending),
        "total_batches": total_batches,
        "batch_size": batch_size,
    }
@app.get("/confusable-db")
def confusable_db():
    resp = notion_request(
        "POST",
        f"https://api.notion.com/v1/databases/{CONFUSABLE_DATABASE_ID}/query",
        json={"page_size": 100},
    )
    pages = resp.json().get("results", [])
    groups = []
    for p in pages:
        props = p["properties"]
        pair = props.get("Pair Name", {}).get("title", [])
        groups.append({
            "name": pair[0]["plain_text"] if pair else "",
            "type": props.get("Confusable Type", {}).get("select", {}).get("name", ""),
        })
    return {"groups": groups, "total": len(groups)}


if __name__ == "__main__":
    import uvicorn

    print("🚀 IELTS Vocab Pro API khoi dong tai http://127.0.0.1:8000")
    print("   Docs: http://127.0.0.1:8000/docs")
    uvicorn.run(app, host="127.0.0.1", port=8000)
