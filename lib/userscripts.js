import { listUserScripts } from "./store.js";

export async function syncUserScripts() {
  if (!chrome.userScripts || !chrome.userScripts.register) {
    return { ok: false, available: false, error: "User Scripts API unavailable. Open chrome://extensions → Agent Huang → Details and enable Allow User Scripts." };
  }
  try {
    try { await chrome.userScripts.unregister(); } catch (e) {}
    const scripts = (await listUserScripts()).filter((s) => s.enabled && String(s.code || "").trim());
    if (scripts.length) {
      await chrome.userScripts.register(scripts.map((s) => ({
        id: s.id,
        matches: (s.matches && s.matches.length) ? s.matches : ["<all_urls>"],
        ...(s.excludeMatches && s.excludeMatches.length ? { excludeMatches: s.excludeMatches } : {}),
        js: [{ code: s.code }],
        allFrames: !!s.allFrames,
        runAt: s.runAt || "document_idle",
        world: s.world === "ISOLATED" ? "USER_SCRIPT" : "MAIN",
      })));
    }
    return { ok: true, available: true, count: scripts.length };
  } catch (e) {
    return { ok: false, available: true, error: e.message || String(e) };
  }
}
