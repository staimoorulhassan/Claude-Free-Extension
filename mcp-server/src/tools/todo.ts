import { z } from "zod/v4";

interface TodoItem {
  id: number;
  task: string;
  done: boolean;
  createdAt: string;
}

const todos: TodoItem[] = [];
let nextId = 1;

export const todoTools = {
  "todo-add": {
    description: "Add a new todo/task to the in-memory task list.",
    inputSchema: z.object({ task: z.string().describe("Description of the task to add") }),
    handler: async ({ task }: { task: string }) => {
      const item: TodoItem = { id: nextId++, task, done: false, createdAt: new Date().toISOString() };
      todos.push(item);
      return { content: [{ type: "text" as const, text: `✅ Added todo #${item.id}: ${item.task}` }] };
    },
  },

  "todo-list": {
    description: "List all current todos/tasks.",
    inputSchema: z.object({ showDone: z.boolean().describe("Include completed tasks (default: true)").default(true) }),
    handler: async ({ showDone }: { showDone: boolean }) => {
      const filtered = showDone ? todos : todos.filter(t => !t.done);
      if (filtered.length === 0) return { content: [{ type: "text" as const, text: "📋 No todos found." }] };
      return { content: [{ type: "text" as const, text: `📋 Todos (${filtered.length}):\n\n${filtered.map(t => `${t.done ? "✅" : "⬜"} #${t.id}: ${t.task}`).join("\n")}` }] };
    },
  },

  "todo-complete": {
    description: "Mark a todo as completed.",
    inputSchema: z.object({ id: z.number().describe("ID of the todo to mark as completed") }),
    handler: async ({ id }: { id: number }) => {
      const item = todos.find(t => t.id === id);
      if (!item) return { content: [{ type: "text" as const, text: `❌ Todo #${id} not found.` }], isError: true };
      item.done = true;
      return { content: [{ type: "text" as const, text: `✅ Completed todo #${item.id}: ${item.task}` }] };
    },
  },

  "todo-remove": {
    description: "Remove a todo from the list.",
    inputSchema: z.object({ id: z.number().describe("ID of the todo to remove") }),
    handler: async ({ id }: { id: number }) => {
      const index = todos.findIndex(t => t.id === id);
      if (index === -1) return { content: [{ type: "text" as const, text: `❌ Todo #${id} not found.` }], isError: true };
      const removed = todos.splice(index, 1)[0];
      return { content: [{ type: "text" as const, text: `🗑️ Removed todo #${removed.id}: ${removed.task}` }] };
    },
  },
};
