const fs = require("fs");
const path = require("path");
const vm = require("vm");

const storage = {};
const listeners = [];
const chromeMock = {
  storage: { local: {
    async get(keys) {
      if (keys === null || keys === undefined) return { ...storage };
      const k = Array.isArray(keys) ? keys : [keys];
      const o = {};
      for (const x of k) if (storage[x] !== undefined) o[x] = storage[x];
      return o;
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
    getManifest: () => ({ permissions: ["storage"] }),
  },
  action: { onClicked: { addListener: () => {} } },
  sidePanel: { setPanelBehavior: async () => {}, open: async () => {} },
  sidebarAction: { open: async () => {} },
  windows: { WINDOW_ID_CURRENT: -2 },
  tabs: { async query() { return []; }, async get() { return null; }, async create() { return { id: 2 }; } },
  scripting: { async executeScript() { return []; } },
  notifications: { async create() { return "n"; } },
};

global.chrome = chromeMock;
const bundle = fs.readFileSync(path.join(__dirname, "..", "lib", "background.bundle.js"), "utf8");
const sandbox = { chrome: chromeMock, fetch: async () => { throw new Error("no fetch"); }, setTimeout, clearTimeout, TextEncoder, TextDecoder, console, AbortController, JSON, Math, Date, Promise, Object, Array, String, Number, Error };
vm.createContext(sandbox);
vm.runInContext(bundle, sandbox);

function bgSend(msg) {
  return new Promise((resolve) => listeners[0](msg, {}, resolve));
}

function check(name, cond, extra) {
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${extra ? " " + extra : ""}`);
  if (!cond) process.exitCode = 1;
}

(async () => {
  const s = await bgSend({ type: "new-session", title: "Files test" });
  const sid = s.session.id;

  const first = await bgSend({ type: "save-file", sessionId: sid, file: { name: "seen/emails.json", content: "alpha", tags: ["email"] } });
  check("save creates file", first.ok && first.result.saved && first.result.existed === false);

  const second = await bgSend({ type: "save-file", sessionId: sid, file: { name: "seen/emails.json", content: "beta", mode: "append" } });
  check("append keeps old content", second.ok && second.result.existed === true);

  const read = await bgSend({ type: "get-file", sessionId: sid, name: "seen/emails.json" });
  check("read returns appended content", read.file && read.file.content.startsWith("alpha\n==== session "), JSON.stringify(read.file && read.file.content));
  check("append includes session stamp", read.file && read.file.content.includes(`==== session ${sid} `) && read.file.content.trim().endsWith("beta"));

  const list = await bgSend({ type: "list-files", sessionId: sid });
  check("list returns one file", list.ok && list.files.length === 1 && list.files[0].name === "seen/emails.json");

  const tagged = await bgSend({ type: "list-files", sessionId: sid, opts: { tag: "email" } });
  check("tag filter works", tagged.ok && tagged.files.length === 1);

  const search = await bgSend({ type: "search-files", sessionId: sid, query: "beta" });
  check("search finds content", search.ok && search.results.length === 1 && search.results[0].snippet.includes("beta"));

  const other = await bgSend({ type: "new-session", title: "Other session" });
  const isolated = await bgSend({ type: "get-file", sessionId: other.session.id, name: "seen/emails.json" });
  check("files are isolated per session", isolated.ok && isolated.file === null);

  await bgSend({ type: "set-active", id: sid });
  const toolSave1 = await bgSend({ type: "call-tool", name: "save_file", args: { name: "tool/append.txt", content: "one" } });
  const toolSave2 = await bgSend({ type: "call-tool", name: "save_file", args: { name: "tool/append.txt", content: "two" } });
  const toolRead = await bgSend({ type: "get-file", sessionId: "global", name: "tool/append.txt" });
  const toolReadSession = await bgSend({ type: "get-file", sessionId: sid, name: "tool/append.txt" });
  check("agent save_file appends by default", toolSave1.ok && toolSave2.ok && toolRead.file && toolRead.file.content.includes("one") && toolRead.file.content.includes("two"));
  check("agent save_file writes shared storage", toolReadSession.file === null);

  const binSave = await bgSend({ type: "save-file", sessionId: sid, file: { name: "uploads/pixel.png", content: "data:image/png;base64,iVBORw0KGgo=", contentType: "image/png", tags: ["upload", "binary"] } });
  check("binary upload saved", binSave.ok && binSave.result.saved);
  const binRead = await bgSend({ type: "call-tool", name: "read_file", args: { name: "uploads/pixel.png" } });
  check("binary read returns metadata", binRead.ok && binRead.result.binary === true && !String(binRead.result.content || "").includes("base64"));

  const doomed = await bgSend({ type: "new-session", title: "Delete me" });
  await bgSend({ type: "save-file", sessionId: doomed.session.id, file: { name: "keep.txt", content: "keep" } });
  await bgSend({ type: "delete-session", id: doomed.session.id });
  const kept = await bgSend({ type: "get-file", sessionId: doomed.session.id, name: "keep.txt" });
  check("deleting a session keeps its files", kept.ok && kept.file && kept.file.content === "keep");

  const archived = await bgSend({ type: "list-archived-files" });
  const arch = (archived.scopes || []).find((s) => s.scope === doomed.session.id);
  check("deleted session files are listed in archive", archived.ok && arch && arch.files.some((f) => f.name === "keep.txt"));
  const restoreTarget = await bgSend({ type: "new-session", title: "Restore target" });
  const restored = await bgSend({ type: "restore-archived-file", scope: doomed.session.id, name: "keep.txt", sessionId: restoreTarget.session.id });
  const restoredRead = await bgSend({ type: "get-file", sessionId: restoreTarget.session.id, name: "keep.txt" });
  check("archived file can be restored", restored.ok && restoredRead.file && restoredRead.file.content === "keep");

  const globalSave = await bgSend({ type: "save-file", sessionId: "global", file: { name: "shared/logo.png", content: "data:image/png;base64,iVBORw0KGgo=", contentType: "image/png", tags: ["upload", "shared", "binary"] } });
  check("shared upload saved", globalSave.ok && globalSave.result.saved);
  await bgSend({ type: "set-active", id: sid });
  const globalRead = await bgSend({ type: "call-tool", name: "read_file", args: { name: "shared/logo.png" } });
  check("agent can read shared upload from a session", globalRead.ok && globalRead.result.scope === "global" && globalRead.result.binary === true);
  const globalList = await bgSend({ type: "call-tool", name: "list_files", args: {} });
  check("list_files includes shared uploads", globalList.ok && globalList.result.files.some((f) => f.name === "shared/logo.png" && f.scope === "global"));
  const globalDeleteTool = await bgSend({ type: "call-tool", name: "delete_file", args: { name: "shared/logo.png" } });
  const globalStill = await bgSend({ type: "get-file", sessionId: "global", name: "shared/logo.png" });
  check("agent cannot delete shared upload", globalDeleteTool.ok && globalStill.file);
  const globalDelete = await bgSend({ type: "delete-file", sessionId: "global", name: "shared/logo.png" });
  check("user can delete shared upload", globalDelete.ok && globalDelete.result.deleted === true);

  const del = await bgSend({ type: "delete-file", sessionId: sid, name: "seen/emails.json" });
  check("delete removes file", del.ok && del.result.deleted === true);
  const gone = await bgSend({ type: "get-file", sessionId: sid, name: "seen/emails.json" });
  check("file is gone after delete", gone.ok && gone.file === null);

  const up = await bgSend({ type: "scheduled-upsert", title: "Hourly", instructions: "check", scheduleType: "at", when: Date.now() + 3600000, intervalMinutes: 60, enabled: true });
  check("scheduled upsert honors scheduleType", up.ok && up.event.type === "at");
  const off = await bgSend({ type: "scheduled-set-enabled", id: up.event.id, enabled: false });
  check("scheduled disable works", off.ok && off.event.enabled === false);
  const sl = await bgSend({ type: "scheduled-list" });
  check("scheduled list includes running state", sl.ok && typeof sl.runningCount === "number" && sl.events.every((e) => typeof e.running === "boolean"));

  const scriptSave = await bgSend({ type: "save-script", script: { name: "Frame probe", code: "console.log(1)", matches: ["https://*.example.com/*"], excludeMatches: ["https://example.com/private/*"], allFrames: true, world: "MAIN", runAt: "document_start" } });
  check("script saved", scriptSave.ok && scriptSave.script && scriptSave.script.enabled === true && scriptSave.script.excludeMatches.length === 1);
  const scriptList = await bgSend({ type: "list-scripts" });
  check("script listed", scriptList.ok && scriptList.scripts.some((s) => s.id === scriptSave.script.id));
  const scriptOff = await bgSend({ type: "set-script-enabled", id: scriptSave.script.id, enabled: false });
  check("script can be disabled", scriptOff.ok && scriptOff.script.enabled === false);
  const scriptDel = await bgSend({ type: "delete-script", id: scriptSave.script.id });
  check("script deleted", scriptDel.ok && scriptDel.result.deleted === true);

  const badScript = await bgSend({ type: "call-tool", name: "save_script", args: { name: "Broken", code: "(function(){ const x = `unterminated" } });
  check("save_script rejects truncated code", badScript.ok && badScript.result.error && /incomplete script/i.test(badScript.result.error));
  const patchBase = await bgSend({ type: "call-tool", name: "save_script", args: { name: "Patch me", code: 'const A = "old";' } });
  const patched = await bgSend({ type: "call-tool", name: "patch_script", args: { id: patchBase.result.script.id, find: '"old"', replace: '"new"' } });
  check("patch_script edits code", patched.ok && patched.result.saved && patched.result.script.code.includes('"new"'));
  await bgSend({ type: "delete-script", id: patchBase.result.script.id });
})();
