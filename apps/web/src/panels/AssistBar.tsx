import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { docName, mode, scene } from '../editor/editor';
import {
  listModels,
  resetAssist,
  saveOpenAIEndpoint,
  sendPrompt,
  undoAssistTurn,
  type AssistEvent,
  type AssistModel,
  type OpenAIEndpointInfo,
  type SpeechModel,
  type ThinkChoice,
} from '../editor/assist';
import { speak, stopSpeaking, useSpeaking, voiceLabel, type SpeechChoice } from '../editor/speech';
import { useEditor } from '../editor/store';
import { Markdown } from './Markdown';

type Entry =
  | { kind: 'user'; text: string }
  | { kind: 'tool'; name: string; ok?: boolean; detail?: string }
  | { kind: 'thinking'; text: string; ms: number }
  | { kind: 'reply'; text: string; id: string }
  | { kind: 'error'; text: string };

const TOOL_LABELS: Record<string, string> = {
  get_canvas: 'Read the canvas',
  get_selection: 'Read the selection',
  get_layout: 'Measured layout',
  list_tokens: 'Read design tokens',
  create_nodes: 'Created nodes',
  update_nodes: 'Updated nodes',
  move_node: 'Moved a node',
  duplicate_node: 'Duplicated a node',
  align_nodes: 'Aligned nodes',
  distribute_nodes: 'Distributed nodes',
  delete_nodes: 'Deleted nodes',
  undo_agent_change: 'Undid a change',
  select_nodes: 'Selected the result',
  read_skill: 'Read the design guide',
  get_screenshot: 'Took a screenshot',
  export_code: 'Exported React code',
  storybook_components: 'Browsed Storybook',
};

const modelKey = (m: Pick<AssistModel, 'name' | 'provider'>) => (m.provider === 'openai' ? `openai::${m.name}` : m.name);
const findModel = (list: AssistModel[] | null, key: string) =>
  list?.find((m) => modelKey(m) === key) ?? list?.find((m) => m.name === key);

function layerGlyph(node: { component?: boolean; instance?: unknown; storybook?: unknown; type: string; tag: string }): string {
  if (node.component) return '◆';
  if (node.instance) return '◇';
  if (node.storybook) return '✦';
  if (node.type === 'text') return 'T';
  if (node.tag === 'img') return '◪';
  return '#';
}
function layerLabel(node: { type: string; text?: string; name: string }): string {
  return node.type === 'text' && node.text && node.name === 'Text' ? node.text : node.name;
}

const MODEL_KEY = 'weft:assist-model';
const SPEAK_KEY = 'weft:assist-speak';
const SPEECH_MODEL_KEY = 'weft:assist-speech-model';
/** The voice chosen for each speech model is kept under `<key>:<model>`; the bare key is from when there was one model. */
const VOICE_KEY = 'weft:assist-voice';
/** Remembered choices are a convenience only: storage may be unavailable. */
const saved = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const remember = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Not remembered.
  }
};
/** The thinking choice is kept per model under `<key>:<model>`. */
const THINK_KEY = 'weft:assist-think';
const THINK_LABELS: Record<ThinkChoice, string> = { off: 'Think: off', on: 'Think: on', low: 'Think: low', medium: 'Think: medium', high: 'Think: high' };
const thinkOptions = (m: AssistModel): ThinkChoice[] => (m.thinkLevels ? ['off', 'low', 'medium', 'high'] : ['off', 'on']);
/** A model's thinking choice: the one remembered for it, else off locally (fast small edits) and on in the cloud. */
function thinkFor(m: AssistModel, wanted: string | null | undefined): ThinkChoice {
  const options = thinkOptions(m);
  if (options.includes(wanted as ThinkChoice)) return wanted as ThinkChoice;
  // A choice made under the other kind of menu: "on" becomes a middle level, a level becomes "on".
  if (wanted && wanted !== 'off') return m.thinkLevels ? 'medium' : 'on';
  if (wanted === 'off' || !m.cloud) return 'off';
  return m.thinkLevels ? 'medium' : 'on';
}
const seconds = (ms: number) => (ms < 1000 ? 'under a second' : `${Math.round(ms / 1000)}s`);

const gb = (bytes: number) => (bytes > 0 ? ` · ${(bytes / 1e9).toFixed(1)} GB` : '');

/** Copies a message's text (a reply's Markdown source), confirming briefly. */
function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard access denied: selecting the text still works.
    }
  };
  return (
    <button type="button" className="gf-assist-copy" aria-label="Copy message" onClick={() => void copy()}>
      {copied ? 'Copied' : 'Copy'}
    </button>
  );
}

/** Reads one reply aloud, or stops it. */
function SpeakButton({ id, text, choice, onError }: { id: string; text: string; choice: SpeechChoice; onError(message: string): void }) {
  const speaking = useSpeaking() === id;
  return (
    <button
      type="button"
      className="gf-assist-copy"
      aria-label={speaking ? 'Stop speaking' : 'Speak message'}
      onClick={() => (speaking ? stopSpeaking() : speak(id, text, choice).catch((err: Error) => onError(err.message)))}
    >
      {speaking ? 'Stop' : 'Speak'}
    </button>
  );
}

const SpeakerIcon = ({ on }: { on: boolean }) => (
  <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
    <path d="M2 5.5h2.2L7.5 2.8v8.4L4.2 8.5H2z" fill="currentColor" />
    {on ? (
      <path d="M9.6 4.6a3.4 3.4 0 0 1 0 4.8M11.2 3a5.6 5.6 0 0 1 0 8" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    ) : (
      <path d="m9.5 5.3 3 3.4m0-3.4-3 3.4" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    )}
  </svg>
);

/** Prompt bar at the bottom of the canvas: edits the document with an Ollama model (local or cloud) through the server. */
export function AssistBar() {
  if (mode !== 'server') {
    return (
      <div className="gf-assist" data-testid="assist">
        <div className="gf-assist-bar gf-assist-off">Assist needs the Weft server: open without ?offline or ?ephemeral and run pnpm dev.</div>
      </div>
    );
  }
  return <AssistPrompt />;
}

function AssistPrompt() {
  const selection = useEditor((s) => s.selection);
  const [models, setModels] = useState<AssistModel[] | null>(null);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [openai, setOpenai] = useState<OpenAIEndpointInfo | null>(null);
  const [openaiError, setOpenaiError] = useState<string | null>(null);
  const [endpointOpen, setEndpointOpen] = useState(false);
  const [endpointUrl, setEndpointUrl] = useState('http://127.0.0.1:8888');
  const [endpointKey, setEndpointKey] = useState('');
  const [endpointBusy, setEndpointBusy] = useState(false);
  const [endpointMsg, setEndpointMsg] = useState<string | null>(null);
  const [model, setModel] = useState<string>('');
  const [text, setText] = useState('');
  const [entries, setEntries] = useState<Entry[]>([]);
  const [open, setOpen] = useState(true);
  const [running, setRunning] = useState<AbortController | null>(null);
  const [canUndo, setCanUndo] = useState(false);
  const [speech, setSpeech] = useState<SpeechModel[]>([]);
  const [speechModel, setSpeechModel] = useState(() => saved(SPEECH_MODEL_KEY));
  const [speakOn, setSpeakOn] = useState(() => saved(SPEAK_KEY) === 'on');
  const [voices, setVoices] = useState<Record<string, string>>({});
  const [thinkChoices, setThinkChoices] = useState<Record<string, ThinkChoice>>({});
  const logRef = useRef<HTMLDivElement>(null);
  const replyIds = useRef(0);
  // A reply arrives mid-turn: read the speech choices as they are then, not when the prompt was sent.
  const activeSpeech = speech.find((m) => m.model === speechModel) ?? speech[0];
  const wanted = activeSpeech && (voices[activeSpeech.model] ?? saved(`${VOICE_KEY}:${activeSpeech.model}`) ?? saved(VOICE_KEY));
  const choice: SpeechChoice = { model: activeSpeech?.model ?? '', voice: wanted && activeSpeech?.voices.includes(wanted) ? wanted : 'default' };
  const speakRef = useRef({ on: false, choice });
  speakRef.current = { on: speakOn && !!activeSpeech, choice };

  const applyModels = (found: AssistModel[], preferProvider?: 'openai' | 'ollama') => {
    setModels(found);
    setModel((current) => {
      if (preferProvider) {
        const picked = found.find((m) => (m.provider ?? 'ollama') === preferProvider);
        if (picked) {
          const k = modelKey(picked);
          remember(MODEL_KEY, k);
          return k;
        }
      }
      const existing = findModel(found, current);
      if (existing) return modelKey(existing);
      const previous = saved(MODEL_KEY);
      const prevMatch = previous ? findModel(found, previous) : undefined;
      // Offline-first: a cloud model is only picked when the user chose it.
      const fallback = prevMatch ?? found.find((m) => !m.cloud) ?? found[0];
      return fallback ? modelKey(fallback) : '';
    });
  };

  const loadModels = async () => {
    const { models: found, speech: info, openai: ep, error, openaiError: epErr } = await listModels();
    setSpeech(info);
    setOpenai(ep);
    setOpenaiError(epErr ?? null);
    if (ep?.url) setEndpointUrl(ep.url.replace(/\/v1$/i, ''));
    setModelsError(error ?? null);
    applyModels(found);
  };
  useEffect(() => {
    void loadModels();
    return stopSpeaking;
  }, []);

  const connectEndpoint = async (e: FormEvent) => {
    e.preventDefault();
    setEndpointBusy(true);
    setEndpointMsg(null);
    try {
      const res = await saveOpenAIEndpoint({
        url: endpointUrl.trim(),
        ...(endpointKey.trim() ? { apiKey: endpointKey.trim() } : {}),
      });
      if (res.error) {
        setEndpointMsg(res.error);
        return;
      }
      setOpenai(res.openai);
      setOpenaiError(res.openaiError ?? null);
      setEndpointKey('');
      const openaiCount = res.models.filter((m) => m.provider === 'openai').length;
      if (res.openaiError) {
        setEndpointMsg(res.openaiError);
      } else {
        setModelsError(null);
        applyModels(res.models, openaiCount > 0 ? 'openai' : undefined);
        setEndpointMsg(
          openaiCount > 0
            ? `Connected to ${res.openai?.label ?? 'API'} · ${openaiCount} model${openaiCount === 1 ? '' : 's'}`
            : `Connected to ${res.openai?.label ?? 'API'}, but no model is loaded yet`,
        );
      }
    } catch (err) {
      setEndpointMsg((err as Error).message);
    } finally {
      setEndpointBusy(false);
    }
  };

  const disconnectEndpoint = async () => {
    setEndpointBusy(true);
    setEndpointMsg(null);
    try {
      const res = await saveOpenAIEndpoint({ url: null });
      setOpenai(null);
      setOpenaiError(null);
      setEndpointKey('');
      applyModels(res.models);
      setEndpointMsg('Disconnected');
    } finally {
      setEndpointBusy(false);
    }
  };

  const speechError = (message: string) => setEntries((list) => [...list, { kind: 'error', text: `Speech: ${message}` }]);
  const speakReply = (id: string, text: string) => void speak(id, text, speakRef.current.choice).catch((err: Error) => speechError(err.message));
  const toggleSpeak = () => {
    const on = !speakOn;
    setSpeakOn(on);
    remember(SPEAK_KEY, on ? 'on' : 'off');
    if (!on) stopSpeaking();
  };
  const chooseSpeechModel = (name: string) => {
    stopSpeaking();
    setSpeechModel(name);
    remember(SPEECH_MODEL_KEY, name);
  };
  const chooseVoice = (name: string) => {
    setVoices((current) => ({ ...current, [choice.model]: name }));
    remember(`${VOICE_KEY}:${choice.model}`, name);
  };

  useLayoutEffect(() => {
    const log = logRef.current;
    if (log) log.scrollTop = log.scrollHeight;
  }, [entries, open]);

  const chooseModel = (key: string) => {
    setModel(key);
    remember(MODEL_KEY, key);
  };

  const selected = findModel(models, model);
  const think = selected?.thinking ? thinkFor(selected, thinkChoices[selected.name] ?? saved(`${THINK_KEY}:${selected.name}`)) : undefined;
  const chooseThink = (choice: ThinkChoice) => {
    if (!selected) return;
    setThinkChoices((all) => ({ ...all, [selected.name]: choice }));
    remember(`${THINK_KEY}:${selected.name}`, choice);
  };

  const onEvent = (e: AssistEvent) => {
    const id = e.type === 'message' ? `reply-${replyIds.current++}` : '';
    if (e.type === 'message' && speakRef.current.on) speakReply(id, e.text);
    setEntries((list) => {
      switch (e.type) {
        case 'tool':
          return [...list, { kind: 'tool', name: e.name }];
        case 'thinking':
          return [...list, { kind: 'thinking', text: e.text, ms: e.ms }];
        case 'tool_result': {
          const at = list.findLastIndex((x) => x.kind === 'tool' && x.name === e.name && x.ok === undefined);
          if (at < 0) return list;
          const next = [...list];
          next[at] = { kind: 'tool', name: e.name, ok: e.ok, detail: e.ok ? undefined : e.text };
          return next;
        }
        case 'message':
          return [...list, { kind: 'reply', text: e.text, id }];
        case 'error':
          return [...list, { kind: 'error', text: e.message }];
        case 'done':
          return list;
      }
    });
    if (e.type === 'done') setCanUndo(e.edits > 0);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const prompt = text.trim();
    if (!prompt || !selected || running) return;
    const controller = new AbortController();
    stopSpeaking();
    setRunning(controller);
    setText('');
    setOpen(true);
    setEntries((list) => [...list, { kind: 'user', text: prompt }]);
    try {
      await sendPrompt(
        {
          doc: docName,
          model: selected.name,
          ...(selected.provider && { provider: selected.provider }),
          prompt,
          selection: useEditor.getState().selection,
          ...(think && { think }),
        },
        onEvent,
        controller.signal,
      );
    } catch (err) {
      if (!controller.signal.aborted) onEvent({ type: 'error', message: (err as Error).message });
    } finally {
      if (controller.signal.aborted) setEntries((list) => [...list, { kind: 'error', text: 'Stopped.' }]);
      setRunning(null);
    }
  };

  const undo = async () => {
    const { undone } = await undoAssistTurn();
    setCanUndo(false);
    const text = undone ? `Undid ${undone} change${undone === 1 ? '' : 's'}.` : 'Nothing to undo.';
    setEntries((list) => [...list, { kind: 'reply', text, id: `reply-${replyIds.current++}` }]);
  };

  const newChat = async () => {
    running?.abort();
    stopSpeaking();
    await resetAssist();
    setEntries([]);
    setCanUndo(false);
  };

  const cloud = !!selected?.cloud;
  const localOllama = models?.filter((m) => !m.cloud && (m.provider ?? 'ollama') === 'ollama') ?? [];
  const localOpenAI = models?.filter((m) => !m.cloud && m.provider === 'openai') ?? [];
  const cloudOllama = models?.filter((m) => m.cloud && (m.provider ?? 'ollama') === 'ollama') ?? [];
  const cloudOpenAI = models?.filter((m) => m.cloud && m.provider === 'openai') ?? [];
  const openaiLabel = openai?.label ?? localOpenAI[0]?.providerLabel ?? cloudOpenAI[0]?.providerLabel ?? 'OpenAI API';
  const selectedNodes = selection
    .map((id) => scene.nodes.get(id))
    .filter((n): n is NonNullable<typeof n> => !!n);
  const target =
    selection.length === 1 ? (scene.nodes.get(selection[0]!)?.name ?? 'the selection') : selection.length > 1 ? `${selection.length} layers` : 'the canvas';

  return (
    <div className="gf-assist" data-testid="assist">
      {endpointOpen && (
        <form className="gf-assist-endpoint" data-testid="assist-endpoint-panel" onSubmit={(e) => void connectEndpoint(e)}>
          <div className="gf-assist-endpoint-head">
            <span className="gf-assist-endpoint-title">OpenAI-compatible API</span>
            <button
              type="button"
              className="gf-assist-chip"
              onClick={() => {
                setEndpointUrl('http://127.0.0.1:8888');
                setEndpointMsg(null);
              }}
            >
              Unsloth :8888
            </button>
            <button
              type="button"
              className="gf-assist-chip"
              onClick={() => {
                setEndpointUrl('http://127.0.0.1:1234');
                setEndpointMsg(null);
              }}
            >
              LM Studio :1234
            </button>
            <button type="button" className="gf-tool gf-assist-icon gf-assist-endpoint-close" aria-label="Close API settings" onClick={() => setEndpointOpen(false)}>
              ×
            </button>
          </div>
          <div className="gf-assist-endpoint-fields">
            <input
              className="gf-input"
              aria-label="OpenAI API base URL"
              placeholder="http://127.0.0.1:8888"
              value={endpointUrl}
              onChange={(e) => setEndpointUrl(e.target.value)}
            />
            <input
              className="gf-input"
              type="password"
              aria-label="OpenAI API key"
              placeholder={openai?.hasKey ? 'Key saved (leave blank to keep)' : 'API key (optional if Keyless API is on)'}
              value={endpointKey}
              onChange={(e) => setEndpointKey(e.target.value)}
            />
          </div>
          <div className="gf-assist-endpoint-actions">
            <button type="submit" className="gf-tool gf-assist-send is-active" disabled={endpointBusy || !endpointUrl.trim()}>
              {endpointBusy ? 'Connecting…' : openai ? 'Update' : 'Connect'}
            </button>
            {openai && (
              <button type="button" className="gf-tool" disabled={endpointBusy} onClick={() => void disconnectEndpoint()}>
                Disconnect
              </button>
            )}
            <span className={`gf-assist-endpoint-msg${openaiError || endpointMsg?.includes('Unauthorized') ? ' is-err' : ''}`}>
              {endpointMsg ?? openaiError ?? (openai ? `Connected · ${openai.url}` : 'Works with Unsloth Studio, LM Studio, llama-server, vLLM')}
            </span>
          </div>
        </form>
      )}
      {open && entries.length > 0 && (
        <div className="gf-assist-log" ref={logRef} data-testid="assist-log">
          {entries.map((entry, i) =>
            entry.kind === 'thinking' ? (
              <details key={i} className="gf-assist-entry is-thinking">
                <summary>Thought for {seconds(entry.ms)}</summary>
                <div className="gf-assist-thought">{entry.text}</div>
              </details>
            ) : entry.kind === 'reply' || entry.kind === 'user' ? (
              <div key={i} className={`gf-assist-message is-${entry.kind}`}>
                <div className={`gf-assist-entry is-${entry.kind}`}>{entry.kind === 'reply' ? <Markdown text={entry.text} /> : entry.text}</div>
                <div className="gf-assist-actions">
                  <CopyButton text={entry.text} />
                  {entry.kind === 'reply' && activeSpeech && <SpeakButton id={entry.id} text={entry.text} choice={choice} onError={speechError} />}
                </div>
              </div>
            ) : (
              <div key={i} className={`gf-assist-entry is-${entry.kind}${entry.kind === 'tool' && entry.ok === false ? ' is-failed' : ''}`}>
                {entry.kind === 'tool' ? (
                  <>
                    <span className="gf-assist-tool-mark">{entry.ok === undefined ? '…' : entry.ok ? '✓' : '✕'}</span>
                    {TOOL_LABELS[entry.name] ?? entry.name}
                    {entry.detail && <span className="gf-assist-detail">{entry.detail}</span>}
                  </>
                ) : (
                  entry.text
                )}
              </div>
            ),
          )}
          {running && <div className="gf-assist-entry is-pending">Thinking…</div>}
        </div>
      )}
      <form className="gf-assist-bar" onSubmit={submit}>
        {selectedNodes.length > 0 && (
          <div className="gf-assist-selection" data-testid="assist-selection">
            {selectedNodes.slice(0, 4).map((node) => {
              const label = layerLabel(node);
              return (
                <span key={node.id} className="gf-assist-sel-pill" title={`${label} <${node.tag}>`}>
                  <span className="gf-assist-sel-glyph" aria-hidden="true">
                    {layerGlyph(node)}
                  </span>
                  <span className="gf-assist-sel-name">{label}</span>
                  <button
                    type="button"
                    className="gf-assist-sel-remove"
                    aria-label={`Remove ${label} from selection`}
                    title="Deselect"
                    onClick={() => useEditor.getState().select(selection.filter((id) => id !== node.id))}
                  >
                    ×
                  </button>
                </span>
              );
            })}
            {selectedNodes.length > 4 && (
              <span className="gf-assist-sel-pill is-more" title={`${selectedNodes.length} layers selected`}>
                <span className="gf-assist-sel-name">+{selectedNodes.length - 4} more</span>
                <button
                  type="button"
                  className="gf-assist-sel-remove"
                  aria-label="Clear selection"
                  title="Clear selection"
                  onClick={() => useEditor.getState().select([])}
                >
                  ×
                </button>
              </span>
            )}
          </div>
        )}
        <textarea
          className="gf-assist-input"
          aria-label="Ask the model"
          placeholder={`Ask the ${cloud ? 'cloud' : 'local'} model to edit ${target}…`}
          rows={2}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            // Enter sends, Shift+Enter starts a new line (not while an IME is composing).
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            } else if (e.key === 'Escape') {
              stopSpeaking();
              if (running) running.abort();
              else e.currentTarget.blur();
            }
          }}
        />
        <div className="gf-assist-controls">
          {entries.length > 0 && (
            <button
              type="button"
              className="gf-tool gf-assist-icon"
              aria-label={open ? 'Hide conversation' : 'Show conversation'}
              onClick={() => setOpen((o) => !o)}
            >
              <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" style={{ transform: open ? 'none' : 'rotate(180deg)' }}>
                <path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          )}
          {modelsError || models?.length === 0 ? (
            <span className="gf-assist-status" data-testid="assist-status">
              {modelsError ?? 'No models with tool calling. Pull one with ollama pull or connect an API.'}{' '}
              <button type="button" className="gf-assist-link" onClick={() => void loadModels()}>
                Retry
              </button>
            </span>
          ) : (
            <select
              className="gf-assist-model"
              aria-label="Assist model"
              value={model}
              disabled={!models || !!running}
              onChange={(e) => chooseModel(e.target.value)}
            >
              {!models && <option>Loading models…</option>}
              {localOllama.length > 0 && (
                <optgroup label={localOpenAI.length > 0 ? 'Local · Ollama' : 'Local · on this machine'}>
                  {localOllama.map((m) => (
                    <option key={modelKey(m)} value={modelKey(m)} title={`${m.name}${gb(m.size)}`}>
                      {m.name}
                    </option>
                  ))}
                </optgroup>
              )}
              {localOpenAI.length > 0 && (
                <optgroup label={`Local · ${openaiLabel}`}>
                  {localOpenAI.map((m) => (
                    <option key={modelKey(m)} value={modelKey(m)} title={`${m.name} (${openaiLabel})`}>
                      {m.name}
                    </option>
                  ))}
                </optgroup>
              )}
              {cloudOllama.length > 0 && (
                <optgroup label="Cloud · ollama.com">
                  {cloudOllama.map((m) => (
                    <option key={modelKey(m)} value={modelKey(m)} title={`${m.name} runs on ollama.com: your prompt and the document are sent there`}>
                      ☁ {m.name}
                    </option>
                  ))}
                </optgroup>
              )}
              {cloudOpenAI.length > 0 && (
                <optgroup label={`Cloud · ${openaiLabel}`}>
                  {cloudOpenAI.map((m) => (
                    <option key={modelKey(m)} value={modelKey(m)} title={`${m.name} runs on ${openaiLabel}: your prompt and the document are sent there`}>
                      ☁ {m.name}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          )}
          <button
            type="button"
            className={`gf-tool gf-assist-api-btn${endpointOpen ? ' is-active' : ''}`}
            data-testid="assist-endpoint-btn"
            aria-label="Connect OpenAI-compatible API"
            aria-expanded={endpointOpen}
            title={openai ? `${openai.label} (${openai.url})` : 'Connect Unsloth Studio or any OpenAI-compatible server'}
            onClick={() => {
              setEndpointOpen((v) => !v);
              setEndpointMsg(null);
            }}
          >
            {openai && <span className={`gf-assist-api-dot${openaiError ? ' is-err' : ''}`} aria-hidden="true" />}
            API
          </button>
          {selected?.thinking && think && (
            <select
              className="gf-assist-model gf-assist-think"
              aria-label="Thinking"
              title="Reasoning before each step: slower, but better at harder changes"
              value={think}
              disabled={!!running}
              onChange={(e) => chooseThink(e.target.value as ThinkChoice)}
            >
              {thinkOptions(selected).map((o) => (
                <option key={o} value={o}>
                  {THINK_LABELS[o]}
                </option>
              ))}
            </select>
          )}
          {cloud && (
            <span className="gf-assist-cloud" data-testid="assist-cloud" title="This model runs on ollama.com: your prompt and the document are sent there, and it needs a network">
              Cloud
            </span>
          )}
          {activeSpeech && (
            <button
              type="button"
              className={`gf-tool gf-assist-icon${speakOn ? ' is-active' : ''}`}
              aria-label="Speak replies"
              aria-pressed={speakOn}
              title={`Speak replies aloud with ${activeSpeech.model} (on this machine)`}
              onClick={toggleSpeak}
            >
              <SpeakerIcon on={speakOn} />
            </button>
          )}
          {activeSpeech && speakOn && speech.length > 1 && (
            <select className="gf-assist-model gf-assist-voice" aria-label="Speech model" value={activeSpeech.model} onChange={(e) => chooseSpeechModel(e.target.value)}>
              {speech.map((m) => (
                <option key={m.model} value={m.model}>
                  {m.model.replace(/:latest$/, '')}
                </option>
              ))}
            </select>
          )}
          {activeSpeech && speakOn && (
            <select className="gf-assist-model gf-assist-voice" aria-label="Voice" value={choice.voice} onChange={(e) => chooseVoice(e.target.value)}>
              {activeSpeech.voices.map((v) => (
                <option key={v} value={v}>
                  {voiceLabel(v)}
                </option>
              ))}
            </select>
          )}
          <span className="gf-assist-spacer" />
          <button
            type="button"
            className="gf-tool"
            aria-label="Undo assist change"
            title="Undo the model's last change (⌘Z undoes only your own edits)"
            disabled={!canUndo || !!running}
            onClick={() => void undo()}
          >
            Undo
          </button>
          {entries.length > 0 && (
            <button type="button" className="gf-tool" disabled={!!running} onClick={() => void newChat()}>
              New
            </button>
          )}
          {running ? (
            <button
              type="button"
              className="gf-tool gf-assist-send"
              onClick={() => {
                stopSpeaking();
                running.abort();
              }}
            >
              Stop
            </button>
          ) : (
            <button type="submit" className="gf-tool gf-assist-send is-active" disabled={!text.trim() || !selected}>
              Send
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
