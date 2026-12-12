function send(msg) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(msg, (res) => {
      const err = chrome.runtime.lastError;
      if (err) return reject(new Error(err.message));
      if (res === undefined || res === null) return reject(new Error("No response for " + msg.type));
      resolve(res);
    });
  });
}
function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function showToast(text, kind) {
  const wrap = document.getElementById("toast-wrap");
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
function dtValue(ms) {
  if (!ms) return "";
  const d = new Date(Number(ms));
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function fmt(ms) { return ms ? new Date(Number(ms)).toLocaleString() : "—"; }
function num(v, fallback) { const n = Number(v); return Number.isFinite(n) ? n : fallback; }
const eventsEl = document.getElementById("events");
let runningSeen = null;
const suppressRunningToast = new Set();

function skillsText(ev) {
  const s = ev.skills;
  if (s === null || s === undefined || s === "") return "all";
  return (Array.isArray(s) ? s : [String(s)]).join(", ");
}
function scheduleSummary(ev) {
  if (ev.type === "at") return "At " + fmt(ev.when || ev.nextRunAt);
  return "Every " + (num(ev.intervalMinutes, 5) || 5) + " min";
}
function render(events) {
  eventsEl.innerHTML = "";
  const runningCount = events.filter((ev) => ev.running).length;
  const runningIds = new Set(events.filter((ev) => ev.running).map((ev) => ev.id));
  if (runningSeen) {
    for (const ev of events) {
      if (ev.running && !runningSeen.has(ev.id) && !suppressRunningToast.has(ev.id)) {
        showToast("Scheduled event running: " + (ev.title || "task"));
      }
    }
  }
  runningSeen = runningIds;
  suppressRunningToast.clear();
  const summaryBadge = document.getElementById("running-summary");
  if (summaryBadge) {
    summaryBadge.style.display = runningCount ? "inline-block" : "none";
    summaryBadge.textContent = runningCount + " running";
  }
  if (!events.length) {
    const e = document.createElement("div");
    e.className = "empty";
    e.textContent = "No scheduled events yet.";
    eventsEl.appendChild(e);
    return;
  }
  for (const ev of events) {
    const card = document.createElement("details");
    card.className = "card" + (ev.running ? " running" : "");
    card.dataset.id = ev.id;
    card.innerHTML = `
      <summary>
        <strong>${escapeHtml(ev.title || "Scheduled task")}</strong>
        <span class="meta">${ev.running ? '<span class="badge-running">RUNNING</span> ' : ""}${escapeHtml(scheduleSummary(ev))} · next ${fmt(ev.nextRunAt)} · ${ev.enabled ? "enabled" : "disabled"}</span>
      </summary>
      <div class="grid">
        <div><label>Title</label><input class="f-title" value="${escapeHtml(ev.title || "")}" /></div>
        <div><label>Type</label><select class="f-type"><option value="every">every</option><option value="at">at</option></select></div>
      </div>
      <label>Instructions</label><textarea class="f-instructions">${escapeHtml(ev.instructions || "")}</textarea>
      <div class="grid">
        <div><label>Interval minutes</label><input class="f-interval" type="number" min="1" value="${num(ev.intervalMinutes, 5)}" /></div>
        <div><label>Run at</label><input class="f-when" type="datetime-local" value="${escapeHtml(dtValue(ev.when || ev.nextRunAt))}" /></div>
      </div>
      <div class="row"><input class="f-enabled" type="checkbox" style="width:auto" ${ev.enabled ? "checked" : ""} /><label style="margin:0">Enabled</label></div>
      <label>Schedule phrase</label><input class="f-schedule-text" value="${escapeHtml(ev.scheduleText || "")}" />
      <label>Skills</label><input class="f-skills" value="${escapeHtml(skillsText(ev))}" placeholder="all or skill ids/names comma-separated" />
      <div class="meta">Next: ${fmt(ev.nextRunAt)} · Last: ${fmt(ev.lastRunAt)} · Runs: ${ev.runCount || 0} · Session: ${escapeHtml(ev.sessionId || "—")}</div>
      <div class="actions">
        <button class="save" type="button">Save</button>
        <button class="run secondary" type="button">Run now</button>
        <button class="toggle secondary" type="button">${ev.enabled ? "Disable" : "Enable"}</button>
        <button class="del danger" type="button">Remove</button>
      </div>`;
    card.querySelector(".f-type").value = ev.type === "at" ? "at" : "every";
    card.querySelector(".save").addEventListener("click", () => saveCard(card));
    card.querySelector(".run").addEventListener("click", async () => {
      try {
        const res = await send({ type: "scheduled-run", id: ev.id });
        if (!res || res.ok === false) throw new Error((res && res.error) || "Run failed");
        suppressRunningToast.add(ev.id);
        showToast("Started scheduled event");
        await load();
      } catch (e) {
        showToast("Could not start event: " + e.message, "error");
      }
    });
    card.querySelector(".toggle").addEventListener("click", async () => {
      try {
        await setLocalEnabled(ev.id, !ev.enabled);
        showToast(ev.enabled ? "Disabled scheduled event" : "Enabled scheduled event");
        await load();
      } catch (e) {
        showToast("Could not update event: " + e.message, "error");
      }
    });
    card.querySelector(".del").addEventListener("click", async () => {
      try {
        await deleteLocalEvent(ev.id);
        card.remove();
        showToast("Removed scheduled event");
        await load();
      } catch (e) {
        showToast("Could not remove event: " + e.message, "error");
      }
    });
    eventsEl.appendChild(card);
  }
}
async function saveCard(card) {
  try {
    const type = card.querySelector(".f-type").value;
    const whenStr = card.querySelector(".f-when").value;
    await saveLocalEvent({
      id: card.dataset.id,
      title: card.querySelector(".f-title").value,
      instructions: card.querySelector(".f-instructions").value,
      type,
      intervalMinutes: Math.max(1, num(card.querySelector(".f-interval").value, 5)),
      when: whenStr ? new Date(whenStr).getTime() : null,
      enabled: card.querySelector(".f-enabled").checked,
      scheduleText: card.querySelector(".f-schedule-text").value,
      skills: (card.querySelector(".f-skills").value.trim() === "" || card.querySelector(".f-skills").value.trim().toLowerCase() === "all") ? null : card.querySelector(".f-skills").value.split(",").map((x) => x.trim()).filter(Boolean)
    });
    showToast("Saved scheduled event");
    await load();
  } catch (e) {
    showToast("Save failed: " + e.message, "error");
  }
}
async function readLocalEvents() {
  const got = await chrome.storage.local.get("cca_scheduled_v1");
  return Array.isArray(got["cca_scheduled_v1"]) ? got["cca_scheduled_v1"] : [];
}
async function writeLocalEvents(events) {
  await chrome.storage.local.set({ cca_scheduled_v1: events });
}
async function saveLocalEvent(patch) {
  const events = await readLocalEvents();
  const now = Date.now();
  const idx = patch.id ? events.findIndex((e) => e.id === patch.id) : -1;
  const prev = idx >= 0 ? events[idx] : {};
  const type = patch.type === "at" ? "at" : "every";
  const intervalMinutes = Math.max(1, Number(patch.intervalMinutes) || 5);
  const when = type === "at" ? (patch.when || prev.when || now + intervalMinutes * 60000) : null;
  const intervalChanged = Number(prev.intervalMinutes) !== intervalMinutes;
  const event = {
    ...prev,
    ...patch,
    id: patch.id || prev.id || ("sched_" + now.toString(36) + "_" + Math.random().toString(36).slice(2, 7)),
    type,
    intervalMinutes,
    when,
    nextRunAt: type === "at" ? when : (intervalChanged || !prev.nextRunAt ? now + intervalMinutes * 60000 : prev.nextRunAt),
    enabled: patch.enabled ?? prev.enabled ?? true,
    skills: patch.skills === undefined ? (prev.skills ?? null) : patch.skills,
    createdAt: prev.createdAt || now,
    updatedAt: now,
    lastRunAt: prev.lastRunAt ?? null,
    runCount: prev.runCount ?? 0
  };
  if (idx >= 0) events[idx] = event; else events.unshift(event);
  await writeLocalEvents(events);
  return event;
}
async function setLocalEnabled(id, enabled) {
  const events = await readLocalEvents();
  const idx = events.findIndex((e) => e.id === id);
  if (idx < 0) throw new Error("event not found");
  events[idx] = { ...events[idx], enabled: !!enabled, updatedAt: Date.now() };
  await writeLocalEvents(events);
  return events[idx];
}
async function deleteLocalEvent(id) {
  const events = await readLocalEvents();
  const next = events.filter((e) => e.id !== id);
  if (next.length === events.length) throw new Error("event not found");
  await writeLocalEvents(next);
}
async function load() {
  try {
    const res = await send({ type: "scheduled-list" });
    const events = (res && res.events) || [];
    if (events.length || (await readLocalEvents()).length === 0) return render(events);
    return render(await readLocalEvents());
  } catch (e) {
    return render(await readLocalEvents());
  }
}
document.getElementById("new-event").addEventListener("submit", async (e) => {
  e.preventDefault();
  const type = document.getElementById("new-type").value;
  const whenStr = document.getElementById("new-when").value;
  try {
    await saveLocalEvent({
      title: document.getElementById("new-title").value,
      instructions: document.getElementById("new-instructions").value,
      type,
      intervalMinutes: Math.max(1, num(document.getElementById("new-interval").value, 5)),
      when: whenStr ? new Date(whenStr).getTime() : null,
      scheduleText: document.getElementById("new-schedule-text").value,
      skills: (document.getElementById("new-skills").value.trim() === "" || document.getElementById("new-skills").value.trim().toLowerCase() === "all") ? null : document.getElementById("new-skills").value.split(",").map((x) => x.trim()).filter(Boolean),
      enabled: true
    });
    document.getElementById("new-event").reset();
    showToast("Created scheduled event");
    await load();
  } catch (err) {
    showToast("Could not create event: " + err.message, "error");
  }
});
document.getElementById("refresh").addEventListener("click", load);
chrome.runtime.onMessage.addListener((msg) => {
  if (!msg) return;
  if (msg.type === "scheduled-changed") {
    showToast("Saved scheduled event " + (msg.name || ""));
    load().catch(() => {});
  } else if (msg.type === "files-changed") {
    showToast((msg.action === "deleted" ? "Deleted " : "Saved ") + (msg.name || "file"));
  }
});
setInterval(() => {
  if (document.activeElement && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) return;
  if (eventsEl.querySelector("details[open]")) return;
  load().catch(() => {});
}, 5000);
load().catch((e) => { eventsEl.textContent = "Failed to load scheduled events: " + e.message; });
