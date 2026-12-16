const fs = require("fs");
const path = require("path");
const vm = require("vm");

const storage = {};
const listeners = [];
const tabList = [
  { id: 1, title: "OpenLara", url: "http://xproger.info/projects/OpenLara/", active: true, windowId: 1 },
];
let probeCount = 0;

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
    getManifest: () => ({ permissions: ["tabs", "storage", "scripting"] }),
  },
  action: { onClicked: { addListener: () => {} } },
  sidePanel: { setPanelBehavior: async () => {}, open: async () => {} },
  sidebarAction: { open: async () => {} },
  windows: { WINDOW_ID_CURRENT: -2 },
  tabs: {
    async query() { return tabList; },
    async get(id) { return tabList.find((t) => t.id === id) || null; },
    async create(p) { return { id: 2, url: p && p.url }; },
  },
  scripting: {
    async executeScript(p) {
      if (p.args && (p.args.length === 2 || p.args.length === 3) && typeof p.args[0] === "string") {
        if (mode === "console" && p.args[1] === true) {
          const result = await p.func(...p.args);
          return [{ result }];
        }
        if (mode === "novalue") {
          return [{ result: { __ccaPageState: "static-canvas-dom", result: { ok: true, value: null, undefined: true } } }];
        }
        probeCount++;
        if (mode === "tick") {
          return [{ result: { __ccaPageState: "tick-" + probeCount, result: { ok: true, value: "same-board" } } }];
        }
        return [{ result: { __ccaPageState: "static-canvas-dom", result: { ok: true, value: "probe-" + probeCount } } }];
      }
      return [{ result: { title: "OpenLara", url: tabList[0].url, bodyTextExcerpt: "game" } }];
    },
  },
  notifications: { async create() { return "n"; } },
};

let mode = "probe";
let probeModelCalls = 0;
let memModelCalls = 0;
let consoleModelCalls = 0;
let streakModelCalls = 0;
let novalueModelCalls = 0;
let tickModelCalls = 0;
const requestBodies = [];
global.chrome = chromeMock;
global.fetch = async (url, opts) => {
  const body = JSON.parse(opts.body);
  requestBodies.push(body);
  const sys = String(body.messages?.[0]?.content || "");
  let content = "";
  const toolCalls = [];
  if (/compress agent session history/i.test(sys)) {
    content = "SUMMARY";
  } else if (/maintain a compact, factual agent memory/i.test(sys)) {
    content = "GOAL: probe";
  } else if (mode === "probe") {
    probeModelCalls++;
    if (probeModelCalls <= 5) {
      toolCalls.push({
        id: "p" + probeModelCalls,
        type: "function",
        function: { name: "run_js", arguments: JSON.stringify({ code: "return " + probeModelCalls, tabId: 1 }) },
      });
    } else {
      content = "Finished probing without a false loop stop.";
    }
  } else if (mode === "tick") {
    tickModelCalls++;
    if (tickModelCalls <= 8) {
      toolCalls.push({
        id: "t" + tickModelCalls,
        type: "function",
        function: { name: "run_js", arguments: JSON.stringify({ code: "return 'same-board'; // " + tickModelCalls, tabId: 1 }) },
      });
    } else {
      content = "Finished probing without a hard stop.";
    }
  } else if (mode === "mem") {
    memModelCalls++;
    toolCalls.push({
      id: "m" + memModelCalls,
      type: "function",
      function: { name: "update_memory", arguments: JSON.stringify({ content: "GOAL: unchanged" }) },
    });
  } else if (mode === "novalue") {
    novalueModelCalls++;
    if (novalueModelCalls <= 3) {
      toolCalls.push({
        id: "nv" + novalueModelCalls,
        type: "function",
        function: {
          name: "run_js",
          arguments: JSON.stringify({ code: "(function(){ return undefined; })(); // " + novalueModelCalls, tabId: 1 }),
        },
      });
    } else {
      content = "Stopped no-value probes.";
    }
  } else if (mode === "streak") {
    streakModelCalls++;
    if (streakModelCalls <= 7) {
      toolCalls.push({
        id: "st" + streakModelCalls,
        type: "function",
        function: { name: "run_js", arguments: JSON.stringify({ code: "return " + (100 + streakModelCalls), tabId: 1 }) },
      });
    } else {
      content = "Finished the streak.";
    }
  } else {
    consoleModelCalls++;
    if (consoleModelCalls === 1) {
      toolCalls.push({
        id: "c1",
        type: "function",
        function: {
          name: "run_js",
          arguments: JSON.stringify({
            tabId: 1,
            code: "const x = await Promise.resolve(40); console.log('board', { answer: x + 2 }); return x + 2;",
          }),
        },
      });
    } else {
      content = "Saw the board value.";
    }
  }
  const delta = { choices: [{ delta: { content }, finish_reason: toolCalls.length ? "tool_calls" : "stop" }] };
  if (toolCalls.length) delta.choices[0].delta.tool_calls = toolCalls;
  const payload = `data: ${JSON.stringify(delta)}\n\ndata: [DONE]\n\n`;
  return { ok: true, body: { getReader() { let sent = false; return { async read() { if (sent) return { done: true }; sent = true; return { done: false, value: new TextEncoder().encode(payload) }; } }; } } };
};

const bundle = fs.readFileSync(path.join(__dirname, "..", "lib", "background.bundle.js"), "utf8");
const sandbox = { chrome: chromeMock, fetch: global.fetch, setTimeout, clearTimeout, TextEncoder, TextDecoder, console, AbortController, JSON, Math, Date, Promise, Object, Array, String, Number, Error, URL };
vm.createContext(sandbox);
vm.runInContext(bundle, sandbox);

function check(label, condition, extra) {
  if (condition) console.log("PASS " + label);
  else { console.log("FAIL " + label + (extra === undefined ? "" : " — " + JSON.stringify(extra))); process.exitCode = 1; }
}

function waitDone() {
  return new Promise((resolve) => {
    const listener = (m) => {
      if (m && m.type === "done") {
        listeners.splice(listeners.indexOf(listener), 1);
        resolve(m);
      }
    };
    listeners.push(listener);
  });
}

(async () => {
  const send = (msg) => new Promise((resolve) => listeners[0](msg, {}, resolve));

  const bg = listeners[listeners.length - 1];
  let done = waitDone();
  bg({ type: "prompt", text: "probe the canvas repeatedly" }, {}, () => {});
  const first = await done;

  const state = storage["cca_state_v1"];
  const sid = state.activeId;
  const messages = state.sessions[sid].messages;
  const toolResults = messages.filter((m) => m.role === "tool" && m.name === "run_js").map((m) => String(m.content));
  check("distinct run_js probes all ran", probeCount === 5 && toolResults.join(",") === "probe-1,probe-2,probe-3,probe-4,probe-5", { probeCount, toolResults });
  check("static canvas DOM did not trigger a false loop", !messages.some((m) => /\[loop guard\]/.test(String(m.content || ""))), null);
  check("first turn finished without an error", first.error === null && probeModelCalls === 6, { error: first.error, probeModelCalls });

  mode = "mem";
  done = waitDone();
  bg({ type: "prompt", text: "keep updating memory" }, {}, () => {});
  const second = await done;

  const session = storage["cca_state_v1"].sessions[sid];
  const memCalls = session.messages.filter((m) => m.tool_calls && m.tool_calls.some((t) => t.function && t.function.name === "update_memory")).length;
  check("no-op update_memory loop stopped", second.error === "tool loop", second.error);
  check("no-op memory loop stopped quickly", memCalls <= 4 && memModelCalls <= 5, { memCalls, memModelCalls });
  check("stop message names update_memory", session.messages.some((m) => m.role === "assistant" && /update_memory/.test(String(m.content || ""))), null);

  mode = "console";
  done = waitDone();
  bg({ type: "prompt", text: "read the console output" }, {}, () => {});
  const third = await done;
  const consoleSid = third.sessionId || storage["cca_state_v1"].activeId;
  const consoleSession = storage["cca_state_v1"].sessions[consoleSid];
  const jsResults = consoleSession.messages.filter((m) => m.role === "tool" && m.name === "run_js").map((m) => String(m.content));
  check("run_js top-level await resolved", jsResults.some((s) => s.startsWith("42")), jsResults);
  check("run_js captured console output", jsResults.some((s) => /\[console\]/.test(s) && /"answer":42/.test(s)), jsResults);
  check("console probe finished without an error", third.error === null && consoleModelCalls === 2, { error: third.error, consoleModelCalls });

  mode = "streak";
  done = waitDone();
  bg({ type: "prompt", text: "probe seven times" }, {}, () => {});
  const fourth = await done;
  const streakSid = fourth.sessionId || storage["cca_state_v1"].activeId;
  const streakSession = storage["cca_state_v1"].sessions[streakSid];
  check(
    "long run_js streak triggers a strategy guard",
    fourth.error === null && streakSession.messages.some((m) => /\[strategy guard\]/.test(String(m.content || ""))),
    { error: fourth.error, streakModelCalls }
  );

  mode = "novalue";
  done = waitDone();
  bg({ type: "prompt", text: "probe with no return value" }, {}, () => {});
  const fifth = await done;
  const novalueSid = fifth.sessionId || storage["cca_state_v1"].activeId;
  const novalueSession = storage["cca_state_v1"].sessions[novalueSid];
  const novalueMessages = novalueSession.messages.map((m) => String(m.content || ""));
  check(
    "no-value run_js probes trigger the no-value guard",
    novalueMessages.some((m) => /\[run_js guard\]/.test(m)),
    { error: fifth.error, novalueModelCalls }
  );
  check(
    "no-value run_js probes are blocked",
    novalueMessages.some((m) => /run_js is temporarily blocked/.test(m)),
    null
  );

  mode = "tick";
  done = waitDone();
  bg({ type: "prompt", text: "poll the board while the clock ticks" }, {}, () => {});
  const sixth = await done;
  const tickSid = sixth.sessionId || storage["cca_state_v1"].activeId;
  const tickMessages = storage["cca_state_v1"].sessions[tickSid].messages.map((m) => String(m.content || ""));
  check(
    "repeated probe result is blocked instead of stopping",
    sixth.error === null && tickMessages.some((m) => /run_js keeps returning the same result/.test(m)) && !tickMessages.some((m) => /^Stopped: run_js/.test(m)),
    { error: sixth.error, tickModelCalls }
  );
})();
