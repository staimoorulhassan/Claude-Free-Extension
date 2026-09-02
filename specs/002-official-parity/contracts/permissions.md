# Contract — Permissions, plan mode, shortcuts, schedules

**Spec**: [../spec.md](../spec.md) FR-031…FR-039, FR-047…FR-053 · **Owner**: Wave 1-P5 (libs), Wave 2 (wiring)

## 1. `src/lib/permissions.ts` (B4)

```ts
export type PermissionDecision =
  | 'allow_once'      // sirf yeh ek tool call
  | 'allow_site'      // is domain par, is conversation mein
  | 'allow_all_chats' // is domain par, hamesha (durable)
  | 'session_only'    // is domain par, browser session tak
  | 'reject';

export interface Grant {
  domain: string;        // eTLD+1 nahi — poora hostname, subdomain alag treat hoga
  scope: 'site' | 'all_chats' | 'session';
  conversationId?: string;   // sirf scope==='site' par
  grantedAt: number;
}

export interface GrantStore {
  durable: Grant[];   // chrome.storage.local  → 'all_chats'
  session: Grant[];   // chrome.storage.session → 'session' + 'site'
}
```

Pure decision function (yehi test hoga):

```ts
export function decide(
  store: GrantStore,
  ctx: { domain: string; conversationId: string; turnApprovedDomains: string[] },
): 'allow' | 'ask'
```

Tarteeb: `turnApprovedDomains` (plan mode ka turn-scoped grant, FR-032) → durable
`all_chats` → session `session` → session `site` jiska `conversationId` match kare →
warna `'ask'`.

Persist helpers `chrome.storage` par: `loadGrants()`, `recordDecision(decision, ctx)`,
`revoke(domain, scope)`, `listGrants()`. `allow_once` kuch persist **nahi** karta.
`session_only` durable store mein **kabhi nahi** jayega (FR-037) — yeh test-worthy hai.

Denial ka result (Constitution IV, FR-036) — thrown error nahi:

```ts
{ type: 'permission_required', tool: string, url: string, toolUseId: string }
```

Backward compatibility (FR-039): purana `settings.requireApproval === true` ka matlab
"har non-read-only action par `ask`" — naya model uske **ooper** lagta hai, is liye
`requireApproval === false` par per-domain grants ki zaroorat hi nahi paRegi aur maujooda
approval gate ([store.ts:1146-1203](../../../src/sidepanel/store.ts#L1146-L1203)) ka
resolve contract (`'approve'` / `'reject'` / free text) waisa hi rahega.

## 2. `src/lib/plans.ts` (B3)

```ts
export type PlanMode = 'ask' | 'skip_all_permission_checks' | 'follow_a_plan';

export interface PlanStep { id: string; text: string; status: 'pending' | 'done' | 'skipped'; }

export interface Plan {
  id: string;
  conversationId: string;
  steps: PlanStep[];
  createdAt: number;
  approval: 'pending' | 'approved' | 'rejected';
  domains: string[];   // approve par turn-scoped grant in domains par lagega
}
```

`update_plan({ steps })` tool ek plan store karta hai aur `approval:'pending'` par UI ko
dikhata hai. Approve → `setTurnApprovedDomains(plan.domains)`. Reject → agent ko
structured tool result jayega (crash nahi, FR-033):

```json
{ "type": "text", "text": "{\"plan_rejected\":true,\"reason\":\"…\"}" }
```

## 3. `src/lib/shortcuts.ts` (B8)

```ts
export interface Shortcut { id: string; name: string; category?: string; prompt: string; createdAt: number; }
```

`chrome.storage.local` key `shortcuts`. `listShortcuts()`, `saveShortcut()`,
`deleteShortcut()`, aur `asSlashCommands(shortcuts): SlashCommand[]` jo
[commands.ts](../../../src/sidepanel/commands.ts) ke `SlashCommand` shape mein convert
karta hai — taake `/` menu built-in commands ke saath inhein bhi dikha sake (FR-048).

Naam collision: built-in commands jeetenge; ek shortcut jiska naam `retry` ho wo
`/s:retry` ki soorat mein dikhega.

MCP tools `shortcuts-list` / `shortcuts-execute` (kebab-case, §mcp-target.md §5).

## 4. `src/lib/scheduler.ts` (B9)

```ts
export type Cadence = 'once' | 'daily' | 'weekly' | 'monthly' | 'annually';

export interface ScheduledTask {
  id: string;
  name: string;
  prompt: string;
  cadence: Cadence;
  nextRunAt: number;
  enabled: boolean;
}

export interface TaskRunLog { taskId: string; ranAt: number; ok: boolean; summary: string; }
```

Pure function jo test hoga:

```ts
export function nextRun(cadence: Cadence, from: number): number | null
```

`once` → `null` (run ke baad disable). `monthly`/`annually` ke liye
`chrome.alarms.periodInMinutes` kaafi nahi (mahine barabar nahi hote) — is liye har run
ke baad **naya one-shot alarm** `nextRun()` se schedule hoga. Yeh MV3 restart-safe hai
kyunke alarms `chrome.alarms` mein persist hote hain, aur task list
`chrome.storage.local` key `scheduledTasks` mein.

Run log `scheduledTaskLogs` mein, aakhri 50 entries (FR-053).

Notification: `chrome.notifications.create` — `notifications` permission manifest mein
add hogi (FR-052).

## 5. Settings surface (FR-038, P5)

`SettingsPanel.tsx` mein ek naya `settings-section` "Permissions & automation":

- Plan mode select (`ask` / `skip_all_permission_checks` / `follow_a_plan`)
- Granted sites ki list + har ek par revoke button
- Saved shortcuts ki list + add/delete
- Scheduled tasks ki list + enable toggle

Toggle markup maujooda pattern se copy hoga
([SettingsPanel.tsx:420-426](../../../src/sidepanel/components/SettingsPanel.tsx#L420-L426)
`fastMode` variant), aur `set({ … })` se likha jayega —
`updateSettings` immediate persist karta hai, koi Save button nahi.

Grants/shortcuts/tasks **`AppSettings` mein nahi** jayenge — wo apni `chrome.storage`
keys mein rahenge, warna har toggle par poora array rewrite hoga.
