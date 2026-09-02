import type { AnthropicTool, ToolUseBlock, ContentBlock } from './types';
import { executeComputerAction } from './computer-use';
import type { ComputerAction } from './computer-use';
import { COMPUTER_TOOL } from './computer-use';
import { createSteelComputer } from './steel-computer';
import type { SteelSession } from './steel-client';
import { newPlan, savePlan, type PlanStepInput } from './plans';
import { listShortcuts, resolveShortcut, commandName } from './shortcuts';

/** Plan mode (spec 002-official-parity FR-032/FR-033). The contract spells this
 * `update_plan({ steps })`; the same capability is reachable as a `computer`
 * action, where the operands are `plan_steps`/`plan_domains` because `steps` is
 * already the batch-action field on `ComputerAction`. */
export const UPDATE_PLAN_TOOL: AnthropicTool = {
  name: 'update_plan',
  description:
    'Record the steps you intend to take before acting on them. The user sees the plan and approves or rejects it. ' +
    'Approval grants access to the listed domains for this turn; a rejection comes back as {"plan_rejected":true,"reason":"…"} — ' +
    'read the reason and revise the plan instead of retrying it unchanged. Call this once, up front, for any multi-step task.',
  input_schema: {
    type: 'object',
    properties: {
      steps: {
        type: 'array',
        items: { type: 'string' },
        description: 'The ordered steps, one short sentence each.',
      },
      domains: {
        type: 'array',
        items: { type: 'string' },
        description: 'Hostnames the plan will act on, e.g. ["mail.google.com"]. Approval grants exactly these for the turn.',
      },
    },
    required: ['steps'],
  },
};

/** Saved prompts as an agent-callable surface (FR-047/FR-049). */
export const SHORTCUTS_TOOL: AnthropicTool = {
  name: 'shortcuts',
  description:
    'Read the user’s saved prompts. op="list" returns every saved prompt with its command name; ' +
    'op="get" with a name returns that prompt’s full text so you can follow it.',
  input_schema: {
    type: 'object',
    properties: {
      op: { type: 'string', enum: ['list', 'get'], description: 'Operation to perform.' },
      name: { type: 'string', description: 'Command name of the saved prompt (op="get"), e.g. "summarize" or "s:retry".' },
    },
    required: ['op'],
  },
};

export function getEnabledTools(computerUseEnabled: boolean): AnthropicTool[] {
  const tools: AnthropicTool[] = [];
  if (computerUseEnabled) tools.push(COMPUTER_TOOL);
  tools.push(UPDATE_PLAN_TOOL, SHORTCUTS_TOOL);
  return tools;
}

/** Extra context the caller can supply. Optional so the single existing call site
 * ([store.ts](../sidepanel/store.ts) `executeTool(block, steelSession)`) is unaffected. */
export interface ToolContext {
  conversationId?: string;
}

function textResult(text: string): ContentBlock[] {
  return [{ type: 'text', text }];
}

function asStepInputs(value: unknown): PlanStepInput[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (step): step is PlanStepInput =>
      typeof step === 'string' || (typeof step === 'object' && step !== null && typeof (step as { text?: unknown }).text === 'string'),
  );
}

function asDomains(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((d): d is string => typeof d === 'string') : [];
}

/** Parks a pending plan and tells the agent to wait for the verdict (FR-033). */
async function handleUpdatePlan(input: Record<string, unknown>, ctx?: ToolContext): Promise<ContentBlock[]> {
  const steps = asStepInputs(input.steps ?? input.plan_steps);
  if (steps.length === 0) {
    return textResult('update_plan needs a non-empty `steps` array of short strings.');
  }
  const plan = await savePlan(
    newPlan(ctx?.conversationId ?? 'active', steps, asDomains(input.domains ?? input.plan_domains)),
  );
  return textResult(
    JSON.stringify({
      plan_id: plan.id,
      approval: plan.approval,
      steps: plan.steps.map(s => s.text),
      domains: plan.domains,
      note: 'Plan recorded and shown to the user. Wait for approval before acting on it.',
    }),
  );
}

async function handleShortcuts(input: Record<string, unknown>): Promise<ContentBlock[]> {
  const shortcuts = await listShortcuts();
  if (input.op === 'get') {
    const wanted = typeof input.name === 'string' ? input.name : '';
    const found = resolveShortcut(shortcuts, wanted);
    return textResult(
      found
        ? JSON.stringify({ name: commandName(found.name), title: found.name, prompt: found.prompt })
        : `No saved prompt named "${wanted}". Call shortcuts with op="list" to see what exists.`,
    );
  }
  return textResult(
    JSON.stringify({
      count: shortcuts.length,
      shortcuts: shortcuts.map(s => ({ name: commandName(s.name), title: s.name, category: s.category })),
    }),
  );
}

export async function executeTool(
  block: ToolUseBlock,
  steelSession?: SteelSession | null,
  ctx?: ToolContext,
): Promise<ContentBlock[]> {
  switch (block.name) {
    case 'update_plan':
      return handleUpdatePlan(block.input, ctx);
    case 'shortcuts':
      return handleShortcuts(block.input);
    case 'computer': {
      if (block.input.action === 'update_plan') return handleUpdatePlan(block.input, ctx);
      if (steelSession) {
        const steelComputer = createSteelComputer(steelSession);
        const results = await steelComputer.execute(block.input as unknown as ComputerAction);
        return results.map(r => {
          if (r.type === 'image' && r.source) {
            return { type: 'image', source: r.source } as ContentBlock;
          }
          return { type: 'text', text: r.text ?? '' } as ContentBlock;
        });
      }
      const results = await executeComputerAction(block.input as unknown as ComputerAction);
      return results.map(r => {
        if (r.type === 'image' && r.source) {
          return { type: 'image', source: r.source } as ContentBlock;
        }
        return { type: 'text', text: r.text ?? '' } as ContentBlock;
      });
    }
    default:
      return [{ type: 'text', text: `Tool "${block.name}" is not implemented.` }];
  }
}
