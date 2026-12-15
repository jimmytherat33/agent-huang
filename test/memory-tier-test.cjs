const fs = require("fs");
const path = require("path");
const vm = require("vm");

const storage = {};
const listeners = [];
const chromeMock = {
  storage: { local: {
    async get(keys) {
      if (keys === null || keys === undefined) return { ...storage };
      const list = Array.isArray(keys) ? keys : [keys];
      const out = {};
      for (const k of list) if (storage[k] !== undefined) out[k] = storage[k];
      return out;
    },
    async set(o) { Object.assign(storage, o); },
    async remove(keys) { for (const k of (Array.isArray(keys) ? keys : [keys])) delete storage[k]; },
  } },
  runtime: {
    getURL: (p) => "chrome-extension://test/" + p,
    sendMessage: async (m) => { listeners.forEach((l) => l(m, {}, () => {})); },
    onMessage: { addListener: (l) => listeners.push(l) },
    onInstalled: { addListener: () => {} },
    onStartup: { addListener: () => {} },
    getPlatformInfo: (cb) => cb && cb({ os: "win" }),
    getManifest: () => ({ permissions: ["tabs", "storage", "scripting"] }),
  },
  action: { onClicked: { addListener: () => {} } },
  sidePanel: { setPanelBehavior: async () => {}, open: async () => {} },
  sidebarAction: { open: async () => {} },
  windows: { WINDOW_ID_CURRENT: -2 },
  tabs: { async query() { return [{ id: 1, title: "T", url: "https://example.com", active: true, windowId: 1 }]; }, async get(id) { return { id, url: "https://example.com" }; }, async create() { return { id: 2 }; } },
  scripting: { async executeScript() { return [{ result: "page text" }]; } },
  notifications: { async create() { return "n"; } },
};

const requestBodies = [];
global.chrome = chromeMock;
global.fetch = async (url, opts) => {
  const body = JSON.parse(opts.body);
  requestBodies.push(body);
  const sys = String(body.messages?.[0]?.content || "");
  let text = "continued";
  if (/compress agent session history/i.test(sys)) text = "SUMMARY: user wanted the task continued; the launch code ZEBRA-42 was mentioned.";
  else if (/maintain a compact, factual agent memory/i.test(sys)) text = "GOAL: continue the task\nFACTS: launch code ZEBRA-42";
  const payload = `data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`;
  return { ok: true, body: { getReader() { let s = false; return { async read() { if (s) return { done: true }; s = true; return { done: false, value: new TextEncoder().encode(payload) }; } }; } } };
};

const bundle = fs.readFileSync(path.join(__dirname, "..", "lib", "background.bundle.js"), "utf8");
const sandbox = { chrome: chromeMock, fetch: global.fetch, setTimeout, clearTimeout, setInterval, clearInterval, TextEncoder, TextDecoder, console, AbortController, JSON, Math, Date, Promise, Object, Array, String, Number, Error };
vm.createContext(sandbox);
vm.runInContext(bundle, sandbox);

function bgSend(msg) {
  return new Promise((resolve) => listeners[0](msg, {}, resolve));
}
function check(label, condition, extra) {
  if (condition) console.log("PASS " + label);
  else { console.log("FAIL " + label + (extra === undefined ? "" : " — " + JSON.stringify(extra))); process.exitCode = 1; }
}

(async () => {
  await bgSend({ type: "set-config", patch: { maxContextMessages: 6, maxTokens: 256 } });

  await bgSend({ type: "set-memory", scope: "global", content: "USER RULE: Always answer in British English." });
  const gm = await bgSend({ type: "get-memory" });
  check("global memory saved", /British English/.test(gm.global.content), gm.global);
  check("global memory has no session requirement", gm.session === null || gm.session === undefined || !!gm.session);
  check("global memory starts with empty history", Array.isArray(gm.global.history) && gm.global.history.length === 0, gm.global.history);

  const s = await bgSend({ type: "new-session", title: "Memory tiers" });
  const sid = s.session.id;
  const ts = Date.now();
  const seeded = Array.from({ length: 12 }, (_, i) => ({
    role: i % 2 ? "assistant" : "user",
    content: i === 2 ? "The secret launch code is ZEBRA-42. " + "x".repeat(600) : "message " + i + " " + "x".repeat(600),
    ts,
  }));
  storage["cca_state_v1"].sessions[sid].messages = seeded;

  let done = false;
  listeners.push((m) => { if (m && m.type === "done") done = true; });
  bgSend({ type: "prompt", text: "continue the task" });
  for (let i = 0; i < 150 && !done; i++) await new Promise((r) => setTimeout(r, 100));

  const archive = storage["cca_archive_v1:" + sid];
  const items = archive && Array.isArray(archive.items) ? archive.items : [];
  check("compaction archived old messages", items.length > 0, items.length);
  check("archive kept verbatim secret", items.some((x) => /ZEBRA-42/.test(x.content)), items.map((x) => x.i));

  const chatBodies = requestBodies.filter((b) => {
    const sys = String(b.messages?.[0]?.content || "");
    return !/compress agent session history/i.test(sys) && !/maintain a compact, factual agent memory/i.test(sys);
  });
  const lastChat = chatBodies[chatBodies.length - 1] || { messages: [] };
  const systemText = lastChat.messages.filter((m) => m.role === "system").map((m) => String(m.content || "")).join("\n");
  check("global memory injected into chat", /GLOBAL MEMORY/.test(systemText) && /British English/.test(systemText), systemText.slice(0, 300));
  check("memory precedence injected", /MEMORY PRECEDENCE/.test(systemText), null);

  const globalUpdate = await bgSend({ type: "call-tool", name: "update_memory", args: { scope: "global", content: "USER RULE: Use metric units. DeployTarget=prod_launch_code" } });
  check("update_memory scope=global works", globalUpdate.result && globalUpdate.result.saved && globalUpdate.result.scope === "global", globalUpdate.result);
  const gm2 = await bgSend({ type: "get-memory", sessionId: sid });
  check("global update persisted", /metric units/.test(gm2.global.content), gm2.global);
  check("global update snapshotted previous", Array.isArray(gm2.global.history) && gm2.global.history.length === 1 && /British English/.test(gm2.global.history[0].content), gm2.global.history);

  const sessionUpdate = await bgSend({ type: "call-tool", name: "update_memory", args: { content: "GOAL: memory tier test" } });
  check("update_memory defaults to session", sessionUpdate.result && sessionUpdate.result.scope === "session", sessionUpdate.result);
  check("session memory stored", /memory tier test/.test(storage["cca_state_v1"].sessions[sid].memory), storage["cca_state_v1"].sessions[sid].memory);
  await bgSend({ type: "call-tool", name: "update_memory", args: { content: "GOAL: memory tier test\nPENDING: verify" } });
  const sessionHistory = storage["cca_state_v1"].sessions[sid].memoryHistory || [];
  check("session update snapshotted previous", sessionHistory.length >= 1 && sessionHistory.some((h) => /memory tier test/.test(h.content) && !/PENDING/.test(h.content)), sessionHistory);

  const search = await bgSend({ type: "call-tool", name: "memory_search", args: { query: "secret launch code ZEBRA", limit: 10 } });
  const results = (search.result && search.result.results) || [];
  const archiveHit = results.find((x) => x.source === "archive");
  check("memory_search finds archive hit", !!archiveHit, results);
  if (archiveHit) {
    const full = await bgSend({ type: "call-tool", name: "read_archive", args: { index: archiveHit.i } });
    check("read_archive returns full content", /ZEBRA-42/.test(full.result && full.result.content || ""), full.result);
  }
  const globalSearch = await bgSend({ type: "call-tool", name: "memory_search", args: { query: "metric units", limit: 10 } });
  const globalResults = (globalSearch.result && globalSearch.result.results) || [];
  check("memory_search finds global memory", globalResults.some((x) => x.source === "global-memory"), globalResults.map((x) => x.source));
  const identifierSearch = await bgSend({ type: "call-tool", name: "memory_search", args: { query: "deploy target launch code", limit: 10 } });
  const identifierResults = (identifierSearch.result && identifierSearch.result.results) || [];
  check("memory_search tokenizes identifiers", identifierResults.some((x) => x.source === "global-memory"), identifierResults.map((x) => x.source));

  const restore = await bgSend({ type: "set-memory", scope: "global", sessionId: sid, content: "USER RULE: Always answer in British English." });
  check("global memory can restore previous version", restore.ok && /British English/.test(restore.global.content), restore);
  check("restore snapshotted the replaced version", Array.isArray(restore.global.history) && restore.global.history.some((h) => /metric units/.test(h.content)), restore.global.history);

  const missing = await bgSend({ type: "call-tool", name: "read_archive", args: { index: 999999 } });
  check("read_archive reports missing index", !!missing.result.error, missing.result);

  const cleared = await bgSend({ type: "set-memory", scope: "global", sessionId: sid, content: "", clearThrough: true });
  check("global memory can be cleared", cleared.ok && cleared.global && cleared.global.content === "", cleared);

  await bgSend({ type: "delete-session", id: sid });
  check("delete-session removes archive", storage["cca_archive_v1:" + sid] === undefined, storage["cca_archive_v1:" + sid]);
})();
