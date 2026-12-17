const $ = (id) => document.getElementById(id);
const KEY = "cca_state_v1";
const fields = ["provider", "baseUrl", "apiKey", "model", "maxContextMessages", "maxToolRounds", "contextWindow", "maxTokens", "temperature", "topP", "frequencyPenalty", "presencePenalty", "reasoningEffort", "maxLoopAttempts", "requestTimeoutMs", "bridgeUrl"];
const numbers = new Set(["maxContextMessages", "maxToolRounds", "contextWindow", "maxTokens", "temperature", "topP", "frequencyPenalty", "presencePenalty", "maxLoopAttempts", "requestTimeoutMs"]);

const DEFAULT_CONFIG = {
  provider: "nvidia",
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
  availableModels: [],
  modelsFetchedAt: 0,
  providerKeys: {},
  providerModels: {},
  providerModelsAt: {},
  cfgVersion: 4,
};

let currentConfig = {};
let draftKeys = {};
let lastProvider = "nvidia";

function maskKey(k) {
  if (!k) return "(none)";
  if (k.length <= 10) return k.slice(0, 3) + "…";
  return k.slice(0, 8) + "…" + k.slice(-4) + " (len " + k.length + ")";
}

function providerOption() {
  return $("provider").selectedOptions[0] || null;
}

function inferProviderFromUrl(url) {
  const clean = String(url || "").replace(/\/+$/, "");
  const hit = Array.from($("provider").options).find((o) => o.dataset.url && o.dataset.url.replace(/\/+$/, "") === clean);
  return hit ? hit.value : "custom";
}

function updateProviderHint() {
  const opt = providerOption();
  $("provider-hint").textContent = opt ? (opt.dataset.hint || "") : "";
}

function renderModelOptions(models, selected) {
  const sel = $("model-select");
  sel.innerHTML = "";
  const list = Array.isArray(models) ? models : [];
  if (!list.length) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "(refresh to load models)";
    sel.appendChild(opt);
    return;
  }
  for (const id of list) {
    const opt = document.createElement("option");
    opt.value = id;
    opt.textContent = id;
    sel.appendChild(opt);
  }
  if (selected && list.includes(selected)) sel.value = selected;
}

function show(c) {
  const cfg = { ...DEFAULT_CONFIG, ...(c || {}) };
  for (const f of fields) if (cfg[f] !== undefined) $(f).value = cfg[f];
  const selOpt = providerOption();
  if (!selOpt || !selOpt.dataset.url || selOpt.dataset.url.replace(/\/+$/, "") !== String($("baseUrl").value || "").replace(/\/+$/, "")) {
    $("provider").value = inferProviderFromUrl($("baseUrl").value);
  }
  updateProviderHint();
  currentConfig = cfg;
  const prov = $("provider").value || "nvidia";
  lastProvider = prov;
  draftKeys = { ...(cfg.providerKeys || {}) };
  if (!draftKeys[prov] && cfg.apiKey && prov === (cfg.provider || prov)) draftKeys[prov] = cfg.apiKey;
  $("apiKey").value = draftKeys[prov] || "";
  $("key-status").textContent = "Stored key for " + prov + ": " + maskKey($("apiKey").value);
  const modelList = (cfg.providerModels && cfg.providerModels[prov]) ||
    (prov === cfg.provider && Array.isArray(cfg.availableModels) ? cfg.availableModels : []);
  if (!cfg.model || modelList.includes(cfg.model)) $("model").value = "";
  $("bridgeEnabled").checked = !!cfg.bridgeEnabled;
  renderModelOptions(modelList, cfg.model);
}

async function readState() {
  const got = await chrome.storage.local.get(KEY);
  const s = got[KEY] || {};
  s.config = { ...DEFAULT_CONFIG, ...(s.config || {}) };
  if (Number(s.config.cfgVersion || 1) < 4) {
    if (Number(s.config.contextWindow) === 512000) s.config.contextWindow = 0;
    s.config.cfgVersion = 4;
  }
  if (!s.sessions) s.sessions = {};
  if (!s.order) s.order = [];
  return s;
}

async function writeState(s) {
  await chrome.storage.local.set({ [KEY]: s });
}

async function load() {
  const s = await readState();
  show(s.config);
  const prov = $("provider").value;
  const at = (s.config.providerModelsAt && s.config.providerModelsAt[prov]) ||
    (prov === s.config.provider ? s.config.modelsFetchedAt : 0);
  const stale = !at || Date.now() - Number(at) > 86400000;
  if (stale) refreshModels().catch(() => {});
}

async function save(patch) {
  const s = await readState();
  s.config = { ...s.config, ...patch };
  await writeState(s);
  show(s.config);
}

async function refreshModels() {
  const status = $("models-status");
  const s = await readState();
  const cfg = s.config;
  const prov = $("provider").value || "nvidia";
  const key = String($("apiKey").value || "").trim();
  const base = String($("baseUrl").value || cfg.baseUrl || "").replace(/\/+$/, "");
  const manual = $("model").value.trim();
  status.textContent = "Loading models…";
  try {
    const headers = key ? { Authorization: "Bearer " + key } : {};
    const res = await fetch(base + "/models", { headers });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const data = await res.json();
    const ids = (data.data || data.models || []).map((m) => String(m.id || m.name || m)).filter(Boolean).sort();
    const old = (cfg.providerModels && cfg.providerModels[prov]) || [];
    const fresh = ids.filter((id) => !old.includes(id));
    await save({
      provider: prov,
      baseUrl: base,
      providerModels: { ...(cfg.providerModels || {}), [prov]: ids },
      providerModelsAt: { ...(cfg.providerModelsAt || {}), [prov]: Date.now() },
      providerKeys: { ...draftKeys, [prov]: key },
      apiKey: key,
    });
    $("model").value = manual;
    renderModelOptions(ids, manual || $("model-select").value);
    if (!old.length) status.textContent = "Loaded " + ids.length + " models.";
    else if (fresh.length) status.textContent = fresh.length + " new model(s): " + fresh.slice(0, 6).join(", ") + (fresh.length > 6 ? "…" : "");
    else status.textContent = "No new models (" + ids.length + " total).";
  } catch (e) {
    status.textContent = "Could not load models: " + e.message;
  }
}

$("refresh-models").addEventListener("click", () => refreshModels());
$("model-select").addEventListener("change", () => { $("model").value = ""; });
$("provider").addEventListener("change", () => {
  const opt = providerOption();
  draftKeys[lastProvider] = $("apiKey").value.trim();
  lastProvider = $("provider").value || "nvidia";
  $("apiKey").value = draftKeys[lastProvider] || "";
  $("key-status").textContent = "Stored key for " + lastProvider + ": " + maskKey($("apiKey").value);
  $("model").value = "";
  if (opt && opt.value !== "custom" && opt.dataset.url) $("baseUrl").value = opt.dataset.url;
  updateProviderHint();
  renderModelOptions(((currentConfig.providerModels || {})[lastProvider]) || [], "");
  $("models-status").textContent = "Provider changed - showing cached models; click Refresh models for the latest list.";
});
$("baseUrl").addEventListener("input", () => {
  $("provider").value = inferProviderFromUrl($("baseUrl").value);
  updateProviderHint();
});

$("save").addEventListener("click", async () => {
  const patch = {};
  for (const f of fields) {
    let v = $(f).value;
    if (typeof v === "string") v = v.trim();
    patch[f] = numbers.has(f) ? Number(v) : v;
  }
  if (!String(patch.model || "").trim()) {
    const picked = $("model-select").value;
    if (picked) patch.model = picked;
    else delete patch.model;
  }
  const prov = $("provider").value || "nvidia";
  patch.providerKeys = { ...draftKeys, [prov]: String($("apiKey").value || "").trim() };
  patch.apiKey = String($("apiKey").value || "").trim();
  patch.bridgeEnabled = $("bridgeEnabled").checked;
  try {
    await save(patch);
    $("saved").textContent = "Saved";
    $("saved").style.color = "#9be111";
    setTimeout(() => ($("saved").textContent = ""), 3000);
  } catch (e) {
    $("saved").textContent = "Save failed: " + e.message;
    $("saved").style.color = "#ff6b6b";
  }
});

$("reset").addEventListener("click", async () => {
  try {
    await save({ ...DEFAULT_CONFIG });
    $("saved").textContent = "Reset to defaults";
    $("saved").style.color = "#9be111";
    setTimeout(() => ($("saved").textContent = ""), 2000);
  } catch (e) {
    $("saved").textContent = "Reset failed: " + e.message;
    $("saved").style.color = "#ff6b6b";
  }
});

$("test").addEventListener("click", async () => {
  const out = $("test-result");
  out.style.color = "#9fb0d8";
  out.textContent = "Testing…";
  try {
    const s = await readState();
    const cfg = s.config;
    const key = String(cfg.apiKey || "").trim();
    const base = String(cfg.baseUrl || "").replace(/\/+$/, "");
    const auth = key ? { Authorization: `Bearer ${key}` } : {};
    const result = { keyPresent: !!key };
    try {
      const res = await fetch(base + "/models", { headers: auth });
      result.modelsStatus = res.status;
      await res.text();
    } catch (e) {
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
      result.chatStatus = probe.status;
      result.chatOk = probe.ok;
      result.chatBody = (await probe.text()).slice(0, 1500);
    } catch (e) {
      result.chatError = e.message;
    }
    const lines = [];
    lines.push("Key: " + (result.keyPresent ? "present" : "MISSING"));
    lines.push("Endpoint: " + (result.modelsStatus || result.modelsError || "?"));
    lines.push("Chat probe: " + (result.chatStatus || result.chatError || "?") + (result.chatOk ? " ✓ OK" : " ✗"));
    if (!result.chatOk) lines.push("  " + String(result.chatBody || result.chatError || "").slice(0, 400));
    out.textContent = lines.join("\n");
    out.style.color = result.chatOk ? "#9be111" : "#ffb454";
  } catch (e) {
    out.textContent = "Test failed: " + e.message;
    out.style.color = "#ff6b6b";
  }
});

load().catch((e) => {
  $("key-status").textContent = "Failed to load config: " + e.message;
});

$("build-tag").textContent = "options.js build 2026-12-09 (white-label)";
