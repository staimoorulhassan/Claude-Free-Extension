# Contract — `tabContext` envelope aur `getEffectiveTabId`

**Spec**: [../spec.md](../spec.md) FR-001…FR-008 · **Owner**: Wave 1-P1
**Consumers**: 1-P4 (MCP surface), 1-P2 (store — sirf display), Wave 2 (tool schemas)

## 1. Type (goes in `src/lib/types.ts`, Wave 0)

```ts
export interface TabSummary {
  id: number;
  title: string;
  url: string;
  groupId: number;
  active: boolean;
}

export interface TabContext {
  currentTabId: number | null;
  executedOnTabId: number | null;
  availableTabs: TabSummary[];
  tabCount: number;
  /** Kyun fallback laga — sirf tab jab requested tabId reject hua. FR-007 */
  note?: string;
}
```

## 2. Wire format (FR-002)

Result array ke **aakhir** mein ek extra text block. Maujooda blocks bilkul na badlein:

```json
{ "type": "text", "text": "{\"tabContext\":{\"currentTabId\":42,\"executedOnTabId\":42,\"availableTabs\":[…],\"tabCount\":3}}" }
```

Ek hi line JSON, `JSON.stringify` se. Parser side (`mcp-server/src/tools/browser.ts`
`parseResult`) is block ko pehchan kar structured field bana dega; jo consumer na
pehchane uske liye yeh sirf ek extra text line hai — yehi backward compatibility hai.

**Wrapper shape** (background.ts):

```ts
async function withTabContext(
  results: ComputerToolResult[],
  ctx: { requestedTabId?: number; executedOnTabId: number | null; windowId?: number; note?: string },
): Promise<ComputerToolResult[]>
```

`handleComputerUse` ke har `return` ko is wrapper se guzarna hai — **siwaye** research
actions ke (FR-004): `web_search`, `web_fetch`, `discover_site`, `sitemap_urls`.

## 3. `availableTabs` scoping (FR-003)

| Confinement | Kya dikhega |
|---|---|
| `groupConfinement === true` | sirf `isExtensionTrackedGroup(tab.groupId)` wale tabs |
| `groupConfinement === false` | us window ke tamaam usable tabs (`chrome://`, `chrome-extension://`, Web Store filtered) |

`title` 80 chars par truncate, `url` 200 par — warna har tool result mein 3 KB
noise chala jayega.

## 4. `getEffectiveTabId` resolution order (FR-006)

```ts
export async function getEffectiveTabId(
  requested: number | undefined,
  windowId: number | undefined,
  deps: { fallback: (windowId?: number) => Promise<number> },
): Promise<{ tabId: number; note?: string }>
```

1. **`requested` diya hai** → `chrome.tabs.get(requested)`:
   - tab maujood nahi → tier 2, `note: "Tab <id> no longer exists — used tab <resolved> instead."`
   - usable nahi (`chrome://`, `chrome-extension://`, Web Store) → tier 2, note likhein
   - confinement on aur `isTabInExtensionGroup(requested) === false` → tier 2,
     `note: "Tab <id> is outside the Claude Free group — used tab <resolved> instead."`
   - warna wohi return, `note` nahi.
2. **`windowId` diya hai** → us window ka active usable tab.
3. **Fallback** → `deps.fallback(windowId)` = maujooda `getWebTabId` (untouched rehta
   hai, is liye purana behaviour bit-for-bit same).

Silent wrong-tab **mana hai** — tier 1 fail ho to `note` hamesha `tabContext` mein
jayega (FR-007).

Resolved id `ExecutionJournal.activeTabId` mein likha jayega (FR-008).
