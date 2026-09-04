<div align="center">

# 🤖 Claude Free Extension — Free AI Browser Assistant + Boss Mode & Computer Use (v4.0.0)

> **The best free Claude alternative for Chrome.** A ChatGPT-style AI side panel powered by **any free LLM** — Gemini, DeepSeek, Groq, OpenRouter, Ollama, Pollinations — with **Boss Mode**, **full browser computer use**, **batch form automation**, and an **MCP server** that lets your IDE drive your real Chrome. No subscription. No credit card. 100% open-source.

[![Version 4.0.0](https://img.shields.io/badge/version-4.0.0-ef4444.svg?style=for-the-badge)](https://github.com/staimoorulhassan/Claude-Free-Extension/releases)
[![Chrome Extension](https://img.shields.io/badge/Chrome-Manifest%20V3-4285F4?logo=googlechrome&logoColor=white)](https://developer.chrome.com/docs/extensions/mv3/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.5-3178c6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Tests 549 passing](https://img.shields.io/badge/tests-549%20passing-16a34a.svg)](#-development--testing)
[![License](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)
[![Free AI](https://img.shields.io/badge/AI-Free%20Providers-16a34a.svg)](#-supported-providers-16-free-llms)
[![MCP](https://img.shields.io/badge/MCP-Server-purple.svg)](#-mcp-server)
[![Boss Mode](https://img.shields.io/badge/Boss%20Mode-Autonomous-red.svg)](#-boss-mode)

**Free AI in your browser. Boss Mode on. Zero API cost to start.**

[🚀 Install in 60s](#-install-in-60-seconds) · [🔥 What's New in 4.0.0](#-whats-new-in-400) · [🎯 Free Providers](#-supported-providers-16-free-llms) · [🖥️ Computer Use](#️-browser-computer-use) · [⚡ Batch Forms](#-batch-form-automation) · [🔴 Boss Mode](#-boss-mode) · [🔌 MCP Server](#-mcp-server) · [🛠️ Troubleshooting](#️-troubleshooting) · [📦 Releases](https://github.com/staimoorulhassan/Claude-Free-Extension/releases)

<img src="docs/screenshots/demo-banner.svg" width="900" alt="Claude Free Extension v4.0.0 - free AI browser assistant with Boss Mode, MCP server and computer use"/>

**Keywords:** `chrome extension` `free ai assistant` `claude alternative` `free chatgpt` `gemini free` `groq free` `openrouter free` `browser automation` `computer use` `form autofill` `mcp server` `ollama` `side panel` `ai agent`

</div>

---

## 🔥 What's New in 4.0.0

Two things you feel on every single message: the chat stops fighting your scroll, and primed replies stop echoing their own opening.

### 📜 A scroll that actually behaves

The panel used to yank you back to the bottom on every streamed token. Scroll up to re-read something mid-answer and it snatched the view away again. Fixed properly:

- **Reading up top is respected.** The moment you scroll up, the pin lets go — and it stays let go for the rest of that reply, no matter how much text streams in
- **Scroll back to the bottom and it re-pins**, so you keep following live output without touching anything
- Pinning now tracks **content height, not message count** — a growing reply is one message, so counting messages could never see it
- A `MutationObserver` on `characterData` catches streamed text; a `ResizeObserver` catches the reflows that mutate nothing (panel resize, an image finally loading)
- Auto-follow scrolls **instantly** while the stylesheet keeps `scroll-behavior: smooth` for your own jumps — a smooth animation per token queued up and stuttered
- Our own scroll no longer reads as a user gesture, so following the stream can't accidentally unpin itself
- 32px of bottom slack, 1px of jitter tolerance: sub-pixel layout noise is no longer mistaken for "the user scrolled"
- Switching conversations re-pins, because the old pin state means nothing in a new thread

### 🎭 Assistant prefill parity on OpenAI-compatible providers

Prime the model's mouth — end your request on an `assistant` turn — and Anthropic continues from it. `/chat/completions` has no such thing, so providers **repeat what you primed** and the tail lands twice: `<title><title>Weather`. The adapter now removes it:

- The echo is stripped whether it arrives **whole or split across stream chunks** — text is held back until there's enough to judge, then released
- **The held text is never lost.** A reply shorter than the prefill still emits; a reply that is *pure* echo opens no text block at all instead of emitting an empty one
- Held text is **flushed before a tool block opens**, so text and `tool_use` blocks never interleave their indices
- A single coincidental character isn't treated as an echo — that's almost always the answer's first letter
- A trailing assistant turn carrying a `tool_use` block is **not** a prefill; it's a real turn awaiting its result, and stripping it would delete the model's own words
- Works on the streaming path, the Tier-2 path, and the non-streaming path alike

### 🧪 Under the hood

- **549 tests** (was 525) — 497 vitest across 28 files, 52 spec tests. Pin logic and echo-stripping are pure functions, tested directly; the adapter is round-tripped through a stubbed SSE provider
- Clean `tsc --noEmit`, clean build

---

## 🔥 What's New in 3.10.0

### 🖥️ Browser control & reliability

- Every tool result now echoes **which tab it ran on** plus the other tabs available — the agent stops acting on the wrong tab
- Explicit per-action tab targeting (`target_tab_id`), with a safe fallback to the active tab that **names the fallback in the result** rather than running silently on the wrong tab
- Screenshots are budgeted down a **JPEG quality ladder**, so a big page never blows the request size limit — and each one reports its final quality and byte size
- The on-page visual indicator hides itself before each action — it never appears in a screenshot or intercepts a click
- `read_page` accepts a depth limit and inlines `<select>` options
- The agent opens each turn with a one-line statement of what it is about to do
- Clearer file-upload error messages

### 🧰 New tools

- Read the page's **console messages** and **network requests** directly, with an errors-only filter — no full page round needed
- `browser-list-tabs` lists every open tab with its id, window and group
- Upload files through the DevTools protocol, with a `DataTransfer` fallback
- MCP grows from 5 browser tools to **10**

### 🛡️ Safety & autonomy

- **Plan mode** — pick "ask", "follow a plan" (the agent must submit a plan and get it approved before it can act), or "skip all permission checks"
- **Per-domain permissions** — an approval prompt offers four scopes: this chat, this session, always, or ask every time. Revocable from Settings
- A refusal is a **structured tool result**, not a dead turn — the model is told which tool and URL were denied, so it can ask for a different scope instead of losing the thread

### ⚡ Productivity

- **Slash commands** in the composer — `/retry` · `/compact` · `/clear` · `/new` · `/context` · `/thinking` · `/help` — with autocomplete
- ↑ recalls previous messages, and the history survives a panel reopen
- A **retry** button on the last assistant reply
- Automatic and manual **conversation compaction**, optionally with a model-written summary instead of the deterministic digest
- A **context meter** in the header — tokens used against the model's window, amber then red as it fills
- Show/hide and expand/collapse thinking blocks; reasoning from OpenAI-compatible providers is now shown as a real thinking block
- **Saved shortcuts** appear in the same `/` menu as the built-in commands, and can be run from MCP by name
- **Scheduled tasks** that fire on a cadence and hand the prompt to the side panel — or queue it until the panel next opens

### 📎 Files as a knowledgebase

- Attach PDFs, Markdown, text, code, CSV/JSON, images and short videos
- PDF text is extracted per page; videos are sampled into frames
- Unsupported files now say so instead of being silently dropped

### 🪟 Windows & groups

- Each browser window's side panel keeps its **own conversation**
- Conversation saves are merged instead of overwriting — two windows no longer erase each other's history
- The history list syncs live across windows
- Group confinement is per-window; MCP-opened tabs go into their own **"Claude (MCP)"** group

### 🔐 New permissions in 3.10.0 — and why

| Permission | Why it is needed |
|---|---|
| `alarms` | Scheduled tasks need to wake the service worker at a set time — MV3 workers are terminated when idle |
| `notifications` | Tells you a scheduled task ran, since it may fire while the panel is closed |
| `nativeMessaging` | Optional native host transport alongside the WebSocket bridge — **off by default** |

Adding permissions triggers a fresh Chrome Web Store review.

### 🎯 Targeting a specific tab from MCP

`browser-list-tabs` returns the ids; pass one as `target_tab_id` on the next call and it runs on that exact tab even when focus is elsewhere.

```jsonc
// 1 — get the ids
browser-list-tabs {}
// → { tabs: [ { id: 481, title: "Dashboard", url: "…", windowId: 12, active: false }, … ] }

// 2 — act on tab 481, whatever happens to be focused
browser-execute { "action": "screenshot", "target_tab_id": 481 }
browser-execute { "action": "click_element", "selector": "#save", "target_tab_id": 481 }
```

- Omit `target_tab_id` and the old behaviour applies — the last-focused window's active tab
- A stale id, or one outside the Claude Free group, falls back to the focused tab
- Accepted by `browser-execute` · `browser-diagnostics` · `browser-console` · `browser-network` · `browser-test` (per step)
- `target_window_id` targets that window's active tab instead, and is ignored when `target_tab_id` is given

### ⚠️ Security: the local bridge has no authentication

> **⚠️ Warning — the bridge is unauthenticated.**
>
> `bridge/server.mjs` listens on `127.0.0.1:8472` and responds with `Access-Control-Allow-Origin: *`. Therefore:
>
> - **Any page you visit** while the bridge is running can `POST` to it and drive your browser.
> - **Any local process** can claim the extension WebSocket.
>
> Run the bridge **only on a machine you trust**, **only while you need it**, and **stop it afterwards**.
>
> A token + origin check is planned for the next spec.

---

## 🔥 What's New in v3.9.6 — Reliability Release

v3.9.6 fixes the four things that made the agent feel broken: repeated **`API request failed`** errors, an agent that appeared to **forget everything**, a **Boss Mode that asked instead of acting**, and **form filling that crawled** field-by-field.

### At a glance

| Area | What was broken | What changed |
|---|---|---|
| 🔑 **Key-free providers** | An empty `Authorization: Bearer ` header was sent to Pollinations / Ollama / LM Studio → instant `401`/`403`. Pollinations is the *default* provider, so a fresh install failed on its first message. | The header is omitted entirely when there is no API key. |
| 🎯 **Model resolution** | Any model id missing from a provider's `modelMap` was silently replaced by `defaultModel`, so a different model than you picked was requested → `404`/`400`, and the Anthropic-passthrough gate misfired. | Substitution now happens **only** for an explicit alias in `modelMap`; unmapped ids pass through untouched. |
| 🔁 **Retry classifier** | The Anthropic passthrough never checked `resp.ok`, so proxy failures arrived as raw HTML and defeated the retry classifier. | Proxy errors are normalized to `Provider <status>: …` — the same shape the OpenAI path returns. |
| 📭 **Empty streams** | A `200` with an empty body produced a blank reply instead of a retry. | Empty streams now throw and are retried with exponential backoff. |
| ⚠️ **Error messages** | Mapping used bare substring matches like `raw.includes('400')`, mislabelling unrelated payloads. | Messages are anchored on the real HTTP status parsed from the response. |
| 🧠 **Cross-session memory** | `chrome.storage.local.get([])` resolves to `{}` — an empty key list fetches nothing, so `getAllMemories()` **never recalled anything**. The whole memory feature was inert. | Reads with `null`, which returns every key. |
| 📋 **Progress tracker** | `createProgress()` was commented out *and* `getProgress()` had the same `get([])` bug, so plan/step state never reached the prompt. | Tracker revived, plus a new `setPlanSteps()` that records the parsed plan on round one. |
| ✂️ **Dropped tool calls** | In `content_block_stop`, text was checked before the tool block — an interleaved trailing text delta silently **discarded the `tool_use` block**, so the agent narrated actions it never performed. | Block order fixed, plus a post-stream flush for text and unclosed tool blocks. |
| 🔴 **Boss Mode** | It mandated a written plan and a 4-option multiple-choice question *before* any tool call — and still hit the per-round approval pause, so "maximum authority" changed nothing. | Act-don't-ask rules, a tool call in the very first reply, and no approval pauses. |
| ⚡ **Form speed** | The batch actions existed in the tool enum but were documented **nowhere**, so the model looped `type_text` once per field, with an approval pause every round. | The batch pipeline is now in both system prompts *and* the tool schema. |
| 🚀 **`auto_submit`** | `button:has-text(…)` is a Playwright pseudo-class, not CSS — `querySelector` threw `SyntaxError` on **every** call. | Real CSS selectors plus a label regex with visibility and `disabled` checks. |
| 🧩 **`fill_form_batch`** | A bare key like `"title"` matched `<title>` in `<head>` and reported false success; one invalid selector aborted the entire batch; React/Vue controlled inputs silently reverted. | Control-type gate, per-selector `try/catch`, label/placeholder/aria-label fallback, and the **native prototype value setter**. |

### Why the React fix matters

React and Vue keep their own copy of an input's value. Assigning `el.value = "…"` bypasses the framework's setter, so it re-renders the **old** value and the site submits an empty field — while the automation reports success. v3.9.6 writes through the native prototype descriptor instead:

```ts
const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
setter.call(el, value);
el.dispatchEvent(new Event('input',  { bubbles: true }));
el.dispatchEvent(new Event('change', { bubbles: true }));
```

### Approval gate is now read-aware

Reads never interrupt you. These actions run without asking, in every mode:

`screenshot` · `read_page` · `read_page_state` · `get_page_text` · `find` · `tabs_context` · `web_search` · `web_fetch` · `discover_site` · `sitemap_urls` · `wait` · `scroll` · `collect_all_fields` · `validate_form`

Everything that changes the page still asks — unless Boss Mode is on. `execute_js` is **always** gated, in every mode, including Boss Mode.

<img src="docs/screenshots/boss-mode.svg" width="900" alt="Boss Mode black red gradient theme"/>

---

## ✨ Why Claude Free?

A **free AI browser assistant** and the best free alternative to Claude Pro & ChatGPT Plus. Instead of paying $20/mo, run **free LLMs** directly in Chrome:

- ✅ **No subscription** — Pollinations.ai works with no API key and no signup
- ✅ **Any provider** — Gemini (free quota), Groq (fastest free), DeepSeek (cheap), Ollama (100% local & private)
- ✅ **Browser automation** — the AI sees your screen, clicks, types, scrolls, and fills forms
- ✅ **Boss Mode** — maximum-authority autonomous execution with a red theme
- ✅ **Batch forms** — a 20-field form costs 4–5 tool calls, not 20
- ✅ **MCP server** — Claude Desktop, Cursor, Windsurf or VS Code drives your real Chrome
- ✅ **Privacy-first** — API keys stored locally per provider, never synced, fully open-source

> Searched for *free Claude AI*, *free ChatGPT Chrome extension*, *Gemini browser assistant*, *Groq Chrome extension*, *Ollama browser agent*, or *free AI side panel*? You're in the right place.

---

## 🚀 Install in 60 seconds

> **No build needed — `dist/` ships pre-built.**

1. **Download** `claude-free-extension-v4.0.0.zip` from the [latest release](https://github.com/staimoorulhassan/Claude-Free-Extension/releases/latest) → unzip
2. Chrome → `chrome://extensions` → enable **Developer mode** (top-right)
3. **Load unpacked** → select the unzipped folder
4. Pin 📌 "Claude Free" → press `Ctrl+E` (`Cmd+E` on Mac) on any page

**No API key required** — Pollinations.ai is the default and works instantly.

### Build from source

```bash
git clone https://github.com/staimoorulhassan/Claude-Free-Extension.git
cd Claude-Free-Extension
npm install
npm run build          # → dist/
# chrome://extensions → Developer mode → Load unpacked → select dist/
```

**Upgrading from an older version:** `chrome://extensions` → click the reload ↻ icon → reopen the side panel. The version should read **4.0.0** — that is how you confirm the new build actually loaded. Upgrading from 3.9.x or older, Chrome will also ask you to re-approve the extension, because 3.10.0 added three permissions ([why](#-new-permissions-in-3100--and-why)). 4.0.0 adds none.

---

## 🎯 Supported Providers (16 Free LLMs)

| Provider | Free tier | Vision | Tools | Where to get a key |
|---|---|---|---|---|
| **Pollinations.ai** | ✅ No key at all | ✅ | ✅ | **Default — zero setup** |
| **Google Gemini** | ✅ Free quota | ✅ | ✅ | [aistudio.google.com](https://aistudio.google.com) |
| **Groq** | ✅ Fastest free | ❌ | ✅ | [console.groq.com](https://console.groq.com) |
| **DeepSeek** | 💰 Very cheap | ❌ | ✅ | [platform.deepseek.com](https://platform.deepseek.com) |
| **Alibaba Qwen** | ✅ Free quota | ✅ | ✅ | DashScope International |
| **OpenRouter** | ✅ Free models | ✅ | ✅ | [openrouter.ai](https://openrouter.ai) |
| **AgentRouter** | ✅ Free (GitHub signup) | ✅ | ✅ | In-panel "Create free account" button |
| **Tabi Router** | ✅ Wallet credits | ✅ | ✅ | In-panel "Open Tabi wallet" button |
| **Novarouter** | ✅ Free models | ✅ | ✅ | See Settings |
| **Ollama** | ✅ 100% local | ✅ | ✅ | No key — fully private |
| **LM Studio** | ✅ 100% local | ❌ | ✅ | No key — fully private |
| **OpenAI · Mistral · Fireworks · MiniMax · GLM (Zhipu)** | 💰 Paid | ✅ | ✅ | See Settings |

- Keys are stored **per provider** in a local vault — switching providers restores the saved key automatically (a `✓` marks providers that already have one).
- The model dropdown is fetched **live** from the provider; hit ↻ to refresh, or `type custom` to enter any model id by hand.
- Providers exposing a real Anthropic `/v1/messages` endpoint (AgentRouter, Tabi) are used as a **native passthrough**; everything else goes through the OpenAI translation adapter.
- Providers without native function calling get a **Tier-2 XML `<tool_call>` polyfill**, so computer use works even there.
- Adding a provider? Its origin must also be added to `content_security_policy.extension_pages` → `connect-src` in `manifest.json`.

---

## 🖥️ Browser Computer Use

**30 actions** on the real Chrome tab you are looking at — no separate headless browser.

| Group | Actions |
|---|---|
| 👁️ **See** | `screenshot` · `read_page` · `read_page_state` · `get_page_text` · `find` · `tabs_context` |
| 🖱️ **Act** | `left_click` · `right_click` · `double_click` · `middle_click` · `click_element` · `type` · `type_text` · `key` · `scroll` · `left_click_drag` · `wait` |
| 🌐 **Navigate & research** | `navigate` · `web_search` · `web_fetch` · `discover_site` · `sitemap_urls` · `manage_tabs` |
| ⚡ **Batch forms** | `collect_all_fields` · `fill_form_batch` · `upload_media` · `validate_form` · `auto_submit` |
| 🧑‍💻 **Escape hatches** | `execute_js` (always approval-gated) · `ask_user` |

Also included:

- 🔵 Blue glow border + phantom cursor while the agent is working (red in Boss Mode)
- ✅ Approval gate for page-changing actions — reads never pause, `execute_js` always does
- 🗂️ Tab-group isolation — the extension can be confined to its own "Claude Free" group
- 💾 Crash-resilient journal in `chrome.storage.local` + offscreen keepalive for long runs
- 🧠 Cross-session memory of site structures and learned context (**working again in v3.9.6**)
- 📋 Task progress tracker injected into every round's prompt (**working again in v3.9.6**)
- 🔢 Configurable max tool rounds (1–500) and task timeout (0 = unlimited)
- 🥷 Optional Steel stealth browser + CAPTCHA solving
- 🎙️ Voice input via the Web Speech API, with a configurable BCP-47 language (`en-US`, `ur-PK`, `ar-SA`…)

Coordinates are CSS pixels on the active tab. Input is delivered through the Chrome DevTools Protocol where trusted events are required, and through `chrome.scripting` otherwise.

---

## ⚡ Batch Form Automation

The pipeline that makes v3.9.6 fast. **Never type field-by-field.**

```
collect_all_fields → fill_form_batch → upload_media → validate_form → auto_submit
```

| Action | What it does |
|---|---|
| `collect_all_fields` | Returns **every** field at once — name, id, type, label, placeholder, required flag, select options. One read, no guessing. |
| `fill_form_batch` | Fills **all** fields in a single call. `field_values` is `{ "<name \| #id \| selector \| label>": "<value>" }`. Returns `{ filled, failed, allFields }` — retry only what's in `failed`. |
| `upload_media` | Attaches images/files to the real `<input type="file">` via a synthetic `DataTransfer` (`media_files` are data URLs). |
| `validate_form` | Re-reads the form and confirms the values actually landed before submitting. |
| `auto_submit` | Finds and clicks the genuine submit/publish button, then returns the resulting URL + page text as proof. |

**A 20-field form costs 4–5 tool calls, not 20.** If the agent calls `type_text` more than twice on one form, something is wrong — `type_text` is reserved for a single stray field reported in `failed`, or for a rich-text/`contenteditable` editor.

Field matching is forgiving: exact `name`, then `#id`, then a raw CSS selector, then a fuzzy match on the visible `<label>`, `placeholder` or `aria-label`. Only real controls — `input`, `textarea`, `select`, `contenteditable` — can match, so a key like `"title"` can no longer bind to `<title>` in `<head>`.

---

## 🔴 Boss Mode

Boss Mode is the **autonomous** path. Turn it on for long, multi-step jobs — bulk ad uploads, repetitive form work, anything you don't want to babysit.

| | Normal mode | 🔴 Boss Mode |
|---|---|---|
| Clarifying questions | Asks when genuinely ambiguous | Never — picks a sensible value and states the assumption in one line |
| Plan preamble | Short plan, then acts | Plans silently; the **first reply already contains a tool call** |
| Approval pauses | Every page-changing action (if enabled) | None |
| `execute_js` | Always gated | **Still always gated** |
| `ask_user` | Free to use | CAPTCHA / 2FA / payment confirmation only |
| Stops when | A step needs your input | The goal is verifiably done, or provably impossible |
| Theme | Standard | Black → red gradient (`#000 → #8b0000`), red glow header |

Before v3.9.6, Boss Mode still hit the per-round approval pause and demanded a multiple-choice question before acting — so it was slower than normal mode. That is gone.

<img src="docs/screenshots/status-lights.svg" width="900" alt="5 status lights: Boss, LLM, MCP, Fast, Rec, plus Copy MCP Code button"/>

---

## ⚙️ Settings Reference

| Setting | Range / default | Notes |
|---|---|---|
| **Provider · API key · Base URL** | `pollinations` | Per-provider key vault; base URL override is optional |
| **Extra headers (JSON)** | — | e.g. `{"Comet-Workspace":"my-workspace"}` |
| **Model** | live-fetched | ↻ to refresh, or type a custom id |
| **System prompt** | empty | Prepended to every conversation |
| **Max tokens** | 256 – 32000 | Per reply |
| **Max tool rounds** | 1 – 500 | One round = one model turn + its tool calls |
| **Task timeout** | 0 – 120 min, `0` = unlimited | Raise it for long projects; the timeout message now names the configured value |
| **Computer use** | on | Master switch for browser control |
| **Ask for approval** | on | Reads never ask; Boss Mode skips this entirely |
| **Plan mode** | `ask` | `ask` · `follow_a_plan` (agent must get a plan approved first) · `skip_all_permission_checks` |
| **Boss mode** | off | Full authority — see above |
| **Cross-session memory** | on | Remembers site structures between sessions |
| **Group confinement** | on | Confines the extension to its own "Claude Free" tab group, per window |
| **Show thinking** | on | Off hides thinking blocks entirely; `/thinking on\|off` flips it |
| **Thinking expanded** | off | Render thinking blocks already open |
| **Auto compaction** | on | Compacts the **stored** conversation, so the saving persists |
| **Compaction threshold** | `0.75` of the context window | Header chip turns amber here, red at `0.9` |
| **Compaction mode** | `digest` | `digest` = deterministic; `model` = one extra request for a written summary, falling back to digest |
| **Video frames** | `6` | Frames sampled from an attached video |
| **Fast mode** | off | Low temperature, pruned history, minimal tokens |
| **MCP connection** | off | Reveals a green **Copy MCP Code** button when connected |
| **Native messaging** | off | Second bridge transport; needs a host manifest installed |
| **Steel stealth browser** | off | Optional API key + auto-solve CAPTCHAs |
| **Voice input language** | `en-US` | Any BCP-47 code |
| **Theme** | auto | Auto / light / dark |

---

## 📸 Screenshots

<div align="center">

| Chat Panel | Provider Settings |
|---|---|
| <img src="docs/screenshots/screenshot-1-chat.svg" width="440" alt="AI chat with streaming markdown"/> | <img src="docs/screenshots/screenshot-2-settings.svg" width="440" alt="Provider vault settings"/> |

<img src="docs/screenshots/screenshot-3-computer-use.svg" width="900" alt="Browser computer use with blue glow and approval card"/>

</div>

---

## 🏗️ Architecture

```
src/
├── background.ts              # MV3 service worker — CDP, scripting, tab lifecycle, 30 actions
├── content.ts                 # lightweight page bridge
├── visual-indicator.ts        # glow border + phantom cursor
├── mcpBridge.ts               # WebSocket client for the IDE bridge
├── offscreen.ts               # keepalive document for long runs
├── lib/
│   ├── openai-compat.ts       # Anthropic ⇄ OpenAI adapter + 16-provider preset table
│   ├── toolCallPolyfill.ts    # Tier-2 XML <tool_call> for providers without function calling
│   ├── computer-use.ts        # computer tool schema + dispatch
│   ├── tools.ts               # tool registry
│   ├── tabContext.ts          # tab targeting + the tabContext envelope on every result
│   ├── screenshot.ts          # dimension + byte budgeting (JPEG quality ladder)
│   ├── contextMeter.ts        # context usage from provider usage, or a local estimate
│   ├── fileIngest.ts          # attachments → blocks (text, PDF pages, images, video frames)
│   ├── permissions.ts         # per-domain tool grants; decide() is pure
│   ├── plans.ts               # plan mode storage (update_plan, approve/reject)
│   ├── shortcuts.ts           # saved prompts, projected into the / menu
│   ├── scheduler.ts           # scheduled tasks — one-shot alarms from a pure nextRun()
│   ├── promptDispatch.ts      # background → side panel prompt handoff
│   ├── bridgeProtocol.ts      # the frame protocol both bridge transports speak
│   ├── nativeBridge.ts        # native-messaging transport (off by default)
│   ├── memory.ts              # cross-session memory
│   ├── progress.ts            # task/plan/step tracker
│   ├── journal.ts             # crash-resilient checkpoints
│   ├── tokenOptimizer.ts      # sliding window, screenshot budget, deterministic recap
│   ├── models.ts              # live model-list fetch
│   ├── webResearch.ts         # web_search / web_fetch / discover_site / sitemap_urls
│   ├── tabGroups.ts           # per-window "Claude Free" + shared "Claude (MCP)" groups
│   ├── recordings.ts          # action recording & replay
│   └── steel-*.ts             # Steel stealth browser client
├── sidepanel/                 # React UI — store.ts holds the agent loop, commands.ts the / table
└── options/                   # full-page settings
bridge/server.mjs              # relay: HTTP (IDE) ⇄ WebSocket (extension) on :8472
mcp-server/                    # MCP tools: project, system, todo, browser-*
```

### Request flow

```
MessageInput → store.sendMessage()
   → createOpenAICompatibleFetch(providerConfig)
   → Anthropic-format POST /v1/messages
        ├── native passthrough  → provider's real /v1/messages   (AgentRouter, Tabi)
        └── translated          → provider's /chat/completions    (everything else)
   → SSE re-encoded back to Anthropic events
   → Zustand state → React re-render
```

### Agent loop (`src/sidepanel/store.ts`)

1. Stream a round, with retry + exponential backoff (fail-fast on `4xx`, never retry after partial delivery)
2. Parse SSE and accumulate text and `tool_use` blocks incrementally
3. Flush any unclosed block after the stream ends — **this is what fixed the dropped tool calls**
4. If `stop_reason !== 'tool_use'` → done
5. Gate approval — per-domain grants first (`allow_once` · this site · all chats · session), then the legacy switch. Reads never ask; Boss Mode skips it; `execute_js` never skips
6. Execute the tool calls, append results as a `user` message with their `tabContext`, record progress, loop
7. Compact the stored conversation when it crosses the threshold, and update the header's context meter

A denial is not an error: the model gets a `permission_required` tool result naming the tool and URL, so the transcript stays valid and it can ask for a different scope.

---

## 🔌 MCP Server

Let Claude Desktop, Cursor, Windsurf or VS Code drive your real Chrome.

```bash
cd mcp-server && npm install && npm run build
```

Copy a config from `mcp-server/config/` into your IDE, or flip **MCP Connection** on in Settings and use the green **Copy MCP Code** button.

```
IDE ──stdio──▶ mcp-server ──HTTP──▶ bridge:8472 ◀──WS── extension ──CDP──▶ Chrome tab
```

Tools: `list-project-tree` · `read-file` · `search-files` · `run-command` · `get-package-info` · `system-info` · `todo-*` · `browser-execute` (all 30 actions) · `browser-list-tabs` · `browser-console` · `browser-network` · `browser-shortcuts` · `browser-run-shortcut` · `browser-diagnostics` · `browser-test` · `browser-status` · `browser-config`. See `mcp-server/README.md` and `SETUP-IDE-BROWSER.md`.

---

## 🧪 Development & Testing

```bash
npm run dev          # build + watch → reload dist/ in chrome://extensions after each change
npm run build        # production build → dist/
npm run type-check   # tsc --noEmit
npm test             # 473 vitest + 52 spec tests = 525 passing
```

Conversations **and** settings both persist in `chrome.storage.local` (unlimited storage). `chrome.storage.sync` is no longer used — its 8 KB per-item cap threw on long custom system prompts, so `getSettings()` migrates any legacy sync copy on first read and then removes it. Note that `chrome.storage.local.get([])` resolves to `{}` while `get(null)` returns every key — that single difference silently disabled two whole features before v3.9.6.

Conversation writes are **read-merge-write** (`upsertConversation` / `removeConversation`), not full-array overwrites, and the side panel merges `chrome.storage.onChanged` live — that is what stops two windows from erasing each other's history. The conversation that is currently streaming is deliberately excluded from the merge.

`dist/` is committed, and CI rebuilds from a clean checkout and compares **byte for byte** — so a source change without `npm run build` fails the `Verify dist is in sync with source` step. `pdfjs-dist` is behind a lazy `import()` so it lands in a side-panel chunk only; `dist/background.js` must never contain it.

### How 3.10.0 was specified

`specs/002-official-parity/` carries the whole paper trail — [spec.md](specs/002-official-parity/spec.md) (70 functional requirements), [research.md](specs/002-official-parity/research.md) (16 design decisions), [data-model.md](specs/002-official-parity/data-model.md) (32 entities + the storage-key table), [plan.md](specs/002-official-parity/plan.md), [tasks.md](specs/002-official-parity/tasks.md), [quickstart.md](specs/002-official-parity/quickstart.md) (13 runnable acceptance checks) and [traceability.md](specs/002-official-parity/traceability.md) (every FR → its code → its test). `.specify/memory/constitution.md` holds the rules those documents answer to.

---

## 🛠️ Troubleshooting

<details>
<summary><b>"API request failed" on every message</b></summary>

1. Confirm the version reads **4.0.0** in `chrome://extensions` — most of these failures were fixed in 3.9.6 and carried forward.
2. Free endpoints throttle hard. A `5xx` after 3 attempts means the provider dropped the request — retry, or switch provider.
3. A `401`/`403` means the key is wrong or missing. A `404`/`400` usually means the **model id** does not exist on that provider — press ↻ next to Model and pick from the fetched list.
4. Using a custom base URL? Its origin must be in `connect-src` inside `manifest.json`, otherwise Chrome's CSP blocks the request before it leaves the browser.

</details>

<details>
<summary><b>The agent describes an action it never performed</b></summary>

That was the dropped-tool-call bug: an interleaved text delta discarded the `tool_use` block. Fixed in 3.9.6 — reload the extension.

</details>

<details>
<summary><b>Form filling is slow</b></summary>

Turn **Boss Mode** on. Batch actions plus no approval pauses is the fast path. If you can see `type_text` firing once per field, the extension is stale — reload it.

</details>

<details>
<summary><b>Changes don't take effect</b></summary>

`chrome://extensions` → reload ↻ → **close and reopen the side panel**. The panel keeps its own JS context and will happily keep running the old bundle.

</details>

<details>
<summary><b>MCP won't connect</b></summary>

Start `bridge/server.mjs`, verify port `8472` is free, enable **MCP Connection** in Settings, and check `ws://127.0.0.1:8472` is present in the manifest CSP.

</details>

<details>
<summary><b>An MCP call keeps hitting the wrong tab</b></summary>

Without a target, a browser tool runs on the **last-focused window's active tab** — and your IDE having focus does not change which Chrome tab that is. Call `browser-list-tabs`, then pass the id you want as `target_tab_id`. If the result's `tabContext` names a different tab than you asked for, the id was stale or outside the Claude Free group; the result says which fallback was used.

</details>

<details>
<summary><b>A scheduled task never fired</b></summary>

Chrome does not run alarms while the browser is fully closed — the task fires at the next launch instead. Confirm the extension shows **4.0.0** (builds older than 3.10.0 lack the `alarms` permission), and that you approved the permission prompt after upgrading. If the side panel was shut, the prompt is queued and handed over the next time it opens.

</details>

<details>
<summary><b>An attached PDF or video came back empty</b></summary>

A scanned PDF has no text layer — page images are sent instead, which needs a vision-capable model. Video frames need vision too; on a text-only model the attachment reports itself as unsupported rather than being dropped. Check the provider's vision support in the table above.

</details>

---

## 📋 Changelog

| Version | Highlights |
|---|---|
| **v4.0.0** | **Reading-comfort release** — the chat no longer fights your scroll: the auto-follow pin releases the moment you scroll up and re-takes when you return to the bottom, driven by content height (`MutationObserver` on `characterData` + `ResizeObserver`) instead of message count, with instant follow scrolls, self-scroll suppression, 32px bottom slack and a re-pin on conversation switch. Plus **assistant prefill parity** on every OpenAI-compatible provider — a primed `assistant` turn no longer comes back echoed, stripped whether the echo arrives whole or split across stream chunks, with held text always flushed (before a tool block, or at stream end) and never emitted as an empty block. 549 tests |
| **v3.10.0** | **Official-parity release** — tab-context echo on every tool result, explicit `target_tab_id` targeting, screenshot byte budgeting, indicator hidden before each action, `read_page` depth + inline `<select>` options, console/network reader tools, `list_tabs`, CDP file upload, plan mode, per-domain permissions, native-messaging transport, separate `Claude (MCP)` group, saved shortcuts, scheduled tasks, model-written compaction, slash commands + `/retry`, up-arrow recall, context meter, thinking show/hide, PDF/Markdown/video knowledgebase attachments, per-window conversations with merged saves and live cross-window sync. Adds the `alarms`, `notifications` and `nativeMessaging` permissions |
| **v3.9.6** | **Reliability release** — key-free `Authorization` fix, honest model resolution, passthrough error normalization, empty-stream retry, status-anchored error messages, cross-session memory & progress tracker revived, dropped-tool-call fix, Boss Mode acts instead of asking, read-aware approval gate, batch form pipeline documented, `auto_submit` and `fill_form_batch` hardened (native value setter for React/Vue). Also ships two previously untagged fixes: blank screenshot after scroll (`captureVisibleTab` primary, CDP no-clip fallback) and the invalid microphone permission / widened CSP `connect-src` |
| **v3.9.5** | Batch ad upload — `collect_all_fields`, `fill_form_batch`, `upload_media`, `validate_form`, `auto_submit`; screenshot-free page verification |
| **v3.9.4** | Extension + MCP server bundled in one release |
| **v3.9.3** | Tab group persisted across service-worker restarts; a fresh group per browser session |
| **v3.9.2** | AgentRouter dual-surface routing, `maxOutput` clamp, model-availability filter; MCP toggle wired to the bridge; Copy MCP Code path fix |
| **v3.9.1** | Boss Mode black/red gradient · MCP switch + green Copy MCP Code · 5 status lights · Fast switch |
| **v3.8.0** | IDE ⇄ browser bridge + MCP server |
| **v3.7.0** | ~40% faster agent loop, storage & mic fixes |
| **v3.6.0** | Voice input (Web Speech API) |
| **v3.5.x** | Group confinement + tab isolation |
| **v3.4.x** | Planning flow, memory, timeout |
| **v3.3.x** | Novarouter free models, Boss Mode, tab grouping |

[Full release history →](https://github.com/staimoorulhassan/Claude-Free-Extension/releases)

---

## 🤝 Contributing

PRs welcome. `git checkout -b feat/xyz` → `npm run type-check && npm test && npm run build` → PR.

To add a provider: add a preset to `PROVIDERS` in `src/lib/openai-compat.ts`, then add its origin to `connect-src` in `manifest.json`.

**GitHub topics:** `chrome-extension` `ai-assistant` `claude-alternative` `free-ai` `chatgpt-free` `gemini` `groq` `ollama` `browser-automation` `computer-use` `form-autofill` `mcp` `mcp-server` `side-panel` `typescript` `openrouter`

---

## ⚖️ Copyright & takedown

This project is MIT licensed and unaffiliated with Anthropic. "Claude" is a trademark of Anthropic PBC, used here only to describe what this extension talks to.

**If you hold rights to anything here and object to its publication, email <staimoorulhassan@gmail.com> and it will be removed.** No dispute, no delay.

---

<div align="center">

Built by [staimoorulhassan](https://github.com/staimoorulhassan) · [Live demo](https://claude-free-extension.vercel.app) · MIT licensed

⭐ **Star this repo if it saved you $20/mo!** ⭐

</div>








