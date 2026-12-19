# Agent Huang

![Agent Huang banner](thumbnail.png)

Agent Huang is a browser-native AI agent for Chrome (Manifest V3). It lives in the sidebar and can open and read tabs, click, fill forms, scroll, run JavaScript, take screenshots, download files, edit the DOM, manage userscripts, schedule tasks, and keep persistent session memory.

It speaks the OpenAI-compatible API, so it works with NVIDIA NIM, OpenAI, Claude, Gemini, OpenRouter, local servers, and more.

## What's new in v0.6

| Feature | What changed |
| :--- | :--- |
| **Provider + model pickers** | Settings now has a provider dropdown that fills the Base URL, plus a model list with manual override. NVIDIA is first; Custom keeps your own URL. |
| **Per-provider storage** | API keys and model lists are cached per provider. Switching providers restores that provider's key and models instead of resetting to NVIDIA. |
| **Model refresh** | Refresh loads `/models` for the current provider. A key is optional (free/local providers work). Lists auto-refresh at most once a day and announce new models. |
| **API compatibility fallback** | If a model rejects a sampling parameter (for example Kimi rejecting `presence_penalty`), the request retries without that parameter. |
| **App-style sessions** | Session toolbar with **New / Save / Load**, plus a searchable sessions panel with Open, Rename, Clear and Delete. New asks whether to save or discard the old session. |
| **Better session names** | Sessions are titled from the first prompt; old generic names show a prompt or summary preview. |
| **Records** | All-frame capture, frame-tagged events, shadow-DOM selectors, console/error/network capture, a saved screenshot, and visible `capped` markers. |
| **Scripts** | Scripts chip next to Skills and Records, **ON PAGE** badges, and a much larger Tampermonkey-compatible GM shim. |
| **Local bridge** | A localhost bridge lets a desktop agent drive Agent Huang for debugging, userscript automation, and frame-level inspection. |
| **Panel chrome** | Grouped header menus, distinct panel borders, and an **x** close button on every panel. |

## Quick start

1. Download the latest [agent-huang.zip](https://github.com/jimmytherat33/agent-huang/releases/download/v0.6.6/agent-huang.zip).
2. Unzip it, open `chrome://extensions`, enable **Developer mode**, and click **Load unpacked**.
3. Open **Settings**, pick a provider (NVIDIA is the default), add your API key, and save.
4. Open the sidebar and give the agent a task.

For userscripts, also enable **Allow User Scripts** on the extension details page.

## The console

- **Header menus:** **View** (Memory, Scheduled, Logs, tool output), **Library** (Files, Skills, Scripts, Records), **Actions**, and **Settings**.
- **Session toolbar:** current session pill, **New**, **Save**, **Load**.
- **Context chips:** **Skills**, **Scripts** (matching userscripts for this page), and **Records** (saved interactions for this site). Each has a **+** button.
- **Panels:** open over the console with a distinct border and a small **x** to close.
- **Composer:** Enter sends, Shift+Enter adds a line. While busy, Send becomes **Queue** and **Stop** appears.
- **Status line:** Ready, Thinking, Working, Compacting, Retrying, or an error with elapsed time.

## Sessions

- Every session is stored automatically; **New** reuses a blank session and otherwise asks to **Save & New**, **Discard & New**, or cancel.
- **Save** names or renames the current session. **Load** opens the sessions panel.
- The sessions panel can search, sort by recent/name/messages, open, rename, clear, or delete sessions.
- Deleting the current session switches to the next one, or creates a fresh session if none are left. A running session is stopped first.
- Deleting a session does not delete its durable files. Session files are archived; shared files are global.

## Memory and compaction

Three tiers:

- **Global memory:** shared across every session, injected first. Use it for durable preferences and cross-session facts.
- **Session memory:** the agent's scratchpad for the current session (goal, verified state, failures, pending work, key facts).
- **Compacted archive:** older messages stored verbatim. `memory_search` and `read_archive` can recover details dropped from the summary.

Context is compacted automatically near the model limit. Long compactions use map/reduce over the full range. Memory precedence is: current instructions and global memory > live browser context > session memory > summary > retrieved archive. Every memory write snapshots the previous version (last 10) so you can restore it.

## Browser control

Agent Huang can:

- Open, close, switch and inspect tabs; navigate and use history.
- Read page text, DOM, accessibility-style structure, links and forms.
- Click, type, press keys, scroll, hover, drag, fill inputs, and upload files.
- Run JavaScript in the page or a specific frame, and edit DOM/CSS.
- Take screenshots and capture images.
- Read cookies and storage, call APIs, and download files or videos.

After irreversible actions (Send, Post, Submit, Pay, Delete) it re-reads the page and reports **UNCONFIRMED** if it cannot verify the result.

## Reusable features

### Skills
Reusable procedures with exact selectors and "do not click" notes. Create, edit, delete, import/export in **Library -> Skills**, or ask the agent. Enable skills per session with the **Skills** chip.

### Quick Actions
One-click messages in **Actions**. Defaults include Summarize page, Explain page, Action items, Important links, Screenshot + download, and Translate page. Add, edit, delete, and drag to reorder.

### User scripts
Tampermonkey-compatible userscript manager in **Library -> Scripts**.

- Parses `@name`, `@match`, `@include`, `@exclude`, `@grant`, `@require`, `@run-at`, `@noframes`.
- Runs in `MAIN` or `ISOLATED` (`USER_SCRIPT`) world, in all frames if enabled.
- Shims common `GM_*` APIs: value storage, value-change listeners, `GM_addStyle`, clipboard, notifications, tabs, menus, downloads, XHR, logging.
- The **Scripts** chip shows matching scripts; the Scripts panel marks them **ON PAGE**.
- After saving a script, reload the matching page. The agent is told not to re-inject it manually.

### Records
In **Library -> Records**, press Start on a site, interact normally, then Stop.

- Captures clicks, typing, keys, navigation, DOM changes, console output, errors and network metadata from every frame.
- Selectors pierce shadow DOM; events include frame URLs.
- Saves a screenshot of the tab when recording stops (useful for canvas/3D/game pages).
- Each record has an agent analysis, an editable note, a Use-in-prompt checkbox, and View events / Download / Screenshot / Delete actions.
- Ticked records for the current site are injected into the next prompt as workflow examples.
- Records are collapsed rows by default. Long recordings are marked **capped**.

### Shared files
**Library -> Files** stores durable files across sessions: text, Markdown, JSON, CSV, code, images, PDFs, ZIPs, and more. Text-like files are stored as text; binary files as base64 with MIME type. Agent files survive session deletion. Upload with **Upload**, create with **+ New**, and attach to page file inputs with `upload_file`.

## Scheduling

Use **schedule_event** in chat, or **View -> Scheduled**. Events run in the background on an interval or at a specific time. They inherit the session they were created from, can reuse shared files and skills, show a **RUNNING** badge, and cannot create or modify scheduled events.

## Local bridge

The bridge lets another agent or script on this machine control Agent Huang. It is localhost-only (`127.0.0.1:8765`), with no token.

1. Run `python bridge/bridge.py`.
2. In Settings, tick **Enable local bridge** and save.
3. Check with `python bridge/bridge.py ping`.

```powershell
python bridge/bridge.py tool list_tabs '{}'
python bridge/bridge.py tool list_frames '{}'
python bridge/bridge.py tool run_js '{"tabId":123,"frameId":456,"code":"return document.title"}'
python bridge/bridge.py tool console_logs '{}'
python bridge/bridge.py msg '{"type":"get-session"}'
python bridge/bridge.py prompt "summarize this page"
```

`tool NAME JSONARGS` runs any agent tool, `msg JSON` sends a background message, and `prompt TEXT` waits for a turn to finish. Commands run concurrently, so status checks still work during long prompts.

## Settings and providers

Choose a provider to fill the Base URL automatically:

| Provider | Base URL | Needs |
| :--- | :--- | :--- |
| NVIDIA NIM | `https://integrate.api.nvidia.com/v1` | Free key from build.nvidia.com |
| OpenAI | `https://api.openai.com/v1` | Key from platform.openai.com |
| OpenRouter | `https://openrouter.ai/api/v1` | Key from openrouter.ai |
| Groq | `https://api.groq.com/openai/v1` | Key from console.groq.com |
| Together | `https://api.together.xyz/v1` | Key from api.together.xyz |
| DeepSeek | `https://api.deepseek.com/v1` | Key from platform.deepseek.com |
| Mistral | `https://api.mistral.ai/v1` | Key from console.mistral.ai |
| xAI | `https://api.x.ai/v1` | Key from console.x.ai |
| Google Gemini | `https://generativelanguage.googleapis.com/v1beta/openai/` | Key from aistudio.google.com |
| Ollama (local) | `http://localhost:11434/v1` | No key; run Ollama |
| LM Studio (local) | `http://localhost:1234/v1` | No key; start the server |
| Custom | your URL | Whatever your endpoint needs |

Settings also control max context messages, max tool rounds, context window, max output tokens, reasoning effort, temperature, top-p, penalties, max loop attempts, request timeout, and the bridge.

## Reliability

- Transient API failures retry with visible countdowns; 429/500/502/504 use backoff and 503s are capped.
- Unsupported sampling parameters are dropped and retried.
- Invalid or truncated tool-call arguments stored in a session are repaired before sending, instead of poisoning every later request.
- Large inline image data URLs in message text are trimmed before sending, so one screenshot cannot bloat every request.
- If the provider rejects image input, images are stripped, the agent is told to stop sending them, and the request retries text-only.
- Staged code files can be finalized with `finalize_file`, and `patch_file` may still apply edits that reduce an existing imbalance.
- Repeated probes are blocked with a nudge instead of ending the run.
- Truncated code drafts are rejected; `append_file` stages long files safely.
- Coordinate clicks snap to real element centers.
- Irreversible actions are re-verified.

## Privacy

API keys, sessions, skills, scripts, records, schedules, and files stay in local extension storage. Requests go directly from your browser to the endpoint you configure. The local bridge is localhost-only and should be disabled when not in use.

## FAQ

**Free?** Yes. You bring an API key (NVIDIA offers a free tier) or use a local model.

**Works with OpenAI, Claude, Gemini, local models?** Yes, through any OpenAI-compatible endpoint.

**Do files survive deleting a session?** Yes. Shared files are global; session files are archived.

**Does it work in cross-origin iframes?** Extension-injected code can target frames by `frameId` when host permissions allow. Ordinary page JavaScript still cannot bypass the same-origin policy.

**Is it open source?** The source is on GitHub; check the repository for license terms.

## Examples

- **Chess:** playing White against the Novice AI on jschess.org.
- **Poker:** reading the pot, hole cards and board on a CSS/JS table.
- **2048:** solving the game in the browser.
- **Email & socials:** triaging an inbox and drafting replies.

![Agent Huang playing chess](chess.png)
![Agent Huang playing poker](poker.png)
![Agent Huang handling email](email.png)

## Videos

- **2048** - [Watch Agent Huang play 2048](https://youtu.be/dgbvyEyDWTQ)
- **Minesweeper** - [Watch it develop its own tool to play Minesweeper](https://youtu.be/YFMzujwilB0)

[![Watch Agent Huang play 2048](https://img.youtube.com/vi/dgbvyEyDWTQ/hqdefault.jpg)](https://youtu.be/dgbvyEyDWTQ)
[![Watch Agent Huang build a Minesweeper tool](https://img.youtube.com/vi/YFMzujwilB0/hqdefault.jpg)](https://youtu.be/YFMzujwilB0)

## Screenshots

![Sidebar console](screen1.png)
![Agent in action](screen2.png)
![More agent views](screen3.png)
![Settings](settings.png)
![Skill library](skills.png)

---

Built to turn your browser into an agent you control from the sidebar.
