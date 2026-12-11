import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer } from 'ws';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { AgentRoster, type AgentIdentity } from './agents';
import {
  Assistant,
  SESSION_ID,
  THINK_CHOICES,
  ollamaUrlFrom,
  type AssistEvent,
  type AssistProvider,
  type ChatRequest,
  type OpenAIEndpointConfig,
  type ThinkChoice,
} from './assist';
import { MAX_SPOKEN_CHARS, Speech } from './speech';
import { RemoteAccess } from './remote';
import { McpLog, clientNameFromInit } from './mcp-log';
import { TraceLog } from './traces';
import { PROFILE_NAMES, type ProfileName } from './profiles';
import { AssetError, AssetStore } from './assets';
import { FontCache, type FontOrigins } from './fonts';
import { ImageImporter } from './import-image';
import { Renderer } from './render';
import { StorybookBridge } from './storybook';
import { ROOM_NAME, RoomRegistry } from './room';
import { MAX_IMAGE_BYTES, MAX_MODEL_BYTES, decodeFontQuery } from '@weft/core';
import { get3DRuntime } from './runtime3d';
import { SESSION_IDLE_MINUTES, createMcpServer } from './tools';

export interface GridServerOptions {
  port?: number;
  host?: string;
  /** Directory for persisted documents; null keeps everything in memory. */
  dataDir?: string | null;
  /** Ollama server for the in-editor assistant; defaults to OLLAMA_HOST or 127.0.0.1:11434. */
  ollamaUrl?: string;
  /** Optional OpenAI-compatible endpoint (Unsloth Studio, LM Studio, llama-server) for the in-editor assistant. */
  openaiEndpoint?: OpenAIEndpointConfig | null;
  /** Where fonts are fetched from on a cache miss (Google by default; tests point it at a fake). */
  fontOrigins?: FontOrigins;
  /** Which resolved addresses import_image may fetch from; public ones only by default (tests allow a local fake). */
  imageAddressAllowed?: (address: string) => boolean;
  /** Folder to write Assist turns to as training data (`traces.ts`); left out, nothing is written. */
  traceDir?: string;
  /** Folder to write external `/mcp` call logs to (`mcp-log.ts`); left out, nothing is written. */
  mcpLogDir?: string;
  /** Also print a 1-line summary of each `/mcp` call to stdout when `mcpLogDir` is set. */
  mcpLogConsole?: boolean;
}

export interface GridServer {
  port: number;
  httpUrl: string;
  wsUrl: string;
  rooms: RoomRegistry;
  remote: RemoteAccess;
  /** Set when Assist turns are being written down. */
  traces?: TraceLog;
  /** Set when external `/mcp` calls are being logged. */
  mcpLog?: McpLog;
  close(): Promise<void>;
}

const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
/** Set by tunnels and reverse proxies: the request came from elsewhere, whatever its Host says. */
const PROXY_HEADERS = ['x-forwarded-for', 'x-forwarded-host', 'forwarded', 'cf-connecting-ip', 'x-real-ip'];
const MAX_BODY_BYTES = 4 * 1024 * 1024;
const SESSION_IDLE_MS = SESSION_IDLE_MINUTES * 60 * 1000;

/** One connected agent: an MCP session with its own identity (cursor). */
interface AgentSession {
  transport: StreamableHTTPServerTransport;
  mcp: McpServer;
  identity: AgentIdentity;
  /** '' for local clients, else the remote agent's id: a session is only usable with the token that opened it. */
  owner: string;
  /** Client name reported during MCP `initialize` (e.g. Unsloth, Claude Code), for logs. */
  client?: string;
  lastSeen: number;
}

function hostnameOf(value: string | undefined, withScheme: boolean): string | null {
  if (!value) return null;
  try {
    return new URL(withScheme ? value : `http://${value}`).hostname;
  } catch {
    return null;
  }
}

/** Blocks DNS-rebinding: only requests addressed to a loopback hostname and not relayed by a tunnel or proxy. */
function hostAllowed(req: IncomingMessage): boolean {
  const host = hostnameOf(req.headers.host, false);
  return host !== null && LOCAL_HOSTNAMES.has(host) && !PROXY_HEADERS.some((h) => h in req.headers);
}

/** Bearer token, or `?key=` for agents that only take a URL. */
function presentedToken(req: IncomingMessage, url: URL): string | null {
  const auth = req.headers.authorization;
  if (auth?.startsWith('Bearer ')) return auth.slice('Bearer '.length).trim();
  return url.searchParams.get('key');
}

/** Browsers always send Origin; only local pages may open a socket. */
function originAllowed(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  const host = hostnameOf(origin, true);
  return host !== null && LOCAL_HOSTNAMES.has(host);
}

async function readBody(req: IncomingMessage, max: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > max) throw new Error('Request body too large');
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  return JSON.parse((await readBody(req, MAX_BODY_BYTES)).toString('utf8'));
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}

/** The editor runs on another local port, so assist and remote settings answer CORS for local origins only. */
function allowLocalOrigin(req: IncomingMessage, res: ServerResponse): void {
  if (!req.headers.origin) return;
  res.setHeader('access-control-allow-origin', req.headers.origin);
  res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
  res.setHeader('access-control-allow-headers', 'content-type');
  res.setHeader('vary', 'origin');
}

export async function startGridServer(options: GridServerOptions = {}): Promise<GridServer> {
  const host = options.host ?? '127.0.0.1';
  const rooms = new RoomRegistry(options.dataDir ?? null);
  const roster = new AgentRoster();
  const remote = new RemoteAccess(options.dataDir ?? null);
  const assets = new AssetStore(options.dataDir ? join(options.dataDir, 'assets') : null);
  const renderer = new Renderer();
  const services = {
    renderer,
    fonts: new FontCache(options.dataDir ? join(options.dataDir, 'fonts') : null, options.fontOrigins),
    assets,
    images: new ImageImporter(assets, options.imageAddressAllowed),
    storybook: new StorybookBridge(renderer, assets),
  };
  const sessions = new Map<string, AgentSession>();
  /** Remote agent tokens that have already read the style guide, preserved across MCP reconnects. */
  const remoteReadGuide = new Set<string>();
  const bindRemoteGuide = (identity: AgentIdentity, remoteId: string | undefined) => {
    if (!remoteId) return;
    if (remoteReadGuide.has(remoteId)) identity.readStyleGuide = true;
    identity.onReadStyleGuide = () => void remoteReadGuide.add(remoteId);
  };
  const traces = options.traceDir ? new TraceLog(options.traceDir) : undefined;
  const mcpLog = options.mcpLogDir ? new McpLog(options.mcpLogDir, options.mcpLogConsole) : undefined;
  const assistant = new Assistant(
    rooms,
    roster,
    options.ollamaUrl ?? ollamaUrlFrom(process.env.OLLAMA_HOST),
    services,
    traces,
    options.dataDir,
    options.openaiEndpoint,
  );
  const speech = new Speech(assistant.ollamaUrl);
  // Clients that skip sessions share one identity per owner.
  const sessionless = new Map<string, AgentIdentity>();

  const endSession = (id: string) => {
    const session = sessions.get(id);
    if (!session) return;
    sessions.delete(id);
    rooms.removeAgent(session.identity.key);
    void session.mcp.close();
  };
  const sweep = setInterval(() => {
    for (const [id, s] of sessions) if (Date.now() - s.lastSeen > SESSION_IDLE_MS) endSession(id);
  }, 60_000).unref();

  const endRemoteSessions = (owner?: string) => {
    for (const [id, s] of sessions) if (s.owner && (!owner || s.owner === owner)) endSession(id);
    for (const key of [...sessionless.keys()]) {
      if (key && (!owner || key === owner)) {
        rooms.removeAgent(sessionless.get(key)!.key);
        sessionless.delete(key);
      }
    }
  };

  /** `agent` is null for local clients. */
  async function handleMcp(req: IncomingMessage, res: ServerResponse, agent: { id: string; name: string } | null): Promise<void> {
    const owner = agent?.id ?? '';
    const sessionId = req.headers['mcp-session-id'];
    const found = typeof sessionId === 'string' ? sessions.get(sessionId) : undefined;
    const existing = found?.owner === owner ? found : undefined;
    if (sessionId && !existing) {
      // Unknown or expired session: the client must re-initialize.
      return json(res, 404, {
        jsonrpc: '2.0',
        error: {
          code: -32001,
          message: `Session not found: sessions end after ${SESSION_IDLE_MINUTES} minutes without a call, and when the Weft server restarts. Initialize again; documents are saved.`,
        },
        id: null,
      });
    }
    if (existing) {
      existing.lastSeen = Date.now();
      const body = req.method === 'POST' ? await readJson(req) : undefined;
      if (mcpLog && body) mcpLog.observe(res, body, { session: existing.transport.sessionId, client: existing.client, agent: existing.identity.label });
      return existing.transport.handleRequest(req, res, body);
    }
    if (req.method !== 'POST') {
      return json(res, 405, { jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed' }, id: null });
    }
    const body = await readJson(req);
    const ua = typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : undefined;

    if (isInitializeRequest(body)) {
      const identity = agent ? roster.named(agent.name) : roster.next();
      bindRemoteGuide(identity, agent?.id);
      const client = clientNameFromInit(body) ?? ua;
      const mcp = createMcpServer(rooms, identity, services);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        enableJsonResponse: true,
        onsessioninitialized: (id) => void sessions.set(id, { transport, mcp, identity, owner, client, lastSeen: Date.now() }),
      });
      transport.onclose = () => transport.sessionId && endSession(transport.sessionId);
      await mcp.connect(transport);
      if (mcpLog) mcpLog.observe(res, body, { session: () => transport.sessionId, client, agent: identity.label });
      return transport.handleRequest(req, res, body);
    }

    // Stateless fallback: a fresh server + transport per request.
    let identity = sessionless.get(owner);
    if (!identity) {
      identity = agent ? roster.named(agent.name) : roster.next();
      bindRemoteGuide(identity, agent?.id);
      sessionless.set(owner, identity);
    }
    const mcp = createMcpServer(rooms, identity, services);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => {
      void transport.close();
      void mcp.close();
    });
    await mcp.connect(transport);
    if (mcpLog) mcpLog.observe(res, body, { client: ua, agent: identity.label });
    await transport.handleRequest(req, res, body);
  }

  async function handleAssist(req: IncomingMessage, res: ServerResponse, route: string): Promise<void> {
    if (route === 'models' && req.method === 'GET') {
      const { models, ollamaError, openaiError } = await assistant.listModels(AbortSignal.timeout(4000));
      const openai = assistant.openaiInfo();
      if (models.length === 0 && ollamaError && (!openai || openaiError)) {
        return json(res, 503, {
          ollama: assistant.ollamaUrl,
          openai,
          error: openaiError ?? ollamaError,
          ollamaError,
          ...(openaiError && { openaiError }),
        });
      }
      // Speaking replies is optional: no speech model (or an older Ollama) just leaves it off.
      const voices = await speech.models(AbortSignal.timeout(3000)).catch(() => []);
      return json(res, 200, {
        ollama: assistant.ollamaUrl,
        openai,
        models,
        speech: voices,
        ...(ollamaError && { ollamaError }),
        ...(openaiError && { openaiError }),
      });
    }
    if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' });
    if (route === 'speak') return handleSpeak(req, res);
    if (route === 'endpoint') {
      const body = (await readJson(req)) as { url?: unknown; apiKey?: unknown; label?: unknown };
      try {
        const url = typeof body.url === 'string' ? body.url : null;
        const apiKey = body.apiKey === undefined ? undefined : typeof body.apiKey === 'string' ? body.apiKey : null;
        const label = typeof body.label === 'string' ? body.label : undefined;
        const openai = assistant.setOpenAIEndpoint({ url, apiKey, label });
        const { models, ollamaError, openaiError } = await assistant.listModels(AbortSignal.timeout(4000));
        return json(res, 200, {
          openai,
          models,
          ...(ollamaError && { ollamaError }),
          ...(openaiError && { openaiError }),
        });
      } catch (err) {
        return json(res, 400, { error: (err as Error).message });
      }
    }
    const body = (await readJson(req)) as Partial<ChatRequest>;
    if (typeof body.session !== 'string' || !SESSION_ID.test(body.session)) return json(res, 400, { error: 'Invalid session' });
    if (route === 'undo') return json(res, 200, { undone: assistant.undoTurn(body.session) });
    if (route === 'reset') {
      assistant.reset(body.session);
      return json(res, 200, { ok: true });
    }
    if (route !== 'chat') return json(res, 404, { error: 'Not found' });
    if (typeof body.prompt !== 'string' || !body.prompt.trim() || typeof body.model !== 'string') {
      return json(res, 400, { error: 'prompt and model are required' });
    }
    const provider: AssistProvider | undefined = body.provider === 'ollama' || body.provider === 'openai' ? body.provider : undefined;
    // Stream progress as NDJSON; closing the request (Stop) aborts the model call.
    res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-cache' });
    const controller = new AbortController();
    res.on('close', () => controller.abort());
    const emit = (e: AssistEvent) => void (!res.writableEnded && res.write(`${JSON.stringify(e)}\n`));
    try {
      await assistant.chat(
        {
          doc: body.doc ?? 'default',
          session: body.session,
          model: body.model,
          ...(provider && { provider }),
          prompt: body.prompt.slice(0, 4000),
          selection: Array.isArray(body.selection) ? body.selection.filter((id): id is string => typeof id === 'string') : [],
          think: THINK_CHOICES.includes(body.think as ThinkChoice) ? body.think : undefined,
          profile: PROFILE_NAMES.includes(body.profile as ProfileName) ? body.profile : undefined,
        },
        emit,
        controller.signal,
      );
    } catch (err) {
      emit({ type: 'error', message: (err as Error).message });
      emit({ type: 'done', edits: 0 });
    }
    res.end();
  }

  /** WAV of a reply, piped from Ollama as it's generated; closing the request (Stop) aborts it. */
  async function handleSpeak(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = (await readJson(req)) as { text?: unknown; voice?: unknown; model?: unknown };
    if (typeof body.text !== 'string' || !body.text.trim() || body.text.length > MAX_SPOKEN_CHARS) {
      return json(res, 400, { error: `text is required (at most ${MAX_SPOKEN_CHARS} characters)` });
    }
    const voice = typeof body.voice === 'string' ? body.voice.slice(0, 60) : undefined;
    const model = typeof body.model === 'string' ? body.model.slice(0, 200) : undefined;
    const controller = new AbortController();
    res.on('close', () => controller.abort());
    let audio: Response;
    try {
      audio = await speech.speak(body.text, voice, model, controller.signal);
    } catch (err) {
      if (controller.signal.aborted) return void res.end();
      return json(res, 503, { error: (err as Error).message });
    }
    res.writeHead(200, { 'content-type': 'audio/wav', 'cache-control': 'no-cache' });
    try {
      for await (const chunk of audio.body!) res.write(chunk);
    } catch {
      // Stopped by the editor.
    }
    res.end();
  }

  async function handleRemoteSettings(req: IncomingMessage, res: ServerResponse, route: string): Promise<void> {
    if (route === '' && req.method === 'GET') return json(res, 200, await remote.status(port));
    if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' });
    const body = (await readJson(req)) as { enabled?: unknown; name?: unknown; id?: unknown };
    if (route === 'enabled' && typeof body.enabled === 'boolean') {
      remote.setEnabled(body.enabled);
      if (!body.enabled) endRemoteSessions();
      return json(res, 200, await remote.status(port));
    }
    if (route === 'agents' && typeof body.name === 'string') {
      try {
        return json(res, 200, remote.addAgent(body.name));
      } catch (err) {
        return json(res, 400, { error: (err as Error).message });
      }
    }
    if (route === 'revoke' && typeof body.id === 'string') {
      const revoked = remote.revoke(body.id);
      if (revoked) endRemoteSessions(body.id);
      return json(res, revoked ? 200 : 404, { revoked });
    }
    return json(res, 400, { error: 'Bad request' });
  }

  const http = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const { pathname } = url;
    // Outside this machine (a tunnel): only /mcp, only while remote access is on, never from a web page, and with an agent token.
    let agent: { id: string; name: string } | null = null;
    if (!hostAllowed(req)) {
      if (pathname !== '/mcp' || !remote.enabled || req.headers.origin) return json(res, 403, { error: 'Forbidden host' });
      agent = remote.authenticate(presentedToken(req, url));
      if (!agent) return void res.writeHead(401, { 'content-type': 'application/json', 'www-authenticate': 'Bearer' }).end('{"error":"Invalid token"}');
    }

    if (pathname === '/health') return json(res, 200, { ok: true, documents: rooms.names() });

    // The document's Google Fonts, served from the local cache (fetched from Google once).
    if (pathname === '/fonts.css' || pathname.startsWith('/fonts/files/')) {
      if (!originAllowed(req)) return json(res, 403, { error: 'Forbidden origin' });
      allowLocalOrigin(req, res);
      if (pathname === '/fonts.css') {
        const css = await services.fonts.css(decodeFontQuery(url.searchParams.get('q') ?? ''), `http://${req.headers.host}/fonts/files`);
        return void res.writeHead(200, { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'no-cache' }).end(css);
      }
      const file = await services.fonts.file(pathname.slice('/fonts/files/'.length));
      if (!file) return json(res, 404, { error: 'Font file unavailable' });
      return void res.writeHead(200, { 'content-type': file.type, 'cache-control': 'public, max-age=31536000, immutable' }).end(file.body);
    }

    // The <weft-3d> runtime, for the editor's Export to embed: an exported page has to draw its models offline.
    if (pathname === '/runtime/weft-3d.js') {
      if (!originAllowed(req)) return json(res, 403, { error: 'Forbidden origin' });
      allowLocalOrigin(req, res);
      const runtime = req.method === 'GET' ? get3DRuntime() : null;
      if (!runtime) return json(res, 404, { error: 'The 3D runtime is not built: run "pnpm --filter @weft/web build:3d-runtime"' });
      return void res.writeHead(200, { 'content-type': runtime.type, 'cache-control': 'no-cache', vary: 'origin' }).end(runtime.body);
    }

    // Storybook bridge: local editor discovers stories and captures 2× transparent snapshots into Weft's AssetStore.
    if (pathname.startsWith('/storybook/')) {
      if (!originAllowed(req)) return json(res, 403, { error: 'Forbidden origin' });
      allowLocalOrigin(req, res);
      if (req.method === 'OPTIONS') return void res.writeHead(204).end();
      const route = pathname.slice('/storybook/'.length);
      try {
        if (route === 'index' && req.method === 'GET') {
          const target = url.searchParams.get('url') ?? '';
          return json(res, 200, await services.storybook.fetchIndex(target));
        }
        if (route === 'meta' && req.method === 'GET') {
          const target = url.searchParams.get('url') ?? '';
          const storyId = url.searchParams.get('storyId') ?? '';
          if (!storyId) return json(res, 400, { error: 'storyId is required' });
          const rendered = await services.storybook.inspectStory(target, storyId);
          return json(res, 200, { storyId, ...rendered });
        }
        if (route.startsWith('embed/') && req.method === 'GET') {
          const rest = route.slice('embed/'.length);
          const slash = rest.indexOf('/');
          const encodedBase = slash === -1 ? rest : rest.slice(0, slash);
          const subpath = slash === -1 ? 'iframe.html' : rest.slice(slash + 1);
          const proxied = await services.storybook.proxyEmbed(encodedBase, subpath, url.search.slice(1));
          return void res
            .writeHead(proxied.status, {
              'content-type': proxied.contentType,
              'cache-control': proxied.cacheControl,
            })
            .end(proxied.body);
        }
        if (route === 'render' && req.method === 'POST') {
          const body = (await readJson(req)) as {
            url?: unknown;
            storyId?: unknown;
            args?: unknown;
            width?: unknown;
            fillWidth?: unknown;
            force?: unknown;
          };
          if (typeof body.url !== 'string' || typeof body.storyId !== 'string') {
            return json(res, 400, { error: 'url and storyId are required' });
          }
          const args =
            body.args && typeof body.args === 'object' && !Array.isArray(body.args)
              ? (body.args as Record<string, string | number | boolean | null>)
              : undefined;
          const width = typeof body.width === 'number' && Number.isFinite(body.width) ? body.width : undefined;
          const rendered = await services.storybook.renderStory(body.url, body.storyId, {
            args,
            width,
            fillWidth: body.fillWidth === true,
            force: body.force === true,
          });
          return json(res, 200, rendered);
        }
        return json(res, 404, { error: 'Not found' });
      } catch (err) {
        const message = (err as Error).message;
        const status = /^Invalid Storybook|^Storybook URL/.test(message) ? 400 : 502;
        return json(res, status, { error: message });
      }
    }

    // Images and 3D models: POST the file's bytes to store it (returns its asset name); GET /assets/<name> serves it.
    if (pathname === '/assets' || pathname.startsWith('/assets/')) {
      if (!originAllowed(req)) return json(res, 403, { error: 'Forbidden origin' });
      allowLocalOrigin(req, res);
      if (req.method === 'OPTIONS') return void res.writeHead(204).end();
      if (pathname === '/assets' && req.method === 'POST') {
        try {
          const expected = url.searchParams.get('name') ?? undefined;
          return json(res, 200, services.assets.put(await readBody(req, Math.max(MAX_IMAGE_BYTES, MAX_MODEL_BYTES) + 1), expected));
        } catch (err) {
          const tooLarge = (err as Error).message === 'Request body too large';
          if (err instanceof AssetError || tooLarge) return json(res, tooLarge ? 413 : 400, { error: tooLarge ? `Images can be up to ${MAX_IMAGE_BYTES / 1024 / 1024} MB, 3D models ${MAX_MODEL_BYTES / 1024 / 1024} MB` : (err as Error).message });
          throw err;
        }
      }
      const file = req.method === 'GET' ? services.assets.get(pathname.slice('/assets/'.length)) : null;
      if (!file) return json(res, 404, { error: 'Image not found' });
      return void res
        // Vary: the canvas's <img> loads (no Origin) and export's fetches (CORS) must not share a cache entry.
        .writeHead(200, { 'content-type': file.type, 'cache-control': 'public, max-age=31536000, immutable', 'x-content-type-options': 'nosniff', vary: 'origin' })
        .end(file.body);
    }

    if (pathname === '/remote' || pathname.startsWith('/remote/')) {
      if (!originAllowed(req)) return json(res, 403, { error: 'Forbidden origin' });
      allowLocalOrigin(req, res);
      if (req.method === 'OPTIONS') return void res.writeHead(204).end();
      try {
        await handleRemoteSettings(req, res, pathname.slice('/remote/'.length));
      } catch (err) {
        if (!res.headersSent) json(res, err instanceof SyntaxError ? 400 : 500, { error: (err as Error).message });
      }
      return;
    }

    if (pathname.startsWith('/assist/')) {
      if (!originAllowed(req)) return json(res, 403, { error: 'Forbidden origin' });
      allowLocalOrigin(req, res);
      if (req.method === 'OPTIONS') return void res.writeHead(204).end();
      try {
        await handleAssist(req, res, pathname.slice('/assist/'.length));
      } catch (err) {
        if (!res.headersSent) json(res, err instanceof SyntaxError ? 400 : 500, { error: (err as Error).message });
      }
      return;
    }

    if (pathname === '/mcp') {
      // MCP clients aren't web pages and send no Origin. A page on another site that posts here is refused outright,
      // rather than relying on its browser's preflight failing.
      if (!originAllowed(req)) return json(res, 403, { error: 'Forbidden origin' });
      try {
        await handleMcp(req, res, agent);
      } catch (err) {
        if (err instanceof SyntaxError || (err as Error).message === 'Request body too large') {
          return json(res, 400, { jsonrpc: '2.0', error: { code: -32700, message: (err as Error).message }, id: null });
        }
        console.error('[mcp]', err);
        if (!res.headersSent) json(res, 500, { jsonrpc: '2.0', error: { code: -32603, message: 'Internal error' }, id: null });
      }
      return;
    }

    json(res, 404, { error: 'Not found' });
  });

  const wss = new WebSocketServer({ noServer: true });
  http.on('upgrade', (req, socket, head) => {
    const reject = (status: string) => {
      socket.write(`HTTP/1.1 ${status}\r\n\r\n`);
      socket.destroy();
    };
    if (!hostAllowed(req) || !originAllowed(req)) return reject('403 Forbidden');
    const segments = new URL(req.url ?? '/', 'http://localhost').pathname.split('/').filter(Boolean);
    const isRpc = segments[0] === 'rpc';
    const name = isRpc ? segments[1] : segments[0];
    if (!name || !ROOM_NAME.test(name) || segments.length !== (isRpc ? 2 : 1)) return reject('404 Not Found');
    wss.handleUpgrade(req, socket, head, (ws) => {
      const room = rooms.get(name);
      if (isRpc) room.addRpcClient(ws);
      else room.addConnection(ws);
    });
  });

  await new Promise<void>((resolve, reject) => {
    http.once('error', reject);
    http.listen(options.port ?? 4510, host, resolve);
  });
  const { port } = http.address() as AddressInfo;

  return {
    port,
    httpUrl: `http://${host}:${port}`,
    wsUrl: `ws://${host}:${port}`,
    rooms,
    remote,
    traces,
    mcpLog,
    close: async () => {
      clearInterval(sweep);
      assistant.close();
      for (const id of [...sessions.keys()]) endSession(id);
      for (const client of wss.clients) client.terminate();
      wss.close();
      // Save documents before anything slow: tsx watch force-kills a process that takes too long to exit.
      rooms.close();
      await services.renderer.close();
      await new Promise<void>((resolve) => {
        http.close(() => resolve());
        http.closeAllConnections(); // open SSE streams from agents
      });
    },
  };
}
