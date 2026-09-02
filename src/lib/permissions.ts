import type { PlanMode } from './types';

/**
 * Per-domain tool permissions (spec 002-official-parity, FR-035-039).
 *
 * `decide()` is deliberately pure — the grant store is passed in, so the whole
 * precedence ladder is unit-testable without a chrome runtime (AD-4). Durable
 * grants live in chrome.storage.local, session grants in chrome.storage.session,
 * and nothing here ever throws: a denial is the data value `permissionRequired()`
 * returns (Constitution IV / FR-036).
 */

export type PermissionDecision =
  | 'allow_once'
  | 'allow_site'
  | 'allow_all_chats'
  | 'session_only'
  | 'reject';

export interface Grant {
  /** Full hostname — not eTLD+1, so app.example.com and example.com are separate grants. */
  domain: string;
  scope: 'site' | 'all_chats' | 'session';
  /** Only set when scope === 'site'. */
  conversationId?: string;
  grantedAt: number;
}

export interface GrantStore {
  durable: Grant[];
  session: Grant[];
}

export interface PermissionContext {
  domain: string;
  conversationId: string;
  turnApprovedDomains: string[];
}

/** The tool result a denied action produces instead of an exception (FR-036). */
export interface PermissionRequired {
  type: 'permission_required';
  tool: string;
  url: string;
  toolUseId: string;
}

const GRANTS_KEY = 'permissionGrants';

/** Hostname of a URL. Returns '' for anything unparseable (about:blank,
 * chrome://newtab) so such a page can never match a grant. */
export function domainOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

/**
 * Precedence (FR-032, FR-035): turn-scoped plan grant → durable `all_chats` →
 * session-wide `session` → this conversation's `site` grant → otherwise ask.
 */
export function decide(store: GrantStore, ctx: PermissionContext): 'allow' | 'ask' {
  const { domain, conversationId, turnApprovedDomains } = ctx;
  if (!domain) return 'ask';
  if (turnApprovedDomains.includes(domain)) return 'allow';
  if (store.durable.some(g => g.scope === 'all_chats' && g.domain === domain)) return 'allow';
  if (store.session.some(g => g.scope === 'session' && g.domain === domain)) return 'allow';
  if (store.session.some(g => g.scope === 'site' && g.domain === domain && g.conversationId === conversationId)) return 'allow';
  return 'ask';
}

export interface SettingsPermissionContext extends PermissionContext {
  requireApproval: boolean;
  planMode: PlanMode;
}

/** The FR-039/FR-034 layer above `decide`: the new per-domain model sits on top of
 * the legacy `requireApproval` switch, so a user who already turned approvals off
 * never gets asked for a grant, and `skip_all_permission_checks` bypasses it too. */
export function decideWithSettings(store: GrantStore, ctx: SettingsPermissionContext): 'allow' | 'ask' {
  if (ctx.planMode === 'skip_all_permission_checks') return 'allow';
  if (!ctx.requireApproval) return 'allow';
  return decide(store, ctx);
}

export function permissionRequired(tool: string, url: string, toolUseId: string): PermissionRequired {
  return { type: 'permission_required', tool, url, toolUseId };
}

function areaFor(scope: Grant['scope']): chrome.storage.StorageArea {
  return scope === 'all_chats' ? chrome.storage.local : chrome.storage.session;
}

async function readArea(area: chrome.storage.StorageArea): Promise<Grant[]> {
  try {
    const data = await area.get(GRANTS_KEY);
    const list = data[GRANTS_KEY] as Grant[] | undefined;
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

async function writeArea(area: chrome.storage.StorageArea, grants: Grant[]): Promise<void> {
  try {
    await area.set({ [GRANTS_KEY]: grants });
  } catch (err) {
    console.warn('[Claude Free] Could not save permission grant (storage error):', err);
  }
}

function sameGrant(a: Grant, b: Grant): boolean {
  return a.domain === b.domain && a.scope === b.scope && (a.conversationId ?? '') === (b.conversationId ?? '');
}

/** Both areas, each filtered to the scopes it is allowed to hold — a session grant
 * that somehow ended up in local storage is ignored rather than honoured (FR-037). */
export async function loadGrants(): Promise<GrantStore> {
  const [durable, session] = await Promise.all([
    readArea(chrome.storage.local),
    readArea(chrome.storage.session),
  ]);
  return {
    durable: durable.filter(g => g.scope === 'all_chats'),
    session: session.filter(g => g.scope === 'site' || g.scope === 'session'),
  };
}

/** Persists the user's choice. `allow_once` and `reject` store nothing; `session_only`
 * and `allow_site` only ever touch chrome.storage.session (FR-037). */
export async function recordDecision(
  decision: PermissionDecision,
  ctx: { domain: string; conversationId: string },
): Promise<void> {
  if (decision === 'allow_once' || decision === 'reject') return;
  if (!ctx.domain) return;

  const scope: Grant['scope'] =
    decision === 'allow_all_chats' ? 'all_chats' : decision === 'session_only' ? 'session' : 'site';
  const grant: Grant = {
    domain: ctx.domain,
    scope,
    grantedAt: Date.now(),
    ...(scope === 'site' ? { conversationId: ctx.conversationId } : {}),
  };

  const area = areaFor(scope);
  const existing = await readArea(area);
  await writeArea(area, [...existing.filter(g => !sameGrant(g, grant)), grant]);
}

/** Drops every grant for one domain at one scope (the settings list's revoke button). */
export async function revoke(domain: string, scope: Grant['scope']): Promise<void> {
  const area = areaFor(scope);
  const remaining = (await readArea(area)).filter(g => !(g.domain === domain && g.scope === scope));
  await writeArea(area, remaining);
}

/** Flat, newest-first list for the settings surface (FR-038). */
export async function listGrants(): Promise<Grant[]> {
  const { durable, session } = await loadGrants();
  return [...durable, ...session].sort((a, b) => b.grantedAt - a.grantedAt);
}

let turnApprovedDomains: string[] = [];

/** Turn-scoped grant an approved plan installs (FR-032). In memory on purpose: a
 * turn never outlives the document running it, so this must not persist. */
export function setTurnApprovedDomains(domains: string[]): void {
  turnApprovedDomains = [...new Set(domains.filter(Boolean))];
}

export function getTurnApprovedDomains(): string[] {
  return [...turnApprovedDomains];
}

export function clearTurnApprovedDomains(): void {
  turnApprovedDomains = [];
}
