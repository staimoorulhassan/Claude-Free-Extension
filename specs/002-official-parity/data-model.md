# Phase 1 Data Model 002: Official-Parity Agentic Browser Control

**Spec**: [spec.md](spec.md) · **Plan**: [plan.md](plan.md) · **Constitution**: v1.0.0
**Date**: 2026-09-02

Har shape neeche implemented source se transcribe hui hai — paraphrase nahi. Jahan type
maujooda `src/lib/types.ts` ko widen karta hai wahan "extends existing" likha hai. Har
entity ke saath uski persistence jagah (`chrome.storage.local` / `chrome.storage.session`
/ in-memory only) aur exact key likhi hai; poori list §Storage keys mein hai.

## TabSummary

`src/lib/types.ts:427`. Ek entry `TabContext.availableTabs` ki. Persist **kabhi nahi**
hoti — har tool result ke saath dobara build hoti hai (`buildTabContext`,
`tabContext.ts:184`), is liye stale tab list ka koi risk nahi.

```typescript
export interface TabSummary {
  id: number;
  title: string;
  url: string;
  groupId: number;
  active: boolean;
}
```

**Validation rules**:
- `title` 80 chars par aur `url` 200 par truncate hota hai (`MAX_TITLE_CHARS`
  `tabContext.ts:12`, `MAX_URL_CHARS` `tabContext.ts:13`) — FR-003 ka budget: bina cap
  ke har tool result mein ~3 KB noise chala jata.
- `groupId` ungrouped tab par `-1` hota hai (`UNGROUPED`, `tabContext.ts:15`) — Chrome ka
  `TAB_GROUP_ID_NONE`. `undefined` kabhi nahi.
- Sirf `isUsableTabUrl(tab.url) === true` wale tabs list mein aate hain
  (`tabContext.ts:23`, filter `tabContext.ts:188`): `chrome://`, `chrome-extension://`,
  `devtools://`, `about:`, aur Web Store bahar hain. Jis tab par tool kaam hi nahi kar
  sakta, wo model ko offer karne ka faida nahi.

## TabContext

`src/lib/types.ts:440`. Har non-research tool result ke aakhir mein ek trailing text
block ki soorat mein append hota hai (FR-001, FR-002). In-memory only.

```typescript
export interface TabContext {
  currentTabId: number | null;
  executedOnTabId: number | null;
  availableTabs: TabSummary[];
  tabCount: number;
  /** Only set when a requested target_tab_id was rejected — silent wrong-tab
   * execution is forbidden (FR-007). */
  note?: string;
}
```

**Validation rules**:
- Wire par yeh alag block hai, maujooda blocks untouched:
  `{ type: 'text', text: JSON.stringify({ tabContext }) }` (`background.ts:877`) — FR-002.
  Purane consumers ke liye yeh sirf ek extra text line hai.
- `tabCount === availableTabs.length` hamesha (`tabContext.ts:205`) — do alag counters
  nahi, yani drift possible nahi.
- `availableTabs` ka scope FR-003: `groupConfinement` on ho to sirf
  `isExtensionTrackedGroup(groupId)` wale tabs, **kisi bhi window** se (group drag ho
  sakta hai) — `tabContext.ts:153-159`; warna target window ke tamaam usable tabs.
- `currentTabId` user ka actual active tab hai, jo confinement ke tehat `availableTabs`
  mein maujood **na bhi ho** (`tabContext.ts:169`) — yeh jaan boojh kar hai, warna model
  ko pata na chalta ke user kahin aur hai.
- `buildTabContext` kabhi throw nahi karta: failed query par khaali list milti hai
  (`tabContext.ts:163-165`), aur `withTabContext` ka catch results ko waisa hi wapas kar
  deta hai (`background.ts:878-879`) — echo banane mein nakami us action ko fail nahi karti
  jo abhi kaamyaab hua.
- Research actions (`web_search`, `web_fetch`, `discover_site`, `sitemap_urls`) is
  wrapper se pehle return ho jate hain (`background.ts:928`) — FR-004.

**Relationships**: `executedOnTabId` wohi id hai jo `getEffectiveTabId` ne resolve ki,
aur wohi `ExecutionJournal.activeTabId` mein mirror hoti hai (FR-008,
`background.ts:945` → `journalActiveTab` `background.ts:886`).

## ComputerAction (extends existing)

`src/lib/types.ts:350`. Har tool call ka operand — side panel, MCP bridge aur native
bridge teeno isi shape mein action bhejte hain. Persist **kabhi nahi** hoti; sirf
`ExecutionJournal.pendingAction` ke andar `ToolCallEnvelope` ki soorat mein
`chrome.storage.local` key `journal:<taskId>` tak pohanchti hai. Neeche sirf wo fields
hain jo is release ne add ki:

```typescript
export interface ComputerAction {
  // … pehle se maujood fields (action, coordinate, text, url, selector, tab_id, op, …)

  /** Explicit tab target (spec 002 FR-005). `tab_id` above is the *operand* of
   * manage_tabs('switch'/'close'); this is the tab an action runs *on*. Resolved by
   * getEffectiveTabId with a graceful three-tier fallback. */
  target_tab_id?: number;
  /** Explicit window target — the window's active tab is used. Ignored when
   * target_tab_id is present. Also carries the MCP window through mcpExecutor. */
  target_window_id?: number;
  /** read_page / read_page_state: max nesting depth of the accessibility tree
   * (default 15). Honoured by accessibility-tree.js already (FR-019). */
  depth?: number;
  /** read_console_messages / read_network_requests (FR-040). */
  onlyErrors?: boolean;
  clear?: boolean;
  pattern?: string;
  urlPattern?: string;
  limit?: number;
  /** Batch form actions — previously declared only in background.ts and
   * computer-use.ts local copies (spec 002 D12). */
  field_values?: Record<string, string>;
  media_files?: string[];
  form_fields?: Array<{
    name: string;
    label: string;
    type: string;
    selector: string;
    required: boolean;
  }>;
  validation_rules?: Array<{
    field_name: string;
    rule: 'not_empty' | 'email' | 'number' | 'min_length';
    param?: number;
  }>;
  prefill_data?: Record<string, string>;
  /** update_plan (spec 002 FR-033): the steps the agent intends to take. Plain
   * strings or partial step objects — plans.ts `toSteps()` normalises both. */
  plan_steps?: Array<string | { text: string; status?: 'pending' | 'done' | 'skipped' }>;
  /** update_plan: hostnames the turn-scoped grant covers once the plan is approved. */
  plan_domains?: string[];
  /** run_shortcut (spec 002 FR-049): the saved prompt to hand to the side panel,
   * by slash name or by id. */
  name?: string;
  shortcut_id?: string;
}
```

**Validation rules**:
- Spec FR-005 mein field ka naam `tabId?: number` likha hai; implementation ne
  `target_tab_id` chuna (`types.ts:378`) — kyunke `tab_id` (`types.ts:369`) pehle se
  `manage_tabs` ka operand hai aur dono ko mix karna ambiguous hota. Yani `tabId` naam
  ka koi field source mein nahi hai.
- `target_window_id` sirf tab tak dekha jata hai jab `target_tab_id` na ho
  (`background.ts:941`: `action.target_window_id ?? windowId`), aur MCP ka window bhi
  isi field se aata hai (`background.ts:1967`) — FR-067, D1 ka fix.
- `depth` default `15` call site par lagta hai, type mein nahi: `action.depth ?? 15`
  (`background.ts:1346`, `1414`, `1509`) — FR-019.
- `pattern` / `urlPattern` regex hain; invalid regex par action ek actionable text error
  deta hai, throw nahi (`background.ts:1545-1546`, `1560-1561`, compile helper
  `background.ts:500`) — FR-020, FR-027, FR-028.
- `clear` ka default `false` hai: buffer sirf `action.clear === true` par drain hota hai
  (`background.ts:1551`, `1566`) — FR-030. Padhna non-destructive rehta hai
  (`peekErrors`, `background.ts:480`).
- `limit` ka default `50` bhi call site par hai (`background.ts:484`) — FR-027/FR-028.
- D12 verify: `background.ts` mein ab is interface ka koi local copy nahi. `types.ts` se
  import hota hai (`background.ts:20`) aur jahan duplicate tha wahan sirf comment bacha
  hai (`background.ts:603-605`: "ComputerAction / ComputerToolResult are imported from
  ./lib/types — the local duplicates that used to live here drifted"). `computer-use.ts`
  bhi ab re-export karta hai, apna declaration nahi rakhta (`computer-use.ts:11-13`).
- Tool schema aur type ek saath chalte hain: har naya field JSON schema mein bhi declared
  hai (`computer-use.ts:190-229`), warna model use kabhi bhejta hi nahi.

**Relationships**: `target_tab_id` → `getEffectiveTabId` (`tabContext.ts:82`) →
`TabContext.executedOnTabId`; rejection ka reason `TabContext.note` banta hai (FR-007).
`plan_steps` / `plan_domains` → `Plan` (`tools.ts:85-91`). `name` / `shortcut_id` →
`Shortcut` (`background.ts:687`).

## ExecutionJournal (extends existing)

`src/lib/types.ts:170`, helpers `src/lib/journal.ts`. Poori shape aur uske lifecycle
rules 001 ke data-model mein documented hain — yahan sirf wo cheez likhi hai jo 002 ne
badli. `chrome.storage.local` mein per-task key: `` `journal:${taskId}` ``
(`journal.ts:25-27`), har mukammal tool round ke baad ek `set` call se
(`journal.ts:47-50`).

```typescript
export interface ExecutionJournal {
  taskId: string;
  roundCount: number;
  conversationHistory: AnthropicMessage[];
  activeTabId: number | null;
  activeGroupId: number | null;
  openedTabIds?: number[];
  pendingAction: ToolCallEnvelope | null;
  status: 'in_progress' | 'orphaned' | 'completed' | 'aborted';
  createdAt: number;
  updatedAt: number;
}
```

**Validation rules**:
- FR-008 mirroring contract: jo tab `getEffectiveTabId` resolve karta hai wohi
  `activeTabId` mein likha jata hai — `journalActiveTab(tabId)`
  (`background.ts:945` call, `background.ts:886-893` implementation). Write sirf tab hota
  hai jab (a) koi task chal raha ho, (b) journal `in_progress` ho, aur (c) value pehle se
  wohi na ho — warna har action ek storage write bana deta.
- Mirroring fire-and-forget hai: `void readJournal(...).then(...).catch(() => {})`
  (`background.ts:889-892`) — journal miss us tool call ko fail nahi karti.
- Side panel ka round snapshot `activeTabId: null` bhejta hai
  (`store.ts:1935`), is liye `activeTabId` ka **wahid** sahi source background ka mirror
  hai. Isi wajah se resume verification `openedTabIds` ke against hoti hai, `activeTabId`
  ke nahi (`journal.ts:129-143`).
- Terminal statuses (`completed` / `aborted` / `orphaned`) final hain
  (`journal.ts:74-76`); late mirror ya late `AGENT_STOPPED` unhein palat nahi sakta
  (`journal.ts:62-72`, `88-94`).

**Relationships**: `activeTabId` === `TabContext.executedOnTabId` us round ke liye;
`activeGroupId` → `AgentTabGroup.groupId` (`types.ts:193`).

## Dimensions

`src/lib/screenshot.ts:33`. Ek screenshot ki size. Persist nahi hoti — `budgetFor()`
(`screenshot.ts:71`) ka pure return value hai, sirf in-memory.

```typescript
export interface Dimensions {
  width: number;
  height: number;
}
```

**Validation rules**:
- `budgetFor` kabhi upscale nahi karta: jo size pehle se budget ke andar ho wohi wapas
  milti hai (`screenshot.ts:80`) — FR-009.
- Invalid input (`NaN`, `0`, negative) par `{ width: 0, height: 0 }`, throw nahi
  (`screenshot.ts:72`, `isPositive` `screenshot.ts:61`).
- Aspect ratio mehfooz rehta hai; portrait ko transpose kar ke hal kiya jata hai
  (`screenshot.ts:76-79`).
- `tokenCost` = tiles(width) × tiles(height), `tilesFor` = `floor((px-1)/28)+1`
  (`screenshot.ts:47-53`) — 28×28 px = 1 image token.

## BudgetedCapture

`src/lib/screenshot.ts:131`. `captureBudgeted()` (`screenshot.ts:181`) ka discriminated
union return — `ok` discriminant hai. In-memory only; base64 data screenshot ke saath API
request mein jata hai, kahin persist nahi hota.

```typescript
export type BudgetedCapture =
  | {
      ok: true;
      /** Bare base64 JPEG, guaranteed <= MAX_BASE64_CHARS. */
      data: string;
      mediaType: 'image/jpeg';
      /** Quality it finally succeeded at, as a 0–1 fraction. */
      quality: number;
      via: 'captureVisibleTab' | 'cdp';
    }
  | { ok: false; error: string };
```

Budget constants (sab `src/lib/screenshot.ts`):

| Constant | Value | Line | FR |
|---|---|---|---|
| `MAX_BASE64_CHARS` | `1_398_100` | `screenshot.ts:15` | FR-009, FR-011 |
| `PX_PER_TOKEN` | `28` | `screenshot.ts:17` | FR-009 |
| `MAX_TARGET_PX` | `1568` | `screenshot.ts:19` | FR-009 |
| `MAX_TARGET_TOKENS` | `1568` | `screenshot.ts:22` | FR-009 |
| `INITIAL_QUALITY` | `0.85` | `screenshot.ts:25` | FR-010 |
| `QUALITY_STEP` | `0.05` | `screenshot.ts:26` | FR-010 |
| `MIN_QUALITY` | `0.1` | `screenshot.ts:27` | FR-010, FR-011 |
| `MIN_USABLE_BASE64_CHARS` | `1000` | `screenshot.ts:31` | v3.9.6 blank-frame guard |

**Validation rules**:
- `ok: true` ka `data` **hamesha** `<= MAX_BASE64_CHARS` hota hai — loop pehle size check
  karta hai, phir return (`screenshot.ts:189-191`) — FR-011.
- Ladder `0.85` se shuru, har step `0.05` neeche, `0.1` par ruk jati hai
  (`chooseQuality`, `screenshot.ts:107-111`) — FR-010. `null` ka matlab "ladder khatam",
  "kaafi chhota" nahi — caller size khud pehle check karta hai (`screenshot.ts:104-105`).
- Ladder khatam hone par image ke bajaye actionable text error milta hai jis mein actual
  char count, quality aur limit likhe hote hain (`screenshot.ts:195-200`) — FR-011.
- `via` batata hai kaunsa path chala. Order fix hai: `captureVisibleTab` pehle, CDP
  `Page.captureScreenshot` **bina clip** baad mein (`captureOnce`, `screenshot.ts:162-174`;
  wiring `background.ts:906-925`). CDP-first karne se real pages grey ho gaye the (v3.9.6)
  — is tarteeb ko invert nahi karna.
- `MIN_USABLE_BASE64_CHARS` se chhota payload = Chrome ka blank frame; phir CDP try hota
  hai, aur agar wo bhi chhota ho to jo payload bara hai wohi return hota hai — real
  screenshot drop karne se behtar hai (`screenshot.ts:170-173`).
- FR-012 gap: `ok: true` mein `quality` maujood hai magar `background.ts` ka screenshot
  branch use consume nahi karta — sirf `shot.data` aage bhejta hai
  (`background.ts:971-973`, `1534-1537`). Byte size / final quality result mein report
  nahi hoti; type ise support karta hai, call site nahi.
- `toChromeQuality` (`screenshot.ts:43`) fraction ko 1–100 integer banata hai — Chrome API
  fraction nahi leti.

**Relationships**: `captureBudgeted` ko `CaptureDeps` (`screenshot.ts:120`) inject hoti
hain, is liye poora module bina browser ke testable hai; asli capture calls
`background.ts:906` ke paas rehti hain.

## UsageTotals

`src/lib/contextMeter.ts:28`. Provider ki usage report ko do numbers mein collapse karta
hai. Persist nahi hoti — store ke in-memory `contextUsed` / `lastUsage` mein rehti hai
(`store.ts:1580-1586`); conversation ke saath disk par nahi jati.

```typescript
export interface UsageTotals {
  inputTokens: number;
  outputTokens: number;
}
```

**Validation rules**:
- `inputTokens` teeno input counters ka **jama** hai:
  `input_tokens + cache_creation_input_tokens + cache_read_input_tokens`
  (`contextMeter.ts:39-43`) — FR-015. Sirf `input_tokens` padhne wala meter cached
  conversation ko poore cached prefix ke barabar kam report karta.
- Har missing counter `?? 0` se guzarta hai, is liye `fromUsage({})` valid hai —
  `{ inputTokens: 0, outputTokens: 0 }` (`contextMeter.ts:39-44`).

## ContextLevel

`src/lib/contextMeter.ts:26`. Meter ka rang. In-memory only, `levelFor()`
(`contextMeter.ts:78`) se derive hota hai.

```typescript
export type ContextLevel = 'ok' | 'warn' | 'error';
```

Threshold constants:

| Constant | Value | Line | FR |
|---|---|---|---|
| `IMAGE_TOKEN_COST` | `1600` | `contextMeter.ts:20` | FR-016 |
| `WARN_HEADROOM` | `20_000` | `contextMeter.ts:23` | FR-017 |
| `ERROR_HEADROOM` | `10_000` | `contextMeter.ts:24` | FR-017 |

**Validation rules**:
- `warn` `window − WARN_HEADROOM` se, `error` `window − ERROR_HEADROOM` se
  (`contextMeter.ts:79-82`) — FR-017. Order maayne rakhta hai: `error` pehle check hota
  hai, warna 10k headroom par bhi `warn` milta.
- `window <= 0` (unknown context window) hamesha `'ok'` — meter ke paas compare karne ke
  liye kuch nahi hai (`contextMeter.ts:79`).
- Local estimate mein har image flat `IMAGE_TOKEN_COST` charge hoti hai
  (`contextMeter.ts:54`) — FR-016. Base64 decode kar ke naapna sirf isi liye avoid kiya
  gaya hai; computer tool sirf 1568 px-budgeted screenshots banata hai, to flat charge
  kaafi qareeb hai (`contextMeter.ts:16-19`).
- Text `estimateTokens` ke ~4-chars-per-token heuristic par (`contextMeter.ts:48-49`,
  `tokenOptimizer.estimateTokens`); `thinking`, `tool_use` aur nested `tool_result` blocks
  bhi ginay jate hain (`contextMeter.ts:47-62`) — koi block chupke se muft nahi.
- **Do sources kabhi mix nahi hote** (FR-018, AD-5): provider ka `usage` authoritative
  hai, local estimate sirf fallback. `Math.max` lena mana hai — file ke top ka comment
  block yeh saaf likhta hai (`contextMeter.ts:1-11`), aur call site isi tarteeb par chalta
  hai: `inputTokens > 0 ? inputTokens + outputTokens : estimateMessages(...)`
  (`store.ts:1583-1585`, phir loop ke baad `store.ts:2006-2009`). Mixing se meter bina
  wajah rounds ke darmiyan uchhalta.
- Header chip apna level `contextUsed / contextLimit` ratio se banata hai —
  `> 0.9` red, `> settings.compactThreshold` amber (`Header.tsx:73`) — FR-060. Yani UI ka
  threshold `settings.compactThreshold` hai aur `levelFor` ke headroom constants
  API-side/library-side rule hain; dono alag jaan boojh kar hain.

**Relationships**: `fromUsage` ka input `AnthropicUsage` (`types.ts:95`) hai jo
`message_delta` event se aata hai (`store.ts:1575-1587`, D8 ka fix);
`estimateMessages` ka input stored `Message[]` (`types.ts:341`).

## PermissionDecision

`src/lib/permissions.ts:13`. User ke approval dialog ka jawab (FR-035). Khud persist nahi
hoti — `recordDecision` (`permissions.ts:133`) ise `Grant` mein tabdeel karti hai.

```typescript
export type PermissionDecision =
  | 'allow_once'
  | 'allow_site'
  | 'allow_all_chats'
  | 'session_only'
  | 'reject';
```

**Validation rules**:
- `allow_once` aur `reject` kuch bhi store nahi karte (`permissions.ts:137`) — FR-035.
- Khaali domain par bhi kuch store nahi hota (`permissions.ts:138`) — `about:blank` ya
  `chrome://newtab` kabhi grant nahi ban sakta.
- Store karne se pehle same-grant duplicates hata diye jate hain (`sameGrant`
  `permissions.ts:114-116`, filter `permissions.ts:151`) — ek domain+scope+conversation ka
  ek hi grant.
- UI record pehle karta hai, resolve baad mein — kyunke loop apne agle round par grants
  dobara padhta hai (`store.ts:960-965`).

## Grant

`src/lib/permissions.ts:20`. Ek standing per-domain ijazat. Scope tay karta hai kaunsa
storage area: `all_chats` → `chrome.storage.local` (durable), `site` aur `session` →
`chrome.storage.session` (`areaFor`, `permissions.ts:92-94`). Dono areas mein key ek hi
hai: `'permissionGrants'` (`GRANTS_KEY`, `permissions.ts:48`) — FR-037.

```typescript
export interface Grant {
  /** Full hostname — not eTLD+1, so app.example.com and example.com are separate grants. */
  domain: string;
  scope: 'site' | 'all_chats' | 'session';
  /** Only set when scope === 'site'. */
  conversationId?: string;
  grantedAt: number;
}
```

**Validation rules**:
- `domain` poora hostname hai, eTLD+1 nahi (`domainOf`, `permissions.ts:52-58`):
  `app.example.com` aur `example.com` alag grants hain — subdomain wildcard jaan boojh kar
  nahi diya.
- `domainOf` unparseable URL par `''` deta hai, aur `decide` khaali domain par foran
  `'ask'` (`permissions.ts:66`) — koi anjaan page kisi doosre domain ka grant inherit nahi
  kar sakta (FR-035).
- `conversationId` sirf `scope === 'site'` par set hoti hai (`permissions.ts:146`).
- Load par har area sirf apne allowed scopes tak filter hota hai: durable se sirf
  `all_chats`, session se sirf `site`/`session` (`permissions.ts:126-127`) — local storage
  mein ghalati se aa gaya session grant honour nahi hota, ignore hota hai (FR-037).
- `revoke(domain, scope)` sirf usi area ko chhoti hai jo us scope ka malik hai
  (`permissions.ts:155-159`) — settings ka revoke button (FR-038).

## GrantStore

`src/lib/permissions.ts:29`. Dono areas ka ek merged snapshot, `loadGrants()`
(`permissions.ts:120`) se. In-memory only — yeh `decide()` ka injected input hai, koi
alag persisted shape nahi.

```typescript
export interface GrantStore {
  durable: Grant[];
  session: Grant[];
}
```

**Validation rules**:
- Dono areas parallel padhe jate hain aur padhne mein nakami khaali array deti hai, throw
  nahi (`readArea` `permissions.ts:96-104`, `Promise.all` `permissions.ts:121-124`) —
  Constitution IV.
- `listGrants()` UI ke liye flat newest-first list banata hai (`permissions.ts:162-165`) —
  FR-038; settings panel isi ko render karta hai (`SettingsPanel.tsx:158`, `216`).

## PermissionContext

`src/lib/permissions.ts:34`. `decide()` ka doosra argument. In-memory only.
`turnApprovedDomains` module-level in-memory list se aati hai
(`permissions.ts:167-181`) — turn document se zyada nahi jeeta, is liye ise persist karna
mana hai (FR-032).

```typescript
export interface PermissionContext {
  domain: string;
  conversationId: string;
  turnApprovedDomains: string[];
}
```

Aur uske upar settings layer:

```typescript
export interface SettingsPermissionContext extends PermissionContext {
  requireApproval: boolean;
  planMode: PlanMode;
}
```

**Validation rules**:
- `decideWithSettings` (`permissions.ts:82-86`) pehle `planMode ===
  'skip_all_permission_checks'` par `'allow'`, phir `!requireApproval` par `'allow'`, aur
  tab `decide()` — purana `requireApproval: false` wala user naye model ki wajah se dobara
  nahi poocha jata (FR-039, FR-034).
- `setTurnApprovedDomains` duplicates aur khaali strings hata deti hai
  (`permissions.ts:172`).
- Store.ts unresolvable target ko `''` bana kar bhejta hai taake `decide` `'ask'` kahe
  (`store.ts:1673`) — FR-035.

## PermissionRequired

`src/lib/permissions.ts:41`. Denial ka **tool result**, exception nahi (FR-036).
In-memory; conversation mein tool_result block ban kar hi disk tak jata hai.

```typescript
export interface PermissionRequired {
  type: 'permission_required';
  tool: string;
  url: string;
  toolUseId: string;
}
```

**Validation rules**:
- Factory `permissionRequired(tool, url, toolUseId)` (`permissions.ts:88-90`) bilkul yehi
  chaar fields deti hai — shape spec ke FR-036 se harf-ba-harf milti hai.
- Is module mein koi cheez throw nahi karti: denial ek data value hai
  (`permissions.ts:8-10`) — Constitution IV.

## PlanStep

`src/lib/plans.ts:17`. Ek plan ki ek line. `Plan` ke andar hi persist hoti hai — apni koi
key nahi.

```typescript
export interface PlanStep {
  id: string;
  text: string;
  status: 'pending' | 'done' | 'skipped';
}
```

**Validation rules**:
- `id` positional hai — `step_1`, `step_2`, … (`plans.ts:42`); yeh index se derive hoti
  hai, is liye steps ki tarteeb hi identity hai.
- `toSteps()` plain string aur partial object dono qubool karta hai, aur khaali ya
  non-string `text` ko chhaant deta hai (`plans.ts:38-43`) — FR-031. `status` ghair-maujood
  ho to `'pending'` (`plans.ts:42`).
- Har `text` trim hota hai (`plans.ts:42`).

## Plan

`src/lib/plans.ts:23`. Plan mode ka record (FR-031). `chrome.storage.session` mein key
`'plans'` (`PLANS_KEY`, `plans.ts:36`; write `plans.ts:68`) ke neeche ek array. Session
jaan boojh kar chuna gaya: plan usi turn-scoped grant ka source hai jo wo paida karta hai,
is liye browser restart se aage nahi jana chahiye (`plans.ts:11-12`).

```typescript
export interface Plan {
  id: string;
  conversationId: string;
  steps: PlanStep[];
  createdAt: number;
  approval: 'pending' | 'approved' | 'rejected';
  /** Domains the turn-scoped grant covers once the plan is approved. */
  domains: string[];
}
```

**Validation rules**:
- `id` = `` `plan_${generateId()}` `` (`plans.ts:47`), `generateId` `storage.ts:137` se.
- `domains` par `new Set` + `filter(Boolean)` chalta hai (`plans.ts:52`) — duplicate aur
  khaali hostname turn grant mein nahi jate (FR-032).
- `savePlan` upsert hai, append nahi: pehle same-`id` entry hata kar likhta hai
  (`plans.ts:76`) — ek plan ki do copies nahi bantin.
- `getPendingPlan` / `getApprovedPlan` newest-first `listPlans()`
  (`plans.ts:81`) par chalti hain aur `conversationId` se filter hoti hain
  (`plans.ts:90`, `plans.ts:96`) — do conversations ke plans kabhi nahi milte.
- `approvePlan(id)` approval likhne ke baad `setTurnApprovedDomains(approved.domains)`
  call karta hai (`plans.ts:104-106`) — FR-032; yani grant plan ke storage se nahi, plan ke
  `domains` se banta hai.
- Anjaan `id` par `approvePlan` `null` deta hai, throw nahi (`plans.ts:103`); `rejectPlan`
  anjaan `id` par bhi valid tool result deta hai (`plans.ts:118-120`) — stale UI click turn
  nahi toRta (FR-033).
- Rejection ka shape `{ plan_rejected: true, reason }` ek `TextBlock` mein JSON hai
  (`planRejectedResult`, `plans.ts:111-113`) — structured feedback, exception nahi (FR-033).
- `follow_a_plan` gate: jab tak is conversation ka `approved` plan na ho, `update_plan` ke
  ilawa har tool block block hota hai (`store.ts:1645-1650`), aur blocked block ko bhi
  `{ plan_required: true, note: … }` tool_result milta hai (`store.ts:1741-1751`) — koi
  `tool_use` bina `tool_result` nahi chhoRta (FR-034).
- `update_plan` do raaston se aata hai — apna tool aur `computer` action — dono `isPlanTool`
  (`store.ts:669-671`) aur `executeTool` (`tools.ts:128`, `tools.ts:133`) mein handle hain.
- Khaali `steps` par plan bana hi nahi — actionable text error wapas jata hai
  (`tools.ts:86-88`).

**Relationships**: `Plan.domains` → `permissions.setTurnApprovedDomains`
(`permissions.ts:171`) → `PermissionContext.turnApprovedDomains` → `decide()` ka pehla
allow (`permissions.ts:67`). `plan_steps` / `plan_domains` `ComputerAction`
(`types.ts:410`, `types.ts:412`) se aate hain, `tools.ts:85`/`tools.ts:90` mein `steps` /
`domains` ke saath dono naam qubool hote hain.

## PlanMode

`src/lib/types.ts:244`, `plans.ts:15` se sirf re-export. `AppSettings.planMode`
(`types.ts:287`) ke zariye `chrome.storage.local` key `'settings'` mein persist hota hai;
default `'ask'` (`types.ts:328`).

```typescript
export type PlanMode = 'ask' | 'skip_all_permission_checks' | 'follow_a_plan';
```

**Validation rules**:
- Teen modes FR-034 ke mutabiq. `types.ts` mein declare hai (na ke `plans.ts` mein) taake
  `AppSettings` import-free rahe (`types.ts:239-243`).
- `skip_all_permission_checks` `decideWithSettings` ke pehle hi step par `'allow'`
  (`permissions.ts:83`) aur store mein `bypassApproval` bhi on kar deta hai
  (`store.ts:1686`) — yeh `planMode` ka boss mode hai.
- `follow_a_plan` sirf gate lagata hai; permission ladder us ke neeche waise hi chalti hai.
- UI: Settings ka "Plan mode" select (`SettingsPanel.tsx:196-205`, wired
  `SettingsPanel.tsx:650`).

## Cadence

`src/lib/scheduler.ts:13`. Task ke dobara chalne ka wafqa (FR-050). `ScheduledTask` ke
andar persist hoti hai.

```typescript
export type Cadence = 'once' | 'daily' | 'weekly' | 'monthly' | 'annually';
```

**Validation rules**:
- `nextRun(cadence, from)` (`scheduler.ts:68`) pure hai: `once` → `null`
  (`scheduler.ts:70-71`), `daily` → `addDays(from,1)`, `weekly` → `+7 days`, `monthly` →
  `addMonths(from,1)`, `annually` → `addMonths(from,12)` (`scheduler.ts:72-79`) — FR-050.
- Day arithmetic calendar components se hoti hai, `+ n * 86400000` se nahi
  (`addDays`, `scheduler.ts:48-52`) — DST change ke aar-paar task apna wall-clock waqt
  rakhta hai.
- `addMonths` target month ki length par clamp karta hai: 31 Jan → 28/29 Feb, 3 Mar nahi
  (`scheduler.ts:56-64`).

## ScheduledTask

`src/lib/scheduler.ts:15`. `chrome.storage.local` mein key `'scheduledTasks'`
(`TASKS_KEY`, `scheduler.ts:31`; write `scheduler.ts:95`) ke neeche ek array — FR-050.
Durable, kyunke task list ko browser restart ke baad bhi zinda rehna hai; alarms khud
Chrome ke paas persist hote hain (`scheduler.ts:8-10`).

```typescript
export interface ScheduledTask {
  id: string;
  name: string;
  prompt: string;
  cadence: Cadence;
  nextRunAt: number;
  enabled: boolean;
}
```

**Validation rules**:
- `id` = `` `task_${generateId()}` `` (`scheduler.ts:117`); `saveTask` upsert-by-id hai
  (`scheduler.ts:124`).
- `name` trim hota hai (`scheduler.ts:118`); `nextRunAt` na diya jaye to
  `previous?.nextRunAt` → `nextRun(cadence, Date.now())` → `Date.now()` ki tarteeb se
  bharta hai (`scheduler.ts:121`), aur `enabled` default `true` (`scheduler.ts:122`).
- **Ek fire = ek fresh one-shot alarm.** `chrome.alarms.periodInMinutes` istemaal nahi
  hota, kyunke maheene aur saal barabar lambai ke nahi hote — har run ke baad `advanceTask`
  se naya `nextRunAt` nikal kar naya alarm arm hota hai (`scheduler.ts:6-10`,
  `background.ts:2009-2011`, `background.ts:2058-2059`) — FR-051.
- **Past-due task 30 second rukta hai**: `chrome.alarms.create(name, { when:
  Math.max(task.nextRunAt, Date.now() + 30_000) })` (`background.ts:2021`) — Chrome chhoti
  delays ko clamp karta hi hai, aur yeh restart par sab tasks ek saath chalne se rokta hai
  (`background.ts:2013-2014`).
- `enabled: false` par alarm arm nahi hota, clear hota hai (`background.ts:2017-2020`).
- Alarm name mapping `` `scheduledTask:${taskId}` `` (`ALARM_PREFIX` `scheduler.ts:34`,
  `alarmName` `scheduler.ts:37-39`), aur reverse `taskIdFromAlarm`
  (`scheduler.ts:42-44`) doosre kisi alarm par `null` deta hai — `onAlarm` foran return kar
  jata hai (`background.ts:2043-2044`).
- `once` task chalne ke baad khud ko disable kar leta hai, reschedule nahi hota
  (`advanceTask` `scheduler.ts:145-146`).
- Side panel tasks ko storage ke zariye edit karta hai, message se nahi, is liye background
  `chrome.storage.onChanged` par pura alarm set dobara banata hai
  (`background.ts:2072-2074`) — plus `onInstalled` / `onStartup` (`background.ts:2067-2068`)
  — FR-051.
- Agent loop side panel mein hai, is liye alarm turn khud nahi chalata: `dispatchPrompt`
  (`promptDispatch.ts:79`) idle panel ko deta hai warna `chrome.storage.session` key
  `'promptQueue'` (`QUEUE_KEY` `promptDispatch.ts:33`, cap `QUEUE_LIMIT = 10`
  `promptDispatch.ts:34`) mein park kar deta hai — `background.ts:2051`. Queue mein per
  `source+label` sirf newest entry rehti hai (`promptDispatch.ts:61`), warna band panel ke
  saath ek daily task saat unattended turns jama kar leta.

## TaskRunLog

`src/lib/scheduler.ts:24`. Run history (FR-053). `chrome.storage.local` key
`'scheduledTaskLogs'` (`LOGS_KEY`, `scheduler.ts:32`; write `scheduler.ts:163`).

```typescript
export interface TaskRunLog {
  taskId: string;
  ranAt: number;
  ok: boolean;
  summary: string;
}
```

**Validation rules**:
- Sirf aakhri `LOG_LIMIT = 50` (`scheduler.ts:33`) entries rehti hain — `slice(-LOG_LIMIT)`
  (`scheduler.ts:161`) — FR-053. Log unbounded nahi barhta.
- Kaamyab run ka `summary` batata hai prompt deliver hua ya queue mein gaya
  (`background.ts:2052-2054`); nakami par `ok: false` + `describeError(e)`
  (`background.ts:2060-2063`).
- `logRun` ki storage failure sirf `console.warn` hai (`scheduler.ts:164-166`) — log ki
  wajah se task nahi girta.
- Notification `chrome.notifications.create` se (`notify`, `background.ts:2029-2040`),
  try/catch mein — FR-051/FR-052.

## Shortcut

`src/lib/shortcuts.ts:10`. Saved prompt (FR-047). `chrome.storage.local` mein key
`'shortcuts'` (`SHORTCUTS_KEY`, `shortcuts.ts:18`) ke neeche ek array — durable, yeh user ka
apna content hai.

```typescript
export interface Shortcut {
  id: string;
  name: string;
  category?: string;
  prompt: string;
  createdAt: number;
}
```

**Validation rules**:
- `id` = `` `sc_${generateId()}` `` (`shortcuts.ts:58`); `saveShortcut` upsert-by-id hai
  (`shortcuts.ts:64`), `name` trim hota hai (`shortcuts.ts:59`) aur khaali `category` field
  hi set nahi hoti (`shortcuts.ts:62`).
- Slash naam title se derive hota hai: trim → lowercase → non-`[a-z0-9-]` runs `-` →
  leading/trailing dashes hataye (`commandName`, `shortcuts.ts:25-27`).
- **Built-in commands har collision jeette hain**: `retry` naam ka shortcut `/s:retry` ban
  kar aata hai, `/retry` ko shadow nahi karta (`SHORTCUT_PREFIX = 's:'` `shortcuts.ts:20`,
  logic `shortcuts.ts:92-93`) — FR-048. Do shortcuts jo ek hi word par reduce hon, pehla
  rehta hai (`shortcuts.ts:91`).
- `asSlashCommands(shortcuts, reserved = COMMANDS.map(c => c.name))` (`shortcuts.ts:82-85`)
  saved prompts ko usi `SlashCommand` shape mein deta hai jo `/` menu pehle se render karta
  hai — FR-048; description mein `category · preview` (`shortcuts.ts:98`).
- Preview whitespace flatten kar ke `PREVIEW_LENGTH = 60` (`shortcuts.ts:21`) par ellipsis
  ke saath cut hoti hai (`shortcuts.ts:74-77`).
- `resolveShortcut` plain naam aur `s:` form dono qubool karta hai
  (`shortcuts.ts:106-109`), aur background pehle raw id try karta hai phir resolver
  (`background.ts:687`) — MCP aur UI ek hi lookup share karte hain (FR-049).
- MCP/tool surface do jagah hai: `shortcuts` tool `op: 'list' | 'get'`
  (`tools.ts:103-120`), aur computer actions `list_shortcuts` / `run_shortcut`
  (`SHORTCUT_ACTIONS` `background.ts:673`, handler `background.ts:675-701`) — FR-049.
- `run_shortcut` khud turn nahi chalata: prompt `dispatchPrompt({ source: 'shortcut' })`
  se side panel ko jata hai aur result `delivered` / `queued` batata hai
  (`background.ts:693-700`) — service worker ke paas agent loop nahi hai
  (`background.ts:670-671`).
- Naam ya id na diya jaye to actionable error — "Call list_shortcuts first"
  (`background.ts:684-686`); anjaan naam par available naamon ki list wapas aati hai
  (`background.ts:688-691`).

## IngestKind

`src/lib/fileIngest.ts:4`. Attachment ka nateeja-kism. Persist nahi hoti — chip ke label ke
liye composer ki React state mein rehti hai (`MessageInput.tsx:330-334`); disk par sirf
resulting content blocks jate hain.

```typescript
export type IngestKind = 'text' | 'pdf' | 'image' | 'video' | 'unsupported';
```

**Validation rules**:
- Routing tarteeb: text-jaisa → PDF → `image/*` → `video/*`/video extension → `audio/*`
  (unsupported) → warna unsupported (`ingestFile`, `fileIngest.ts:106-115`) — FR-061.
- `looksLikeText` ~90 extensions ki list plus MIME rules dekhta hai — `text/*`, `+json`,
  `+xml`, aur ek explicit allowlist (`fileIngest.ts:30-64`); yani `task.md` aur `data.csv`
  bhi `text` hain, `application/octet-stream` naam ki wajah se bhi.
- **Koi file khamosh discard nahi hoti** (FR-026): har nakami `unsupported`
  (`fileIngest.ts:78-80`) ban kar apna `note` le kar aati hai, jo chip par dikhta hai
  (`fileIngest.ts:99-101`).
- `.exe` jaisi file par label MIME ya `.ext` se banta hai: "… is not a supported attachment"
  (`fileIngest.ts:114-115`) — FR-025 ka unsupported-MIME arm.
- Audio ka apna alag message hai — recorder ya transcript ka mashwara
  (`fileIngest.ts:110-112`).

## IngestedFile

`src/lib/fileIngest.ts:6`. Ek attachment ka poora nateeja.

```typescript
export interface IngestedFile {
  name: string;
  kind: IngestKind;
  blocks: ContentBlock[];
  note?: string;
}
```

**Validation rules**:
- `unsupported` par `blocks` hamesha khaali (`fileIngest.ts:79`) — model ko adhoora content
  nahi jata.
- `note` optional hai aur sirf tab set hoti hai jab kuch batana ho: truncation
  (`fileIngest.ts:132-134`), scanned-PDF page limit (`fileIngest.ts:228-231`), frame count +
  size (`fileIngest.ts:345`), ya nakami ki wajah.
- Text block ka header khud content mein hai — `Attached file: <name>` ya
  `Attached file: <name> (truncated)` (`fileIngest.ts:127`, `fileIngest.ts:131`), PDF ke liye
  `Attached PDF: <name> (<n> pages)` (`fileIngest.ts:198`) — model ko file ka naam usi block
  mein milta hai, alag metadata channel ki zaroorat nahi.
- PDF pehle text layer nikalta hai (`fileIngest.ts:174-203`); text na mile aur vision ho to
  pages images ban jate hain, warna saaf `unsupported` (`fileIngest.ts:205-217`) — FR-025 ka
  "bahut baRa/scanned PDF → fallback" arm.
- `doc.destroy()` `finally` mein (`fileIngest.ts:235-237`) — pdfjs document leak nahi hota.
- API sirf chaar image types leta hai — `image/jpeg`, `image/png`, `image/gif`, `image/webp`
  (`API_IMAGE_TYPES`, `fileIngest.ts:28`); baqi par convert karne ka actionable message
  (`fileIngest.ts:143-145`).
- `visionSupported: false` par image aur video dono `unsupported` hote hain apne-apne
  message ke saath (`fileIngest.ts:139-141`, `fileIngest.ts:293-295`).

## IngestOptions

`src/lib/fileIngest.ts:13`. Injected caller settings — is module ko store ya settings ka
ilm nahi.

```typescript
export interface IngestOptions {
  visionSupported: boolean;
  maxFrames: number;
}
```

Constants:

| Constant | Value | Line | Role |
|---|---|---|---|
| `MAX_TEXT_CHARS` | `40_000` | `fileIngest.ts:18` | per-file text/PDF char cap (FR-061) |
| `DEFAULT_FRAME_COUNT` | `6` | `fileIngest.ts:19` | default video frames (FR-061) |
| `MAX_FRAME_COUNT` | `16` | `fileIngest.ts:21` | hard clamp on `maxFrames` |
| `MAX_PDF_PAGE_IMAGES` | `5` | `fileIngest.ts:22` | scanned-PDF page images |
| `PDF_RENDER_MAX_WIDTH` | `1024` | `fileIngest.ts:23` | PDF page raster width |
| `FRAME_MAX_EDGE` | `768` | `fileIngest.ts:24` | video frame longest edge |
| `JPEG_QUALITY` | `0.72` | `fileIngest.ts:25` | PDF pages + video frames |
| `SEEK_TIMEOUT_MS` | `4000` | `fileIngest.ts:26` | per-seek timeout (metadata: ×2) |

**Validation rules**:
- `maxFrames` clamp hota hai: `max(1, min(round(maxFrames) || DEFAULT_FRAME_COUNT,
  MAX_FRAME_COUNT))` (`fileIngest.ts:297`) — `0`/`NaN` default par gir jata hai, aur 16 se
  upar koi nahi ja sakta chahe setting kuch bhi ho.
- Frames duration par barabar phaile hote hain — `(duration * (i + 0.5)) / frames`
  (`fileIngest.ts:321`), yani har frame apne slice ke beech se; duration na mile to sirf ek
  frame (`fileIngest.ts:328`).
- Composer options settings se banata hai: `visionSupported: supportsVision !== false`,
  `maxFrames: videoFrameCount ?? DEFAULT_FRAME_COUNT`
  (`MessageInput.tsx:323-326`) — `AppSettings.videoFrameCount` (`types.ts:284`, default `6`
  `types.ts:327`).
- Ek waqt mein ek file ingest hoti hai aur chip pehle `pending` kind ke saath dikh jata hai
  (`MessageInput.tsx:327-335`) — bari PDF par UI block nahi hota.
- `pdfjs-dist` dynamic `import()` ke peeche hai aur worker extension origin se aata hai, is
  liye MV3 `script-src 'self'` badalne ki zaroorat nahi (`fileIngest.ts:153-163`) — AD-8,
  NFR-003/NFR-004.

## BridgeCommandKind

`src/lib/bridgeProtocol.ts:15`. Bridge frame ki kism. Persist nahi hoti — yeh wire format
hai, relay aur extension ke darmiyan.

```typescript
export type BridgeCommandKind = 'execute' | 'config' | 'ping';
```

**Validation rules**:
- **Yeh set jaan boojh kar closed hai**: relay is ke ilawa kuch qubool nahi karta, aur har
  nayi capability maujooda `execute` kind par **naye `action` string** ki soorat mein aati
  hai (`bridgeProtocol.ts:10-12`, `contracts/mcp-target.md §5`) — is liye MCP surface barhne
  par protocol nahi badalta.
- Anjaan `kind` bhi khamosh drop nahi hota: `Unknown command kind: …` ke saath
  `ok: false` response jata hai (`bridgeProtocol.ts:108`).
- `config` ka jawab secrets-stripped snapshot hai — `hasApiKey: Boolean(...)`, key khud
  nahi (`readSafeConfig`, `bridgeProtocol.ts:33-53`).

## BridgeCommand

`src/lib/bridgeProtocol.ts:17`. Wohi ek frame jo dono transports bolte hain — WebSocket
relay (`mcpBridge.ts:18-19`) aur native messaging (`nativeBridge.ts:14-15`) — FR-042.
In-memory / on-the-wire; kahin persist nahi hota.

```typescript
export interface BridgeCommand {
  t: 'cmd';
  id: string;
  kind: BridgeCommandKind;
  action?: ComputerAction;
}
```

Response frame ka koi **named type nahi hai** — dono shapes inline literals hain
(`bridgeProtocol.ts:74-108`):

```typescript
// success
{ t: 'res', id, ok: true, result, durationMs }   // bridgeProtocol.ts:100
// failure
{ t: 'res', id, ok: false, error, durationMs }   // bridgeProtocol.ts:103
```

**Validation rules**:
- `isBridgeCommand` sirf `t === 'cmd'` aur `typeof id === 'string'` check karta hai
  (`bridgeProtocol.ts:55-59`) — `kind` ki validation `handleBridgeCommand` ke andar hoti hai,
  taake anjaan kind ko bhi ek response mile.
- `durationMs` sirf `execute` par hota hai (`bridgeProtocol.ts:96-104`); `ping` aur `config`
  ke jawab mein nahi (`bridgeProtocol.ts:74`, `bridgeProtocol.ts:80`).
- **Ek command = theek ek response.** `handleBridgeCommand` kabhi transport mein reject nahi
  karta — error `ok: false` payload ban jata hai (`bridgeProtocol.ts:68-69`); executor
  maujood na ho to `Extension executor not ready` (`bridgeProtocol.ts:89`), `action` ghalat ho
  to `Missing or invalid "action" field` (`bridgeProtocol.ts:93`).
- Native transport `handleBridgeCommand` ke reject par bhi khud response bhejta hai
  (`nativeBridge.ts:92-94`) — belt-and-braces.
- Target frame mein alag field nahi hai: wo `action` object ke andar `target_tab_id` /
  `target_window_id` ke tor par safar karta hai (`types.ts:378`, `types.ts:381`;
  `contracts/mcp-target.md §1`) — FR-067. Relay bas `{ t:'cmd', id, kind, action }` forward
  karta hai (`bridge/server.mjs:153`), us ne action ka schema janna nahi hai.
- End-to-end chain: MCP tool ka `target_tab_id` (`mcp-server/src/tools/browser.ts:263-264`,
  `browser.ts:390`) → `POST /execute` body (`bridge/server.mjs:296-310`) → `{t:'cmd'}` frame
  → `mcpExecutor` → `getEffectiveTabId` — FR-067.
- `browser-list-tabs` (`mcp-server/src/tools/browser.ts:417-444`) `list_tabs` action ko call
  karta hai (`background.ts:1473-1490`), jo har window ke tabs deta hai `inClaudeGroup` flag
  ke saath — FR-068. Fallback ke tor par `parsed.tabContext.availableTabs` bhi padha jata hai
  (`browser.ts:431`).

## BridgeExecutor

`src/lib/bridgeProtocol.ts:24`. Wo function jo bridge extension ki taraf call karta hai.
In-memory only.

```typescript
export type BridgeExecutor = (action: ComputerAction) => Promise<ComputerToolResult[]>;
```

**Validation rules**:
- Signature single-argument hai — window/tab target action ke andar hai, alag parameter
  nahi (`bridgeProtocol.ts:24`, `background.ts:1963-1965`). D1 ka fix yehi hai:
  `const mcpExecutor = (action) => handleComputerUse(action, action.target_window_id, 'mcp')`
  (`background.ts:1967`) — pehle yahan hardcoded `undefined` tha, is liye har MCP call
  last-focused window par girti thi.
- Dono transports **ek hi** executor share karte hain (`background.ts:1973`,
  `background.ts:1982`) — is liye kisi bhi raaste se aaya command bilkul ek jaisa handle
  hota hai (FR-042).
- Native transport tab tak kuch nahi kholta jab tak `settings.nativeMessagingEnabled` na ho
  (`syncNativeBridge`, `background.ts:1981-1984`; default `false` `types.ts:330`) — jis user
  ke paas host manifest nahi, usay permanent connection error nahi milta
  (`nativeBridge.ts:9-11`) — FR-044.
- Host na mile ya origin allowed na ho to disconnect **fatal** samjha jata hai
  (`FATAL_DISCONNECT` `nativeBridge.ts:28`, check `nativeBridge.ts:102-105`) — retry loop
  nahi chalta, WebSocket relay apna kaam karta rehta hai. Baqi disconnects par 1 s → 30 s
  backoff (`nativeBridge.ts:22-23`, `nativeBridge.ts:52-60`).
- Host name `'com.claude_free.bridge'` (`NATIVE_HOST_NAME`, `nativeBridge.ts:20`) —
  native-messaging naam sirf lowercase letters, digits, underscore aur dot lete hain, is liye
  underscore.

## Per-window tab group map

`src/lib/tabGroups.ts:80-84`. Yeh koi exported interface nahi hai — module-level state hai,
aur yehi is release ka sab se bara shape change (D10 → FR-070). Dono values
`chrome.storage.session` mein persist hoti hain, **alag keys** ke saath aur **alag shapes**
mein:

```typescript
const groupsByWindow = new Map<number, number>();   // windowId → groupId
let mcpGroupId: number | undefined;                  // the one shared MCP group

const EXTENSION_GROUP_ID_KEY = 'extensionGroupId';   // tabGroups.ts:83 → [windowId, groupId][]
const MCP_GROUP_ID_KEY = 'mcpGroupId';               // tabGroups.ts:84 → bare number
```

| Key | Area | Shape | Written by |
|---|---|---|---|
| `extensionGroupId` | `chrome.storage.session` | `[windowId, groupId]` pairs (`[...groupsByWindow]`) | `tabGroups.ts:121` |
| `mcpGroupId` | `chrome.storage.session` | bare `number` | `tabGroups.ts:131` |

**Validation rules**:
- Pehle `extensionGroupId` ek singleton number tha, is liye ek profile = ek group aur doosri
  window ya pehli window ke group se larhti ya chupke se confinement kho deti
  (`tabGroups.ts:72-79`) — FR-070.
- Session storage jaan boojh kar chuni gayi: browser band hone par saaf ho jati hai, taake
  nayi Chrome session **hamesha naye groups** banaye aur kisi purani "Claude Free" group par
  latch na kare (`tabGroups.ts:86-90`).
- Pre-3.10 bare-number legacy value **discard** hoti hai, migrate nahi
  (`tabGroups.ts:96-107`): `Array.isArray(pairs)` na ho to kuch restore nahi hota, aur har
  pair `length === 2` + dono `number` hone par hi qubool hota hai — AD-6.
- `groupsByWindow` khaali ho jaye to key `remove` hoti hai, khaali array likhi nahi jati
  (`tabGroups.ts:118-119`); `mcpGroupId === undefined` par bhi wohi
  (`tabGroups.ts:128-129`).
- Insertion order maani rakhta hai: nayi group aakhir mein — `ensureExtensionGroup` pehle
  `delete` phir `set` karta hai (`tabGroups.ts:170-171`) — taake windowId-less
  `getExtensionGroupId()` newest group de (`tabGroups.ts:221-225`) aur purane call sites
  chalte rahein.
- `ensureExtensionGroup` sirf **isi session** mein **isi window** ke liye banayi group
  reuse karta hai (`tabGroups.ts:163-166`); user ki apni group hijack nahi hoti
  (`tabGroups.ts:146-148`).
- MCP group ek **shared** group hai, per-window nahi: title `'Claude (MCP)'`
  (`MCP_GROUP_TITLE`, `tabGroups.ts:67`), color `'purple'` (`GROUP_COLOR_MCP`,
  `tabGroups.ts:68`), aur side panel ki `'Claude Free'` group (`tabGroups.ts:63`) se juda —
  FR-045.
- `ensureMcpGroup` `null` deta hai (`undefined` nahi) jab tab group nahi ho sakti — MCP
  surface ki `null`-for-unavailable convention (`tabGroups.ts:179-185`); group band ho gayi ho
  to `mcpGroupId` reset kar ke nayi banata hai (`tabGroups.ts:199-201`).
- `isExtensionGroupId` map ki values par chalta hai aur **MCP group ko jaan boojh kar
  exclude** karta hai (`tabGroups.ts:237-242`); `isMcpGroupId` alag hai
  (`tabGroups.ts:245-247`); `isExtensionTrackedGroup` teenon ko jorta hai — per-window
  groups, MCP group, aur task groups (`tabGroups.ts:251-256`) — FR-070.
- `isTabInExtensionGroup` doosri window ki group ko bhi qubool karta hai, kyunke grouped tab
  window ke darmiyan drag hone par apni group saath le jata hai (`tabGroups.ts:258-271`).
- `clearExtensionGroup(groupId)` sirf usi window ki entry hataata hai jis ki wo group thi;
  bina argument sab kuch plus MCP group (`tabGroups.ts:273-294`) — Window A ki group band hone
  par Window B chalti rehti hai (US3).
- Confinement ab event ka `windowId` use karta hai, `lastFocusedWindow` nahi
  (`evaluateConfinement` `background.ts:194-200`; `onActivated` `background.ts:222`,
  `onUpdated` `background.ts:225`) — D2/G3/FR-069. `windowId` na ho to purana
  `lastFocusedWindow` behaviour hi chalta hai (`background.ts:199`).
- MCP-origin tab apni group mein jata hai aur confinement usay tracked ginta hai, is liye
  panel us ke peeche band nahi hota (`background.ts:1710-1717`, `isTabInTrackedGroup`
  `background.ts:179-187`).
- Service-worker restart par `restoreExtensionGroup()` startup par chalti hai
  (`background.ts:124`) aur pehle dono in-memory values clear karti hai
  (`tabGroups.ts:92-93`).
- Persistence failure sirf swallow hoti hai — in-memory map phir bhi kaam karta hai
  (`tabGroups.ts:123`, `tabGroups.ts:133`).

**Relationships**: `groupsByWindow` → `TabContext.availableTabs` ka confinement filter
(`tabContext.ts`, FR-003) aur `list_tabs` ka `inClaudeGroup` flag
(`background.ts:1487`); `mcpGroupId` → B7 ka `Claude (MCP)` group (FR-045/FR-046).

## AppSettings (extends existing)

`src/lib/types.ts:246`, defaults `types.ts:296`. `chrome.storage.local` key `'settings'`
(`storage.ts:87` write, `storage.ts:30` read). `chrome.storage.sync` istemaal nahi hoti —
uska 8 KB per-item cap lambe custom system prompts par throw karta tha, is liye `getSettings`
legacy sync copy migrate kar ke hata deti hai. Neeche sirf wo fields hain jo is release ne
naya add kiya ya jinhein pehli baar koi consumer mila:

```typescript
  /** Render the assistant's thinking blocks in the transcript at all. */
  showThinking: boolean;
  /** Render thinking blocks already expanded instead of collapsed. */
  thinkingExpanded: boolean;
  /** Compact the stored conversation automatically once it crosses compactThreshold. */
  autoCompact: boolean;
  /** Fraction of the provider's context window at which auto-compaction fires. */
  compactThreshold: number;
  /** Frames sampled from an attached video, spread evenly across its duration. */
  videoFrameCount: number;
  /** How the agent is allowed to act before per-domain permission checks apply
   * (spec 002 FR-031). 'ask' is the safe default. */
  planMode: PlanMode;
  /** 'digest' = deterministic summarizeDropped(); 'model' = one extra
   * non-streaming request for a written summary, falling back to digest. */
  compactionMode: 'digest' | 'model';
  /** Opt-in native-messaging transport alongside the WebSocket bridge. Off by
   * default because it needs a host manifest installed on the machine. */
  nativeMessagingEnabled: boolean;
```

| Field | Declared | Default | Default at | FR |
|---|---|---|---|---|
| `showThinking` | `types.ts:276` | `true` | `types.ts:323` | FR-063 |
| `thinkingExpanded` | `types.ts:278` | `false` | `types.ts:324` | FR-063 |
| `autoCompact` | `types.ts:280` | `true` | `types.ts:325` | FR-059 |
| `compactThreshold` | `types.ts:282` | `0.75` | `types.ts:326` | FR-059, FR-060 |
| `videoFrameCount` | `types.ts:284` | `6` | `types.ts:327` | FR-061 |
| `planMode` | `types.ts:287` | `'ask'` | `types.ts:328` | FR-031, FR-034 |
| `compactionMode` | `types.ts:290` | `'digest'` | `types.ts:329` | FR-054, FR-055 |
| `nativeMessagingEnabled` | `types.ts:293` | `false` | `types.ts:330` | FR-042, FR-044 |

**Validation rules**:
- Yeh paanch fields (`showThinking`, `thinkingExpanded`, `autoCompact`, `compactThreshold`,
  `videoFrameCount`) 3.9.6 mein hi declare ho chuki thin magar **koi consumer nahi tha**
  (plan.md §1.1); is release ne unhein wire kiya — teen naye (`planMode`, `compactionMode`,
  `nativeMessagingEnabled`) add hue.
- `compactThreshold` do jagah pardha jata hai: auto-compaction ka trigger
  (`store.ts:2014`, `contextLimit > 0` ki shart ke saath) aur header chip ka amber threshold
  (`Header.tsx:66`, `Header.tsx:73`) — FR-059/FR-060. Red hamesha `0.9` par
  (`Header.tsx:73`), yeh setting nahi hai.
- `autoCompact` loop ke **baad** dekha jata hai, andar nahi (`store.ts:2011-2016`) — history
  kisi in-flight round ke neeche se nahi badalti.
- `compactionMode: 'model'` nakaam ho jaye to deterministic digest par fallback hota hai
  (`buildCompactionDigest`, `store.ts:352-361`) — FR-056; task compaction ki wajah se nahi
  rukta.
- `videoFrameCount` `IngestOptions.maxFrames` ban kar jata hai aur wahan clamp hota hai
  (`MessageInput.tsx:325`, clamp `fileIngest.ts:297`) — setting se seedha bharosa nahi kiya
  jata.
- `nativeMessagingEnabled` toggle hone par transport foran sync hota hai —
  `chrome.storage.onChanged` par `syncNativeBridge` (`background.ts:1986-1987`,
  `background.ts:1981-1984`).
- `planMode` ka permission asar `decideWithSettings` (`permissions.ts:82-86`) mein hai, aur
  `skip_all_permission_checks` store ke `bypassApproval` ko bhi on karta hai
  (`store.ts:1686`).
- `groupConfinement` (`types.ts:268`, default `true` `types.ts:318`) purani field hai magar
  per-window semantics is release mein badli — background ise
  `chrome.storage.onChanged` se live padhta hai (`background.ts:159-163`).

## Conversation storage contract

`src/lib/storage.ts:95-135`. `chrome.storage.local` key `'conversations'`
(`getConversations` `storage.ts:96`, write `saveConversations` `storage.ts:102`) ke neeche
`Conversation[]` (`types.ts:333`), newest-first `updatedAt` par sorted.

```typescript
export function mergeConversations(mine: Conversation[], stored: Conversation[]): Conversation[] {
  const byId = new Map<string, Conversation>();
  for (const conv of stored) byId.set(conv.id, conv);
  for (const conv of mine) {
    const existing = byId.get(conv.id);
    byId.set(conv.id, !existing || conv.updatedAt >= existing.updatedAt ? conv : existing);
  }
  return [...byId.values()].sort((a, b) => b.updatedAt - a.updatedAt);
}

/** Read-merge-write of one conversation. */
export async function upsertConversation(conv: Conversation): Promise<Conversation[]>;
/** Deletes one conversation without clobbering conversations added by other windows. */
export async function removeConversation(id: string): Promise<Conversation[]>;
```

**Validation rules**:
- **Yeh tha data-loss bug (D6/FR-064)**: har side panel apna alag document hai apni alag
  in-memory copy ke saath, is liye ek window ka blind full-array `saveConversations(...)`
  us conversation ko khamoshi se mita deta tha jo doosri window ne is copy ke load hone ke
  baad banayi (`storage.ts:108-111`). Fix: `upsertConversation` pehle disk padhta hai, merge
  karta hai, phir likhta hai (`storage.ts:124-128`).
- Same-id collision par **newer `updatedAt` jeetta hai**, aur barabari par `mine`
  (`>=` at `storage.ts:117`) — apni taza state khud ke echo se replace nahi hoti.
- Nateeja hamesha newest-first sort hota hai (`storage.ts:119`), is liye history list ka
  order merge ke baad bhi wohi rehta hai.
- `removeConversation` bhi read-then-filter hai (`storage.ts:131-135`), full-array write
  nahi — delete doosri window ki nayi conversation ko saath nahi le jata (FR-064).
- `saveConversations` ab bhi maujood hai aur `mergeConversations` ka nateeja likhne ke liye
  internally istemaal hoti hai (`storage.ts:126`, `storage.ts:133`); store se seedha koi
  call site nahi bacha — store sirf `upsertConversation` / `removeConversation` call karta hai
  (`store.ts:379`, `store.ts:881`, `store.ts:899`, `store.ts:1095`, `store.ts:1125`,
  `store.ts:1174`, `store.ts:2001`, `store.ts:2039`).
- Storage failure sirf `console.warn` hai (`storage.ts:103-105`) — bhari disk par turn nahi
  girta.
- **Live sync (D7/FR-065)**: side panel `chrome.storage.onChanged` par `local` area ki
  `conversations` change sun kar merge karta hai, adopt nahi
  (`store.ts:826-842`) — is window ke paas wo conversation ho sakti hai jo likhne wale ne
  dekhi hi nahi.
- **Streaming conversation merge se bahar rehti hai** (R2): `isStreaming &&
  activeConversationId` par incoming list se wohi id filter ho jati hai
  (`store.ts:835-837`), warna apne hi mid-stream write ka echo us assistant message ko
  replace kar deta jis mein stream ja rahi hai.
- `set` sirf tab hota hai jab merge ka nateeja waqai mukhtalif ho (length ya identity check,
  `store.ts:839-841`) — bila wajah re-render nahi.
- Per-window isolation barqarar hai (FR-066): har panel apni nayi conversation banata hai
  (`newConversation` `store.ts:874-882`) — magar ab read-merge-write ke saath, is liye
  isolation ki qeemat data loss nahi hai.
- In-flight persistence loop ke andar journal snapshot se hoti hai; `upsertConversation`
  loop ke **baad** chalta hai (`store.ts:1998-2001`).
- Compaction bhi **stored** conversation par chalti hai aur merge ke zariye persist hoti hai
  (`store.ts:1087-1095`) — FR-059; conversation mein `'[Context compacted — '` prefix wala
  muted marker chhoRti hai (`COMPACTION_MARKER_PREFIX` `store.ts:265`, marker
  `store.ts:267-268`), aur compaction ke baad meter local estimate par reset hota hai kyunke
  provider ka figure ab stale hai (`store.ts:1096-1098`, AD-5).

## Storage keys

Har key ka string literal code se padha gaya hai. `chrome.storage.sync` is release mein
kahin **likhi nahi jati** — sirf legacy copy migrate kar ke remove hoti hai
(`storage.ts:45`).

| Key | Area | Shape | Written by (file:line) |
|---|---|---|---|
| `settings` | local | `AppSettings` (`types.ts:246`) | `storage.ts:89` (`saveSettings`), `storage.ts:81` (migration re-write) |
| `migrations` | local | `Record<string, boolean>` | `storage.ts:81` |
| `providerVault` | local | `Record<string, ProviderSave>` (`storage.ts:13`) | `storage.ts:22` |
| `conversations` | local | `Conversation[]`, newest-first | `storage.ts:102`, sirf `upsertConversation` (`storage.ts:126`) / `removeConversation` (`storage.ts:133`) ke zariye |
| `journal:<taskId>` | local | `ExecutionJournal` (`types.ts:170`) | `journal.ts:49`, key `journal.ts:26` |
| `permissionGrants` | local | `Grant[]` — sirf `scope: 'all_chats'` | `permissions.ts:108`, area `permissions.ts:93` |
| `permissionGrants` | session | `Grant[]` — `'site'` + `'session'` | wohi writer, area scope se chunta hai (`permissions.ts:92-94`) |
| `plans` | session | `Plan[]` | `plans.ts:68` |
| `shortcuts` | local | `Shortcut[]` | `shortcuts.ts:41` |
| `scheduledTasks` | local | `ScheduledTask[]` | `scheduler.ts:95` |
| `scheduledTaskLogs` | local | `TaskRunLog[]`, aakhri `LOG_LIMIT = 50` | `scheduler.ts:163`, trim `scheduler.ts:161` |
| `promptQueue` | session | `QueuedPrompt[]`, cap `QUEUE_LIMIT = 10` | `promptDispatch.ts:50`, trim `promptDispatch.ts:62` |
| `inputHistory` | local | `string[]`, cap `HISTORY_MAX = 50` | `MessageInput.tsx:199`, trim `MessageInput.tsx:197` |
| `extensionGroupId` | session | `[windowId, groupId][]` — `Map` ke entries | `tabGroups.ts:121`, khali hone par remove `tabGroups.ts:119` |
| `mcpGroupId` | session | bare `number` | `tabGroups.ts:131`, remove `tabGroups.ts:129` |
| `recordingSession` | local | `{ active, tabId, steps }` (`background.ts:255-259`) | `background.ts:272`, remove `background.ts:1854` |
| `recordings` | local | `Recording[]` (`recordings.ts:13`) | `recordings.ts:27` |
| `memory:<entryId>` | local | `MemoryEntry`, ek key per entry | `memory.ts:78`, `memory.ts:92`, prefix `memory.ts:12` |
| `progress:<taskId>` | local | `TaskProgress` | `progress.ts:53`, prefix `progress.ts:11` |
| `steel_session` | local | `StoredSession` | `steel-session.ts:78`, key `steel-session.ts:7` |

**Validation rules**:
- **Area ka intikhab durability ka faisla hai, convenience nahi.** Jo cheez browser session
  ke saath marni chahiye wo `session` mein hai: plans (`plans.ts:68`), site/session grants
  (`permissions.ts:93`), tab-group ids (`tabGroups.ts:121`, `131`), prompt queue
  (`promptDispatch.ts:50`) — FR-037, FR-046.
- `permissionGrants` **ek hi naam do areas mein** hai (`GRANTS_KEY` `permissions.ts:48`);
  `loadGrants` har area ko un scopes par filter karta hai jo us area ko rakhne ki ijazat hai,
  is liye local mein ghalati se aaya `session` grant honour nahi hota
  (`permissions.ts:126-127`) — FR-037.
- Prefix wali keys (`journal:`, `memory:`, `progress:`) per-record ek key leti hain, ek bara
  array nahi — `chrome.storage` per-key atomic hai, is liye ek record ka write doosre ko
  nahi girata (`journal.ts:45-46`). Inhein padhne ke liye poora store fetch kar ke prefix
  filter hota hai, kyunke `chrome.storage.local` mein key-prefix query nahi hai
  (`journal.ts:118-124`, `memory.ts:107`).
- `scheduledTask:<taskId>` **storage key nahi** — wo `chrome.alarms` ka naam hai
  (`ALARM_PREFIX` `scheduler.ts:34`, `alarmName` `scheduler.ts:37-39`).
- Har writer storage failure ko `console.warn` par nigal jata hai (`storage.ts:103-105`,
  `scheduler.ts:96-98`, `plans.ts:69-71`, `shortcuts.ts:42-44`, `permissions.ts:109-111`) —
  bhari disk se turn nahi girta; readers bhi `catch` par khali array dete hain
  (`permissions.ts:101-103`, `plans.ts:61-63`).
- `unlimitedStorage` permission ki wajah se `local` par per-item cap nahi — yehi wajah hai
  ke settings `sync` se `local` par shift huin (`storage.ts:31-34`).

## State transitions

Per-domain permission ladder, `decideWithSettings` (`permissions.ts:82-86`) se `decide`
(`permissions.ts:64-72`) tak — bilkul usi tarteeb mein jo code mein hai. Pehla match jeetta
hai; koi match na ho to `'ask'`.

```text
tool action (domain = domainOf(url), permissions.ts:52)
  │
  ├─ planMode === 'skip_all_permission_checks'  ────────────────────► allow   [L83]
  │
  ├─ requireApproval === false (legacy switch, FR-039)  ───────────► allow   [L84]
  │
  ▼  decide(store, ctx)                                                      [L64]
  │
  ├─ domain === ''            (about:blank, chrome://, unparseable) ► ask     [L66]
  │      unknown page kisi doosre domain ka grant inherit nahi karta
  │
  ├─ domain ∈ turnApprovedDomains   (in-memory, approved plan)  ───► allow   [L67]
  │      setTurnApprovedDomains(), permissions.ts:171 — turn ke saath khatam
  │
  ├─ durable grant  scope 'all_chats'  + same domain  ─────────────► allow   [L68]
  │      chrome.storage.local  'permissionGrants'
  │
  ├─ session grant  scope 'session'    + same domain  ─────────────► allow   [L69]
  │      chrome.storage.session — har conversation par chalta hai
  │
  ├─ session grant  scope 'site'       + same domain
  │                                    + same conversationId  ────► allow   [L70]
  │      doosri conversation mein yeh grant match nahi karta
  │
  └─ warna  ─────────────────────────────────────────────────────► ask      [L71]
             │
             ▼
     store pause karta hai: pendingApproval = { blocks, resolve, domain }
     (store.ts:1693)
             │
   user ka faisla ─► PermissionDecision (permissions.ts:13)
             │
   ┌─────────┴──────────────────────────────────────────────────────────────┐
   │ 'allow_once'      → kuch store nahi hota; agla round dobara poochega   │  [L137]
   │ 'allow_site'      → session: { scope:'site', conversationId }          │  [L141]
   │ 'session_only'    → session: { scope:'session' }                       │  [L141]
   │ 'allow_all_chats' → local:   { scope:'all_chats' }                     │  [L141]
   │ 'reject'          → kuch store nahi; turn ko structured feedback       │  [L137]
   └────────────────────────────────────────────────────────────────────────┘
             │
             ▼
     recordDecision() pehle likhta hai, phir resolve karta hai (store.ts:963-965)
     kyunke loop agle round par grants dobara padhta hai
             │
             ▼
     Settings list  listGrants() (permissions.ts:162)  →  revoke(domain, scope)
     (permissions.ts:155) → wapas 'ask'
```

**Validation rules**:
- Do pre-steps `decide` se **pehle** hain, us ke andar nahi (`permissions.ts:83-84`) — is
  liye purana `requireApproval: false` naye model ke baad bhi bilkul waisa hi kaam karta hai
  (FR-039), aur `decide` khud pure rehta hai (AD-4).
- `decide('')` → `'ask'` (`permissions.ts:66`), aur store un-resolvable target ke liye
  jaan-boojh kar `''` bhejta hai (`store.ts:1673`) taake unknown page kabhi kisi grant par
  na chale (FR-035).
- `turnApprovedDomains` sab se pehle check hota hai (`permissions.ts:67`) aur sirf memory
  mein hai (`permissions.ts:167`) — turn document se zyada zinda nahi rehta, is liye ise
  persist karna ghalat hoga (FR-032).
- `'site'` grant ka match `conversationId` par bhi lagta hai (`permissions.ts:70`), is liye
  "always this site" ek chat ka faisla hai — doosri chat dobara poochegi. `'session'` grant
  is qaid se azad hai (`permissions.ts:69`).
- `'allow_once'` aur `'reject'` **kuch nahi likhte** (`permissions.ts:137`) — is liye inke
  baad ladder ka nateeja pehle jaisa hi hai.
- Denial exception nahi, data hai: `permissionRequired()` ek tool result deta hai
  (`permissions.ts:88-90`, `PermissionRequired` `permissions.ts:41`) — FR-036, Constitution IV.
- `execute_js` ka pause kisi bhi grant se bypass nahi hota — `containsExecuteJs` gate mein
  `||` ke saath hai (`store.ts:1687-1688`), is liye bossMode aur
  `skip_all_permission_checks` dono ke bawajood woh poochta hai.
- Same domain + same scope dobara grant hone par purani entry replace hoti hai, duplicate
  nahi banta (`sameGrant` `permissions.ts:114-116`, filter `permissions.ts:151`).
- `revoke` sirf ek domain + ek scope ki entries hatata hai (`permissions.ts:155-159`) —
  `all_chats` revoke karne se us domain ka session grant nahi jata, aur ladder us par
  `'allow'` deta rahega jab tak wo bhi revoke na ho.
