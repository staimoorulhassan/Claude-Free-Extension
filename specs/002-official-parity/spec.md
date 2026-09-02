# Feature Specification 002 — Official-Parity Agentic Browser Control

**Feature directory**: `specs/002-official-parity/`
**Target release**: v3.10.0 (current: 3.9.6)
**Constitution**: v1.0.0
**Date**: 2026-09-02
**Status**: approved for implementation

**Companion documents**: [research.md](research.md) (design decisions) ·
[data-model.md](data-model.md) (entities + storage keys) · [plan.md](plan.md) ·
[tasks.md](tasks.md) · [quickstart.md](quickstart.md) (verification steps) ·
[traceability.md](traceability.md) (FR → code → test)

## Why

Extension ka agent loop, CDP executor, accessibility tree, journal aur tab groups pehle
se kaam kar rahe hain. Magar teen architectural gaps aur do darjan chhoti kamiyan aisi
hain jo multi-window aur MCP use ko non-deterministic bana deti hain, aur jinki wajah se
model ko apne environment ka pata nahi chalta (kis tab par hai, kitna context bacha hai,
konsi permission mili hai).

Yeh spec un tamaam behaviours ko define karti hai jo official design mein maujood hain
aur is codebase ke liye qeemti hain (Bucket A + Bucket B), saath un chhe UX features ko
jo user ne maanga tha (F1–F6) aur teen architectural gaps (G1–G3).

Constitution Principle VII ke tehat: reference build ka koi code copy nahi hoga —
sirf behaviour.

## Scope

### In scope

| Group | Items |
|---|---|
| A — Must-take parity | A1 tabContext echo · A2 tabId + getEffectiveTabId · A3 screenshot budgeting · A4 indicator hide · A5 usage-based context meter · A6 read_page depth/errors/select · A7 turn_answer_start · A8 file-upload error taxonomy |
| B — Approved parity | B2 console/network tools · B3 plan mode · B4 per-domain permissions · B5 setFileInputFiles upload · B6 native messaging · B7 separate MCP tab group · B8 user shortcuts · B9 scheduled tasks · B10 model-summary compaction |
| F — User-requested UX | F1 slash commands + /retry · F2 auto+manual compaction · F3 context meter UI · F4 knowledgebase upload (PDF/MD/image/video/any) · F5 up-arrow recall · F6 thinking show/hide |
| G — Architectural gaps | G1 cross-window conversation merge + live sync · G2 MCP tab targeting end-to-end · G3 per-window confinement + per-window tab groups |

B1 (CDP executor) already satisfied — [src/background.ts](src/background.ts) tamaam input
CDP se drive karta hai. Is spec mein B1 sirf documentation correction hai.

### Out of scope (explicitly NOT built)

Telemetry of any kind (Sentry / Datadog / Segment / Statsig / Honeycomb), workflow
recording + GIF export, OAuth / claude.ai account auth, artifacts rendering, bundled
model-selector UI, 19-language i18n, new-tab override, Arc split-view, server-side
remote config. Constitution Principle V in ka baais hai.

## User scenarios

**US1 — Do windows, do conversations.** User ek window mein extension use kar raha hai,
doosri window kholta hai aur wahan bhi panel kholta hai. Dono windows apni alag
conversation shuru karti hain, aur **dono** history list mein nazar aati hain. Ek window
mein nayi conversation banane par doosri ki history live update hoti hai. Aaj: Window A
ka save Window B ki conversation chup-chaap delete kar deta hai.

**US2 — MCP ko tab batana.** IDE se user `browser_list_tabs` chalata hai, tab ids
dekhta hai, phir `target_tab_id` ke saath `get_page_text` chalata hai. Wohi tab paRha
jaata hai — chahe focus kisi aur window mein ho. Bina target chalane par purana
last-focused behaviour barqarar rehta hai.

**US3 — Group confinement per window.** Window A ke "Claude Free" group se bahar tab
click karne par sirf A ka panel hide hota hai; Window B chalta rehta hai.

**US4 — Model ko apna tab pata hai.** Kisi bhi tool ke result ke saath model ko
`tabContext` milta hai, is liye wo galat tab par action nahi karta aur "kis tab par
hoon?" ke liye extra round nahi lagta.

**US5 — Screenshot kabhi reject nahi hota.** Bara ya lamba page ho, screenshot quality
ladder se guzar kar model ke image budget ke andar aata hai, aur us mein extension ka
apna glow indicator nazar nahi aata.

**US6 — Context khatam hone se pehle pata chalta hai.** Header par `used / limit` chip
hai. Threshold par amber, khatray par red. Auto-compaction chalti hai aur conversation
mein ek marker chhoRti hai. `/compact` se user khud bhi chala sakta hai.

**US7 — Knowledgebase upload.** User `knowledgebase.pdf`, `cv.pdf`, `task.md`, ek PNG
aur ek chhoti MP4 ek saath attach karta hai. Har file ka chip apni kind ke saath aata
hai, model teeno documents ka content quote kar sakta hai, video ke frames par sawaal ka
jawab de sakta hai. `.exe` attach karne par saaf "unsupported" chip aata hai — khamosh
discard nahi.

**US8 — Slash commands aur retry.** `/` type karne par autocomplete popover, `/retry` se
aakhri turn dobara. Aakhri assistant message par retry icon bhi. Khaali composer mein
ArrowUp se pichhla message wapas.

**US9 — Per-domain permission.** Pehli baar kisi domain par action se pehle user se
poocha jaata hai: once / always this site / for all chats / reject. Faisla yaad rehta
hai (session ya durable, user ke chunav ke mutabiq) aur Settings se revoke ho sakta hai.

**US10 — Plan mode.** User plan mode on karta hai; agent pehle `update_plan` se steps
likhta hai, user approve/reject karta hai, approve par us domain ke liye turn-scoped
grant mil jaata hai aur agent chal paRta hai.

**US11 — Scheduled task.** User "har roz subah 9 baje yeh report banao" set karta hai;
`chrome.alarms` par task chalta hai aur `chrome.notifications` se result batata hai.

**US12 — Console/network debugging.** Model `read_console_messages` aur
`read_network_requests` se page ke errors alag se maang sakta hai, poora
`read_page_state` round lagaye baghair.

## Functional requirements

### A1 — tabContext echo

- **FR-001** Har `handleComputerUse` branch ka result ek `tabContext` envelope carry
  karega: `{ currentTabId, executedOnTabId, availableTabs: Array<{id,title,url,groupId,active}>, tabCount }`.
- **FR-002** `tabContext` ek alag `text` block ki soorat mein append hoga (JSON), taake
  maujooda text/image results ka shape na badle aur purane consumers na tootein.
- **FR-003** `availableTabs` sirf extension ke tracked groups ke tabs dikhayega jab
  confinement on ho; warna window ke tamaam usable tabs.
- **FR-004** Research actions (`web_search`, `web_fetch`, `discover_site`,
  `sitemap_urls`) ko tab nahi chahiye — inhein `tabContext` nahi milega.

### A2 — Explicit tabId + getEffectiveTabId

- **FR-005** `ComputerAction` mein do optional snake_case fields add honge (baaqi action
  shape ke mutabiq): `target_tab_id?: number` (jis tab par action chalega) aur
  `target_window_id?: number` (us window ka active tab; `target_tab_id` maujood ho to
  ignore). Yeh `tab_id` se juda hai — `tab_id` sirf `manage_tabs` ka operand hai.
- **FR-006** `getEffectiveTabId(requested, windowId)` yeh tarteeb follow karega:
  (1) `requested` diya ho → `chrome.tabs.get` se validate + usable check + group
  membership check; (2) `windowId` diya ho → us window ka active/usable tab;
  (3) fallback `lastFocusedWindow`.
- **FR-007** `requested` invalid ya group se bahar ho to result mein saaf reason likha
  jayega aur fallback tab par kaam hoga — silent wrong-tab execution mana hai.
- **FR-008** Resolved tab `ExecutionJournal.activeTabId` mein likha jayega.

### A3 — Screenshot budgeting

- **FR-009** Constants: `PX_PER_TOKEN = 28`, `MAX_TARGET_PX = 1568`, `MAX_TARGET_TOKENS = 1568`,
  `MAX_BASE64_CHARS = 1_398_100`.
- **FR-010** JPEG quality ladder `0.85` se `0.1` tak, step `0.05`, jab tak base64 length
  cap ke andar na aa jaye.
- **FR-011** Ladder ke baad bhi cap se bara ho to image ke bajaye ek actionable text
  error return hoga.
- **FR-012** Har screenshot result mein final quality aur byte size log/report hoga.

### A4 — Indicator hide before action

- **FR-013** Har visual action (screenshot, click, drag, type) se pehle visual indicator
  hide hoga, `50 ms` intezaar, phir action.
- **FR-014** Action ke baad indicator wapas dikhega (`100 ms` delay).

### A5 — Usage-based context meter

- **FR-015** `inputTokens = input_tokens + cache_creation_input_tokens + cache_read_input_tokens`,
  `totalTokens = inputTokens + output_tokens` — jab provider `usage` bheje.
- **FR-016** Images flat `1600` tokens count hongi jab local estimate use ho.
- **FR-017** Warn threshold `window − 20_000`, error threshold `window − 10_000`.
- **FR-018** Provider `usage` na bheje to local estimate se meter chalega (Constitution
  Principle III).

### A6 — read_page improvements

- **FR-019** `depth` parameter expose hoga (default aaj ka `15`).
- **FR-020** Errors actionable instructions ki soorat mein return honge, throw nahi.
- **FR-021** Ref ids WeakRef se stable rahenge; dead refs prune honge.
- **FR-022** `<select>` ke options inline output mein aayenge.

### A7 — turn_answer_start

- **FR-023** Turn boundary explicit hogi ek `turnPhase` state machine se
  (`'idle' | 'planning' | 'answering'`): turn shuru hote hi `planning`, pehla text delta
  aane par `answering`, aur turn khatam/abort par wapas `idle` — koi naya tool register
  nahi hota.
- **FR-024** System prompt mein `ANSWER_START_PROMPT` contract inject hoga (sirf jab
  tools maujood hon): model har turn ek short line se shuru karega, phir pehla tool call.
  Contract ka side effect sirf bookkeeping/UI hai — koi browser action nahi.

### A8 — File-upload error taxonomy

- **FR-025** Size cap (per-file aur total), unsupported MIME, password-protected PDF,
  bahut baRa PDF → text-only fallback, duplicate attachment detection, forbidden
  filename characters, aur rate limit — har ek ka apna saaf, actionable message.
- **FR-026** Koi file khamosh discard nahi hogi.

### B2 — Console/network tools

- **FR-027** `read_console_messages({ tabId?, onlyErrors?, clear?, pattern? })`.
- **FR-028** `read_network_requests({ tabId?, urlPattern?, clear?, limit? })`.
- **FR-029** Dono maujooda capture layer (`consoleErrorsByTab`, `networkErrorsByTab`,
  `enableLogNetworkDomains`) reuse karenge — nayi capture logic nahi.
- **FR-030** `clear: false` default; drain sirf explicit `clear` par.

### B3 — Plan mode

- **FR-031** `update_plan({ steps })` tool: steps store karta hai, user ko approve/reject
  ke liye dikhata hai.
- **FR-032** Approve par us turn ke liye domain-scoped grant set hoga
  (`setTurnApprovedDomains`).
- **FR-033** Reject par agent ko structured feedback jayega, crash nahi.
- **FR-034** Modes: `ask` (default), `skip_all_permission_checks`, `follow_a_plan`.

### B4 — Per-domain permissions

- **FR-035** Decisions: `allow_once`, `allow_site`, `allow_all_chats`, `session_only`,
  `reject`.
- **FR-036** Denial ek tool result hoga: `{ type:'permission_required', tool, url, toolUseId }`
  (Constitution Principle IV).
- **FR-037** Grants `chrome.storage.local` (durable) ya `chrome.storage.session`
  (session-only) mein, per-domain key ke saath.
- **FR-038** Settings mein grants ki list + revoke.
- **FR-039** Purana `requireApproval: true` backward-compatible rahega — naya model
  us par build hoga, usay tordega nahi.

### B5 — setFileInputFiles upload

- **FR-040** File upload CDP se hoga: temp attribute → `Runtime.evaluate`
  (`returnByValue: false`) se `objectId` → `DOM.enable` → `DOM.setFileInputFiles` →
  `DOM.disable`.
- **FR-041** Maujooda `DataTransfer` path fallback ke tor par rahega jab CDP fail ho.

### B6 — Native messaging

- **FR-042** `chrome.runtime.connectNative` support, WebSocket bridge ke **saath**
  (replacement nahi) — `nativeMessagingEnabled` on ho to dono transports saath saath
  chalte hain aur dono mein se koi bhi command carry kar sakta hai; koi election ya
  "pehla jeeta" rule nahi. Dono ek hi frame protocol (`bridgeProtocol.ts`) bolte hain,
  is liye handling identical hai.
- **FR-043** `nativeMessaging` permission manifest mein add hogi.
- **FR-044** Native host maujood na ho to khamoshi se WebSocket par fallback.

### B7 — Separate MCP tab group

- **FR-045** MCP-driven tabs ek alag group `Claude (MCP)` mein jayenge, side panel ke
  `Claude Free` group se juda.
- **FR-046** Session key `mcpGroupId` `chrome.storage.session` mein persist hoga — bare
  number ki soorat mein, jabke `extensionGroupId` `[windowId, groupId]` pairs (map ka
  array) likhta hai.

### B8 — User shortcuts

- **FR-047** Saved prompts + categories, `chrome.storage.local` mein.
- **FR-048** `/` menu mein saved prompts built-in commands ke saath dikhenge.
- **FR-049** Extension actions `list_shortcuts` / `run_shortcut`, jo MCP par
  `browser-shortcuts` / `browser-run-shortcut` tools ki soorat mein expose hote hain.

### B9 — Scheduled tasks

- **FR-050** Cadences: `once`, `daily`, `weekly`, `monthly`, `annually`.
- **FR-051** `chrome.alarms` se trigger, `chrome.notifications` se result.
- **FR-052** `alarms` + `notifications` permissions manifest mein add hongi.
- **FR-053** Run log `scheduledTaskLogs` mein.

### B10 — Model-summary compaction

- **FR-054** Deterministic `summarizeDropped` digest default rahega.
- **FR-055** Optional model-summary mode: 11-section template, `maxTokens: 10000`.
- **FR-056** Model call fail ho to deterministic digest par fallback — task kabhi
  compaction ki wajah se na ruke.

### F1–F6 — User-requested UX

- **FR-057** Slash commands: `/retry`, `/compact`, `/context`, `/thinking on|off`,
  `/new`, `/clear`, `/help`, plus saved shortcuts. Popover ArrowUp/ArrowDown/Tab/Enter/
  Escape se navigate hoga.
- **FR-058** `/retry` aakhri assistant message aur uske baad ke tool_result messages
  hata kar aakhri user content dobara bhejega. Aakhri assistant message par retry icon
  bhi — streaming ke dauran disabled.
- **FR-059** Auto compaction `settings.autoCompact` + `settings.compactThreshold`
  (default `0.75`) par; **stored** conversation par chalegi taake saving persist ho;
  conversation mein ek muted marker chhoRegi.
- **FR-060** Header context chip: `used / limit`, thin progress bar, threshold par amber,
  `0.9` par red, click se `/compact`.
- **FR-061** `ingestFile()` text/markdown/csv/json/code (per-file ~40k char cap), PDF
  (`pdfjs-dist` lazy import), images, video (frames sample, default 6), aur
  `unsupported` kind handle karega.
- **FR-062** ArrowUp/ArrowDown se input history — sirf jab caret pehli/aakhri line par
  ho, popover khula ho to popover jeetega; history `inputHistory` mein persist, cap 50.
- **FR-063** `showThinking` false par thinking blocks poori tarah gayab;
  `thinkingExpanded` true par khule hue. OpenAI-compat adapter `reasoning_content` /
  `reasoning` delta ko `thinking` block par map karega taake switch har provider par
  kaam kare.

### G1–G3 — Architectural gaps

- **FR-064** `saveConversations` ke destructive full-array writes ki jagah
  `upsertConversation` / `removeConversation` (read-merge-write) use hongi.
- **FR-065** Side panel `chrome.storage.onChanged` par conversations live merge karega,
  magar streaming wali active conversation ko na chhuega.
- **FR-066** Per-window conversation isolation barqarar rahegi (har panel apni nayi
  conversation banata hai) — ab data loss ke baghair.
- **FR-067** MCP target end-to-end: `mcp-server` schema → bridge `POST /execute` →
  `{t:'cmd'}` frame → `mcpExecutor` → `getEffectiveTabId`.
- **FR-068** Naya `browser_list_tabs` MCP tool (maujooda `tabs_context` action reuse).
- **FR-069** `evaluateConfinement` `activeInfo.windowId` use karega, `lastFocusedWindow`
  nahi.
- **FR-070** `extensionGroupId` singleton → `Map<windowId, groupId>`, isi shape mein
  `chrome.storage.session` persistence, aur `isExtensionGroupId` /
  `isTabInExtensionGroup` map ke against.

## Non-functional requirements

- **NFR-001** `npm run type-check`, `npm run test`, `npm run build` — teeno green.
- **NFR-002** Baseline 204 tests pass rehte hain; naye features ke naye tests aate hain.
- **NFR-003** `pdfjs-dist` sirf side panel chunk mein, lazy `import()` ke peeche —
  `background.js` mein pdfjs kabhi na aaye (shipped build mein woh side-panel-only hai:
  `dist/assets/pdf.worker-BgryrOlp.mjs` aur `dist/assets/chunks/pdf-CcZYcL52.js`).
  `dist/background.js` khud 44,633 bytes (v3.9.6) se 60,602 bytes tak baRha hai — ~15.6 KB
  ka izafa, jo scheduler / shortcuts / promptDispatch wiring ka hai, pdfjs ka nahi.
- **NFR-004** Koi naya remote origin CSP mein add nahi hoga.
- **NFR-005** Purani spec directories aur legacy root assets untouched.

## Acceptance criteria

1. Do windows, dono mein message → dono conversations history mein maujood; ek window
   ki nayi conversation doosri mein live nazar aaye.
2. `browser_list_tabs` se ids milein; `target_tab_id` ke saath `get_page_text` wohi tab
   paRhe jab focus kahin aur ho.
3. Window A ke group se bahar click → sirf A ka panel hide.
4. Kisi bhi tool ke result mein `tabContext` maujood ho.
5. Bara page screenshot → quality ladder ke baad cap ke andar, aur us mein glow nahi.
6. Header chip `used / limit` dikhaye, threshold par rang badle, click par compact ho,
   conversation mein marker aaye.
7. PDF + MD + PNG + MP4 + `.exe` ek saath attach → sahi kinds, `.exe` par saaf
   unsupported chip.
8. `/` popover, `/retry`, retry icon, ArrowUp history — sab kaam karein.
9. `showThinking` off → thinking blocks gayab; `/thinking` se flip.
10. Nayi domain par action → permission prompt; "always this site" ke baad dobara na
    poochhe; Settings se revoke ho jaye.
11. Plan mode: `update_plan` → approve → agent chale; reject → structured feedback.
12. Scheduled task set → alarm par chale → notification aaye.
13. `read_console_messages` / `read_network_requests` alag se kaam karein.
