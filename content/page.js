chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === "page-ping") {
    sendResponse({ ok: true, title: document.title, url: location.href });
    return true;
  }
  return false;
});
