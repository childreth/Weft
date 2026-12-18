import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { AgentIdentity, AgentRoster } from './agents';
import { ROOM_NAME, type RoomRegistry } from './room';
import { SERVER_INSTRUCTIONS, compact, createMcpServer, type ToolServices } from './tools';
import type { TraceLog, TraceLost, TraceMessage, TraceTurn } from './traces';
import { parentsText, profileFor, selectionParts, smallSelection, smallSystemPrompt, smallTools, type ProfileName } from './profiles';

/**
 * In-editor assistant backed by an Ollama model: local, or an Ollama cloud
 * model the user pulled (`ollama signin`, then a `-cloud` tag), which the
 * local daemon forwards to ollama.com. Each editor tab gets
 * its own agent identity and an in-process MCP client to the same tools
 * outside agents use, so local edits get the cursor, highlights, atomic
 * transactions and per-agent undo for free.
 */

export const DEFAULT_OLLAMA_URL = 'http://127.0.0.1:11434';
/** Tool-calling rounds in one turn. Converting a design to components took a correct model more than 12; repeats are stopped separately (`MAX_REPEATS`). */
const MAX_STEPS = 30;
/** The least a tool result is cut to: large enough for a whole outline or card even when a model's loaded context is small or unknown. */
const MAX_TOOL_RESULT_CHARS = 16_000;
/** Cloud models have large contexts: room for the whole design skill. Also the most a local model gets. */
const MAX_CLOUD_TOOL_RESULT_CHARS = 60_000;
/**
 * Characters of one tool result per token of the context a local model is
 * loaded with: about a tenth of the context. The flat 8,000 showed gemma4 a
 * tenth of a 76,000-character list, and in a replay eval it asked for the same
 * read again in 6 of 10 samples instead of doing the work.
 */
const TOOL_RESULT_CHARS_PER_CONTEXT_TOKEN = 0.3;

/** How long one tool result may be for a local model loaded with this many tokens of context. */
export function toolResultLimit(contextTokens: number | undefined): number {
  if (!contextTokens || !Number.isFinite(contextTokens)) return MAX_TOOL_RESULT_CHARS;
  return Math.min(MAX_CLOUD_TOOL_RESULT_CHARS, Math.max(MAX_TOOL_RESULT_CHARS, Math.round(contextTokens * TOOL_RESULT_CHARS_PER_CONTEXT_TOKEN)));
}
/** Repeats refused before the model is made to answer without tools. */
const MAX_REPEATS = 2;
const ANSWER_NOW = 'You are repeating tool calls. Stop calling tools and answer the user now with what you already know: what you changed, or what you found and would change.';
/**
 * Limits on one model call. An object so tests can shorten them.
 * - `stepMs`: how long a single call may run. Ours, and said plainly when it's
 *   hit: Node's `fetch` gave up on its own after 5 minutes without a byte and
 *   reported only "fetch failed".
 * - `swallowedMs`: a model that went quiet this long and then finished with no
 *   reply and no tool call was writing something Ollama took and threw away:
 *   a tool call it couldn't parse (it logs a warning and returns nothing).
 */
export const assistLimits = { stepMs: 10 * 60 * 1000, swallowedMs: 1500 };
/** Unreadable calls in a row before the turn is stopped: one nudge, then give up. */
const MAX_UNREADABLE = 2;
/** How much of a lost step's reasoning goes back with the nudge: its end, where the plan is. */
const LOST_REASONING_CHARS = 6000;
/**
 * Sent as the last message of the next call only, never kept: a small model follows what it read last.
 * It carries what the model had reasoned, because nothing else of the lost step survives: Ollama dropped the
 * call, and reasoning isn't kept in the history. Told only "write it again", gemma4 worked the task out from
 * the start, came out somewhere else and looped.
 * Size isn't the cause it names: gemma4 lost calls holding a single node, and re-sent one unchanged when told
 * only to send less. What the log showed was strings closed another way than they were opened.
 */
function unreadableCall(reasoning: string): string {
  const plan = reasoning.length > LOST_REASONING_CHARS ? `[…] ${reasoning.slice(-LOST_REASONING_CHARS)}` : reasoning;
  return [
    '[From Weft, not the user] Your last tool call could not be read, so nothing was changed: its brackets or quotes did not match.',
    plan && `This is what you had worked out before writing it:\n"""\n${plan}\n"""\nDo not work it out again: write the call for it now.`,
    'Write the call again from the start, do not repeat it as it was. End every string the way you began it, close every { and [ exactly once, and write nothing after the final }. If it holds many nodes, send fewer per call. If you were not calling a tool, answer the user in plain text now.',
  ]
    .filter(Boolean)
    .join('\n');
}
const UNREADABLE_NOTICE =
  "The model's last step ended with no reply and no tool call Weft could read: most likely a tool call whose brackets or quotes didn't match. Asking it to write the call again.";
/** Tools that only read: one of them failing changes nothing on the canvas, and succeeding does not invalidate earlier reads. */
const READ_TOOL = /^(?:(?:get|list|search|read|export)_|storybook_components$)/;
/** After this many `storybook_components` calls in one turn without an edit, nudge the model to stop catalog-shopping and build. */
const STORYBOOK_BROWSE_NUDGE_AT = 6;
const NOTHING_CHANGED = 'Nothing was changed: every edit the model tried was refused (the steps marked above), whatever its reply says. Try again, or ask for one small step.';
const UNREADABLE_STOP =
  'Stopped: the model again wrote a tool call that could not be read, so nothing from those calls was applied. Try again, ask for one small step, or use another model.';

/**
 * Ollama's error when its parser for a model's tool-call format can't read a call (Inkling 2: "invalid Inkling2
 * tool call: invalid character ']' after object key:value pair"). Some parsers drop such a call silently, others
 * fail the request with this: either way it is the same lost call, and gets the same second chance.
 */
const REFUSED_CALL = /tool call/i;

/** A model call Weft ended before it finished; `thinking` is what it had reasoned by then, the only clue to why. */
class StepStopped extends Error {
  constructor(
    message: string,
    readonly thinking: string,
  ) {
    super(message);
  }
}

/** A model call that ran past `assistLimits.stepMs`. */
class StepLimitError extends StepStopped {
  constructor(model: string, thinking: string) {
    const ms = assistLimits.stepMs;
    const spent = ms >= 60_000 ? `${Math.round(ms / 60_000)} minutes` : `${Math.round(ms / 1000)} seconds`;
    super(`Stopped: ${model} spent ${spent} on one step without finishing${thinking ? ' (its reasoning so far is above)' : ''}. Try a smaller request, or a step at a time.`, thinking);
  }
}

/** A model call ended because the model was writing the same lines over and over (`isRepeating`). */
class StepLoopError extends StepStopped {
  constructor(model: string, thinking: string, where: 'reasoning' | 'reply') {
    const shown = where === 'reasoning' ? ' (they are at the end of its reasoning above)' : '';
    super(`Stopped: ${model} got stuck writing the same lines over and over in its ${where}${shown}, so Weft ended the step. Nothing from this step was applied. Try again, word the request differently, or use another model.`, thinking);
  }
}

/** The end of a text must be one stretch written at least this many times over, and for this many characters, to count as a loop. */
const LOOP_REPEATS = 6;
const LOOP_CHARS = 1200;
const LOOP_PROBE = 80;
const LOOP_CHECK_EVERY = 200;

/**
 * Whether `text` ends in the same stretch written over and over: a model stuck
 * in a loop, which left alone runs to the step limit (gemma4 wrote one sentence
 * for 10 minutes). Exact repeats only, and a long run of them, so a list of
 * look-alike lines or a ruled line never counts; a loop that varies as it goes
 * is still left to the step limit.
 */
export function isRepeating(text: string): boolean {
  if (text.length < LOOP_CHARS + LOOP_PROBE) return false;
  // How far back the last few words were last written is the length of what repeats.
  const end = text.length - LOOP_PROBE;
  const previous = text.lastIndexOf(text.slice(end), end - 1);
  if (previous < 0) return false;
  const period = end - previous;
  const span = Math.max(period * LOOP_REPEATS, LOOP_CHARS);
  if (span + period > text.length) return false;
  for (let i = text.length - span; i < text.length; i++) if (text[i] !== text[i - period]) return false;
  return true;
}

/**
 * POSTs JSON and resolves with the response once its head arrives. Not `fetch`:
 * that gives up after 5 minutes without a byte, and a model writing a long tool
 * call sends nothing until it's done. This waits as long as `signal` allows.
 */
function postJSON(
  url: string,
  body: unknown,
  signal: AbortSignal,
  headers: Record<string, string> = {},
  providerLabel = 'Ollama',
): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const request = url.startsWith('https:') ? httpsRequest : httpRequest;
    const req = request(
      url,
      { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, signal },
      resolve,
    );
    req.on('error', (err: NodeJS.ErrnoException) =>
      reject(signal.aborted || !err.code ? err : new Error(`Can't reach ${providerLabel} at ${new URL(url).origin} (${err.code}). Is it running?`)),
    );
    req.end(JSON.stringify(body));
  });
}

/** A response's body as lines, as they arrive (Ollama streams one JSON object per line). */
async function* responseLines(res: IncomingMessage): AsyncGenerator<string> {
  res.setEncoding('utf8');
  let buffer = '';
  for await (const chunk of res) {
    buffer += chunk as string;
    const lines = buffer.split('\n');
    buffer = lines.pop()!;
    for (const line of lines) if (line.trim()) yield line;
  }
  if (buffer.trim()) yield buffer;
}

async function responseText(res: IncomingMessage): Promise<string> {
  let text = '';
  for await (const line of responseLines(res)) text += `${line}\n`;
  return text.trim();
}

/** User turns of history sent back to the model. */
const HISTORY_TURNS = 6;
const SESSION_IDLE_MS = 30 * 60 * 1000;
/** Filled in by the assistant, so small models never have to get them right. */
const INJECTED_ARGS = ['doc', 'model'];
/** Not offered to local models: the skill and flow tests' schema would fill a small context. */
const LOCAL_EXCLUDED_TOOLS = new Set(['read_skill', 'test_flow']);

export const SESSION_ID = /^[A-Za-z0-9_-]{8,64}$/;

/** Cuts a long tool result, saying so: silently cut JSON sends small models back to re-read it, deeper each time. */
export function clipToolResult(text: string, max = MAX_TOOL_RESULT_CHARS): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}
[Cut off: ${text.length} characters, showing the first ${max}. Don't repeat this call or raise maxDepth. Pass rootId to read one part, or detail "outline" to find ids.]`;
}

/** Ollama's server address: `OLLAMA_HOST` may omit the scheme or port. */
export function ollamaUrlFrom(host: string | undefined): string {
  if (!host) return DEFAULT_OLLAMA_URL;
  const withScheme = /^https?:\/\//.test(host) ? host : `http://${host}`;
  const url = new URL(withScheme);
  if (!url.port && !/^https?:\/\/[^/]+:\d+/.test(withScheme)) url.port = '11434';
  return url.origin;
}

/** Normalizes any OpenAI-compatible base URL (Unsloth Studio, LM Studio, llama-server, vLLM) to its `/v1` root. */
export function normalizeOpenAIUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error('API URL cannot be empty');
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new Error(`Invalid API URL "${trimmed}" (e.g. http://127.0.0.1:8888)`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('API URL must start with http:// or https://');
  }
  const path = parsed.pathname
    .replace(/\/+$/, '')
    .replace(/\/chat\/completions$/i, '')
    .replace(/\/models$/i, '');
  const base = `${parsed.origin}${path}`;
  return /\/v1$/i.test(base) ? base : `${base}/v1`;
}

export function isRemoteEndpoint(v1Url: string): boolean {
  try {
    const host = new URL(v1Url).hostname.toLowerCase();
    if (host === 'localhost' || host === '::1' || host === '[::1]' || host.startsWith('127.') || host.endsWith('.local')) return false;
    if (host.startsWith('10.') || host.startsWith('192.168.')) return false;
    const m = /^172\.(\d+)\./.exec(host);
    if (m && Number(m[1]) >= 16 && Number(m[1]) <= 31) return false;
    return true;
  } catch {
    return true;
  }
}

export function defaultEndpointLabel(v1Url: string): string {
  try {
    const u = new URL(v1Url);
    const host = u.hostname.toLowerCase();
    const port = Number(u.port);
    if (host.includes('unsloth') || (!isRemoteEndpoint(v1Url) && port >= 8888 && port <= 8908)) return 'Unsloth';
    if (!isRemoteEndpoint(v1Url) && port === 1234) return 'LM Studio';
    return u.host;
  } catch {
    return 'OpenAI API';
  }
}

export type AssistProvider = 'ollama' | 'openai';

export interface OpenAIEndpointConfig {
  /** Normalized `/v1` base URL (e.g. `http://127.0.0.1:8888/v1`). */
  url: string;
  /** Optional Bearer API key (omit when Unsloth Keyless API is enabled). */
  apiKey?: string;
  /** Display label in the Assist bar (e.g. `Unsloth`). */
  label?: string;
}

/** Public view sent to the browser: never exposes the raw `apiKey`. */
export interface OpenAIEndpointInfo {
  url: string;
  label: string;
  hasKey: boolean;
  cloud: boolean;
}

const OPENAI_THINKING_NAME = /(?:qwen-?[34]|deepseek-r1|deepseek-v4|qwq|gemma-?4|gpt-oss|granite-?4|flint|inkling|kimi|glm-?[45]|muse|thinking|reason|^o[134](?:\b|-))/i;
const OPENAI_VISION_NAME = /(?:[-_]vl\b|vision|omni|qwen-?3\.[58]|qwen-?4|gemma-?4|llava|pixtral|internvl|minicpm-v)/i;
const OPENAI_EMBEDDING_NAME = /(?:^|\/)(?:bge-|nomic-embed|text-embedding|mxbai-embed|snowflake-arctic-embed|all-minilm)/i;

interface OllamaTool {
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_calls?: Array<{ id?: string; function: { name: string; arguments: unknown } }>;
  tool_name?: string;
  /** Base64 PNGs, for models that can see them. */
  images?: string[];
}

/** How much a thinking model reasons: off/on, or an effort level for models that take one. */
export const THINK_CHOICES = ['off', 'on', 'low', 'medium', 'high'] as const;
export type ThinkChoice = (typeof THINK_CHOICES)[number];
/**
 * Families whose `think` takes an effort level. Ollama reports only that a
 * model thinks; any other thinking model treats a level as plain "on".
 */
const THINK_LEVEL_MODELS = /^(gpt-oss|granite4\.2)\b/;

export interface AssistModel {
  name: string;
  /** Which backend serves this model (`ollama` by default). */
  provider?: AssistProvider;
  /** Friendly group label for OpenAI-compatible servers (e.g. `Unsloth`). */
  providerLabel?: string;
  size: number;
  thinking: boolean;
  /** `think` takes low/medium/high rather than only on/off. */
  thinkLevels: boolean;
  vision: boolean;
  /** Runs off this machine (ollama.com or a remote OpenAI URL): needs a network and sends the prompt out. */
  cloud: boolean;
}

/** Streamed to the editor as NDJSON, one event per line. */
export type AssistEvent =
  | { type: 'tool'; name: string; args: Record<string, unknown> }
  | { type: 'tool_result'; name: string; ok: boolean; text: string }
  /** A step's reasoning, when thinking is on, and how long that step took. */
  | { type: 'thinking'; text: string; ms: number }
  | { type: 'message'; text: string }
  | { type: 'error'; message: string }
  | { type: 'done'; edits: number };

interface Session {
  identity: AgentIdentity;
  mcp: McpServer;
  client: Client;
  /** Every MCP tool; each turn offers the ones its model can use (`toolsFor`). */
  tools: OllamaTool[];
  /** Per tool, the injected arguments it takes (tools refuse keys they don't know). */
  injects: Map<string, string[]>;
  history: ChatMessage[];
  /** Non-empty selection ids from the last turn, so the small profile starts fresh when the user moves to another area. */
  lastSelection: string[];
  lastSeen: number;
  busy: boolean;
  /** The agent's undo-stack depth before each turn that edited, newest last, and its trace's id when traces are on. */
  turns: Array<{ doc: string; depth: number; trace?: string }>;
}

/** A reply's reasoning, kept beside it for traces: the history sent back to the model leaves it out. */
const reasoning = new WeakMap<ChatMessage, string>();

export interface ChatRequest {
  doc: string;
  session: string;
  model: string;
  /** Which backend to route to when multiple backends are connected (`ollama` or `openai`). */
  provider?: AssistProvider;
  prompt: string;
  selection?: string[];
  /** Left out: local models don't think (slow for small edits), cloud models use Ollama's default. */
  think?: ThinkChoice;
  /** Which prompt to send (`profiles.ts`); left out, a `weft-…` model gets the small one and others the full one. */
  profile?: ProfileName;
}

/** Ollama's `think` for a request, or undefined to leave it out. */
export function thinkParam(info: Pick<AssistModel, 'thinking' | 'thinkLevels' | 'cloud'> | undefined, choice: ThinkChoice | undefined): boolean | string | undefined {
  if (!info?.thinking) return undefined;
  if (choice === undefined) return info.cloud ? undefined : false;
  if (choice === 'off' || choice === 'on') return choice === 'on';
  return info.thinkLevels ? choice : true;
}

function toOllamaTool(tool: { name: string; description?: string; inputSchema: Record<string, unknown> }): OllamaTool {
  const schema = structuredClone(tool.inputSchema) as { properties?: Record<string, unknown>; required?: string[] };
  for (const key of INJECTED_ARGS) delete schema.properties?.[key];
  if (schema.required) schema.required = schema.required.filter((k) => !INJECTED_ARGS.includes(k));
  return { type: 'function', function: { name: tool.name, description: tool.description ?? '', parameters: schema } };
}

/** The model's arguments plus the injected ones the tool takes (`doc`, `model`): tools refuse keys they don't know. */
export function injectArgs(args: Record<string, unknown>, takes: readonly string[], req: Pick<ChatRequest, 'doc' | 'model'>): Record<string, unknown> {
  const out = { ...args };
  if (takes.includes('doc')) out.doc = req.doc;
  if (takes.includes('model')) out.model = req.model;
  return out;
}

/** Cloud models get the design skill and flow tests; any model that can see images (local or cloud) gets screenshots. */
export function toolsFor(tools: OllamaTool[], model: Pick<AssistModel, 'cloud' | 'vision'> | undefined): OllamaTool[] {
  return tools.filter(({ function: { name } }) => {
    if (name === 'get_screenshot') return !!model?.vision;
    if (LOCAL_EXCLUDED_TOOLS.has(name)) return !!model?.cloud;
    return true;
  });
}

function parseArgs(raw: unknown): Record<string, unknown> {
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }
  return raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
}

/** Some models send a large array or object argument as a JSON string; parse it where the schema expects one. */
function unstringifyArgs(args: Record<string, unknown>, tool: OllamaTool | undefined): Record<string, unknown> {
  const properties = (tool?.function.parameters.properties ?? {}) as Record<string, { type?: unknown }>;
  const out = { ...args };
  for (const [key, value] of Object.entries(args)) {
    const type = properties[key]?.type;
    if (typeof value !== 'string' || (type !== 'array' && type !== 'object')) continue;
    try {
      const parsed: unknown = JSON.parse(value);
      if (type === 'array' ? Array.isArray(parsed) : parsed && typeof parsed === 'object' && !Array.isArray(parsed)) out[key] = parsed;
    } catch {
      // Not JSON: leave it for the tool's validation to report.
    }
  }
  return out;
}

/** History trimmed to the last few user turns, so a turn's tool messages stay with it. */
function recent(history: ChatMessage[]): ChatMessage[] {
  let turns = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i]!.role === 'user' && ++turns === HISTORY_TURNS) return history.slice(i);
  }
  return history;
}

/** Matches an Ollama model name with or without its implicit `:latest` tag. */
const sameModel = (a: string | undefined, b: string) => a === b || a === `${b}:latest`;
const sameSelection = (a: string[], b: string[]) => a.length === b.length && a.every((id, i) => id === b[i]);

/** Short inline cue when the user switches selection mid-conversation so "this"/"it" doesn't bind to the previous turn's layer. */
function selectionChangeNote(selected: Record<string, unknown>[], hadPrevious: boolean): string | null {
  if (selected.length > 0) {
    const names = selected
      .map((n) => `"${String(n.name ?? 'Layer')}" (<${String(n.tag ?? 'div')}>, id "${String(n.id)}")`)
      .join(', ');
    return `[Current selection changed to: ${names}. "this"/"these"/"it" refers to this selection (full tree/styles in the system prompt), not earlier layers in the conversation.]`;
  }
  return hadPrevious ? '[Selection cleared: nothing is selected now.]' : null;
}

export interface AssistModelsResult {
  models: AssistModel[];
  ollamaError?: string;
  openaiError?: string;
}

export class Assistant {
  private readonly sessions = new Map<string, Session>();
  private readonly sweep: NodeJS.Timeout;
  private openai: OpenAIEndpointConfig | null = null;
  private readonly openaiContextLengths = new Map<string, number>();

  constructor(
    private readonly rooms: RoomRegistry,
    private readonly roster: AgentRoster,
    readonly ollamaUrl: string,
    private readonly services: ToolServices,
    /** Where turns are written down as training data; undefined (the default) writes nothing. */
    private readonly traces?: TraceLog,
    /** Optional persistence directory for Assist endpoint config (`assist.json`), plus initial OpenAI endpoint. */
    private readonly configDir?: string | null,
    initialOpenAI?: OpenAIEndpointConfig | null,
  ) {
    this.openai = this.loadOpenAIEndpoint(initialOpenAI);
    this.sweep = setInterval(() => {
      for (const [id, s] of this.sessions) if (!s.busy && Date.now() - s.lastSeen > SESSION_IDLE_MS) this.end(id);
    }, 60_000).unref();
  }

  private configPath(): string | null {
    return this.configDir ? join(this.configDir, 'assist.json') : null;
  }

  private loadOpenAIEndpoint(initial?: OpenAIEndpointConfig | null): OpenAIEndpointConfig | null {
    if (initial) {
      return {
        url: normalizeOpenAIUrl(initial.url),
        ...(initial.apiKey ? { apiKey: initial.apiKey } : {}),
        ...(initial.label ? { label: initial.label } : {}),
      };
    }
    const path = this.configPath();
    if (path && existsSync(path)) {
      try {
        const saved = JSON.parse(readFileSync(path, 'utf8')) as { openai?: OpenAIEndpointConfig | null };
        if (saved.openai && typeof saved.openai.url === 'string' && saved.openai.url.trim()) {
          return {
            url: normalizeOpenAIUrl(saved.openai.url),
            ...(typeof saved.openai.apiKey === 'string' && saved.openai.apiKey ? { apiKey: saved.openai.apiKey } : {}),
            ...(typeof saved.openai.label === 'string' && saved.openai.label ? { label: saved.openai.label } : {}),
          };
        }
        if (saved.openai === null) return null;
      } catch {
        // Ignore malformed config file.
      }
    }
    const envUrl = process.env.WEFT_OPENAI_URL ?? process.env.UNSLOTH_URL ?? process.env.OPENAI_BASE_URL;
    if (envUrl?.trim()) {
      try {
        const apiKey = (process.env.WEFT_OPENAI_API_KEY ?? process.env.UNSLOTH_API_KEY ?? process.env.OPENAI_API_KEY)?.trim();
        return { url: normalizeOpenAIUrl(envUrl), ...(apiKey ? { apiKey } : {}) };
      } catch {
        return null;
      }
    }
    return null;
  }

  private saveOpenAIEndpoint(): void {
    const path = this.configPath();
    if (!path) return;
    mkdirSync(this.configDir!, { recursive: true });
    const tmp = `${path}.tmp`;
    writeFileSync(tmp, JSON.stringify({ openai: this.openai }, null, 2), { mode: 0o600 });
    renameSync(tmp, path);
  }

  openaiInfo(): OpenAIEndpointInfo | null {
    if (!this.openai) return null;
    return {
      url: this.openai.url,
      label: this.openai.label || defaultEndpointLabel(this.openai.url),
      hasKey: Boolean(this.openai.apiKey),
      cloud: isRemoteEndpoint(this.openai.url),
    };
  }

  /** Connects or disconnects an OpenAI-compatible endpoint (Unsloth Studio, LM Studio, llama-server, vLLM). */
  setOpenAIEndpoint(input: { url: string | null; apiKey?: string | null; label?: string }): OpenAIEndpointInfo | null {
    if (!input.url || !input.url.trim()) {
      this.openai = null;
      this.openaiContextLengths.clear();
      this.saveOpenAIEndpoint();
      return null;
    }
    const url = normalizeOpenAIUrl(input.url);
    // Keep existing key when updating only URL/label with apiKey omitted; clear when empty string or null.
    const apiKey =
      input.apiKey === undefined
        ? this.openai?.url === url
          ? this.openai.apiKey
          : undefined
        : input.apiKey?.trim() || undefined;
    const label = input.label?.trim() || undefined;
    this.openai = { url, ...(apiKey ? { apiKey } : {}), ...(label ? { label } : {}) };
    this.openaiContextLengths.clear();
    this.saveOpenAIEndpoint();
    return this.openaiInfo();
  }

  private openaiHeaders(ep: OpenAIEndpointConfig): Record<string, string> {
    return ep.apiKey ? { authorization: `Bearer ${ep.apiKey}` } : {};
  }

  /**
   * The context, in tokens, the backend has this model loaded with.
   * Undefined when not loaded or the backend doesn't report it.
   */
  private async loadedContext(model: string, provider: AssistProvider, signal: AbortSignal): Promise<number | undefined> {
    if (provider === 'openai') return this.openaiContextLengths.get(model);
    try {
      const res = await fetch(`${this.ollamaUrl}/api/ps`, { signal });
      if (!res.ok) return undefined;
      const { models } = (await res.json()) as { models?: Array<{ name?: string; model?: string; context_length?: number }> };
      return models?.find((m) => sameModel(m.name, model) || sameModel(m.model, model))?.context_length;
    } catch {
      return undefined;
    }
  }

  private async ollamaModels(signal?: AbortSignal): Promise<AssistModel[]> {
    const res = await fetch(`${this.ollamaUrl}/api/tags`, { signal });
    if (!res.ok) throw new Error(`Ollama responded ${res.status}`);
    const { models } = (await res.json()) as {
      models: Array<{ name: string; size?: number; remote_host?: string; capabilities?: string[] }>;
    };
    return models
      .filter((m) => !m.capabilities || m.capabilities.includes('tools'))
      .map((m) => ({
        name: m.name,
        provider: 'ollama' as const,
        size: m.size ?? 0,
        thinking: !!m.capabilities?.includes('thinking'),
        thinkLevels: !!m.capabilities?.includes('thinking') && THINK_LEVEL_MODELS.test(m.name),
        vision: !!m.capabilities?.includes('vision'),
        cloud: !!m.remote_host || /[:-]cloud$/.test(m.name),
      }))
      .sort((a, b) => Number(a.cloud) - Number(b.cloud) || (a.cloud ? a.name.localeCompare(b.name) : b.size - a.size));
  }

  private async openaiModels(signal?: AbortSignal): Promise<AssistModel[]> {
    const ep = this.openai;
    if (!ep) return [];
    const res = await fetch(`${ep.url}/models`, { headers: this.openaiHeaders(ep), signal });
    const label = ep.label || defaultEndpointLabel(ep.url);
    if (res.status === 401 || res.status === 403) {
      throw new Error(`Unauthorized at ${label} (${ep.url}) — add an API key, or turn on Keyless API → Chat and inference in Unsloth.`);
    }
    if (!res.ok) throw new Error(`${label} responded ${res.status}`);
    const payload = (await res.json()) as {
      data?: Array<{
        id?: string;
        name?: string;
        capabilities?: string[];
        modalities?: string[];
        context_length?: number;
        max_model_len?: number;
        loaded?: boolean;
        status?: { value?: string };
      }>;
      models?: Array<{ id?: string; name?: string; capabilities?: string[]; context_length?: number; loaded?: boolean }>;
    };
    const raw = payload.data ?? payload.models ?? [];
    const cloud = isRemoteEndpoint(ep.url);
    const out: Array<AssistModel & { _loaded: boolean }> = [];
    for (const item of raw) {
      const id = item.id ?? item.name;
      if (!id) continue;
      if (Array.isArray(item.capabilities) && item.capabilities.length > 0 && !item.capabilities.includes('tools') && item.capabilities.includes('embedding')) {
        continue;
      }
      if (!Array.isArray(item.capabilities) && OPENAI_EMBEDDING_NAME.test(id)) continue;
      const ctx = item.context_length ?? (item as { max_model_len?: number }).max_model_len;
      if (typeof ctx === 'number' && Number.isFinite(ctx) && ctx > 0) this.openaiContextLengths.set(id, ctx);
      const thinking = Array.isArray(item.capabilities)
        ? item.capabilities.includes('thinking') || item.capabilities.includes('reasoning')
        : OPENAI_THINKING_NAME.test(id);
      const vision = Array.isArray(item.capabilities)
        ? item.capabilities.includes('vision')
        : Array.isArray((item as { modalities?: string[] }).modalities)
          ? (item as { modalities: string[] }).modalities.includes('image')
          : OPENAI_VISION_NAME.test(id);
      const isLoaded = item.loaded === true || (item as { status?: { value?: string } }).status?.value === 'loaded';
      out.push({
        name: id,
        provider: 'openai',
        providerLabel: label,
        size: 0,
        thinking,
        thinkLevels: thinking && THINK_LEVEL_MODELS.test(id),
        vision,
        cloud,
        _loaded: isLoaded,
      });
    }
    return out
      .sort(
        (a, b) =>
          Number(b._loaded) - Number(a._loaded) ||
          Number(a.name.startsWith('ollama/')) - Number(b.name.startsWith('ollama/')) ||
          a.name.localeCompare(b.name),
      )
      .map(({ _loaded: _, ...m }) => m);
  }

  /** Queries Ollama and (when configured) the OpenAI-compatible server in parallel so either works on its own. */
  async listModels(signal?: AbortSignal): Promise<AssistModelsResult> {
    const [ollamaRes, openaiRes] = await Promise.allSettled([
      this.ollamaModels(signal),
      this.openai ? this.openaiModels(signal) : Promise.resolve<AssistModel[]>([]),
    ]);
    const ollamaModels = ollamaRes.status === 'fulfilled' ? ollamaRes.value : [];
    const openaiModels = openaiRes.status === 'fulfilled' ? openaiRes.value : [];
    const ollamaError = ollamaRes.status === 'rejected' ? `Ollama isn't reachable at ${this.ollamaUrl}` : undefined;
    const openaiError =
      openaiRes.status === 'rejected'
        ? (openaiRes.reason as Error)?.message || `Couldn't reach ${this.openai?.url}`
        : undefined;
    return {
      models: [...ollamaModels, ...openaiModels],
      ...(ollamaError ? { ollamaError } : {}),
      ...(openaiError ? { openaiError } : {}),
    };
  }

  /** Models that can call tools across connected backends. */
  async models(signal?: AbortSignal): Promise<AssistModel[]> {
    const { models, ollamaError, openaiError } = await this.listModels(signal);
    if (models.length === 0 && ollamaError && (!this.openai || openaiError)) {
      throw new Error(openaiError ?? ollamaError);
    }
    return models;
  }

  private async open(id: string): Promise<Session> {
    const existing = this.sessions.get(id);
    if (existing) return existing;
    const identity = this.roster.next();
    const mcp = createMcpServer(this.rooms, identity, this.services, { remindSkill: false });
    const client = new Client({ name: 'Weft Assist', version: '0.1.0' });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await mcp.connect(serverSide);
    await client.connect(clientSide);
    const { tools } = await client.listTools();
    const session: Session = {
      identity,
      mcp,
      client,
      tools: tools.map((t) => toOllamaTool(t as Parameters<typeof toOllamaTool>[0])),
      injects: new Map(tools.map((t) => [t.name, INJECTED_ARGS.filter((k) => k in (t.inputSchema.properties ?? {}))])),
      history: [],
      lastSelection: [],
      lastSeen: Date.now(),
      busy: false,
      turns: [],
    };
    this.sessions.set(id, session);
    return session;
  }

  /** The selected layers as the model is shown them (every style; the small profile trims them). */
  private selected(req: ChatRequest): Record<string, unknown>[] {
    const room = this.rooms.get(req.doc);
    return (req.selection ?? [])
      .filter((id) => room.doc.has(id))
      .slice(0, 20)
      .map((id) => {
        const layer = compact(room.doc.getTree(id)[0]!, 4, room.doc);
        const parentId = room.doc.getNode(id)!.parentId;
        // The parent as a summary (its own styles, a child count): what a fix to how the selection sits together edits.
        return parentId ? { ...layer, parent: compact(room.doc.getTree(parentId)[0]!, 0, room.doc) } : layer;
      });
  }

  private systemPrompt(selected: Record<string, unknown>[], info: AssistModel | undefined, profile: ProfileName): string {
    if (profile === 'small') return smallSystemPrompt(selected.map(smallSelection));
    const { layers, parents } = selectionParts(selected);
    const selection = selected.length
      ? `When the user sent this request they had selected these nodes ("this", "these", "it" refer to them), with their styles: read them here instead of calling get_canvas. Your edits since are not reflected here:\n${JSON.stringify(layers)}${parentsText(parents)}`
      : 'Nothing is selected. Call get_canvas to see the document.';
    return `${SERVER_INSTRUCTIONS}

You are the assistant built into the Weft editor, running on ${info?.cloud ? 'a cloud' : 'a local'} model. The "doc" and "model" arguments are filled in for you: never pass them. ${
      info?.cloud
        ? info.vision
          ? 'Before designing something new, read the skill; check visual changes with get_screenshot (pass grid: true when placing overlays on an image).'
          : "Before designing something new, read the skill. get_screenshot isn't available here: check your work with get_layout."
        : info?.vision
          ? "read_skill isn't available here: skip that step. You can inspect the canvas with get_screenshot (pass grid: true when placing overlays on an image)."
          : "read_skill and get_screenshot aren't available here: skip those steps."
    }
Make the change the user asks for with as few tool calls as possible, batching nodes into one create_nodes or update_nodes call. Use node ids exactly as given. When done, reply in one or two short sentences saying what you changed. Do not paste JSON back to the user.

${selection}`;
  }

  /** Runs one user turn: model ↔ tools until the model answers, emitting progress as it goes. */
  async chat(req: ChatRequest, send: (e: AssistEvent) => void, signal: AbortSignal): Promise<void> {
    if (!ROOM_NAME.test(req.doc)) throw new Error('Invalid document name');
    const session = await this.open(req.session);
    if (session.busy) throw new Error('Assist is already working on a request in this tab');
    session.busy = true;
    session.lastSeen = Date.now();
    const presence = this.rooms.get(req.doc).agent(session.identity);
    const depth = presence.undo.undoStack.length;
    /** What a trace needs from the turn, gathered from what the editor is told. */
    const profile = profileFor(req.model, req.profile);
    const selection = req.selection ?? [];
    const hadHistory = session.history.length > 0;
    const prevSelection = session.lastSelection;
    // Snapshot the selection once: re-reading it after edits makes models think their change was already there.
    const selectedSnapshot = this.selected(req);
    // Small models see the selection only in the system prompt, so stale history on another
    // layer pulls them back to the old node id. Moving to a different selection starts a fresh
    // history while keeping session.turns/undo intact; staying on it (or deselecting for "undo") keeps history.
    if (
      profile === 'small' &&
      selection.length > 0 &&
      prevSelection.length > 0 &&
      !selection.some((id) => prevSelection.includes(id))
    ) {
      session.history = [];
    }
    const selectionNote =
      profile === 'full' && hadHistory && !sameSelection(selection, prevSelection)
        ? selectionChangeNote(selectedSnapshot, prevSelection.length > 0)
        : null;
    if (profile === 'full') session.lastSelection = [...selection];
    else if (selection.length > 0) session.lastSelection = [...selection];
    const userTurnIndex = session.history.length;
    session.history.push({ role: 'user', content: selectionNote ? `${selectionNote}\n${req.prompt}` : req.prompt });
    const outcome = { started: Date.now(), answered: false, errors: [] as string[], refused: 0, refusedEdits: 0, system: '', tools: [] as OllamaTool[], cloud: false, profile, selected: selectedSnapshot, lost: [] as TraceLost[] };
    const emit = (e: AssistEvent) => {
      if (e.type === 'message') outcome.answered = true;
      if (e.type === 'error') outcome.errors.push(e.message);
      if (e.type === 'tool_result' && !e.ok) outcome.refused++;
      if (e.type === 'tool_result' && !e.ok && !READ_TOOL.test(e.name)) outcome.refusedEdits++;
      send(e);
    };
    try {
      const available = await this.models(signal).catch(() => []);
      const info =
        available.find((m) => sameModel(m.name, req.model) && (!req.provider || (m.provider ?? 'ollama') === req.provider)) ??
        available.find((m) => sameModel(m.name, req.model));
      const provider: AssistProvider = req.provider ?? info?.provider ?? 'ollama';
      const tools = profile === 'small' ? smallTools(session.tools, { canUndo: depth > 0 && session.history.length > 1 }) : toolsFor(session.tools, info);
      outcome.tools = tools;
      outcome.cloud = !!info?.cloud;
      const system = this.systemPrompt(outcome.selected, info, profile);
      /** One model call. Its reasoning is shown, not kept in the history sent back. */
      const ask = async (prompt: string, offered?: OllamaTool[], extra?: ChatMessage[]) => {
        outcome.system = prompt;
        const started = Date.now();
        const showThinking = (text: string) => void (text && emit({ type: 'thinking', text, ms: Date.now() - started }));
        try {
          const result =
            provider === 'openai'
              ? await this.completeOpenAI(session, req.model, info, prompt, signal, offered, req.think, extra)
              : await this.complete(session, req.model, info, prompt, signal, offered, req.think, extra);
          return { ...result, empty: !result.reply.content.trim() && !result.reply.tool_calls, showThinking, ms: Date.now() - started };
        } catch (err) {
          // Cut off mid-thought: what it had reasoned is the only clue to why.
          if (err instanceof StepStopped) showThinking(err.thinking);
          throw err;
        }
      };
      /** Keeps a reply. Some models (Qwen 3.5) put a final answer only in their reasoning: that is the reply then. */
      const keep = ({ reply, thinking, empty, showThinking }: Awaited<ReturnType<typeof ask>>): ChatMessage => {
        if (empty) reply.content = thinking;
        else {
          showThinking(thinking);
          if (thinking) reasoning.set(reply, thinking);
        }
        session.history.push(reply);
        return reply;
      };
      const seen = new Set<string>();
      let repeats = 0;
      let unreadable = 0;
      let sbBrowseCalls = 0;
      /** What the model had reasoned before a call that was lost: sent back with the nudge so it doesn't start over. */
      let lostReasoning = '';
      /** How long a tool result may be. Asked for at the first result: by then the model has answered once, so it is loaded. */
      let resultLimit: number | undefined;
      for (let step = 0; step < MAX_STEPS; step++) {
        if (repeats >= MAX_REPEATS) {
          // A looping model ignores "you already made this call"; without tools it has to answer.
          const reply = keep(await ask(`${system}\n\n${ANSWER_NOW}`));
          emit({ type: 'message', text: reply.content.trim() || 'Done.' });
          return;
        }
        const turn = await ask(system, tools, unreadable > 0 ? [{ role: 'user', content: unreadableCall(lostReasoning) }] : undefined);
        // Nothing came back, or the model wrote on after its reasoning and none of it arrived: a tool call Ollama
        // couldn't parse and dropped. Showing the reasoning as the answer (or "Done.") would hide that nothing happened.
        if (turn.refused || (turn.empty && (!turn.thinking || turn.silentMs >= assistLimits.swallowedMs))) {
          turn.showThinking(turn.thinking);
          lostReasoning = turn.thinking;
          const after = session.history.findLast((m) => m.role === 'tool')?.tool_name;
          outcome.lost.push({
            step,
            ...(after && { after }),
            how: turn.refused ? 'refused' : 'dropped',
            ...(turn.refused && { error: turn.refused }),
            ms: turn.ms,
            ...(turn.tokens !== undefined && { tokens: turn.tokens }),
            ...(turn.thinking && { thinking: turn.thinking }),
          });
          if (++unreadable >= MAX_UNREADABLE) {
            emit({ type: 'error', message: UNREADABLE_STOP });
            return;
          }
          emit({ type: 'error', message: UNREADABLE_NOTICE });
          continue;
        }
        unreadable = 0;
        const reply = keep(turn);
        const calls = reply.tool_calls ?? [];
        if (calls.length === 0) {
          emit({ type: 'message', text: reply.content.trim() || 'Done.' });
          return;
        }
        for (const call of calls) {
          if (signal.aborted) return;
          const name = call.function.name;
          const args = unstringifyArgs(parseArgs(call.function.arguments), tools.find((t) => t.function.name === name));
          emit({ type: 'tool', name, args });
          // Small models loop on the same call; its result is already in the history.
          // A successful edit changes the document, so reads after it aren't repeats.
          const key = `${name} ${JSON.stringify(args)}`;
          const repeated = seen.has(key);
          if (repeated) repeats++;
          const text = repeated
            ? { text: 'You already made this exact call in this turn; its result is above. Use it, try something different, or answer the user.', isError: true, images: [] }
            : await this.callTool(session, tools, name, injectArgs(args, session.injects.get(name) ?? [], req));
          if (!repeated && !text.isError) {
            repeats = 0;
            if (!READ_TOOL.test(name)) {
              seen.clear();
              sbBrowseCalls = 0;
            }
          }
          if (name === 'storybook_components') sbBrowseCalls++;
          seen.add(key);
          emit({ type: 'tool_result', name, ok: !text.isError, text: text.text.slice(0, 400) });
          resultLimit ??= info?.cloud ? MAX_CLOUD_TOOL_RESULT_CHARS : toolResultLimit(await this.loadedContext(req.model, provider, signal));
          let toolContent = clipToolResult(text.text, resultLimit);
          if (name === 'storybook_components' && sbBrowseCalls >= STORYBOOK_BROWSE_NUDGE_AT) {
            toolContent += `\n\n[Note from Weft: You have called storybook_components ${sbBrowseCalls} times this turn without editing the canvas. Stop browsing Storybook and build now with create_nodes or update_nodes using the components you already found.]`;
          }
          session.history.push({
            role: 'tool',
            tool_name: name,
            content: toolContent,
            ...(text.images.length > 0 && { images: text.images }),
          });
        }
      }
      emit({ type: 'error', message: `Stopped after ${MAX_STEPS} steps without a final answer. What it did so far is in place: say "continue" to carry on, or Undo to revert the turn.` });
    } catch (err) {
      if (!signal.aborted) emit({ type: 'error', message: (err as Error).message });
    } finally {
      // Screenshots are for the turn that took them; later turns would resend megabytes.
      for (const m of session.history) delete m.images;
      session.busy = false;
      session.lastSeen = Date.now();
      const edits = presence.undo.undoStack.length - depth;
      // Small models answer "I changed…" after every edit was refused: say what happened, before the trace keeps it.
      if (!signal.aborted && outcome.answered && edits <= 0 && outcome.refusedEdits > 0) emit({ type: 'error', message: NOTHING_CHANGED });
      const trace = this.trace(req, session, outcome, signal.aborted, Math.max(edits, 0));
      // If the turn aborted or errored before the model replied at all, drop the orphaned user turn so retries don't send back-to-back user messages.
      if (session.history.length === userTurnIndex + 1) session.history.pop();
      if (edits > 0) session.turns.push({ doc: req.doc, depth, trace });
      emit({ type: 'done', edits: Math.max(edits, 0) });
    }
  }

  /**
   * Writes the turn down when traces are on, returning its id. The messages are
   * the ones the model saw at its last step: the history it was sent (trimmed
   * like every request) and the reply and results after it.
   */
  private trace(
    req: ChatRequest,
    session: Session,
    outcome: {
      started: number;
      answered: boolean;
      errors: string[];
      refused: number;
      system: string;
      tools: OllamaTool[];
      cloud: boolean;
      profile: ProfileName;
      selected: Record<string, unknown>[];
      lost: TraceLost[];
    },
    aborted: boolean,
    edits: number,
  ): string | undefined {
    // No model call was made (Ollama unreachable before the first step): nothing to learn from.
    if (!this.traces || !outcome.system) return undefined;
    const messages: TraceMessage[] = [
      { role: 'system', content: outcome.system },
      // Screenshots are left out: they're megabytes, and already gone from the history by now.
      ...recent(session.history).map((m): TraceMessage => {
        const { images: _images, ...kept } = m;
        const thought = reasoning.get(m);
        return { ...kept, ...(thought && { thinking: thought }) };
      }),
    ];
    const record: TraceTurn = {
      type: 'turn',
      id: randomUUID(),
      at: new Date(outcome.started).toISOString(),
      ms: Date.now() - outcome.started,
      doc: req.doc,
      model: req.model,
      cloud: outcome.cloud,
      ...(req.think && { think: req.think }),
      profile: outcome.profile,
      selection: req.selection ?? [],
      selected: outcome.selected,
      outcome: aborted ? 'stopped' : outcome.answered ? 'answered' : 'error',
      ...(!outcome.answered && outcome.errors.length > 0 && { error: outcome.errors.at(-1) }),
      notices: outcome.answered ? outcome.errors : outcome.errors.slice(0, -1),
      ...(outcome.lost.length > 0 && { lost: outcome.lost }),
      edits,
      refused: outcome.refused,
      tools: outcome.tools,
      messages,
    };
    void this.traces.write(record);
    return record.id;
  }

  /**
   * One model call, streamed; without `tools` the model has to answer in text.
   * `extra` messages go after the history for this call only. `silentMs` is how
   * long the model went without sending anything before it finished.
   */
  private async complete(
    session: Session,
    model: string,
    info: AssistModel | undefined,
    system: string,
    signal: AbortSignal,
    tools?: OllamaTool[],
    choice?: ThinkChoice,
    extra: ChatMessage[] = [],
  ): Promise<{ reply: ChatMessage; thinking: string; silentMs: number; refused?: string; tokens?: number }> {
    const limit = new AbortController();
    const timer = setTimeout(() => limit.abort(), assistLimits.stepMs);
    const either = AbortSignal.any([signal, limit.signal]);
    const send = (think: boolean | string | undefined) =>
      postJSON(
        `${this.ollamaUrl}/api/chat`,
        {
          model,
          messages: [{ role: 'system', content: system }, ...recent(session.history), ...extra],
          ...(tools && { tools }),
          // Streamed so the connection is never idle for a whole reply, and so what a model had reasoned survives a stop.
          stream: true,
          ...(think !== undefined && { think }),
          options: { temperature: 0.2 },
        },
        either,
      );
    const ok = (res: IncomingMessage) => res.statusCode !== undefined && res.statusCode >= 200 && res.statusCode < 300;
    let thinking = '';
    try {
      const think = thinkParam(info, choice);
      let res = await send(think);
      // A model that turns out not to take a level still thinks with plain "on".
      if (!ok(res) && typeof think === 'string') {
        res.resume();
        res = await send(true);
      }
      /** Ollama couldn't parse the call the model wrote: nothing of the step is kept but what it had reasoned. */
      const refusedCall = (error: string) => ({ reply: { role: 'assistant' as const, content: '' }, thinking: thinking.trim(), silentMs: 0, refused: error.slice(0, 300) });
      if (!ok(res)) {
        const text = await responseText(res);
        if (REFUSED_CALL.test(text)) return refusedCall(text);
        throw new Error(`Ollama: ${text.slice(0, 300) || res.statusCode}`);
      }
      let content = '';
      const calls: NonNullable<ChatMessage['tool_calls']> = [];
      let lastOutput = Date.now();
      let silentMs = 0;
      let tokens: number | undefined;
      let checked = 0;
      for await (const line of responseLines(res)) {
        let chunk: { message?: Partial<ChatMessage> & { thinking?: string }; done?: boolean; error?: string; eval_count?: number };
        try {
          chunk = JSON.parse(line);
        } catch {
          throw new Error(`Ollama sent a reply that isn't JSON: ${line.slice(0, 120)}`);
        }
        // Ollama reports a failure partway through a stream as a line of its own.
        if (chunk.error && REFUSED_CALL.test(chunk.error)) {
          res.destroy();
          return refusedCall(chunk.error);
        }
        if (chunk.error) throw new Error(`Ollama: ${chunk.error.slice(0, 300)}`);
        const part = chunk.message;
        if (part?.thinking || part?.content || part?.tool_calls?.length) {
          thinking += part.thinking ?? '';
          content += part.content ?? '';
          calls.push(...(part.tool_calls ?? []));
          lastOutput = Date.now();
          // Looked at every couple of hundred characters, not every token.
          if (thinking.length + content.length - checked >= LOOP_CHECK_EVERY) {
            checked = thinking.length + content.length;
            const where = isRepeating(thinking) ? 'reasoning' : isRepeating(content) ? 'reply' : undefined;
            if (where) {
              // Closing the response is what stops Ollama generating.
              res.destroy();
              throw new StepLoopError(model, thinking.trim(), where);
            }
          }
        }
        if (chunk.done) {
          silentMs = Date.now() - lastOutput;
          tokens = chunk.eval_count;
        }
      }
      return {
        reply: { role: 'assistant', content, ...(calls.length > 0 && { tool_calls: calls }) },
        thinking: thinking.trim(),
        silentMs,
        ...(tokens !== undefined && { tokens }),
      };
    } catch (err) {
      if (limit.signal.aborted && !signal.aborted) throw new StepLimitError(model, thinking.trim());
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Converts internal chat history into OpenAI `/v1/chat/completions` messages with matched `tool_call_id`s and vision `image_url` parts. */
  private toOpenAIMessages(system: string, history: ChatMessage[], extra: ChatMessage[]): Array<Record<string, unknown>> {
    const out: Array<Record<string, unknown>> = [{ role: 'system', content: system }];
    let seq = 0;
    const pendingCallIds: string[] = [];
    for (const m of [...history, ...extra]) {
      if (m.role === 'assistant' && m.tool_calls?.length) {
        const mappedCalls = m.tool_calls.map((c) => {
          const id = c.id || `call_${++seq}`;
          pendingCallIds.push(id);
          const args = typeof c.function.arguments === 'string' ? c.function.arguments : JSON.stringify(c.function.arguments ?? {});
          return { id, type: 'function', function: { name: c.function.name, arguments: args } };
        });
        out.push({ role: 'assistant', content: m.content || null, tool_calls: mappedCalls });
      } else if (m.role === 'tool') {
        const callId = pendingCallIds.shift() ?? `call_${++seq}`;
        out.push({ role: 'tool', tool_call_id: callId, content: m.content });
        if (m.images?.length) {
          out.push({
            role: 'user',
            content: [
              { type: 'text', text: 'Screenshot from tool result:' },
              ...m.images.map((b64) => ({ type: 'image_url', image_url: { url: `data:image/png;base64,${b64}` } })),
            ],
          });
        }
      } else if (m.role === 'user' && m.images?.length) {
        out.push({
          role: 'user',
          content: [
            { type: 'text', text: m.content },
            ...m.images.map((b64) => ({ type: 'image_url', image_url: { url: `data:image/png;base64,${b64}` } })),
          ],
        });
      } else {
        out.push({ role: m.role, content: m.content });
      }
    }
    return out;
  }

  /** One model call against an OpenAI-compatible `/v1/chat/completions` endpoint (Unsloth Studio, LM Studio, llama-server, vLLM). */
  private async completeOpenAI(
    session: Session,
    model: string,
    info: AssistModel | undefined,
    system: string,
    signal: AbortSignal,
    tools?: OllamaTool[],
    choice?: ThinkChoice,
    extra: ChatMessage[] = [],
  ): Promise<{ reply: ChatMessage; thinking: string; silentMs: number; refused?: string; tokens?: number }> {
    const ep = this.openai;
    if (!ep) throw new Error('No OpenAI-compatible API endpoint is configured.');
    const label = ep.label || defaultEndpointLabel(ep.url);
    const limit = new AbortController();
    const timer = setTimeout(() => limit.abort(), assistLimits.stepMs);
    const either = AbortSignal.any([signal, limit.signal]);
    const messages = this.toOpenAIMessages(system, recent(session.history), extra);

    const send = (thinkExtra: Record<string, unknown>) =>
      postJSON(
        `${ep.url}/chat/completions`,
        {
          model,
          messages,
          ...(tools && { tools }),
          stream: true,
          temperature: 0.2,
          ...thinkExtra,
        },
        either,
        this.openaiHeaders(ep),
        label,
      );

    const ok = (res: IncomingMessage) => res.statusCode !== undefined && res.statusCode >= 200 && res.statusCode < 300;
    let thinking = '';
    try {
      const think = thinkParam(info, choice);
      const thinkExtra: Record<string, unknown> =
        think === false
          ? { chat_template_kwargs: { enable_thinking: false } }
          : typeof think === 'string'
            ? { reasoning_effort: think }
            : {};
      let res = await send(thinkExtra);
      // Servers that don't accept `chat_template_kwargs` or `reasoning_effort` return 400/422: retry cleanly without it.
      if (!ok(res) && (res.statusCode === 400 || res.statusCode === 422) && Object.keys(thinkExtra).length > 0) {
        res.resume();
        res = await send({});
      }
      const refusedCall = (error: string) => ({
        reply: { role: 'assistant' as const, content: '' },
        thinking: thinking.trim(),
        silentMs: 0,
        refused: error.slice(0, 300),
      });
      if (!ok(res)) {
        const text = await responseText(res);
        if (res.statusCode === 401 || res.statusCode === 403) {
          throw new Error(`Unauthorized at ${label} (${ep.url}) — add an API key, or turn on Keyless API → Chat and inference in Unsloth.`);
        }
        if (REFUSED_CALL.test(text)) return refusedCall(text);
        throw new Error(`${label}: ${text.slice(0, 300) || res.statusCode}`);
      }

      let content = '';
      const rawCalls: Array<{ id?: string; name: string; arguments: string }> = [];
      let lastOutput = Date.now();
      let tokens: number | undefined;
      let checked = 0;

      const contentType = String(res.headers['content-type'] ?? '');
      if (contentType.includes('application/json')) {
        // Non-streaming JSON fallback if a server ignores `stream: true`.
        const raw = await responseText(res);
        const data = JSON.parse(raw) as {
          error?: { message?: string } | string;
          usage?: { completion_tokens?: number };
          choices?: Array<{
            message?: {
              content?: string | null;
              reasoning_content?: string | null;
              reasoning?: string | null;
              tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }>;
            };
          }>;
        };
        if (data.error) {
          const msg = typeof data.error === 'string' ? data.error : (data.error.message ?? JSON.stringify(data.error));
          if (REFUSED_CALL.test(msg)) return refusedCall(msg);
          throw new Error(`${label}: ${msg.slice(0, 300)}`);
        }
        const msg = data.choices?.[0]?.message;
        thinking = msg?.reasoning_content ?? msg?.reasoning ?? '';
        content = msg?.content ?? '';
        for (const c of msg?.tool_calls ?? []) {
          rawCalls.push({ ...(c.id ? { id: c.id } : {}), name: c.function?.name ?? '', arguments: c.function?.arguments ?? '{}' });
        }
        tokens = data.usage?.completion_tokens;
      } else {
        for await (const line of responseLines(res)) {
          if (line.startsWith(':')) continue;
          const trimmed = line.startsWith('data:') ? line.slice(5).trim() : line.trim();
          if (!trimmed || trimmed === '[DONE]') continue;
          let chunk: {
            error?: { message?: string } | string;
            usage?: { completion_tokens?: number };
            choices?: Array<{
              delta?: {
                content?: string | null;
                reasoning_content?: string | null;
                reasoning?: string | null;
                tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }>;
              };
            }>;
          };
          try {
            chunk = JSON.parse(trimmed);
          } catch {
            throw new Error(`${label} sent a stream line that isn't JSON: ${trimmed.slice(0, 120)}`);
          }
          if (chunk.error) {
            const msg = typeof chunk.error === 'string' ? chunk.error : (chunk.error.message ?? JSON.stringify(chunk.error));
            res.destroy();
            if (REFUSED_CALL.test(msg)) return refusedCall(msg);
            throw new Error(`${label}: ${msg.slice(0, 300)}`);
          }
          if (chunk.usage?.completion_tokens !== undefined) tokens = chunk.usage.completion_tokens;
          const delta = chunk.choices?.[0]?.delta;
          const thought = delta?.reasoning_content ?? delta?.reasoning ?? '';
          const text = delta?.content ?? '';
          const tcs = delta?.tool_calls ?? [];
          if (thought || text || tcs.length > 0) {
            thinking += thought;
            content += text;
            for (const tc of tcs) {
              const idx = tc.index ?? Math.max(0, rawCalls.length - 1);
              rawCalls[idx] ??= { name: '', arguments: '' };
              if (tc.id) rawCalls[idx]!.id = tc.id;
              rawCalls[idx]!.name += tc.function?.name ?? '';
              rawCalls[idx]!.arguments += tc.function?.arguments ?? '';
            }
            lastOutput = Date.now();
            if (thinking.length + content.length - checked >= LOOP_CHECK_EVERY) {
              checked = thinking.length + content.length;
              const where = isRepeating(thinking) ? 'reasoning' : isRepeating(content) ? 'reply' : undefined;
              if (where) {
                res.destroy();
                throw new StepLoopError(model, thinking.trim(), where);
              }
            }
          }
        }
      }

      const silentMs = Date.now() - lastOutput;
      const calls: NonNullable<ChatMessage['tool_calls']> = [];
      for (const rc of rawCalls) {
        if (!rc || !rc.name) continue;
        const argStr = rc.arguments.trim() || '{}';
        let parsed: unknown;
        try {
          parsed = JSON.parse(argStr);
        } catch (parseErr) {
          return refusedCall(`invalid tool call arguments for ${rc.name}: ${(parseErr as Error).message}`);
        }
        calls.push({ ...(rc.id ? { id: rc.id } : {}), function: { name: rc.name, arguments: parsed } });
      }
      return {
        reply: { role: 'assistant', content, ...(calls.length > 0 && { tool_calls: calls }) },
        thinking: thinking.trim(),
        silentMs,
        ...(tokens !== undefined && { tokens }),
      };
    } catch (err) {
      if (limit.signal.aborted && !signal.aborted) throw new StepLimitError(model, thinking.trim());
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  private async callTool(
    session: Session,
    tools: OllamaTool[],
    name: string,
    args: Record<string, unknown>,
  ): Promise<{ text: string; isError: boolean; images: string[] }> {
    if (!tools.some((t) => t.function.name === name)) return { text: `Unknown tool "${name}"`, isError: true, images: [] };
    try {
      const res = (await session.client.callTool({ name, arguments: args })) as {
        content?: Array<{ type: string; text?: string; data?: string }>;
        isError?: boolean;
      };
      const content = res.content ?? [];
      const text = content.map((c) => c.text ?? '').filter(Boolean).join('\n');
      const images = content.flatMap((c) => (c.type === 'image' && c.data ? [c.data] : []));
      return { text, isError: !!res.isError, images };
    } catch (err) {
      return { text: (err as Error).message, isError: true, images: [] };
    }
  }

  /** Reverts every edit of this tab's most recent turn that changed something. */
  undoTurn(id: string): number {
    const session = this.sessions.get(id);
    const turn = session?.turns.pop();
    if (!session || !turn) return 0;
    const { undo } = this.rooms.get(turn.doc).agent(session.identity);
    let undone = 0;
    while (undo.undoStack.length > turn.depth && undo.canUndo()) {
      undo.undo();
      undone++;
    }
    // The user didn't keep it: that's the most useful thing a trace can say.
    if (turn.trace && this.traces) void this.traces.write({ type: 'undo', turn: turn.trace, at: new Date().toISOString(), undone });
    return undone;
  }

  /** Forgets the conversation; the agent (cursor, undo) stays. */
  reset(id: string): void {
    const session = this.sessions.get(id);
    if (session) {
      session.history = [];
      session.lastSelection = [];
    }
  }

  private end(id: string): void {
    const session = this.sessions.get(id);
    if (!session) return;
    this.sessions.delete(id);
    this.rooms.removeAgent(session.identity.key);
    void session.client.close();
    void session.mcp.close();
  }

  close(): void {
    clearInterval(this.sweep);
    for (const id of [...this.sessions.keys()]) this.end(id);
  }
}
