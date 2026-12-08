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
  reasoningEffort: "none",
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
  // Endpoint and model are fixed for this build and are never user-editable.
  cache.config.baseUrl = DEFAULT_CONFIG.baseUrl;
  cache.config.model = DEFAULT_CONFIG.model;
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
