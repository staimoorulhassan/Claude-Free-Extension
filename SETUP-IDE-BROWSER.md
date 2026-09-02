# Let your IDE use your browser — setup guide

This connects **Claude Desktop, VS Code, Cursor, Windsurf, or a CLI** to the Claude
Free Chrome extension, so your AI assistant can open pages, click things, read what
went wrong, and test your web app in your real browser.

You need to do **three things once**. After that it just works.

---

## Step 1 — Install the extension

1. Download or clone this repository.
2. Open `chrome://extensions` in Chrome.
3. Turn on **Developer mode** (top-right toggle).
4. Click **Load unpacked** and pick the `dist` folder inside this project.

If there is no `dist` folder yet, open a terminal in the project folder and run:

```bash
npm install
npm run build
```

Then open the extension and set your API key and model in its settings — the IDE
reuses whatever the extension is already configured with, so you only configure it
in one place.

## Step 2 — Build the connector

In a terminal, in the project folder:

```bash
cd mcp-server
npm install
npm run build
```

## Step 3 — Tell your IDE about it

Pick your tool below, paste the config, and **replace `/absolute/path/to/` with the
real location of this project**. On Windows use double backslashes, like
`C:\Users\you\Claude-Free-Extension\mcp-server\dist\index.js`.

### Claude Desktop

Open **Settings → Developer → Edit Config**, or edit the file directly:

- **Windows:** `%APPDATA%\Claude\claude_desktop_config.json`
- **macOS:** `~/Library/Application Support/Claude/claude_desktop_config.json`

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

Restart Claude Desktop. You should see the browser tools appear in the tools menu.

### VS Code

Create `.vscode/mcp.json` in your workspace:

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

Edit `~/.cursor/mcp.json` (same shape as Claude Desktop, using `"mcpServers"`).

### Windsurf

Edit your Windsurf MCP config (same shape as Claude Desktop).

### Any CLI or MCP client

Run the server over stdio directly:

```bash
node /absolute/path/to/mcp-server/dist/index.js
```

That is the whole setup. **You never have to start a server yourself** — the
connector launches the local relay the first time a browser tool is used, and the
extension connects to it automatically.

---

## Check that it worked

Ask your assistant:

> Check the browser status.

It should report that the relay is running and the extension is connected. If the
extension shows as not connected, make sure Chrome is open with the extension
enabled — it reconnects within a few seconds on its own.

## What you can now ask for

- *"Open localhost:3000, click Sign in, and tell me if anything errors in the console."*
- *"Test the checkout flow and report which step fails."*
- *"Screenshot the pricing page at mobile width."*
- *"Run this JavaScript on the page and tell me what it returns."*

The assistant sees console errors and failed network requests from every step, so
when something breaks it can tell you what broke — and fix it — before moving on.

## The ten browser tools

| Tool | What it does |
|---|---|
| `browser-status` | Is the bridge up and is Chrome connected? Start here when something is off. |
| `browser-config` | What provider, model, and settings is the extension using? Flags missing setup. |
| `browser-execute` | Run one browser action — all 30 of them, from `navigate` to `execute_js`. |
| `browser-list-tabs` | Every open tab with its id, title, url, window and group — the step before targeting one. |
| `browser-console` | The page's console messages, errors-only or filtered by a regex. |
| `browser-network` | The page's network requests, filtered by url pattern. |
| `browser-shortcuts` | List the user's saved prompts. |
| `browser-run-shortcut` | Run one saved prompt in the extension's side panel. |
| `browser-diagnostics` | Console errors, failed requests, viewport, and page content right now. |
| `browser-test` | Run a scripted test with assertions and get pass/fail per step. |

By default these act on the **last-focused window's active tab** — your IDE having
focus does not change which Chrome tab that is. To pin one, call `browser-list-tabs`
and pass the id as `target_tab_id`; every result names the tab it actually ran on.

---

## If something goes wrong

**"Browser extension is not connected"** — Chrome is closed, or the extension is
disabled at `chrome://extensions`. Open Chrome; it reconnects by itself. If you
just rebuilt, click the ↻ reload icon on the extension card.

**"No API key is set"** or **"Computer use is disabled"** — open the extension's
settings and fix it there. `browser-config` tells you exactly which one is missing.

**Nothing happens in the IDE** — the path in your config is probably wrong. It must
be an absolute path ending in `mcp-server/dist/index.js`, and `npm run build` in
`mcp-server` must have been run.

**Port 8472 is already in use** — something else has the port. Set a different one
for both sides with the `CLAUDE_BRIDGE_PORT` environment variable, and update
`connect-src` in `manifest.json` to match, then rebuild and reload the extension.

## One thing to know about security

The bridge listens only on `127.0.0.1`, so nothing outside your computer can reach
it. But it has **no password and no site restrictions** — any program running on
your machine that can reach the port can drive your browser using sessions you are
already logged into. That is fine on your own development machine; do not run it on
a shared or untrusted computer. Close the relay when you are done, or simply quit
your IDE.

Your API keys are never sent through the bridge — the IDE can only learn *whether*
a key is set, never its value.
