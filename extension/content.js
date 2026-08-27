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

  document.addEventListener("dblclick", (e) => {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return;

    const range = selection.getRangeAt(0);
    const text = selection.toString().trim();

    // Only select single words (no multi-word selection)
    if (!text || text.includes(" ") || text.length < 2 || text.length > 40) return;

    // Check if already selected
    if (selectedWords.includes(text)) return;

    // Highlight the word
    try {
      const span = document.createElement("span");
      span.className = "vocab-highlight";
      span.dataset.word = text;
      range.surroundContents(span);
      highlightedElements.push(span);
    } catch (err) {
      // Range may span multiple elements — skip highlight, still add to list
    }

    selectedWords.push(text);

    chrome.runtime.sendMessage({
      type: "WORDS_SELECTED",
      words: [...selectedWords],
    });
  });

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
