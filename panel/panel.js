const $ = (id) => document.getElementById(id);
const stream = $("stream");
const queueBar = $("queue-bar");
const scrollLockBtn = $("btn-scroll-lock");
const input = $("input");
const sendBtn = $("btn-send");
const stopBtn = $("btn-stop");
const statusEl = $("status");
const statusText = $("status-text");
const brandVersion = $("brand-version");
if (brandVersion) {
  try { brandVersion.textContent = "v" + chrome.runtime.getManifest().version; } catch (e) {}
}

let currentId = null;
let sessionsCache = [];
let rendered = 0;
let msgHistory = [];
let histIndex = 0;
let histDraft = "";
let retryTimer = null;
let retryEnds = 0;

let busy = false;
let lastEventAt = Date.now();
let statusBase = "Ready";
let statusSince = Date.now();
let keepAliveTimer = null;
let watchdogTimer = null;
let stuckNoted = false;

function send(msg) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(msg, (res) => {
      const err = chrome.runtime.lastError;
      if (err) return reject(new Error(err.message));
      if (res === undefined || res === null) return reject(new Error("No response from background service worker for: " + msg.type));
      resolve(res);
    });
  });
}

function showToast(text, kind) {
  const wrap = $("toast-wrap");
  if (!wrap) return;
  const t = document.createElement("div");
  t.className = "toast" + (kind === "error" ? " err" : "");
  t.setAttribute("role", "status");
  t.textContent = String(text);
  wrap.appendChild(t);
  setTimeout(() => {
    t.classList.add("out");
    setTimeout(() => t.remove(), 300);
  }, 4200);
}

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

function closeMenus() {
  for (const menu of document.querySelectorAll(".menu")) {
    const trigger = menu.querySelector(".menu-trigger");
    const pop = menu.querySelector(".menu-pop");
    if (trigger) trigger.setAttribute("aria-expanded", "false");
    if (pop) pop.hidden = true;
  }
}
for (const menu of document.querySelectorAll(".menu")) {
  const trigger = menu.querySelector(".menu-trigger");
  const pop = menu.querySelector(".menu-pop");
  trigger.addEventListener("click", (e) => {
    e.stopPropagation();
    const willOpen = pop.hidden;
    closeMenus();
    if (willOpen) { pop.hidden = false; trigger.setAttribute("aria-expanded", "true"); }
  });
  pop.addEventListener("click", (e) => { if (e.target.closest("button")) closeMenus(); });
}
document.addEventListener("click", (e) => { if (!e.target.closest(".menu")) closeMenus(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeMenus(); });

function addCopyBtn(div, textOrFn) {
  const btn = document.createElement("button");
  btn.className = "copy-btn";
  btn.title = "Copy to clipboard";
  btn.textContent = "📋";
  const getText = () => typeof textOrFn === "function" ? String(textOrFn() ?? "") : String(textOrFn ?? "");
  btn.addEventListener("click", async (e) => {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(getText());
      btn.classList.add("copied");
      btn.title = "Copied!";
      setTimeout(() => { btn.classList.remove("copied"); btn.title = "Copy to clipboard"; }, 1200);
    } catch (err) {
      btn.title = "Copy blocked";
      setTimeout(() => { btn.title = "Copy to clipboard"; }, 1200);
    }
  });
  div.appendChild(btn);
}

const msgTimers = new Map();

function fmtDur(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  if (h > 0) return `${h}:${String(m % 60).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  return `${m}:${String(s % 60).padStart(2, "0")}`;
}

function fmtTs(ts) {
  if (!ts) return "";
  const d = new Date(Number(ts));
  const h = String(d.getHours()).padStart(2, "0");
  const m = String(d.getMinutes()).padStart(2, "0");
  const s = String(d.getSeconds()).padStart(2, "0");
  return `${h}:${m}:${s}`;
}

function showRetryBanner(seconds, status = 429) {
  const banner = $("retry-banner");
  const counter = $("retry-seconds");
  const label = $("retry-label");
  const statusEl = $("retry-status");
  const code = Number(status) || 429;
  if (label) label.textContent = code === 503 ? "NVIDIA service unavailable" : code === 429 ? "Rate limited" : "Service busy";
  if (statusEl) statusEl.textContent = String(code);
  retryEnds = Date.now() + seconds * 1000;
  if (banner) { banner.hidden = false; counter.textContent = String(seconds); }
  if (retryTimer) { clearInterval(retryTimer); retryTimer = null; }
  retryTimer = setInterval(() => {
    const remaining = Math.ceil((retryEnds - Date.now()) / 1000);
    if (counter) counter.textContent = String(Math.max(0, remaining));
    if (remaining <= 0) {
      clearInterval(retryTimer);
      retryTimer = null;
      if (banner) banner.hidden = true;
    }
  }, 1000);
}

function clearRetryBanner() {
  if (retryTimer) { clearInterval(retryTimer); retryTimer = null; }
  const banner = $("retry-banner");
  if (banner) banner.hidden = true;
}

// Keep the MV3 background service worker awake for the duration of a turn.
// Chrome kills an idle worker after ~30s; a message every 15s resets that timer.
function startHeartbeat() {
  if (keepAliveTimer) return;
  keepAliveTimer = setInterval(() => {
    if (!busy) return;
    send({ type: "ping", sessionId: currentId }).catch(() => {});
  }, 15000);
}

function stopHeartbeat() {
  if (keepAliveTimer) { clearInterval(keepAliveTimer); keepAliveTimer = null; }
}

// If the worker dies anyway (or the panel was closed during a turn), detect it:
// when the UI thinks we're busy but no events have arrived for a while, ping the
// worker. If it reports the session is no longer running, unstick the UI.
function startWatchdog() {
  if (watchdogTimer) return;
  watchdogTimer = setInterval(async () => {
    if (!busy) return;
    const idle = Date.now() - lastEventAt;
    if (idle < 20000) return;
    try {
      const res = await send({ type: "ping", sessionId: currentId });
      if (res && res.running === false) markStuck();
    } catch (e) {
      if (Date.now() - lastEventAt > 45000) markStuck();
    }
  }, 10000);
}

function stopWatchdog() {
  if (watchdogTimer) { clearInterval(watchdogTimer); watchdogTimer = null; }
}

function markStuck() {
  if (stuckNoted) return;
  stuckNoted = true;
  busy = false;
  stopHeartbeat();
  stopWatchdog();
  clearRetryBanner();
  updateStatus("idle", "");
  statusText.textContent = "Stopped — worker ended. Retry below.";
  const hint = $("context-hint");
  if (hint) hint.textContent = "";
  const note = document.createElement("div");
  note.className = "msg tool";
  note.innerHTML = `<span class="tool-name">RECOVERED</span><pre>The background worker stopped before this task finished (Chrome suspends idle service workers). Click Retry to send your last message again.</pre>`;
  const retry = document.createElement("button");
  retry.className = "row-btn";
  retry.textContent = "Retry";
  retry.addEventListener("click", () => {
    note.remove();
    stuckNoted = false;
    const last = msgHistory[msgHistory.length - 1];
    if (last) input.value = last;
    submit();
  });
  note.appendChild(retry);
  stream.appendChild(note);
  scrollBottom();
  sendBtn.disabled = false;
  stopBtn.hidden = true;
  send({ type: "reset-session-status", id: currentId }).catch(() => {});
}

function startMsgTimer(el) {
  if (msgTimers.has(el)) return;
  el.dataset.started = String(Date.now());
  const tick = () => {
    const t = el.querySelector(".msg-timer");
    if (!t || !el.isConnected) { stopMsgTimer(el); return; }
    t.textContent = fmtDur(Date.now() - Number(el.dataset.started || Date.now()));
  };
  tick();
  msgTimers.set(el, setInterval(tick, 1000));
}

function stopMsgTimer(el) {
  const id = msgTimers.get(el);
  if (id) { clearInterval(id); msgTimers.delete(el); }
}


let autoScroll = true;

function isNearBottom() {
  return stream.scrollHeight - stream.scrollTop - stream.clientHeight < 40;
}

function updateScrollLockUI() {
  scrollLockBtn.hidden = autoScroll;
  scrollLockBtn.textContent = autoScroll ? "🔒" : "🔓";
  scrollLockBtn.title = autoScroll ? "Auto-scroll locked" : "Jump to latest and lock";
}

function scrollBottom(force) {
  if (!force && !autoScroll) return;
  stream.scrollTop = stream.scrollHeight;
}

stream.addEventListener("scroll", () => {
  if (isNearBottom()) {
    if (!autoScroll) { autoScroll = true; updateScrollLockUI(); }
  } else {
    if (autoScroll) { autoScroll = false; updateScrollLockUI(); }
  }
});

scrollLockBtn.addEventListener("click", () => {
  autoScroll = true;
  updateScrollLockUI();
  stream.scrollTop = stream.scrollHeight;
});

function appendQueuedNote(text, position) {
  const div = document.createElement("div");
  div.className = "queue-item";
  div.dataset.text = text || "";
  div.innerHTML = `<span class="q-label">QUEUED${position ? " · #" + position : ""}</span><span class="q-text" title="${escapeHtml(text || "")}">${escapeHtml(text || "")}</span><button class="q-cancel" title="Remove from queue">✕</button>`;
  div.querySelector(".q-cancel").addEventListener("click", () => cancelQueuedNote(div));
  queueBar.appendChild(div);
  queueBar.hidden = false;
  queuedNotes.push(div);
  ensureWorkingRow("Working");
  scrollBottom();
}

async function cancelQueuedNote(note) {
  const idx = queuedNotes.indexOf(note);
  if (idx === -1) return;
  const text = note.dataset.text || "";
  // Tell the background to drop this queued item. It returns the remaining queue.
  try { await send({ type: "cancel-queued", id: currentId, index: idx, text }); } catch {}
  note.remove();
  queuedNotes.splice(idx, 1);
  refreshQueuedPositions();
}

// Renumber the still-waiting notes so the user sees which one is next.
function refreshQueuedPositions() {
  queuedNotes.forEach((note, i) => {
    const label = note.querySelector(".q-label");
    if (label) label.textContent = `QUEUED · #${i + 1}`;
  });
  queueBar.hidden = queuedNotes.length === 0;
}

function clearQueueBar() {
  queuedNotes.length = 0;
  queueBar.innerHTML = "";
  queueBar.hidden = true;
}

function appendUserBubble(text) {
  const div = document.createElement("div");
  div.className = "msg user";
  div.innerHTML = `<span class="role">You</span><span class="msg-ts">${fmtTs(Date.now())}</span>${escapeHtml(text || "")}`;
  stream.appendChild(div);
  scrollBottom();
}

let collapseTools = localStorage.getItem("cca_collapse_tools") !== "false";

function renderMessage(m) {
  const div = document.createElement("div");
  if (m.role === "user") {
    div.className = "msg user";
    let html = `<span class="role">You</span><span class="msg-ts">${fmtTs(m.ts)}</span><span class="msg-timer"></span>${escapeHtml(m.content || "")}`;
    if (m.image) {
      html += `<div style="margin-top:6px"><img src="${escapeHtml(m.image)}" style="max-width:100%;border-radius:6px;border:1px solid var(--line)" alt="screenshot" /></div>`;
    }
    div.innerHTML = html;
    div.dataset.copy = m.content || "";
    addCopyBtn(div, m.content || "");
  } else if (m.role === "tool") {
    div.className = "msg tool";
    const name = escapeHtml(m.name || "");
    const body = escapeHtml(String(m.content || "").slice(0, 2500));
    if (collapseTools) {
      div.innerHTML = `<details class="tool-details"><summary class="tool-name">TOOL ${name}<span class="msg-ts">${fmtTs(m.ts)}</span></summary><pre>${body}</pre></details>`;
    } else {
      div.innerHTML = `<span class="tool-name">TOOL ${name}<span class="msg-ts">${fmtTs(m.ts)}</span></span><pre>${body}</pre>`;
    }
    div.dataset.copy = m.content || "";
    addCopyBtn(div, m.content || "");
  } else if (m.role === "assistant") {
    div.className = "msg assistant";
    div.innerHTML = `<span class="role">Agent</span><span class="msg-ts">${fmtTs(m.ts)}</span><span class="msg-timer"></span>${escapeHtml(m.content || "")}`;
    div.dataset.copy = m.content || "";
    addCopyBtn(div, m.content || "");
  } else {
    return null;
  }
  return div;
}

const sessionsPanel = $("sessions-panel");
const sessionsBody = $("sessions-body");
let sessionsSearch = "";
let sessionsSort = "recent";
let lastSessionSig = "";

function sessionSig(list) {
  return (list || []).map((s) => [s.id, s.title, s.status, s.messageCount, s.updatedAt].join(":")).join("|");
}

function timeAgo(ts) {
  const n = Number(ts) || 0;
  if (!n) return "unknown";
  const diff = Math.max(0, Date.now() - n);
  if (diff < 60000) return "just now";
  if (diff < 3600000) return Math.floor(diff / 60000) + "m ago";
  if (diff < 86400000) return Math.floor(diff / 3600000) + "h ago";
  if (diff < 604800000) return Math.floor(diff / 86400000) + "d ago";
  return new Date(n).toLocaleDateString();
}

function sessionName(s) {
  const title = String((s && s.title) || "").trim();
  if (title && title !== "New session" && !/^Session \d+$/.test(title)) return title;
  let preview = String((s && s.preview) || "").trim();
  if (!preview && s && Array.isArray(s.messages)) {
    const firstUser = s.messages.find((m) => m.role === "user" && String(m.content || "").trim());
    if (firstUser) preview = String(firstUser.content).replace(/\s+/g, " ").trim().slice(0, 90);
  }
  return preview || title || "Untitled session";
}

function updateSessionHeader(session) {
  const title = sessionName(session);
  const count = session ? (Array.isArray(session.messages) ? session.messages.length : Number(session.messageCount) || 0) : 0;
  const status = (session && session.status) || "idle";
  const titleEl = $("session-current-title");
  const metaEl = $("session-current-meta");
  if (titleEl) titleEl.textContent = title;
  if (metaEl) metaEl.textContent = `${count} msg${count === 1 ? "" : "s"} · ${status}`;
  const btn = $("btn-session-current");
  if (btn) btn.title = `${title} · open all sessions`;
}

async function loadSessions() {
  const res = await send({ type: "list-sessions" });
  sessionsCache = res.sessions || [];
  const active = await send({ type: "get-session" });
  currentId = active.session.id;
  lastSessionSig = sessionSig(sessionsCache);
  updateSessionHeader(active.session);
  return active.session;
}

async function refreshSessionOptions() {
  try {
    const res = await send({ type: "list-sessions" });
    const sessions = res.sessions || [];
    const sig = sessionSig(sessions);
    if (sig === lastSessionSig) return;
    lastSessionSig = sig;
    sessionsCache = sessions;
    const current = sessions.find((s) => s.id === currentId);
    if (current) updateSessionHeader(current);
    if (!sessionsPanel.hidden && document.activeElement !== $("sessions-search")) renderSessionsPanel();
  } catch (e) {}
}
setInterval(() => {
  if (!document.hidden) refreshSessionOptions();
}, 5000);
window.addEventListener("focus", refreshSessionOptions);

const sessionModal = $("session-modal");
const sessionModalInput = $("session-modal-input");

function closeSessionModal() {
  sessionModal.hidden = true;
  $("session-modal-actions").innerHTML = "";
}

function openSessionModal(opts) {
  $("session-modal-title").textContent = opts.title || "Session";
  $("session-modal-text").textContent = opts.text || "";
  sessionModalInput.hidden = !opts.input;
  sessionModalInput.value = opts.value || "";
  $("session-modal-error").textContent = "";
  const actionsEl = $("session-modal-actions");
  actionsEl.innerHTML = "";
  for (const action of opts.actions || []) {
    const btn = document.createElement("button");
    btn.textContent = action.label;
    if (action.kind) btn.className = action.kind;
    btn.addEventListener("click", async () => {
      if (!action.onClick) { closeSessionModal(); return; }
      btn.disabled = true;
      try {
        const result = await action.onClick(sessionModalInput.value.trim());
        if (result !== false) closeSessionModal();
      } catch (e) {
        $("session-modal-error").textContent = e.message || String(e);
      } finally {
        btn.disabled = false;
      }
    });
    actionsEl.appendChild(btn);
  }
  sessionModal.hidden = false;
  if (opts.input) {
    setTimeout(() => { sessionModalInput.focus(); sessionModalInput.select(); }, 0);
  }
}

$("session-modal-close").addEventListener("click", closeSessionModal);
sessionModal.addEventListener("click", (e) => { if (e.target === sessionModal) closeSessionModal(); });
sessionModalInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    const primary = $("session-modal-actions").querySelector("button.primary");
    if (primary) primary.click();
  }
});
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (!sessionModal.hidden) closeSessionModal();
  else if (!sessionsPanel.hidden) sessionsPanel.hidden = true;
});

async function afterSessionSwitch() {
  clearQueueBar();
  rendered = -1;
  await loadSessions();
  await renderSession(true);
  await refreshSkillCount();
  if (!$("session-skills-panel").hidden) await refreshSessionSkills();
  if (!$("files-panel").hidden) await refreshFiles();
  if (!$("memory-panel").hidden) await refreshMemoryPanel().catch(() => {});
  refreshRecordingChip().catch(() => {});
}

async function stopCurrentSessionIfRunning() {
  const current = sessionsCache.find((s) => s.id === currentId);
  if (!current || current.status !== "running") return;
  await send({ type: "stop" });
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 100));
    const ping = await send({ type: "ping", sessionId: currentId }).catch(() => null);
    if (ping && ping.running === false) break;
  }
}

async function createNewSession(opts = {}) {
  if (opts.discardPrevious && currentId) {
    await stopCurrentSessionIfRunning();
    await send({ type: "delete-session", id: currentId });
  }
  await send({ type: "new-session", title: "New session" });
  sessionsPanel.hidden = true;
  await afterSessionSwitch();
  input.focus();
}

async function startNewSession() {
  const res = await send({ type: "get-session", id: currentId });
  const session = res.session;
  const hasWork = session && ((session.messages || []).length || session.summary || session.memory || session.status === "running");
  if (!hasWork) {
    // Reuse the current blank session instead of piling up empty ones.
    sessionsPanel.hidden = true;
    await loadSessions();
    await renderSession(true);
    input.focus();
    return;
  }
  openSessionModal({
    title: "Start a new session?",
    text: "Save a clear name to keep this session in the archive, or discard it and start fresh.",
    input: true,
    value: sessionName(session),
    actions: [
      { label: "Save & New", kind: "primary", onClick: async (value) => { await saveSessionTitle(currentId, value || sessionName(session)); await createNewSession(); } },
      { label: "Discard & New", kind: "danger", onClick: () => createNewSession({ discardPrevious: true }) },
      { label: "Cancel" },
    ],
  });
}

async function saveSessionTitle(id, value) {
  const title = String(value || "").trim();
  if (!title) throw new Error("Session name is required");
  const res = await send({ type: "rename-session", id, title });
  if (!res || !res.ok) throw new Error((res && res.error) || "Could not save session");
  return res.session;
}

async function openSaveSessionDialog(session) {
  openSessionModal({
    title: "Save session",
    text: "Sessions are stored automatically. A clear name makes this one easy to find in Load.",
    input: true,
    value: sessionName(session),
    actions: [
      {
        label: "Save", kind: "primary",
        onClick: async (value) => {
          await saveSessionTitle(session.id, value);
          showToast("Session saved");
          await loadSessions();
          if (!sessionsPanel.hidden) renderSessionsPanel();
        },
      },
      { label: "Cancel" },
    ],
  });
}

async function openSession(id) {
  await send({ type: "set-active", id });
  currentId = id;
  sessionsPanel.hidden = true;
  await afterSessionSwitch();
}

function openRenameSessionDialog(session) {
  openSessionModal({
    title: "Rename session",
    text: "Choose a name for this session.",
    input: true,
    value: sessionName(session),
    actions: [
      {
        label: "Rename", kind: "primary",
        onClick: async (value) => {
          await saveSessionTitle(session.id, value);
          await loadSessions();
          renderSessionsPanel();
          showToast("Session renamed");
        },
      },
      { label: "Cancel" },
    ],
  });
}

function openDeleteSessionDialog(session) {
  openSessionModal({
    title: "Delete session?",
    text: `"${sessionName(session)}" and its messages will be deleted. Shared files are kept.`,
    actions: [
      {
        label: "Delete", kind: "danger",
        onClick: async () => {
          if (session.id === currentId) await stopCurrentSessionIfRunning();
          await send({ type: "delete-session", id: session.id });
          const wasCurrent = session.id === currentId;
          await loadSessions();
          if (wasCurrent) await afterSessionSwitch();
          renderSessionsPanel();
          showToast("Session deleted");
        },
      },
      { label: "Cancel" },
    ],
  });
}

function openClearSessionDialog(session) {
  openSessionModal({
    title: "Clear session?",
    text: `All messages and memory in "${sessionName(session)}" will be removed. The session stays in the archive.`,
    actions: [
      {
        label: "Clear", kind: "danger",
        onClick: async () => {
          await send({ type: "clear-session", id: session.id });
          if (session.id === currentId) await afterSessionSwitch();
          else await loadSessions();
          renderSessionsPanel();
          showToast("Session cleared");
        },
      },
      { label: "Cancel" },
    ],
  });
}

function renderSessionsPanel() {
  const query = sessionsSearch.trim().toLowerCase();
  let list = sessionsCache.filter((s) => !query || String(s.title || "").toLowerCase().includes(query));
  if (sessionsSort === "name") list = list.slice().sort((a, b) => String(a.title).localeCompare(String(b.title)));
  else if (sessionsSort === "messages") list = list.slice().sort((a, b) => (b.messageCount || 0) - (a.messageCount || 0));
  else list = list.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  $("sessions-count").textContent = String(list.length);
  sessionsBody.innerHTML = "";
  if (!list.length) {
    const empty = document.createElement("div");
    empty.className = "skills-empty";
    empty.textContent = query ? "No sessions match that search." : "No sessions yet. Click + New to start one.";
    sessionsBody.appendChild(empty);
    return;
  }
  for (const s of list) sessionsBody.appendChild(sessionCard(s));
}

function sessionCard(s) {
  const card = document.createElement("div");
  card.className = "session-card" + (s.id === currentId ? " current" : "");
  const main = document.createElement("div");
  main.className = "session-card-main";
  const badges = [
    s.id === currentId ? `<span class="session-badge current">current</span>` : "",
    s.status === "running" ? `<span class="session-badge running">running</span>` : "",
  ].join("");
  main.innerHTML = `<div class="session-card-title">${escapeHtml(sessionName(s))}</div>
    <div class="session-card-meta"><span>${s.messageCount || 0} msg${(s.messageCount || 0) === 1 ? "" : "s"}</span><span>${escapeHtml(timeAgo(s.updatedAt))}</span>${badges}</div>`;
  const actions = document.createElement("div");
  actions.className = "session-card-actions";
  const mk = (label, cls, fn) => {
    const b = document.createElement("button");
    b.textContent = label;
    if (cls) b.className = cls;
    b.addEventListener("click", fn);
    actions.appendChild(b);
    return b;
  };
  if (s.id !== currentId) mk("Open", "open", () => openSession(s.id).catch((e) => showToast(e.message, "error")));
  mk("Rename", "", () => openRenameSessionDialog(s));
  if (s.status !== "running") mk("Clear", "", () => openClearSessionDialog(s));
  mk("Delete", "danger", () => openDeleteSessionDialog(s));
  card.appendChild(main);
  card.appendChild(actions);
  return card;
}

async function openSessionsPanel() {
  for (const id of ["logs-panel", "skills-panel", "session-skills-panel", "files-panel", "recordings-panel", "memory-panel", "actions-panel", "scripts-panel"]) {
    const el = $(id);
    if (el) el.hidden = true;
  }
  sessionsPanel.hidden = false;
  $("sessions-msg").textContent = "";
  await loadSessions();
  renderSessionsPanel();
  $("sessions-search").focus();
}

$("btn-session-current").addEventListener("click", () => openSessionsPanel().catch((e) => showToast(e.message, "error")));
$("btn-load").addEventListener("click", () => openSessionsPanel().catch((e) => showToast(e.message, "error")));
$("btn-new").addEventListener("click", () => startNewSession().catch((e) => showToast(e.message, "error")));
$("btn-save").addEventListener("click", async () => {
  const res = await send({ type: "get-session", id: currentId });
  openSaveSessionDialog(res.session);
});
$("btn-sessions-new").addEventListener("click", () => startNewSession().catch((e) => showToast(e.message, "error")));
$("btn-sessions-refresh").addEventListener("click", async () => { await loadSessions(); renderSessionsPanel(); });
$("btn-close-sessions").addEventListener("click", () => { sessionsPanel.hidden = true; });
$("sessions-search").addEventListener("input", () => { sessionsSearch = $("sessions-search").value; renderSessionsPanel(); });
$("sessions-sort").addEventListener("change", () => { sessionsSort = $("sessions-sort").value; renderSessionsPanel(); });
document.querySelector("header").addEventListener("click", (e) => {
  if (e.target.closest("button") && !sessionsPanel.hidden) sessionsPanel.hidden = true;
});

async function renderSession(force) {
  const res = await send({ type: "get-session", id: currentId });
  const session = res.session;
  if (!force && rendered === session.messages.length) return;
  stream.innerHTML = "";
  workingRow = null;
  if (!session.messages.length) {
    const e = document.createElement("div");
    e.className = "empty";
    e.textContent = "Session ready. Give the agent a task.";
    stream.appendChild(e);
  }
  for (const m of session.messages) {
    const node = renderMessage(m);
    if (node) stream.appendChild(node);
    if (m.role === "user" && m.content && !msgHistory.includes(m.content)) {
      msgHistory.push(m.content);
    }
  }
  histIndex = msgHistory.length;
  if (session.summary) {
    const s = document.createElement("div");
    s.className = "msg tool";
    s.innerHTML = `<span class="tool-name">MEMORY · compacted ${session.summaryThrough} messages</span><pre>${escapeHtml(session.summary.slice(0, 1500))}</pre>`;
    stream.appendChild(s);
  }
  rendered = session.messages.length;
  updateStatus(session.status, session.error);
  autoScroll = true;
  updateScrollLockUI();
  scrollBottom(true);
}

let workingRow = null;
const queuedNotes = [];

function ensureWorkingRow(label) {
  if (!workingRow) {
    workingRow = document.createElement("div");
    workingRow.className = "msg working";
    workingRow.innerHTML = `<span class="dots"><i></i><i></i><i></i></span><span class="working-label"></span>`;
  }
  const labelEl = workingRow.querySelector(".working-label");
  if (labelEl) labelEl.textContent = label || "Working";
  stream.appendChild(workingRow);
  const empty = stream.querySelector(".empty");
  if (empty) empty.remove();
  scrollBottom();
}

function removeWorkingRow() {
  if (workingRow) {
    workingRow.remove();
    workingRow = null;
  }
}

function updateStatus(status, error, label) {
  statusEl.className = "status " + (status || "idle");
  const dots = $("status-dots");
  const running = status === "running" || status === "thinking" || status === "compacting" || status === "retrying";
  let text;
  if (error) {
    text = "Error: " + error;
  } else if (status === "thinking") {
    text = label || "Thinking";
  } else if (status === "compacting") {
    text = label || "Compacting memory";
  } else if (status === "retrying") {
    text = label || "Retrying empty response";
  } else if (status === "running") {
    text = label || "Working";
  } else {
    text = "Ready";
  }
  statusBase = text;
  if (running && !busy) {
    statusSince = Date.now();
    lastEventAt = Date.now();
    stuckNoted = false;
  }
  busy = running;
  if (running) {
    startHeartbeat();
    startWatchdog();
  } else {
    stopHeartbeat();
    stopWatchdog();
  }
  statusText.textContent = text;
  if (dots) dots.hidden = !running;
  if (running) ensureWorkingRow(label || text);
  else removeWorkingRow();
  stopBtn.hidden = !running;
  sendBtn.disabled = false;
  sendBtn.textContent = running ? "Queue" : "Send";
}

// Show elapsed time while busy so a slow (but healthy) turn doesn't look frozen.
setInterval(() => {
  if (!busy) return;
  statusText.textContent = statusBase + " · " + fmtDur(Date.now() - statusSince);
}, 1000);

function setWorking() {
  updateStatus("running", "");
}

function histUp() {
  if (msgHistory.length === 0) return;
  if (histIndex === msgHistory.length) histDraft = input.value;
  if (histIndex > 0) histIndex--;
  input.value = msgHistory[histIndex];
  input.focus();
}

function histDown() {
  if (histIndex >= msgHistory.length) return;
  histIndex++;
  if (histIndex >= msgHistory.length) {
    input.value = histDraft;
    histIndex = msgHistory.length;
  } else {
    input.value = msgHistory[histIndex];
  }
  input.focus();
}

async function submit() {
  const text = input.value.trim();
  if (!text) return;
  stuckNoted = false;
  lastEventAt = Date.now();
  if (msgHistory.length === 0 || msgHistory[msgHistory.length - 1] !== text) {
    msgHistory.push(text);
  }
  histIndex = msgHistory.length;
  histDraft = "";
  input.value = "";
  if (!busy) setWorking();
  const res = await send({ type: "prompt", text });
  if (res && res.sessionId) currentId = res.sessionId;
  if (res && res.recordingSamples) showToast(`${res.recordingSamples} saved record(s) included`);
  refreshRecordingChip().catch(() => {});
  if (res && res.queued) {
    // The agent is busy; this message was queued and will run when it finishes.
    return;
  }
  await loadSessions();
  await renderSession(true);
}

sendBtn.addEventListener("click", submit);
input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    submit();
    return;
  }
  if (e.key === "ArrowUp" && !e.altKey && !e.ctrlKey && !e.metaKey && input.selectionStart === 0) {
    e.preventDefault();
    histUp();
    return;
  }
  if (e.key === "ArrowDown" && !e.altKey && !e.ctrlKey && !e.metaKey && input.selectionStart === input.selectionEnd && input.selectionStart === input.value.length) {
    e.preventDefault();
    histDown();
    return;
  }
});
stopBtn.addEventListener("click", () => send({ type: "stop" }));

$("btn-scheduled").addEventListener("click", () => send({ type: "open-scheduled" }).catch(() => {}));

let scheduledRunningSeen = null;
async function refreshScheduledBadge() {
  try {
    const res = await send({ type: "scheduled-list" });
    const running = (res.events || []).filter((ev) => ev.running);
    const ids = new Set(running.map((ev) => ev.id));
    if (scheduledRunningSeen) {
      for (const ev of running) {
        if (!scheduledRunningSeen.has(ev.id)) showToast("Scheduled event running: " + (ev.title || "task"));
      }
    }
    scheduledRunningSeen = ids;
    const n = running.length;
    const btn = $("btn-scheduled");
    btn.classList.toggle("running", n > 0);
    btn.title = n ? `${n} scheduled event${n === 1 ? "" : "s"} running` : "Scheduled events";
  } catch (e) {}
}
refreshScheduledBadge();
setInterval(refreshScheduledBadge, 5000);

$("btn-options").addEventListener("click", () => {
  chrome.runtime.openOptionsPage();
});

function updateCollapseBtn() {
  const btn = $("btn-collapse");
  if (!btn) return;
  btn.textContent = collapseTools ? "Expand tool output" : "Collapse tool output";
  btn.title = collapseTools ? "Show full tool output" : "Collapse tool output";
}

$("btn-collapse").addEventListener("click", () => {
  collapseTools = !collapseTools;
  localStorage.setItem("cca_collapse_tools", String(collapseTools));
  updateCollapseBtn();
  rendered = -1;
  renderSession(true);
});

updateCollapseBtn();

const logsPanel = $("logs-panel");
const logsBody = $("logs-body");
let currentLogs = [];

function renderLogs(logs) {
  currentLogs = logs;
  logsBody.innerHTML = "";
  if (!logs.length) {
    logsBody.textContent = "No log entries yet.";
    return;
  }
  for (const e of logs) {
    const div = document.createElement("div");
    div.className = "log-entry " + e.level;
    const t = new Date(e.ts).toLocaleTimeString();
    const meta = `${t} [${e.level}] ${e.scope}: ${e.message}`;
    const pre = e.data ? `\n${escapeHtml(JSON.stringify(e.data, null, 2))}` : "";
    div.innerHTML = `<span class="meta">${escapeHtml(meta)}</span><pre>${pre}</pre>`;
    logsBody.appendChild(div);
  }
  logsBody.scrollTop = logsBody.scrollHeight;
}

async function refreshLogs() {
  const res = await send({ type: "get-logs" });
  renderLogs(res.logs || []);
}

$("btn-logs").addEventListener("click", async () => {
  logsPanel.hidden = false;
  memoryPanel.hidden = true;
  await refreshLogs();
});
$("btn-close-logs").addEventListener("click", () => { logsPanel.hidden = true; });
$("btn-clear-logs").addEventListener("click", async () => {
  await send({ type: "clear-logs" });
  await refreshLogs();
});
$("btn-test-connection").addEventListener("click", async () => {
  logsBody.textContent = "Testing connection…";
  const res = await send({ type: "test-connection" });
  await refreshLogs();
  logsBody.insertAdjacentHTML("afterbegin", `<div class="log-entry info">TEST RESULT: ${escapeHtml(JSON.stringify(res.result))}</div>`);
});

const skillsPanel = $("skills-panel");
const skillsBody = $("skills-body");
const skillsEditor = $("skills-editor");
const sessionSkillsPanel = $("session-skills-panel");
const sessionSkillsBody = $("session-skills-body");
let editingSkillId = null;
let skillsState = { all: [], enabledIds: [], allEnabled: true };
let suppressSkillToastUntil = 0;
function skillToast(text, kind) {
  suppressSkillToastUntil = Date.now() + 2000;
  showToast(text, kind);
}

function currentSessionId() {
  return currentId || null;
}

function skillRow(s, opts) {
  const card = document.createElement("div");
  card.className = "skill-card collapsed" + (opts.loaded ? " on" : " off");

  const head = document.createElement("div");
  head.className = "skill-head";

  const title = document.createElement("div");
  title.className = "skill-title";
  title.textContent = s.name;
  title.title = s.name;

  const notes = document.createElement("pre");
  notes.className = "skill-notes";
  notes.textContent = s.notes || "(no script)";
  notes.hidden = true;

  const actions = document.createElement("div");
  actions.className = "skill-actions";
  actions.hidden = true;

  if (opts.onToggle) {
    const btn = document.createElement("button");
    btn.className = opts.loaded ? "loaded-btn" : "add-btn";
    btn.textContent = opts.loaded ? "Remove" : "Add";
    btn.title = opts.loaded
      ? "Remove this skill from the current session"
      : "Add this skill to the current session";
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      await opts.onToggle(s, !opts.loaded);
    });
    head.appendChild(btn);
  }

  if (opts.onEdit) {
    const edit = document.createElement("button");
    edit.className = "row-btn";
    edit.textContent = "Edit";
    edit.addEventListener("click", (e) => {
      e.stopPropagation();
      openSkillEditor(s);
    });
    actions.appendChild(edit);
  }

  if (opts.onDelete) {
    const del = document.createElement("button");
    del.className = "row-btn danger";
    del.textContent = "Delete";
    del.addEventListener("click", async (e) => {
      e.stopPropagation();
      await send({ type: "delete-skill", id: s.id });
      skillToast("Deleted skill " + (s.name || "skill"));
      await refreshLibrary();
      await refreshSessionSkills();
    });
    actions.appendChild(del);
  }

  const caret = document.createElement("span");
  caret.className = "skill-caret";
  caret.textContent = "▾";
  caret.title = "Show script";
  head.appendChild(title);
  head.appendChild(caret);
  head.addEventListener("click", () => {
    const open = card.classList.toggle("collapsed");
    notes.hidden = open;
    actions.hidden = open;
    caret.textContent = open ? "▾" : "▴";
  });

  card.appendChild(head);
  card.appendChild(notes);
  card.appendChild(actions);
  return card;
}

function renderLibrary(state) {
  skillsBody.innerHTML = "";
  const el = $("library-skills-count");
  if (el) {
    el.textContent = String(state.all.length);
    el.classList.toggle("hot", state.all.length > 0);
  }
  if (!state.all.length) {
    const empty = document.createElement("div");
    empty.className = "skills-empty";
    empty.textContent = "The library is empty. Add a skill with '+ Add', import some, or let the agent save one.";
    skillsBody.appendChild(empty);
    return;
  }
  for (const s of state.all) {
    skillsBody.appendChild(skillRow(s, { onEdit: true, onDelete: true }));
  }
}

function renderSessionSkills(state) {
  skillsState = state;
  const enabled = new Set(state.enabledIds || []);
  sessionSkillsBody.innerHTML = "";
  updateSkillsCount(state);

  const loaded = state.all.filter((s) => enabled.has(s.id));
  const available = state.all.filter((s) => !enabled.has(s.id));

  const toggle = async (s, add) => {
    const ids = new Set(state.enabledIds || []);
    if (add) ids.add(s.id);
    else ids.delete(s.id);
    await send({ type: "set-session-skills", sessionId: currentSessionId(), ids: [...ids] });
    skillToast((add ? "Loaded " : "Unloaded ") + (s.name || "skill"));
    await refreshSessionSkills();
  };

  const loadedHead = document.createElement("div");
  loadedHead.className = "skills-group";
  loadedHead.textContent = `Loaded in this session (${loaded.length})`;
  sessionSkillsBody.appendChild(loadedHead);

  if (!loaded.length) {
    const empty = document.createElement("div");
    empty.className = "skills-empty";
    empty.textContent = "No skills loaded. Add some from the list below.";
    sessionSkillsBody.appendChild(empty);
  }
  for (const s of loaded) {
    sessionSkillsBody.appendChild(skillRow(s, { loaded: true, onToggle: toggle }));
  }

  const availHead = document.createElement("div");
  availHead.className = "skills-group";
  availHead.textContent = `Available (${available.length})`;
  sessionSkillsBody.appendChild(availHead);

  if (!available.length) {
    const empty = document.createElement("div");
    empty.className = "skills-empty";
    empty.textContent = state.all.length
      ? "Everything in the library is already loaded."
      : "The library is empty. Add skills from the Skill Library panel first.";
    sessionSkillsBody.appendChild(empty);
  }
  for (const s of available) {
    sessionSkillsBody.appendChild(skillRow(s, { loaded: false, onToggle: toggle }));
  }
}

async function refreshLibrary() {
  const res = await send({ type: "get-skills" });
  renderLibrary({ all: res.skills || [] });
}

async function refreshSessionSkills() {
  const res = await send({ type: "get-session-skills", sessionId: currentSessionId() });
  renderSessionSkills({
    all: res.all || [],
    enabledIds: res.enabledIds || [],
    allEnabled: !!res.allEnabled,
  });
}

async function refreshSkillCount() {
  try {
    const res = await send({ type: "get-session-skills", sessionId: currentSessionId() });
    skillsState = {
      all: res.all || [],
      enabledIds: res.enabledIds || [],
      allEnabled: !!res.allEnabled,
    };
    updateSkillsCount(skillsState);
  } catch (e) {}
}

function updateSkillsCount(state) {
  const src = state || skillsState;
  const n = (src.enabledIds || []).length;
  for (const id of ["skills-count", "session-skills-count"]) {
    const el = $(id);
    if (!el) continue;
    el.textContent = String(n);
    el.classList.toggle("hot", n > 0);
  }
}

function openSkillEditor(skill) {
  editingSkillId = skill ? skill.id : null;
  $("skill-name").value = skill ? skill.name : "";
  $("skill-notes").value = skill ? skill.notes : "";
  $("skill-msg").textContent = "";
  skillsEditor.hidden = false;
  $("skill-notes").focus();
}

function closeSkillEditor() {
  editingSkillId = null;
  skillsEditor.hidden = true;
}

function nameFromScript(text) {
  const lines = String(text || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return "Untitled skill";
  const heading = lines.find((l) => /^#{1,6}\s+\S/.test(l));
  const candidate = heading
    ? heading.replace(/^#{1,6}\s+/, "")
    : lines.find((l) => !/^(step\s*)?\d+[.):\-]?\s/i.test(l)) || lines[0];
  const cleaned = candidate.replace(/^[-*•]\s+/, "").replace(/^(step\s*)\d+[.):\-]?\s*/i, "");
  const short = cleaned.length > 60 ? cleaned.slice(0, 57).trim() + "…" : cleaned;
  return short || "Untitled skill";
}

$("btn-skills").addEventListener("click", async () => {
  sessionSkillsPanel.hidden = true;
  memoryPanel.hidden = true;
  skillsPanel.hidden = false;
  await refreshLibrary();
});
$("btn-close-skills").addEventListener("click", () => {
  skillsPanel.hidden = true;
  closeSkillEditor();
});
$("btn-skills-open").addEventListener("click", async () => {
  skillsPanel.hidden = true;
  memoryPanel.hidden = true;
  sessionSkillsPanel.hidden = false;
  await refreshSessionSkills();
});
$("btn-close-session-skills").addEventListener("click", () => {
  sessionSkillsPanel.hidden = true;
});
$("btn-skills-add").addEventListener("click", () => openSkillEditor(null));
$("skill-cancel").addEventListener("click", closeSkillEditor);
$("skill-save").addEventListener("click", async () => {
  const notes = $("skill-notes").value.replace(/\s+$/, "");
  let name = $("skill-name").value.trim();
  if (!notes) {
    $("skill-msg").textContent = "The script is required";
    return;
  }
  if (!name) name = nameFromScript(notes);
  const wasEditing = !!editingSkillId;
  const res = await send({ type: "save-skill", skill: { id: editingSkillId, name, notes } });
  if (res && res.ok) {
    closeSkillEditor();
    $("skills-msg").textContent = `Saved "${res.skill.name}" to the library.`;
    skillToast((wasEditing ? "Updated " : "Created ") + "skill " + res.skill.name);
    await refreshLibrary();
  } else {
    $("skill-msg").textContent = "Save failed: " + (res && res.error ? res.error : "unknown error");
  }
});

$("btn-skills-export").addEventListener("click", async () => {
  const res = await send({ type: "export-skills" });
  const skills = res.skills || [];
  const text = JSON.stringify(skills, null, 2);
  try {
    await navigator.clipboard.writeText(text);
    $("skills-msg").textContent = `Copied ${skills.length} skill(s) to the clipboard.`;
    showToast(`Copied ${skills.length} skill${skills.length === 1 ? "" : "s"}`);
  } catch (e) {
    $("skills-msg").textContent = "Clipboard blocked. Use the download button instead.";
    showToast("Clipboard blocked", "error");
  }
  const blob = new Blob([text], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "agent-huang-skills.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
});

$("btn-skills-import").addEventListener("click", async () => {
  const raw = prompt("Paste exported skills JSON:");
  if (!raw) return;
  try {
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed) ? parsed : parsed.skills;
    const res = await send({ type: "import-skills", skills: list || [] });
    $("skills-msg").textContent = `Imported: ${res.result.added} new, ${res.result.updated} updated (${res.result.total} total).`;
    skillToast(`Imported ${res.result.added} new, ${res.result.updated} updated skills`);
    await refreshLibrary();
  } catch (e) {
    $("skills-msg").textContent = "Import failed: " + e.message;
  }
});

const filesPanel = $("files-panel");
const filesBody = $("files-body");
const fileEditor = $("file-editor");
let editingFileName = null;
let selectedGlobalFiles = new Set();
const recordingsPanel = $("recordings-panel");
const recordingsBody = $("recordings-body");
let recordingsCache = [];
let recordingsActive = [];

function isTextLikeFile(file) {
  const type = String(file.type || "").toLowerCase();
  if (type.startsWith("text/")) return true;
  if (/^(application\/(json|xml|javascript|x-javascript|sql|yaml|x-yaml|toml|x-sh)|image\/svg\+xml)$/.test(type)) return true;
  const ext = String(file.name || "").split(".").pop().toLowerCase();
  return /^(txt|md|markdown|csv|tsv|json|jsonl|xml|yaml|yml|toml|ini|cfg|conf|log|js|mjs|cjs|ts|tsx|jsx|css|html|htm|py|rb|go|rs|java|c|h|cpp|hpp|cs|php|sh|ps1|bat|sql|svg)$/.test(ext);
}
function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error || new Error("read failed"));
    reader.readAsDataURL(file);
  });
}
function dataUrlToBlob(dataUrl) {
  const [head, body] = String(dataUrl).split(",");
  const mime = (head.match(/data:([^;]+)/) || [])[1] || "application/octet-stream";
  const bin = atob(body || "");
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}
function downloadBlob(name, blob) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = String(name).replace(/[\\/:*?"<>|]+/g, "_") || "agent-file";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
async function uploadFiles(list) {
  const files = [...list];
  if (!files.length) return;
  $("files-msg").textContent = `Uploading ${files.length} file(s)...`;
  let saved = 0;
  for (const file of files) {
    try {
      const text = isTextLikeFile(file);
      const content = text ? await file.text() : await readFileAsDataUrl(file);
      const res = await send({
        type: "save-file",
        sessionId: "global",
        file: {
          name: file.name,
          content,
          contentType: file.type || (text ? "text/plain" : "application/octet-stream"),
          tags: ["upload", "shared", text ? "text" : "binary"]
        }
      });
      if (!res || !res.ok) throw new Error((res && res.error) || "save failed");
      saved++;
      showToast(`Uploaded ${file.name}`);
    } catch (e) {
      showToast(`Upload failed: ${file.name}`, "error");
      $("files-msg").textContent = `Upload failed for ${file.name}: ${e.message}`;
    }
  }
  await refreshFiles();
  await refreshGlobalFiles();
  $("files-msg").textContent = `Uploaded ${saved}/${files.length} file(s).`;
}

function downloadText(name, text, type) {
  const blob = new Blob([text], { type: type || "text/plain" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = String(name).replace(/[\\/:*?"<>|]+/g, "_") || "agent-file.txt";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

async function fetchFile(name, sessionId = currentSessionId()) {
  const res = await send({ type: "get-file", sessionId, name });
  return res.file || null;
}

async function downloadFile(name, sessionId = currentSessionId()) {
  const rec = await fetchFile(name, sessionId);
  if (!rec) {
    $("files-msg").textContent = "File not found: " + name;
    return;
  }
  const content = rec.content || "";
  if (content.startsWith("data:") && !String(rec.contentType || "").startsWith("text/")) downloadBlob(rec.name, dataUrlToBlob(content));
  else downloadText(rec.name, content, rec.contentType || "text/plain");
  showToast("Downloaded " + rec.name);
}

async function deleteFile(name) {
  if (!confirm(`Delete "${name}"?`)) return;
  await send({ type: "delete-file", sessionId: currentSessionId(), name });
  await refreshFiles();
  showToast("Deleted " + name);
}

function renderFiles(files) {
  filesBody.innerHTML = "";
  const count = $("files-count");
  if (count) {
    count.textContent = String(files.length);
    count.classList.toggle("hot", files.length > 0);
  }
  if (!files.length) {
    const empty = document.createElement("div");
    empty.className = "skills-empty";
    empty.textContent = "No files in this session yet. The agent creates them with save_file.";
    filesBody.appendChild(empty);
    return;
  }
  for (const f of files) {
    const card = document.createElement("div");
    card.className = "skill-card";
    const head = document.createElement("div");
    head.className = "skill-head";
    const title = document.createElement("div");
    title.className = "skill-title";
    title.textContent = f.name;
    title.title = `${f.name} · ${f.chars || 0} chars${f.tags && f.tags.length ? " · " + f.tags.join(", ") : ""}`;
    const meta = document.createElement("div");
    meta.className = "skills-group";
    meta.textContent = `${f.chars || 0} chars · ${new Date(f.updatedAt || Date.now()).toLocaleString()}`;
    const actions = document.createElement("div");
    actions.className = "skill-actions";
    for (const [label, fn, cls] of [
      ["Edit", () => openFileEditor(f), "row-btn"],
      ["Download", () => downloadFile(f.name), "row-btn"],
      ["Delete", () => deleteFile(f.name), "row-btn danger"],
    ]) {
      const b = document.createElement("button");
      b.className = cls;
      b.textContent = label;
      b.addEventListener("click", (e) => { e.stopPropagation(); fn(); });
      actions.appendChild(b);
    }
    head.appendChild(title);
    card.append(head, meta, actions);
    filesBody.appendChild(card);
  }
}

async function refreshFiles() {
  try {
    const res = await send({ type: "list-files", sessionId: currentSessionId() });
    renderFiles(res.files || []);
  } catch (e) {
    $("files-msg").textContent = "Failed to load files: " + e.message;
  }
}

function globalFileCard(f) {
  const card = document.createElement("div");
  card.className = "skill-card";
  const head = document.createElement("div");
  head.className = "skill-head";
  const cb = document.createElement("input");
  cb.type = "checkbox";
  cb.style.width = "auto";
  cb.checked = selectedGlobalFiles.has(f.name);
  cb.addEventListener("change", () => {
    if (cb.checked) selectedGlobalFiles.add(f.name);
    else selectedGlobalFiles.delete(f.name);
  });
  const title = document.createElement("div");
  title.className = "skill-title";
  title.textContent = f.name;
  head.append(cb, title);
  const meta = document.createElement("div");
  meta.className = "skills-group";
  meta.textContent = `${f.chars || 0} chars · ${new Date(f.updatedAt || Date.now()).toLocaleString()}`;
  const actions = document.createElement("div");
  actions.className = "skill-actions";
  const add = (label, fn, cls) => {
    const b = document.createElement("button");
    b.className = cls;
    b.textContent = label;
    b.addEventListener("click", async (e) => {
      e.stopPropagation();
      try { await fn(); } catch (err) { showToast(err.message, "error"); }
    });
    actions.appendChild(b);
  };
  add("Download", () => downloadFile(f.name, "global"), "row-btn");
  add("Delete", async () => {
    if (!confirm(`Delete shared "${f.name}"?`)) return;
    const res = await send({ type: "delete-file", sessionId: "global", name: f.name });
    if (!res.ok) throw new Error(res.error || "delete failed");
    selectedGlobalFiles.delete(f.name);
    showToast("Deleted " + f.name);
    await refreshGlobalFiles();
    await refreshFiles();
  }, "row-btn danger");
  card.append(head, meta, actions);
  return card;
}

function renderGlobalFiles(files) {
  const body = $("global-files-body");
  body.innerHTML = "";
  const count = $("global-files-count");
  if (count) count.textContent = String(files.length);
  if (!files.length) {
    const empty = document.createElement("div");
    empty.className = "skills-empty";
    empty.textContent = "No shared files yet.";
    body.appendChild(empty);
    return;
  }
  for (const f of files) body.appendChild(globalFileCard(f));
}

async function refreshGlobalFiles() {
  try {
    const res = await send({ type: "list-files", sessionId: "global" });
    renderGlobalFiles(res.files || []);
  } catch (e) {
    $("files-msg").textContent = "Failed to load shared files: " + e.message;
  }
}

async function deleteGlobalFiles(names) {
  if (!names.length) {
    showToast("No shared files selected", "error");
    return;
  }
  if (!confirm(`Delete ${names.length} shared file(s)?`)) return;
  for (const name of names) {
    const res = await send({ type: "delete-file", sessionId: "global", name });
    if (!res.ok) throw new Error(res.error || "delete failed: " + name);
  }
  selectedGlobalFiles.clear();
  showToast(`Deleted ${names.length} shared file(s)`);
  await refreshGlobalFiles();
  await refreshFiles();
}

function siteOfUrl(url) {
  try { return new URL(String(url || "")).hostname.replace(/^www\./i, ""); } catch (e) { return ""; }
}
async function activeTabUrl() {
  try {
    const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    return tabs && tabs[0] ? String(tabs[0].url || "") : "";
  } catch (e) { return ""; }
}
async function refreshRecordingChip() {
  const chip = $("recording-chip");
  if (!chip) return;
  chip.hidden = false;
  const site = siteOfUrl(await activeTabUrl());
  if (!site) {
    $("recording-chip-count").textContent = "0";
    chip.title = "No records loaded. Click + to open records and start recording.";
    return;
  }
  try {
    const res = await send({ type: "recordings-list", site });
    const enabled = (res.recordings || []).filter((r) => r.enabled !== false && r.status !== "recording");
    const active = (res.active || []).filter((r) => String(r.site || "").toLowerCase() === site.toLowerCase());
    $("recording-chip-count").textContent = String(enabled.length);
    chip.title = active.length
      ? `Recording ${site} now. ${enabled.length} saved record(s) loaded for prompts. Click + to manage records.`
      : enabled.length
        ? `${enabled.length} saved record(s) loaded for ${site}; they are fed into prompts for this site. Click + to manage records.`
        : `No records for ${site} yet. Click + to open records and start recording.`;
  } catch (e) {
    $("recording-chip-count").textContent = "0";
    chip.title = "Click + to open records and start recording.";
  }
}
function fmtRecordingWhen(ts) {
  const n = Number(ts) || 0;
  if (!n) return "";
  return new Date(n).toLocaleString();
}
function fmtRecordingDuration(ms) {
  const s = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  if (!s) return "";
  if (s < 60) return s + "s";
  return Math.floor(s / 60) + "m " + (s % 60) + "s";
}
function recordingEventLines(events, max) {
  const list = Array.isArray(events) ? events : [];
  const lines = [];
  for (const e of list.slice(0, max || 300)) {
    const bits = [];
    if (e.type) bits.push(String(e.type).toUpperCase());
    if (e.selector) bits.push(e.selector);
    if (e.square) bits.push(e.square);
    if (e.text) bits.push(JSON.stringify(String(e.text).slice(0, 90)));
    if (e.value !== undefined && e.value !== "") bits.push("value=" + JSON.stringify(String(e.value).slice(0, 90)));
    if (e.key) bits.push("key=" + e.key);
    if (e.url) bits.push(e.url);
    if (Array.isArray(e.changes)) bits.push(e.changes.slice(0, 3).join("; "));
    lines.push(bits.join(" "));
  }
  if (list.length > (max || 300)) lines.push("... " + (list.length - (max || 300)) + " more events");
  return lines.join("\n");
}
function recordingCard(rec) {
  const card = document.createElement("div");
  card.className = "skill-card recording-card collapsed";
  const head = document.createElement("div");
  head.className = "skill-head";
  const caret = document.createElement("span");
  caret.className = "skill-caret";
  caret.textContent = "▸";
  const cb = document.createElement("input");
  cb.type = "checkbox";
  cb.className = "skill-toggle";
  cb.title = "Feed this record into prompts for this site";
  cb.checked = rec.enabled !== false;
  cb.addEventListener("click", (e) => e.stopPropagation());
  cb.addEventListener("change", async () => {
    try {
      const res = await send({ type: "recording-update", id: rec.id, patch: { enabled: cb.checked } });
      if (!res.ok) throw new Error(res.error || "update failed");
      rec.enabled = cb.checked;
      showToast(cb.checked ? "Record will be used in prompts" : "Record disabled");
    } catch (e) {
      cb.checked = !cb.checked;
      showToast(e.message, "error");
    }
  });
  const title = document.createElement("div");
  title.className = "skill-title";
  title.textContent = rec.site + " \u00b7 " + (rec.title || rec.url || "Recorded page");
  const badge = document.createElement("span");
  badge.className = "skill-badge";
  badge.textContent = rec.status === "recording" ? "REC" : (rec.enabled !== false ? "USE" : "OFF");
  head.append(cb, caret, title, badge);

  const meta = document.createElement("div");
  meta.className = "skills-group recording-meta";
  const dur = fmtRecordingDuration(rec.durationMs);
  meta.textContent = [fmtRecordingWhen(rec.createdAt), dur, (rec.eventCount || 0) + " events", rec.capped ? "capped" : "", rec.screenshot ? "screenshot" : "", rec.status || ""].filter(Boolean).join(" \u00b7 ");

  const analysis = document.createElement("div");
  analysis.className = "recording-analysis";
  analysis.textContent = rec.analysis || rec.description || (rec.analysisError ? "Analysis failed: " + rec.analysisError : "No analysis yet. Click Analyze.");

  const note = document.createElement("textarea");
  note.className = "recording-note";
  note.rows = 2;
  note.placeholder = "Your note for this record (optional)";
  note.value = rec.description || "";
  note.addEventListener("change", async () => {
    try {
      const res = await send({ type: "recording-update", id: rec.id, patch: { description: note.value } });
      if (!res.ok) throw new Error(res.error || "save failed");
      rec.description = note.value;
      showToast("Note saved");
    } catch (e) { showToast(e.message, "error"); }
  });

  const actions = document.createElement("div");
  actions.className = "skill-actions";
  const add = (label, fn, cls) => {
    const b = document.createElement("button");
    b.className = cls || "row-btn";
    b.textContent = label;
    b.addEventListener("click", async () => {
      try { await fn(b); } catch (e) { showToast(e.message, "error"); }
    });
    actions.appendChild(b);
    return b;
  };
  add("Analyze", async (btn) => {
    btn.disabled = true;
    btn.textContent = "Analyzing...";
    try {
      const res = await send({ type: "recording-analyze", id: rec.id });
      if (!res.ok) throw new Error(res.error || "analysis failed");
      await refreshRecordings();
    } finally {
      btn.disabled = false;
      btn.textContent = "Analyze";
    }
  });
  add("View events", async (btn) => {
    let pre = card.querySelector(".recording-events");
    if (pre && !pre.hidden) { pre.hidden = true; btn.textContent = "View events"; return; }
    if (!pre) {
      pre = document.createElement("pre");
      pre.className = "recording-events";
      body.insertBefore(pre, actions);
    }
    btn.disabled = true;
    try {
      const res = await send({ type: "recording-get", id: rec.id });
      if (!res.ok) throw new Error(res.error || "load failed");
      const recFull = res.recording || {};
      pre.textContent = recordingEventLines(recFull.events, 400) || "(no events)";
      pre.hidden = false;
      btn.textContent = "Hide events";
    } finally { btn.disabled = false; }
  });
  add("Download", async () => {
    const res = await send({ type: "recording-get", id: rec.id });
    if (!res.ok) throw new Error(res.error || "load failed");
    downloadText("recording-" + rec.site + "-" + rec.id + ".json", JSON.stringify(res.recording, null, 2), "application/json");
  });
  if (rec.screenshot) add("Screenshot", async () => downloadFile(rec.screenshot, "global"));
  add("Delete", async () => {
    if (!confirm("Delete this record? This cannot be undone.")) return;
    const res = await send({ type: "recording-delete", id: rec.id });
    if (!res.ok) throw new Error(res.error || "delete failed");
    await refreshRecordings();
    showToast("Record deleted");
  }, "row-btn danger");

  const body = document.createElement("div");
  body.className = "recording-body";
  body.hidden = true;
  body.append(analysis, note, actions);
  const setOpen = (open) => {
    card.classList.toggle("open", open);
    card.classList.toggle("collapsed", !open);
    body.hidden = !open;
    caret.textContent = open ? "▾" : "▸";
    head.title = open ? "Collapse this record" : "Expand this record";
  };
  head.addEventListener("click", (e) => {
    if (e.target.closest("input,button,textarea")) return;
    setOpen(!card.classList.contains("open"));
  });
  setOpen(false);
  card.append(head, meta, body);
  return card;
}
function renderRecordings() {
  recordingsBody.innerHTML = "";
  $("recordings-count").textContent = String(recordingsCache.length);
  const active = recordingsActive[0] || null;
  $("btn-recording-start").disabled = !!active;
  $("btn-recording-stop").disabled = !active;
  $("recording-msg").textContent = active
    ? "Recording " + active.site + " since " + fmtRecordingWhen(active.startedAt) + ". Interact with the site, then stop."
    : recordingsActive.length ? recordingsActive.length + " recordings active" : "";
  if (!recordingsCache.length) {
    const empty = document.createElement("div");
    empty.className = "skills-empty";
    empty.textContent = "No records yet. Open a site, click Start, use the site, then Stop.";
    recordingsBody.appendChild(empty);
    return;
  }
  for (const rec of recordingsCache) recordingsBody.appendChild(recordingCard(rec));
}
async function refreshRecordings() {
  try {
    const res = await send({ type: "recordings-list" });
    recordingsCache = res.recordings || [];
    recordingsActive = res.active || [];
    renderRecordings();
    refreshRecordingChip().catch(() => {});
  } catch (e) {
    $("recording-msg").textContent = "Failed to load records: " + e.message;
  }
}
async function openFileEditor(file) {
  editingFileName = file ? file.name : null;
  $("file-name").value = file ? file.name : "";
  $("file-content").value = "";
  $("file-content").readOnly = false;
  $("file-save").disabled = false;
  $("file-msg").textContent = "";
  fileEditor.hidden = false;
  if (file) {
    const rec = await fetchFile(file.name);
    if (rec) {
      const content = rec.content || "";
      const binary = content.startsWith("data:") && !String(rec.contentType || "").startsWith("text/");
      $("file-content").value = binary ? "" : content;
      $("file-content").readOnly = binary;
      $("file-save").disabled = binary;
      if (binary) $("file-msg").textContent = `Binary file (${rec.contentType || "unknown type"}). Use Download to open it.`;
    }
  }
  $("file-content").focus();
}

$("btn-files").addEventListener("click", async () => {
  skillsPanel.hidden = true;
  sessionSkillsPanel.hidden = true;
  memoryPanel.hidden = true;
  filesPanel.hidden = false;
  $("files-msg").textContent = "";
  fileEditor.hidden = true;
  await refreshGlobalFiles();
  await refreshFiles();
});
$("btn-close-files").addEventListener("click", () => {
  filesPanel.hidden = true;
  fileEditor.hidden = true;
});
async function openRecordingsPanel() {
  skillsPanel.hidden = true;
  sessionSkillsPanel.hidden = true;
  memoryPanel.hidden = true;
  filesPanel.hidden = true;
  recordingsPanel.hidden = false;
  await refreshRecordings();
}
$("btn-recordings").addEventListener("click", () => openRecordingsPanel());
$("btn-recording-chip-open").addEventListener("click", () => openRecordingsPanel());
$("btn-close-recordings").addEventListener("click", () => {
  recordingsPanel.hidden = true;
});
$("btn-recording-start").addEventListener("click", async () => {
  try {
    const res = await send({ type: "recording-start" });
    if (!res.ok) throw new Error(res.error || "could not start recording");
    showToast("Recording started");
    await refreshRecordings();
  } catch (e) {
    $("recording-msg").textContent = e.message;
    showToast(e.message, "error");
  }
});
$("btn-recording-stop").addEventListener("click", async () => {
  try {
    const active = recordingsActive[0];
    const res = await send({ type: "recording-stop", id: active ? active.id : "" });
    if (!res.ok) throw new Error(res.error || "could not stop recording");
    showToast("Recording stopped; analyzing record");
    await refreshRecordings();
    setTimeout(() => refreshRecordings().catch(() => {}), 2500);
  } catch (e) {
    $("recording-msg").textContent = e.message;
    showToast(e.message, "error");
  }
});
$("btn-files-new").addEventListener("click", () => openFileEditor(null));
$("btn-files-upload").addEventListener("click", () => $("file-upload").click());
$("file-upload").addEventListener("change", async () => {
  await uploadFiles($("file-upload").files);
  $("file-upload").value = "";
});
$("global-delete-selected").addEventListener("click", () => deleteGlobalFiles([...selectedGlobalFiles]).catch((e) => showToast(e.message, "error")));
$("global-delete-all").addEventListener("click", async () => {
  const res = await send({ type: "list-files", sessionId: "global" });
  await deleteGlobalFiles((res.files || []).map((f) => f.name)).catch((e) => showToast(e.message, "error"));
});
$("file-cancel").addEventListener("click", () => { fileEditor.hidden = true; });
$("file-save").addEventListener("click", async () => {
  const name = $("file-name").value.trim();
  if (!name) {
    $("file-msg").textContent = "Name is required";
    return;
  }
  const res = await send({ type: "save-file", sessionId: "global", file: { name, content: $("file-content").value } });
  if (res && res.ok) {
    showToast((res.result && res.result.existed ? "Updated " : "Created ") + name);
    await refreshFiles();
    await refreshGlobalFiles();
  } else {
    showToast("Save failed", "error");
    $("file-msg").textContent = "Save failed";
  }
});
$("file-download").addEventListener("click", () => {
  const name = $("file-name").value.trim() || "agent-file.txt";
  downloadText(name, $("file-content").value);
});

const memoryPanel = $("memory-panel");
let memoryMaxChars = 8000;
const memoryHistories = { global: [], session: [] };

function updateMemoryCount() {
  const max = memoryMaxChars || 8000;
  const g = $("global-memory").value.length;
  const s = $("session-memory").value.length;
  const gHist = memoryHistories.global.length;
  const sHist = memoryHistories.session.length;
  $("global-memory-count").textContent = `${g} / ${max} chars${gHist ? ` · ${gHist} previous` : ""}`;
  $("session-memory-count").textContent = `${s} / ${max} chars${sHist ? ` · ${sHist} previous` : ""}`;
  const gBtn = $("global-memory-restore");
  const sBtn = $("session-memory-restore");
  if (gBtn) gBtn.disabled = gHist === 0;
  if (sBtn) sBtn.disabled = sHist === 0;
}

async function refreshMemoryPanel() {
  const res = await send({ type: "get-memory", sessionId: currentSessionId() });
  if (!res || !res.ok) throw new Error((res && res.error) || "failed to load memory");
  memoryMaxChars = Number(res.maxChars) || 8000;
  $("global-memory").value = (res.global && res.global.content) || "";
  $("session-memory").value = (res.session && res.session.memory) || "";
  memoryHistories.global = (res.global && Array.isArray(res.global.history)) ? res.global.history : [];
  memoryHistories.session = (res.session && Array.isArray(res.session.history)) ? res.session.history : [];
  updateMemoryCount();
}

async function saveMemory(scope, clear, note) {
  const content = clear ? "" : $(scope === "global" ? "global-memory" : "session-memory").value;
  const res = await send({ type: "set-memory", scope, sessionId: currentSessionId(), content, clearThrough: true });
  if (!res || !res.ok) throw new Error((res && res.error) || "save failed");
  await refreshMemoryPanel();
  const label = scope === "global" ? "global" : "session";
  $("memory-msg").textContent = note || (clear
    ? `Cleared ${label} memory.`
    : `Saved ${label} memory (${content.length} chars).`);
  showToast(note || ((clear ? "Cleared " : "Saved ") + label + " memory"));
}

async function restoreMemory(scope) {
  const previous = memoryHistories[scope][0];
  if (!previous) return;
  const box = $(scope === "global" ? "global-memory" : "session-memory");
  box.value = previous.content;
  updateMemoryCount();
  await saveMemory(scope, false, `Restored previous ${scope === "global" ? "global" : "session"} memory (current version kept in history).`);
}

$("btn-memory").addEventListener("click", async () => {
  skillsPanel.hidden = true;
  sessionSkillsPanel.hidden = true;
  filesPanel.hidden = true;
  actionsPanel.hidden = true;
  scriptsPanel.hidden = true;
  memoryPanel.hidden = false;
  $("memory-msg").textContent = "";
  try { await refreshMemoryPanel(); } catch (e) {
    $("memory-msg").textContent = "Failed to load memory: " + e.message;
  }
});
$("btn-close-memory").addEventListener("click", () => { memoryPanel.hidden = true; });
$("global-memory").addEventListener("input", updateMemoryCount);
$("session-memory").addEventListener("input", updateMemoryCount);
for (const [id, scope] of [["global-memory-save", "global"], ["global-memory-clear", "global"], ["session-memory-save", "session"], ["session-memory-clear", "session"]]) {
  const btn = $(id);
  if (btn) btn.addEventListener("click", () => {
    saveMemory(scope, id.endsWith("-clear")).catch((e) => {
      $("memory-msg").textContent = "Save failed: " + e.message;
      showToast("Memory save failed: " + e.message, "error");
    });
  });
}
for (const [id, scope] of [["global-memory-restore", "global"], ["session-memory-restore", "session"]]) {
  const btn = $(id);
  if (btn) btn.addEventListener("click", () => {
    restoreMemory(scope).catch((e) => {
      $("memory-msg").textContent = "Restore failed: " + e.message;
      showToast("Memory restore failed: " + e.message, "error");
    });
  });
}

chrome.runtime.onMessage.addListener(async (msg) => {
  if (!msg) return;
  if (msg.type === "api-retry" || msg.type === "api-429-retry") {
    showRetryBanner(msg.seconds, msg.status || 429);
    return;
  }
  if (msg.type === "skills-changed") {
    if (Date.now() > suppressSkillToastUntil) {
      if (msg.action === "saved") showToast("Saved skill " + (msg.name || ""));
      else if (msg.action === "deleted") showToast("Deleted skill " + (msg.name || ""));
      else if (msg.action === "imported") showToast(`Imported ${msg.added || 0} new, ${msg.updated || 0} updated skill${(msg.added || 0) + (msg.updated || 0) === 1 ? "" : "s"}`);
    }
    await refreshSkillCount();
    if (!skillsPanel.hidden) await refreshLibrary();
    if (!sessionSkillsPanel.hidden) await refreshSessionSkills();
    if (!filesPanel.hidden) await refreshFiles();
    return;
  }
  if (msg.type === "scheduled-changed") {
    showToast("Saved scheduled event " + (msg.name || ""));
    refreshScheduledBadge();
    return;
  }
  if (msg.type === "log" && !logsPanel.hidden) {
    renderLogs([...currentLogs, msg.entry]);
    return;
  }
  if (msg.type === "files-changed") {
    if (!msg.sessionId || msg.sessionId === currentId) {
      showToast((msg.action === "deleted" ? "Deleted " : "Saved ") + (msg.name || "file"));
      if (!filesPanel.hidden) await refreshFiles();
    }
    if (msg.sessionId === "global" && !filesPanel.hidden) await refreshGlobalFiles();
    return;
  }
  if (msg.sessionId !== currentId) return;
  lastEventAt = Date.now();
  if (msg.type === "queued") {
    appendQueuedNote(msg.text, msg.position);
    return;
  }
  if (msg.type === "dequeued") {
    const note = queuedNotes.shift();
    if (note) note.remove();
    refreshQueuedPositions();
    // Message only enters the timeline when it is actually handed to the agent.
    appendUserBubble(msg.text);
    ensureWorkingRow("Thinking");
    return;
  }
  if (msg.type === "queue-cleared") {
    while (queuedNotes.length) {
      const note = queuedNotes.shift();
      if (note) note.remove();
    }
    queueBar.hidden = true;
    const div = document.createElement("div");
    div.className = "msg tool";
    div.innerHTML = `<span class="tool-name">QUEUE CLEARED</span><pre>${escapeHtml(String(msg.count || 0))} queued message(s) were discarded because the run ended.</pre>`;
    stream.appendChild(div);
    scrollBottom();
    return;
  }
  if (msg.type === "status") {
    clearRetryBanner();
    const labels = { thinking: "Thinking", running: "Working", compacting: "Compacting memory", retrying: "Retrying empty response" };
    updateStatus(msg.status, "", labels[msg.status] || (msg.detail || ""));
    if (msg.detail) $("context-hint").textContent = msg.detail || "";
  } else if (msg.type === "reasoning") {
    ensureWorkingRow("Thinking");
    let block = stream.querySelector(".msg.reasoning:last-of-type");
    if (!block || block.dataset.live !== "1") {
      block = document.createElement("details");
      block.className = "msg reasoning";
      block.dataset.live = "1";
      block.open = false;
      block.innerHTML = `<summary>Thinking…</summary><div class="think-body"></div>`;
      stream.appendChild(block);
      const empty = stream.querySelector(".empty");
      if (empty) empty.remove();
    }
    block.querySelector(".think-body").textContent += msg.text;
    scrollBottom();
  } else if (msg.type === "delta") {
    removeWorkingRow();
    let last = stream.querySelector(".msg.assistant:last-of-type");
    if (!last || last.dataset.live !== "1") {
      last = document.createElement("div");
      last.className = "msg assistant";
      last.dataset.live = "1";
    last.innerHTML = `<span class="role">Agent</span><span class="msg-ts">${fmtTs(Date.now())}</span><span class="msg-timer"></span><span class="body"></span>`;
    stream.appendChild(last);
    last.dataset.live = "1";
    last.dataset.started = String(Date.now());
    addCopyBtn(last, () => last.querySelector(".body").textContent);
    startMsgTimer(last);
    const empty = stream.querySelector(".empty");
      if (empty) empty.remove();
    }
    last.querySelector(".body").textContent += msg.text;
    scrollBottom();
  } else if (msg.type === "tool" || msg.type === "tool_result") {
    clearRetryBanner();
    const div = document.createElement("div");
    div.className = "msg tool";
    const label = msg.type === "tool" ? `CALL ${escapeHtml(msg.name)}` : `RESULT ${escapeHtml(msg.name)}`;
    const body = msg.type === "tool"
      ? escapeHtml(JSON.stringify(msg.args, null, 2).slice(0, 2000))
      : escapeHtml(String(msg.result).slice(0, 2000));
    if (collapseTools) {
      div.innerHTML = `<details class="tool-details"><summary class="tool-name">${label}</summary><pre>${body}</pre></details>`;
    } else {
      div.innerHTML = `<span class="tool-name">${label}</span><pre>${body}</pre>`;
    }
    stream.appendChild(div);
    ensureWorkingRow(msg.type === "tool" ? `Calling ${msg.name}` : "Working");
  } else if (msg.type === "compacted") {
    clearRetryBanner();
    $("context-hint").textContent = `Memory compacted (~${msg.tokens} tokens)`;
    ensureWorkingRow("Compacting memory");
  } else if (msg.type === "screenshot") {
    const div = document.createElement("div");
    div.className = "msg user";
    div.innerHTML = `<span class="role">You</span>Screenshot captured:<div style="margin-top:6px"><img src="${escapeHtml(msg.image)}" style="max-width:100%;border-radius:6px;border:1px solid var(--line)" alt="screenshot" /></div>`;
    stream.appendChild(div);
    scrollBottom();
  } else if (msg.type === "done") {
    clearRetryBanner();
    $("context-hint").textContent = "";
    removeWorkingRow();
    stream.querySelectorAll(".msg.assistant[data-live='1']").forEach((el) => {
      el.dataset.live = "0";
      stopMsgTimer(el);
    });
    rendered = -1;
    await loadSessions();
    await renderSession(true);
  }
});

(async () => {
  try {
    const session = await loadSessions();
    await renderSession(true);
    await refreshSkillCount();
    refreshPageScripts().catch(() => {});
    // A session persisted as "running" but no longer executing means the worker
    // was suspended mid-turn (or the panel was closed). Clear the stale state.
    if (session && session.status === "running") {
      const res = await send({ type: "ping", sessionId: session.id }).catch(() => null);
      if (res && res.running === false) markStuck();
    }
  } catch (e) {
    const div = document.createElement("div");
    div.className = "msg tool";
    div.innerHTML = `<span class="tool-name">STARTUP ERROR</span><pre>${escapeHtml(e.message || String(e))}</pre>`;
    stream.appendChild(div);
    updateStatus("error", e.message || String(e));
  }
})();

const creditLink = document.getElementById("credit-link");
if (creditLink) {
  creditLink.addEventListener("click", (e) => {
    e.preventDefault();
    chrome.tabs.create({ url: creditLink.href });
  });
}

const ACTIONS_KEY = "cca_actions_v1";
const DEFAULT_ACTIONS = [
  { id: "default-summarize", name: "Summarize page", prompt: "Summarize this page in a few clear bullets." },
  { id: "default-explain", name: "Explain page", prompt: "Explain what this page is about and what I can do here." },
  { id: "default-action-items", name: "Action items", prompt: "Extract the action items and next steps from this page." },
  { id: "default-links", name: "Important links", prompt: "List the important links on this page with their text and URLs." },
  { id: "default-screenshot", name: "Screenshot + download", prompt: "Take a full-page screenshot of this page and download it as a PNG." },
  { id: "default-translate", name: "Translate page", prompt: "Translate the main content of this page into English, keeping the structure." },
];
const actionsPanel = $("actions-panel");
const actionsBody = $("actions-body");
const actionEditor = $("action-editor");
let actions = loadActions();
let editingActionId = null;

function loadActions() {
  try {
    const raw = localStorage.getItem(ACTIONS_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (Array.isArray(parsed)) return parsed.filter((a) => a && a.prompt).map((a) => ({ id: String(a.id || a.prompt), name: String(a.name || "Action"), prompt: String(a.prompt) }));
  } catch (e) {}
  return DEFAULT_ACTIONS.map((a) => ({ ...a }));
}
function persistActions() {
  localStorage.setItem(ACTIONS_KEY, JSON.stringify(actions));
}
let draggingActionId = null;
function renderActions() {
  actionsBody.innerHTML = "";
  $("actions-count").textContent = String(actions.length);
  if (!actions.length) {
    const empty = document.createElement("div");
    empty.className = "skills-empty";
    empty.textContent = "No actions yet. Add one with + Add.";
    actionsBody.appendChild(empty);
    return;
  }
  for (const action of actions) {
    const card = document.createElement("div");
    card.className = "skill-card action-card";
    card.draggable = true;
    card.dataset.id = action.id;
    const head = document.createElement("div");
    head.className = "skill-head";
    const drag = document.createElement("span");
    drag.className = "action-drag";
    drag.textContent = "≡";
    drag.title = "Drag to reorder";
    drag.addEventListener("click", (e) => e.stopPropagation());
    const title = document.createElement("div");
    title.className = "skill-title";
    title.textContent = action.name;
    title.title = action.prompt;
    head.append(drag, title);
    const row = document.createElement("div");
    row.className = "skill-actions";
    const addBtn = (label, fn, cls) => {
      const b = document.createElement("button");
      b.className = cls;
      b.textContent = label;
      b.addEventListener("click", async (e) => {
        e.stopPropagation();
        try { await fn(); } catch (err) { showToast(err.message, "error"); }
      });
      row.appendChild(b);
    };
    addBtn("Send", () => sendAction(action), "row-btn");
    addBtn("Edit", () => openActionEditor(action), "row-btn");
    addBtn("Del", async () => {
      if (!confirm(`Delete action "${action.name}"?`)) return;
      actions = actions.filter((a) => a.id !== action.id);
      persistActions();
      renderActions();
      showToast("Deleted action " + action.name);
    }, "row-btn danger");
    card.append(head, row);
    card.addEventListener("click", () => sendAction(action));
    card.addEventListener("dragstart", (e) => {
      if (e.target.closest("button")) { e.preventDefault(); return; }
      draggingActionId = action.id;
      card.classList.add("dragging");
      e.dataTransfer.effectAllowed = "move";
      try { e.dataTransfer.setData("text/plain", action.id); } catch (err) {}
    });
    card.addEventListener("dragend", () => {
      draggingActionId = null;
      card.classList.remove("dragging");
      actionsBody.querySelectorAll(".drag-over").forEach((el) => el.classList.remove("drag-over"));
    });
    card.addEventListener("dragover", (e) => {
      if (!draggingActionId || draggingActionId === action.id) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      card.classList.add("drag-over");
    });
    card.addEventListener("dragleave", () => card.classList.remove("drag-over"));
    card.addEventListener("drop", (e) => {
      e.preventDefault();
      card.classList.remove("drag-over");
      if (!draggingActionId || draggingActionId === action.id) return;
      const from = actions.findIndex((a) => a.id === draggingActionId);
      const to = actions.findIndex((a) => a.id === action.id);
      if (from < 0 || to < 0) return;
      const [moved] = actions.splice(from, 1);
      actions.splice(to, 0, moved);
      draggingActionId = null;
      persistActions();
      renderActions();
    });
    actionsBody.appendChild(card);
  }
}
function openActionEditor(action) {
  editingActionId = action ? action.id : null;
  $("action-name").value = action ? action.name : "";
  $("action-prompt").value = action ? action.prompt : "";
  $("action-msg").textContent = "";
  actionEditor.hidden = false;
  $("action-prompt").focus();
}
function closeActionEditor() {
  editingActionId = null;
  actionEditor.hidden = true;
}
async function sendAction(action) {
  actionsPanel.hidden = true;
  input.value = action.prompt;
  showToast("Sent: " + action.name);
  await submit();
}
$("btn-actions").addEventListener("click", () => {
  actionsPanel.hidden = false;
  skillsPanel.hidden = true;
  sessionSkillsPanel.hidden = true;
  filesPanel.hidden = true;
  scriptsPanel.hidden = true;
  memoryPanel.hidden = true;
  renderActions();
});
$("btn-close-actions").addEventListener("click", () => { actionsPanel.hidden = true; });
$("btn-actions-add").addEventListener("click", () => openActionEditor(null));
$("action-cancel").addEventListener("click", closeActionEditor);
$("action-save").addEventListener("click", () => {
  const promptText = $("action-prompt").value.trim();
  const name = $("action-name").value.trim() || promptText.slice(0, 40) || "Action";
  if (!promptText) {
    $("action-msg").textContent = "The message is required";
    return;
  }
  if (editingActionId) {
    const existing = actions.find((a) => a.id === editingActionId);
    if (existing) { existing.name = name; existing.prompt = promptText; }
    showToast("Updated action " + name);
  } else {
    actions.push({ id: "a_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 7), name, prompt: promptText });
    showToast("Added action " + name);
  }
  persistActions();
  closeActionEditor();
  renderActions();
});
for (const id of ["btn-skills", "btn-skills-open", "btn-files", "btn-memory", "btn-logs"]) {
  const b = $(id);
  if (b) b.addEventListener("click", () => { actionsPanel.hidden = true; });
}

const scriptsPanel = $("scripts-panel");
const scriptsBody = $("scripts-body");
const scriptEditor = $("script-editor");
let userScripts = [];
let editingScriptId = null;
let scriptsAvailable = false;
let pageScriptsCache = [];

let lastPageScriptsSig = "";
async function refreshPageScripts() {
  try {
    const res = await send({ type: "page-scripts" });
    pageScriptsCache = res.scripts || [];
    const sig = pageScriptsCache.map((s) => s.id).join("|");
    const changed = sig !== lastPageScriptsSig;
    lastPageScriptsSig = sig;
    const chip = $("page-scripts-chip");
    chip.hidden = false;
    $("page-scripts-count").textContent = String(pageScriptsCache.length);
    if (!pageScriptsCache.length) {
      chip.title = `No user scripts loaded on ${res.url || "this page"}`;
      $("btn-page-scripts-open").title = "Open user scripts";
    } else {
      const names = pageScriptsCache.map((s) => s.name).join(", ");
      chip.title = `${pageScriptsCache.length} user script${pageScriptsCache.length === 1 ? "" : "s"} loaded on ${res.url || "this page"}: ${names}`;
      $("btn-page-scripts-open").title = `Loaded on this page: ${names}`;
    }
    if (changed && !$("scripts-panel").hidden) renderScripts();
  } catch (e) {
    const chip = $("page-scripts-chip");
    if (chip) {
      chip.hidden = false;
      $("page-scripts-count").textContent = "0";
      chip.title = "Could not read page scripts";
    }
  }
}
$("btn-page-scripts-open").addEventListener("click", () => $("btn-scripts").click());
setInterval(() => { if (!document.hidden) refreshPageScripts(); }, 5000);
window.addEventListener("focus", () => refreshPageScripts());
if (chrome.tabs && chrome.tabs.onActivated) chrome.tabs.onActivated.addListener(() => refreshPageScripts());
if (chrome.tabs && chrome.tabs.onUpdated) chrome.tabs.onUpdated.addListener((id, info) => { if (info.status === "complete" || info.url) refreshPageScripts(); });

function showScriptError(text) {
  const box = $("script-error-box");
  if (!box) return;
  box.hidden = false;
  $("script-error").textContent = String(text || "Unknown error");
}
function clearScriptError() {
  const box = $("script-error-box");
  if (box) box.hidden = true;
  const pre = $("script-error");
  if (pre) pre.textContent = "";
}
$("script-error-copy").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText($("script-error").textContent || "");
    showToast("Error copied");
  } catch (e) {
    showToast("Clipboard blocked", "error");
  }
});

async function loadScripts() {
  try {
    const res = await send({ type: "list-scripts" });
    userScripts = res.scripts || [];
    scriptsAvailable = !!res.available;
    let warning = "";
    if (scriptsAvailable) {
      const status = await send({ type: "scripts-status" }).catch((e) => ({ ok: false, error: e.message }));
      if (status && status.ok === false) {
        scriptsAvailable = false;
        warning = status.error || "User scripts are not enabled.";
      }
    } else {
      warning = "User scripts are not enabled. Open chrome://extensions → Agent Huang → Details and turn on Allow User Scripts, then click Sync.";
    }
    const scriptsMsg = $("scripts-msg");
    scriptsMsg.className = "skills-msg" + (warning ? " warn" : "");
    scriptsMsg.textContent = warning;
    renderScripts();
    refreshPageScripts().catch(() => {});
  } catch (e) {
    const scriptsMsg = $("scripts-msg");
    scriptsMsg.className = "skills-msg warn";
    scriptsMsg.textContent = "Failed to load scripts: " + e.message;
  }
}

function renderScripts() {
  scriptsBody.innerHTML = "";
  $("scripts-count").textContent = String(userScripts.length);
  if (!userScripts.length) {
    const empty = document.createElement("div");
    empty.className = "skills-empty";
    empty.textContent = "No user scripts yet. Click + New and paste a Tampermonkey script.";
    scriptsBody.appendChild(empty);
    return;
  }
  for (const s of userScripts) {
    const onPage = pageScriptsCache.some((p) => p.id === s.id);
    const card = document.createElement("div");
    card.className = "skill-card" + (onPage ? " on-page" : "");
    const head = document.createElement("div");
    head.className = "skill-head";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.className = "skill-toggle";
    cb.checked = !!s.enabled;
    cb.title = "Enable or disable";
    cb.addEventListener("click", (e) => e.stopPropagation());
    cb.addEventListener("change", async () => {
      try {
        const res = await send({ type: "set-script-enabled", id: s.id, enabled: cb.checked });
        if (res.sync && res.sync.ok === false) showToast(res.sync.error, "error");
        else showToast((cb.checked ? "Enabled " : "Disabled ") + s.name);
        await loadScripts();
      } catch (e) { showToast(e.message, "error"); }
    });
    const title = document.createElement("div");
    title.className = "skill-title";
    title.textContent = s.name || "User script";
    title.title = (s.matches || []).join("\n");
    head.append(cb, title);
    if (onPage) {
      const badge = document.createElement("span");
      badge.className = "skill-badge on";
      badge.textContent = "ON PAGE";
      badge.title = "This script is loaded on the current page";
      head.appendChild(badge);
    }
    const meta = document.createElement("div");
    meta.className = "skills-group";
    meta.textContent = `${(s.matches || ["<all_urls>"]).join(", ")} · ${s.world || "MAIN"} · ${s.runAt || "document_idle"}${s.allFrames ? " · all frames" : ""}`;
    const row = document.createElement("div");
    row.className = "skill-actions";
    const addBtn = (label, fn, cls) => {
      const b = document.createElement("button");
      b.className = cls;
      b.textContent = label;
      b.addEventListener("click", async (e) => {
        e.stopPropagation();
        try { await fn(); } catch (err) { showToast(err.message, "error"); }
      });
      row.appendChild(b);
    };
    addBtn("Edit", () => openScriptEditor(s), "row-btn");
    addBtn("Export", () => exportUserScript(s), "row-btn");
    addBtn("Del", async () => {
      if (!confirm(`Delete script "${s.name}"?`)) return;
      const res = await send({ type: "delete-script", id: s.id });
      if (res.sync && res.sync.ok === false) showToast(res.sync.error, "error");
      else showToast("Deleted script " + s.name);
      await loadScripts();
    }, "row-btn danger");
    card.append(head, meta, row);
    scriptsBody.appendChild(card);
  }
}

function stripUserScriptBlocks(code) {
  let out = String(code || "");
  const block = /\/\/[^\S\r\n]*==UserScript==[\s\S]*?\/\/[^\S\r\n]*==\/UserScript==[^\S\r\n]*\r?\n?/;
  let prev;
  do {
    prev = out;
    out = out.replace(/^\s*(?:\/\/[^\S\r\n]*==UserScript==[\s\S]*?\/\/[^\S\r\n]*==\/UserScript==[^\S\r\n]*\r?\n?)+/, "");
    if (block.test(out)) out = out.replace(block, "");
  } while (out !== prev);
  return out;
}

function parseUserScript(text) {
  const meta = { name: "", version: "", description: "", matches: [], excludeMatches: [], grants: [], requires: [], runAt: "document_idle", noframes: false };
  const block = String(text).match(/\/\/\s*==UserScript==([\s\S]*?)\/\/\s*==\/UserScript==/);
  if (!block) return { meta, code: String(text), hasMeta: false };
  for (const line of block[1].split(/\r?\n/)) {
    const m = line.match(/^\s*\/\/\s*@(\S+)\s*(.*)$/);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const val = m[2].trim();
    if (!val) continue;
    if (key === "name") meta.name = val;
    else if (key === "version") meta.version = val;
    else if (key === "description") meta.description = val;
    else if (key === "match") meta.matches.push(val);
    else if (key === "include" && /^https?:\/\//i.test(val)) meta.matches.push(val);
    else if (key === "exclude") meta.excludeMatches.push(val);
    else if (key === "grant") meta.grants.push(val);
    else if (key === "require") meta.requires.push(val);
    else if (key === "noframes") meta.noframes = true;
    else if (key === "run-at") meta.runAt = val === "document-start" ? "document_start" : (val === "document-end" ? "document_end" : "document_idle");
  }
  return { meta, code: stripUserScriptBlocks(String(text).slice(block.index + block[0].length)), hasMeta: true };
}

function buildGmShim(meta) {
  const prefix = "gm:" + String(meta.name || "script").replace(/[^\w.-]+/g, "_") + ":";
  const info = {
    script: {
      name: meta.name || "User script",
      version: meta.version || "",
      description: meta.description || "",
      matches: meta.matches || [],
      runAt: meta.runAt || "",
    },
    scriptHandler: "Agent Huang",
    version: "1.0",
  };
  return `(function(){
  const PREFIX = ${JSON.stringify(prefix)};
  const listeners = {};
  const parse = (v, d) => { try { return v === null ? d : JSON.parse(v); } catch (e) { return d; } };
  const emit = (k, o, v, remote) => { for (const l of (listeners[k] || []).slice()) { try { l.cb(k, o, v, remote); } catch (e) {} } };
  window.GM_info = ${JSON.stringify(info)};
  window.unsafeWindow = window;
  window.GM_getValue = (k, d) => parse(localStorage.getItem(PREFIX + k), d);
  window.GM_setValue = (k, v) => { const o = parse(localStorage.getItem(PREFIX + k), undefined); localStorage.setItem(PREFIX + k, JSON.stringify(v)); emit(k, o, v, false); };
  window.GM_deleteValue = (k) => { const o = parse(localStorage.getItem(PREFIX + k), undefined); localStorage.removeItem(PREFIX + k); emit(k, o, undefined, false); };
  window.GM_listValues = () => { const out = []; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.startsWith(PREFIX)) out.push(k.slice(PREFIX.length)); } return out; };
  window.GM_getValues = (keys) => {
    const out = {};
    if (!keys) { for (const k of window.GM_listValues()) out[k] = window.GM_getValue(k); return out; }
    if (Array.isArray(keys)) { for (const k of keys) out[k] = window.GM_getValue(k); return out; }
    for (const k of Object.keys(keys)) out[k] = window.GM_getValue(k, keys[k]);
    return out;
  };
  window.GM_setValues = (obj) => { for (const k of Object.keys(obj || {})) window.GM_setValue(k, obj[k]); };
  window.GM_deleteValues = (keys) => { for (const k of (Array.isArray(keys) ? keys : Object.keys(keys || {}))) window.GM_deleteValue(k); };
  window.GM_addValueChangeListener = (k, cb) => {
    const id = k + ':' + Math.random().toString(36).slice(2);
    (listeners[k] = listeners[k] || []).push({ id, cb });
    return id;
  };
  window.GM_removeValueChangeListener = (id) => {
    for (const k of Object.keys(listeners)) listeners[k] = listeners[k].filter((l) => l.id !== id);
  };
  window.addEventListener('storage', (ev) => {
    if (!ev.key || ev.key.indexOf(PREFIX) !== 0) return;
    const k = ev.key.slice(PREFIX.length);
    emit(k, parse(ev.oldValue, undefined), parse(ev.newValue, undefined), true);
  });
  window.GM_addStyle = (css) => { const s = document.createElement('style'); s.textContent = css; (document.head || document.documentElement).appendChild(s); return s; };
  window.GM_addElement = (parent, tag, attrs) => {
    if (typeof parent === 'string') { attrs = tag; tag = parent; parent = document.head; }
    const el = document.createElement(tag);
    for (const k of Object.keys(attrs || {})) {
      if (k === 'textContent') el.textContent = attrs[k];
      else el.setAttribute(k, attrs[k]);
    }
    (parent || document.head).appendChild(el);
    return el;
  };
  window.GM_setClipboard = (text) => navigator.clipboard.writeText(String(text));
  window.GM_log = (...a) => console.log(...a);
  window.GM_notification = (text, title, image, onclick) => {
    if (text && typeof text === 'object') { const o = text; onclick = o.onclick; image = o.image; title = o.title; text = o.text; }
    try {
      const n = new Notification(title || 'Agent Huang', { body: String(text || ''), icon: image || undefined });
      if (onclick) n.onclick = onclick;
      return n;
    } catch (e) { return null; }
  };
  window.GM_openInTab = (url, opts) => {
    const w = window.open(url, '_blank');
    if (w && opts && opts.active === false) { try { w.blur(); } catch (e) {} }
    return {
      window: w,
      close: () => { try { w.close(); } catch (e) {} },
      focus: () => { try { w.focus(); } catch (e) {} },
      onclose: null,
    };
  };
  window.__gmMenuCommands = window.__gmMenuCommands || {};
  window.GM_registerMenuCommand = (name, fn, accessKey) => {
    const id = 'menu:' + Math.random().toString(36).slice(2);
    window.__gmMenuCommands[id] = { name, fn, accessKey };
    return id;
  };
  window.GM_unregisterMenuCommand = (id) => { delete window.__gmMenuCommands[id]; };
  window.GM_getResourceText = () => '';
  window.GM_getResourceURL = () => '';
  window.GM_download = (url, name, onload, onerror) => {
    try {
      const a = document.createElement('a');
      a.href = typeof url === 'string' ? url : url.url;
      a.download = (typeof name === 'string' ? name : (name && name.name)) || '';
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      a.remove();
      if (onload) setTimeout(() => onload({ readyState: 4, status: 200 }), 100);
    } catch (e) { if (onerror) onerror(e); }
  };
  window.GM_xmlhttpRequest = (opts) => {
    const controller = new AbortController();
    const timer = opts.timeout ? setTimeout(() => { try { controller.abort(); } catch (e) {} if (opts.ontimeout) opts.ontimeout({}); }, opts.timeout) : null;
    fetch(opts.url, { method: opts.method || 'GET', headers: opts.headers || {}, body: opts.data, signal: controller.signal })
      .then(async (r) => {
        let response, responseText = '';
        if (opts.responseType === 'arraybuffer' || opts.responseType === 'blob') {
          response = opts.responseType === 'blob' ? await r.blob() : await r.arrayBuffer();
        } else {
          responseText = await r.text();
          response = responseText;
          if (opts.responseType === 'json') { try { response = JSON.parse(responseText); } catch (e) { response = null; } }
        }
        const res = { status: r.status, statusText: r.statusText, responseText, response, finalUrl: r.url, readyState: 4 };
        if (opts.onreadystatechange) opts.onreadystatechange(res);
        if (opts.onload) opts.onload(res);
      })
      .catch((e) => {
        if (e && e.name === 'AbortError') { if (opts.ontimeout) opts.ontimeout(e); }
        else if (opts.onerror) opts.onerror(e);
      })
      .finally(() => { if (timer) clearTimeout(timer); });
    return { abort: () => { try { controller.abort(); } catch (e) {} } };
  };
  window.GM = window.GM || {};
  for (const n of ['getValue','setValue','deleteValue','listValues','getValues','setValues','deleteValues','addValueChangeListener','removeValueChangeListener','addStyle','addElement','setClipboard','log','notification','openInTab','registerMenuCommand','unregisterMenuCommand','xmlhttpRequest','download']) window.GM[n] = window['GM_' + n];
  window.GM.info = window.GM_info;
})();\n`;
}

function tampermonkeyText(s) {
  const matches = (s.matches && s.matches.length ? s.matches : ["<all_urls>"]).map((m) => m === "<all_urls>" ? "*://*/*" : m);
  const lines = ["// ==UserScript=="];
  lines.push("// @name         " + (s.name || "User script"));
  lines.push("// @namespace    agent-huang");
  lines.push("// @version      1.0.0");
  lines.push("// @description  Managed by Agent Huang");
  for (const m of matches) lines.push("// @match        " + m);
  for (const m of (s.excludeMatches || [])) lines.push("// @exclude      " + m);
  lines.push("// @grant        " + (s.world === "ISOLATED" ? "GM_setValue" : "none"));
  lines.push("// @run-at       " + (s.runAt === "document_start" ? "document-start" : (s.runAt === "document_end" ? "document-end" : "document-idle")));
  if (s.allFrames === false) lines.push("// @noframes");
  lines.push("// ==/UserScript==");
  lines.push("");
  lines.push(stripUserScriptBlocks(s.code || "").replace(/^\n+/, ""));
  return lines.join("\n");
}
function exportUserScript(s) {
  const name = String(s.name || "user-script").replace(/[\\/:*?"<>|]+/g, "_");
  downloadText(name + ".user.js", tampermonkeyText(s), "text/javascript");
  showToast("Exported " + (s.name || "script"));
}

function openScriptEditor(s) {
  editingScriptId = s ? s.id : null;
  $("script-source").value = s ? tampermonkeyText(s) : [
    "// ==UserScript==",
    "// @name         My script",
    "// @match        https://example.com/*",
    "// @grant        none",
    "// @run-at       document-idle",
    "// ==/UserScript==",
    "",
    "// your code"
  ].join("\n");
  $("script-msg").textContent = "";
  clearScriptError();
  scriptEditor.hidden = false;
  $("script-source").focus();
}
function closeScriptEditor() {
  editingScriptId = null;
  scriptEditor.hidden = true;
}

$("btn-scripts").addEventListener("click", async () => {
  scriptsPanel.hidden = false;
  actionsPanel.hidden = true;
  skillsPanel.hidden = true;
  sessionSkillsPanel.hidden = true;
  filesPanel.hidden = true;
  memoryPanel.hidden = true;
  await loadScripts();
});
$("btn-close-scripts").addEventListener("click", () => { scriptsPanel.hidden = true; });
$("btn-scripts-add").addEventListener("click", () => openScriptEditor(null));
$("script-cancel").addEventListener("click", closeScriptEditor);
$("btn-scripts-sync").addEventListener("click", async () => {
  try {
    const res = await send({ type: "sync-scripts" });
    if (res.ok) showToast(`Synced ${res.count || 0} script(s)`);
    else showToast(res.error || "Sync failed", "error");
  } catch (e) { showToast(e.message, "error"); }
});
$("script-save").addEventListener("click", async () => {
  clearScriptError();
  const source = $("script-source").value;
  const { meta, code } = parseUserScript(source);
  if (!code.trim()) {
    $("script-msg").textContent = "The script code is required";
    showScriptError("The script code is required");
    return;
  }
  const notes = [];
  let prefix = "";
  for (const url of meta.requires) {
    try {
      const r = await fetch(url, { credentials: "omit" });
      if (!r.ok) throw new Error("HTTP " + r.status);
      prefix += `\n// ---- @require ${url} ----\n` + await r.text() + "\n";
    } catch (e) {
      notes.push(`Could not load @require ${url}: ${e.message}`);
    }
  }
  const world = meta.grants.length && !meta.grants.includes("none") ? "ISOLATED" : "MAIN";
  try {
    const res = await send({
      type: "save-script",
      script: {
        id: editingScriptId,
        name: meta.name || "User script",
        code: buildGmShim(meta) + prefix + code,
        matches: meta.matches.length ? meta.matches : ["<all_urls>"],
        excludeMatches: meta.excludeMatches,
        allFrames: !meta.noframes,
        world,
        runAt: meta.runAt
      }
    });
    if (res.sync && res.sync.ok === false) {
      $("script-msg").textContent = res.sync.error;
      showScriptError(res.sync.error);
      showToast(res.sync.error, "error");
    } else {
      showToast((editingScriptId ? "Updated " : "Created ") + "script " + (meta.name || ""));
      closeScriptEditor();
    }
    if (notes.length) showScriptError(notes.join("\n"));
    await loadScripts();
  } catch (e) {
    $("script-msg").textContent = "Save failed: " + e.message;
    showScriptError("Save failed: " + e.message);
    showToast("Save failed: " + e.message, "error");
  }
});
for (const id of ["btn-actions", "btn-skills", "btn-skills-open", "btn-files", "btn-memory", "btn-logs"]) {
  const b = $(id);
  if (b) b.addEventListener("click", () => { scriptsPanel.hidden = true; });
}
async function refreshUserScriptsWarning() {
  const el = $("userscripts-warning");
  if (!el) return;
  try {
    const res = await send({ type: "scripts-status" });
    if (res && res.ok) {
      el.hidden = true;
      el.textContent = "";
    } else {
      el.hidden = false;
      el.textContent = "User Scripts disabled: " + ((res && res.error) || "enable Allow User Scripts in chrome://extensions → Agent Huang → Details.");
    }
  } catch (e) {
    el.hidden = true;
  }
}
refreshUserScriptsWarning();
setInterval(refreshUserScriptsWarning, 15000);
refreshRecordingChip().catch(() => {});
window.addEventListener("focus", () => refreshRecordingChip().catch(() => {}));
setInterval(() => refreshRecordingChip().catch(() => {}), 15000);