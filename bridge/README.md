# Browser Bridge — let your IDE drive Chrome

This directory contains the **relay** that connects an IDE (Claude Desktop, VS Code,
Cursor, Windsurf, a CLI, or anything else that speaks MCP) to the Claude Free Chrome
extension. The IDE sends a command, the extension performs it in your real browser,
and the result — page content, console errors, failed requests, screenshots — comes
straight back to the IDE.

## How it fits together

```
IDE / MCP client  ──stdio──▶  mcp-server  ──HTTP──▶  bridge relay  ◀──WebSocket──  Chrome extension
     (Claude Desktop,          (10 browser             (this dir,                    (Claude Free,
      VS Code, Cursor,          tools)                 127.0.0.1:8472)                MV3 service worker)
      Windsurf, CLI)
```

### Why a relay instead of a server inside the extension

A Manifest V3 service worker **cannot listen on a TCP port** — `chrome.sockets.*`
was part of the removed Chrome Apps platform and has no MV3 replacement. A service
worker *can* open **outbound** WebSocket connections, so the topology is inverted:
the tiny Node relay listens, and the extension dials in as a client. Functionally
you get the same thing an in-extension HTTP server would have given you, and it
also survives the extension reloading, Chrome restarting, or the worker sleeping.

Two details make this reliable rather than merely working:

- The relay pings every 20 seconds. Since Chrome 116, WebSocket activity counts
  toward service-worker lifetime, so the ping doubles as a keep-alive that stops
  Chrome from evicting the worker mid-task.
- The extension reconnects on its own with exponential backoff (1s → 30s), so
  starting things in any order is fine.

## Running it

You normally **do not start this by hand** — the MCP server spawns it on first use.
To run it yourself:

```bash
node bridge/server.mjs                 # 127.0.0.1:8472
node bridge/server.mjs --port 9000     # different port
node bridge/server.mjs --verbose       # log every command
```

`CLAUDE_BRIDGE_PORT` and `CLAUDE_BRIDGE_VERBOSE=1` work as environment variables too.
The relay has **zero dependencies** — it imports only `node:http` and `node:crypto`,
so there is nothing to `npm install`. Starting a second copy on a busy port is safe:
it detects the port is taken, assumes the first one is live, and exits quietly.

All logging goes to **stderr**, leaving stdout clean for callers that pipe it.

## HTTP API

Anything that can make an HTTP request can drive the browser — you are not limited
to MCP. This is the whole surface:

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/health` | Relay state, whether an extension is connected, uptime, commands forwarded |
| `GET` | `/config` | The extension's model configuration (API keys reduced to `hasApiKey`) |
| `POST` | `/execute` | Run one action; body is the action object, plus optional `__timeoutMs` |
| `POST` | `/batch` | Run `{ steps: [...], stopOnFailure?: bool }` in order |
| `WS` | `/extension` | Where the extension connects (not for callers) |

```bash
curl http://127.0.0.1:8472/health

curl -X POST http://127.0.0.1:8472/execute \
  -H 'Content-Type: application/json' \
  -d '{"action":"navigate","url":"https://example.com"}'

curl -X POST http://127.0.0.1:8472/execute \
  -H 'Content-Type: application/json' \
  -d '{"action":"execute_js","code":"document.title"}'
```

Requests never hang forever and never reject: if no extension is connected, or it
disconnects mid-command, or it exceeds the 120-second default timeout, you get a
normal JSON body with `ok: false` and an actionable `error` string.

## Tests

```bash
node bridge/ws-selftest.mjs   # 13 assertions: WS handshake, framing, 70KB frames, batch semantics
node bridge/e2e-test.mjs      # 42 assertions: real MCP server over stdio → relay → fake extension
```

`ws-selftest.mjs` exercises the relay against a hand-rolled masked WebSocket client.
`e2e-test.mjs` spawns the **actual** MCP server and asserts the whole path end to
end, including that screenshots arrive as MCP image blocks, that API keys are never
leaked by `browser-config`, and that every tool degrades gracefully when Chrome is
closed. Neither test needs Chrome — both drive a faithful fake extension.

## Security

The relay binds to **127.0.0.1 only**, so nothing off your machine can reach it.
There is no authentication and no domain allowlist: any local process that can
reach the port can drive your browser with your logged-in sessions. That is the
intended trade-off for a local dev tool, but it does mean you should not run this
on a shared or untrusted machine. Stop the relay when you are not using it.

API keys stored in the extension are never sent over the bridge — `/config`
reports only whether a key is present.
