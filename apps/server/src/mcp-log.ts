import { appendFile, mkdir } from 'node:fs/promises';
import type { ServerResponse } from 'node:http';
import { join } from 'node:path';

/**
 * Opt-in JSONL + console log of external `/mcp` calls (`WEFT_MCP_LOG=1` or `WEFT_TRACES=1`).
 * Written to `<dataDir>/mcp-logs/<date>.jsonl` (separate from `traces/` so Assist training
 * exports never mix in raw MCP RPCs). Strips binary/image payloads before logging.
 */

const PREVIEW_CHARS = 400;
const MAX_CAPTURE_BYTES = 4 * 1024 * 1024;

export interface McpLogEntry {
  /** ISO timestamp when the request started. */
  at: string;
  /** Wall time in ms until the HTTP response finished. */
  ms: number;
  /** HTTP status code. */
  status: number;
  session?: string;
  /** `initialize` clientInfo (`name` or `name version`), or User-Agent fallback. */
  client?: string;
  agent: string;
  method: string;
  /** Tool name when `method === 'tools/call'`. */
  tool?: string;
  /** Tool arguments when `method === 'tools/call'`. */
  args?: unknown;
  ok: boolean;
  error?: string;
  /** Total text characters returned by the tool or JSON-RPC response. */
  resultChars?: number;
  /** Count of image content blocks returned (base64 data itself is never logged). */
  images?: number;
  /** First 400 chars of the text result, for quick inspection. */
  preview?: string;
}

interface RpcRequest {
  method?: unknown;
  params?: Record<string, unknown>;
}

interface RpcResponse {
  result?: {
    isError?: boolean;
    content?: Array<{ type?: string; text?: string }>;
  };
  error?: { code?: number; message?: string };
}

export function clientNameFromInit(body: unknown): string | undefined {
  if (!body || typeof body !== 'object') return undefined;
  const info = (body as { params?: { clientInfo?: { name?: unknown; version?: unknown } } }).params?.clientInfo;
  if (!info || typeof info.name !== 'string' || !info.name.trim()) return undefined;
  return typeof info.version === 'string' && info.version.trim() ? `${info.name.trim()} ${info.version.trim()}` : info.name.trim();
}

function summarizeArgs(args: unknown): string {
  if (!args || typeof args !== 'object') return '';
  const text = JSON.stringify(args);
  return text.length > 120 ? `${text.slice(0, 117)}…` : text;
}

function formatLine(entry: McpLogEntry): string {
  const time = entry.at.slice(11, 19);
  const who = entry.client ?? entry.agent;
  const target = entry.tool ? `${entry.tool} ${summarizeArgs(entry.args)}`.trim() : entry.method;
  if (!entry.ok) {
    const why = entry.error ? `: ${entry.error.replace(/\s+/g, ' ').slice(0, 140)}` : '';
    return `[mcp ${time}] ${who} ${target} -> ERR (${entry.ms}ms)${why}`;
  }
  const bits: string[] = [];
  if (entry.resultChars !== undefined) bits.push(`${entry.resultChars} chars`);
  if (entry.images) bits.push(`${entry.images} img`);
  const extra = bits.length ? ` (${bits.join(', ')})` : '';
  return `[mcp ${time}] ${who} ${target} -> ok ${entry.ms}ms${extra}`;
}

function inspectBody(raw: string, status: number): Pick<McpLogEntry, 'ok' | 'error' | 'resultChars' | 'images' | 'preview'> {
  if (!raw) return { ok: status >= 200 && status < 400 };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: status >= 200 && status < 400, resultChars: raw.length };
  }
  const rpc = (Array.isArray(parsed) ? parsed[0] : parsed) as RpcResponse | undefined;
  if (!rpc || typeof rpc !== 'object') return { ok: status >= 200 && status < 400, resultChars: raw.length };
  if (rpc.error) {
    return {
      ok: false,
      error: rpc.error.message ?? `JSON-RPC error ${rpc.error.code ?? ''}`.trim(),
      resultChars: raw.length,
    };
  }
  const content = rpc.result?.content;
  if (Array.isArray(content)) {
    const texts: string[] = [];
    let images = 0;
    for (const part of content) {
      if (part?.type === 'text' && typeof part.text === 'string') texts.push(part.text);
      else if (part?.type === 'image') images++;
    }
    const joined = texts.join('\n');
    const isError = !!rpc.result?.isError || status >= 400;
    return {
      ok: !isError,
      ...(isError && joined && { error: joined.slice(0, PREVIEW_CHARS) }),
      resultChars: joined.length,
      ...(images > 0 && { images }),
      ...(!isError && joined && { preview: joined.slice(0, PREVIEW_CHARS) }),
    };
  }
  return { ok: status >= 200 && status < 400, resultChars: raw.length };
}

export class McpLog {
  private queue: Promise<void> = Promise.resolve();

  constructor(
    readonly dir: string,
    readonly toConsole = false,
  ) {}

  write(entry: McpLogEntry): Promise<void> {
    if (this.toConsole) console.log(formatLine(entry));
    const file = join(this.dir, `${entry.at.slice(0, 10)}.jsonl`);
    this.queue = this.queue
      .then(async () => {
        await mkdir(this.dir, { recursive: true });
        await appendFile(file, `${JSON.stringify(entry)}\n`);
      })
      .catch((err: Error) => console.warn(`Couldn't write an MCP log: ${err.message}`));
    return this.queue;
  }

  /** Resolves when every entry queued so far is on disk (tests). */
  flushed(): Promise<void> {
    return this.queue;
  }

  /**
   * Hooks `res` to log one `/mcp` JSON-RPC request once its response finishes.
   * Never alters what is written to the socket; skips notifications with no method/body.
   */
  observe(
    res: ServerResponse,
    body: unknown,
    meta: { session?: string | (() => string | undefined); client?: string; agent: string },
  ): void {
    const req = (Array.isArray(body) ? body[0] : body) as RpcRequest | undefined;
    if (!req || typeof req !== 'object' || typeof req.method !== 'string') return;
    const method = req.method;
    const isTool = method === 'tools/call';
    const tool = isTool && typeof req.params?.name === 'string' ? req.params.name : undefined;
    const args = isTool ? req.params?.arguments : undefined;
    const started = Date.now();
    const at = new Date(started).toISOString();

    const chunks: Buffer[] = [];
    let bytes = 0;
    let overflowed = false;
    const collect = (chunk: unknown, encoding?: unknown) => {
      if (overflowed || chunk == null) return;
      const buf = Buffer.isBuffer(chunk)
        ? chunk
        : typeof chunk === 'string'
          ? Buffer.from(chunk, typeof encoding === 'string' ? (encoding as BufferEncoding) : 'utf8')
          : chunk instanceof Uint8Array
            ? Buffer.from(chunk)
            : null;
      if (!buf) return;
      bytes += buf.length;
      if (bytes > MAX_CAPTURE_BYTES) {
        overflowed = true;
        chunks.length = 0;
        return;
      }
      chunks.push(buf);
    };

    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);
    res.write = ((...args: unknown[]) => {
      collect(args[0], args[1]);
      return (origWrite as (...a: unknown[]) => boolean)(...args);
    }) as ServerResponse['write'];
    res.end = ((...args: unknown[]) => {
      if (typeof args[0] !== 'function') collect(args[0], args[1]);
      return (origEnd as (...a: unknown[]) => ServerResponse)(...args);
    }) as ServerResponse['end'];

    res.once('finish', () => {
      const raw = overflowed ? '' : Buffer.concat(chunks).toString('utf8');
      const status = res.statusCode;
      const summary = overflowed ? { ok: status >= 200 && status < 400, resultChars: bytes } : inspectBody(raw, status);
      const session =
        (typeof meta.session === 'function' ? meta.session() : meta.session) ??
        (typeof res.getHeader('mcp-session-id') === 'string' ? (res.getHeader('mcp-session-id') as string) : undefined);
      void this.write({
        at,
        ms: Date.now() - started,
        status,
        ...(session && { session }),
        ...(meta.client && { client: meta.client }),
        agent: meta.agent,
        method,
        ...(tool && { tool }),
        ...(args !== undefined && { args }),
        ...summary,
      });
    });
  }
}
