import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startGridServer, type GridServer } from './server';
import type { McpLogEntry } from './mcp-log';

describe('MCP call logging', () => {
  let dir: string;
  let server: GridServer;
  let client: Client;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'weft-mcp-log-'));
    server = await startGridServer({ port: 0, dataDir: null, mcpLogDir: dir });
    client = new Client({ name: 'unsloth-studio', version: '0.1.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${server.httpUrl}/mcp`)));
  });

  afterAll(async () => {
    await client.close();
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('records initialize, successful tool calls, and errors to JSONL with client info', async () => {
    const ok = await client.callTool({ name: 'get_canvas', arguments: { doc: 'demo', detail: 'outline' } });
    expect(ok.isError).not.toBe(true);

    // Trigger a validation error on a tool call.
    const bad = await client.callTool({ name: 'get_canvas', arguments: { doc: 'demo', bogusKey: 1 } });
    expect(bad.isError).toBe(true);

    // Wait briefly for response 'finish' + flush.
    await new Promise((r) => setTimeout(r, 20));
    await server.mcpLog!.flushed();

    const files = readdirSync(dir).filter((f) => f.endsWith('.jsonl'));
    expect(files).toHaveLength(1);
    const entries = readFileSync(join(dir, files[0]!), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as McpLogEntry);

    const init = entries.find((e) => e.method === 'initialize');
    expect(init).toMatchObject({ client: 'unsloth-studio 0.1.0', ok: true });
    expect(init!.session).toBeTruthy();

    const readCall = entries.find((e) => e.tool === 'get_canvas' && e.ok);
    expect(readCall).toMatchObject({
      client: 'unsloth-studio 0.1.0',
      session: init!.session,
      method: 'tools/call',
      tool: 'get_canvas',
      args: { doc: 'demo', detail: 'outline' },
      ok: true,
    });
    expect(readCall!.resultChars).toBeGreaterThan(0);
    expect(readCall!.preview).toContain('"document":"demo"');

    const badCall = entries.find((e) => e.tool === 'get_canvas' && !e.ok);
    expect(badCall).toMatchObject({
      client: 'unsloth-studio 0.1.0',
      session: init!.session,
      method: 'tools/call',
      tool: 'get_canvas',
      ok: false,
    });
    expect(badCall!.error).toMatch(/bogusKey|Invalid arguments/i);
  });
});
