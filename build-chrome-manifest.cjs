const fs = require("fs");
const path = require("path");

const base = JSON.parse(fs.readFileSync(path.join(__dirname, "manifest-firefox.json"), "utf8"));
const chrome = JSON.parse(JSON.stringify(base));
if (!chrome.permissions.includes("sidePanel")) chrome.permissions.push("sidePanel");
chrome.side_panel = { default_path: "panel/panel.html" };
delete chrome.browser_specific_settings;
delete chrome.sidebar_action;
// Chrome MV3 doesn't support webRequest blocking - remove that permission
chrome.permissions = chrome.permissions.filter((p) => p !== "webRequestBlocking");
// Chrome MV3 doesn't support webRequest blocking at all - remove webRequest too
chrome.permissions = chrome.permissions.filter((p) => p !== "webRequest");
// Chrome MV3: remove background.scripts (only service_worker allowed)
if (chrome.background && chrome.background.scripts) delete chrome.background.scripts;
// Chrome MV3: add declarativeNetRequest for CSP stripping
if (!chrome.permissions.includes("declarativeNetRequest")) chrome.permissions.push("declarativeNetRequest");
if (!chrome.permissions.includes("declarativeNetRequestWithHostAccess")) chrome.permissions.push("declarativeNetRequestWithHostAccess");
// Chrome MV3: chrome.debugger enables trusted (isTrusted) mouse/keyboard events via CDP
if (!chrome.permissions.includes("debugger")) chrome.permissions.push("debugger");
fs.writeFileSync(path.join(__dirname, "manifest.json"), JSON.stringify(chrome, null, 2) + "\n");
console.log("Wrote manifest.json (Chrome) from manifest-firefox.json");
