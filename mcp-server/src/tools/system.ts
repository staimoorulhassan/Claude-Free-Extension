import { z } from "zod/v4";
import { execSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { homedir, platform, release, totalmem, freemem, cpus } from "node:os";

export const systemTools = {
  "system-info": {
    description: "Get system information: OS, platform, CPU, memory, Node.js version, and current working directory.",
    inputSchema: z.object({}),
    handler: async () => {
      const info = {
        platform: platform(), os: release(), arch: process.arch,
        nodeVersion: process.version, cwd: process.cwd(), home: homedir(),
        cpu: { model: cpus()[0]?.model ?? "unknown", cores: cpus().length },
        memory: { total: `${Math.round(totalmem() / 1024 / 1024 / 1024)} GB`, free: `${Math.round(freemem() / 1024 / 1024 / 1024)} GB` },
        uptime: `${Math.round(process.uptime())}s`,
      };
      return { content: [{ type: "text" as const, text: `System Information:\n${JSON.stringify(info, null, 2)}` }] };
    },
  },

  "run-command": {
    description: "Execute a shell command and return its output. Use with caution — prefer read-only commands like 'ls', 'cat', 'git status', 'git log', 'npm list', etc.",
    inputSchema: z.object({
      command: z.string().describe("Shell command to execute"),
      timeout: z.number().min(1000).max(30000).describe("Timeout in milliseconds").default(10000),
    }),
    handler: async ({ command, timeout }: { command: string; timeout: number }) => {
      try {
        const output = execSync(command, { cwd: process.cwd(), encoding: "utf-8", timeout, maxBuffer: 1024 * 1024, stdio: ["pipe", "pipe", "pipe"] });
        return { content: [{ type: "text" as const, text: `Command: ${command}\n\nOutput:\n${output}` }] };
      } catch (err: any) {
        return { content: [{ type: "text" as const, text: `Command: ${command}\nExit code: ${err.status ?? "unknown"}\n\n${err.stdout ?? ""}${err.stderr ? `\nStderr:\n${err.stderr}` : ""}` }], isError: true };
      }
    },
  },

  "get-package-info": {
    description: "Read package.json (or equivalent) to show project dependencies, scripts, and metadata.",
    inputSchema: z.object({
      path: z.string().describe("Relative path to package manifest (default: package.json)").default("package.json"),
    }),
    handler: async ({ path: pkgPath }: { path: string }) => {
      try {
        const content = await readFile(join(process.cwd(), pkgPath), "utf-8");
        const pkg = JSON.parse(content);
        return { content: [{ type: "text" as const, text: `Package info (${pkgPath}):\n${JSON.stringify({ name: pkg.name, version: pkg.version, description: pkg.description, scripts: pkg.scripts ?? {}, dependencies: pkg.dependencies ?? {}, devDependencies: pkg.devDependencies ?? {} }, null, 2)}` }] };
      } catch (err: any) {
        return { content: [{ type: "text" as const, text: `Error reading ${pkgPath}: ${err.message}` }], isError: true };
      }
    },
  },
};
