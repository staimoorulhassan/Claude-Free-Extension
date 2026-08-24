import { z } from "zod/v4";
import { readdir, readFile } from "node:fs/promises";
import { join, relative, extname } from "node:path";

const IGNORE_DIRS = new Set([
  "node_modules", ".git", "dist", "build", ".next",
  "coverage", "__pycache__", ".cache",
]);

const IGNORE_FILES = new Set([
  ".DS_Store", "Thumbs.db", ".env.local", ".env.production",
]);

const TEXT_EXTENSIONS = new Set([
  ".ts", ".tsx", ".js", ".jsx", ".json", ".md", ".txt",
  ".yaml", ".yml", ".toml", ".css", ".scss", ".html", ".xml",
  ".py", ".go", ".rs", ".java", ".rb", ".php", ".sh",
  ".env", ".gitignore", ".dockerignore", "Dockerfile", "Makefile",
]);

async function walkDir(
  dir: string, root: string, maxDepth: number, currentDepth = 0
): Promise<string[]> {
  if (currentDepth > maxDepth) return [];
  const entries = await readdir(dir, { withFileTypes: true });
  const results: string[] = [];
  for (const entry of entries) {
    if (IGNORE_FILES.has(entry.name)) continue;
    if (entry.isDirectory()) {
      if (IGNORE_DIRS.has(entry.name)) continue;
      results.push(`${relative(root, join(dir, entry.name))}/`);
      results.push(...await walkDir(join(dir, entry.name), root, maxDepth, currentDepth + 1));
    } else {
      results.push(relative(root, join(dir, entry.name)));
    }
  }
  return results;
}

export const projectTools = {
  "list-project-tree": {
    description: "List the project directory tree up to a specified depth. Shows folders and files, ignoring common non-essential directories like node_modules and .git.",
    inputSchema: z.object({
      path: z.string().describe("Relative path from project root (use '.' for root)").default("."),
      depth: z.number().min(1).max(10).describe("Maximum directory depth to traverse").default(3),
    }),
    handler: async ({ path: relPath, depth }: { path: string; depth: number }) => {
      try {
        const root = process.cwd();
        const targetDir = join(root, relPath);
        const files = await walkDir(targetDir, targetDir, depth);
        return {
          content: [{
            type: "text" as const,
            text: files.length > 0
              ? `Project tree (from ${relPath}, max depth ${depth}):\n\n${files.join("\n")}`
              : `No files found at "${relPath}"`,
          }],
        };
      } catch (err: any) {
        return { content: [{ type: "text" as const, text: `Error: ${err.message}` }], isError: true };
      }
    },
  },

  "read-file": {
    description: "Read the contents of a file in the project. Supports reading with optional line range.",
    inputSchema: z.object({
      path: z.string().describe("Relative file path from project root"),
      startLine: z.number().min(1).optional().describe("Line number to start reading from (1-indexed)"),
      endLine: z.number().min(1).optional().describe("Line number to stop reading at (inclusive)"),
    }),
    handler: async ({ path: filePath, startLine, endLine }: { path: string; startLine?: number; endLine?: number }) => {
      try {
        const content = await readFile(join(process.cwd(), filePath), "utf-8");
        if (startLine || endLine) {
          const lines = content.split("\n");
          const start = (startLine ?? 1) - 1;
          const end = endLine ?? lines.length;
          return { content: [{ type: "text" as const, text: `${filePath} (lines ${start + 1}-${Math.min(end, lines.length)} of ${lines.length}):\n\n${lines.slice(start, end).join("\n")}` }] };
        }
        return { content: [{ type: "text" as const, text: `${filePath} (${content.split("\n").length} lines):\n\n${content}` }] };
      } catch (err: any) {
        return { content: [{ type: "text" as const, text: `Error reading ${filePath}: ${err.message}` }], isError: true };
      }
    },
  },

  "search-files": {
    description: "Search for a text pattern across project files. Returns matching lines with file paths and line numbers.",
    inputSchema: z.object({
      pattern: z.string().describe("Text or regex pattern to search for"),
      path: z.string().describe("Relative directory to search in (default: project root)").default("."),
      fileExtension: z.string().optional().describe("Limit search to files with this extension (e.g., '.ts')"),
      maxResults: z.number().min(1).max(100).describe("Maximum number of results to return").default(30),
    }),
    handler: async ({ pattern, path: searchPath, fileExtension, maxResults }: { pattern: string; path: string; fileExtension?: string; maxResults: number }) => {
      try {
        const root = join(process.cwd(), searchPath);
        const regex = new RegExp(pattern, "gi");
        const results: { file: string; line: number; text: string }[] = [];
        const files = await walkDir(root, root, 10);
        const textFiles = files.filter(f => {
          if (IGNORE_DIRS.has(f) || IGNORE_DIRS.has(f.split("/")[0])) return false;
          if (fileExtension && !f.endsWith(fileExtension)) return false;
          const ext = extname(f);
          return ext === "" || TEXT_EXTENSIONS.has(ext);
        });
        for (const file of textFiles) {
          if (results.length >= maxResults) break;
          try {
            const content = await readFile(join(root, file), "utf-8");
            const lines = content.split("\n");
            for (let i = 0; i < lines.length; i++) {
              if (regex.test(lines[i])) {
                results.push({ file, line: i + 1, text: lines[i].trim() });
                if (results.length >= maxResults) break;
              }
              regex.lastIndex = 0;
            }
          } catch { /* skip binary/unreadable files */ }
        }
        return { content: [{ type: "text" as const, text: results.length > 0 ? results.map(r => `${r.file}:${r.line}: ${r.text}`).join("\n") : `No matches found for pattern "${pattern}"` }] };
      } catch (err: any) {
        return { content: [{ type: "text" as const, text: `Error: ${err.message}` }], isError: true };
      }
    },
  },
};
