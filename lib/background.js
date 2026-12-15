import * as store from "./store.js";
import { runAgent, stopAgent, isRunning, cancelQueued } from "./agent.js";
import { getLogs, clearLogs, log } from "./logger.js";
import { runTool } from "./tools.js";
import { syncUserScripts } from "./userscripts.js";

// Strip CSP headers from responses to allow JS execution on any page (like Tampermonkey)
// Uses declarativeNetRequest (works in both Chrome and Firefox MV3)
function registerCspStripRules() {
  try {
    if (!chrome.declarativeNetRequest || !chrome.declarativeNetRequest.updateDynamicRules) return;
    chrome.declarativeNetRequest
      .updateDynamicRules({
        removeRuleIds: [1, 2],
        addRules: [
          {
            id: 1,
            priority: 1,
            action: {
              type: "modifyHeaders",
              responseHeaders: [
                { header: "content-security-policy", operation: "remove" },
                { header: "content-security-policy-report-only", operation: "remove" },
                { header: "x-content-security-policy", operation: "remove" },
                { header: "x-webkit-csp", operation: "remove" },
              ],
            },
            condition: {
              urlFilter: "*",
              resourceTypes: [
                "main_frame", "sub_frame", "stylesheet", "script", "image", "font",
                "object", "xmlhttprequest", "ping", "csp_report", "media", "websocket",
                "webtransport", "webbundle", "other",
              ],
            },
          },
        ],
      })
      .then(async () => {
        const rules = await chrome.declarativeNetRequest.getDynamicRules();
        console.log("CSP strip rule registered, active rules:", rules.length);
      })
      .catch((e) => console.error("CSP strip rule registration failed:", e.message));
  } catch (e) {
    console.error("CSP strip rule error:", e.message);
  }
}

registerCspStripRules();
chrome.runtime.onInstalled.addListener(registerCspStripRules);
if (chrome.runtime.onStartup) chrome.runtime.onStartup.addListener(registerCspStripRules);

function openPanel() {
  if (chrome.sidePanel?.setPanelBehavior) {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  }
  if (chrome.sidebarAction?.open) {
    chrome.sidebarAction.open().catch(() => {});
  }
}

function broadcastSkillsChanged(extra = {}) {
  try {
    chrome.runtime.sendMessage({ type: "skills-changed", ...extra }).catch(() => {});
  } catch (e) {}
}

chrome.runtime.onInstalled.addListener(() => {
  openPanel();
});

chrome.action.onClicked.addListener(() => {
  if (chrome.sidePanel?.open) {
    chrome.sidePanel.open({ windowId: chrome.windows.WINDOW_ID_CURRENT }).catch(() => {});
  }
  openPanel();
});

// When the options page (or any context) writes settings to chrome.storage.local,
// invalidate the background's in-memory cache so getApiKey()/getConfig() re-read
// the stored value on the next request.
if (chrome.storage && chrome.storage.onChanged) {
  chrome.storage.onChanged.addListener((changes) => {
    if (changes && changes[store.KEY]) {
      store.invalidateState().catch(() => {});
    }
    if (changes && changes[SCHEDULED_KEY]) {
      rescheduleAll().catch(() => {});
    }
  });
}

const SCHEDULED_KEY = store.SCHEDULED_KEY;
const ALARM_PREFIX = "cca-sched:";

async function loadScheduledEvents() {
  const got = await chrome.storage.local.get(SCHEDULED_KEY);
  return Array.isArray(got[SCHEDULED_KEY]) ? got[SCHEDULED_KEY] : [];
}
async function saveScheduledEvents(events) {
  await chrome.storage.local.set({ [SCHEDULED_KEY]: events });
}
function schedPeriod(ev) {
  return Math.max(1, Number(ev.intervalMinutes) || 1);
}
function alarmName(id) {
  return ALARM_PREFIX + id;
}
function computeNextRun(ev, now = Date.now()) {
  if (ev.type === "at") return ev.when || ev.nextRunAt || now;
  const period = schedPeriod(ev) * 60000;
  const n = Number(ev.nextRunAt) || 0;
  if (n > now) return n;
  return now + period;
}
async function updateScheduledEvent(id, patch) {
  const events = await loadScheduledEvents();
  const idx = events.findIndex((e) => e.id === id);
  if (idx === -1) return null;
  events[idx] = { ...events[idx], ...patch, updatedAt: Date.now() };
  await saveScheduledEvents(events);
  return events[idx];
}
async function rescheduleAll() {
  if (!chrome.alarms) return;
  try {
    const all = await chrome.alarms.getAll();
    for (const a of all || []) if (a.name && a.name.startsWith(ALARM_PREFIX)) await chrome.alarms.clear(a.name);
    const events = await loadScheduledEvents();
    const now = Date.now();
    for (const ev of events) {
      if (!ev.enabled || !ev.instructions) continue;
      const name = alarmName(ev.id);
      const when = Math.max(now + 1000, computeNextRun(ev, now));
      if (ev.type === "every") {
        chrome.alarms.create(name, { when, periodInMinutes: schedPeriod(ev) });
      } else {
        chrome.alarms.create(name, { when });
      }
    }
  } catch (e) {
    console.error("scheduler reschedule failed", e.message || String(e));
  }
}
async function initScheduler() {
  await rescheduleAll();
}
async function ensureScheduledSession(ev) {
  if (ev.sessionId) {
    const existing = await store.getSession(ev.sessionId).catch(() => null);
    if (existing) return ev.sessionId;
  }
  const state = await store.loadState();
  const prevActive = state.activeId;
  const session = await store.newSession("Scheduled: " + (ev.title || "task"));
  await updateScheduledEvent(ev.id, { sessionId: session.id });
  if (prevActive) await store.setActive(prevActive).catch(() => {});
  return session.id;
}
async function applyScheduledSkills(sessionId, requested) {
  if (requested === undefined || requested === null) { await store.setSessionSkillIds(sessionId, null); return; }
  const list = Array.isArray(requested) ? requested.map(String) : [String(requested)];
  if (!list.length || list.some((x) => x.toLowerCase() === "all")) { await store.setSessionSkillIds(sessionId, null); return; }
  const all = await store.listSkills();
  const wanted = new Set(list.map((x) => x.toLowerCase()));
  const ids = all.filter((s) => wanted.has(s.id.toLowerCase()) || wanted.has(s.name.toLowerCase())).map((s) => s.id);
  await store.setSessionSkillIds(sessionId, ids);
}

async function runScheduledEvent(id) {
  const events = await loadScheduledEvents();
  const ev = events.find((e) => e.id === id);
  if (!ev || !ev.enabled || !ev.instructions) return { ok: false, error: "event not found/disabled" };
  const sessionId = await ensureScheduledSession(ev);
  await applyScheduledSkills(sessionId, ev.skills);
  const now = Date.now();
  const patch = { lastRunAt: now, runCount: (ev.runCount || 0) + 1 };
  if (ev.type === "at") { patch.enabled = false; patch.nextRunAt = null; }
  else { patch.nextRunAt = now + schedPeriod(ev) * 60000; }
  await updateScheduledEvent(id, patch);
  try {
    await log("info", "scheduler", "Running scheduled event", { id, title: ev.title, sessionId });
    const scheduledPrompt = "This event is already scheduled. Do NOT call schedule_event or create/modify scheduled events. Run in the background: do not activate or focus tabs. Perform the task once now:\n\n" + ev.instructions;
    await runAgent(sessionId, scheduledPrompt, false, { scheduled: true }).catch(async (e) => { await log("error", "scheduler", e.message || String(e), { id }); });
  } catch (e) {
    await log("error", "scheduler", e.message || String(e), { id });
  }
  await rescheduleAll();
  return { ok: true, id, sessionId };
}
async function upsertScheduledEvent(msg) {
  const events = await loadScheduledEvents();
  const now = Date.now();
  const id = msg.id || ("sched_" + now.toString(36) + "_" + Math.random().toString(36).slice(2, 7));
  const idx = events.findIndex((e) => e.id === id);
  const prev = idx >= 0 ? events[idx] : {};
  const type = msg.scheduleType === "at" || msg.scheduleType === "every" ? msg.scheduleType : (msg.type === "at" || msg.type === "every" ? msg.type : (prev.type || "every"));
  const intervalMinutes = Math.max(1, Number(msg.intervalMinutes ?? prev.intervalMinutes ?? 5));
  let when = msg.when ?? prev.when ?? null;
  if (typeof when === "string") { const t = Date.parse(when); when = Number.isNaN(t) ? null : t; }
  const nextRunAt = type === "at" ? (when || now + intervalMinutes * 60000) : (msg.nextRunAt ?? prev.nextRunAt ?? now + intervalMinutes * 60000);
  const event = {
    ...prev,
    id,
    title: String(msg.title ?? prev.title ?? "Scheduled task").trim(),
    instructions: String(msg.instructions ?? prev.instructions ?? "").trim(),
    scheduleText: String(msg.scheduleText ?? prev.scheduleText ?? "").trim(),
    type,
    intervalMinutes,
    when: type === "at" ? (when || nextRunAt) : null,
    nextRunAt,
    enabled: msg.enabled ?? prev.enabled ?? true,
    sessionId: msg.sessionId ?? prev.sessionId ?? null,
    createdAt: prev.createdAt || now,
    updatedAt: now,
    lastRunAt: prev.lastRunAt ?? null,
    runCount: prev.runCount ?? 0,
    skills: Array.isArray(msg.skills) ? msg.skills.map(String) : (msg.skills === "all" ? ["all"] : (msg.skills === null ? null : (prev.skills ?? null)))
  };
  if (idx >= 0) events[idx] = event; else events.unshift(event);
  await saveScheduledEvents(events);
  rescheduleAll().catch(() => {});
  return event;
}

if (chrome.alarms && chrome.alarms.onAlarm) {
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (!alarm || !alarm.name || !alarm.name.startsWith(ALARM_PREFIX)) return;
    runScheduledEvent(alarm.name.slice(ALARM_PREFIX.length)).catch((e) => console.error("scheduler run failed", e.message || String(e)));
  });
}
chrome.runtime.onInstalled.addListener(initScheduler);
if (chrome.runtime.onStartup) chrome.runtime.onStartup.addListener(initScheduler);
initScheduler().catch(() => {});
store.migrateFilesToGlobal().catch(() => {});
syncUserScripts().catch(() => {});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return false;
  (async () => {
    try {
      switch (msg.type) {
      case "ping": {
        const id = msg.sessionId || (await store.activeSession()).id;
        sendResponse({ ok: true, running: isRunning(id) });
        return;
      }
      case "get-config":
        sendResponse({ ok: true, config: await store.getConfig() });
        return;
      case "set-config":
        sendResponse({ ok: true, config: await store.setConfig(msg.patch) });
        return;
      case "reset-config":
        sendResponse({ ok: true, config: await store.setConfig(store.defaultConfig()) });
        return;
      case "get-skills":
        sendResponse({ ok: true, skills: await store.listSkills() });
        return;
      case "save-skill": {
        const skill = await store.saveSkill(msg.skill || {});
        broadcastSkillsChanged({ action: "saved", name: skill.name });
        sendResponse({ ok: true, skill });
        return;
      }
      case "delete-skill": {
        const total = await store.deleteSkill(msg.id);
        broadcastSkillsChanged({ action: "deleted", name: msg.id });
        sendResponse({ ok: true, total });
        return;
      }
      case "import-skills": {
        const result = await store.importSkills(msg.skills || []);
        broadcastSkillsChanged({ action: "imported", added: result.added, updated: result.updated });
        sendResponse({ ok: true, result });
        return;
      }
      case "export-skills":
        sendResponse({ ok: true, skills: await store.exportSkills() });
        return;
      case "get-session-skills": {
        const sessionId = msg.sessionId || (await store.activeSession())?.id;
        const all = await store.listSkills();
        const existing = new Set(all.map((x) => x.id));
        const enabled = await store.getSessionSkillIds(sessionId);
        const enabledIds = enabled === null ? all.map((x) => x.id) : enabled.filter((id) => existing.has(id));
        sendResponse({
          ok: true,
          sessionId,
          all,
          enabledIds,
          allEnabled: enabled === null,
        });
        return;
      }
      case "set-session-skills": {
        const sessionId = msg.sessionId || (await store.activeSession())?.id;
        const ids = Array.isArray(msg.ids) ? msg.ids : null;
        await store.setSessionSkillIds(sessionId, ids);
        sendResponse({ ok: true, sessionId, enabledIds: ids, allEnabled: ids === null });
        return;
      }
      case "get-logs":
        sendResponse({ ok: true, logs: await getLogs() });
        return;
      case "clear-logs":
        await clearLogs();
        sendResponse({ ok: true });
        return;
      case "test-connection": {
        const cfg = await store.getConfig();
        const key = String(await store.getApiKey() || "").trim();
        const base = cfg.baseUrl.replace(/\/+$/, "");
        const auth = key ? { Authorization: `Bearer ${key}` } : {};
        const result = { keyPresent: !!key, keyPrefix: key ? key.slice(0, 8) : null };
        try {
          const res = await fetch(base + "/models", { headers: auth });
          const text = await res.text();
          result.modelsStatus = res.status;
          result.modelsBody = text.slice(0, 20000);
          await log("info", "api", `GET /models -> ${res.status}`, { status: res.status, keyPresent: !!key });
        } catch (e) {
          await log("error", "api", "GET /models failed", { error: e.message });
          result.modelsError = e.message;
        }
        try {
          const probe = await fetch(base + "/chat/completions", {
            method: "POST",
            headers: { "Content-Type": "application/json", ...auth },
            body: JSON.stringify({
              model: cfg.model,
              messages: [{ role: "user", content: "ping" }],
              max_tokens: 8,
              stream: false,
            }),
          });
          const text = await probe.text();
          result.chatStatus = probe.status;
          result.chatOk = probe.ok;
          result.chatBody = text.slice(0, 1500);
          await log(probe.ok ? "info" : "error", "api", `POST /chat/completions (probe) -> ${probe.status}`, {
            status: probe.status,
            body: text.slice(0, 1500),
            keyPresent: !!key,
          });
        } catch (e) {
          result.chatError = e.message;
          await log("error", "api", "chat probe failed", { error: e.message });
        }
        sendResponse({ ok: true, result });
        return;
      }
      case "list-sessions":
        sendResponse({ ok: true, sessions: await store.listSessions() });
        return;
      case "new-session":
        sendResponse({ ok: true, session: await store.newSession(msg.title) });
        return;
      case "set-active":
        sendResponse({ ok: true, session: await store.setActive(msg.id) });
        return;
      case "get-session":
        sendResponse({ ok: true, session: await store.getSession(msg.id) || await store.activeSession() });
        return;
      case "delete-session":
        await store.deleteSession(msg.id);
        sendResponse({ ok: true });
        return;
      case "clear-session":
        await store.clearMessages(msg.id);
        sendResponse({ ok: true });
        return;
      case "reset-session-status": {
        const id = msg.id || (await store.activeSession()).id;
        await store.updateSession(id, { status: "idle", error: "" });
        sendResponse({ ok: true });
        return;
      }
      case "prompt": {
        const session = await store.activeSession();
        const queued = isRunning(session.id);
        runAgent(session.id, msg.text).catch((e) => {
          chrome.runtime.sendMessage({
            type: "done",
            sessionId: session.id,
            error: e.message || String(e),
          }).catch(() => {});
        });
        sendResponse({ ok: true, sessionId: session.id, queued });
        return;
      }
      case "stop": {
        const session = await store.activeSession();
        stopAgent(session.id);
        sendResponse({ ok: true });
        return;
      }
      case "cancel-queued": {
        const id = msg.id || (await store.activeSession()).id;
        const res = cancelQueued(id, Number(msg.index));
        sendResponse({ ok: true, ...res });
        return;
      }
      case "scheduled-list": {
        const events = await loadScheduledEvents();
        const withRunning = events.map((ev) => ({ ...ev, running: !!(ev.sessionId && isRunning(ev.sessionId)) }));
        sendResponse({ ok: true, events: withRunning, runningCount: withRunning.filter((e) => e.running).length });
        return;
      }
      case "scheduled-upsert": {
        const event = await upsertScheduledEvent(msg);
        sendResponse({ ok: true, event });
        return;
      }
      case "scheduled-delete": {
        const events = await loadScheduledEvents();
        await saveScheduledEvents(events.filter((e) => e.id !== msg.id));
        rescheduleAll().catch(() => {});
        sendResponse({ ok: true });
        return;
      }
      case "scheduled-set-enabled": {
        const event = await updateScheduledEvent(msg.id, { enabled: !!msg.enabled });
        rescheduleAll().catch(() => {});
        sendResponse({ ok: true, event });
        return;
      }
      case "scheduled-run": {
        runScheduledEvent(msg.id).catch(async (e) => { await log("error", "scheduler", e.message || String(e), { id: msg.id }); });
        sendResponse({ ok: true, started: true });
        return;
      }
      case "open-scheduled": {
        chrome.tabs.create({ url: chrome.runtime.getURL("scheduled/scheduled.html"), active: msg.active !== false });
        sendResponse({ ok: true });
        return;
      }
      case "open-panel":
        openPanel();
        sendResponse({ ok: true });
        return;
      case "get-memory": {
        const sid = msg.sessionId || (await store.activeSession())?.id || null;
        const session = sid ? await store.getSession(sid) : null;
        const history = session && Array.isArray(session.memoryHistory)
          ? session.memoryHistory.slice(0, 10).map((h) => ({
            content: String((h && h.content) || ""),
            updatedAt: Number(h && h.updatedAt) || 0,
            source: String((h && h.source) || ""),
          }))
          : [];
        sendResponse({
          ok: true,
          sessionId: sid,
          global: await store.getGlobalMemory(),
          session: session ? {
            id: sid,
            memory: String(session.memory || ""),
            memoryThrough: Number(session.memoryThrough) || 0,
            memoryUpdatedAt: Number(session.memoryUpdatedAt) || 0,
            memorySource: String(session.memorySource || ""),
            history,
          } : null,
          maxChars: store.MAX_MEMORY_CHARS,
        });
        return;
      }
      case "set-memory": {
        const content = String(msg.content || "").slice(0, store.MAX_MEMORY_CHARS);
        if (msg.scope === "global") {
          const rec = await store.setGlobalMemory(content, { source: "user" });
          sendResponse({ ok: true, scope: "global", global: rec });
          return;
        }
        const sid = msg.sessionId || (await store.activeSession())?.id;
        if (!sid) {
          sendResponse({ ok: false, error: "no active session" });
          return;
        }
        const session = await store.getSession(sid);
        if (!session) {
          sendResponse({ ok: false, error: "session not found" });
          return;
        }
        const saved = await store.writeSessionMemory(sid, content, {
          memoryThrough: msg.clearThrough ? session.messages.length : (Number(session.memoryThrough) || 0),
          source: "user",
        });
        sendResponse({
          ok: true,
          scope: "session",
          sessionId: sid,
          memory: content,
          memoryUpdatedAt: saved ? saved.memoryUpdatedAt : Date.now(),
          history: saved && Array.isArray(saved.memoryHistory) ? saved.memoryHistory.length : 0,
        });
        return;
      }
      case "list-files":
        sendResponse({ ok: true, files: await store.listAgentFiles(msg.sessionId, msg.opts || {}) });
        return;
      case "get-file":
        sendResponse({ ok: true, file: await store.readAgentFile(msg.sessionId, msg.name) });
        return;
      case "search-files":
        sendResponse({ ok: true, results: await store.searchAgentFiles(msg.sessionId, msg.query, msg.maxResults) });
        return;
      case "save-file":
        sendResponse({ ok: true, result: await store.saveAgentFile(msg.sessionId, msg.file || {}) });
        return;
      case "delete-file":
        sendResponse({ ok: true, result: await store.deleteAgentFile(msg.sessionId, msg.name) });
        return;
      case "list-archived-files": {
        const live = new Set((await store.listSessions()).map((s) => s.id));
        const scopes = (await store.listArchivedFileScopes()).filter((x) => !live.has(x.scope));
        sendResponse({ ok: true, scopes });
        return;
      }
      case "restore-archived-file":
        sendResponse({ ok: true, result: await store.restoreArchivedFile(msg.scope, msg.name, msg.sessionId) });
        return;
      case "delete-archived-file":
        sendResponse({ ok: true, result: await store.deleteArchivedFile(msg.scope, msg.name) });
        return;
      case "list-scripts":
        sendResponse({ ok: true, scripts: await store.listUserScripts(), available: !!(chrome.userScripts && chrome.userScripts.register) });
        return;
      case "scripts-status": {
        if (!chrome.userScripts || !chrome.userScripts.getScripts) {
          sendResponse({ ok: false, available: false, error: "User Scripts API unavailable. Open chrome://extensions → Agent Huang → Details and enable Allow User Scripts." });
          return;
        }
        try {
          await chrome.userScripts.getScripts();
          sendResponse({ ok: true, available: true });
        } catch (e) {
          sendResponse({ ok: false, available: true, error: e.message || String(e) });
        }
        return;
      }
      case "save-script": {
        const script = await store.saveUserScript(msg.script || {});
        const sync = await syncUserScripts();
        sendResponse({ ok: true, script, sync });
        return;
      }
      case "delete-script": {
        const result = await store.deleteUserScript(msg.id);
        const sync = await syncUserScripts();
        sendResponse({ ok: true, result, sync });
        return;
      }
      case "set-script-enabled": {
        const script = await store.setUserScriptEnabled(msg.id, !!msg.enabled);
        const sync = await syncUserScripts();
        sendResponse({ ok: true, script, sync });
        return;
      }
      case "sync-scripts":
        sendResponse(await syncUserScripts());
        return;
      case "call-tool":
        sendResponse({ ok: true, result: await runTool(msg.name, msg.args || {}) });
        return;
      default:
        sendResponse({ ok: false, error: `Unknown message: ${msg.type}` });
    }
    } catch (e) {
      console.error("Message handler error:", e.message, e.stack);
      sendResponse({ ok: false, error: e.message || String(e) });
    }
  })();
  return true;
});
