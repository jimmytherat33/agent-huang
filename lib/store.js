const KEY = "cca_state_v1";
const SCHEDULED_KEY = "cca_scheduled_v1";
const DEFAULT_CONFIG = {
  baseUrl: "https://integrate.api.nvidia.com/v1",
  apiKey: "",
  model: "nvidia/nemotron-3.5-super-vl-120b-a12b",
  maxContextMessages: 224,
  maxToolRounds: 260,
  contextWindow: 0,
  requestTimeoutMs: 180000,
  temperature: 0.6,
  topP: 0.95,
  frequencyPenalty: 0.3,
  presencePenalty: 0.2,
  reasoningEffort: "",
  maxTokens: 8192,
  maxLoopAttempts: 12,
  bridgeEnabled: false,
  bridgeUrl: "http://127.0.0.1:8765",
  cfgVersion: 4,
};

export const MAX_MEMORY_CHARS = 8000;

export function guessContextWindowInfo(model) {
  const m = String(model || "").toLowerCase();
  if (/gemini/.test(m)) return { tokens: 1000000, known: true };
  if (/claude/.test(m)) return { tokens: 200000, known: true };
  if (/gpt-4\.1|gpt-4o|gpt-4-turbo|o3|o4/.test(m)) return { tokens: 128000, known: true };
  if (/nemotron/.test(m)) return { tokens: 131072, known: true };
  if (/qwen|llama|deepseek|mistral|mixtral|command-r/.test(m)) return { tokens: 131072, known: false };
  if (/phi|gemma/.test(m)) return { tokens: 32768, known: false };
  return { tokens: 131072, known: false };
}

export function guessContextWindow(model) {
  return guessContextWindowInfo(model).tokens;
}

export async function effectiveContextWindow(cfg) {
  const c = cfg || await getConfig();
  const info = guessContextWindowInfo(c.model);
  const n = Number(c.contextWindow);
  if (n > 0) {
    // A configured window larger than a known model's real limit would
    // postpone compaction past the provider limit and overflow the request.
    if (info.known && n > info.tokens) return info.tokens;
    return n;
  }
  return info.tokens;
}

export { KEY, SCHEDULED_KEY };

let cache = null;

export async function invalidateState() {
  cache = null;
}

export function defaultConfig() {
  return { ...DEFAULT_CONFIG };
}

export async function loadState() {
  if (cache) return cache;
  const got = await chrome.storage.local.get(KEY);
  cache = got[KEY] || {
    config: defaultConfig(),
    sessions: {},
    order: [],
    activeId: null,
  };
  if (!cache.config) cache.config = defaultConfig();
  cache.config = { ...defaultConfig(), ...cache.config };
  if (Number(cache.config.cfgVersion || 1) < 3) {
    cache.config.maxContextMessages = DEFAULT_CONFIG.maxContextMessages;
    cache.config.maxToolRounds = DEFAULT_CONFIG.maxToolRounds;
    cache.config.contextWindow = DEFAULT_CONFIG.contextWindow;
    cache.config.maxLoopAttempts = DEFAULT_CONFIG.maxLoopAttempts;
    if (!cache.config.maxTokens || Number(cache.config.maxTokens) <= 4096) {
      cache.config.maxTokens = DEFAULT_CONFIG.maxTokens;
    }
    cache.config.cfgVersion = 3;
  }
  if (Number(cache.config.cfgVersion || 1) < 4) {
    if (Number(cache.config.contextWindow) === 512000) cache.config.contextWindow = 0;
    cache.config.cfgVersion = 4;
  }
  if (!cache.sessions) cache.sessions = {};
  if (!cache.order) cache.order = [];
  return cache;
}

export async function saveState() {
  if (!cache) return;
  await chrome.storage.local.set({ [KEY]: cache });
}

export async function getConfig() {
  return (await loadState()).config;
}

export async function setConfig(patch) {
  const s = await loadState();
  s.config = { ...s.config, ...patch };
  await saveState();
  return s.config;
}

function newId() {
  return "s_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 7);
}

export function blankSession(id, title) {
  return {
    id,
    title: title || "New session",
    createdAt: Date.now(),
    updatedAt: Date.now(),
    messages: [],
    summary: "",
    summaryThrough: 0,
    memory: "",
    memoryThrough: 0,
    memoryHistory: [],
    memoryUpdatedAt: 0,
    memorySource: "",
    status: "idle",
    error: "",
    skills: [],
  };
}

export async function newSession(title) {
  const s = await loadState();
  const id = newId();
  const session = blankSession(id, title);
  s.sessions[id] = session;
  s.order.unshift(id);
  s.activeId = id;
  await saveState();
  return session;
}

export async function ensureActive() {
  const s = await loadState();
  if (s.activeId && s.sessions[s.activeId]) return s.sessions[s.activeId];
  if (s.order.length && s.sessions[s.order[0]]) {
    s.activeId = s.order[0];
    await saveState();
    return s.sessions[s.activeId];
  }
  return newSession("Session 1");
}

export async function setActive(id) {
  const s = await loadState();
  if (!s.sessions[id]) return null;
  s.activeId = id;
  s.order = [id, ...s.order.filter((x) => x !== id)];
  await saveState();
  return s.sessions[id];
}

export async function getSession(id) {
  return (await loadState()).sessions[id] || null;
}

export async function activeSession() {
  return ensureActive();
}

export async function listSessions() {
  const s = await loadState();
  return s.order
    .map((id) => s.sessions[id])
    .filter(Boolean)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((x) => {
      const firstUser = x.messages.find((m) => m.role === "user" && String(m.content || "").trim());
      const preview = String(firstUser ? firstUser.content : (x.summary || x.memory || ""))
        .replace(/\s+/g, " ").trim().slice(0, 90);
      const title = String(x.title || "").trim();
      const defaultTitle = !title || title === "New session" || /^Session \d+$/.test(title);
      return {
        id: x.id,
        title: defaultTitle && preview ? preview : (title || "Untitled session"),
        preview,
        updatedAt: x.updatedAt,
        messageCount: x.messages.length,
        status: x.status,
      };
    });
}

export async function updateSession(id, patch) {
  const s = await loadState();
  const session = s.sessions[id];
  if (!session) return null;
  Object.assign(session, patch, { updatedAt: Date.now() });
  await saveState();
  return session;
}

export async function appendMessage(id, message) {
  const s = await loadState();
  const session = s.sessions[id];
  if (!session) return null;
  session.messages.push({ ...message, ts: Date.now() });
  session.updatedAt = Date.now();
  const defaultTitle = !session.title || session.title === "New session" || /^Session \d+$/.test(session.title);
  if (defaultTitle && message.role === "user" && session.messages.filter((m) => m.role === "user").length === 1) {
    session.title = String(message.content || "Session").replace(/\s+/g, " ").trim().slice(0, 60) || "Session";
  }
  await saveState();
  return session.messages[session.messages.length - 1];
}

export async function patchLastMessage(id, patch) {
  const s = await loadState();
  const session = s.sessions[id];
  if (!session || !session.messages.length) return null;
  Object.assign(session.messages[session.messages.length - 1], patch);
  session.updatedAt = Date.now();
  await saveState();
  return session.messages[session.messages.length - 1];
}

export async function deleteSession(id) {
  const s = await loadState();
  const session = s.sessions[id];
  if (session) await archiveSessionFiles(id, session.title);
  delete s.sessions[id];
  s.order = s.order.filter((x) => x !== id);
  if (s.activeId === id) s.activeId = s.order[0] || null;
  await saveState();
  try { await chrome.storage.local.remove(archiveKey(id)); } catch (e) {}
}

export async function getSessionSkillIds(id) {
  const s = await loadState();
  const session = s.sessions[id];
  if (!session) return null;
  if (session.skills === undefined || session.skills === null) return null;
  return Array.isArray(session.skills) ? session.skills.map(String) : [];
}

export async function setSessionSkillIds(id, ids) {
  const s = await loadState();
  const session = s.sessions[id];
  if (!session) return null;
  session.skills = Array.isArray(ids) ? ids.map(String) : null;
  session.updatedAt = Date.now();
  await saveState();
  return session.skills;
}

export async function resolveSessionSkills(id) {
  const all = await listSkills();
  const s = await loadState();
  const session = s.sessions[id];
  if (!session) return all;
  if (session.skills === undefined || session.skills === null) return all;
  const wanted = new Set((session.skills || []).map(String));
  return all.filter((x) => wanted.has(x.id));
}

export async function clearMessages(id) {
  const s = await loadState();
  const session = s.sessions[id];
  if (!session) return;
  session.messages = [];
  session.summary = "";
  session.summaryThrough = 0;
  session.memory = "";
  session.memoryThrough = 0;
  session.memoryHistory = [];
  session.memoryUpdatedAt = 0;
  session.updatedAt = Date.now();
  await saveState();
  await clearArchive(id);
}

const MEMORY_KEY = "cca_global_memory_v1";
const MEMORY_HISTORY_LIMIT = 10;
const ARCHIVE_PREFIX = "cca_archive_v1:";
const ARCHIVE_MAX_CHARS = 4000000;
const ARCHIVE_MAX_ITEMS = 4000;

function normalizeMemoryHistory(list) {
  if (!Array.isArray(list)) return [];
  return list
    .map((h) => ({
      content: String((h && h.content) || "").slice(0, MAX_MEMORY_CHARS),
      updatedAt: Number(h && h.updatedAt) || 0,
      source: String((h && h.source) || ""),
    }))
    .filter((h) => h.content.trim())
    .slice(0, MEMORY_HISTORY_LIMIT);
}

export async function getGlobalMemory() {
  const got = await chrome.storage.local.get(MEMORY_KEY);
  const rec = got[MEMORY_KEY];
  if (!rec) return { content: "", updatedAt: 0, source: "", history: [] };
  if (typeof rec === "string") {
    return { content: String(rec).slice(0, MAX_MEMORY_CHARS), updatedAt: 0, source: "", history: [] };
  }
  return {
    content: String(rec.content || "").slice(0, MAX_MEMORY_CHARS),
    updatedAt: Number(rec.updatedAt) || 0,
    source: String(rec.source || ""),
    history: normalizeMemoryHistory(rec.history),
  };
}

export async function setGlobalMemory(content, opts = {}) {
  const text = String(content || "").slice(0, MAX_MEMORY_CHARS);
  const prev = await getGlobalMemory();
  let history = normalizeMemoryHistory(prev.history);
  if (!opts.skipHistory && prev.content && prev.content !== text) {
    history.unshift({
      content: prev.content,
      updatedAt: prev.updatedAt || Date.now(),
      source: prev.source || "",
    });
    history = history.slice(0, MEMORY_HISTORY_LIMIT);
  }
  const rec = {
    content: text,
    updatedAt: Date.now(),
    source: String(opts.source || "agent"),
    history,
  };
  await chrome.storage.local.set({ [MEMORY_KEY]: rec });
  return rec;
}

// Session memory writes go through here so every change is snapshot into a
// bounded history. The panel can restore the previous version, and an undo flip
// restores the current version again (each write is itself snapshotted).
export async function writeSessionMemory(id, content, opts = {}) {
  const s = await loadState();
  const session = s.sessions[id];
  if (!session) return null;
  const text = String(content || "").slice(0, MAX_MEMORY_CHARS);
  const prev = String(session.memory || "");
  let history = normalizeMemoryHistory(session.memoryHistory);
  if (!opts.skipHistory && prev && prev !== text) {
    history.unshift({
      content: prev,
      updatedAt: Number(session.memoryUpdatedAt) || Number(session.updatedAt) || Date.now(),
      source: String(session.memorySource || ""),
    });
    history = history.slice(0, MEMORY_HISTORY_LIMIT);
  }
  session.memory = text;
  session.memoryHistory = history;
  session.memoryUpdatedAt = Date.now();
  session.memorySource = String(opts.source || "agent");
  session.memoryThrough = opts.memoryThrough != null
    ? Math.max(0, Number(opts.memoryThrough) || 0)
    : session.messages.length;
  session.updatedAt = Date.now();
  await saveState();
  return session;
}

function archiveKey(sessionId) {
  return ARCHIVE_PREFIX + String(sessionId || "");
}

function messageText(m) {
  let text = m && m.content;
  if (Array.isArray(text)) text = text.filter((p) => p && p.type === "text").map((p) => p.text).join(" ");
  text = String(text || "");
  if (m && Array.isArray(m.tool_calls)) {
    text += "\n" + m.tool_calls
      .map((tc) => `${tc.function?.name || tc.name || ""}(${tc.function?.arguments || ""})`)
      .join(" ");
  }
  return text.trim();
}

export async function appendArchive(sessionId, messages) {
  if (!sessionId || !Array.isArray(messages) || !messages.length) return { added: 0 };
  const key = archiveKey(sessionId);
  const got = await chrome.storage.local.get(key);
  const rec = got[key] || { nextIndex: 0, items: [], chars: 0 };
  const items = Array.isArray(rec.items) ? rec.items : [];
  let chars = Number(rec.chars) || items.reduce((n, x) => n + String(x.content || "").length, 0);
  let nextIndex = Number(rec.nextIndex) || items.length;
  let added = 0;
  for (const m of messages) {
    if (!m) continue;
    const text = messageText(m);
    if (!text) continue;
    if (chars + text.length > ARCHIVE_MAX_CHARS) break;
    items.push({
      i: nextIndex++,
      role: String(m.role || ""),
      name: String(m.name || ""),
      tool_call_id: m.tool_call_id ? String(m.tool_call_id) : "",
      content: text,
      ts: Number(m.ts) || 0,
    });
    chars += text.length;
    added++;
  }
  if (!added) return { added: 0, total: items.length };
  rec.items = items.slice(-ARCHIVE_MAX_ITEMS);
  rec.nextIndex = nextIndex;
  rec.chars = rec.items.reduce((n, x) => n + String(x.content || "").length, 0);
  rec.updatedAt = Date.now();
  await chrome.storage.local.set({ [key]: rec });
  return { added, total: rec.items.length };
}

export async function listArchive(sessionId) {
  if (!sessionId) return [];
  const key = archiveKey(sessionId);
  const got = await chrome.storage.local.get(key);
  const rec = got[key];
  return Array.isArray(rec && rec.items) ? rec.items : [];
}

export async function clearArchive(sessionId) {
  if (!sessionId) return;
  await chrome.storage.local.set({ [archiveKey(sessionId)]: { nextIndex: 0, items: [], chars: 0 } });
}

export async function readArchivedMessage(sessionId, index) {
  const items = await listArchive(sessionId);
  const item = items.find((x) => Number(x.i) === Number(index));
  return item || null;
}

const RECALL_STOP = new Set([
  "the", "a", "an", "and", "or", "of", "to", "in", "on", "at", "is", "it", "this", "that",
  "for", "with", "from", "by", "as", "be", "are", "was", "were", "i", "you", "we", "my",
  "your", "our", "message", "messages", "true", "false", "null", "undefined", "please",
]);

// Split identifiers into searchable parts so "launch_code", "DeployTarget" and
// "ZEBRA-42" match natural queries like "launch code", "deploy target" and
// "zebra 42" instead of requiring one exact opaque token.
function recallTokenize(text) {
  const spaced = String(text || "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase();
  return spaced.match(/[a-z0-9]+/g) || [];
}

function recallTerms(query) {
  const raw = recallTokenize(query);
  const meaningful = raw.filter((t) => !RECALL_STOP.has(t) && (t.length > 1 || /^\d+$/.test(t)));
  return meaningful.length ? [...new Set(meaningful)] : [...new Set(raw)];
}

function makeSnippet(text, terms, phrase) {
  const low = String(text || "").toLowerCase();
  let at = phrase ? low.indexOf(phrase) : -1;
  if (at === -1) {
    for (const term of terms) {
      at = low.indexOf(term);
      if (at !== -1) break;
    }
  }
  if (at === -1) at = 0;
  const start = Math.max(0, at - 160);
  const end = Math.min(text.length, at + 320);
  return (start ? "…" : "") + String(text).slice(start, end).replace(/\s+/g, " ") + (end < text.length ? "…" : "");
}

export async function recall(sessionId, query, opts = {}) {
  const session = sessionId ? await getSession(sessionId) : null;
  const terms = recallTerms(query);
  const phrase = String(query || "").toLowerCase().replace(/\s+/g, " ").trim();
  if (!terms.length) return [];
  const sources = opts.sources ? new Set(opts.sources) : null;
  const want = (src) => !sources || sources.has(src);
  const docs = [];
  const push = (source, i, role, name, text, weight) => {
    const body = String(text || "").trim();
    if (!body) return;
    docs.push({ source, i, role, name, text: body, weight });
  };
  if (want("memory")) {
    const global = await getGlobalMemory();
    if (global.content) push("global-memory", -3, "system", "global-memory", global.content, 3.2);
    if (session && session.memory) push("memory", -2, "system", "memory", session.memory, 3);
  }
  if (want("summary") && session && session.summary) push("summary", -1, "system", "summary", session.summary, 2);
  const wantMessages = want("messages");
  const wantArchive = want("archive");
  const archiveItems = wantArchive ? await listArchive(sessionId) : [];
  if (wantMessages && session) {
    // Compacted messages live verbatim in the archive; searching both would
    // return duplicates. Keep the live-tail scan only when there is no archive
    // yet (legacy sessions compacted before archiving existed).
    const through = archiveItems.length ? (Number(session.summaryThrough) || 0) : 0;
    session.messages.forEach((m, i) => {
      if (i < through) return;
      push("message", i, m.role || "", m.name || "", messageText(m), 1);
    });
  }
  if (wantArchive) {
    for (const item of archiveItems) push("archive", Number(item.i), item.role || "", item.name || "", item.content, 1.15);
  }
  if (!docs.length) return [];

  const k1 = 1.2;
  const b = 0.75;
  const termSet = new Set(terms);
  const lengths = docs.map((d) => Math.max(1, recallTokenize(d.text).length));
  const avgdl = lengths.reduce((n, x) => n + x, 0) / lengths.length || 1;
  const df = new Map();
  const tokenized = docs.map((d) => {
    const counts = new Map();
    for (const tok of recallTokenize(d.text)) {
      if (!termSet.has(tok)) continue;
      counts.set(tok, (counts.get(tok) || 0) + 1);
    }
    for (const tok of counts.keys()) df.set(tok, (df.get(tok) || 0) + 1);
    return counts;
  });
  const N = docs.length;
  const results = [];
  docs.forEach((d, idx) => {
    let score = 0;
    for (const [term, tf] of tokenized[idx]) {
      const idf = Math.log(1 + (N - df.get(term) + 0.5) / (df.get(term) + 0.5));
      score += idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + b * (lengths[idx] / avgdl)))) * d.weight;
    }
    if (phrase && terms.length > 1 && d.text.toLowerCase().includes(phrase)) score += 2.5 * d.weight;
    if (score <= 0) return;
    results.push({
      source: d.source,
      i: d.i,
      role: d.role,
      name: d.name,
      score: Math.round(score * 100) / 100,
      snippet: makeSnippet(d.text, terms, phrase),
      chars: d.text.length,
    });
  });
  results.sort((a, b2) => b2.score - a.score || (b2.i - a.i));
  const seen = new Set();
  const unique = [];
  for (const hit of results) {
    const key = hit.source + "|" + hit.i + "|" + hit.snippet;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(hit);
  }
  return unique.slice(0, Math.max(1, Math.min(50, Number(opts.limit) || 8)));
}


export async function getApiKey() {
  return (await getConfig()).apiKey;
}

export async function setApiKey(key) {
  return setConfig({ apiKey: key });
}

const SKILLS_KEY = "cca_skills_v1";

function normalizeSkill(s) {
  const name = String(s?.name || "").trim();
  if (!name) return null;
  return {
    id: String(s.id || "sk_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 7)),
    name: name.slice(0, 120),
    notes: String(s.notes || "").slice(0, 40000),
    createdAt: Number(s.createdAt || Date.now()),
    updatedAt: Number(s.updatedAt || Date.now()),
  };
}

export async function listSkills() {
  const got = await chrome.storage.local.get(SKILLS_KEY);
  const arr = Array.isArray(got[SKILLS_KEY]) ? got[SKILLS_KEY] : [];
  return arr.map(normalizeSkill).filter(Boolean).sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function saveSkill(skill) {
  const skills = await listSkills();
  const norm = normalizeSkill(skill);
  if (!norm) throw new Error("Skill needs a name");
  const idx = skills.findIndex((x) => x.id === norm.id);
  if (idx >= 0) {
    norm.createdAt = skills[idx].createdAt || norm.createdAt;
    skills[idx] = norm;
  } else {
    skills.push(norm);
  }
  await chrome.storage.local.set({ [SKILLS_KEY]: skills });
  return norm;
}

export async function deleteSkill(id) {
  const skills = await listSkills();
  const next = skills.filter((x) => x.id !== id);
  await chrome.storage.local.set({ [SKILLS_KEY]: next });
  return next.length;
}

export async function importSkills(list) {
  const arr = Array.isArray(list) ? list : [];
  const current = await listSkills();
  const byName = new Map(current.map((s) => [s.name.toLowerCase(), s]));
  let added = 0;
  let updated = 0;
  for (const raw of arr) {
    const norm = normalizeSkill(raw);
    if (!norm) continue;
    const existing = byName.get(norm.name.toLowerCase());
    if (existing) {
      norm.id = existing.id;
      norm.createdAt = existing.createdAt || norm.createdAt;
      byName.set(norm.name.toLowerCase(), norm);
      updated++;
    } else {
      byName.set(norm.name.toLowerCase(), norm);
      added++;
    }
  }
  const merged = Array.from(byName.values());
  await chrome.storage.local.set({ [SKILLS_KEY]: merged });
  return { added, updated, total: merged.length };
}

export async function exportSkills() {
  return await listSkills();
}

const TOOLS_KEY = "cca_user_tools_v1";

function normalizeUserTool(tool) {
  const rawName = String(tool?.name || "").trim();
  const name = rawName.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 64);
  if (!name) return null;
  const parameters = tool?.parameters && typeof tool.parameters === "object" && !Array.isArray(tool.parameters)
    ? tool.parameters
    : { type: "object", properties: {} };
  return {
    id: String(tool.id || "ut_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 7)),
    name,
    description: String(tool.description || "").slice(0, 4000),
    parameters,
    kind: tool.kind === "page" ? "page" : "sandbox",
    code: String(tool.code || "").slice(0, 200000),
    createdAt: Number(tool.createdAt || Date.now()),
    updatedAt: Number(tool.updatedAt || Date.now()),
  };
}

export async function listUserTools() {
  const got = await chrome.storage.local.get(TOOLS_KEY);
  const arr = Array.isArray(got[TOOLS_KEY]) ? got[TOOLS_KEY] : [];
  return arr.map(normalizeUserTool).filter(Boolean).sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function saveUserTool(tool) {
  const tools = await listUserTools();
  const norm = normalizeUserTool(tool);
  if (!norm) throw new Error("Tool needs a name");
  const idx = tools.findIndex((x) => x.id === norm.id || x.name === norm.name);
  if (idx >= 0) {
    norm.id = tools[idx].id;
    norm.createdAt = tools[idx].createdAt || norm.createdAt;
    tools[idx] = norm;
  } else {
    tools.push(norm);
  }
  await chrome.storage.local.set({ [TOOLS_KEY]: tools });
  return norm;
}

export async function deleteUserTool(nameOrId) {
  const key = String(nameOrId || "").trim().toLowerCase();
  const tools = await listUserTools();
  const next = tools.filter((x) => x.id !== nameOrId && x.name !== key);
  await chrome.storage.local.set({ [TOOLS_KEY]: next });
  return { removed: tools.length - next.length, total: next.length };
}

const SCRIPTS_KEY = "cca_scripts_v1";

export async function listUserScripts() {
  const got = await chrome.storage.local.get(SCRIPTS_KEY);
  return Array.isArray(got[SCRIPTS_KEY]) ? got[SCRIPTS_KEY] : [];
}

export async function saveUserScript(script = {}) {
  const scripts = await listUserScripts();
  const now = Date.now();
  const id = script.id || ("us_" + now.toString(36) + "_" + Math.random().toString(36).slice(2, 7));
  const idx = scripts.findIndex((s) => s.id === id);
  const prev = idx >= 0 ? scripts[idx] : {};
  const meta = { name: "", matches: [], excludeMatches: [], runAt: "", allFrames: undefined };
  const metaBlock = String(script.code ?? prev.code ?? "").match(/\/\/\s*==UserScript==([\s\S]*?)\/\/\s*==\/UserScript==/);
  if (metaBlock) {
    for (const line of metaBlock[1].split(/\r?\n/)) {
      const m = line.match(/^\s*\/\/\s*@(\S+)\s*(.*)$/);
      if (!m) continue;
      const key = m[1].toLowerCase();
      const val = m[2].trim();
      if (!val && key !== "noframes") continue;
      if (key === "name") meta.name = val;
      else if (key === "match" || (key === "include" && /^https?:\/\/|^(\*|https?|file|ftp):\/\//i.test(val))) meta.matches.push(val);
      else if (key === "exclude") meta.excludeMatches.push(val);
      else if (key === "noframes") meta.allFrames = false;
      else if (key === "run-at") meta.runAt = val === "document-start" ? "document_start" : (val === "document-end" ? "document_end" : "document_idle");
    }
  }
  const rawMatches = script.matches ?? (meta.matches.length ? meta.matches : (prev.matches ?? ["<all_urls>"]));
  const matches = (Array.isArray(rawMatches) ? rawMatches : String(rawMatches).split(/[\s,]+/))
    .map((m) => String(m).trim()).filter(Boolean);
  const rawExcludes = script.excludeMatches ?? (meta.excludeMatches.length ? meta.excludeMatches : (prev.excludeMatches ?? []));
  const excludeMatches = (Array.isArray(rawExcludes) ? rawExcludes : String(rawExcludes).split(/[\s,]+/))
    .map((m) => String(m).trim()).filter(Boolean);
  const stripMetaBlocks = (text) => {
    let out = String(text || "");
    const block = /\/\/[^\S\r\n]*==UserScript==[\s\S]*?\/\/[^\S\r\n]*==\/UserScript==[^\S\r\n]*\r?\n?/;
    let prevText;
    do {
      prevText = out;
      out = out.replace(/^\s*(?:\/\/[^\S\r\n]*==UserScript==[\s\S]*?\/\/[^\S\r\n]*==\/UserScript==[^\S\r\n]*\r?\n?)+/, "");
      if (block.test(out)) out = out.replace(block, "");
    } while (out !== prevText);
    return out;
  };
  const rec = {
    ...prev,
    ...script,
    id,
    name: String(script.name ?? (meta.name || prev.name) ?? "User script").trim() || "User script",
    code: stripMetaBlocks(script.code ?? prev.code ?? ""),
    matches: matches.length ? matches : ["<all_urls>"],
    excludeMatches,
    allFrames: script.allFrames ?? (meta.allFrames ?? prev.allFrames ?? true),
    world: script.world === "ISOLATED" ? "ISOLATED" : (script.world === "MAIN" ? "MAIN" : (prev.world || "MAIN")),
    runAt: ["document_start", "document_end", "document_idle"].includes(script.runAt) ? script.runAt : (meta.runAt || prev.runAt || "document_idle"),
    enabled: script.enabled ?? prev.enabled ?? true,
    createdAt: prev.createdAt || now,
    updatedAt: now,
    lastRunAt: prev.lastRunAt || null,
    lastError: prev.lastError || "",
  };
  if (idx >= 0) scripts[idx] = rec; else scripts.unshift(rec);
  await chrome.storage.local.set({ [SCRIPTS_KEY]: scripts });
  return rec;
}

export async function deleteUserScript(id) {
  const scripts = await listUserScripts();
  const next = scripts.filter((s) => s.id !== id);
  await chrome.storage.local.set({ [SCRIPTS_KEY]: next });
  return { deleted: scripts.length !== next.length, total: next.length };
}

export async function setUserScriptEnabled(id, enabled) {
  const scripts = await listUserScripts();
  const idx = scripts.findIndex((s) => s.id === id);
  if (idx < 0) return null;
  scripts[idx] = { ...scripts[idx], enabled: !!enabled, updatedAt: Date.now() };
  await chrome.storage.local.set({ [SCRIPTS_KEY]: scripts });
  return scripts[idx];
}

const FILE_PREFIX = "cca_agent_file_v1:";
const FILE_INDEX_PREFIX = "cca_agent_file_index_v1:";
const FILE_ARCHIVE_KEY = "cca_agent_file_archive_v1";
const FILE_MAX_CHARS = 8000000;

function fileScope(sessionId) {
  return String(sessionId || "global");
}
function fileKey(scope, name) {
  return FILE_PREFIX + scope + ":" + name;
}
function fileIndexKey(scope) {
  return FILE_INDEX_PREFIX + scope;
}
function cleanFileName(name) {
  const n = String(name || "").replace(/[\u0000-\u001f]/g, " ").trim();
  if (!n) throw new Error("name is required");
  if (n.length > 200) throw new Error("name is too long (max 200)");
  return n;
}
async function getFileIndex(scope) {
  const got = await chrome.storage.local.get(fileIndexKey(scope));
  return got[fileIndexKey(scope)] || {};
}
async function saveFileIndex(scope, index) {
  await chrome.storage.local.set({ [fileIndexKey(scope)]: index });
}

export async function saveAgentFile(sessionId, opts = {}) {
  const scope = fileScope(sessionId);
  const name = cleanFileName(opts.name);
  const mode = opts.mode === "append" ? "append" : "overwrite";
  const index = await getFileIndex(scope);
  const prevMeta = index[name];
  const key = fileKey(scope, name);
  let content = String(opts.content ?? "");
  if (mode === "append") {
    const stamp = new Date().toISOString();
    content = (opts.stamp === false ? "" : `==== session ${scope} ${stamp} ====\n`) + content;
  }
  if (mode === "append" && prevMeta) {
    const got = await chrome.storage.local.get(key);
    const prev = got[key];
    const prevText = prev && prev.content ? String(prev.content) : "";
    content = prevText + (prevText && !prevText.endsWith("\n") ? "\n" : "") + content;
  }
  if (content.length > FILE_MAX_CHARS) {
    throw new Error(`file is too large (${content.length} chars; max ${FILE_MAX_CHARS})`);
  }
  const now = Date.now();
  const rec = {
    name,
    content,
    contentType: String(opts.contentType || "text/plain"),
    tags: Array.isArray(opts.tags) ? opts.tags.map(String).slice(0, 20) : (prevMeta?.tags || []),
    createdAt: prevMeta?.createdAt || now,
    updatedAt: now,
  };
  index[name] = {
    name,
    contentType: rec.contentType,
    tags: rec.tags,
    chars: content.length,
    createdAt: rec.createdAt,
    updatedAt: now,
  };
  await chrome.storage.local.set({ [key]: rec, [fileIndexKey(scope)]: index });
  return { saved: true, name, chars: content.length, existed: !!prevMeta, mode, updatedAt: now };
}

export async function readAgentFile(sessionId, name) {
  const scope = fileScope(sessionId);
  const clean = cleanFileName(name);
  const key = fileKey(scope, clean);
  const got = await chrome.storage.local.get(key);
  return got[key] || null;
}

export async function listAgentFiles(sessionId, opts = {}) {
  const scope = fileScope(sessionId);
  const index = await getFileIndex(scope);
  const prefix = String(opts.prefix || "").toLowerCase();
  const tag = String(opts.tag || "").toLowerCase();
  return Object.values(index)
    .filter((f) => (!prefix || f.name.toLowerCase().startsWith(prefix)))
    .filter((f) => (!tag || (f.tags || []).some((t) => String(t).toLowerCase() === tag)))
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

export async function searchAgentFiles(sessionId, query, maxResults = 20) {
  const scope = fileScope(sessionId);
  const q = String(query || "").trim().toLowerCase();
  if (!q) throw new Error("query is required");
  const index = await getFileIndex(scope);
  const names = Object.keys(index);
  if (!names.length) return [];
  const keys = names.map((n) => fileKey(scope, n));
  const got = await chrome.storage.local.get(keys);
  const out = [];
  for (const name of names) {
    const rec = got[fileKey(scope, name)];
    if (!rec) continue;
    const text = String(rec.content || "");
    const at = text.toLowerCase().indexOf(q);
    if (at === -1) continue;
    const start = Math.max(0, at - 120);
    const end = Math.min(text.length, at + q.length + 180);
    out.push({
      name,
      updatedAt: rec.updatedAt,
      snippet: (start ? "…" : "") + text.slice(start, end).replace(/\s+/g, " ") + (end < text.length ? "…" : ""),
    });
    if (out.length >= Math.max(1, Math.min(50, Number(maxResults) || 20))) break;
  }
  return out;
}

export async function deleteAgentFile(sessionId, name) {
  const scope = fileScope(sessionId);
  const clean = cleanFileName(name);
  const index = await getFileIndex(scope);
  const existed = !!index[clean];
  delete index[clean];
  await chrome.storage.local.remove(fileKey(scope, clean));
  await saveFileIndex(scope, index);
  return { deleted: existed, name: clean };
}

async function getArchiveMeta() {
  const got = await chrome.storage.local.get(FILE_ARCHIVE_KEY);
  return got[FILE_ARCHIVE_KEY] || {};
}
async function saveArchiveMeta(meta) {
  await chrome.storage.local.set({ [FILE_ARCHIVE_KEY]: meta });
}
async function archiveSessionFiles(scope, title) {
  const index = await getFileIndex(scope);
  if (!Object.keys(index).length) return false;
  const meta = await getArchiveMeta();
  meta[scope] = { title: title || "Deleted session", deletedAt: Date.now() };
  await saveArchiveMeta(meta);
  return true;
}
export async function listArchivedFileScopes() {
  const meta = await getArchiveMeta();
  const all = await chrome.storage.local.get(null);
  const out = [];
  for (const [key, index] of Object.entries(all)) {
    if (!key.startsWith(FILE_INDEX_PREFIX)) continue;
    const scope = key.slice(FILE_INDEX_PREFIX.length);
    if (scope === "global") continue;
    const files = Object.values(index || {});
    if (!files.length) continue;
    out.push({
      scope,
      title: meta[scope]?.title || "Deleted session",
      deletedAt: meta[scope]?.deletedAt || 0,
      files: files.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)),
    });
  }
  return out.sort((a, b) => (b.deletedAt || 0) - (a.deletedAt || 0));
}
export async function restoreArchivedFile(scope, name, targetSessionId) {
  const rec = await readAgentFile(scope, name);
  if (!rec) throw new Error("file not found: " + name);
  return await saveAgentFile(targetSessionId, {
    name: rec.name,
    content: rec.content,
    contentType: rec.contentType,
    tags: [...(rec.tags || []), "restored"],
    mode: "overwrite",
  });
}
export async function deleteArchivedFile(scope, name) {
  const res = await deleteAgentFile(scope, name);
  const index = await getFileIndex(scope);
  if (!Object.keys(index).length) {
    const meta = await getArchiveMeta();
    if (meta[scope]) {
      delete meta[scope];
      await saveArchiveMeta(meta);
    }
  }
  return res;
}

export async function migrateFilesToGlobal() {
  const all = await chrome.storage.local.get(null);
  const globalIndexKey = fileIndexKey("global");
  const globalIndex = all[globalIndexKey] || {};
  const toSet = {};
  const toRemove = [];
  for (const [key, index] of Object.entries(all)) {
    if (!key.startsWith(FILE_INDEX_PREFIX) || key === globalIndexKey) continue;
    const scope = key.slice(FILE_INDEX_PREFIX.length);
    let changed = false;
    for (const [name, meta] of Object.entries(index || {})) {
      const recKey = fileKey(scope, name);
      const rec = all[recKey];
      if (!rec) continue;
      let target = name;
      const existing = toSet[fileKey("global", target)] || all[fileKey("global", target)];
      if (existing) {
        if (String(existing.content) === String(rec.content)) {
          delete index[name];
          toRemove.push(recKey);
          changed = true;
          continue;
        }
        const dot = name.lastIndexOf(".");
        const base = dot > 0 ? name.slice(0, dot) : name;
        const ext = dot > 0 ? name.slice(dot) : "";
        const suffix = scope.slice(-6);
        target = `${base} (${suffix})${ext}`;
        let i = 2;
        while (globalIndex[target] || toSet[fileKey("global", target)]) target = `${base} (${suffix}-${i++})${ext}`;
      }
      const tags = [...new Set([...(meta.tags || []).map(String), "shared"])];
      globalIndex[target] = { ...meta, name: target, tags };
      toSet[fileKey("global", target)] = { ...rec, name: target, tags };
      delete index[name];
      toRemove.push(recKey);
      changed = true;
    }
    if (changed) toSet[key] = index;
  }
  if (Object.keys(toSet).length) {
    toSet[globalIndexKey] = globalIndex;
    await chrome.storage.local.set(toSet);
  }
  if (toRemove.length) await chrome.storage.local.remove(toRemove);
  return { migrated: toRemove.length };
}