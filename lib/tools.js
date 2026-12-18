import { KEY, SCHEDULED_KEY, activeSession, getSession, updateSession, getSessionSkillIds, setSessionSkillIds, saveSkill, listSkills, deleteSkill, saveAgentFile, readAgentFile, listAgentFiles, searchAgentFiles, deleteAgentFile, listUserScripts, saveUserScript, deleteUserScript, setUserScriptEnabled, listUserTools, saveUserTool, deleteUserTool, getGlobalMemory, setGlobalMemory, writeSessionMemory, recall, readArchivedMessage, MAX_MEMORY_CHARS } from "./store.js";
import { log } from "./logger.js";
import { syncUserScripts } from "./userscripts.js";

const activePageLoopTabs = new Set();
const recentAgentTabs = new Set();

var SCHEMAS = [
  {
    name: "list_tabs",
    description: "List all open browser tabs with their id, title, url and active state.",
    parameters: { type: "object", properties: {}, additionalProperties: false }
  },
  {
    name: "active_tab",
    description: "Return live context for the currently focused tab plus all open tabs: id, title, URL, window, selected text, focused element, viewport/scroll, page metadata, and a visible-text excerpt.",
    parameters: { type: "object", properties: {}, additionalProperties: false }
  },
  {
    name: "open_tab",
    description: "Open a URL in a new tab. Returns the new tab id. Set active to false to keep it in the background.",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string", description: "Full URL to open" },
        active: { type: "boolean", description: "Whether to focus the new tab (default false)" }
      },
      required: ["url"],
      additionalProperties: false
    }
  },
  {
    name: "close_tab",
    description: "Close a tab by id. Never close the current Agent Huang panel.",
    parameters: {
      type: "object",
      properties: { tabId: { type: "integer" } },
      required: ["tabId"],
      additionalProperties: false
    }
  },
  {
    name: "activate_tab",
    description: "Switch to a tab by id. Does NOT focus the browser window unless focusWindow=true. Prefer tabId targeting without activating.",
    parameters: {
      type: "object",
      properties: { tabId: { type: "integer" }, focusWindow: { type: "boolean", description: "Focus browser window too (default false)" } },
      required: ["tabId"],
      additionalProperties: false
    }
  },
  {
    name: "read_page",
    description: "Read the visible text of a tab. Optionally return HTML of a CSS selector.",
    parameters: {
      type: "object",
      properties: {
        tabId: { type: "integer", description: "Tab id, or omit for the active tab" },
        selector: { type: "string", description: "Optional CSS selector to read only that element" },
        html: { type: "boolean", description: "Return outerHTML instead of text" },
        maxChars: { type: "integer", description: "Max characters to return (default 20000)" }
      },
      additionalProperties: false
    }
  },
  {
    name: "click",
    description: "Click an element by CSS selector, or click at viewport coordinates {x, y} when a selector is ambiguous. Uses trusted CDP mouse events. Selector targets are auto-waited until visible, stable, enabled and not covered before clicking.",
    parameters: {
      type: "object",
      properties: {
        tabId: { type: "integer" },
        selector: { type: "string", description: "CSS selector of the element to click (optional when x/y given)" },
        index: { type: "integer", description: "Which match to click, 0-based (default 0)" },
        x: { type: "integer", description: "Viewport X coordinate to click (requires y)" },
        y: { type: "integer", description: "Viewport Y coordinate to click (requires x)" },
        timeoutMs: { type: "integer", description: "How long to wait for the element to become actionable (default 3000)" },
        force: { type: "boolean", description: "Skip the actionability check and click anyway (default false)" }
      },
      required: [],
      additionalProperties: false
    }
  },
  {
    name: "drag",
    description: "Drag from one point or element to another (e.g. slider CAPTCHAs, sortable lists, chess pieces). Points can be {x, y} viewport coordinates or {selector, index}. Selector endpoints are checked Playwright-style first (visible, stable, enabled, not covered) and scrolled into view. If the source element is draggable, native HTML5 drag events (dragstart/dragover/drop) are synthesized; otherwise trusted CDP mouse events are used (with an in-page fallback when CDP is unavailable).",
    parameters: {
      type: "object",
      properties: {
        tabId: { type: "integer" },
        from: { type: "object", description: 'Start point: {x, y} or {selector: "..", index?: number}' },
        to: { type: "object", description: 'End point: {x, y} or {selector: "..", index?: number}' },
        steps: { type: "integer", description: "Intermediate mouse-move steps (default 12)" },
        holdMs: { type: "integer", description: "Milliseconds to hold the left button before moving (default 100)" },
        moveDelayMs: { type: "integer", description: "Milliseconds between move steps (default 20)" },
        scroll: { type: "boolean", description: "Scroll selector-based endpoints into view before dragging (default true)" },
        settleMs: { type: "integer", description: "Milliseconds to wait after attaching before measuring (default 120)" },
        timeoutMs: { type: "integer", description: "How long to wait for an endpoint to become actionable (default 2000)" },
        force: { type: "boolean", description: "Skip the actionability (visible/covered) check and try anyway (default false)" },
        mode: { type: "string", enum: ["auto", "mouse", "html5"], description: "Drag strategy: auto detects HTML5-draggable sources, mouse forces CDP mouse events, html5 forces drag events (default auto)" }
      },
      required: ["from", "to"],
      additionalProperties: false
    }
  },
  {
    name: "fill",
    description: "Set the value of an input/textarea/select and fire input+change events, then read it back and report verified. Prefers the visible/onscreen match and refuses hidden/off-screen elements (e.g. a closed composer) unless you pass an explicit index.",
    parameters: {
      type: "object",
      properties: {
        tabId: { type: "integer" },
        selector: { type: "string" },
        value: { type: "string" },
        index: { type: "integer" },
        timeoutMs: { type: "integer", description: "How long to wait for the field to become actionable (default 2000)" }
      },
      required: ["selector", "value"],
      additionalProperties: false
    }
  },
  {
    name: "inspect_elements",
    description: "List clickable/input elements with their exact viewport coordinates, text, and attributes \u2014 so you can click precisely instead of guessing selectors. Returns index, tag, visible, onscreen, aboveViewport, editable, text, x/y center, width/height, and attributes. Also auto-detects repeated uniform grid/board groups in `grids`: selector (use it verbatim with click, including the trailing ' > *'), rows/cols, cellW/cellH, and per-cell {index,boardIndex,row,col,square,x,y,text,label,img,value}. Click a cell with click {x: cell.x, y: cell.y} or click {selector: grid.selector, index: cell.index} (keep the trailing ' > *'). cell.index is the DOM child index for click; cell.boardIndex = row*cols+col matches row-major board/state arrays (e.g. selected.options), and 8x8 grids also include square (a8..h1). Never pass boardIndex as click index. Live elements are listed first; skip anything with visible:false or aboveViewport:true (closed/off-screen panels).",
    parameters: {
      type: "object",
      properties: {
        tabId: { type: "integer" },
        selector: { type: "string", description: "CSS selector to scope elements (default covers buttons, inputs, links, contenteditable, etc.)" },
        max: { type: "integer", description: "Max elements to return (default 40)" }
      },
      additionalProperties: false
    }
  },
  {
    name: "wait_for_response",
    description: "Poll a tab's page text until it stabilizes (no change for stableMs), returning the latest text. Lets the agent wait for a chat response to finish streaming without screenshots.",
    parameters: {
      type: "object",
      properties: {
        tabId: { type: "integer" },
        timeoutMs: { type: "integer", description: "Max milliseconds to wait (default 60000)" },
        pollMs: { type: "integer", description: "Milliseconds between polls (default 1500)" },
        stableMs: { type: "integer", description: "Milliseconds of stability to consider finished (default 2000)" }
      },
      additionalProperties: false
    }
  },
  {
    name: "scroll_page",
    description: "Scroll a tab's page by a number of pixels, or to top/bottom.",
    parameters: {
      type: "object",
      properties: {
        tabId: { type: "integer" },
        amount: { type: "integer", description: "Pixels to scroll (negative scrolls up)" },
        to: { type: "string", enum: ["top", "bottom"], description: "Jump to top or bottom" }
      },
      additionalProperties: false
    }
  },
  {
    name: "run_js",
    description: "Execute JavaScript in a tab's page and return the JSON-serializable result. Supports either an expression or multi-statement code (use 'return' to send a value back). DOM edits persist. Content-Security-Policy is bypassed automatically via DevTools (CDP), so 'unsafe-eval' errors on strict sites are not a real blocker \u2014 if the result says 'run_js error', the code truly ran and threw (e.g. a page value was null or your snippet had a bug); fix the code instead of retrying.",
    parameters: {
      type: "object",
      properties: {
        tabId: { type: "integer" },
        frameId: { type: "integer", description: "Optional frame id from list_frames; runs in that iframe" },
        code: { type: "string", description: "JavaScript expression or statements. Use `return` to send a value back." }
      },
      required: ["code"],
      additionalProperties: false
    }
  },
  {
    name: "discover_state",
    description: "Inspect a tab's JavaScript modules and globals for live app state/store objects. Returns candidates with available methods (subscribe/get/set/move), state keys, and a short state sample. Use this before probing canvas/Pixi/WebGL internals or guessing at window globals.",
    parameters: {
      type: "object",
      properties: {
        tabId: { type: "integer", description: "Tab to inspect (default: active tab)" },
        maxCandidates: { type: "integer", description: "Max candidates to return (default 20)" }
      },
      additionalProperties: false
    }
  },
  {
    name: "start_page_loop",
    description: "Start one persistent page-side loop in a tab. The code runs repeatedly on an interval and keeps running between tool calls. Use it for continuous work like playing a game, polling a state store, or driving a stepper. The code is an async function body with `loop` and a capturing `console` in scope; set loop.stop=true to end it. Read progress with read_page_loop and stop it with stop_page_loop.",
    parameters: {
      type: "object",
      properties: {
        tabId: { type: "integer", description: "Tab to run in (default: active tab)" },
        code: { type: "string", description: "Async function body run each tick. `loop` and `console` are in scope; use return to record a result." },
        intervalMs: { type: "integer", description: "Milliseconds between ticks (default 250, min 20)" },
        maxTicks: { type: "integer", description: "Safety cap on ticks (default 1000, minimum 50). Use a large value for continuous play; the loop stops itself on its own done condition." },
        replace: { type: "boolean", description: "Replace an already-running loop (default false). Prefer stop_page_loop first." }
      },
      required: ["code"],
      additionalProperties: false
    }
  },
  {
    name: "read_page_loop",
    description: "Read the status of the persistent page loop: running, ticks, errors, recent logs, last result and stop reason.",
    parameters: {
      type: "object",
      properties: { tabId: { type: "integer", description: "Tab to read (default: active tab)" } },
      additionalProperties: false
    }
  },
  {
    name: "stop_page_loop",
    description: "Stop the persistent page loop in a tab and return its final status.",
    parameters: {
      type: "object",
      properties: { tabId: { type: "integer", description: "Tab to stop (default: active tab)" } },
      additionalProperties: false
    }
  },
  {
    name: "sandbox_run",
    description: "Run agent-authored JavaScript in an isolated sandbox (a Web Worker when the page allows it, with a page-context fallback). Use this to build and test algorithms before saving them as reusable tools. The code is the body of an async function: `args` and a capturing `console` are in scope; use `return` to send back a JSON-serializable result. The sandbox has no page DOM by design; use run_js for page interaction.",
    parameters: {
      type: "object",
      properties: {
        tabId: { type: "integer", description: "Tab used to host the sandbox (default: active tab)" },
        code: { type: "string", description: "Async function body. `args` and `console` are available; use return. Provide code or file." },
        file: { type: "string", description: "Read code from a saved file. If code is also provided, the file is loaded first and code runs after it (so file functions are in scope). Prefer this for programs over ~40 lines." },
        args: { type: "object", description: "JSON object passed to the code as `args`" },
        timeoutMs: { type: "integer", description: "Worker timeout in milliseconds (default 8000, max 12000)" }
      },
      required: [],
      additionalProperties: false
    }
  },
  {
    name: "create_tool",
    description: "Create or update a reusable tool you built yourself. After testing code with sandbox_run (pure logic) or run_js (page logic), save it here. kind=page runs the code in the target tab with `args` in scope; kind=sandbox runs it in the isolated sandbox. Calling with an existing name updates that tool.",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "Tool name (letters, digits, underscore)" },
        description: { type: "string", description: "What the tool does and when to use it" },
        parameters: { type: "object", description: "JSON Schema describing the tool's args (documentation for run_tool)" },
        kind: { type: "string", enum: ["page", "sandbox"], description: "page = needs the target tab; sandbox = pure computation (default sandbox)" },
        code: { type: "string", description: "Async function body. `args` is in scope; use return. Provide code or file." },
        file: { type: "string", description: "Read the code from a saved file instead of passing a long code string. Prefer this for programs over ~40 lines." }
      },
      required: ["name", "description"],
      additionalProperties: false
    }
  },
  {
    name: "list_tools",
    description: "List tools you created with create_tool. Use this to recall what you have already built before writing something again.",
    parameters: {
      type: "object",
      properties: {
        includeCode: { type: "boolean", description: "Include each tool's code (default false)" }
      },
      additionalProperties: false
    }
  },
  {
    name: "delete_tool",
    description: "Delete one of your saved tools by name or id.",
    parameters: {
      type: "object",
      properties: { name: { type: "string", description: "Tool name or id" } },
      required: ["name"],
      additionalProperties: false
    }
  },
  {
    name: "run_tool",
    description: "Invoke a tool you saved with create_tool. Page tools run in the target tab and can read/act on the live page; sandbox tools run isolated. Returns the tool's verified result.",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "Saved tool name or id" },
        args: { type: "object", description: "Arguments passed to the tool as `args`" },
        tabId: { type: "integer", description: "Target tab for page tools (default: active tab)" },
        timeoutMs: { type: "integer", description: "Sandbox timeout for sandbox tools (default 8000, max 12000)" }
      },
      required: ["name"],
      additionalProperties: false
    }
  },
  {
    name: "list_frames",
    description: "List frames in a tab with frameId, parentFrameId, URL, and origin. Use a frameId with run_js to execute inside a cross-origin iframe.",
    parameters: {
      type: "object",
      properties: { tabId: { type: "integer" } },
      additionalProperties: false
    }
  },
  {
    name: "highlight_text",
    description: "Highlight words or phrases in a tab's page by wrapping matches in green <mark> tags. Returns the number of highlights applied so you can verify. Use this instead of writing your own DOM code for highlighting.",
    parameters: {
      type: "object",
      properties: {
        tabId: { type: "integer" },
        words: { type: "array", items: { type: "string" }, description: "Words or phrases to highlight" },
        color: { type: "string", description: "Background color (default bright green #76ff03)" }
      },
      required: ["words"],
      additionalProperties: false
    }
  },
  {
    name: "remove_highlights",
    description: "Remove all highlights previously added by highlight_text (unwraps <mark data-cca-hl> tags) in a tab.",
    parameters: {
      type: "object",
      properties: { tabId: { type: "integer" } },
      additionalProperties: false
    }
  },
  {
    name: "inject_css",
    description: "Inject a CSS stylesheet into a tab to restyle the page (dark mode, bigger text, hide elements, etc). Returns a style id. Re-injecting with the same id replaces it.",
    parameters: {
      type: "object",
      properties: {
        tabId: { type: "integer" },
        css: { type: "string", description: "CSS rules to apply" },
        id: { type: "string", description: "Optional id so you can replace/remove it later (default cca-css)" }
      },
      required: ["css"],
      additionalProperties: false
    }
  },
  {
    name: "remove_css",
    description: "Remove a stylesheet previously injected by inject_css.",
    parameters: {
      type: "object",
      properties: {
        tabId: { type: "integer" },
        id: { type: "string", description: "Style id (default cca-css)" }
      },
      additionalProperties: false
    }
  },
  {
    name: "set_text",
    description: "Replace the text content of every element matching a CSS selector. Returns how many were changed.",
    parameters: {
      type: "object",
      properties: {
        tabId: { type: "integer" },
        selector: { type: "string" },
        text: { type: "string" }
      },
      required: ["selector", "text"],
      additionalProperties: false
    }
  },
  {
    name: "set_html",
    description: "Replace the innerHTML of every element matching a CSS selector. Use this to inject rich HTML content (panels, lists, tables, styled cards) into a page. Returns how many were changed. Works on most pages; blank tabs are re-pointed to a real page automatically.",
    parameters: {
      type: "object",
      properties: {
        tabId: { type: "integer" },
        selector: { type: "string" },
        html: { type: "string", description: "HTML content to inject" }
      },
      required: ["selector", "html"],
      additionalProperties: false
    }
  },
  {
    name: "edit_page",
    description: "Apply DOM edits/control to any accessible tab and page context. Works in main page and iframes. Actions: set_text, set_html, append_html, prepend_html, before_html, after_html, remove, hide, show, set_attr, remove_attr, add_class, remove_class, set_style, inject_css. Returns per-frame counts. Restricted pages (chrome://, store, PDFs) may block scripting.",
    parameters: {
      type: "object",
      properties: {
        tabId: { type: "integer", description: "Tab id, or omit for active tab" },
        selector: { type: "string", description: "CSS selector to edit (not needed for inject_css)" },
        action: { type: "string", enum: ["set_text", "set_html", "append_html", "prepend_html", "before_html", "after_html", "remove", "hide", "show", "set_attr", "remove_attr", "add_class", "remove_class", "set_style", "inject_css"] },
        value: { type: "string", description: "Text/HTML/attribute/style value; for inject_css, CSS rules" },
        name: { type: "string", description: "Attribute name for set_attr/remove_attr" },
        allFrames: { type: "boolean", description: "Apply in main page + all iframes (default true)" },
        frameIds: { type: "array", items: { type: "integer" }, description: "Specific frame ids; overrides allFrames" },
        world: { type: "string", enum: ["ISOLATED", "MAIN"], description: "Scripting world (default ISOLATED); MAIN can access page JS objects" },
        styleId: { type: "string", description: "CSS style id for inject_css (default cca-css)" }
      },
      required: ["action"],
      additionalProperties: false
    }
  },
  {
    name: "schedule_event",
    description: "Create a scheduled agent event. Use when user says e.g. 'I want this to run every 5 minutes' or 'Schedule this to run at ...'. Stores instructions; scheduler runs an agent with them. type=every repeats; type=at runs once.",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "Existing scheduled event id to update; omit to create" },
        title: { type: "string", description: "Short name" },
        instructions: { type: "string", description: "Exact instructions the scheduled agent should run with" },
        scheduleText: { type: "string", description: "Natural-language schedule e.g. 'every 5 minutes', 'at 2026-12-02T09:00', 'at 09:00', 'in 10 minutes'" },
        type: { type: "string", enum: ["every", "at"], description: "Schedule type; overrides parsed scheduleText" },
        intervalMinutes: { type: "number", description: "For type=every; minimum 1" },
        when: { type: "string", description: "For type=at; ISO timestamp or HH:MM local; overrides parsed scheduleText" },
        enabled: { type: "boolean", description: "Default true" },
        sessionId: { type: "string", description: "Optional existing session to run in; otherwise a dedicated scheduled session is created" },
        skills: { type: "array", items: { type: "string" }, description: "Skill ids or names this event may use. Omit or use 'all' for every saved skill." }
      },
      required: ["title", "instructions"],
      additionalProperties: false
    }
  },
  {
    name: "list_scheduled_events",
    description: "List scheduled events with id, title, instructions, type, intervalMinutes, when, nextRunAt, enabled, skills.",
    parameters: { type: "object", properties: {}, additionalProperties: false }
  },
  {
    name: "update_scheduled_event",
    description: "Edit an existing scheduled event by id; omitted fields are preserved. Do NOT create a duplicate.",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string" },
        title: { type: "string" },
        instructions: { type: "string" },
        scheduleText: { type: "string" },
        type: { type: "string", enum: ["every", "at"] },
        intervalMinutes: { type: "number" },
        when: { type: "string" },
        enabled: { type: "boolean" },
        skills: { type: "array", items: { type: "string" }, description: "Skill ids/names; 'all' or omitted for all saved skills" },
        sessionId: { type: "string" }
      },
      required: ["id"],
      additionalProperties: false
    }
  },
  {
    name: "delete_scheduled_event",
    description: "Delete a scheduled event by id.",
    parameters: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false }
  },
  {
    name: "show_panel",
    description: "Open a NEW browser tab and display the given HTML in it. Use this whenever the user wants to SEE a result, report, dashboard, ranking or generated page. The tab opens on a real page (example.com by default) because about:blank cannot be scripted. Pass a full HTML document or a body fragment; inline <script> tags are executed.",
    parameters: {
      type: "object",
      properties: {
        html: { type: "string", description: "Full HTML document or body fragment to display" },
        title: { type: "string", description: "Page title" },
        url: { type: "string", description: "Optional base URL to open before injecting (default https://example.com)" },
        active: { type: "boolean", description: "Focus the new tab (default true)" }
      },
      required: ["html"],
      additionalProperties: false
    }
  },
  {
    name: "download_video",
    description: "Attempt to download a video from the current page. Scans for video tags, source tags, and common video URL patterns in the page HTML. Downloads the first found video URL as a file. Note: YouTube and similar sites use adaptive streaming (SABR/DASH) which often prevents direct download.",
    parameters: {
      type: "object",
      properties: {
        tabId: { type: "integer" },
        filename: { type: "string", description: "Filename for the video (default video.mp4)" },
        selector: { type: "string", description: "Optional CSS selector to target a specific video element" }
      },
      additionalProperties: false
    }
  },
  {
    name: "screenshot",
    description: "Capture a screenshot of a tab as a PNG image. Returns the image as a base64 data URL that you can analyze visually. Use this to 'see' what's on the page, verify changes, or analyze image content. Set fullPage=true to capture the whole page, and download=true to save it directly to the user's Downloads folder without sending image bytes back to the model.",
    parameters: {
      type: "object",
      properties: {
        tabId: { type: "integer" },
        format: { type: "string", description: "Image format: png (default) or jpeg" },
        quality: { type: "integer", description: "JPEG quality 0-100 (default 80, ignored for PNG)" },
        fullPage: { type: "boolean", description: "Capture the entire page, not just the viewport (Chrome)" },
        download: { type: "boolean", description: "Save the screenshot to Downloads instead of returning image data" },
        filename: { type: "string", description: "Optional download filename (extension added if omitted)" }
      },
      additionalProperties: false
    }
  },
  {
    name: "get_image_urls",
    description: "Extract all image URLs from the page (img src, data-src, picture source, background-image). Returns URLs with dimensions and alt text so you can identify and analyze individual images.",
    parameters: {
      type: "object",
      properties: {
        tabId: { type: "integer" },
        selector: { type: "string", description: "Optional CSS selector to limit search (default: all images)" }
      },
      additionalProperties: false
    }
  },
  {
    name: "capture_image",
    description: "Fetch a specific image by URL and return it as a base64 data URL that you can analyze visually. Use this to 'see' individual images from a page. Pass the URL from get_image_urls results.",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string", description: "Image URL to fetch and analyze" },
        tabId: { type: "integer", description: "Tab to use for fetching (uses page cookies)" }
      },
      required: ["url"],
      additionalProperties: false
    }
  },
  {
    name: "remove_elements",
    description: "Remove every element matching a CSS selector from the page. Returns how many were removed.",
    parameters: {
      type: "object",
      properties: {
        tabId: { type: "integer" },
        selector: { type: "string" }
      },
      required: ["selector"],
      additionalProperties: false
    }
  },
  {
    name: "navigate",
    description: "Navigate an existing tab to a URL (does not open a new tab).",
    parameters: {
      type: "object",
      properties: {
        tabId: { type: "integer" },
        url: { type: "string" }
      },
      required: ["url"],
      additionalProperties: false
    }
  },
  {
    name: "go_back",
    description: "Go back in a tab's history.",
    parameters: { type: "object", properties: { tabId: { type: "integer" } }, additionalProperties: false }
  },
  {
    name: "go_forward",
    description: "Go forward in a tab's history.",
    parameters: { type: "object", properties: { tabId: { type: "integer" } }, additionalProperties: false }
  },
  {
    name: "reload",
    description: "Reload a tab.",
    parameters: {
      type: "object",
      properties: { tabId: { type: "integer" }, bypassCache: { type: "boolean" } },
      additionalProperties: false
    }
  },
  {
    name: "hover",
    description: "Move the mouse over the element matching a selector (dispatches mouseover/mouseenter/mousemove).",
    parameters: {
      type: "object",
      properties: {
        tabId: { type: "integer" },
        selector: { type: "string" },
        index: { type: "integer" },
        timeoutMs: { type: "integer", description: "How long to wait for the element to become actionable (default 2000)" },
        force: { type: "boolean", description: "Skip the actionability check and hover anyway (default false)" }
      },
      required: ["selector"],
      additionalProperties: false
    }
  },
  {
    name: "press_key",
    description: "Send a key to the focused element or a matching selector. Examples: Enter, Tab, Escape, ArrowDown, Backspace.",
    parameters: {
      type: "object",
      properties: {
        tabId: { type: "integer" },
        key: { type: "string" },
        selector: { type: "string", description: "Optional element to focus first" },
        holdMs: { type: "integer", description: "How long to hold the key down in ms (default 120). Emulators need a held key to register a frame." }
      },
      required: ["key"],
      additionalProperties: false
    }
  },
  {
    name: "select_option",
    description: "Choose an option in a <select> element by value or visible label.",
    parameters: {
      type: "object",
      properties: {
        tabId: { type: "integer" },
        selector: { type: "string" },
        value: { type: "string", description: "Option value or label to select" }
      },
      required: ["selector", "value"],
      additionalProperties: false
    }
  },
  {
    name: "get_html",
    description: "Return the full HTML of a tab's page (truncated) or of the first element matching an optional selector.",
    parameters: {
      type: "object",
      properties: { tabId: { type: "integer" }, selector: { type: "string" } },
      additionalProperties: false
    }
  },
  {
    name: "fetch_url",
    description: "Fetch a URL from the extension context with the user's cookies (bypasses page CORS) and return the response status, content-type and body text (truncated).",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string" },
        method: { type: "string", description: "HTTP method (default GET)" },
        headers: { type: "object", description: "Optional request headers" },
        body: { type: "string", description: "Optional request body" }
      },
      required: ["url"],
      additionalProperties: false
    }
  },
  {
    name: "list_file_inputs",
    description: "List input[type=file] elements in a tab with selector info, accept, multiple, name, current selected files.",
    parameters: { type: "object", properties: { tabId: { type: "integer" }, selector: { type: "string" } }, additionalProperties: false }
  },
  {
    name: "upload_file",
    description: "Upload a file to input[type=file]. Creates in-page File for tests; supports a durable session file, text, base64/dataUrl, URL, local path/downloadId, or createTestImage. No host-FS read unless path/downloadId provided.",
    parameters: {
      type: "object",
      properties: {
        tabId: { type: "integer" },
        selector: { type: "string", description: "CSS selector for input[type=file]" },
        index: { type: "integer" },
        sessionFile: { type: "string", description: "Name of a durable session file uploaded in the Files panel" },
        fileName: { type: "string" },
        mimeType: { type: "string" },
        text: { type: "string", description: "Text content for generated file" },
        base64: { type: "string", description: "Base64 binary data (no data: prefix)" },
        dataUrl: { type: "string", description: "data:mime;base64,... URL" },
        url: { type: "string", description: "URL to fetch into a file" },
        path: { type: "string", description: "Local file path for CDP DOM.setFileInputFiles" },
        downloadId: { type: "integer", description: "chrome.downloads id to use its saved filename" },
        createTestImage: { type: "boolean", description: "Create 1x1 PNG test image if no source" },
        allFrames: { type: "boolean" }
      },
      required: ["selector"],
      additionalProperties: false
    }
  },
  {
    name: "download_url",
    description: "Download a URL or data: URL to the user's Downloads folder. Returns the download id.",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string" },
        filename: { type: "string", description: "Optional filename" }
      },
      required: ["url"],
      additionalProperties: false
    }
  },
  {
    name: "download_text",
    description: "Create a text file with the given content and download it to the user's Downloads folder. No browser page involved. Supports any text content (plain text, HTML, JSON, CSV, etc.).",
    parameters: {
      type: "object",
      properties: {
        content: { type: "string", description: "The text content to write to the file" },
        filename: { type: "string", description: "Filename including extension, e.g. test.txt or report.html" },
        mimeType: { type: "string", description: "MIME type (default text/plain)" }
      },
      required: ["content", "filename"],
      additionalProperties: false
    }
  },
  {
    name: "save_pdf",
    description: "Generate a PDF from HTML content or a URL and download it to the user's Downloads folder. No browser page or JavaScript needed. Use html param for custom content (e.g., articles with ratings), or url param to convert an existing webpage.",
    parameters: {
      type: "object",
      properties: {
        html: { type: "string", description: "HTML content to convert to PDF (with inline CSS for styling)" },
        url: { type: "string", description: "URL of a webpage to convert to PDF" },
        filename: { type: "string", description: "Filename for the PDF (default document.pdf)" }
      },
      additionalProperties: false
    }
  },
  {
    name: "http_request",
    description: "Make any HTTP request (GET, POST, PUT, DELETE, PATCH) with custom headers and body. Returns status code, response headers, and body (text or base64 for binary). Use this to call any API, download files, generate PDFs, etc. More generic than fetch_url.",
    parameters: {
      type: "object",
      properties: {
        method: { type: "string", description: "HTTP method (default GET)" },
        url: { type: "string", description: "Full URL to request" },
        headers: { type: "object", description: "Optional request headers" },
        body: { type: "string", description: "Optional request body (string or JSON string)" },
        binary: { type: "boolean", description: "If true, return response body as base64 (for binary files like PDFs, images)" }
      },
      required: ["url"],
      additionalProperties: false
    }
  },
  {
    name: "download_file",
    description: "Download any content as a file to the user's Downloads folder. Supports text content or base64-encoded binary data. More generic than download_text/download_url - can download any file type.",
    parameters: {
      type: "object",
      properties: {
        content: { type: "string", description: "File content (plain text or base64-encoded binary)" },
        filename: { type: "string", description: "Filename with extension, e.g. test.txt, report.pdf, image.png" },
        encoding: { type: "string", description: "Content encoding: text (default) or base64" },
        mimeType: { type: "string", description: "MIME type (auto-detected from filename if omitted)" }
      },
      required: ["content", "filename"],
      additionalProperties: false
    }
  },
  {
    name: "clipboard_write",
    description: "Write text to the system clipboard.",
    parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"], additionalProperties: false }
  },
  {
    name: "clipboard_read",
    description: "Read text from the system clipboard.",
    parameters: { type: "object", properties: {}, additionalProperties: false }
  },
  {
    name: "get_cookies",
    description: "List cookies for a URL (defaults to the tab's URL or all).",
    parameters: {
      type: "object",
      properties: { url: { type: "string" }, tabId: { type: "integer" }, name: { type: "string" } },
      additionalProperties: false
    }
  },
  {
    name: "set_cookie",
    description: "Set a cookie for a URL.",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string" },
        name: { type: "string" },
        value: { type: "string" },
        domain: { type: "string" },
        path: { type: "string" },
        secure: { type: "boolean" },
        httpOnly: { type: "boolean" },
        sameSite: { type: "string", description: "no_restriction, lax, or strict" },
        expirationDate: { type: "number", description: "Unix seconds" }
      },
      required: ["url", "name", "value"],
      additionalProperties: false
    }
  },
  {
    name: "wait",
    description: "Wait for a number of milliseconds (e.g. after navigation or clicking).",
    parameters: {
      type: "object",
      properties: { ms: { type: "integer", description: "Milliseconds to wait (max 30000)" } },
      required: ["ms"],
      additionalProperties: false
    }
  },
  {
    name: "notify",
    description: "Show a desktop notification to the user.",
    parameters: {
      type: "object",
      properties: { message: { type: "string" } },
      additionalProperties: false
    }
  },
  {
    name: "list_skills",
    description: "List saved skills with id, name, notes, timestamps. Use before editing/updating a skill.",
    parameters: { type: "object", properties: {}, additionalProperties: false }
  },
  {
    name: "save_skill",
    description: "Create or update a reusable skill. With id, omitted name/notes are preserved. Record exact steps/selectors. Loaded in sessions that use it.",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "Short skill name; can omit when updating by id" },
        notes: { type: "string", description: "Procedure; can omit when updating by id to preserve existing notes" },
        id: { type: "string", description: "Existing skill id or name to update; omit to create" }
      },
      required: [],
      additionalProperties: false
    }
  },
  {
    name: "update_skill",
    description: "Edit an existing skill by id or name. Omitted fields are preserved.",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string" },
        name: { type: "string" },
        notes: { type: "string" }
      },
      required: ["id"],
      additionalProperties: false
    }
  },
  {
    name: "delete_skill",
    description: "Delete a saved skill by id.",
    parameters: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
      additionalProperties: false
    }
  },
  {
    name: "list_scripts",
    description: "List saved user scripts with id, name, code, match patterns, world, runAt, allFrames, enabled, timestamps.",
    parameters: { type: "object", properties: {}, additionalProperties: false }
  },
  {
    name: "save_script",
    description: "Create or update a reusable user script that runs automatically on matching pages. This is the tool for authoring userscripts; do not store them as .txt data files. With id, omitted fields are preserved. For small edits use patch_script instead of regenerating the whole script.",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "Existing script id to update; omit to create" },
        name: { type: "string" },
        code: { type: "string", description: "JavaScript source WITHOUT a ==UserScript== metadata block (Agent Huang generates it from name/matches/runAt). Provide code or file." },
        file: { type: "string", description: "Read the script source from a saved file. Build long scripts in a file with small complete chunks, then save them here." },
        matches: { type: "array", items: { type: "string" }, description: "Match patterns, e.g. https://*.example.com/* (default <all_urls>)" },
        excludeMatches: { type: "array", items: { type: "string" }, description: "Optional match patterns to exclude" },
        allFrames: { type: "boolean", description: "Run in every frame, including cross-origin iframes (default true)" },
        world: { type: "string", enum: ["MAIN", "ISOLATED"], description: "MAIN for page globals, ISOLATED for extension context" },
        runAt: { type: "string", enum: ["document_start", "document_end", "document_idle"] },
        enabled: { type: "boolean" }
      },
      required: [],
      additionalProperties: false
    }
  },
  {
    name: "patch_script",
    description: "Edit an existing user script with a targeted find/replace instead of regenerating the whole script. Use this for small CSS or code changes.",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "Script id" },
        find: { type: "string", description: "Exact text to find" },
        replace: { type: "string", description: "Replacement text" }
      },
      required: ["id", "find"],
      additionalProperties: false
    }
  },
  {
    name: "delete_script",
    description: "Delete a saved user script by id.",
    parameters: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
      additionalProperties: false
    }
  },
  {
    name: "set_script_enabled",
    description: "Enable or disable a saved user script.",
    parameters: {
      type: "object",
      properties: { id: { type: "string" }, enabled: { type: "boolean" } },
      required: ["id", "enabled"],
      additionalProperties: false
    }
  },
  {
    name: "update_memory",
    description: "Replace a persistent memory. scope=\"session\" (default) writes this session's scratchpad (goal, verified state, tried/failed actions, pending tasks, key facts like URLs/selectors/coordinates). scope=\"global\" writes shared memory that is injected into EVERY session and is shown to the user in the Memory panel; use it only for durable user preferences, rules or cross-session facts. Keep memory short and factual; replace the whole text each call (the previous version is snapshotted so the user can restore it).",
    parameters: {
      type: "object",
      properties: {
        content: { type: "string", description: "Full updated memory text (markdown or compact JSON); replaces the previous memory for the chosen scope" },
        scope: { type: "string", enum: ["session", "global"], description: "session (default) = this session's scratchpad; global = shared across all sessions" }
      },
      required: ["content"],
      additionalProperties: false
    }
  },
  {
    name: "memory_search",
    description: "Relevance-ranked (BM25) search across global memory, session memory, the rolling summary, all messages and the verbatim archive of compacted messages. Identifiers are split (camelCase/snake_case) so natural queries match. Results include source and index; use read_archive(index) for the full text of a compacted message. Search before repeating work or asking the user for something already discovered.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Words or phrase to search for (case-insensitive)" },
        limit: { type: "integer", description: "Max results, default 5" }
      },
      required: ["query"],
      additionalProperties: false
    }
  },
  {
    name: "read_archive",
    description: "Read a verbatim message from this session's compacted-message archive by index. Use when memory_search returns an archive hit whose snippet is not enough.",
    parameters: {
      type: "object",
      properties: {
        index: { type: "integer", description: "Archive index shown as 'i' in an archive memory_search hit" },
        maxChars: { type: "integer", description: "Max characters to return, default 20000" }
      },
      required: ["index"],
      additionalProperties: false
    }
  },
  {
    name: "save_file",
    description: "Save durable data in shared extension storage available to all sessions. Use it for data that must survive between runs and session deletion: seen emails/URLs, scraped articles, research notes, JSON. Check list_files/search_files first to avoid duplicates. mode defaults to append; use mode=overwrite when replacing a whole file, and never append a rewritten draft. For userscripts use save_script/patch_script instead.",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "Required. Put this FIRST in the arguments, before content. File name/key, e.g. 'emails/seen.json' or 'articles/2026-12-12.md'" },
        content: { type: "string", description: "File contents" },
        contentType: { type: "string", description: "MIME-ish label, default text/plain" },
        mode: { type: "string", enum: ["overwrite", "append"], description: "append (default) or overwrite" },
        tags: { type: "array", items: { type: "string" }, description: "Optional tags for filtering" }
      },
      required: ["name", "content"],
      additionalProperties: false
    }
  },
  {
    name: "append_file",
    description: "Append one staged chunk to a durable file for long-code builds. Unlike save_file it accepts incomplete intermediate drafts and reports whether the combined file is balanced yet. Use repeated append_file calls for a long script, then patch_file/sandbox_run, then register it.",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "Required. Put this FIRST in the arguments, before content. File name/key, e.g. 'basketball-tracker.js'" },
        content: { type: "string", description: "Chunk to append" },
        contentType: { type: "string", description: "MIME-ish label, default text/plain" },
        tags: { type: "array", items: { type: "string" }, description: "Optional tags for filtering" }
      },
      required: ["name", "content"],
      additionalProperties: false
    }
  },
  {
    name: "read_file",
    description: "Read a durable session file saved with save_file.",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "File name/key" },
        maxChars: { type: "integer", description: "Optional max characters to return" }
      },
      required: ["name"],
      additionalProperties: false
    }
  },
  {
    name: "patch_file",
    description: "Edit a saved file with a targeted find/replace instead of regenerating it. Use this to fix one function in a long solver without resending the whole file.",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "File name/key" },
        find: { type: "string", description: "Exact text to find" },
        replace: { type: "string", description: "Replacement text" },
        all: { type: "boolean", description: "Replace every occurrence (default false = first only)" }
      },
      required: ["name", "find", "replace"],
      additionalProperties: false
    }
  },
  {
    name: "finalize_file",
    description: "Append the minimal missing closing brackets to a staged code file (from append_file), trying permutations and keeping the first syntactically valid one. Use it when patch_file refuses because the file is incomplete.",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "File name/key" }
      },
      required: ["name"],
      additionalProperties: false
    }
  },
  {
    name: "list_files",
    description: "List durable files saved for this session with name, size, tags and timestamps.",
    parameters: {
      type: "object",
      properties: {
        prefix: { type: "string", description: "Optional name prefix filter" },
        tag: { type: "string", description: "Optional tag filter" }
      },
      additionalProperties: false
    }
  },
  {
    name: "search_files",
    description: "Search the contents of this session's durable files. Use it before saving or researching something again.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Text to find (case-insensitive)" },
        maxResults: { type: "integer", description: "Max matches, default 20" }
      },
      required: ["query"],
      additionalProperties: false
    }
  },
  {
    name: "delete_file",
    description: "Delete a durable file by name. Checks this session's files first, then shared files.",
    parameters: {
      type: "object",
      properties: { name: { type: "string", description: "File name/key" } },
      required: ["name"],
      additionalProperties: false
    }
  },
  {
    name: "diagnose_input",
    description: "Debug mouse/keyboard input in a tab. Instruments every frame to record which mouse/keyboard events actually arrive (with isTrusted, key, code and target), optionally performs an input action, then reports the frames, focus state and received events. Use this when clicks or keys seem to have no effect.",
    parameters: {
      type: "object",
      properties: {
        tabId: { type: "integer" },
        action: { type: "string", enum: ["none", "press_key", "click"], description: "Input action to perform after instrumenting (default none)" },
        key: { type: "string", description: "Key for the press_key action" },
        selector: { type: "string", description: "Selector for the click action" },
        index: { type: "integer", description: "Match index (0-based)" },
        waitMs: { type: "integer", description: "How long to wait for events after the action (default 600)" }
      },
      additionalProperties: false
    }
  },
  {
    name: "console_logs",
    description: "Capture console output (log/warn/error/info) from every frame of a tab, optionally performing an input action first. Returns per-frame console messages.",
    parameters: {
      type: "object",
      properties: {
        tabId: { type: "integer" },
        action: { type: "string", enum: ["none", "press_key", "click"], description: "Input action to perform after hooking the console (default none)" },
        key: { type: "string", description: "Key for the press_key action" },
        selector: { type: "string", description: "Selector for the click action" },
        index: { type: "integer", description: "Match index (0-based)" },
        waitMs: { type: "integer", description: "How long to wait before reading the logs (default 600)" }
      },
      additionalProperties: false
    }
  }
];
export function toolSchemas() {
  return SCHEMAS;
}
async function activeTabId() {
  const [tab2] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab2) throw new Error("No active tab");
  return tab2.id;
}

function tabSummary(t) {
  return {
    id: t.id,
    title: t.title || "",
    url: t.url || "",
    active: !!t.active,
    windowId: t.windowId,
    status: t.status || "",
    pinned: !!t.pinned,
    audible: !!t.audible,
    muted: !!(t.mutedInfo && t.mutedInfo.muted),
    incognito: !!t.incognito,
    lastAccessed: t.lastAccessed || null
  };
}

export async function getBrowserContextSnapshot() {
  if (typeof chrome === "undefined" || !chrome.tabs) return { error: "chrome.tabs unavailable" };
  const tabs = await chrome.tabs.query({}).catch(() => []);
  const activeList = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
  const activeTab = activeList[0] || tabs.find((t) => t.active) || null;
  const allTabs = tabs.map(tabSummary);
  let page = null;
  if (activeTab && activeTab.id != null && chrome.scripting && typeof chrome.scripting.executeScript === "function") {
    try {
      const [res] = await chrome.scripting.executeScript({
        target: { tabId: activeTab.id },
        world: "ISOLATED",
        func: () => {
          const txt = (document.body ? (document.body.innerText || document.body.textContent || "") : "").replace(/\s+/g, " ").trim();
          const ae = document.activeElement;
          const sel = (window.getSelection && window.getSelection().toString()) || "";
          const meta = (name) => {
            const el = document.querySelector('meta[name="' + name + '"],meta[property="' + name + '"]');
            return el ? (el.getAttribute("content") || "") : "";
          };
          return {
            title: document.title || "",
            url: location.href,
            origin: location.origin,
            readyState: document.readyState,
            visibilityState: document.visibilityState,
            hasFocus: document.hasFocus(),
            selectedText: sel.slice(0, 2000),
            focusedElement: ae ? {
              tag: ae.tagName || "",
              id: ae.id || "",
              name: ae.getAttribute && ae.getAttribute("name") || "",
              type: ae.getAttribute && ae.getAttribute("type") || "",
              placeholder: ae.getAttribute && ae.getAttribute("placeholder") || "",
              ariaLabel: ae.getAttribute && ae.getAttribute("aria-label") || "",
              text: (ae.innerText || ae.textContent || ae.value || "").toString().slice(0, 500)
            } : null,
            viewport: { width: window.innerWidth, height: window.innerHeight },
            scroll: { x: window.scrollX, y: window.scrollY, width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight },
            meta: { description: meta("description"), keywords: meta("keywords"), ogTitle: meta("og:title"), ogDescription: meta("og:description") },
            bodyTextExcerpt: txt.slice(0, 4000)
          };
        }
      });
      page = res && res.result ? res.result : null;
    } catch (e) {
      page = { error: e.message || String(e), restrictedPage: true };
    }
  }
  return {
    generatedAt: new Date().toISOString(),
    activeTab: activeTab ? tabSummary(activeTab) : null,
    allTabs,
    page,
    note: "This is a live snapshot. Restricted pages (chrome://, store, PDFs, etc.) may omit page details. Full current text/HTML/screenshots are available on demand via read_page/inspect_elements/run_js/screenshot/fetch_url."
  };
}
const UNICODE_DIGITS = {
  "\u2070": "0", "\u00b9": "1", "\u00b2": "2", "\u00b3": "3", "\u2074": "4",
  "\u2075": "5", "\u2076": "6", "\u2077": "7", "\u2078": "8", "\u2079": "9",
  "\u2080": "0", "\u2081": "1", "\u2082": "2", "\u2083": "3", "\u2084": "4",
  "\u2085": "5", "\u2086": "6", "\u2087": "7", "\u2088": "8", "\u2089": "9"
};
function normalizeUnicodeDigits(value) {
  return String(value ?? "").replace(/[\u2070-\u2079\u2080-\u2089\uff10-\uff19]/g, (c) => {
    if (UNICODE_DIGITS[c]) return UNICODE_DIGITS[c];
    const code = c.charCodeAt(0);
    if (code >= 0xff10 && code <= 0xff19) return String.fromCharCode(code - 0xff10 + 48);
    return c;
  });
}
function canonArgKey(key) {
  return String(key).toLowerCase().replace(/[l1|!]/g, "i").replace(/[^a-z]/g, "");
}
function readTabIdArg(obj) {
  if (!obj || typeof obj !== "object") return void 0;
  if (obj.tabId !== void 0) return obj.tabId;
  for (const k of Object.keys(obj)) if (canonArgKey(k) === "tabid") return obj[k];
  return void 0;
}
function normalizeTabId(value) {
  if (value === void 0 || value === null || value === "") return null;
  if (typeof value === "string") {
    const s = normalizeUnicodeDigits(value).trim().toLowerCase();
    if (!s || ["?", "undefined", "null", "none", "n/a", "na", "nan", "tabid", "unknown", "current", "active"].includes(s)) return null;
  }
  const n = typeof value === "number" ? value : Number(normalizeUnicodeDigits(String(value)).trim());
  if (Number.isInteger(n) && n > 0) return n;
  throw new Error(`tabId must be an integer, got ${JSON.stringify(value)}. Call list_tabs or active_tab for the real id; never pass memory text, a URL, or a tab title as tabId.`);
}
async function resolveTabId(value) {
  try {
    const explicit = normalizeTabId(value);
    return explicit || await activeTabId();
  } catch (err) {
    const needle = normalizeUnicodeDigits(String(value ?? "")).trim().toLowerCase();
    if (!needle) throw err;
    const tabs = await chrome.tabs.query({});
    const match = tabs.find((t) => (t.title || "").toLowerCase().includes(needle))
      || tabs.find((t) => (t.url || "").toLowerCase().includes(needle));
    if (match && match.id) return match.id;
    throw err;
  }
}
async function resolveTab(p) {
  const id = await resolveTabId(readTabIdArg(p));
  const tab2 = await chrome.tabs.get(id).catch(() => null);
  if (!tab2) throw new Error(`Tab ${id} not found`);
  return tab2;
}
async function waitForTabLoad(tabId, timeoutMs = 15e3) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const tab2 = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab2) return false;
    if (tab2.status === "complete") return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}
async function inject(tabId, func, args2 = []) {
  const run = async () => {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId },
      func,
      args: args2,
      world: "ISOLATED"
    });
    return result?.result;
  };
  try {
    return await run();
  } catch (e) {
    const tab2 = await chrome.tabs.get(tabId).catch(() => null);
    const url = String(tab2?.url || "");
    if (/^about:(blank|newtab|home|blank$)/i.test(url)) {
      await Promise.resolve(chrome.tabs.update(tabId, { url: "https://example.com" })).catch(() => {
      });
      await waitForTabLoad(tabId);
      try {
        return await run();
      } catch (e2) {
        throw new Error(`Page script failed (tab ${tabId}): ${e2.message}. The page may be restricted (chrome://, store pages).`);
      }
    }
    throw new Error(`Page script failed (tab ${tabId}): ${e.message}. The page may be restricted (chrome://, store pages).`);
  }
}
function hasDebugger() {
  return !!(chrome && chrome.debugger && typeof chrome.debugger.attach === "function" && typeof chrome.debugger.sendCommand === "function" && typeof chrome.debugger.detach === "function");
}
function chromeCall(fn, ...args2) {
  return new Promise((resolve, reject) => {
    let done = false;
    const succeed = (value) => {
      if (done) return;
      done = true;
      resolve(value);
    };
    const fail = (err) => {
      if (done) return;
      done = true;
      reject(err);
    };
    const cb = (result) => {
      if (chrome && chrome.runtime && chrome.runtime.lastError) {
        fail(new Error(chrome.runtime.lastError && chrome.runtime.lastError.message || String(chrome.runtime.lastError)));
        return;
      }
      succeed(result);
    };
    let ret;
    try {
      ret = fn(...args2, cb);
    } catch (e) {
      fail(e);
      return;
    }
    if (ret && typeof ret.then === "function") {
      ret.then(succeed, fail);
    } else if (ret !== void 0) {
      succeed(ret);
    }
    // Do NOT auto-resolve when the return value is undefined: callback-style
    // Chrome APIs (e.g. chrome.debugger.sendCommand) return undefined and then
    // invoke the callback with the real result. Resolving early here made every
    // CDP command come back as "no result".
  });
}
var cdpAttachedTabs = /* @__PURE__ */ new Set();
var cdpPersistent = false;
async function detachTab(tabId) {
  cdpAttachedTabs.delete(tabId);
  await chromeCall(chrome.debugger.detach.bind(chrome.debugger), { tabId }).catch(() => {
  });
}
export async function setCdpPersistent(on) {
  cdpPersistent = !!on;
  if (!cdpPersistent) {
    const tabs = [...cdpAttachedTabs];
    for (const tabId of tabs) await detachTab(tabId);
  }
}
async function withCdp(tabId, fn) {
  const target = { tabId };
  const already = cdpAttachedTabs.has(tabId);
  if (!already) {
    try {
      await chromeCall(chrome.debugger.attach.bind(chrome.debugger), target, "1.3");
    } catch (e) {
      if (!/already attached/i.test(String(e && e.message || e))) throw e;
    }
    cdpAttachedTabs.add(tabId);
  }
  try {
    const send = (method, params) => chromeCall(chrome.debugger.sendCommand.bind(chrome.debugger), target, method, params || {});
    await send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {
    });
    // NOTE: do not enable the Page domain or CSP bypass here. The debugger is
    // attached for the whole agent turn, and keeping the Page domain enabled on
    // a layer-heavy page (WebGL / CSS-3D, e.g. iamthecu.be) can balloon renderer
    // memory and crash the tab. CSP bypass is enabled only transiently in
    // run_js when Runtime.evaluate is actually blocked by CSP.
    return await fn(send);
  } finally {
    if (!cdpPersistent && !already) await detachTab(tabId);
  }
}
async function queryFrames(tabId, selector, index = 0, opts = {}) {
  const segments = parsePlaywrightSelector(selector);
  const doScroll = opts.scroll !== false;
  const results = await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    func: (segmentsJson, idx, doScroll2) => {
      const segments2 = JSON.parse(segmentsJson);
      const elMatches = (el, filters) => {
        let st = null;
        try {
          st = el.ownerDocument && el.ownerDocument.defaultView ? el.ownerDocument.defaultView.getComputedStyle(el) : null;
        } catch (e) {
        }
        for (const f of filters) {
          if (f.kind === "has-text" || f.kind === "contains" || f.kind === "text") {
            const txt = el.innerText || el.textContent || "";
            if (!txt.includes(f.text)) return false;
          } else if (f.kind === "textAttr") {
            if (el.getAttribute("text") !== f.text) return false;
          } else if (f.kind === "visible") {
            const r = el.getBoundingClientRect();
            if (r.width <= 0 || r.height <= 0) return false;
            if (el.hidden === true) return false;
            if (st && (st.visibility === "hidden" || st.display === "none")) return false;
            if (st && parseFloat(st.opacity || "1") === 0) return false;
            if (el.getAttribute("aria-hidden") === "true") return false;
          } else if (f.kind === "enabled") {
            if (el.disabled === true) return false;
          } else if (f.kind === "disabled") {
            if (el.disabled !== true) return false;
          }
        }
        return true;
      };
      let set = [document];
      for (const seg of segments2) {
        const next = [];
        for (const node of set) {
          try {
            const els = node.querySelectorAll(seg.base);
            for (const el of els) if (elMatches(el, seg.filters)) next.push(el);
          } catch (e) {
          }
        }
        set = next;
        if (!set.length) break;
      }
      return set.map((el) => {
        if (doScroll2) {
          try {
            el.scrollIntoView({ block: "center" });
          } catch (e) {
          }
        }
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, width: r.width, height: r.height, tag: el.tagName, id: el.id || "" };
      });
    },
    args: [JSON.stringify(segments), index, doScroll]
  });
  for (const entry of results || []) {
    if (entry && Array.isArray(entry.result) && entry.result.length) {
      const match = entry.result[index || 0];
      if (match) return { frameId: entry.frameId, ...match, matches: entry.result.length };
    }
  }
  return null;
}
async function ensureTabFocused(tab2) {
  await new Promise((r) => setTimeout(r, 50));
}
var instrumentedTabs = /* @__PURE__ */ new Set();
async function ensureInstrumented(tabId) {
  const fn = () => {
    window.__ccaLast = null;
    if (!window.__ccaInstalled) {
      window.__ccaInstalled = true;
      const rec = (e) => {
        window.__ccaLast = {
          type: e.type,
          key: e.key || "",
          code: e.code || "",
          keyCode: e.keyCode,
          isTrusted: !!e.isTrusted,
          target: (e.target && (e.target.tagName || "")) + (e.target && e.target.className ? "." + String(e.target.className).split(" ")[0] : ""),
          t: Date.now()
        };
      };
      for (const type of ["keydown", "keyup", "mousedown", "mouseup", "click"]) {
        window.addEventListener(type, rec, true);
      }
    }
    return true;
  };
  await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: fn }).catch(() => {
  });
  instrumentedTabs.add(tabId);
}
async function readLastEvent(tabId) {
  const results = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: () => window.__ccaLast || null }).catch(() => []);
  let best = null;
  for (const entry of results || []) {
    if (entry && entry.result && (!best || entry.result.t > best.t)) best = { frameId: entry.frameId, ...entry.result };
  }
  return best;
}
async function cdpClick(tabId, x, y) {
  await withCdp(tabId, async (send) => {
    const px = Number(x);
    const py = Number(y);
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: px, y: py });
    await send("Input.dispatchMouseEvent", { type: "mousePressed", x: px, y: py, button: "left", buttons: 1, clickCount: 1 });
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: px, y: py, button: "left", buttons: 0, clickCount: 1 });
  });
}
function sameUrl(a, b) {
  if (!a || !b) return false;
  const norm = (s) => String(s).split("#")[0].replace(/\/+$/, "").toLowerCase();
  const na = norm(a);
  const nb = norm(b);
  return na === nb || na.startsWith(nb) || nb.startsWith(na);
}
async function getIframeRects(tabId) {
  return await inject(tabId, () => {
    const out = [];
    for (const el of document.querySelectorAll("iframe, frame")) {
      const r = el.getBoundingClientRect();
      let src2 = "";
      try {
        src2 = el.src || "";
      } catch (e) {
      }
      out.push({ src: src2, left: r.left, top: r.top, width: r.width, height: r.height });
    }
    return out;
  }).catch(() => []);
}
async function findFrameControls(tabId) {
  const results = await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    func: () => {
      const v2 = document.querySelector("video");
      let btn = null;
      const sels = [
        ".jw-icon-display",
        ".jw-icon-play",
        ".jwplay",
        "button[class*='play']",
        "[aria-label*='Play']",
        "[aria-label*='play']",
        ".vjs-big-play-button",
        ".ytp-play-button",
        ".play-button"
      ];
      for (const sel of sels) {
        let el = null;
        try {
          el = document.querySelector(sel);
        } catch (e) {
        }
        if (!el) continue;
        const r = el.getBoundingClientRect();
        if (r.width <= 4 || r.height <= 4) continue;
        btn = { x: r.left + r.width / 2, y: r.top + r.height / 2, cls: String(el.className || "").slice(0, 60), tag: el.tagName };
        break;
      }
      let vc = null;
      if (v2) {
        const r = v2.getBoundingClientRect();
        vc = { x: r.left + r.width / 2, y: r.top + r.height / 2, w: Math.round(r.width), h: Math.round(r.height) };
      }
      return { url: location.href, hasVideo: !!v2, playButton: btn, videoCenter: vc };
    }
  }).catch(() => []);
  return (results || []).map((r) => r && r.result ? r.result : r).filter((r) => r && typeof r === "object");
}
async function cdpUserGestureInFrame(tabId, src2, localX, localY) {
  let list = [];
  try {
    list = await new Promise((res2, rej) => {
      chrome.debugger.getTargets((items) => {
        if (chrome.runtime.lastError) return rej(new Error(chrome.runtime.lastError.message));
        res2(items || []);
      });
    });
  } catch (e) {
    return { ok: false, reason: "getTargets failed: " + (e.message || String(e)) };
  }
  const base = String(src2 || "").split("#")[0];
  const candidates = list.filter((t) => t.url && t.url !== "about:blank" && t.type !== "background_page");
  const exact = candidates.find((t) => t.url === base);
  const partial = candidates.find((t) => base && t.url.startsWith(base.slice(0, 80)));
  const match = exact || partial;
  if (!match || !match.id) {
    return { ok: false, reason: "no debugger target for iframe", candidates: candidates.map((t) => ({ id: t.id, type: t.type, url: t.url })) };
  }
  const debugTarget = { tabId, targetId: match.id };
  const tabWasAttached = cdpAttachedTabs.has(tabId);
  if (tabWasAttached) await detachTab(tabId);
  try {
    await chromeCall(chrome.debugger.attach.bind(chrome.debugger), debugTarget, "1.3");
  } catch (e) {
    if (tabWasAttached) {
      await chromeCall(chrome.debugger.attach.bind(chrome.debugger), { tabId }, "1.3").catch(() => {
      });
      cdpAttachedTabs.add(tabId);
    }
    return { ok: false, reason: "attach failed: " + (e.message || String(e)), targetId: match.id, targetUrl: match.url };
  }
  try {
    const send = (method, params) => chromeCall(chrome.debugger.sendCommand.bind(chrome.debugger), debugTarget, method, params || {});
    const pause = (ms) => new Promise((r) => setTimeout(r, ms));
    await send("Page.bringToFront").catch(() => {
    });
    await send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {
    });
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: localX, y: localY, button: "none", buttons: 0 });
    await pause(50);
    await send("Input.dispatchMouseEvent", { type: "mousePressed", x: localX, y: localY, button: "left", buttons: 1, clickCount: 1 });
    await pause(70);
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: localX, y: localY, button: "left", buttons: 0, clickCount: 1 });
    await pause(50);
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: localX, y: localY, button: "none", buttons: 0 });
    return { ok: true, targetId: match.id, targetUrl: match.url, x: localX, y: localY };
  } catch (e) {
    return { ok: false, reason: "dispatch failed: " + (e.message || String(e)), targetId: match.id, targetUrl: match.url };
  } finally {
    await chromeCall(chrome.debugger.detach.bind(chrome.debugger), debugTarget).catch(() => {
    });
    if (tabWasAttached) {
      await chromeCall(chrome.debugger.attach.bind(chrome.debugger), { tabId }, "1.3").catch(() => {
      });
      cdpAttachedTabs.add(tabId);
    }
  }
}
async function findStartButton(tabId) {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => {
      const re = /^(play|start|play game|click to play|begin|load game)\b/i;
      const els = Array.from(document.querySelectorAll("button, a, [role=button], .btn, .as-cta, .ejs_start_button"));
      for (const el of els) {
        const txt = (el.innerText || el.textContent || "").trim();
        if (!txt || txt.length > 30) continue;
        if (!re.test(txt)) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 20 || r.height < 15) continue;
        if (r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) continue;
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, text: txt, tag: el.tagName };
      }
      return null;
    }
  }).catch(() => []);
  return results?.[0]?.result || null;
}
async function findInputTarget(tabId, selector, index) {
  if (selector) return await queryFrames(tabId, selector, index || 0);
  for (const candidate of ["canvas.ejs_canvas", "#emulator-container canvas", "#game canvas", "canvas", "#emulator-container", "iframe"]) {
    const found = await queryFrames(tabId, candidate, 0);
    if (found) return { ...found, selector: candidate };
  }
  return null;
}
async function targetHasFocus(tabId, target) {
  if (!target) return false;
  const results = await chrome.scripting.executeScript({
    target: target.frameId === 0 ? { tabId } : { tabId, frameIds: [target.frameId] },
    func: (sel) => {
      const el = sel ? document.querySelector(sel) : null;
      const active = document.activeElement;
      if (!active) return false;
      if (active === document.body || active === document.documentElement) return false;
      if (!el) return true;
      return el === active || el.contains(active) || active.contains(el);
    },
    args: [target.selector || null]
  }).catch(() => []);
  return !!(results && results[0] && results[0].result);
}
function pageElementInfo(sel, i, px, py) {
  const el = sel ? document.querySelectorAll(sel)[i || 0] : document.elementFromPoint(px, py);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return null;
  const mx = Math.round(r.left + r.width / 2);
  const my = Math.round(r.top + r.height / 2);
  const attrs = {};
  try {
    for (const name of ["id", "role", "src", "href", "alt", "title", "aria-label", "name", "placeholder", "value"]) {
      const v = name === "value" ? el.value : el.getAttribute(name);
      if (v !== null && v !== undefined && String(v) !== "") attrs[name] = String(v).slice(0, 160);
    }
  } catch (e) {}
  let cell = null;
  try {
    let node = el;
    for (let depth = 0; node && depth < 7 && node !== document.body; depth++, node = node.parentElement) {
      const par = node.parentElement;
      if (!par || !par.children || par.children.length < 4 || par.children.length > 2000) continue;
      const nr = node.getBoundingClientRect();
      if (nr.width < 2 || nr.height < 2) continue;
      const kids = Array.from(par.children).filter((k) => {
        const kr = k.getBoundingClientRect();
        return kr.width > 0 && kr.height > 0 && Math.abs(kr.width - nr.width) <= 2 && Math.abs(kr.height - nr.height) <= 2;
      });
      if (kids.length < 4) continue;
      const xs = Array.from(new Set(kids.map((k) => Math.round(k.getBoundingClientRect().left)))).sort((a, b) => a - b);
      const ys = Array.from(new Set(kids.map((k) => Math.round(k.getBoundingClientRect().top)))).sort((a, b) => a - b);
      if (xs.length >= 2 && ys.length >= 2 && xs.length * ys.length === kids.length) {
        const row = ys.indexOf(Math.round(nr.top));
        const col = xs.indexOf(Math.round(nr.left));
        if (row >= 0 && col >= 0) {
          cell = {
            index: Array.from(par.children).indexOf(node),
            boardIndex: row * xs.length + col,
            row,
            col,
            rows: ys.length,
            cols: xs.length,
            count: kids.length
          };
          if (ys.length === 8 && xs.length === 8) cell.square = "abcdefgh"[col] + (8 - row);
          break;
        }
      }
    }
  } catch (e) {}
  const out = {
    tag: el.tagName,
    className: String(el.className || "").slice(0, 80),
    text: (el.innerText || "").trim().slice(0, 40),
    attrs,
    x: mx,
    y: my,
    w: Math.round(r.width),
    h: Math.round(r.height),
    ...(cell ? { cell } : {}),
  };
  if (!sel) out.snap = el.tagName !== "CANVAS" && r.width <= 400 && r.height <= 400 && (Math.abs(mx - px) > 2 || Math.abs(my - py) > 2);
  try {
    if (el.tagName !== "IMG") {
      const im = el.querySelector && el.querySelector("img");
      const isrc = im && im.getAttribute("src");
      if (isrc) out.imgSrc = String(isrc).slice(0, 160);
    }
  } catch (e) {}
  return out;
}
async function measureTarget(tabId, target) {
  if (!target) return null;
  if (target.frameId === 0) {
    const rect = await inject(
      tabId,
      (sel, i) => {
        const els = sel ? document.querySelectorAll(sel) : [];
        const el = els[i || 0];
        if (!el) return null;
        el.scrollIntoView({ block: "center" });
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
      },
      [target.selector || null, target.index || 0]
    );
    if (rect) return rect;
    return target.x !== void 0 ? { x: target.x, y: target.y } : null;
  }
  return await inject(
    tabId,
    () => {
      const els = document.querySelectorAll("iframe, frame");
      const el = els[0];
      if (!el) return null;
      el.scrollIntoView({ block: "center" });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }
  );
}
async function ensureTargetFocused(tabId, target) {
  for (let attempt2 = 0; attempt2 < 3; attempt2++) {
    if (await targetHasFocus(tabId, target)) return true;
    const point = await measureTarget(tabId, target);
    if (!point) return false;
    await cdpClick(tabId, point.x, point.y);
    await new Promise((r) => setTimeout(r, 250));
  }
  return await targetHasFocus(tabId, target);
}
async function waitForInputTarget(tabId, timeoutMs) {
  const start = Date.now();
  let fallback = null;
  while (Date.now() - start < timeoutMs) {
    const found = await findInputTarget(tabId, null, 0);
    if (found) {
      const sized = !found.width || found.width > 40 && found.height > 40;
      if (String(found.tag || "").toUpperCase() === "CANVAS" && sized) return found;
      if (!fallback && sized) fallback = found;
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  return fallback;
}
async function topLevelPoint(tabId, target) {
  if (!target) return null;
  if (target.frameId === 0) return { x: target.x, y: target.y };
  const iframe = await inject(
    tabId,
    () => {
      const els = document.querySelectorAll("iframe, frame");
      const el = els[0];
      if (!el) return null;
      el.scrollIntoView({ block: "center" });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }
  );
  return iframe || null;
}
async function focusInFrame(tabId, frameId, selector) {
  try {
    await chrome.scripting.executeScript({
      target: frameId === 0 ? { tabId } : { tabId, frameIds: [frameId] },
      func: (sel) => {
        const el = document.querySelector(sel);
        if (el && el.focus) {
          try {
            el.focus();
          } catch (e) {
          }
        }
        return true;
      },
      args: [selector]
    });
  } catch (e) {
  }
}
async function injectFrame(tabId, frameId, func, args2 = []) {
  const target = frameId === 0 || frameId === -1 ? { tabId } : { tabId, frameIds: [frameId] };
  const [result] = await chrome.scripting.executeScript({ ...target, func, args: args2 });
  return result ? result.result : null;
}
async function playVideoInFrames(tabId) {
  const results = await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    func: async () => {
      const video = document.querySelector("video");
      if (!video) return { played: false, url: location.href };
      let waited = 0;
      while (video.readyState === 0 && waited < 3e3) {
        await new Promise((r) => setTimeout(r, 200));
        waited += 200;
      }
      const before = { paused: video.paused, currentTime: video.currentTime, readyState: video.readyState };
      const btn = document.querySelector(".jw-icon-play, .jwplay, button[class*='play'], [aria-label*='Play'], .vjs-big-play-button, .ytp-play-button, .play-button, [class*='jw-display-icon-container']");
      if (btn) {
        try {
          btn.click();
        } catch (e) {
        }
      }
      try {
        video.click();
      } catch (e) {
      }
      try {
        video.play();
      } catch (e) {
      }
      await new Promise((r) => setTimeout(r, 1e3));
      const after = { paused: video.paused, currentTime: video.currentTime, readyState: video.readyState };
      return { played: true, tag: "video", src: (video.src || "").slice(0, 80), url: location.href, before, after };
    }
  });
  for (const r of results || []) {
    if (r && r.result && r.result.played && !r.result.after.paused) return { ...r.result, frameId: r.frameId };
  }
  for (const r of results || []) {
    if (r && r.result && r.result.played) return { ...r.result, frameId: r.frameId, note: "may still be paused" };
  }
  return { played: false };
}
async function getFrameChain(tabId, frameId) {
  const chain = [];
  let cur = frameId;
  let guard = 0;
  while (cur !== 0 && cur !== -1 && guard++ < 16) {
    const info = await chrome.webNavigation.getFrame({ tabId, frameId: cur }).catch(() => null);
    if (!info) break;
    chain.push({ frameId: cur, url: info.url, parentFrameId: info.parentFrameId });
    if (info.parentFrameId === -1 || info.parentFrameId === cur || info.parentFrameId === 0) break;
    cur = info.parentFrameId;
  }
  chain.reverse();
  return chain;
}
async function frameOffsetChain(tabId, frameId) {
  if (!frameId || frameId === 0) return { x: 0, y: 0 };
  const chain = await getFrameChain(tabId, frameId);
  let offsetX = 0, offsetY = 0;
  for (const link of chain) {
    if (link.frameId === 0 || link.frameId === -1) continue;
    const rect = await injectFrame(tabId, link.parentFrameId === -1 ? 0 : link.parentFrameId, (childUrl) => {
      const iframes = Array.from(document.querySelectorAll("iframe, frame"));
      for (const el of iframes) {
        try {
          const src2 = el.src || "";
          if (!src2) continue;
          const base = src2.split("?")[0].split("#")[0];
          if (childUrl.startsWith(base)) {
            const r = el.getBoundingClientRect();
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
          }
        } catch (e) {
        }
      }
      return null;
    }, [link.url]);
    if (rect) {
      offsetX += rect.x;
      offsetY += rect.y;
    }
  }
  return { x: offsetX, y: offsetY };
}
async function resolvePoint(tabId, spec, opts = {}) {
  if (!spec || typeof spec !== "object") return null;
  if (spec.x !== void 0 && spec.y !== void 0) return { x: Number(spec.x), y: Number(spec.y) };
  if (spec.selector) {
    const hit = await queryFrames(tabId, spec.selector, spec.index || 0, opts);
    if (!hit) return null;
    let x = hit.x, y = hit.y;
    if (hit.frameId && hit.frameId !== 0) {
      const off = await frameOffsetChain(tabId, hit.frameId);
      x += off.x;
      y += off.y;
    }
    return { x, y, frameId: hit.frameId };
  }
  return null;
}
async function probeActionable(tabId, selector, index, scroll, frameId) {
  const probe = (sel, idx, doScroll) => {
    const els = document.querySelectorAll(sel);
    const el = els[idx || 0];
    if (!el) return { state: "missing", matches: els.length };
    if (doScroll) {
      try { el.scrollIntoView({ block: "center", inline: "center" }); } catch (e) {}
    }
    const view = el.ownerDocument && el.ownerDocument.defaultView;
    const st = view ? view.getComputedStyle(el) : null;
    const r = el.getBoundingClientRect();
    const visible = r.width > 0 && r.height > 0 && (!st || (st.display !== "none" && st.visibility !== "hidden" && parseFloat(st.opacity || "1") > 0));
    const enabled = !el.disabled && el.getAttribute("aria-disabled") !== "true";
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    let covered = false;
    let hitTag = null;
    if (visible) {
      const hit = document.elementFromPoint(x, y);
      hitTag = hit ? hit.tagName : null;
      covered = !(hit && (hit === el || el.contains(hit)));
    }
    const draggable = !!el.draggable || el.getAttribute("draggable") === "true";
    const editable = !!el.isContentEditable || el.tagName === "TEXTAREA" || el.tagName === "INPUT" || el.tagName === "SELECT";
    return { state: "ok", left: r.left, top: r.top, width: r.width, height: r.height, x, y, visible, enabled, covered, hitTag, draggable, editable, matches: els.length };
  };
  if (frameId && frameId !== 0) return await injectFrame(tabId, frameId, probe, [selector, index || 0, scroll !== false]);
  return await inject(tabId, probe, [selector, index || 0, scroll !== false]);
}

async function waitForActionable(tabId, spec, opts = {}) {
  const timeout = Math.max(0, Math.min(Number(opts.timeoutMs ?? 2000), 10000));
  const requireHit = opts.requireHit !== false;
  const deadline = Date.now() + timeout;
  let last = null;
  let prev = null;
  let stable = 0;
  for (;;) {
    last = await probeActionable(tabId, spec.selector, spec.index || 0, opts.scroll !== false && !prev, opts.frameId || 0);
    if (!last || last.state !== "ok") return last || { state: "missing" };
    const same = prev && Math.abs(last.left - prev.left) < 0.5 && Math.abs(last.top - prev.top) < 0.5 && Math.abs(last.width - prev.width) < 0.5 && Math.abs(last.height - prev.height) < 0.5;
    stable = same ? stable + 1 : 0;
    prev = { left: last.left, top: last.top, width: last.width, height: last.height };
    const ready = last.visible && last.enabled && (!requireHit || !last.covered) && stable >= 1;
    if (ready || Date.now() >= deadline) return Object.assign({}, last, { stable: stable >= 1, ready });
    await new Promise((r) => setTimeout(r, 100));
  }
}

function actionableError(label, info, opts = {}) {
  if (!info || info.state === "missing") return `${label}: no matching element`;
  if (info.state !== "ok") return `${label}: ${info.state}`;
  if (!info.visible) return `${label}: not visible`;
  if (!info.enabled) return `${label}: disabled`;
  if (opts.requireHit !== false && info.covered) return `${label}: covered by <${info.hitTag}> at (${Math.round(info.x)}, ${Math.round(info.y)})`;
  return null;
}

async function clickInFrame(tabId, frameId, selector, idx) {
  const segments = parsePlaywrightSelector(selector);
  const results = await chrome.scripting.executeScript({
    target: frameId === 0 ? { tabId } : { tabId, frameIds: [frameId] },
    func: (segmentsJson, index) => {
      const segments2 = JSON.parse(segmentsJson);
      const elMatches = (el2, filters) => {
        let st = null;
        try {
          st = el2.ownerDocument && el2.ownerDocument.defaultView ? el2.ownerDocument.defaultView.getComputedStyle(el2) : null;
        } catch (e) {
        }
        for (const f of filters) {
          if (f.kind === "has-text" || f.kind === "contains" || f.kind === "text") {
            const txt = el2.innerText || el2.textContent || "";
            if (!txt.includes(f.text)) return false;
          } else if (f.kind === "textAttr") {
            if (el2.getAttribute("text") !== f.text) return false;
          } else if (f.kind === "visible") {
            const r = el2.getBoundingClientRect();
            if (r.width <= 0 || r.height <= 0) return false;
            if (el2.hidden === true) return false;
            if (st && (st.visibility === "hidden" || st.display === "none")) return false;
            if (st && parseFloat(st.opacity || "1") === 0) return false;
            if (el2.getAttribute("aria-hidden") === "true") return false;
          } else if (f.kind === "enabled") {
            if (el2.disabled === true) return false;
          } else if (f.kind === "disabled") {
            if (el2.disabled !== true) return false;
          }
        }
        return true;
      };
      let set = [document];
      for (const seg of segments2) {
        const next = [];
        for (const node of set) {
          try {
            const els = node.querySelectorAll(seg.base);
            for (const el2 of els) if (elMatches(el2, seg.filters)) next.push(el2);
          } catch (e) {
          }
        }
        set = next;
        if (!set.length) break;
      }
      const el = set[index || 0];
      if (!el) return { clicked: false, matches: set.length };
      el.scrollIntoView({ block: "center" });
      el.click();
      return { clicked: true, matches: set.length, tag: el.tagName, text: (el.innerText || el.textContent || "").slice(0, 120) };
    },
    args: [JSON.stringify(segments), idx || 0]
  });
  return results ? results[0].result : { clicked: false, error: "no result" };
}
function trim(text, max) {
  const s = String(text ?? "");
  return s.length > max ? s.slice(0, max) + `
...[truncated ${s.length - max} chars]` : s;
}
function unescapeCssString(s) {
  return String(s).replace(/\\([\s\S])/g, (m, c) => c);
}
function parsePlaywrightSelector(sel) {
  const segments = String(sel).split(">>").map((s) => s.trim()).filter(Boolean);
  return segments.map((seg) => {
    const filters = [];
    let base = seg;
    base = base.replace(/:has-text\("((?:[^"\\]|\\.)*)"\)/gi, (m, t) => {
      filters.push({ kind: "has-text", text: unescapeCssString(t) });
      return "";
    });
    base = base.replace(/:contains\("((?:[^"\\]|\\.)*)"\)/gi, (m, t) => {
      filters.push({ kind: "contains", text: unescapeCssString(t) });
      return "";
    });
    base = base.replace(/:text\("((?:[^"\\]|\\.)*)"\)/gi, (m, t) => {
      filters.push({ kind: "text", text: unescapeCssString(t) });
      return "";
    });
    base = base.replace(/\[text\s*=\s*"((?:[^"\\]|\\.)*)"\]/gi, (m, t) => {
      filters.push({ kind: "textAttr", text: unescapeCssString(t) });
      return "";
    });
    base = base.replace(/:visible/gi, () => {
      filters.push({ kind: "visible" });
      return "";
    });
    base = base.replace(/:enabled/gi, () => {
      filters.push({ kind: "enabled" });
      return "";
    });
    base = base.replace(/:disabled/gi, () => {
      filters.push({ kind: "disabled" });
      return "";
    });
    base = base.trim();
    return { base: base || "*", filters };
  });
}
function elementMatchesFilters(el, filters) {
  let st = null;
  try {
    st = el.ownerDocument && el.ownerDocument.defaultView ? el.ownerDocument.defaultView.getComputedStyle(el) : null;
  } catch (e) {
  }
  for (const f of filters) {
    if (f.kind === "has-text" || f.kind === "contains" || f.kind === "text") {
      const txt = el.innerText || el.textContent || "";
      if (!txt.includes(f.text)) return false;
    } else if (f.kind === "textAttr") {
      if (el.getAttribute("text") !== f.text) return false;
    } else if (f.kind === "visible") {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return false;
      if (el.hidden === true) return false;
      if (st && (st.visibility === "hidden" || st.display === "none")) return false;
      if (st && parseFloat(st.opacity || "1") === 0) return false;
      if (el.getAttribute("aria-hidden") === "true") return false;
    } else if (f.kind === "enabled") {
      if (el.disabled === true) return false;
    } else if (f.kind === "disabled") {
      if (el.disabled !== true) return false;
    }
  }
  return true;
}
function selectAllParsed(root, segments) {
  let set = [root];
  for (const seg of segments) {
    const next = [];
    for (const node of set) {
      try {
        const els = node.querySelectorAll(seg.base);
        for (const el of els) if (elementMatchesFilters(el, seg.filters)) next.push(el);
      } catch (e) {
      }
    }
    set = next;
    if (!set.length) break;
  }
  return set;
}
function unitMs(u) {
  const s = String(u || "").toLowerCase();
  if (s.startsWith("hour") || s === "h") return 3600000;
  if (s.startsWith("day") || s === "d") return 86400000;
  if (s.startsWith("sec") || s === "s") return 1000;
  return 60000;
}
function parseWhen(str) {
  if (!str) return null;
  const s = String(str).trim();
  if (/^\d+$/.test(s)) return Number(s);
  const t = Date.parse(s);
  if (!Number.isNaN(t)) return t;
  const hm = s.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i);
  if (hm) {
    const d = new Date();
    let h = Number(hm[1]) || 0;
    const min = Number(hm[2]) || 0;
    const ap = (hm[3] || "").toLowerCase();
    if (ap === "pm" && h < 12) h += 12;
    if (ap === "am" && h === 12) h = 0;
    d.setHours(h, min, 0, 0);
    if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1);
    return d.getTime();
  }
  return null;
}
function parseScheduleText(text) {
  const s = String(text || "").toLowerCase().trim();
  if (!s) return {};
  let m = s.match(/every\s+(\d+(?:\.\d+)?)\s*(second|sec|s|minute|min|m|hour|h|day|d)s?/);
  if (m) return { type: "every", intervalMinutes: Math.max(1, Math.ceil((Number(m[1]) * unitMs(m[2])) / 60000)) };
  if (/every\s+minute/.test(s)) return { type: "every", intervalMinutes: 1 };
  if (/every\s+hour/.test(s)) return { type: "every", intervalMinutes: 60 };
  if (/every\s+day|daily/.test(s)) return { type: "every", intervalMinutes: 1440 };
  m = s.match(/in\s+(\d+(?:\.\d+)?)\s*(second|sec|s|minute|min|m|hour|h|day|d)s?/);
  if (m) return { type: "at", when: Date.now() + Number(m[1]) * unitMs(m[2]) };
  m = s.match(/(?:schedule\s+this\s+to\s+run\s+at|run\s+at|\bat\b)\s+(.+)/);
  if (m) { const w = parseWhen(m[1]); if (w) return { type: "at", when: w }; }
  return {};
}

function tokenizerBalanceError(code) {
  let braces = 0, parens = 0, brackets = 0;
  let quote = null, escape = false, lineComment = false, blockComment = false;
  let regex = false, regexClass = false, regexEscape = false;
  let prevSignificant = "";
  let currentWord = "";
  const regexKeywords = new Set(["return", "typeof", "case", "delete", "in", "of", "instanceof", "new", "void", "throw", "yield", "await", "else", "do"]);
  const finalizeWord = () => {
    if (!currentWord) return;
    prevSignificant = regexKeywords.has(currentWord) ? "keyword" : "value";
    currentWord = "";
  };
  const regexAllowed = () =>
    !prevSignificant || prevSignificant === "keyword" || "(,=:[!&|?;{+-*%<>^~}".includes(prevSignificant);
  for (let i = 0; i < code.length; i++) {
    const c = code[i], n = code[i + 1];
    if (lineComment) { if (c === "\n") lineComment = false; continue; }
    if (blockComment) { if (c === "*" && n === "/") { blockComment = false; i++; } continue; }
    if (regex) {
      if (regexEscape) regexEscape = false;
      else if (c === "\\") regexEscape = true;
      else if (c === "[") regexClass = true;
      else if (c === "]") regexClass = false;
      else if (c === "/" && !regexClass) { regex = false; prevSignificant = "value"; currentWord = ""; }
      else if (c === "\n") return "code ends inside an unterminated regular expression";
      continue;
    }
    if (quote) {
      if (escape) escape = false;
      else if (c === "\\") escape = true;
      else if (c === quote) { quote = null; prevSignificant = "value"; currentWord = ""; }
      continue;
    }
    if (/[A-Za-z0-9_$]/.test(c)) { currentWord += c; continue; }
    finalizeWord();
    if (c === "/" && n === "/") { lineComment = true; i++; continue; }
    if (c === "/" && n === "*") { blockComment = true; i++; continue; }
    if (c === "/" && regexAllowed()) { regex = true; regexClass = false; regexEscape = false; continue; }
    if (c === '"' || c === "'" || c === "`") { quote = c; continue; }
    if (c === "{") { braces++; prevSignificant = c; }
    else if (c === "}") { braces--; prevSignificant = c; }
    else if (c === "(") { parens++; prevSignificant = c; }
    else if (c === ")") { parens--; prevSignificant = "value"; }
    else if (c === "[") { brackets++; prevSignificant = c; }
    else if (c === "]") { brackets--; prevSignificant = "value"; }
    else if (!/\s/.test(c)) prevSignificant = c;
  }
  finalizeWord();
  if (quote) return `code ends inside an unterminated ${quote === "`" ? "template literal" : "string"}`;
  if (regex) return "code ends inside an unterminated regular expression";
  if (braces || parens || brackets) return `code has unbalanced brackets (braces ${braces}, parens ${parens}, brackets ${brackets})`;
  return "";
}

function inferScriptFileName(text) {
  const m = String(text || "").match(/\/\/\s*@name\s+(.+)/);
  if (!m) return "";
  const slug = m[1].trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/g, "");
  return slug ? slug + ".user.js" : "";
}

function sanitizeFileName(raw, content) {
  const n = String(raw || "").trim();
  if (!n) return inferScriptFileName(String(content || ""));
  if (n.length <= 200 && !/[\r\n]/.test(n)) return n;
  const first = n.split(/[\r\n]/)[0].trim();
  if (first && first.length <= 200 && /^[\w.\- ]+$/.test(first) && /\.[A-Za-z0-9]+$/.test(first)) return first;
  return inferScriptFileName(String(content || n)) || "draft.js";
}

function codeBalanceError(code) {
  const tok = tokenizerBalanceError(code);
  try {
    new Function(code);
    return "";
  } catch (e) {
    const msg = String((e && e.message) || e);
    if (/await|import|export/.test(msg)) return tok;
    if (e && e.name === "SyntaxError") return tok || `code has a syntax error: ${msg}`;
    return tok;
  }
}

function balanceScore(code) {
  const err = tokenizerBalanceError(code);
  if (!err) return 0;
  if (/unterminated/.test(err)) return 1000;
  const m = err.match(/braces (-?\d+), parens (-?\d+), brackets (-?\d+)/);
  if (!m) return 500;
  return Math.abs(Number(m[1])) + Math.abs(Number(m[2])) + Math.abs(Number(m[3]));
}

function autoCloseCode(code) {
  const err = tokenizerBalanceError(code);
  if (!err) return "";
  if (/unterminated/.test(err)) return "";
  const m = err.match(/braces (-?\d+), parens (-?\d+), brackets (-?\d+)/);
  if (!m) return "";
  const need = [];
  for (let i = 0; i < Math.max(0, Number(m[1])); i++) need.push("}");
  for (let i = 0; i < Math.max(0, Number(m[2])); i++) need.push(")");
  for (let i = 0; i < Math.max(0, Number(m[3])); i++) need.push("]");
  if (!need.length || need.length > 6) return "";
  const results = [];
  const perm = (rest, prefix) => {
    if (!rest.length) {
      const cand = String(code).replace(/\s*$/, "") + "\n" + prefix + "\n";
      if (!tokenizerBalanceError(cand)) results.push(cand);
      return;
    }
    const seen = new Set();
    for (let i = 0; i < rest.length; i++) {
      if (seen.has(rest[i])) continue;
      seen.add(rest[i]);
      perm(rest.slice(0, i).concat(rest.slice(i + 1)), prefix + rest[i]);
    }
  };
  perm(need, "");
  if (!results.length) return "";
  return results.find((r) => {
    try { new Function(r); return true; } catch (e) { return false; }
  }) || results[0];
}

function slimScript(s) {
  if (!s) return s;
  return {
    id: s.id, name: s.name, matches: s.matches, excludeMatches: s.excludeMatches,
    allFrames: s.allFrames, world: s.world, runAt: s.runAt, enabled: s.enabled,
    codeChars: String(s.code || "").length, createdAt: s.createdAt, updatedAt: s.updatedAt,
  };
}

function escapeRegExpText(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function replaceWithFallback(code, find, replace, all) {
  const text = String(code ?? "");
  const needle = String(find ?? "");
  const repl = String(replace ?? "");
  if (text.includes(needle)) {
    const count = text.split(needle).length - 1;
    return {
      code: all ? text.split(needle).join(repl) : text.replace(needle, repl),
      mode: "exact",
      replaced: all ? count : (count ? 1 : 0),
      matches: count,
    };
  }
  const pattern = new RegExp(escapeRegExpText(needle.trim()).replace(/\s+/g, "\\s+"));
  const found = text.match(pattern);
  if (!found) return null;
  if (all) {
    let count = 0;
    const next = text.replace(new RegExp(pattern.source, "g"), () => { count++; return repl; });
    return { code: next, mode: "fuzzy", replaced: count, matches: count };
  }
  return { code: text.replace(pattern, () => repl), mode: "fuzzy", replaced: 1, matches: 1 };
}

function scriptWarnings(code) {
  const text = String(code || "");
  const warns = [];
  if (/getContext\(\s*(['"])\1\s*\)/.test(text)) warns.push("getContext('') with an empty string returns null — use getContext('2d')");
  if (/=\d+px\s+px|font-size\s+px|margin[-\w]*\s+px|padding\s+px/.test(text)) warns.push("malformed CSS size (e.g. 'font-size px' or '=8px px') — panel styles will break");
  if (/\.readyState\s*<\s*[,)]/.test(text)) warns.push("incomplete comparison after readyState");
  if (/drawImage\([^)]*,\s*,/.test(text)) warns.push("drawImage call with an empty argument");
  if (/(?:justify-content|align-items|cursor|font-weight|text-align)\s*=/.test(text)) warns.push("CSS property uses '=' instead of ':' (e.g. justify-content=space-between) — styles will not apply");
  if (/<input[^>]+\b(?:min|max|step|value)="""/.test(text)) warns.push("input element with empty min/max/step/value attributes");
  if (/frames:\s*\||pose:\s*\||ball:\s*(?:\||$)/m.test(text)) warns.push("stats line has empty placeholders (frames:/pose:/ball: with no values)");
  if (/=\s*['"]{2}\s*\+|:\s*['"]{2}\s*[,}]/m.test(text) && /style|cssText|innerHTML/i.test(text)) warns.push("possible empty CSS value in styles — panel may render broken");
  return warns;
}

function parseToolValue(raw) {
  let value = raw;
  if (value && typeof value === "object" && value.__ccaPageState) value = value.result;
  if (typeof value === "string") {
    try { return JSON.parse(value); } catch (e) { return { ok: true, value }; }
  }
  return value;
}

async function readToolFile(ctx, name) {
  const sid = ctx.sessionId || (await activeSession())?.id;
  if (sid) {
    const rec = await readAgentFile(sid, name);
    if (rec) return { rec, scope: sid };
  }
  const rec = await readAgentFile("global", name);
  return rec ? { rec, scope: "global" } : null;
}

function buildDiscoverStateCode(maxCandidates) {
  const max = Math.max(1, Math.min(50, Number(maxCandidates) || 20));
  return `(async () => {
  const maxCandidates = ${max};
  window.__ccaStateCandidates = {};
  window.__ccaState = null;
  const out = { moduleScripts: [], candidates: [], windowCandidates: [] };
  const scripts = [...document.scripts].map((s) => s.src).filter(Boolean);
  const moduleScripts = scripts.filter((s) => /\\/assets\\/index-/.test(s) || /\\.m?js(\\?|$)/.test(s));
  out.moduleScripts = moduleScripts.slice(0, 10);
  const describe = (v) => {
    const d = { type: typeof v, methods: [] };
    for (const m of ["subscribe", "get", "set", "update", "move", "dispatch", "reset", "getState", "setState", "replaceState"]) {
      try { if (v && typeof v[m] === "function") d.methods.push(m); } catch (e) {}
    }
    const gameKeys = ["board", "score", "moveCount", "state", "grid", "tiles", "movesMade", "activePlayer", "boardState", "turn", "fen"];
    const noteGameKeys = (prefix, keys) => {
      const hits = (keys || []).filter((kk) => gameKeys.indexOf(kk) >= 0).slice(0, 4);
      if (!hits.length) return;
      d.looksLikeGameState = d.looksLikeGameState || [];
      for (const hk of hits) {
        const label = prefix ? prefix + "." + hk : hk;
        if (d.looksLikeGameState.indexOf(label) < 0) d.looksLikeGameState.push(label);
      }
    };
    const sampleState = (st) => {
      d.stateKeys = st && typeof st === "object" ? Object.keys(st).slice(0, 30) : [];
      d.looksLikeGameState = [];
      noteGameKeys("", d.stateKeys);
      if (st && typeof st === "object") {
        d.sample = {};
        for (const k of Object.keys(st).slice(0, 14)) {
          const val = st[k];
          if (typeof val === "function") d.sample[k] = "[function]";
          else if (Array.isArray(val)) d.sample[k] = "array[" + val.length + "]";
          else if (val && typeof val === "object") {
            const childKeys = Object.keys(val).slice(0, 30);
            noteGameKeys(k, childKeys);
            try {
              const s = JSON.stringify(val);
              if (s && s.length > 200) {
                d.sample[k] = { __objectPreview: true, keys: childKeys, length: s.length, preview: s.slice(0, 200) + "..." };
              } else {
                d.sample[k] = JSON.parse(s);
              }
            } catch (e) { d.sample[k] = String(val); }
          } else if (typeof val === "string") {
            const trimmed = val.trim();
            let parsedJson = null;
            if (trimmed.length > 2 && (trimmed.charAt(0) === "{" || trimmed.charAt(0) === "[")) {
              try { parsedJson = JSON.parse(trimmed); } catch (e) {}
            }
            if (parsedJson && typeof parsedJson === "object") {
              const pkeys = Array.isArray(parsedJson) ? [] : Object.keys(parsedJson).slice(0, 30);
              let preview = "";
              try {
                const ps = JSON.stringify(parsedJson);
                preview = ps.length > 600 ? ps.slice(0, 600) + "..." : parsedJson;
              } catch (e) { preview = "[unserializable]"; }
              const entry = { __jsonString: true, length: val.length };
              if (Array.isArray(parsedJson)) entry.arrayLength = parsedJson.length;
              else entry.keys = pkeys;
              entry.preview = preview;
              d.sample[k] = entry;
              d.jsonStringKeys = d.jsonStringKeys || [];
              d.jsonStringKeys.push(k);
              noteGameKeys(k, pkeys);
            } else d.sample[k] = val;
          } else d.sample[k] = val;
        }
      } else {
        d.sample = st;
      }
    };
    if (v && typeof v.getState === "function") {
      try { sampleState(v.getState()); } catch (e) { d.getStateError = String(e && e.message || e); }
    } else if (v && typeof v.subscribe === "function") {
      try {
        let st;
        const un = v.subscribe((x) => { st = x; });
        try { if (typeof un === "function") un(); } catch (e) {}
        if (st === undefined) {
          // Redux-style store: subscribe(cb) only registers a listener.
        } else sampleState(st);
      } catch (e) { d.subscribeError = String(e && e.message || e); }
    }
    return d;
  };
  for (const src of moduleScripts.slice(0, 8)) {
    try {
      const m = await import(src);
      for (const [k, v] of Object.entries(m)) {
        if (!v) continue;
        const d = describe(v);
        if (d.methods.length) {
          out.candidates.push({ source: src, key: k, globalPath: "window.__ccaStateCandidates." + k, ...d });
          try {
            window.__ccaStateCandidates[k] = v;
            if (!window.__ccaState && typeof v.subscribe === "function") window.__ccaState = v;
          } catch (e) {}
        }
      }
    } catch (e) {
      out.candidates.push({ source: src, error: String(e && e.message || e) });
    }
  }
  for (const k of Object.keys(window)) {
    try {
      const v = window[k];
      if (!v || (typeof v !== "object" && typeof v !== "function")) continue;
      const d = describe(v);
      if (d.methods.length) {
        const pathKey = "window_" + k;
        out.windowCandidates.push({ key: k, globalPath: "window.__ccaStateCandidates." + pathKey, ...d });
        try { window.__ccaStateCandidates[pathKey] = v; } catch (e) {}
      }
    } catch (e) {}
  }
  // Live app stores (Redux/RTK Provider, Zustand, custom store objects) are
  // often not exported from modules or attached to window; they hang off the
  // React fiber tree via provider props, memoizedProps.value.store, or state.
  try {
    const seenStores = new Set();
    const addStore = (v, tag) => {
      try {
        if (!v || typeof v !== "object" || seenStores.has(v)) return;
        const reduxLike = (typeof v.getState === "function" && (typeof v.dispatch === "function" || typeof v.subscribe === "function")) || (typeof v.setState === "function" && typeof v.getState === "function");
        if (!reduxLike) return;
        seenStores.add(v);
        const d = describe(v);
        const pathKey = tag + "_" + seenStores.size;
        try { window.__ccaStateCandidates[pathKey] = v; } catch (e) {}
        if (!window.__ccaState && typeof v.getState === "function") window.__ccaState = v;
        out.candidates.unshift({ source: "react-fiber", key: pathKey, globalPath: "window.__ccaStateCandidates." + pathKey, ...d });
      } catch (e) {}
    };
    let fiberRoot = null;
    const anchors = [document.querySelector("#root"), document.querySelector("#app"), document.body].filter(Boolean);
    for (const el of anchors) {
      let keys = [];
      try { keys = Object.keys(el); } catch (e) {}
      for (const k of keys) {
        if (k.indexOf("__reactContainer$") === 0) {
          let f = el[k];
          if (f && f.stateNode && f.stateNode.current) f = f.stateNode.current;
          if (f) { fiberRoot = f; break; }
        }
      }
      if (fiberRoot) break;
      for (const k of keys) {
        if (k.indexOf("__reactFiber$") === 0) {
          let f = el[k];
          for (let up = 0; f && f.return && up < 500; up++) f = f.return;
          if (f) { fiberRoot = f; break; }
        }
      }
      if (fiberRoot) break;
    }
    if (fiberRoot) {
      const stack = [fiberRoot];
      let visited = 0;
      while (stack.length && visited < 6000) {
        const f = stack.pop();
        if (!f) continue;
        visited++;
        try {
          const p = f.memoizedProps;
          if (p) {
            if (p.store) addStore(p.store, "fiber_store");
            if (p.value && typeof p.value === "object") {
              if (p.value.store) addStore(p.value.store, "fiber_value_store");
            }
          }
          const st = f.memoizedState;
          if (st && st.next === undefined && typeof st.getState === "function") addStore(st, "fiber_state_store");
        } catch (e) {}
        try {
          if (f.child) stack.push(f.child);
          if (f.sibling) stack.push(f.sibling);
        } catch (e) {}
      }
      out.reactFiberNodesScanned = visited;
      out.reactFiberStoresFound = seenStores.size;
    }
  } catch (e) { out.reactFiberError = String(e && e.message || e); }
  out.candidates = out.candidates.slice(0, maxCandidates);
  out.windowCandidates = out.windowCandidates.slice(0, maxCandidates);
  out.count = out.candidates.length + out.windowCandidates.length;
  const usable = out.candidates.filter((c) => Array.isArray(c.methods) && c.methods.length);
  out.best = usable.find((c) => c.methods.includes("move")) || usable.find((c) => c.looksLikeGameState && c.looksLikeGameState.length) || usable.find((c) => c.methods.includes("getState")) || usable[0] || null;
  try {
    const bestPath = out.best && out.best.globalPath;
    if (bestPath && bestPath.indexOf("window.__ccaStateCandidates.") === 0) {
      const bestStore = window.__ccaStateCandidates[bestPath.slice("window.__ccaStateCandidates.".length)];
      if (bestStore && typeof bestStore.getState === "function") window.__ccaState = bestStore;
      else if (bestStore && typeof bestStore.subscribe === "function") window.__ccaState = bestStore;
    }
  } catch (e) {}
  try {
    if (window.__ccaState && typeof window.__ccaState.getState === "function") {
      window.__ccaReadState = () => window.__ccaState.getState();
      window.__ccaWriteState = (next) => (typeof window.__ccaState.setState === "function" ? window.__ccaState.setState(next) : undefined);
      out.readPath = "window.__ccaReadState()";
      out.howToRead = "window.__ccaState.getState()";
      if (typeof window.__ccaState.dispatch === "function") out.howToAct = "window.__ccaState.dispatch({type:'<actionType>', payload:<value>})";
      else if (typeof window.__ccaState.setState === "function") out.howToAct = "window.__ccaState.setState(<partialState>) or window.__ccaState.setState((s)=>({...}))";
    } else if (window.__ccaState && typeof window.__ccaState.subscribe === "function") {
      window.__ccaReadState = () => {
        let st;
        const un = window.__ccaState.subscribe((v) => { st = v; });
        try { if (typeof un === "function") un(); } catch (e) {}
        return st;
      };
      out.readPath = "window.__ccaReadState()";
      out.howToRead = "let st; const un = window.__ccaState.subscribe(v => st = v); un(); return st;";
      if (typeof window.__ccaState.move === "function") out.howToMove = "window.__ccaState.move('up'|'down'|'left'|'right')";
    }
  } catch (e) { out.readError = String(e && e.message || e); }
  const bestMethods = out.best && Array.isArray(out.best.methods) ? out.best.methods : [];
  let storeNote = "";
  if (bestMethods.includes("getState") && typeof window.__ccaState !== "undefined" && window.__ccaState && typeof window.__ccaState.getState === "function") {
    storeNote = " IMPORTANT: this is a Redux/Zustand-style live store: read the snapshot with " + (out.readPath || "window.__ccaState.getState()") + " (direct property reads like store.moveCount are NOT the state). " +
      (bestMethods.includes("dispatch") ? "Act by dispatching an action with window.__ccaState.dispatch({type, payload}); subscribe(cb) only registers a change listener and returns an unsubscribe function. If the action type is unknown or one dispatch guess leaves the state unchanged, stop guessing action types and use the UI instead: call inspect_elements and click the reported grid/board cell (grids give selector, DOM index for click, boardIndex = row*cols+col for board/state arrays, square for 8x8, and piece img), then re-read state. If state has selected.options (legal destination indices), map each option to the grid cell with that boardIndex and click that cell's x/y (or index: cell.index) instead of guessing a square. " : "") +
      (bestMethods.includes("setState") ? "Act with window.__ccaState.setState(partial); " : "");
  } else if (bestMethods.includes("subscribe")) {
    storeNote = " IMPORTANT: this candidate is a Svelte-style store: direct property reads on it (P.moveCount) are undefined; read the snapshot via " + (out.readPath || "subscribe()") + " and call methods on the store object.";
  }
  try {
    const jsonStateKeys = out.best && Array.isArray(out.best.jsonStringKeys) ? out.best.jsonStringKeys : [];
    if (jsonStateKeys.length) {
      const base = out.readPath || "window.__ccaReadState()";
      storeNote += " State field(s) " + jsonStateKeys.join(", ") + " are JSON-encoded strings (sample marked __jsonString): decode with JSON.parse(...), e.g. JSON.parse(" + base + "." + jsonStateKeys[0] + ").";
    }
  } catch (e) {}
  out.hint = out.best
    ? "Next: use " + out.best.globalPath + " (or window.__ccaState) to read live state and call its methods; do not search window or fibers again." + (out.readPath ? " Read with " + out.readPath + "." : "") + storeNote
    : "No store-like candidate found. Try a runtime probe of the app module exports or a page-specific API before reading minified source.";
  return out;
})()`;
}

function buildPageLoopStartCode(code, intervalMs, maxTicks) {
  const codeJson = JSON.stringify(String(code || ""));
  const interval = Math.max(20, Math.min(60000, Number(intervalMs) || 250));
  const max = Math.max(1, Math.min(100000, Number(maxTicks) || 1000));
  return `(async () => {
  if (window.__ccaLoop && window.__ccaLoop.timer) { try { clearInterval(window.__ccaLoop.timer); } catch (e) {} }
  const loop = window.__ccaLoop = { timer: null, ticks: 0, errors: [], logs: [], last: null, running: true, busy: false, startedAt: Date.now(), stoppedReason: null, maxTicks: ${max} };
  const userCode = ${codeJson};
  let fn;
  try {
    fn = new Function("loop", "console", "return (async () => {" + userCode + "\\n})()");
  } catch (e) {
    loop.running = false;
    loop.stoppedReason = "compile";
    loop.errors.push(String(e && e.stack || e));
    return { installed: false, error: String(e && e.message || e) };
  }
  const pushLog = (kind, values) => {
    try {
      const text = kind + ": " + values.map((a) => { try { return typeof a === "string" ? a : JSON.stringify(a); } catch (e) { return String(a); } }).join(" ");
      loop.logs.push(text.slice(0, 500));
      if (loop.logs.length > 100) loop.logs.shift();
    } catch (e) {}
  };
  const loopConsole = {
    log: (...a) => pushLog("log", a),
    info: (...a) => pushLog("info", a),
    warn: (...a) => pushLog("warn", a),
    error: (...a) => pushLog("error", a)
  };
  loop.timer = setInterval(async () => {
    if (!loop.running || loop.busy) return;
    if (loop.ticks >= loop.maxTicks) {
      try { clearInterval(loop.timer); } catch (e) {}
      loop.running = false;
      loop.stoppedReason = "maxTicks";
      return;
    }
    loop.busy = true;
    loop.ticks++;
    try {
      const setupOut = await fn(loop, loopConsole);
      const out = typeof loop.tickFn === "function" ? await loop.tickFn() : setupOut;
      try { loop.last = typeof out === "string" ? out.slice(0, 1000) : JSON.stringify(out).slice(0, 1000); } catch (e) { loop.last = String(out).slice(0, 1000); }
      if (loop.stop) {
        try { clearInterval(loop.timer); } catch (e) {}
        loop.running = false;
        loop.stoppedReason = "stoppedByCode";
      }
    } catch (e) {
      loop.errors.push(String(e && e.stack || e).slice(0, 1000));
      if (loop.errors.length >= 3) {
        try { clearInterval(loop.timer); } catch (e) {}
        loop.running = false;
        loop.stoppedReason = "errors";
      }
    } finally {
      loop.busy = false;
    }
  }, ${interval});
  return { installed: true, intervalMs: ${interval}, maxTicks: ${max} };
})()`;
}

function buildPageLoopReadCode() {
  return `(() => {
  const loop = window.__ccaLoop;
  if (!loop) return { installed: false, running: false };
  return {
    installed: true,
    running: !!loop.running,
    ticks: loop.ticks,
    errors: (loop.errors || []).slice(-3),
    logs: (loop.logs || []).slice(-20),
    last: loop.last,
    stoppedReason: loop.stoppedReason,
    elapsedMs: Date.now() - loop.startedAt,
    maxTicks: loop.maxTicks
  };
})()`;
}

function buildPageLoopStopCode() {
  return `(() => {
  const loop = window.__ccaLoop;
  if (!loop) return { installed: false, running: false };
  try { clearInterval(loop.timer); } catch (e) {}
  loop.running = false;
  loop.stoppedReason = loop.stoppedReason || "stoppedByUser";
  return {
    installed: true,
    running: false,
    ticks: loop.ticks,
    errors: (loop.errors || []).slice(-3),
    last: loop.last,
    stoppedReason: loop.stoppedReason
  };
})()`;
}

function buildHardStopCode() {
  return `(() => {
  const out = { cleared: [], suppressedMs: 0, suspicious: [] };
  const suspicious = [];
  try {
    if (window.__ccaLoop) suspicious.push("__ccaLoop");
    for (const k of Object.keys(window)) {
      if (/(solver|autoplay|automove|2048)/i.test(k) && window[k] != null) suspicious.push(k);
    }
  } catch (e) {}
  const clearNum = (v, label) => {
    if (typeof v !== "number" || !isFinite(v)) return;
    try { clearInterval(v); clearTimeout(v); out.cleared.push(label); } catch (e) {}
  };
  try {
    if (window.__ccaLoop) {
      try { clearInterval(window.__ccaLoop.timer); } catch (e) {}
      window.__ccaLoop.running = false;
      window.__ccaLoop.stoppedReason = "hardStop";
      out.cleared.push("__ccaLoop.timer");
    }
  } catch (e) {}
  for (const k of suspicious) {
    try {
      const v = window[k];
      if (typeof v === "number") clearNum(v, k);
      else if (v && typeof v === "object") {
        for (const kk of Object.keys(v)) {
          if (/timer|interval|timeout|id|handle/i.test(kk)) clearNum(v[kk], k + "." + kk);
        }
      }
    } catch (e) {}
  }
  if (suspicious.length) {
    try {
      if (!window.__ccaOrigSetTimeout) window.__ccaOrigSetTimeout = window.setTimeout;
      if (!window.__ccaOrigSetInterval) window.__ccaOrigSetInterval = window.setInterval;
      const until = Date.now() + 2500;
      window.__ccaStopUntil = until;
      window.setTimeout = function (fn, ms, ...args) {
        if (Date.now() < window.__ccaStopUntil) return 0;
        return window.__ccaOrigSetTimeout(fn, ms, ...args);
      };
      window.setInterval = function (fn, ms, ...args) {
        if (Date.now() < window.__ccaStopUntil) return 0;
        return window.__ccaOrigSetInterval(fn, ms, ...args);
      };
      window.__ccaOrigSetTimeout(function () {
        try {
          window.setTimeout = window.__ccaOrigSetTimeout;
          window.setInterval = window.__ccaOrigSetInterval;
        } catch (e) {}
      }, 2600);
      out.suppressedMs = 2500;
    } catch (e) {}
  }
  out.suspicious = suspicious.slice(0, 20);
  return out;
})()`;
}

function buildSandboxCode(code, args, timeoutMs) {
  const argJson = JSON.stringify(args && typeof args === "object" ? args : {});
  const codeJson = JSON.stringify(String(code || ""));
  const timeout = Math.max(1000, Math.min(12000, Number(timeoutMs) || 8000));
  const workerSource = `self.onmessage = async (event) => {
  const args = event.data && event.data.args;
  const logs = [];
  const fmt = (v) => { try { return typeof v === "string" ? v : JSON.stringify(v); } catch (e) { return String(v); } };
  const addLog = (level, a) => { if (logs.length < 80) logs.push(level + ": " + a.map(fmt).join(" ").slice(0, 500)); };
  const console = {
    log: (...a) => addLog("log", a),
    info: (...a) => addLog("info", a),
    warn: (...a) => addLog("warn", a),
    error: (...a) => addLog("error", a)
  };
  const module = { exports: {} };
  const exports = module.exports;
  const require = (id) => { throw new Error("require() is not available in the sandbox (requested " + id + "); keep the code in one file and use return"); };
  try {
    const result = await (async () => {
${code}
    })();
    self.postMessage({ ok: true, result: result === undefined ? module.exports : result, logs });
  } catch (err) {
    self.postMessage({ ok: false, error: String(err && err.stack || err), logs });
  }
};`;
  return `(async () => {
  const args = ${argJson};
  const logs = [];
  const fmt = (v) => { try { return typeof v === "string" ? v : JSON.stringify(v); } catch (e) { return String(v); } };
  const addLog = (level, a) => { if (logs.length < 80) logs.push(level + ": " + a.map(fmt).join(" ").slice(0, 500)); };
  const sandboxConsole = {
    log: (...a) => addLog("log", a),
    info: (...a) => addLog("info", a),
    warn: (...a) => addLog("warn", a),
    error: (...a) => addLog("error", a)
  };
  const workerSource = ${JSON.stringify(workerSource)};
  try {
    const url = URL.createObjectURL(new Blob([workerSource], { type: "text/javascript" }));
    const worker = new Worker(url);
    try {
      const out = await new Promise((resolve) => {
        const timer = setTimeout(() => { try { worker.terminate(); } catch (e) {} resolve({ ok: false, error: "sandbox timed out after ${timeout}ms" }); }, ${timeout});
        worker.onmessage = (event) => { clearTimeout(timer); resolve(event.data); };
        worker.onerror = (event) => { clearTimeout(timer); resolve({ ok: false, error: String(event && event.message || "worker error") }); };
        worker.postMessage({ args });
      });
      if (out && (out.ok || out.error !== "worker error")) return { ...out, logs: (out.logs || []).concat(logs).slice(0, 80), mode: "worker" };
    } finally {
      try { worker.terminate(); } catch (e) {}
      try { URL.revokeObjectURL(url); } catch (e) {}
    }
  } catch (e) {}
  try {
    const console = sandboxConsole;
    const userCode = ${codeJson};
    const module = { exports: {} };
    const exports = module.exports;
    const require = (id) => { throw new Error("require() is not available in the sandbox (requested " + id + "); keep the code in one file and use return"); };
    const fn = new Function("args", "console", "module", "exports", "require", "return (async () => {" + userCode + "\\n})()");
    const result = await fn(args, console, module, exports, require);
    return { ok: true, result: result === undefined ? module.exports : result, logs, mode: "page" };
  } catch (err) {
    return { ok: false, error: String(err && err.stack || err), logs, mode: "page" };
  }
})()`;
}

async function runSavedTool(tool, args, tabId, timeoutMs, ctx) {
  const callArgs = args && typeof args === "object" ? args : {};
  if (tool.kind === "page") {
    const code = `(async () => {
  const args = ${JSON.stringify(callArgs)};
  try {
    const result = await (async () => {
${tool.code}
    })();
    return { ok: true, result };
  } catch (e) {
    return { ok: false, error: String(e && e.stack || e) };
  }
})()`;
    const out = parseToolValue(await runTool("run_js", { tabId, code }, ctx));
    return out && typeof out === "object" ? { tool: tool.name, ...out } : { tool: tool.name, result: out };
  }
  const out = parseToolValue(await runTool("run_js", { tabId, code: buildSandboxCode(tool.code, callArgs, timeoutMs) }, ctx));
  return out && typeof out === "object" ? { tool: tool.name, ...out } : { tool: tool.name, result: out };
}

export async function stopAllPageLoops() {
  const ids = new Set([...activePageLoopTabs, ...recentAgentTabs]);
  activePageLoopTabs.clear();
  recentAgentTabs.clear();
  const results = [];
  for (const tabId of ids) {
    try {
      results.push({ tabId, result: parseToolValue(await runTool("run_js", { tabId, code: buildHardStopCode() }, { noTrack: true })) });
    } catch (e) {
      results.push({ tabId, error: String(e && e.message || e) });
    }
  }
  return results;
}

export async function runTool(name, args = {}, ctx = {}) {
  try {
    switch (name) {
      case "list_tabs": {
        const tabs = await chrome.tabs.query({});
        return tabs.map((t) => ({
          id: t.id,
          title: t.title,
          url: t.url,
          active: t.active,
          windowId: t.windowId
        }));
      }
      case "active_tab":
        return await getBrowserContextSnapshot();
      case "open_tab": {
        let url = String(args.url || "").trim();
        if (!url) return { error: "open_tab requires a 'url'. Provide a full URL like https://example.com." };
        if (!/^[a-z]+:\/\//i.test(url) && !url.startsWith("about:")) url = "https://" + url;
        let replacedBlank = false;
        if (/^about:(blank|newtab|home)$/i.test(url)) {
          url = "https://example.com";
          replacedBlank = true;
        }
        const tab2 = await chrome.tabs.create({ url, active: !!args.active });
        return { tabId: tab2.id, url, replacedBlank };
      }
      case "close_tab": {
        const tabId = await resolveTabId(args.tabId);
        await chrome.tabs.remove(tabId);
        return { closed: tabId };
      }
      case "activate_tab": {
        const tabId = await resolveTabId(args.tabId);
        const tab2 = await chrome.tabs.update(tabId, { active: true });
        if (args.focusWindow) { try { await chrome.windows.update(tab2.windowId, { focused: true }); } catch (e) {} }
        return { activated: tabId, windowId: tab2.windowId, focusWindow: !!args.focusWindow };
      }
      case "read_page": {
        const tab2 = await resolveTab(args);
        const max = Math.min(args.maxChars || 2e4, 1e5);
        const out = await inject(
          tab2.id,
          (sel, asHtml) => {
            const root = sel ? document.querySelector(sel) : document.body;
            if (!root) return { error: `No element matches ${sel}` };
            return asHtml ? root.outerHTML : root.innerText || root.textContent || "";
          },
          [args.selector || null, !!args.html]
        );
        if (out?.error) return out;
        return trim(out, max);
      }
      case "click": {
        const tab2 = await resolveTab(args);
        const idx = args.index || 0;
        if (args.x !== void 0 && args.y !== void 0 && hasDebugger()) {
          try {
            await ensureTabFocused(tab2);
            await ensureInstrumented(tab2.id);
            const px = Number(normalizeUnicodeDigits(args.x));
            const py = Number(normalizeUnicodeDigits(args.y));
            let cx = px;
            let cy = py;
            let hitEl = null;
            try {
              hitEl = await inject(tab2.id, pageElementInfo, [null, 0, px, py]);
            } catch (e) {
            }
            if (hitEl && hitEl.snap) {
              cx = hitEl.x;
              cy = hitEl.y;
            }
            let frameClick = null;
            const rects = await getIframeRects(tab2.id);
            const controls = await findFrameControls(tab2.id);
            for (const fr of rects) {
              if (!fr.src || fr.width <= 0 || fr.height <= 0) continue;
              const inside = cx >= fr.left && cx <= fr.left + fr.width && cy >= fr.top && cy <= fr.top + fr.height;
              if (!inside) continue;
              let localX = cx - fr.left;
              let localY = cy - fr.top;
              let aimed = "point";
              const fc = controls.find((c) => c && c.url && sameUrl(c.url, fr.src));
              if (fc && fc.playButton) {
                localX = fc.playButton.x;
                localY = fc.playButton.y;
                aimed = "play-button";
              } else if (fc && fc.videoCenter) {
                localX = fc.videoCenter.x;
                localY = fc.videoCenter.y;
                aimed = "video-center";
              }
              frameClick = await cdpUserGestureInFrame(tab2.id, fr.src, localX, localY);
              if (frameClick) frameClick.aimed = aimed;
              if (frameClick && frameClick.ok) break;
            }
            if (!frameClick || !frameClick.ok) {
              await cdpClick(tab2.id, cx, cy);
            }
            await new Promise((r) => setTimeout(r, 400));
            const received = await readLastEvent(tab2.id);
            const delivered = !!received && (received.type === "mousedown" || received.type === "mouseup" || received.type === "click");
            let videoPlayed = null;
            if (!delivered) videoPlayed = await playVideoInFrames(tab2.id);
            return {
              clicked: `{x:${cx}, y:${cy}}`,
              requested: `{x:${px}, y:${py}}`,
              snapped: cx !== px || cy !== py,
              hitElement: hitEl,
              index: idx,
              x: cx,
              y: cy,
              trusted: true,
              delivered,
              received: received || null,
              note: "A click only dispatches the event; delivered:true does NOT prove the page reacted. If snapped:true, the click landed on hitElement's center (see hitElement.cell for grid/board squares and hitElement.attrs for its src/role/value), not your requested point. Re-read the page/board/game state to verify the effect before assuming success." + (hitEl && hitEl.cell && !hitEl.imgSrc && !hitEl.text ? " The clicked cell has no text/img: if you intended to select a piece/tile, you clicked the wrong cell \u2014 find its current square in the board/store state." : ""),
              ...frameClick ? { frameClick: { ok: frameClick.ok, targetId: frameClick.targetId, targetUrl: frameClick.targetUrl, reason: frameClick.reason, x: frameClick.x, y: frameClick.y, aimed: frameClick.aimed } } : {},
              ...videoPlayed ? { videoPlayed } : {}
            };
          } catch (e) {
            return { error: `Coordinate click failed: ${e.message || String(e)}` };
          }
        }
        if (!args.selector) {
          return { error: "click requires either a selector or x/y coordinates" };
        }
        if (args.force !== true) {
          const act = await waitForActionable(tab2.id, { selector: args.selector, index: idx }, { timeoutMs: Math.max(0, Math.min(Number(args.timeoutMs ?? 3000), 10000)) });
          const actErr = act && act.state === "ok" ? actionableError("click target", act) : null;
          if (actErr) return { error: `${actErr}. Pass force:true to click anyway.`, actionable: act };
        }
        let hit = await queryFrames(tab2.id, args.selector, idx);
        let inFrame = false;
        if (hasDebugger() && hit) {
          try {
            await ensureTabFocused(tab2);
            await ensureInstrumented(tab2.id);
            if (hit.frameId && hit.frameId !== 0) {
              inFrame = true;
              const clicked = await clickInFrame(tab2.id, hit.frameId, args.selector, idx);
              await new Promise((r) => setTimeout(r, 250));
              const received2 = await readLastEvent(tab2.id);
              return {
                clicked: args.selector,
                index: idx,
                matches: hit.matches,
                x: hit.x,
                y: hit.y,
                inFrame: true,
                trusted: !!clicked && !!clicked.clicked,
                delivered: !!(clicked && clicked.clicked),
                received: received2 || null,
                clickInfo: clicked || null,
                note: "A click only dispatches the event; delivered:true does NOT prove the page reacted. Re-read the page/board/game state to verify the effect before assuming success."
              };
            }
            const point = await measureTarget(tab2.id, { frameId: 0, selector: args.selector, index: idx, x: hit.x, y: hit.y }) || hit;
            let hitEl = null;
            try {
              hitEl = await inject(tab2.id, pageElementInfo, [args.selector, idx, null, null]);
            } catch (e) {}
            await cdpClick(tab2.id, point.x, point.y);
            await new Promise((r) => setTimeout(r, 250));
            const received = await readLastEvent(tab2.id);
            const delivered = !!received && (received.type === "mousedown" || received.type === "mouseup" || received.type === "click");
            const targetTag = received && received.target ? String(received.target).split(".")[0] : null;
            const landedWrong = delivered && (targetTag === "HTML" || targetTag === "BODY");
            let videoPlayed = null;
            if (!delivered) videoPlayed = await playVideoInFrames(tab2.id);
            return {
              clicked: args.selector,
              index: idx,
              matches: hit.matches,
              x: point.x,
              y: point.y,
              inFrame: false,
              trusted: true,
              delivered,
              hitElement: hitEl,
              received: received || null,
              note: "A click only dispatches the event; delivered:true does NOT prove the page reacted. Verify hitElement (tag/class/attrs/cell) matches the intended target, then re-read the page/board/game state to confirm the effect before assuming success." + (hitEl && hitEl.cell && !hitEl.imgSrc && !hitEl.text ? " The clicked cell has no text/img: if you intended to select a piece/tile, you clicked the wrong cell \u2014 find its current square in the board/store state." : ""),
              ...landedWrong ? { warning: `Click landed on <${targetTag}>, not the target element. It may be covered or off-screen; call inspect_elements to find the real element.` } : {},
              ...videoPlayed ? { videoPlayed } : {}
            };
          } catch (e) {
          }
        }
        if (hit && !inFrame) {
          return await inject(
            tab2.id,
            (sel, i) => {
              const els = document.querySelectorAll(sel);
              const el = els[i || 0];
              if (!el) return null;
              el.scrollIntoView({ block: "center" });
              el.click();
              return { clicked: sel, index: i || 0, matches: els.length, text: (el.innerText || "").slice(0, 200), attrs: (() => { const a = {}; try { for (const name of ["id", "role", "src", "href", "alt", "title", "aria-label", "name", "placeholder", "value"]) { const v = name === "value" ? el.value : el.getAttribute(name); if (v !== null && v !== undefined && String(v) !== "") a[name] = String(v).slice(0, 160); } } catch (e) {} return a; })(), note: "A click only dispatches the event; it does NOT prove the page reacted. Re-read the page/board/game state to verify the effect before assuming success." };
            },
            [args.selector, idx]
          );
        }
        return { error: `No element matches ${args.selector} at index ${idx || 0}` };
      }
      case "fill": {
        const tab2 = await resolveTab(args);
        const sel = String(args.selector);
        const value = String(args.value == null ? "" : args.value);
        const wantIndex = args.index === void 0 || args.index === null ? null : Number(args.index);
        // Enumerate every match (per frame) with visibility metadata so a closed/
        // offscreen composer is never preferred over the live one.
        const probe = (sel2) => {
          const els = Array.from(document.querySelectorAll(sel2));
          const out = [];
          for (let i = 0; i < els.length; i++) {
            const el = els[i];
            const r = el.getBoundingClientRect();
            let visible = r.width > 0 && r.height > 0;
            let st = null;
            try { st = el.ownerDocument && el.ownerDocument.defaultView ? el.ownerDocument.defaultView.getComputedStyle(el) : null; } catch (e) {}
            if (visible && st && (st.display === "none" || st.visibility === "hidden" || parseFloat(st.opacity || "1") === 0)) visible = false;
            if (visible && typeof el.checkVisibility === "function") {
              try { if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) visible = false; } catch (e) {}
            }
            if (visible) {
              try { if (el.closest('[aria-hidden="true"],[inert]')) visible = false; } catch (e) {}
            }
            const aboveViewport = r.bottom < -4;
            const onscreen = visible && !aboveViewport && r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth;
            const editable = !!el.isContentEditable || el.tagName === "TEXTAREA" || el.tagName === "INPUT" || el.tagName === "SELECT";
            out.push({
              index: i, tag: el.tagName, editable, visible, onscreen, aboveViewport,
              x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2),
              w: Math.round(r.width), h: Math.round(r.height)
            });
          }
          return out;
        };
        let frames;
        try {
          frames = await chrome.scripting.executeScript({ target: { tabId: tab2.id, allFrames: true }, func: probe, args: [sel] });
        } catch (e) {
          frames = [{ frameId: 0, result: await inject(tab2.id, probe, [sel]) }];
        }
        const candidates = [];
        for (const entry of frames || []) {
          for (const c of (entry && Array.isArray(entry.result) ? entry.result : [])) {
            if (c && c.editable) candidates.push({ frameId: entry.frameId, ...c });
          }
        }
        let pool = candidates;
        if (wantIndex !== null) {
          const exact = candidates.filter((c) => c.index === wantIndex);
          if (exact.length) pool = exact;
        }
        const score = (c) => (c.visible ? 2 : 0) + (c.onscreen ? 2 : 0);
        let chosen = null;
        for (const c of pool) if (!chosen || score(c) > score(chosen)) chosen = c;
        if (!chosen) {
          return { error: `No fillable element matches ${JSON.stringify(sel)}. Call inspect_elements to find the correct selector (check the visible/onscreen flags).` };
        }
        if (wantIndex === null && !chosen.visible) {
          return {
            error: `All ${candidates.length} match(es) for ${JSON.stringify(sel)} are hidden/offscreen (e.g. a closed composer). Re-open the form, or call inspect_elements and fill the element flagged visible:true.`,
            candidates: candidates.slice(0, 8)
          };
        }
        try {
          await waitForActionable(tab2.id, { selector: sel, index: chosen.index }, { frameId: chosen.frameId, timeoutMs: Math.max(0, Math.min(Number(args.timeoutMs ?? 2000), 10000)), requireHit: false, scroll: true });
        } catch (e) {}
        const setter = (sel2, val, idx) => {
          const els = document.querySelectorAll(sel2);
          const el = els[idx];
          if (!el) return { error: `No element matches ${sel2} at index ${idx} (found ${els.length})` };
          try { el.scrollIntoView({ block: "center" }); } catch (e) {}
          const isContentEditable = !!el.isContentEditable;
          const fire = (type, opts) => {
            try { el.dispatchEvent(new InputEvent(type, { bubbles: true, composed: true, ...opts })); }
            catch (e) { el.dispatchEvent(new Event(type, { bubbles: true, composed: true })); }
          };
          if (isContentEditable) {
            el.focus();
            let inserted = false;
            try {
              const s = document.getSelection();
              if (s) {
                s.removeAllRanges();
                const range = document.createRange();
                range.selectNodeContents(el);
                s.addRange(range);
              }
              document.execCommand("delete", false, null);
              fire("beforeinput", { cancelable: true, inputType: "insertText", data: val });
              inserted = document.execCommand("insertText", false, val);
            } catch (e) {}
            if (!inserted || !(el.innerText || el.textContent || "").includes(val)) {
              el.innerHTML = "";
              el.appendChild(document.createTextNode(val));
              fire("input", { cancelable: false, inputType: "insertReplacementText", data: val });
            }
            fire("input", { cancelable: false, inputType: "insertText", data: val });
            fire("change", {});
          } else {
            const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
            const desc = Object.getOwnPropertyDescriptor(proto, "value");
            try {
              if (desc && desc.set) desc.set.call(el, val);
              else el.value = val;
            } catch (e) {}
            el.focus();
            try {
              fire("beforeinput", { cancelable: true, inputType: "insertText", data: val });
              fire("input", { cancelable: false, inputType: "insertText", data: val });
            } catch (e) {}
            fire("change", {});
          }
          let actual = null;
          try {
            if (el.isContentEditable) actual = el.innerText || el.textContent || "";
            else if ("value" in el) actual = el.value;
            else actual = el.getAttribute("value");
          } catch (e) {}
          const verified = el.isContentEditable
            ? String(actual || "").includes(val)
            : String(actual == null ? "" : actual) === val;
          const r = el.getBoundingClientRect();
          return {
            filled: sel2, index: idx, value: val.slice(0, 200),
            verified, actual: String(actual == null ? "" : actual).slice(0, 200),
            visible: r.width > 0 && r.height > 0,
            x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2)
          };
        };
        const target = chosen.frameId && chosen.frameId !== 0
          ? { tabId: tab2.id, frameIds: [chosen.frameId] }
          : { tabId: tab2.id };
        const runSetter = async () => {
          try {
            const ran = await chrome.scripting.executeScript({ target, func: setter, args: [sel, value, chosen.index] });
            return ran && ran[0] ? ran[0].result : null;
          } catch (e) {
            return await inject(tab2.id, setter, [sel, value, chosen.index]);
          }
        };
        let res = await runSetter();
        if (res && !res.error && !res.verified) {
          await new Promise((r) => setTimeout(r, 120));
          res = await runSetter();
        }
        if (!res) return { error: `Fill failed for ${JSON.stringify(sel)} at index ${chosen.index}.` };
        if (res.error) return res;
        if (!res.verified) {
          return {
            ...res,
            error: `Fill did not stick for ${JSON.stringify(sel)} at index ${chosen.index} (actual=${JSON.stringify(res.actual)}). The field may be page-controlled or the wrong element was targeted; call inspect_elements to verify, then retry.`
          };
        }
        return { ...res, frameId: chosen.frameId, visible: chosen.visible, onscreen: chosen.onscreen };
      }
      case "scroll_page": {
        const tab2 = await resolveTab(args);
        return await inject(
          tab2.id,
          (amount, to) => {
            if (to === "top") window.scrollTo(0, 0);
            else if (to === "bottom") window.scrollTo(0, document.body.scrollHeight);
            else window.scrollBy(0, amount || 0);
            return { y: window.scrollY };
          },
          [args.amount || 0, args.to || null]
        );
      }
      case "list_frames": {
        const tab = await resolveTab(args);
        if (!chrome.webNavigation || !chrome.webNavigation.getAllFrames) return { error: "webNavigation API unavailable" };
        const frames = await chrome.webNavigation.getAllFrames({ tabId: tab.id });
        return {
          tabId: tab.id,
          frames: (frames || []).map((f) => ({
            frameId: f.frameId,
            parentFrameId: f.parentFrameId,
            url: f.url,
            origin: (() => { try { return new URL(f.url).origin; } catch (e) { return ""; } })()
          }))
        };
      }
      case "run_js": {
        const tab = await resolveTab(args);
        if (!ctx || !ctx.noTrack) {
          recentAgentTabs.add(tab.id);
          if (recentAgentTabs.size > 20) recentAgentTabs.delete(recentAgentTabs.values().next().value);
        }
        const code = normalizeUnicodeDigits(String(args.code || ""));
        if (!code.trim()) return { error: "No code provided" };
        const errors = [];
        const realErrors = [];
        const pageRunner = async (src, wantPageState, quietConsole) => {
          const logs = [];
          const formatLogArg = (arg) => {
            if (typeof arg === "string") return arg;
            if (typeof arg === "undefined") return "undefined";
            try {
              const s = JSON.stringify(arg);
              if (s !== void 0) return s;
            } catch (e) {}
            try { return String(arg); } catch (e) { return "[unprintable]"; }
          };
          const originalConsole = {};
          if (!quietConsole) {
            try {
              for (const level of ["log", "info", "warn", "error"]) {
                if (typeof console?.[level] === "function") {
                  originalConsole[level] = console[level];
                  console[level] = (...args) => {
                    try {
                      if (logs.length < 200) {
                        logs.push(level + ": " + args.map(formatLogArg).join(" ").slice(0, 4e3));
                      }
                    } catch (e) {}
                  };
                }
              }
            } catch (e) {}
          }
          const attempt = (expr) => {
            try {
              const v = eval(expr);
              return { ok: true, value: v === void 0 ? null : v };
            } catch (e) {
              return { ok: false, error: String(e && e.message || e), syntax: e instanceof SyntaxError };
            }
          };
          // Fingerprint the page independently of the probe's return value, so
          // different probes of an unchanged page are still recognized as a loop.
          const pageFingerprint = () => {
            try {
              const parts = [];
              if (document.body) parts.push(document.body.innerText || "");
              document.querySelectorAll("img").forEach((img) => parts.push("img:" + (img.getAttribute("src") || "")));
              document.querySelectorAll("[data-square]").forEach((el) => parts.push("sq:" + (el.getAttribute("data-square") || "") + ":" + ((el.innerText || "").trim())));
              document.querySelectorAll("input, textarea").forEach((el) => parts.push("in:" + (el.value || "")));
              parts.push("n:" + document.querySelectorAll("*").length);
              const text = parts.join("\n")
                .replace(/\d{1,4}:\d{2}(?::\d{2})?(?:\.\d+)?/g, "<clock>")
                .replace(/\b1\d{12}\b/g, "<ts>")
                .replace(/\s+/g, " ");
              let hash = 2166136261;
              for (let i = 0; i < text.length; i++) {
                hash ^= text.charCodeAt(i);
                hash = Math.imul(hash, 16777619);
              }
              return text.length + ":" + (hash >>> 0);
            } catch (e) {
              return null;
            }
          };
          const seal = (r) => {
            if (r && logs.length) r = { ...r, logs: logs.slice(0, 200) };
            if (!wantPageState || !r || !r.ok) return r;
            const pageState = pageFingerprint();
            return pageState ? { __ccaPageState: pageState, result: r } : r;
          };
          try {
            // Completion value first: eval(src) returns the value of the last
            // expression/statement (like the DevTools console), so the model
            // gets a result without remembering to add `return`.
            let res = attempt(src);
            if (!res.ok && res.syntax) res = attempt("(function(){ " + src + "\n })()");
            if (!res.ok && res.syntax) res = attempt("(function(){ return (" + src + "\n); })()");
            // Top-level await / dynamic import() needs an async wrapper.
            if (!res.ok && res.syntax) res = attempt("(async function(){ " + src + "\n })()");
            if (!res.ok) return seal({ ok: false, error: res.error });
            let v = res.value;
            if (v && typeof v.then === "function") {
              try {
                v = await Promise.race([
                  v,
                  new Promise((_, reject) => setTimeout(() => reject(new Error("run_js async value did not settle within 15s")), 15e3)),
                ]);
              } catch (e) {
                return seal({ ok: false, error: String(e && e.message || e) });
              }
            }
            if (v === null || v === void 0) return seal({ ok: true, value: null, undefined: true });
            if (typeof v === "object") {
              try {
                const s = JSON.stringify(v);
                if (s !== void 0 && s !== "{}") return seal({ ok: true, value: JSON.parse(s) });
                if (v && v.nodeType === 1) return seal({ ok: true, value: String(v.outerHTML || v.tagName).slice(0, 4e3) });
                return seal({ ok: true, value: s === void 0 ? String(v) : v });
              } catch {
                return seal({ ok: true, value: String(v).slice(0, 4e3) });
              }
            }
            return seal({ ok: true, value: v });
          } finally {
            for (const level of Object.keys(originalConsole)) {
              try { console[level] = originalConsole[level]; } catch (e) {}
            }
          }
        };
        const finish = (res2) => {
          if (res2 && res2.ok) {
            let body;
            if (res2.undefined) {
              body = "(ran, but produced no value \u2014 end with an expression or `return`, e.g. `return cube.getText()`)";
            } else {
              const val = res2.value;
              body = typeof val === "string" ? val : JSON.stringify(val, null, 2);
              if (body === void 0) body = String(val);
            }
            const logs = Array.isArray(res2.logs) && res2.logs.length
              ? "\n\n[console]\n" + res2.logs.join("\n")
              : "";
            return trim(body + logs, 3e4);
          }
          return null;
        };
        // A failure is only "CSP blocked" if it says so. Anything else is the
        // code actually running and throwing (e.g. a page value being null, or
        // a real JSON/syntax bug in the snippet), which must be surfaced as-is
        // instead of being buried under the other strategies' CSP noise.
        const isCspError = (msg) => /content security|unsafe-eval|refused to evaluate|evalerror/i.test(String(msg || ""));
        const noteError = (stage, msg) => {
          const m = msg || "no result";
          errors.push(`${stage}: ${m}`);
          if (!isCspError(m)) realErrors.push(`${stage}: ${m}`);
        };
        // CSP fallback: run the code as a blob: <script> in the page's MAIN
        // world. Strict sites (e.g. jspaint.app, whose CSP lives in a <meta>
        // tag that the DNR header strip cannot remove) often allow
        // script-src blob: while forbidding 'unsafe-eval', so this executes
        // arbitrary page code with full access to page globals and no extra
        // extension permission. Fully self-contained: it is stringified and
        // injected, so it must not reference module scope.
        const blobRun = (src) => new Promise((resolve) => {
          const token = "__cca_blob_" + Math.random().toString(36).slice(2) + Date.now().toString(36);
          let settled = false;
          let started = false;
          let phase = 0;
          const onMsg = (ev) => {
            let d;
            try { d = JSON.parse(ev.detail); } catch (e) { return; }
            if (!d) return;
            if (d.started) { started = true; return; }
            if (d.done) done(d.result);
          };
          const done = (val) => {
            if (settled) return;
            settled = true;
            try { window.removeEventListener(token, onMsg); } catch (e) {}
            resolve(val);
          };
          window.addEventListener(token, onMsg);
          const makeScript = (kind) => {
            const pre = kind === "expr"
              ? "(function(){ var v = (" + src + "\n); return v; })()"
              : "(function(){ " + src + "\n })()";
            const body =
              "(function(){\n" +
              "  var token = " + JSON.stringify(token) + ";\n" +
              "  function send(o){ try { window.dispatchEvent(new CustomEvent(token,{detail:JSON.stringify(o)})); } catch(e){} }\n" +
              "  function enc(v){\n" +
              "    if (v === null || v === void 0) return {ok:true,value:null,undefined:true};\n" +
              "    if (typeof v === 'object') { try { var s=JSON.stringify(v); if (s!==void 0 && s!=='{}') return {ok:true,value:JSON.parse(s)}; } catch(e){} if (v && v.nodeType===1) return {ok:true,value:String(v.outerHTML||v.tagName).slice(0,4000)}; return {ok:true,value:String(v)}; }\n" +
              "    return {ok:true,value:v};\n" +
              "  }\n" +
              "  send({started:true});\n" +
              "  var out;\n" +
              "  try {\n" +
              "    var v = " + pre + ";\n" +
              "    if (v && typeof v.then === 'function') { v.then(function(x){ send({done:true,result:enc(x)}); }, function(e){ send({done:true,result:{ok:false,error:String(e&&e.message||e)}}); }); return; }\n" +
              "    out = enc(v);\n" +
              "  } catch(e) { out = {ok:false, error:String(e&&e.message||e)}; }\n" +
              "  send({done:true,result:out});\n" +
              "})();\n";
            let url = "";
            try { url = URL.createObjectURL(new Blob([body], { type: "text/javascript" })); } catch (e) { return null; }
            const el = document.createElement("script");
            el.src = url;
            const cleanup = () => { try { URL.revokeObjectURL(url); } catch (e) {} };
            el.onerror = cleanup;
            (document.head || document.documentElement || document.body).appendChild(el);
            el.onload = cleanup;
            setTimeout(cleanup, 1e4);
            return el;
          };
          const tryPhase = (kind) => {
            phase++;
            let el;
            try { el = makeScript(kind); } catch (e) { done({ ok: false, error: String(e && e.message || e) }); return; }
            if (!el) { if (phase === 1) tryPhase("stmt"); else done({ ok: false, error: "could not create blob script" }); return; }
            setTimeout(() => {
              if (settled || started) return;
              try { el.remove(); } catch (e) {}
              if (phase === 1) tryPhase("stmt");
              else done({ ok: false, error: "blob script did not run (blocked by CSP or syntax error)" });
            }, 120);
          };
          tryPhase("expr");
          setTimeout(() => { if (!settled) done({ ok: false, error: "blob script timed out" }); }, 15e3);
        });
        const pageArgs = ctx.quietConsole ? [code, !!ctx.wantPageState, true] : [code, !!ctx.wantPageState];
        try {
          const target = { tabId: tab.id };
          if (args.frameId !== undefined && args.frameId !== null) target.frameIds = [Number(args.frameId)];
          const results = await chrome.scripting.executeScript({
            target,
            func: pageRunner,
            args: pageArgs,
            world: "MAIN"
          });
          const raw = results?.[0]?.result;
          const pageState = raw && raw.__ccaPageState;
          const res2 = pageState ? raw.result : raw;
          const out = finish(res2);
          if (out !== null) return pageState ? { __ccaPageState: pageState, result: out } : out;
          noteError("MAIN", res2?.error);
        } catch (e) {
          noteError("MAIN", e.message);
        }
        try {
          const results = await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            func: pageRunner,
            args: pageArgs,
            world: "ISOLATED"
          });
          const raw = results?.[0]?.result;
          const pageState = raw && raw.__ccaPageState;
          const res2 = pageState ? raw.result : raw;
          const out = finish(res2);
          if (out !== null) return pageState ? { __ccaPageState: pageState, result: out } : out;
          noteError("ISOLATED", res2?.error);
        } catch (e) {
          noteError("ISOLATED", e.message);
        }
        // CSP fallback: eval was blocked. Try a blob: script (see blobRun).
        try {
          const results = await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            world: "ISOLATED",
            func: blobRun,
            args: [code]
          });
          const res2 = results?.[0]?.result;
          const out = finish(res2);
          if (out !== null) return out;
          noteError("blob", res2?.error);
        } catch (e) {
          noteError("blob", e.message);
        }
        // CSP fallback: page eval can be blocked by Content-Security-Policy.
        // CDP Runtime.evaluate runs with DevTools privileges and bypasses CSP,
        // and it never uses eval() itself, so it works even with 'unsafe-eval' disallowed.
        if (hasDebugger()) {
          const wrap = (src, stmt) => {
            const body = stmt ? `(function(){ ${src}\n })()` : `(${src}\n)`;
            return `(async () => {
              try {
                let v = ${body};
                if (v && typeof v.then === "function") v = await v;
                if (v === null || v === void 0) return { ok: true, value: null, undefined: true };
                if (typeof v === "object") {
                  try { const s = JSON.stringify(v); if (s !== void 0 && s !== "{}") return { ok: true, value: JSON.parse(s) }; } catch (e) {}
                  if (v && v.nodeType === 1) return { ok: true, value: String(v.outerHTML || v.tagName).slice(0, 4e3) };
                  return { ok: true, value: String(v) };
                }
                return { ok: true, value: v };
              } catch (e) {
                return { ok: false, error: String(e && e.message || e), syntax: e instanceof SyntaxError };
              }
            })()`;
          };
          try {
            let cdpRes = null;
            const looksLikeCsp = (r) => {
              try { return !!(r && r.exceptionDetails && /content security|unsafe-eval|evalerror|refused to evaluate/i.test(JSON.stringify(r.exceptionDetails))); } catch (e) { return false; }
            };
            await withCdp(tab.id, async (send) => {
              const evalOnce = (stmt) => send("Runtime.evaluate", { expression: wrap(code, stmt), awaitPromise: true, returnByValue: true, userGesture: true });
              const evalExpr = (expression) => send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true });
              let bypassed = false;
              const enableBypass = async () => {
                if (bypassed) return;
                bypassed = true;
                await send("Page.enable").catch(() => {});
                await send("Page.setBypassCSP", { enabled: true }).catch(() => {});
              };
              const rawToEnvelope = (result) => {
                if (!result) return null;
                if (result.subtype === "error") return { ok: false, error: result.description || "error" };
                if (result.type === "undefined") return { ok: true, value: null, undefined: true };
                if ("value" in result) {
                  const v = result.value;
                  if (v === void 0) return { ok: true, value: null, undefined: true };
                  return { ok: true, value: v };
                }
                if (result.unserializableValue) return { ok: true, value: String(result.unserializableValue) };
                return null;
              };
              try {
                for (const stmt of [false, true]) {
                  let r = await evalOnce(stmt);
                  // Runtime.evaluate normally bypasses CSP on its own. Only if it
                  // is actually refused do we briefly turn on Page.setBypassCSP,
                  // then turn it back off so heavy pages are not left with the
                  // Page domain enabled (which can blow up renderer memory).
                  if (looksLikeCsp(r)) {
                    await enableBypass();
                    r = await evalOnce(stmt);
                  }
                  if (r && r.exceptionDetails) {
                    const ex = r.exceptionDetails;
                    const desc = ex.exception && ex.exception.description;
                    const where = ex.lineNumber !== undefined ? " (line " + (ex.lineNumber + 1) + ":" + ((ex.columnNumber || 0) + 1) + ")" : "";
                    cdpRes = { ok: false, error: String(desc || ex.text || "exception") + where, syntax: /SyntaxError/.test(String(desc || "") + " " + JSON.stringify(ex)) };
                  } else if (r && r.result) {
                    cdpRes = "value" in r.result ? r.result.value : { ok: true, value: r.result.value === void 0 ? null : r.result.value, undefined: r.result.type === "undefined" };
                  } else {
                    cdpRes = { ok: false, error: "no result" };
                  }
                  if (cdpRes && (cdpRes.ok || !cdpRes.syntax)) break;
                }
                // If the code ran but produced no value (statements without a
                // trailing `return`), evaluate it as a raw block so we can send
                // back the last expression's completion value, console-style.
                if (cdpRes && cdpRes.ok && cdpRes.undefined) {
                  let cr = await evalExpr("{ " + code + "\n }");
                  if (looksLikeCsp(cr)) {
                    await enableBypass();
                    cr = await evalExpr("{ " + code + "\n }");
                  }
                  const cenv = cr && !cr.exceptionDetails ? rawToEnvelope(cr.result) : null;
                  if (cenv && cenv.ok && !cenv.undefined) cdpRes = cenv;
                }
              } finally {
                if (bypassed) {
                  await send("Page.setBypassCSP", { enabled: false }).catch(() => {});
                  await send("Page.disable").catch(() => {});
                }
              }
            });
            const out = finish(cdpRes);
            if (out !== null) return out;
            if (cdpRes && cdpRes.error && !isCspError(cdpRes.error)) {
              return { error: `run_js error: ${cdpRes.error}` };
            }
            noteError("CDP", cdpRes && cdpRes.error);
          } catch (e) {
            noteError("CDP", e.message);
          }
        }
        if (typeof chrome.tabs.executeScript === "function") {
          try {
            const results = await chrome.tabs.executeScript(tab.id, { code, runAt: "document_idle" });
            const result = results && results.length ? results[0] : null;
            if (result === void 0) return "(undefined \u2014 code ran; add 'return' to send a value)";
            return trim(typeof result === "string" ? result : JSON.stringify(result, null, 2), 3e4);
          } catch (e) {
            noteError("tabs.executeScript", e.message);
          }
        }
        if (realErrors.length) {
          return { error: "run_js error \u2014 " + realErrors.join(" | ") + " (the code ran; this is a real error, not a CSP block)" };
        }
        return { error: "run_js failed \u2014 " + errors.join(" | ") };
      }
      case "discover_state": {
        const tab = await resolveTab(args);
        return parseToolValue(await runTool("run_js", { tabId: tab.id, code: buildDiscoverStateCode(args.maxCandidates) }, ctx));
      }
      case "start_page_loop": {
        const tab = await resolveTab(args);
        const code = String(args.code || "");
        if (!code.trim()) return { error: "code is required" };
        const maxTicks = Number(args.maxTicks) || 1000;
        if (maxTicks < 50) return { error: `maxTicks must be at least 50 (got ${maxTicks}). Use a large cap and stop the loop from its own done condition.` };
        if (!args.replace) {
          const current = parseToolValue(await runTool("run_js", { tabId: tab.id, code: buildPageLoopReadCode() }, ctx));
          if (current && current.running) {
            return {
              error: "A page loop is already running in this tab. Call stop_page_loop first, or pass replace=true.",
              current: { running: current.running, ticks: current.ticks, last: current.last, elapsedMs: current.elapsedMs },
            };
          }
        }
        const balance = codeBalanceError(code);
        if (balance) return { error: `page loop code is incomplete: ${balance}` };
        const out = parseToolValue(await runTool("run_js", { tabId: tab.id, code: buildPageLoopStartCode(code, args.intervalMs, maxTicks) }, ctx));
        if (out && out.installed) activePageLoopTabs.add(tab.id);
        return out;
      }
      case "read_page_loop": {
        const tab = await resolveTab(args);
        const out = parseToolValue(await runTool("run_js", { tabId: tab.id, code: buildPageLoopReadCode() }, ctx));
        if (out && out.installed && !out.running) activePageLoopTabs.delete(tab.id);
        return out;
      }
      case "stop_page_loop": {
        const tab = await resolveTab(args);
        const out = parseToolValue(await runTool("run_js", { tabId: tab.id, code: buildPageLoopStopCode() }, ctx));
        activePageLoopTabs.delete(tab.id);
        return out;
      }
      case "sandbox_run": {
        const tab = await resolveTab(args);
        let code = String(args.code || "");
        if (args.file) {
          const got = await readToolFile(ctx, String(args.file));
          if (!got) return { error: `file not found: ${args.file}` };
          const fileCode = String(got.rec.content || "");
          code = code.trim() ? fileCode + "\n" + code : fileCode;
        }
        if (!code.trim()) return { error: "code or file is required" };
        const balance = codeBalanceError(code);
        if (balance) return { error: `sandbox code is incomplete: ${balance}. Write a smaller complete snippet; do not resend a truncated draft.`, hint: "Save long code to a file in small chunks, patch it, then run sandbox_run with file=." };
        return parseToolValue(await runTool("run_js", { tabId: tab.id, code: buildSandboxCode(code, args.args, args.timeoutMs) }, { ...(ctx || {}), quietConsole: true }));
      }
      case "create_tool": {
        let code = String(args.code || "");
        if (!code.trim() && args.file) {
          const got = await readToolFile(ctx, String(args.file));
          if (!got) return { error: `file not found: ${args.file}` };
          code = String(got.rec.content || "");
        }
        if (!code.trim()) return { error: "code or file is required" };
        const balance = codeBalanceError(code);
        if (balance) return { error: `Refusing to save incomplete tool: ${balance}` };
        const tool = await saveUserTool({
          name: args.name,
          description: args.description,
          parameters: args.parameters,
          kind: args.kind,
          code,
        });
        return {
          ok: true,
          tool: { id: tool.id, name: tool.name, description: tool.description, kind: tool.kind, parameters: tool.parameters, updatedAt: tool.updatedAt },
          next: `Call run_tool with name="${tool.name}" to use it.`,
        };
      }
      case "list_tools": {
        const tools = await listUserTools();
        return {
          count: tools.length,
          tools: tools.map((t) => ({
            id: t.id,
            name: t.name,
            description: t.description,
            kind: t.kind,
            parameters: t.parameters,
            updatedAt: t.updatedAt,
            ...(args.includeCode ? { code: t.code } : {}),
          })),
        };
      }
      case "delete_tool": {
        const removed = await deleteUserTool(String(args.name || ""));
        return { ok: removed.removed > 0, ...removed };
      }
      case "run_tool": {
        const wanted = String(args.name || "").trim().toLowerCase();
        const tools = await listUserTools();
        const tool = tools.find((t) => t.id === args.name || t.name === wanted);
        if (!tool) return { error: `Unknown tool "${args.name}". Available: ${tools.map((t) => t.name).join(", ") || "(none)"}` };
        const tabId = args.tabId !== undefined ? await resolveTabId(args.tabId) : undefined;
        return await runSavedTool(tool, args.args || {}, tabId, args.timeoutMs, ctx);
      }
      case "highlight_text": {
        const tab2 = await resolveTab(args);
        const words = (args.words || []).map(String).filter(Boolean);
        if (!words.length) return { error: "No words provided" };
        const color = args.color || "#76ff03";
        const count = await inject(
          tab2.id,
          (words2, color2) => {
            const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            const re = new RegExp("(" + words2.map(escapeRe).join("|") + ")", "g");
            const skip = /* @__PURE__ */ new Set(["SCRIPT", "STYLE", "MARK", "NOSCRIPT", "TEXTAREA", "INPUT"]);
            const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
              acceptNode(n) {
                if (!n.nodeValue || !n.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
                const p = n.parentElement;
                if (!p || skip.has(p.tagName)) return NodeFilter.FILTER_REJECT;
                if (p.closest("[data-cca-hl]")) return NodeFilter.FILTER_REJECT;
                return NodeFilter.FILTER_ACCEPT;
              }
            });
            const nodes = [];
            while (walker.nextNode()) nodes.push(walker.currentNode);
            let count2 = 0;
            for (const node of nodes) {
              const text = node.nodeValue;
              if (!re.test(text)) {
                re.lastIndex = 0;
                continue;
              }
              re.lastIndex = 0;
              const frag = document.createDocumentFragment();
              let last = 0, m;
              while ((m = re.exec(text)) !== null) {
                if (m.index > last) frag.appendChild(document.createTextNode(text.slice(last, m.index)));
                const mk = document.createElement("mark");
                mk.setAttribute("data-cca-hl", "1");
                mk.style.background = color2;
                mk.style.color = "#000";
                mk.style.padding = "0 1px";
                mk.style.borderRadius = "2px";
                mk.textContent = m[0];
                frag.appendChild(mk);
                last = m.index + m[0].length;
                count2++;
              }
              if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
              if (node.parentNode) node.parentNode.replaceChild(frag, node);
            }
            return count2;
          },
          [words, color]
        );
        return { highlighted: count, words, note: count === 0 ? "No matches found on the page." : "Applied and persisted in the DOM." };
      }
      case "inject_css": {
        const tab2 = await resolveTab(args);
        const id = args.id || "cca-css";
        const result = await inject(
          tab2.id,
          (css, id2) => {
            let el = document.getElementById(id2);
            if (!el) {
              el = document.createElement("style");
              el.id = id2;
              (document.head || document.documentElement).appendChild(el);
            }
            el.textContent = css;
            return { id: id2, bytes: css.length };
          },
          [String(args.css || ""), id]
        );
        return result;
      }
      case "remove_css": {
        const tab2 = await resolveTab(args);
        const id = args.id || "cca-css";
        return await inject(
          tab2.id,
          (id2) => {
            const el = document.getElementById(id2);
            if (el) {
              el.remove();
              return { removed: true, id: id2 };
            }
            return { removed: false, id: id2 };
          },
          [id]
        );
      }
      case "set_text": {
        const tab2 = await resolveTab(args);
        return await inject(
          tab2.id,
          (sel, text) => {
            const els = document.querySelectorAll(sel);
            for (const el of els) el.textContent = text;
            return { changed: els.length, selector: sel };
          },
          [args.selector, String(args.text ?? "")]
        );
      }
      case "set_html": {
        const tab2 = await resolveTab(args);
        return await inject(
          tab2.id,
          (sel, html) => {
            const els = document.querySelectorAll(sel);
            for (const el of els) el.innerHTML = html;
            return { changed: els.length, selector: sel };
          },
          [args.selector, String(args.html ?? "")]
        );
      }
      case "schedule_event": {
        const got = await chrome.storage.local.get(SCHEDULED_KEY);
        const events = Array.isArray(got[SCHEDULED_KEY]) ? got[SCHEDULED_KEY] : [];
        const id = args.id || ("sched_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 7));
        const idx = events.findIndex((e) => e.id === id);
        const existing = idx >= 0 ? events[idx] : {};
        const parsed = parseScheduleText(args.scheduleText || args.schedule || "");
        const type = args.type === "at" || args.type === "every" ? args.type : (parsed.type || existing.type || (args.when ? "at" : "every"));
        const intervalMinutes = Math.max(1, Number(args.intervalMinutes || parsed.intervalMinutes || existing.intervalMinutes || 5));
        const whenArg = args.when ? parseWhen(args.when) : (parsed.when || existing.when || null);
        const now = Date.now();
        const instructions = String(args.instructions ?? existing.instructions ?? "").trim();
        const event = {
          ...existing,
          id,
          title: String(args.title ?? existing.title ?? "Scheduled task").trim(),
          instructions,
          scheduleText: String(args.scheduleText ?? args.schedule ?? existing.scheduleText ?? "").trim(),
          type,
          intervalMinutes,
          when: type === "at" ? (whenArg || now + intervalMinutes * 60000) : null,
          nextRunAt: type === "at" ? (whenArg || now + intervalMinutes * 60000) : (existing.nextRunAt || now + intervalMinutes * 60000),
          enabled: args.enabled ?? existing.enabled ?? true,
          sessionId: args.sessionId ?? existing.sessionId ?? ctx.sessionId ?? null,
          createdAt: existing.createdAt || now,
          updatedAt: now,
          lastRunAt: existing.lastRunAt ?? null,
          runCount: existing.runCount ?? 0,
          skills: Array.isArray(args.skills) ? args.skills.map(String) : (args.skills === "all" ? ["all"] : (args.skills === null ? null : (existing.skills ?? null)))
        };
        if (!event.instructions) return { error: "schedule_event requires 'instructions'." };
        if (idx >= 0) events[idx] = event; else events.unshift(event);
        await chrome.storage.local.set({ [SCHEDULED_KEY]: events });
        try { chrome.runtime.sendMessage({ type: "scheduled-changed", action: "saved", name: event.title }); } catch (e) {}
        return event;
      }
      case "list_scheduled_events": {
        const got = await chrome.storage.local.get(SCHEDULED_KEY);
        return { events: Array.isArray(got[SCHEDULED_KEY]) ? got[SCHEDULED_KEY] : [] };
      }
      case "update_scheduled_event": {
        const got = await chrome.storage.local.get(SCHEDULED_KEY);
        const events = Array.isArray(got[SCHEDULED_KEY]) ? got[SCHEDULED_KEY] : [];
        const id = String(args.id || "");
        const idx = events.findIndex((e) => e.id === id);
        if (idx === -1) return { error: "scheduled event not found: " + id };
        const prev = events[idx];
        const type = args.type === "at" || args.type === "every" ? args.type : prev.type;
        const intervalMinutes = args.intervalMinutes !== undefined ? Math.max(1, Number(args.intervalMinutes)) : prev.intervalMinutes;
        let when = args.when !== undefined ? args.when : prev.when;
        if (typeof when === "string") { const t = when ? Date.parse(when) : NaN; when = Number.isNaN(t) ? null : t; }
        const nextRunAt = type === "at" ? (when || prev.nextRunAt || Date.now()) : (args.when !== undefined ? (when || Date.now()) : prev.nextRunAt);
        const event = {
          ...prev,
          id,
          title: args.title !== undefined ? String(args.title).trim() : prev.title,
          instructions: args.instructions !== undefined ? String(args.instructions).trim() : prev.instructions,
          scheduleText: args.scheduleText !== undefined ? String(args.scheduleText) : prev.scheduleText,
          type,
          intervalMinutes,
          when: type === "at" ? when : null,
          nextRunAt,
          enabled: args.enabled !== undefined ? !!args.enabled : prev.enabled,
          sessionId: args.sessionId !== undefined ? args.sessionId : prev.sessionId,
          skills: args.skills !== undefined ? (Array.isArray(args.skills) ? args.skills.map(String) : (args.skills === "all" ? ["all"] : args.skills)) : prev.skills,
          updatedAt: Date.now()
        };
        events[idx] = event;
        await chrome.storage.local.set({ [SCHEDULED_KEY]: events });
        return { updated: true, event };
      }
      case "delete_scheduled_event": {
        const got = await chrome.storage.local.get(SCHEDULED_KEY);
        const events = Array.isArray(got[SCHEDULED_KEY]) ? got[SCHEDULED_KEY] : [];
        const id = String(args.id || "");
        await chrome.storage.local.set({ [SCHEDULED_KEY]: events.filter((e) => e.id !== id) });
        return { deleted: true, id };
      }
      case "edit_page": {
        const tab2 = await resolveTab(args);
        const action = String(args.action || "").trim();
        if (!action) return { error: "edit_page requires 'action'." };
        const sel = args.selector ? String(args.selector) : "";
        if (action !== "inject_css" && !sel) return { error: "edit_page requires 'selector' unless action is inject_css." };
        const value = String(args.value ?? "");
        const name = String(args.name ?? "");
        const styleId = args.styleId || "cca-css";
        const world = args.world === "MAIN" ? "MAIN" : "ISOLATED";
        const target = { tabId: tab2.id };
        if (Array.isArray(args.frameIds) && args.frameIds.length) target.frameIds = args.frameIds.map((n) => Number(n));
        else target.allFrames = args.allFrames !== false;
        const applyEdit = (sel2, action2, value2, name2, styleId2) => {
          const out = { frameUrl: location.href, matched: 0, changed: 0 };
          if (action2 === "inject_css") {
            const id = styleId2 || "cca-css";
            let el = document.getElementById(id);
            if (!el) {
              el = document.createElement("style");
              el.id = id;
              (document.head || document.documentElement).appendChild(el);
            }
            el.textContent = value2;
            out.changed = 1;
            out.bytes = value2.length;
            return out;
          }
          const els = Array.from(document.querySelectorAll(sel2));
          out.matched = els.length;
          for (const el of els) {
            try {
              switch (action2) {
                case "set_text": el.textContent = value2; break;
                case "set_html": el.innerHTML = value2; break;
                case "append_html": el.insertAdjacentHTML("beforeend", value2); break;
                case "prepend_html": el.insertAdjacentHTML("afterbegin", value2); break;
                case "before_html": el.insertAdjacentHTML("beforebegin", value2); break;
                case "after_html": el.insertAdjacentHTML("afterend", value2); break;
                case "remove": el.remove(); break;
                case "hide": el.style.display = "none"; break;
                case "show": el.style.display = ""; break;
                case "set_attr": if (name2) { el.setAttribute(name2, value2); break; } throw new Error("set_attr requires name");
                case "remove_attr": if (name2) { el.removeAttribute(name2); break; } throw new Error("remove_attr requires name");
                case "add_class": if (value2) el.classList.add(...value2.split(/\s+/).filter(Boolean)); break;
                case "remove_class": if (value2) el.classList.remove(...value2.split(/\s+/).filter(Boolean)); break;
                case "set_style": el.style.cssText = value2; break;
                default: throw new Error("unknown action " + action2);
              }
              out.changed++;
            } catch (e) {
              out.error = e.message || String(e);
            }
          }
          return out;
        };
        try {
          const results = await chrome.scripting.executeScript({ target, func: applyEdit, args: [sel, action, value, name, styleId], world });
          const frames = (results || []).map((r, i) => ({ frameId: r.frameId, ...(r.result || {}) }));
          const changed = frames.reduce((n, f) => n + (f.changed || 0), 0);
          const matched = frames.reduce((n, f) => n + (f.matched || 0), 0);
          return { ok: true, action, tabId: tab2.id, changed, matched, frames };
        } catch (e) {
          return { ok: false, error: e.message || String(e), note: "Page may be restricted (chrome://, store, PDF) or frame inaccessible." };
        }
      }
      case "show_panel": {
        const html = String(args.html ?? "");
        if (!html.trim()) return { error: "show_panel requires 'html'." };
        let base = String(args.url || "https://example.com").trim();
        if (!/^https?:\/\//i.test(base)) base = "https://example.com";
        const tab2 = await chrome.tabs.create({ url: base, active: args.active !== false });
        await waitForTabLoad(tab2.id);
        const panelRenderer = (markup, title) => {
          const fullDocument = /^\s*(<!doctype html|<html[\s>])/i.test(markup);
          if (fullDocument) {
            document.open();
            document.write(markup);
            document.close();
          } else {
            if (title) document.title = title;
            if (!document.body) return { ok: false, error: "page has no body" };
            document.body.innerHTML = markup;
            const inert = Array.from(document.body.querySelectorAll("script"));
            for (const old of inert) {
              const s = document.createElement("script");
              for (const a of Array.from(old.attributes)) s.setAttribute(a.name, a.value);
              s.textContent = old.textContent;
              old.replaceWith(s);
            }
          }
          return { ok: true, fullDocument, title: document.title, bodyLength: document.body ? document.body.innerHTML.length : 0 };
        };
        let out = null;
        let error = null;
        try {
          const results = await chrome.scripting.executeScript({
            target: { tabId: tab2.id },
            func: panelRenderer,
            args: [html, String(args.title || "")],
            world: "MAIN"
          });
          out = results?.[0]?.result || null;
        } catch (e) {
          try {
            const results = await chrome.scripting.executeScript({
              target: { tabId: tab2.id },
              func: panelRenderer,
              args: [html, String(args.title || "")],
              world: "ISOLATED"
            });
            out = results?.[0]?.result || null;
          } catch (e2) {
            error = e2.message;
          }
        }
        if (error) return { tabId: tab2.id, url: base, error: "show_panel injection failed: " + error };
        if (out && out.ok === false) return { tabId: tab2.id, url: base, error: out.error };
        return { tabId: tab2.id, url: base, shown: true, title: out?.title || "", fullDocument: !!out?.fullDocument };
      }
      case "screenshot": {
        const tab2 = await resolveTab(args);
        const format = (args.format || "png").toLowerCase();
        const quality = args.quality || 80;
        try {
          let dataUrl = "";
          let fullPage = false;
          let scaled = false;
          let dimensions = null;
          if (args.fullPage) {
            if (!hasDebugger()) return { error: "Full-page screenshots need the Chrome debugger API; this browser only supports visible-area captures." };
            const shot = await withCdp(tab2.id, async (send) => {
              await send("Page.enable");
              const metrics = await send("Page.getLayoutMetrics");
              const size = metrics.cssContentSize || metrics.contentSize || {};
              const width = Math.max(1, Math.ceil(Number(size.width) || 0));
              const height = Math.max(1, Math.ceil(Number(size.height) || 0));
              const scale = Math.min(1, 16000 / width, 16000 / height);
              const result = await send("Page.captureScreenshot", {
                format: format === "jpeg" ? "jpeg" : "png",
                ...(format === "jpeg" ? { quality } : {}),
                captureBeyondViewport: true,
                fromSurface: true,
                clip: { x: 0, y: 0, width, height, scale }
              });
              return { data: result.data, width, height, scale };
            });
            dataUrl = `data:image/${format === "jpeg" ? "jpeg" : "png"};base64,${shot.data}`;
            fullPage = true;
            scaled = shot.scale < 1;
            dimensions = { width: shot.width, height: shot.height, scale: shot.scale };
          } else {
            dataUrl = await chrome.tabs.captureVisibleTab(tab2.windowId || null, {
              format: format === "jpeg" ? "jpeg" : "png",
              quality: format === "jpeg" ? quality : void 0
            });
          }
          const base64 = dataUrl.split(",")[1] || "";
          if (args.download) {
            const ext = format === "jpeg" ? "jpg" : "png";
            let filename = String(args.filename || `screenshot-${Date.now()}.${ext}`).replace(/[\\/:*?"<>|]+/g, "_");
            if (!/\.[a-z0-9]+$/i.test(filename)) filename += "." + ext;
            const downloadId = await chrome.downloads.download({ url: dataUrl, filename, saveAs: false });
            return {
              ok: true,
              format,
              fullPage,
              ...(dimensions || {}),
              ...(scaled ? { scaled: true } : {}),
              downloaded: true,
              downloadId,
              filename,
              base64Length: base64.length,
              note: "Screenshot saved to Downloads. Image bytes were not sent back to the model."
            };
          }
          return {
            ok: true,
            format,
            fullPage,
            ...(dimensions || {}),
            ...(scaled ? { scaled: true } : {}),
            dataUrl,
            base64Length: base64.length,
            note: "Screenshot captured. The image data is included as a data URL."
          };
        } catch (e) {
          return { error: `Screenshot failed: ${e.message}. The tab may be restricted.` };
        }
      }
      case "get_image_urls": {
        const tab2 = await resolveTab(args);
        const images = await inject(
          tab2.id,
          (sel) => {
            const results = [];
            const seen = /* @__PURE__ */ new Set();
            const imgs = sel ? document.querySelectorAll(sel) : document.querySelectorAll("img");
            for (const img of imgs) {
              const src2 = img.src || img.getAttribute("data-src") || img.getAttribute("data-lazy-src") || "";
              if (!src2 || seen.has(src2)) continue;
              seen.add(src2);
              results.push({
                src: src2,
                alt: img.alt || "",
                width: img.naturalWidth || img.width || 0,
                height: img.naturalHeight || img.height || 0,
                title: img.title || ""
              });
            }
            for (const pic of document.querySelectorAll("picture")) {
              for (const src2 of pic.querySelectorAll("source")) {
                const url = src2.srcset || src2.src || "";
                if (url && !seen.has(url)) {
                  seen.add(url);
                  results.push({ src: url, alt: "", width: 0, height: 0, title: "picture source" });
                }
              }
            }
            return results.slice(0, 50);
          },
          [args.selector || null]
        );
        return { count: images ? images.length : 0, images: images || [] };
      }
      case "capture_image": {
        const url = String(args.url || "");
        if (!url) return { error: "url is required" };
        try {
          const res2 = await fetch(url, { credentials: "include" });
          if (!res2.ok) return { error: `Image fetch returned ${res2.status}` };
          const contentType = res2.headers.get("content-type") || "image/png";
          if (!/^image\//i.test(contentType)) {
            let preview = "";
            try { preview = (await res2.text()).slice(0, 800); } catch (e) {}
            return {
              ok: false,
              error: `URL is not an image (content-type ${contentType}). Use fetch_url or read_page for HTML/text.`,
              url,
              contentType,
              preview
            };
          }
          const buf = await res2.arrayBuffer();
          const bytes = new Uint8Array(buf);
          let binary = "";
          for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
          const b64 = btoa(binary);
          const dataUrl = `data:${contentType};base64,${b64}`;
          return {
            ok: true,
            url,
            contentType,
            bytes: bytes.length,
            dataUrl,
            note: "Image fetched. The image data is included as a data URL for visual analysis."
          };
        } catch (e) {
          return { error: `Image fetch failed: ${e.message}` };
        }
      }
      case "download_video": {
        const tab2 = await resolveTab(args);
        const filename = String(args.filename || "video.mp4");
        const scanResult = await inject(
          tab2.id,
          (sel) => {
            const urls = [];
            const videos = sel ? document.querySelectorAll(sel) : document.querySelectorAll("video");
            for (const v2 of videos) {
              if (v2.src) urls.push({ type: "video-src", url: v2.src });
              for (const s of v2.querySelectorAll("source")) {
                if (s.src) urls.push({ type: "source", url: s.src });
              }
            }
            const html = document.documentElement.innerHTML;
            const patterns = [
              /https?:\/\/[^"'\s]+\.mp4[^"'\s]*/g,
              /https?:\/\/[^"'\s]+\.webm[^"'\s]*/g,
              /https?:\/\/[^"'\s]+\.m3u8[^"'\s]*/g,
              /https?:\/\/[^"'\s]*googlevideo\.com[^"'\s]*/g
            ];
            for (const p of patterns) {
              let m;
              while ((m = p.exec(html)) !== null) {
                const url = m[0].replace(/\\u0026/g, "&");
                if (!urls.some((u) => u.url === url)) urls.push({ type: "html-pattern", url });
              }
            }
            return urls.slice(0, 10);
          },
          [args.selector || null]
        );
        if (!scanResult || !scanResult.length) {
          return { error: "No video URLs found on the page. The site may use adaptive streaming (SABR/DASH) which prevents direct download." };
        }
        const videoUrl = scanResult[0].url;
        try {
          const res2 = await fetch(videoUrl, { credentials: "include" });
          if (!res2.ok) return { error: `Video fetch returned ${res2.status}. The URL may be expired or require authentication.` };
          const buf = await res2.arrayBuffer();
          const bytes = new Uint8Array(buf);
          if (bytes.length < 1e3) return { error: "Downloaded file too small \u2014 likely not a valid video. The site may use adaptive streaming." };
          let binary = "";
          for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
          const b64 = btoa(binary);
          const tab3 = await resolveTab(args);
          const result = await inject(
            tab3.id,
            (b642, filename2) => {
              try {
                const bytes2 = Uint8Array.from(atob(b642), (c) => c.charCodeAt(0));
                const blob = new Blob([bytes2], { type: "video/mp4" });
                const url = URL.createObjectURL(blob);
                const a = document.createElement("a");
                a.href = url;
                a.download = filename2;
                document.body.appendChild(a);
                a.click();
                a.remove();
                URL.revokeObjectURL(url);
                return { ok: true, filename: filename2, bytes: bytes2.length };
              } catch (e) {
                return { ok: false, error: String(e && e.message ? e.message : e) };
              }
            },
            [b64, filename]
          );
          if (result && result.ok === false) return { error: "Video download failed: " + result.error };
          return { ...result, source: scanResult[0].type, url: videoUrl.slice(0, 100) };
        } catch (e) {
          return { error: `Video download failed: ${e.message}` };
        }
      }
      case "remove_elements": {
        const tab2 = await resolveTab(args);
        return await inject(
          tab2.id,
          (sel) => {
            const els = document.querySelectorAll(sel);
            let n = 0;
            for (const el of els) {
              el.remove();
              n++;
            }
            return { removed: n, selector: sel };
          },
          [args.selector]
        );
      }
      case "remove_highlights": {
        const tab2 = await resolveTab(args);
        const removed = await inject(
          tab2.id,
          () => {
            const marks = document.querySelectorAll("mark[data-cca-hl]");
            for (const m of marks) {
              const parent = m.parentNode;
              if (!parent) continue;
              parent.replaceChild(document.createTextNode(m.textContent), m);
            }
            if (marks.length) document.body.normalize();
            return marks.length;
          },
          []
        );
        return { removed };
      }
      case "navigate": {
        let url = String(args.url || "");
        if (!url) return { error: "url is required" };
        if (!/^[a-z]+:\/\//i.test(url) && !url.startsWith("about:")) url = "https://" + url;
        const tab2 = await resolveTab(args);
        await chrome.tabs.update(tab2.id, { url });
        return { tabId: tab2.id, url };
      }
      case "go_back": {
        const tab2 = await resolveTab(args);
        await chrome.tabs.goBack(tab2.id);
        return { tabId: tab2.id, action: "back" };
      }
      case "go_forward": {
        const tab2 = await resolveTab(args);
        await chrome.tabs.goForward(tab2.id);
        return { tabId: tab2.id, action: "forward" };
      }
      case "reload": {
        const tab2 = await resolveTab(args);
        await chrome.tabs.reload(tab2.id, { bypassCache: !!args.bypassCache });
        return { tabId: tab2.id, action: "reload" };
      }
      case "hover": {
        const tab2 = await resolveTab(args);
        if (args.selector && args.force !== true) {
          const act = await waitForActionable(tab2.id, { selector: args.selector, index: args.index || 0 }, { timeoutMs: Math.max(0, Math.min(Number(args.timeoutMs ?? 2000), 10000)) });
          const actErr = act && act.state === "ok" ? actionableError("hover target", act) : null;
          if (actErr) return { error: `${actErr}. Pass force:true to hover anyway.`, actionable: act };
        }
        if (hasDebugger()) {
          try {
            const rect = await inject(
              tab2.id,
              (sel, idx) => {
                const els = document.querySelectorAll(sel);
                const el = els[idx || 0];
                if (!el) return { error: `No element matches ${sel} at index ${idx || 0} (found ${els.length})` };
                el.scrollIntoView({ block: "center" });
                const r = el.getBoundingClientRect();
                return { left: r.left, top: r.top, width: r.width, height: r.height, matches: els.length };
              },
              [args.selector, args.index || 0]
            );
            if (rect && !rect.error) {
              const x = rect.left + rect.width / 2;
              const y = rect.top + rect.height / 2;
              await withCdp(tab2.id, async (send) => {
                await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
              });
              return { hovered: args.selector, index: args.index || 0, trusted: true };
            }
          } catch (e) {
          }
        }
        return await inject(
          tab2.id,
          (sel, idx) => {
            const els = document.querySelectorAll(sel);
            const el = els[idx || 0];
            if (!el) return { error: `No element matches ${sel} at index ${idx || 0} (found ${els.length})` };
            const r = el.getBoundingClientRect();
            const opts = { bubbles: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
            for (const type of ["mouseover", "mouseenter", "mousemove"]) {
              el.dispatchEvent(new MouseEvent(type, opts));
            }
            return { hovered: sel, index: idx || 0 };
          },
          [args.selector, args.index || 0]
        );
      }
      case "drag": {
        const tab2 = await resolveTab(args);
        // Be forgiving about how the model encodes an endpoint. It often sends
        // a bare selector string or [x, y] array instead of the documented
        // {selector} / {x, y} object.
        const parseEndpointString = (s) => {
          const t = String(s).trim();
          if (!t) return {};
          if (/^[\[{]/.test(t)) {
            try {
              const j = JSON.parse(t);
              if (Array.isArray(j)) return { x: Number(j[0]), y: Number(j[1]) };
              if (j && typeof j === "object") return j;
            } catch (e) {}
          }
          const xy = t.match(/x\s*:\s*(-?[\d.]+)[\s,;]+y\s*:\s*(-?[\d.]+)/);
          if (xy) return { x: Number(xy[1]), y: Number(xy[2]) };
          const sel = t.match(/selector\s*:\s*(['"`])(.*?)\1/);
          if (sel) {
            const idx = t.match(/index\s*:\s*(\d+)/);
            return { selector: sel[2], index: idx ? Number(idx[1]) : 0 };
          }
          const nums = t.match(/^\s*\[?\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*\]?\s*$/);
          if (nums) return { x: Number(nums[1]), y: Number(nums[2]) };
          return { selector: t };
        };
        const normEndpoint = (ep) => {
          if (typeof ep === "string") return parseEndpointString(ep);
          if (Array.isArray(ep)) return { x: Number(ep[0]), y: Number(ep[1]) };
          if (ep && typeof ep === "object") {
            if (ep.selector == null && typeof ep.css === "string") return { ...ep, selector: ep.css };
            if (typeof ep.selector === "string" && /^[\[{]/.test(ep.selector.trim())) return parseEndpointString(ep.selector);
            return ep;
          }
          return {};
        };
        const fromSpec = normEndpoint(args.from);
        const toSpec = normEndpoint(args.to);
        const steps = Math.max(1, Math.min(60, Number(args.steps || 12)));
        const holdMs = Math.max(0, Math.min(2e3, Number(args.holdMs ?? 100)));
        const moveDelay = Math.max(5, Math.min(200, Number(args.moveDelayMs ?? 20)));
        const settleMs = Math.max(0, Math.min(2e3, Number(args.settleMs ?? 120)));
        const timeoutMs = Math.max(0, Math.min(Number(args.timeoutMs ?? 2000), 10000));
        const force = args.force === true;
        const mode = args.mode || "auto";
        // Playwright-style actionability: visible, stable, enabled, not covered.
        let fromInfo = null;
        let toInfo = null;
        if (fromSpec.selector) fromInfo = await waitForActionable(tab2.id, fromSpec, { scroll: args.scroll !== false, timeoutMs });
        if (toSpec.selector) toInfo = await waitForActionable(tab2.id, toSpec, { scroll: args.scroll !== false, timeoutMs });
        const infoError = (label, info) => {
          if (!info || info.state === "missing") return null;
          if (info.state !== "ok") return `${label}: ${info.state}`;
          if (!info.visible) return `${label}: not visible`;
          if (!info.enabled) return `${label}: disabled`;
          if (info.covered) return `${label}: covered by <${info.hitTag}> at (${Math.round(info.x)}, ${Math.round(info.y)})`;
          return null;
        };
        const fromErr = infoError("from", fromInfo);
        const toErr = infoError("to", toInfo);
        if (!force && (fromErr || toErr)) {
          return { error: `Drag blocked by actionability check: ${fromErr || toErr}. Pass force:true to try anyway.`, from: fromInfo, to: toInfo };
        }
        let fromPt = fromInfo && fromInfo.state === "ok" ? { x: fromInfo.x, y: fromInfo.y } : null;
        let toPt = toInfo && toInfo.state === "ok" ? { x: toInfo.x, y: toInfo.y } : null;
        if (!fromPt) fromPt = await resolvePoint(tab2.id, fromSpec, { scroll: args.scroll !== false });
        if (!toPt) toPt = await resolvePoint(tab2.id, toSpec, { scroll: args.scroll !== false });
        if (!fromPt || !toPt) {
          return {
            error:
              "Could not resolve from/to points for drag. Pass each endpoint as {x, y} viewport coordinates or {selector, index}. " +
              "If the target is a canvas or sits under an overlay, try run_js to draw/dispatch events, or remove the overlay first.",
            from: fromInfo,
            to: toInfo,
          };
        }
        // HTML5 drag-and-drop synthesis (Playwright-style) when the source is draggable.
        const html5 = mode === "html5" || (mode === "auto" && fromInfo && fromInfo.draggable);
        if (html5 && fromSpec.selector) {
          const res = await inject(
            tab2.id,
            (fromSel, fromIdx, toSel, toIdx, toX, toY) => {
              const src = document.querySelectorAll(fromSel)[fromIdx || 0];
              let tgt = toSel ? document.querySelectorAll(toSel)[toIdx || 0] : null;
              if (!tgt) tgt = document.elementFromPoint(toX, toY);
              if (!src || !tgt) return { ok: false, error: "missing source or target element" };
              const dt = new DataTransfer();
              const fire = (target, type) => {
                try {
                  return target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, composed: true, dataTransfer: dt }));
                } catch (e) {
                  return false;
                }
              };
              fire(src, "dragstart");
              fire(tgt, "dragenter");
              const overAllowed = fire(tgt, "dragover");
              const dropAllowed = fire(tgt, "drop");
              fire(src, "dragend");
              return { ok: true, overAllowed, dropAllowed, sourceTag: src.tagName, targetTag: tgt.tagName };
            },
            [fromSpec.selector, fromSpec.index || 0, toSpec.selector || null, toSpec.index || 0, toPt.x, toPt.y]
          );
          await new Promise((r) => setTimeout(r, 200));
          return { dragged: true, mode: "html5", from: fromPt, to: toPt, result: res };
        }
        const points = { from: fromPt, to: toPt, steps, holdMs, moveDelay };
        if (!hasDebugger()) {
          const res = await inject(
            tab2.id,
            (fx, fy, tx, ty, nsteps) => {
              const el = document.elementFromPoint(fx, fy);
              if (!el) return { ok: false, error: "no element at from point" };
              const opts = (x, y, buttons) => ({ bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, button: 0, buttons });
              el.dispatchEvent(new MouseEvent("mousedown", opts(fx, fy, 1)));
              for (let i = 1; i <= nsteps; i++) {
                const t = i / nsteps;
                const x = fx + (tx - fx) * t;
                const y = fy + (ty - fy) * t;
                (document.elementFromPoint(x, y) || el).dispatchEvent(new MouseEvent("mousemove", opts(x, y, 1)));
              }
              const drop = document.elementFromPoint(tx, ty) || el;
              drop.dispatchEvent(new MouseEvent("mouseup", opts(tx, ty, 0)));
              return { ok: true, sourceTag: el.tagName, targetTag: drop.tagName };
            },
            [fromPt.x, fromPt.y, toPt.x, toPt.y, steps]
          );
          await new Promise((r) => setTimeout(r, 200));
          return Object.assign({ dragged: true, mode: "mouse-synthetic", result: res }, points);
        }
        await withCdp(tab2.id, async (send) => {
          if (settleMs) await new Promise((r) => setTimeout(r, settleMs));
          const ev = (type, x, y, extra = {}) => send("Input.dispatchMouseEvent", { type, x, y, pointerType: "mouse", ...extra });
          await ev("mouseMoved", fromPt.x, fromPt.y);
          await new Promise((r) => setTimeout(r, 50));
          await ev("mousePressed", fromPt.x, fromPt.y, { button: "left", buttons: 1, clickCount: 1 });
          if (holdMs) await new Promise((r) => setTimeout(r, holdMs));
          // Small nudge to exceed drag thresholds (chessboard.js/jQuery UI).
          const dx = toPt.x - fromPt.x;
          const dy = toPt.y - fromPt.y;
          const dist = Math.hypot(dx, dy) || 1;
          const nudge = Math.min(4, dist / 4);
          await ev("mouseMoved", fromPt.x + (dx / dist) * nudge, fromPt.y + (dy / dist) * nudge, { button: "left", buttons: 1 });
          await new Promise((r) => setTimeout(r, 40));
          for (let i = 1; i <= steps; i++) {
            const t = i / steps;
            await ev("mouseMoved", fromPt.x + dx * t, fromPt.y + dy * t, { button: "left", buttons: 1 });
            await new Promise((r) => setTimeout(r, moveDelay));
          }
          await ev("mouseMoved", toPt.x, toPt.y, { button: "left", buttons: 1 });
          await new Promise((r) => setTimeout(r, 80));
          await ev("mouseReleased", toPt.x, toPt.y, { button: "left", buttons: 0, clickCount: 1 });
          await ev("mouseMoved", toPt.x, toPt.y);
        });
        await new Promise((r) => setTimeout(r, 200));
        return Object.assign({ dragged: true, mode: "mouse-cdp" }, points);
      }
      case "inspect_elements": {
        const tab2 = await resolveTab(args);
        const baseSel = String(args.selector || "button, input, textarea, [role=button], a, div[contenteditable], select, [role=textbox], canvas");
        const max = Math.min(args.max || 40, 120);
        const inspectWith = async (sel) => await inject(
          tab2.id,
          (sel2, max2) => {
            const els = Array.from(document.querySelectorAll(sel2));
            const out = [];
            for (let i = 0; i < Math.min(els.length, max2); i++) {
              const el = els[i];
              const r = el.getBoundingClientRect();
              const text = (el.innerText || el.textContent || el.value || el.placeholder || "").replace(/\s+/g, " ").trim().slice(0, 80);
              const classes = Array.from(el.classList || []).slice(0, 4).join(" ");
              const attrs = {};
              for (const a of ["id", "name", "type", "aria-label", "placeholder", "data-testid", "href", "src"]) {
                const v2 = el.getAttribute(a);
                if (v2) attrs[a] = v2.slice(0, 60);
              }
              let visible = r.width > 0 && r.height > 0;
              let st = null;
              try { st = el.ownerDocument && el.ownerDocument.defaultView ? el.ownerDocument.defaultView.getComputedStyle(el) : null; } catch (e) {}
              if (visible && st && (st.display === "none" || st.visibility === "hidden" || parseFloat(st.opacity || "1") === 0)) visible = false;
              if (visible && typeof el.checkVisibility === "function") {
                try { if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) visible = false; } catch (e) {}
              }
              if (visible) {
                try { if (el.closest('[aria-hidden="true"],[inert]')) visible = false; } catch (e) {}
              }
              const aboveViewport = r.bottom < -4;
              const onscreen = visible && !aboveViewport && r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth;
              const editable = !!el.isContentEditable || el.tagName === "TEXTAREA" || el.tagName === "INPUT" || el.tagName === "SELECT";
              out.push({
                index: i,
                tag: el.tagName,
                visible,
                onscreen,
                aboveViewport,
                editable,
                classes,
                text,
                x: Math.round(r.left + r.width / 2),
                y: Math.round(r.top + r.height / 2),
                w: Math.round(r.width),
                h: Math.round(r.height),
                attrs
              });
            }
            // Show live (onscreen/visible) elements first, but keep each element's
            // real DOM index so click/fill with that index still targets it.
            out.sort((a, b) => (b.onscreen ? 1 : 0) - (a.onscreen ? 1 : 0) || (b.visible ? 1 : 0) - (a.visible ? 1 : 0) || a.index - b.index);
            const grids = [];
            try {
              const viewW = window.innerWidth || 0, viewH = window.innerHeight || 0;
              const cssPath = (node) => {
                const parts = [];
                let cur = node;
                while (cur && cur.nodeType === 1) {
                  if (cur === document.body) { parts.unshift("body"); break; }
                  if (cur === document.documentElement) break;
                  if (cur.id && !/[^A-Za-z0-9_-]/.test(cur.id)) { parts.unshift("#" + cur.id); break; }
                  let n = 1, sib = cur;
                  while ((sib = sib.previousElementSibling)) if (sib.tagName === cur.tagName) n++;
                  parts.unshift(cur.tagName.toLowerCase() + ":nth-of-type(" + n + ")");
                  cur = cur.parentElement;
                }
                return parts.join(" > ");
              };
              const uniqPos = (vals) => {
                const sorted = vals.slice().sort((a, b) => a - b);
                const res = [];
                for (const v of sorted) if (!res.length || Math.abs(v - res[res.length - 1]) > 3) res.push(v);
                return res;
              };
              const near = (arr, v) => {
                let bi = 0, bd = Infinity;
                for (let i = 0; i < arr.length; i++) { const d = Math.abs(arr[i] - v); if (d < bd) { bd = d; bi = i; } }
                return bi;
              };
              const parents = new Set();
              const cand = document.querySelectorAll("div, ul, ol, tbody, table, section, form, nav, [role=grid], [role=listbox], [role=group]");
              for (const c of cand) {
                if (c.parentElement && c.parentElement.children.length >= 4 && c.parentElement.children.length <= 400) parents.add(c.parentElement);
                if (c.children.length >= 4 && c.children.length <= 400) parents.add(c);
              }
              for (const par of parents) {
                const pr = par.getBoundingClientRect();
                if (!(pr.width > 0 && pr.height > 0)) continue;
                if (pr.bottom <= 0 || pr.right <= 0 || pr.top >= viewH || pr.left >= viewW) continue;
                const kids = Array.from(par.children);
                const buckets = [];
                for (const kid of kids) {
                  const r = kid.getBoundingClientRect();
                  if (!(r.width >= 8 && r.height >= 8 && r.width <= 500 && r.height <= 500)) continue;
                  let b = null;
                  for (const bb of buckets) if (Math.abs(bb.w - r.width) <= 2 && Math.abs(bb.h - r.height) <= 2) { b = bb; break; }
                  if (!b) { b = { w: r.width, h: r.height, cells: [] }; buckets.push(b); }
                  b.cells.push({ el: kid, r });
                }
                let bestBucket = null;
                for (const b of buckets) if (b.cells.length >= 4 && (!bestBucket || b.cells.length > bestBucket.cells.length)) bestBucket = b;
                if (!bestBucket) continue;
                const xs = uniqPos(bestBucket.cells.map((c) => c.r.left + c.r.width / 2));
                const ys = uniqPos(bestBucket.cells.map((c) => c.r.top + c.r.height / 2));
                if (xs.length < 2 || ys.length < 2 || xs.length * ys.length !== bestBucket.cells.length) continue;
                const rows = [];
                for (const c of bestBucket.cells) {
                  const row = near(ys, c.r.top + c.r.height / 2);
                  const col = near(xs, c.r.left + c.r.width / 2);
                  const el = c.el;
                  const item = {
                    index: kids.indexOf(el),
                    boardIndex: row * xs.length + col,
                    row,
                    col,
                    x: Math.round(c.r.left + c.r.width / 2),
                    y: Math.round(c.r.top + c.r.height / 2)
                  };
                  if (ys.length === 8 && xs.length === 8) item.square = "abcdefgh"[col] + (8 - row);
                  const txt = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 24);
                  if (txt) item.text = txt;
                  const label = el.getAttribute && (el.getAttribute("aria-label") || el.getAttribute("title"));
                  if (label) item.label = label.slice(0, 40);
                  const im = el.tagName === "IMG" ? el : (el.querySelector ? el.querySelector("img") : null);
                  if (im) {
                    const src = im.getAttribute("src") || "";
                    if (src) item.img = src.slice(0, 120);
                    const alt = im.getAttribute("alt") || "";
                    if (alt) item.alt = alt.slice(0, 40);
                  }
                  const inp = el.matches && el.matches("input, textarea, select") ? el : (el.querySelector ? el.querySelector("input, textarea, select") : null);
                  if (inp) {
                    const ty = inp.getAttribute("type");
                    if (ty) item.inputType = ty;
                    if (inp.value) item.value = String(inp.value).slice(0, 30);
                  }
                  rows.push(item);
                }
                rows.sort((a, b) => a.row - b.row || a.col - b.col);
                const parentPath = cssPath(par);
                if (!parentPath) continue;
                const grid = {
                  selector: parentPath + " > *",
                  rows: ys.length,
                  cols: xs.length,
                  count: rows.length,
                  cellW: Math.round(bestBucket.w),
                  cellH: Math.round(bestBucket.h),
                  cells: rows.slice(0, 81),
                  clickHint: "To click a cell use click {x: cell.x, y: cell.y} (simplest), or click {selector: <this grid.selector>, index: <cell.index>} keeping the trailing ' > *'. Never pass boardIndex as click index: cell.index is the DOM child index for click, while cell.boardIndex = row*cols+col matches row-major board/state arrays (selected.options, board[]). 8x8 cells also have square (e.g. e2)."
                };
                if (rows.length > 81) grid.cellsTruncated = rows.length - 81;
                grids.push(grid);
              }
              grids.sort((a, b) => b.count - a.count);
              if (grids.length > 6) grids.length = 6;
            } catch (e) {}
            const payload = { selector: sel2, count: els.length, shown: out.length, elements: out };
            if (grids.length) payload.grids = grids;
            return payload;
          },
          [sel, max]
        );
        const res = await inspectWith(baseSel);
        if (!args.selector && res && Array.isArray(res.elements) && !res.elements.some((e) => e.visible)) {
          const res2 = await inspectWith(baseSel + ", canvas, [title], [class*=tool], [class*=button], [class*=btn], [class*=item], [class*=icon], [onclick]");
          if (res2 && Array.isArray(res2.elements) && res2.elements.some((e) => e.visible)) {
            res2.note = "The default selector matched nothing visible, so an expanded selector was used.";
            return res2;
          }
        }
        return res;
      }
      case "wait_for_response": {
        const tab2 = await resolveTab(args);
        const timeoutMs = Math.min(args.timeoutMs || 6e4, 3e5);
        const pollMs = Math.min(args.pollMs || 1500, 5e3);
        const stableMs = Math.min(args.stableMs || 2e3, 1e4);
        const start = Date.now();
        let lastText = "";
        let stableSince = 0;
        const endText = await inject(
          tab2.id,
          (maxChars) => {
            return (document.body.innerText || document.body.textContent || "").slice(0, maxChars);
          },
          [4e4]
        );
        lastText = endText || "";
        stableSince = Date.now();
        while (Date.now() - start < timeoutMs) {
          await new Promise((r) => setTimeout(r, pollMs));
          const cur = await inject(
            tab2.id,
            (maxChars) => {
              return (document.body.innerText || document.body.textContent || "").slice(0, maxChars);
            },
            [4e4]
          );
          const t = cur || "";
          if (t !== lastText) {
            lastText = t;
            stableSince = Date.now();
          } else if (Date.now() - stableSince >= stableMs) {
            break;
          }
        }
        return {
          waitedMs: Date.now() - start,
          text: lastText.slice(0, 4e4),
          changed: lastText !== (endText || "")
        };
      }
      case "press_key": {
        const tab2 = await resolveTab(args);
        if (args.selector) {
          try { await waitForActionable(tab2.id, { selector: args.selector, index: args.index || 0 }, { timeoutMs: Math.max(0, Math.min(Number(args.timeoutMs ?? 1000), 10000)), requireHit: false }); } catch (e) {}
        }
        const rawKey = String(args.key || "");
        const KEY_CODES = {
          Enter: 13,
          Return: 13,
          Space: 32,
          " ": 32,
          ArrowLeft: 37,
          Left: 37,
          ArrowUp: 38,
          Up: 38,
          ArrowRight: 39,
          Right: 39,
          ArrowDown: 40,
          Down: 40,
          Backspace: 8,
          Tab: 9,
          Escape: 27,
          Esc: 27,
          Shift: 16,
          Control: 17,
          Ctrl: 17,
          Alt: 18,
          Delete: 46,
          Insert: 45,
          Home: 36,
          End: 35,
          PageUp: 33,
          PageDown: 34
        };
        const codeNum = KEY_CODES[rawKey] || KEY_CODES[rawKey.toLowerCase()] || (rawKey.length === 1 ? rawKey.toUpperCase().charCodeAt(0) : 0);
        const codeStr = rawKey.length === 1 ? "Key" + rawKey.toUpperCase() : rawKey;
        if (hasDebugger()) {
          try {
            await ensureTabFocused(tab2);
            await ensureInstrumented(tab2.id);
            let targetInFrame = await findInputTarget(tab2.id, args.selector, args.index || 0);
            let startedGame = false;
            if (!targetInFrame) {
              const startBtn = await findStartButton(tab2.id);
              if (startBtn) {
                await cdpClick(tab2.id, startBtn.x, startBtn.y);
                startedGame = true;
                targetInFrame = await waitForInputTarget(tab2.id, 2e4);
              }
            }
            if (targetInFrame) {
              const tag = String(targetInFrame.tag || "").toUpperCase();
              const isTextField = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
              if (isTextField && args.selector) {
                await focusInFrame(tab2.id, targetInFrame.frameId, args.selector);
              } else if (args.selector && tag !== "CANVAS") {
                await focusInFrame(tab2.id, targetInFrame.frameId, args.selector);
                const focused = await targetHasFocus(tab2.id, targetInFrame);
                targetInFrame.focused = focused;
              } else {
                const focused = await ensureTargetFocused(tab2.id, targetInFrame);
                targetInFrame.focused = focused;
              }
            }
            const holdMs = Math.max(0, Math.min(2e3, Number(args.holdMs ?? 120)));
            await withCdp(tab2.id, async (send) => {
              await send("Input.dispatchKeyEvent", {
                type: "keyDown",
                key: rawKey,
                code: codeStr,
                windowsVirtualKeyCode: codeNum,
                nativeVirtualKeyCode: codeNum,
                text: rawKey.length === 1 ? rawKey : rawKey === "Enter" ? "\r" : void 0
              });
              if (rawKey.length === 1) {
                await send("Input.dispatchKeyEvent", {
                  type: "char",
                  text: rawKey,
                  key: rawKey,
                  code: codeStr,
                  windowsVirtualKeyCode: codeNum,
                  nativeVirtualKeyCode: codeNum
                });
              }
              if (holdMs) await new Promise((r) => setTimeout(r, holdMs));
              await send("Input.dispatchKeyEvent", {
                type: "keyUp",
                key: rawKey,
                code: codeStr,
                windowsVirtualKeyCode: codeNum,
                nativeVirtualKeyCode: codeNum
              });
            });
            await new Promise((r) => setTimeout(r, 250));
            const received = await readLastEvent(tab2.id);
            return {
              pressed: args.key,
              keyCode: codeNum,
              trusted: true,
              delivered: !!received && received.keyCode === codeNum,
              received: received || null,
              startedGame,
              focused: targetInFrame ? !!targetInFrame.focused : false,
              target: targetInFrame ? String(targetInFrame.tag || "") + (targetInFrame.id ? "#" + targetInFrame.id : "") : null
            };
          } catch (e) {
          }
        }
        return await inject(
          tab2.id,
          async (key, sel, holdMs) => {
            const KEY_CODES2 = {
              Enter: 13,
              Return: 13,
              Space: 32,
              " ": 32,
              ArrowLeft: 37,
              Left: 37,
              ArrowUp: 38,
              Up: 38,
              ArrowRight: 39,
              Right: 39,
              ArrowDown: 40,
              Down: 40,
              Backspace: 8,
              Tab: 9,
              Escape: 27,
              Esc: 27,
              Shift: 16,
              Control: 17,
              Ctrl: 17,
              Alt: 18,
              Delete: 46,
              Insert: 45,
              Home: 36,
              End: 35,
              PageUp: 33,
              PageDown: 34
            };
            let target = null;
            if (sel) target = document.querySelector(sel);
            if (!target) {
              const candidates = [
                "canvas",
                "#emulator-container canvas",
                "#canvas",
                "canvas.emulator",
                "iframe"
              ];
              for (const c of candidates) {
                const el = document.querySelector(c);
                if (el) {
                  target = el;
                  break;
                }
              }
            }
            if (!target) target = document.activeElement || document.body;
            if (!target) return { error: "No target element found" };
            if (target.focus) {
              try {
                target.focus();
              } catch (e) {
              }
            }
            const raw = String(key || "");
            const code2 = KEY_CODES2[raw] || KEY_CODES2[raw.toLowerCase()] || (raw.length === 1 ? raw.toUpperCase().charCodeAt(0) : 0);
            const hold = Math.max(0, Math.min(2e3, Number(holdMs ?? 120)));
            const init = {
              key: raw.length === 1 ? raw : raw,
              code: raw.length === 1 ? "Key" + raw.toUpperCase() : raw,
              keyCode: code2,
              which: code2,
              charCode: raw.length === 1 ? raw.charCodeAt(0) : 0,
              bubbles: true,
              cancelable: true
            };
            target.dispatchEvent(new KeyboardEvent("keydown", init));
            target.dispatchEvent(new KeyboardEvent("keypress", init));
            await new Promise((r) => setTimeout(r, hold));
            target.dispatchEvent(new KeyboardEvent("keyup", init));
            try {
              window.dispatchEvent(new KeyboardEvent("keydown", init));
            } catch (e) {
            }
            try {
              document.dispatchEvent(new KeyboardEvent("keydown", init));
            } catch (e) {
            }
            return { pressed: key, target: target.tagName + (target.id ? "#" + target.id : ""), keyCode: code2 };
          },
          [String(args.key || ""), args.selector || null, Math.max(0, Math.min(2e3, Number(args.holdMs ?? 120)))]
        );
      }
      case "select_option": {
        const tab2 = await resolveTab(args);
        return await inject(
          tab2.id,
          (sel, val) => {
            const el = document.querySelector(sel);
            if (!el) return { error: `No element matches ${sel}` };
            if (el.tagName !== "SELECT") return { error: `${sel} is not a <select>` };
            let found = false;
            for (const opt of el.options) {
              if (opt.value === val || opt.textContent.trim() === val) {
                el.value = opt.value;
                found = true;
                break;
              }
            }
            if (!found) return { error: `Option "${val}" not found` };
            el.dispatchEvent(new Event("input", { bubbles: true }));
            el.dispatchEvent(new Event("change", { bubbles: true }));
            return { selected: el.value, selector: sel };
          },
          [args.selector, String(args.value ?? "")]
        );
      }
      case "get_html": {
        const tab2 = await resolveTab(args);
        const html = await inject(
          tab2.id,
          (sel) => {
            const el = sel ? document.querySelector(sel) : document.documentElement;
            return el ? el.outerHTML : null;
          },
          [args.selector || null]
        );
        if (html == null) return { error: args.selector ? `No element matches ${args.selector}` : "No document" };
        return trim(html, 3e4);
      }
      case "fetch_url": {
        const res2 = await fetch(args.url, {
          method: args.method || "GET",
          headers: args.headers || {},
          body: args.body != null ? args.body : void 0,
          credentials: "include"
        });
        const text = await res2.text();
        return {
          status: res2.status,
          ok: res2.ok,
          contentType: res2.headers.get("content-type") || "",
          body: trim(text, 3e4)
        };
      }
      case "list_file_inputs": {
        const tab2 = await resolveTab(args);
        const sel = args.selector || 'input[type="file"]';
        return await inject(tab2.id, (sel2) => {
          return Array.from(document.querySelectorAll(sel2)).map((el, index) => {
            const r = el.getBoundingClientRect();
            return {
              index, selector: sel2, tag: el.tagName, id: el.id || "", name: el.getAttribute("name") || "",
              accept: el.getAttribute("accept") || "", multiple: !!el.multiple, disabled: !!el.disabled,
              x: r.left + r.width / 2, y: r.top + r.height / 2, width: r.width, height: r.height,
              files: Array.from(el.files || []).map((f) => ({ name: f.name, size: f.size, type: f.type }))
            };
          });
        }, [sel]);
      }
      case "upload_file": {
        if (args.sessionFile) {
          const sid = ctx.sessionId || (await activeSession())?.id;
          let rec = await readAgentFile(sid, String(args.sessionFile));
          if (!rec) rec = await readAgentFile("global", String(args.sessionFile));
          if (!rec) return { error: `session file not found: ${args.sessionFile}` };
          const content = String(rec.content || "");
          args = {
            ...args,
            fileName: args.fileName || String(rec.name || "upload").split("/").pop(),
            mimeType: args.mimeType || rec.contentType || "application/octet-stream"
          };
          if (/^data:/i.test(content)) args.dataUrl = content;
          else args.text = content;
        }
        const tab2 = await resolveTab(args);
        const sel = String(args.selector || 'input[type="file"]');
        const index = Number(args.index || 0);
        const fileName = String(args.fileName || (args.createTestImage ? "test.png" : "upload.txt"));
        const mimeType = String(args.mimeType || (args.createTestImage || args.base64 || args.dataUrl || args.url ? "image/png" : "text/plain"));
        let base64 = "";
        const hasText = args.text !== undefined && args.text !== null;
        if (args.base64) base64 = String(args.base64).replace(/^data:[^;]+;base64,/, "");
        if (args.dataUrl) {
          const d = String(args.dataUrl);
          const comma = d.indexOf(",");
          base64 = comma >= 0 ? d.slice(comma + 1) : d.replace(/^data:[^;]+;base64,/, "");
        }
        if (hasText && !base64) {
          const s = String(args.text);
          base64 = btoa(unescape(encodeURIComponent(s)));
        }
        if (args.url && !base64) {
          const res = await fetch(String(args.url));
          if (!res.ok) return { error: `fetch ${args.url} -> ${res.status}` };
          const buf = new Uint8Array(await res.arrayBuffer());
          let binary = "";
          for (let i = 0; i < buf.length; i++) binary += String.fromCharCode(buf[i]);
          base64 = btoa(binary);
        }
        let filePath = args.path ? String(args.path) : "";
        if (!filePath && args.downloadId !== undefined) {
          try {
            const items = await chrome.downloads.search({ id: Number(args.downloadId) });
            filePath = (items && items[0] && items[0].filename) || "";
          } catch (e) {}
        }
        if (filePath && hasDebugger()) {
          return await withCdp(tab2.id, async (send) => {
            const doc = await send("DOM.getDocument");
            const rootId = doc.root.nodeId;
            const qs = await send("DOM.querySelectorAll", { nodeId: rootId, selector: sel });
            const nodeIds = qs.nodeIds || [];
            const nodeId = nodeIds[index];
            if (!nodeId) return { error: "No file input match " + sel + " at index " + index };
            await send("DOM.setFileInputFiles", { nodeId, files: [filePath] });
            await send("Runtime.evaluate", { expression: `(function(){const els=document.querySelectorAll(${JSON.stringify(sel)});const el=els[${index}];if(el){el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));}})()` });
            return { ok: true, uploaded: filePath, selector: sel, index, mode: "cdp-path" };
          });
        }
        const hasSource = !!args.base64 || !!args.dataUrl || hasText || !!args.url || !!filePath;
        if (!base64 && !hasSource) base64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z6WcAAAAASUVORK5CYII=";
        const target = { tabId: tab2.id };
        if (args.allFrames) target.allFrames = true;
        const payload = { name: fileName, type: mimeType, base64 };
        const results = await chrome.scripting.executeScript({
          target,
          world: "MAIN",
          func: (sel2, idx, p) => {
            const inputs = Array.from(document.querySelectorAll(sel2));
            const el = inputs[idx];
            if (!el) return { ok: false, error: "No file input match " + sel2 + " at index " + idx };
            if (el.type !== "file") return { ok: false, error: "Element is not input[type=file]" };
            const bytes = Uint8Array.from(atob(p.base64), (c) => c.charCodeAt(0));
            const file = new File([bytes], p.name, { type: p.type || "application/octet-stream" });
            const dt = new DataTransfer();
            dt.items.add(file);
            el.files = dt.files;
            el.dispatchEvent(new Event("input", { bubbles: true }));
            el.dispatchEvent(new Event("change", { bubbles: true }));
            return { ok: true, name: file.name, size: file.size, type: file.type, selected: el.files.length };
          },
          args: [sel, index, payload]
        });
        return { mode: "in-page-file", frames: (results || []).map((r) => r.result) };
      }
      case "download_url": {
        const id = await chrome.downloads.download({
          url: args.url,
          filename: args.filename || void 0,
          saveAs: false
        });
        return { downloadId: id };
      }
      case "download_text": {
        const content = String(args.content ?? "");
        const filename = String(args.filename || "download.txt");
        const mime = String(args.mimeType || "text/plain");
        const tab2 = await resolveTab(args);
        const result = await inject(
          tab2.id,
          (content2, filename2, mime2) => {
            try {
              const blob = new Blob([content2], { type: mime2 });
              const url = URL.createObjectURL(blob);
              const a = document.createElement("a");
              a.href = url;
              a.download = filename2;
              document.body.appendChild(a);
              a.click();
              a.remove();
              URL.revokeObjectURL(url);
              return { ok: true, filename: filename2, bytes: content2.length };
            } catch (e) {
              return { ok: false, error: String(e && e.message ? e.message : e) };
            }
          },
          [content, filename, mime]
        );
        if (result && result.ok === false) return { error: "Download failed: " + result.error };
        return result || { ok: true, filename, bytes: content.length };
      }
      case "save_pdf": {
        const filename = String(args.filename || "document.pdf");
        const pdfFilename = filename.endsWith(".pdf") ? filename : filename + ".pdf";
        let body;
        let endpoint;
        if (args.html) {
          endpoint = "https://pdfspark.dev/api/v1/pdf/from-html";
          body = JSON.stringify({ html: String(args.html), options: { format: "A4", printBackground: true, margin: { top: "20mm", bottom: "20mm", left: "15mm", right: "15mm" } } });
        } else if (args.url) {
          endpoint = "https://pdfspark.dev/api/v1/pdf/from-url";
          body = JSON.stringify({ url: String(args.url), options: { format: "A4", printBackground: true, waitUntil: "networkidle" } });
        } else {
          return { error: "Either html or url is required" };
        }
        try {
          const res2 = await fetch(endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body
          });
          if (!res2.ok) return { error: `PDF API returned ${res2.status}: ${await res2.text()}` };
          const buf = await res2.arrayBuffer();
          const bytes = new Uint8Array(buf);
          let binary = "";
          for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
          const b64 = btoa(binary);
          const tab2 = await resolveTab(args);
          const result = await inject(
            tab2.id,
            (b642, filename2) => {
              try {
                const bytes2 = Uint8Array.from(atob(b642), (c) => c.charCodeAt(0));
                const blob = new Blob([bytes2], { type: "application/pdf" });
                const url = URL.createObjectURL(blob);
                const a = document.createElement("a");
                a.href = url;
                a.download = filename2;
                document.body.appendChild(a);
                a.click();
                a.remove();
                URL.revokeObjectURL(url);
                return { ok: true, filename: filename2, bytes: bytes2.length };
              } catch (e) {
                return { ok: false, error: String(e && e.message ? e.message : e) };
              }
            },
            [b64, pdfFilename]
          );
          if (result && result.ok === false) return { error: "PDF download failed: " + result.error };
          return result || { ok: true, filename: pdfFilename, bytes: bytes.length };
        } catch (e) {
          return { error: `PDF generation failed: ${e.message}` };
        }
      }
      case "http_request": {
        const method = String(args.method || "GET").toUpperCase();
        const url = String(args.url || "");
        if (!url) return { error: "url is required" };
        try {
          const opts = { method, headers: args.headers || {} };
          if (args.body != null) opts.body = String(args.body);
          const res2 = await fetch(url, opts);
          const headers = {};
          res2.headers.forEach((v2, k) => {
            headers[k] = v2;
          });
          const contentType = res2.headers.get("content-type") || "";
          const isBinary = args.binary || /application\/(pdf|octet-stream|zip)|image\/|audio\/|video\//.test(contentType);
          if (isBinary) {
            const buf = await res2.arrayBuffer();
            const bytes = new Uint8Array(buf);
            let binary = "";
            for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
            return { status: res2.status, ok: res2.ok, headers, contentType, body: btoa(binary), encoding: "base64", bytes: bytes.length };
          }
          const text = await res2.text();
          return { status: res2.status, ok: res2.ok, headers, contentType, body: text, encoding: "text" };
        } catch (e) {
          return { error: `HTTP request failed: ${e.message}` };
        }
      }
      case "download_file": {
        const content = String(args.content ?? "");
        const filename = String(args.filename || "download.txt");
        const encoding = String(args.encoding || "text").toLowerCase();
        const mime = args.mimeType || (encoding === "base64" ? "application/octet-stream" : "text/plain");
        const tab2 = await resolveTab(args);
        const result = await inject(
          tab2.id,
          (content2, filename2, encoding2, mime2) => {
            try {
              let blob;
              if (encoding2 === "base64") {
                const bytes = Uint8Array.from(atob(content2), (c) => c.charCodeAt(0));
                blob = new Blob([bytes], { type: mime2 });
              } else {
                blob = new Blob([content2], { type: mime2 });
              }
              const url = URL.createObjectURL(blob);
              const a = document.createElement("a");
              a.href = url;
              a.download = filename2;
              document.body.appendChild(a);
              a.click();
              a.remove();
              URL.revokeObjectURL(url);
              return { ok: true, filename: filename2, bytes: content2.length };
            } catch (e) {
              return { ok: false, error: String(e && e.message ? e.message : e) };
            }
          },
          [content, filename, encoding, mime]
        );
        if (result && result.ok === false) return { error: "Download failed: " + result.error };
        return result || { ok: true, filename, bytes: content.length };
      }
      case "clipboard_write": {
        const [tab2] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab2) return { error: "No active tab" };
        await inject(
          tab2.id,
          async (text) => {
            await navigator.clipboard.writeText(text);
            return true;
          },
          [String(args.text ?? "")]
        );
        return { written: String(args.text ?? "").slice(0, 200) };
      }
      case "clipboard_read": {
        const [tab2] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab2) return { error: "No active tab" };
        const text = await inject(
          tab2.id,
          async () => await navigator.clipboard.readText(),
          []
        );
        return { text: String(text ?? "").slice(0, 5e3) };
      }
      case "get_cookies": {
        const query = {};
        if (args.url) query.url = args.url;
        else if (args.tabId) {
          const tab2 = await resolveTab(args);
          query.url = tab2.url;
        }
        if (args.name) query.name = args.name;
        const cookies = await chrome.cookies.getAll(query);
        return cookies.map((c) => ({ name: c.name, value: c.value, domain: c.domain, path: c.path, secure: c.secure, httpOnly: c.httpOnly, sameSite: c.sameSite, expirationDate: c.expirationDate }));
      }
      case "set_cookie": {
        const details = { url: args.url, name: args.name, value: args.value };
        if (args.domain) details.domain = args.domain;
        if (args.path) details.path = args.path;
        if (args.secure != null) details.secure = args.secure;
        if (args.httpOnly != null) details.httpOnly = args.httpOnly;
        if (args.sameSite) details.sameSite = args.sameSite;
        if (args.expirationDate) details.expirationDate = args.expirationDate;
        const c = await chrome.cookies.set(details);
        return c ? { set: c.name, domain: c.domain } : { error: "Failed to set cookie" };
      }
      case "wait": {
        const ms = Math.min(Math.max(args.ms || 0, 0), 3e4);
        await new Promise((r) => setTimeout(r, ms));
        return { waitedMs: ms };
      }
      case "notify": {
        const notification = {
          type: "basic",
          title: "Agent Huang",
          message: String(args.message || "").slice(0, 500)
        };
        try {
          await chrome.notifications.create({
            ...notification,
            iconUrl: chrome.runtime.getURL("icons/icon.png")
          });
        } catch (e) {
          await chrome.notifications.create(notification);
        }
        return { notified: true };
      }
      case "list_skills":
        return { skills: await listSkills() };
      case "save_skill":
      case "update_skill": {
        const all = await listSkills();
        const ref = args.id ? String(args.id) : "";
        const existing = ref
          ? all.find((x) => x.id === ref || x.name.toLowerCase() === ref.toLowerCase())
          : null;
        const name = String(args.name ?? existing?.name ?? "").trim();
        const notes = args.notes === undefined ? (existing?.notes || "") : String(args.notes);
        if (!name) return { error: "skill needs a name" };
        const skill = await saveSkill({ id: existing?.id || args.id, name, notes });
        try {
          const session = await activeSession();
          if (session && session.id) {
            const current = await getSessionSkillIds(session.id);
            if (current !== null) {
              const ids = current.slice();
              if (!ids.includes(skill.id)) ids.push(skill.id);
              await setSessionSkillIds(session.id, ids);
            }
          }
        } catch (e) {
        }
        chrome.runtime.sendMessage({ type: "skills-changed", action: "saved", name: skill.name }).catch(() => {
        });
        return { saved: true, skill };
      }
      case "delete_skill": {
        const total = await deleteSkill(String(args.id || ""));
        chrome.runtime.sendMessage({ type: "skills-changed", action: "deleted", name: String(args.id || "skill") }).catch(() => {
        });
        return { deleted: true, total };
      }
      case "list_scripts": {
        const scripts = await listUserScripts();
        return { count: scripts.length, scripts, available: !!(chrome.userScripts && chrome.userScripts.register) };
      }
      case "save_script": {
        const payload = { ...args };
        if (payload.code === undefined && payload.file) {
          const got = await readToolFile(ctx, String(payload.file));
          if (!got) return { error: `file not found: ${payload.file}` };
          payload.code = String(got.rec.content || "");
        }
        delete payload.file;
        if (payload.code !== undefined) {
          const code = String(payload.code ?? "");
          if (!code.trim()) return { error: "code cannot be empty" };
          const balance = codeBalanceError(code);
          if (balance) return { error: `Refusing to save incomplete script: ${balance}.`, hint: "If sandbox_run passed on this file, read its tail and patch one complete function; otherwise stage it with append_file and re-test. Do not resend the whole draft.", chars: code.length, tail: code.slice(-160) };
        }
        const script = await saveUserScript(payload);
        const sync = await syncUserScripts();
        const saveWarns = scriptWarnings(script.code || "");
        return {
          saved: true,
          script: slimScript(script),
          ...(saveWarns.length ? { warnings: saveWarns } : {}),
          sync,
          next: sync && sync.ok
            ? "Userscript saved and registered. Do not inject it manually with run_js, and do not delete or rewrite it in this turn. Tell the user it is ready (reload the matching page) and finish. Use patch_script only for small edits the user asks for."
            : "Userscript saved, but registration failed: " + ((sync && sync.error) || "unknown error") + ". Ask the user to enable Allow User Scripts; do not inject it manually.",
        };
      }
      case "patch_script": {
        const scripts = await listUserScripts();
        const s = scripts.find((x) => x.id === String(args.id || ""));
        if (!s) return { error: "script not found" };
        const find = String(args.find ?? "");
        if (!find) return { error: "find is required" };
        const hit = replaceWithFallback(s.code || "", find, args.replace ?? "", true);
        if (!hit) return { error: "find text not found in script (exact and whitespace-insensitive search both failed)", hint: "Copy a shorter unique snippet exactly from list_scripts output, or patch one complete function at a time." };
        const code = hit.code;
        const balance = codeBalanceError(code);
        if (balance) return { error: `Refusing to save incomplete script: ${balance}` };
        const script = await saveUserScript({ id: s.id, code });
        const sync = await syncUserScripts();
        const patchWarns = scriptWarnings(code);
        return { saved: true, script: slimScript(script), ...(patchWarns.length ? { warnings: patchWarns } : {}), sync, patchMode: hit.mode, next: "Userscript updated. Reload the matching page to pick it up; do not inject it manually with run_js." };
      }
      case "delete_script": {
        const result = await deleteUserScript(String(args.id || ""));
        const sync = await syncUserScripts();
        return { ...result, sync };
      }
      case "set_script_enabled": {
        const script = await setUserScriptEnabled(String(args.id || ""), !!args.enabled);
        const sync = await syncUserScripts();
        return { script, sync };
      }
      case "update_memory": {
        const raw = String(args.content || "");
        const content = raw.slice(0, MAX_MEMORY_CHARS);
        const truncated = raw.length > MAX_MEMORY_CHARS;
        const warning = truncated
          ? `Memory was ${raw.length} chars; kept the first ${MAX_MEMORY_CHARS}. Keep memory concise (goal, verified state, tried/failed, next step).`
          : undefined;
        if (args.scope === "global") {
          const prev = await getGlobalMemory();
          if (String(prev.content || "").trim() === content.trim()) {
            return {
              saved: false,
              unchanged: true,
              scope: "global",
              warning: "Global memory is unchanged. Stop updating memory and continue the task.",
            };
          }
          const rec = await setGlobalMemory(content, { source: "agent" });
          return {
            saved: true,
            scope: "global",
            chars: content.length,
            updatedAt: rec.updatedAt,
            history: rec.history.length,
            ...(warning ? { truncated: true, warning } : {}),
          };
        }
        const sid = ctx.sessionId || (await activeSession())?.id;
        if (!sid) return { error: "no active session" };
        const session = await getSession(sid);
        if (session && String(session.memory || "").trim() === content.trim()) {
          return {
            saved: false,
            unchanged: true,
            scope: "session",
            warning: "Memory is unchanged. Stop updating memory and take a browser action or report the blocker.",
          };
        }
        const saved = await writeSessionMemory(sid, content, {
          memoryThrough: session ? session.messages.length : 0,
          source: "agent",
        });
        return {
          saved: true,
          scope: "session",
          chars: content.length,
          updatedAt: saved ? saved.memoryUpdatedAt : undefined,
          history: saved && Array.isArray(saved.memoryHistory) ? saved.memoryHistory.length : 0,
          ...(warning ? { truncated: true, warning } : {}),
        };
      }
      case "memory_search": {
        const sid = ctx.sessionId || (await activeSession())?.id;
        if (!sid) return { error: "no active session" };
        const query = String(args.query || "").trim();
        if (!query) return { error: "query is required" };
        const limit = Math.max(1, Math.min(20, Number(args.limit) || 5));
        const results = await recall(sid, query, { limit });
        return { query, matches: results.length, results };
      }
      case "read_archive": {
        const sid = ctx.sessionId || (await activeSession())?.id;
        if (!sid) return { error: "no active session" };
        const index = Number(args.index);
        if (!Number.isFinite(index)) return { error: "index must be an integer" };
        const item = await readArchivedMessage(sid, index);
        if (!item) return { error: `archive entry ${index} not found` };
        const maxChars = Math.max(1, Math.min(Number(args.maxChars) || 20000, 200000));
        const content = String(item.content || "");
        return {
          index: item.i,
          role: item.role,
          name: item.name,
          ts: item.ts,
          chars: content.length,
          truncated: content.length > maxChars,
          content: content.length > maxChars ? content.slice(0, maxChars) + "\n…[truncated]" : content,
        };
      }
      case "save_file": {
        try {
          const opts = { ...args };
          if (!opts.mode) opts.mode = "append";
          let name = String(opts.name || opts.fileName || opts.filename || opts.file || opts.path || "");
          const chunk = String(opts.content || "");
          name = sanitizeFileName(name, chunk);
          if (!name) {
            return { error: "name is required. Put name first, e.g. {name:'tracker.js', content:'...'}. For large code, stage it with append_file in chunks under ~4000 chars." };
          }
          opts.name = name;
          const prev = name ? await readAgentFile("global", name) : null;
          const prevText = prev && String(prev.content || "");
          if (prevText && opts.mode === "append" && chunk.trim().length >= 20 && prevText.includes(chunk)) {
            return {
              saved: false,
              unchanged: true,
              name,
              warning: "This exact content already exists in the file; not appending a duplicate. Use patch_file for edits or mode=overwrite to replace the file.",
            };
          }
          if (prevText && opts.mode === "overwrite" && prevText === chunk) {
            return {
              saved: false,
              unchanged: true,
              name,
              warning: "The file already contains exactly this content; nothing changed. Read it or patch it instead of saving it again.",
            };
          }
          if (prevText && opts.mode === "append" && /==UserScript==/.test(chunk) && !prevText.includes(chunk)) {
            return {
              saved: false,
              error: "Refusing to append a complete userscript to an existing file.",
              hint: "Use mode=overwrite, patch_file for targeted edits, or save_script to register it as a userscript.",
            };
          }
          const codeLike = /\.(js|mjs|cjs|ts|tsx|jsx|json|css|html?|xml|svg|py|sh|ps1|java|c|cc|cpp|h|hpp|cs|go|rs|rb|php|sql|yaml|yml|toml)$/i.test(name);
          const looksJs = codeLike || /==UserScript==|^\s*(?:function\b|const\b|let\b|var\b|class\b|import\b|export\b|async\b)/m.test(chunk);
          if (looksJs) {
            const balance = codeBalanceError(chunk);
            if (balance) {
              return {
                error: `Refusing to save incomplete code chunk: ${balance}.`,
                hint: "The tool call was likely truncated. Do not resend the whole draft: save a tiny COMPLETE skeleton first (mode=overwrite), then add one complete function at a time with patch_file. For staged partial chunks use append_file instead.",
                chars: chunk.length,
                tail: chunk.slice(-160),
              };
            }
          }
          if (opts.stamp === undefined) opts.stamp = !codeLike;
          const result = await saveAgentFile("global", opts);
          if (looksJs) {
            const fileWarns = scriptWarnings(chunk);
            if (fileWarns.length) result.warnings = fileWarns;
          }
          if (/==UserScript==/.test(chunk) && !/\.user\.js$/i.test(name)) {
            result.warning = "This looks like a userscript. Use save_script so it is registered and managed in the Scripts panel.";
          }
          try { chrome.runtime.sendMessage({ type: "files-changed", sessionId: "global", name: result.name, action: "saved" }); } catch (e) {}
          return result;
        } catch (e) { return { error: e.message || String(e) }; }
      }
      case "append_file": {
        try {
          const chunk = String(args.content || "");
          let name = String(args.name || args.fileName || args.filename || args.file || args.path || "");
          name = sanitizeFileName(name, chunk);
          if (!name) return { error: "name is required. Put name first, e.g. {name:'tracker.js', content:'...'}. Keep each chunk under ~4000 chars." };
          const prev = await readAgentFile("global", name);
          const prevText = prev ? String(prev.content || "") : "";
          const content = prevText + (prevText && !prevText.endsWith("\n") ? "\n" : "") + chunk + (chunk && !chunk.endsWith("\n") ? "\n" : "");
          const result = await saveAgentFile("global", {
            name,
            content,
            mode: "overwrite",
            contentType: String(args.contentType || (prev && prev.contentType) || "text/plain"),
            tags: Array.isArray(args.tags) ? args.tags : (prev && Array.isArray(prev.tags) ? prev.tags : []),
          });
          const codeLike = /\.(js|mjs|cjs|ts|tsx|jsx|json|css|html?|xml|svg|py|sh|ps1|java|c|cc|cpp|h|hpp|cs|go|rs|rb|php|sql|yaml|yml|toml)$/i.test(name) || /==UserScript==/.test(content);
          const balance = codeLike ? codeBalanceError(content) : "";
          try { chrome.runtime.sendMessage({ type: "files-changed", sessionId: "global", name: result.name, action: "saved" }); } catch (e) {}
          return {
            ...result,
            appended: true,
            complete: !balance,
            ...(balance ? { balance, warning: `Draft saved but still incomplete: ${balance}. Keep appending complete chunks or fix with patch_file.` } : {}),
          };
        } catch (e) { return { error: e.message || String(e) }; }
      }
      case "read_file": {
        const sid = ctx.sessionId || (await activeSession())?.id;
        try {
          let rec = await readAgentFile(sid, args.name);
          let scope = "session";
          if (!rec) {
            rec = await readAgentFile("global", args.name);
            scope = "global";
          }
          if (!rec) return { error: `file not found: ${args.name}` };
          const max = Math.max(1, Math.min(Number(args.maxChars) || 200000, 200000));
          const content = String(rec.content || "");
          const mime = String(rec.contentType || "");
          const textLike = mime.startsWith("text/") || /json|xml|javascript|svg|yaml|csv|toml|sql/.test(mime);
          if (/^data:/i.test(content) && !textLike) {
            return {
              name: rec.name,
              scope,
              contentType: rec.contentType,
              tags: rec.tags,
              chars: content.length,
              binary: true,
              note: "Binary file stored in the Files panel. Open the Files panel to preview or download it."
            };
          }
          return {
            name: rec.name,
            scope,
            contentType: rec.contentType,
            tags: rec.tags,
            chars: content.length,
            ...(content.length > max ? { truncated: true, shown: max } : {}),
            content: content.slice(0, max),
            createdAt: rec.createdAt,
            updatedAt: rec.updatedAt
          };
        } catch (e) { return { error: e.message || String(e) }; }
      }
      case "patch_file": {
        try {
          const got = await readToolFile(ctx, String(args.name || ""));
          if (!got) return { error: `file not found: ${args.name}` };
          const content = String(got.rec.content || "");
          const find = String(args.find || "");
          if (!find) return { error: "find is required" };
          const replace = String(args.replace || "");
          const hit = replaceWithFallback(content, find, replace, !!args.all);
          if (!hit) return { error: "find text not found (exact and whitespace-insensitive search both failed)", hint: "Read the file and copy a shorter unique snippet exactly.", chars: content.length };
          const matches = hit.matches;
          const next = hit.code;
          let patchWarning = "";
          if (/\.(js|mjs|cjs|ts)$/i.test(got.rec.name)) {
            const balance = codeBalanceError(next);
            if (balance) {
              const curScore = balanceScore(content);
              const nextScore = balanceScore(next);
              if (nextScore >= curScore) {
                return {
                  error: `Refusing to patch into incomplete code: ${balance}.`,
                  hint: "This patch does not reduce the imbalance. Use finalize_file to close the staged file, or append the missing closer with append_file.",
                  chars: next.length,
                  tail: next.slice(-160),
                };
              }
              patchWarning = "file is still incomplete: " + balance;
            }
          }
          const saved = await saveAgentFile(got.scope, {
            name: got.rec.name,
            content: next,
            mode: "overwrite",
            contentType: got.rec.contentType,
            tags: got.rec.tags,
          });
          try { chrome.runtime.sendMessage({ type: "files-changed", sessionId: got.scope, name: saved.name, action: "saved" }); } catch (e) {}
          return { ok: true, name: saved.name, scope: got.scope, replaced: hit.replaced, matches, patchMode: hit.mode, chars: next.length, ...(patchWarning ? { warning: patchWarning } : {}) };
        } catch (e) { return { error: e.message || String(e) }; }
      }
      case "finalize_file": {
        try {
          const got = await readToolFile(ctx, String(args.name || ""));
          if (!got) return { error: `file not found: ${args.name}` };
          const code = String(got.rec.content || "");
          const before = codeBalanceError(code);
          if (!before) return { ok: true, alreadyComplete: true, name: got.rec.name, chars: code.length };
          const next = autoCloseCode(code);
          if (!next) {
            return {
              error: `cannot auto-close safely: ${before}`,
              hint: "Append the missing closer manually with append_file, then run sandbox_run.",
            };
          }
          const saved = await saveAgentFile(got.scope, {
            name: got.rec.name,
            content: next,
            mode: "overwrite",
            contentType: got.rec.contentType,
            tags: got.rec.tags,
          });
          try { chrome.runtime.sendMessage({ type: "files-changed", sessionId: got.scope, name: saved.name, action: "saved" }); } catch (e) {}
          const after = codeBalanceError(next);
          return {
            ok: true,
            name: saved.name,
            scope: got.scope,
            chars: next.length,
            balance: after || "complete",
            ...(after ? { warning: "still incomplete: " + after } : {}),
          };
        } catch (e) { return { error: e.message || String(e) }; }
      }
      case "list_files": {
        const sid = ctx.sessionId || (await activeSession())?.id;
        try {
          const files = await listAgentFiles(sid, args);
          const shared = await listAgentFiles("global", args);
          const merged = [
            ...files.map((f) => ({ ...f, scope: "session" })),
            ...shared.map((f) => ({ ...f, scope: "global" })),
          ];
          return { count: merged.length, files: merged };
        } catch (e) { return { error: e.message || String(e) }; }
      }
      case "search_files": {
        const sid = ctx.sessionId || (await activeSession())?.id;
        try {
          const results = await searchAgentFiles(sid, args.query, args.maxResults);
          const shared = await searchAgentFiles("global", args.query, args.maxResults);
          const merged = [
            ...results.map((r) => ({ ...r, scope: "session" })),
            ...shared.map((r) => ({ ...r, scope: "global" })),
          ];
          return { query: args.query, matches: merged.length, results: merged };
        } catch (e) { return { error: e.message || String(e) }; }
      }
      case "delete_file": {
        const sid = ctx.sessionId || (await activeSession())?.id;
        try {
          let scope = "session";
          let result = await deleteAgentFile(sid, args.name);
          if (!result.deleted) {
            scope = "global";
            result = await deleteAgentFile("global", args.name);
          }
          if (result.deleted) {
            try { chrome.runtime.sendMessage({ type: "files-changed", sessionId: scope === "global" ? "global" : (sid || null), name: result.name, action: "deleted" }); } catch (e) {}
          }
          return { ...result, scope: result.deleted ? scope : null };
        } catch (e) { return { error: e.message || String(e) }; }
      }
      case "diagnose_input": {
        const tab2 = await resolveTab(args);
        const action = String(args.action || "none");
        const waitMs = Math.min(Math.max(args.waitMs || 600, 100), 5e3);
        const instrument = () => {
          if (!window.__ccaInputLog) {
            window.__ccaInputLog = [];
            const push = (e) => {
              try {
                window.__ccaInputLog.push({
                  type: e.type,
                  key: e.key || "",
                  code: e.code || "",
                  isTrusted: !!e.isTrusted,
                  target: (e.target && (e.target.tagName || "")) + (e.target && e.target.id ? "#" + e.target.id : ""),
                  t: Date.now()
                });
              } catch (err) {
              }
            };
            const types = ["keydown", "keyup", "keypress", "mousedown", "mouseup", "click", "pointerdown", "pointerup", "focusin", "focusout"];
            for (const type of types) window.addEventListener(type, push, true);
          }
          return true;
        };
        await chrome.scripting.executeScript({ target: { tabId: tab2.id, allFrames: true }, func: instrument }).catch(() => {
        });
        const frames = [];
        try {
          const list = await chrome.webNavigation.getAllFrames({ tabId: tab2.id });
          for (const f of list) frames.push({ frameId: f.frameId, parentFrameId: f.parentFrameId, url: f.url });
        } catch (e) {
        }
        let actionResult = null;
        if (action === "press_key") {
          actionResult = await runTool("press_key", { tabId: tab2.id, key: args.key, selector: args.selector, index: args.index });
        } else if (action === "click") {
          actionResult = await runTool("click", { tabId: tab2.id, selector: args.selector, index: args.index });
        }
        await new Promise((r) => setTimeout(r, waitMs));
        const collected = await chrome.scripting.executeScript({
          target: { tabId: tab2.id, allFrames: true },
          func: () => ({
            events: (window.__ccaInputLog || []).slice(-60),
            hasFocus: document.hasFocus(),
            active: document.activeElement ? document.activeElement.tagName + (document.activeElement.id ? "#" + document.activeElement.id : "") : null,
            url: location.href
          })
        }).catch(() => []);
        const perFrame = (collected || []).map((c) => ({
          frameId: c.frameId,
          url: c.result?.url,
          hasFocus: c.result?.hasFocus,
          activeElement: c.result?.active,
          events: c.result?.events || []
        }));
        return { action, actionResult, frames, perFrame };
      }
      case "console_logs": {
        const tab2 = await resolveTab(args);
        const action = String(args.action || "none");
        const waitMs = Math.min(Math.max(args.waitMs || 600, 100), 5e3);
        const hook = () => {
          if (!window.__ccaConsole) {
            window.__ccaConsole = [];
            const wrap = (name2) => {
              const orig = console[name2];
              console[name2] = function(...parts) {
                try {
                  const text = parts.map((p) => {
                    if (typeof p === "string") return p;
                    try {
                      return JSON.stringify(p);
                    } catch (e) {
                      return String(p);
                    }
                  }).join(" ");
                  window.__ccaConsole.push({ level: name2, text: text.slice(0, 1e3), t: Date.now() });
                } catch (e) {
                }
                return orig.apply(console, parts);
              };
            };
            for (const name2 of ["log", "warn", "error", "info", "debug"]) wrap(name2);
          }
          return true;
        };
        await chrome.scripting.executeScript({ target: { tabId: tab2.id, allFrames: true }, func: hook, world: "MAIN" }).catch(() => {
        });
        let actionResult = null;
        if (action === "press_key") {
          actionResult = await runTool("press_key", { tabId: tab2.id, key: args.key, selector: args.selector, index: args.index });
        } else if (action === "click") {
          actionResult = await runTool("click", { tabId: tab2.id, selector: args.selector, index: args.index });
        }
        await new Promise((r) => setTimeout(r, waitMs));
        const collected = await chrome.scripting.executeScript({
          target: { tabId: tab2.id, allFrames: true },
          func: () => {
            const logs = (window.__ccaConsole || []).slice(-100);
            window.__ccaConsole = [];
            return { logs, url: location.href };
          },
          world: "MAIN"
        }).catch(() => []);
        return {
          action,
          actionResult,
          frames: (collected || []).map((c) => ({ frameId: c.frameId, url: c.result?.url, logs: c.result?.logs || [] }))
        };
      }
      default:
        return { error: `Unknown tool: ${name}` };
    }
  } catch (e) {
    return { error: e.message || String(e) };
  }
}
