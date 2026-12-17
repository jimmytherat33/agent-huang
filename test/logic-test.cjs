const fs = require("fs");
const path = require("path");
const vm = require("vm");

const storage = {};
const listeners = [];
const tabList = [
  { id: 1, title: "Test Page", url: "https://example.com/jobs", active: true, windowId: 1 },
];
const scriptCalls = [];

const chromeMock = {
  storage: {
    local: {
      async get(keys) {
        const k = Array.isArray(keys) ? keys : [keys];
        const out = {};
        for (const key of k) if (storage[key] !== undefined) out[key] = storage[key];
        return out;
      },
      async set(obj) { Object.assign(storage, obj); },
    },
  },
  runtime: {
    getURL: (p) => "chrome-extension://test/" + p,
    sendMessage: async (m) => { listeners.forEach((l) => l(m, {}, () => {})); },
    onMessage: { addListener: (l) => listeners.push(l) },
    onInstalled: { addListener: () => {} },
    onStartup: { addListener: () => {} },
    getManifest: () => ({ permissions: ["tabs", "storage", "scripting"] }),
  },
  action: { onClicked: { addListener: () => {} } },
  sidePanel: {
    setPanelBehavior: async () => {},
    open: async () => {},
  },
  sidebarAction: { open: async () => {} },
  windows: { WINDOW_ID_CURRENT: -2 },
  tabs: {
    async query() { return tabList; },
    async get(id) { return tabList.find((t) => t.id === id) || null; },
    async create(p) { const t = { id: 99, title: p.url, url: p.url, active: !!p.active, windowId: 1 }; tabList.push(t); return t; },
    async remove(id) { const i = tabList.findIndex((t) => t.id === id); if (i >= 0) tabList.splice(i, 1); },
    async update(id, p) { const t = tabList.find((x) => x.id === id); if (t) Object.assign(t, p); return t; },
    async sendMessage(id, msg) {
      if (msg && msg.type === "cca-eval") {
        const code = String(msg.code || "");
        if (code.includes("innerText")) return { value: "Job A\nJob B\nJob C" };
        return { value: { ok: true } };
      }
      return { value: null };
    },
  },
  scripting: {
    async executeScript(p) {
      scriptCalls.push({ tabId: p.target.tabId, func: p.func.toString().slice(0, 80), args: p.args });
      if (p.func.toString().includes("innerText")) return [{ result: "Job A\nJob B\nJob C" }];
      return [{ result: { ok: true } }];
    },
  },
  notifications: { async create() { return "n1"; } },
};

let nimCalls = 0;
const requestBodies = [];
global.chrome = chromeMock;
global.fetch = async (url, opts) => {
  nimCalls++;
  const body = JSON.parse(opts.body);
  requestBodies.push(body);
  let content = "";
  const toolCalls = [];
  if (nimCalls === 1) {
    content = "I'll read the page first.";
    toolCalls.push({ id: "call1", type: "function", function: { name: "read_page", arguments: "{}" } });
  } else if (nimCalls === 2) {
    content = "I found 3 jobs. Opening the first one.";
    toolCalls.push({ id: "call2", type: "function", function: { name: "open_tab", arguments: JSON.stringify({ url: "https://example.com/job1", active: false }) } });
  } else {
    content = "Done. I opened the first job for your review.";
  }
  const delta = { choices: [{ delta: { content }, finish_reason: toolCalls.length ? "tool_calls" : "stop" }] };
  if (toolCalls.length) delta.choices[0].delta.tool_calls = toolCalls.map((t, i) => ({ index: i, id: t.id, function: { name: t.function.name, arguments: t.function.arguments } }));
  const text = `data: ${JSON.stringify(delta)}\n\ndata: [DONE]\n\n`;
  return { ok: true, body: { getReader() { let sent = false; return { async read() { if (sent) return { done: true }; sent = true; return { done: false, value: new TextEncoder().encode(text) }; } }; } } };
};

const bundle = fs.readFileSync(path.join(__dirname, "..", "lib", "background.bundle.js"), "utf8");
const sandbox = { chrome: chromeMock, fetch: global.fetch, setTimeout, clearTimeout, TextEncoder, TextDecoder, console, AbortController, URL, JSON, Math, Date, Promise, Object, Array, String, Number, Error };
vm.createContext(sandbox);
vm.runInContext(bundle, sandbox);

function send(type, extra = {}) {
  return new Promise((resolve) => {
    let handled = false;
    const listener = (msg) => {
      if (msg.type === "done" && !handled) { handled = true; resolve(msg); }
    };
    listeners.push(listener);
    const call = listeners.find((l) => l.__orig) || null;
    chrome.runtime.onMessage.addListener; // noop
    // invoke the background listener directly with a response callback
    const err = sendToBackground({ type, ...extra }, resolve);
    setTimeout(() => { if (!handled) resolve({ timeout: true }); }, 15000);
  });
}

function sendToBackground(msg, resolve) {
  // The background registers its listener inside the bundle; find it via a probe.
  // Re-run registration capture: we stored listeners array shared with mock; the last listener is the background one.
  const bg = listeners.find((l) => l[Symbol.for("isBackground")]) || listeners[listeners.length - 1];
  let returned = false;
  const proxy = (m, s, sendResponse) => {
    const maybeAsync = bg(m, s, (r) => { returned = true; resolve(r); });
    if (maybeAsync === true) { /* async response later */ }
  };
  // call directly
  const p = bg(msg, {}, (r) => { returned = true; resolve(r); });
  return p;
}

(async () => {
  console.log("API calls before:", nimCalls);

  // Start agent
  const bg = listeners[listeners.length - 1];
  let doneMsg = null;
  let doneCount = 0;
  const doneListener = (m) => { if (m.type === "done") { doneCount++; doneMsg = m; } };
  listeners.push(doneListener);
  bg({ type: "prompt", text: "Read the jobs page and open the first job" }, {}, (r) => {
    console.log("Prompt ack:", r);
  });

  for (let i = 0; i < 100 && !doneMsg; i++) await new Promise((r) => setTimeout(r, 100));
  console.log("Done:", doneMsg, "doneCount:", doneCount);
  console.log("API calls:", nimCalls);
  console.log("Script calls:", scriptCalls.length);
  const state = storage["cca_state_v1"];
  console.log("Session status:", state.sessions[state.activeId].status);
  console.log("Messages:", state.sessions[state.activeId].messages.map((m, i) => i + " " + m.role + (m.tool_calls ? "[tools]" : "") + ":" + String(m.content || "").slice(0, 30)));
  console.log("Tabs:", tabList.map((t) => t.url));

  let ok = true;
  for (const b of requestBodies) {
    for (const m of b.messages || []) {
      if (m.role === "tool" && !m.tool_call_id) {
        console.error("FAIL: tool message missing tool_call_id", JSON.stringify(m));
        ok = false;
      }
      if (m.role === "assistant" && m.tool_calls) {
        for (const tc of m.tool_calls) {
          if (!tc.id) { console.error("FAIL: assistant tool_call missing id"); ok = false; }
        }
      }
    }
  }
  console.log(ok ? "ASSERT tool_call_id: PASS" : "ASSERT tool_call_id: FAIL");
  if (!ok) process.exitCode = 1;

  const autoTitle = state.sessions[state.activeId].title;
  if (autoTitle.startsWith("Read the jobs page")) {
    console.log("PASS session auto-title");
  } else {
    console.error("FAIL session auto-title", autoTitle);
    process.exitCode = 1;
  }

  const renameAck = await new Promise((resolve) => bg({ type: "rename-session", id: state.activeId, title: "Renamed by test" }, {}, resolve));
  if (renameAck && renameAck.ok && renameAck.session && renameAck.session.title === "Renamed by test") {
    console.log("PASS rename-session");
  } else {
    console.error("FAIL rename-session", renameAck);
    process.exitCode = 1;
  }

  const saveScript = (name, matches, enabled = true) => new Promise((resolve) => bg({ type: "save-script", script: { name, code: "console.log('test')", matches, enabled } }, {}, resolve));
  await saveScript("Page match", ["https://example.com/*"]);
  await saveScript("Wildcard match", ["*://*.example.com/*"]);
  await saveScript("Other site", ["https://other.com/*"]);
  await saveScript("Disabled match", ["https://example.com/*"], false);
  const pageScriptsAck = await new Promise((resolve) => bg({ type: "page-scripts" }, {}, resolve));
  const pageNames = pageScriptsAck && pageScriptsAck.ok ? pageScriptsAck.scripts.map((s) => s.name).sort().join(",") : "";
  if (pageNames === "Page match,Wildcard match") {
    console.log("PASS page-scripts match");
  } else {
    console.error("FAIL page-scripts match", pageScriptsAck);
    process.exitCode = 1;
  }
})();
