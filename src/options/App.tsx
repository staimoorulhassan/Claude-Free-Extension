import { Children, cloneElement, useEffect, useId, useState } from 'react';
import { getSettings, saveSettings } from '@/lib/storage';
import { PROVIDERS, resolveContextWindow, parseExtraHeaders } from '@/lib/openai-compat';
import type { AppSettings, PlanMode } from '@/lib/types';
import { DEFAULT_SETTINGS } from '@/lib/types';

const PROVIDER_KEYS = Object.keys(PROVIDERS);

export function App() {
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [saved, setSaved] = useState(false);
  const [headersText, setHeadersText] = useState('');
  const [headersError, setHeadersError] = useState('');

  useEffect(() => {
    getSettings().then(s => {
      setSettings(s);
      setHeadersText(s.provider.extraHeaders ? JSON.stringify(s.provider.extraHeaders) : '');
    });
  }, []);

  const onHeadersChange = (text: string) => {
    setHeadersText(text);
    const { headers, error } = parseExtraHeaders(text);
    if (error) {
      setHeadersError(error);
    } else {
      setHeadersError('');
      update({ provider: { ...settings.provider, extraHeaders: Object.keys(headers).length ? headers : undefined } });
    }
  };

  const update = (patch: Partial<AppSettings>) => {
    setSettings(s => ({ ...s, ...patch, provider: { ...s.provider, ...(patch.provider ?? {}) } }));
  };

  const handleSave = async () => {
    await saveSettings(settings);
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  };

  // WCAG 1.3.1/4.1.2: main landmark wrapping the settings content (the page's
  // h1 lives inside it, so the heading is part of the landmark too).
  return (
    <main style={{ maxWidth: 640, margin: '0 auto', padding: '32px 24px', fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif', fontSize: 14, color: '#1a1a1a' }}>
      <a className="visually-hidden a11y-skip" href="#a11y-first-control">Skip to settings</a>
      <h1 style={{ fontSize: 20, fontWeight: 700, marginBottom: 24, color: '#c96442' }}>Claude Free — Settings</h1>

      <section style={{ marginBottom: 28 }}>
        <h2 style={{ fontSize: 13, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '.05em', color: '#6f6a61', marginBottom: 12 }}>Provider</h2>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <Field label="Provider" controlId="a11y-first-control">
            <select value={settings.provider.provider} onChange={e => update({ provider: { ...settings.provider, provider: e.target.value } })}>
              {PROVIDER_KEYS.map(p => <option key={p} value={p}>{p}</option>)}
              <option value="custom">custom</option>
            </select>
          </Field>
          <Field label="API Key">
            <input type="password" value={settings.provider.apiKey} onChange={e => update({ provider: { ...settings.provider, apiKey: e.target.value } })} placeholder="Leave blank for key-free providers (Pollinations)" />
          </Field>
          <Field label="Base URL (optional)">
            <input type="url" value={settings.provider.baseURL ?? ''} onChange={e => update({ provider: { ...settings.provider, baseURL: e.target.value || undefined } })} placeholder={PROVIDERS[settings.provider.provider]?.baseURL ?? 'https://...'} />
          </Field>
          <Field label="Extra headers (JSON)">
            <input
              type="text"
              value={headersText}
              onChange={e => onHeadersChange(e.target.value)}
              placeholder='{"Comet-Workspace":"my-workspace"}'
            />
          </Field>
          {headersError && <span style={{ color: '#c96442', fontSize: 12 }}>{headersError}</span>}
          <Field label="Default model">
            <input type="text" value={settings.provider.defaultModel ?? ''} onChange={e => update({ provider: { ...settings.provider, defaultModel: e.target.value || undefined } })} placeholder={PROVIDERS[settings.provider.provider]?.defaultModel ?? 'model name'} />
          </Field>
          <Field label={`Context window (tokens) — used for chat compression, currently: ${resolveContextWindow(settings.provider).toLocaleString()}`}>
            <input
              type="number"
              min={1024}
              step={1024}
              value={settings.provider.contextWindow ?? ''}
              onChange={e => update({ provider: { ...settings.provider, contextWindow: e.target.value ? Number(e.target.value) : undefined } })}
              placeholder={String(PROVIDERS[settings.provider.provider]?.contextWindow ?? 8192)}
            />
          </Field>
        </div>
      </section>

      <section style={{ marginBottom: 28 }}>
        <h2 style={{ fontSize: 13, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '.05em', color: '#6f6a61', marginBottom: 12 }}>Conversation</h2>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <Field label="System prompt">
            <textarea
              value={settings.systemPrompt}
              onChange={e => update({ systemPrompt: e.target.value })}
              placeholder="Optional instructions prepended to every conversation…"
              rows={4}
            />
          </Field>
          <Field label={`Max tokens: ${settings.maxTokens}`}>
            <input type="range" min={256} max={32000} step={256} value={settings.maxTokens} onChange={e => update({ maxTokens: Number(e.target.value) })} style={{ accentColor: '#c96442' }} />
          </Field>
          <Field label={`Max tool rounds: ${settings.maxToolRounds}`}>
            <input type="range" min={1} max={500} step={1} value={settings.maxToolRounds} onChange={e => update({ maxToolRounds: Number(e.target.value) })} style={{ accentColor: '#c96442' }} />
          </Field>
          <Field label="Voice input language">
            <input
              type="text"
              value={settings.voiceInputLanguage}
              onChange={e => update({ voiceInputLanguage: e.target.value })}
              placeholder="en-US"
            />
            <p className="field-hint">BCP-47 code used by speech-to-text (e.g. en-US, en-GB, ur-PK, ar-SA)</p>
          </Field>
        </div>
      </section>

      <section style={{ marginBottom: 28 }}>
        <h2 style={{ fontSize: 13, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '.05em', color: '#6f6a61', marginBottom: 12 }}>Features</h2>
        <ToggleRow label="Computer use (browser control)" checked={settings.computerUseEnabled} onChange={v => update({ computerUseEnabled: v })} />
        <ToggleRow label="Boss mode" checked={settings.bossMode ?? false} onChange={v => update({ bossMode: v })} />
        <ToggleRow label="Group confinement" checked={settings.groupConfinement ?? true} onChange={v => update({ groupConfinement: v })} />
        <ToggleRow label="Native messaging bridge (needs a host manifest)" checked={settings.nativeMessagingEnabled} onChange={v => update({ nativeMessagingEnabled: v })} />
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 12 }}>
          <Field label="Plan mode">
            <select value={settings.planMode} onChange={e => update({ planMode: e.target.value as PlanMode })}>
              <option value="ask">Ask before acting on a new site</option>
              <option value="skip_all_permission_checks">Skip all permission checks</option>
              <option value="follow_a_plan">Follow an approved plan</option>
            </select>
            <p className="field-hint">Granted sites, saved shortcuts and scheduled tasks are managed in the side panel settings.</p>
          </Field>
          <Field label="Compaction mode">
            <select value={settings.compactionMode} onChange={e => update({ compactionMode: e.target.value as AppSettings['compactionMode'] })}>
              <option value="digest">Digest — deterministic summary of dropped messages</option>
              <option value="model">Model — one extra request for a written summary</option>
            </select>
          </Field>
        </div>
      </section>

      <section style={{ marginBottom: 28 }}>
        <h2 style={{ fontSize: 13, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '.05em', color: '#6f6a61', marginBottom: 12 }}>Appearance</h2>
        <Field label="Theme">
          <select value={settings.theme} onChange={e => update({ theme: e.target.value as AppSettings['theme'] })}>
            <option value="auto">Auto (system)</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </select>
        </Field>
      </section>

      <button
        onClick={handleSave}
        style={{ background: '#a14b26', color: '#fff', border: 'none', padding: '9px 20px', borderRadius: 8, fontSize: 14, fontWeight: 600, cursor: 'pointer' }}
      >
        {saved ? '✓ Saved' : 'Save settings'}
      </button>
    </main>
  );
}

function Field({ label, children, controlId }: { label: string; children: React.ReactNode; controlId?: string }) {
  // Associate the label with the control (WCAG 3.3.2): generate a stable id and
  // wire label[htmlFor] ↔ control[id]. controlId lets a caller pin a specific id
  // (used by the skip link's target). Additional children (e.g. a field-hint)
  // are rendered as-is after the control.
  const autoId = useId();
  const id = controlId ?? autoId;
  const [first, ...rest] = Children.toArray(children);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <label htmlFor={id} style={{ fontSize: 13, color: '#6b6860' }}>{label}</label>
      <div style={{ display: 'contents' }}>
        {cloneElement(first as React.ReactElement, { id })}
        {rest}
      </div>
    </div>
  );
}

function ToggleRow({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
      <span style={{ fontSize: 13, color: '#6b6860' }}>{label}</span>
      <input type="checkbox" aria-label={label} checked={checked} onChange={e => onChange(e.target.checked)} style={{ width: 16, height: 16, accentColor: '#c96442' }} />
    </div>
  );
}
