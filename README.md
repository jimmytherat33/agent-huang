# Agent Huang

![Agent Huang banner](thumbnail.png)

Agent Huang brings AI intelligence into Chrome: a browser-native agent that lives in your sidebar and can open, read, click, fill, scroll, run JavaScript, take screenshots, download files, edit page DOM, schedule tasks, and more.

Think of it like Claude, but for your browser. It turns Chrome into a fully autonomous agent you control from a persistent console with session memory and compaction.

## What you need

- **Chrome** (Manifest V3)
- A **free NVIDIA API key** from [build.nvidia.com](https://build.nvidia.com) → API Keys

**Agent Huang is free.** You do not pay for the extension; you only need a free NVIDIA API key to power it.

### Use any model you like

You are not locked to NVIDIA. Agent Huang speaks the OpenAI-compatible API, so you can point it at Claude, OpenAI, Gemini, or any other provider's compatible endpoint. Set the **Base URL** and **Model** in Settings (they default to the NVIDIA endpoint and model), paste that provider's API key, and go.

## Download

Get the latest build: **[agent-huang.zip](https://github.com/jimmytherat33/agent-huang/releases/download/v0.5.14/agent-huang.zip)** (~4 MB)

## Install

1. Download and unzip `agent-huang.zip` to a folder.
2. Open Chrome and go to `chrome://extensions`.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and select the unzipped folder.
5. Pin the Agent Huang icon to your toolbar and open the sidebar.

## How to use

- Click the Agent Huang icon to open the sidebar console.
- Type what you want done in the composer and hit **Send**.
- The agent plans step by step and uses browser tools (open, read, click, fill, scroll, run JavaScript, screenshot, download, and more).
- It verifies after irreversible actions (Send / Post / Submit / Pay / Delete) and tells you if something is UNCONFIRMED.
- You can stop a run at any time, and queue another message while it is working.

## Sessions, memory, and compaction

- Every conversation is a session with its own messages, rolling summary, and short-term memory scratchpad.
- Older messages are compacted into a summary automatically, so long sessions keep working without losing the thread.
- The agent maintains a memory of the current goal, verified state, failed attempts, pending work, and important facts such as URLs, selectors, and coordinates.
- The session dropdown refreshes automatically, so newly created and scheduled sessions appear without deleting or switching the current one.
- Deleting a session does not delete its durable files.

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

- Create, edit, and delete skills in the **Skills** tab or by asking the agent.
- Import and export the skill library as JSON.
- Enable skills per session so the agent only loads what it needs.
- Skills can be scheduled with an event, or the agent can save/update one from chat.

## Quick Actions

Quick Actions are one-click messages. Open **Actions** in the header and click any action to send it immediately.

![Quick actions list](quickaction1.png)

- Defaults include **Summarize page**, **Explain page**, **Action items**, **Important links**, **Screenshot + download**, and **Translate page**.
- Use **+ Add** to create your own action with a name and the full message it should send.
- Use **Edit** to change an action and **Del** to remove it. The editor shows the complete message.
- Drag the `≡` handle to reorder actions.
- Actions are stored locally and shared across sessions.

![Adding and editing a quick action](quickaction2.png)

![Reordering quick actions](quickaction3.png)

## User Scripts (Tampermonkey support)

Agent Huang includes a userscript manager. Paste scripts you already use in Tampermonkey or Greasemonkey, or have the agent create, edit, enable, disable, export, and run them.

![User scripts panel](scripts.png)

- Scripts run automatically on matching pages, including cross-origin iframes when **All frames** is on.
- Metadata parsing supports `@name`, `@match`, `@include`, `@exclude`, `@grant`, `@require`, `@run-at`, and `@noframes`.
- Choose the `MAIN` world for page globals or `ISOLATED` (`USER_SCRIPT`) for the extension context.
- Common `GM_*` APIs are shimmed: value storage, `GM_addStyle`, clipboard, notifications, `GM_openInTab`, logging, and a fetch-based `GM_xmlhttpRequest`.
- Each script can be edited, enabled/disabled, deleted, or exported back to a `.user.js` file with its metadata block.
- Agent tools: `list_scripts`, `save_script`, `patch_script`, `delete_script`, and `set_script_enabled`.
- `patch_script` makes small find/replace edits without regenerating the whole script, and truncated/unbalanced code is rejected before it can overwrite a working script.
- Errors appear in the Scripts panel with a copy-to-clipboard button.
- Chrome requires **Allow User Scripts** on the extension details page. If it is off, Agent Huang shows a red warning.



## Shared files and uploads

Durable files are stored in extension storage and shared across every session.

- **Files → Shared files** shows everything available to the agent.
- Upload any file type with **Upload**: text, Markdown, JSON, CSV, code, images, PDFs, ZIPs, EXEs, and more.
- Text-like files are stored as text. Binary files are stored as base64 with their MIME type.
- The agent can list, search, and read text files from any session. For binary files it gets metadata instead of dumping base64 into the model context.
- Files created by the agent with `save_file` also go into Shared files, so they survive session deletion.
- Only you can delete shared files. Select individual files with the checkboxes, then use **Delete selected**, or use **Delete all**.
- Uploaded files can be attached to a page's file input with `upload_file` by passing the shared file name as `sessionFile`; `list_file_inputs` helps find the right input.
- Existing per-session files are migrated into Shared files automatically.

## Scheduling

Use **schedule_event** to run an agent on a schedule: every N minutes, or once at a specific time.

- Manage events in the **Scheduled** tab or entirely from chat.
- Events run in the background without taking focus from your current tab.
- New events inherit the session they were created from, so they see the same shared files and context.
- Scheduled runs reuse durable files: read the file first, append only new items, and skip duplicates.
- Running events show a green **RUNNING** badge, the Scheduled button turns green while anything is running, and you get a toast when an event starts running again.
- You can save, enable/disable, remove, or run an event immediately; each action reports success or failure with a toast.
- Scheduled runs cannot create or modify scheduled events.

## Just ask: skills & schedules by chat

You do not have to touch the **Skills** or **Scheduled** tabs. Tell the agent in the composer and it calls the same tools the GUI uses.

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
- After Send / Post / Submit / Pay / Delete, the agent re-reads the page and reports UNCONFIRMED if it cannot verify the result.

## Settings

Paste your **API key** and save. You can also change the **Base URL** and **Model** to use another OpenAI-compatible provider. Settings are stored locally in your browser only.

## Use with care

Agent Huang acts fast and can click Submit / Pay / Delete / Send faster than a human. That speed can trigger anti-AI detection mechanisms on some sites, and irreversible actions cannot be undone. Always verify critical actions yourself. With power comes responsibility: you are responsible for what the agent does in your browser.

## Examples: learning any page

Point Agent Huang at a page it has never seen and it works out the controls for itself: reading the DOM, running JavaScript, clicking, and verifying state, then keeps going. These are real runs on arbitrary sites:

**Chess** — playing White against the Novice AI on [jschess.org](https://www.jschess.org/chess/ai). It read the board squares and pieces, computed move targets, and held its own into the middlegame.

![Agent Huang playing chess against the Novice AI](chess.png)

**Poker** — playing a hand on a plain CSS/JS poker table. It read the pot, its hole cards, and the board, then reasoned about calling to see the river.

![Agent Huang playing poker in the browser](poker.png)

**Email & socials** — working an inbox: reading messages, triaging them, and drafting replies. The same pattern covers social feeds, DMs, and any repetitive inbox or posting flow you want automated.

![Agent Huang handling email in the browser](email.png)

## Screenshots

![Sidebar console](screen1.png)
![Agent in action](screen2.png)
![More agent views](screen3.png)
![Settings](settings.png)
![Skill library](skills.png)

---

Built to turn your browser into a powerful agent you control from the sidebar.
