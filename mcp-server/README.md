# Freebuff MCP Server

An MCP (Model Context Protocol) server that lets AI assistants connect with your development environment. Works with **Claude Desktop**, **VS Code**, **Cursor**, **Windsurf**, and any other MCP-compatible client.

## 🚀 Quick Start

```bash
npm install
npm run build
```

Then configure your AI client — see `config/` for ready-to-use templates.

## 🛠️ Available Tools

| Tool | Description |
|------|-------------|
| `list-project-tree` | Browse project directory structure |
| `read-file` | Read file contents (with optional line range) |
| `search-files` | Search for text/regex patterns across files |
| `system-info` | Get OS, CPU, memory, and Node.js info |
| `run-command` | Execute shell commands |
| `get-package-info` | Read package.json dependencies & scripts |
| `todo-add` | Add a task to the in-memory todo list |
| `todo-list` | List all current todos |
| `todo-complete` | Mark a todo as done |
| `todo-remove` | Remove a todo |

### 🌐 Browser control (needs the Claude Free Chrome extension)

These let the assistant drive your real browser — same session, same logins — and
report back what happened.

| Tool | Description |
|------|-------------|
| `browser-status` | Check the bridge and extension connection. Starts the local relay automatically. |
| `browser-config` | Read the extension's provider/model settings and flag missing setup. API keys are never returned. |
| `browser-execute` | Run one of 25 browser actions: navigate, screenshot, read_page, get_page_text, find, clicks, drag, type, key, scroll, wait, execute_js, manage_tabs, web_search, web_fetch, discover_site, sitemap_urls, read_page_state, tabs_context, ask_user |
| `browser-diagnostics` | Console errors, failed network requests, viewport and page content for the current page |
| `browser-test` | Run a scripted test with per-step assertions and get pass/fail back |

Results come back as a JSON summary — page content, console errors, network errors,
timings — with screenshots attached as image blocks. See
[`../bridge/README.md`](../bridge/README.md) for the architecture and the plain HTTP
API, and [`../SETUP-IDE-BROWSER.md`](../SETUP-IDE-BROWSER.md) for a step-by-step
setup guide.

## 📦 Client Setup

### Claude Desktop

Add to your Claude Desktop config:

- **macOS:** `~/Library/Application Support/Claude/claude_desktop_config.json`
- **Windows:** `%APPDATA%\Claude\claude_desktop_config.json`

```json
{
  "mcpServers": {
    "freebuff": {
      "command": "node",
      "args": ["/absolute/path/to/mcp-server/dist/index.js"]
    }
  }
}
```

### VS Code

Add to `.vscode/mcp.json` in your workspace:

```json
{
  "servers": {
    "freebuff": {
      "command": "node",
      "args": ["/absolute/path/to/mcp-server/dist/index.js"]
    }
  }
}
```

### Cursor

Add to `~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "freebuff": {
      "command": "node",
      "args": ["/absolute/path/to/mcp-server/dist/index.js"]
    }
  }
}
```

### Windsurf

Add to your Windsurf MCP config:

```json
{
  "mcpServers": {
    "freebuff": {
      "command": "node",
      "args": ["/absolute/path/to/mcp-server/dist/index.js"]
    }
  }
}
```

## 🔒 Security

- All communication is local via stdio — no data leaves your machine
- The `run-command` tool executes with your user permissions
- No API keys required; the extension's own keys are never sent over the bridge
- The browser bridge binds to `127.0.0.1` only, but has no authentication and no
  domain allowlist — any local process that reaches the port can drive your browser
  with your logged-in sessions. Intended for your own dev machine, not a shared one.
