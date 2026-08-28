<div align="center">

# 🤖 Claude Free Extension — Free AI Browser Assistant + Boss Mode & Computer Use (v3.9.1)

> **The best free Claude alternative for Chrome** — ChatGPT-like AI side panel with **any free LLM** (Gemini, DeepSeek, Groq, OpenRouter, Ollama). **Boss Mode**, **MCP server**, **browser automation**, black/red theme, 5 status lights, voice input & local models. No subscription. 100% open-source.

[![Version 3.9.1](https://img.shields.io/badge/version-3.9.1-ef4444.svg?style=for-the-badge)](https://github.com/staimoorulhassan/Claude-Free-Extension/releases)
[![Chrome Extension](https://img.shields.io/badge/Chrome-Manifest%20V3-4285F4?logo=googlechrome&logoColor=white)](https://developer.chrome.com/docs/extensions/mv3/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.5-3178c6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![License](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)
[![Free AI](https://img.shields.io/badge/AI-Free%20Providers-16a34a.svg)](#-supported-providers-16-free-llms)
[![MCP](https://img.shields.io/badge/MCP-Server-purple.svg)](#-mcp-server)
[![Boss Mode](https://img.shields.io/badge/Boss%20Mode-Active-red.svg)](#-whats-new-in-v390)

**Free AI in your browser. Boss Mode on. Zero API cost to start.**

[🚀 Install in 60s](#-install-in-60-seconds) · [🔥 What's New v3.9](#-whats-new-in-v390) · [🎯 16 Free Providers](#-supported-providers-16-free-llms) · [🖥️ Computer Use](#️-browser-computer-use--automation) · [🔌 MCP Server](#-mcp-server) · [📸 Screenshots](#-screenshots) · [📦 Releases](https://github.com/staimoorulhassan/Claude-Free-Extension/releases)

<img src="docs/screenshots/demo-banner.svg" width="900" alt="Claude Free Extension v3.9 - Free AI browser assistant with Boss Mode, MCP, computer use"/>

**Keywords:** `chrome extension` `free ai assistant` `claude alternative` `free chatgpt` `gemini free` `groq free` `openrouter free` `browser automation` `computer use` `mcp server` `ollama` `side panel` `ai agent`

</div>

---

## 🔥 What's New in v3.9.1

| Feature | Details |
|---|---|
| 🔴 **Boss Mode Theme** | Black → red gradient (`#000 → #8b0000`) active when Boss Mode is ON. Red glow header, backdrop blur. |
| 🔌 **MCP Connection Switch** | Settings toggle for MCP server. When **connected**, hidden **Copy MCP Code** button turns **green (#16a34a)** — one-click copy of `mcpServers` JSON for Claude Desktop / Cursor / VS Code. |
| 💡 **5 Status Lights** | Live LED row: **Boss** (red) · **LLM** (green) · **MCP** (green) · **Fast** (amber) · **Rec** (blue). Glow when ON, dim when OFF. |
| ⚡ **Fast Switch** | Low-temp, pruned-history, minimal-tokens mode for speed & cost saving. |
| 🎨 **SEO README** | Fully rewritten with keywords, badges, and attractive visuals for GitHub discovery. |

<img src="docs/screenshots/boss-mode.svg" width="900" alt="Boss Mode black red gradient theme"/>
<img src="docs/screenshots/status-lights.svg" width="900" alt="5 status lights Boss LLM MCP Fast Recommended + Copy MCP Code"/>

---

## ✨ Why Claude Free? — Free ChatGPT / Claude Alternative

Claude Free Extension is a **free AI browser assistant** — the **best free alternative to Claude Pro & ChatGPT Plus**. Instead of paying $20/mo, use **free LLMs** directly in Chrome:

- ✅ **No subscription** — Pollinations.ai works with **no API key, no signup**
- ✅ **Any provider** — Gemini (free quota), Groq (fastest free), DeepSeek (cheap), Ollama (100% local & private)
- ✅ **Browser automation** — AI sees your screen, clicks, types, scrolls, fills forms
- ✅ **Boss Mode** — maximum-authority system prompt, red theme, autonomous execution
- ✅ **MCP server** — your IDE (Claude Desktop, Cursor, Windsurf, VS Code) drives your real Chrome
- ✅ **Privacy-first** — API keys encrypted locally, never synced, open-source

> **SEO:** If you searched *free Claude AI*, *free ChatGPT Chrome extension*, *Gemini browser assistant*, *Groq Chrome extension*, *Ollama browser*, *free AI side panel* — you're in the right place.

---

## 🚀 Install in 60 seconds

> **No build needed — `dist/` is pre-built.**

1. **Download** `claude-free-extension-v3.9.1.zip` from [Latest Release](https://github.com/staimoorulhassan/Claude-Free-Extension/releases/latest) → unzip
2. Chrome → `chrome://extensions` → enable **Developer Mode** (top-right)
3. **Load unpacked** → select the unzipped folder
4. Pin 📌 "Claude Free" → press `Ctrl+E` (`Cmd+E` Mac) on any page

**Zero API key needed** — Pollinations.ai is the default and works instantly.

### Build from source

```bash
git clone https://github.com/staimoorulhassan/Claude-Free-Extension.git
cd Claude-Free-Extension
npm install && npm run build
# load dist/ as above
```

---

## 🎯 Supported Providers — 16 Free LLMs

| Provider | Free | Vision | Tools | Link |
|---|---|---|---|---|
| **Pollinations.ai** | ✅ No key | ✅ | ✅ | **Default — zero setup** |
| **Google Gemini** | ✅ Free quota | ✅ | ✅ | [aistudio.google.com](https://aistudio.google.com) |
| **Groq** | ✅ Fast & free | ❌ | ✅ | [console.groq.com](https://console.groq.com) |
| **DeepSeek** | ✅ Cheap | ❌ | ✅ | [platform.deepseek.com](https://platform.deepseek.com) |
| **Alibaba Qwen** | ✅ Free | ✅ | ✅ | dashscope |
| **OpenRouter** | ✅ Free models | ✅ | ✅ | [openrouter.ai](https://openrouter.ai) |
| **Ollama** | ✅ Local | ✅ | ✅ | No key — private |
| **LM Studio** | ✅ Local | ❌ | ✅ | No key — private |
| **Fireworks / Mistral / Kimi / Novarouter** | ✅ | ✅ | ✅ | See Settings |

Keys stored per-provider, encrypted locally. Context window per-provider drives auto-compression.

---

## 🖥️ Browser Computer Use — Automation

- 👁️ Screenshot + accessibility tree + console errors
- 🖱️ Click / type / scroll / key via Chrome DevTools Protocol
- 🔵 Blue glow + phantom cursor when agent runs
- ✅ Pre-action approval gate (always for `execute_js`)
- 🥷 Steel stealth browser + CAPTCHA solving (stub — see research.md §10)
- 📹 Action recording & replay
- 🗂️ Tab groups — "Claude Free" group isolation + `🤖 Agent: <task>` fallback
- 💾 Crash-resilient journal (`chrome.storage.local`)
- 🔢 Configurable max tool rounds (default 25)

Tools: `navigate`, `read_page_state`, `click_element`, `type_text`, `scroll`, `execute_js`, `manage_tabs`, `ask_user`, `web_search`, `web_fetch`, `discover_site`…

---

## 📸 Screenshots

<div align="center">

| Chat Panel | Provider Settings |
|---|---|
| <img src="docs/screenshots/screenshot-1-chat.svg" width="440" alt="AI chat streaming markdown"/> | <img src="docs/screenshots/screenshot-2-settings.svg" width="440" alt="Provider vault settings"/> |

<img src="docs/screenshots/screenshot-3-computer-use.svg" width="900" alt="Browser computer use blue glow approval"/>

<img src="docs/screenshots/boss-mode.svg" width="900" alt="Boss Mode black red gradient"/>
<img src="docs/screenshots/status-lights.svg" width="900" alt="Status lights MCP Fast"/>

</div>

---

## 🏗️ Architecture

```
src/background.ts        # Service worker — routing, providers, orchestration
src/content.ts + visual-indicator.ts + accessibility-tree.js
src/sidepanel/           # React UI — Chat, Header (5 lights), Settings (MCP/Fast)
src/lib/                 # Anthropic ↔ OpenAI adapter (16 providers)
bridge/server.mjs        # Relay: HTTP (IDE) ⇄ WebSocket (extension) :8472
mcp-server/              # MCP tools: project, system, todo, browser_*
```

---

## 🔌 MCP Server

```bash
cd mcp-server && npm install && npm run build
```
Add config from `mcp-server/config/` to Claude Desktop / Cursor / VS Code. Tools: `list-project-tree`, `read-file`, `search-files`, `run-command`, `browser-execute` (25 actions), `browser-diagnostics`, `browser-test` … See `mcp-server/README.md` & `SETUP-IDE-BROWSER.md`.

```
IDE ──stdio──▶ mcp-server ──HTTP──▶ bridge:8472 ◀──WS── extension
```

---

## 📋 Changelog

| Version | Highlights |
|---|---|
| **v3.9.1** | Boss Mode black/red gradient · MCP switch + green Copy MCP Code · 5 status lights · Fast switch · SEO README & new screenshots |
| **v3.8.0** | IDE ⇄ browser bridge + MCP server (10 tools) |
| **v3.7.0** | ~40% faster loop, storage & mic fixes |
| **v3.6.0** | Voice input (Web Speech API) |
| **v3.5.x** | Group confinement + tab isolation |
| **v3.4.x** | Planning flow, MCQ, memory, timeout |
| **v3.3.x** | Novarouter free Fable 5, Boss Mode, tab grouping |

[Full Releases](https://github.com/staimoorulhassan/Claude-Free-Extension/releases)

---

## 🤝 Contributing & SEO

PRs welcome! `git checkout -b feat/xyz` → `npm run build` → PR.
Add a provider by copying an adapter in `src/lib/`.

**GitHub Topics to add:** `chrome-extension` `ai-assistant` `claude-alternative` `free-ai` `chatgpt-free` `gemini` `groq` `ollama` `browser-automation` `computer-use` `mcp` `mcp-server` `side-panel` `typescript` `openrouter`

---

<div align="center">

Built by [staimoorulhassan](https://github.com/staimoorulhassan) · [Live Demo](https://claude-free-extension.vercel.app)

⭐ **Star this repo if it saved you $20/mo!** ⭐

</div>
