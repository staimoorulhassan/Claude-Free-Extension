import type { TextBlock } from './types';
import { generateId } from './storage';
import { setTurnApprovedDomains } from './permissions';

/**
 * Plan mode storage (spec 002-official-parity, FR-031-034). An `update_plan` tool
 * call parks a `pending` plan the UI shows; approving it installs a turn-scoped
 * permission grant for the plan's domains, rejecting it hands the agent a
 * structured tool result instead of throwing (FR-033).
 *
 * Plans live in chrome.storage.session: they are turn-scoped like the grant they
 * produce, so they must not survive a browser restart.
 */

export type { PlanMode } from './types';

export interface PlanStep {
  id: string;
  text: string;
  status: 'pending' | 'done' | 'skipped';
}

export interface Plan {
  id: string;
  conversationId: string;
  steps: PlanStep[];
  createdAt: number;
  approval: 'pending' | 'approved' | 'rejected';
  /** Domains the turn-scoped grant covers once the plan is approved. */
  domains: string[];
}

/** What `update_plan({ steps })` may send: plain strings or partial step objects. */
export type PlanStepInput = string | { text: string; status?: PlanStep['status'] };

const PLANS_KEY = 'plans';

export function toSteps(steps: PlanStepInput[]): PlanStep[] {
  return steps
    .map(step => (typeof step === 'string' ? { text: step } : step))
    .filter(step => !!step && typeof step.text === 'string' && step.text.trim() !== '')
    .map((step, i) => ({ id: `step_${i + 1}`, text: step.text.trim(), status: step.status ?? 'pending' }));
}

export function newPlan(conversationId: string, steps: PlanStepInput[], domains: string[] = []): Plan {
  return {
    id: `plan_${generateId()}`,
    conversationId,
    steps: toSteps(steps),
    createdAt: Date.now(),
    approval: 'pending',
    domains: [...new Set(domains.filter(Boolean))],
  };
}

async function readPlans(): Promise<Plan[]> {
  try {
    const data = await chrome.storage.session.get(PLANS_KEY);
    const list = data[PLANS_KEY] as Plan[] | undefined;
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

async function writePlans(plans: Plan[]): Promise<void> {
  try {
    await chrome.storage.session.set({ [PLANS_KEY]: plans });
  } catch (err) {
    console.warn('[Claude Free] Could not save plan (storage error):', err);
  }
}

export async function savePlan(plan: Plan): Promise<Plan> {
  const plans = await readPlans();
  await writePlans([...plans.filter(p => p.id !== plan.id), plan]);
  return plan;
}

export async function listPlans(): Promise<Plan[]> {
  return (await readPlans()).sort((a, b) => b.createdAt - a.createdAt);
}

export async function getPlan(id: string): Promise<Plan | null> {
  return (await readPlans()).find(p => p.id === id) ?? null;
}

/** The plan a conversation is currently waiting on, newest first. */
export async function getPendingPlan(conversationId: string): Promise<Plan | null> {
  return (await listPlans()).find(p => p.conversationId === conversationId && p.approval === 'pending') ?? null;
}

/** The newest approved plan for a conversation — what `planMode: 'follow_a_plan'`
 * checks before it lets any non-plan action run (FR-034). */
export async function getApprovedPlan(conversationId: string): Promise<Plan | null> {
  return (await listPlans()).find(p => p.conversationId === conversationId && p.approval === 'approved') ?? null;
}

/** Approves a plan and installs its turn-scoped domain grant (FR-032). Returns null
 * for an unknown id rather than throwing. */
export async function approvePlan(id: string): Promise<Plan | null> {
  const plan = await getPlan(id);
  if (!plan) return null;
  const approved: Plan = { ...plan, approval: 'approved' };
  await savePlan(approved);
  setTurnApprovedDomains(approved.domains);
  return approved;
}

/** The tool result a rejected plan produces — structured feedback, never a crash (FR-033). */
export function planRejectedResult(reason: string): TextBlock {
  return { type: 'text', text: JSON.stringify({ plan_rejected: true, reason }) };
}

/** Rejects a plan and returns the agent's tool result. Unknown ids still produce a
 * result, so a stale UI click can never break the turn. */
export async function rejectPlan(id: string, reason: string): Promise<TextBlock> {
  const plan = await getPlan(id);
  if (plan) await savePlan({ ...plan, approval: 'rejected' });
  return planRejectedResult(reason);
}

export async function deletePlan(id: string): Promise<void> {
  const plans = await readPlans();
  const remaining = plans.filter(p => p.id !== id);
  if (remaining.length !== plans.length) await writePlans(remaining);
}
