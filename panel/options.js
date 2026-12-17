const $ = (id) => document.getElementById(id);
const KEY = "cca_state_v1";
const fields = ["baseUrl", "apiKey", "model", "maxContextMessages", "maxToolRounds", "contextWindow", "maxTokens", "temperature", "topP", "frequencyPenalty", "presencePenalty", "reasoningEffort", "maxLoopAttempts", "requestTimeoutMs", "bridgeUrl"];
const numbers = new Set(["maxContextMessages", "maxToolRounds", "contextWindow", "maxTokens", "temperature", "topP", "frequencyPenalty", "presencePenalty", "maxLoopAttempts", "requestTimeoutMs"]);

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

function maskKey(k) {
  if (!k) return "(none)";
  if (k.length <= 10) return k.slice(0, 3) + "…";
  return k.slice(0, 8) + "…" + k.slice(-4) + " (len " + k.length + ")";
}

function show(c) {
  const cfg = { ...DEFAULT_CONFIG, ...(c || {}) };
  for (const f of fields) if (cfg[f] !== undefined) $(f).value = cfg[f];
  $("bridgeEnabled").checked = !!cfg.bridgeEnabled;
  $("key-status").textContent = "Stored key: " + maskKey(cfg.apiKey);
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
}

async function save(patch) {
  const s = await readState();
  s.config = { ...s.config, ...patch };
  await writeState(s);
  show(s.config);
}

$("save").addEventListener("click", async () => {
  const patch = {};
  for (const f of fields) {
    let v = $(f).value;
    if (typeof v === "string") v = v.trim();
    patch[f] = numbers.has(f) ? Number(v) : v;
  }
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
