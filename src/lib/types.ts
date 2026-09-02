// ─── Anthropic API types ───────────────────────────────────────────────────────

export type ContentBlock =
  | TextBlock
  | ImageBlock
  | ToolUseBlock
  | ToolResultBlock
  | ThinkingBlock;

export interface TextBlock {
  type: 'text';
  text: string;
}

export interface ImageBlock {
  type: 'image';
  source:
    | { type: 'base64'; media_type: string; data: string }
    | { type: 'url'; url: string };
}

export interface ToolUseBlock {
  type: 'tool_use';
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export interface ToolResultBlock {
  type: 'tool_result';
  tool_use_id: string;
  content: ContentBlock[] | string;
  is_error?: boolean;
}

export interface ThinkingBlock {
  type: 'thinking';
  thinking: string;
}

export interface AnthropicMessage {
  role: 'user' | 'assistant';
  content: string | ContentBlock[];
}

export interface AnthropicTool {
  name: string;
  description?: string;
  input_schema?: {
    type: string;
    properties: Record<string, unknown>;
    required?: string[];
  };
}

export interface AnthropicBody {
  model: string;
  messages: AnthropicMessage[];
  system?: string;
  max_tokens?: number;
  temperature?: number;
  top_p?: number;
  stop_sequences?: string[];
  stream?: boolean;
  tools?: AnthropicTool[];
  tool_choice?: { type: 'auto' } | { type: 'any' } | { type: 'tool'; name: string };
}

// ─── Streaming event types ─────────────────────────────────────────────────────

export type AnthropicStreamEvent =
  | { type: 'message_start'; message: { id: string; model: string } }
  | { type: 'ping' }
  | { type: 'content_block_start'; index: number; content_block: ContentBlock }
  | {
      type: 'content_block_delta';
      index: number;
      delta: { type: 'text_delta'; text: string } | { type: 'input_json_delta'; partial_json: string };
    }
  | { type: 'content_block_stop'; index: number }
  | {
      type: 'message_delta';
      delta: { stop_reason: string; stop_sequence: string | null };
      usage?: AnthropicUsage;
    }
  | { type: 'message_stop' }
  | { type: 'error'; error: { type: string; message: string } };

/**
 * Provider-reported token accounting. Anthropic sends this on `message_delta`;
 * OpenAI-compatible providers are normalised into the same shape by the adapter.
 * Cache fields are additive — total input is the sum of all three input counters
 * (spec 002-official-parity FR-021).
 */
export interface AnthropicUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
}

// ─── App types ─────────────────────────────────────────────────────────────────

export interface ProviderConfig {
  provider: string;
  apiKey: string;
  baseURL?: string;
  defaultModel?: string;
  modelMap?: Record<string, string>;
  supportsVision?: boolean;
  supportsTools?: boolean;
  debug?: boolean;
  /** Token context window for this provider/model. Drives contextWindow-aware sliding-window
   * pruning in compressForApi (see spec 001-claude-free-extension FR-015). Falls back to the
   * existing message-count heuristic when absent. */
  contextWindow?: number;
  /** Hard cap on output tokens this provider/model accepts (max_output). When set, the
   * OpenAI-compat adapter clamps incoming max_tokens so a request never exceeds the
   * model's output cap — otherwise the provider 400s mid-task and the agent loop stops. */
  maxOutput?: number;
  /** Arbitrary extra headers merged into every request to this provider's
   * OpenAI-compatible surface (e.g. Opik's Comet-Workspace, OpenRouter's
   * HTTP-Referer). Values must be plain strings; user-supplied headers win
   * over the adapter's defaults. */
  extraHeaders?: Record<string, string>;
}

// ─── Agent engine types (spec 001-claude-free-extension) ──────────────────────


/** Persistent memory entry for cross-session context retention. */
export interface MemoryEntry {
  id: string;
  key: string;
  value: string;
  category: 'task' | 'site' | 'user_pref' | 'learned';
  createdAt: number;
  updatedAt: number;
  /** How many times this memory was accessed (for relevance scoring). */
  accessCount: number;
}

/** Progress tracking for long-running tasks. */
export interface TaskProgress {
  taskId: string;
  /** Current step number (1-indexed). */
  currentStep: number;
  /** Total steps in the plan. */
  totalSteps: number;
  /** Description of the current step. */
  currentStepDescription: string;
  /** Overall task description/plan. */
  planSummary: string;
  /** Timestamps for each step completion. */
  stepHistory: Array<{
    step: number;
    description: string;
    completedAt: number;
    durationMs: number;
  }>;
  createdAt: number;
  updatedAt: number;
}

/**
 * Persisted to chrome.storage.local under key `journal:<taskId>` after every completed
 * tool round, so a task survives MV3 service-worker termination/restart.
 * See specs/001-claude-free-extension/data-model.md.
 */
export interface ExecutionJournal {
  taskId: string;
  roundCount: number;
  conversationHistory: AnthropicMessage[];
  activeTabId: number | null;
  activeGroupId: number | null;
  /** The tab ids this task opened via manage_tabs('open'), persisted so tab
   * ownership survives service-worker restarts (journal.ts addTaskTab/removeTaskTab).
   * Optional because the sidepanel's round snapshot doesn't know the set —
   * background.ts preserves the persisted value when writing such snapshots. */
  openedTabIds?: number[];
  pendingAction: ToolCallEnvelope | null;
  status: 'in_progress' | 'orphaned' | 'completed' | 'aborted';
  createdAt: number;
  updatedAt: number;
}

/**
 * A chrome.tabGroups group created for a task that opens/drives more than one tab.
 * Only memberTabIds/taskId are persisted (via ExecutionJournal.activeGroupId); title/color
 * are re-derived from chrome.tabGroups on resume rather than duplicated, so they can't drift
 * from actual browser state.
 */
export interface AgentTabGroup {
  groupId: number;
  taskId: string;
  title: string;
  color: chrome.tabGroups.ColorEnum;
  memberTabIds: number[];
}

/**
 * The common shape both the native tool_use path and the Tier-2 \`<\`XML-polyfill
 * parser produce, so executeTool() never needs to know which path produced a given call.
 */
export interface ToolCallEnvelope {
  name: string;
  arguments: Record<string, unknown>;
  source: 'native' | 'tier2-xml';
}

/** Runtime guard used by both the native tool_use path and toolCallPolyfill.ts (T042) to
 * confirm a candidate object is a well-formed ToolCallEnvelope before it reaches executeTool(). */
export function isValidToolCallEnvelope(value: unknown): value is ToolCallEnvelope {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.name === 'string' &&
    v.name.length > 0 &&
    typeof v.arguments === 'object' &&
    v.arguments !== null &&
    !Array.isArray(v.arguments) &&
    (v.source === 'native' || v.source === 'tier2-xml')
  );
}

export interface SteelConfig {
  apiKey?: string;
  sessionId?: string;
  solveCaptcha?: boolean;
  proxy?: {
    host: string;
    port: number;
    username?: string;
    password?: string;
  };
  region?: 'us-east-1' | 'eu-west-1' | 'ap-southeast-1';
}

/**
 * How much autonomy the agent has before per-domain permission checks apply
 * (spec 002-official-parity FR-031). Declared here rather than in plans.ts so
 * AppSettings stays import-free; plans.ts re-exports it.
 */
export type PlanMode = 'ask' | 'skip_all_permission_checks' | 'follow_a_plan';

export interface AppSettings {
  provider: ProviderConfig;
  systemPrompt: string;
  maxTokens: number;
  /** Cap on agent-loop tool rounds per task (the loop's 25-round default). */
  maxToolRounds: number;
  computerUseEnabled: boolean;
  requireApproval: boolean;
  /** Boss mode: maximum-authority system prompt + red glow indicator. */
  bossMode: boolean;
  theme: 'auto' | 'light' | 'dark';
  useSteel?: boolean;
  steel?: SteelConfig;
  /** Task timeout in minutes. 0 = no timeout (for long-running projects). Default 10. */
  taskTimeoutMinutes: number;
  /** Enable cross-session memory persistence for learned context. */
  enableMemory: boolean;
  /** Maximum number of memory entries to persist. */
  maxMemoryEntries: number;
  /** Group confinement: the extension only works inside its "Claude Free" tab
   * group — it hides (panel closes, agent stops) when a tab outside the group
   * is selected and shuts down when the group is closed. */
  groupConfinement: boolean;
  /** Voice input (Web Speech API) recognition language, BCP-47 code. */
  voiceInputLanguage: string;
  /** D2: user-selectable accent color for theme */
  accentColor?: string;
  mcpConnected: boolean;
  fastMode: boolean;
  /** Render the assistant's thinking blocks in the transcript at all. */
  showThinking: boolean;
  /** Render thinking blocks already expanded instead of collapsed. */
  thinkingExpanded: boolean;
  /** Compact the stored conversation automatically once it crosses compactThreshold. */
  autoCompact: boolean;
  /** Fraction of the provider's context window at which auto-compaction fires. */
  compactThreshold: number;
  /** Frames sampled from an attached video, spread evenly across its duration. */
  videoFrameCount: number;
  /** How the agent is allowed to act before per-domain permission checks apply
   * (spec 002 FR-031). 'ask' is the safe default. */
  planMode: PlanMode;
  /** 'digest' = deterministic summarizeDropped(); 'model' = one extra
   * non-streaming request for a written summary, falling back to digest. */
  compactionMode: 'digest' | 'model';
  /** Opt-in native-messaging transport alongside the WebSocket bridge. Off by
   * default because it needs a host manifest installed on the machine. */
  nativeMessagingEnabled: boolean;
}

export const DEFAULT_SETTINGS: AppSettings = {
  provider: {
    provider: 'pollinations',
    apiKey: '',
    defaultModel: 'openai-large',
  },
  systemPrompt: '',
  maxTokens: 4096,
  maxToolRounds: 25,
  computerUseEnabled: true,
  requireApproval: true,
  bossMode: false,
  theme: 'auto',
  useSteel: false,
  steel: {
    apiKey: '',
    solveCaptcha: true,
    region: 'us-east-1',
  },
  taskTimeoutMinutes: 10,
  enableMemory: true,
  maxMemoryEntries: 100,
  groupConfinement: true,
  voiceInputLanguage: 'en-US',
  accentColor: '#c96442',
  mcpConnected: false,
  fastMode: false,
  showThinking: true,
  thinkingExpanded: false,
  autoCompact: true,
  compactThreshold: 0.75,
  videoFrameCount: 6,
  planMode: 'ask',
  compactionMode: 'digest',
  nativeMessagingEnabled: false,
};

export interface Conversation {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: Message[];
}

export interface Message {
  id: string;
  role: 'user' | 'assistant';
  content: ContentBlock[];
  timestamp: number;
}

// ─── Computer use types (canonical — imported by background.ts, computer-use.ts, steel-computer.ts)

export interface ComputerAction {
  action: string;
  reuse?: boolean;
  steps?: ComputerAction[];
  kind?: string;
  coordinate?: [number, number];
  start_coordinate?: [number, number];
  text?: string;
  url?: string;
  ref_id?: string;
  filter?: string;
  direction?: string;
  num_clicks?: number;
  duration?: number;
  selector?: string;
  submit?: boolean;
  include_vision?: boolean;
  script?: string;
  op?: 'open' | 'switch' | 'close' | 'group_status';
  tab_id?: number;
  prompt?: string;
  requires_manual_action?: boolean;
  query?: string;
  domain?: string;
  max_chars?: number;
  /** Explicit tab target (spec 002 FR-005). `tab_id` above is the *operand* of
   * manage_tabs('switch'/'close'); this is the tab an action runs *on*. Resolved by
   * getEffectiveTabId with a graceful three-tier fallback. */
  target_tab_id?: number;
  /** Explicit window target — the window's active tab is used. Ignored when
   * target_tab_id is present. Also carries the MCP window through mcpExecutor. */
  target_window_id?: number;
  /** read_page / read_page_state: max nesting depth of the accessibility tree
   * (default 15). Honoured by accessibility-tree.js already (FR-019). */
  depth?: number;
  /** read_console_messages / read_network_requests (FR-040). */
  onlyErrors?: boolean;
  clear?: boolean;
  pattern?: string;
  urlPattern?: string;
  limit?: number;
  /** Batch form actions — previously declared only in background.ts and
   * computer-use.ts local copies (spec 002 D12). */
  field_values?: Record<string, string>;
  media_files?: string[];
  form_fields?: Array<{
    name: string;
    label: string;
    type: string;
    selector: string;
    required: boolean;
  }>;
  validation_rules?: Array<{
    field_name: string;
    rule: 'not_empty' | 'email' | 'number' | 'min_length';
    param?: number;
  }>;
  prefill_data?: Record<string, string>;
  /** update_plan (spec 002 FR-033): the steps the agent intends to take. Plain
   * strings or partial step objects — plans.ts `toSteps()` normalises both. */
  plan_steps?: Array<string | { text: string; status?: 'pending' | 'done' | 'skipped' }>;
  /** update_plan: hostnames the turn-scoped grant covers once the plan is approved. */
  plan_domains?: string[];
  /** run_shortcut (spec 002 FR-049): the saved prompt to hand to the side panel,
   * by slash name or by id. */
  name?: string;
  shortcut_id?: string;
}

export interface ComputerToolResult {
  type: 'text' | 'image';
  text?: string;
  source?: { type: 'base64'; media_type: string; data: string };
}

/** One entry of `TabContext.availableTabs`. Title is truncated to 80 chars and
 * url to 200 so the echo stays cheap (spec 002 FR-003). */
export interface TabSummary {
  id: number;
  title: string;
  url: string;
  groupId: number;
  active: boolean;
}

/**
 * Appended to every non-research tool result as a trailing text block so the
 * model always knows which tab it just acted on and what else it could target
 * (spec 002 FR-001…FR-008, contracts/tabContext.md).
 */
export interface TabContext {
  currentTabId: number | null;
  executedOnTabId: number | null;
  availableTabs: TabSummary[];
  tabCount: number;
  /** Only set when a requested target_tab_id was rejected — silent wrong-tab
   * execution is forbidden (FR-007). */
  note?: string;
}
