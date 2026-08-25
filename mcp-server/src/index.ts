#!/usr/bin/env node

/**
 * Freebuff MCP Server
 *
 * Exposes tools that let AI assistants (Claude Desktop, VS Code Copilot,
 * Cursor, Windsurf, etc.) interact with your development environment:
 *   - Project exploration (tree, file reading, search)
 *   - System info & command execution
 *   - In-memory task management
 *
 * Communicates over stdio using JSON-RPC (MCP protocol).
 */

import { McpServer } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { projectTools } from "./tools/project.js";
import { systemTools } from "./tools/system.js";
import { todoTools } from "./tools/todo.js";
import { browserTools } from "./tools/browser.js";

const SERVER_NAME = "freebuff-mcp-server";
const SERVER_VERSION = "1.0.0";

function createServer(): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });
  const allTools = { ...projectTools, ...systemTools, ...todoTools, ...browserTools };
  for (const [name, tool] of Object.entries(allTools)) {
    server.registerTool(name, { description: tool.description, inputSchema: tool.inputSchema }, tool.handler as any);
  }
  return server;
}

async function main() {
  const server = createServer();
  const transport = new StdioServerTransport();

  process.on("SIGINT", async () => { await server.close(); process.exit(0); });
  process.on("SIGTERM", async () => { await server.close(); process.exit(0); });

  await server.connect(transport);
  console.error(`[${SERVER_NAME} v${SERVER_VERSION}] Server started on stdio`);
}

main().catch((err) => { console.error(`[${SERVER_NAME}] Fatal error:`, err); process.exit(1); });
