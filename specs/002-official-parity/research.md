# Phase 0 Research 002: Official-Parity Agentic Browser Control

**Spec**: [spec.md](spec.md) · **Plan**: [plan.md](plan.md) · **Constitution**: v1.0.0
**Date**: 2026-09-02

[plan.md](plan.md) §2 mein yeh faisle prose ki soorat mein argue hue the (AD-1…AD-9);
yeh un ka numbered decision/rationale/alternatives record hai, plus wo faisle jo prose
mein kahin likhe hi nahi gaye (entries 3, 7, 13, 16). Har **Decision** shipped code se
transcribe hui hai. Jahan code spec ya plan se mukhtalif nikla, wahan code ko sach maana
gaya aur farq usi entry mein saaf likha hai — Constitution Principle VII ke tehat
reference build se koi code copy nahi hua, sirf behaviour.

## 1. `tabContext` ek trailing text block hai, badla hua return type nahi

- **Decision**: `handleComputerUse` ka return type `ComputerToolResult[]` waisa hi raha.
  Ek wrapper `withTabContext` ([background.ts:871-881](../../src/background.ts#L871-L881))
  har branch ke results array ke aakhir mein sirf ek block append karta hai —
  `{ type: 'text', text: JSON.stringify({ tabContext }) }`
  ([background.ts:877](../../src/background.ts#L877)) — aur envelope
  `buildTabContext` ([tabContext.ts:184-208](../../src/lib/tabContext.ts#L184-L208)) banata
  hai. Wrapper ka `catch` build fail hone par `results` bilkul waise hi wapas kar deta hai
  ([background.ts:878-879](../../src/background.ts#L878-L879)).
- **Rationale**: `dispatchComputerAction`
  ([background.ts:964](../../src/background.ts#L964)) mein 28 `case` branches aur 65
  `return [` sites hain, aur MCP surface ka `parseResult`
  ([mcp-server/src/tools/browser.ts:143-160](../../mcp-server/src/tools/browser.ts#L143-L160))
  usi array shape ko paRhta hai. Append-only hone ki wajah se tabdeeli **ek** jagah hui aur
  purane consumer ke liye result mein sirf ek extra text line aayi — yeh FR-002 ka poora
  matlab hai. Echo banane mein nakami us action ko fail nahi karti jo abhi kaamyaab hua:
  Principle II tabContext maangta hai, magar tool result ki qeemat us se zyada hai.
- **Alternatives considered**: Return type ko `{ results, tabContext }` object mein badalna
  — rejected: 65 return sites, MCP ka parse layer aur panel ka tool_result rendering, sab ek
  hi commit mein. Doosra option tha ke har branch apna echo khud append kare — rejected
  kyunki 28 branches mein se ek bhoolna theek wohi silent wrong-tab masla wapas laata hai
  jise FR-007 rok raha hai.

## 2. `getEffectiveTabId` ki teen-tier resolution, `getWebTabId` ke ooper

- **Decision**: `getEffectiveTabId(requested, windowId, deps)`
  ([tabContext.ts:82-96](../../src/lib/tabContext.ts#L82-L96)). Tier 1 — `requested` diya ho
  to `rejectionReason` ([tabContext.ts:100-120](../../src/lib/tabContext.ts#L100-L120))
  `chrome.tabs.get` se existence, `isUsableTabUrl` se drivability, aur confinement on hone
  par group membership check karta hai. Tier 2 — `activeUsableTabInWindow(windowId)`
  ([tabContext.ts:52-60](../../src/lib/tabContext.ts#L52-L60)). Tier 3 — `deps.fallback`,
  jo maujooda `getWebTabId` ([background.ts:322-342](../../src/background.ts#L322-L342)) hai,
  bilkul untouched ([background.ts:939-943](../../src/background.ts#L939-L943)). Tier-1
  rejection par `{ tabId, note }` — teen exact strings, jaise
  `` `Tab ${requested} no longer exists — used tab ${resolved} instead.` ``
  ([tabContext.ts:106](../../src/lib/tabContext.ts#L106)).
- **Rationale**: `getWebTabId` pre-3.10 se panel, MCP aur confinement teeno ka shared
  fallback hai. Usay wrap karne se bina target wala call bit-for-bit purane raste par chalta
  hai, aur naya validation sirf us call par lagta hai jisne target maanga. Yahi D1 ka fix
  bhi possible banata hai: `mcpExecutor` ab window pass karta hai —
  `handleComputerUse(action, action.target_window_id, 'mcp')`
  ([background.ts:1967](../../src/background.ts#L1967)) — pehle hardcoded `undefined` tha.
  Rejection par `note` FR-007 ka core hai: fallback tab par kaam karna theek hai, khamoshi
  se karna nahi.
- **Alternatives considered**: `getWebTabId` ko hi extend kar dena — rejected: wo shared
  fallback hai, uske andar validation daalne se un raston ka behaviour bhi badal jaata jinhon
  ne kuch nahi maanga tha. Doosra: invalid target par throw karna — rejected kyunki agent ko
  phir ek error milta aur us se yeh pata na chalta ke kaam kis tab par ho sakta hai.

## 3. Research actions ko `tabContext` nahi milta

- **Decision**: `RESEARCH_ACTIONS = new Set(['web_search', 'web_fetch', 'discover_site', 'sitemap_urls'])`
  ([background.ts:612](../../src/background.ts#L612)), aur `handleComputerUse` ka pehla hi
  statement in par early return karta hai — `if (RESEARCH_ACTIONS.has(action.action)) return handleResearchAction(action);`
  ([background.ts:928-930](../../src/background.ts#L928-L930)) — yani tab resolution,
  confinement gate, indicator hide aur wrapper, chaaron se pehle. Isi jagah ek doosra set
  bhi bypass karta hai: `SHORTCUT_ACTIONS = new Set(['list_shortcuts', 'run_shortcut'])`
  ([background.ts:673](../../src/background.ts#L673), return
  [background.ts:931-933](../../src/background.ts#L931-L933)).
- **Rationale**: Yeh chaar actions network par kaam karte hain, kisi tab par nahi. Inhein
  tabContext dena do cheezein kharab karta: har search result mein ~1 KB non-actionable
  noise, aur `getEffectiveTabId` ka fail hona (koi usable tab hi na ho) ek aisi research
  call ko toR deta jise tab ki zaroorat hi nahi thi. Early return isay structurally rokta
  hai — bypass **wrapper ke bahar** hai, wrapper ke andar koi flag nahi.
- **Alternatives considered**: Wrapper ke andar `if (isResearch) skip` — rejected kyunki
  phir bhi tab resolution pehle chalti aur "no usable tab" wali failure research par bani
  rehti. Note: spec FR-004 sirf research actions ka zikr karta hai; shipped code shortcut
  actions ko bhi isi tarah bypass karta hai (neeche discrepancy list mein darj).

## 4. Screenshot: JPEG quality ladder, sirf downscale nahi

- **Decision**: `src/lib/screenshot.ts` do alag budgets rakhta hai. Dimensions —
  `budgetFor(width, height)` ([screenshot.ts:71-99](../../src/lib/screenshot.ts#L71-L99)),
  binary search jo aspect ratio rakhte hue `MAX_TARGET_PX = 1568` aur
  `MAX_TARGET_TOKENS = 1568` (`PX_PER_TOKEN = 28`) ke andar sab se baRi size chunta hai.
  Bytes — `captureBudgeted(deps)`
  ([screenshot.ts:181-204](../../src/lib/screenshot.ts#L181-L204)) `INITIAL_QUALITY = 0.85`
  se shuru karta hai aur `chooseQuality` ([screenshot.ts:107-111](../../src/lib/screenshot.ts#L107-L111))
  se `QUALITY_STEP = 0.05` neeche utarta hai jab tak payload `MAX_BASE64_CHARS = 1_398_100`
  ke andar na aa jaye. `MIN_QUALITY = 0.1` par ladder khatam ho to image ke bajaye ek
  actionable text error: `Screenshot is too large to send: … Scroll to a smaller region or shrink the window.`
  ([screenshot.ts:195-200](../../src/lib/screenshot.ts#L195-L200)), jo call site par
  `Screenshot failed — ${shot.error}` ban jaata hai
  ([background.ts:972](../../src/background.ts#L972)). Har chrome API injected hai —
  `CaptureDeps { captureVisibleTab, cdpCapture? }`
  ([screenshot.ts:120-129](../../src/lib/screenshot.ts#L120-L129)) — aur background.ts
  dono closures deta hai ([background.ts:906-925](../../src/background.ts#L906-L925)).
- **Rationale**: Downscale-only budget dimensions theek karta hai magar bytes nahi: ek
  1092x1092 screenshot bhi photographic content par cap toR sakta hai, aur quality hi wo
  knob hai jo pixels khoye baghair bytes girata hai. Ladder ke aakhir mein text error
  terminal state hai kyunki us waqt model ko ek actionable instruction chahiye ("scroll to a
  smaller region"), na ke ek reject hone wala image. Injected-dependency shape AD-3 ka
  maqsad tha aur `screenshot.test.ts` bina chrome ke poora module drive karta hai
  (Constitution VIII).
- **Alternatives considered**: `captureBeyondViewport: true` se full-page shot phir
  downscale — rejected: v3.9.6 ka blank-screenshot defect isi CDP-first raste se aaya tha,
  is liye `captureVisibleTab` primary aur CDP fallback hai
  ([screenshot.ts:159-174](../../src/lib/screenshot.ts#L159-L174), comment
  [screenshot.ts:125-128](../../src/lib/screenshot.ts#L125-L128)). Doosra: cap se bara
  image chup-chaap drop kar dena — rejected, FR-011 saaf kehta hai text error return hoga.

## 5. Provider `usage` pehle, local estimate fallback — dono ka mix kabhi nahi

- **Decision**: `src/lib/contextMeter.ts` do alag sources deta hai aur module ka header
  comment call sites ko bandhta hai: "Callers must NOT take Math.max of the two"
  ([contextMeter.ts:1-11](../../src/lib/contextMeter.ts#L1-L11)). `fromUsage(usage)`
  ([contextMeter.ts:37-45](../../src/lib/contextMeter.ts#L37-L45)) teeno input counters joRta
  hai — `input_tokens + cache_creation_input_tokens + cache_read_input_tokens`.
  `estimateMessages(messages)` ([contextMeter.ts:67-73](../../src/lib/contextMeter.ts#L67-L73))
  local fallback hai, images flat `IMAGE_TOKEN_COST = 1600`
  ([contextMeter.ts:20](../../src/lib/contextMeter.ts#L20)). Thresholds
  `WARN_HEADROOM = 20_000` / `ERROR_HEADROOM = 10_000`, `levelFor`
  ([contextMeter.ts:78-83](../../src/lib/contextMeter.ts#L78-L83)) mein. Store ka selection
  rule dono jagah wohi hai: streaming ke andar `inputTokens > 0 ? inputTokens + outputTokens : estimateMessages(...)`
  ([store.ts:1578-1587](../../src/sidepanel/store.ts#L1578-L1587)) aur loop ke baad
  `if (finalConv && (!reported || fromUsage(reported).inputTokens === 0)) set({ contextUsed: estimateMessages(...) })`
  ([store.ts:2003-2009](../../src/sidepanel/store.ts#L2003-L2009)).
- **Rationale**: D8 tha ke `message_delta` ka `usage` paRha hi nahi jaata tha, is liye
  `AnthropicStreamEvent` ko `usage?: AnthropicUsage` ke saath widen karna paRa
  ([types.ts:84](../../src/lib/types.ts#L84)). Aur widening kaafi nahi thi: OpenAI-compat
  adapter apni synthesized stream mein `input_tokens` bhejta hai jo `0` se shuru hota hai
  ([openai-compat.ts:477](../../src/lib/openai-compat.ts#L477)) aur provider ke `usage` na
  bhejne par `0` hi `message_delta` mein chala jaata hai
  ([openai-compat.ts:561](../../src/lib/openai-compat.ts#L561)), is liye "usage maujood hai"
  kaafi nahi — `inputTokens > 0` hona shart hai. Cache counters ka
  additive hona zaroori hai kyunki cached prefix window mein baitha rehta hai, sirf sasta
  hota hai; sirf `input_tokens` paRhne wala meter cached conversation ko poore prefix ke
  baraabar kam batata. `Math.max` mana hai kyunki us se meter rounds ke darmiyan bina wajah
  uchhalta — Constitution Principle III teeno cheezein (cache counters joRna, images = 1600,
  aur local estimate hamesha maujood) explicitly maangta hai.
- **Alternatives considered**: Sirf provider `usage` par bharosa — rejected, 13 providers
  mein se kai `usage` bhejte hi nahi (Principle III ki apni wajah). Sirf local estimate —
  rejected, ~4-chars-per-token heuristic tool-heavy transcript par ghalat rehta hai jahan
  provider ka apna number maujood tha. Dono ka `Math.max` — rejected, upar wali wajah se.

## 6. Permission denial ek tool result hai, thrown error nahi

- **Decision**: `permissionRequired(tool, url, toolUseId)`
  ([permissions.ts:88-90](../../src/lib/permissions.ts#L88-L90)) ek plain data value
  `{ type: 'permission_required', tool, url, toolUseId }`
  ([permissions.ts:41-46](../../src/lib/permissions.ts#L41-L46)) banata hai; module mein kahin
  `throw` nahi. Faisla `decide(store, ctx)`
  ([permissions.ts:64-72](../../src/lib/permissions.ts#L64-L72)) mein pure hai, precedence:
  turn-scoped plan grant → durable `all_chats` → session-wide `session` → is conversation ka
  `site` grant → warna `ask`. Storage split `areaFor`
  ([permissions.ts:92-94](../../src/lib/permissions.ts#L92-L94)) enforce karta hai:
  `all_chats` `chrome.storage.local`, baqi `chrome.storage.session`; aur `loadGrants`
  ([permissions.ts:120-129](../../src/lib/permissions.ts#L120-L129)) har area ko usi scope par
  filter karta hai jo wo rakh sakta hai — galat jagah paRa grant ignore hota hai, honour nahi.
  `recordDecision` ([permissions.ts:133-152](../../src/lib/permissions.ts#L133-L152))
  `allow_once` aur `reject` par kuch bhi store nahi karta.
- **Rationale**: Constitution Principle IV ka literal shape yehi hai. Exception ke bajaye
  data hone ka faida agent loop mein nazar aata hai: gate ek `Promise` par rukta hai
  ([store.ts:1691-1695](../../src/sidepanel/store.ts#L1691-L1695)) aur `reject` par sirf
  unexecuted `tool_use` blocks strip hote hain taake history valid rahe
  ([store.ts:1697-1711](../../src/sidepanel/store.ts#L1697-L1711)) — task apni jagah se
  resume hota hai, crash nahi karta. `decide` ke pure hone ki wajah se poori precedence
  ladder `permissions.test.ts` mein bina chrome runtime test hoti hai (AD-4).
- **Alternatives considered**: `PermissionDeniedError` throw karke agent loop ke catch mein
  pakaRna — rejected: catch block ko error message parse karna paRta (kis domain, kis tool)
  aur ek genuine bug bhi permission prompt jaisa dikhta. Note: shipped panel gate
  `permissionRequired()` ko call nahi karta — wo `pendingApproval` UI par rukta hai; helper
  MCP/headless surface aur `permissions.test.ts:243-252` ke liye maujood hai (discrepancy
  list mein darj).

## 7. Purana `requireApproval` flag backward-compatible raha

- **Decision**: Naya per-domain model purane binary switch ke **ooper** ek alag function
  mein baitha: `decideWithSettings(store, ctx)`
  ([permissions.ts:82-86](../../src/lib/permissions.ts#L82-L86)) —
  `planMode === 'skip_all_permission_checks'` → `allow`; `!requireApproval` → `allow`; warna
  `decide(...)`. `decide` khud settings ke baare mein kuch nahi jaanta. Panel isi upper
  layer ko call karta hai ([store.ts:1674-1681](../../src/sidepanel/store.ts#L1674-L1681)),
  aur `DEFAULT_SETTINGS.requireApproval` `true` hi raha
  ([types.ts:306](../../src/lib/types.ts#L306)).
- **Rationale**: FR-039 ka matlab yeh tha ke jis user ne pehle approvals band ki hui thi
  usay upgrade ke baad naye grant prompts na milein — warna ek privacy-neutral upgrade
  practically ek regression banta. Do layers rakhne ka faida yeh hai ke `decide` pure aur
  chhota raha (sirf grants + domain), aur settings/plan-mode ka policy shor ek jagah jama
  ho gaya. Precedence ki tarteeb bhi jaan boojh kar yehi hai: `skip_all_permission_checks`
  sab se ooper, kyunki plan mode ka boss-mode equivalent hai
  ([store.ts:1686](../../src/sidepanel/store.ts#L1686)) — magar `execute_js` ka carve-out us
  se bhi ooper rehta hai ([store.ts:1652-1656](../../src/sidepanel/store.ts#L1652-L1656),
  gate [store.ts:1687-1688](../../src/sidepanel/store.ts#L1687-L1688)).
- **Alternatives considered**: `requireApproval` ko `permissionMode` enum mein migrate kar
  dena aur purani key drop karna — rejected: ek storage migration jiska faida sirf naming
  hota, aur ghalat hone par user ki "approvals off" choice chup-chaap ulat jaati.
  `requireApproval` ko `decide` ke andar hi check karna — rejected, us se `decide` ko
  `AppSettings` chahiye hota aur uski purity (AD-4) khatam ho jaati.

## 8. Native messaging WebSocket bridge ke saath, uski jagah nahi

- **Decision**: Dono transports ek hi frame protocol bolte hain
  ([bridgeProtocol.ts:1-24](../../src/lib/bridgeProtocol.ts#L1-L24)), is liye command handling
  `handleBridgeCommand` ([bridgeProtocol.ts:70](../../src/lib/bridgeProtocol.ts#L70)) mein ek
  hi baar likhi hai aur dono clients usay import karte hain
  ([mcpBridge.ts:19](../../src/mcpBridge.ts#L19),
  [nativeBridge.ts:15](../../src/lib/nativeBridge.ts#L15)). Executor bhi ek hi hai —
  `mcpExecutor` dono ko pass hota hai ([background.ts:1973](../../src/background.ts#L1973)
  aur [background.ts:1982](../../src/background.ts#L1982)). Native side
  `NATIVE_HOST_NAME = 'com.claude_free.bridge'`
  ([nativeBridge.ts:20](../../src/lib/nativeBridge.ts#L20)), exponential reconnect
  `RECONNECT_MIN_MS = 1_000` → `RECONNECT_MAX_MS = 30_000`
  ([nativeBridge.ts:22-23](../../src/lib/nativeBridge.ts#L22-L23)), aur `FATAL_DISCONNECT`
  regex ([nativeBridge.ts:28](../../src/lib/nativeBridge.ts#L28)) host missing / origin not
  allowed jaisi disconnect reasons par retry loop band kar deta hai. `kind` deliberately
  closed set hai — `'execute' | 'config' | 'ping'`
  ([bridgeProtocol.ts:15](../../src/lib/bridgeProtocol.ts#L15)) — aur unknown kind ka jawab
  `Unknown command kind: …` ([bridgeProtocol.ts:108](../../src/lib/bridgeProtocol.ts#L108)).
- **Rationale**: WebSocket relay us user ke liye kaam karta hai jo `bridge/server.mjs` chala
  sakta hai; native messaging us ke liye jo apne IDE ke saath ek stdio host install karta
  hai. Dono ko rakhna free tha kyunki protocol pehle hi ek tha. `kind` closed rakhne ki
  wajah contracts/mcp-target.md §5 hai: har nayi capability maujooda `execute` kind par ek
  naya `action` string ban kar aati hai, is liye relay ko kabhi update nahi karna paRta aur
  purana relay naye extension ke saath chalta rehta hai.
- **Alternatives considered**: Native messaging ko WebSocket ka replacement banana —
  rejected: MV3 native messaging ke liye user ko manifest file + (Windows par) registry key
  chahiye, jo relay ke `npm start` se kaafi zyada friction hai. Isi liye default off bhi hai
  (`nativeMessagingEnabled: false`, [types.ts:330](../../src/lib/types.ts#L330), sync
  [background.ts:1981-1984](../../src/background.ts#L1981-L1984)) — host installed na ho to
  kuch khulta hi nahi, yani FR-044 ka silent fallback ek non-event hai.

## 9. Alag `Claude (MCP)` tab group, aur `mcpGroupId` `chrome.storage.session` mein

- **Decision**: MCP-originated tabs ek shared group mein jaate hain —
  `MCP_GROUP_TITLE = 'Claude (MCP)'`, `GROUP_COLOR_MCP = 'purple'`
  ([tabGroups.ts:67-68](../../src/lib/tabGroups.ts#L67-L68)) — `ensureMcpGroup(tabId, windowId)`
  ([tabGroups.ts:185-216](../../src/lib/tabGroups.ts#L185-L216)) ke zariye, jo call site par
  origin `'mcp'` hone par chalta hai ([background.ts:1713-1717](../../src/background.ts#L1713-L1717));
  origin `handleComputerUse` ka teesra parameter hai (`ActionOrigin`,
  [background.ts:866](../../src/background.ts#L866)) aur `mcpExecutor` usay `'mcp'` bhejta hai
  ([background.ts:1967](../../src/background.ts#L1967)). Id `chrome.storage.session` key
  `mcpGroupId` mein persist hoti hai (`MCP_GROUP_ID_KEY`,
  [tabGroups.ts:84](../../src/lib/tabGroups.ts#L84); write
  [tabGroups.ts:129-131](../../src/lib/tabGroups.ts#L129-L131)). Confinement ke liye yeh group
  tracked hai — `isExtensionTrackedGroup` `isMcpGroupId` ko bhi count karta hai
  ([tabGroups.ts:251-256](../../src/lib/tabGroups.ts#L251-L256)) — magar
  `isExtensionGroupId` se **jaan boojh kar** bahar
  ([tabGroups.ts:237-242](../../src/lib/tabGroups.ts#L237-L242)).
- **Rationale**: Ek hi group hone par IDE se chalne wala session side panel ke group ko
  reshuffle karta aur user ka apna tab MCP ke tabs ke beech phans jaata. Alag group + tracked
  hona ka jorha yeh deta hai: panel MCP tab ke peeche band nahi hota, magar MCP group ka
  band hona panel ke group ko khatam nahi karta. `chrome.storage.session` isay Principle VI
  ke tehat service-worker teardown se bachata hai (module singleton mar jaata hai, group
  zinda rehta hai) lekin browser session ke saath khud khatam ho jaata hai — jo yahan
  matloob hai: nayi Chrome session ka purana "Claude (MCP)" group latch karna wohi
  "already opened in another tab" wala bug tha
  ([tabGroups.ts:86-90](../../src/lib/tabGroups.ts#L86-L90)). `.local` mein rakhna group id
  ko us ke tab group se zyada zinda kar deta.
- **Alternatives considered**: MCP tabs ko bhi `Claude Free` group mein rakhna — rejected,
  upar wali reshuffle wajah se. `mcpGroupId` ko `.local` mein durable rakhna — rejected: tab
  group ki lifetime browser session hai, is liye ek durable id agli session mein guaranteed
  stale hai. Per-window MCP group (jaisa extension group hai) — rejected: ek IDE ek hi
  extension socket se baat karta hai (AD-7), is liye per-window MCP group ka koi consumer
  nahi tha; `ensureMcpGroup` ka `windowId` sirf yeh tay karta hai ke group **banate** waqt
  kis window mein bane.

## 10. `extensionGroupId` singleton → `Map<windowId, groupId>`

- **Decision**: Module singleton ki jagah `const groupsByWindow = new Map<number, number>()`
  ([tabGroups.ts:80](../../src/lib/tabGroups.ts#L80)), aur us ke against saare predicates:
  `getExtensionGroupIdForWindow` ([tabGroups.ts:228-230](../../src/lib/tabGroups.ts#L228-L230)),
  `isExtensionGroupId` (map ke values par loop,
  [tabGroups.ts:239-242](../../src/lib/tabGroups.ts#L239-L242)), aur `clearExtensionGroup(groupId?)`
  jo id diye jaane par **sirf** us window ki entry hataata hai
  ([tabGroups.ts:276-294](../../src/lib/tabGroups.ts#L276-L294)). Session persistence array-of-pairs
  hai — `chrome.storage.session.set({ extensionGroupId: [...groupsByWindow] })`
  ([tabGroups.ts:121](../../src/lib/tabGroups.ts#L121)) — aur `restoreExtensionGroup`
  ([tabGroups.ts:91-114](../../src/lib/tabGroups.ts#L91-L114)) sirf pairs accept karta hai:
  pre-3.10 ki bare number value discard hoti hai, migrate nahi
  ([tabGroups.ts:96-97](../../src/lib/tabGroups.ts#L96-L97)).
- **Rationale**: Yeh spec ki sab se risky tabdeeli thi (plan.md risk R3): ek file, 11
  exports, saare `background.ts` se direct call hote hain, aur session storage ki shape hi
  badal rahi thi. Bug asli tha — ek profile ka ek hi group id hone se Window B ka panel
  Window A ke group ke against confine hota tha, aur `clearExtensionGroup` ek group ke band
  hone par tamaam windows ka bookkeeping saaf kar deta tha. Legacy value migrate na karna
  safe hai kyunki storage session-scoped hai: browser restart par wo key khud gayab hai, aur
  ek bare number ko kisi window par map karna sirf andaza hota. Mitigation ke tor par is
  file ke tests **refactor se pehle** likhe gaye —
  [tabGroups.test.ts:3-6](../../src/lib/tabGroups.test.ts#L3-L6) khud kehta hai: "These
  tests were written BEFORE the per-window refactor (T011) so the existing behaviour is
  pinned first".
- **Alternatives considered**: Purani numeric value ko "current window" par map kar ke
  migrate karna — rejected: restore ke waqt koi "current window" hi nahi hota (service
  worker startup), aur ghalat window par map hona theek wohi cross-window confinement bug
  banata jise yeh change theek kar raha hai. `Map` ke bajaye `windowId` ko har call par
  parameter banana aur koi cache na rakhna — rejected: `isExtensionGroupId` jaise sync
  predicates (jo `chrome.tabGroups.onRemoved` listener se call hote hain,
  [background.ts:227-236](../../src/background.ts#L227-L236)) ko async banana paRta.

## 11. Confinement `activeInfo.windowId` par, `lastFocusedWindow` par nahi

- **Decision**: `evaluateConfinement(windowId?)`
  ([background.ts:194-211](../../src/background.ts#L194-L211)) ab window optional parameter
  leta hai aur query us par branch karti hai —
  `windowId === undefined ? { active: true, lastFocusedWindow: true } : { active: true, windowId }`
  ([background.ts:198-200](../../src/background.ts#L198-L200)). Event listeners apna window
  thread karte hain: `chrome.tabs.onActivated` se `activeInfo.windowId`
  ([background.ts:222](../../src/background.ts#L222)) aur `chrome.tabs.onUpdated` se
  `tab.windowId` ([background.ts:224-226](../../src/background.ts#L224-L226)).
- **Rationale**: D2 yeh tha ke listener ke paas window id maujood thi magar `evaluateConfinement`
  usay phenk kar `lastFocusedWindow` query karta tha. Multi-window mein us ka nateeja ulta
  tha: Window B mein tab switch karne par faisla Window A ke active tab par hota, is liye
  ghalat window ka panel band hota (US3 ka exact scenario). `windowId` optional rakhna zaroori
  tha kyunki ek call site ke paas genuinely koi window nahi hoti — panel-open ke baad ka
  re-evaluate ([background.ts:1799](../../src/background.ts#L1799)) — us ke liye purana
  `lastFocusedWindow` behaviour bilkul theek hai.
- **Alternatives considered**: `windowId` ko required banana — rejected: panel-open wale
  raste ke paas dene ko kuch nahi tha, aur wahan `chrome.windows.getLastFocused` khud call
  karna sirf usi query ko ghuma kar dobara likhna hota. Har window ka apna
  `confinementLocked` state rakhna — rejected as out of scope: shipped code mein
  `confinementLocked` ab bhi ek module-level boolean hai
  ([background.ts:148](../../src/background.ts#L148)), yani per-window **evaluation** theek
  hai magar lock flag shared hai (discrepancy list mein darj).

## 12. `saveConversations` → read-merge-write, aur streaming conversation merge se bahar

- **Decision**: Store kahin bhi `saveConversations` ko direct call nahi karta — wo ab sirf
  `storage.ts` ke andar `upsertConversation`
  ([storage.ts:124-128](../../src/lib/storage.ts#L124-L128)) aur `removeConversation`
  ([storage.ts:131-135](../../src/lib/storage.ts#L131-L135)) ke andar se chalta hai
  ([storage.ts:126](../../src/lib/storage.ts#L126),
  [storage.ts:133](../../src/lib/storage.ts#L133)). `mergeConversations`
  ([storage.ts:112-120](../../src/lib/storage.ts#L112-L120)) same-id collision par newer
  `updatedAt` rakhta hai. Store ke saat upsert call sites hain
  ([store.ts:379](../../src/sidepanel/store.ts#L379),
  [881](../../src/sidepanel/store.ts#L881), [1095](../../src/sidepanel/store.ts#L1095),
  [1125](../../src/sidepanel/store.ts#L1125), [1174](../../src/sidepanel/store.ts#L1174),
  [2001](../../src/sidepanel/store.ts#L2001), [2039](../../src/sidepanel/store.ts#L2039))
  aur ek remove ([store.ts:899](../../src/sidepanel/store.ts#L899)). Live sync ek
  `chrome.storage.onChanged` listener hai
  ([store.ts:826-842](../../src/sidepanel/store.ts#L826-L842)) jis mein R2 guard yeh hai:
  `const safe = isStreaming && activeConversationId ? incoming.filter(c => c.id !== activeConversationId) : incoming;`
  ([store.ts:835-837](../../src/sidepanel/store.ts#L835-L837)).
- **Rationale**: D6 last-writer-wins data loss tha: har side panel apna document hai apni
  in-memory list ke saath, is liye Window A ka full-array write Window B ki nayi conversation
  chup-chaap delete kar deta tha (US1). `saveConversations` ko hataya nahi gaya kyunki merge
  helpers ko aakhir mein ek blind write chahiye hi — usay sirf ek internal detail bana diya
  gaya, aur `storage.test.ts:79-92` us defect ko as-is pin karta hai (do stale writers, doosra
  pehle wali conversation kha jaata hai).
  Streaming conversation ko merge se nikaalna is liye zaroori hai ke panel apne hi mid-stream
  write ka echo `onChanged` par paata hai; us echo ko adopt karna abhi stream ho rahe
  assistant message ko purane snapshot se replace kar deta — text ka wapas ghayab hona. Aur
  `updatedAt` ke `>=` tie-break ke bawajood echo ka snapshot barabar ya naya dikh sakta hai,
  is liye filter tie-break se zyada mazbooti se kaam karta hai.
- **Alternatives considered**: Merge ki jagah incoming list adopt kar lena (simple aur tez) —
  rejected, wo D6 ko doosri simt se wapas laata: writer wo conversation nahi jaanta jo yeh
  window abhi bana raha hai. Per-conversation storage keys (`conversation:<id>`) — rejected as
  out of scope: `getConversations`/HistoryPanel/options tamaam ek array key par bane hain, aur
  read-merge-write ne wohi data-loss theek kar diya bina storage layout badle.

## 13. Deterministic digest compaction ka default, model summary opt-in

- **Decision**: `buildCompactionDigest`
  ([store.ts:352-361](../../src/sidepanel/store.ts#L352-L361)) pehle deterministic
  `summarizeDropped(...)` banata hai; `settings.compactionMode !== 'model'` par wohi wapas
  chala jaata hai. Model mode par `requestModelSummary`
  ([store.ts:320-348](../../src/sidepanel/store.ts#L320-L348)) ek non-streaming request bhejta
  hai aur `!resp.ok`, empty text, ya kisi bhi throw par `''` deta hai — caller `summary || digest`
  likhta hai aur `catch` bhi `digest` deta hai, yani compaction kabhi turn fail nahi kar sakti.
  Default `compactionMode: 'digest'` ([types.ts:329](../../src/lib/types.ts#L329)).
- **Rationale**: FR-056 ki shart yehi hai — compaction ek housekeeping step hai, us ki
  nakami user ka task nahi rok sakti. Deterministic default rakhne ki teen wajah: mode
  `'digest'` mein koi extra provider call hi nahi hota (free/rate-limited providers par ek
  turn ke andar do requests mehngi hain), digest reproducible hai, aur wo us waqt bhi kaam
  karta hai jab model khud hi context limit par hit kar raha ho. Compaction **stored**
  conversation par chalti hai — `upsertConversation` ke saath persist hoti hai
  ([store.ts:1087-1095](../../src/sidepanel/store.ts#L1087-L1095)) — aur ek visible marker
  chhoRti hai (`COMPACTION_MARKER_PREFIX = '[Context compacted — '`,
  [store.ts:265](../../src/sidepanel/store.ts#L265)), taake saving persist ho (FR-059). Ek
  chhota faisla isi se juRa hai: compaction ke baad `lastUsage: null` set hota hai
  ([store.ts:1096-1098](../../src/sidepanel/store.ts#L1096-L1098)) kyunki provider ka number
  pre-compaction history ka tha — AD-5 ka "never mix" yahan bhi lagta hai.
- **Alternatives considered**: Model summary ko default banana — rejected: har compaction ek
  extra billed/rate-limited request bana deti, aur us request ki nakami sab se zyada tab hoti
  jab context already bhara hua ho, yani theek us waqt jab compaction ki zaroorat hai.
  Note: spec FR-055 "11-section template, `maxTokens: 10000`" kehta hai; shipped code ek
  teen-line instruction ([store.ts:309-313](../../src/sidepanel/store.ts#L309-L313)) aur
  `max_tokens: 512` ([store.ts:336](../../src/sidepanel/store.ts#L336)) use karta hai
  (discrepancy list mein darj).

## 14. `pdfjs-dist` lazy `import()` ke peeche

- **Decision**: PDF parsing sirf demand par load hoti hai — `loadPdfDocument`
  ([fileIngest.ts:156-163](../../src/lib/fileIngest.ts#L156-L163)) ke andar
  `await import('pdfjs-dist')` aur worker bhi dynamic:
  `await import('pdfjs-dist/build/pdf.worker.mjs?url')`, phir
  `pdfjs.GlobalWorkerOptions.workerSrc = worker.default`. Vite `?url` ko emitted asset par
  rewrite karta hai, is liye worker extension origin se load hota hai aur MV3 CSP
  `script-src 'self'` ([manifest.json:93](../../manifest.json#L93)) waisa hi raha — koi naya
  remote origin add nahi hua (NFR-004).
- **Rationale**: pdfjs ~1 MB+ ka bundle hai (plan.md risk R4) aur `background.js` ek MV3
  service worker hai jo har event par dobara evaluate hota hai — us mein pdfjs ka baith jaana
  wake-up latency par seedha asar hota. Honest number: `dist/background.js` **44,633 →
  60,310 bytes** hai (v3.9.6 ka committed bundle vs aaj ka), yani is release mein ~15.7 KB
  baRha — T093 ka "size na baRhe" ([tasks.md](tasks.md) T093, lines 538-540) literal maane
  mein poora nahi hua. Magar wo growth pdfjs ki
  nahi hai: `dist/background.js` mein `pdfjs` ya `GlobalWorkerOptions` ka koi match nahi, aur
  pdfjs assets side-panel-only hain — `dist/assets/pdf.worker-BgryrOlp.mjs` 2,209,730 bytes
  aur `dist/assets/chunks/pdf-CcZYcL52.js` 365,121 bytes, jo `dist/sidepanel.html` ke chaar
  `modulepreload` links mein shaamil nahi. Growth ka source is release ka apna background code
  hai (tabContext, screenshot budgeting, MCP origin, console/network tools).
- **Alternatives considered**: Static top-level `import 'pdfjs-dist'` — rejected: Vite usay
  side-panel entry chunk mein hi bundle kar deta aur ~2.5 MB har panel open par parse hota,
  chahe user ne kabhi PDF attach na kiya ho. Worker ko CDN se load karna
  (`cdnjs`/`unpkg` par `workerSrc`) — rejected do wajah se: ek naya `connect-src`/`script-src`
  origin Principle V ke tehat review-worthy change hai, aur wo extension ko offline PDF
  parsing se mehroom kar deta.

## 15. Bucket C — jo jaan boojh kar nahi banaya

- **Decision**: Nau capabilities officially out of scope hain aur shipped code mein bilkul
  maujood nahi ([spec.md](spec.md) "Out of scope", lines 43-48): kisi bhi qism ki telemetry
  (Sentry / Datadog / Segment / Statsig / Honeycomb), workflow recording + GIF export, OAuth /
  claude.ai account auth, artifacts rendering, bundled model-selector UI, 19-language i18n,
  new-tab override, Arc split-view, aur server-side remote config. Verify: `src/` mein
  `sentry|datadog|segment\.io|statsig|honeycomb|posthog|amplitude|mixpanel` ka ek bhi match
  nahi; `manifest.json` mein `chrome_url_overrides`, `default_locale`, `oauth2` ya `identity`
  koi nahi.
- **Rationale**: Principle V (NON-NEGOTIABLE) telemetry, crash reporting, session replay,
  feature-flag service aur remote config ko naam le kar mana karta hai, aur outbound requests
  ko teen tak mehdood karta hai: user ka chuna hua provider, user ka apna localhost bridge, ya
  wo URL jo user ne khud diya. Isi principle ke tehat naya `connect-src` origin bhi
  review-worthy change hai — is release mein ek bhi add nahi hua (NFR-004,
  [manifest.json:93](../../manifest.json#L93)). Baqi chaar (GIF export, artifacts, model-selector
  UI, Arc split-view) telemetry nahi hain magar in ka out-of-scope hona zaroori tha: teen
  architectural gaps aur do darjan parity kaamon ke saath in ka bundle hona review surface ko
  itna baRa kar deta ke koi bhi cheez theek se verify na hoti — Principle VIII ke gates har
  commit par chalte hain, is liye scope ka chhota rehna functional zaroorat hai, taste nahi.
- **Alternatives considered**: Ek opt-in, off-by-default error reporter (crash counts sirf,
  page content nahi) — rejected: Principle V ka NON-NEGOTIABLE tag "opt-in" par exception
  nahi deta, aur ek installed-but-disabled SDK bhi bundle mein baith kar audit surface aur
  supply-chain risk laata hai. i18n scaffolding (`default_locale` + `_locales/en`) ab daal
  dena taake baad mein saste mein 19 languages aa sakein — rejected as speculative
  generality: 19 catalogs ke bina scaffolding sirf ek indirection hai, aur `chrome.i18n`
  baad mein bhi additive hai.

## 16. Bridge authentication jaan boojh kar taakheer mein

- **Decision**: `bridge/server.mjs` is release mein **unauthenticated hi raha**, aur yeh ek
  darj shuda deferred non-goal hai, bhoola hua kaam nahi. Facts: relay
  `127.0.0.1:8472` par sunta hai (`const PORT = Number(argValue('--port') || process.env.CLAUDE_BRIDGE_PORT || 8472)`,
  [server.mjs:37](../../bridge/server.mjs#L37)); har JSON response par
  `'Access-Control-Allow-Origin': '*'` jaata hai
  ([server.mjs:205](../../bridge/server.mjs#L205), preflight
  [server.mjs:274](../../bridge/server.mjs#L274)); `POST /execute` sirf
  `typeof action.action === 'string'` validate karta hai, koi token nahi
  ([server.mjs:303-306](../../bridge/server.mjs#L303-L306)); aur naya WebSocket upgrade
  purane extension socket ko replace kar deta hai — `log('replacing previous extension connection')`
  phir `extension.socket.destroy()`
  ([server.mjs:377-385](../../bridge/server.mjs#L377-L385)), sirf path check
  `url !== '/extension'` ([server.mjs:362](../../bridge/server.mjs#L362)) ke saath. Nateeja: jo
  page user khol raha ho wo bridge ko POST kar sakta hai, aur koi bhi local process extension
  socket claim kar sakta hai. README is warning ko carry karta hai
  ([README.md:104-115](../../README.md#L104-L115)), aur contracts/mcp-target.md §6 isay spec
  003 par defer karta hai ([contracts/mcp-target.md](contracts/mcp-target.md) §6, lines
  98-111). Proposal wahan yeh hai: bridge token + origin check.
- **Rationale**: Is spec ka scope MCP **targeting** theek karna tha (G2/D11), aur wo tabdeeli
  jaan boojh kar bridge ko chhoo kar nahi hui — target fields action object ke andar safar
  karte hain, is liye relay ka code untouched raha (contracts/mcp-target.md §1). Auth add
  karna is se bilkul mukhtalif shape ka kaam hai: token generation aur storage, extension side
  par handshake, `POST` clients (IDE, curl) ka update, aur ek migration story un users ke liye
  jinke paas purana relay chal raha hai — yani ek breaking protocol change ek release ke andar
  jo pehle hi 70 FRs carry kar rahi hai. Is liye faisla yeh nahi tha ke "risk nahi hai", balke
  yeh ke risk ko **likh** kar aur user ko README mein saaf bata kar defer kiya jaye. Yeh
  Principle V ke khilaf nahi hai: bridge user ka apna localhost hai, koi remote endpoint nahi.
- **Alternatives considered**: Jaldi mein ek shared-secret query param add kar dena — rejected:
  query strings relay ke apne logs (`vlog`) aur process listings mein leak hoti hain, aur ek
  aisa half-measure "authenticated" ka jhoota ehsaas deta jab ke `Access-Control-Allow-Origin: '*'`
  ab bhi khula hai. Bridge ko default off kar dena — rejected: wo already opt-in hai
  (`settings.mcpConnected` par auto-start, [background.ts:1970-1976](../../src/background.ts#L1970-L1976)),
  is liye us se sirf maujooda MCP users ka kaam rukta aur ek bhi attack surface band na hoti.
