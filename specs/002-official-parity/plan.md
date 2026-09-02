# Implementation Plan 002 — Official-Parity Agentic Browser Control

**Spec**: [spec.md](spec.md) · **Constitution**: v1.0.0 · **Date**: 2026-09-02
**Target**: v3.10.0

## 1. Review current — verified baseline

Har bayan code paRh kar verify kiya gaya hai. Jahan andaza hai wahan "assumed" likha hai.

### 1.1 Jo pehle se bana hua hai (aur spec ise dobara nahi likhegi)

| Capability | Evidence |
|---|---|
| CDP executor — tamaam input CDP se | [background.ts:271-371](../../src/background.ts#L271-L371) `DebuggerSession`, `ensureDebugger`, `cdp()`; mouse/key/insertText branches in `handleComputerUse` |
| Console + network error capture | [background.ts:373-447](../../src/background.ts#L373-L447) `consoleErrorsByTab`, `networkErrorsByTab`, `enableLogNetworkDomains`, `drainErrors` |
| Obscured-element detection | `click_element` branch — `elementFromPoint` → actionable error |
| DOM settlement waiting | `waitForSettlement(tabId, {timeoutMs:1500, quietMs:200})` |
| Journal + offscreen keepalive | `resumeInProgressTasksOnStartup`, `verifyJournalTabExists`, `ensureOffscreenDocument` |
| Group confinement (toggle + lock UI) | [background.ts:131-212](../../src/background.ts#L131-L212), [types.ts:244](../../src/lib/types.ts#L244) default `true` |
| Tab groups (extension + per-task) | [tabGroups.ts](../../src/lib/tabGroups.ts) — 11 exports |
| Deterministic compaction engine | [store.ts:226](../../src/sidepanel/store.ts#L226) `compressForApi`, [store.ts:183](../../src/sidepanel/store.ts#L183) `summarizeDropped` |
| Cross-window merge helpers | [storage.ts:112-135](../../src/lib/storage.ts#L112-L135) `mergeConversations` / `upsertConversation` / `removeConversation` — **likhe hue, magar koi call site nahi** |
| Slash-command registry | [commands.ts](../../src/sidepanel/commands.ts) — 77 lines, pure, **UI se wired nahi** |
| 5 nayi settings fields | [types.ts:250-260](../../src/lib/types.ts#L250-L260) `showThinking`, `thinkingExpanded`, `autoCompact`, `compactThreshold`, `videoFrameCount` — **koi consumer nahi** |
| `pdfjs-dist` 4.10.38 | `package.json` — pinned, installed, **istemaal nahi** |

### 1.2 Verified defects

| # | Defect | Evidence |
|---|---|---|
| D1 | `mcpExecutor` hamesha `undefined` window pass karta hai → MCP last-focused window par chalta hai | [background.ts:1628](../../src/background.ts#L1628) `const mcpExecutor = (action: ComputerAction) => handleComputerUse(action, undefined);` |
| D2 | `evaluateConfinement` `lastFocusedWindow` query karta hai; `chrome.tabs.onActivated` listener `activeInfo.windowId` phenk deta hai → multi-window mein galat panel band | [background.ts:170-196](../../src/background.ts#L170-L196) |
| D3 | Koi tool result `tabContext` return nahi karta | `handleComputerUse` ka har branch text/image deta hai; default case [background.ts:1434](../../src/background.ts#L1434) |
| D4 | `read_page` depth hardcoded | `(fn)(f, 15, 50000, undefined)` |
| D5 | Screenshot ka koi size budget/quality ladder nahi — sirf `captureVisibleTab` q80, phir CDP fallback | `screenshot` branch |
| D6 | `saveConversations` destructive full-array write → last-writer-wins data loss | call sites [store.ts:597](../../src/sidepanel/store.ts#L597), [606](../../src/sidepanel/store.ts#L606), [1454](../../src/sidepanel/store.ts#L1454), [1476](../../src/sidepanel/store.ts#L1476) |
| D7 | Side panel mein koi `chrome.storage.onChanged` listener nahi | store.ts mein zero; sirf [background.ts:150](../../src/background.ts#L150) (settings) |
| D8 | `message_delta` ka `usage` paRha hi nahi jaata; `AnthropicStreamEvent` union mein field maujood nahi | [store.ts:1095-1096](../../src/sidepanel/store.ts#L1095-L1096), [types.ts:81](../../src/lib/types.ts#L81) |
| D9 | `estimateTokens` dead code | [tokenOptimizer.ts:75](../../src/lib/tokenOptimizer.ts#L75) — kahin import nahi |
| D10 | `extensionGroupId` module singleton → ek profile = ek group, multi-window mein racy | [tabGroups.ts:65](../../src/lib/tabGroups.ts#L65) |
| D11 | Bridge protocol mein tab field hi nahi | [mcpBridge.ts:31-36](../../src/mcpBridge.ts#L31-L36) `BridgeCommand`, `Executor` type line 29 |
| D12 | `background.ts` mein `ComputerAction` ka **duplicate** local interface | [background.ts:543-572](../../src/background.ts#L543-L572) vs [types.ts:314](../../src/lib/types.ts#L314) |
| D13 | Stale docs: CLAUDE.md kehta hai "CDP/debugger is not used" aur settings `chrome.storage.sync` mein — dono ghalat | `CLAUDE.md`; reality [manifest.json](../../manifest.json) `debugger`, [storage.ts:30-85](../../src/lib/storage.ts#L30-L85) |
| D14 | `stopReason` likha jaata hai magar loop control mein paRha nahi jaata | [store.ts:1096](../../src/sidepanel/store.ts#L1096) set, [1131](../../src/sidepanel/store.ts#L1131) overwrite, break sirf tool-block presence par [1130](../../src/sidepanel/store.ts#L1130) |

### 1.3 Missing permissions

`manifest.json` mein `nativeMessaging`, `alarms`, `notifications` nahi hain — B6/B9
ke liye zaroori. `webNavigation` aur `system.display` ki zaroorat nahi (out of scope).

## 2. Architecture decisions

### AD-1 — `tabContext` ek append-only text block hai

`handleComputerUse` ke return type ko badalne ke bajaye (jo 40+ branches aur MCP dono
consumers tordega), ek wrapper function har result array ke aakhir mein
`{ type:'text', text: JSON.stringify({tabContext}) }` append karega. Ek jagah tabdeeli,
zero breaking change. Research actions is wrapper se bypass hongi (FR-004).

### AD-2 — `getEffectiveTabId` naye `src/lib/tabContext.ts` mein

`getWebTabId` ko badalne ke bajaye usay wrap kiya jayega, taake purana fallback
behaviour bilkul waisa hi rahe aur naya validation us se pehle lage. Yeh file
`chrome.tabs` ke ilawa kisi cheez par depend nahi karti → vitest mein mock karna aasaan.

### AD-3 — Screenshot budgeting alag pure module mein

`src/lib/screenshot.ts` — `chooseQuality(base64Length)` / `budgetFor(width,height)` pure
functions, aur `captureBudgeted(tabId, cdp, captureVisibleTab)` injected-dependency
shape mein, taake test mein chrome API ki zaroorat na paRe.

### AD-4 — Permissions/plans/shortcuts/scheduler = 4 naye pure libs + patla wiring

`src/lib/permissions.ts`, `plans.ts`, `shortcuts.ts`, `scheduler.ts`. Har ek sirf
`chrome.storage` par depend karega aur pure decision functions export karega
(`decide(grants, domain, tool) → 'allow'|'ask'`). Background/store mein wiring 10-20
lines per feature. Wajah: Constitution VIII — logic testable honi chahiye.

### AD-5 — Context meter dohra source

`src/lib/contextMeter.ts`: `fromUsage(usage)` (provider ne bheja) aur
`estimateMessages(messages)` (local, images = 1600 flat). Store `Math.max` nahi lega —
provider value maujood ho to wohi authoritative, warna estimate. `AnthropicStreamEvent`
union ko `usage?` ke saath widen karna paRega (D8).

### AD-6 — `tabGroups.ts` singleton → Map, tests pehle

`extensionGroupId: number | undefined` → `Map<number, number>` (windowId → groupId), plus
alag `mcpGroupId` (B7). `chrome.storage.session` shape badal rahi hai, is liye migration:
purani numeric value milne par usay `Map` mein daalne ki koshish na karein — simply
discard (session-scoped hai, browser restart par khatam ho jaati hai). **Is file ke
tests refactor se PEHLE likhe jayenge** (Risk R3).

### AD-7 — MCP target chain

`mcp-server` schema mein `target_tab_id` / `target_window_id` (naye optional fields,
maujooda `manage_tabs.tab_id` untouched) → bridge `POST /execute` body → `{t:'cmd', …, target}`
frame → `Executor = (action, target?) => …` → `mcpExecutor` → `getEffectiveTabId`.
Relay ek hi extension socket rakhta hai — wo design theek hai (ek profile = ek target).

### AD-8 — `fileIngest.ts` mein `pdfjs-dist` lazy

`await import('pdfjs-dist')` sirf jab PDF actually aaye. Worker
`import workerUrl from 'pdfjs-dist/build/pdf.worker.mjs?url'` — extension origin se load,
`script-src 'self'` ke andar, manifest CSP change ki zaroorat nahi (NFR-004).

### AD-9 — Duplicate `ComputerAction` khatam

`background.ts:543-572` ka local interface hata kar `types.ts` wala extend hoga
(`field_values`, `media_files`, `validation_rules`, `prefill_data`, plus naya `tabId`,
`depth`, `onlyErrors`, `clear`, `pattern`, `urlPattern`, `limit`). Ek source of truth
warna `tabId` do jagah add karna paRega aur drift hoga.

## 3. Work partition (parallel-safe)

Wave 0 aur Wave 2 main thread par (mere paas), Wave 1 parallel agents par. Partition
**file-disjoint** hai — koi do agent ek file nahi chhoote.

| Wave | Owner | Files | Requirements |
|---|---|---|---|
| 0 | main | [types.ts](../../src/lib/types.ts) (saare naye types + settings), [contracts/](contracts/) | shared foundation |
| 1-P1 | agent | [background.ts](../../src/background.ts), [tabGroups.ts](../../src/lib/tabGroups.ts), [manifest.json](../../manifest.json), new `src/lib/tabContext.ts`, `src/lib/screenshot.ts` | A1 A2 A3 A4 A6 B2 B5 B7 G3 D12 |
| 1-P2 | agent | [store.ts](../../src/sidepanel/store.ts), [storage.ts](../../src/lib/storage.ts), [openai-compat.ts](../../src/lib/openai-compat.ts), new `src/lib/contextMeter.ts` | A5 A7 F2 F6-adapter G1 B10 D6 D7 D8 D9 |
| 1-P3 | agent | [MessageInput.tsx](../../src/sidepanel/components/MessageInput.tsx), [Message.tsx](../../src/sidepanel/components/Message.tsx), [Header.tsx](../../src/sidepanel/components/Header.tsx), [sidepanel.css](../../src/sidepanel/sidepanel.css), new `src/lib/fileIngest.ts` | F1 F3 F4 F5 F6-UI |
| 1-P4 | agent | [mcp-server/src/tools/browser.ts](../../mcp-server/src/tools/browser.ts), [bridge/server.mjs](../../bridge/server.mjs), [mcpBridge.ts](../../src/mcpBridge.ts) | G2 B2-surface B8-MCP D11 |
| 1-P5 | agent | new `src/lib/permissions.ts` `plans.ts` `shortcuts.ts` `scheduler.ts`, [SettingsPanel.tsx](../../src/sidepanel/components/SettingsPanel.tsx), [options/App.tsx](../../src/options/App.tsx) | B3 B4 B8 B9 + naye toggles |
| 2 | main | background.ts + store.ts wiring for P5 libs; [tools.ts](../../src/lib/tools.ts) tool schema | integration |
| 3 | main | tests, gates, cleanup, [CLAUDE.md](../../CLAUDE.md) fix (D13), README, version bump, commit | NFR-001..005 |

Wave 1 mein `tools.ts` **koi nahi** chhoota — wahan tamaam naye tool schemas main thread
Wave 2 mein ek saath add karega, warna paanch agents ek hi enum par larenge.

## 4. Risks aur mitigation

| # | Risk | Mitigation |
|---|---|---|
| R1 | `store.test.ts:711-750` request body ke `system` string par assert karta hai — prompt edit tests toRega | P2 ko explicitly bataya jaye: `BOSS MODE` prefix aur `bossMode: true` payload na chheRein; naya prompt text sirf append ho |
| R2 | `onChanged` merge + live streaming race — panel apne hi write par echo paayega | Streaming conversation ko merge se explicitly exclude; origin guard (`isStreaming` + `activeConversationId`) |
| R3 | `tabGroups.ts` singleton → Map sab se risky (11 exports, session shape badal rahi) | Refactor se pehle us file ke tests likhein; session ki purani value discard karein, migrate na karein |
| R4 | `pdfjs-dist` bundle ~1 MB | Lazy `import()`; verify `dist/background.js` size na baRhe |
| R5 | Video frames token-heavy | `videoFrameCount` default 6; `compressForApi` ka `CTX_MAX_SCREENSHOTS` purane rounds se khud drop kar dega |
| R6 | `chrome.debugger` + `DOM.setFileInputFiles` par CSP/permission edge cases | `DataTransfer` path fallback rahega (FR-041) |
| R7 | Manifest mein naye permissions Chrome Web Store review trigger karte hain | `nativeMessaging`/`alarms`/`notifications` ki wajah README mein likhi jaye |
| R8 | 5 agents ek saath → merge conflicts | File-disjoint partition (§3); `tools.ts` aur `types.ts` sirf main thread par |

## 5. Verification strategy

```
npm run type-check
npm run test
npm run build
```

Naye unit tests (vitest, `store.test.ts` ke pattern par):

- `tabContext.test.ts` — `getEffectiveTabId` ki teen-tier fallback; invalid id; group se bahar id.
- `screenshot.test.ts` — quality ladder cap ke andar aata hai; ladder khatam hone par text error.
- `contextMeter.test.ts` — `fromUsage` cache tokens jorta hai; `estimateMessages` image = 1600.
- `fileIngest.test.ts` — text → text block; unknown MIME → `unsupported`; `visionSupported:false` par video reject; per-file char cap.
- `storage.test.ts` — do concurrent stale writers, dono conversations bachein (D6).
- `permissions.test.ts` — `allow_site` dobara nahi poochta; `session_only` durable store mein nahi jaata; revoke kaam kare.
- `commands.test.ts` — `parseSlash` / `matchCommands` / `resolveThinkingArg`.
- `tabGroups.test.ts` — per-window Map, MCP group alag, `clearExtensionGroup` sirf apna window saaf kare.
- `store.test.ts` (add) — `retryLast`, `compactConversation`, token-threshold trigger, `onChanged` merge streaming ko na chhue.

Manual checklist [spec.md](spec.md#acceptance-criteria) ke 13 acceptance criteria hain.

## 6. Deliverables

- [tasks.md](tasks.md) — numbered TODO list (Phase 4, implementation se pehle)
- [research.md](research.md) — Phase 0 design decisions (decision / rationale / alternatives)
- [data-model.md](data-model.md) — entities, storage keys, state transitions
- [quickstart.md](quickstart.md) — 13 acceptance criteria ke runnable verification steps
- [traceability.md](traceability.md) — FR-001..FR-070 → implementation → test matrix
- [contracts/tabContext.md](contracts/tabContext.md), [contracts/mcp-target.md](contracts/mcp-target.md), [contracts/permissions.md](contracts/permissions.md)
- Implementation per §3
- README "What's New" + version 3.10.0 + rebuilt `dist/`
