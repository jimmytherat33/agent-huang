import { getConfig, getApiKey, MAX_MEMORY_CHARS } from "./store.js";
import { log } from "./logger.js";

function cleanBase(url) {
  return (url || "").replace(/\/+$/, "");
}

// Detect runaway repetition ("Actually... Actually... Actually...") while the
// response is still streaming, so we can cut it off instead of burning the
// entire output budget (and the user's eyes) on the same sentence repeated.
function sentenceRepeatMax(text) {
  const parts = String(text || "")
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter((s) => s.length >= 12);
  if (parts.length < 4) return 0;
  const counts = new Map();
  let max = 0;
  for (const s of parts) {
    const key = s.slice(0, 90).toLowerCase();
    const n = (counts.get(key) || 0) + 1;
    counts.set(key, n);
    if (n > max) max = n;
  }
  return max;
}

function wordRunRepeatMax(text) {
  const words = String(text || "").toLowerCase().match(/[a-z']+/g) || [];
  if (words.length < 24) return 0;
  const counts = new Map();
  let max = 0;
  for (let i = 0; i + 2 < words.length; i++) {
    const key = words[i] + " " + words[i + 1] + " " + words[i + 2];
    const n = (counts.get(key) || 0) + 1;
    counts.set(key, n);
    if (n > max) max = n;
  }
  return max;
}

function hasRunawayRepetition(text) {
  const t = String(text || "");
  if (t.length < 400) return false;
  return sentenceRepeatMax(t) >= 6 || wordRunRepeatMax(t) >= 12;
}

function trimInlineDataUrls(text) {
  return String(text ?? "").replace(/data:([a-z]+\/[a-z0-9.+-]+);base64,[A-Za-z0-9+/=]{200,}/gi, (m, mime) => `[${mime} data omitted: ${m.length} chars]`);
}

function trimMessageContent(content) {
  if (typeof content === "string") return trimInlineDataUrls(content);
  if (!Array.isArray(content)) return content;
  return content.map((part) => {
    if (!part || typeof part !== "object") return typeof part === "string" ? trimInlineDataUrls(part) : part;
    if (part.type === "image_url") return part;
    if (typeof part.text === "string") return { ...part, text: trimInlineDataUrls(part.text) };
    return part;
  });
}

function stripImageParts(messages) {
  let removed = 0;
  const out = (messages || []).map((m) => {
    if (!m || typeof m !== "object" || !Array.isArray(m.content)) return m;
    const content = [];
    for (const part of m.content) {
      const type = part && typeof part === "object" ? String(part.type || "") : "";
      if (type === "image_url" || type === "input_image" || (type && type.includes("image"))) {
        removed++;
        content.push({ type: "text", text: "[image omitted: provider rejected image input]" });
      } else {
        content.push(part);
      }
    }
    return removed ? { ...m, content } : m;
  });
  return { messages: out, removed };
}

function sanitizeToolCallMessages(messages) {
  return (messages || []).map((m) => {
    if (!m || !Array.isArray(m.tool_calls)) return m;
    let changed = false;
    const tool_calls = m.tool_calls.map((tc) => {
      const raw = tc && tc.function ? tc.function.arguments : undefined;
      try {
        JSON.parse(raw || "{}");
        return tc;
      } catch (e) {
        changed = true;
        return {
          ...tc,
          function: {
            ...(tc.function || {}),
            arguments: JSON.stringify({
              error: "Invalid/truncated tool arguments were dropped before sending",
              preview: String(raw || "").slice(0, 300),
            }),
          },
        };
      }
    });
    return changed ? { ...m, tool_calls } : m;
  });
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
    if (res.status === 503 && /content safety/i.test(detail)) imageRejectedUntil = Date.now() + 600000;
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
const API_503_MAX_RETRIES = 3;
const API_MIN_INTERVAL_MS = 2000;

let nextAllowedAt = 0;
let imageRejectedUntil = 0;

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
      const retryable = status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
      if (!retryable) throw e;
      if (status === 503 && /content safety/i.test(String(e.message || "")) && attempt >= 1) {
        const err = new Error("The provider rejected image/content safety screening (HTTP 503). Retrying without images.");
        err.status = 503;
        err.contentSafety = true;
        throw err;
      }
      // Linear backoff: +1s each retry (1s, 2s, 3s, …), no cooldown/failure.
      const linear = API_429_BASE_MS + attempt * API_429_STEP_MS;
      const baseWait = Math.min(API_429_MAX_MS, Math.max(linear, Number(e.retryAfterMs) || 0));
      const jitter = Math.floor(Math.random() * 500);
      const wait = baseWait + jitter;
      nextAllowedAt = Math.max(nextAllowedAt, Date.now() + wait);
      const secs = Math.ceil(baseWait / 1000);
      await log("warn", "api", `HTTP ${status} — retrying in ${secs}s (attempt ${attempt + 1})`, { delay: wait, retryAfterMs: e.retryAfterMs || 0, attempt });
      try { chrome.runtime.sendMessage({ type: "api-retry", status, seconds: secs }); } catch {}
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

export async function chat({ messages, tools, onDelta, onReasoning, signal, maxTokens, temperature }) {
  const cfg = await getConfig();
  const effort = String(cfg.reasoningEffort || "").trim();
  const body = {
    model: cfg.model,
    messages: sanitizeToolCallMessages(messages).map((m) => (m && typeof m === "object" ? { ...m, content: trimMessageContent(m.content) } : m)),
    temperature: temperature !== undefined ? temperature : cfg.temperature,
    top_p: cfg.topP ?? 0.95,
    max_tokens: Number(maxTokens) > 0 ? Number(maxTokens) : cfg.maxTokens,
    stream: true,
  };
  if (effort) body.reasoning_effort = effort;
  if (effort === "none") {
    body.chat_template_kwargs = { enable_thinking: false };
  }
  // Repetition dampening. These OpenAI-compatible params are supported by the
  // NVIDIA NIM endpoint and most others; only sent when positive so providers
  // that dislike them are unaffected at the default of 0.
  const freqPenalty = Number(cfg.frequencyPenalty);
  const presPenalty = Number(cfg.presencePenalty);
  if (Number.isFinite(freqPenalty) && freqPenalty > 0) body.frequency_penalty = freqPenalty;
  if (Number.isFinite(presPenalty) && presPenalty > 0) body.presence_penalty = presPenalty;
  if (tools && tools.length) body.tools = buildToolSchema(tools);
  let imagesStripped = false;
  if (Date.now() < imageRejectedUntil) {
    const stripped = stripImageParts(body.messages);
    if (stripped.removed) {
      imagesStripped = true;
      body.messages = stripped.messages.concat([{
        role: "user",
        content: "[harness] The provider rejected image input recently. Do NOT call screenshot or capture_image in this turn; use download:true or text/DOM tools instead.",
      }]);
      await log("warn", "api", "Stripped images after a recent provider rejection", { removed: stripped.removed });
    }
  }
  let res;
  let lastErr = null;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      res = await postWithRetry("/chat/completions", body, signal);
      lastErr = null;
      break;
    } catch (e) {
      lastErr = e;
      if (e && e.contentSafety && !imagesStripped) {
        const stripped = stripImageParts(body.messages);
        if (stripped.removed) {
          imagesStripped = true;
          body.messages = stripped.messages.concat([{
            role: "user",
            content: "[harness] The provider rejected image input (HTTP 503). Images were removed. Do NOT call screenshot or capture_image again in this turn; use download:true or text/DOM tools instead.",
          }]);
          await log("warn", "api", "Provider rejected images; retrying text-only", { removed: stripped.removed });
          continue;
        }
      }
      if (Number(e.status) !== 400) throw e;
      const msg = String(e.message || "");
      const param = ["presence_penalty", "frequency_penalty", "reasoning_effort", "chat_template_kwargs", "temperature", "top_p"]
        .find((k) => msg.includes(k));
      if (!param || body[param] === undefined) throw e;
      delete body[param];
      if (param === "reasoning_effort") delete body.chat_template_kwargs;
      await log("warn", "api", "Retrying without unsupported parameter", { param });
    }
  }
  if (lastErr) throw lastErr;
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
  let degenerate = false;
  let lastRepCheck = 0;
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
    // Cut off degenerate repetition as soon as it is unmistakable. We keep the
    // partial content (and any tool calls already streamed) so the agent loop
    // can see what happened and stop cleanly.
    if (!degenerate && content.length - lastRepCheck > 400) {
      lastRepCheck = content.length;
      if (hasRunawayRepetition(content)) {
        degenerate = true;
        finishReason = finishReason || "repetition";
        try { await reader.cancel(); } catch (e) {}
        break;
      }
    }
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
  await log("info", "api", degenerate ? "Stream cut short (degenerate repetition)" : "Stream complete", {
    finishReason,
    chunks: chunkCount,
    contentLen: content.length,
    reasoningLen: reasoning.length,
    toolCallCount: toolCalls.size,
    usage,
    sample: firstSample,
    degenerate,
  });
  const message = { role: "assistant", content: content || null };
  if (toolCalls.size) {
    message.tool_calls = [...toolCalls.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, v]) => v);
  }
  return { message, finishReason, reasoning, usage, chunkCount, degenerate };
}

const MAX_SUMMARY_CHARS = 24000;
const SUMMARY_CHUNK_CHARS = 30000;
const SUMMARY_MAX_CALLS = 8;

const SECRET_PATTERNS = [
  /\bnvapi-[A-Za-z0-9_-]{10,}\b/g,
  /\bsk-[A-Za-z0-9_-]{16,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+\/-]{12,}/gi,
  /\b(?:api[_-]?key|password|passwd|secret|token)\s*[:=]\s*["']?[^\s"']{6,}/gi,
];

// Auto-generated memory is long-lived and shared, so never persist obvious
// credentials that happened to appear in a page or tool result.
export function redactSecrets(text) {
  let out = String(text || "");
  for (const re of SECRET_PATTERNS) {
    out = out.replace(re, (match) => {
      const eq = match.search(/[:=]/);
      return eq !== -1 ? match.slice(0, eq + 1) + " [redacted]" : "[redacted secret]";
    });
  }
  return out;
}

function buildTranscript(messages, opts = {}) {
  const maxText = Math.max(200, Number(opts.maxText) || 1500);
  const maxArgs = Math.max(60, Number(opts.maxArgs) || 240);
  return (messages || [])
    .map((m) => {
      if (!m) return "";
      let text = m.content;
      if (Array.isArray(text)) text = text.filter((p) => p && p.type === "text").map((p) => p.text).join(" ");
      if (m.image || (Array.isArray(m.content) && m.content.some((p) => p && p.type === "image_url"))) text = `${text || ""}\n[screenshot image present]`;
      if (m.tool_calls) {
        const calls = m.tool_calls.map((t) => {
          const name = t.function?.name || t.name || "";
          let args = t.function?.arguments || "";
          if (args && args.length > maxArgs) args = String(args).slice(0, maxArgs) + "…";
          return `${name}(${args})`;
        }).join(", ");
        text += `\n[tool calls: ${calls}]`;
      }
      if (m.role === "tool") text = `TOOL ${m.name || ""}: ${text}`;
      return `${String(m.role || "message").toUpperCase()}: ${String(text || "").slice(0, maxText)}`;
    })
    .filter(Boolean)
    .join("\n\n");
}

function capSummary(text, max = MAX_SUMMARY_CHARS) {
  const clean = String(text || "").trim();
  if (clean.length <= max) return clean;
  const marker = "\n…[middle trimmed]…\n";
  const head = Math.floor(max * 0.6);
  const tail = Math.max(0, max - head - marker.length);
  return clean.slice(0, head) + marker + (tail ? clean.slice(clean.length - tail) : "");
}

function splitTranscript(text, size) {
  const out = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + size);
    if (end < text.length) {
      const nl = text.lastIndexOf("\n", end);
      if (nl > start + Math.floor(size * 0.5)) end = nl;
    }
    out.push(text.slice(start, end));
    start = end;
  }
  return out;
}

const SUMMARY_INSTRUCTIONS =
  "Summarize the conversation so a new context can continue the work without repeating past effort. " +
  "Return only these sections: GOAL, DONE, CURRENT STATE, TRIED, PENDING, FACTS, UNCONFIRMED. " +
  "Keep exact URLs, file/symbol names, selectors, coordinates, IDs, FEN/positions and values in FACTS. " +
  "In TRIED list actions/probes already attempted and whether they WORKED or FAILED (with brief reason), so they are not repeated. " +
  "In CURRENT STATE say what is verified and what remains unknown. " +
  "Clearly label anything the agent claimed but did NOT verify as UNCONFIRMED. " +
  "Keep the whole summary under 4000 words.";

async function summaryRequest(prompt, signal, cfg, maxTokens) {
  const controller = signal ? null : new AbortController();
  // Summaries of long sessions are slow; a 60s cap aborted compaction every
  // round on large contexts. Respect the configured request timeout instead.
  const timer = controller ? setTimeout(() => controller.abort(), Math.min(Number(cfg.requestTimeoutMs) || 120000, 180000)) : null;
  try {
    const result = await chat({
      messages: [
        { role: "system", content: "You compress agent session history. Return only the summary." },
        { role: "user", content: prompt },
      ],
      tools: null,
      signal: signal || controller.signal,
      ...(maxTokens ? { maxTokens, temperature: 0 } : {}),
    });
    return String(result.message?.content || "").trim();
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function summarize(messages, previousSummary, signal) {
  const cfg = await getConfig();
  const prev = capSummary(previousSummary || "");
  const transcript = buildTranscript(messages, { maxText: 1500, maxArgs: 240 });
  let out = "";

  if (transcript.length <= SUMMARY_CHUNK_CHARS) {
    out = await summaryRequest(
      (prev ? `Previous summary:\n${prev}\n\n` : "") +
      SUMMARY_INSTRUCTIONS + "\n\nCONVERSATION:\n" + transcript,
      signal,
      cfg
    );
  } else {
    // Map/reduce so the oldest compacted messages are summarized too instead of
    // silently falling outside a fixed tail window.
    let chunkSize = SUMMARY_CHUNK_CHARS;
    let chunks = splitTranscript(transcript, chunkSize);
    if (chunks.length > SUMMARY_MAX_CALLS) {
      chunkSize = Math.ceil(transcript.length / SUMMARY_MAX_CALLS);
      chunks = splitTranscript(transcript, chunkSize);
    }
    const notes = [];
    for (let i = 0; i < chunks.length; i++) {
      let note = "";
      try {
        note = await summaryRequest(
          `This is part ${i + 1} of ${chunks.length} of a long conversation. ` +
          "Extract durable notes only: goals, decisions, verified facts, exact URLs/selectors/coordinates/IDs/symbols, " +
          "actions attempted and whether they WORKED or FAILED, and pending work. " +
          "Do not describe style. Keep exact names and numbers.\n\nCONVERSATION PART:\n" + chunks[i],
          signal,
          cfg,
          1200
        );
      } catch (e) {
        if (signal && signal.aborted) throw e;
      }
      if (note) notes.push(`--- part ${i + 1} ---\n${capSummary(note, 6000)}`);
    }
    if (!notes.length) throw new Error("summarization failed for all chunks");
    out = await summaryRequest(
      (prev ? `Previous summary:\n${prev}\n\n` : "") +
      "Merge the partial notes below into one durable summary.\n" + SUMMARY_INSTRUCTIONS +
      "\n\nPARTIAL NOTES:\n" + notes.join("\n\n"),
      signal,
      cfg
    );
  }

  const cleaned = capSummary(redactSecrets(out || prev));
  return cleaned || prev;
}

// Keep the small, durable state separate from the rolling prose summary. This
// runs as a cheap deterministic pass, not as part of the agent's main loop.
export async function extractMemory(messages, previousMemory, signal) {
  const cfg = await getConfig();
  const transcript = buildTranscript(messages, { maxText: 1200, maxArgs: 180 });
  const prev = capSummary(previousMemory || "", MAX_MEMORY_CHARS);
  const prompt =
    (prev ? `Previous memory:\n${prev}\n\n` : "") +
    "Update the agent's compact memory from the new conversation below. " +
    "Preserve still-true facts from the previous memory; correct contradicted facts; drop obsolete details. " +
    "Return ONLY the memory text, using these sections exactly: GOAL, STATE, TRIED, PENDING, FACTS. " +
    "Keep it under 1500 words. In FACTS include exact URLs, selectors, coordinates, FEN/positions, file/symbol names. " +
    "In TRIED list actions/probes and whether they WORKED or FAILED. In STATE say what is verified and what is UNCONFIRMED.\n\n" +
    "NEW CONVERSATION:\n" + transcript.slice(-60000);
  const controller = signal ? null : new AbortController();
  const timer = controller ? setTimeout(() => controller.abort(), Math.min(cfg.requestTimeoutMs, 30000)) : null;
  try {
    const result = await chat({
      messages: [
        { role: "system", content: "You maintain a compact, factual agent memory. Return only the memory text." },
        { role: "user", content: prompt },
      ],
      tools: null,
      signal: signal || controller.signal,
      maxTokens: 1200,
      temperature: 0,
    });
    const out = String(result.message?.content || "").trim();
    return out ? capSummary(redactSecrets(out), MAX_MEMORY_CHARS) : prev;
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
