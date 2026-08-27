// service-worker.js — background state + side panel management

let state = {
  passage: "",
  selectedWords: [],
  tabId: null,
};

// Open side panel when extension icon clicked
chrome.action.onClicked.addListener(async (tab) => {
  await chrome.sidePanel.open({ tabId: tab.id });
});

// Handle messages from content script + side panel
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === "PASSAGE_DETECTED") {
    state.passage = msg.passage;
    state.tabId = sender.tab?.id;
    broadcastState();
  }

  if (msg.type === "WORDS_SELECTED") {
    state.selectedWords = msg.words;
    broadcastState();
  }

  if (msg.type === "GET_STATE") {
    sendResponse(state);
    return true;
  }

  if (msg.type === "CLEAR_SELECTION") {
    state.selectedWords = [];
    // Tell content script to clear highlights
    if (state.tabId) {
      chrome.tabs.sendMessage(state.tabId, { type: "CLEAR_HIGHLIGHTS" });
    }
    broadcastState();
  }
});

function broadcastState() {
  chrome.runtime.sendMessage({ type: "STATE_UPDATED", state }).catch(() => {});
}
