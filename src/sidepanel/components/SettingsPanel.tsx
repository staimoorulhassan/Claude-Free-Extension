import { useState, useEffect, useRef, useCallback } from 'react';
import { useStore } from '../store';
import { PROVIDERS, parseExtraHeaders, TABI_NAME, TABI_WALLET_URL } from '@/lib/openai-compat';
import {
  AGENTROUTER_NAME,
  AGENTROUTER_REGISTER_URL,
  AGENTROUTER_CONSOLE_URL,
} from '@/lib/agentrouter';
import { fetchProviderModels } from '@/lib/models';
import type { ModelList } from '@/lib/models';
import { listGrants, revoke } from '@/lib/permissions';
import type { Grant } from '@/lib/permissions';
import { deleteShortcut, listShortcuts, saveShortcut } from '@/lib/shortcuts';
import type { Shortcut } from '@/lib/shortcuts';
import { deleteTask, listTasks, setTaskEnabled } from '@/lib/scheduler';
import type { ScheduledTask } from '@/lib/scheduler';
import type { PlanMode, ProviderConfig } from '@/lib/types';

const PROVIDER_KEYS = Object.keys(PROVIDERS);

function RefreshIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} width={12} height={12}>
      <polyline points="23 4 23 10 17 10"/>
      <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/>
    </svg>
  );
}

function ModelSelector({
  config,
  onChange,
}: {
  config: ProviderConfig;
  onChange: (model: string) => void;
}) {
  const [models, setModels] = useState<ModelList | null>(null);
  const [loading, setLoading] = useState(false);
  const [custom, setCustom] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async (cfg: typeof config) => {
    setLoading(true);
    const result = await fetchProviderModels(cfg);
    setModels(result);
    setLoading(false);

    // If current model isn't in the fetched list, show custom input instead
    const all = [...result.free, ...result.paid];
    const current = cfg.defaultModel ?? '';
    if (current && all.length > 0 && !all.includes(current)) {
      setCustom(true);
    }
  }, []);

  // Debounce fetch on provider / apiKey / baseURL change
  useEffect(() => {
    setModels(null);
    setCustom(false);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => load(config), 600);
    return () => { if (timerRef.current) clearTimeout(timerRef.current); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config.provider, config.apiKey, config.baseURL]);

  const hasModels = !!models && (models.free.length + models.paid.length) > 0;
  const current = config.defaultModel ?? '';
  const preset = PROVIDERS[config.provider];

  return (
    <div className="field">
      <div className="model-label-row">
        <label>Model</label>
        <span className="model-label-actions">
          {loading && <span className="model-fetching">fetching…</span>}
          {!loading && (
            <button
              className="model-refresh-btn"
              title="Refresh model list"
              aria-label="Refresh model list"
              onClick={() => load(config)}
            >
              <RefreshIcon />
            </button>
          )}
          {!loading && hasModels && (
            <button
              className="model-mode-btn"
              onClick={() => setCustom(c => !c)}
            >
              {custom ? 'pick from list' : 'type custom'}
            </button>
          )}
        </span>
      </div>

      {hasModels && !custom ? (
        <select
          aria-label="Model"
          value={current}
          onChange={e => onChange(e.target.value)}
        >
          {/* Blank option so nothing is pre-selected when value isn't in list */}
          {!current && <option value="">— choose a model —</option>}
          {models!.free.length > 0 && (
            <optgroup label="Free">
              {models!.free.map(m => (
                <option key={m} value={m}>{m}</option>
              ))}
            </optgroup>
          )}
          {models!.paid.length > 0 && (
            <optgroup label="Paid">
              {models!.paid.map(m => (
                <option key={m} value={m}>{m}</option>
              ))}
            </optgroup>
          )}
        </select>
      ) : (
        <input
          type="text"
          aria-label="Model"
          value={current}
          onChange={e => onChange(e.target.value)}
          placeholder={
            loading ? 'Loading…' : preset?.defaultModel ?? 'model name'
          }
        />
      )}
    </div>
  );
}

function grantScopeLabel(grant: Grant): string {
  if (grant.scope === 'all_chats') return 'Always — every conversation';
  if (grant.scope === 'session') return 'Until the browser closes';
  return 'This conversation only';
}

// Grants, shortcuts and scheduled tasks each live in their own chrome.storage key
// rather than in AppSettings, so this section loads them itself instead of making
// every unrelated toggle rewrite the whole array.
function PermissionsSection({
  planMode,
  onPlanModeChange,
}: {
  planMode: PlanMode;
  onPlanModeChange: (mode: PlanMode) => void;
}) {
  const [grants, setGrants] = useState<Grant[]>([]);
  const [shortcuts, setShortcuts] = useState<Shortcut[]>([]);
  const [tasks, setTasks] = useState<ScheduledTask[]>([]);
  const [newName, setNewName] = useState('');
  const [newPrompt, setNewPrompt] = useState('');

  useEffect(() => {
    listGrants().then(setGrants);
    listShortcuts().then(setShortcuts);
    listTasks().then(setTasks);
  }, []);

  const onRevoke = async (grant: Grant) => {
    await revoke(grant.domain, grant.scope);
    setGrants(await listGrants());
  };

  const onAddShortcut = async () => {
    if (!newName.trim() || !newPrompt.trim()) return;
    await saveShortcut({ name: newName, prompt: newPrompt });
    setNewName('');
    setNewPrompt('');
    setShortcuts(await listShortcuts());
  };

  const onDeleteShortcut = async (id: string) => {
    await deleteShortcut(id);
    setShortcuts(await listShortcuts());
  };

  const onToggleTask = async (id: string, enabled: boolean) => {
    await setTaskEnabled(id, enabled);
    setTasks(await listTasks());
  };

  const onDeleteTask = async (id: string) => {
    await deleteTask(id);
    setTasks(await listTasks());
  };

  return (
    <div className="settings-section">
      <div className="settings-label">Permissions &amp; automation</div>
      <div className="settings-group">
        <div className="field">
          <label>Plan mode</label>
          <select
            aria-label="Plan mode"
            value={planMode}
            onChange={e => onPlanModeChange(e.target.value as PlanMode)}
          >
            <option value="ask">Ask before acting on a new site</option>
            <option value="skip_all_permission_checks">Skip all permission checks</option>
            <option value="follow_a_plan">Follow an approved plan</option>
          </select>
          <span className="toggle-hint">Applies on top of the approval setting above — permission checks only run while approvals are on.</span>
        </div>

        <div className="toggle-row">
          <label>
            Granted sites
            <span className="toggle-hint">Sites you allowed the agent to act on. Subdomains are granted separately.</span>
          </label>
        </div>
        {grants.length === 0 && <span className="toggle-hint">No sites granted yet.</span>}
        {grants.map(grant => (
          <div className="toggle-row" key={`${grant.domain}:${grant.scope}:${grant.conversationId ?? ''}`}>
            <label>
              {grant.domain}
              <span className="toggle-hint">{grantScopeLabel(grant)}</span>
            </label>
            <button
              className="recording-delete-btn"
              aria-label={`Revoke access for ${grant.domain}`}
              onClick={() => onRevoke(grant)}
            >
              Revoke
            </button>
          </div>
        ))}

        <div className="toggle-row">
          <label>
            Saved shortcuts
            <span className="toggle-hint">Reusable prompts — they show up in the / menu.</span>
          </label>
        </div>
        {shortcuts.length === 0 && <span className="toggle-hint">No saved shortcuts yet.</span>}
        {shortcuts.map(shortcut => (
          <div className="toggle-row" key={shortcut.id}>
            <label>
              {shortcut.name}
              <span className="toggle-hint">{shortcut.category ? `${shortcut.category} · ` : ''}{shortcut.prompt}</span>
            </label>
            <button
              className="recording-delete-btn"
              aria-label={`Delete shortcut ${shortcut.name}`}
              onClick={() => onDeleteShortcut(shortcut.id)}
            >
              Delete
            </button>
          </div>
        ))}
        <div className="field">
          <label>New shortcut</label>
          <input
            type="text"
            aria-label="Shortcut name"
            value={newName}
            onChange={e => setNewName(e.target.value)}
            placeholder="Name (e.g. Summarize page)"
          />
          <textarea
            aria-label="Shortcut prompt"
            value={newPrompt}
            onChange={e => setNewPrompt(e.target.value)}
            placeholder="Prompt to run…"
          />
          <div className="provider-onboarding-actions">
            <button type="button" onClick={onAddShortcut}>Add shortcut</button>
          </div>
        </div>

        <div className="toggle-row">
          <label>
            Scheduled tasks
            <span className="toggle-hint">Ask the agent to schedule a task and it appears here.</span>
          </label>
        </div>
        {tasks.length === 0 && <span className="toggle-hint">No scheduled tasks yet.</span>}
        {tasks.map(task => (
          <div className="toggle-row" key={task.id}>
            <label>
              {task.name}
              <span className="toggle-hint">{task.cadence} · next {new Date(task.nextRunAt).toLocaleString()}</span>
            </label>
            <label className="toggle">
              <input
                type="checkbox"
                aria-label={`Enable ${task.name}`}
                checked={task.enabled}
                onChange={e => onToggleTask(task.id, e.target.checked)}
              />
              <span className="toggle-slider" />
            </label>
            <button
              className="recording-delete-btn"
              aria-label={`Delete task ${task.name}`}
              onClick={() => onDeleteTask(task.id)}
            >
              Delete
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

export function SettingsPanel() {
  const settings = useStore(s => s.settings);
  const updateSettings = useStore(s => s.updateSettings);
  const providerVault = useStore(s => s.providerVault);

  const set = (patch: Parameters<typeof updateSettings>[0]) => updateSettings(patch);

  // Extra-headers field: keep the raw text local (so JSON stays un-reformatted
  // while typing) and only push parsed headers into the provider config when
  // the text is valid JSON of string values.
  const [headersText, setHeadersText] = useState(() =>
    settings.provider.extraHeaders ? JSON.stringify(settings.provider.extraHeaders) : ''
  );
  const [headersError, setHeadersError] = useState('');
  const onHeadersChange = (text: string) => {
    setHeadersText(text);
    const { headers, error } = parseExtraHeaders(text);
    if (error) {
      setHeadersError(error);
    } else {
      setHeadersError('');
      set({ provider: { ...settings.provider, extraHeaders: Object.keys(headers).length ? headers : undefined } });
    }
  };

  const FREE_PROVIDERS = new Set(['pollinations', 'ollama', 'lmstudio']);
  const hasSavedKey = (p: string) => FREE_PROVIDERS.has(p) || !!(providerVault[p]?.apiKey);
  const currentHasKey = !!settings.provider.apiKey || FREE_PROVIDERS.has(settings.provider.provider);

  return (
    <div className="settings">
      <div className="settings-section">
        <div className="settings-label">Provider</div>
        <div className="settings-group">
          <div className="field">
            <label>Provider</label>
            <select
              aria-label="Provider"
              value={settings.provider.provider}
              onChange={e => set({ provider: { ...settings.provider, provider: e.target.value } })}
            >
              {PROVIDER_KEYS.map(p => (
                <option key={p} value={p}>{hasSavedKey(p) ? `✓ ${p}` : p}</option>
              ))}
              <option value="custom">custom</option>
            </select>
            <span className="provider-vault-note">✓ = key saved · switching restores saved key automatically</span>
          </div>

          <div className="field">
            <div className="apikey-label-row">
              <label>API Key</label>
              {currentHasKey && (
                <span className="apikey-saved-badge">🔒 saved locally</span>
              )}
            </div>
            <input
              type="password"
              aria-label="API Key"
              value={settings.provider.apiKey}
              onChange={e => set({ provider: { ...settings.provider, apiKey: e.target.value } })}
              placeholder={FREE_PROVIDERS.has(settings.provider.provider) ? 'No key needed' : 'Enter API key…'}
            />
          </div>

          {settings.provider.provider === AGENTROUTER_NAME && !settings.provider.apiKey && (
            <div className="field provider-onboarding">
              <span>
                AgentRouter is free and gives access to Claude, GPT and Gemini models.
                Sign up with GitHub, create a key, then paste it above.
              </span>
              <div className="provider-onboarding-actions">
                <button
                  type="button"
                  onClick={() => chrome.tabs.create({ url: AGENTROUTER_REGISTER_URL })}
                >
                  Create free account
                </button>
                <button
                  type="button"
                  onClick={() => chrome.tabs.create({ url: AGENTROUTER_CONSOLE_URL })}
                >
                  Get API key
                </button>
              </div>
            </div>
          )}

          {settings.provider.provider === TABI_NAME && !settings.provider.apiKey && (
            <div className="field provider-onboarding">
              <span>
                Tabi Router serves Claude models directly. Open the wallet to create
                an account and get your API key, then paste it above.
              </span>
              <div className="provider-onboarding-actions">
                <button
                  type="button"
                  onClick={() => chrome.tabs.create({ url: TABI_WALLET_URL })}
                >
                  Open Tabi wallet
                </button>
              </div>
            </div>
          )}

          <div className="field">
            <label>Base URL (optional override)</label>
            <input
              type="url"
              aria-label="Base URL (optional override)"
              value={settings.provider.baseURL ?? ''}
              onChange={e => set({ provider: { ...settings.provider, baseURL: e.target.value || undefined } })}
              placeholder={PROVIDERS[settings.provider.provider]?.baseURL ?? 'https://...'}
            />
          </div>

          <div className="field">
            <label>Extra headers (JSON)</label>
            <input
              type="text"
              aria-label="Extra headers (JSON)"
              value={headersText}
              onChange={e => onHeadersChange(e.target.value)}
              placeholder='{"Comet-Workspace":"my-workspace"}'
            />
            {headersError && <span style={{ color: 'var(--error)', fontSize: 11 }}>{headersError}</span>}
          </div>

          <ModelSelector
            config={settings.provider}
            onChange={model => set({ provider: { ...settings.provider, defaultModel: model || undefined } })}
          />
        </div>
      </div>

      <div className="settings-section">
        <div className="settings-label">Conversation</div>
        <div className="settings-group">
          <div className="field">
            <label>System prompt</label>
            <textarea
              aria-label="System prompt"
              value={settings.systemPrompt}
              onChange={e => set({ systemPrompt: e.target.value })}
              placeholder="Optional instructions prepended to every conversation…"
            />
          </div>
          <div className="field">
            <label>Max tokens: {settings.maxTokens}</label>
            <input
              type="range"
              aria-label="Max tokens"
              min={256}
              max={32000}
              step={256}
              value={settings.maxTokens}
              onChange={e => set({ maxTokens: Number(e.target.value) })}
            />
          </div>
          <div className="field">
            <label>Max tool rounds: {settings.maxToolRounds}</label>
            <input
              type="range"
              aria-label="Max tool rounds"
              min={1}
              max={500}
              step={1}
              value={settings.maxToolRounds}
              onChange={e => set({ maxToolRounds: Number(e.target.value) })}
            />
          </div>
          <div className="field">
            <label>Task timeout: {settings.taskTimeoutMinutes === 0 ? 'Unlimited' : `${settings.taskTimeoutMinutes} min`}</label>
            <input
              type="range"
              aria-label="Task timeout in minutes"
              min={0}
              max={120}
              step={5}
              value={settings.taskTimeoutMinutes}
              onChange={e => set({ taskTimeoutMinutes: Number(e.target.value) })}
            />
            <span className="toggle-hint">0 = no timeout (for long-running projects)</span>
          </div>
        </div>
      </div>

      <div className="settings-section">
        <div className="settings-label">Features</div>
        <div className="settings-group">
          <div className="toggle-row">
            <label>Computer use (browser control)</label>
            <label className="toggle">
              <input
                type="checkbox"
                aria-label="Computer use (browser control)"
                checked={settings.computerUseEnabled}
                onChange={e => set({ computerUseEnabled: e.target.checked })}
              />
              <span className="toggle-slider" />
            </label>
          </div>
          {settings.computerUseEnabled && (
            <div className="toggle-row">
              <label>
                Ask for approval before each action
                <span className="toggle-hint">Confirm before actions that change the page. Reads (screenshot, page text, search) run without asking. Boss mode skips this entirely.</span>
              </label>
              <label className="toggle">
                <input
                  type="checkbox"
                  aria-label="Ask for approval before each action"
                  checked={settings.requireApproval ?? true}
                  onChange={e => set({ requireApproval: e.target.checked })}
                />
                <span className="toggle-slider" />
              </label>
            </div>
          )}
          
          <div className="toggle-row">
            <label>
              Boss mode
              <span className="toggle-hint">Full authority: no approval pauses, no clarifying questions — the agent plans silently and finishes the task. Glow turns red while working.</span>
            </label>
            <label className="toggle">
              <input
                type="checkbox"
                aria-label="Boss mode"
                checked={settings.bossMode ?? false}
                onChange={e => set({ bossMode: e.target.checked })}
              />
              <span className="toggle-slider" />
            </label>
          </div>

          <div className="toggle-row">
            <label>
              Cross-session memory
              <span className="toggle-hint">Remember site structures and learned context across sessions</span>
            </label>
            <label className="toggle">
              <input
                type="checkbox"
                aria-label="Cross-session memory"
                checked={settings.enableMemory ?? true}
                onChange={e => set({ enableMemory: e.target.checked })}
              />
              <span className="toggle-slider" />
            </label>
          </div>

          <div className="toggle-row">
            <label>
              Group confinement
              <span className="toggle-hint">The extension only works inside its "Claude Free" tab group — it hides when you select another tab and closes when the group is closed</span>
            </label>
            <label className="toggle">
              <input
                type="checkbox"
                aria-label="Group confinement"
                checked={settings.groupConfinement ?? true}
                onChange={e => set({ groupConfinement: e.target.checked })}
              />
              <span className="toggle-slider" />
            </label>
          </div>

          <div className="toggle-row">
            <label>
              Voice input language
              <span className="toggle-hint">BCP-47 code used by speech-to-text (e.g. en-US, en-GB, ur-PK, ar-SA)</span>
            </label>
            <input
              type="text"
              className="settings-input"
              aria-label="Voice input language"
              value={settings.voiceInputLanguage}
              onChange={e => set({ voiceInputLanguage: e.target.value })}
              style={{ width: 90 }}
            />
          </div>

          <div className="toggle-row">
            <label>MCP Connection <span className="toggle-hint">Enable MCP server — Copy MCP Code turns green when connected</span></label>
            <label className="toggle">
              <input type="checkbox" aria-label="MCP Connection" checked={settings.mcpConnected ?? false} onChange={e=>set({mcpConnected:e.target.checked})}/>
              <span className="toggle-slider"/>
            </label>
          </div>
          {settings.mcpConnected && <button className="copy-mcp" style={{alignSelf:'flex-start'}} onClick={()=>navigator.clipboard.writeText(JSON.stringify({mcpServers:{'claude-free':{command:'node',args:['C:\\Users\\Taimoor\\OneDrive\\Desktop\\Claude-Free-Extension-main (1)\\Claude-Free-Extension-main\\mcp-server\\dist\\index.js']}}},null,2))}>Copy MCP Code</button>}
          <div className="toggle-row">
            <label>Fast mode <span className="toggle-hint">Low temp, pruned history, minimal tokens</span></label>
            <label className="toggle">
              <input type="checkbox" aria-label="Fast mode" checked={settings.fastMode ?? false} onChange={e=>set({fastMode:e.target.checked})}/>
              <span className="toggle-slider"/>
            </label>
          </div>

          <div className="toggle-row">
            <label>Use Steel stealth browser</label>
            <label className="toggle">
              <input
                type="checkbox"
                aria-label="Use Steel stealth browser"
                checked={settings.useSteel ?? false}
                onChange={e => set({ useSteel: e.target.checked })}
              />
              <span className="toggle-slider" />
            </label>
          </div>
          {settings.useSteel && (
            <>
              <div className="field">
                <label>Steel API Key</label>
                <input
                  type="password"
                  aria-label="Steel API Key"
                  value={settings.steel?.apiKey ?? ''}
                  onChange={e => set({ steel: { ...settings.steel, apiKey: e.target.value } })}
                  placeholder="Enter Steel API key…"
                />
              </div>
              <div className="toggle-row">
                <label>Auto-solve CAPTCHAs</label>
                <label className="toggle">
                  <input
                    type="checkbox"
                    aria-label="Auto-solve CAPTCHAs"
                    checked={settings.steel?.solveCaptcha ?? true}
                    onChange={e => set({ steel: { ...settings.steel, solveCaptcha: e.target.checked } })}
                  />
                  <span className="toggle-slider" />
                </label>
              </div>
            </>
          )}
        </div>
      </div>

      <PermissionsSection planMode={settings.planMode} onPlanModeChange={mode => set({ planMode: mode })} />

      <div className="settings-section">
        <div className="settings-label">Appearance</div>
        <div className="settings-group">
          <div className="field">
            <label>Theme</label>
            <select
              aria-label="Theme"
              value={settings.theme}
              onChange={e => set({ theme: e.target.value as 'auto' | 'light' | 'dark' })}
            >
              <option value="auto">Auto (system)</option>
              <option value="light">Light</option>
              <option value="dark">Dark</option>
            </select>
          </div>
        </div>
      </div>
    </div>
  );
}
