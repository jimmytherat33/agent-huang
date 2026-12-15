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
  tabs: { async query() { return []; }, async get() { return null; }, async create() { return { id: 2 }; } },
  scripting: { async executeScript() { return []; } },
  notifications: { async create() { return "n"; } },
};

const summaryPrompts = [];
global.chrome = chromeMock;
global.fetch = async (url, opts) => {
  const body = JSON.parse(opts.body);
  const sys = String(body.messages?.[0]?.content || "");
  const user = String(body.messages?.find((m) => m.role === "user")?.content || "");
  let text = "continued";
  if (/compress agent session history/i.test(sys)) {
    summaryPrompts.push(user);
    if (/PARTIAL NOTES:/i.test(user)) text = "GOAL: merged summary\nFACTS: leaked nvapi-ABCDEFGHIJKLMNOP";
    else text = "PARTIAL: durable notes from this slice";
  } else if (/maintain a compact, factual agent memory/i.test(sys)) {
    text = "GOAL: continue the task";
  }
  const payload = `data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`;
  return { ok: true, body: { getReader() { let s = false; return { async read() { if (s) return { done: true }; s = true; return { done: false, value: new TextEncoder().encode(payload) }; } }; } } };
};

const bundle = fs.readFileSync(path.join(__dirname, "..", "lib", "background.bundle.js"), "utf8");
const sandbox = { chrome: chromeMock, fetch: global.fetch, setTimeout, clearTimeout, setInterval, clearInterval, TextEncoder, TextDecoder, console, AbortController, JSON, Math, Date, Promise, Object, Array, String, Number, Error, URL };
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

  const s = await bgSend({ type: "new-session", title: "Summary chunks" });
  const sid = s.session.id;
  const ts = Date.now();
  const seeded = Array.from({ length: 40 }, (_, i) => ({
    role: i % 2 ? "assistant" : "user",
    content: i === 0
      ? "EARLY-SECRET-MARKER must survive summarization. " + "a".repeat(1300)
      : "message " + i + " " + "b".repeat(1350),
    ts,
  }));
  storage["cca_state_v1"].sessions[sid].messages = seeded;

  let done = false;
  listeners.push((m) => { if (m && m.type === "done") done = true; });
  bgSend({ type: "prompt", text: "continue the long task" });
  for (let i = 0; i < 200 && !done; i++) await new Promise((r) => setTimeout(r, 100));

  check("long compaction uses map/reduce", summaryPrompts.length >= 3, summaryPrompts.length);
  check("oldest compacted message reached a summary call", summaryPrompts.some((p) => /EARLY-SECRET-MARKER/.test(p)), summaryPrompts.map((p) => p.slice(0, 80)));
  check("reduce step receives partial notes", summaryPrompts.some((p) => /PARTIAL NOTES:/.test(p) && /PARTIAL: durable notes/.test(p)), null);

  const state = storage["cca_state_v1"].sessions[sid];
  check("summary stored", /GOAL: merged summary/.test(state.summary), String(state.summary || "").slice(0, 120));
  check("summary length capped", state.summary.length <= 24000, state.summary.length);
  check("secrets redacted from summary", !/nvapi-ABCDEFGHIJKLMNOP/.test(state.summary) && /\[redacted/.test(state.summary), String(state.summary || "").slice(0, 160));

  const archive = storage["cca_archive_v1:" + sid];
  const items = archive && Array.isArray(archive.items) ? archive.items : [];
  check("archive keeps verbatim early message", items.some((x) => /EARLY-SECRET-MARKER/.test(x.content)), items.length);
})();
