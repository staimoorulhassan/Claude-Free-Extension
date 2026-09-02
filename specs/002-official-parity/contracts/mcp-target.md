# Contract — MCP tab targeting chain

**Spec**: [../spec.md](../spec.md) FR-005, FR-067, FR-068 · **Owner**: Wave 1-P4 (surface), 1-P1 (resolution)

## 1. Verified simplification — bridge ko chhoona nahi paRega

Plan ka AD-7 kehta tha ke target ek alag frame field banega. Code paRhne ke baad yeh
**zaroori nahi**:

- `bridge/server.mjs` ka `POST /execute` sirf `typeof action.action === 'string'` validate
  karta hai, `__timeoutMs` nikaalta hai, aur **baqi poora object waisa hi** aage bhejta
  hai ([bridge/server.mjs:294-318](../../../bridge/server.mjs#L294-L318)).
- `mcpBridge.ts` `executor(cmd.action)` call karta hai — action object jaisa aaya waisa
  hi jaata hai ([mcpBridge.ts:106](../../../src/mcpBridge.ts#L106)).
- `mcp-server` ka `browser-execute` handler poora arg object (minus `timeoutMs`) forward
  karta hai ([mcp-server/src/tools/browser.ts:284-292](../../../mcp-server/src/tools/browser.ts#L284-L292)).

Yani target fields **action object ke andar** safar karenge. `bridge/server.mjs` mein
zero change; `mcpBridge.ts` mein sirf `Executor` type ka signature (D11) — kyunke
`window_id` ko `handleComputerUse` ke doosre parameter tak pahunchana hai.

## 2. Field naming — `target_tab_id`, na ke `tab_id`

`tab_id` pehle se maujood hai aur uska matlab **operand** hai, target nahi:
`manage_tabs { op:'switch', tab_id }` mein `tab_id` wo tab hai jis par switch karna hai
([computer-use.ts:201-204](../../../src/lib/computer-use.ts#L201-L204)). Usay reuse karna
`manage_tabs` ke liye ambiguous ho jata.

Is liye do naye optional fields, snake_case (file convention ke mutabiq — `ref_id`,
`max_chars`, `field_values` sab snake_case hain):

```ts
target_tab_id?: number;
target_window_id?: number;
```

Spec ka FR-005 "`tabId`" isi ka logical naam hai; wire par `target_tab_id`.

## 3. Chain

```
IDE
 └─ browser-execute { action:'get_page_text', target_tab_id: 517 }
     └─ callBridge('/execute', payload)                       mcp-server/src/tools/browser.ts:292
         └─ POST /execute  → request('execute', action)       bridge/server.mjs:310
             └─ { t:'cmd', id, kind:'execute', action }       bridge/server.mjs:153
                 └─ executor(cmd.action)                      src/mcpBridge.ts:106
                     └─ handleComputerUse(action, action.target_window_id)   src/background.ts:1628
                         └─ getEffectiveTabId(action.target_tab_id, windowId, …)
```

**D1 ka fix** — [background.ts:1628](../../../src/background.ts#L1628):

```ts
const mcpExecutor = (action: ComputerAction) =>
  handleComputerUse(action, action.target_window_id);
```

`Executor` type ([mcpBridge.ts:29](../../../src/mcpBridge.ts#L29)) ka signature waisa hi
reh sakta hai (`(action) => …`) kyunke window id action ke andar hai — yani D11 ka
scope sirf `ComputerAction` type widen karna hai, protocol nahi.

## 4. Schema surface (1-P4)

`actionFields` ([browser.ts:184-206](../../../mcp-server/src/tools/browser.ts#L184-L206))
mein do line add — `browser-execute` (line 281) aur `browser-test` steps (line 362) dono
ko automatically mil jayengi:

```ts
target_tab_id: z.number().optional().describe("Run this action on this tab id (from browser-list-tabs). Falls back to the focused tab if the id is stale or outside the Claude Free group."),
target_window_id: z.number().optional().describe("Run this action in this window's active tab. Ignored when target_tab_id is given."),
```

`depth` bhi isi jagah (A6/FR-019):

```ts
depth: z.number().optional().describe("read_page/read_page_state: max nesting depth of included nodes (default 15)."),
```

## 5. `browser-list-tabs` (FR-068)

Naya tool `browserTools` object mein — `mcp-server/src/index.ts` **edit nahi hoga**,
registration loop khud utha leta hai ([index.ts:28-30](../../../mcp-server/src/index.ts#L28-L30)).

Naming: maujooda tools kebab-case hain (`browser-status`, `browser-execute`), is liye
tool ka naam **`browser-list-tabs`**. Spec mein likha `browser_list_tabs` isi ka
snake_case zikr tha.

Extension side ek naya action `list_tabs`: `chrome.tabs.query({})` par, har tab ka
`{ id, title, url, windowId, groupId, active, inClaudeGroup }`. Maujooda `tabs_context`
([background.ts:1143-1187](../../../src/background.ts#L1143-L1187)) sirf current tab +
task-opened tabs deta hai — wo kaafi nahi, magar uska result-shaping code reuse hoga.

`kind` ki nayi value **nahi** banegi — warna
[mcpBridge.ts:122](../../../src/mcpBridge.ts#L122) `Unknown command kind` bol dega.
Sab kuch maujooda `execute` kind par naye `action` strings ki soorat mein.

## 6. Security note (record only — is spec mein change nahi)

Bridge par koi auth nahi: `Access-Control-Allow-Origin: *`
([bridge/server.mjs:200-211](../../../bridge/server.mjs#L200-L211)) ka matlab hai ke koi
bhi visited page `fetch('http://127.0.0.1:8472/execute', …)` kar sakta hai, aur
`ws://127.0.0.1:8472/extension` par koi bhi local process khud ko "extension" bana kar
commands le sakta hai ([server.mjs:377-385](../../../bridge/server.mjs#L377-L385)
replacement logic).

`browser-list-tabs` is surface ko **material taur par** baRhata hai (poori tab/URL
inventory), aur explicit `target_tab_id` "sirf active tab" wali natural mitigation hata
deta hai. Yeh spec 002 ke scope mein fix **nahi** ho raha — README mein warning
likhi jayegi ke bridge sirf trusted machine par chalayein, aur ek follow-up spec
(003) mein bridge token + origin check propose hoga.
