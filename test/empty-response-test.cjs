const fs = require("fs");
const path = require("path");
const vm = require("vm");

const storage = {};
const listeners = [];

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
  sidePanel: { setPanelBehavior: async () => {}, open: async () => {} },
  windows: { WINDOW_ID_CURRENT: -2 },
  tabs: {
    async query() { return []; },
    async get() { return null; },
    async create(p) { return { id: 1, ...p }; },
    async remove() {},
    async update() {},
    async sendMessage() { return { value: null }; },
  },
  scripting: { async executeScript() { return [{ result: { ok: true } }]; } },
  notifications: { async create() { return "n1"; } },
};

let mode = "empty-then-ok";
let callIndex = 0;
const requestBodies = [];

global.chrome = chromeMock;
global.fetch = async (url, opts) => {
  const body = JSON.parse(opts.body);
  requestBodies.push(body);
  callIndex++;
  let content = "";
  let finish = "stop";
  if (mode === "empty-then-ok") {
    content = callIndex <= 2 ? "" : "Recovered after retry.";
    if (callIndex <= 2) finish = "length";
  } else if (mode === "always-empty") {
    content = "";
    finish = "length";
  }
  const delta = { choices: [{ delta: { content }, finish_reason: finish }] };
  const text = `data: ${JSON.stringify(delta)}\n\ndata: [DONE]\n\n`;
  return {
    ok: true,
    status: 200,
    body: {
      getReader() {
        let sent = false;
        return {
          async read() {
            if (sent) return { done: true };
            sent = true;
            return { done: false, value: new TextEncoder().encode(text) };
          },
        };
      },
    },
  };
};

const bundle = fs.readFileSync(path.join(__dirname, "..", "lib", "background.bundle.js"), "utf8");
const sandbox = {
  chrome: chromeMock,
  fetch: global.fetch,
  setTimeout,
  clearTimeout,
  TextEncoder,
  TextDecoder,
  console,
  AbortController,
};
vm.createContext(sandbox);
vm.runInContext(bundle, sandbox);

const bg = listeners[0];

function bgCall(msg) {
  return new Promise((resolve) => {
    bg(msg, {}, (res) => resolve(res));
  });
}

function runPrompt(text) {
  return new Promise((resolve) => {
    const listener = (m) => {
      if (m && m.type === "done") {
        const i = listeners.indexOf(listener);
        if (i >= 0) listeners.splice(i, 1);
        resolve(m);
      }
    };
    listeners.push(listener);
    bg({ type: "prompt", text }, {}, () => {});
  });
}

function activeSession() {
  const state = storage["cca_state_v1"];
  return state.sessions[state.activeId];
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
  await bgCall({ type: "new-session", title: "Empty response test" });

  const doneA = await runPrompt("first prompt");
  const sessionA = activeSession();
  const maxTokensSeen = requestBodies.map((b) => b.max_tokens);
  const lastA = sessionA.messages[sessionA.messages.length - 1];

  check("A: retried twice after empty responses", requestBodies.length === 3, requestBodies.length);
  check("A: max output budget grew on retries", JSON.stringify(maxTokensSeen) === JSON.stringify([8192, 16384, 32768]), maxTokensSeen);
  check("A: finished without error", !doneA.error, doneA);
  check("A: assistant replied with recovered text", lastA.content === "Recovered after retry.", lastA.content);
  check("A: no '(no response)' placeholder", lastA.content !== "(no response)", lastA.content);

  mode = "always-empty";
  callIndex = 0;
  requestBodies.length = 0;
  await bgCall({ type: "new-session", title: "Always empty test" });

  const doneB = await runPrompt("second prompt");
  const sessionB = activeSession();
  const lastB = sessionB.messages[sessionB.messages.length - 1];

  check("B: stopped after 1 attempt + 2 retries", requestBodies.length === 3, requestBodies.length);
  check("B: surfaced an error instead of silently idling", doneB.error === "Empty model response", doneB);
  check("B: session marked as error", sessionB.status === "error", sessionB.status);
  check("B: message explains the empty response", /output-token limit|empty response/i.test(lastB.content || ""), lastB.content);
  check("B: no '(no response)' placeholder", lastB.content !== "(no response)", lastB.content);
})();
