// content.js — detect passage, highlight selected words, send to side panel

(() => {
  "use strict";

  let selectedWords = [];
  let highlightedElements = [];

  // === Passage Detection ===

  function detectPassage() {
    try {
      // 1) Try Readability (Mozilla) for best article extraction
      if (typeof Readability === "function" && document.body) {
        const clone = document.cloneNode(true);
        const reader = new Readability(clone);
        const article = reader.parse();
        if (article && article.textContent && article.textContent.trim().length > 100) {
          return article.textContent.trim();
        }
      }
    } catch (err) {
      // fall back to heuristic below
    }

    // 2) Heuristic: find the richest container block of real reading text.
    //    Avoid question/UI sections, and merge consecutive <p> children instead
    //    of grabbing a single longest paragraph.
    const QUESTION_RE = /question|read the text below|answer|test taker|ielts|instructions/i;

    function cleanText(t) {
      return (t || "").replace(/\s+/g, " ").trim();
    }

    // Collect containers that hold at least 2 paragraph children.
    const containers = [...document.querySelectorAll("div, section, article, main")];
    let bestText = "";
    let bestScore = -1;

    for (const el of containers) {
      const directP = [...el.querySelectorAll(":scope > p")];
      let fullText = cleanText(el.innerText);
      let bodyText = cleanText(directP.map((p) => p.innerText).join(" ")); // text from direct <p>

      // Discard hollow wrappers (no text of their own past direct <p>).
      if (directP.length === 0 || bodyText.length < 100) continue;

      let score = bodyText.length;
      if (directP.length >= 2) score += bodyText.length * 2;   // multi-paragraph block => strong
      if (directP.length >= 5) score += bodyText.length;        // many paragraphs => even stronger

      // Penalize UI/question sections.
      if (QUESTION_RE.test(bodyText)) score -= bodyText.length * 1.5;

      if (score > bestScore) {
        bestScore = score;
        bestText = bodyText;
      }
    }

    return bestText;
  }

  // === Word Selection (double-click) ===

  function updateSelection() {
    try {
      chrome.runtime.sendMessage({
        type: "WORDS_SELECTED",
        words: [...selectedWords],
      });
    } catch (err) {
      // Extension context may be invalidated (after reload); ignore silently.
    }
  }

  document.addEventListener("dblclick", (e) => {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return;

    // Ignore double-click on our own cancel buttons
    if (e.target && e.target.closest(".vocab-cancel")) return;

    const range = selection.getRangeAt(0);
    const text = selection.toString().trim();

    // Only select single words (no multi-word selection)
    if (!text || text.includes(" ") || text.length < 2 || text.length > 40) return;

    // Check if already selected
    if (selectedWords.includes(text)) return;

    // Highlight the word
    let span = null;
    try {
      span = document.createElement("span");
      span.className = "vocab-highlight";
      span.dataset.word = text;
      range.surroundContents(span);
      highlightedElements.push(span);
      attachCancelButton(span);
    } catch (err) {
      // Range may span multiple elements — skip highlight, still add to list
    }

    selectedWords.push(text);
    updateSelection();
  });

  // === Cancel button on hover ===

  function attachCancelButton(span) {
    let cancel = null;

    const hide = () => {
      if (cancel) {
        cancel.remove();
        cancel = null;
      }
    };

    const show = () => {
      if (cancel) return;
      cancel = document.createElement("button");
      cancel.className = "vocab-cancel";
      cancel.textContent = "✕";
      cancel.title = "Hủy chọn từ này";
      cancel.style.position = "absolute";
      cancel.addEventListener("click", (e) => {
        e.stopPropagation();
        removeWord(span.dataset.word || span.textContent.trim(), span);
      });
      cancel.addEventListener("mouseleave", () => hide());
      document.body.appendChild(cancel);
      positionCancel(span, cancel);
    };

    const reposition = () => positionCancel(span, cancel);

    span.addEventListener("mouseenter", show);
    span.addEventListener("mouseleave", hide);
    window.addEventListener("scroll", reposition, true);
    window.addEventListener("resize", reposition);
  }

  function positionCancel(span, cancel) {
    if (!cancel) return;
    const rect = span.getBoundingClientRect();
    cancel.style.left = rect.right + "px";
    cancel.style.top = rect.top + "px";
  }

  function removeWord(word, spanElement) {
    // Unhighlight the span back to plain text
    if (spanElement && spanElement.parentNode) {
      spanElement.parentNode.replaceChild(
        document.createTextNode(spanElement.textContent),
        spanElement
      );
    }
    highlightedElements = highlightedElements.filter((el) => el !== spanElement);
    selectedWords = selectedWords.filter((w) => w !== word);
    updateSelection();
  }

  // === Clear highlights message ===

  chrome.runtime.onMessage.addListener((msg) => {
    try {
      if (msg.type === "CLEAR_HIGHLIGHTS") {
        highlightedElements.forEach((el) => {
          if (el.parentNode) {
            el.parentNode.replaceChild(document.createTextNode(el.textContent), el);
          }
        });
        highlightedElements = [];
        selectedWords = [];
      }

      if (msg.type === "REMOVE_WORD") {
        const word = msg.word;
        const el = highlightedElements.find((e) => e.dataset.word === word);
        removeWord(word, el);
      }

      if (msg.type === "GET_PASSAGE") {
        const passage = detectPassage();
        chrome.runtime.sendMessage({
          type: "PASSAGE_DETECTED",
          passage,
        });
      }
    } catch (err) {
      // never let a message-handler error break subsequent handlers
    }
  });

  // Auto-detect passage on load (and re-detect as SPA content renders)
  let detectedOnce = false;
  function tryAutoDetect(force) {
    try {
      const passage = detectPassage();
      if (passage.length > 50 && (!detectedOnce || force)) {
        detectedOnce = true;
        try {
          chrome.runtime.sendMessage({ type: "PASSAGE_DETECTED", passage });
        } catch (_) {}
      }
      return passage.length > 50;
    } catch (_) {
      return false;
    }
  }

  const initial = tryAutoDetect(false);

  // SPA: passage may appear after initial load — watch DOM changes.
  if (!initial && typeof MutationObserver === "function" && document.body) {
    try {
      const observer = new MutationObserver(() => tryAutoDetect(false));
      observer.observe(document.body, { childList: true, subtree: true });
      // Stop after content is found (or after a timeout to avoid leaking).
      setTimeout(() => observer.disconnect(), 30000);
    } catch (_) {}
  }
})();
