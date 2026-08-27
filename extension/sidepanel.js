// sidepanel.js — main logic

const API = "http://127.0.0.1:8000";
const TOKEN_KEY = "apiToken";

// === Auth ===
function getToken() {
  return (window.__apiToken || "").trim();
}
function authHeaders(base = {}) {
  const t = getToken();
  if (t) base["Authorization"] = "Bearer " + t;
  return base;
}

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

// === Token init ===
chrome.storage.local.get(TOKEN_KEY, (data) => {
  window.__apiToken = data[TOKEN_KEY] || "";
  document.getElementById("apiToken").value = window.__apiToken;
});

document.getElementById("btnSaveToken").addEventListener("click", () => {
  const v = document.getElementById("apiToken").value.trim();
  window.__apiToken = v;
  chrome.storage.local.set({ [TOKEN_KEY]: v }, () => {
    const st = document.getElementById("tokenStatus");
    st.textContent = "Đã lưu" + (v ? "" : " (tắt auth)");
    st.className = "muted ok";
    setTimeout(() => (st.textContent = ""), 1500);
  });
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
  container.innerHTML = state.selectedWords
    .map(
      (w) =>
        `<span class="chip chip-removable"><span class="chip-text">${esc(w)}</span><button class="chip-x" data-word="${esc(w)}" title="Hủy chọn">&times;</button></span>`
    )
    .join("");

  container.querySelectorAll(".chip-x").forEach((btn) => {
    btn.addEventListener("click", () => {
      const word = btn.dataset.word;
      removeSelection(word);
    });
  });
}

function removeSelection(word) {
  state.selectedWords = (state.selectedWords || []).filter((w) => w !== word);
  // Tell content script to remove highlight + update its own list
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (tabs[0]?.id) {
      chrome.tabs.sendMessage(tabs[0].id, { type: "REMOVE_WORD", word });
    }
  });
  renderSelectedWords();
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
document.getElementById("btnTranslateUntranslated").addEventListener("click", () =>
  runPipeline("translate", {
    batch_size: parseInt(document.getElementById("translateBatchSize").value) || 20,
  })
);
document.getElementById("btnScanPair").addEventListener("click", () => runPipeline("confusable"));
document.getElementById("btnMergePair").addEventListener("click", () => runPipeline("merge"));
document.getElementById("btnUndoMerge").addEventListener("click", () => undoMerge());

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
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        passage,
        max_words: parseInt(document.getElementById("maxWords").value) || 15,
        band_min: parseFloat(document.getElementById("bandMin").value) || 6,
        band_max: parseFloat(document.getElementById("bandMax").value) || 9,
      }),
    });
    if (!resp.ok) {
      if (resp.status === 401) {
        throw new Error("Không có quyền — hãy nhập API Token (trong .env) vào ô phía trên rồi bấm Lưu.");
      }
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
      headers: authHeaders({ "Content-Type": "application/json" }),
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
      headers: authHeaders({ "Content-Type": "application/json" }),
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
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        words: checked.map((w) => ({
          word: w.word,
          context_sentence: w.context_sentence || "",
          source: source,
          task_type: taskType ? [taskType] : [],
        })),
        auto_translate: true,
        batch_size: parseInt(document.getElementById("translateBatchSize").value) || 20,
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
    if (data.auto_translate_started) {
      setStatus("pipelineStatus", "Đã import, đang tự dịch 3 lớp ở nền...", "info");
      startPipelinePolling(null);
    }
  } catch (e) {
    setStatus("importStatus", "Lỗi: " + e.message, "err");
  } finally {
    btn.disabled = false;
  }
}

// === Pipeline ===

async function undoMerge() {
  const btn = document.getElementById("btnUndoMerge");
  const statusEl = document.getElementById("pipelineStatus");
  if (btn) btn.disabled = true;
  try {
    const resp = await fetch(API + "/undo-merge", {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
    });
    if (!resp.ok) {
      const err = await resp.json().catch(() => ({}));
      throw new Error(err.detail || `HTTP ${resp.status}`);
    }
    setStatus("pipelineStatus", "Đang hoàn tác merge...", "info");
    startPipelinePolling(btn);
  } catch (e) {
    setStatus("pipelineStatus", `Lỗi: ${e.message}`, "err");
    if (btn) btn.disabled = false;
  }
}

async function runPipeline(mode, params = {}) {
  const btn = document.getElementById(`btn${mode.charAt(0).toUpperCase() + mode.slice(1)}`);
  const statusEl = document.getElementById("pipelineStatus");
  const progressEl = document.getElementById("pipelineProgress");

  if (btn) btn.disabled = true;
  try {
    const resp = await fetch(API + "/run-pipeline", {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ mode, ...params }),
    });
    if (!resp.ok) {
      const err = await resp.json().catch(() => ({}));
      throw new Error(err.detail || `HTTP ${resp.status}`);
    }
    setStatus("pipelineStatus", `${mode} đã bắt đầu...`, "info");
    progressEl.textContent = "";
    startPipelinePolling(btn);
  } catch (e) {
    setStatus("pipelineStatus", `Lỗi: ${e.message}`, "err");
    if (btn) btn.disabled = false;
  }
}

function startPipelinePolling(btn) {
  if (pipelinePolling) clearInterval(pipelinePolling);
  pipelinePolling = setInterval(async () => {
    try {
      const resp = await fetch(API + "/pipeline-status");
      const data = await resp.json();
      const progressEl = document.getElementById("pipelineProgress");
      const bar = document.getElementById("pipelineBar");
      const barFill = document.getElementById("pipelineBarFill");

      if (data.running) {
        progressEl.textContent = data.progress || "Đang chạy...";
        progressEl.className = "muted";
        if (data.total_batches && data.total_batches > 0) {
          bar.style.display = "block";
          const pct = Math.round(
            ((data.current_batch - 1 + (data.total ? data.done / data.total : 0)) /
              data.total_batches) *
              100
          );
          barFill.style.width = Math.min(100, pct) + "%";
          const batchLabel =
            data.batch_words && data.batch_words.length
              ? ` • Đang xử lý: ${data.batch_words.join(", ")}`
              : "";
          progressEl.textContent =
            `Batch ${data.current_batch || 1}/${data.total_batches}` +
            (data.done + data.errors
              ? ` • ${data.done} xong / ${data.errors} lỗi`
              : "") +
            batchLabel;
        }
      } else {
        clearInterval(pipelinePolling);
        pipelinePolling = null;
        if (btn) btn.disabled = false;
        bar.style.display = "none";
        barFill.style.width = "0";
        if (data.last_result) {
          const r = data.last_result;
          if (r.error) {
            setStatus("pipelineStatus", `Lỗi: ${r.error}`, "err");
          } else if (r.done !== undefined) {
            setStatus(
              "pipelineStatus",
              `Hoàn thành: ${r.done} thành công, ${r.errors || 0} lỗi`,
              "ok"
            );
          } else {
            setStatus("pipelineStatus", "Hoàn thành", "ok");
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
