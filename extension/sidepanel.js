// sidepanel.js — main logic

const API = "http://127.0.0.1:8000";
let state = { passage: "", selectedWords: [] };
let suggestions = [];

// === Init ===

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === "STATE_UPDATED") {
    state = msg.state;
    renderPassage();
    renderSelectedWords();
  }
});

// Request initial state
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
    el.innerHTML = '<span class="muted">Không tìm thấy passage. Hãy bôi đen đoạn văn trên trang rồi bấm "Tìm lại".</span>';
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
  container.innerHTML = state.selectedWords
    .map((w) => `<span class="chip">${esc(w)}</span>`)
    .join("");
}

// === Buttons ===

document.getElementById("btnDetect").addEventListener("click", () => {
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (tabs[0]?.id) {
      chrome.tabs.sendMessage(tabs[0].id, { type: "GET_PASSAGE" });
    }
  });
});

document.getElementById("btnClear").addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "CLEAR_SELECTION" });
  document.getElementById("resultsSection").style.display = "none";
  document.getElementById("importSection").style.display = "none";
});

document.getElementById("btnAnalyze").addEventListener("click", analyze);

document.getElementById("btnImport").addEventListener("click", importSelected);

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

  // Merge: user-selected words (pre-checked) + AI suggestions (unchecked)
  const allWords = [];

  // User-selected words first (pre-checked)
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

  // AI suggestions (not already in user-selected)
  const userSet = new Set(userSelected.map((w) => w.toLowerCase()));
  for (const s of aiSuggestions) {
    if (!userSet.has(s.word?.toLowerCase())) {
      allWords.push({ ...s, checked: false, isUserSelected: false });
    }
  }

  container.innerHTML = allWords
    .map(
      (w, i) => `
    <div class="word-card ${w.isUserSelected ? "user-selected" : ""}">
      <div class="word-header">
        <input type="checkbox" data-idx="${i}" ${w.checked ? "checked" : ""} class="word-cb" />
        <span class="word-text">${esc(w.word)}</span>
        ${w.band_level ? `<span class="badge badge-band">Band ${esc(w.band_level)}</span>` : ""}
        ${w.suggested_type ? `<span class="badge badge-type">${esc(w.suggested_type)}</span>` : ""}
      </div>
      ${w.context_sentence ? `<div class="word-context">"${esc(w.context_sentence)}"</div>` : ""}
      ${w.reason ? `<div class="word-reason">${esc(w.reason)}</div>` : ""}
    </div>
  `
    )
    .join("");

  total.textContent = allWords.length;
  document.getElementById("selectAll").checked = true;

  // Store for import
  window._importWords = allWords;
}

function toggleAll() {
  const checked = document.getElementById("selectAll").checked;
  document.querySelectorAll(".word-cb").forEach((cb) => (cb.checked = checked));
}
window.toggleAll = toggleAll;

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
