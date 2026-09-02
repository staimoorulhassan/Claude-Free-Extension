# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this repo is

A from-scratch Chrome extension (Manifest V3) that provides a Claude-compatible AI side panel, routing all requests through any OpenAI-compatible provider (Gemini, DeepSeek, Qwen, OpenAI, Groq, Ollama, Pollinations, etc.) via a built-in translation adapter. The extension is built with React + TypeScript + Vite.

The older compiled extension files in the repo root (`assets/`, the original `service-worker-loader.js`, etc.) are legacy reference — the active source is entirely in `src/`.

## Commands

```bash
npm install          # install dependencies
npm run dev          # build and watch (reload dist/ in Chrome after each change)
npm run build        # production build → dist/
npm run type-check   # TypeScript check without emitting
```

**Loading in Chrome:** `chrome://extensions → Developer mode → Load unpacked → select dist/`

After any code change with `npm run dev`, click the reload icon in `chrome://extensions`, then reopen the side panel.

## Architecture

### Build output

Vite builds everything into `dist/`:

| Output | Source |
|--------|--------|
| `dist/sidepanel.html` | `sidepanel.html` + `src/sidepanel/` |
| `dist/options.html` | `options.html` + `src/options/` |
| `dist/background.js` | `src/background.ts` |
| `dist/content.js` | `src/content.ts` |
| `dist/assets/chunks/` | shared React/library chunks |
| `dist/manifest.json` | copied from `manifest.json` |
| `dist/icon-128.png` | copied from root (if present) |

### Source layout (`src/`)

```
src/
├── lib/
│   ├── types.ts          — all shared TypeScript types (ContentBlock, Message, AppSettings…)
│   ├── openai-compat.ts  — Anthropic↔OpenAI format adapter + PROVIDERS preset table
│   ├── storage.ts        — chrome.storage helpers (settings, conversations)
│   ├── tools.ts          — tool registry; dispatches tool calls to implementations
│   ├── computer-use.ts   — computer tool schema; forwards actions to background.ts
│   ├── tabContext.ts     — tab targeting + the `tabContext` envelope on every result
│   ├── screenshot.ts     — screenshot dimension/byte budgeting (JPEG quality ladder)
│   ├── contextMeter.ts   — context-window usage from provider usage, or a local estimate
│   ├── fileIngest.ts     — attachments → content blocks (text, PDF pages, images, video frames)
│   ├── permissions.ts    — per-domain tool permissions; `decide()` is pure
│   ├── plans.ts          — plan mode storage (`update_plan`, approve/reject)
│   ├── shortcuts.ts      — saved prompts, projected into the `/` command menu
│   ├── scheduler.ts      — scheduled tasks; one-shot chrome.alarms from a pure `nextRun()`
│   ├── promptDispatch.ts — background → side panel prompt handoff (schedules, MCP)
│   ├── bridgeProtocol.ts — the frame protocol both bridge transports speak
│   ├── nativeBridge.ts   — native-messaging transport (off by default)
│   ├── journal.ts        — execution journal persistence (resume after worker teardown)
│   └── tabGroups.ts      — chrome.tabGroups lifecycle for task-scoped tab isolation
├── background.ts         — service worker (side panel open, keyboard shortcut, lifecycle)
├── content.ts            — content script (minimal bridge; reserved for page interaction)
├── mcpBridge.ts          — WebSocket client for the MCP relay (bridge/server.mjs)
├── sidepanel/
│   ├── main.tsx          — React entry point
│   ├── App.tsx           — root component; theme, init, panel switching
│   ├── store.ts          — Zustand store; all state + agent loop logic
│   ├── commands.ts       — slash-command table and parser
│   ├── sidepanel.css     — all styles (CSS custom properties for dark/light theming)
│   └── components/
│       ├── Header.tsx        — toolbar (new chat, history, settings buttons)
│       ├── Chat.tsx          — scrollable message list
│       ├── Message.tsx       — renders a single message (markdown + tool blocks)
│       ├── MessageInput.tsx  — textarea, file attach, send/stop buttons
│       ├── ToolCall.tsx      — collapsible tool_use and tool_result block UIs
│       ├── SettingsPanel.tsx — in-panel settings (provider, tokens, computer use…)
│       └── HistoryPanel.tsx  — conversation list with delete
└── options/
    ├── main.tsx          — options page entry
    └── App.tsx           — full-page settings form
```

### Request flow

```
User types → MessageInput → store.sendMessage()
    ↓
createOpenAICompatibleFetch(providerConfig)   ← src/lib/openai-compat.ts
    ↓
Anthropic-format POST to https://api.anthropic.com/v1/messages
    ↓   (intercepted by custom fetch)
Translated to OpenAI /chat/completions → provider
    ↓
OpenAI SSE response → converted back to Anthropic SSE format
    ↓
store parses SSE events → updates Zustand state → React re-renders
```

### Agent loop (in `store.ts`)

`sendMessage()` runs a `while(true)` loop:
1. POST to `/v1/messages` (streaming)
2. Parse SSE events: accumulate text/tool-use blocks incrementally
3. If `stop_reason !== 'tool_use'` → break
4. Execute tool calls via `src/lib/tools.ts` → `executeTool()`
5. Append tool results as a new `user` message, loop

### Provider configuration

Stored in `chrome.storage.local` under key `"settings"` — `getSettings()` migrates any legacy `chrome.storage.sync` copy on first read and then removes it. The `PROVIDERS` table in `src/lib/openai-compat.ts` defines presets (baseURL, defaultModel, modelMap, vision/tools support). Users configure via Settings panel or Options page. No API key is hardcoded — Pollinations.ai is the default because it's free and key-free.

### Computer use

`src/lib/computer-use.ts` owns the tool schema and forwards every action to `background.ts`, which executes it. Input (click, type, key, scroll, drag) goes through the CDP `Input` domain via `chrome.debugger`, so the manifest declares the `debugger` permission — events are real browser input, not DOM-synthesized. DOM reads (`read_page`, `read_page_state`, `get_page_text`, the form actions) use `chrome.scripting.executeScript`, and screenshots use `chrome.tabs.captureVisibleTab` with CDP `Page.captureScreenshot` as the fallback. Coordinates are CSS pixels on the target tab.

### Native messaging host (optional)

`settings.nativeMessagingEnabled` (default off) makes the extension also open `chrome.runtime.connectNative('com.claude_free.bridge')` alongside the WebSocket relay. Both transports speak the frame protocol in `src/lib/bridgeProtocol.ts`, so a command arriving over either path is handled identically. With the setting off nothing is opened, so a user without a host installed is unaffected.

Host manifest (`com.claude_free.bridge.json`):

```json
{
  "name": "com.claude_free.bridge",
  "description": "Claude Free native messaging bridge",
  "path": "/absolute/path/to/claude-free-bridge",
  "type": "stdio",
  "allowed_origins": ["chrome-extension://<EXTENSION_ID>/"]
}
```

Where it goes:

- **Windows** — save the manifest anywhere, then set the default value of `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.claude_free.bridge` to its full path. `path` must be an `.exe` or a `.bat` wrapper.
- **macOS** — `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/com.claude_free.bridge.json`
- **Linux** — `~/.config/google-chrome/NativeMessagingHosts/com.claude_free.bridge.json`

Host names allow only lowercase letters, digits, underscores and dots — hence the underscore in `claude_free`.

### Adding the CSP when adding a new provider

The manifest's `content_security_policy.extension_pages` `connect-src` directive must include the provider's origin. Add the new URL there and rebuild.

## Key constraints

- `src/lib/openai-compat.ts` is the TypeScript counterpart to the legacy `openai-compat-fetch.js` in the root. They share the same logic; keep them in sync if the translation layer changes.
- `content.ts` runs in `document_idle` on all URLs. Keep it lightweight — no heavy imports.
- `background.ts` is an ES module service worker. Chrome MV3 service workers wake up on demand; don't rely on in-memory state surviving between events.
- Conversation history and settings both persist in `chrome.storage.local` (unlimited storage permission). `chrome.storage.sync` is not used — its 8 KB per-item cap threw on long custom system prompts, so `getSettings()` migrates and clears any legacy sync copy.
