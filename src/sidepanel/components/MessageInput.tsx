import { useState, useRef, useCallback, useEffect, useMemo, type KeyboardEvent, type ChangeEvent } from 'react';
import { useStore } from '../store';
import { appendTranscription, getRecognitionCtor, type RecognitionEngine } from '../voice';
import { matchCommands, parseSlash, type SlashCommand } from '../commands';
import { ingestFile, DEFAULT_FRAME_COUNT, type IngestKind } from '@/lib/fileIngest';
import { asSlashCommands, listShortcuts, resolveShortcut, type Shortcut } from '@/lib/shortcuts';
import type { ContentBlock } from '@/lib/types';

function SendIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" width={14} height={14}>
      <path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z"/>
    </svg>
  );
}

function StopIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" width={14} height={14}>
      <rect x={6} y={6} width={12} height={12} rx={2}/>
    </svg>
  );
}

function PaperclipIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} width={15} height={15}>
      <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/>
    </svg>
  );
}

function MicIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" width={14} height={14} aria-hidden="true">
      <path d="M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-3.08A7 7 0 0 0 19 11h-2z"/>
    </svg>
  );
}

type ChipKind = IngestKind | 'pending';

interface Attachment {
  id: number;
  name: string;
  size: number;
  kind: ChipKind;
  blocks: ContentBlock[];
  note?: string;
}

const KIND_LABEL: Record<ChipKind, string> = {
  pending: 'reading…',
  text: 'text',
  pdf: 'PDF',
  image: 'image',
  video: 'video',
  unsupported: 'unreadable',
};

const HISTORY_KEY = 'inputHistory';
const HISTORY_MAX = 50;

let attachmentSeq = 0;

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function MessageInput() {
  const [text, setText] = useState('');
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [cmdIndex, setCmdIndex] = useState(0);
  const [cmdDismissed, setCmdDismissed] = useState(false);
  const [shortcuts, setShortcuts] = useState<Shortcut[]>([]);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const isStreaming = useStore(s => s.isStreaming);
  const sendMessage = useStore(s => s.sendMessage);
  const stopGeneration = useStore(s => s.stopGeneration);
  const runCommand = useStore(s => s.runCommand);
  const attachedRecordingId = useStore(s => s.attachedRecordingId);
  const recordings = useStore(s => s.recordings);
  const setAttachedRecording = useStore(s => s.setAttachedRecording);
  const setShowRecordings = useStore(s => s.setShowRecordings);
  const attachedRecording = recordings.find(r => r.id === attachedRecordingId);

  const supportsVision = useStore(s => s.settings.provider.supportsVision);
  const videoFrameCount = useStore(s => s.settings.videoFrameCount);
  const voiceInputLanguage = useStore(s => s.settings.voiceInputLanguage);
  const [listening, setListening] = useState(false);
  const [voiceHint, setVoiceHint] = useState('');
  const recognitionRef = useRef<RecognitionEngine | null>(null);

  const historyRef = useRef<string[]>([]);
  const historyIdxRef = useRef(-1);
  const draftRef = useRef('');

  const shortcutCommands = useMemo(() => asSlashCommands(shortcuts), [shortcuts]);
  const shortcutNames = useMemo(() => shortcutCommands.map(c => c.name), [shortcutCommands]);

  const shortcutFor = useCallback(
    (name: string) => (shortcutNames.includes(name) ? resolveShortcut(shortcuts, name) : undefined),
    [shortcuts, shortcutNames]
  );

  const commandMatches = matchCommands(text, shortcutCommands);
  const cmdOpen = !isStreaming && !cmdDismissed && commandMatches.length > 0;
  const activeIndex = Math.min(cmdIndex, commandMatches.length - 1);
  const activeCmd = commandMatches[activeIndex];

  useEffect(() => {
    listShortcuts()
      .then(setShortcuts)
      .catch(() => {});
  }, []);

  useEffect(() => {
    chrome.storage.local
      .get(HISTORY_KEY)
      .then(stored => {
        const list = stored[HISTORY_KEY];
        if (!Array.isArray(list)) return;
        historyRef.current = list.filter((v): v is string => typeof v === 'string').slice(-HISTORY_MAX);
      })
      .catch(() => {});
  }, []);

  const stopListening = useCallback(() => {
    recognitionRef.current?.stop();
    recognitionRef.current = null;
    setListening(false);
  }, []);

  const startListening = useCallback(() => {
    const Ctor = getRecognitionCtor();
    if (!Ctor) { setVoiceHint('Voice input is not supported in this browser'); return; }
    setVoiceHint('');
    const rec = new Ctor();
    rec.lang = voiceInputLanguage;
    rec.continuous = false;
    rec.interimResults = true;
    rec.onresult = (e) => {
      const next = e.final || e.interim;
      if (next) setText(prev => appendTranscription(prev.trimEnd(), next));
      setVoiceHint('');
    };
    rec.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        setVoiceHint('Microphone access denied — allow it in the browser prompt');
      } else if (e.error === 'no-speech') {
        setVoiceHint('No speech detected');
      } else {
        setVoiceHint('Voice input unavailable');
      }
    };
    rec.onend = () => {
      recognitionRef.current = null;
      setListening(false);
    };
    recognitionRef.current = rec;
    setListening(true);
    rec.start();
  }, [voiceInputLanguage]);

  const toggleVoice = () => {
    if (listening) stopListening();
    else startListening();
  };

  useEffect(() => {
    if (!voiceHint) return;
    const t = setTimeout(() => setVoiceHint(''), 4000);
    return () => clearTimeout(t);
  }, [voiceHint]);

  const autoResize = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, []);

  useEffect(() => {
    autoResize();
  }, [text, autoResize]);

  const handleChange = (e: ChangeEvent<HTMLTextAreaElement>) => {
    setText(e.target.value);
    setCmdDismissed(false);
    setCmdIndex(0);
  };

  const recall = useCallback((value: string) => {
    setText(value);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    });
  }, []);

  const pushHistory = useCallback((entry: string) => {
    historyIdxRef.current = -1;
    draftRef.current = '';
    if (!entry) return;
    const list = historyRef.current;
    if (list[list.length - 1] === entry) return;
    const next = [...list, entry].slice(-HISTORY_MAX);
    historyRef.current = next;
    chrome.storage.local.set({ [HISTORY_KEY]: next }).catch(() => {});
  }, []);

  const send = useCallback(async () => {
    const trimmed = text.trim();
    if (!trimmed && attachments.length === 0) return;
    if (isStreaming) return;
    if (attachments.some(a => a.kind === 'pending')) return;

    const command = attachments.length === 0 ? parseSlash(trimmed, shortcutNames) : null;
    const unreadable = attachments.filter(a => a.kind === 'unsupported');
    const content: ContentBlock[] = [
      ...attachments.flatMap(a => a.blocks),
      ...(unreadable.length > 0
        ? [{
            type: 'text' as const,
            text: unreadable
              .map(a => `Attached file ${a.name} could not be read: ${a.note ?? 'unsupported file type'}`)
              .join('\n'),
          }]
        : []),
      ...(trimmed ? [{ type: 'text' as const, text: trimmed }] : []),
    ];

    pushHistory(trimmed);
    setText('');
    setCmdDismissed(true);
    setCmdIndex(0);

    if (command) {
      const shortcut = shortcutFor(command.name);
      if (shortcut) {
        const prompt = command.args ? `${shortcut.prompt}\n\n${command.args}` : shortcut.prompt;
        await sendMessage([{ type: 'text', text: prompt }]);
        return;
      }
      await runCommand(command.name, command.args);
      return;
    }

    setAttachments([]);
    await sendMessage(content);
  }, [text, attachments, isStreaming, sendMessage, runCommand, pushHistory, shortcutNames, shortcutFor]);

  const applyCommand = useCallback(
    (cmd: SlashCommand, submit: boolean) => {
      setCmdDismissed(true);
      setCmdIndex(0);
      const shortcut = shortcutFor(cmd.name);
      if (shortcut) {
        recall(shortcut.prompt);
        return;
      }
      if (submit && !cmd.hint) {
        pushHistory(`/${cmd.name}`);
        setText('');
        void runCommand(cmd.name, '');
        return;
      }
      recall(`/${cmd.name} `);
    },
    [pushHistory, recall, runCommand, shortcutFor]
  );

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    const el = e.currentTarget;

    if (cmdOpen && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      const step = e.key === 'ArrowUp' ? -1 : 1;
      setCmdIndex((activeIndex + step + commandMatches.length) % commandMatches.length);
      return;
    }

    if (e.key === 'Tab' && cmdOpen && activeCmd) {
      e.preventDefault();
      applyCommand(activeCmd, false);
      return;
    }

    if (e.key === 'Escape') {
      if (cmdOpen) {
        e.preventDefault();
        setCmdDismissed(true);
        return;
      }
      if (historyIdxRef.current !== -1) {
        e.preventDefault();
        historyIdxRef.current = -1;
        recall(draftRef.current);
      }
      return;
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (cmdOpen && activeCmd) applyCommand(activeCmd, true);
      else void send();
      return;
    }

    if (e.key === 'ArrowUp') {
      if (el.selectionStart !== el.selectionEnd) return;
      if (el.selectionStart > 0 && el.value.lastIndexOf('\n', el.selectionStart - 1) !== -1) return;
      const list = historyRef.current;
      if (list.length === 0) return;
      e.preventDefault();
      if (historyIdxRef.current === -1) {
        draftRef.current = el.value;
        historyIdxRef.current = list.length;
      }
      historyIdxRef.current = Math.max(0, historyIdxRef.current - 1);
      recall(list[historyIdxRef.current] ?? '');
      return;
    }

    if (e.key === 'ArrowDown') {
      if (historyIdxRef.current === -1) return;
      if (el.selectionStart !== el.selectionEnd) return;
      if (el.value.indexOf('\n', el.selectionEnd) !== -1) return;
      e.preventDefault();
      const list = historyRef.current;
      const next = historyIdxRef.current + 1;
      if (next >= list.length) {
        historyIdxRef.current = -1;
        recall(draftRef.current);
        return;
      }
      historyIdxRef.current = next;
      recall(list[next] ?? '');
    }
  };

  const addFiles = useCallback(
    async (files: File[]) => {
      const opts = {
        visionSupported: supportsVision !== false,
        maxFrames: videoFrameCount ?? DEFAULT_FRAME_COUNT,
      };
      for (const file of files) {
        const id = ++attachmentSeq;
        const name = file.name || 'pasted file';
        setAttachments(prev => [...prev, { id, name, size: file.size, kind: 'pending', blocks: [] }]);
        const result = await ingestFile(file, opts);
        setAttachments(prev =>
          prev.map(a => (a.id === id ? { ...a, kind: result.kind, blocks: result.blocks, note: result.note } : a))
        );
      }
    },
    [supportsVision, videoFrameCount]
  );

  const handlePaste = useCallback(
    async (e: React.ClipboardEvent) => {
      const files = Array.from(e.clipboardData.items)
        .filter(item => item.kind === 'file')
        .map(item => item.getAsFile())
        .filter((f): f is File => f !== null);
      if (files.length > 0) await addFiles(files);
    },
    [addFiles]
  );

  const handleFileSelect = useCallback(
    async (e: ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(e.target.files ?? []);
      if (fileInputRef.current) fileInputRef.current.value = '';
      await addFiles(files);
    },
    [addFiles]
  );

  const removeAttachment = (id: number) => setAttachments(prev => prev.filter(a => a.id !== id));

  const canSend =
    (text.trim() || attachments.length > 0) && !isStreaming && !attachments.some(a => a.kind === 'pending');

  return (
    <div className="input-area">
      {cmdOpen && (
        <ul className="slash-popover" id="slash-popover" role="listbox" aria-label="Slash commands">
          {commandMatches.map((cmd, i) => (
            <li
              key={cmd.name}
              id={`slash-cmd-${cmd.name}`}
              role="option"
              aria-selected={i === activeIndex}
              className={`slash-popover-item${i === activeIndex ? ' slash-popover-item--active' : ''}`}
              onMouseEnter={() => setCmdIndex(i)}
              onMouseDown={e => { e.preventDefault(); applyCommand(cmd, true); }}
            >
              <span className="slash-popover-name">/{cmd.name}</span>
              {cmd.hint && <span className="slash-popover-hint">{cmd.hint}</span>}
              <span className="slash-popover-desc">{cmd.description}</span>
            </li>
          ))}
        </ul>
      )}
      {(attachments.length > 0 || attachedRecording) && (
        <div className="input-attachments">
          {attachedRecording && (
            <div className="attachment-chip attachment-chip--recording" onClick={() => setShowRecordings(true)} title="Click to manage recordings">
              ⏺ {attachedRecording.name}
              <button onClick={e => { e.stopPropagation(); setAttachedRecording(null); }} title="Detach">×</button>
            </div>
          )}
          {attachments.map(a => (
            <div
              key={a.id}
              className={`attachment-chip${a.kind === 'unsupported' ? ' attachment-chip--warning' : ''}${a.kind === 'pending' ? ' attachment-chip--pending' : ''}`}
              title={a.note ?? `${KIND_LABEL[a.kind]} · ${formatSize(a.size)}`}
            >
              {a.kind === 'pending' && <span className="spinner attachment-chip-spinner" aria-hidden />}
              {a.kind === 'unsupported' && <span aria-hidden>⚠</span>}
              <span className="attachment-chip-name">{a.name}</span>
              <span className="attachment-chip-kind">
                {a.kind === 'pending' ? KIND_LABEL.pending : `${KIND_LABEL[a.kind]} · ${formatSize(a.size)}`}
              </span>
              <button onClick={() => removeAttachment(a.id)} title="Remove" aria-label={`Remove ${a.name}`}>×</button>
            </div>
          ))}
        </div>
      )}
      <div className="input-row">
        <textarea
          ref={textareaRef}
          id="a11y-composer"
          className="input-textarea"
          aria-label="Message"
          aria-controls={cmdOpen ? 'slash-popover' : undefined}
          aria-activedescendant={cmdOpen && activeCmd ? `slash-cmd-${activeCmd.name}` : undefined}
          value={text}
          onChange={handleChange}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          placeholder="Message…  (/ for commands)"
          rows={1}
          disabled={isStreaming}
        />
        <div className="input-actions">
          <button
            className={`mic-btn${listening ? ' mic-btn--listening' : ''}`}
            onClick={toggleVoice}
            disabled={isStreaming}
            title={listening ? 'Stop listening' : 'Voice input'}
            aria-label={listening ? 'Stop listening' : 'Voice input'}
            aria-pressed={listening}
          >
            <MicIcon />
          </button>
          <button className="attach-btn" onClick={() => fileInputRef.current?.click()} title="Attach file" aria-label="Attach file">
            <PaperclipIcon />
          </button>
          {isStreaming ? (
            <button className="send-btn stop-btn" onClick={stopGeneration} title="Stop" aria-label="Stop">
              <StopIcon />
            </button>
          ) : (
            <button className="send-btn" onClick={send} disabled={!canSend} title="Send (Enter)" aria-label="Send (Enter)">
              <SendIcon />
            </button>
          )}
        </div>
      </div>
      {voiceHint && <div className="voice-hint" role="status">{voiceHint}</div>}
      <input ref={fileInputRef} type="file" multiple hidden onChange={handleFileSelect} />
    </div>
  );
}
