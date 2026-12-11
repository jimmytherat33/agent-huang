# Agent Huang

![Agent Huang banner](thumbnail.png)

Agent Huang brings AI intelligence into the Chrome browser — a powerful AI agent that lives in your sidebar and can open, read, click, fill, scroll, run JavaScript, take screenshots, download files, edit page DOM, schedule tasks, and more.

Think of it like Claude, but for your browser. It turns Chrome into a fully autonomous, browser-native agent you control from a persistent console with session memory and compaction.

## What you need

- **Chrome** (Manifest V3)
- A **free NVIDIA API key** from [build.nvidia.com](https://build.nvidia.com) → API Keys

**Agent Huang is free.** You don't pay anything for the extension — you just need a free NVIDIA API key to power it.

### Use any model you like

You're not locked to NVIDIA. Agent Huang speaks the OpenAI-compatible API, so you can point it at Claude, OpenAI, Gemini, or any other provider's compatible endpoint. Set the **Base URL** and **Model** in Settings (they default to the NVIDIA endpoint and model), paste that provider's API key, and go.

## Download

Get the latest build: **[agent-huang.zip](https://github.com/jimmytherat33/agent-huang/releases/download/v0.4.22/agent-huang.zip)** (~4 MB)

## Install

1. Download and unzip `agent-huang.zip` to a folder.
3. Open Chrome and go to `chrome://extensions`.
4. Turn on **Developer mode** (top right).
5. Click **Load unpacked** and select the unzipped folder.
6. Pin the Agent Huang icon to your toolbar and open the sidebar.

## How to use

- Click the Agent Huang icon to open the sidebar console.
- Type what you want done in the composer and hit **Send**.
- The agent plans step by step and uses browser tools (open, read, click, fill, scroll, run_js, screenshot, download, and more).
- It verifies after irreversible actions (Send / Post / Submit / Pay / Delete) and tells you if something is UNCONFIRMED.
- Older messages are compacted into a rolling summary so long sessions keep working.

## Skills

Save repeatable flows (posting to a forum, passing a widget, a site's multi-step flow) as **skills** with exact selectors and what not to click. Skills live in a library and can be enabled per session.

## Downloads & files

The agent can create and download text, URLs, files, base64 blobs, and PDFs, and upload to `input[type=file]` fields.

## Scheduling

Use **schedule_event** to run an agent on a schedule (every N minutes, or at a specific time). Scheduled runs run unfocused in the background — great for checking inboxes or running jobs while you sleep.

## Just ask: skills & schedules by chat

You don't have to touch the **Skills** or **Scheduled** tabs. Tell the agent in the composer and it calls the same tools the GUI uses.

**Save or update a skill**
- "Save a skill called *Post to Forum X* with these steps: open the new-post page, fill title, paste body, click Submit, then confirm the post appears."
- "Update the *Post to Forum X* skill — the submit button selector is now `button[type=submit]`."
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

Natural language is enough — you don't need to name the underlying tools (`save_skill`, `update_skill`, `schedule_event`, `update_scheduled_event`, `delete_scheduled_event`).

## Settings

Only one setting is user-facing: your **API key**. Paste your key and save. Stored locally in your browser only.

## ⚠ Use with care

Agent Huang acts fast and can click Submit / Pay / Delete / Send faster than a human. That speed can trigger anti-AI detection mechanisms on some sites, and irreversible actions cannot be undone. Always verify critical actions yourself. With power comes responsibility — you are responsible for what the agent does in your browser.

## Examples: learning any page

Point Agent Huang at a page it has never seen and it works out the controls for itself — reading the DOM, running JavaScript, clicking, and verifying state — then keeps playing. These are real runs on arbitrary sites:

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

