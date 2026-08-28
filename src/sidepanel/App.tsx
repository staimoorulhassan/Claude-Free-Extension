import { useEffect } from 'react';
import { useStore } from './store';
import { Header } from './components/Header';
import { Chat } from './components/Chat';
import { MessageInput } from './components/MessageInput';
import { SettingsPanel } from './components/SettingsPanel';
import { HistoryPanel } from './components/HistoryPanel';
import { ApprovalCard } from './components/ApprovalCard';
import { AskUserCard } from './components/AskUserCard';
import { RecordingsPanel } from './components/RecordingsPanel';

function applyTheme(theme: 'auto' | 'light' | 'dark') {
  const isDark =
    theme === 'dark' ||
    (theme === 'auto' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');
}

export function App() {
  const init = useStore(s => s.init);
  const showSettings = useStore(s => s.showSettings);
  const showHistory = useStore(s => s.showHistory);
  const showRecordings = useStore(s => s.showRecordings);
  const settings = useStore(s => s.settings);
  const error = useStore(s => s.error);
  const clearError = useStore(s => s.clearError);
  const confinementLocked = useStore(s => s.confinementLocked);
  const confinementReason = useStore(s => s.confinementReason);

  useEffect(() => { init(); }, [init]);

  useEffect(() => {
    applyTheme(settings.theme);
    if (settings.accentColor) document.documentElement.style.setProperty('--accent', settings.accentColor);
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = () => { if (settings.theme === 'auto') applyTheme('auto'); };
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, [settings.theme, settings.accentColor]);

  const isChatView = !showSettings && !showHistory && !showRecordings;

  const mcpConnected = settings.mcpConnected;
  const fastMode = settings.fastMode;
  const bossMode = settings.bossMode;
  const llmConnected = !!settings.provider.apiKey;
  const recommended = llmConnected && mcpConnected && !fastMode || llmConnected && bossMode;

  return (
    <div className={`app ${bossMode ? 'boss-on' : ''}`}>
      {isChatView && (
        // First element in the DOM so it is the first tab stop (WCAG 2.4.1);
        // only rendered in the chat view, where its target exists.
        <a className="visually-hidden a11y-skip" href="#a11y-composer">Skip to message input</a>
      )}
      <Header />
      <div className="status-bar" role="status" aria-label="System status">
        {[
          {label:'Boss',on:bossMode,color:'#dc2626'},
          {label:'LLM',on:llmConnected,color:'#16a34a'},
          {label:'MCP',on:mcpConnected,color:'#16a34a'},
          {label:'Fast',on:fastMode,color:'#d97706'},
          {label:'Rec',on:!!recommended,color:'#2563eb'},
        ].map(l=>(
          <span key={l.label} className="light" title={`${l.label}: ${l.on?'ON':'OFF'}`}>
            <span className={`light-dot ${l.on?'on':''}`} style={{background:l.on?l.color:'#3a3532',color:l.on?l.color:'transparent'}} />
            <span className="light-label">{l.label}</span>
          </span>
        ))}
          {mcpConnected && <button className="copy-mcp" onClick={()=>navigator.clipboard.writeText(JSON.stringify({mcpServers:{'claude-free':{command:'node',args:['C:\\Users\\Taimoor\\OneDrive\\Desktop\\Claude-Free-Extension-main (1)\\Claude-Free-Extension-main\\mcp-server\\dist\\index.js']}}},null,2))}>Copy MCP Code</button>}
      </div>

      {/* WCAG 1.3.1/4.1.2: primary content in a main landmark. The page needs
          exactly one h1 (WCAG 2.4.6); it is visually-hidden so the visible
          header title (dynamic conversation title) stays as-is. */}
      <main className="app-main">
        <h1 className="visually-hidden">Claude Free</h1>
        {showSettings ? (
          <SettingsPanel />
        ) : showHistory ? (
          <HistoryPanel />
        ) : showRecordings ? (
          <RecordingsPanel />
        ) : (
          <>
            {confinementLocked ? (
              <div className="confinement-lock" role="status">
                <h2>
                  {confinementReason === 'close'
                    ? 'Claude Free group closed'
                    : 'Outside the Claude Free group'}
                </h2>
                <p>
                  {confinementReason === 'close'
                    ? 'The extension shut down because its tab group was closed. Select a web tab and open the panel again to start a fresh group.'
                    : 'The extension only works inside its "Claude Free" tab group. Select a tab in the group and reopen the panel to continue.'}
                </p>
              </div>
            ) : (
              <>
                {/* E4: confinement indicator */}
                <div className="confinement-badge" title="Confined to Claude Free tab group" style={{ fontSize: '11px', opacity: 0.6, textAlign: 'center', padding: '2px' }}>🔒 Confined to group</div>
                <Chat />
                {error && (
                  <div className="error-bar">
                    <span>{error}</span>
                    <button onClick={clearError}>×</button>
                  </div>
                )}
                <ApprovalCard />
                <AskUserCard />
                <MessageInput />
              </>
            )}
          </>
        )}
      </main>
    </div>
  );
}
