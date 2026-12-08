import { getConfig, getApiKey } from "./store.js";
import { log } from "./logger.js";

function cleanBase(url) {
  return (url || "").replace(/\/+$/, "");
}

export function buildToolSchema(tools) {
  return tools.map((t) => ({
    type: "function",
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters || { type: "object", properties: {}, additionalProperties: false },
    },
  }));
}

async function post(path, body, signal) {
  const cfg = await getConfig();
  const key = String(await getApiKey() || "").trim();
  const base = cleanBase(cfg.baseUrl);
  const headers = {
    "Content-Type": "application/json",
  };
  if (key) headers["Authorization"] = `Bearer ${key}`;
  const url = `${base}${path}`;
  await log("info", "api", "POST " + url, {
    model: body.model,
    keyPresent: !!key,
    keyPrefix: key ? key.slice(0, 8) + "…" : null,
    authHeader: !!headers.Authorization,
    temperature: body.temperature,
    topP: body.top_p,
    tools: body.tools ? body.tools.length : 0,
  });
  let res;
  try {
    res = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal,
    });
  } catch (e) {
    await log("error", "api", "Fetch failed", { error: e.message, name: e.name });
    throw new Error(`API fetch failed: ${e.name}: ${e.message}`);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    let detail = text.slice(0, 1500);
    try {
      const j = JSON.parse(text);
      detail = j.error?.message || j.message || detail;
    } catch {}
    await log("error", "api", `HTTP ${res.status} ${detail}`, {
      status: res.status,
      statusText: res.statusText,
      body: text.slice(0, 3000),
      keyPresent: !!key,
      url,
    });
    const hint = res.status === 401
      ? key
        ? " (key was sent — verify it is valid and not expired)"
        : " (no API key found in Settings — add your API key)"
      : "";
    let retryAfterMs = 0;
    const raHeader = res.headers.get("retry-after");
    if (raHeader) {
      const n = Number(raHeader);
      if (Number.isFinite(n)) retryAfterMs = Math.max(0, n * 1000);
      else {
        const at = Date.parse(raHeader);
        if (!Number.isNaN(at)) retryAfterMs = Math.max(0, at - Date.now());
      }
    }
    const err = new Error(`API HTTP ${res.status}: ${detail}${hint}`);
    err.status = res.status;
    err.retryAfterMs = retryAfterMs;
    throw err;
  }
  await log("info", "api", `HTTP ${res.status} OK — streaming`, { status: res.status });
  return res;
}

const API_429_BASE_MS = 1000;
const API_429_STEP_MS = 1000;
const API_429_MAX_MS = 120000;
const API_MIN_INTERVAL_MS = 2000;

let nextAllowedAt = 0;

function abortError() {
  const err = new Error("Aborted");
  err.name = "AbortError";
  return err;
}

function sleepMs(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(abortError());
    const finish = () => { if (signal) signal.removeEventListener("abort", onAbort); };
    const t = setTimeout(() => { finish(); resolve(); }, Math.max(0, ms));
    const onAbort = () => { clearTimeout(t); finish(); reject(abortError()); };
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
    t.unref && t.unref();
  });
}

async function acquireSlot(signal) {
  const wait = nextAllowedAt - Date.now();
  if (wait > 0) await sleepMs(wait, signal);
  nextAllowedAt = Date.now() + API_MIN_INTERVAL_MS;
}

async function postWithRetry(path, body, signal) {
  let attempt = 0;
  for (;;) {
    await acquireSlot(signal);
    try {
      return await post(path, body, signal);
    } catch (e) {
      const status = Number(e.status) || 0;
      if (status !== 429 && status !== 503) throw e;
      // Linear backoff: +1s each retry (1s, 2s, 3s, …), no cooldown/failure.
      const linear = API_429_BASE_MS + attempt * API_429_STEP_MS;
      const baseWait = Math.min(API_429_MAX_MS, Math.max(linear, Number(e.retryAfterMs) || 0));
      const jitter = Math.floor(Math.random() * 500);
      const wait = baseWait + jitter;
      nextAllowedAt = Math.max(nextAllowedAt, Date.now() + wait);
      const secs = Math.ceil(baseWait / 1000);
      await log("warn", "api", `HTTP ${status} — retrying in ${secs}s (attempt ${attempt + 1})`, { delay: wait, retryAfterMs: e.retryAfterMs || 0, attempt });
      try { chrome.runtime.sendMessage({ type: "api-429-retry", seconds: secs }); } catch {}
      attempt++;
    }
  }
}

function parseSSE(buffer, onEvent) {
  const lines = buffer.split("\n");
  let rest = lines.pop() || "";
  for (const raw of lines) {
    const line = raw.trim();
    if (!line.startsWith("data:")) continue;
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") continue;
    try {
      onEvent(JSON.parse(data));
    } catch {}
  }
  return rest;
}

function textOf(value) {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object") {
          if (typeof part.text === "string") return part.text;
          if (part.text && typeof part.text.value === "string") return part.text.value;
        }
        return "";
      })
      .join("");
  }
  if (value && typeof value === "object" && typeof value.text === "string") return value.text;
  return "";
}

export async function chat({ messages, tools, onDelta, onReasoning, signal, maxTokens }) {
  const cfg = await getConfig();
  const effort = cfg.reasoningEffort || "none";
  const body = {
    model: cfg.model,
    messages,
    temperature: cfg.temperature,
    top_p: cfg.topP ?? 0.95,
    reasoning_effort: effort,
    max_tokens: Number(maxTokens) > 0 ? Number(maxTokens) : cfg.maxTokens,
    stream: true,
  };
  if (effort === "none") {
    body.chat_template_kwargs = { enable_thinking: false };
  }
  if (tools && tools.length) body.tools = buildToolSchema(tools);
  const res = await postWithRetry("/chat/completions", body, signal);
  if (!res.body) {
    const j = await res.json();
    return j.choices?.[0]?.message || {};
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const toolCalls = new Map();
  let content = "";
  let reasoning = "";
  let finishReason = null;
  let inThink = false;
  let thinkBuf = "";
  let chunkCount = 0;
  let usage = null;
  let streamError = null;
  let sawDeltaContent = false;
  let firstSample = null;
  const visible = (raw) => {
    let out = "";
    for (const ch of raw) {
      if (inThink) {
        thinkBuf += ch;
        if (thinkBuf.endsWith("</think>")) { inThink = false; thinkBuf = ""; }
      } else if (ch === "<") {
        thinkBuf = ch;
      } else if (thinkBuf) {
        const combined = thinkBuf + ch;
        if (combined.startsWith("<think>")) { inThink = true; thinkBuf = ""; }
        else { out += combined; thinkBuf = ""; }
      } else {
        out += ch;
      }
    }
    return out;
  };
  const addToolCalls = (list) => {
    for (const tc of list || []) {
      if (!tc || typeof tc !== "object") continue;
      const idx = tc.index ?? 0;
      const cur = toolCalls.get(idx) || { id: "", type: "function", function: { name: "", arguments: "" } };
      if (tc.id) cur.id += tc.id;
      if (tc.type) cur.type = tc.type;
      if (tc.function?.name) cur.function.name += tc.function.name;
      if (tc.function?.arguments) cur.function.arguments += tc.function.arguments;
      toolCalls.set(idx, cur);
    }
  };
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    buffer = parseSSE(buffer, (chunk) => {
      chunkCount++;
      if (!firstSample && chunk && Object.keys(chunk).length) {
        firstSample = JSON.stringify(chunk).slice(0, 900);
      }
      if (chunk?.error) {
        streamError = chunk.error;
        return;
      }
      if (chunk?.usage) usage = chunk.usage;
      const choice = chunk?.choices?.[0];
      if (choice?.usage) usage = choice.usage;
      const fr = choice?.finish_reason || chunk?.finish_reason;
      if (fr) finishReason = fr;
      const delta = choice?.delta || {};
      const rawReason = textOf(delta.reasoning_content);
      if (rawReason) {
        reasoning += rawReason;
        if (onReasoning) onReasoning(rawReason);
      }
      const rawContent = textOf(delta.content);
      if (rawContent) {
        const text = visible(rawContent);
        if (text) {
          sawDeltaContent = true;
          content += text;
          if (onDelta) onDelta(text);
        }
      }
      if (delta.tool_calls?.length) addToolCalls(delta.tool_calls);
      const fallbackMessage = choice?.message;
      if (fallbackMessage) {
        const full = textOf(fallbackMessage.content);
        if (full && !sawDeltaContent && !content) {
          const text = visible(full);
          if (text) {
            content += text;
            if (onDelta) onDelta(text);
          }
        }
        if (fallbackMessage.tool_calls?.length) addToolCalls(fallbackMessage.tool_calls);
      }
      const legacy = textOf(choice?.text);
      if (legacy && !sawDeltaContent && !content) {
        const text = visible(legacy);
        if (text) {
          content += text;
          if (onDelta) onDelta(text);
        }
      }
    });
  }
  if (thinkBuf && !inThink) {
    content += thinkBuf;
    thinkBuf = "";
  }
  if (streamError) {
    const detail = typeof streamError === "string" ? streamError : JSON.stringify(streamError);
    await log("error", "api", "Stream error payload", { error: detail.slice(0, 1000), chunks: chunkCount });
    throw new Error(`API stream error: ${detail.slice(0, 500)}`);
  }
  await log("info", "api", "Stream complete", {
    finishReason,
    chunks: chunkCount,
    contentLen: content.length,
    reasoningLen: reasoning.length,
    toolCallCount: toolCalls.size,
    usage,
    sample: firstSample,
  });
  const message = { role: "assistant", content: content || null };
  if (toolCalls.size) {
    message.tool_calls = [...toolCalls.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, v]) => v);
  }
  return { message, finishReason, reasoning, usage, chunkCount };
}

const MAX_SUMMARY_CHARS = 24000;

export async function summarize(messages, previousSummary, signal) {
  const cfg = await getConfig();
  const transcript = messages
    .map((m) => {
      let text = m.content;
      if (Array.isArray(text)) text = text.filter((p) => p && p.type === "text").map((p) => p.text).join(" ");
      if (m.image || (Array.isArray(m.content) && m.content.some((p) => p && p.type === "image_url"))) text = `${text || ""}\n[screenshot image present]`;
      if (m.tool_calls) {
        const calls = m.tool_calls.map((t) => {
          const name = t.function?.name || t.name || "";
          let args = t.function?.arguments || "";
          if (args && args.length > 240) args = args.slice(0, 240) + "…";
          return `${name}(${args})`;
        }).join(", ");
        text += `\n[tool calls: ${calls}]`;
      }
      if (m.role === "tool") text = `TOOL ${m.name || ""}: ${text}`;
      return `${m.role.toUpperCase()}: ${String(text || "").slice(0, 1500)}`;
    })
    .join("\n\n");
  const prev = previousSummary ? String(previousSummary).slice(0, MAX_SUMMARY_CHARS) : "";
  const prompt =
    (prev ? `Previous summary:\n${prev}\n\n` : "") +
    "Summarize the conversation so a new context can continue the work without repeating past effort. " +
    "Keep: user goals, decisions, conclusions, important facts, exact URLs, file/symbol names, selectors, coordinates, FEN/positions, and pending tasks. " +
    "Also record a 'TRIED' section: actions/moves/probes already attempted and whether they WORKED or FAILED (with brief reason), so they are not repeated. " +
    "Record 'CURRENT STATE': what is known about the current page/board and what remains unknown. " +
    "Clearly label anything the agent claimed but did NOT verify as UNCONFIRMED. " +
    "Keep the whole summary under 4000 words.\n\nCONVERSATION:\n" +
    transcript.slice(-40000);
  const cfgTimeout = cfg.requestTimeoutMs;
  const controller = signal ? null : new AbortController();
  const timer = controller ? setTimeout(() => controller.abort(), Math.min(cfgTimeout, 60000)) : null;
  try {
    const result = await chat({
      messages: [
        { role: "system", content: "You compress agent session history. Return only the summary." },
        { role: "user", content: prompt },
      ],
      tools: null,
      signal: signal || controller.signal,
    });
    const out = String(result.message?.content || "");
    if (!out.trim()) return prev;
    return out.length > MAX_SUMMARY_CHARS ? out.slice(0, MAX_SUMMARY_CHARS) + "\n…[summary truncated]" : out;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function timeoutSignal(ms) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  ctrl.cleanup = () => clearTimeout(timer);
  return ctrl;
}
