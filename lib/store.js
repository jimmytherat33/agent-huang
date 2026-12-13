const KEY = "cca_state_v1";
const SCHEDULED_KEY = "cca_scheduled_v1";
const DEFAULT_CONFIG = {
  baseUrl: "https://integrate.api.nvidia.com/v1",
  apiKey: "",
  model: "nvidia/nemotron-3.5-super-vl-120b-a12b",
  maxContextMessages: 224,
  maxToolRounds: 260,
  contextWindow: 512000,
  requestTimeoutMs: 180000,
  temperature: 0.6,
  topP: 0.95,
  frequencyPenalty: 0.3,
  presencePenalty: 0.2,
  reasoningEffort: "",
  maxTokens: 8192,
  maxLoopAttempts: 232,
  cfgVersion: 3,
};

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
    .map((x) => ({
      id: x.id,
      title: x.title,
      updatedAt: x.updatedAt,
      messageCount: x.messages.length,
      status: x.status,
    }));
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
  if (!session.title && message.role === "user" && session.messages.filter((m) => m.role === "user").length === 1) {
    session.title = String(message.content || "Session").slice(0, 60);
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
  session.updatedAt = Date.now();
  await saveState();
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
  const rawMatches = script.matches ?? prev.matches ?? ["<all_urls>"];
  const matches = (Array.isArray(rawMatches) ? rawMatches : String(rawMatches).split(/[\s,]+/))
    .map((m) => String(m).trim()).filter(Boolean);
  const rawExcludes = script.excludeMatches ?? prev.excludeMatches ?? [];
  const excludeMatches = (Array.isArray(rawExcludes) ? rawExcludes : String(rawExcludes).split(/[\s,]+/))
    .map((m) => String(m).trim()).filter(Boolean);
  const rec = {
    ...prev,
    ...script,
    id,
    name: String(script.name ?? prev.name ?? "User script").trim() || "User script",
    code: String(script.code ?? prev.code ?? ""),
    matches: matches.length ? matches : ["<all_urls>"],
    excludeMatches,
    allFrames: script.allFrames ?? prev.allFrames ?? true,
    world: script.world === "ISOLATED" ? "ISOLATED" : (script.world === "MAIN" ? "MAIN" : (prev.world || "MAIN")),
    runAt: ["document_start", "document_end", "document_idle"].includes(script.runAt) ? script.runAt : (prev.runAt || "document_idle"),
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
    content = `==== session ${scope} ${stamp} ====\n` + content;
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