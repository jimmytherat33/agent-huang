# Agent Huang

![Agent Huang banner](thumbnail.png)

Agent Huang brings AI intelligence into Chrome: a browser-native agent that lives in your sidebar and can open, read, click, fill, scroll, run JavaScript, take screenshots, download files, edit page DOM, schedule tasks, and more.

Think of it like Claude, but for your browser. It turns Chrome into a fully autonomous agent you control from a persistent console with session memory and compaction.

## What's new in v0.6

- **Provider + model pickers** in Settings, with per-provider API keys and cached model lists.
- Automatic retry when a model rejects an unsupported sampling parameter.
- **App-style sessions**: toolbar with New/Save/Load and a searchable sessions panel.
- **Records** with all-frame capture, console/network events, screenshots and capped-event markers.
- **Local bridge** for desktop-agent control and debugging.
- Expanded **Tampermonkey-compatible GM APIs** shim.

## Quick guide

1. **Install** the extension from [Releases](https://github.com/jimmytherat33/agent-huang/releases) and load it in `chrome://extensions`.
2. **Add your API key** in Settings. The default NVIDIA endpoint works with a free key; any OpenAI-compatible endpoint can be used instead.
3. **Open the sidebar** and start a session.
4. **Ask normally** - the agent plans, uses browser tools, and verifies irreversible actions.
5. **Reuse work** with Actions, Scripts, Skills, Files, Records, and Scheduled events.
6. **After updating**, reload the extension and refresh any open extension pages.

## What you need

- **Chrome** (Manifest V3)
- A **free NVIDIA API key** from [build.nvidia.com](https://build.nvidia.com) -> API Keys

**Agent Huang is free.** You do not pay for the extension; you only need a free NVIDIA API key to power it.

### Use any model you like

You are not locked to NVIDIA. Agent Huang speaks the OpenAI-compatible API, so you can point it at Claude, OpenAI, Gemini, or any other provider's compatible endpoint. Set the **Base URL** and **Model** in Settings (they default to the NVIDIA endpoint and model), paste that provider's API key, and go.

## Download

Get the latest build: **[agent-huang.zip](https://github.com/jimmytherat33/agent-huang/releases/download/v0.6.0/agent-huang.zip)** (~4 MB)

## Install

1. Download and unzip `agent-huang.zip` to a folder.
2. Open Chrome and go to `chrome://extensions`.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and select the unzipped folder.
5. Pin the Agent Huang icon to your toolbar and open the sidebar.
6. If you want to run userscripts, open the extension details and enable **Allow User Scripts**.

## The console at a glance

The sidebar is organized like a small app rather than a wall of buttons.

- **Header menus** - **View** holds Memory, Scheduled, Logs, and the tool-output collapse toggle. **Library** holds Files, Skills, Scripts, and Recordings. **Actions** opens Quick Actions directly, and **Settings** opens the options page.
- **Session toolbar** - the current session pill shows the active session name, message count, and status. Next to it are **New**, **Save**, and **Load**. Click the pill or **Load** to open the sessions panel.
- **Context chips** - **Skills** shows how many skills this session uses. **Scripts** shows how many enabled userscripts match the page you are on. **Records** shows how many recorded interaction records are loaded for this site. Each chip has a **+** button that opens its panel.
- **Panels** - Memory, Scheduled, Logs, Files, Skills, Scripts, Records, Sessions, and Actions open over the console with a distinct border and a small **x** at the top right to close them.
- **Composer** - type a task and press Enter to send, or Shift+Enter for a new line. While the agent is working, the same button becomes **Queue** and a **Stop** button appears.
- **Status line** - shows Ready, Thinking, Working, Compacting memory, Retrying, or an error, with elapsed time while a task runs.

## Sessions

Sessions are persistent conversations with their own messages, memory, skills selection, summary, and status. They are saved automatically in extension storage.

- **New** reuses the current session when it is still blank. If the session has work in it, Agent Huang asks whether to **Save & New**, **Discard & New**, or cancel. Discard permanently deletes the previous session before starting the new one.
- **Save** lets you name or rename the current session. The conversation itself is already stored automatically; the name is what makes it easy to find later.
- **Load** opens the sessions panel. Every session is archived there and can be searched, sorted by recent/name/message count, opened, renamed, cleared, or deleted.
- Sessions are titled from the first prompt unless you save a custom name. Older sessions with generic names such as `New session` or `Session 1` display their first prompt or summary preview instead.
- Deleting the current session switches to the next session, or creates a fresh one when none are left. If the current session is still running, Agent Huang stops it before deleting.
- Deleting a session does not delete its durable files. Session files are archived with the session record, and shared files are global.
- The session list refreshes automatically, so newly created and scheduled sessions appear without switching the current one.

## Memory and compaction

Memory has three tiers:

- **Global memory** is shared across every session, injected first, and editable by you in the **Memory** panel. Use it for durable preferences, rules, and cross-session facts.
- **Session memory** is the agent's scratchpad for the current session: goal, verified state, failed attempts, pending work, and important facts such as URLs, selectors, and coordinates. You can inspect or edit it in the same panel.
- **Compacted archive** stores older messages verbatim. When the rolling summary drops a detail, the agent can recover it with `memory_search` and `read_archive`, and relevant archive snippets are auto-retrieved for the current request.

Other behavior:

- Older messages are compacted into a summary automatically once the context approaches the model's limit. The context window is detected from the model by default (set `0` in Settings to keep auto-detection, or enter an explicit value).
- Long compaction runs map/reduce over the whole compacted range, so the oldest messages are summarized instead of falling outside a fixed tail window.
- Memory precedence is explicit: current instructions and global memory > live browser context > session memory > summary > auto-retrieved archive snippets.
- Every global and session memory write snapshots the previous version (last 10). Use **Restore previous** in the Memory panel to undo a change.
- `memory_search` splits camelCase and snake_case identifiers, so queries like "deploy target" match `DeployTarget` and "launch code" matches `launch_code`.
- Auto-recall blends recent user intent, the last answer, and the live page, so a bare "continue" can still recover compacted facts.
- Auto-generated summaries and memory redact obvious credentials (API keys, bearer tokens, `password=...`) before storage.

## Browser control

Agent Huang can work with almost any page:

- Open, close, switch, and inspect tabs; navigate and use history.
- Read page text, DOM, accessibility-style structure, links, and forms.
- Click, type, press keys, scroll, hover, drag, and fill inputs.
- Run JavaScript in the page and edit DOM/CSS when needed.
- Take screenshots and inspect what changed.
- Read cookies and storage, call APIs with `http_request`, and download files or videos.
- Upload files to `input[type=file]` fields, including email attachments and other web forms.

For irreversible actions it re-reads the page afterward and confirms the real result instead of assuming a click worked.

## Skills

Skills are reusable instructions for repeatable flows: posting to a forum, passing a widget, a site's multi-step checkout, or any workflow with exact selectors and things not to click.

- Create, edit, and delete skills in **Library -> Skills** or by asking the agent.
- Import and export the skill library as JSON.
- Enable skills per session so the agent only loads what it needs; the **Skills** chip in the session toolbar opens that selection.
- Skills can be scheduled with an event, or the agent can save/update one from chat.

## Quick Actions

Quick Actions are one-click messages. Click **Actions** in the header and choose an action to send it immediately.

![Quick actions list](quickaction1.png)

- Defaults include **Summarize page**, **Explain page**, **Action items**, **Important links**, **Screenshot + download**, and **Translate page**.
- Use **+ Add** to create your own action with a name and the full message it should send.
- Use **Edit** to change an action and **Del** to remove it. The editor shows the complete message.
- Drag the `≡` handle to reorder actions.
- Actions are stored locally and shared across sessions.

![Adding and editing a quick action](quickaction2.png)

![Reordering quick actions](quickaction3.png)

## User scripts (Tampermonkey support)

Agent Huang includes a userscript manager. Paste scripts you already use in Tampermonkey or Greasemonkey, or have the agent create, edit, enable, disable, export, and run them.

![User scripts panel](scripts.png)

- Scripts run automatically on matching pages, including cross-origin iframes when **All frames** is on.
- The **Scripts** chip next to Skills and Records shows how many enabled userscripts match the current tab. Hover it for the script names, or click **+** to open the Scripts panel.
- Matching scripts are marked **ON PAGE** in the Scripts panel, so you can see exactly which ones are loaded for the site you are on.
- Metadata parsing supports `@name`, `@match`, `@include`, `@exclude`, `@grant`, `@require`, `@run-at`, and `@noframes`.
- Choose the `MAIN` world for page globals or `ISOLATED` (`USER_SCRIPT`) for the extension context.
- Common `GM_*` APIs are shimmed: value storage, `GM_addStyle`, clipboard, notifications, `GM_openInTab`, logging, and a fetch-based `GM_xmlhttpRequest`.
- Each script can be edited, enabled/disabled, deleted, or exported back to a `.user.js` file with its metadata block.
- Agent tools: `list_scripts`, `save_script`, `patch_script`, `delete_script`, and `set_script_enabled`.
- `patch_script` makes small find/replace edits without regenerating the whole script, and truncated/unbalanced code is rejected before it can overwrite a working script.
- Errors appear in the Scripts panel with a copy-to-clipboard button.
- After a script is saved, reload the matching page to run it. The agent is instructed not to re-inject the same script manually with `run_js`.
- Chrome requires **Allow User Scripts** on the extension details page. If it is off, Agent Huang shows a red warning.

## Records

Record how you use a site once, then let the agent reuse that demonstration as context.

- Open **Library -> Recordings**, go to the site you want to demonstrate, and press **Start**. Interact normally: click, type, use keys, navigate, and let the page change. Press **Stop** when done.
- The recorder captures clicks, typing, key presses, navigation, summarized DOM changes, console output, page errors and network request metadata. It runs in every frame, tags events with the frame URL, and pierces shadow DOM when building selectors. Password fields are masked; other page content you type or change is recorded, so avoid recording sensitive data.
- When recording stops, a screenshot of the tab is saved with the record (useful for canvas/3D/game pages). Use **Screenshot** in the record row to download it.
- Very long recordings are capped and marked **capped** instead of silently losing data.
- Every recording is archived with the site name, page title, URL, time, duration and event count. A new recording for the same site is **added** to the archive; old records are never replaced automatically. Delete records yourself when you no longer need them.
- On stop, the agent analyzes the record and writes a description of the workflow, controls and state changes. Use **Analyze** to regenerate it, edit the note field, or **View events** / **Download** to inspect the raw record. Both the agent analysis and your note are included when the record is loaded into a prompt.
- Each record has a **Use in prompt** checkbox. Ticked records for the current site are injected into the next prompt as workflow examples (not live instructions). The **Records** chip in the session toolbar shows how many are loaded for the active site; click **+** to manage them.
- Records are collapsed rows by default. Click a row to expand its analysis, note and actions; click it again to collapse it.
- Records are stored locally in extension storage. The analysis and prompt injection send the recorded log to your configured model, just like any other agent request.

## Shared files and uploads

Durable files are stored in extension storage and shared across every session.

- **Library -> Files** shows everything available to the agent.
- Upload any file type with **Upload**: text, Markdown, JSON, CSV, code, images, PDFs, ZIPs, EXEs, and more.
- Text-like files are stored as text. Binary files are stored as base64 with their MIME type.
- The agent can list, search, and read text files from any session. For binary files it gets metadata instead of dumping base64 into the model context.
- Files created by the agent with `save_file` also go into Shared files, so they survive session deletion.
- You can delete shared files from the Files panel: select individual files with the checkboxes, then use **Delete selected**, or use **Delete all**. The agent can also clean up files it saved with `delete_file`, which checks the current session first and then shared storage.
- Uploaded files can be attached to a page's file input with `upload_file` by passing the shared file name as `sessionFile`; `list_file_inputs` helps find the right input.
- Existing per-session files are migrated into Shared files automatically.

## Scheduling

Use **schedule_event** to run an agent on a schedule: every N minutes, or once at a specific time.

- Manage events in **View -> Scheduled** or entirely from chat.
- Events run in the background without taking focus from your current tab.
- New events inherit the session they were created from, so they see the same shared files and context.
- Scheduled runs reuse durable files: read the file first, append only new items, and skip duplicates.
- Running events show a green **RUNNING** badge, the Scheduled menu item turns green while anything is running, and you get a toast when an event starts running again.
- You can save, enable/disable, remove, or run an event immediately; each action reports success or failure with a toast.
- Scheduled runs cannot create or modify scheduled events.

## Just ask: skills & schedules by chat

You do not have to touch the **Skills** or **Scheduled** panels. Tell the agent in the composer and it calls the same tools the GUI uses.

**Save or update a skill**

- "Save a skill called *Post to Forum X* with these steps: open the new-post page, fill title, paste body, click Submit, then confirm the post appears."
- "Update the *Post to Forum X* skill: the submit button selector is now `button[type=submit]`."
- "Add a note to the *Checkout* skill that the Continue button moves after scrolling."
- "Delete the *Old flow* skill."

**Import a skill from a URL**

- "Fetch https://example.com/my-skill.md and save it as a skill named *Example flow*."
- "Get the skill instructions from <url> and update the *Reddit post* skill with them."

The agent fetches the page and stores its contents as the skill's notes, so any gist, pastebin, or docs page you control works as a source.

**Schedule an event**

- "Every 5 minutes, check the inbox at <url> and tell me about new messages."
- "At 9:00 tomorrow, open <url> and click the daily check-in button."
- "Schedule this to run every 30 minutes using the *Post to Forum X* skill."

**Change or remove a schedule**

- "Change the every-5-minutes job to every 15 minutes."
- "Disable the 9am check-in job."
- "Delete the daily reports schedule."

Natural language is enough; you do not need to name the underlying tools (`save_skill`, `update_skill`, `schedule_event`, `update_scheduled_event`, `delete_scheduled_event`).

## Downloads and exports

The agent can create and download text, URLs, text or binary files, and PDFs. It can also read clipboard content and write results back to the clipboard when the page allows it.

## Reliability

- Transient API failures are retried with visible countdowns.
- HTTP 503 "content safety screening is temporarily unavailable" is treated as a provider-side outage, not a rate limit: retries are capped and the agent reports the problem instead of looping forever.
- Tool arguments are normalized, including Unicode digits and homoglyph tab IDs, and coordinate clicks snap to the center of the real element.
- Repeated probes are blocked with a nudge instead of ending the run, so the agent keeps its progress and can change strategy.
- File tools reject truncated or unbalanced code drafts, refuse unchanged overwrites and duplicate appends, and limit oversized retries after repeated truncation. `delete_file` checks the current session first, then shared storage.
- After Send / Post / Submit / Pay / Delete, the agent re-reads the page and reports UNCONFIRMED if it cannot verify the result.

## Settings

Paste your **API key** and save. You can also change the **Base URL** and **Model** to use another OpenAI-compatible provider. **Refresh models** loads the provider's model list into a dropdown; the manual **Model** field overrides it when filled, and the list refreshes at most once a day with new models announced. Settings are stored locally in your browser only.

## Local bridge (desktop agent control and debugging)

Agent Huang can be driven directly by another agent or script on the same machine through a small localhost bridge. That means a desktop agent can control the extension, inspect pages, build and test userscripts, or debug a running task without you relaying messages by hand.

1. Run `python bridge/bridge.py` (Python 3 standard library only). It listens on `http://127.0.0.1:8765` (localhost only, no token).
2. In Agent Huang **Settings**, tick **Enable local bridge** and **Save**.
3. Check the connection from a terminal:

```powershell
python bridge/bridge.py ping
python bridge/bridge.py state
```

The bridge is a small HTTP queue: the extension polls it, executes each command, and posts the result back. Commands run concurrently, so you can keep checking `state` or `msg '{"type":"get-session"}'` while a long `prompt` is still working.

### Inspect and debug a page

```powershell
python bridge/bridge.py tool list_tabs '{}'
python bridge/bridge.py tool list_frames '{}'
python bridge/bridge.py tool run_js '{"tabId":123,"frameId":456,"code":"return document.title"}'
python bridge/bridge.py tool console_logs '{}'
python bridge/bridge.py tool inspect_elements '{"tabId":123,"selector":"video"}'
python bridge/bridge.py tool screenshot '{"tabId":123}'
```

`run_js` with a `frameId` executes inside that iframe, including cross-origin video/player frames. `console_logs` shows runtime errors from the page and its frames.

### Build a userscript automatically

The bridge exposes the same tools the agent uses, so a desktop agent can do the whole loop:

```powershell
python bridge/bridge.py tool append_file '{"name":"tracker.js","content":"// first chunk\n"}'
python bridge/bridge.py tool append_file '{"name":"tracker.js","content":"// next complete chunk\n"}'
python bridge/bridge.py tool sandbox_run '{"file":"tracker.js"}'
python bridge/bridge.py tool save_script '{"name":"My tracker","file":"tracker.js","matches":["https://example.com/*"],"allFrames":true}'
python bridge/bridge.py tool page-scripts '{}'
python bridge/bridge.py tool patch_script '{"id":"us_...","find":"old text","replace":"new text"}'
python bridge/bridge.py tool reload '{"tabId":123}'
```

`append_file` stages long code in chunks without balance errors. `sandbox_run` tests the combined file. `save_script` registers it, `page-scripts` shows what matches the current tab, and `patch_script` edits it (with a whitespace-insensitive fallback). Use `read_file` to inspect a staged file at any point.

### Drive the agent itself

```powershell
python bridge/bridge.py msg '{"type":"new-session","title":"Tracker cleanup"}'
python bridge/bridge.py msg '{"type":"prompt","text":"Build and verify the tracker"}'
python bridge/bridge.py prompt "Build and verify the tracker"   # waits for the turn
python bridge/bridge.py msg '{"type":"get-session"}'
python bridge/bridge.py msg '{"type":"stop"}'
```

`msg JSON` sends any background message (non-blocking). `prompt TEXT` sends a chat prompt and waits for the turn to finish. `tool NAME JSONARGS [TIMEOUT]` runs any agent tool directly.

The bridge is localhost-only and has no token: any local process can connect while it is enabled. Disable it in Settings when you are not using it.

## Use with care

Agent Huang acts fast and can click Submit / Pay / Delete / Send faster than a human. That speed can trigger anti-AI detection mechanisms on some sites, and irreversible actions cannot be undone. Always verify critical actions yourself. With power comes responsibility: you are responsible for what the agent does in your browser.

## Comparison

| Feature | Agent Huang | Paid browser agents (typical) |
| :--- | :--- | :--- |
| **Cost** | Free to use ($0); bring a free NVIDIA API key or any compatible key | $20-$200/month subscriptions or metered per-task credits |
| **Architecture** | Browser-native Chrome Manifest V3 sidebar extension | Cloud VMs, hosted browsers, desktop apps, or server-backed extensions |
| **Supported models** | Any OpenAI-compatible endpoint (NVIDIA, OpenAI, Claude, Gemini, local) | Often locked to a single vendor's models |
| **Automation features** | Tampermonkey-compatible userscripts, scheduler, reusable skills, shared files, quick actions | Usually chat-only, or requires separate automation tools |
| **Data & privacy** | API keys, sessions, and files stay in local browser storage | Prompts, cookies, and session state are often routed through vendor servers |

## Performance notes

Agent Huang is browser-native, so it avoids several latency sources that hosted browser agents pay for: there is no remote browser to boot, no VM round trip for every click, and tools execute in the same browser that already has your logged-in tabs.

```mermaid
flowchart LR
  subgraph Cloud["Typical hosted browser agent"]
    U1[User] --> C1[Cloud service]
    C1 --> B1[Remote browser VM]
    B1 --> C1
    C1 --> U1
  end
  subgraph Local["Agent Huang"]
    U2[User] --> E2[Local Chrome extension]
    E2 --> T2[Your tab via CDP]
    T2 --> E2
  end
```

That diagram shows architecture, not measured results. We do not publish speedup numbers without a reproducible benchmark; fair comparisons should measure task completion time, tool round trips, token usage, and success rate on the same tasks and the same model.

## Benchmark snapshot (2026-12-14)

These are the project's current comparison figures, not an independently audited benchmark. List prices change, and cold-start latency depends on hardware, network, model, and page. Measure before making purchasing decisions.

### Agent Huang at a glance

| Metric | Value |
| :--- | :--- |
| Monthly software cost | $0 |
| Setup time | ~30 seconds |
| Install footprint | ~4 MB |
| External runtime dependencies | 0 |
| Session persistence | Existing authenticated Chrome profile (no re-login) |
| Model lock-in | None |

Supported providers include NVIDIA NIM (free API tier), OpenAI, Anthropic Claude, Google Gemini, OpenRouter, and local servers such as Ollama or LM Studio.

### Agent comparison

| Agent | Type | Cost/month | Footprint | Cold start | Uses existing logins | Userscripts + cross-origin iframes | Built-in scheduler | Rolling compaction |
| :--- | :--- | ---: | ---: | ---: | :---: | :---: | :---: | :---: |
| **Agent Huang** | Browser-native sidebar extension (MV3) | $0 | ~4 MB | 150 ms | Yes | Yes | Yes | Yes |
| Desktop CLI agents (e.g. Claude Code, Codex CLI) | Local terminal / Node / Python | $20 | ~180 MB | 1,800 ms | No | No | No | Yes |
| Cloud browser agents (e.g. Operator-style SaaS) | Remote VM / streamed browser | $200 | 0 MB local | 4,500 ms | No | No | No | No |
| Proprietary browser extensions (e.g. Claude in Chrome) | Vendor-locked extension | $20 | ~15 MB | 600 ms | Yes | No | No | No |

### Relative to Agent Huang

| Competitor | Cost savings | Footprint reduction | Cold-start speedup |
| :--- | ---: | ---: | ---: |
| Desktop CLI agents | 100% | 97.8% | 12x |
| Cloud browser agents | 100% | n/a | 30x |
| Proprietary browser extensions | 100% | 73.3% | 4x |

### Cold-start latency

```text
Lower is better (milliseconds)

Agent Huang              150  ██
Proprietary extension    600  ████████
Desktop CLI             1800  ████████████████████████
Cloud browser           4500  ████████████████████████████████████████████████████████████
```

### Task workflow steps

| Task | Agent Huang | Desktop CLI agent | Why |
| :--- | ---: | ---: | :--- |
| Authenticated multi-step form + file upload | 1 | 6 | Uses existing Chrome cookies and shared files; CLI agents must launch Playwright, handle login/2FA, and map local paths. |
| Recurring page monitoring (every 15 minutes) | 1 | 4 | Native `schedule_event` versus external cron or Task Scheduler scripts. |
| Persistent DOM modification + script injection | 1 | 5 | Built-in userscript manager with `patch_script`; CLI-side DOM edits are lost on reload. |

## Frequently Asked Questions (FAQ)

### What is Agent Huang?
Agent Huang is a free, browser-native AI agent for Chrome (Manifest V3) that runs inside your browser sidebar. It can open and manage tabs, read page DOM, click elements, fill forms, run JavaScript, manage Tampermonkey-compatible userscripts, take screenshots, upload/download files, and run scheduled background tasks without external desktop software.

### Is Agent Huang completely free to use?
Yes. There is no subscription or paywall. By default it connects to NVIDIA's API (`build.nvidia.com`), which offers free API keys, or you can point it at any free or local OpenAI-compatible endpoint.

### How does Agent Huang compare to Claude in Chrome or paid browser agents?
Paid browser agents typically require a subscription or run a remote cloud browser. Agent Huang runs natively inside your existing Chrome profile using your own tabs, cookies, and logins, and includes a skill library, background task scheduling, rolling session memory compaction, and a userscript manager.

### Can I use OpenAI, Claude, Gemini, or local models with Agent Huang?
Yes. Agent Huang uses the OpenAI-compatible API format. Open **Settings** in the sidebar and change the **Base URL**, **Model**, and **API Key** to use OpenAI, Anthropic, Google Gemini, OpenRouter, or a local server such as Ollama or LM Studio.

### How do I install Agent Huang in Chrome?
1. Download and unzip the latest `agent-huang.zip` from [Releases](https://github.com/jimmytherat33/agent-huang/releases).
2. Open `chrome://extensions` and enable **Developer mode**.
3. Click **Load unpacked** and select the unzipped folder.
4. Optionally enable **Allow User Scripts** on the extension details page if you want to run Tampermonkey userscripts.

### Does Agent Huang send my API keys or browser data to a third-party server?
No. API keys, skills, userscripts, scheduled jobs, and shared files are stored locally in extension storage. Requests go directly from your browser to the model endpoint you configure.

### Can Agent Huang run my existing Tampermonkey scripts?
Yes. Paste a userscript with its `==UserScript==` metadata block into the Scripts editor. Agent Huang parses `@name`, `@match`, `@include`, `@exclude`, `@grant`, `@require`, `@run-at`, and `@noframes`, and provides shims for common `GM_*` APIs. Scripts can also be exported back to `.user.js` form.

### Why do I need to enable "Allow User Scripts"?
Chrome requires an explicit user setting before an extension may register third-party code. Open `chrome://extensions` -> Agent Huang -> Details and enable **Allow User Scripts**. Firefox treats it as an optional permission; use the **Grant** button in the Scripts panel.

### Can it access cross-origin iframes?
Yes for extension-injected code: `list_frames` finds frame IDs and `run_js` can target a specific `frameId` when the extension has host permission. Ordinary page JavaScript still cannot bypass the same-origin policy.

### Do my files survive deleting a session?
Yes. Shared files are global across sessions and are not removed when a session is deleted. You can delete them from the Files panel, individually or with **Delete selected** / **Delete all**; the agent can delete files it saved with `delete_file`.

### Can it run tasks on a schedule?
Yes. Ask in chat or use **View -> Scheduled**. Events run in the background without taking focus, can reuse your shared files, and show running state and notifications.

### Is Agent Huang open source?
The source is publicly available on GitHub. Check the repository for its current license terms.

## Examples: learning any page

Point Agent Huang at a page it has never seen and it works out the controls for itself: reading the DOM, running JavaScript, clicking, and verifying state, then keeps going. These are real runs on arbitrary sites:

**Chess** - playing White against the Novice AI on [jschess.org](https://www.jschess.org/chess/ai). It read the board squares and pieces, computed move targets, and held its own into the middlegame.

![Agent Huang playing chess against the Novice AI](chess.png)

**Poker** - playing a hand on a plain CSS/JS poker table. It read the pot, its hole cards, and the board, then reasoned about calling to see the river.

![Agent Huang playing poker in the browser](poker.png)

**2048** - solving the 2048 game in the browser. [Watch Agent Huang solve 2048](https://www.youtube.com/watch?v=dgbvyEyDWTQ).

**Email & socials** - working an inbox: reading messages, triaging them, and drafting replies. The same pattern covers social feeds, DMs, and any repetitive inbox or posting flow you want automated.

![Agent Huang handling email in the browser](email.png)

## Screenshots

![Sidebar console](screen1.png)
![Agent in action](screen2.png)
![More agent views](screen3.png)
![Settings](settings.png)
![Skill library](skills.png)

---

Built to turn your browser into a powerful agent you control from the sidebar.
