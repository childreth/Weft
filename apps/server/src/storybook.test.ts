import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startGridServer, type GridServer } from './server';
import { encodeStorybookProxyBase, suggestStoryIds } from './storybook';

/** Lightweight local HTTP server mimicking Storybook 8's `/index.json` and `/iframe.html`. */
async function startFakeStorybook(): Promise<{ url: string; close: () => Promise<void> }> {
  const srv: Server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (u.pathname === '/index.json') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return void res.end(
        JSON.stringify({
          v: 5,
          entries: {
            'components-button--primary': {
              id: 'components-button--primary',
              title: 'Components/Button',
              name: 'Primary',
              type: 'story',
            },
            'components-badge--info': {
              id: 'components-badge--info',
              title: 'Components/Badge',
              name: 'Info',
              type: 'story',
            },
            'components-card--default': {
              id: 'components-card--default',
              title: 'Components/Card',
              name: 'Default',
              type: 'story',
            },
            'components-wctile--default': {
              id: 'components-wctile--default',
              title: 'Components/WcTile',
              name: 'Default',
              type: 'story',
            },
            'components-shadcncard--default': {
              id: 'components-shadcncard--default',
              title: 'Components/ShadcnCard',
              name: 'Default',
              type: 'story',
            },
            'components-button--docs': {
              id: 'components-button--docs',
              title: 'Components/Button',
              name: 'Docs',
              type: 'docs',
            },
          },
        }),
      );
    }
    if (u.pathname === '/iframe.html') {
      const id = u.searchParams.get('id') ?? 'components-button--primary';
      const rawArgs = u.searchParams.get('args') ?? '';
      const parsed: Record<string, string | boolean> = {};
      for (const pair of rawArgs.split(';').filter(Boolean)) {
        const [k, v] = pair.split(':');
        if (!k || v === undefined) continue;
        const key = decodeURIComponent(k);
        if (v === '!true') parsed[key] = true;
        else if (v === '!false') parsed[key] = false;
        else parsed[key] = decodeURIComponent(v.replace(/\+/g, ' '));
      }
      const label = typeof parsed.label === 'string' ? parsed.label : id.includes('badge') ? 'Beta' : 'Launch';
      const variant = typeof parsed.variant === 'string' ? parsed.variant : 'primary';
      const disabled = parsed.disabled === true;
      const bg = variant === 'danger' ? '#dc2626' : variant === 'ghost' ? 'transparent' : '#4f46e5';
      const color = variant === 'ghost' ? '#1e293b' : '#ffffff';
      const border = variant === 'ghost' ? '1px solid #cbd5e1' : 'none';
      if (id === 'components-card--default') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return void res.end(`<!doctype html>
<html><head><title>Storybook</title></head><body style="margin:0;background:transparent">
<div id="storybook-root">
  <article style="width:320px;border:1px solid #cbd5e1;border-radius:12px;background:#fff;padding:14px;display:flex;flex-direction:column;gap:10px">
    <h3 style="margin:0;font:700 15px/1.2 sans-serif">Card Heading</h3>
    <div data-weft-slot="children" style="display:flex;flex-direction:column;gap:6px"><p style="margin:0">Fallback body</p></div>
    <footer data-weft-slot="footer" style="display:flex;justify-content:flex-end;gap:8px"><span>Fallback footer</span></footer>
  </article>
</div>
</body></html>`);
      }
      if (id === 'components-wctile--default') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return void res.end(`<!doctype html>
<html><head><title>Storybook</title></head><body style="margin:0;background:transparent">
<div id="storybook-root"><wc-tile><p>Default tile body</p><span slot="tile-actions">Default action</span></wc-tile></div>
<script>
customElements.define('wc-tile', class extends HTMLElement {
  connectedCallback() {
    const sr = this.attachShadow({ mode: 'open' });
    sr.innerHTML = '<div style="padding:12px;border:1px solid #94a3b8;border-radius:8px"><div class="body"><slot></slot></div><div class="actions"><slot name="tile-actions"></slot></div></div>';
  }
});
</script>
</body></html>`);
      }
      if (id === 'components-shadcncard--default') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return void res.end(`<!doctype html>
<html><head><title>Storybook</title></head><body style="margin:0;background:transparent">
<div id="storybook-root">
  <div data-slot="card" style="width:300px;border:1px solid #e2e8f0;border-radius:12px;padding:12px">
    <div data-slot="card-header">Header fallback</div>
    <div data-slot="card-content">Body fallback</div>
    <div data-slot="card-footer">Footer fallback</div>
  </div>
</div>
</body></html>`);
      }
      if (id === 'components-wctag--default') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return void res.end(`<!doctype html>
<html theme="white"><head><title>Storybook</title><style>
  :root[theme="white"] { --cds-tag-bg: #d0e2ff; --cds-tag-fg: #0043ce; --cds-unused-token: #ff00ff; }
  :root[theme="g90"] { --cds-tag-bg: #0043ce; --cds-tag-fg: #ffffff; --cds-g90-only: #111; }
</style></head><body>
<div id="storybook-root"><div id="root-inner"><wc-tag>${label}</wc-tag></div></div>
<script>
setTimeout(() => {
  customElements.define('wc-tag', class extends HTMLElement {
    connectedCallback() {
      const sr = this.attachShadow({ mode: 'open' });
      const sheet = new CSSStyleSheet();
      sheet.replaceSync('.pill { display: inline-flex; padding: 4px 10px; border-radius: 999px; background: var(--cds-tag-bg); color: var(--cds-tag-fg); font: 600 12px/1.2 sans-serif; }');
      sr.adoptedStyleSheets = [sheet];
      sr.innerHTML = '<span class="pill"><slot></slot></span>';
    }
  });
}, 80);
</script>
</body></html>`);
      }
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'x-frame-options': 'SAMEORIGIN',
      });
      return void res.end(`<!doctype html>
<html><head><title>Storybook</title></head><body style="margin:0;background:transparent">
<div id="storybook-root">
  <button style="font:600 14px/1 sans-serif;padding:12px 20px;border-radius:8px;background:${bg};color:${color};border:${border};opacity:${disabled ? 0.5 : 1}">${label}</button>
</div>
<script>
window.__WEFT_STORYBOOK_META__ = {
  argTypes: {
    label: { control: 'text', description: 'Button label' },
    variant: { control: 'select', options: ['primary', 'danger', 'ghost'] },
    disabled: { control: 'boolean' },
    onClick: { action: 'clicked' }
  },
  initialArgs: { label: 'Launch', variant: 'primary', disabled: false }
};
</script>
</body></html>`);
    }
    res.writeHead(404).end('Not found');
  });
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const port = (srv.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => srv.close(() => resolve())),
  };
}

describe('Storybook bridge and MCP tools', () => {
  let sb: { url: string; close: () => Promise<void> };
  let server: GridServer;
  let client: Client;

  beforeAll(async () => {
    sb = await startFakeStorybook();
    server = await startGridServer({ port: 0, dataDir: null });
    client = new Client({ name: 'storybook-test', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${server.httpUrl}/mcp`)));
  });

  afterAll(async () => {
    await client.close();
    await server.close();
    await sb.close();
  });

  it('indexes stories, extracts argTypes, captures 2x snapshots on create/update, and renders in get_screenshot', async () => {
    // 1. HTTP index filters out docs entries.
    const idxRes = await fetch(`${server.httpUrl}/storybook/index?url=${encodeURIComponent(sb.url)}`);
    expect(idxRes.status).toBe(200);
    const idx = (await idxRes.json()) as { stories: Array<{ id: string }> };
    expect(idx.stories.map((s) => s.id)).toEqual([
      'components-badge--info',
      'components-button--primary',
      'components-card--default',
      'components-shadcncard--default',
      'components-wctile--default',
    ]);

    // 2. MCP storybook_components connects, lists, and inspects argTypes.
    const listed = (await client.callTool({
      name: 'storybook_components',
      arguments: { doc: 'sb', url: sb.url, query: 'button' },
    })) as { isError?: boolean; content: Array<{ text: string }> };
    expect(listed.isError).not.toBe(true);
    const listedJson = JSON.parse(listed.content[0]!.text);
    expect(listedJson.stories.map((s: { id: string }) => s.id)).toEqual(['components-button--primary']);

    const inspected = (await client.callTool({
      name: 'storybook_components',
      arguments: { doc: 'sb', storyId: 'components-button--primary' },
    })) as { isError?: boolean; content: Array<{ text: string }> };
    expect(inspected.isError).not.toBe(true);
    const meta = JSON.parse(inspected.content[0]!.text).story;
    expect(meta.argTypes.map((a: { name: string; control: string }) => [a.name, a.control])).toEqual([
      ['label', 'text'],
      ['variant', 'select'],
      ['disabled', 'boolean'],
    ]);
    expect(meta.initialArgs).toEqual({ label: 'Launch', variant: 'primary', disabled: false });
    expect(meta.snapshot.src).toMatch(/^asset:[0-9a-f]{64}\.png$/);

    // 3. create_nodes auto-captures a snapshot for storybook nodes.
    const created = (await client.callTool({
      name: 'create_nodes',
      arguments: {
        doc: 'sb',
        nodes: [
          {
            type: 'frame',
            name: 'SB Artboard',
            frame: { x: 0, y: 0, width: 480, height: 240, heightMode: 'fixed' },
            styles: { display: 'flex', alignItems: 'center', justifyContent: 'center', backgroundColor: '#f8fafc' },
            children: [
              {
                type: 'frame',
                name: 'Button / Primary',
                storybook: {
                  storyId: 'components-button--primary',
                  title: 'Components/Button',
                  args: { label: 'Deploy Now', variant: 'primary' },
                },
              },
            ],
          },
        ],
      },
    })) as { isError?: boolean; content: Array<{ text: string }> };
    expect(created.isError).not.toBe(true);
    const boardId = JSON.parse(created.content[0]!.text).created[0].id as string;
    const btnId = JSON.parse(created.content[0]!.text).created[0].children[0].id as string;

    const firstSnap = server.rooms.get('sb').doc.getNode(btnId)!.storybook!.snapshot!;
    expect(firstSnap.src).toMatch(/^asset:[0-9a-f]{64}\.png$/);
    expect(firstSnap.width).toBeGreaterThan(50);
    expect(firstSnap.height).toBeGreaterThan(20);
    expect(firstSnap.html).toContain('Deploy Now');
    expect(firstSnap.css).toContain(':host');

    // get_canvas strips large snapshot HTML/CSS so LLM tool calls stay lean.
    const canvasRes = (await client.callTool({
      name: 'get_canvas',
      arguments: { doc: 'sb', rootId: boardId, detail: 'full' },
    })) as { isError?: boolean; content: Array<{ text: string }> };
    expect(canvasRes.isError).not.toBe(true);
    const canvasText = canvasRes.content[0]!.text;
    expect(canvasText).toContain('components-button--primary');
    expect(canvasText).not.toContain('Deploy Now</button>');

    // 4. update_nodes changing args re-captures a new snapshot asset.
    const updated = (await client.callTool({
      name: 'update_nodes',
      arguments: {
        doc: 'sb',
        updates: [{ id: btnId, storybook: { args: { label: 'Delete Account', variant: 'danger' } } }],
      },
    })) as { isError?: boolean; content: Array<{ text: string }> };
    expect(updated.isError).not.toBe(true);
    const secondSnap = server.rooms.get('sb').doc.getNode(btnId)!.storybook!.snapshot!;
    expect(secondSnap.src).not.toBe(firstSnap.src);

    // 5. get_screenshot renders the Storybook snapshot cleanly onto the artboard.
    const shot = (await client.callTool({
      name: 'get_screenshot',
      arguments: { doc: 'sb', id: boardId },
    })) as { isError?: boolean; content: Array<{ type: string; data?: string }> };
    expect(shot.isError).not.toBe(true);
    const png = Buffer.from(shot.content.find((c) => c.type === 'image')!.data!, 'base64');
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    expect(png.length).toBeGreaterThan(2_000);
  }, 30_000);

  it('proxies Interact-mode /storybook/embed/<base>/iframe.html and relative assets on Weft origin', async () => {
    const encoded = encodeStorybookProxyBase(sb.url);
    const embedRes = await fetch(
      `${server.httpUrl}/storybook/embed/${encoded}/iframe.html?id=components-button--primary&viewMode=story&weft_bleed=8&weft_fill=1&args=label:Ship+it;variant:danger`,
    );
    expect(embedRes.status).toBe(200);
    expect(embedRes.headers.get('x-frame-options')).toBeNull();
    const html = await embedRes.text();
    expect(html).toContain('data-weft-embed');
    expect(html).toContain('overflow: hidden !important');
    expect(html).toContain('padding: 8px !important');
    expect(html).toContain('#storybook-root > * { width: 100% !important');
    expect(html).toContain('>Ship it</button>');

    const idxRes = await fetch(`${server.httpUrl}/storybook/embed/${encoded}/index.json`);
    expect(idxRes.status).toBe(200);
    const idxJson = (await idxRes.json()) as { entries: Record<string, unknown> };
    expect(idxJson.entries['components-button--primary']).toBeTruthy();

    const badRes = await fetch(`${server.httpUrl}/storybook/embed/not-valid-base/iframe.html`);
    expect(badRes.status).toBe(400);
  });

  it('serializes async Web Component Shadow DOM + adoptedStyleSheets and prunes inactive/unused theme vars', async () => {
    const res = await fetch(`${server.httpUrl}/storybook/render`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: sb.url, storyId: 'components-wctag--default', args: { label: 'Carbon Tag' } }),
    });
    expect(res.status).toBe(200);
    const data = (await res.json()) as { snapshot: { width: number; height: number; html?: string; css?: string } };
    // Waited for async custom element upgrade & unwrapped #root-inner so box is tight (not 380x1).
    expect(data.snapshot.height).toBeGreaterThanOrEqual(16);
    expect(data.snapshot.width).toBeLessThan(200);
    // Serialized nested Declarative Shadow DOM with adoptedStyleSheets.
    expect(data.snapshot.html).toContain('<template shadowrootmode="open">');
    expect(data.snapshot.html).toContain('var(--cds-tag-bg)');
    expect(data.snapshot.html).toContain('<slot></slot>');
    expect(data.snapshot.html).toContain('Carbon Tag');
    // Kept active theme vars referenced by nested Shadow DOM, pruned inactive g90 theme & unused vars!
    expect(data.snapshot.css).toContain('--cds-tag-bg: #d0e2ff');
    expect(data.snapshot.css).not.toContain('--cds-unused-token');
    expect(data.snapshot.css).not.toContain('--cds-g90-only');
  }, 20_000);

  it('warns on undeclared Storybook args, suggests closest storyId, and catches modal-inert fill in test_flow', async () => {
    // 1. Fuzzy storyId matching (e.g. hyphen drift progress-bar -> progressbar).
    expect(
      suggestStoryIds('components-progress-bar--determinate', [
        { id: 'components-button--default' },
        { id: 'components-progressbar--determinate' },
        { id: 'components-tag--operational' },
      ]),
    ).toEqual(['components-progressbar--determinate']);

    const missing = (await client.callTool({
      name: 'storybook_components',
      arguments: { doc: 'sb', storyId: 'components-buton--primary' },
    })) as { isError?: boolean; content: Array<{ text: string }> };
    expect(missing.isError).toBe(true);
    expect(missing.content[0]!.text).toContain('Did you mean: components-button--primary');

    // 2. Unknown Storybook arg produces a clear warning listing declared args.
    const created = (await client.callTool({
      name: 'create_nodes',
      arguments: {
        doc: 'sb',
        nodes: [
          {
            type: 'frame',
            name: 'Arg Warning Board',
            frame: { x: 600, y: 0, width: 480, height: 320, heightMode: 'hug' },
            children: [
              {
                type: 'frame',
                name: 'Button',
                storybook: {
                  storyId: 'components-button--primary',
                  args: { label: 'Ok', bogusProp: 'nope' },
                },
              },
              {
                type: 'frame',
                tag: 'button',
                name: 'Open modal',
                attributes: { commandfor: 'm-dlg', command: 'show-modal' },
                children: [{ type: 'text', tag: 'span', text: 'Open modal' }],
              },
              {
                type: 'frame',
                tag: 'input',
                name: 'Outside field',
                attributes: { 'aria-label': 'Outside field' },
              },
              {
                type: 'frame',
                tag: 'dialog',
                name: 'Modal',
                attributes: { id: 'm-dlg' },
                children: [{ type: 'text', tag: 'p', text: 'Hello modal' }],
              },
            ],
          },
        ],
      },
    })) as { isError?: boolean; content: Array<{ text: string }> };
    expect(created.isError).not.toBe(true);
    const createdJson = JSON.parse(created.content[0]!.text) as { created: Array<{ id: string }>; warnings?: string[] };
    expect(createdJson.warnings?.some((w) => w.includes('unknown arg "bogusProp"') && w.includes('Declared args:'))).toBe(true);

    // 3. test_flow fails immediately with a clear message when filling an input outside an open modal dialog.
    const flowRes = (await client.callTool({
      name: 'test_flow',
      arguments: {
        doc: 'sb',
        id: createdJson.created[0]!.id,
        steps: [
          { action: 'click', target: { role: 'button', name: 'Open modal' } },
          { action: 'fill', target: { label: 'Outside field' }, value: 'blocked' },
        ],
      },
    })) as { isError?: boolean; content: Array<{ text: string }> };
    expect(flowRes.isError).not.toBe(true);
    const flowJson = JSON.parse(flowRes.content[0]!.text) as { passed: boolean; failedAt?: string };
    expect(flowJson.passed).toBe(false);
    expect(flowJson.failedAt).toContain('is inert while modal dialog #m-dlg is open');
  }, 20_000);

  it('extracts Storybook slots (data-weft-slot, Web Component <slot>, shadcn data-slot) and renders slotted children via MCP', async () => {
    // 1. Explicit data-weft-slot ("children" + "footer")
    const inspected = (await client.callTool({
      name: 'storybook_components',
      arguments: { doc: 'sb', storyId: 'components-card--default' },
    })) as { content: Array<{ text: string }> };
    const cardMeta = JSON.parse(inspected.content[0]!.text) as { story: { slots?: string[] } };
    expect(cardMeta.story.slots).toEqual(['children', 'footer']);

    // 2. Web Component container Shadow DOM <slot> + named <slot name="tile-actions"> (normalized to tileActions + slot="tile-actions" forwarding!)
    const wcRes = await fetch(`${server.httpUrl}/storybook/render`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: sb.url, storyId: 'components-wctile--default', args: {} }),
    });
    const wcData = (await wcRes.json()) as { snapshot: { slots?: string[]; html?: string } };
    expect(wcData.snapshot.slots).toEqual(['children', 'tileActions']);
    expect(wcData.snapshot.html).toContain('<slot><p>Default tile body</p></slot>');
    expect(wcData.snapshot.html).toContain('<slot name="tileActions" slot="tile-actions"><span slot="tile-actions">Default action</span></slot>');

    // 3. Shadcn data-slot auto-detection (header, children, footer)
    const shadcnRes = await fetch(`${server.httpUrl}/storybook/render`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: sb.url, storyId: 'components-shadcncard--default', args: {} }),
    });
    const shadcnData = (await shadcnRes.json()) as { snapshot: { slots?: string[]; html?: string } };
    expect(shadcnData.snapshot.slots).toEqual(['header', 'children', 'footer']);
    expect(shadcnData.snapshot.html).toContain('<slot name="header">Header fallback</slot>');
    expect(shadcnData.snapshot.html).toContain('<slot>Body fallback</slot>');
    expect(shadcnData.snapshot.html).toContain('<slot name="footer">Footer fallback</slot>');

    // 4. Create a slotted Storybook Card with children in BOTH slots in a single create_nodes call + verify export & screenshot!
    const created = (await client.callTool({
      name: 'create_nodes',
      arguments: {
        doc: 'sb',
        nodes: [
          {
            type: 'frame',
            name: 'Slotted Board',
            frame: { x: 1200, y: 0, width: 420, height: 320, heightMode: 'hug' },
            styles: { padding: '20px', backgroundColor: '#f8fafc' },
            children: [
              {
                type: 'frame',
                name: 'Card',
                storybook: { storyId: 'components-card--default', title: 'Components/Card', args: {} },
                children: [
                  { type: 'text', tag: 'p', name: 'Body', text: 'Real Weft layer inside body slot' },
                  { type: 'text', tag: 'button', name: 'CTA', text: 'Upgrade now', slot: 'footer' },
                ],
              },
            ],
          },
        ],
      },
    })) as { isError?: boolean; content: Array<{ text: string }> };
    expect(created.isError).not.toBe(true);
    const { created: [boardCreated] } = JSON.parse(created.content[0]!.text) as { created: Array<{ id: string }> };

    // get_canvas reports the Storybook slots alongside the real children.
    const canvas = (await client.callTool({
      name: 'get_canvas',
      arguments: { doc: 'sb', rootId: boardCreated!.id },
    })) as { content: Array<{ text: string }> };
    const canvasJson = JSON.parse(canvas.content[0]!.text) as {
      nodes: Array<{ children: Array<{ storybook: { slots: string[] }; children: Array<{ text?: string; slot?: string }> }> }>;
    };
    expect(canvasJson.nodes[0]!.children[0]!.storybook.slots).toEqual(['children', 'footer']);
    expect(canvasJson.nodes[0]!.children[0]!.children.map((c) => [c.text, c.slot])).toEqual([
      ['Real Weft layer inside body slot', undefined],
      ['Upgrade now', 'footer'],
    ]);

    // export_html projects the slotted children in light DOM right after the Declarative Shadow DOM template.
    const exported = (await client.callTool({
      name: 'export_html',
      arguments: { doc: 'sb', id: boardCreated!.id },
    })) as { content: Array<{ text: string }> };
    const html = exported.content[0]!.text;
    expect(html).toContain('Real Weft layer inside body slot');
    expect(html).toContain('slot="footer"');
    expect(html).toContain('Upgrade now');

    // get_screenshot renders the projected children inside the Storybook card cleanly.
    const shot = (await client.callTool({
      name: 'get_screenshot',
      arguments: { doc: 'sb', id: boardCreated!.id },
    })) as { content: Array<{ type: string; data?: string }> };
    expect(shot.content.some((c) => c.type === 'image' && (c.data?.length ?? 0) > 1000)).toBe(true);

    // Comma-separated multi-term query returns matches for all requested components in one call (without noisy tags).
    const multi = (await client.callTool({
      name: 'storybook_components',
      arguments: { doc: 'sb', query: 'Button, Card' },
    })) as { content: Array<{ text: string }> };
    const multiJson = JSON.parse(multi.content[0]!.text) as { stories: Array<{ id: string; tags?: unknown }> };
    expect(multiJson.stories.map((s) => s.id)).toEqual(
      expect.arrayContaining(['components-button--primary', 'components-card--default', 'components-shadcncard--default']),
    );
    expect(multiJson.stories.every((s) => s.tags === undefined)).toBe(true);
  }, 30_000);

  it('groups large Storybook indexes (> 60 stories) by component with defaultStoryId on bare browse', async () => {
    const entries: Record<string, { id: string; title: string; name: string; type: string; tags: string[] }> = {};
    for (let i = 1; i <= 35; i++) {
      entries[`components-widget${i}--secondary`] = { id: `components-widget${i}--secondary`, title: `Components/Widget${i}`, name: 'Secondary', type: 'story', tags: ['dev'] };
      entries[`components-widget${i}--default`] = { id: `components-widget${i}--default`, title: `Components/Widget${i}`, name: 'Default', type: 'story', tags: ['dev'] };
    }
    const bigSrv = createServer((req, res) => {
      if (req.url === '/index.json') {
        res.writeHead(200, { 'content-type': 'application/json' });
        return void res.end(JSON.stringify({ v: 5, entries }));
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => bigSrv.listen(0, '127.0.0.1', r));
    const bigUrl = `http://127.0.0.1:${(bigSrv.address() as AddressInfo).port}`;
    try {
      const res = (await client.callTool({
        name: 'storybook_components',
        arguments: { doc: 'sb-big', url: bigUrl },
      })) as { content: Array<{ text: string }> };
      const data = JSON.parse(res.content[0]!.text) as {
        total: number;
        componentCount: number;
        components: Array<{ title: string; defaultStoryId: string; stories: number }>;
        stories?: unknown;
      };
      expect(data.total).toBe(70);
      expect(data.componentCount).toBe(35);
      expect(data.stories).toBeUndefined();
      expect(data.components[0]).toEqual({ title: 'Components/Widget1', defaultStoryId: 'components-widget1--default', stories: 2 });
      expect(data.components.find((c) => c.title === 'Components/Widget35')).toEqual({
        title: 'Components/Widget35',
        defaultStoryId: 'components-widget35--default',
        stories: 2,
      });
    } finally {
      await new Promise<void>((r) => bigSrv.close(() => r()));
    }
  });
});
