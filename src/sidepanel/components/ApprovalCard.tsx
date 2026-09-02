import { useState } from 'react';
import { useStore } from '../store';
import type { ToolUseBlock } from '@/lib/types';
import type { PermissionDecision } from '@/lib/permissions';

function describeBlock(block: ToolUseBlock): string {
  if (block.name !== 'computer') return `${block.name}(${JSON.stringify(block.input)})`;
  const inp = block.input as Record<string, unknown>;
  const action = inp.action as string;
  switch (action) {
    case 'navigate':    return `Navigate to ${inp.url}`;
    case 'screenshot':  return 'Take a screenshot';
    case 'read_page':   return `Read page (${inp.filter ?? 'interactive'})`;
    case 'read_page_state': return `Read page state (${inp.filter ?? 'interactive'}${inp.include_vision ? ', with screenshot' : ''})`;
    case 'left_click':  return `Click at (${(inp.coordinate as number[])?.join(', ')})`;
    case 'right_click': return `Right-click at (${(inp.coordinate as number[])?.join(', ')})`;
    case 'double_click':return `Double-click at (${(inp.coordinate as number[])?.join(', ')})`;
    case 'click_element': return `Click element ${inp.ref_id}`;
    case 'type':        return `Type: "${String(inp.text ?? '').slice(0, 60)}${String(inp.text ?? '').length > 60 ? '…' : ''}"`;
    case 'type_text':   return `Type into ${inp.selector}: "${String(inp.text ?? '').slice(0, 60)}"${inp.submit ? ' + Enter' : ''}`;
    case 'key':         return `Press key: ${inp.text}`;
    case 'scroll':      return `Scroll ${inp.direction} (${inp.num_clicks ?? 3} steps)`;
    case 'left_click_drag': return `Drag from (${(inp.start_coordinate as number[])?.join(',')}) to (${(inp.coordinate as number[])?.join(',')})`;
    case 'wait':        return `Wait ${inp.duration ?? 1}s`;
    case 'execute_js':  return `Run JavaScript: ${String(inp.script ?? '').slice(0, 80)}${String(inp.script ?? '').length > 80 ? '…' : ''}`;
    case 'manage_tabs': return `Tabs: ${inp.op}${inp.url ? ` ${inp.url}` : ''}${inp.tab_id !== undefined ? ` (tab ${inp.tab_id})` : ''}`;
    default:            return action;
  }
}

function actionIcon(block: ToolUseBlock): string {
  const action = (block.input as Record<string, unknown>).action as string;
  const icons: Record<string, string> = {
    navigate: '🌐', screenshot: '📸', read_page: '📄', read_page_state: '📄',
    left_click: '👆', right_click: '👆', double_click: '👆', click_element: '👆',
    type: '⌨️', type_text: '⌨️', key: '⌨️', scroll: '↕️', left_click_drag: '↔️', wait: '⏳',
    execute_js: '⚡', manage_tabs: '🗂️',
  };
  return icons[action] ?? '🔧';
}

export function ApprovalCard() {
  const pendingApproval = useStore(s => s.pendingApproval);
  const approvePending = useStore(s => s.approvePending);
  const approvePendingWithScope = useStore(s => s.approvePendingWithScope);
  const rejectPending = useStore(s => s.rejectPending);
  const [correction, setCorrection] = useState('');

  if (!pendingApproval) return null;

  const handleApprove = () => {
    const text = correction.trim();
    setCorrection('');
    approvePending(text || undefined);
  };

  // B4: approving with a scope also writes a grant, so later rounds on the same
  // domain stop asking. Hidden while a correction is typed — "do this instead" and
  // "always allow this" would be contradictory instructions.
  const handleScope = (scope: PermissionDecision) => {
    setCorrection('');
    approvePendingWithScope(scope);
  };

  const domain = pendingApproval.domain;
  const showScopes = Boolean(domain) && !correction.trim();

  const handleReject = () => {
    setCorrection('');
    rejectPending();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) handleApprove();
    if (e.key === 'Escape') handleReject();
  };

  return (
    <div className="approval-card">
      <div className="approval-header">
        <span className="approval-title">Agent wants to perform {pendingApproval.blocks.length} action{pendingApproval.blocks.length !== 1 ? 's' : ''}</span>
      </div>

      <ul className="approval-actions">
        {pendingApproval.blocks.map((b, i) => (
          <li key={i} className="approval-action-item">
            <span className="approval-action-icon">{actionIcon(b)}</span>
            <span className="approval-action-label">{describeBlock(b)}</span>
          </li>
        ))}
      </ul>

      <textarea
        className="approval-correction"
        aria-label="Correction"
        placeholder="Optional: type a correction or change of plan, then Approve — or leave blank to proceed as planned"
        value={correction}
        onChange={e => setCorrection(e.target.value)}
        onKeyDown={handleKeyDown}
        rows={2}
      />

      {showScopes && (
        <div className="approval-scopes">
          <span className="approval-scopes-label">Allow {domain} without asking:</span>
          <button className="approval-scope-btn" onClick={() => handleScope('allow_site')}>This chat</button>
          <button className="approval-scope-btn" onClick={() => handleScope('session_only')}>This session</button>
          <button className="approval-scope-btn" onClick={() => handleScope('allow_all_chats')}>Always</button>
        </div>
      )}

      <div className="approval-buttons">
        <button className="approval-btn approval-btn--reject" onClick={handleReject}>
          ✕ Reject
        </button>
        <button className="approval-btn approval-btn--approve" onClick={handleApprove}>
          ✓ {correction.trim() ? 'Apply correction' : 'Approve'}
        </button>
      </div>

      <div className="approval-hint">Ctrl+Enter to approve · Esc to reject</div>
    </div>
  );
}
