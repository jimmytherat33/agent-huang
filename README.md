# Agent Huang

![Agent Huang banner](thumbnail.png)

Agent Huang brings NVIDIA intelligence into the Chrome browser — a powerful AI agent that lives in your sidebar and can open, read, click, fill, scroll, run JavaScript, take screenshots, download files, edit page DOM, schedule tasks, and more.

Think of it like Claude, but for your browser. It turns Chrome into a fully autonomous, browser-native agent you control from a persistent console with session memory and compaction.

## What you need

- **Chrome** (Manifest V3)
- A **free NVIDIA API key** from [build.nvidia.com](https://build.nvidia.com) → API Keys

That's it. The extension connects to NVIDIA's endpoint (`https://integrate.api.nvidia.com/v1`) using the model `nvidia/nemotron-3.5-super-vl-120b-a12b`. The endpoint and model are fixed in this build, so there's nothing to configure except your API key.

## Install

1. Download the latest `agent-huang.zip` from the Releases section.
2. Unzip it to a folder.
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

## Settings

Only one setting is user-facing: your **API key**. Paste your `nvapi-…` key and save. Stored locally in your browser only.

## ⚠ Use with care

Agent Huang acts fast and can click Submit / Pay / Delete / Send faster than a human. That speed can trigger anti-AI detection mechanisms on some sites, and irreversible actions cannot be undone. Always verify critical actions yourself. With power comes responsibility — you are responsible for what the agent does in your browser.

## Screenshots

![Sidebar console](screen1.png)
![Settings](settings.png)
![Skill library](skills.png)

---

Built to turn your browser into a powerful, free agent — all you need is a free NVIDIA API key.
