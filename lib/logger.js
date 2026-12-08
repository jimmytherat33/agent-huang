const LOG_KEY = "cca_log_v1";
const MAX_LOGS = 300;

export async function log(level, scope, message, data) {
  const entry = {
    ts: Date.now(),
    level,
    scope,
    message: String(message),
    data: data === undefined ? undefined : safe(data),
  };
  try {
    const got = await chrome.storage.local.get(LOG_KEY);
    const logs = got[LOG_KEY] || [];
    logs.push(entry);
    if (logs.length > MAX_LOGS) logs.splice(0, logs.length - MAX_LOGS);
    await chrome.storage.local.set({ [LOG_KEY]: logs });
  } catch {}
  try {
    chrome.runtime.sendMessage({ type: "log", entry }).catch(() => {});
  } catch {}
  return entry;
}

function safe(value) {
  try {
    return JSON.parse(JSON.stringify(value, (k, v) => {
      if (typeof v === "string" && /nvapi-[A-Za-z0-9_-]{8,}/.test(v)) return "[REDACTED]";
      if (typeof v === "string" && v.startsWith("Bearer ")) return "Bearer [REDACTED]";
      return v;
    }));
  } catch {
    return String(value);
  }
}

export async function getLogs() {
  const got = await chrome.storage.local.get(LOG_KEY);
  return got[LOG_KEY] || [];
}

export async function clearLogs() {
  await chrome.storage.local.set({ [LOG_KEY]: [] });
}
