// sidepanel.js — main logic

const API = "http://127.0.0.1:8000";
let state = { passage: "", selectedWords: [] };
let suggestions = [];
let pipelinePolling = null;

// === Init ===

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === "STATE_UPDATED") {
    state = msg.state;
    renderPassage();
    renderSelectedWords();
  }
});

chrome.runtime.sendMessage({ type: "GET_STATE" }, (resp) => {
  if (resp) {
    state = resp;
    renderPassage();
    renderSelectedWords();
  }
});

// === Passage ===

function renderPassage() {
  const el = document.getElementById("passageDisplay");
  const len = document.getElementById("passageLen");
  if (state.passage) {
    el.textContent = state.passage;
    len.textContent = `${state.passage.length} ký tự`;
  } else {
    el.innerHTML =
      '<span class="muted">Không tìm thấy passage. Hãy bôi đen đoạn văn trên trang rồi bấm "Tìm lại".</span>';
    len.textContent = "";
  }
}

// === Selected Words ===

function renderSelectedWords() {
  const section = document.getElementById("selectedSection");
  const container = document.getElementById("selectedWords");
  const count = document.getElementById("selCount");
  if (!state.selectedWords || state.selectedWords.length === 0) {
    section.style.display = "none";
    return;
  }
  section.style.display = "block";
  count.textContent = state.selectedWords.length;
  container.innerHTML = state.selectedWords.map((w) => `<span class="chip">${esc(w)}</span>`).join("");
}

// === Event Listeners ===

document.getElementById("btnDetect").addEventListener("click", () => {
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (tabs[0]?.id) chrome.tabs.sendMessage(tabs[0].id, { type: "GET_PASSAGE" });
  });
});

document.getElementById("btnClear").addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "CLEAR_SELECTION" });
  document.getElementById("resultsSection").style.display = "none";
  document.getElementById("importSection").style.display = "none";
});

document.getElementById("btnAnalyze").addEventListener("click", analyze);
document.getElementById("btnImport").addEventListener("click", importSelected);
document.getElementById("btnTranslateAll").addEventListener("click", translateAll);
document.getElementById("btnAudit").addEventListener("click", () => runPipeline("audit"));
document.getElementById("btnRecheck").addEventListener("click", () => runPipeline("recheck"));
document.getElementById("btnConfusable").addEventListener("click", () => runPipeline("confusable"));
document.getElementById("btnTranslateUntranslated").addEventListener("click", translateUntranslated);

// === Analyze ===

async function analyze() {
  const passage = state.passage;
  if (!passage) {
    setStatus("analyzeStatus", "Hãy tìm passage trước!", "err");
    return;
  }
  const btn = document.getElementById("btnAnalyze");
  const statusEl = document.getElementById("analyzeStatus");
  btn.disabled = true;
  statusEl.textContent = "Đang phân tích...";
  statusEl.className = "muted";

  try {
    const resp = await fetch(API + "/suggest-words", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        passage,
        max_words: parseInt(document.getElementById("maxWords").value) || 15,
        band_min: parseFloat(document.getElementById("bandMin").value) || 6,
        band_max: parseFloat(document.getElementById("bandMax").value) || 9,
      }),
    });
    if (!resp.ok) {
      const err = await resp.json().catch(() => ({}));
      throw new Error(err.detail || `HTTP ${resp.status}`);
    }
    const data = await resp.json();
    suggestions = data.suggestions || [];
    renderResults(suggestions, state.selectedWords, data.duplicates_skipped || 0);
    document.getElementById("resultsSection").style.display = "block";
    document.getElementById("importSection").style.display = "block";
    setStatus(
      "analyzeStatus",
      `${suggestions.length} từ gợi ý` +
        (data.duplicates_skipped ? ` (bỏ qua ${data.duplicates_skipped} trùng)` : ""),
      "ok"
    );
  } catch (e) {
    setStatus("analyzeStatus", "Lỗi: " + e.message, "err");
  } finally {
    btn.disabled = false;
  }
}

// === Render Results ===

function renderResults(aiSuggestions, userSelected, dupSkipped) {
  const container = document.getElementById("wordList");
  const total = document.getElementById("totalWords");
  const allWords = [];

  for (const w of userSelected) {
    allWords.push({
      word: w,
      context_sentence: "",
      band_level: "",
      suggested_type: "User selected",
      reason: "",
      checked: true,
      isUserSelected: true,
    });
  }

  const userSet = new Set(userSelected.map((w) => w.toLowerCase()));
  for (const s of aiSuggestions) {
    if (!userSet.has(s.word?.toLowerCase())) {
      allWords.push({ ...s, checked: false, isUserSelected: false });
    }
  }

  container.innerHTML = allWords
    .map(
      (w, i) => `
    <div class="word-card ${w.isUserSelected ? "user-selected" : ""}" id="card-${i}">
      <div class="word-header">
        <input type="checkbox" data-idx="${i}" ${w.checked ? "checked" : ""} class="word-cb" />
        <span class="word-text">${esc(w.word)}</span>
        ${w.band_level ? `<span class="badge badge-band">Band ${esc(w.band_level)}</span>` : ""}
        ${w.suggested_type ? `<span class="badge badge-type">${esc(w.suggested_type)}</span>` : ""}
        <button class="btn-translate" data-idx="${i}" title="Dịch từ này">🇻🇳</button>
      </div>
      ${w.context_sentence ? `<div class="word-context">"${esc(w.context_sentence)}"</div>` : ""}
      ${w.reason ? `<div class="word-reason">${esc(w.reason)}</div>` : ""}
      <div class="word-translation" id="trans-${i}" style="display:none;"></div>
    </div>
  `
    )
    .join("");

  total.textContent = allWords.length;
  document.getElementById("selectAll").checked = true;
  window._importWords = allWords;

  // Bind translate buttons
  container.querySelectorAll(".btn-translate").forEach((btn) => {
    btn.addEventListener("click", () => translateWord(parseInt(btn.dataset.idx)));
  });
}

function toggleAll() {
  const checked = document.getElementById("selectAll").checked;
  document.querySelectorAll(".word-cb").forEach((cb) => (cb.checked = checked));
}
window.toggleAll = toggleAll;

// === Translate ===

async function translateWord(idx) {
  const word = window._importWords?.[idx];
  if (!word) return;
  const el = document.getElementById(`trans-${idx}`);
  el.style.display = "block";
  el.innerHTML = '<span class="muted">Đang dịch...</span>';
  el.className = "word-translation";

  try {
    const resp = await fetch(API + "/translate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ word: word.word, context: word.context_sentence || "" }),
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = await resp.json();
    el.innerHTML = `<strong>${esc(data.meaning_vi || "")}</strong>${
      data.context_vi ? `<br/><span class="muted">${esc(data.context_vi)}</span>` : ""
    }`;
    el.className = "word-translation translation-ok";
  } catch (e) {
    el.innerHTML = `<span class="status-err">Lỗi dịch: ${esc(e.message)}</span>`;
  }
}

async function translateAll() {
  const words = window._importWords || [];
  if (!words.length) return;
  const btn = document.getElementById("btnTranslateAll");
  btn.disabled = true;
  btn.textContent = "Đang dịch...";

  try {
    const resp = await fetch(API + "/batch-translate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        words: words.map((w) => ({ word: w.word, context: w.context_sentence || "" })),
      }),
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = await resp.json();
    const trans = data.translations || [];

    for (let i = 0; i < words.length; i++) {
      const t = trans.find((t) => t.word?.toLowerCase() === words[i].word?.toLowerCase());
      if (t) {
        const el = document.getElementById(`trans-${i}`);
        if (el) {
          el.style.display = "block";
          el.innerHTML = `<strong>${esc(t.meaning_vi || "")}</strong>${
            t.context_vi ? `<br/><span class="muted">${esc(t.context_vi)}</span>` : ""
          }`;
          el.className = "word-translation translation-ok";
        }
      }
    }
  } catch (e) {
    setStatus("importStatus", "Lỗi dịch batch: " + e.message, "err");
  } finally {
    btn.disabled = false;
    btn.textContent = "Dịch tất cả";
  }
}

// === Import ===

async function importSelected() {
  const words = window._importWords || [];
  const checked = [...document.querySelectorAll(".word-cb:checked")].map(
    (cb) => words[parseInt(cb.dataset.idx)]
  );
  if (!checked.length) {
    setStatus("importStatus", "Chọn ít nhất 1 từ!", "err");
    return;
  }
  const source = document.getElementById("source").value.trim();
  const taskType = document.getElementById("taskType").value;
  const btn = document.getElementById("btnImport");
  const statusEl = document.getElementById("importStatus");
  btn.disabled = true;
  statusEl.textContent = "Đang import...";

  try {
    const resp = await fetch(API + "/create-rows", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        words: checked.map((w) => ({
          word: w.word,
          context_sentence: w.context_sentence || "",
          source: source,
          task_type: taskType ? [taskType] : [],
        })),
      }),
    });
    if (!resp.ok) {
      const err = await resp.json().catch(() => ({}));
      throw new Error(err.detail || `HTTP ${resp.status}`);
    }
    const data = await resp.json();
    setStatus(
      "importStatus",
      `Tạo ${data.created} từ` + (data.skipped ? `, bỏ qua ${data.skipped} trùng` : ""),
      "ok"
    );
  } catch (e) {
    setStatus("importStatus", "Lỗi: " + e.message, "err");
  } finally {
    btn.disabled = false;
  }
}

// === Pipeline ===

async function runPipeline(mode) {
  const btn = document.getElementById(`btn${mode.charAt(0).toUpperCase() + mode.slice(1)}`);
  const statusEl = document.getElementById("pipelineStatus");
  const progressEl = document.getElementById("pipelineProgress");

  try {
    const resp = await fetch(API + "/run-pipeline", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode }),
    });
    if (!resp.ok) {
      const err = await resp.json().catch(() => ({}));
      throw new Error(err.detail || `HTTP ${resp.status}`);
    }
    setStatus("pipelineStatus", `${mode} đã bắt đầu...`, "info");
    progressEl.textContent = "";
    startPipelinePolling();
  } catch (e) {
    setStatus("pipelineStatus", `Lỗi: ${e.message}`, "err");
  }
}

function startPipelinePolling() {
  if (pipelinePolling) clearInterval(pipelinePolling);
  pipelinePolling = setInterval(async () => {
    try {
      const resp = await fetch(API + "/pipeline-status");
      const data = await resp.json();
      const progressEl = document.getElementById("pipelineProgress");

      if (data.running) {
        progressEl.textContent = data.progress || "Đang chạy...";
        progressEl.className = "muted";
      } else {
        clearInterval(pipelinePolling);
        pipelinePolling = null;
        if (data.last_result) {
          const r = data.last_result;
          if (r.error) {
            setStatus("pipelineStatus", `Lỗi: ${r.error}`, "err");
          } else {
            setStatus(
              "pipelineStatus",
              `Hoàn thành: ${r.done || 0} thành công, ${r.errors || 0} lỗi`,
              "ok"
            );
          }
        } else {
          setStatus("pipelineStatus", "Hoàn thành", "ok");
        }
        progressEl.textContent = "";
      }
    } catch {
      // ignore polling errors
    }
  }, 3000);
}

// === Translate untranslated in Notion ===

async function translateUntranslated() {
  const statusEl = document.getElementById("pipelineStatus");
  const btn = document.getElementById("btnTranslateUntranslated");
  btn.disabled = true;
  statusEl.textContent = "Đang tìm và dịch các từ chưa có nghĩa...";
  statusEl.className = "muted";
  statusEl.classList.remove("status-ok", "status-err");
  try {
    const resp = await fetch(API + "/translate-untranslated", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        batch_size: parseInt(document.getElementById("translateBatchSize").value) || 20,
      }),
    });
    if (!resp.ok) {
      const err = await resp.json().catch(() => ({}));
      throw new Error(err.detail || `HTTP ${resp.status}`);
    }
    const data = await resp.json();
    statusEl.textContent =
      data.message ||
      `Xong: dịch ${data.translated} từ (${data.total_batches || 0} batch), lỗi ${data.failed || 0}`;
    statusEl.className = "status-ok";
  } catch (e) {
    statusEl.textContent = "Lỗi: " + e.message;
    statusEl.className = "status-err";
  } finally {
    btn.disabled = false;
  }
}

// === Helpers ===

function setStatus(elId, msg, type) {
  const el = document.getElementById(elId);
  el.textContent = msg;
  el.className = type === "ok" ? "status-ok" : type === "err" ? "status-err" : "muted";
}

function esc(s) {
  const d = document.createElement("div");
  d.textContent = s || "";
  return d.innerHTML;
}
