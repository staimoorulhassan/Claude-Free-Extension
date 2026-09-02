# Traceability Matrix 002 — Official-Parity Agentic Browser Control

**Spec**: [spec.md](spec.md) · **Plan**: [plan.md](plan.md) · **Constitution**: v1.0.0
**Release**: v3.10.0 · **Date**: 2026-09-02

Har functional requirement ka mapping: implementation aur us ka test. Line numbers
v3.10.0 tree ke against verified hain — har citation likhne se pehle wohi line paRhi
gayi hai.

Test column mein `—` ka matlab hai "is surface ka koi test maujood nahi", aur yeh
ittefaq nahi: `vitest.config` sirf `src/**/*.test.ts` aur `tests/unit/**/*.test.ts`
uthata hai, is liye `.tsx` components, `background.ts` ki branches, `manifest.json`
aur `accessibility-tree.js` structurally untested hain. Jahan spec ka naam aur code
ka asli naam farq karte hain, wahan citation code ka naam dikhata hai aur farq
[Coverage](#coverage) mein likha hai.

## A1 — tabContext echo

| FR | Requirement (short) | Implementation | Test |
|---|---|---|---|
| FR-001 | Har result ek `tabContext` envelope carry kare | `src/background.ts:871-881` · `src/lib/tabContext.ts:184-208` | `src/lib/tabContext.test.ts:309` (`buildTabContext — envelope`) |
| FR-002 | Envelope ek alag JSON `text` block ke tor par append ho | `src/background.ts:877` | `src/lib/tabContext.test.ts:309` |
| FR-003 | Confinement on ho to `availableTabs` tracked groups tak mehdood | `src/lib/tabContext.ts:151-166` | `src/lib/tabContext.test.ts:230` (`buildTabContext — scoping`) |
| FR-004 | Research actions ko `tabContext` na mile | `src/background.ts:612` · `src/background.ts:928-930` | — |

## A2 — Explicit tabId + getEffectiveTabId

| FR | Requirement (short) | Implementation | Test |
|---|---|---|---|
| FR-005 | Action par optional explicit tab id | `src/lib/types.ts:378` · `src/lib/computer-use.ts:198-201` | — |
| FR-006 | Teen-tier resolution: requested → window → lastFocused | `src/lib/tabContext.ts:82-96` | `src/lib/tabContext.test.ts:63` (`getEffectiveTabId — requested tab`) · `:169` (`— window and fallback tiers`) |
| FR-007 | Invalid ya group se bahar id → saaf reason + fallback | `src/lib/tabContext.ts:100-110` · `:192-199` | `src/lib/tabContext.test.ts:350` (`buildTabContext — note (FR-007)`) · `:110` (`— group confinement`) |
| FR-008 | Resolved tab journal ke `activeTabId` mein likha jaye | `src/background.ts:886-893` · `:945` | `src/lib/journal.test.ts:41` (`completeJournal`) |

## A3 — Screenshot budgeting

| FR | Requirement (short) | Implementation | Test |
|---|---|---|---|
| FR-009 | Constants 28 px/token, 1568 px, 1568 tokens, 1_398_100 cap | `src/lib/screenshot.ts:15-22` | `src/lib/screenshot.test.ts:28` (`budgetFor`) · `:79` (`tokenCost`) |
| FR-010 | JPEG quality ladder 0.85 → 0.1, step 0.05 | `src/lib/screenshot.ts:25-27` | `src/lib/screenshot.test.ts:87` (`chooseQuality`) |
| FR-011 | Ladder ke baad bhi bara ho to actionable text error | `src/lib/screenshot.ts:195-200` · `src/background.ts:972` | `src/lib/screenshot.test.ts:142` (`captureBudgeted`) |
| FR-012 | Final quality aur byte size report hon | `src/lib/screenshot.ts:189-190` · `src/background.ts:978-979` | `src/lib/screenshot.test.ts:142` (`captureBudgeted`) |

## A4 — Indicator hide before action

| FR | Requirement (short) | Implementation | Test |
|---|---|---|---|
| FR-013 | Pixel-affecting action se pehle indicator hide + 50 ms wait | `src/background.ts:710-725` · `:956` | — |
| FR-014 | Action ke baad 100 ms delay par indicator wapas | `src/background.ts:727-732` · `:960` | — |

## A5 — Usage-based context meter

| FR | Requirement (short) | Implementation | Test |
|---|---|---|---|
| FR-015 | `inputTokens` mein cache creation + cache read shamil | `src/lib/contextMeter.ts:37-45` · `src/sidepanel/store.ts:1575-1587` | `src/lib/contextMeter.test.ts:16` (`fromUsage`) · `src/sidepanel/store.test.ts:1038` (`context meter (A5 / D8 / AD-5)`) |
| FR-016 | Local estimate mein image flat 1600 tokens | `src/lib/contextMeter.ts:20` · `:53-54` | `src/lib/contextMeter.test.ts:40` (`estimateMessages`) |
| FR-017 | Warn `window − 20_000`, error `window − 10_000` | `src/lib/contextMeter.ts:23-24` · `:78-82` | `src/lib/contextMeter.test.ts:100` (`levelFor`) |
| FR-018 | Provider `usage` na ho to local estimate se meter chale | `src/lib/contextMeter.ts:67-73` · `src/sidepanel/store.ts:2006-2009` | `src/sidepanel/store.test.ts:1038` |

## A6 — read_page improvements

| FR | Requirement (short) | Implementation | Test |
|---|---|---|---|
| FR-019 | `depth` parameter expose ho (default 15) | `src/lib/types.ts:384` · `src/background.ts:1346` · `:1414` · `:1509` · `accessibility-tree.js:1` | — |
| FR-020 | Errors actionable instructions ho, throw na hon | `accessibility-tree.js:1` (depth hints) · `src/background.ts:500-502` | — |
| FR-021 | Ref ids WeakRef se stable, dead refs prune | `accessibility-tree.js:1` (`new WeakRef`, `deref()` prune) | — |
| FR-022 | `<select>` ke options inline output mein | `accessibility-tree.js:1` (` (selected)`) | — |

## A7 — turn_answer_start

| FR | Requirement (short) | Implementation | Test |
|---|---|---|---|
| FR-023 | Text jawab se theek pehle turn boundary explicit ho | `src/sidepanel/store.ts:75` · `:1515` · `:1522` (`turnPhase`) | `src/sidepanel/store.test.ts:1177` (`turnPhase (A7 turn_answer_start)`) |
| FR-024 | System prompt mein contract, side effect sirf bookkeeping | `src/sidepanel/store.ts:736` (`ANSWER_START_PROMPT`) · `:1494` | `src/sidepanel/store.test.ts:1177` |

## A8 — File-upload error taxonomy

| FR | Requirement (short) | Implementation | Test |
|---|---|---|---|
| FR-025 | Size cap / unsupported MIME / PDF fallback — har ek ka apna message | `src/background.ts:740` · `:743-746` · `src/lib/fileIngest.ts:110-115` · `:170` · `:205-206` | `src/lib/fileIngest.test.ts:47` (`ingestFile — unsupported`) |
| FR-026 | Koi file khamosh discard na ho | `src/lib/fileIngest.ts:78-80` · `src/sidepanel/components/MessageInput.tsx:57` · `:209-219` | `src/lib/fileIngest.test.ts:47` |

## B2 — Console/network tools

| FR | Requirement (short) | Implementation | Test |
|---|---|---|---|
| FR-027 | `read_console_messages` filters ke saath | `src/background.ts:1544-1557` · `src/lib/computer-use.ts:87` · `:210-221` · `mcp-server/src/tools/browser.ts:495-528` | — |
| FR-028 | `read_network_requests` filters ke saath | `src/background.ts:1559-1572` · `src/lib/computer-use.ts:222-229` · `mcp-server/src/tools/browser.ts:530-545` | — |
| FR-029 | Maujooda capture layer reuse, nayi capture logic nahi | `src/background.ts:480-496` (`peekErrors`) · `:500-502` | — |
| FR-030 | `clear: false` default; drain sirf explicit `clear` par | `src/background.ts:1551` · `:1566` · `mcp-server/src/tools/browser.ts:503` | — |

## B3 — Plan mode

| FR | Requirement (short) | Implementation | Test |
|---|---|---|---|
| FR-031 | `update_plan({ steps })` steps store kare aur user ko dikhaye | `src/lib/tools.ts:14-36` · `:84-101` · `src/lib/plans.ts:45` · `:74` | `src/lib/plans.test.ts:59` (`newPlan`) · `:71` (`plan storage`) |
| FR-032 | Approve par turn ke liye domain-scoped grant | `src/lib/plans.ts:101-108` · `src/lib/permissions.ts:171` | `src/lib/plans.test.ts:99` (`approvePlan`) · `src/lib/permissions.test.ts:223` (`turn-scoped grants`) |
| FR-033 | Reject par structured feedback, crash nahi | `src/lib/plans.ts:111-113` · `:117-121` · `src/sidepanel/store.ts:1741-1751` | `src/lib/plans.test.ts:117` (`rejectPlan`) |
| FR-034 | Modes `ask` / `skip_all_permission_checks` / `follow_a_plan` | `src/lib/types.ts:244` · `:287` · `:328` · `src/sidepanel/store.ts:1645-1650` | `src/sidepanel/store.test.ts:1769` (`plan mode + per-domain permissions (B3/B4)`) |

## B4 — Per-domain permissions

| FR | Requirement (short) | Implementation | Test |
|---|---|---|---|
| FR-035 | Paanch decisions: once / site / all_chats / session / reject | `src/lib/permissions.ts:13-18` · `src/sidepanel/components/ApprovalCard.tsx:103-113` | `src/lib/permissions.test.ts:68` (`decide`) |
| FR-036 | Denial ek tool result ho, thrown error nahi | `src/lib/permissions.ts:41-46` · `:88-90` · `src/sidepanel/store.ts:1710-1721` | `src/lib/permissions.test.ts:243` (`permissionRequired`) |
| FR-037 | Grants durable ya session store mein, per-domain key | `src/lib/permissions.ts:48` · `:92-94` · `:133-152` | `src/lib/permissions.test.ts:121` (`recordDecision`) · `:201` (`loadGrants / listGrants`) |
| FR-038 | Settings mein grants ki list + revoke | `src/lib/permissions.ts:155-165` · `src/sidepanel/components/SettingsPanel.tsx:209-230` | `src/lib/permissions.test.ts:180` (`revoke`) |
| FR-039 | Purana `requireApproval` backward-compatible rahe | `src/lib/permissions.ts:82-86` | `src/lib/permissions.test.ts:104` (`decideWithSettings`) |

## B5 — setFileInputFiles upload

| FR | Requirement (short) | Implementation | Test |
|---|---|---|---|
| FR-040 | Upload CDP se: objectId → `DOM.setFileInputFiles` | `src/background.ts:750` · `:796-814` | — |
| FR-041 | `DataTransfer` path fallback rahe | `src/background.ts:819` · `:856` | — |

## B6 — Native messaging

| FR | Requirement (short) | Implementation | Test |
|---|---|---|---|
| FR-042 | `connectNative` WebSocket bridge ke saath chale | `src/lib/nativeBridge.ts:20` · `:62-111` · `src/background.ts:1995` · `src/lib/bridgeProtocol.ts:70-109` | `src/lib/bridgeProtocol.test.ts:79` (`handleBridgeCommand`) |
| FR-043 | `nativeMessaging` permission manifest mein | `manifest.json:36` | — |
| FR-044 | Host na ho to khamoshi se WebSocket par fallback | `src/lib/nativeBridge.ts:28` · `:39` · `:97-107` | — |

## B7 — Separate MCP tab group

| FR | Requirement (short) | Implementation | Test |
|---|---|---|---|
| FR-045 | MCP tabs alag `Claude (MCP)` group mein | `src/lib/tabGroups.ts:67-68` · `:185-216` · `src/background.ts:1713-1716` | `src/lib/tabGroups.test.ts:494` (`ensureMcpGroup`) · `:575` (`MCP group and confinement (B7)`) |
| FR-046 | MCP group id `chrome.storage.session` mein persist | `src/lib/tabGroups.ts:84` · `:126-134` · `:233-235` | `src/lib/tabGroups.test.ts:562` (`survives a service-worker restart via chrome.storage.session`) |

## B8 — User shortcuts

| FR | Requirement (short) | Implementation | Test |
|---|---|---|---|
| FR-047 | Saved prompts + categories `chrome.storage.local` mein | `src/lib/shortcuts.ts:18` · `:29-37` · `:48-66` · `src/sidepanel/components/SettingsPanel.tsx:232-270` | `src/lib/shortcuts.test.ts:59` (`shortcut storage`) |
| FR-048 | `/` menu mein saved prompts built-ins ke saath | `src/lib/shortcuts.ts:20-25` · `:82-102` · `src/sidepanel/components/MessageInput.tsx:95-110` · `:224` · `:245-250` | `src/lib/shortcuts.test.ts:92` (`asSlashCommands`) |
| FR-049 | Shortcuts MCP surface (list + execute) | `src/lib/tools.ts:39-52` · `src/background.ts:675-701` · `mcp-server/src/tools/browser.ts:446-452` · `:472-481` | `src/lib/shortcuts.test.ts:129` (`resolveShortcut`) |

## B9 — Scheduled tasks

| FR | Requirement (short) | Implementation | Test |
|---|---|---|---|
| FR-050 | Paanch cadences: once/daily/weekly/monthly/annually | `src/lib/scheduler.ts:13` · `:68-81` | `src/lib/scheduler.test.ts:53` (`nextRun`) |
| FR-051 | `chrome.alarms` trigger, `chrome.notifications` result | `src/background.ts:2015-2022` · `:2029-2040` · `:2042-2065` · `src/lib/scheduler.ts:37-42` | `src/lib/scheduler.test.ts:95` (`alarm names`) · `:140` (`advanceTask`) |
| FR-052 | `alarms` + `notifications` permissions manifest mein | `manifest.json:34-35` | — |
| FR-053 | Run log `scheduledTaskLogs` mein | `src/lib/scheduler.ts:32-33` · `:160-167` | `src/lib/scheduler.test.ts:164` (`logRun`) |

## B10 — Model-summary compaction

| FR | Requirement (short) | Implementation | Test |
|---|---|---|---|
| FR-054 | Deterministic digest default rahe | `src/sidepanel/store.ts:215` (`summarizeDropped`) · `:352-354` | `src/sidepanel/store.test.ts:110` (`compressForApi`) |
| FR-055 | Optional model-summary mode | `src/sidepanel/store.ts:309-326` (11-section template) · `:340-352` (`max_tokens: 10000`) · `src/lib/types.ts:290` · `:329` | `src/sidepanel/store.test.ts:1352` (`model-written compaction summary (B10)`) |
| FR-056 | Model call fail ho to deterministic digest par fallback | `src/sidepanel/store.ts:355-360` | `src/sidepanel/store.test.ts:1352` |

## F1–F6 — User-requested UX

| FR | Requirement (short) | Implementation | Test |
|---|---|---|---|
| FR-057 | Slash commands + popover navigation | `src/sidepanel/commands.ts:11-19` · `:33-51` · `src/sidepanel/store.ts:1146-1197` · `src/sidepanel/components/MessageInput.tsx:259-346` · `:394-412` | `src/sidepanel/commands.test.ts:20` (`parseSlash`) · `:73` (`matchCommands`) · `src/sidepanel/store.test.ts:1558` (`runCommand (F1 slash commands)`) |
| FR-058 | `/retry` aakhri turn dobara + retry icon | `src/sidepanel/store.ts:1103-1128` · `src/sidepanel/components/Message.tsx:210-221` | `src/sidepanel/store.test.ts:1459` (`retryLast (F1)`) |
| FR-059 | Auto compaction stored conversation par + marker | `src/sidepanel/store.ts:1060-1099` · `:2013-2016` · `src/lib/types.ts:280-282` · `:326` | `src/sidepanel/store.test.ts:1243` (`compactConversation (F2)`) · `:1407` (`auto-compaction threshold`) |
| FR-060 | Header chip `used / limit`, amber → red, click par compact | `src/sidepanel/components/Header.tsx:63-95` · `:178` · `src/sidepanel/sidepanel.css:423-432` | — |
| FR-061 | `ingestFile()` text/PDF/image/video + `unsupported` | `src/lib/fileIngest.ts:18-21` · `:102-116` · `:156-163` · `:292-297` | `src/lib/fileIngest.test.ts:17` (`ingestFile — text`) · `:47` (`ingestFile — unsupported`) |
| FR-062 | ArrowUp/ArrowDown input history, cap 50, popover jeete | `src/sidepanel/components/MessageInput.tsx:60-61` · `:105-112` · `:197-199` · `:289-318` | — |
| FR-063 | `showThinking` / `thinkingExpanded` + reasoning → thinking mapping | `src/sidepanel/components/Message.tsx:138-140` · `src/lib/types.ts:276-278` · `src/lib/openai-compat.ts:518` · `:523-525` | `src/sidepanel/store.test.ts:1125` (`reasoning deltas become thinking blocks (F6)`) |

## G1–G3 — Architectural gaps

| FR | Requirement (short) | Implementation | Test |
|---|---|---|---|
| FR-064 | Destructive full-array write ki jagah read-merge-write | `src/lib/storage.ts:124-135` · `src/sidepanel/store.ts:881` · `:899` · `:2001` | `src/lib/storage.test.ts:54` (`conversation persistence (D6)`) |
| FR-065 | `onChanged` par live merge, streaming conversation untouched | `src/sidepanel/store.ts:826-842` · `src/lib/storage.ts:112-120` | `src/sidepanel/store.test.ts:1683` (`cross-window conversation merge (D7/G1/R2)`) · `src/lib/storage.test.ts:134` (`mergeConversations`) |
| FR-066 | Per-window isolation data loss ke baghair | `src/lib/storage.ts:112-120` · `src/sidepanel/store.ts:835-838` | `src/sidepanel/store.test.ts:1683` |
| FR-067 | MCP target end-to-end: schema → bridge → executor | `mcp-server/src/tools/browser.ts:263-265` · `bridge/server.mjs:153` · `:294-318` · `src/mcpBridge.ts:101-105` · `src/background.ts:1967` | `src/lib/bridgeProtocol.test.ts:33` (`isBridgeCommand`) · `:79` (`handleBridgeCommand`) |
| FR-068 | Naya `browser_list_tabs` MCP tool | `mcp-server/src/tools/browser.ts:417-444` · `src/background.ts:1473-1490` | — |
| FR-069 | Confinement `activeInfo.windowId` use kare | `src/background.ts:194-212` · `:216-221` · `:225` · `:228` | `src/sidepanel/store.test.ts:833` (`group confinement (v3.4.2)`) |
| FR-070 | `extensionGroupId` singleton → `Map<windowId, groupId>` | `src/lib/tabGroups.ts:80` · `:116-124` · `:239-271` | `src/lib/tabGroups.test.ts:398` (`per-window extension groups (T011)`) · `:295` · `:317` · `:347` |

## Non-functional requirements

| NFR | Requirement (short) | Implementation | Evidence |
|---|---|---|---|
| NFR-001 | `type-check`, `test`, `build` teeno green | `package.json:7-9` | `vitest run` → 26 files / 473 tests passed, exit 0 |
| NFR-002 | Baseline tests pass + naye features ke naye tests | `package.json:9` | 473 passing (baseline 204 + spec-002 additions) |
| NFR-003 | `pdfjs-dist` sirf lazy `import()` ke peeche | `src/lib/fileIngest.ts:157` · `package.json:16` | `dist/background.js` 60,602 B; pdfjs alag chunk `dist/assets/chunks/pdf-CcZYcL52.js` 365,121 B |
| NFR-004 | Koi naya remote origin CSP mein na aaye | `manifest.json:92-94` | — |
| NFR-005 | Purani spec dirs aur legacy root assets untouched | `specs/002-official-parity/` (sirf naye docs) | — |

## Coverage

| Metric | Count |
|---|---|
| FRs total | 70 (FR-001 … FR-070) |
| FRs with an implementation citation | **70 / 70** |
| FRs with **no** implementation found | **0** |
| FRs with a test citation | **50 / 70** |
| FRs with `—` in the Test column | **20** |

Test citation ke baghair 20 FRs: FR-004, FR-005, FR-013, FR-014, FR-019, FR-020,
FR-021, FR-022, FR-027, FR-028, FR-029, FR-030, FR-040, FR-041, FR-043, FR-044,
FR-052, FR-060, FR-062, FR-068.

Yeh koi random 20 nahi — chaar structural wajuhat hain, aur har `—` inhi mein se ek
par girta hai:

1. **`background.ts` ki koi test nahi** — koi test file service worker import nahi
   karti (`chrome.debugger` + top-level listeners). Is se FR-004, FR-013, FR-014,
   FR-027..FR-030, FR-040, FR-041, FR-068 ki background-side branches uncovered
   hain. Un ki underlying pure libs (`tabContext`, `screenshot`, `scheduler`,
   `bridgeProtocol`) tested hain.
2. **`.tsx` components ki koi test nahi** — `vitest.config` sirf `src/**/*.test.ts`
   aur `tests/unit/**/*.test.ts` include karti hai, koi `.tsx` test file maujood
   nahi. FR-060 (header chip) aur FR-062 (input history) sirf components mein
   rehte hain, is liye `—`.
3. **`manifest.json` koi test nahi paRhti** — FR-043 aur FR-052 ka evidence sirf
   manifest lines hain (build-time verified, runtime-untested).
4. **`accessibility-tree.js` ek MAIN-world content script hai** (repo root, minified,
   2 lines) — FR-019..FR-022 ke tamaam literals us mein maujood hain magar wo file
   test harness se import nahi hoti, is liye har citation `accessibility-tree.js:1`
   hai aur Test column `—`.

### Naming: spec ab code follow karti hai

Yeh chaar jagah spec ka naam code se mukhtalif tha. Code authoritative maana gaya aur
[spec.md](spec.md) ka text corrected hai — ab dono ek hi naam bolte hain:

- **FR-046** — storage key `mcpGroupId` (`src/lib/tabGroups.ts:84`), aur
  `extensionGroupId` `[windowId, groupId]` pairs likhta hai. Spec ka purana
  `mcpTabGroupId` hata diya gaya.
- **FR-005 / FR-027 / FR-028** — target parameter `target_tab_id` /
  `target_window_id` hai (`src/lib/types.ts:378-381`), spec ka purana `tabId` nahi.
  `tab_id` sirf `manage_tabs` ka operand rehta hai.
- **FR-049** — surfaces `list_shortcuts` / `run_shortcut` (extension action) aur
  `browser-shortcuts` / `browser-run-shortcut` (MCP). Spec ke purane
  `shortcuts_list` / `shortcuts_execute` kahin maujood nahi the.
- **FR-023/FR-024** — koi `turn_answer_start` **tool** register nahi hai
  (`src/lib/tools.ts:54-59` sirf computer + update_plan + shortcuts push karta hai).
  A7 ka contract `turnPhase` state machine (`src/sidepanel/store.ts:75`, `:1515`,
  `:1522`) plus `ANSWER_START_PROMPT` (`src/sidepanel/store.ts:736`) se pura hota
  hai — behaviour maujood, shape mukhtalif; spec ab yehi likhti hai.


### Partial implementations (citation sahi hai, magar poori FR nahi)

- **FR-025** — size cap, unsupported MIME, PDF text-only fallback aur
  `no_file_input` / `cdp_unavailable` maujood hain. Password-protected PDF ka
  alag message, duplicate-attachment detection, forbidden-filename check aur rate
  limit **nahi** bane.
- **FR-031** — `update_plan` pending plan store karta hai, magar `approvePlan` /
  `rejectPlan` / `getPendingPlan` ke non-test call sites nahi hain aur koi
  dedicated plan component nahi; approval `ApprovalCard` + `getApprovedPlan` gate
  (`src/sidepanel/store.ts:1645-1650`) se aati hai.

### Is round mein band kiye gaye gaps

Pichhli traceability pass ne paanch partial implementations record ki thin. Chaaron
code-side gaps fix ho gaye hain, paanchwan spec-text tha:

- **FR-012** — `screenshot` case ab image block ke saath ek text block bhi bhejta
  hai: `quality`, base64 byte count aur `via` (`src/background.ts:978-979`).
- **FR-036** — reject branch ab har `tool_use` ke liye `permissionRequired(...)`
  ka `tool_result` (`is_error: true`) emit karta hai, blocks strip karne ke bajaye
  (`src/sidepanel/store.ts:1710-1721`).
- **FR-042** — spec text theek kiya gaya: koi election nahi, dono transports
  concurrently chalte hain (`src/background.ts:1995` `nativeMessagingEnabled` gate,
  WebSocket alag gate par).
- **FR-055** — `SUMMARY_INSTRUCTION` ab 11-section template hai
  (`src/sidepanel/store.ts:309-326`) aur `max_tokens: 10000` (`:349`). FR-056 ka
  deterministic fallback bilkul waisa hi hai.
- **FR-057 (shortcuts half)** — `MessageInput` ab `asSlashCommands(shortcuts)` ko
  `matchCommands` aur `parseSlash` dono mein extras ki tarah pass karta hai
  (`:110`, `:224`), aur match hone par shortcut ka prompt `sendMessage` se jaata
  hai (`:245-250`) — saved prompts `/` menu mein built-ins ke saath aate hain.



