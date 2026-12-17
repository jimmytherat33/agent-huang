const INDEX_KEY = "cca_recordings_v1";
const EVENTS_PREFIX = "cca_recording_events_v1:";
const MAX_EVENTS = 4000;
const MAX_EVENT_CHARS = 2400;
const MAX_SAMPLE_CHARS = 18000;
const MAX_ONE_SAMPLE_CHARS = 7000;

function eventsKey(id) {
  return EVENTS_PREFIX + String(id || "");
}

function newId() {
  return "rec_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 7);
}

export function siteFromUrl(url) {
  try {
    const u = new URL(String(url || ""));
    return u.hostname.replace(/^www\./i, "") || u.origin;
  } catch (e) {
    return String(url || "").replace(/^https?:\/\//i, "").split(/[/?#]/)[0].slice(0, 120);
  }
}

function clampText(v, n) {
  return String(v === null || v === undefined ? "" : v).slice(0, n);
}

function cleanAttrs(attrs) {
  if (!attrs || typeof attrs !== "object") return undefined;
  const out = {};
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === "") continue;
    out[clampText(k, 40)] = clampText(v, 160);
    if (Object.keys(out).length >= 12) break;
  }
  return Object.keys(out).length ? out : undefined;
}

function cleanEvent(raw) {
  if (!raw || typeof raw !== "object") return null;
  const e = {
    t: Number(raw.t) || Date.now(),
    type: clampText(raw.type || "event", 40),
  };
  for (const k of ["url", "title", "selector", "tag", "text", "value", "key", "code", "summary", "inputType", "name", "href", "src", "role", "frame", "level", "method", "error"]) {
    if (raw[k] !== undefined && raw[k] !== null && raw[k] !== "") e[k] = clampText(raw[k], k === "url" ? 500 : 240);
  }
  for (const k of ["x", "y", "button", "status", "durationMs"]) if (Number.isFinite(Number(raw[k]))) e[k] = Number(raw[k]);
  const attrs = cleanAttrs(raw.attrs);
  if (attrs) e.attrs = attrs;
  if (Array.isArray(raw.changes)) {
    e.changes = raw.changes
      .map((c) => clampText(c, 220))
      .filter(Boolean)
      .slice(0, 40);
  }
  let json = JSON.stringify(e);
  if (json.length > MAX_EVENT_CHARS) {
    e.summary = clampText(e.summary || e.text || e.value || json, MAX_EVENT_CHARS - 200);
    delete e.changes;
    delete e.attrs;
    json = JSON.stringify(e);
    if (json.length > MAX_EVENT_CHARS) return { t: e.t, type: e.type, summary: json.slice(0, MAX_EVENT_CHARS - 80) };
  }
  return e;
}

function normalizeMeta(r) {
  if (!r || typeof r !== "object") return null;
  const url = clampText(r.url, 1000);
  return {
    id: clampText(r.id || newId(), 80),
    site: clampText(r.site || siteFromUrl(url), 200),
    url,
    title: clampText(r.title || url || "Recorded page", 240),
    sessionId: r.sessionId ? clampText(r.sessionId, 120) : "",
    tabId: Number.isFinite(Number(r.tabId)) ? Number(r.tabId) : null,
    status: r.status === "recording" ? "recording" : "stopped",
    enabled: r.enabled !== false,
    startedAt: Number(r.startedAt) || 0,
    stoppedAt: Number(r.stoppedAt) || 0,
    durationMs: Number(r.durationMs) || 0,
    eventCount: Number(r.eventCount) || 0,
    analysis: clampText(r.analysis, 12000),
    description: clampText(r.description, 4000),
    analysisError: clampText(r.analysisError, 600),
    analyzedAt: Number(r.analyzedAt) || 0,
    capped: !!r.capped,
    screenshot: clampText(r.screenshot, 300),
    createdAt: Number(r.createdAt) || Date.now(),
    updatedAt: Number(r.updatedAt) || Date.now(),
  };
}

async function loadIndex() {
  const got = await chrome.storage.local.get(INDEX_KEY);
  const arr = Array.isArray(got[INDEX_KEY]) ? got[INDEX_KEY] : [];
  return arr.map(normalizeMeta).filter(Boolean);
}

async function saveIndex(list) {
  await chrome.storage.local.set({ [INDEX_KEY]: list.map(normalizeMeta).filter(Boolean) });
}

export async function listRecordings(opts = {}) {
  let list = await loadIndex();
  const site = opts.site ? String(opts.site).toLowerCase() : "";
  if (site) list = list.filter((r) => r.site.toLowerCase() === site);
  if (opts.enabledOnly) list = list.filter((r) => r.enabled);
  if (opts.status) list = list.filter((r) => r.status === opts.status);
  return list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

export async function getRecording(id) {
  const meta = (await loadIndex()).find((r) => r.id === id);
  if (!meta) return null;
  const got = await chrome.storage.local.get(eventsKey(id));
  const events = Array.isArray(got[eventsKey(id)]) ? got[eventsKey(id)] : [];
  return { ...meta, events };
}

export async function createRecording({ url, title, tabId, sessionId } = {}) {
  const list = await loadIndex();
  const now = Date.now();
  const rec = normalizeMeta({
    id: newId(),
    url,
    title,
    site: siteFromUrl(url),
    tabId,
    sessionId,
    status: "recording",
    enabled: true,
    startedAt: now,
    createdAt: now,
    updatedAt: now,
  });
  list.unshift(rec);
  await saveIndex(list);
  await chrome.storage.local.set({ [eventsKey(rec.id)]: [] });
  return rec;
}

export async function updateRecording(id, patch = {}) {
  const list = await loadIndex();
  const idx = list.findIndex((r) => r.id === id);
  if (idx < 0) return null;
  list[idx] = normalizeMeta({ ...list[idx], ...patch, id: list[idx].id, updatedAt: Date.now() });
  await saveIndex(list);
  return list[idx];
}

export async function appendRecordingEvents(id, events) {
  if (!id || !Array.isArray(events) || !events.length) return { added: 0, total: 0 };
  const key = eventsKey(id);
  const got = await chrome.storage.local.get(key);
  const prev = Array.isArray(got[key]) ? got[key] : [];
  if (prev.length >= MAX_EVENTS) return { added: 0, total: prev.length, capped: true };
  const cleaned = events.map(cleanEvent).filter(Boolean).slice(0, MAX_EVENTS - prev.length);
  const next = prev.concat(cleaned);
  await chrome.storage.local.set({ [key]: next });
  return { added: cleaned.length, total: next.length, capped: next.length >= MAX_EVENTS };
}

export async function stopRecording(id, patch = {}) {
  const list = await loadIndex();
  const rec = list.find((r) => r.id === id);
  if (!rec) return null;
  const got = await chrome.storage.local.get(eventsKey(id));
  const events = Array.isArray(got[eventsKey(id)]) ? got[eventsKey(id)] : [];
  const now = Date.now();
  return await updateRecording(id, {
    ...patch,
    status: "stopped",
    stoppedAt: now,
    durationMs: Math.max(0, now - (rec.startedAt || now)),
    eventCount: events.length,
  });
}

export async function deleteRecording(id) {
  const list = await loadIndex();
  const next = list.filter((r) => r.id !== id);
  await saveIndex(next);
  await chrome.storage.local.remove(eventsKey(id));
  return { deleted: next.length !== list.length, total: next.length };
}

export async function activeRecordingForTab(tabId) {
  const list = await loadIndex();
  return list.find((r) => r.status === "recording" && Number(r.tabId) === Number(tabId)) || null;
}

export async function activeRecordings() {
  return (await loadIndex()).filter((r) => r.status === "recording");
}

function relTime(ms) {
  const s = Math.max(0, Math.round(ms / 100) / 10);
  return "+" + s.toFixed(1) + "s";
}

function eventLine(e, start) {
  const at = relTime((Number(e.t) || start) - start);
  const sel = e.selector ? " " + e.selector : "";
  switch (e.type) {
    case "navigate":
    case "page":
      return `${at} NAVIGATE ${e.url || ""}${e.title ? ` "${e.title}"` : ""}`;
    case "click":
      return `${at} CLICK <${e.tag || "?"}>${e.text ? ` "${e.text}"` : ""}${sel}${e.x !== undefined ? ` @(${e.x},${e.y})` : ""}`;
    case "input":
    case "change":
      return `${at} ${e.type.toUpperCase()}${sel}${e.inputType ? ` type=${e.inputType}` : ""}${e.name ? ` name=${e.name}` : ""}${e.value !== undefined ? ` value=${JSON.stringify(clampText(e.value, 160))}` : ""}`;
    case "key":
      return `${at} KEY ${e.key || e.code || "?"}${sel}`;
    case "submit":
      return `${at} SUBMIT${sel}`;
    case "console":
      return `${at} CONSOLE ${e.level || "log"}${sel} ${clampText(e.text, 300)}`;
    case "network":
      return `${at} NET ${e.method || "GET"} ${e.status !== undefined ? e.status : (e.error || "")} ${e.url || ""}${e.durationMs !== undefined ? ` (${e.durationMs}ms)` : ""}`;
    case "error":
      return `${at} ERROR ${e.summary ? e.summary + " " : ""}${clampText(e.text, 300)}`;
    case "scroll":
      return `${at} SCROLL (${e.x || 0},${e.y || 0})`;
    case "dom":
      return `${at} DOM ${(e.changes || [e.summary || ""]).join("; ")}`;
    default:
      return `${at} ${String(e.type || "EVENT").toUpperCase()}${sel}${e.summary ? " " + e.summary : e.text ? ` "${e.text}"` : ""}`;
  }
}

function recordingLines(events, maxLines) {
  const list = Array.isArray(events) ? events : [];
  const start = Number(list[0] && list[0].t) || 0;
  const lines = [];
  for (const e of list) {
    if (lines.length >= maxLines) break;
    const line = eventLine(e, start);
    if (line) lines.push(line);
  }
  if (list.length > lines.length) lines.push(`... ${list.length - lines.length} more events`);
  return lines;
}

function head(rec) {
  const when = rec.createdAt ? new Date(rec.createdAt).toLocaleString() : "unknown time";
  const dur = rec.durationMs ? ` (${Math.round(rec.durationMs / 1000)}s)` : "";
  const analysis = clampText(rec.analysis, 2500).trim();
  const note = clampText(rec.description, 1200).trim();
  const lines = [
    `=== RECORDED USER INTERACTION SAMPLE: ${rec.site} ===`,
    `Page: ${rec.title || ""} | ${rec.url || ""}`,
    `Recorded: ${when}${dur} | events: ${rec.eventCount || (rec.events || []).length || 0}${rec.capped ? " (capped)" : ""}`,
  ];
  if (rec.screenshot) lines.push(`Screenshot file: ${rec.screenshot}`);
  if (analysis) lines.push(`Agent analysis: ${analysis}`);
  if (note) lines.push(`User note: ${note}`);
  if (!analysis && !note) lines.push("Analysis: (no analysis yet)");
  return lines;
}

export function formatRecordingSample(rec, maxChars = MAX_ONE_SAMPLE_CHARS) {
  if (!rec) return "";
  const lines = head(rec);
  lines.push("Observed interaction steps:");
  const budget = Math.max(800, maxChars - lines.join("\n").length);
  const steps = recordingLines(rec.events, 400);
  let text = lines.join("\n");
  for (const line of steps) {
    if (text.length + line.length + 1 > budget) {
      text += "\n... sample truncated";
      break;
    }
    text += "\n" + line;
  }
  return text;
}

export function formatRecordingForAnalysis(rec, maxChars = 12000) {
  if (!rec) return "";
  const lines = [
    `Site: ${rec.site}`,
    `Page: ${rec.title || ""} ${rec.url || ""}`,
    `Started: ${rec.startedAt ? new Date(rec.startedAt).toISOString() : "unknown"}`,
    `Duration: ${Math.round((rec.durationMs || 0) / 1000)}s`,
    `Events: ${(rec.events || []).length}${rec.capped ? " (capped)" : ""}`,
  ];
  if (rec.screenshot) lines.push(`Screenshot file: ${rec.screenshot}`);
  if (rec.description) lines.push(`User note: ${clampText(rec.description, 2000)}`);
  if (rec.analysis) lines.push(`Previous analysis: ${clampText(rec.analysis, 2000)}`);
  lines.push("Event log:");
  let text = lines.join("\n");
  for (const line of recordingLines(rec.events, 800)) {
    if (text.length + line.length + 1 > maxChars) {
      text += "\n... log truncated";
      break;
    }
    text += "\n" + line;
  }
  return text;
}

export async function promptSamplesForUrl(url) {
  const site = siteFromUrl(url);
  if (!site) return "";
  const list = (await listRecordings({ site })).filter((r) => r.enabled && r.status !== "recording");
  if (!list.length) return "";
  const blocks = [];
  let total = 0;
  for (const meta of list) {
    if (total >= MAX_SAMPLE_CHARS) break;
    const rec = await getRecording(meta.id);
    if (!rec) continue;
    const block = formatRecordingSample(rec, Math.min(MAX_ONE_SAMPLE_CHARS, MAX_SAMPLE_CHARS - total));
    if (!block) continue;
    blocks.push(block);
    total += block.length;
  }
  if (!blocks.length) return "";
  return blocks.join("\n\n");
}

export async function recordingsForSite(url) {
  return await listRecordings({ site: siteFromUrl(url) });
}
