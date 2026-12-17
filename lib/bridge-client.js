import * as store from "./store.js";

// Local bridge client: polls a localhost bridge server (bridge/bridge.py)
// so an external agent on the same machine can drive/debug this extension
// (run tools, send prompts, inspect sessions) without the user relaying
// messages. Disabled by default; enable in Settings. Commands dispatch
// concurrently so a long-running prompt never blocks status checks.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let started = false;

export function startBridgeClient(deps) {
  if (started) return;
  started = true;
  (async () => {
    try {
      for (;;) {
        let cfg = {};
        try { cfg = await store.getConfig(); } catch (e) { cfg = {}; }
        if (!cfg.bridgeEnabled) return;
        const base = String(cfg.bridgeUrl || "http://127.0.0.1:8765").replace(/\/+$/, "");
        try {
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), 35000);
          let res;
          try {
            res = await fetch(`${base}/poll`, { signal: ctrl.signal });
          } finally {
            clearTimeout(timer);
          }
          if (!res.ok) { await sleep(3000); continue; }
          const cmd = await res.json().catch(() => null);
          if (cmd && cmd.id) {
            const c = cmd;
            (async () => {
              let out;
              try {
                out = await deps.dispatch(c);
              } catch (e) {
                out = { ok: false, error: String((e && e.message) || e) };
              }
              try {
                await fetch(`${base}/result`, {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ id: c.id, ok: !(out && out.error), result: out === undefined ? { ok: true } : out }),
                });
              } catch (e) {}
            })().catch(() => {});
          }
        } catch (e) {
          await sleep(3000);
        }
      }
    } finally {
      started = false;
    }
  })().catch(() => { started = false; });
}
