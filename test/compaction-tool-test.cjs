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
let summaryCalls = 0;
global.chrome = chromeMock;
global.fetch = async (url, opts) => {
  const body = JSON.parse(opts.body);
  requestBodies.push(body);
  const isSummary = /compress agent session history/i.test(String(body.messages?.[0]?.content || ""));
  if (isSummary) summaryCalls++;
  const text = isSummary ? "SUMMARY: user wanted work done; a 4-tool batch and then one more." : "continued";
  const payload = `data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`;
  return { ok: true, body: { getReader() { let s = false; return { async read() { if (s) return { done: true }; s = true; return { done: false, value: new TextEncoder().encode(payload) }; } }; } } };
};

const bundle = fs.readFileSync(path.join(__dirname, "..", "lib", "background.bundle.js"), "utf8");
const sandbox = { chrome: chromeMock, fetch: global.fetch, setTimeout, clearTimeout, setInterval, clearInterval, TextEncoder, TextDecoder, console, AbortController, JSON, Math, Date, Promise, Object, Array, String, Number, Error };
vm.createContext(sandbox);
vm.runInContext(bundle, sandbox);

function bgSend(msg) {
  return new Promise((resolve) => {
    const bg = listeners[0];
    bg(msg, {}, resolve);
  });
}

function check(label, condition, extra) {
  if (condition) {
    console.log("PASS " + label);
  } else {
    console.log("FAIL " + label + (extra === undefined ? "" : " — " + JSON.stringify(extra)));
    process.exitCode = 1;
  }
}

(async () => {
  await bgSend({ type: "set-config", patch: { maxContextMessages: 6 } });
  const s = await bgSend({ type: "new-session", title: "Tool compaction test" });
  const ts = Date.now();
  storage["cca_state_v1"].sessions[s.session.id].messages = [
    { role: "user", content: "start", ts },
    { role: "assistant", content: "ok", ts },
    { role: "user", content: "do work", ts },
    { role: "assistant", content: "batching", ts, tool_calls: ["c1", "c2", "c3", "c4"].map((id) => ({ id, type: "function", function: { name: "read_page", arguments: "{}" } })) },
    { role: "tool", name: "read_page", tool_call_id: "c1", content: "RESULT c1", ts },
    { role: "tool", name: "read_page", tool_call_id: "c2", content: "RESULT c2", ts },
    { role: "tool", name: "read_page", tool_call_id: "c3", content: "RESULT c3", ts },
    { role: "tool", name: "read_page", tool_call_id: "c4", content: "RESULT c4", ts },
    { role: "assistant", content: "batch done", ts },
    { role: "user", content: "again", ts },
    { role: "assistant", content: "one more", ts, tool_calls: [{ id: "d1", type: "function", function: { name: "read_page", arguments: "{}" } }] },
    { role: "tool", name: "read_page", tool_call_id: "d1", content: "RESULT d1", ts },
  ];

  let done = false;
  listeners.push((m) => { if (m && m.type === "done") done = true; });
  bgSend({ type: "prompt", text: "continue" });
  for (let i = 0; i < 150 && !done; i++) await new Promise((r) => setTimeout(r, 100));

  const st = storage["cca_state_v1"].sessions[s.session.id];
  check("compaction ran", summaryCalls >= 1, summaryCalls);
  check("summaryThrough starts on a non-tool message", !!(st.messages[st.summaryThrough] && st.messages[st.summaryThrough].role !== "tool"), st.summaryThrough);

  const chatBodies = requestBodies.filter((b) => {
    const sys = String(b.messages?.[0]?.content || "");
    return !/compress agent session history/i.test(sys) && !/maintain a compact, factual agent memory/i.test(sys);
  });
  const body = chatBodies[chatBodies.length - 1];
  check("chat request was sent", !!body);
  const msgs = body ? body.messages : [];

  const declared = new Set();
  const answered = new Set();
  let badTool = null;
  for (const m of msgs) {
    if (m.role === "assistant" && Array.isArray(m.tool_calls)) for (const tc of m.tool_calls) declared.add(tc.id);
    if (m.role === "tool") {
      if (!declared.has(m.tool_call_id)) badTool = m;
      else answered.add(m.tool_call_id);
    }
  }
  let unanswered = null;
  for (const id of declared) if (!answered.has(id)) unanswered = id;

  check("no orphan tool messages sent to the model", !badTool, badTool);
  check("no assistant tool_calls left without responses", !unanswered, unanswered);
  check("kept the whole 4-tool batch in the tail", msgs.some((m) => m.role === "assistant" && Array.isArray(m.tool_calls) && m.tool_calls.length === 4), msgs.map((m) => m.role));
  check("tool results were preserved", msgs.some((m) => m.role === "tool" && /RESULT c1/.test(m.content || "")), null);
})();
