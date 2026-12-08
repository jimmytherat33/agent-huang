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
  if (!events.length) {
    const e = document.createElement("div");
    e.className = "empty";
    e.textContent = "No scheduled events yet.";
    eventsEl.appendChild(e);
    return;
  }
  for (const ev of events) {
    const card = document.createElement("details");
    card.className = "card";
    card.dataset.id = ev.id;
    card.innerHTML = `
      <summary>
        <strong>${escapeHtml(ev.title || "Scheduled task")}</strong>
        <span class="meta">${escapeHtml(scheduleSummary(ev))} · next ${fmt(ev.nextRunAt)} · ${ev.enabled ? "enabled" : "disabled"}</span>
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
    card.querySelector(".run").addEventListener("click", async () => { await send({ type: "scheduled-run", id: ev.id }); await load(); });
    card.querySelector(".toggle").addEventListener("click", async () => { await send({ type: "scheduled-set-enabled", id: ev.id, enabled: !ev.enabled }); await load(); });
    card.querySelector(".del").addEventListener("click", async () => {
      card.remove();
      try { await send({ type: "scheduled-delete", id: ev.id }); } catch (e) {}
      await load();
    });
    eventsEl.appendChild(card);
  }
}
async function saveCard(card) {
  const id = card.dataset.id;
  const type = card.querySelector(".f-type").value;
  const whenStr = card.querySelector(".f-when").value;
  const when = whenStr ? new Date(whenStr).getTime() : null;
  await send({
    type: "scheduled-upsert",
    id,
    title: card.querySelector(".f-title").value,
    instructions: card.querySelector(".f-instructions").value,
    type,
    intervalMinutes: Math.max(1, num(card.querySelector(".f-interval").value, 5)),
    when,
    enabled: card.querySelector(".f-enabled").checked,
    scheduleText: card.querySelector(".f-schedule-text").value,
    skills: (card.querySelector(".f-skills").value.trim() === "" || card.querySelector(".f-skills").value.trim().toLowerCase() === "all") ? null : card.querySelector(".f-skills").value.split(",").map((x) => x.trim()).filter(Boolean)
  });
  await load();
}
async function readLocalEvents() {
  const got = await chrome.storage.local.get("cca_scheduled_v1");
  return Array.isArray(got["cca_scheduled_v1"]) ? got["cca_scheduled_v1"] : [];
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
  await send({
    type: "scheduled-upsert",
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
  await load();
});
document.getElementById("refresh").addEventListener("click", load);
load().catch((e) => { eventsEl.textContent = "Failed to load scheduled events: " + e.message; });
