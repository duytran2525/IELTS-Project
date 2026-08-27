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

    // 2) Heuristic: largest paragraph block
    const paragraphs = [...document.querySelectorAll("p, div.text, article p, .content p, .passage")];
    if (paragraphs.length === 0) return "";

    // Score by text length, prefer containers with multiple paragraphs
    let bestText = "";
    let bestScore = 0;

    for (const el of paragraphs) {
      const text = el.innerText || "";
      const score = text.length * (text.split(/\s+/).length > 20 ? 1.5 : 1);
      if (score > bestScore) {
        bestScore = score;
        bestText = text;
      }
    }

    // If passage is too short, try combining siblings
    if (bestText.length < 200 && paragraphs.length > 1) {
      const parent = paragraphs[0].parentElement;
      if (parent) {
        bestText = parent.innerText || bestText;
      }
    }

    return bestText.trim();
  }

  // === Word Selection (double-click) ===

  function updateSelection() {
    chrome.runtime.sendMessage({
      type: "WORDS_SELECTED",
      words: [...selectedWords],
    });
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
  });

  // Auto-detect passage on load
  const passage = detectPassage();
  if (passage.length > 50) {
    chrome.runtime.sendMessage({
      type: "PASSAGE_DETECTED",
      passage,
    });
  }
})();
