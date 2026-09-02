# Claude Free Extension Constitution

Yeh dastaveiz is repo ke non-negotiable usool tay karti hai. Har spec, plan, task aur
code review isi ke against verify hoga. Jahan koi doosri guidance (CLAUDE.md, purani
spec, ya kisi reference build ka behaviour) is se takraye, **yeh constitution jeetegi**.

## Core Principles

### I. CDP-First Execution (NON-NEGOTIABLE)

Har user-input simulation `chrome.debugger` (CDP 1.3) ke zariye hogi —
`Input.dispatchMouseEvent`, `Input.dispatchKeyEvent`, `Input.insertText`,
`Runtime.evaluate`, `DOM.setFileInputFiles`. DOM-level synthesized events
(`element.click()`, manual `KeyboardEvent`) sirf tab jaiz hain jab CDP surface hi
maujood na ho, aur us soorat mein code mein wajah likhi jayegi.

Wajah: MV3 extension pages `script-src 'self'` par chalte hain, is liye injected code
mein `new Function`/`eval` refuse hota hai — `execute_js` sirf CDP se mumkin hai. Aur
synthesized events trusted nahi hote, is liye modern web apps (React/Vue controlled
inputs, drag targets, file pickers) unhein ignore kar dete hain.

### II. Explicit Tab Targeting + tabContext Echo (NON-NEGOTIABLE)

1. Har browser tool ek **optional** `tabId` accept karega. Diya gaya ho to
   `getEffectiveTabId()` usay validate karega (tab maujood hai, usable hai, aur
   extension ke group ka member hai). Validation fail ho to graceful fallback hoga,
   khamosh galat-tab par kaam **nahi**.
2. Har tool ka result ek `tabContext` echo karega: `currentTabId`, `executedOnTabId`,
   `availableTabs`, `tabCount`. Model ko kabhi andaza nahi lagana parega ke wo kis tab
   par hai.
3. Ambient state (`lastFocusedWindow`) sirf **aakhri** fallback hai, kabhi pehla
   choice nahi.

Wajah: aaj `mcpExecutor` `undefined` window pass karta hai, is liye MCP hamesha
last-focused window ke active tab par chalta hai — do windows khuli hon to yeh
non-deterministic hai.

### III. Provider-Agnostic Accounting

Token accounting provider ke `usage` par depend nahi karegi. Provider ka `usage`
mile to use *behtar* answer ke tor par lein, magar hamesha ek local estimate maujood
ho: images flat **1600 tokens**, text `estimateTokens()` se. `input_tokens` ke saath
`cache_creation_input_tokens` + `cache_read_input_tokens` bhi joRe jayenge.

Wajah: OpenAI-compat streaming path mein `input_tokens` hardcoded `0` aata hai, aur
13 providers mein se kai `usage` bhejte hi nahi. Meter phir bhi sach bolna chahiye.

### IV. Permissions as Data, Not Exceptions

Permission denial ek **tool result** hai, thrown error nahi. Shape:
`{ type: 'permission_required', tool, url, toolUseId }`. Agent loop isay padh kar user
se poochta hai; wo crash nahi karta, aur task apni jagah se resume hota hai.

Scope per-domain hoga: allow once / always this site / for all chats / session-only /
revoke. Binary `requireApproval` backward-compatible default rahega.

### V. Local-Only Data, Zero Telemetry (NON-NEGOTIABLE)

Koi analytics, crash reporting, session replay, feature-flag service, ya remote
config **nahi**. Koi outbound request sirf (a) user ke chune hue model provider,
(b) user ke apne localhost bridge, ya (c) user ne khud jo URL diya us tak jayegi.
Conversations, API keys, memory, plans, shortcuts — sab `chrome.storage.local`
(`unlimitedStorage`) mein, kabhi `chrome.storage.sync` mein nahi (8 KB per-item cap
`systemPrompt` par phat jaata hai).

Koi naya `connect-src` origin manifest CSP mein add karna ek review-worthy change hai
aur spec mein justify hoga.

### VI. MV3 Restart Survival

Service worker kabhi bhi mar sakta hai aur top-level dobara evaluate hota hai. Is liye:
in-memory state par kabhi depend na karein. Har long-lived cheez ya to
`chrome.storage.session` (session-scoped) ya `chrome.storage.local` (durable) mein
persist hogi, aur `globalThis`-cached handlers idempotent honge (dobara register hone
par duplicate na banayein).

`ExecutionJournal` hi task ka sach hai — round, history, `activeTabId`, `activeGroupId`,
`openedTabIds`, `pendingAction`.

### VII. Reference Code Read-Only Hai

Reverse-engineered ya legacy build ka koi file, bundle, ya asset is repo ke `src/`
mein copy **nahi** hoga. Sirf *behaviour* port hota hai, code nahi. Purani spec
directories (`specs/001-*`, `sp.specs/`, root ke legacy `assets/`) immutable hain —
naya kaam nayi numbered directory mein.

Wajah: reference build ke andar non-Anthropic proxy domains aur ek byte-identical
extension `key` hai. Uska code mix karna licensing aur security dono taur par ghalat
hai.

### VIII. Quality Gates Before Commit (NON-NEGOTIABLE)

Har commit se pehle, isi tarteeb mein, sab green hone chahiye:

```
npm run type-check     # zero errors
npm run test           # vitest + node --test, zero failures
npm run build          # dist/ regenerate
```

`dist/` commit hota hai aur CI usay byte-for-byte verify karta hai — is liye source
change ke saath `dist/` rebuild karna hissa hai commit ka, alag step nahi. Nayi logic
ke saath uska test usi commit mein aata hai. Reverts se bachne ke liye: koi bhi
behaviour jo bug tha, uska regression test likha jayega.

## Additional Constraints

**Stack:** Manifest V3, React 18, TypeScript (strict), Vite 6, Zustand, vitest.
Runtime dependencies minimum rakhein; har nayi dependency exact version par pin hogi
aur uska bundle-size asar spec mein likha jayega. `background.js` mein bhaari library
(e.g. `pdfjs-dist`) kabhi nahi — aisi cheezein sirf side panel chunk mein, lazy
`import()` ke peeche.

**Provider neutrality:** koi bhi feature kisi ek provider par depend nahi karega.
Anthropic-only capability ho to OpenAI-compat adapter mein uska translation likhna
feature ka hissa hai (misal: `reasoning_content` delta → `thinking` block).

**Errors as instructions:** tool error message model ke liye ek actionable hidayat
hoga, stack trace nahi. "Element ref_12 obscured by ref_9 — dismiss it first" acceptable
hai; "TypeError: undefined" nahi.

**Comments:** code mein comment sirf tab jab wo *kyun* bataye, *kya* nahi. Existing
file ki comment density se match karein.

## Development Workflow

1. **Constitution** — yeh file. Amendment ke baghair koi principle nahi toota.
2. **Specification** — `specs/NNN-slug/spec.md`: user-facing behaviour, functional
   requirements (FR-###), acceptance criteria. Implementation detail nahi.
3. **Plan + Review Current** — `plan.md`: verified baseline (code padh kar, andaze se
   nahi), architecture decisions, risks. Har claim ke saath `file:line`.
4. **Tasks** — `tasks.md`: numbered, ordered TODO list; har task ka file aur verify step.
   Implementation se **pehle** likha jayega.
5. **Implementation** — tasks ki tarteeb mein; shared foundation (types, contracts)
   pehle, phir parallel-safe partitions.
6. **Analyze, Verify, Clean, Commit** — quality gates, extra/stray files hataana,
   stale documentation theek karna, phir detailed README ke saath commit.

Speculation aur verified fact ko kabhi na milayein. Plan mein likha har "aisa hai"
`file:line` reference ke saath hoga, warna wo "assume" label ke saath likha jayega.

## Governance

Yeh constitution baqi tamaam practices par bhaari hai. Amendment ke liye: (a) is file
mein tabdeeli, (b) version bump neeche diye rule se, (c) us spec/plan mein wajah likhi
jaye jisne amendment ki zaroorat paida ki.

Versioning: **MAJOR** = koi principle hata ya redefine hua; **MINOR** = naya principle
ya section; **PATCH** = wording/clarification.

Runtime development guidance `CLAUDE.md` mein hai. `CLAUDE.md` ka koi bayan jo code se
mail na khaye, wo bug hai — jis kaam mein pakRa jaye usi mein theek hoga.

**Version**: 1.0.0 | **Ratified**: 2026-09-02 | **Last Amended**: 2026-09-02
