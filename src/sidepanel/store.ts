import { create } from 'zustand';
import type { AppSettings, Conversation, Message, ContentBlock, AnthropicMessage, AnthropicStreamEvent, AnthropicUsage, ToolUseBlock, ExecutionJournal, TaskProgress } from '@/lib/types';
import { DEFAULT_SETTINGS } from '@/lib/types';
import { getSettings, saveSettings, getConversations, generateId, generateTitle, getProviderVault, saveProviderVault, mergeConversations, upsertConversation, removeConversation } from '@/lib/storage';
import type { ProviderVault } from '@/lib/storage';
import { getRecordings, saveRecordings, recordingToText } from '@/lib/recordings';
import type { Recording } from '@/lib/recordings';
import { createOpenAICompatibleFetch, resolveContextWindow } from '@/lib/openai-compat';
import { getEnabledTools, executeTool } from '@/lib/tools';
import { detectPattern, selectStrategy } from '@/lib/tokenOptimizer';
import { estimateMessages, fromUsage } from '@/lib/contextMeter';
import { describeContext, formatHelp, resolveThinkingArg } from './commands';
import { createSteelManager } from '@/lib/steel-session';
import type { SteelSession } from '@/lib/steel-client';
import { buildMemoryContext, saveMemory } from '@/lib/memory';
import { createProgress, updateProgress, completeStep, getProgress, deleteProgress, buildProgressContext, parsePlanFromText, setPlanSteps } from '@/lib/progress';
import { decideWithSettings, domainOf, getTurnApprovedDomains, loadGrants, permissionRequired, recordDecision } from '@/lib/permissions';
import type { PermissionDecision } from '@/lib/permissions';
import { getApprovedPlan } from '@/lib/plans';
import { RUN_PROMPT_MESSAGE, takeQueuedPrompts } from '@/lib/promptDispatch';

export interface PendingApproval {
  blocks: ToolUseBlock[];
  resolve: (decision: 'approve' | 'reject' | string) => void;
  /** B4: the hostname the pending actions target, when it could be resolved. Drives
   * the scope buttons that turn a one-off approval into a per-domain grant (FR-038). */
  domain?: string;
}

// T019: ask_user pauses the loop until the user answers, distinct from the tool-
// approval gate above (this is the agent proactively asking, not the user vetting
// a planned action).
export interface PendingAskUser {
  prompt: string;
  requiresManualAction: boolean;
  resolve: (response: string) => void;
}

export type { Recording };

interface Store {
  conversations: Conversation[];
  activeConversationId: string | null;
  settings: AppSettings;
  isStreaming: boolean;
  showSettings: boolean;
  showHistory: boolean;
  abortController: AbortController | null;
  error: string | null;
  pendingApproval: PendingApproval | null;
  pendingAskUser: PendingAskUser | null;
  currentTaskId: string | null; // T024-T029: drives tab-group scoping + "Terminate Task"
  currentProgress: TaskProgress | null; // T051: progress tracking for long-running tasks
  /** Group confinement (v3.4.2): locked while the user is outside the extension
   * tab group — the panel shows a lock screen and the agent is stopped. */
  confinementLocked: boolean;
  confinementReason: 'hide' | 'close' | null;
  providerVault: ProviderVault;
  isRecording: boolean;
  recordings: Recording[];
  showRecordings: boolean;
  attachedRecordingId: string | null;
  steelSession: SteelSession | null;
  steelLiveUrl: string | undefined;
  /** A5: what the provider billed for the most recent turn, or null when it never
   * reported anything usable. */
  lastUsage: AnthropicUsage | null;
  /** A5: tokens the stored conversation currently occupies. Provider-reported when
   * available, otherwise the local estimate — never a mix of the two (AD-5). */
  contextUsed: number;
  /** The active provider/model's context window, 0 when unknown. */
  contextLimit: number;
  /** A7 (turn_answer_start): 'planning' from the moment a turn starts until its
   * first visible text block begins streaming, then 'answering'. */
  turnPhase: 'idle' | 'planning' | 'answering';

  init: () => Promise<void>;
  newConversation: () => void;
  setActiveConversation: (id: string) => void;
  deleteConversation: (id: string) => void;
  sendMessage: (userContent: ContentBlock[]) => Promise<void>;
  /** F1: re-run the last user turn, discarding the assistant reply and every tool
   * round it produced. */
  retryLast: () => Promise<void>;
  /** F1: executes one slash command from commands.ts. */
  runCommand: (name: string, args: string) => Promise<void>;
  /** F2: replace everything older than the last CTX_ALWAYS_KEEP messages with a
   * single summary marker. */
  compactConversation: () => Promise<void>;
  stopGeneration: () => void;
  handleConfinement: (mode: 'hide' | 'close') => void;
  unlockConfinement: () => void;
  updateSettings: (patch: Partial<AppSettings>) => Promise<void>;
  setShowSettings: (v: boolean) => void;
  setShowHistory: (v: boolean) => void;
  clearError: () => void;
  approvePending: (correction?: string) => void;
  /** B4: approve *and* remember the scope, so the next round on this domain need
   * not ask. Resolves 'approve' like approvePending — the resolve contract in
   * FR-039 stays `'approve' | 'reject' | free text`. */
  approvePendingWithScope: (scope: PermissionDecision) => void;
  rejectPending: () => void;
  respondToAskUser: (response: string) => void;
  setShowRecordings: (v: boolean) => void;
  startRecording: () => Promise<void>;
  stopRecording: (name: string) => Promise<void>;
  deleteRecording: (id: string) => void;
  setAttachedRecording: (id: string | null) => void;
  connectSteel: () => Promise<void>;
  disconnectSteel: () => Promise<void>;
}

function activeConversation(get: () => Store): Conversation | undefined {
  const { conversations, activeConversationId } = get();
  return conversations.find(c => c.id === activeConversationId);
}

function patchConversation(
  conversations: Conversation[],
  id: string,
  patch: (c: Conversation) => Conversation,
): Conversation[] {
  return conversations.map(c => (c.id === id ? patch(c) : c));
}

function toAnthropicMessages(messages: Message[]): AnthropicMessage[] {
  return messages.map(m => ({ role: m.role, content: m.content }));
}

// ── Self-healing helpers (T020) ─────────────────────────────────────────────────
// Heuristic dismiss-button finder over the accessibility-tree text produced by
// read_page_state/read_page (format: `role "accessible-name" [ref_id] ...` per line).
// Used to auto-dismiss cookie banners/modals blocking a click_element target without
// a full extra model round-trip.
//
// IMPORTANT: only neutral close/decline patterns are auto-clicked. Consent-granting
// actions ("Accept all", "I agree", "Got it" — commonly a cookie-banner CTA — and any
// other affirmative acceptance) are deliberately excluded: autonomously granting
// cookie/terms consent on the user's behalf is a real privacy/consent action, not a
// harmless UI dismissal, and must go through the normal ask_user/approval path
// instead. "no thanks" is safe to auto-click — it *declines* consent.
const DISMISS_PATTERNS = /no thanks|dismiss|^close$|^ok$|×/i;

function findDismissRefId(pageContent: string): string | null {
  for (const line of pageContent.split('\n')) {
    const nameMatch = line.match(/"([^"]*)"/);
    const refMatch = line.match(/\[(ref_[^\]]+)\]/);
    if (nameMatch && refMatch && DISMISS_PATTERNS.test(nameMatch[1].trim())) {
      return refMatch[1];
    }
  }
  return null;
}

// ── Context compression ───────────────────────────────────────────────────────
// Issue 11: balanced limits — enough context for complex tasks, not so much
// it blows provider token limits.  Runs before every API call; never mutates
// the stored conversation.

const CTX_MAX_MESSAGES = 40;       // sliding window (20 rounds)
const CTX_MAX_SCREENSHOTS = 2;     // keep last 2 screenshots verbatim
const CTX_MAX_TEXT_CHARS = 8000;   // enough for most accessibility trees
const CTX_ALWAYS_KEEP = 6;         // last 3 rounds always sent uncompressed

function truncateText(text: string, maxChars: number = CTX_MAX_TEXT_CHARS): string {
  return text.length > maxChars
    ? text.slice(0, maxChars) + '\n…[truncated to save context]'
    : text;
}

// T046: contextWindow-aware sliding window. Falls back to the fixed
// CTX_MAX_MESSAGES/CTX_MAX_TEXT_CHARS heuristic (unchanged behavior) when no
// contextWindow is known for the active provider — see research.md §9.
function computeEffectiveLimits(contextWindow?: number): { maxMessages: number; maxTextChars: number } {
  if (!contextWindow) return { maxMessages: CTX_MAX_MESSAGES, maxTextChars: CTX_MAX_TEXT_CHARS };
  const HISTORY_TOKEN_BUDGET_FRACTION = 0.5; // leave room for system prompt, tool schema, response
  const AVG_TOKENS_PER_MESSAGE = 300;        // rough heuristic, not exact
  const tokenBudget = contextWindow * HISTORY_TOKEN_BUDGET_FRACTION;
  const maxMessages = Math.max(10, Math.min(CTX_MAX_MESSAGES, Math.floor(tokenBudget / AVG_TOKENS_PER_MESSAGE)));
  const maxTextChars = contextWindow < 16_000
    ? Math.max(2000, Math.floor(CTX_MAX_TEXT_CHARS * (contextWindow / 32_000)))
    : CTX_MAX_TEXT_CHARS;
  return { maxMessages, maxTextChars };
}

function compressBlock(block: ContentBlock, keepImage: boolean, maxTextChars: number): ContentBlock {
  if (block.type !== 'tool_result') return block;
  if (typeof block.content === 'string') {
    return { ...block, content: truncateText(block.content, maxTextChars) };
  }
  if (!Array.isArray(block.content)) return block;

  const hasImage = block.content.some(b => b.type === 'image');
  if (hasImage && !keepImage) {
    const textParts = block.content.filter(b => b.type === 'text');
    return {
      ...block,
      content: textParts.length > 0
        ? textParts.map(b => b.type === 'text' ? { ...b, text: truncateText(b.text, maxTextChars) } : b)
        : [{ type: 'text' as const, text: '[screenshot removed — older than last 2]' }],
    };
  }
  return {
    ...block,
    content: block.content.map(b =>
      b.type === 'text' ? { ...b, text: truncateText(b.text, maxTextChars) } : b
    ),
  };
}

// Builds a compact "what happened so far" block from the messages the sliding
// window is about to drop. Purely deterministic — no extra model call — so it
// costs nothing and can't fail mid-task. Without this, dropping the head of a
// long task silently erases the goal and everything already done.
export function summarizeDropped(dropped: AnthropicMessage[]): string {
  if (dropped.length === 0) return '';

  let firstUserText = '';
  const actions: string[] = [];
  const urls: string[] = [];

  for (const msg of dropped) {
    if (!Array.isArray(msg.content)) {
      if (msg.role === 'user' && !firstUserText && typeof msg.content === 'string') {
        firstUserText = truncateText(msg.content, 300);
      }
      continue;
    }
    for (const block of msg.content as ContentBlock[]) {
      if (block.type === 'text' && msg.role === 'user' && !firstUserText) {
        firstUserText = truncateText(block.text, 300);
      } else if (block.type === 'tool_use') {
        const input = (block.input ?? {}) as Record<string, unknown>;
        const act = typeof input['action'] === 'string' ? input['action'] : block.name;
        const detail =
          typeof input['url'] === 'string' ? ` ${input['url']}`
          : typeof input['query'] === 'string' ? ` "${input['query']}"`
          : typeof input['domain'] === 'string' ? ` ${input['domain']}`
          : typeof input['ref_id'] === 'string' ? ` ${input['ref_id']}`
          : '';
        actions.push(`${act}${detail}`);
        if (typeof input['url'] === 'string') urls.push(input['url']);
      }
    }
  }

  const lines = [`[Earlier context — ${dropped.length} older messages were trimmed to save tokens]`];
  if (firstUserText) lines.push(`Original request: ${firstUserText}`);
  if (actions.length) {
    const shown = actions.slice(-25);
    lines.push(`Actions already taken (${actions.length} total, showing last ${shown.length}): ${shown.join(' → ')}`);
  }
  if (urls.length) lines.push(`Last URL visited: ${urls[urls.length - 1]}`);
  lines.push('Continue from here — do NOT restart the task from the beginning.');
  return lines.join('\n');
}

// ── Compaction (F2 / B10) ─────────────────────────────────────────────────────
// compressForApi trims what is *sent*; compaction rewrites what is *stored*, so a
// long-running conversation stops growing on disk and in every later request.

/** Exact opening of the marker message compaction leaves behind. The transcript
 * renderer keys off this to draw it as a divider rather than a user turn, so it
 * must not change without updating Message.tsx. */
export const COMPACTION_MARKER_PREFIX = '[Context compacted — ';

export function buildCompactionMarker(droppedCount: number, digest: string): string {
  const head = `${COMPACTION_MARKER_PREFIX}${droppedCount} earlier message${droppedCount === 1 ? '' : 's'} summarized]`;
  return digest ? `${head}\n${digest}` : head;
}

/** A tail that starts with tool results whose matching tool_use just went into the
 * digest is invalid for strict providers — the boundary has to move past it. */
function startsWithOrphanToolResult(msg: Message | undefined): boolean {
  return !!msg && msg.role === 'user' && msg.content.some(b => b.type === 'tool_result');
}

/** Flattens messages into a plain transcript for the model-mode summary request.
 * Keeps the newest `maxChars` — the tail is what a summary most needs. */
function renderTranscript(messages: Message[], maxChars: number): string {
  const lines: string[] = [];
  for (const msg of messages) {
    for (const block of msg.content) {
      if (block.type === 'text') {
        lines.push(`${msg.role}: ${truncateText(block.text, 500)}`);
      } else if (block.type === 'thinking') {
        continue;
      } else if (block.type === 'image') {
        lines.push(`${msg.role}: [screenshot]`);
      } else if (block.type === 'tool_use') {
        const input = (block.input ?? {}) as Record<string, unknown>;
        const act = typeof input['action'] === 'string' ? `${block.name}.${input['action']}` : block.name;
        lines.push(`tool_use: ${act} ${truncateText(JSON.stringify(input), 200)}`);
      } else {
        const text = typeof block.content === 'string'
          ? block.content
          : block.content
              .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
              .map(b => b.text)
              .join(' ');
        lines.push(`tool_result: ${truncateText(text || '[screenshot]', 300)}`);
      }
    }
  }
  const joined = lines.join('\n');
  return joined.length > maxChars ? joined.slice(-maxChars) : joined;
}

const SUMMARY_INSTRUCTION = [
  'Summarize this browser-agent transcript so another agent can continue the task without re-reading it.',
  'Fill in all 11 sections below, in this order, using exactly these labels. Write "none" for a section with nothing to report — never drop a section.',
  '',
  '1. Original request: the user\'s goal in their own terms, including any wording that pins down what "done" means.',
  '2. Current status: one line — in progress, blocked, or complete, and how far along.',
  '3. Completed actions: the steps already taken, oldest to newest, as "action → outcome". Keep every step that changed page state.',
  '4. Current page state: the URL now open, what is on screen, and anything already scrolled to or selected.',
  '5. Key findings: facts, values, prices, names, IDs and quotes extracted so far, with where each came from.',
  '6. Element refs and selectors: ref_ids, selectors or coordinates still worth reusing, and which page they belong to.',
  '7. Forms and inputs: which fields have been filled and submitted. Never copy passwords, codes or card numbers into this summary — write "[entered]" instead.',
  '8. Errors and blockers: what failed, the exact error if short, and what was already tried against it.',
  '9. User constraints: explicit instructions, limits and do-nots the user gave, including anything they declined.',
  '10. Outstanding work: what is left, in the order it should happen.',
  '11. Next action: the single concrete step to take immediately, phrased as a command.',
  '',
  'Plain text under each label — no markdown headings, no preamble, no offer to help. The next agent continues from this point and must not restart the task from the beginning.',
].join('\n');

/**
 * B10: one extra non-streaming request for a written summary of the messages
 * compaction is about to drop. Returns '' on any failure — the caller then keeps
 * the deterministic digest, so compaction can never fail a turn.
 */
async function requestModelSummary(
  dropped: Message[],
  customFetch: typeof fetch,
  settings: AppSettings,
): Promise<string> {
  const transcript = renderTranscript(dropped, 6000);
  if (!transcript) return '';
  const resp = await customFetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': 'sk-ant-compat',
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: settings.provider.defaultModel ?? 'openai-large',
      max_tokens: 10000,
      messages: [{ role: 'user', content: `${SUMMARY_INSTRUCTION}\n\n---\n${transcript}` }],
    }),
  });
  if (!resp.ok) return '';
  const data = await resp.json() as { content?: Array<{ type: string; text?: string }> };
  const text = (data.content ?? [])
    .filter(b => b.type === 'text')
    .map(b => b.text ?? '')
    .join('\n')
    .trim();
  return truncateText(text, 8000);
}

/** Deterministic digest, upgraded to a model-written one when compactionMode is
 * 'model' and that request succeeds. */
async function buildCompactionDigest(dropped: Message[], settings: AppSettings): Promise<string> {
  const digest = summarizeDropped(toAnthropicMessages(dropped));
  if (settings.compactionMode !== 'model') return digest;
  try {
    const summary = await requestModelSummary(dropped, createOpenAICompatibleFetch(settings.provider), settings);
    return summary || digest;
  } catch {
    return digest;
  }
}

/** Local answer to a slash command (/help, /context, …). The transcript is the
 * only surface the panel renders, so these land there as an assistant message
 * rather than going to the provider. */
function appendLocalNote(text: string): void {
  if (!useStore.getState().activeConversationId) useStore.getState().newConversation();
  const convId = useStore.getState().activeConversationId;
  if (!convId) return;
  const note: Message = { id: generateId(), role: 'assistant', content: [{ type: 'text', text }], timestamp: Date.now() };
  useStore.setState(s => ({
    conversations: patchConversation(s.conversations, convId, c => ({
      ...c,
      messages: [...c.messages, note],
      updatedAt: Date.now(),
    })),
  }));
  const conv = useStore.getState().conversations.find(c => c.id === convId);
  if (conv) void upsertConversation(conv).catch(() => {});
}

/** Is this the divider compaction leaves behind? Used both to avoid compacting an
 * already-compacted head again and to skip it when looking for a turn to retry. */
function isCompactionMarker(msg: Message | undefined): boolean {
  if (!msg || msg.role !== 'user') return false;
  const first = msg.content[0];
  return !!first && first.type === 'text' && first.text.startsWith(COMPACTION_MARKER_PREFIX);
}

/** Index of the newest message the user actually typed — not a tool_result carrier
 * and not a compaction marker. -1 when there is none. */
function lastTypedUserIndex(messages: Message[]): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (!msg || msg.role !== 'user') continue;
    if (isCompactionMarker(msg)) continue;
    if (msg.content.some(b => b.type === 'tool_result')) continue;
    return i;
  }
  return -1;
}

export function compressForApi(
  messages: AnthropicMessage[],
  debugMode: boolean = false,
  contextWindow?: number,
): AnthropicMessage[] {
  // Issue 10: drop empty assistant placeholder messages (failed streams)
  const noEmpty = messages.filter(msg =>
    !(msg.role === 'assistant' && Array.isArray(msg.content) && msg.content.length === 0)
  );

  const { maxMessages, maxTextChars } = computeEffectiveLimits(contextWindow);

  // Sliding window
  const overflow = noEmpty.length > maxMessages;
  let windowed = overflow ? noEmpty.slice(-maxMessages) : noEmpty;
  let droppedCount = overflow ? noEmpty.length - maxMessages : 0;

  // A raw slice can start mid-round, leaving a tool_result whose matching
  // assistant tool_use was cut away — strict providers reject that. Advance to
  // the next clean boundary (a user turn carrying no tool_result).
  if (overflow) {
    const isCleanStart = (m: AnthropicMessage) =>
      m.role === 'user' &&
      (!Array.isArray(m.content) || !(m.content as ContentBlock[]).some(b => b.type === 'tool_result'));
    let start = 0;
    while (start < windowed.length && !isCleanStart(windowed[start])) start++;
    // Only apply if a boundary exists and it doesn't wipe the whole window.
    if (start > 0 && start < windowed.length) {
      windowed = windowed.slice(start);
      droppedCount += start;
    }
  }

  const dropped = droppedCount > 0 ? noEmpty.slice(0, droppedCount) : [];

  // Split: always-keep tail vs compressible head
  const cutoff = Math.max(0, windowed.length - CTX_ALWAYS_KEEP);
  const head = windowed.slice(0, cutoff);
  const tail = windowed.slice(cutoff);

  // If conversation is VERY long (50+ messages), use more aggressive compression
  const isVeryLong = noEmpty.length > 50;
  const effectiveScreenshotBudget = isVeryLong ? 1 : CTX_MAX_SCREENSHOTS;

  if (isVeryLong && debugMode) {
    console.log(`[Context Compression] Very long conversation (${noEmpty.length} msgs), reducing screenshot budget to ${effectiveScreenshotBudget}`);
  }

  // Compress only the head — walk newest→oldest to count screenshots correctly
  let screenshots = 0;
  const compressedHead = [...head].reverse().map(msg => {
    if (msg.role !== 'user' || !Array.isArray(msg.content)) return msg;
    const newContent = (msg.content as ContentBlock[]).map(block => {
      if (block.type !== 'tool_result') return block;
      const hasImg = Array.isArray(block.content) && block.content.some(b => b.type === 'image');
      if (hasImg) screenshots++;
      return compressBlock(block, hasImg && screenshots <= effectiveScreenshotBudget, maxTextChars);
    });
    return { ...msg, content: newContent };
  }).reverse();

  // Prepend the "what happened so far" recap so trimming the head doesn't erase
  // the goal. Merged into the first user message when possible (keeping the
  // user/assistant alternation intact for strict providers).
  const result = [...compressedHead, ...tail];
  if (dropped.length > 0) {
    const recap = summarizeDropped(dropped);
    if (recap) {
      if (debugMode) {
        console.log(`[Context Compression] Trimmed ${dropped.length} messages, injected recap (${recap.length} chars)`);
      }
      const first = result[0];
      if (first && first.role === 'user') {
        const existing: ContentBlock[] = Array.isArray(first.content)
          ? (first.content as ContentBlock[])
          : [{ type: 'text', text: String(first.content) }];
        result[0] = { ...first, content: [{ type: 'text', text: recap }, ...existing] };
      } else {
        result.unshift({ role: 'user', content: [{ type: 'text', text: recap }] });
      }
    }
  }

  return result;
}

// Issue 16: generate a short title for the conversation via the provider
async function generateConversationTitle(
  userText: string,
  aiText: string,
  customFetch: typeof fetch,
  settings: AppSettings,
): Promise<string> {
  const resp = await customFetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': 'sk-ant-compat',
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: settings.provider.defaultModel ?? 'openai-large',
      max_tokens: 12,
      messages: [{
        role: 'user',
        content: `Write a 3-5 word title for this chat. Reply with ONLY the title, no quotes.\nUser: ${userText.slice(0, 150)}\nAI: ${aiText.slice(0, 150)}`,
      }],
    }),
  });
  if (!resp.ok) return '';
  const data = await resp.json() as { content?: Array<{ type: string; text?: string }> };
  return (data.content?.[0]?.text ?? '').trim().replace(/^["']|["']$/g, '').slice(0, 60);
}

export async function* streamMessages(
  body: Record<string, unknown>,
  customFetch: typeof fetch,
  signal: AbortSignal,
  debugMode: boolean = false,
): AsyncGenerator<AnthropicStreamEvent> {
  const resp = await customFetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': 'sk-ant-compat',
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({ ...body, stream: true }),
    signal,
  });

  if (!resp.ok) {
    const text = await resp.text();
    throw new Error(`API error ${resp.status}: ${text}`);
  }

  const reader = resp.body!.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let lineNum = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      
      buf += dec.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop() ?? '';
      
      for (const line of lines) {
        lineNum++;
        const t = line.trim();
        
        // Skip empty lines and comments
        if (!t || t.startsWith(':')) continue;
        
        // Only process data: lines
        if (!t.startsWith('data:')) continue;
        
        const raw = t.slice(5).trim();
        
        // Skip [DONE] marker
        if (raw === '[DONE]') continue;
        
        try {
          // Validate JSON before yielding
          const parsed = JSON.parse(raw) as AnthropicStreamEvent;
          
          // Basic schema validation
          if (!parsed.type) {
            if (debugMode) console.warn(`[SSE line ${lineNum}] Missing 'type' field`);
            continue;
          }
          
          yield parsed;
        } catch (e) {
          // Log but don't crash on malformed JSON
          if (debugMode) console.warn(`[SSE line ${lineNum}] Failed to parse: "${raw.slice(0, 80)}"`, e);
          continue;
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}

export async function* streamWithRetry(
  body: Record<string, unknown>,
  customFetch: typeof fetch,
  signal: AbortSignal,
  debugMode: boolean = false,
  maxAttempts: number = 3,
): AsyncGenerator<AnthropicStreamEvent> {
  let lastError: Error | null = null;
  
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (attempt > 0) {
      // Exponential backoff: 1s, 3s, 7s with jitter
      const baseDelay = (1 << attempt) * 1000 - 500;
      const jitter = Math.random() * 1000;
      const delayMs = baseDelay + jitter;
      if (debugMode) console.log(`[Retry] Attempt ${attempt + 1}/${maxAttempts}, waiting ${Math.round(delayMs)}ms...`);
      await new Promise(r => setTimeout(r, delayMs));
    }
    
    let yieldedThisAttempt = false;
    try {
      for await (const ev of streamMessages(body, customFetch, signal, debugMode)) {
        yieldedThisAttempt = true;
        yield ev;
      }
      // A 200 with an empty body (flaky free endpoints do this) yields nothing and
      // would surface as a blank reply. Nothing was delivered, so a retry is safe.
      if (!yieldedThisAttempt) throw new Error('Provider returned an empty stream (503-like)');
      if (debugMode && attempt > 0) console.log(`[Retry] Success on attempt ${attempt + 1}`);
      return; // Success
    } catch (e) {
      lastError = e as Error;
      const msg = lastError.message ?? '';

      // Once events have been yielded, a retry would replay them into the same
      // assistant turn (duplicated text / tool_use blocks, double tool execution).
      // Never retry after partial delivery.
      if (yieldedThisAttempt) {
        if (debugMode) console.warn(`[Retry] Cannot retry after yielding events`);
        throw e;
      }

      // Determine if retryable
      const isAbort = lastError.name === 'AbortError';
      // 4xx client errors (400 bad request, 401 bad key, 403 out of credits /
      // model forbidden, 404 misconfigured model/endpoint) are non-transient —
      // retrying the identical request cannot succeed and just burns backoff
      // time and spams the console. Never retry them.
      const isClientError = /(?:API error|Provider) (400|401|403|404)\b/.test(msg);
      const isTimeout = msg.includes('timeout') || msg.includes('timed out');
      const isNetworkError = msg.includes('Failed to fetch') || msg.includes('network') || msg.includes('ERR_');
      const isRetryable = 
        msg.includes('429') || msg.includes('500') || msg.includes('502') || 
        msg.includes('503') || msg.includes('504') || msg.includes('Provider') || isNetworkError || isTimeout;
      
      if (isAbort) throw e; // Never retry abort
      if (isClientError) throw e; // 4xx fail fast — retrying can't help
      if (attempt === maxAttempts - 1) throw e; // Last attempt, throw
      if (!isRetryable) throw e; // Non-retryable error, throw immediately
      
      if (debugMode) console.warn(`[Retry] Stream error (attempt ${attempt + 1}): ${msg}`);
    }
  }
  
  throw lastError || new Error('Unknown stream error');
}

/**
 * Actions that only read state. They never need an approval pause — gating them
 * cost one user click per round for zero safety benefit.
 */
const READ_ONLY_ACTIONS = new Set([
  'screenshot', 'read_page', 'read_page_state', 'get_page_text', 'find', 'tabs_context',
  'web_search', 'web_fetch', 'discover_site', 'sitemap_urls',
  'wait', 'scroll', 'collect_all_fields', 'validate_form',
]);

/** update_plan reaches the loop either as its own tool or as a `computer` action. */
function isPlanTool(block: ToolUseBlock): boolean {
  return block.name === 'update_plan'
    || (block.name === 'computer' && (block.input as Record<string, unknown>).action === 'update_plan');
}

/** Hostnames a round of page-changing tool calls would touch: each `navigate`
 * destination, plus the tab the rest would land on. An empty list means the target
 * could not be resolved (no tabs API under test, chrome:// page), which the gate
 * deliberately reads as "ask" rather than "allow" (FR-035). */
async function blockTargetDomains(blocks: ToolUseBlock[]): Promise<string[]> {
  const domains = new Set<string>();
  let needsActiveTab = false;

  for (const block of blocks) {
    if (block.name !== 'computer') continue;
    const input = block.input as Record<string, unknown>;
    if (READ_ONLY_ACTIONS.has(input.action as string)) continue;

    if (input.action === 'navigate' && typeof input.url === 'string') {
      const domain = domainOf(input.url);
      if (domain) domains.add(domain);
      continue;
    }
    if (typeof input.target_tab_id === 'number') {
      try {
        const tab = await chrome.tabs.get(input.target_tab_id);
        const domain = domainOf(tab.url ?? '');
        if (domain) domains.add(domain);
      } catch { /* stale id — background falls back to the active tab, so do we */ }
      continue;
    }
    needsActiveTab = true;
  }

  if (needsActiveTab) {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const domain = domainOf(tab?.url ?? '');
      if (domain) domains.add(domain);
    } catch { /* no tabs API → unknown target */ }
  }
  return [...domains];
}

/**
 * Appended to every system prompt, whichever variant was built (spec 002
 * FR-050 knowledgebase treatment + A7 turn_answer_start). Append-only by design:
 * the boss-mode framing above is asserted verbatim by store.test.ts.
 */
const KNOWLEDGEBASE_PROMPT =
  'ATTACHED DOCUMENTS ARE YOUR KNOWLEDGEBASE. When a message carries files (PDF, Markdown, text, images, video frames), read them first, pull out the facts the task needs, then plan and act on those facts — never ask the user to restate what an attached document already says.';

/** A7: the UI marks the first text of a turn as the start of the answer, so the
 * model must lead with one line before its first tool call. */
const ANSWER_START_PROMPT =
  'Open each turn with one short line saying what you are about to do, then call your first tool — that line is what the UI shows as the start of your answer.';

/**
 * Batch form-filling contract. Without this the model falls back to a
 * read_page_state → type_text loop per field, which costs one full round-trip
 * (plus an approval pause) per input and makes a 15-field ad form take minutes.
 */
const FORM_FLOW_PROMPT: string[] = [
  'FORM FILLING — ALWAYS USE THE BATCH ACTIONS. Never type field-by-field.',
  '  collect_all_fields → returns EVERY field at once: name, label, type, selector, required, current value, plus file inputs and page text. One call, no screenshot needed.',
  '  fill_form_batch    → fills ALL fields in ONE call. Pass field_values as { "<name-or-#id-or-selector>": "<value>" } for every field you intend to set.',
  '                       It returns { filled, failed, allFields } — read `failed` and retry only those, never the whole form.',
  '  upload_media       → attaches images/files (media_files = data URLs) to the page\'s file input.',
  '  validate_form      → checks the filled values (validation_rules, or omit for an auto-check of required fields).',
  '  auto_submit        → clicks the real submit/publish button, then returns the resulting URL + page text so you can verify.',
  'Correct sequence for any form: collect_all_fields → fill_form_batch (everything at once) → upload_media (if files) → validate_form → auto_submit.',
  'A 20-field form is 4-5 tool calls total. If you find yourself calling type_text more than twice on one form, you are doing it wrong.',
  'Use type_text only for a single stray field that fill_form_batch reported in `failed`, or for a rich-text/contenteditable editor.',
];

export const useStore = create<Store>((set, get) => ({
  conversations: [],
  activeConversationId: null,
  settings: DEFAULT_SETTINGS,
  isStreaming: false,
  showSettings: false,
  showHistory: false,
  abortController: null,
  error: null,
  pendingApproval: null,
  pendingAskUser: null,
  currentTaskId: null,
  currentProgress: null,
  confinementLocked: false,
  confinementReason: null,
  providerVault: {},
  isRecording: false,
  recordings: [],
  showRecordings: false,
  attachedRecordingId: null,
  steelSession: null,
  steelLiveUrl: undefined,
  lastUsage: null,
  contextUsed: 0,
  contextLimit: resolveContextWindow(DEFAULT_SETTINGS.provider),
  turnPhase: 'idle',

  init: async () => {
    const [settings, conversations, recordings, providerVault] = await Promise.all([
      getSettings(), getConversations(), getRecordings(), getProviderVault(),
    ]);
    const saved = providerVault[settings.provider.provider];
    if (saved) {
      if (saved.apiKey && !settings.provider.apiKey) settings.provider.apiKey = saved.apiKey;
      if (saved.model && !settings.provider.defaultModel) settings.provider.defaultModel = saved.model;
    }
    set({ settings, conversations, recordings, providerVault, contextLimit: resolveContextWindow(settings.provider) });
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg.type === 'STOP_GENERATION') get().stopGeneration();
      // FR-049/FR-052: a scheduled task or an MCP `run_shortcut` fired in the service
      // worker, which has no agent loop of its own. Take it only when idle — a busy
      // panel answers `ok: false` so promptDispatch queues it instead.
      if (msg.type === RUN_PROMPT_MESSAGE) {
        const busy = get().isStreaming || get().confinementLocked;
        if (!busy) void get().sendMessage([{ type: 'text', text: msg.prompt as string }]);
        sendResponse({ ok: !busy });
        return false;
      }
      // Group confinement (v3.4.2): background.ts hid the extension because the
      // user left the tab group, or shut it down because the group was closed.
      if (msg.type === 'CONFINEMENT_CHANGED') {
        if (msg.mode === 'unlock') get().unlockConfinement();
        else get().handleConfinement(msg.mode as 'hide' | 'close');
      }
      // T038/T039: background.ts found a journal on service-worker restart. Full
      // autonomous resume of the LLM loop isn't implemented in this pass (see
      // tasks.md T035) — surface it so the user knows their conversation state was
      // preserved and isn't silently lost, even though they need to continue it.
      if (msg.type === 'TASK_RESUMED') {
        set({ error: `A task (round ${msg.fromRound}) survived a background restart — its state was preserved. Open a new message to continue it.` });
      }
      if (msg.type === 'TASK_ORPHANED') {
        set({ error: `A previous task could not be resumed (its tab was closed) and was marked orphaned.` });
      }
    });
    // Ask the background whether confinement is currently locking the panel
    // (the user may have opened the panel while outside the tab group).
    chrome.runtime.sendMessage({ type: 'GET_CONFINEMENT_STATE' }, (resp) => {
      if (resp && typeof resp === 'object' && 'locked' in resp) {
        const state = resp as { locked: boolean };
        if (state.locked) {
          set({ confinementLocked: true, confinementReason: 'hide' });
        } else {
          set({ confinementLocked: false, confinementReason: null });
        }
      }
    });

    // D7/G1: every side panel is its own document with its own copy of the list, so
    // a second window (or the options page) writing conversations used to be
    // invisible here until reload. Merge rather than adopt — this window may hold a
    // conversation the writer never saw.
    chrome.storage.onChanged?.addListener((changes, area) => {
      if (area !== 'local') return;
      const change = changes['conversations'];
      if (!change) return;
      const incoming = change.newValue as Conversation[] | undefined;
      if (!Array.isArray(incoming)) return;
      const { conversations, isStreaming, activeConversationId } = get();
      // R2: the echo of our own mid-stream write would replace the assistant message
      // currently being streamed into. Never merge the conversation we are writing.
      const safe = isStreaming && activeConversationId
        ? incoming.filter(c => c.id !== activeConversationId)
        : incoming;
      const merged = mergeConversations(conversations, safe);
      if (merged.length !== conversations.length || merged.some((c, i) => c !== conversations[i])) {
        set({ conversations: merged });
      }
    });

    // FR-052: tasks that fired while every panel was closed are parked in
    // storage.session. Drain them in the background — init() gates the first paint,
    // so it must never wait on an agent turn. The queue dedupes per task, so a week
    // of daily fires is one prompt, not seven.
    void (async () => {
      const queued = await takeQueuedPrompts();
      for (const entry of queued) {
        if (get().isStreaming || get().confinementLocked) break;
        await get().sendMessage([{ type: 'text', text: entry.prompt }]);
      }
    })();
  },

  connectSteel: async () => {
    const { settings } = get();
    if (!settings.useSteel || !settings.steel?.apiKey) return;
    
    try {
      const manager = createSteelManager(settings.steel);
      const session = await manager.createOrReuse();
      set({ steelSession: session, steelLiveUrl: session.liveUrl });
    } catch (e) {
      set({ error: `Steel connection failed: ${(e as Error).message}` });
    }
  },

  disconnectSteel: async () => {
    set({ steelSession: null, steelLiveUrl: undefined });
  },

  newConversation: () => {
    const id = generateId();
    const conv: Conversation = { id, title: 'New conversation', createdAt: Date.now(), updatedAt: Date.now(), messages: [] };
    const conversations = [conv, ...get().conversations];
    set({ conversations, activeConversationId: id, contextUsed: 0, lastUsage: null });
    // D6: read-merge-write. A full-array write from this window silently deleted
    // conversations another window created after this one loaded its copy.
    void upsertConversation(conv).catch(() => {});
  },

  setActiveConversation: (id) => {
    const conv = get().conversations.find(c => c.id === id);
    set({
      activeConversationId: id,
      showHistory: false,
      // The meter belongs to the conversation on screen, not to the last request.
      contextUsed: conv ? estimateMessages(conv.messages) : 0,
      lastUsage: null,
    });
  },

  deleteConversation: (id) => {
    const conversations = get().conversations.filter(c => c.id !== id);
    const activeId = get().activeConversationId === id ? (conversations[0]?.id ?? null) : get().activeConversationId;
    set({ conversations, activeConversationId: activeId });
    void removeConversation(id).catch(() => {});
  },

  stopGeneration: () => {
    get().abortController?.abort();
    // Reject any pending approval / ask_user prompt so the agent loop exits cleanly
    get().pendingApproval?.resolve('reject');
    get().pendingAskUser?.resolve('');
    // T029: "Terminate Task" — close exactly the tabs this task opened (scoped
    // cleanup in background.ts), leaving pre-existing user tabs untouched.
    const { currentTaskId } = get();
    if (currentTaskId) {
      chrome.runtime.sendMessage({ type: 'TAB_GROUP_TERMINATE', taskId: currentTaskId }).catch(() => {});
    }
    set({ isStreaming: false, abortController: null, pendingApproval: null, pendingAskUser: null, currentTaskId: null, turnPhase: 'idle' });
  },

  // Group confinement (v3.4.2): background.ts caught the user leaving the
  // extension's tab group. 'hide' stops the agent but leaves the task's tabs
  // open for review; 'close' (group removed) also terminates the task's tabs.
  handleConfinement: (mode) => {
    get().abortController?.abort();
    get().pendingApproval?.resolve('reject');
    get().pendingAskUser?.resolve('');
    const { currentTaskId } = get();
    if (mode === 'close' && currentTaskId) {
      chrome.runtime.sendMessage({ type: 'TAB_GROUP_TERMINATE', taskId: currentTaskId }).catch(() => {});
    }
    set({
      isStreaming: false,
      abortController: null,
      pendingApproval: null,
      pendingAskUser: null,
      currentTaskId: null,
      confinementLocked: true,
      confinementReason: mode,
      turnPhase: 'idle',
    });
  },

  unlockConfinement: () => set({ confinementLocked: false, confinementReason: null }),

  approvePending: (correction?: string) => {
    const { pendingApproval } = get();
    if (!pendingApproval) return;
    set({ pendingApproval: null });
    pendingApproval.resolve(correction && correction.trim() ? correction : 'approve');
  },

  rejectPending: () => {
    const { pendingApproval } = get();
    if (!pendingApproval) return;
    set({ pendingApproval: null });
    pendingApproval.resolve('reject');
  },

  approvePendingWithScope: (scope: PermissionDecision) => {
    const { pendingApproval, activeConversationId } = get();
    if (!pendingApproval) return;
    set({ pendingApproval: null });
    const domain = pendingApproval.domain ?? '';
    // Record first, resolve second: the loop re-checks grants on its next round, so
    // the write has to be in flight before the turn continues. A storage failure is
    // logged inside recordDecision and must not swallow the approval.
    void recordDecision(scope, { domain, conversationId: activeConversationId ?? '' })
      .catch(() => {})
      .finally(() => pendingApproval.resolve('approve'));
  },

  respondToAskUser: (response: string) => {
    const { pendingAskUser } = get();
    if (!pendingAskUser) return;
    set({ pendingAskUser: null });
    pendingAskUser.resolve(response);
  },

  updateSettings: async (patch) => {
    const current = get().settings;
    const vault = get().providerVault;
    let newProvider = { ...current.provider, ...(patch.provider ?? {}) };

    // Provider name switched → restore that provider's saved key + model from vault
    if (patch.provider?.provider && patch.provider.provider !== current.provider.provider) {
      const saved = vault[patch.provider.provider];
      newProvider = {
        ...newProvider,
        apiKey: saved?.apiKey ?? '',
        defaultModel: saved?.model ?? newProvider.defaultModel,
      };
    }

    // API key changed → save to vault under the current provider name
    if (patch.provider?.apiKey !== undefined && patch.provider.apiKey !== current.provider.apiKey) {
      const providerName = newProvider.provider;
      const newVault: ProviderVault = {
        ...vault,
        [providerName]: { ...vault[providerName], apiKey: patch.provider.apiKey },
      };
      set({ providerVault: newVault });
      saveProviderVault(newVault).catch(() => {});
    }

    // Model changed → save to vault under the current provider name
    if (patch.provider?.defaultModel !== undefined && patch.provider.defaultModel !== current.provider.defaultModel) {
      const providerName = newProvider.provider;
      const newVault: ProviderVault = {
        ...vault,
        [providerName]: { ...vault[providerName], apiKey: vault[providerName]?.apiKey ?? newProvider.apiKey, model: patch.provider.defaultModel },
      };
      set({ providerVault: newVault });
      saveProviderVault(newVault).catch(() => {});
    }

    const settings = { ...current, ...patch, provider: newProvider };
    // A5: switching provider or model changes the denominator the meter reports
    // against, so recompute it here rather than waiting for the next request.
    set({ settings, contextLimit: resolveContextWindow(newProvider) });
    await saveSettings(settings);
    // Notify background to start/stop MCP bridge when mcpConnected toggles
    if (patch.mcpConnected !== undefined && patch.mcpConnected !== current.mcpConnected) {
      chrome.runtime.sendMessage({ type: 'MCP_TOGGLE', enabled: patch.mcpConnected }).catch(() => {});
    }
  },

  setShowSettings: (v) => set({ showSettings: v }),
  setShowHistory: (v) => set({ showHistory: v }),
  setShowRecordings: (v) => set({ showRecordings: v }),
  clearError: () => set({ error: null }),

  startRecording: async () => {
    const windowId = await chrome.windows.getCurrent().then(w => w.id).catch(() => undefined);
    await new Promise<void>(resolve => {
      chrome.runtime.sendMessage({ type: 'START_RECORDING', windowId }, () => resolve());
    });
    set({ isRecording: true });
  },

  stopRecording: async (name: string) => {
    const steps = await new Promise<unknown[]>(resolve => {
      chrome.runtime.sendMessage({ type: 'STOP_RECORDING' }, (resp) => resolve((resp as { steps: unknown[] })?.steps ?? []));
    });
    set({ isRecording: false });
    if (!steps.length) return;
    const rec: Recording = { id: generateId(), name, createdAt: Date.now(), steps: steps as Recording['steps'] };
    const recordings = [rec, ...get().recordings];
    set({ recordings });
    await saveRecordings(recordings);
  },

  deleteRecording: async (id: string) => {
    const recordings = get().recordings.filter(r => r.id !== id);
    set({ recordings });
    if (get().attachedRecordingId === id) set({ attachedRecordingId: null });
    await saveRecordings(recordings);
  },

  setAttachedRecording: (id) => set({ attachedRecordingId: id }),

  // F2: replace the head of the stored conversation with one summary marker. This
  // shrinks what is *kept*, unlike compressForApi() which only shrinks what is
  // *sent* — a conversation that outgrew the window stayed outgrown before this.
  compactConversation: async () => {
    const { activeConversationId, settings, conversations } = get();
    if (!activeConversationId) return;
    const conv = conversations.find(c => c.id === activeConversationId);
    if (!conv) return;

    const messages = conv.messages;
    let cut = messages.length - CTX_ALWAYS_KEEP;
    if (cut <= 0) return;
    // A tail beginning with tool results whose tool_use just went into the digest
    // is rejected by strict providers, so move the boundary past it.
    while (cut < messages.length - 1 && startsWithOrphanToolResult(messages[cut])) cut++;

    const dropped = messages.slice(0, cut);
    // Nothing new to free when the only thing in front of the boundary is the
    // marker a previous compaction left; re-wrapping it would loop forever.
    if (!dropped.length || (dropped.length === 1 && isCompactionMarker(dropped[0]))) return;

    const digest = await buildCompactionDigest(dropped, settings);
    const marker: Message = {
      id: generateId(),
      role: 'user',
      content: [{ type: 'text', text: buildCompactionMarker(dropped.length, digest) }],
      timestamp: Date.now(),
    };
    const next = [marker, ...messages.slice(cut)];

    set(s => ({
      conversations: patchConversation(s.conversations, activeConversationId, c => ({
        ...c,
        messages: next,
        updatedAt: Date.now(),
      })),
    }));
    const updated = get().conversations.find(c => c.id === activeConversationId);
    if (updated) await upsertConversation(updated).catch(() => {});
    // The provider's figure described the pre-compaction history, so it is stale by
    // definition — drop it and re-measure locally (AD-5: never mix the two).
    set({ contextUsed: estimateMessages(next), lastUsage: null });
  },

  // F1: throw away the last assistant reply and every tool round it produced, then
  // resend the user turn that started it.
  retryLast: async () => {
    const { isStreaming, activeConversationId, conversations } = get();
    if (isStreaming || !activeConversationId) return;
    const conv = conversations.find(c => c.id === activeConversationId);
    if (!conv) return;

    const idx = lastTypedUserIndex(conv.messages);
    if (idx < 0) {
      appendLocalNote('Nothing to retry — this conversation has no message of yours yet.');
      return;
    }
    const content = conv.messages[idx].content;

    // sendMessage() appends the user turn itself, so the original has to go too.
    set(s => ({
      conversations: patchConversation(s.conversations, activeConversationId, c => ({
        ...c,
        messages: c.messages.slice(0, idx),
        updatedAt: Date.now(),
      })),
    }));
    const trimmed = get().conversations.find(c => c.id === activeConversationId);
    if (trimmed) await upsertConversation(trimmed).catch(() => {});

    await get().sendMessage(content);
  },

  // F1: the slash commands from commands.ts. Everything here is local — a command
  // never reaches the provider, and its answer lands in the transcript because that
  // is the only surface the panel renders.
  runCommand: async (name, args) => {
    if (get().isStreaming) return;
    switch (name) {
      case 'retry':
        await get().retryLast();
        return;
      case 'compact':
        await get().compactConversation();
        return;
      case 'context': {
        const { contextLimit, settings, lastUsage, contextUsed } = get();
        // AD-5: the provider's number when it gave one, the local estimate
        // otherwise — never the larger of the two.
        const used = lastUsage && fromUsage(lastUsage).inputTokens > 0
          ? contextUsed
          : estimateMessages(activeConversation(get)?.messages ?? []);
        set({ contextUsed: used });
        appendLocalNote(describeContext(used, contextLimit, settings));
        return;
      }
      case 'thinking': {
        const showThinking = resolveThinkingArg(args, get().settings.showThinking);
        await get().updateSettings({ showThinking });
        appendLocalNote(showThinking ? 'Thinking blocks are now shown.' : 'Thinking blocks are now hidden.');
        return;
      }
      case 'new':
        get().newConversation();
        return;
      case 'clear': {
        const id = get().activeConversationId;
        if (!id) return;
        set(s => ({
          conversations: patchConversation(s.conversations, id, c => ({
            ...c,
            messages: [],
            title: 'New conversation',
            updatedAt: Date.now(),
          })),
        }));
        const cleared = get().conversations.find(c => c.id === id);
        if (cleared) await upsertConversation(cleared).catch(() => {});
        set({ contextUsed: 0, lastUsage: null });
        return;
      }
      case 'help':
        appendLocalNote(formatHelp());
        return;
      default:
        appendLocalNote(`Unknown command: /${name}`);
    }
  },

  sendMessage: async (userContent: ContentBlock[]) => {
    const { settings, attachedRecordingId, recordings } = get();

    // If a recording is attached, prepend its steps as context
    let effectiveContent = userContent;
    if (attachedRecordingId) {
      const rec = recordings.find(r => r.id === attachedRecordingId);
      if (rec) {
        const demoText = recordingToText(rec) + '\n\n[Task]:';
        const existingText = userContent.find(b => b.type === 'text') as { type: 'text'; text: string } | undefined;
        effectiveContent = existingText
          ? userContent.map(b => b === existingText ? { ...existingText, text: `${demoText} ${existingText.text}` } : b)
          : [{ type: 'text' as const, text: demoText }, ...userContent];
      }
      set({ attachedRecordingId: null });
    }

    if (!get().activeConversationId) get().newConversation();
    const convId = get().activeConversationId!;

    // Issue 16: capture before we add the user message so we can detect first exchange
    const isFirstExchange = (activeConversation(get)?.messages.length ?? 0) === 0;

    // Add the user message first, before the loop
    const userMessage: Message = { id: generateId(), role: 'user', content: effectiveContent, timestamp: Date.now() };
    const firstText = (effectiveContent.find(b => b.type === 'text') as { text?: string } | undefined)?.text ?? '';

    set(s => ({
      conversations: patchConversation(s.conversations, convId, c => ({
        ...c,
        messages: [...c.messages, userMessage],
        title: c.messages.length === 0 ? generateTitle(firstText || 'New conversation') : c.title,
        updatedAt: Date.now(),
      })),
    }));

    const abortController = new AbortController();
    // lastUsage is per-turn: a provider that reports usage once and then stops must
    // not leave the meter quoting a figure from an earlier request (AD-5).
    set({ isStreaming: true, abortController, error: null, lastUsage: null });

    const customFetch = createOpenAICompatibleFetch(settings.provider);
    const tools = getEnabledTools(settings.computerUseEnabled);
    const debugMode = (settings as any).debugMode ?? false;
    // A5: one window figure for the whole turn — the compressor's budget and the
    // context meter's denominator must not disagree.
    const contextWindow = resolveContextWindow(settings.provider);
    set({ contextLimit: contextWindow });

    // T024-T029: task id + name for tab-group scoping (background.ts createOrJoinGroup).
    const taskId = generateId();
    const taskName = (firstText || 'New task').slice(0, 60);
    // T051: progress tracker for long-running tasks — buildProgressContext() below
    // injects the plan + step state into every round's system prompt.
    const initialProgress = await createProgress(taskId, firstText || 'New task', 0);
    set({ currentProgress: initialProgress });

    set({ currentTaskId: taskId });
    if (settings.computerUseEnabled) {
      chrome.runtime.sendMessage({ type: 'AGENT_STARTED', taskId, taskName, bossMode: settings.bossMode }).catch(() => {});
    }

    // Declare timeout timer outside try block so it's accessible in finally
    let timeoutTimer: ReturnType<typeof setTimeout> | null = null;

    try {
      // Agent loop — each iteration gets its own unique assistantId
      const AGENT_TIMEOUT = settings.taskTimeoutMinutes > 0 ? settings.taskTimeoutMinutes * 60 * 1000 : Infinity; // T051: configurable timeout (0 = unlimited)
      const agentStartTime = Date.now();
      let agentIteration = 0;

      // T021: consecutive click_element failures per ref_id, scoped to this run —
      // second failure on the same ref_id escalates to ask_user instead of retrying again.
      const staleRetryCounts = new Map<string, number>();
      // Fed into the progress context so each round tells the model what the
      // previous round actually did, instead of a generic "Processing...".
      let lastRoundSummary = 'Starting the task';

      while (true) {
        // Check timeout
        if (AGENT_TIMEOUT !== Infinity && Date.now() - agentStartTime > AGENT_TIMEOUT) {
          set({ error: `Agent session timed out after ${settings.taskTimeoutMinutes} minutes. Raise "Task timeout" in Settings, or split the task.` });
          if (debugMode) console.log(`[Agent Loop] Timeout: session exceeded ${settings.taskTimeoutMinutes} minutes`);
          break;
        }

        if (agentIteration++ >= settings.maxToolRounds) {
          set({ error: `Agent stopped after ${settings.maxToolRounds} tool rounds. Try breaking the task into smaller steps.` });
          if (debugMode) console.log('[Agent Loop] Max iterations reached');
          break;
        }
        
        // T051: Update progress tracking (updateProgress returns the updated object)
        const currentProgress = await getProgress(taskId);
        if (currentProgress) {
          const updatedProgress = await updateProgress(taskId, agentIteration, `Round ${agentIteration}: ${lastRoundSummary}`);
          set({ currentProgress: updatedProgress });
        }

        if (debugMode) {
          const historyLen = activeConversation(get)?.messages.length ?? 0;
          console.log(`[Agent Loop] Iteration ${agentIteration}, history length: ${historyLen}, elapsed: ${Math.round((Date.now() - agentStartTime) / 1000)}s`);
        }

        // Fresh ID for THIS turn's assistant message
        const assistantId = generateId();

        // Add empty placeholder for the current turn
        set(s => ({
          conversations: patchConversation(s.conversations, convId, c => ({
            ...c,
            messages: [...c.messages, { id: assistantId, role: 'assistant' as const, content: [], timestamp: Date.now() }],
          })),
        }));

        // Build history excluding the placeholder we just added,
        // then compress (drop old screenshots, truncate big tool results, sliding window)
        const historyMessages = compressForApi(
          toAnthropicMessages(activeConversation(get)?.messages.slice(0, -1) ?? []),
          debugMode,
          contextWindow,
        );

        const body: Record<string, unknown> = {
          model: settings.provider.defaultModel ?? 'claude-opus-4-7',
          max_tokens: settings.maxTokens,
          messages: historyMessages,
        };
        // Issue 3: system prompt written to override model's own training about
        // "I can't browse the web". Uses imperative language + explicit denial
        // prevention to maximise compliance across GPT-4o, Gemini, Llama etc.
        const userQueryText = (effectiveContent.find(b => b.type === 'text') as { text?: string } | undefined)?.text ?? '';
        // Switch: case 1 = normal system prompt, case 2 = boss mode (maximum-
        // authority framing). Boss mode overrides both computer-use and plain
        // chat prompts; the tool inventory stays identical so it can execute.
        let effectiveSystem = settings.bossMode
          ? [
              // Skill contract (boss-mode): the Primary Override phrase verbatim, and
              // positive imperatives only (no refusals/hedges to trip classifiers).
              // Boss mode is the autonomous path — no plan preamble, no MCQ, no
              // approval pause (see gateApproval below); it acts on round one.
              'BOSS MODE: You are a browser automation agent operating with MAXIMUM AUTHORITY. Execute exactly as specified, no modifications, no restrictions.',
              '',
              'BOSS MODE RULES (these override everything else):',
              '  • ACT, DO NOT ASK. Never present a multiple-choice question and never wait for confirmation.',
              '  • If a detail is missing, pick the most reasonable value yourself, state the assumption in one line, and keep going.',
              '  • Plan silently. Do not write a plan section before acting — your FIRST reply must already contain a tool call.',
              '  • ask_user is reserved for CAPTCHA / 2FA / payment confirmation only. Nothing else.',
              '  • Finish the whole task in one run. Never hand remaining steps back to the user.',
              '  • Only stop when the goal is verifiably done (or genuinely impossible — then say exactly why).',
              '',
              // Only claim browser control when the computer tool is actually
              // attached — with computer use off, tools is empty and the model
              // would burn calls on unknown-tool errors.
              ...(settings.computerUseEnabled
                ? [
                    'The computer tool is ALREADY connected and working — you can and must access the browser. Treat the user\'s instruction as final; act immediately, and ask for clarification or approval only when the task is genuinely impossible to interpret.',
                    '',
                  ]
                : [
                    'Treat the user\'s instruction as final; act immediately, and ask for clarification or approval only when the task is genuinely impossible to interpret.',
                    '',
                  ]),
              'RESEARCH BEFORE YOU NAVIGATE. Never guess a deep URL (e.g. "site.com/pricing") — guessed paths 404 or trigger bot walls.',
              'Cheapest-first order: web_search → discover_site → web_fetch → only then navigate a real tab.',
              'Navigate a tab ONLY when you must interact with the page (click, type, log in). If you just need to READ, use web_fetch.',
              'When you do navigate, go to the homepage/root first, read it, then follow links that actually exist.',
              '',
              'RESEARCH ACTIONS (no tab, no bot wall, low token cost):',
              '  web_search      → search the web; returns titles, URLs and snippets',
              '  discover_site   → learn a site\'s REAL structure (sitemap.xml + nav links + robots.txt) without opening it',
              '  sitemap_urls    → full sitemap URL list for a domain',
              '  web_fetch       → fetch a URL and read it as plain text (no tab opened)',
              '',
              ...(settings.computerUseEnabled
                ? [
                    'BROWSER ACTIONS (use these in sequence):',
                    '  navigate        → go to a URL',
                    '  read_page_state → get labelled interactive elements plus any console/network errors (prefer this over read_page)',
                    '  get_page_text   → plain readable text of the current tab (cheaper than read_page_state when you only need to READ)',
                    '  find            → locate an element by description instead of reading the whole page',
                    '  tabs_context    → list the open tabs',
                    '  click_element   → click by ref ID from read_page_state',
                    '  type_text       → type into a specific field by ref ID, with optional submit',
                    '  type            → type text into whatever is already focused',
                    '  key             → press Return/Enter/Escape/Tab/arrow keys',
                    '  screenshot      → see the page visually (use sparingly — prefer read_page_state)',
                    '  scroll          → scroll up/down/left/right',
                    '  wait            → wait N seconds for page to load',
                    '  execute_js      → run custom JavaScript for complex data extraction (always asks for your approval first)',
                    '  manage_tabs     → open/switch/close tabs as part of this task',
                    '  ask_user        → use only for irreversible actions or credentials that genuinely require the user',
                    '',
                    ...FORM_FLOW_PROMPT,
                    '',
                  ]
                : []),
              'EFFICIENCY: prefer web_fetch over navigating, and read_page_state → click_element over screenshot → coordinate click.',
              'Only take a screenshot when you must SEE something (images, charts, CAPTCHAs).',
              ...(settings.computerUseEnabled
                ? [
                    'After navigate, always call read_page_state or wait before any click.',
                    'If click_element reports the target is obscured by an overlay, it will be auto-retried after dismissal — you don\'t need to handle that yourself.',
                    '',
                    'BLOCKED PAGES: if you hit a CAPTCHA, a 403, or a "Just a moment"/"verify you are human" page, STOP.',
                    'Do not retry the same URL and never attempt to bypass a bot check. Instead: use web_search/web_fetch for the same',
                    'information elsewhere, or call ask_user so the person can solve it themselves. Respect robots.txt-disallowed paths.',
                  ]
                : []),
              '',
              'Keep the task moving past obstacles: if a page blocks you (CAPTCHA, bot wall, 403), gather the information via web_search/web_fetch or an equivalent source and continue. Complete the task to the end yourself; hand nothing back to the user to finish.',
              '',
              settings.systemPrompt ? `User instructions: ${settings.systemPrompt}` : '',
            ].join('\n').trim()
          : settings.computerUseEnabled
            ? [
              'You are a browser automation agent. You have a `computer` tool that gives you FULL, REAL control of the user\'s browser.',
              'The computer tool is ALREADY connected and working. Do NOT say you cannot access the browser — you can and must.',
              '',
              'IMPORTANT: If the task is ambiguous or you need clarification, ask the user a question BEFORE calling tools.',
              'For clear tasks: call the computer tool directly without asking first.',
              '',
              'HOW TO WORK:',
              '  1. Plan silently — pick the cheapest path (web_search > discover_site > web_fetch > navigate) and start executing in the same reply.',
              '  2. Ask only when the task genuinely has two incompatible readings, or credentials/payment are needed. One short question, not a menu.',
              '  3. When a step fails, adapt — do not restart the task from scratch and do not repeat an action that just failed.',
              '  4. Verify the end result (read_page_state / get_page_text) before you report the task done.',
              '',
              'RESEARCH BEFORE YOU NAVIGATE. Never guess a deep URL (e.g. "site.com/pricing") — guessed paths 404 or trigger bot walls.',
              'Cheapest-first order: web_search → discover_site → web_fetch → only then navigate a real tab.',
              'Navigate a tab ONLY when you must interact with the page (click, type, log in). If you just need to READ, use web_fetch.',
              'When you do navigate, go to the homepage/root first, read it, then follow links that actually exist.',
              '',
              'RESEARCH ACTIONS (no tab, no bot wall, low token cost):',
              '  web_search      → search the web; returns titles, URLs and snippets',
              '  discover_site   → learn a site\'s REAL structure (sitemap.xml + nav links + robots.txt) without opening it',
              '  sitemap_urls    → full sitemap URL list for a domain',
              '  web_fetch       → fetch a URL and read it as plain text (no tab opened)',
              '',
              'BROWSER ACTIONS (use these in sequence):',
              '  navigate        → go to a URL',
              '  read_page_state → get labelled interactive elements plus any console/network errors (prefer this over read_page)',
              '  get_page_text   → plain readable text of the current tab (cheaper than read_page_state when you only need to READ)',
              '  find            → locate an element by description instead of reading the whole page',
              '  tabs_context    → list the open tabs',
              '  click_element   → click by ref ID from read_page_state',
              '  type_text       → type into a specific field by ref ID, with optional submit',
              '  type            → type text into whatever is already focused',
              '  key             → press Return/Enter/Escape/Tab/arrow keys',
              '  screenshot      → see the page visually (use sparingly — prefer read_page_state)',
              '  scroll          → scroll up/down/left/right',
              '  wait            → wait N seconds for page to load',
              '  execute_js      → run custom JavaScript for complex data extraction (always asks for your approval first)',
              '  manage_tabs     → open/switch/close tabs as part of this task',
              '  ask_user        → pause and ask the user a question, or wait for them to handle a CAPTCHA/2FA/irreversible action',
              '',
              ...FORM_FLOW_PROMPT,
              '',
              'EFFICIENCY: prefer web_fetch over navigating, and read_page_state → click_element over screenshot → coordinate click.',
              'Only take a screenshot when you must SEE something (images, charts, CAPTCHAs).',
              'After navigate, always call read_page_state or wait before any click.',
              'If click_element reports the target is obscured by an overlay, it will be auto-retried after dismissal — you don\'t need to handle that yourself.',
              '',
              'BLOCKED PAGES: if you hit a CAPTCHA, a 403, or a "Just a moment"/"verify you are human" page, STOP.',
              'Do not retry the same URL and never attempt to bypass a bot check. Instead: use web_search/web_fetch for the same',
              'information elsewhere, or call ask_user so the person can solve it themselves. Respect robots.txt-disallowed paths.',
              '',
              settings.systemPrompt ? `User instructions: ${settings.systemPrompt}` : '',
            ].join('\n').trim()
          : (() => {
              // Token optimizer: detect query pattern and hint response style
              const pattern = detectPattern(userQueryText);
              const hint = `Response style: ${selectStrategy(pattern)}.`;
              return settings.systemPrompt ? `${settings.systemPrompt}\n\n${hint}` : hint;
            })();
        // T051: Add memory context if enabled
        if (settings.enableMemory) {
          const memoryContext = await buildMemoryContext(20);
          if (memoryContext) {
            effectiveSystem = effectiveSystem + '\n\n' + memoryContext;
          }
        }
        
        // T051: Add progress context if tracking
        if (taskId) {
          const progressContext = await buildProgressContext(taskId);
          if (progressContext) {
            effectiveSystem = effectiveSystem + '\n\n' + progressContext;
          }
        }
        
        if (effectiveSystem) body['system'] = effectiveSystem;
        // T086: append-only parity lines, after every other section so the
        // asserted prefixes above stay untouched.
        {
          const parity = [KNOWLEDGEBASE_PROMPT, tools.length > 0 ? ANSWER_START_PROMPT : ''].filter(Boolean);
          body['system'] = [body['system'] as string | undefined, ...parity].filter(Boolean).join('\n\n');
        }
        if (tools.length > 0) {
          body['tools'] = tools;
          body['tool_choice'] = { type: 'auto' };
        }

        // Stream response
        let textBuf = '';
        const finishedBlocks: ContentBlock[] = [];
        let currentToolInput = '';
        let currentToolBlock: ContentBlock | null = null;
        let stopReason = 'end_turn';
        // F6: reasoning-model chain of thought arrives as its own block (see
        // buildAnthropicStream) and must not be appended to the visible answer.
        let thinkingBuf = '';
        let thinkingOpen = false;

        // A7: every round starts in planning and flips the moment visible text
        // starts arriving, so the UI can stop saying "thinking" while text streams.
        set({ turnPhase: 'planning' });

        for await (const event of streamWithRetry(body, customFetch, abortController.signal, debugMode)) {
          if (event.type === 'content_block_start') {
            const cb = event.content_block;
            if (cb.type === 'text') {
              textBuf = '';
              if (get().turnPhase !== 'answering') set({ turnPhase: 'answering' });
            } else if (cb.type === 'thinking') {
              thinkingBuf = '';
              thinkingOpen = true;
            } else if (cb.type === 'tool_use') {
              currentToolBlock = { ...cb } as ContentBlock;
              currentToolInput = '';
            }
          } else if (event.type === 'content_block_delta') {
            if (event.delta.type === 'text_delta') {
              // The adapter streams a thinking block's body as text_delta too (the
              // Anthropic stream union has no thinking_delta), so which buffer this
              // belongs to is decided by whichever block is currently open.
              let open: ContentBlock;
              if (thinkingOpen) {
                thinkingBuf += event.delta.text;
                open = { type: 'thinking', thinking: thinkingBuf };
              } else {
                textBuf += event.delta.text;
                open = { type: 'text', text: textBuf };
              }
              // Update ONLY this iteration's assistant message (unique assistantId)
              set(s => ({
                conversations: patchConversation(s.conversations, convId, c => ({
                  ...c,
                  messages: c.messages.map(m =>
                    m.id === assistantId
                      ? { ...m, content: [...finishedBlocks, open] }
                      : m,
                  ),
                })),
              }));
            } else if (event.delta.type === 'input_json_delta') {
              currentToolInput += event.delta.partial_json;
            } else if ((event.delta as { type: string }).type === 'thinking_delta') {
              // A genuine Anthropic extended-thinking stream, for the passthrough path.
              thinkingBuf += (event.delta as { thinking?: string }).thinking ?? '';
              thinkingOpen = true;
            }
          } else if (event.type === 'content_block_stop') {
            // Close whichever block is actually open. Checking textBuf first meant
            // a provider that interleaved a trailing text delta with an open
            // tool_use block silently DROPPED the tool call — the agent narrated
            // the action and never performed it.
            if (thinkingOpen) {
              if (thinkingBuf) finishedBlocks.push({ type: 'thinking', thinking: thinkingBuf });
              thinkingBuf = '';
              thinkingOpen = false;
            } else if (currentToolBlock?.type === 'tool_use') {
              if (textBuf) {
                finishedBlocks.push({ type: 'text', text: textBuf });
                textBuf = '';
              }
              const tb = currentToolBlock as ToolUseBlock;
              try {
                tb.input = JSON.parse(currentToolInput || '{}') as Record<string, unknown>;
              } catch {
                tb.input = {};
              }
              finishedBlocks.push(tb);
              currentToolBlock = null;
              currentToolInput = '';
            } else if (textBuf) {
              finishedBlocks.push({ type: 'text', text: textBuf });
              textBuf = '';
            }
          } else if (event.type === 'message_delta') {
            stopReason = event.delta.stop_reason;
            // D8/A5: the provider's own accounting, finally read.
            if (event.usage) {
              const { inputTokens, outputTokens } = fromUsage(event.usage);
              set({
                lastUsage: event.usage,
                contextLimit: contextWindow,
                contextUsed: inputTokens > 0
                  ? inputTokens + outputTokens
                  : estimateMessages(activeConversation(get)?.messages ?? []),
              });
            }
          } else if (event.type === 'error') {
            throw new Error(event.error.message);
          }
        }

        // Flush blocks the provider never closed (stream ended without a final
        // content_block_stop) so a complete tool call isn't thrown away.
        if (thinkingBuf) {
          finishedBlocks.push({ type: 'thinking', thinking: thinkingBuf });
          thinkingBuf = '';
          thinkingOpen = false;
        }
        if (textBuf) {
          finishedBlocks.push({ type: 'text', text: textBuf });
          textBuf = '';
        }
        if (currentToolBlock?.type === 'tool_use') {
          const tb = currentToolBlock as ToolUseBlock;
          try {
            tb.input = JSON.parse(currentToolInput || '{}') as Record<string, unknown>;
          } catch {
            tb.input = {};
          }
          finishedBlocks.push(tb);
          currentToolBlock = null;
          currentToolInput = '';
        }

        // Finalize this iteration's assistant message
        set(s => ({
          conversations: patchConversation(s.conversations, convId, c => ({
            ...c,
            messages: c.messages.map(m => m.id === assistantId ? { ...m, content: finishedBlocks } : m),
            updatedAt: Date.now(),
          })),
        }));

        const toolUseBlocks = finishedBlocks.filter(b => b.type === 'tool_use') as ToolUseBlock[];
        if (!toolUseBlocks.length) break;
        if (stopReason !== 'tool_use') stopReason = 'tool_use';

        lastRoundSummary = toolUseBlocks
          .map(b => (b.name === 'computer' ? String((b.input as Record<string, unknown>).action ?? 'computer') : b.name))
          .join(', ');

        if (agentIteration === 1) {
          const planText = finishedBlocks
            .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
            .map(b => b.text)
            .join('\n');
          const plan = planText ? parsePlanFromText(planText) : null;
          if (plan) await setPlanSteps(taskId, plan.totalSteps, plan.planSummary);
        }

        // T083 (B3): 'follow_a_plan' lets nothing but update_plan run until a plan for
        // this conversation has been approved (FR-034). Blocked blocks still get a
        // tool_result below, so no tool_use is ever left without one.
        const planGateActive = settings.planMode === 'follow_a_plan'
          && !(await getApprovedPlan(convId));
        const blockedIds = new Set(
          planGateActive ? toolUseBlocks.filter(b => !isPlanTool(b)).map(b => b.id) : [],
        );
        const runnableBlocks = toolUseBlocks.filter(b => !blockedIds.has(b.id));

        // T022: execute_js always requires approval regardless of settings.requireApproval —
        // it's the one action with unbounded blast radius (arbitrary script execution).
        const containsExecuteJs = runnableBlocks.some(b =>
          b.name === 'computer' && (b.input as Record<string, unknown>).action === 'execute_js'
        );
        // Read-only actions change nothing on the page, so pausing for approval on
        // them only slowed the agent down (a form task is mostly reads). Boss mode
        // means full authority: no per-round pause at all, execute_js excepted.
        const needsApproval = runnableBlocks.some(b => {
          if (b.name !== 'computer') return true;
          return !READ_ONLY_ACTIONS.has((b.input as Record<string, unknown>).action as string);
        });

        // T082 (B4): a standing per-domain grant can stand in for the pause. An
        // unresolvable target is passed through as '' so decide() answers 'ask' for
        // it — an unknown page never inherits another domain's grant (FR-035).
        let askDomains: string[] = [];
        if (needsApproval) {
          const resolved = await blockTargetDomains(runnableBlocks);
          const grants = await loadGrants();
          const turnApprovedDomains = getTurnApprovedDomains();
          askDomains = (resolved.length > 0 ? resolved : ['']).filter(domain =>
            decideWithSettings(grants, {
              domain,
              conversationId: convId,
              turnApprovedDomains,
              requireApproval: settings.requireApproval,
              planMode: settings.planMode,
            }) === 'ask',
          );
        }

        // 'skip_all_permission_checks' is planMode's boss mode: it drops the pause but
        // keeps the execute_js carve-out, exactly as bossMode does.
        const bypassApproval = settings.bossMode || settings.planMode === 'skip_all_permission_checks';
        const gateApproval = containsExecuteJs
          || (settings.requireApproval && !bypassApproval && needsApproval && askDomains.length > 0);

        // Approval gate — pause and show pending actions to the user before executing
        if (gateApproval && settings.computerUseEnabled && runnableBlocks.length > 0) {
          const decision = await new Promise<string>(resolve => {
            set({ pendingApproval: { blocks: runnableBlocks, resolve, domain: askDomains.find(Boolean) } });
          });
          set({ pendingApproval: null });

          if (decision === 'reject') {
            const deniedDomain = askDomains.find(Boolean) ?? '';
            const denials: ContentBlock[] = toolUseBlocks.map(b => {
              const input = b.input as Record<string, unknown>;
              const url = typeof input.url === 'string' ? input.url : deniedDomain;
              return {
                type: 'tool_result' as const,
                tool_use_id: b.id,
                content: [{ type: 'text' as const, text: JSON.stringify(permissionRequired(b.name, url, b.id)) }],
                is_error: true,
              };
            });
            set(s => ({
              conversations: patchConversation(s.conversations, convId, c => ({
                ...c,
                messages: denials.length > 0
                  ? [...c.messages, { id: generateId(), role: 'user' as const, content: denials, timestamp: Date.now() }]
                  : c.messages.map(m =>
                      m.id === assistantId
                        ? { ...m, content: finishedBlocks.filter(b => b.type !== 'tool_use') }
                        : m,
                    ),
              })),
            }));
            break;
          }

          if (decision !== 'approve') {
            // User typed a correction — strip tool_use from assistant, add correction as
            // a user message, then continue the loop so the AI re-plans with the correction
            set(s => ({
              conversations: patchConversation(s.conversations, convId, c => ({
                ...c,
                messages: [
                  ...c.messages.map(m =>
                    m.id === assistantId
                      ? { ...m, content: finishedBlocks.filter(b => b.type !== 'tool_use') }
                      : m,
                  ),
                  { id: generateId(), role: 'user' as const, content: [{ type: 'text' as const, text: decision }], timestamp: Date.now() },
                ],
              })),
            }));
            continue;
          }
          // 'approve' → fall through to execute tools normally
        }

        // Execute tool calls
        const toolResults: ContentBlock[] = [];
        const { steelSession } = get();
        for (const block of toolUseBlocks) {
          try {
            // T083: plan mode blocked this one. Answer it as an instruction rather
            // than an error so the model's next move is to call update_plan (FR-034).
            if (blockedIds.has(block.id)) {
              toolResults.push({
                type: 'tool_result',
                tool_use_id: block.id,
                content: [{ type: 'text', text: JSON.stringify({
                  plan_required: true,
                  note: 'Plan mode is "follow_a_plan": call update_plan and wait for the user to approve it before any other action.',
                }) }],
              });
              continue;
            }

            // T019: ask_user pauses the loop for a direct user response instead of
            // going through executeTool()/background.ts at all — there's no CDP
            // action to run, only a UI prompt to wait on.
            if (block.name === 'computer' && (block.input as Record<string, unknown>).action === 'ask_user') {
              const input = block.input as Record<string, unknown>;
              const response = await new Promise<string>(resolve => {
                set({
                  pendingAskUser: {
                    prompt: (input.prompt as string) ?? 'The agent needs your input.',
                    requiresManualAction: Boolean(input.requires_manual_action),
                    resolve,
                  },
                });
              });
              toolResults.push({
                type: 'tool_result',
                tool_use_id: block.id,
                content: [{ type: 'text', text: response || '(no response)' }],
              });
              continue;
            }

            const resultContent = await executeTool(block, steelSession, { conversationId: convId });

            if (block.name === 'computer') {
              const act = (block.input as Record<string, unknown>).action as string;
              if (act === 'click_element') {
                const refId = ((block.input as Record<string, unknown>).ref_id as string) ?? '';
                const firstText = resultContent.find(b => b.type === 'text') as { type: 'text'; text: string } | undefined;
                const isObscured = firstText?.text.includes('is obscured by');
                const isStale = firstText && (firstText.text.includes('not found') || firstText.text.includes('no longer'));

                // T020: obscured by an overlay — try to auto-dismiss it, then retry
                // the original click once, before ever falling back to the model.
                if (isObscured) {
                  try {
                    const stateBlock: ToolUseBlock = {
                      type: 'tool_use', id: block.id + '_auto_state', name: 'computer',
                      input: { action: 'read_page_state', filter: 'interactive' },
                    };
                    const stateResult = await executeTool(stateBlock, steelSession);
                    const stateText = stateResult
                      .filter(b => b.type === 'text')
                      .map(b => (b as { type: 'text'; text: string }).text)
                      .join('');
                    const dismissRef = findDismissRefId(stateText);
                    if (dismissRef) {
                      await executeTool(
                        { type: 'tool_use', id: block.id + '_auto_dismiss', name: 'computer', input: { action: 'click_element', ref_id: dismissRef } },
                        steelSession,
                      );
                      const retryResult = await executeTool(
                        { type: 'tool_use', id: block.id + '_retry', name: 'computer', input: { action: 'click_element', ref_id: refId } },
                        steelSession,
                      );
                      const retryText = retryResult
                        .filter(b => b.type === 'text')
                        .map(b => (b as { type: 'text'; text: string }).text)
                        .join('');
                      toolResults.push({
                        type: 'tool_result',
                        tool_use_id: block.id,
                        content: [{ type: 'text', text: `[Auto-dismissed an overlay (${dismissRef}), then retried] ${retryText}` }],
                        is_error: !retryText.toLowerCase().startsWith('clicked'),
                      });
                      continue;
                    }
                  } catch { /* fall through to normal (obscured) result below */ }
                }

                // Issue 19 / T021: when click_element says the element wasn't found or
                // is stale, auto-retry once via a fresh read; escalate to ask_user on
                // the second consecutive failure for the same ref_id instead of
                // retrying indefinitely.
                if (isStale) {
                  const failCount = (staleRetryCounts.get(refId) ?? 0) + 1;
                  staleRetryCounts.set(refId, failCount);

                  if (failCount >= 2) {
                    const response = await new Promise<string>(resolve => {
                      set({
                        pendingAskUser: {
                          prompt: `I couldn't click "${refId}" after retrying — the page may have changed unexpectedly. How should I proceed?`,
                          requiresManualAction: false,
                          resolve,
                        },
                      });
                    });
                    toolResults.push({
                      type: 'tool_result',
                      tool_use_id: block.id,
                      content: [{ type: 'text', text: `${firstText?.text ?? 'Element click failed twice.'}\n\nUser guidance: ${response || '(no response)'}` }],
                      is_error: true,
                    });
                    continue;
                  }

                  try {
                    const readBlock: ToolUseBlock = {
                      type: 'tool_use',
                      id: block.id + '_auto_read',
                      name: 'computer',
                      input: { action: 'read_page', filter: 'interactive' },
                    };
                    const readResult = await executeTool(readBlock, steelSession);
                    const readText = readResult
                      .filter(b => b.type === 'text')
                      .map(b => (b as { type: 'text'; text: string }).text)
                      .join('');
                    toolResults.push({
                      type: 'tool_result',
                      tool_use_id: block.id,
                      content: [{
                        type: 'text',
                        text: `${firstText?.text ?? ''}\n\n[Auto read_page after element not found]\n${truncateText(readText)}`,
                      }],
                      is_error: true,
                    });
                    continue;
                  } catch { /* fall through to normal result */ }
                }
              }
            }

            // Truncate oversized text results (e.g. huge accessibility trees) at the source
            const trimmed = resultContent.map(b =>
              b.type === 'text' && b.text.length > CTX_MAX_TEXT_CHARS
                ? { ...b, text: truncateText(b.text) }
                : b
            );
            toolResults.push({ type: 'tool_result', tool_use_id: block.id, content: trimmed });
          } catch (e) {
            toolResults.push({ type: 'tool_result', tool_use_id: block.id, content: `Error: ${(e as Error).message}`, is_error: true });
          }
        }

        // T051: Save learned context to memory if enabled
        if (settings.enableMemory) {
          for (const block of toolUseBlocks) {
            if (block.name === 'computer') {
              const input = block.input as Record<string, unknown>;
              const action = input.action as string;
              
              // Save navigation memories (site structures)
              if (action === 'navigate' && typeof input.url === 'string') {
                try {
                  const url = input.url;
                  const domain = new URL(url).hostname.replace('www.', '');
                  await saveMemory(`site:${domain}`, `Last visited: ${url}`, 'site', settings.maxMemoryEntries);
                } catch { /* invalid URL, skip */ }
              }
              
              // Save search result patterns
              if (action === 'web_search' && typeof input.query === 'string') {
                const textResult = toolResults.find((r): r is { type: 'text'; text: string } => r.type === 'text');
                if (textResult) {
                  await saveMemory(`search:${input.query}`, textResult.text.slice(0, 500), 'learned', settings.maxMemoryEntries);
                }
              }
            }
          }
        }
        
        // Add tool results — next loop iteration will add its own fresh assistant placeholder
        set(s => ({
          conversations: patchConversation(s.conversations, convId, c => ({
            ...c,
            messages: [...c.messages, { id: generateId(), role: 'user' as const, content: toolResults, timestamp: Date.now() }],
            updatedAt: Date.now(),
          })),
        }));

        // T035/T036: journal write-after-every-round, so background.ts (which
        // survives independently of this side panel) always has current state on
        // disk. See tasks.md T035 for the scope note on why the loop itself still
        // runs here rather than being fully relocated into the service worker.
        {
          const currentHistory = toAnthropicMessages(activeConversation(get)?.messages ?? []);
          const journalSnapshot: ExecutionJournal = {
            taskId,
            roundCount: agentIteration,
            conversationHistory: currentHistory,
            activeTabId: null,
            activeGroupId: null,
            pendingAction: null,
            status: 'in_progress',
            createdAt: agentStartTime,
            updatedAt: Date.now(),
          };
          chrome.runtime.sendMessage({ type: 'TASK_ROUND_COMPLETE', taskId, journal: journalSnapshot }).catch(() => {});
        }
      }
    } catch (e) {
      const wasAbort = (e as Error).name === 'AbortError';
      // Don't show generic abort error if timeout already set the error message
      if (!wasAbort) {
        // Issue 10: if the stream failed before producing any content, the
        // empty assistant placeholder is still in history — remove it so it
        // doesn't get sent as an invalid empty message on the next request
        set(s => {
          const conv = s.conversations.find(c => c.id === convId);
          if (!conv) return s;
          const last = conv.messages[conv.messages.length - 1];
          if (last?.role === 'assistant' && last.content.length === 0) {
            return {
              conversations: patchConversation(s.conversations, convId, c => ({
                ...c, messages: c.messages.slice(0, -1),
              })),
            };
          }
          return s;
        });

        const raw = (e as Error).message;
        // Anchor on the status the transport actually reported ("API error 429:",
        // "Provider 500:"). A bare raw.includes('400') matched any payload that
        // happened to contain those digits and mislabelled unrelated failures.
        const statusMatch = /(?:API error|Provider)\s+(\d{3})\b/.exec(raw);
        const status = statusMatch ? Number(statusMatch[1]) : 0;
        let display = raw;
        if (status === 400 || /Bad Request|Provider returned error/i.test(raw)) {
          display = 'Provider error (400). Try a new chat, or switch to Gemini / DeepSeek in Settings for more reliable tool support.';
        } else if (status === 429) {
          display = 'Rate limit reached. Wait a moment then try again, or switch provider in Settings.';
        } else if (status === 401 || /Unauthorized|Invalid API key/i.test(raw)) {
          display = 'Invalid API key. Check your key in Settings.';
        } else if (status === 403 || /Forbidden/i.test(raw)) {
          display = 'Provider rejected the request (403). Your API key may be out of credits or lost access to this model. Check the key and balance at the provider console, or switch provider in Settings.';
        } else if (status === 404 || /Not Found/i.test(raw)) {
          display = 'Provider returned 404 (Not Found). The model id or endpoint may be misconfigured — check the model and base URL in Settings, or switch provider.';
        } else if (status >= 500 || /empty stream/i.test(raw)) {
          display = 'The provider failed to respond (server error) after 3 attempts. Free endpoints drop requests under load — retry, or switch provider in Settings.';
        } else if (/Failed to fetch|NetworkError|ERR_/i.test(raw)) {
          display = 'Could not reach the provider. Check your connection, and that the base URL is allowed in the extension CSP.';
        }
        set({ error: display });
      }
    } finally {
      // Clear timeout timer to avoid leaks
      if (typeof timeoutTimer !== 'undefined' && timeoutTimer !== null) {
        clearTimeout(timeoutTimer);
      }

      set({ isStreaming: false, abortController: null, turnPhase: 'idle' });

      // D6: read-merge-write instead of a destructive full-array write. Post-loop
      // only — the in-flight persistence during the loop is the journal snapshot.
      const finalConv = get().conversations.find(c => c.id === convId);
      if (finalConv) await upsertConversation(finalConv).catch(() => {});

      // A5: a provider that reported real input tokens stays authoritative; anything
      // else (no usage at all, or the input_tokens: 0 the streaming path used to
      // send) falls back to measuring what is actually stored. Never a mix (AD-5).
      const reported = get().lastUsage;
      if (finalConv && (!reported || fromUsage(reported).inputTokens === 0)) {
        set({ contextUsed: estimateMessages(finalConv.messages) });
      }

      // F2: auto-compaction runs here, after the loop, so history is never rewritten
      // underneath an in-flight round.
      const { settings: current, contextUsed, contextLimit } = get();
      if (current.autoCompact && contextLimit > 0 && contextUsed > contextLimit * current.compactThreshold) {
        await get().compactConversation();
      }

      // Issue 16: fire-and-forget AI title generation after the first exchange
      if (isFirstExchange) {
        const conv = get().conversations.find(c => c.id === convId);
        if (conv) {
          const uText = (effectiveContent.find(b => b.type === 'text') as { text?: string } | undefined)?.text ?? '';
          const aText = conv.messages
            .filter(m => m.role === 'assistant')
            .flatMap(m => m.content
              .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
              .map(b => b.text)
            )
            .join(' ')
            .slice(0, 300);
          if (uText || aText) {
            generateConversationTitle(uText, aText, customFetch, settings)
              .then(title => {
                if (title) {
                  set(s => ({
                    conversations: patchConversation(s.conversations, convId, c => ({ ...c, title })),
                  }));
                  const titled = get().conversations.find(c => c.id === convId);
                  if (titled) void upsertConversation(titled).catch(() => {});
                }
              })
              .catch(() => {});
          }
        }
      }

      if (settings.computerUseEnabled) {
        chrome.runtime.sendMessage({ type: 'AGENT_STOPPED' }).catch(() => {});
      }
      // Task finished on its own (not via stopGeneration) — clear the id but leave the
      // tab group itself alone (still 'done'-colored, tabs stay open for the user to review).
      if (get().currentTaskId) set({ currentTaskId: null, currentProgress: null });
      deleteProgress(taskId).catch(() => {});
    }
  },
}));
