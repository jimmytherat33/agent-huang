const fs = require("fs");
const path = require("path");
const vm = require("vm");

const storage = {};
const listeners = [];
const tabList = [
  { id: 1, title: "Sandbox", url: "https://example.com/", active: true, windowId: 1 },
];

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
    sendMessage: async () => {},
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
        return [{ result: await p.func(...p.args) }];
      }
      return [{ result: {} }];
    },
  },
  notifications: { async create() { return "n"; } },
};

const documentMock = { body: { innerText: "" }, scripts: [], querySelectorAll: () => [] };
const sandbox = {
  chrome: chromeMock,
  document: documentMock,
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
  TextEncoder,
  TextDecoder,
  console,
  AbortController,
  JSON,
  Math,
  Date,
  Promise,
  Object,
  Array,
  String,
  Number,
  Error,
  URL,
};
vm.createContext(sandbox);
sandbox.window = sandbox;
sandbox.self = sandbox;
const bundle = fs.readFileSync(path.join(__dirname, "..", "lib", "background.bundle.js"), "utf8");
vm.runInContext(bundle, sandbox);

function check(label, condition, extra) {
  if (condition) console.log("PASS " + label);
  else {
    console.log("FAIL " + label + (extra === undefined ? "" : " - " + JSON.stringify(extra)));
    process.exitCode = 1;
  }
}

(async () => {
  const bg = listeners[listeners.length - 1];
  const call = (name, args, sessionId) => new Promise((resolve) => bg({ type: "call-tool", name, args, sessionId }, {}, resolve));

  const created = await call("create_tool", {
    name: "add_numbers",
    description: "Add two numbers",
    kind: "page",
    parameters: { type: "object", properties: { a: { type: "number" }, b: { type: "number" } }, required: ["a", "b"] },
    code: "return { sum: args.a + args.b };",
  });
  check("create_tool saved a tool", created.ok === true && created.result && created.result.tool.name === "add_numbers", created);

  const listed = await call("list_tools", {});
  check("list_tools returns the saved tool", listed.ok === true && listed.result.count === 1 && listed.result.tools[0].name === "add_numbers" && !listed.result.tools[0].code, listed);

  const ran = await call("run_tool", { name: "add_numbers", args: { a: 2, b: 5 } });
  check("run_tool executes page code with args", ran.ok === true && ran.result.ok === true && ran.result.result.sum === 7, ran);

  const discovered = await call("discover_state", {});
  check(
    "discover_state runs and reports module scripts",
    discovered.ok === true && discovered.result && Array.isArray(discovered.result.moduleScripts) && typeof discovered.result.hint === "string",
    discovered
  );

  const startedLoop = await call("start_page_loop", {
    code: "loop.tickFn = async () => { loop.n = (loop.n || 0) + 1; if (loop.n >= 2) loop.stop = true; return loop.n; }; return 'armed';",
    intervalMs: 20,
    maxTicks: 100,
  });
  check("start_page_loop installs a persistent loop", startedLoop.ok === true && startedLoop.result.installed === true, startedLoop);
  await new Promise((r) => setTimeout(r, 100));
  const loopState = await call("read_page_loop", {});
  check("read_page_loop runs the tickFn convention", loopState.ok === true && loopState.result.installed === true && loopState.result.ticks >= 1 && loopState.result.last !== "armed", loopState);
  const stoppedLoop = await call("stop_page_loop", {});
  check("stop_page_loop stops the loop", stoppedLoop.ok === true && stoppedLoop.result.running === false, stoppedLoop);

  await call("save_file", { name: "userscript_test.js", content: "// test userscript\n(function(){ const x = 1; })();\n", mode: "overwrite" });
  const scriptFromFile = await call("save_script", { name: "from_file", file: "userscript_test.js", matches: ["<all_urls>"] });
  const listedScripts = await call("list_scripts", {});
  const fromFileScript = (listedScripts.result.scripts || []).find((s) => s.id === scriptFromFile.result.script.id);
  check("save_script can read code from a file", scriptFromFile.ok === true && scriptFromFile.result.saved === true && fromFileScript && /test userscript/.test(String(fromFileScript.code || "")), scriptFromFile);
  const dupHeader = await call("save_script", { name: "Basketball Tracker", code: "// ==UserScript==\n// @name  Basketball Skeleton + Ball Tracker (OpenCV.js)\n// @match *://nbabox.im/*\n// ==/UserScript==\nconsole.log('tracker');\n" });
  const dupListed = await call("list_scripts", {});
  const dupScriptRec = (dupListed.result.scripts || []).find((s) => s.id === dupHeader.result.script.id);
  check("save_script strips a supplied metadata block and parses @match", dupHeader.ok === true && dupHeader.result.saved === true && dupScriptRec && !String(dupScriptRec.code || "").includes("==UserScript==") && String(dupScriptRec.code || "").includes("console.log('tracker')") && (dupScriptRec.matches || []).includes("*://nbabox.im/*"), dupHeader);

  const lowTicks = await call("start_page_loop", { code: "return 1;", intervalMs: 20, maxTicks: 5 });
  check("start_page_loop rejects tiny maxTicks", lowTicks.ok === true && /at least 50/.test(String(lowTicks.result.error || "")), lowTicks);

  const runningLoop = await call("start_page_loop", { code: "loop.n = (loop.n || 0) + 1; return loop.n;", intervalMs: 20, maxTicks: 100 });
  check("start_page_loop starts a running loop", runningLoop.ok === true && runningLoop.result.installed === true, runningLoop);
  const restart = await call("start_page_loop", { code: "return 2;", intervalMs: 20, maxTicks: 100 });
  check("start_page_loop refuses to replace a running loop", restart.ok === true && /already running/.test(String(restart.result.error || "")), restart);
  await call("stop_page_loop", {});

  const sandboxed = await call("sandbox_run", { code: "return args.x * 2;", args: { x: 21 } });
  check("sandbox_run executes code and returns its value", sandboxed.ok === true && sandboxed.result.ok === true && sandboxed.result.result === 42, sandboxed);

  const truncated = await call("sandbox_run", { code: "for (let r = 0; syntax" });
  check(
    "sandbox_run rejects truncated code with a clear error",
    truncated.ok === true && truncated.result && /incomplete|unbalanced/.test(String(truncated.result.error || "")),
    truncated
  );

  await call("save_file", { name: "sandbox_test.js", content: "return args.x + 1;", mode: "overwrite" });
  const fromFile = await call("sandbox_run", { file: "sandbox_test.js", args: { x: 4 } });
  check("sandbox_run can run code from a saved file", fromFile.ok === true && fromFile.result.result === 5, fromFile);

  await call("save_file", { name: "lib_test.js", content: "function triple(v) { return v * 3; }\n", mode: "overwrite" });
  const combined = await call("sandbox_run", { file: "lib_test.js", code: "return triple(args.x);", args: { x: 4 } });
  check("sandbox_run loads a file before inline code", combined.ok === true && combined.result.result === 12, combined);

  const patched = await call("patch_file", { name: "sandbox_test.js", find: "args.x + 1", replace: "args.x * 3" });
  check("patch_file edits a saved file", patched.ok === true && patched.result.replaced === 1, patched);
  const afterPatch = await call("sandbox_run", { file: "sandbox_test.js", args: { x: 4 } });
  check("patched file runs the new code", afterPatch.ok === true && afterPatch.result.result === 12, afterPatch);

  const fileTool = await call("create_tool", { name: "file_tool", description: "Multiply a number by three", kind: "sandbox", file: "sandbox_test.js" });
  check("create_tool can save code from a file", fileTool.ok === true && fileTool.result.tool.name === "file_tool", fileTool);
  const ranFileTool = await call("run_tool", { name: "file_tool", args: { x: 3 } });
  check("run_tool executes a tool created from a file", ranFileTool.ok === true && ranFileTool.result.result === 9, ranFileTool);

  const badSave = await call("save_file", { name: "bad.js", content: "function broken() {", mode: "overwrite" });
  check("save_file refuses unbalanced code chunks", badSave.ok === true && /incomplete/i.test(String(badSave.result.error || "")), badSave);

  await call("save_file", { name: "dup.js", content: "const dupA = 1;\nconst dupB = 2;\n", mode: "overwrite" });
  const dup = await call("save_file", { name: "dup.js", content: "const dupA = 1;\nconst dupB = 2;\n", mode: "append" });
  check("save_file refuses a duplicate append", dup.ok === true && dup.result.unchanged === true, dup);

  await call("save_file", { name: "nostamp.js", content: "const noStampA = 1;\n", mode: "overwrite" });
  await call("save_file", { name: "nostamp.js", content: "const noStampB = 2;\n", mode: "append" });
  const noStamp = await call("read_file", { name: "nostamp.js" });
  check("code-file append has no session stamp", noStamp.ok === true && !/==== session/.test(String(noStamp.result.content || "")) && /noStampB/.test(String(noStamp.result.content || "")), noStamp);



  const removed = await call("delete_tool", { name: "add_numbers" });
  check("delete_tool removes the tool", removed.ok === true && removed.result.removed === 1, removed);
  await call("delete_tool", { name: "file_tool" });

  const after = await call("list_tools", {});
  check("tool registry is empty after delete", after.ok === true && after.result.count === 0, after);
})();
