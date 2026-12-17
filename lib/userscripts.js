import { listUserScripts } from "./store.js";

function globToRegExp(glob) {
  let out = "^";
  for (const ch of String(glob)) {
    out += ch === "*" ? ".*" : ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(out + "$");
}

function matchPattern(pattern, urlStr) {
  if (pattern === "<all_urls>") return /^(https?|file|ftp):/i.test(urlStr);
  let u;
  try { u = new URL(urlStr); } catch (e) { return false; }
  const m = /^(\*|https?|file|ftp):\/\/([^/]*)(\/.*)?$/.exec(String(pattern));
  if (!m) return false;
  const [, scheme, host, rawPath] = m;
  const path = rawPath || "/*";
  const proto = u.protocol.replace(/:$/, "");
  if (scheme === "*") {
    if (proto !== "http" && proto !== "https") return false;
  } else if (scheme !== proto) return false;
  if (scheme === "file") {
    if (u.host) return false;
  } else if (host !== "*") {
    const want = host.toLowerCase();
    const hostname = u.hostname.toLowerCase();
    if (want.startsWith("*.")) {
      const base = want.slice(2);
      if (hostname !== base && !hostname.endsWith("." + base)) return false;
    } else if ((want.includes(":") ? u.host.toLowerCase() : hostname) !== want) {
      return false;
    }
  }
  return globToRegExp(path).test(u.pathname + u.search);
}

export function scriptMatchesUrl(script, url) {
  if (!url) return false;
  const matches = Array.isArray(script.matches) && script.matches.length ? script.matches : ["<all_urls>"];
  if (!matches.some((p) => matchPattern(p, url))) return false;
  const excludes = Array.isArray(script.excludeMatches) ? script.excludeMatches : [];
  return !excludes.some((p) => matchPattern(p, url));
}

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
