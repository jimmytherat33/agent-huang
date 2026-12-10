const fs = require("fs");
const path = require("path");
const vm = require("vm");

const storage = {};
const listeners = [];
const chromeMock = {
  storage: { local: {
    async get(keys) { const k = Array.isArray(keys) ? keys : [keys]; const o = {}; for (const x of k) if (storage[x] !== undefined) o[x] = storage[x]; return o; },
    async set(o) { Object.assign(storage, o); },
  } },
  runtime: {
    getURL: (p) => "chrome-extension://test/" + p,
    sendMessage: async (m) => { listeners.forEach((l) => l(m, {}, () => {})); },
    onMessage: { addListener: (l) => listeners.push(l) },
    onInstalled: { addListener: () => {} },
  },
  action: { onClicked: { addListener: () => {} } },
  sidePanel: { setPanelBehavior: async () => {}, open: async () => {} },
  sidebarAction: { open: async () => {} },
  windows: { WINDOW_ID_CURRENT: -2 },
  tabs: { async query() { return [{ id: 1, title: "T", url: "https://example.com", active: true, windowId: 1 }]; }, async get(id) { return { id, url: "https://example.com" }; }, async create() { return { id: 2 }; } },
  scripting: { async executeScript() { return [{ result: "page text" }]; } },
  notifications: { async create() { return "n"; } },
};

let nimCalls = 0;
global.chrome = chromeMock;
global.fetch = async () => {
  nimCalls++;
  if (nimCalls === 1) return makeSSE("Summarized prior work: user wanted jobs read and first opened.");
  return makeSSE("Final answer after compaction.");
};
function makeSSE(text) {
  const payload = `data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`;
  return { ok: true, body: { getReader() { let s = false; return { async read() { if (s) return { done: true }; s = true; return { done: false, value: new TextEncoder().encode(payload) }; } }; } } };
}

const bundle = fs.readFileSync(path.join(__dirname, "..", "lib", "background.bundle.js"), "utf8");
const sandbox = { chrome: chromeMock, fetch: global.fetch, setTimeout, clearTimeout, TextEncoder, TextDecoder, console, AbortController, JSON, Math, Date, Promise, Object, Array, String, Number, Error };
vm.createContext(sandbox);
vm.runInContext(bundle, sandbox);

function bgSend(msg) {
  return new Promise((resolve) => {
    const bg = listeners[0];
    bg(msg, {}, resolve);
  });
}

(async () => {
  const bg = listeners[listeners.length - 1];
  // Pre-populate a session with many messages so compaction triggers
  await bgSend({ type: "set-config", patch: { maxContextMessages: 6, maxTokens: 256 } });
  const s = await bgSend({ type: "new-session", title: "Compaction test" });
  console.log("New session response:", JSON.stringify(s).slice(0, 200));
  // Use internal store via a prompt that triggers compaction
  const stateKey = "cca_state_v1";
  storage[stateKey].sessions[s.session.id].messages = Array.from({ length: 12 }, (_, i) => ({
    role: i % 2 ? "assistant" : "user", content: "message " + i + " ".repeat(600), ts: Date.now(),
  }));

  let done = false;
  const dl = (m) => { if (m.type === "done") done = true; };
  listeners.push(dl);
  bg({ type: "prompt", text: "continue" }, {}, () => {});
  for (let i = 0; i < 150 && !done; i++) await new Promise((r) => setTimeout(r, 100));

  const st = storage[stateKey].sessions[s.session.id];
  console.log("Summary:", st.summary.slice(0, 100));
  console.log("summaryThrough:", st.summaryThrough);
  console.log("Total messages:", st.messages.length);
  console.log("Status:", st.status);

  // Session revive: list + set-active
  const list = await bgSend({ type: "list-sessions" });
  console.log("Sessions listed:", list.sessions.length, list.sessions[0].title);
  const active = await bgSend({ type: "set-active", id: s.session.id });
  console.log("Revived active:", active.session.id === s.session.id, "messages:", active.session.messages.length);
  console.log("NIM calls:", nimCalls);

  const mem = await bgSend({ type: "call-tool", name: "update_memory", args: { content: "GOAL: compaction test\nCURRENT: 12 messages" } });
  console.log("Memory update:", JSON.stringify(mem.result));
  console.log("Memory stored:", JSON.stringify(storage[stateKey].sessions[s.session.id].memory));
  const found = await bgSend({ type: "call-tool", name: "memory_search", args: { query: "message 5", limit: 3 } });
  console.log("Memory search:", JSON.stringify(found.result).slice(0, 500));
})();
