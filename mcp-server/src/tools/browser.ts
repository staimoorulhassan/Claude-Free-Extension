/**
 * Browser tools — drive the Claude Free Chrome extension from any MCP client.
 *
 *   this MCP server --HTTP--> bridge relay --WebSocket--> Claude Free extension
 *
 * The relay (bridge/server.mjs) is dependency-free and is auto-spawned on first
 * use, so a non-technical user only has to add this MCP server to their client.
 */

import { z } from "zod/v4";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const BRIDGE_HOST = process.env.CLAUDE_BRIDGE_HOST || "127.0.0.1";
const BRIDGE_PORT = Number(process.env.CLAUDE_BRIDGE_PORT || 8472);
const BRIDGE_URL = `http://${BRIDGE_HOST}:${BRIDGE_PORT}`;

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** Locate bridge/server.mjs whether we run from dist/ or src/. */
function findRelayScript(): string | null {
  const override = process.env.CLAUDE_BRIDGE_SCRIPT;
  if (override && existsSync(override)) return override;
  for (let up = 1; up <= 5; up++) {
    const candidate = path.resolve(HERE, ...Array(up).fill(".."), "bridge", "server.mjs");
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

async function fetchJson(url: string, init?: RequestInit, timeoutMs = 150_000): Promise<any> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, { ...init, signal: controller.signal });
    const text = await resp.text();
    try {
      return JSON.parse(text);
    } catch {
      throw new Error(`Relay returned non-JSON (HTTP ${resp.status}): ${text.slice(0, 200)}`);
    }
  } finally {
    clearTimeout(timer);
  }
}

async function relayHealth(timeoutMs = 1_500): Promise<any | null> {
  try {
    return await fetchJson(`${BRIDGE_URL}/health`, undefined, timeoutMs);
  } catch {
    return null;
  }
}

let spawnAttempted = false;

/** Make sure the relay is listening, spawning it detached if it is not. */
async function ensureRelay(): Promise<{ ok: boolean; error?: string }> {
  if (await relayHealth()) return { ok: true };

  if (!spawnAttempted) {
    spawnAttempted = true;
    const script = findRelayScript();
    if (!script) {
      return {
        ok: false,
        error:
          "Bridge relay script not found. Expected bridge/server.mjs next to the " +
          "extension, or set CLAUDE_BRIDGE_SCRIPT to its absolute path.",
      };
    }
    try {
      const child = spawn(process.execPath, [script, "--port", String(BRIDGE_PORT)], {
        detached: true,
        stdio: "ignore",
        cwd: path.dirname(path.dirname(script)),
      });
      child.unref();
    } catch (e: any) {
      return { ok: false, error: `Failed to start the bridge relay: ${e?.message ?? String(e)}` };
    }
  }

  // Give the freshly spawned relay a moment to bind the port.
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 150));
    if (await relayHealth(800)) return { ok: true };
  }
  return { ok: false, error: `Bridge relay did not become reachable at ${BRIDGE_URL}.` };
}

async function callBridge(pathname: string, body?: unknown, timeoutMs?: number): Promise<any> {
  const ready = await ensureRelay();
  if (!ready.ok) return { ok: false, error: ready.error };
  const init: RequestInit = body === undefined
    ? { method: "GET" }
    : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
  try {
    return await fetchJson(BRIDGE_URL + pathname, init, timeoutMs);
  } catch (e: any) {
    return { ok: false, error: `Bridge request failed: ${e?.message ?? String(e)}` };
  }
}

/* ------------------------------------------------------------------ *
 * Result shaping
 * ------------------------------------------------------------------ */

interface ParsedResult {
  viewport: string | null;
  consoleErrors: string[];
  networkErrors: string[];
  pageContent: string;
  images: { mimeType: string; data: string }[];
}

/**
 * Split the extension's result blocks into structured fields. The extension
 * emits diagnostics as leading lines ("Console errors (N): …"), so they are
 * lifted out of the page content here.
 */
function parseResult(blocks: any): ParsedResult {
  const out: ParsedResult = { viewport: null, consoleErrors: [], networkErrors: [], pageContent: "", images: [] };
  if (!Array.isArray(blocks)) return out;

  const contentLines: string[] = [];
  for (const block of blocks) {
    if (block?.type === "image" && block?.source?.data) {
      out.images.push({ mimeType: block.source.media_type || "image/png", data: block.source.data });
      continue;
    }
    if (typeof block?.text !== "string") continue;
    for (const line of block.text.split("\n")) {
      const consoleMatch = /^Console errors \(\d+\): (.*)$/.exec(line);
      if (consoleMatch) {
        out.consoleErrors.push(...consoleMatch[1].split(" | ").filter(Boolean));
        continue;
      }
      const networkMatch = /^Network errors \(\d+\): (.*)$/.exec(line);
      if (networkMatch) {
        out.networkErrors.push(...networkMatch[1].split(" | ").filter(Boolean));
        continue;
      }
      const viewportMatch = /^Viewport: (.+)$/.exec(line);
      if (viewportMatch) {
        out.viewport = viewportMatch[1];
        continue;
      }
      contentLines.push(line);
    }
  }
  out.pageContent = contentLines.join("\n").trim();
  return out;
}

/** Build MCP content blocks: one JSON summary, plus any screenshots as images. */
function toContent(summary: unknown, images: { mimeType: string; data: string }[] = []) {
  const content: any[] = [{ type: "text" as const, text: JSON.stringify(summary, null, 2) }];
  for (const img of images) {
    content.push({ type: "image" as const, data: img.data, mimeType: img.mimeType });
  }
  return content;
}

function errorResult(message: string, extra: Record<string, unknown> = {}) {
  return { content: toContent({ ok: false, error: message, ...extra }), isError: true };
}

/* ------------------------------------------------------------------ *
 * Action schema — the extension's full computer-tool surface
 * ------------------------------------------------------------------ */

const ACTIONS = [
  "web_search", "web_fetch", "discover_site", "sitemap_urls",
  "screenshot", "navigate", "read_page", "read_page_state", "get_page_text",
  "find", "tabs_context",
  "left_click", "right_click", "double_click", "middle_click", "click_element",
  "type", "type_text", "key", "scroll", "left_click_drag",
  "wait", "execute_js", "manage_tabs", "ask_user",
] as const;

const actionFields = {
  action: z.enum(ACTIONS).describe("Which browser operation to perform"),
  url: z.string().optional().describe("navigate / web_fetch / discover_site / sitemap_urls: target URL"),
  query: z.string().optional().describe("web_search: search query"),
  text: z.string().optional().describe("type / type_text: text to type. key: key name such as Enter, Tab, Escape, ctrl+a"),
  coordinate: z.array(z.number()).length(2).optional().describe("Click/scroll target as [x, y] in viewport pixels"),
  start_coordinate: z.array(z.number()).length(2).optional().describe("left_click_drag: drag start as [x, y]"),
  ref_id: z.string().optional().describe("click_element: element ref id from a read_page accessibility tree"),
  selector: z.string().optional().describe("click_element / find: CSS selector"),
  filter: z.string().optional().describe("read_page / read_page_state: accessibility-tree filter"),
  direction: z.enum(["up", "down", "left", "right"]).optional().describe("scroll direction"),
  num_clicks: z.number().optional().describe("scroll: number of wheel clicks"),
  duration: z.number().optional().describe("wait: seconds to wait"),
  submit: z.boolean().optional().describe("type_text: press Enter after typing"),
  include_vision: z.boolean().optional().describe("read_page_state: also attach a screenshot"),
  script: z.string().optional().describe("execute_js: JavaScript to run in the page's own context (DOM edits, viewport/device simulation, patching fetch/XHR to intercept network). Use `return` to send a value back, or end with the expression you want; `await` is allowed."),
  op: z.enum(["open", "switch", "close", "group_status"]).optional().describe("manage_tabs operation"),
  tab_id: z.number().optional().describe("manage_tabs: target tab id"),
  prompt: z.string().optional().describe("ask_user: question to show the user"),
  requires_manual_action: z.boolean().optional().describe("ask_user: the user must act in the browser"),
  domain: z.string().optional().describe("discover_site / sitemap_urls: domain to inspect"),
  max_chars: z.number().optional().describe("web_fetch / get_page_text: cap on returned characters"),
};

/* ------------------------------------------------------------------ *
 * Tools
 * ------------------------------------------------------------------ */

export const browserTools = {
  "browser-status": {
    description:
      "Check whether the browser bridge is running and the Claude Free Chrome extension is connected. " +
      "Call this first if any other browser tool reports a connection problem. Starts the local relay automatically.",
    inputSchema: z.object({}),
    handler: async () => {
      const health = await relayHealth(2_500);
      if (!health) {
        const started = await ensureRelay();
        if (!started.ok) {
          return errorResult(started.error ?? "Bridge relay unreachable.", {
            hint: "Run: node bridge/server.mjs",
          });
        }
      }
      const data = (await relayHealth(2_500)) ?? {};
      const connected = Boolean(data?.extension?.connected);
      return {
        content: toContent({
          ok: true,
          relayRunning: true,
          extensionConnected: connected,
          extension: data.extension ?? null,
          relay: data.relay ?? null,
          commandsForwarded: data.commandsForwarded ?? 0,
          hint: connected
            ? "Ready. You can drive the browser with browser-execute."
            : "The relay is up but Chrome has not connected. Open Chrome, make sure the Claude Free extension is enabled, then retry — it reconnects within a few seconds.",
        }),
      };
    },
  },

  "browser-config": {
    description:
      "Read the extension's own model configuration (provider, base URL, default model, computer-use and approval settings). " +
      "API keys are never returned — only whether one is present. Use this to verify the extension is configured before running browser work.",
    inputSchema: z.object({}),
    handler: async () => {
      const reply = await callBridge("/config", undefined, 20_000);
      if (!reply?.ok) {
        return errorResult(reply?.error ?? "Could not read the extension configuration.");
      }
      const cfg = reply.config ?? {};
      const problems: string[] = [];
      if (!cfg.hasApiKey) problems.push("No API key is set in the extension.");
      if (!cfg.computerUseEnabled) problems.push("Computer use is disabled in the extension settings.");
      return {
        content: toContent({
          ok: true,
          config: cfg,
          problems,
          hint: problems.length
            ? "Fix these in the extension options page before asking it to drive the browser."
            : "Extension configuration looks usable.",
        }),
      };
    },
  },

  "browser-execute": {
    description:
      "Run one browser action in the user's real Chrome via the Claude Free extension. Covers the full computer-tool " +
      "surface: navigate, screenshot, read_page (accessibility tree), get_page_text, find, clicks, drag, type, key, " +
      "scroll, wait, execute_js (inject JavaScript, mutate the DOM, hook network calls, simulate viewport/device), " +
      "manage_tabs, web_search, web_fetch, discover_site, sitemap_urls, read_page_state, tabs_context and ask_user. " +
      "Returns a JSON summary with page content, console errors, network errors and timing, plus any screenshot as an image.",
    inputSchema: z.object({
      ...actionFields,
      timeoutMs: z.number().optional().describe("Override the 120s default timeout for this action"),
    }),
    handler: async (args: any) => {
      const { timeoutMs, ...action } = args ?? {};
      const payload: Record<string, unknown> = { ...action };
      for (const k of Object.keys(payload)) {
        if (payload[k] === undefined) delete payload[k];
      }
      if (timeoutMs) payload.__timeoutMs = timeoutMs;

      const reply = await callBridge("/execute", payload, (timeoutMs ?? 120_000) + 10_000);
      if (!reply?.ok) {
        return errorResult(reply?.error ?? "The browser action failed.", {
          action: action.action,
          durationMs: reply?.durationMs,
          hint: "Run browser-status to check the connection, or browser-config to check the extension setup.",
        });
      }
      const parsed = parseResult(reply.result);
      return {
        content: toContent(
          {
            ok: true,
            action: action.action,
            durationMs: reply.durationMs ?? null,
            viewport: parsed.viewport,
            pageContent: parsed.pageContent,
            consoleErrors: parsed.consoleErrors,
            networkErrors: parsed.networkErrors,
            screenshots: parsed.images.length,
            error: null,
          },
          parsed.images
        ),
      };
    },
  },

  "browser-diagnostics": {
    description:
      "Collect the current page's developer diagnostics: accessibility-tree content, viewport, console errors and " +
      "failed network requests captured since the last read. Use after a click or navigation to see what broke.",
    inputSchema: z.object({
      includeScreenshot: z.boolean().default(false).describe("Also attach a screenshot of the page"),
      filter: z.string().optional().describe("Optional accessibility-tree filter"),
    }),
    handler: async ({ includeScreenshot, filter }: { includeScreenshot: boolean; filter?: string }) => {
      const action: Record<string, unknown> = { action: "read_page_state", include_vision: includeScreenshot };
      if (filter) action.filter = filter;
      const reply = await callBridge("/execute", action, 90_000);
      if (!reply?.ok) return errorResult(reply?.error ?? "Could not read page diagnostics.");
      const parsed = parseResult(reply.result);
      return {
        content: toContent(
          {
            ok: true,
            durationMs: reply.durationMs ?? null,
            viewport: parsed.viewport,
            consoleErrors: parsed.consoleErrors,
            networkErrors: parsed.networkErrors,
            clean: parsed.consoleErrors.length === 0 && parsed.networkErrors.length === 0,
            pageContent: parsed.pageContent,
          },
          parsed.images
        ),
      };
    },
  },

  "browser-test": {
    description:
      "Run a scripted browser test in the user's real Chrome and report pass/fail per step. Each step is a browser " +
      "action plus optional assertions (expectContains / expectNotContains / expectMaxDurationMs). Console errors and " +
      "failed network requests are captured for every step and reported whether or not they fail the test. " +
      "Use this to verify a web app after a code change, then read the returned failures to decide what to fix.",
    inputSchema: z.object({
      name: z.string().describe("Name of this test, used in the report"),
      steps: z
        .array(
          z.object({
            ...actionFields,
            label: z.string().optional().describe("Human-readable name for this step"),
            expectContains: z.array(z.string()).optional().describe("Every string must appear in the step's page content"),
            expectNotContains: z.array(z.string()).optional().describe("None of these strings may appear in the step's page content"),
            expectMaxDurationMs: z.number().optional().describe("Fail the step if it takes longer than this"),
            timeoutMs: z.number().optional().describe("Per-step timeout override"),
          })
        )
        .min(1)
        .describe("Ordered list of actions to perform"),
      stopOnFailure: z.boolean().default(true).describe("Stop at the first failing step (default true)"),
      failOnConsoleErrors: z.boolean().default(true).describe("Treat page console errors as test failures (default true)"),
      failOnNetworkErrors: z
        .boolean()
        .default(false)
        .describe("Treat failed network requests as test failures. Default false because incidental 404s (favicons, analytics) are common; they are always reported either way."),
    }),
    handler: async (args: any) => {
      const {
        name,
        steps,
        stopOnFailure = true,
        failOnConsoleErrors = true,
        failOnNetworkErrors = false,
      } = args ?? {};

      const ready = await ensureRelay();
      if (!ready.ok) return errorResult(ready.error ?? "Bridge relay unreachable.", { test: name });

      const health = await relayHealth(2_500);
      if (!health?.extension?.connected) {
        return errorResult(
          "The Claude Free extension is not connected to the bridge, so the test cannot run.",
          { test: name, hint: "Open Chrome with the extension enabled and retry." }
        );
      }

      const report: any[] = [];
      const allConsoleErrors: string[] = [];
      const allNetworkErrors: string[] = [];
      const images: { mimeType: string; data: string }[] = [];
      const startedAt = Date.now();
      let stoppedEarly = false;

      for (let i = 0; i < steps.length; i++) {
        const step = steps[i] ?? {};
        const { label, expectContains, expectNotContains, expectMaxDurationMs, timeoutMs, ...action } =
          step;
        const payload: Record<string, unknown> = { ...action };
        for (const k of Object.keys(payload)) {
          if (payload[k] === undefined) delete payload[k];
        }
        if (timeoutMs) payload.__timeoutMs = timeoutMs;

        const reply = await callBridge("/execute", payload, (timeoutMs ?? 120_000) + 10_000);
        const parsed = parseResult(reply?.result);
        allConsoleErrors.push(...parsed.consoleErrors);
        allNetworkErrors.push(...parsed.networkErrors);
        for (const img of parsed.images) {
          if (images.length < 4) images.push(img);
        }

        const assertions: any[] = [];
        const haystack = parsed.pageContent;

        if (reply?.ok) {
          for (const needle of expectContains ?? []) {
            assertions.push({
              kind: "contains",
              expected: needle,
              ok: haystack.includes(needle),
              detail: haystack.includes(needle) ? null : "Not found in page content",
            });
          }
          for (const needle of expectNotContains ?? []) {
            assertions.push({
              kind: "notContains",
              expected: needle,
              ok: !haystack.includes(needle),
              detail: haystack.includes(needle) ? "Unexpectedly present in page content" : null,
            });
          }
          if (typeof expectMaxDurationMs === "number") {
            const took = reply.durationMs ?? 0;
            assertions.push({
              kind: "maxDuration",
              expected: expectMaxDurationMs,
              ok: took <= expectMaxDurationMs,
              detail: took <= expectMaxDurationMs ? null : `Took ${took}ms`,
            });
          }
          if (failOnConsoleErrors && parsed.consoleErrors.length) {
            assertions.push({
              kind: "noConsoleErrors",
              expected: 0,
              ok: false,
              detail: `${parsed.consoleErrors.length} console error(s)`,
            });
          }
          if (failOnNetworkErrors && parsed.networkErrors.length) {
            assertions.push({
              kind: "noNetworkErrors",
              expected: 0,
              ok: false,
              detail: `${parsed.networkErrors.length} failed request(s)`,
            });
          }
        }

        const executed = Boolean(reply?.ok);
        const assertionsPassed = assertions.every((a) => a.ok);
        const stepOk = executed && assertionsPassed;

        report.push({
          index: i,
          label: label ?? action.action ?? `step ${i}`,
          action: action.action,
          ok: stepOk,
          durationMs: reply?.durationMs ?? null,
          error: executed ? null : reply?.error ?? "Action did not execute",
          assertions,
          consoleErrors: parsed.consoleErrors,
          networkErrors: parsed.networkErrors,
          pageExcerpt: haystack.length > 400 ? haystack.slice(0, 400) + "…" : haystack,
        });

        if (!stepOk && stopOnFailure) {
          stoppedEarly = i < steps.length - 1;
          break;
        }
      }

      const failed = report.filter((s) => !s.ok);
      return {
        content: toContent(
          {
            ok: failed.length === 0 && !stoppedEarly,
            test: name,
            summary: `${report.length - failed.length}/${steps.length} step(s) passed`,
            total: steps.length,
            run: report.length,
            passed: report.length - failed.length,
            failed: failed.length,
            skipped: steps.length - report.length,
            stoppedEarly,
            durationMs: Date.now() - startedAt,
            consoleErrors: allConsoleErrors,
            networkErrors: allNetworkErrors,
            firstFailure: failed[0]
              ? {
                  step: failed[0].index,
                  label: failed[0].label,
                  error: failed[0].error,
                  failedAssertions: failed[0].assertions.filter((a: any) => !a.ok),
                }
              : null,
            steps: report,
          },
          images
        ),
        ...(failed.length ? { isError: true } : {}),
      };
    },
  },
};
