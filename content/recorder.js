(() => {
  if (window.__ccaRecorderInstalled) return;
  window.__ccaRecorderInstalled = true;

  let active = false;
  let recordingId = "";
  let queue = [];
  let flushTimer = null;
  let domChanges = [];
  let domTimer = null;
  let observer = null;
  let lastScrollAt = 0;

  const clip = (v, n) => String(v === null || v === undefined ? "" : v).slice(0, n);
  const now = () => Date.now();

  function cssPath(node) {
    const parts = [];
    let cur = node;
    while (cur && cur.nodeType === 1 && parts.length < 12) {
      if (cur === document.body) { parts.unshift("body"); break; }
      if (cur === document.documentElement) break;
      if (cur.id && !/[^A-Za-z0-9_-]/.test(cur.id)) { parts.unshift("#" + cur.id); break; }
      let n = 1, sib = cur;
      while ((sib = sib.previousElementSibling)) if (sib.tagName === cur.tagName) n++;
      parts.unshift(cur.tagName.toLowerCase() + ":nth-of-type(" + n + ")");
      cur = cur.parentElement;
    }
    return parts.join(" > ");
  }

  function attrsOf(el) {
    const out = {};
    if (!el || !el.getAttribute) return out;
    for (const name of ["id", "name", "type", "role", "href", "src", "alt", "title", "aria-label", "placeholder", "data-testid"]) {
      const v = el.getAttribute(name);
      if (v) out[name] = clip(v, 140);
    }
    return out;
  }

  function info(el, extra = {}) {
    const t = (el && el.closest && el.closest("button,a,input,select,textarea,label,[role=button],[role=link],[role=menuitem],[role=tab],[data-testid]")) || el;
    if (!t || !t.getBoundingClientRect) return null;
    const r = t.getBoundingClientRect();
    return {
      selector: cssPath(t),
      tag: clip(t.tagName || "", 30),
      text: clip((t.innerText || t.value || t.getAttribute && (t.getAttribute("aria-label") || t.getAttribute("title")) || "").replace(/\s+/g, " ").trim(), 140),
      role: clip(t.getAttribute && (t.getAttribute("role") || ""), 40),
      attrs: attrsOf(t),
      x: Math.round(r.left + r.width / 2),
      y: Math.round(r.top + r.height / 2),
      ...extra,
    };
  }

  function valueOf(el) {
    if (!el) return "";
    const type = String(el.type || "").toLowerCase();
    if (type === "password") return "***";
    if (type === "file") return Array.from(el.files || []).map((f) => f.name).join(", ");
    if (el.isContentEditable) return clip(el.innerText || el.textContent || "", 240);
    if (el.tagName === "SELECT") {
      const opt = el.options && el.options[el.selectedIndex];
      return clip(opt ? opt.textContent || opt.value : el.value || "", 240);
    }
    if (type === "checkbox" || type === "radio") return el.checked ? "checked" : "unchecked";
    return clip(el.value || "", 240);
  }

  function sendEvents(events) {
    if (!active || !events || !events.length) return;
    try {
      chrome.runtime.sendMessage({ type: "recording-events", recordingId, events }, () => void chrome.runtime.lastError);
    } catch (e) {}
  }

  function flush() {
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
    if (!queue.length) return;
    const batch = queue;
    queue = [];
    sendEvents(batch);
  }

  function push(ev) {
    if (!active) return;
    ev.t = ev.t || now();
    queue.push(ev);
    if (queue.length >= 25) flush();
    else if (!flushTimer) flushTimer = setTimeout(flush, 500);
  }

  function flushDom() {
    if (domTimer) { clearTimeout(domTimer); domTimer = null; }
    if (!domChanges.length) return;
    const changes = domChanges;
    domChanges = [];
    push({ type: "dom", changes });
  }

  function addDomChange(text) {
    if (!active) return;
    if (domChanges.length >= 30) {
      if (domChanges.length === 30) domChanges.push("... more DOM changes in this batch");
      return;
    }
    if (text && !domChanges.includes(text)) domChanges.push(clip(text, 220));
    if (!domTimer) domTimer = setTimeout(flushDom, 500);
  }

  function describeNode(node) {
    if (!node) return "";
    if (node.nodeType === 3) return "#text " + clip(node.textContent, 80);
    if (node.nodeType !== 1) return "node";
    const cls = clip(node.getAttribute && node.getAttribute("class") || "", 80);
    const txt = clip((node.innerText || node.textContent || "").replace(/\s+/g, " ").trim(), 80);
    return `<${String(node.tagName || "").toLowerCase()}${cls ? " ." + cls.replace(/\s+/g, ".") : ""}>${txt ? " " + txt : ""}`;
  }

  function onMutations(list) {
    if (!active) return;
    for (const m of list) {
      try {
        if (m.type === "childList") {
          const add = Array.from(m.addedNodes || []).filter((n) => n.nodeType === 1 || n.nodeType === 3).slice(0, 3).map(describeNode).filter(Boolean);
          const rem = Array.from(m.removedNodes || []).filter((n) => n.nodeType === 1 || n.nodeType === 3).slice(0, 3).map(describeNode).filter(Boolean);
          if (add.length) addDomChange(`added ${add.join(", ")} to ${cssPath(m.target)}`);
          if (rem.length) addDomChange(`removed ${rem.join(", ")} from ${cssPath(m.target)}`);
        } else if (m.type === "attributes") {
          const val = m.target.getAttribute ? clip(m.target.getAttribute(m.attributeName), 100) : "";
          addDomChange(`attr ${m.attributeName}="${val}" on ${cssPath(m.target)}`);
        } else if (m.type === "characterData") {
          addDomChange(`text "${clip(m.oldValue || "", 60)}" -> "${clip(m.target.textContent || "", 60)}" on ${cssPath(m.target.parentElement)}`);
        }
      } catch (e) {}
    }
  }

  function start(id) {
    if (active && recordingId === id) return;
    recordingId = id;
    active = true;
    queue = [];
    domChanges = [];
    try {
      observer = new MutationObserver(onMutations);
      observer.observe(document.documentElement || document, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["class", "style", "value", "src", "href", "aria-expanded", "aria-selected", "disabled", "checked"],
        characterData: true,
        characterDataOldValue: true,
      });
    } catch (e) {}
    push({ type: "page", url: location.href, title: document.title, summary: "recording started" });
  }

  function stop() {
    if (domTimer) { clearTimeout(domTimer); domTimer = null; }
    if (domChanges.length) {
      queue.push({ type: "dom", t: now(), changes: domChanges });
      domChanges = [];
    }
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
    const pending = queue;
    queue = [];
    active = false;
    recordingId = "";
    if (observer) { try { observer.disconnect(); } catch (e) {} observer = null; }
    return pending;
  }

  document.addEventListener("click", (e) => {
    if (!active) return;
    const t = info(e.target);
    if (t) push({ type: "click", ...t, button: e.button || 0 });
  }, true);

  document.addEventListener("input", (e) => {
    if (!active) return;
    const el = e.target;
    const t = info(el, { inputType: clip(el && el.type || "", 40), name: clip(el && (el.name || el.id) || "", 80), value: valueOf(el) });
    if (t) push({ type: "input", ...t });
  }, true);

  document.addEventListener("change", (e) => {
    if (!active) return;
    const el = e.target;
    const t = info(el, { inputType: clip(el && el.type || "", 40), name: clip(el && (el.name || el.id) || "", 80), value: valueOf(el) });
    if (t) push({ type: "change", ...t });
  }, true);

  document.addEventListener("keydown", (e) => {
    if (!active) return;
    if (e.key && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) return;
    const t = info(e.target, { key: clip(e.key, 30), code: clip(e.code, 30) });
    if (t) push({ type: "key", ...t, modifiers: { ctrl: !!e.ctrlKey, alt: !!e.altKey, shift: !!e.shiftKey, meta: !!e.metaKey } });
  }, true);

  document.addEventListener("submit", (e) => {
    if (!active) return;
    const t = info(e.target);
    if (t) push({ type: "submit", ...t });
  }, true);

  window.addEventListener("scroll", () => {
    if (!active) return;
    const n = now();
    if (n - lastScrollAt < 600) return;
    lastScrollAt = n;
    push({ type: "scroll", x: Math.round(window.scrollX || 0), y: Math.round(window.scrollY || 0) });
  }, { passive: true });

  window.addEventListener("popstate", () => {
    if (active) push({ type: "navigate", url: location.href, title: document.title, summary: "history navigation" });
  });

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || !msg.type) return false;
    if (msg.type === "recorder-start") {
      start(String(msg.recordingId || ""));
      sendResponse({ ok: true, recordingId });
      return true;
    }
    if (msg.type === "recorder-stop") {
      const events = stop();
      sendResponse({ ok: true, events });
      return true;
    }
    if (msg.type === "recorder-ping") {
      sendResponse({ ok: true, active, recordingId, url: location.href, title: document.title });
      return true;
    }
    return false;
  });

  try {
    chrome.runtime.sendMessage({ type: "recorder-hello", url: location.href, title: document.title }, (res) => {
      if (chrome.runtime.lastError) return;
      if (res && res.active && res.recordingId) start(String(res.recordingId));
    });
  } catch (e) {}
})();
