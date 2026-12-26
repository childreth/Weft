import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { GridDocument, textRoleStyles } from '@weft/core';
import { startGridServer, type GridServer } from './server';

let server: GridServer;
let client: Client;
const dataDir = mkdtempSync(join(tmpdir(), 'weft-test-'));

async function call<T = any>(name: string, args: Record<string, unknown> = {}): Promise<{ data: T; isError: boolean; text: string }> {
  const res = (await client.callTool({ name, arguments: args })) as { content: Array<{ text: string }>; isError?: boolean };
  const text = res.content[0]!.text;
  let data: T;
  try {
    data = JSON.parse(text);
  } catch {
    data = text as T;
  }
  return { data, isError: !!res.isError, text };
}

function until(check: () => boolean, ms = 3000): Promise<void> {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      if (check()) return resolve();
      if (Date.now() - start > ms) return reject(new Error('timed out'));
      setTimeout(tick, 20);
    };
    tick();
  });
}

beforeAll(async () => {
  server = await startGridServer({ port: 0, dataDir });
  client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.httpUrl}/mcp`)));
});

afterAll(async () => {
  await client.close();
  await server.close();
});

describe('MCP tools', () => {
  it('lists the tool set with instructions', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(
      [
        'align_nodes', 'create_nodes', 'delete_nodes', 'distribute_nodes', 'duplicate_node', 'get_canvas', 'get_layout', 'get_screenshot',
        'get_selection', 'list_tokens', 'move_node', 'read_skill', 'select_nodes', 'undo_agent_change', 'update_nodes', 'export_html', 'export_code', 'import_file',
        'search_fonts', 'add_fonts', 'remove_fonts', 'search_icons', 'set_tokens', 'storybook_components', 'test_flow', 'import_image', 'import_model',
      ].sort(),
    );
    expect(client.getInstructions()).toContain('real HTML + CSS');
    const create = tools.find((t) => t.name === 'create_nodes')!;
    expect(JSON.stringify(create.inputSchema)).toContain('children');
    // Styles are described by what isn't supported, not by listing every property.
    const styles = JSON.stringify(create.inputSchema).match(/Standard CSS properties[^"]*/)![0];
    expect(styles).toContain('Not supported: background, font, animation');
    expect(styles.length).toBeLessThan(400);
  });

  it('serves the design skill as a tool and as resources, with schema lists filled in', async () => {
    const skill = await call('read_skill');
    expect(skill.text).toContain('# Designing in Weft');
    expect(skill.text).toContain('marginTop');
    expect(skill.text).toMatch(/- Border: border, .*borderTopLeftRadius/);
    expect(skill.text).toContain('`float` (use flex or grid)');
    expect(skill.text).not.toMatch(/\{\{\w+\}\}/);
    // No path is the whole guide, so agents can't stop at the overview.
    expect(skill.text).toContain('# Style and taste');
    expect(skill.text).toContain('# Checking your work');
    const layout = (await call('read_skill', { path: 'layout.md' })).text;
    expect(layout).toContain('# Layout recipes');
    expect(layout).not.toContain('# Designing in Weft');
    const bad = await call('read_skill', { path: '../server.ts' });
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain('Available: SKILL.md');
    const { resources } = await client.listResources();
    expect(resources.map((r) => r.uri)).toContain('weft://skill/style.md');
    const read = await client.readResource({ uri: 'weft://skill/verify.md' });
    expect((read.contents[0] as { text: string }).text).toContain('# Checking your work');
  });

  it('screenshots an artboard or a node with no editor open, at another width too', async () => {
    const room = server.rooms.get('shot');
    const [page] = room.doc.getTree();
    const features = page!.children.find((c) => c.name === 'Features')!;
    type Shot = { content: Array<{ type: string; data?: string; mimeType?: string; text?: string }> };
    const png = (r: Shot) => Buffer.from(r.content.find((c) => c.type === 'image')!.data!, 'base64');
    const info = (r: Shot) => JSON.parse(r.content.find((c) => c.type === 'text')!.text!);

    const full = (await client.callTool({ name: 'get_screenshot', arguments: { doc: 'shot' } })) as Shot;
    expect(png(full).subarray(1, 4).toString()).toBe('PNG');
    expect(info(full)).toMatchObject({ id: page!.id, renderWidth: page!.frame!.width, size: { width: page!.frame!.width } });
    expect(info(full).boxes.map((b: { name: string }) => b.name)).toContain('Features');

    const mobile = (await client.callTool({ name: 'get_screenshot', arguments: { doc: 'shot', width: 390 } })) as Shot;
    expect(info(mobile).size.width).toBe(390);
    expect(info(mobile).size.height).toBeGreaterThan(info(full).size.height);

    const node = (await client.callTool({ name: 'get_screenshot', arguments: { doc: 'shot', id: features.id, depth: 1 } })) as Shot;
    expect(info(node).boxes[0]).toMatchObject({ id: features.id, x: 0, y: 0 });
    expect(info(node).boxes.every((b: { depth: number }) => b.depth <= 1)).toBe(true);

    const withGrid = (await client.callTool({ name: 'get_screenshot', arguments: { doc: 'shot', id: features.id, depth: 1, grid: true } })) as Shot;
    expect(png(withGrid).subarray(1, 4).toString()).toBe('PNG');
    expect(png(withGrid).equals(png(node))).toBe(false);
    expect(info(withGrid).boxes).toEqual(info(node).boxes);

    const boxesOnly = (await client.callTool({ name: 'get_screenshot', arguments: { doc: 'shot', id: features.id, image: false } })) as Shot;
    expect(boxesOnly.content.map((c) => c.type)).toEqual(['text']);
    expect(info(boxesOnly).boxes[0]).toMatchObject({ id: features.id });

    expect((await call('get_screenshot', { doc: 'shot', id: 'nope' })).text).toContain('not found');
  });

  it('refuses unknown argument keys and names the one meant', async () => {
    const before = server.rooms.get('strict').doc.getChildren(null).length;
    const create = await call('create_nodes', { doc: 'strict', parent: 'f_x', nodes: [{ type: 'text', text: 'Hi' }] });
    expect(create.isError).toBe(true);
    expect(create.text).toContain('"parent" (did you mean "parentId"?)');
    // Nothing was made at the top level instead.
    expect(server.rooms.get('strict').doc.getChildren(null).length).toBe(before);
    expect((await call('get_canvas', { doc: 'strict', id: 'f_x' })).text).toContain('did you mean "rootId"');
    // Nested objects too: a node spec and an update.
    expect((await call('create_nodes', { doc: 'strict', nodes: [{ type: 'text', text: 'Hi', stlyes: {} }] })).text).toContain('did you mean "styles"');
    expect((await call('update_nodes', { doc: 'strict', updates: [{ id: 'f_x', children: null }] })).text).toContain('Unknown key "children"');
    // Breakpoints written inside styles: the refusal says where they go.
    const nested = await call('update_nodes', { doc: 'strict', updates: [{ id: 'f_x', styles: { breakpoints: { mobile: { gridTemplateColumns: '1fr 1fr' } } } }] });
    expect(nested.isError).toBe(true);
    expect(nested.text).toContain('Breakpoint and state overrides go beside styles');
    expect((await call('create_nodes', { doc: 'strict', nodes: [{ type: 'frame', styles: { states: { hover: { color: 'red' } } } }] })).text).toContain('go beside styles');
  });

  it('warns when a text style set on a container reaches no text', async () => {
    const d = server.rooms.get('inherit').doc;
    const board = d.createNode({ type: 'frame', name: 'Board', frame: { x: 0, y: 0, width: 400, height: 300 } });
    const list = d.createNode({ type: 'frame', tag: 'ul', name: 'Spell slots', parentId: board });
    const labels = ['1st', '2nd'].map((t) => {
      const li = d.createNode({ type: 'frame', tag: 'li', parentId: list });
      return d.createNode({ type: 'text', tag: 'span', parentId: li, text: t, styles: { fontSize: 'var(--font-size-body-sm)' } });
    });
    const res = await call('update_nodes', { doc: 'inherit', updates: [{ id: list, styles: { fontSize: '18px', color: 'var(--color-primary)' } }] });
    expect(res.data.warnings).toHaveLength(1);
    expect(res.data.warnings[0]).toContain('its fontSize reaches no text');
    expect(res.data.warnings[0]).toContain(labels.join(', '));
    // Text that follows the parent (a relative size, or none of its own) gets the change: no warning.
    d.updateNode(labels[0]!, { styles: { fontSize: '0.9em' } });
    expect((await call('update_nodes', { doc: 'inherit', updates: [{ id: list, styles: { fontSize: '20px' } }] })).data.warnings).toBeUndefined();
    // Setting it on the text itself is the fix.
    expect((await call('update_nodes', { doc: 'inherit', updates: labels.map((id) => ({ id, styles: { fontSize: 'var(--font-size-h4)' } })) })).data.warnings).toBeUndefined();
  });

  it('tests a flow through an artboard: dialogs, details, fields, links to other artboards', async () => {
    const room = server.rooms.get('flow');
    const d = room.doc;
    const sheet = d.createNode({ type: 'frame', name: 'Sheet', frame: { x: 0, y: 3000, width: 600, height: 500, heightMode: 'hug' }, styles: { display: 'flex', flexDirection: 'column', gap: '12px', padding: '24px' } });
    d.createNode({ type: 'frame', name: 'Spells', frame: { x: 700, y: 3000, width: 600, height: 400 } });
    const spells = d.getChildren(null).find((n) => n.name === 'Spells')!.id;
    d.createNode({ type: 'text', tag: 'h2', parentId: spells, text: 'Spellbook' });
    d.createNode({ type: 'text', tag: 'button', parentId: sheet, text: 'Rest', attributes: { commandfor: 'rest', command: 'show-modal' } });
    const dialog = d.createNode({ type: 'frame', tag: 'dialog', name: 'Rest dialog', parentId: sheet, attributes: { id: 'rest', 'aria-label': 'Take a rest' } });
    d.createNode({ type: 'text', tag: 'p', parentId: dialog, text: 'Short or long rest?' });
    d.createNode({ type: 'text', tag: 'button', parentId: dialog, text: 'Done', attributes: { commandfor: 'rest', command: 'close' } });
    const details = d.createNode({ type: 'frame', tag: 'details', parentId: sheet });
    d.createNode({ type: 'text', tag: 'summary', parentId: details, text: 'Inventory' });
    d.createNode({ type: 'text', tag: 'p', parentId: details, text: 'Rope, 50 ft' });
    const label = d.createNode({ type: 'frame', tag: 'label', parentId: sheet });
    d.createNode({ type: 'text', tag: 'span', parentId: label, text: 'Character name' });
    d.createNode({ type: 'frame', tag: 'input', parentId: label, attributes: { type: 'text' } });
    d.createNode({ type: 'text', tag: 'a', parentId: sheet, text: 'Spells', attributes: { href: '#spells' } });

    const run = async (steps: unknown[], extra: Record<string, unknown> = {}) => {
      const res = (await client.callTool({ name: 'test_flow', arguments: { doc: 'flow', id: sheet, steps, ...extra } })) as {
        content: Array<{ type: string; text?: string; data?: string }>;
        isError?: boolean;
      };
      return { res, info: res.isError ? null : JSON.parse(res.content[0]!.text!) };
    };

    const { res, info } = await run([
      { action: 'expect', target: { role: 'dialog' }, state: 'closed' },
      { action: 'click', target: { role: 'button', name: 'Rest' } },
      { action: 'expect', target: { role: 'dialog', name: 'Take a rest' }, state: 'open', text: 'long rest', screenshot: true },
      { action: 'press', key: 'Escape' },
      { action: 'expect', target: { id: dialog }, state: 'closed' },
      { action: 'expect', target: { role: 'button', name: 'Rest' }, state: 'focused' },
      { action: 'expect', target: { text: 'Rope' }, state: 'hidden' },
      { action: 'click', target: { text: 'Inventory' } },
      { action: 'expect', target: { text: 'Rope' }, state: 'visible' },
      { action: 'fill', target: { label: 'Character name' }, text: 'Thorn' },
      { action: 'expect', target: { role: 'textbox', name: 'Character name' }, value: 'Thorn' },
      { action: 'click', target: { role: 'link', name: 'Spells' } },
      { action: 'expect', target: { role: 'heading', name: 'Spellbook' }, state: 'visible' },
    ]);
    expect(info.failedAt).toBeUndefined();
    expect(info.passed).toBe(true);
    expect(info.steps[11].note).toContain('Went to artboard "Spells"');
    expect(info.endedOn).toEqual({ id: spells, name: 'Spells' });
    expect(info.snapshot).toContain('heading "Spellbook"');
    expect(res.content.filter((c) => c.type === 'image')).toHaveLength(1);

    // A failure stops the flow, says why and where, and lists what didn't run.
    const failing = await run([
      { action: 'click', target: { role: 'button', name: 'Done' } },
      { action: 'expect', target: { role: 'dialog' }, state: 'open' },
    ]);
    expect(failing.info.passed).toBe(false);
    expect(failing.info.failedAt).toContain('is hidden');
    expect(failing.info.skipped).toHaveLength(1);
    expect(failing.info.snapshot).toContain('button "Rest"');
    const wrong = await run([{ action: 'expect', target: { role: 'button', name: 'Rest' }, state: 'disabled' }]);
    expect(wrong.info.failedAt).toContain('is enabled');

    // Bad steps are refused before anything runs.
    const bad = await run([{ action: 'click' }, { action: 'fill', target: { label: 'x' } }]);
    expect(bad.res.isError).toBe(true);
    expect(bad.res.content[0]!.text).toContain('steps[0] (click): needs a target');
    expect(bad.res.content[0]!.text).toContain('steps[1] (fill): needs text');
    // The two flows that fail on purpose each wait out their step's time limit.
  }, 30_000);

  it('flags clipped or spilling content, not glyphs past a tight line height', async () => {
    const room = server.rooms.get('shot-overflow');
    const board = room.doc.createNode({ type: 'frame', name: 'Board', frame: { x: 0, y: 2000, width: 400, height: 600 }, styles: { display: 'flex', flexDirection: 'column', gap: '24px' } });
    const text = (styles: Record<string, string>) =>
      room.doc.createNode({ type: 'text', tag: 'p', parentId: board, text: 'Ember Pumpkin Spice Roast Chicken, slow roasted', styles });
    const heading = text({ fontSize: '64px', lineHeight: '0.85', fontFamily: 'serif', margin: '0' });
    // Three lines of text in a box one line tall.
    const spill = text({ width: '120px', height: '20px', margin: '0' });
    const clipped = text({ width: '120px', height: '20px', margin: '0', overflow: 'hidden' });
    const res = (await client.callTool({ name: 'get_screenshot', arguments: { doc: 'shot-overflow', id: board, depth: 1 } })) as {
      content: Array<{ type: string; text?: string }>;
    };
    const boxes = JSON.parse(res.content.find((c) => c.type === 'text')!.text!) as { boxes: Array<{ id: string; overflows?: boolean }> };
    const flagged = (id: string) => !!boxes.boxes.find((b) => b.id === id)!.overflows;
    expect([flagged(heading), flagged(spill), flagged(clipped)]).toEqual([false, true, true]);
  });

  it('never lets a render reach the network', async () => {
    let hits = 0;
    const { createServer } = await import('node:http');
    const bait = createServer((_req, res) => (hits++, res.end('x')));
    await new Promise<void>((r) => bait.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${(bait.address() as { port: number }).port}/pixel.png`;
    const room = server.rooms.get('shot-net');
    const [page] = room.doc.getTree();
    // Commands refuse remote sources; a document synced before that rule could still hold one.
    const img = room.doc.createNode({ type: 'frame', tag: 'img', parentId: page!.id, attributes: { alt: 'x' } });
    (room.ydoc.getMap('nodes').get(img) as Y.Map<Y.Map<string>>).get('attributes')!.set('src', url);
    room.doc.createNode({ type: 'text', tag: 'a', parentId: page!.id, text: 'link', attributes: { href: url } });
    const res = (await client.callTool({ name: 'get_screenshot', arguments: { doc: 'shot-net' } })) as { isError?: boolean };
    expect(res.isError).toBeFalsy();
    expect(hits).toBe(0);
    bait.close();
  });

  it('stores images by content, serves them, and renders them in screenshots', async () => {
    const png = testPng(40, 20);
    const upload = (body: Uint8Array, name?: string) =>
      fetch(`${server.httpUrl}/assets${name ? `?name=${name}` : ''}`, { method: 'POST', body, headers: { origin: 'http://localhost:5173' } });
    const res = await upload(png);
    expect(res.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
    const stored = (await res.json()) as { name: string; type: string };
    expect(stored).toMatchObject({ name: expect.stringMatching(/^[0-9a-f]{64}\.png$/), type: 'image/png', bytes: png.length });
    expect(((await (await upload(png)).json()) as { name: string }).name).toBe(stored.name);
    expect(await (await upload(new TextEncoder().encode('<svg/>'))).json()).toEqual({ error: expect.stringMatching(/Not a supported image/) });
    expect((await upload(png, `${'b'.repeat(64)}.png`)).status).toBe(400);
    expect((await fetch(`${server.httpUrl}/assets`, { method: 'POST', body: png, headers: { origin: 'https://evil.example' } })).status).toBe(403);

    const served = await fetch(`${server.httpUrl}/assets/${stored.name}`);
    expect(served.headers.get('content-type')).toBe('image/png');
    expect(served.headers.get('cache-control')).toContain('immutable');
    expect(Buffer.from(await served.arrayBuffer()).equals(Buffer.from(png))).toBe(true);
    expect((await fetch(`${server.httpUrl}/assets/../remote.json`)).status).toBe(404);

    // A saved file carries its images; importing stores them (checked against their names).
    const source = new GridDocument();
    const board = source.createNode({ type: 'frame', name: 'Photo', frame: { x: 0, y: 0, width: 200, height: 100 } });
    const other = testPng(8, 8, 1);
    const otherName = `${createHash('sha256').update(other).digest('hex')}.png`;
    source.createNode({ type: 'frame', tag: 'img', parentId: board, attributes: { src: `asset:${otherName}`, alt: 'A test pattern' } });
    const json = JSON.stringify({ ...source.toSnapshot(), assets: { [otherName]: Buffer.from(other).toString('base64') } });
    const imported = await call('import_file', { doc: 'img-shot', json });
    const [artboard] = imported.data.created as string[];
    expect((await fetch(`${server.httpUrl}/assets/${otherName}`)).status).toBe(200);
    const lying = JSON.stringify({ ...source.toSnapshot(), assets: { [otherName]: Buffer.from(png).toString('base64') } });
    expect((await call('import_file', { doc: 'img-shot', json: lying })).text).toMatch(/doesn't match its content/);

    // The renderer answers image requests from the store: the img lays out at the file's size.
    const room = server.rooms.get('img-shot');
    room.doc.createNode({ type: 'frame', tag: 'img', name: 'Upload', parentId: artboard!, attributes: { src: `asset:${stored.name}`, alt: 'Upload' } });
    const shot = await call('get_screenshot', { doc: 'img-shot', id: artboard, image: false });
    const boxes = shot.data.boxes as { name: string; width: number; height: number }[];
    expect(boxes.find((b) => b.name === 'Upload')).toMatchObject({ width: 40, height: 20 });
    expect(boxes.find((b) => b.name === 'Img')).toMatchObject({ width: 8, height: 8 });
  });

  it('import_image refuses to fetch from this machine, such as the server\'s own routes', async () => {
    const own = await call('import_image', { url: `${server.httpUrl}/health` });
    expect(own.isError).toBe(true);
    expect(own.text).toContain('private network');
  });

  it('takes a desktop override from an agent and renders it only above tablet width', async () => {
    const made = await call('create_nodes', {
      doc: 'desktop-bp',
      nodes: [{ type: 'frame', tag: 'main', name: 'Wide', frame: { width: 1200 }, children: [{ type: 'frame', name: 'Bar', styles: { height: '10px' }, breakpoints: { desktop: { height: '40px' } } }] }],
    });
    expect(made.isError).toBe(false);
    const room = server.rooms.get('desktop-bp');
    const wide = room.doc.getChildren(null).find((n) => n.name === 'Wide')!;
    const barHeight = async (width?: number) => {
      const shot = await call('get_screenshot', { doc: 'desktop-bp', id: wide.id, image: false, ...(width && { width }) });
      return (shot.data.boxes as { name: string; height: number }[]).find((b) => b.name === 'Bar')!.height;
    };
    expect(await barHeight()).toBe(40);
    expect(await barHeight(1025)).toBe(40);
    expect(await barHeight(1024)).toBe(10);
    expect(await barHeight(390)).toBe(10);
    expect(client.getInstructions()).toContain('"desktop" applies at > 1024px; "tablet" applies at ≤ 1024px; "mobile" applies at ≤ 600px');
    expect((await call('read_skill', { path: 'SKILL.md' })).text).toContain('`desktop` (> 1024px), `tablet` (≤ 1024px), `mobile` (≤ 600px)');
  });

  it('turns the rows a design already repeats into instances, where they stand', async () => {
    const row = (name: string, status: string, extra: Record<string, unknown> = {}) => ({
      tag: 'li',
      name,
      styles: { display: 'grid', padding: '8px' },
      children: [
        { tag: 'span', name: 'Name', text: name },
        { tag: 'span', name: 'Status', text: status },
      ],
      ...extra,
    });
    const made = await call('create_nodes', {
      doc: 'convert',
      nodes: [
        {
          tag: 'main',
          name: 'Tracker',
          frame: { width: 600 },
          children: [
            {
              tag: 'ul',
              name: 'Order',
              children: [row('Vex', 'Ready'), row('Goblin Boss', 'Acting now', { styles: { display: 'grid', padding: '8px', backgroundColor: 'var(--color-primary-container)' } }), row('Wolf', 'Ready'), row('Thora', 'Dying')],
            },
          ],
        },
      ],
    });
    type Made = { id: string; children: Made[] };
    const page = (made.data.created as Made[])[0]!;
    const list = page.children[0]!;
    const [vex, boss, wolf, thora] = list.children;
    const doc = server.rooms.get('convert').doc;
    const html = async () => (await call('export_html', { doc: 'convert', id: page.id })).text;
    expect(await html()).toContain('>Acting now</span>');
    const before = (await html()).replace(/ data-gf-(id|src)="[^"]*"/g, '');

    // One call: mark a row, bind its text, convert the others by the component's name. Nothing deleted, recreated or moved.
    // "type" is what get_canvas shows on every node, and models copy it into updates: it's taken when it matches.
    const converted = await call('update_nodes', {
      doc: 'convert',
      updates: [
        { id: vex!.id, type: 'frame', component: true, name: 'Initiative row' },
        { id: vex!.children[0]!.id, type: 'text', bind: { text: 'name' } },
        { id: vex!.children[1]!.id, bind: { text: 'status' } },
        ...[boss, wolf, thora].map((r) => ({ id: r!.id, instance: { component: 'Initiative row' } })),
      ],
    });
    expect(converted.isError).toBe(false);
    expect(converted.data.converted).toEqual([
      { id: boss!.id, props: { name: 'Goblin Boss', status: 'Acting now' } },
      { id: wolf!.id, props: { name: 'Wolf' } },
      { id: thora!.id, props: { name: 'Thora', status: 'Dying' } },
    ]);
    expect(converted.data.convertedNote).toBeUndefined();
    expect(doc.getChildren(list.id).map((n) => n.id)).toEqual([vex!.id, boss!.id, wolf!.id, thora!.id]);
    expect(doc.getComponents()).toMatchObject([{ name: 'Initiative row', instances: 3 }]);
    // The page reads the same as before: same elements, text and styles, highlight included.
    expect((await html()).replace(/ data-gf-(id|src)="[^"]*"/g, '')).toBe(before);
    // And an agent reading the canvas sees list rows: an instance shows its component's element, not the div it stores.
    for (const detail of ['full', 'outline']) {
      const read = await call('get_canvas', { doc: 'convert', rootId: list.id, detail });
      expect((read.data.nodes[0].children as Array<{ tag: string }>).map((r) => r.tag)).toEqual(['li', 'li', 'li', 'li']);
    }
    expect(doc.getNode(boss!.id)!.tag).toBe('div');
    // A type that doesn't match is refused, saying what to do instead; nothing in the call applies.
    const retype = await call('update_nodes', { doc: 'convert', updates: [{ id: vex!.children[0]!.id, type: 'frame', name: 'Renamed' }] });
    expect(retype.isError).toBe(true);
    expect(retype.text).toMatch(/updates\[0\]: "[^"]+" is a text layer, and a layer's type can't change/);
    expect(doc.getNode(vex!.children[0]!.id)!.name).not.toBe('Renamed');

    // A layer built differently is refused with the props to pass and the text it holds, and nothing in the call applies.
    const odd = await call('create_nodes', { doc: 'convert', parentId: list.id, nodes: [{ tag: 'li', name: 'Mirelle', children: [{ tag: 'div', name: 'Wrap', children: [{ text: 'Mirelle' }, { text: 'Hidden' }] }] }] });
    const oddId = (odd.data.created as Made[])[0]!.id;
    const refused = await call('update_nodes', { doc: 'convert', updates: [{ id: oddId, instance: { component: 'Initiative row' } }] });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain(`"Mirelle" (${oddId}) isn't built like "Initiative row", so nothing in it supplies name, status`);
    expect(refused.text).toContain('Pass them in instance.props (its text that found no prop: "Mirelle", "Hidden")');
    expect(doc.getDescendantIds(oddId)).toHaveLength(3);

    // With the props passed it converts, and what didn't carry over is reported.
    const passed = await call('update_nodes', { doc: 'convert', updates: [{ id: oddId, instance: { component: 'Initiative row', props: { name: 'Mirelle' } }, props: { status: 'Hidden' } }] });
    expect(passed.data.converted).toEqual([{ id: oddId, props: { name: 'Mirelle', status: 'Hidden' }, droppedText: 'Mirelle, Hidden', changedLayers: 'Wrap' }]);
    expect(passed.data.convertedNote).toContain('droppedText is text the instance no longer shows');
    expect(await html()).toContain('>Hidden</span>');

    // The component itself can't be one of them, and one undo puts a converted row back.
    expect((await call('update_nodes', { doc: 'convert', updates: [{ id: vex!.id, instance: { component: 'Initiative row' } }] })).text).toContain('leave it out');
    await call('undo_agent_change', { doc: 'convert' });
    expect(doc.getDescendantIds(oddId)).toHaveLength(3);
  });

  it('converts look-alikes that differ by a style, once the style is bound to a prop', async () => {
    const day = (label: string, height: string, color: string) => ({
      name: label,
      styles: { display: 'flex', flexDirection: 'column', gap: '4px' },
      children: [
        { name: 'Bar', styles: { width: '100%', borderRadius: '12px', height, backgroundColor: color } },
        { tag: 'span', name: 'Label', text: label },
      ],
    });
    const made = await call('create_nodes', {
      doc: 'bars',
      nodes: [
        {
          tag: 'main',
          name: 'Week',
          frame: { width: 400 },
          children: [{ name: 'Chart', styles: { display: 'flex', gap: '8px', height: '80px', alignItems: 'end' }, children: [day('M', '4px', 'var(--color-surface-container)'), day('T', '40px', 'var(--color-primary)'), day('W', '53px', 'var(--color-primary)'), day('T', '33px', 'var(--color-tertiary)')] }],
        },
      ],
    });
    type Made = { id: string; children: Made[] };
    const page = (made.data.created as Made[])[0]!;
    const [mon, tue, wed, thu] = page.children[0]!.children;
    const html = async () => (await call('export_html', { doc: 'bars', id: page.id })).text.replace(/ data-gf-(id|src)="[^"]*"/g, '');
    const before = await html();

    // Without the style bound, the bars would all take Monday's: reported, not hidden.
    const unbound = await call('update_nodes', {
      doc: 'bars',
      updates: [{ id: mon!.id, component: true, name: 'Day' }, { id: mon!.children[1]!.id, bind: { text: 'label' } }, { id: tue!.id, instance: { component: 'Day' } }],
    });
    expect(unbound.data.converted).toEqual([{ id: tue!.id, props: { label: 'T' }, changedLayers: 'Bar' }]);
    expect(unbound.data.convertedNote).toContain('bind.styles');
    await call('undo_agent_change', { doc: 'bars' });

    // Bound first, in the same call: each bar keeps its height and color, and the page is unchanged.
    const converted = await call('update_nodes', {
      doc: 'bars',
      updates: [
        { id: mon!.id, component: true, name: 'Day' },
        { id: mon!.children[0]!.id, bind: { styles: { height: 'barHeight', backgroundColor: 'barColor' } } },
        { id: mon!.children[1]!.id, bind: { text: 'label' } },
        ...[tue, wed, thu].map((d) => ({ id: d!.id, instance: { component: 'Day' } })),
      ],
    });
    expect(converted.isError).toBe(false);
    expect(converted.data.converted).toEqual([
      { id: tue!.id, props: { barHeight: '40px', barColor: 'var(--color-primary)', label: 'T' } },
      { id: wed!.id, props: { barHeight: '53px', barColor: 'var(--color-primary)', label: 'W' } },
      { id: thu!.id, props: { barHeight: '33px', barColor: 'var(--color-tertiary)', label: 'T' } },
    ]);
    expect(await html()).toBe(before);
    const canvas = await call('get_canvas', { doc: 'bars', rootId: page.id, detail: 'outline' });
    expect(canvas.data.components).toEqual([
      { id: mon!.id, name: 'Day', props: { barHeight: '4px', barColor: 'var(--color-surface-container)', label: 'M' }, styleProps: { barHeight: ['height'], barColor: ['backgroundColor'] }, instances: 3 },
    ]);
    expect(client.getInstructions()).toContain('"bind": {"styles": {"height": "barHeight"}}');

    // A style prop takes what the style takes.
    const bad = await call('update_nodes', { doc: 'bars', updates: [{ id: wed!.id, props: { barColor: 'url(https://example.com/a.png)' } }] });
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain('Prop "barColor" sets backgroundColor');
    await call('update_nodes', { doc: 'bars', updates: [{ id: wed!.id, props: { barHeight: '60px' } }] });
    expect(await html()).toContain('height: 60px');
  });

  it("reports an attribute converting would add, and carries one bound to a prop", async () => {
    const tab = (label: string, current: boolean) => ({
      tag: 'a',
      name: `${label} tab`,
      styles: { color: current ? 'var(--color-primary)' : 'var(--color-on-surface-variant)' },
      attributes: { href: `#${label.toLowerCase()}`, ...(current && { 'aria-current': 'page' }) },
      children: [{ tag: 'span', name: 'Label', text: label }],
    });
    const made = await call('create_nodes', {
      doc: 'tabs',
      nodes: [{ tag: 'main', name: 'App', frame: { width: 390 }, children: [{ tag: 'nav', name: 'Tab bar', styles: { display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)' }, children: [tab('Week', true), tab('Plan', false), tab('Log', false)] }] }],
    });
    type Made = { id: string; children: Made[] };
    const page = (made.data.created as Made[])[0]!;
    const [week, plan, log] = page.children[0]!.children;
    const setup = [
      { id: week!.id, component: true, name: 'Tab', bind: { styles: { color: 'tabColor' } } },
      { id: week!.children[0]!.id, bind: { text: 'label' } },
    ];

    // Unbound, Plan would also say it's the current page: reported, with the fix.
    const unbound = await call('update_nodes', { doc: 'tabs', updates: [...setup, { id: plan!.id, instance: { component: 'Tab' } }] });
    expect(unbound.data.converted).toEqual([{ id: plan!.id, props: { tabColor: 'var(--color-on-surface-variant)', label: 'Plan' }, addedAttributes: ['aria-current="page"'] }]);
    expect(unbound.data.convertedNote).toContain('bind.attributes');
    await call('undo_agent_change', { doc: 'tabs' });

    const bound = await call('update_nodes', {
      doc: 'tabs',
      updates: [
        { ...setup[0], bind: { styles: { color: 'tabColor' }, attributes: { 'aria-current': 'current' } } },
        setup[1],
        ...[plan, log].map((t) => ({ id: t!.id, instance: { component: 'Tab' } })),
      ],
    });
    expect(bound.isError).toBe(false);
    expect(bound.data.convertedNote).toBeUndefined();
    expect((bound.data.converted as Array<{ props: Record<string, string> }>).map((c) => c.props.current)).toEqual(['', '']);
    const html = (await call('export_html', { doc: 'tabs', id: page.id })).text;
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    const canvas = await call('get_canvas', { doc: 'tabs', rootId: page.id, detail: 'outline' });
    expect((canvas.data.components as Array<Record<string, unknown>>)[0]).toMatchObject({ attributeProps: { current: ['aria-current'] } });

    // Before the fix, converting reported the attribute; the accessibility check says what it means.
    await call('update_nodes', { doc: 'tabs', updates: [{ id: plan!.id, props: { current: 'page' } }] });
    const twice = await call('update_nodes', { doc: 'tabs', updates: [{ id: plan!.id, name: 'Plan tab' }] });
    expect(twice.data.warnings).toEqual([expect.stringMatching(/^Accessibility: 2 layers in one group say aria-current="page" \(Tab, Plan tab\).*set the prop to "page" on the current instance/)]);
    // An edit somewhere else, or a theme on the whole page, isn't told about it.
    expect((await call('update_nodes', { doc: 'tabs', updates: [{ id: page.id, theme: 'dark' }] })).data.warnings).toBeUndefined();
    await call('update_nodes', { doc: 'tabs', updates: [{ id: plan!.id, props: { current: '' } }] });

    // Something new is checked as it's made.
    const made2 = await call('create_nodes', { doc: 'tabs', parentId: page.id, nodes: [{ tag: 'button', name: 'Search', children: [{ tag: 'span', name: 'Icon', text: 'search', styles: { fontFamily: 'var(--font-family-material-symbols-outlined)' }, attributes: { 'aria-hidden': 'true' } }] }] });
    expect(made2.data.warnings).toEqual(expect.arrayContaining([expect.stringContaining('Accessibility: Search: this button has no name')]));

    const unsafe = await call('update_nodes', { doc: 'tabs', updates: [{ id: week!.id, bind: { attributes: { onclick: 'handler' } } }] });
    expect(unsafe.isError).toBe(true);
    expect(unsafe.text).toContain('Event handler attributes are not allowed');

    // Taking a prop away and clearing the instances' values for it, in one call: the values are no prop's any more, and null still clears them.
    const unbind = await call('update_nodes', {
      doc: 'tabs',
      updates: [{ id: week!.id, bind: { attributes: null } }, ...[plan, log].map((t) => ({ id: t!.id, props: { current: null } }))],
    });
    expect(unbind.isError).toBe(false);
    const after = await call('get_canvas', { doc: 'tabs', rootId: plan!.id });
    expect((after.data.nodes as Array<{ instance: { props: Record<string, string> } }>)[0]!.instance.props).not.toHaveProperty('current');
  });

  it('wraps existing layers in new ones with adopt, several places in one call', async () => {
    const card = (name: string) => ({
      tag: 'li',
      name: `Form — ${name}`,
      styles: { display: 'flex', flexDirection: 'column', gap: '2px', padding: '12px' },
      attributes: { role: 'button', tabindex: '0' },
      children: [
        { name: 'Thumbnail', children: [{ tag: 'span', name: 'Thumbnail label', text: name.split(' ')[1]! }] },
        { tag: 'span', name: 'Name', text: name },
        { tag: 'span', name: 'Stats', text: '34 HP' },
      ],
    });
    const made = await call('create_nodes', {
      doc: 'wrap',
      nodes: [{ tag: 'main', name: 'Sheet', frame: { width: 390 }, children: [{ tag: 'ul', name: 'Beast forms', children: [card('Brown bear'), card('Dire wolf')] }] }],
    });
    type Made = { id: string; children: Made[] };
    const page = (made.data.created as Made[])[0]!;
    const list = page.children[0]!;
    const [bear, wolf] = list.children;
    const kids = (c: Made) => c.children.map((k) => k.id);

    // One call: a button in each card, holding what the card held, in order.
    const wrapped = await call('create_nodes', {
      doc: 'wrap',
      nodes: [bear!, wolf!].map((c, i) => ({ tag: 'button', name: 'Select', attributes: { type: 'button', 'aria-pressed': i === 0 ? 'true' : 'false' }, styles: { display: 'flex', flexDirection: 'column', width: '100%' }, adopt: kids(c) })),
    });
    expect(wrapped.isError).toBe(false);
    expect(wrapped.data.created).toEqual([expect.objectContaining({ name: 'Select', adopted: kids(bear!) }), expect.objectContaining({ name: 'Select', adopted: kids(wolf!) })]);
    const outline = await call('get_canvas', { doc: 'wrap', rootId: list.id, detail: 'outline' });
    type Outline = { id: string; tag: string; children?: Outline[] };
    const [bearLi] = (outline.data.nodes as Outline[])[0]!.children!;
    expect(bearLi!.children!.map((c) => c.tag)).toEqual(['button']);
    expect(bearLi!.children![0]!.children!.map((c) => c.id)).toEqual(kids(bear!));

    // Undo puts every layer back where it was, in one step.
    await call('undo_agent_change', { doc: 'wrap' });
    const back = await call('get_canvas', { doc: 'wrap', rootId: bear!.id, detail: 'outline' });
    expect((back.data.nodes as Outline[])[0]!.children!.map((c) => c.id)).toEqual(kids(bear!));

    // Refused before anything is made, with every problem listed.
    const bad = await call('create_nodes', {
      doc: 'wrap',
      parentId: bear!.id,
      nodes: [
        { tag: 'div', adopt: [bear!.id, page.id, 'f_nothing'] },
        { tag: 'span', text: 'x', adopt: [kids(wolf!)[0]!] },
        { tag: 'div', adopt: [kids(wolf!)[0]!, kids(wolf!)[0]! + ''] },
        { tag: 'div', adopt: [wolf!.id, kids(wolf!)[1]!] },
      ],
    });
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain('nodes[0].adopt[0]: "Form — Brown bear" holds the place this node goes');
    expect(bad.text).toContain('nodes[0].adopt[1]: "Sheet" is an artboard');
    expect(bad.text).toContain('nodes[0].adopt[2]: no layer f_nothing');
    expect(bad.text).toContain('nodes[1].adopt: only a frame can hold other layers');
    expect(bad.text).toContain('nodes[2].adopt[0]: "Thumbnail" is already adopted by nodes[1].adopt[0]');
    expect(bad.text).toContain('nodes[3].adopt[1]: "Name" is inside "Form — Dire wolf", which nodes[3].adopt[0] already adopts');
  });

  it('builds a component and its instances in one call, and keeps them in step', async () => {
    const made = await call('create_nodes', {
      doc: 'components',
      nodes: [
        {
          tag: 'main',
          name: 'Plans',
          frame: { width: 900 },
          styles: { display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '16px', padding: '24px' },
          children: [
            {
              tag: 'article',
              name: 'Plan card',
              component: true,
              styles: { display: 'grid', gap: '8px', padding: '16px', height: '120px' },
              children: [
                { tag: 'h3', text: 'Starter', bind: { text: 'name' } },
                { text: '$0', bind: { text: 'price' } },
              ],
            },
            // By name, to a component made earlier in the same call.
            { name: 'Pro', instance: { component: 'Plan card', props: { name: 'Pro', price: '$12' } } },
            { name: 'Team', instance: { component: 'plan card', props: { name: 'Team' } }, styles: { height: '200px' } },
          ],
        },
      ],
    });
    expect(made.isError).toBe(false);
    const [page] = made.data.created as Array<{ id: string; children: Array<{ id: string; children?: unknown[] }> }>;
    const [main, pro, team] = page!.children;
    expect(pro!.children).toBeUndefined();

    // Agents see what they can place, and an instance as one short node.
    const canvas = await call('get_canvas', { doc: 'components', rootId: page!.id, detail: 'outline' });
    expect(canvas.data.components).toEqual([{ id: main!.id, name: 'Plan card', props: { name: 'Starter', price: '$0' }, instances: 2 }]);
    const outlined = canvas.data.nodes[0].children as Array<Record<string, unknown>>;
    expect(outlined[0]).toMatchObject({ component: true });
    // Its element is the component's (an article), not the div it stores.
    expect(outlined[1]).toEqual({ id: pro!.id, tag: 'article', name: 'Pro', instance: { component: main!.id, props: { name: 'Pro', price: '$12' } } });
    // A read of one part lists only the components it uses: an instance's, and none for a part with no instance.
    expect((await call('get_canvas', { doc: 'components', rootId: pro!.id })).data.components.map((c: { id: string }) => c.id)).toEqual([main!.id]);
    expect((await call('get_canvas', { doc: 'components', rootId: (main!.children![0] as { id: string }).id })).data.components).toBeUndefined();

    // Rendered: each instance is laid out like the component, with its own root styles on top.
    const boxes = async () => ((await call('get_screenshot', { doc: 'components', id: page!.id, image: false })).data.boxes as Array<{ id: string; height: number; width: number }>);
    const byId = async (id: string) => (await boxes()).find((b) => b.id === id)!;
    expect(await byId(pro!.id)).toMatchObject({ height: 120, width: (await byId(main!.id)).width });
    expect((await byId(team!.id)).height).toBe(200);
    const html = async () => (await call('export_html', { doc: 'components', id: page!.id })).text;
    expect(await html()).toContain('>Pro</h3>');
    expect(await html()).toContain('>$12</p>');
    expect(await html()).toContain('>Team</h3>');

    // Restyling the component restyles every instance; a prop changes one.
    await call('update_nodes', { doc: 'components', updates: [{ id: main!.id, styles: { height: '90px' } }, { id: pro!.id, props: { price: '$15' } }] });
    expect((await byId(pro!.id)).height).toBe(90);
    expect((await byId(team!.id)).height).toBe(200);
    expect(await html()).toContain('>$15</p>');

    // What can't be done says what to do instead, and changes nothing.
    const unknown = await call('update_nodes', { doc: 'components', updates: [{ id: pro!.id, props: { cost: '$1' } }] });
    expect(unknown.text).toContain('"Plan card" has no prop "cost" (its props: name, price)');
    expect((await call('create_nodes', { doc: 'components', parentId: pro!.id, nodes: [{ text: 'Inside' }] })).text).toContain('is an instance: its layers come from its component');
    expect((await call('create_nodes', { doc: 'components', parentId: page!.id, nodes: [{ instance: { component: 'Pricing table' } }] })).text).toContain('No component "Pricing table". This document has: Plan card');
    expect((await call('delete_nodes', { doc: 'components', ids: [main!.id] })).text).toContain('is a component with 2 instances elsewhere');
    expect(server.rooms.get('components').doc.getComponents()[0]!.instances).toBe(2);

    // A copy of the component is another instance; detaching one gives its layers back.
    const copy = await call('duplicate_node', { doc: 'components', id: main!.id });
    expect(copy.data.ids).toEqual({ [main!.id]: copy.data.id });
    expect(server.rooms.get('components').doc.getNode(copy.data.id)?.instance?.component).toBe(main!.id);
    expect((await call('update_nodes', { doc: 'components', updates: [{ id: team!.id, instance: null }] })).isError).toBe(false);
    const detached = server.rooms.get('components').doc.getTree(team!.id)[0]!;
    expect(detached).toMatchObject({ tag: 'article', styles: { height: '200px', padding: '16px' } });
    expect(detached.children.map((c) => c.text)).toEqual(['Team', '$0']);
    // Undo puts the instance back.
    await call('undo_agent_change', { doc: 'components' });
    expect(server.rooms.get('components').doc.getNode(team!.id)?.instance?.props).toEqual({ name: 'Team' });
    expect(client.getInstructions()).toContain('Components: when the same thing repeats');
  });

  it('reads the canvas as a compact outline', async () => {
    const full = await call('get_canvas', { doc: 'outline' });
    const brief = await call('get_canvas', { doc: 'outline', detail: 'outline' });
    expect(brief.text.length).toBeLessThan(full.text.length / 2);
    expect(brief.text).not.toContain('styles');
    const [page] = brief.data.nodes;
    expect(page).toMatchObject({ tag: 'main', frame: { x: expect.any(Number), y: expect.any(Number), width: expect.any(Number) } });
    expect(JSON.stringify(page)).toContain('Design in the browser');
  });

  it('outlines a large canvas less deep, and says how to read one part in full', async () => {
    const room = server.rooms.get('big-outline');
    for (let a = 0; a < 20; a++) {
      const board = room.doc.createNode({ type: 'frame', parentId: null, name: `Screen ${a}`, frame: { x: a * 400, y: 0, width: 390, height: 800 } });
      const list = room.doc.createNode({ type: 'frame', parentId: board, name: 'List' });
      for (let i = 0; i < 20; i++) room.doc.createNode({ type: 'text', parentId: list, text: `Reading ${i} on screen ${a}: 120 mg/dL after lunch` });
    }
    const brief = await call('get_canvas', { doc: 'big-outline', detail: 'outline' });
    expect(brief.text.length).toBeLessThan(24_000);
    expect(brief.data.note).toContain('rootId');
    const screen = brief.data.nodes.find((n: { name: string }) => n.name === 'Screen 3');
    expect(screen.children[0]).toMatchObject({ name: 'List', childCount: 20 });
    // Asked for a depth, it gets it; one part comes back whole.
    const deep = await call('get_canvas', { doc: 'big-outline', detail: 'outline', maxDepth: 12 });
    expect(deep.data.note).toBeUndefined();
    expect(deep.text).toContain('Reading 19 on screen 19');
    const part = await call('get_canvas', { doc: 'big-outline', detail: 'outline', rootId: screen.id });
    expect(part.data.note).toBeUndefined();
    expect(part.text).toContain('Reading 19 on screen 3');
  });

  it('reads a large canvas in full only as deep as fits, and one artboard all the way down', async () => {
    const room = server.rooms.get('big-full');
    const styles = { color: 'var(--color-on-surface-variant)', fontSize: 'var(--font-size-body-sm)', lineHeight: 'var(--line-height-body-sm)', padding: 'var(--space-4)' };
    for (let a = 0; a < 20; a++) {
      const board = room.doc.createNode({ type: 'frame', parentId: null, name: `Screen ${a}`, frame: { x: a * 400, y: 0, width: 390, height: 800 } });
      const list = room.doc.createNode({ type: 'frame', parentId: board, name: 'List', styles });
      for (let i = 0; i < 25; i++) room.doc.createNode({ type: 'text', parentId: list, text: `Reading ${i} on screen ${a}`, styles });
    }
    const all = await call('get_canvas', { doc: 'big-full' });
    expect(all.text.length).toBeLessThan(100_000);
    expect(all.data.note).toContain('stops 1 level below each artboard');
    const screen = all.data.nodes.find((n: { name: string }) => n.name === 'Screen 3');
    expect(screen.children[0]).toMatchObject({ name: 'List', styles, childCount: 25 });
    // One artboard comes back whole, and so does everything when a depth is asked for. No indentation either way.
    const part = await call('get_canvas', { doc: 'big-full', rootId: screen.id });
    expect(part.data.note).toBeUndefined();
    expect(part.data.nodes[0].children[0].children[24]).toMatchObject({ text: 'Reading 24 on screen 3', styles });
    const deep = await call('get_canvas', { doc: 'big-full', maxDepth: 12 });
    expect(deep.data.note).toBeUndefined();
    expect(deep.text).toContain('Reading 24 on screen 19');
    expect([all, part, deep].some((r) => r.text.includes('\n'))).toBe(false);
  });

  it('accepts definition lists and tables', async () => {
    const room = server.rooms.get('tags');
    const [page] = room.doc.getTree();
    const res = await call('create_nodes', {
      doc: 'tags',
      parentId: page!.id,
      nodes: [
        { type: 'frame', tag: 'dl', children: [{ type: 'text', tag: 'dt', text: 'Age' }, { type: 'text', tag: 'dd', text: '41' }] },
        {
          type: 'frame',
          tag: 'table',
          children: [
            { type: 'frame', tag: 'thead', children: [{ type: 'frame', tag: 'tr', children: [{ type: 'text', tag: 'th', text: 'Metric' }] }] },
            { type: 'frame', tag: 'tbody', children: [{ type: 'frame', tag: 'tr', children: [{ type: 'text', tag: 'td', text: '62 bpm' }] }] },
          ],
        },
      ],
    });
    expect(res.isError).toBe(false);
  });

  it('seeds new documents and reads the tree', async () => {
    const { data } = await call('get_canvas', { doc: 'read', maxDepth: 1 });
    expect(data.nodes).toHaveLength(1);
    expect(data.nodes[0].name).toBe('Landing — Desktop');
    expect(data.nodes[0].children[0].childCount).toBeGreaterThan(0);
  });

  it('creates nested subtrees atomically and auto-places artboards', async () => {
    const { data, isError } = await call('create_nodes', {
      doc: 'create',
      nodes: [
        {
          type: 'frame',
          tag: 'main',
          name: 'Pricing',
          frame: { width: 800, height: 600 },
          children: [
            { type: 'text', tag: 'h1', text: 'Pricing' },
            {
              type: 'frame',
              tag: 'section',
              styles: { display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 'var(--space-4)' },
              children: [{ type: 'text', tag: 'h2', text: 'Free' }],
            },
          ],
        },
      ],
    });
    expect(isError).toBe(false);
    const pricing = data.created[0];
    expect(pricing.children).toHaveLength(2);
    const room = server.rooms.get('create');
    expect(room.doc.getNode(pricing.id)!.frame).toEqual({ x: 1400, y: 0, width: 800, height: 600 });
    expect(room.doc.getNode(pricing.children[1].children[0].id)!.text).toBe('Free');
  });

  it('builds a page sent as a flat list, each node naming its parent by key', async () => {
    const { data, isError } = await call('create_nodes', {
      doc: 'flat',
      nodes: [
        { key: 'page', tag: 'main', name: 'Page', frame: { width: 390 } },
        { key: 'hero', parent: 'page', tag: 'section', name: 'Hero' },
        { parent: 'hero', tag: 'h1', text: 'Glucose' },
        // Nested children still work inside a flat list, and a key on one of them can be a parent too.
        { parent: 'page', tag: 'ul', name: 'Log', children: [{ key: 'first', tag: 'li', name: 'Row' }] },
        { parent: 'hero', tag: 'p', text: 'In range' },
        { parent: 'first', tag: 'span', text: '112' },
      ],
    });
    expect(isError).toBe(false);
    // One artboard, not six: everything with a parent went inside it, in list order.
    expect(data.created).toHaveLength(1);
    const room = server.rooms.get('flat');
    const tree = room.doc.getTree(data.created[0].id)[0]!;
    const shape = (n: { name: string; text?: string; children: unknown[] }): unknown => (n.children.length ? { [n.name]: n.children.map((c) => shape(c as never)) } : (n.text ?? n.name));
    expect(shape(tree)).toEqual({ Page: [{ Hero: ['Glucose', 'In range'] }, { Log: [{ Row: ['112'] }] }] });

    const before = room.doc.getChildren(null).length;
    const refused = await call('create_nodes', {
      doc: 'flat',
      nodes: [
        { key: 'a', tag: 'main', frame: { width: 390 } },
        { parent: 'b', tag: 'p', text: 'too early' },
        { key: 'b', parent: 'a', tag: 'section' },
        { key: 'a', parent: 'a', tag: 'div' },
        { parent: tree.id, tag: 'p', text: 'an existing layer' },
      ],
    });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain('nodes[1].parent: no node before it has the key "b" (keys so far: "a")');
    expect(refused.text).toContain('nodes[3].key: "a" is already the key of another node in this call');
    expect(refused.text).toContain(`nodes[4].parent: "${tree.id}" is an existing layer`);
    expect(room.doc.getChildren(null)).toHaveLength(before);
  });

  it('accepts numbers sent as strings', async () => {
    const { data, isError } = await call('get_canvas', { doc: 'read', maxDepth: '0' });
    expect(isError).toBe(false);
    expect(data.nodes[0].children).toBeUndefined();
  });

  it('treats null as a left-out argument, unless null means something', async () => {
    const { data, isError } = await call('get_canvas', { doc: 'read', rootId: null, maxDepth: null, detail: null, model: null });
    expect(isError).toBe(false);
    expect(data.nodes[0].children.length).toBeGreaterThan(0);
    const room = server.rooms.get('read');
    const before = room.doc.getChildren(null).length;
    const board = await call('create_nodes', { doc: 'read', parentId: null, nodes: [{ type: 'frame', frame: { width: 400 } }] });
    expect(board.isError).toBe(false);
    expect(room.doc.getChildren(null)).toHaveLength(before + 1);
  });

  it('infers a missing node type from text and children', async () => {
    const { data, isError } = await call('create_nodes', {
      doc: 'infer',
      nodes: [{ tag: 'section', frame: { width: 400 }, children: [{ tag: 'h2', text: 'Hello' }, { tag: 'ul', children: [] }] }],
    });
    expect(isError).toBe(false);
    const room = server.rooms.get('infer');
    const [heading, list] = data.created[0].children;
    expect(room.doc.getNode(heading.id)!.type).toBe('text');
    expect(room.doc.getNode(list.id)!.type).toBe('frame');
  });

  it('creates, updates and reads back breakpoint overrides', async () => {
    const { data } = await call('create_nodes', {
      doc: 'bp',
      nodes: [
        {
          type: 'frame',
          name: 'Cards',
          frame: { width: 1200, height: 400 },
          styles: { display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)' },
          breakpoints: { tablet: { gridTemplateColumns: 'repeat(2, 1fr)' }, mobile: { gridTemplateColumns: '1fr' } },
        },
      ],
    });
    const id = data.created[0].id;
    await call('update_nodes', { doc: 'bp', updates: [{ id, breakpoints: { mobile: { gap: 'var(--space-2)' }, tablet: null } }] });
    const { data: canvas } = await call('get_canvas', { doc: 'bp', rootId: id });
    expect(canvas.nodes[0].breakpoints).toEqual({ mobile: { gridTemplateColumns: '1fr', gap: 'var(--space-2)' } });
    const bad = await call('update_nodes', { doc: 'bp', updates: [{ id, breakpoints: { watch: { gap: '1px' } } }] });
    expect(bad.isError).toBe(true);
  });

  it('creates, updates and reads back interaction states', async () => {
    const { data } = await call('create_nodes', {
      doc: 'states',
      nodes: [
        {
          type: 'frame',
          name: 'Page',
          frame: { width: 600, height: 300 },
          children: [
            {
              tag: 'button',
              text: 'Save',
              styles: { backgroundColor: 'var(--color-primary)', transition: 'background-color 150ms ease' },
              states: { hover: { backgroundColor: 'var(--color-on-primary-container)' } },
            },
          ],
        },
      ],
    });
    const page = data.created[0].id;
    const { data: tree } = await call('get_canvas', { doc: 'states', rootId: page });
    const button = tree.nodes[0].children[0];
    expect(button.states).toEqual({ hover: { backgroundColor: 'var(--color-on-primary-container)' } });
    await call('update_nodes', { doc: 'states', updates: [{ id: button.id, states: { focus: { outline: '2px solid var(--color-primary)' }, hover: null } }] });
    const { data: after } = await call('get_canvas', { doc: 'states', rootId: button.id });
    expect(after.nodes[0].states).toEqual({ focus: { outline: '2px solid var(--color-primary)' } });
    expect((await call('export_html', { doc: 'states', id: page })).text).toMatch(/\n\.[\w-]+:focus-visible \{\n  outline: 2px solid var\(--color-primary\);/);
    const bad = await call('update_nodes', { doc: 'states', updates: [{ id: button.id, states: { disabled: { opacity: '0.5' } } }] });
    expect(bad.isError).toBe(true);
  });

  it('warns about invokers that point at a missing id or the wrong layer', async () => {
    const res = await call('create_nodes', {
      doc: 'invokers',
      nodes: [
        {
          type: 'frame',
          name: 'Page',
          frame: { width: 600, height: 300 },
          children: [
            { tag: 'button', text: 'Menu', attributes: { popovertarget: 'menu' } },
            { tag: 'button', text: 'Delete', attributes: { commandfor: 'confirm', command: 'show-modal' } },
            { type: 'frame', tag: 'dialog', attributes: { id: 'confirm' }, children: [{ tag: 'p', text: 'Sure?' }] },
          ],
        },
      ],
    });
    expect(res.isError).toBe(false);
    expect(res.data.warnings).toEqual([expect.stringContaining('no layer in this artboard has attributes.id "menu"')]);
  });

  it('rolls back a batch that fails validation partway', async () => {
    const room = server.rooms.get('atomic');
    const before = room.doc.nodes.size;
    const res = await call('create_nodes', {
      doc: 'atomic',
      nodes: [
        { type: 'frame', name: 'ok' },
        { type: 'frame', name: 'bad', styles: { colour: 'red' } },
      ],
    });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/Unknown style property "colour".*no changes were applied/);
    expect(room.doc.nodes.size).toBe(before);
  });

  it('reports every problem in a batch at once, with paths and hints', async () => {
    const room = server.rooms.get('atomic');
    const before = room.doc.nodes.size;
    const res = await call('create_nodes', {
      doc: 'atomic',
      nodes: [
        {
          type: 'frame',
          styles: { 'margin-top': '4px', backgroundImage: 'url(https://x.example/a.png)' },
          children: [{ type: 'frame', tag: 'h7' }, { type: 'text', tag: 'section', text: 'x' }],
        },
        { type: 'text', text: 'y', styles: { colour: 'red' } },
      ],
    });
    expect(res.isError).toBe(true);
    for (const line of [
      '5 problems',
      'nodes[0]: Unknown style property "margin-top" (use "marginTop")',
      'nodes[0]: Style "backgroundImage" can\'t load external resources',
      'nodes[0].children[0]: Tag <h7> is not valid for a frame node (allowed:',
      'nodes[0].children[1]: Tag <section> is not valid for a text node (use type "frame")',
      'nodes[1]: Unknown style property "colour" (did you mean "color"?)',
      'read_skill lists every supported style property',
    ]) {
      expect(res.text).toContain(line);
    }
    expect(room.doc.nodes.size).toBe(before);

    const update = await call('update_nodes', { doc: 'atomic', updates: [{ id: 'missing', styles: { textDecor: 'none' } }] });
    expect(update.text).toContain('updates[0]: Node missing not found');
    expect(update.text).toContain('updates[0]: Unknown style property "textDecor"');
  });

  it('builds a heading with a colored word, gradients and longhand spacing', async () => {
    const room = server.rooms.get('authoring');
    const [page] = room.doc.getTree();
    const res = await call('create_nodes', {
      doc: 'authoring',
      parentId: page!.id,
      nodes: [
        {
          type: 'frame',
          tag: 'h1',
          name: 'Welcome',
          styles: { marginTop: '16px', paddingBottom: '8px', backgroundImage: 'linear-gradient(180deg, #f5f7fb, #fff)' },
          children: [
            { type: 'text', tag: 'span', text: 'Welcome back to ' },
            { type: 'text', tag: 'span', text: 'CarGurus!', styles: { color: '#3b82f6' } },
          ],
        },
        { type: 'text', tag: 'a', text: '01886', styles: { textDecoration: 'underline', whiteSpace: 'nowrap' } },
      ],
    });
    expect(res.isError).toBe(false);
    const heading = room.doc.getNodes().find((n) => n.name === 'Welcome')!;
    expect(heading.tag).toBe('h1');
    expect(room.doc.getChildren(heading.id).map((n) => n.text)).toEqual(['Welcome back to ', 'CarGurus!']);
  });

  it('updates, moves, deletes and undoes agent changes', async () => {
    const room = server.rooms.get('edit');
    const [page] = room.doc.getTree();
    const hero = page!.children.find((c) => c.name === 'Hero')!;
    const features = page!.children.find((c) => c.name === 'Features')!;

    await call('update_nodes', { doc: 'edit', updates: [{ id: hero.id, styles: { gap: 'var(--space-4)', alignItems: null } }] });
    expect(room.doc.getNode(hero.id)!.styles).toMatchObject({ gap: 'var(--space-4)' });
    expect(room.doc.getNode(hero.id)!.styles.alignItems).toBeUndefined();

    await call('move_node', { doc: 'edit', id: features.id, parentId: page!.id, beforeId: hero.id });
    expect(room.doc.getChildren(page!.id).map((n) => n.name)).toEqual(['Header', 'Features', 'Hero']);

    await call('undo_agent_change', { doc: 'edit' });
    expect(room.doc.getChildren(page!.id).map((n) => n.name)).toEqual(['Header', 'Hero', 'Features']);

    await call('delete_nodes', { doc: 'edit', ids: [features.id] });
    expect(room.doc.has(features.id)).toBe(false);
    const missing = await call('delete_nodes', { doc: 'edit', ids: ['nope'] });
    expect(missing.isError).toBe(true);
  });

  it('aligns artboards by frame and elements through CSS, undoably', async () => {
    const room = server.rooms.get('arrange');
    const [page] = room.doc.getTree();
    const nav = room.doc.getTree(page!.id)[0]!.children.find((c) => c.name === 'Header')!.children.find((c) => c.name === 'Nav')!;
    const header = room.doc.getNode(nav.id)!.parentId!;

    const { data } = await call('align_nodes', { doc: 'arrange', ids: [nav.id], align: 'top' });
    expect(data.changed).toEqual([nav.id]);
    expect(room.doc.getNode(nav.id)!.styles.alignSelf).toBe('start');
    await call('align_nodes', { doc: 'arrange', ids: [nav.id], align: 'center' });
    expect(room.doc.getNode(header)!.styles.justifyContent).toBe('center');
    await call('undo_agent_change', { doc: 'arrange' });
    expect(room.doc.getNode(header)!.styles.justifyContent).toBe('space-between');

    const bad = await call('distribute_nodes', { doc: 'arrange', ids: [nav.id], axis: 'vertical' });
    expect(bad.isError).toBe(true);
    expect(bad.text).toMatch(/in a row.*no changes were applied/);

    const { data: created } = await call('create_nodes', {
      doc: 'arrange',
      nodes: [0, 1].map((i) => ({ type: 'frame', frame: { x: 3000 + i * 500, y: i * 100, width: 400, height: 300 } })),
    });
    const ids = [page!.id, ...created.created.map((c: { id: string }) => c.id)];
    await call('align_nodes', { doc: 'arrange', ids, align: 'top' });
    expect(ids.map((id) => room.doc.getNode(id)!.frame!.y)).toEqual([0, 0, 0]);
  });

  it('clones an artboard at mobile width beside the original', async () => {
    const room = server.rooms.get('clone');
    const [page] = room.doc.getTree();
    const { data } = await call('duplicate_node', { doc: 'clone', id: page!.id, name: 'Mobile', frame: { width: 390 } });
    const copy = room.doc.getNode(data.id)!;
    expect(copy).toMatchObject({ name: 'Mobile', frame: { width: 390, y: page!.frame!.y, height: page!.frame!.height } });
    expect(copy.frame!.x).toBeGreaterThan(page!.frame!.x + page!.frame!.width);
    expect(room.doc.getDescendantIds(copy.id)).toHaveLength(room.doc.getDescendantIds(page!.id).length);
    // Every original node maps to its copy, with matching names and tags.
    const pairs = Object.entries(data.ids as Record<string, string>);
    expect(pairs).toHaveLength(room.doc.getDescendantIds(page!.id).length + 1);
    expect(data.ids[page!.id]).toBe(copy.id);
    for (const [from, to] of pairs) {
      expect(room.doc.getNode(to)!.tag).toBe(room.doc.getNode(from)!.tag);
      if (from !== page!.id) expect(room.doc.getNode(to)!.name).toBe(room.doc.getNode(from)!.name);
    }
    await call('undo_agent_change', { doc: 'clone' });
    expect(room.doc.has(copy.id)).toBe(false);
  });

  it('lists tokens as ready-to-use CSS values', async () => {
    const { data } = await call('list_tokens', { group: 'space' });
    expect(data.tokens).toContainEqual(expect.objectContaining({ name: 'space.4', use: 'var(--space-4)', value: '16px' }));
  });

  it('measures layout in a headless browser when no editor is open', async () => {
    const room = server.rooms.get('nolayout');
    const [page] = room.doc.getTree();
    const features = page!.children.find((c) => c.name === 'Features')!;
    const all = await call('get_layout', { doc: 'nolayout' });
    expect(all.data.nodes).toEqual([expect.objectContaining({ id: page!.id, artboardId: page!.id, box: expect.objectContaining({ x: 0, y: 0, width: page!.frame!.width }) })]);
    const res = await call('get_layout', { doc: 'nolayout', ids: [features.id, 'nope'], includeDescendants: true });
    const [section, ...rest] = res.data.nodes;
    expect(section).toMatchObject({ id: features.id, name: 'Features', artboardId: page!.id, visible: true, overflowing: false });
    expect(section.box.y).toBeGreaterThan(0);
    expect(section.computed.display).toBeTruthy();
    const text = rest.find((n: { id: string }) => room.doc.getNode(n.id)?.type === 'text');
    expect(text.computed.fontSize).toMatch(/px$/);
    expect(rest.at(-1)).toEqual({ id: 'nope', error: 'not found' });
  });
});

describe('sync relay', () => {
  it('streams agent edits to connected editors and reports activity', async () => {
    const ydoc = new Y.Doc();
    const provider = new WebsocketProvider(server.wsUrl, 'sync', ydoc);
    provider.awareness.setLocalState({ kind: 'human', user: { name: 'Tester', color: '#0af' }, selection: [] });
    const replica = new GridDocument(ydoc);
    await until(() => provider.synced && replica.nodes.size > 0);

    const root = replica.getChildren(null)[0]!;
    provider.awareness.setLocalStateField('selection', [root.id]);
    await until(() => server.rooms.get('sync').humans()[0]?.selection.length === 1);
    const sel = await call('get_selection', { doc: 'sync', maxDepth: 0 });
    expect(sel.data.users[0]).toMatchObject({ user: 'Tester', selection: [{ id: root.id, name: 'Landing — Desktop' }] });

    const { data } = await call('create_nodes', {
      doc: 'sync',
      parentId: root.id,
      nodes: [{ type: 'text', tag: 'p', text: 'from the agent' }],
    });
    const id = data.created[0].id;
    await until(() => replica.getNode(id)?.text === 'from the agent');

    const agentState = () => [...provider.awareness.getStates().values()].find((s) => s.kind === 'agent');
    await until(() => agentState()?.activity?.ids?.includes(id));
    expect(agentState()).toMatchObject({
      user: { name: 'Drift' },
      client: 'test',
      action: 'Adding 1 node to Landing — Desktop',
      focus: { ids: [id], kind: 'create', roots: [id] },
    });

    // Editor-side edits reach the server too.
    replica.updateNode(id, { text: 'edited by a person' });
    await until(() => server.rooms.get('sync').doc.getNode(id)?.text === 'edited by a person');
    provider.destroy();
  });

  it('reminds an agent that creates or restyles nodes before reading the style guide, until it reads it', async () => {
    const fresh = new Client({ name: 'grok', version: '1.0.0' });
    await fresh.connect(new StreamableHTTPClientTransport(new URL(`${server.httpUrl}/mcp`)));
    const create = async () => {
      const res = (await fresh.callTool({
        name: 'create_nodes',
        arguments: { doc: 'remind', nodes: [{ type: 'frame', tag: 'main', name: 'Page', frame: { width: 390 } }] },
      })) as { content: Array<{ text: string }> };
      return JSON.parse(res.content[0]!.text) as { created: unknown[]; note?: string };
    };
    expect((await create()).note).toContain('read_skill');
    const update = async (patch: Record<string, unknown>) => {
      const id = server.rooms.get('remind').doc.getChildren(null)[0]!.id;
      const res = (await fresh.callTool({ name: 'update_nodes', arguments: { doc: 'remind', updates: [{ id, ...patch }] } })) as {
        content: Array<{ text: string }>;
      };
      return JSON.parse(res.content[0]!.text) as { note?: string };
    };
    expect((await update({ styles: { color: '#5a2a14' } })).note).toContain('read_skill');
    expect((await update({ name: 'Renamed' })).note).toBeUndefined();
    await fresh.callTool({ name: 'read_skill', arguments: { path: 'layout.md' } });
    expect((await create()).note).toBeDefined();
    await fresh.callTool({ name: 'read_skill', arguments: { path: 'style.md' } });
    expect((await create()).note).toBeUndefined();
    expect((await update({ styles: { color: '#5a2a14' } })).note).toBeUndefined();
    await fresh.close();
  });

  it('imports a saved document beside the existing artboards', async () => {
    const source = server.rooms.get('import-source');
    const target = server.rooms.get('import-target');
    const before = target.doc.getChildren(null).length;
    const res = await call('import_file', { doc: 'import-target', json: JSON.stringify(source.doc.toSnapshot()) });
    expect(res.isError).toBe(false);
    expect(target.doc.getChildren(null)).toHaveLength(before + res.data.created.length);
    expect((await call('import_file', { doc: 'import-target', json: '{}' })).text).toContain('Not a Weft file');
  });

  it('exports an artboard as standalone HTML', async () => {
    const room = server.rooms.get('export');
    const [page] = room.doc.getTree();
    const res = await call('export_html', { doc: 'export', id: page!.id });
    expect(res.isError).toBe(false);
    expect(res.text).toMatch(/^<!doctype html>/);
    expect(res.text).toContain(`<title>${page!.name}</title>`);
    const child = page!.children[0]!;
    expect((await call('export_html', { doc: 'export', id: child.id })).text).toContain('is not an artboard');
  });

  it('searches icons and warns about icons the font cannot draw', async () => {
    const found = await call('search_icons', { query: 'heart', limit: 5 });
    expect(found.data.icons.map((i: { name: string }) => i.name)).toContain('favorite');
    expect(found.data.node.styles.fontFamily).toBe('var(--font-family-material-symbols-outlined)');

    const room = server.rooms.get('icons');
    const [page] = room.doc.getTree();
    const icon = (text: string) => ({ ...found.data.node, text });
    const before = await call('create_nodes', { doc: 'icons', parentId: page!.id, nodes: [icon('search'), icon('chevron_down')] });
    expect(before.data.warnings[0]).toContain('add_fonts');
    expect(before.data.warnings[1]).toContain('"chevron_down" isn\'t a Material Symbols icon');
    await call('add_fonts', { doc: 'icons', fonts: [{ family: 'Material Symbols Outlined' }] });
    expect(room.doc.getFonts()).toContainEqual({ family: 'Material Symbols Outlined', weights: [400] });
    const after = await call('create_nodes', { doc: 'icons', parentId: page!.id, nodes: [icon('expand_more')] });
    expect(after.data.warnings).toBeUndefined();
    const fixed = await call('update_nodes', { doc: 'icons', updates: [{ id: before.data.created[1].id, text: 'expand_more' }] });
    expect(fixed.data.warnings).toBeUndefined();
  });

  it('sets document tokens that list_tokens, export and undo see', async () => {
    const res = await call('set_tokens', { doc: 'tokens', tokens: { 'color.ember-500': '#c2410c', 'color.primary': '{color.ember-500}' } });
    expect(res.isError).toBe(false);
    expect(res.data.set).toContainEqual({ name: 'color.ember-500', use: 'var(--color-ember-500)', value: '#c2410c' });
    const listed = (await call('list_tokens', { doc: 'tokens', group: 'color' })).data.tokens as Array<{ name: string; value: string; use: string; document?: boolean }>;
    expect(listed.find((t) => t.name === 'color.primary')).toMatchObject({ value: 'var(--color-ember-500)', document: true });
    expect(listed.find((t) => t.name === 'color.surface')?.document).toBeUndefined();
    // The old names aren't listed, and can't be set.
    expect(listed.find((t) => t.name === 'color.text')).toBeUndefined();
    const legacy = await call('set_tokens', { doc: 'tokens', tokens: { 'color.accent': '#ff0000' } });
    expect(legacy.text).toContain('"color.accent" is an old name for color.primary');
    const [page] = server.rooms.get('tokens').doc.getTree();
    expect((await call('export_html', { doc: 'tokens', id: page!.id })).text).toContain('--color-ember-500: #c2410c;');

    const bad = await call('set_tokens', { doc: 'tokens', tokens: { 'color.glow': 'linear-gradient(red, blue)' } });
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain('"color.glow": expected a color');

    await call('undo_agent_change', { doc: 'tokens' });
    expect(server.rooms.get('tokens').doc.getTokens()).toEqual({});
  });

  it('creates a theme with set_tokens, applies it with update_nodes, and removes it', async () => {
    const room = server.rooms.get('themes');
    const [page] = room.doc.getTree();
    const res = await call('set_tokens', { doc: 'themes', theme: 'ember', tokens: { 'color.primary': '#c2410c', 'color.surface': '#fff7ed' } });
    expect(res.isError).toBe(false);
    expect(res.data).toMatchObject({ theme: 'ember', set: [{ name: 'color.primary', value: '#c2410c' }, { name: 'color.surface', value: '#fff7ed' }] });
    const bad = await call('set_tokens', { doc: 'themes', theme: 'ember', tokens: { 'color.brand': '#111' } });
    expect(bad.text).toContain(`"color.brand" isn't a token`);

    const listed = (await call('list_tokens', { doc: 'themes', group: 'color' })).data;
    expect(listed.themes.ember).toMatchObject({ 'color.primary': '#c2410c' });
    expect(listed.themes.dark['color.surface']).toMatch(/^#[0-9a-f]{6}$/);

    // With many themes, each is listed in brief (its main colors and anything not a color); "theme" lists one in full.
    await call('set_tokens', { doc: 'themes', seed: '#2f6f4f', theme: 'grove' });
    await call('set_tokens', { doc: 'themes', theme: 'grove', tokens: { 'radius.md': '14px' } });
    const many = (await call('list_tokens', { doc: 'themes' })).data;
    expect(many.note).toContain('"theme"');
    expect(Object.keys(many.themes)).toEqual(expect.arrayContaining(['ember', 'grove', 'grove-dark', 'dark']));
    expect(many.themes.grove).toMatchObject({ 'color.primary': expect.any(String), 'radius.md': '14px' });
    expect(many.themes.grove['color.error-container']).toBeUndefined();
    const one = (await call('list_tokens', { doc: 'themes', theme: 'grove' })).data;
    expect(Object.keys(one.themes)).toEqual(['grove']);
    expect(one.themes.grove['color.error-container']).toMatch(/^#/);
    expect((await call('list_tokens', { doc: 'themes', theme: 'nope' })).text).toContain('Unknown theme "nope"');
    await call('undo_agent_change', { doc: 'themes' });
    await call('undo_agent_change', { doc: 'themes' });

    expect((await call('update_nodes', { doc: 'themes', updates: [{ id: page!.id, theme: 'nope' }] })).text).toContain('Unknown theme "nope"');
    // The seed page colors with the tokens, so the theme shows: no warning.
    expect((await call('update_nodes', { doc: 'themes', updates: [{ id: page!.id, theme: 'ember' }] })).data.warnings).toBeUndefined();
    expect((await call('get_canvas', { doc: 'themes', detail: 'outline' })).text).toContain('"theme":"ember"');
    const html = (await call('export_html', { doc: 'themes', id: page!.id })).text;
    expect(html).toContain('data-theme="ember"');
    expect(html).toContain('[data-theme="ember"] {');

    const removed = await call('set_tokens', { doc: 'themes', theme: 'ember', tokens: null });
    expect(removed.data).toEqual({ removedTheme: 'ember', themes: ['dark'] });
    expect(room.doc.getNode(page!.id)?.theme).toBeUndefined();
    await call('undo_agent_change', { doc: 'themes' });
    expect(room.doc.getNode(page!.id)?.theme).toBe('ember');
  });

  it('warns when a themed frame has nothing the theme changes', async () => {
    const room = server.rooms.get('theme-warnings');
    const [page] = room.doc.getTree();
    const raw = room.doc.createNode({ type: 'frame', parentId: page!.id, name: 'Raw card', styles: { backgroundColor: '#faf5ee' } });
    room.doc.createNode({ type: 'text', parentId: raw, name: 'Title', text: 'Stew', styles: { color: '#3d2e1f' } });
    const res = await call('update_nodes', { doc: 'theme-warnings', updates: [{ id: raw, theme: 'dark' }] });
    expect(res.data.warnings[0]).toContain('Raw card');
    expect(res.data.warnings[0]).toContain('raw values like #faf5ee');

    // A theme that overrides a role reaches frames through the legacy names that point at it.
    expect((await call('set_tokens', { doc: 'theme-warnings', theme: 'deep', tokens: { 'color.primary': '#1e3a8a' } })).isError).toBe(false);
    const accent = room.doc.createNode({ type: 'frame', parentId: page!.id, name: 'Accent card', styles: { backgroundColor: 'var(--color-accent)' } });
    const aliased = await call('update_nodes', { doc: 'theme-warnings', updates: [{ id: accent, theme: 'deep' }] });
    expect(aliased.isError).toBe(false);
    expect(aliased.data.warnings).toBeUndefined();
    const created = await call('create_nodes', {
      doc: 'theme-warnings',
      parentId: page!.id,
      nodes: [{ type: 'frame', name: 'New raw', theme: 'deep', styles: { color: 'rgb(0, 0, 0)' } }],
    });
    expect(created.data.warnings[0]).toContain('New raw');
  });

  it('generates every color role from a seed, for the document or a theme pair', async () => {
    const room = server.rooms.get('seeds');
    const res = await call('set_tokens', { doc: 'seeds', seed: '#b85c38' });
    expect(res.isError).toBe(false);
    expect(res.data).toMatchObject({ seed: '#b85c38', colors: 'document', themes: ['dark'], roles: { 'color.primary': '#8f4c33', 'color.surface': '#fff8f6' } });
    expect(room.doc.getThemes().dark!['color.primary']).toBe('#ffb59a');

    const pair = await call('set_tokens', { doc: 'seeds', seed: '#3f7d4e', variant: 'fidelity', theme: 'forest' });
    expect(pair.data).toMatchObject({ themes: ['forest', 'forest-dark'], roles: { 'color.primary-container': '#3f7d4e' } });
    expect(room.doc.getThemeNames()).toEqual(['dark', 'forest', 'forest-dark']);

    expect((await call('set_tokens', { doc: 'seeds', seed: 'green' })).text).toContain('expected a hex color');
    expect((await call('set_tokens', { doc: 'seeds' })).text).toContain('Pass "tokens"');
    // One step each: undo takes the theme pair back off.
    await call('undo_agent_change', { doc: 'seeds' });
    expect(room.doc.getThemeNames()).toEqual(['dark']);
  });

  it('sets a theme pair from a seed with its fonts and accent in one call; non-colors reach the dark partner', async () => {
    const room = server.rooms.get('seed-tokens');
    await call('add_fonts', { doc: 'seed-tokens', fonts: [{ family: 'Cinzel', weights: [600] }] });
    const res = await call('set_tokens', {
      doc: 'seed-tokens',
      seed: '#7a1f2b',
      variant: 'neutral',
      theme: 'oxblood',
      tokens: { 'color.primary': '#7a1f2b', 'font-family.heading': '{font-family.cinzel}', 'radius.md': '4px' },
    });
    expect(res.isError).toBe(false);
    expect(res.data).toMatchObject({ seed: '#7a1f2b', themes: ['oxblood', 'oxblood-dark'], theme: 'oxblood', alsoIn: { theme: 'oxblood-dark', tokens: ['font-family.heading', 'radius.md'] } });
    const themes = room.doc.getThemes();
    // The tokens win over what the seed generated, in the theme the call named.
    expect(themes.oxblood!['color.primary']).toBe('#7a1f2b');
    expect(themes.oxblood!['font-family.heading']).toBe('{font-family.cinzel}');
    // The dark partner gets the fonts and radius, but keeps its own generated accent.
    expect(themes['oxblood-dark']!['font-family.heading']).toBe('{font-family.cinzel}');
    expect(themes['oxblood-dark']!['radius.md']).toBe('4px');
    expect(themes['oxblood-dark']!['color.primary']).not.toBe('#7a1f2b');

    // Its own accent, set on the dark theme alone, doesn't touch the light one.
    await call('set_tokens', { doc: 'seed-tokens', theme: 'oxblood-dark', tokens: { 'color.primary': '#ffb3b5' } });
    expect(room.doc.getThemes().oxblood!['color.primary']).toBe('#7a1f2b');

    // The seed and its tokens are one step: undo takes both back.
    await call('undo_agent_change', { doc: 'seed-tokens' });
    await call('undo_agent_change', { doc: 'seed-tokens' });
    expect(room.doc.getThemeNames()).toEqual(['dark']);
    // A bad token rolls the seed back too.
    expect((await call('set_tokens', { doc: 'seed-tokens', seed: '#7a1f2b', theme: 'oxblood', tokens: { 'color.nope': '#000' } })).isError).toBe(true);
    expect(room.doc.getThemeNames()).toEqual(['dark']);
  });

  it('reports a seed theme pair that would pass the limit, and changes nothing', async () => {
    const room = server.rooms.get('seed-limit');
    for (let i = 0; i < 19; i++) room.doc.setTheme(`t-${String.fromCharCode(97 + i)}`, {});
    const res = await call('set_tokens', { doc: 'seed-limit', seed: '#3f7d4e', theme: 'forest' });
    expect(res.isError).toBe(true);
    expect(res.text).toContain('at most 20 themes');
    expect(room.doc.getThemeNames()).not.toContain('forest');
  });

  it("rejects a token that closes a circle through a document's theme", async () => {
    const room = server.rooms.get('theme-circle');
    expect((await call('set_tokens', { doc: 'theme-circle', theme: 'ember', tokens: { 'color.surface': '{color.primary}' } })).isError).toBe(false);
    const res = await call('set_tokens', { doc: 'theme-circle', tokens: { 'color.primary': '{color.surface}' } });
    expect(res.isError).toBe(true);
    expect(res.text).toContain('in a circle in the ember theme');
    expect(room.doc.getTokens()).toEqual({});
  });

  it("keeps working when an agent undoes a theme someone else has applied", async () => {
    const room = server.rooms.get('theme-undo');
    const [page] = room.doc.getTree();
    await call('set_tokens', { doc: 'theme-undo', theme: 'ember', tokens: { 'color.surface': '#fff7ed' } });
    room.doc.updateNode(page!.id, { theme: 'ember' });
    await call('undo_agent_change', { doc: 'theme-undo' });
    expect(room.doc.getThemeNames()).toEqual(['dark']);

    const html = (await call('export_html', { doc: 'theme-undo', id: page!.id })).text;
    expect(html).not.toContain('[data-theme="ember"]');
    expect((await call('get_canvas', { doc: 'theme-undo', detail: 'outline' })).isError).toBe(false);
    // The frame can move on to a real theme, or none.
    expect((await call('update_nodes', { doc: 'theme-undo', updates: [{ id: page!.id, theme: 'dark' }] })).isError).toBe(false);
    expect((await call('update_nodes', { doc: 'theme-undo', updates: [{ id: page!.id, theme: null }] })).isError).toBe(false);
  });

  it('syncs themes to connected editors', async () => {
    const ydoc = new Y.Doc();
    const provider = new WebsocketProvider(server.wsUrl, 'theme-sync', ydoc);
    const replica = new GridDocument(ydoc);
    await until(() => provider.synced && replica.nodes.size > 0);
    const page = replica.getChildren(null)[0]!;

    await call('set_tokens', { doc: 'theme-sync', theme: 'ember', tokens: { 'color.surface': '#fff7ed' } });
    await call('update_nodes', { doc: 'theme-sync', updates: [{ id: page.id, theme: 'ember' }] });
    await until(() => replica.getNode(page.id)?.theme === 'ember');
    expect(replica.getThemes().ember).toEqual({ 'color.surface': '#fff7ed' });

    // And back: what an editor does reaches the agent.
    replica.setTheme('ember', { 'color.primary': '#c2410c' });
    await until(() => server.rooms.get('theme-sync').doc.getThemes().ember?.['color.primary'] === '#c2410c');
    const listed = (await call('list_tokens', { doc: 'theme-sync', group: 'color' })).data;
    expect(listed.themes.ember).toMatchObject({ 'color.primary': '#c2410c', 'color.surface': '#fff7ed' });
    provider.destroy();
  });

  it('keeps themes and the frames using them across a server restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'weft-theme-restart-'));
    const first = await startGridServer({ port: 0, dataDir: dir });
    const room = first.rooms.get('saved');
    const [page] = room.doc.getTree();
    room.doc.setTheme('ember', { 'color.surface': '#fff7ed' });
    room.doc.updateNode(page!.id, { theme: 'ember' });
    room.flush();
    expect(JSON.parse(readFileSync(join(dir, 'saved.weft.json'), 'utf8')).themes.ember).toEqual({ 'color.surface': '#fff7ed' });
    await first.close();

    const second = await startGridServer({ port: 0, dataDir: dir });
    const again = second.rooms.get('saved');
    expect(again.doc.getThemes().ember).toEqual({ 'color.surface': '#fff7ed' });
    expect(again.doc.getNode(page!.id)?.theme).toBe('ember');
    await second.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('starts heading layers with their text role, and changes roles with set_tokens', async () => {
    const room = server.rooms.get('text-roles');
    const [page] = room.doc.getTree();
    const { data } = await call('create_nodes', {
      doc: 'text-roles',
      parentId: page!.id,
      nodes: [
        { type: 'text', tag: 'h2', text: 'Role' },
        { type: 'text', tag: 'h2', text: 'Asked', styles: { fontSize: '99px' } },
        { type: 'text', tag: 'p', text: 'Plain' },
      ],
    });
    const styles = (i: number) => room.doc.getNode(data.created[i].id)!.styles;
    expect(styles(0)).toEqual(textRoleStyles('h2'));
    expect(styles(1)).toEqual({ ...textRoleStyles('h2'), fontSize: '99px' });
    expect(styles(2)).toEqual({});

    expect((await call('set_tokens', { doc: 'text-roles', tokens: { 'font-size.h2': '48px', 'letter-spacing.h2': '-0.04em' } })).isError).toBe(false);
    expect((await call('set_tokens', { doc: 'text-roles', theme: 'poster', tokens: { 'font-size.h2': '64px' } })).isError).toBe(false);
    expect((await call('set_tokens', { doc: 'text-roles', tokens: { 'letter-spacing.h2': 'wide' } })).text).toContain('expected a length');
    const listed = (await call('list_tokens', { doc: 'text-roles', group: 'letter-spacing' })).data;
    expect(listed.tokens.find((t: { name: string }) => t.name === 'letter-spacing.h2')).toMatchObject({ use: 'var(--letter-spacing-h2)', value: '-0.04em', document: true });
    const html = (await call('export_html', { doc: 'text-roles', id: page!.id })).text;
    expect(html).toContain('--font-size-h2: 48px;');
    expect(html).toContain('font-size: var(--font-size-h2)');
  });

  it('teaches agents the text roles', async () => {
    const skill = (await call('read_skill', {})).text;
    expect(skill).toContain('`h1`, `h2`');
    expect(skill).toContain('`body-lg`, `body-md`, `body-sm`, `label`, `caption`');
    expect(skill).not.toContain('{{');
  });

  it('warns when a new background color is hidden under a backgroundImage', async () => {
    const room = server.rooms.get('backgrounds');
    const [page] = room.doc.getTree();
    const card = room.doc.createNode({ type: 'frame', parentId: page!.id, name: 'Card', styles: { backgroundImage: 'linear-gradient(#000, #111)' } });
    const hidden = await call('update_nodes', { doc: 'backgrounds', updates: [{ id: card, styles: { backgroundColor: '#fff' } }] });
    expect(hidden.data.warnings[0]).toContain('Card');
    expect(hidden.data.warnings[0]).toContain('paints over backgroundColor');
    const fixed = await call('update_nodes', { doc: 'backgrounds', updates: [{ id: card, styles: { backgroundColor: '#fff', backgroundImage: null } }] });
    expect(fixed.data.warnings).toBeUndefined();
  });

  it('remembers the style guide read for a client without a session (a fresh server per request)', async () => {
    const post = async (id: number, name: string, args: Record<string, unknown>) => {
      const res = await fetch(`${server.httpUrl}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }),
      });
      return (await res.json()) as { result: { content: Array<{ text: string }> } };
    };
    const nodes = [{ type: 'frame', tag: 'main', name: 'Page', frame: { width: 390 } }];
    await post(1, 'read_skill', {});
    const created = await post(2, 'create_nodes', { doc: 'remind-stateless', nodes });
    expect(JSON.parse(created.result.content[0]!.text).note).toBeUndefined();
  });

  it('exports an artboard and its Weft components as React/TSX + CSS Modules via export_code', async () => {
    const made = await call('create_nodes', {
      doc: 'react-export',
      nodes: [
        {
          type: 'frame',
          tag: 'main',
          name: 'Pricing Page',
          frame: { width: 960 },
          styles: { display: 'flex', flexDirection: 'column', gap: 'var(--space-6)', padding: 'var(--space-6)' },
          children: [
            {
              type: 'frame',
              name: 'Plan Badge',
              component: true,
              styles: { padding: '4px 10px', borderRadius: '999px', backgroundColor: 'var(--color-primary-container)' },
              children: [{ type: 'text', tag: 'span', name: 'Label', text: 'Pro', bind: { text: 'label' } }],
            },
            {
              type: 'frame',
              name: 'Starter Badge',
              instance: { component: 'Plan Badge', props: { label: 'Starter' } },
            },
          ],
        },
      ],
    });
    expect(made.isError).toBe(false);
    const pageId = made.data.created[0].id as string;
    const exported = await call('export_code', { doc: 'react-export', id: pageId });
    expect(exported.isError).toBe(false);
    const result = exported.data as { entryComponent: string; files: Array<{ path: string; content: string }> };
    expect(result.entryComponent).toBe('PricingPage');
    expect(result.files.map((f) => f.path)).toEqual([
      'PricingPage.tsx',
      'PricingPage.module.css',
      'PlanBadge.tsx',
      'PlanBadge.module.css',
      'tokens.css',
    ]);
    expect(result.files[0]!.content).toContain('<PlanBadge label="Starter" />');
    expect(result.files[2]!.content).toContain('export interface PlanBadgeProps');
  });

  it('refuses MCP calls from a web page on another site, and takes them from local pages and plain clients', async () => {
    const post = (headers: Record<string, string>) =>
      fetch(`${server.httpUrl}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
    expect((await post({ origin: 'https://evil.example' })).status).toBe(403);
    // The preflight a browser sends first is refused too, with nothing that would let the real request through.
    const preflight = await fetch(`${server.httpUrl}/mcp`, { method: 'OPTIONS', headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' } });
    expect(preflight.status).toBe(403);
    expect(preflight.headers.get('access-control-allow-origin')).toBeNull();
    expect((await post({ origin: 'http://localhost:5173' })).status).toBe(200);
    expect((await post({})).status).toBe(200);
  });

  it('hides an idle agent\'s cursor but keeps its undo for when it comes back', async () => {
    const room = server.rooms.get('idle-agent');
    const root = room.doc.getChildren(null)[0]!;
    const cursors = () => [...room.awareness.getStates().values()].filter((s) => s.kind === 'agent').length;
    const made = await call('create_nodes', { doc: 'idle-agent', parentId: root.id, nodes: [{ type: 'text', text: 'Before a long think' }] });
    const id = made.data.created[0].id as string;
    expect(cursors()).toBe(1);
    // A local model thinks for minutes between calls.
    room.sweepAgents(Date.now() + 10 * 60 * 1000);
    expect(cursors()).toBe(0);
    expect(room.agentCount).toBe(1);
    expect((await call('undo_agent_change', { doc: 'idle-agent' })).data.undone).toBe(true);
    expect(room.doc.has(id)).toBe(false);
    expect(cursors()).toBe(1);
  });

  it('gives each agent session its own cursor, model label and undo stack', async () => {
    const ydoc = new Y.Doc();
    const provider = new WebsocketProvider(server.wsUrl, 'multi', ydoc);
    await until(() => provider.synced);
    const agents = () =>
      [...provider.awareness.getStates().values()].filter((s) => s.kind === 'agent').sort((a, b) => a.user.name.localeCompare(b.user.name));

    const second = new Client({ name: 'qwen-host', version: '1.0.0' });
    const secondTransport = new StreamableHTTPClientTransport(new URL(`${server.httpUrl}/mcp`));
    await second.connect(secondTransport);
    const room = server.rooms.get('multi');
    const root = room.doc.getChildren(null)[0]!;

    await call('update_nodes', { doc: 'multi', updates: [{ id: root.id, name: 'by first' }] });
    await second.callTool({
      name: 'create_nodes',
      arguments: { doc: 'multi', parentId: root.id, nodes: [{ type: 'text', text: 'by second' }], model: 'Qwen3 Coder 30B' },
    });
    await until(() => agents().length === 2);
    const [a, b] = agents();
    expect(a.user.name).not.toBe(b.user.name);
    expect(a.user.color).not.toBe(b.user.color);
    expect(agents().map((s) => s.model)).toContain('Qwen3 Coder 30B');

    // Undo is per agent: the first agent's undo leaves the second agent's text alone.
    await call('undo_agent_change', { doc: 'multi' });
    expect(room.doc.getNode(root.id)!.name).not.toBe('by first');
    expect(room.doc.getChildren(root.id).some((n) => n.text === 'by second')).toBe(true);

    // Ending a session removes that agent's cursor.
    await secondTransport.terminateSession();
    await second.close();
    await until(() => agents().length === 1);
    expect(room.agentCount).toBe(1);
    provider.destroy();
  });

  it('persists documents as CRDT state and a JSON snapshot', async () => {
    const room = server.rooms.get('persist');
    room.flush();
    const snapshot = JSON.parse(readFileSync(join(dataDir, 'persist.weft.json'), 'utf8'));
    expect(snapshot).toMatchObject({ format: 'weft', version: 1 });
    expect(snapshot.nodes.length).toBe(room.doc.nodes.size);
  });

  it('rejects sockets from non-local origins and bad paths', async () => {
    const tryOpen = (url: string, headers?: Record<string, string>) =>
      new Promise<string>((resolve) => {
        // Node's WebSocket cannot set Origin; use the ws client for this check.
        import('ws').then(({ WebSocket }) => {
          const ws = new WebSocket(url, { headers });
          ws.on('open', () => (ws.close(), resolve('open')));
          ws.on('unexpected-response', (_req, res) => resolve(String(res.statusCode)));
          ws.on('error', () => resolve('error'));
        });
      });
    expect(await tryOpen(`${server.wsUrl}/ok`, { origin: 'http://localhost:5173' })).toBe('open');
    expect(await tryOpen(`${server.wsUrl}/ok`, { origin: 'https://evil.example' })).toBe('403');
    expect(await tryOpen(`${server.wsUrl}/a/b`)).toBe('404');
  });
});

/** A real PNG, `width` × `height`, filled with one gray level. */
function testPng(width: number, height: number, shade = 128): Uint8Array {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 0; // grayscale
  const rows = Buffer.alloc((width + 1) * height, shade);
  for (let y = 0; y < height; y++) rows[y * (width + 1)] = 0; // filter: none
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
