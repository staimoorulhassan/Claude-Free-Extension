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
- No API keys required
