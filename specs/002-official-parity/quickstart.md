# Quickstart: verifying official-parity agentic browser control

Manual + scripted verification steps, `spec.md` ke **Acceptance criteria** (13 items) aur
**User scenarios** (US1–US12) ke saath ek-ek mapped. Har section apne aap mein
independently testable hai — poora spec khatam hone ka intezaar zaroori nahi.

## Setup

```bash
npm install
npm run build      # vite build → dist/
```

Chrome → `chrome://extensions` → **Developer mode** on → **Load unpacked** → `dist/`
select karein. Pehle se installed extension upgrade kar rahe hain to reload ↻ icon
dabayein aur side panel band kar ke dobara kholein — panel apna JS context alag rakhta
hai aur warna khushi se purana bundle chalata rehta hai.

**Reload ke baad Chrome approval maangega.** v3.10.0 teen nayi permissions add karti hai
— `alarms`, `notifications`, `nativeMessaging` (manifest mein maujood, confirmed) — is
liye Chrome extension ko disable kar ke re-approve ka prompt dikhata hai. Yeh expected
hai, koi failure nahi. Verify karne ka sabse aasaan tareeqa: `chrome://extensions` par
version **3.10.0** paRhna chahiye, warna naya build load hi nahi hua aur neeche ke tamaam
steps bemaani hain.

## Automated checks

Manual walkthrough se pehle teeno commands chalayein:

```bash
npm run type-check   # tsc --noEmit — clean exit, zero errors
npm test             # 473 vitest tests / 26 files + 52 node:test = 525 passing
npm run build        # production build → dist/, green
```

`npm test` do runners ka combination hai: `vitest run && node --test tests/specs.test.mjs`.
Dono ka pass hona NFR-001 ki poori shart hai. Note: CI committed `dist/` ko
byte-for-byte verify karta hai, is liye agar aap source badal ke `npm run build` chalate
hain to `dist/` bhi commit karna hoga — warna CI red hoga chahe tests green hon.

## AC-1 / US1: do windows, do conversations

1. Window A mein panel kholein (`Ctrl+E`), ek message bhejein.
2. Nayi Chrome window B kholein, wahan bhi panel kholein, ek alag message bhejein.
3. Dono windows mein History kholein.
4. **Expect**: **dono** conversations list mein maujood hain. Purana behaviour yeh tha ke
   Window A ka save Window B ki conversation chup-chaap delete kar deta tha — agar ab bhi
   ek conversation ghaib ho jaye to yeh us silent-delete regression ki wapsi hai
   (FR-064 ka read-merge-write path tootra hai).
5. Window A mein "New chat" dabayein, Window B ki History dekhein bina reload kiye.
6. **Expect**: nayi conversation B ki list mein live aa jaati hai
   (`chrome.storage.onChanged` merge), aur B ki apni streaming conversation ko koi
   nuqsaan nahi hota.

## AC-2 / US2: MCP tab targeting

1. `mcp-server` build kar ke IDE (Claude Desktop / Cursor / VS Code) se connect karein,
   Settings mein **MCP Connection** on rakhein.
2. IDE se `browser-list-tabs {}` chalayein — tab ids note karein.
3. Focus jaan-boojh kar kisi doosri window par le jayein.
4. Ab `browser-execute { "action": "screenshot", "target_tab_id": 481 }` chalayein
   (481 ki jagah apna id).
5. **Expect**: wohi targeted tab paRha/capture hota hai, chahe focus kahin aur ho.
   Parameter ka naam `target_tab_id` hai — `tabId` bhejna schema-level par ignore hoga aur
   aap chupke se last-focused fallback par chale jayenge, jo is criterion ka poora ulta
   hai.
6. Bina `target_tab_id` dobara chalayein.
7. **Expect**: purana last-focused-window behaviour barqarar — invalid ya group se bahar
   id par result mein saaf reason likha aata hai, silent wrong-tab execution nahi
   (FR-007).

## AC-3 / US3: per-window group confinement

1. Window A mein agent se 2–3 tabs khulwayein — yeh `Claude Free` group mein aayenge.
2. Window B alag se khol kar wahan bhi panel chalayein.
3. Window A mein group se **bahar** ka tab click karein.
4. **Expect**: sirf A ka panel hide hota hai; B chalta rehta hai. Dono panel ek saath
   hide honay ka matlab hai `evaluateConfinement` phir `lastFocusedWindow` par gir gaya
   hai.

**Scope note**: FR-069 ke tehat evaluation ab per-window (`activeInfo.windowId`) hoti hai,
lekin `confinementLocked` ab bhi ek shared module-level boolean hai — yaani lock ka
scope per-window nahi hua. Tez back-to-back window switching mein ek window ka lock
doosri ki evaluation ko skip kara sakta hai. Yeh recorded partial hai, naya bug nahi.

## AC-4 / US4: tabContext har result mein

1. Koi bhi tool chalwayein — `read_page`, `click`, `type`, `screenshot`, `get_page_text`.
2. Transcript mein tool_result block expand karein.
3. **Expect**: result ke saath ek alag `text` block hai jis mein JSON envelope hai:
   `currentTabId`, `executedOnTabId`, `availableTabs[{id,title,url,groupId,active}]`,
   `tabCount`. Yeh **alag** block hona chahiye — maujooda text/image result ka shape
   badalna FR-002 ki khilaf-warzi hai.
4. Confinement on kar ke dobara dekhein.
5. **Expect**: `availableTabs` sirf tracked groups ke tabs dikhata hai (FR-003).
6. Ab `web_search` ya `web_fetch` chalayein.
7. **Expect**: in research actions ke saath `tabContext` **nahi** aata (FR-004) — aana
   bug hai.

## AC-5 / US5: screenshot budgeting aur glow

1. Ek bahut baRa/lamba page kholein (e.g. koi long documentation page ya infinite feed).
2. Agent se screenshot lein.
3. **Expect**: image bina error return hoti hai — quality ladder (`0.85` → `0.1`, step
   `0.05`) ke baad base64 length `1_398_100` cap ke andar. Ladder ke baad bhi bara ho to
   image ki jagah ek actionable **text** error milta hai, silent failure nahi (FR-011).
4. Screenshot ko zoom kar ke dekhein.
5. **Expect**: extension ka apna glow indicator image mein nazar nahi aata (action se
   pehle hide + `50 ms` wait, baad mein `100 ms` par wapas).

**Scope note**: FR-012 keh raha hai ke har screenshot result mein final quality aur byte
size report hoga. Implementation dono values compute karti hai magar unhein result text
mein surface nahi karti — verifier ko yeh numbers transcript mein nahi milenge. Recorded
partial.

## AC-6 / US6: context meter aur compaction

1. Ek lambi conversation chalayein (ya baRi files attach karein) taake token usage
   baRhe.
2. Header par context chip dekhein.
3. **Expect**: `used / limit` text + thin progress bar. Warn threshold
   (`window − 20_000`) par amber, `0.9` par red.
4. Chip par click karein.
5. **Expect**: `/compact` chalti hai aur conversation mein ek muted marker chhoRti hai;
   compaction **stored** conversation par hoti hai taake saving persist ho.
6. `settings.autoCompact` on + `compactThreshold` `0.75` ke saath threshold cross
   karayein.
7. **Expect**: auto-compaction khud chalti hai, wohi marker aata hai, task nahi rukta.

**Scope note**: FR-055 ka optional model-summary mode 11-section template aur
`maxTokens: 10000` maangta hai. Jo bana hai wo ek 3-line instruction hai `max_tokens: 512`
par — yaani summary bohat chhoti hai. Deterministic `summarizeDropped` digest default hai
aur model call fail par fallback bhi wohi hai (FR-056 poora), is liye task kabhi
compaction ki wajah se rukta nahi. Recorded partial.

## AC-7 / US7: knowledgebase upload aur error taxonomy

1. Ek hi saath attach karein: `knowledgebase.pdf`, `task.md`, ek PNG, ek chhoti MP4, aur
   ek `.exe`.
2. Composer mein chips dekhein.
3. **Expect**: har file ka chip apni sahi kind ke saath — pdf / text / image / video —
   aur `.exe` par saaf **unsupported** chip. Koi file khamosh discard nahi hoti (FR-026);
   chip ka ghayab hona hi failure hai.
4. Model se PDF aur MD ka content quote karwayein, phir video ke kisi frame par sawaal
   karein.
5. **Expect**: dono documents ka text quote hota hai; video ke sampled frames (default 6)
   par jawab milta hai.
6. Alag alag try karein: per-file size cap se baRi file, password-protected PDF, bahut
   baRa PDF, duplicate attachment, forbidden filename characters.
7. **Expect**: har case ka apna alag, actionable message — generic "failed" nahi.

## AC-8 / US8: slash commands, retry, ArrowUp history

1. Khaali composer mein `/` type karein.
2. **Expect**: autocomplete popover khulta hai jis mein `/retry`, `/compact`, `/context`,
   `/thinking`, `/new`, `/clear`, `/help` maujood hain. ArrowUp/ArrowDown/Tab/Enter/Escape
   se navigate hota hai.
3. Ek turn chalne dein, phir `/retry` bhejein.
4. **Expect**: aakhri assistant message aur uske baad ke tool_result messages hat jaate
   hain, aakhri user content dobara bheja jaata hai.
5. Aakhri assistant message par retry icon dhoondein; streaming ke dauran bhi dekhein.
6. **Expect**: icon maujood hai aur streaming ke dauran disabled rehta hai.
7. Khaali composer mein ArrowUp dabayein (caret pehli line par ho).
8. **Expect**: pichhla message wapas aata hai; `inputHistory` persist hoti hai, cap 50.
   Popover khula ho to popover jeetega, history nahi.

**Scope note**: FR-057 ka aakhri hissa — "plus saved shortcuts" — nahi bana. Saved
shortcuts storage aur MCP tools (`browser-shortcuts`, `browser-run-shortcut`) kaam karte
hain, lekin wo composer ke `/` menu mein project nahi hote (FR-048 pending). `/` popover
mein sirf built-in commands milenge; saved prompt na dikhna expected hai.

## AC-9 / US8 (thinking): show/hide

1. Settings mein `showThinking` off karein, phir aisa turn chalayein jo thinking produce
   kare.
2. **Expect**: thinking blocks poori tarah gayab — collapsed nahi, absent.
3. `/thinking on` bhejein, wohi turn dobara.
4. **Expect**: blocks wapas; `thinkingExpanded` true par khule hue.
5. Kisi OpenAI-compatible provider par test karein jo `reasoning_content` / `reasoning`
   deltas bhejta hai.
6. **Expect**: adapter unhein `thinking` block par map karta hai, is liye switch har
   provider par kaam karta hai (FR-063), sirf Anthropic-native par nahi.

**Scope note**: FR-023/FR-024 ka `turn_answer_start` tool register nahi hua. Turn
boundary ek `turnPhase` state machine se track hoti hai, tool call se nahi — is liye
transcript mein `turn_answer_start` naam ka koi tool_use nazar nahi aayega, aur system
prompt mein us ka contract bhi nahi hai. Recorded partial.

## AC-10 / US9: per-domain permissions

1. Ek aisi domain par jayein jahan pehle koi action na kiya ho, aur agent se click/type
   karwayein.
2. **Expect**: action se pehle permission prompt: once / always this site / for all chats
   / reject.
3. "always this site" chunein, phir usi domain par doosra action karwayein.
4. **Expect**: dobara nahi poochha jaata — grant per-domain key ke saath
   `chrome.storage.local` (durable) mein hai. `session_only` chunne par grant
   `chrome.storage.session` mein jaata hai aur browser restart par khatam.
5. "reject" chunein.
6. **Expect**: agent ko structured denial milta hai, crash nahi.
7. Settings → grants list kholein, revoke karein, phir wohi action dobara.
8. **Expect**: prompt wapas aata hai.
9. Purani setting `requireApproval: true` ke saath test karein.
10. **Expect**: backward-compatible — naya model us par build hai, usay tordta nahi
    (FR-039).

**Scope note**: FR-036 keh raha hai denial ek tool result hoga
`{ type:'permission_required', tool, url, toolUseId }`. `permissionRequired()` helper
maujood aur tested hai magar production mein uska koi call site nahi — panel asal mein
ek `pendingApproval` UI promise use karta hai. Yaani user-facing flow poora chalta hai,
lekin model ko wo structured tool result nahi milta. Recorded partial.

## AC-11 / US10: plan mode

1. Settings se plan mode on karein (`follow_a_plan`); baaqi modes `ask` (default) aur
   `skip_all_permission_checks` hain.
2. Multi-step task dein.
3. **Expect**: agent pehle `update_plan({ steps })` call karta hai aur steps user ko
   approve/reject ke liye dikhata hai — plan se pehle koi browser action nahi.
4. Approve karein.
5. **Expect**: us turn ke liye domain-scoped grant lagta hai
   (`setTurnApprovedDomains`) aur agent chal paRta hai bina har step par dobara poochhe.
6. Nayi plan par Reject karein.
7. **Expect**: agent ko structured feedback jaata hai aur wo gracefully rukta hai —
   exception ya khaali turn nahi.

## AC-12 / US11: scheduled tasks

1. Ek task set karein — cadence options `once`, `daily`, `weekly`, `monthly`, `annually`.
   Verification ke liye `once` ko do minute baad par rakhein.
2. Chrome khula rehne dein (side panel band ho to bhi chalega — `chrome.alarms` service
   worker ko jagata hai).
3. **Expect**: alarm par task chalta hai aur `chrome.notifications` se result ka
   notification aata hai. `notifications` permission na hone par notification khamoshi se
   ghayab hoga — is liye Setup ka re-approve step skip na karein.
4. Run log dekhein (`scheduledTaskLogs` in `chrome.storage.local`).
5. **Expect**: run entry maujood — timestamp aur outcome ke saath.
6. `daily` task set kar ke `chrome://extensions` se service worker stop karein, phir
   wake karayein.
7. **Expect**: alarm bacha rehta hai (one-shot alarm `nextRun()` se re-arm hota hai),
   in-memory state par depend nahi karta.

## AC-13 / US12: console aur network tools

1. Ek page kholein jo console errors aur failed network requests dono paida karta ho.
2. Agent se `read_console_messages({ onlyErrors: true })` chalwayein.
3. **Expect**: sirf errors, poora `read_page_state` round lagaye baghair.
4. `read_network_requests({ urlPattern: '...', limit: 20 })` chalwayein.
5. **Expect**: filtered requests list.
6. Dono tools dobara bina `clear` chalayein.
7. **Expect**: wohi entries phir milti hain — `clear: false` default hai, drain sirf
   explicit `clear: true` par (FR-030). Pehle call par buffer khaali ho jana bug hai.
8. `tabId` ke saath chalayein.
9. **Expect**: usi tab ka capture — dono tools maujooda `consoleErrorsByTab` /
   `networkErrorsByTab` layer reuse karte hain, nayi capture logic nahi.

## Known non-goals during verification

Yeh sab pehle se **record** shuda hain — verification ke dauran naya finding samajh kar
file na karein.

**Bridge authentication.** Relay `127.0.0.1:8472` par sunta hai,
`Access-Control-Allow-Origin: *` serve karta hai, aur **unauthenticated** hai — koi bhi
local process (ya loopback tak pohnchne wala koi bhi origin) commands bhej sakta hai.
Yeh jaan-boojh kar spec **003** par deferred hai; is pass mein isay verify ya "fix" na
karein.

**Bucket C — kabhi bana hi nahi** (spec.md ka "Out of scope", Constitution Principle V):
telemetry kisi bhi shakal mein (Sentry / Datadog / Segment / Statsig / Honeycomb),
workflow recording + GIF export, OAuth / claude.ai account auth, artifacts rendering,
bundled model-selector UI, 19-language i18n, new-tab override, Arc split-view, aur
server-side remote config. In ka na hona expected hai.

**Recorded partials** (upar apne sections mein bhi likhe hue hain, yahan ek jagah):

| FR | Kya record hua |
|---|---|
| FR-012 | Screenshot quality/byte size compute hoti hai magar result text mein surface nahi hoti. |
| FR-055 | Model-summary compaction ek 3-line instruction hai `max_tokens: 512` par — spec ka 11-section / 10000-token template nahi. |
| FR-057 / FR-048 | Saved shortcuts composer ke `/` menu mein wired nahi; storage aur MCP tools kaam karte hain. |
| FR-023 / FR-024 | `turn_answer_start` tool maujood nahi; turn boundary ek `turnPhase` state machine se. |
| FR-036 | `permissionRequired()` ka production call site nahi; panel `pendingApproval` UI promise use karta hai. |
| FR-042 | Native messaging aur WebSocket **dono** transports concurrently chalte hain — first-to-connect-wins nahi. |
| FR-069 | Confinement evaluation per-window hai magar `confinementLocked` ab bhi ek shared module boolean. |

