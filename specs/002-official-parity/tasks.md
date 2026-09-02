# Tasks 002 — Official-Parity Agentic Browser Control

**Spec**: [spec.md](spec.md) · **Plan**: [plan.md](plan.md) · **Constitution**: v1.0.0

Tarteeb ma'ni rakhti hai. `[P]` = same wave ke doosre `[P]` tasks ke saath parallel
chal sakta hai (file-disjoint). Har task ka apna verify step hai; wave ke aakhir mein
`npm run type-check` chalta hai.

Legend: **F** = files touched · **V** = verify

---

## Wave 0 — Shared foundation (main thread, sequential)

Wave 1 ka koi bhi agent shuru nahi hoga jab tak Wave 0 green na ho — paanchon partitions
in types par depend karte hain.

- [x] **T001** `AnthropicStreamEvent` ka `message_delta` member widen karein:
  `usage?: { input_tokens?, output_tokens?, cache_creation_input_tokens?, cache_read_input_tokens? }`.
  Union closed hai is liye A5 iske baghair compile nahi hogi (D8).
  **F** [types.ts:71-83](../../src/lib/types.ts#L71-L83) · **V** `npm run type-check`

- [x] **T002** `ComputerAction` ([types.ts:314](../../src/lib/types.ts#L314)) ko poora
  superset banayein: `target_tab_id?`, `target_window_id?`, `depth?`, `onlyErrors?`,
  `clear?`, `pattern?`, `urlPattern?`, `limit?`, plus wo 4 batch fields jo sirf
  `background.ts` ke local copy mein hain (`field_values`, `media_files`,
  `validation_rules`, `prefill_data`, `form_fields`). Yeh T016 ke duplicate-removal ki
  pre-condition hai (D12).
  **F** [types.ts](../../src/lib/types.ts) · **V** `npm run type-check`

- [x] **T003** `TabSummary` + `TabContext` interfaces add karein, bilkul
  [contracts/tabContext.md](contracts/tabContext.md) §1 ke mutabiq.
  **F** [types.ts](../../src/lib/types.ts) · **V** `npm run type-check`

- [x] **T004** `AppSettings` mein 3 naye fields: `planMode: PlanMode` (default `'ask'`),
  `compactionMode: 'digest' | 'model'` (default `'digest'`), `nativeMessagingEnabled:
  boolean` (default `false`). `DEFAULT_SETTINGS` bhi update karein. Grants/shortcuts/
  schedules **`AppSettings` mein nahi** — apni storage keys mein
  ([contracts/permissions.md](contracts/permissions.md) §5).
  **F** [types.ts](../../src/lib/types.ts) · **V** `npm run type-check`; `npm run test`
  (baseline 204 pass rehne chahiye)

---

## Wave 1 — Five file-disjoint partitions (parallel agents)

Paanch partitions ek saath chal sakti hain. **Koi bhi partition
[types.ts](../../src/lib/types.ts) ya [tools.ts](../../src/lib/tools.ts) ko nahi
chhoote** — pehli Wave 0 ki milkiyat hai, doosri Wave 2 ki (R8).

### Partition 1-P1 — Background, tabs, screenshot (A1 A2 A3 A4 A6 B2 B5 B7 G3 D12)

**Owned files**: [background.ts](../../src/background.ts),
[tabGroups.ts](../../src/lib/tabGroups.ts), [manifest.json](../../manifest.json),
new `src/lib/tabContext.ts`, new `src/lib/screenshot.ts`

- [x] **T010** `src/lib/tabGroups.test.ts` likhein — **refactor se PEHLE** (R3): maujooda
  11 exports ka behaviour capture karein (`ensureExtensionGroup`,
  `isExtensionTrackedGroup`, `isTabInExtensionGroup`, `clearExtensionGroup`, per-task
  group helpers). `chrome.tabGroups`/`chrome.tabs`/`chrome.storage.session` mock honge.
  **F** new `src/lib/tabGroups.test.ts` · **V** `npm run test` — naye tests green,
  refactor se pehle baseline

- [x] **T011** `extensionGroupId: number | undefined` → `Map<number, number>`
  (windowId → groupId), plus alag `mcpGroupId` (B7 — `Claude (MCP)` group).
  `chrome.storage.session` mein array-of-pairs ki soorat mein persist; **purani numeric
  value milne par discard karein, migrate na karein** (session-scoped hai, AD-6).
  `isExtensionTrackedGroup` ko MCP group bhi tracked maane.
  **F** [tabGroups.ts](../../src/lib/tabGroups.ts) · **V** `npm run test` — T010 ke tests
  bina badle pass hon (per-window assertions add karein)

- [x] **T012** `src/lib/tabContext.ts` banayein: `getEffectiveTabId(requested, windowId,
  deps)` teen-tier resolution + `buildTabContext(...)` jo `TabSummary[]` scope karta hai
  (`groupConfinement` par mabni), `title` 80 / `url` 200 truncate.
  [contracts/tabContext.md](contracts/tabContext.md) §3-§4 exact contract hai.
  `getWebTabId` ko **wrap** karta hai (`deps.fallback`), replace nahi (AD-2).
  **F** new `src/lib/tabContext.ts` · **V** `npm run type-check`

- [x] **T013** `src/lib/tabContext.test.ts`: valid requested id → wohi; non-existent id →
  fallback + `note`; `chrome://` id → fallback + `note`; confinement on + group se bahar →
  fallback + `note`; sirf `windowId` → us window ka active tab; kuch na ho → `deps.fallback`
  exactly once. Silent wrong-tab ka koi case pass nahi hona chahiye (FR-007).
  **F** new `src/lib/tabContext.test.ts` · **V** `npm run test`

- [x] **T014** `src/lib/screenshot.ts`: pure `budgetFor(width, height)`
  (`pxPerToken 28`, `maxTargetPx 1568`, `maxTargetTokens 1568`) aur
  `chooseQuality(base64Length)` JPEG ladder `0.85 → 0.1` step `0.05`, cap
  `MAX_BASE64_CHARS = 1_398_100`; plus `captureBudgeted(tabId, deps)` jahan
  `deps = { cdp, captureVisibleTab }` — chrome API inject hoti hai, import nahi (AD-3).
  **F** new `src/lib/screenshot.ts` · **V** `npm run type-check`

- [x] **T015** `src/lib/screenshot.test.ts`: ladder cap ke andar utarta hai; ladder khatam
  hone par text error (image nahi); `budgetFor` 1568 px se ooper scale-down deta hai.
  **F** new `src/lib/screenshot.test.ts` · **V** `npm run test`

- [x] **T016** `background.ts:543-572` ka duplicate local `ComputerAction` interface
  **delete** karein aur `types.ts` se import karein (D12). Yeh sab se pehla background
  change hai — baqi tamaam P1 tasks isi type par likhe jayenge.
  **F** [background.ts:543-572](../../src/background.ts#L543-L572) · **V** `npm run type-check`

- [x] **T017** `handleComputerUse` mein `const tabId = await getWebTabId(windowId)`
  ([background.ts:648](../../src/background.ts#L648)) ko
  `getEffectiveTabId(action.target_tab_id, windowId, { fallback: getWebTabId })` se badlein.
  Resolved id + `note` local scope mein rakhein; resolved id `ExecutionJournal.activeTabId`
  mein likhein (FR-008). Confinement gate (653-657) ab agent-chosen tab par lagega — usay
  waisa hi rakhein, sirf naye `tabId` par.
  **F** [background.ts](../../src/background.ts) · **V** `npm run type-check`

- [x] **T018** `withTabContext(results, ctx)` wrapper likhein aur `handleComputerUse` ke
  **har** `return` par lagayein — siwaye `web_search`, `web_fetch`, `discover_site`,
  `sitemap_urls` ke (FR-004). Default case
  ([background.ts:1434](../../src/background.ts#L1434)) bhi shaamil.
  Maujooda blocks bilkul na badlein — sirf aakhir mein ek text block (AD-1).
  **F** [background.ts](../../src/background.ts) · **V** `npm run test` — 204 baseline pass;
  manually `read_page` ka result JSON parse karke `tabContext` key confirm karein

- [x] **T019** D1 fix: `const mcpExecutor = (action: ComputerAction) =>
  handleComputerUse(action, action.target_window_id);`
  ([contracts/mcp-target.md](contracts/mcp-target.md) §3). Bridge/`mcpBridge` protocol
  **unchanged** — target action object ke andar safar karta hai.
  **F** [background.ts:1628](../../src/background.ts#L1628) · **V** `npm run type-check`

- [x] **T020** G3/D2: `chrome.tabs.onActivated` listener `activeInfo.windowId` ko
  `evaluateConfinement(windowId)` mein pass kare; `evaluateConfinement` `lastFocusedWindow`
  ke bajaye diye gaye `windowId` par query kare (fallback wahi purana jab `windowId`
  undefined ho). Per-window group Map (T011) ke against check.
  **F** [background.ts:170-196](../../src/background.ts#L170-L196) · **V** `npm run test`
  (`store.test.ts:916` confinement tests pass rehne chahiye)

- [x] **T021** A3: `screenshot` branch ko `captureBudgeted` par shift karein — pehle
  `captureVisibleTab`, phir CDP no-clip fallback (3.9.6 ka fix barqarar rahe), aur dono ke
  ooper quality ladder + size cap. Ladder exhaust ho to `is_error` text.
  **F** [background.ts](../../src/background.ts), [screenshot.ts](../../src/lib/screenshot.ts)
  · **V** `npm run test`

- [x] **T022** A4: har action se **pehle** visual indicator hide + 50 ms wait, action ke
  ~100 ms baad restore. Sirf un branches par jahan pixel/screenshot involved hai (click,
  drag, key, screenshot, read_page_state) — `web_*` par nahi.
  **F** [background.ts](../../src/background.ts) · **V** manual: screenshot mein highlight
  ring nahi aani chahiye

- [x] **T023** A6: `read_page` / `read_page_state` ke chaar hardcoded call sites
  ([background.ts:1062](../../src/background.ts#L1062),
  [1116](../../src/background.ts#L1116), [1204](../../src/background.ts#L1204),
  [pageText.ts:40](../../src/lib/pageText.ts#L40)) mein `15` ko
  `action.depth ?? 15` karein. **`accessibility-tree.js` ko chhoona nahi** — depth wahan
  pehle se implemented hai. Saath hi MAIN-world throw par
  `Viewport: undefinedxundefined` literal na nikle — guard add karein
  ([background.ts:1066-1068](../../src/background.ts#L1066-L1068)).
  **F** [background.ts](../../src/background.ts), [pageText.ts](../../src/lib/pageText.ts)
  · **V** `npm run type-check`; manual `depth: 3` par chhota tree

- [x] **T024** B2: do naye actions `read_console_messages` aur `read_network_requests`.
  Dono `ensureDebugger` + `enableLogNetworkDomains` khud call karein (aaj yeh sirf
  [background.ts:1192-1193](../../src/background.ts#L1192-L1193) par hota hai, warna
  khaali result aayega). `drainErrors`
  ([background.ts:441-447](../../src/background.ts#L441-L447)) **destructive** hai — ek
  non-destructive `peekErrors(tabId, { limit, pattern, onlyErrors })` add karein aur
  `clear: true` par hi drain karein. `read_page_state` ka maujooda drain
  ([1209](../../src/background.ts#L1209)) waisa hi rahe.
  **F** [background.ts](../../src/background.ts) · **V** `npm run type-check`; manual: ek
  page par error throw karke dono tools se read karein, dobara read par bhi mile

- [x] **T025** FR-068: naya action `list_tabs` — `chrome.tabs.query({})`, har tab ka
  `{ id, title, url, windowId, groupId, active, inClaudeGroup }`. `tabs_context`
  ([background.ts:1143-1187](../../src/background.ts#L1143-L1187)) ka result-shaping code
  reuse karein, usay badlein nahi. Naya `kind` **nahi** banega
  ([contracts/mcp-target.md](contracts/mcp-target.md) §5).
  **F** [background.ts](../../src/background.ts) · **V** `npm run type-check`

- [x] **T026** B5: file upload ko CDP `DOM.enable` + `DOM.setFileInputFiles` par shift
  karein, maujooda `DataTransfer` path ko fallback rakhein (FR-041/R6). Error taxonomy
  A8: `no_file_input`, `file_too_large`, `unsupported_type`, `cdp_unavailable` — har ek
  actionable text ke saath.
  **F** [background.ts](../../src/background.ts) · **V** manual: ek `<input type=file>`
  page par upload; CDP band karke fallback path bhi

- [x] **T027** B7: MCP se aaye tabs ke liye alag `Claude (MCP)` group (T011 ka
  `mcpGroupId`) — `mcpExecutor` path par tab-open hone par usi group mein daalein.
  Confinement usay tracked maane taake panel band na ho.
  **F** [background.ts](../../src/background.ts),
  [tabGroups.ts](../../src/lib/tabGroups.ts) · **V** `npm run test`

- [x] **T028** `manifest.json` mein `alarms` + `notifications` permissions (B9) aur
  `nativeMessaging` (B6). Version yahan **nahi** badlega — wo T095 par.
  **F** [manifest.json](../../manifest.json) · **V** `npm run build` → `dist/manifest.json`
  mein teeno maujood

### Partition 1-P2 — Store, storage, adapter, context meter (A5 A7 F2 F6-adapter G1 B10 D6 D7 D8 D9)

**Owned files**: [store.ts](../../src/sidepanel/store.ts),
[storage.ts](../../src/lib/storage.ts), [openai-compat.ts](../../src/lib/openai-compat.ts),
new `src/lib/contextMeter.ts`

> R1: `store.test.ts:711-750` request body ke `system` string aur `bossMode: true` par
> assert karta hai. `BOSS MODE` prefix **na chheRein** — naya prompt text sirf append ho.

- [x] **T030** `src/lib/storage.test.ts`: do concurrent stale writers — A aur B dono
  purani snapshot se `upsertConversation` karein, **dono** conversations bachni chahiye
  (D6). `removeConversation` sirf apni id hataye. Yeh test refactor se pehle red hoga —
  yehi maqsood hai.
  **F** new `src/lib/storage.test.ts` · **V** `npm run test`

- [x] **T031** D6: store ke chaar destructive call sites
  ([store.ts:597](../../src/sidepanel/store.ts#L597),
  [606](../../src/sidepanel/store.ts#L606),
  [1454](../../src/sidepanel/store.ts#L1454),
  [1476](../../src/sidepanel/store.ts#L1476)) ko maujooda `upsertConversation` /
  `removeConversation` ([storage.ts:124-135](../../src/lib/storage.ts#L124-L135)) par
  shift karein — yeh helpers likhe hue hain magar **koi call site nahi**.
  `saveConversations` export barqarar rahe (options page + purane tests).
  **F** [store.ts](../../src/sidepanel/store.ts) · **V** `npm run test` (T030 green)

- [x] **T032** D7/G1: `init()` ([store.ts:532](../../src/sidepanel/store.ts#L532)) ke aakhir
  mein `chrome.storage.onChanged` listener — `area === 'local' && changes.conversations` par
  incoming array ko in-memory copy mein merge karein (`updatedAt` newer wins). **Streaming
  conversation exclude**: agar `isStreaming && conv.id === activeConversationId` to us ek
  conversation ko chhodein (R2).
  **F** [store.ts](../../src/sidepanel/store.ts) · **V** `npm run test` + naya test:
  streaming ke dauran incoming change active conv ko na badle

- [x] **T033** A5: `src/lib/contextMeter.ts` — `fromUsage(usage)` jahan
  `inputTokens = input_tokens + cache_creation_input_tokens + cache_read_input_tokens`, aur
  `estimateMessages(messages)` jahan image = 1600 flat. Plus `levelFor(used, window)`:
  `window − 20_000` par `warn`, `window − 10_000` par `error`. Store `Math.max` **na le** —
  provider value maujood ho to wohi authoritative (AD-5). `estimateTokens`
  ([tokenOptimizer.ts:75](../../src/lib/tokenOptimizer.ts#L75)) yahan se live hoga (D9).
  **F** new `src/lib/contextMeter.ts` · **V** `npm run type-check`

- [x] **T034** `src/lib/contextMeter.test.ts`: `fromUsage` cache tokens jorta hai;
  `estimateMessages` image = 1600; `levelFor` teen thresholds.
  **F** new `src/lib/contextMeter.test.ts` · **V** `npm run test`

- [x] **T035** D8: SSE loop mein `message_delta.usage` paRhein
  ([store.ts:1095-1096](../../src/sidepanel/store.ts#L1095-L1096)) aur store state
  `contextUsed` / `contextLimit` / `lastUsage` set karein. `contextLimit` =
  `resolveContextWindow(settings.provider)`
  ([openai-compat.ts:864](../../src/lib/openai-compat.ts#L864)). Streaming path mein
  provider `input_tokens: 0` bhejta hai
  ([openai-compat.ts:463](../../src/lib/openai-compat.ts#L463)) — us soorat mein
  `estimateMessages` fallback.
  **F** [store.ts](../../src/sidepanel/store.ts) · **V** `npm run test`

- [x] **T036** F2: `compactConversation()` action — `summarizeDropped`
  ([store.ts:183](../../src/sidepanel/store.ts#L183)) ko **stored** conversation par
  chalayein, aakhri `CTX_ALWAYS_KEEP` (6) messages intact, digest ek marker message ki
  soorat mein, phir `upsertConversation`. Auto-trigger: `settings.autoCompact` on aur
  `contextUsed > contextLimit * settings.compactThreshold`.
  **F** [store.ts](../../src/sidepanel/store.ts) · **V** naya test: compaction ke baad 6
  messages + digest maujood; threshold par khud chale

- [x] **T037** F1-store: `retryLast()` — aakhri assistant message aur uske baad ke
  tool_result messages hataayein, aakhri user content dobara `sendMessage` par bhejein
  (`patchConversation` helper maujood hai). Plus `runCommand(name, args)` dispatcher jo
  [commands.ts](../../src/sidepanel/commands.ts) ke 7 commands handle kare (wo file likhi
  hui hai, **wired nahi**).
  **F** [store.ts](../../src/sidepanel/store.ts) · **V** naya test: `retryLast` trailing
  tool_results hataata hai aur user content dobara bhejta hai

- [x] **T038** A7: `turn_answer_start` — jab pehla non-thinking text block shuru ho to
  state flag set karein taake UI "planning" se "answering" par switch kar sake, aur
  system prompt ka contract T084 mein add hoga. Sirf bookkeeping, koi API change nahi.
  **F** [store.ts](../../src/sidepanel/store.ts) · **V** `npm run type-check`

- [x] **T039** B10: `settings.compactionMode === 'model'` par ek extra non-streaming
  request se summary maangein, warna maujooda deterministic `summarizeDropped`. Failure par
  **hamesha** digest par fallback — compaction kabhi turn fail na kare.
  **F** [store.ts](../../src/sidepanel/store.ts) · **V** naya test: model mode fail hone
  par digest istemaal hota hai

- [x] **T040** F6-adapter: OpenAI-compat providers ka `reasoning_content` / `reasoning`
  delta proper `thinking` block par map karein
  ([openai-compat.ts:371](../../src/lib/openai-compat.ts#L371)), taake `showThinking`
  switch har provider par asar kare — sirf Anthropic passthrough par nahi.
  `toolCallPolyfill.ts:80` ka `<thinking>` strip barqarar rahe.
  **F** [openai-compat.ts](../../src/lib/openai-compat.ts) · **V** `npm run test`

- [x] **T041** `store.test.ts` mein additions: `retryLast`, `compactConversation`,
  token-threshold auto-trigger, `onChanged` merge streaming ko na chhue, `fromUsage` se
  meter update. Baseline 204 tests **na toRein** (R1).
  **F** [store.test.ts](../../src/sidepanel/store.test.ts) · **V** `npm run test`

### Partition 1-P3 — UI: input, message, header, CSS, file ingest (F1 F3 F4 F5 F6-UI)

**Owned files**: [MessageInput.tsx](../../src/sidepanel/components/MessageInput.tsx),
[Message.tsx](../../src/sidepanel/components/Message.tsx),
[Header.tsx](../../src/sidepanel/components/Header.tsx),
[sidepanel.css](../../src/sidepanel/sidepanel.css), new `src/lib/fileIngest.ts`

- [x] **T050** `src/lib/fileIngest.ts`: `ingestFile(file, { visionSupported, maxFrames })
  → IngestedFile { name, kind, blocks, note? }`. text/md/csv/json/code → `file.text()` per-file
  ~40k char cap; PDF → lazy `await import('pdfjs-dist')` + `?url` worker (AD-8, R4); images →
  `fileToImageBlock` ko [MessageInput.tsx:43-54](../../src/sidepanel/components/MessageInput.tsx#L43-L54)
  se **move** karein; video → `<video>` + `OffscreenCanvas`, `maxFrames` default 6 + timestamps
  text block; warna `kind:'unsupported'` + saaf `note` (chup-chaap discard **mana**).
  **F** new `src/lib/fileIngest.ts` · **V** `npm run type-check`

- [x] **T051** `src/lib/fileIngest.test.ts`: text → text block; unknown MIME →
  `unsupported`; `visionSupported:false` par video reject; per-file char cap lagta hai.
  **F** new `src/lib/fileIngest.test.ts` · **V** `npm run test`

- [x] **T052** F4-UI: `accept="image/*"`
  ([MessageInput.tsx:245](../../src/sidepanel/components/MessageInput.tsx#L245)) hataayein
  aur `handleFileSelect`
  ([173-181](../../src/sidepanel/components/MessageInput.tsx#L173-L181)) ka
  `f.type.startsWith('image/')` filter khatam karke `ingestFile` par bhejein. Chip mein
  kind + size; `unsupported` par warning styling; bade files par spinner. `handlePaste` bhi
  isi raste par.
  **F** [MessageInput.tsx](../../src/sidepanel/components/MessageInput.tsx) · **V**
  `npm run type-check`; manual: PDF + MD + PNG + MP4 + `.exe` ek saath

- [x] **T053** F1-UI: slash popover — `text` `/` se shuru ho to `matchCommands()` se list;
  ArrowUp/ArrowDown navigate, Tab/Enter select, Escape band. `send()`
  ([138-153](../../src/sidepanel/components/MessageInput.tsx#L138-L153)) mein pehle
  `parseSlash(trimmed)` — command mile to `runCommand` (T037), warna `sendMessage`.
  **`.input-area` par `position: relative` nahi hai** ([sidepanel.css:154](../../src/sidepanel/sidepanel.css#L154))
  — T056 mein add hoga, popover usi ka anchor hai.
  **F** [MessageInput.tsx](../../src/sidepanel/components/MessageInput.tsx) · **V** manual:
  `/` par popover, `/retry` chale, `/usr/bin` normal message ki tarah jaye

- [x] **T054** F5: `handleKeyDown`
  ([155-160](../../src/sidepanel/components/MessageInput.tsx#L155-L160)) mein ArrowUp/
  ArrowDown history — sirf jab caret pehli/aakhri line par ho, warna multi-line editing
  toot jayegi. `useRef<string[]>` + index, cap 50, consecutive duplicates skip,
  `chrome.storage.local` key `inputHistory` mein persist. **Popover khula ho to ArrowUp
  popover navigate kare, history nahi.** Escape par draft restore + index reset.
  **F** [MessageInput.tsx](../../src/sidepanel/components/MessageInput.tsx) · **V** manual:
  khaali composer mein ArrowUp; multi-line ke beech caret move; panel reopen ke baad history

- [x] **T055** Message.tsx: (a) retry icon button `msg-copy` ke saath usi `.msg-meta` row
  mein ([163](../../src/sidepanel/components/Message.tsx#L163)), streaming par disabled,
  sirf aakhri assistant message par — **`isLast` prop Chat.tsx se aayega**; (b) thinking
  gate: `settings.showThinking === false` par `null`, warna `<details open={thinkingExpanded}>`
  ([116-123](../../src/sidepanel/components/Message.tsx#L116-L123)) aur wahan ka
  `className="thinking-block summary"` bug theek karein; (c) compaction marker message ko
  muted divider ki tarah render karein. **Message.tsx `useStore` import nahi karta** — ya
  import add karein ya props se lein.
  **F** [Message.tsx](../../src/sidepanel/components/Message.tsx),
  [Chat.tsx](../../src/sidepanel/components/Chat.tsx) (sirf `isLast` prop) · **V** manual

- [x] **T056** F3 + CSS: Header.tsx ke `header-provider` span
  ([135](../../src/sidepanel/components/Header.tsx#L135)) ke baad context chip
  `12.4k / 128k` + thin progress bar; `> compactThreshold` amber, `> 0.9` red; click par
  `/compact`. CSS mein: `.input-area { position: relative }`, popover, chips, marker,
  meter — aur **`.app.boss-on` overrides** ([sidepanel.css:377-380](../../src/sidepanel/sidepanel.css#L377-L380))
  warna boss mode mein naye elements bhadke hue lagenge. Ghayab rules
  `settings-input`, `confinement-badge`, `field-hint` bhi add karein.
  **F** [Header.tsx](../../src/sidepanel/components/Header.tsx),
  [sidepanel.css](../../src/sidepanel/sidepanel.css) · **V** manual: dono themes + boss mode

### Partition 1-P4 — MCP surface (G2 B2-surface B8-MCP D11)

**Owned files**: [mcp-server/src/tools/browser.ts](../../mcp-server/src/tools/browser.ts),
[mcpBridge.ts](../../src/mcpBridge.ts)

> [contracts/mcp-target.md](contracts/mcp-target.md) §1: **`bridge/server.mjs` mein zero
> change** — `POST /execute` action ke fields ke liye transparent hai. Naya `kind`
> **kabhi nahi** (warna [mcpBridge.ts:122](../../src/mcpBridge.ts#L122) reject karega).

- [x] **T060** `actionFields` ([browser.ts:184-206](../../mcp-server/src/tools/browser.ts#L184-L206))
  mein teen naye optional fields — `target_tab_id`, `target_window_id`, `depth` — exact
  `describe()` text [contracts/mcp-target.md](contracts/mcp-target.md) §4 se. Maujooda
  `tab_id` (line 201) **na chheRein**, wo `manage_tabs` ka operand hai. `browser-execute`
  (281) aur `browser-test` steps (362) dono ko automatically mil jayenge.
  **F** [browser.ts](../../mcp-server/src/tools/browser.ts) · **V**
  `cd mcp-server && npm run build`

- [x] **T061** Naya tool `browser-list-tabs` — `browser-diagnostics` (320-349) template par;
  action `list_tabs` (T025) call karta hai. `mcp-server/src/index.ts` **edit nahi hoga**,
  registration loop khud utha leta hai ([index.ts:28-30](../../mcp-server/src/index.ts#L28-L30)).
  **F** [browser.ts](../../mcp-server/src/tools/browser.ts) · **V** `npm run build` +
  `browser-list-tabs` tool list mein aaye

- [x] **T062** B2-surface: `browser-console` aur `browser-network` tools — `onlyErrors`,
  `clear`, `pattern`, `limit` args T024 ke actions par. `ACTIONS` array mein 5 missing
  actions (computer-use.ts enum ke muqable) bhi add karein taake drift khatam ho.
  **F** [browser.ts](../../mcp-server/src/tools/browser.ts) · **V** `npm run build`

- [x] **T063** `parseResult` ([browser.ts:111-156](../../mcp-server/src/tools/browser.ts#L111-L156))
  mein trailing `tabContext` block pehchanein aur structured field banayein. **Maujooda
  regex-over-prose recovery na toRein** — background.ts:1217/1220 ke exact strings par
  depend karta hai. `filter` ko `z.string()` se enum (`interactive|all`) par tight karein
  (computer-use.ts:156-160 se match).
  **F** [browser.ts](../../mcp-server/src/tools/browser.ts) · **V** `npm run build`

- [x] **T064** D11: `mcpBridge.ts` mein sirf itna confirm/fix karein ke `Executor` type
  widened `ComputerAction` ke saath compile karta hai — protocol frame
  ([31-36](../../src/mcpBridge.ts#L31-L36)) **unchanged**.
  **F** [mcpBridge.ts](../../src/mcpBridge.ts) · **V** `npm run type-check`

### Partition 1-P5 — Permissions, plans, shortcuts, scheduler + settings UI (B3 B4 B8 B9)

**Owned files**: new `src/lib/permissions.ts`, `plans.ts`, `shortcuts.ts`, `scheduler.ts`,
[SettingsPanel.tsx](../../src/sidepanel/components/SettingsPanel.tsx),
[options/App.tsx](../../src/options/App.tsx)

> Chaar libs sirf `chrome.storage` par depend karengi aur pure decision functions export
> karengi (AD-4). Background/store wiring **Wave 2** mein hai, yahan nahi.

- [x] **T070** `src/lib/permissions.ts` — [contracts/permissions.md](contracts/permissions.md)
  §1 exact: `PermissionDecision`, `Grant`, `GrantStore`, pure `decide(store, ctx)`,
  plus `loadGrants` / `recordDecision` / `revoke` / `listGrants`.
  `allow_once` kuch persist na kare; `session_only` durable store mein **kabhi nahi**.
  Denial ka natija `{ type:'permission_required', tool, url, toolUseId }` — throw nahi.
  **F** new `src/lib/permissions.ts` · **V** `npm run type-check`

- [x] **T071** `src/lib/permissions.test.ts`: `allow_site` dobara nahi poochta;
  `allow_all_chats` doosri conversation mein bhi chalta hai; `session_only` durable mein
  nahi jaata (FR-037); `revoke` kaam karta hai; subdomain **alag** treat hota hai.
  **F** new `src/lib/permissions.test.ts` · **V** `npm run test`

- [x] **T072** `src/lib/plans.ts` — `PlanMode`, `PlanStep`, `Plan`, `update_plan` ke liye
  store/approve/reject helpers. Reject par structured tool result
  `{"plan_rejected":true,"reason":"…"}` (crash nahi, FR-033). Approve par
  `setTurnApprovedDomains(plan.domains)`.
  **F** new `src/lib/plans.ts` + `src/lib/plans.test.ts` · **V** `npm run test`

- [x] **T073** `src/lib/shortcuts.ts` — `Shortcut`, `chrome.storage.local` key `shortcuts`,
  `listShortcuts` / `saveShortcut` / `deleteShortcut`, aur
  `asSlashCommands(shortcuts): SlashCommand[]`. Built-in commands collision **jeetenge**;
  colliding shortcut `/s:<name>` ki soorat mein (FR-048).
  **F** new `src/lib/shortcuts.ts` + `src/lib/shortcuts.test.ts` · **V** `npm run test`

- [x] **T074** `src/lib/scheduler.ts` — `Cadence`, `ScheduledTask`, `TaskRunLog`, aur pure
  `nextRun(cadence, from)`. `once` → `null`. `monthly`/`annually` ke liye
  `periodInMinutes` **kaafi nahi** (mahine barabar nahi) — har run ke baad naya one-shot
  alarm. Task list `chrome.storage.local` key `scheduledTasks`, log `scheduledTaskLogs`
  aakhri 50 (FR-053).
  **F** new `src/lib/scheduler.ts` + `src/lib/scheduler.test.ts` · **V** `npm run test` —
  `nextRun` 31-din waale mahine aur leap year par sahi

- [x] **T075** `SettingsPanel.tsx` mein naya `settings-section` "Permissions & automation":
  plan mode select, granted sites + revoke, saved shortcuts + add/delete, scheduled tasks +
  enable toggle. Toggle markup `fastMode` variant
  ([420-426](../../src/sidepanel/components/SettingsPanel.tsx#L420-L426)) se copy;
  `set({ … })` se likhein (`updateSettings` immediate persist karta hai, koi Save button
  nahi). **Line 348 whitespace-only (theek 10 spaces) hai — usay `old_string` mein na
  pakRein.** Naya section 467-469 ke darmiyan.
  **F** [SettingsPanel.tsx](../../src/sidepanel/components/SettingsPanel.tsx) · **V**
  `npm run type-check`; manual: toggle karke panel reopen par value bachi rahe

- [x] **T076** `options/App.tsx` mein wahi teen naye settings toggles (`ToggleRow` helper
  166-173, maujooda rows 121-123 ke saath). Yeh file **poori inline-styled** hai aur local
  state + explicit `handleSave` use karti hai — us pattern se hatna nahi.
  **F** [options/App.tsx](../../src/options/App.tsx) · **V** `npm run type-check`

- [x] **T077** Wave 1 gate: `npm run type-check` && `npm run test` && `npm run build` —
  paanchon partitions merge hone ke baad, Wave 2 se pehle.
  **V** teeno green

---

## Wave 2 — Integration (main thread, sequential)

Yahan wo saari files hain jinhein Wave 1 mein kisi ne nahi chhoona: sab se aham
[tools.ts](../../src/lib/tools.ts) aur [computer-use.ts](../../src/lib/computer-use.ts) ka
schema — paanch agents ek hi enum par larte, is liye reserve rakha gaya.

- [x] **T080** `COMPUTER_TOOL.input_schema`
  ([computer-use.ts:110-236](../../src/lib/computer-use.ts#L110-L236)) mein naye actions
  enum mein add karein — `read_console_messages`, `read_network_requests`, `list_tabs`,
  `update_plan` — aur naye fields `target_tab_id`, `target_window_id`, `depth`,
  `onlyErrors`, `clear`, `pattern`, `urlPattern`, `limit`. `computer-use.ts` ka apna
  `ComputerAction` (6-46) `types.ts` se import kare — **teesri duplicate declaration bhi
  khatam** (D12 ka baqi hissa).
  Wave 1-P4 se do maloomat jo yahan lagti hain: (a) [mcpBridge.ts:18](../../src/mcpBridge.ts#L18)
  ab `ComputerAction`/`ComputerToolResult` `./lib/types` se leta hai, `./lib/computer-use`
  se nahi — is liye T080 plain `import` kare ya `export type` re-export, dono theek hain;
  (b) `ACTIONS` enum mein paanch batch actions (`collect_all_fields`, `fill_form_batch`,
  `upload_media`, `validate_form`, `auto_submit`) pehle se maujood hone chahiye aur unke
  operands (`field_values`, `media_files`, `form_fields`, `validation_rules`,
  `prefill_data`) schema mein zaroori hain — warna zod unhein chup-chaap strip kar deta
  hai aur `fill_form_batch` no-op ho jata hai.
  **F** [computer-use.ts](../../src/lib/computer-use.ts) · **V** `npm run type-check`

- [x] **T081** `tools.ts` ([tools.ts:8-41](../../src/lib/tools.ts#L8-L41)) — `getEnabledTools`
  mein naye tools, `executeTool` mein naye cases (`update_plan` → plans.ts,
  `shortcuts` → shortcuts.ts). Sirf ek caller hai
  ([store.ts:788](../../src/sidepanel/store.ts#L788)) — signature na badlein.
  Wave 1-P5 ka finding jo yahan lagta hai: `parseSlash`
  ([commands.ts](../../src/sidepanel/commands.ts)) ka regex `/^\/([a-z-]+)\s*([\s\S]*)$/i`
  colon match nahi karta, is liye collision wala `/s:<name>` shortcut abhi **invocable
  nahi** hai. Do options: regex mein `:` allow karein, ya typed word ko
  `resolveShortcut()` se guzarein (wo plain aur `s:` dono soortein qabool karta hai).
  **F** [tools.ts](../../src/lib/tools.ts), [commands.ts](../../src/sidepanel/commands.ts)
  · **V** `npm run type-check`

- [x] **T082** B4 wiring: `background.ts` mein tool execution se pehle
  `decide(store, ctx)` gate. `'ask'` par maujooda approval gate
  ([store.ts:1146-1203](../../src/sidepanel/store.ts#L1146-L1203)) ka resolve contract
  (`'approve'` / `'reject'` / free text) **waisa hi** rahe (FR-039); `settings.requireApproval
  === false` par per-domain grants ki zaroorat na paRe.
  **F** [background.ts](../../src/background.ts),
  [store.ts](../../src/sidepanel/store.ts) · **V** `npm run test`

- [x] **T083** B3 wiring: `planMode` teen values ka asar —
  `skip_all_permission_checks` gate bypass kare, `follow_a_plan` `update_plan` ke baghair
  action na chalne de, `ask` default. Plan approve par turn-scoped domains set hon.
  **F** [store.ts](../../src/sidepanel/store.ts) · **V** naya test per mode

- [x] **T084** B9 wiring: `chrome.alarms.onAlarm` listener background mein — task chalayein,
  `chrome.notifications.create` se natija batayein, log likhein, phir `nextRun()` se naya
  one-shot alarm. MV3 restart par alarms `chrome.alarms` mein bache rehte hain.
  **F** [background.ts](../../src/background.ts) · **V** manual: `once` task 1 min baad,
  notification aaye, task disable ho jaye

- [x] **T085** B6: `src/lib/nativeBridge.ts` — `chrome.runtime.connectNative` par optional
  transport, WebSocket bridge ke **saath** (uski jagah nahi). `settings.nativeMessagingEnabled
  === false` (default) par bilkul na chhue, taake jin users ke paas host manifest nahi wo
  affected na hon. Host manifest ka namoona + install instructions T095 ke README mein.
  **F** new `src/lib/nativeBridge.ts`, [background.ts](../../src/background.ts) · **V**
  `npm run type-check`; disabled state mein `npm run test` green

- [x] **T086** System prompt mein do lines: (a) attached documents ko knowledgebase ki tarah
  treat karo (F4 ka "analyze → plan → act" — koi naya engine nahi, prompt kaafi hai),
  (b) `turn_answer_start` ka contract (A7). **`BOSS MODE` prefix aur `bossMode: true`
  payload na chheRein** — `store.test.ts:711-750` un par assert karta hai (R1); naya text
  sirf append ho.
  **F** [store.ts](../../src/sidepanel/store.ts) · **V** `npm run test` — 711-750 pass

- [x] **T087** Wave 2 gate: `npm run type-check` && `npm run test` && `npm run build`.
  **V** teeno green

---

## Wave 3 — Analyze, verify, cleanup, release (main thread)

- [x] **T090** Cross-partition analyze: `ComputerAction` ki **teeno** declarations ka ek hi
  source (`types.ts`) confirm karein; koi naya `kind` bridge protocol mein na aaya ho;
  `accessibility-tree.js` untouched ho (`git diff --stat` par nazar); research actions par
  `tabContext` **na** lage (FR-004).
  **V** `git diff --stat` + `grep` se duplicate interface zero

- [x] **T091** `npm run type-check` — clean.
- [x] **T092** `npm run test` — 204 baseline + naye tests (tabContext, screenshot,
  contextMeter, fileIngest, storage, permissions, plans, shortcuts, scheduler, tabGroups,
  commands, store additions).
- [x] **T093** `npm run build` — `dist/` green; `dist/background.js` ka size **na baRhe**
  (pdfjs sirf side panel chunk mein aaye — R4).
  **V** build se pehle/baad `dist/background.js` bytes compare

- [x] **T094** Extra files remove karein: `.vscode/`,
  `claude-free-extension-v3.9.4.zip`, `claude-free-extension-v3.9.5.zip`,
  `mcp-server-v3.9.4.zip`, `mcp-server-v3.9.5.zip`, `mcp-server-v3.9.6.zip`,
  `debug.log` (agar ho), aur untracked `build/` (agar `dist/` ka duplicate hai).
  Reference bundle `C:\Users\Taimoor\Downloads\claude-for-chrome-main` **repo ke bahar hai
  aur read-only rahega** (Constitution VII).
  **V** `git status` saaf — sirf intended changes

- [x] **T095** D13: [CLAUDE.md](../../CLAUDE.md) ke do ghalat bayanaat theek karein —
  "CDP/debugger is not used … events are synthesized at the DOM level" (haqeeqat: manifest
  mein `debugger`, tamaam input CDP se) aur "Settings persist in `chrome.storage.sync`"
  (haqeeqat: `chrome.storage.local`, `getSettings` legacy sync copy migrate karke clear kar
  deta hai — [storage.ts:30-85](../../src/lib/storage.ts#L30-L85)). Naye modules ka source
  layout bhi update karein.
  **F** [CLAUDE.md](../../CLAUDE.md) · **V** manual read

- [x] **T096** Version 3.10.0: [package.json](../../package.json) +
  [manifest.json](../../manifest.json). `mcp-server/package.json` (1.0.0) aur
  `SERVER_VERSION` ([index.ts:23](../../mcp-server/src/index.ts#L23)) **alag versioning**
  hai — usay saath badalna zaroori nahi, magar B2/G2 ke naye tools ki wajah se 1.1.0
  karein.
  **F** [package.json](../../package.json), [manifest.json](../../manifest.json),
  `mcp-server/package.json`, [mcp-server/src/index.ts](../../mcp-server/src/index.ts) ·
  **V** `npm run build` → `dist/manifest.json` mein 3.10.0

- [x] **T097** README: "What's New in 3.10.0" — A1-A8, B2-B10, F1-F6, G1-G3 ki user-facing
  list; naye permissions (`alarms`, `notifications`, `nativeMessaging`) **kyun** chahiye
  (R7 — Web Store review isi wajah se trigger hota hai); MCP `target_tab_id` +
  `browser-list-tabs` ka usage; aur **bridge security warning** — bridge par koi auth nahi,
  `Access-Control-Allow-Origin: *`, is liye sirf trusted machine par chalayein
  ([contracts/mcp-target.md](contracts/mcp-target.md) §6, spec 003 mein token + origin
  check propose hoga).
  **F** [README.md](../../README.md) · **V** manual read

- [x] **T098** `npm run build` (final) → `dist/` commit ke saath. CI `dist/` ko
  byte-for-byte verify karta hai, is liye build **commit se pehle** aakhri step hai.
  **V** `git status` mein `dist/` staged

- [x] **T099** Commit — detailed message: 002 spec reference, buckets A/B, D1-D14 mein se
  kaunse fix hue, naye permissions ki wajah, aur security note. Tag/release sirf user
  kehne par.
  **V** `git log -1 --stat`

---

## Dependency summary

```text
Wave 0 (T001-T004)
   ├─▶ 1-P1 (T010-T028)   [P]
   ├─▶ 1-P2 (T030-T041)   [P]
   ├─▶ 1-P3 (T050-T056)   [P]
   ├─▶ 1-P4 (T060-T064)   [P]
   └─▶ 1-P5 (T070-T076)   [P]
            └─▶ T077 gate ─▶ Wave 2 (T080-T086) ─▶ T087 gate ─▶ Wave 3 (T090-T099)
```

Wave 1 ke andar sequential zanjeeren: T010 → T011 (tests pehle, R3) · T012 → T013 ·
T014 → T015 · T016 → T017 → T018 (duplicate type pehle) · T030 → T031 ·
T033 → T034 → T035 → T036 · T050 → T051 → T052 · T053 → T054 (popover ArrowUp priority) ·
T060 → T061 → T062 → T063 · T070 → T071.

Total: **69 tasks** — Wave 0: 4 · Wave 1: 43 · Wave 2: 7 · Wave 3: 10 (+5 gates/verify).

