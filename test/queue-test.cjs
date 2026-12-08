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
    getPlatformInfo: (cb) => cb && cb({ os: "win" }),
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

let fetchCall = 0;
const order = [];
global.chrome = chromeMock;
global.fetch = async (url, opts) => {
  fetchCall++;
  const myCall = fetchCall;
  const body = JSON.parse(opts.body);
  const msgs = body.messages || [];
  const lastUser = [...msgs].reverse().find((m) => m.role === "user");
  const text = String((lastUser && lastUser.content) || "");
  order.push(`fetch#${myCall}:${text}`);
  // Keep the first turn in flight so the second prompt arrives while it runs.
  if (myCall === 1) await new Promise((r) => setTimeout(r, 250));
  const delta = { choices: [{ delta: { content: `Reply to ${text}` }, finish_reason: "stop" }] };
  const sse = `data: ${JSON.stringify(delta)}\n\ndata: [DONE]\n\n`;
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
            return { done: false, value: new TextEncoder().encode(sse) };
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
  setInterval,
  clearInterval,
  TextEncoder,
  TextDecoder,
  console,
  AbortController,
};
vm.createContext(sandbox);
vm.runInContext(bundle, sandbox);

const bg = listeners[0];

function bgCall(msg) {
  return new Promise((resolve) => bg(msg, {}, (res) => resolve(res)));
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
  await bgCall({ type: "new-session", title: "Queue test" });

  const events = [];
  const donePromise = new Promise((resolve) => {
    const listener = (m) => {
      if (!m || !m.type) return;
      events.push(m);
      if (m.type === "done") {
        const i = listeners.indexOf(listener);
        if (i >= 0) listeners.splice(i, 1);
        resolve(m);
      }
    };
    listeners.push(listener);
  });

  const ackA = await bgCall({ type: "prompt", text: "alpha" });
  const ackB = await bgCall({ type: "prompt", text: "beta" });

  check("A starts (not queued)", ackA && ackA.queued === false, ackA);
  check("B is queued behind A", ackB && ackB.queued === true, ackB);

  const done = await donePromise;

  check("single done event, no error", done && !done.error, done);
  check("both turns called the model", fetchCall === 2, fetchCall);
  check("model called alpha then beta", order.join(",") === "fetch#1:alpha,fetch#2:beta", order);
  check("queued event emitted for beta", events.some((e) => e.type === "queued" && e.text === "beta"), events.filter((e) => e.type === "queued"));
  check("dequeued event emitted for beta", events.some((e) => e.type === "dequeued" && e.text === "beta"), events.filter((e) => e.type === "dequeued"));

  const state = storage["cca_state_v1"];
  const session = state.sessions[state.activeId];
  const seq = session.messages.map((m) => `${m.role}:${String(m.content || "").slice(0, 40)}`);
  check(
    "order: user alpha, assistant alpha, user beta, assistant beta",
    session.messages.length === 4
      && session.messages[0].role === "user" && session.messages[0].content === "alpha"
      && session.messages[1].role === "assistant" && session.messages[1].content === "Reply to alpha"
      && session.messages[2].role === "user" && session.messages[2].content === "beta"
      && session.messages[3].role === "assistant" && session.messages[3].content === "Reply to beta",
    seq
  );
  check("session idle at end", session.status === "idle", session.status);
})();
