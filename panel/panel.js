const $ = (id) => document.getElementById(id);
const stream = $("stream");
const queueBar = $("queue-bar");
const scrollLockBtn = $("btn-scroll-lock");
const select = $("session-select");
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

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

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

function showRetryBanner(seconds) {
  const banner = $("retry-banner");
  const counter = $("retry-seconds");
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

async function loadSessions(keepCurrent) {
  const res = await send({ type: "list-sessions" });
  sessionsCache = res.sessions || [];
  const active = await send({ type: "get-session" });
  currentId = active.session.id;
  select.innerHTML = "";
  for (const s of sessionsCache) {
    const opt = document.createElement("option");
    opt.value = s.id;
    opt.textContent = `${s.title}${s.status === "running" ? " (running)" : ""} · ${s.messageCount} msgs`;
    select.appendChild(opt);
  }
  select.value = currentId;
  return active.session;
}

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

$("btn-new").addEventListener("click", async () => {
  await send({ type: "new-session", title: "Session " + (sessionsCache.length + 1) });
  clearQueueBar();
  rendered = -1;
  await loadSessions();
  await renderSession(true);
  await refreshSkillCount();
  if (!sessionSkillsPanel.hidden) await refreshSessionSkills();
  input.focus();
});

select.addEventListener("change", async () => {
  await send({ type: "set-active", id: select.value });
  currentId = select.value;
  clearQueueBar();
  rendered = -1;
  await renderSession(true);
  await refreshSkillCount();
  if (!sessionSkillsPanel.hidden) await refreshSessionSkills();
});

$("btn-clear").addEventListener("click", async () => {
  await send({ type: "clear-session", id: currentId });
  clearQueueBar();
  rendered = -1;
  await renderSession(true);
});

$("btn-delete").addEventListener("click", async () => {
  await send({ type: "delete-session", id: currentId });
  clearQueueBar();
  rendered = -1;
  await loadSessions();
  await renderSession(true);
});

$("btn-options").addEventListener("click", () => {
  chrome.runtime.openOptionsPage();
});

function updateCollapseBtn() {
  const btn = $("btn-collapse");
  if (!btn) return;
  btn.textContent = collapseTools ? "Expand" : "Collapse";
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

function currentSessionId() {
  return $("session-select").value || null;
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
  skillsPanel.hidden = false;
  await refreshLibrary();
});
$("btn-close-skills").addEventListener("click", () => {
  skillsPanel.hidden = true;
  closeSkillEditor();
});
$("btn-skills-open").addEventListener("click", async () => {
  skillsPanel.hidden = true;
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
  const res = await send({ type: "save-skill", skill: { id: editingSkillId, name, notes } });
  if (res && res.ok) {
    closeSkillEditor();
    $("skills-msg").textContent = `Saved "${res.skill.name}" to the library.`;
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
  } catch (e) {
    $("skills-msg").textContent = "Clipboard blocked. Use the download button instead.";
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
    await refreshLibrary();
  } catch (e) {
    $("skills-msg").textContent = "Import failed: " + e.message;
  }
});

chrome.runtime.onMessage.addListener(async (msg) => {
  if (!msg) return;
  if (msg.type === "api-429-retry") {
    showRetryBanner(msg.seconds);
    return;
  }
  if (msg.type === "skills-changed") {
    await refreshSkillCount();
    if (!skillsPanel.hidden) await refreshLibrary();
    if (!sessionSkillsPanel.hidden) await refreshSessionSkills();
    return;
  }
  if (msg.type === "log" && !logsPanel.hidden) {
    renderLogs([...currentLogs, msg.entry]);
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
