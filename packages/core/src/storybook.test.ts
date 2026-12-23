import { describe, expect, it } from 'vitest';
import {
  GridDocument,
  assetNamesIn,
  encodeStorybookArgs,
  exportArtboardHTML,
  loadStorybookFonts,
  mergeStorybookGlobalCss,
  sanitizeStorybookCss,
  sanitizeStorybookHtml,
  storybookIframeUrl,
  storybookPageCss,
  storybookUrlIssue,
} from './index';

const SAMPLE_HASH = 'a'.repeat(64);

describe('storybook components in core', () => {
  it('encodes Storybook args and builds iframe URLs', () => {
    expect(encodeStorybookArgs({})).toBe('');
    expect(encodeStorybookArgs({ label: 'Save changes', primary: true, disabled: false, size: 16 })).toBe(
      'label:Save+changes;primary:!true;disabled:!false;size:16',
    );
    expect(storybookIframeUrl('http://localhost:6006/', 'components-button--primary', { primary: true, label: 'Go' })).toBe(
      'http://localhost:6006/iframe.html?id=components-button--primary&viewMode=story&args=primary:!true;label:Go',
    );
    expect(storybookUrlIssue('http://localhost:6006')).toBeNull();
    expect(storybookUrlIssue('ftp://localhost:6006')).toMatch(/http/);
    expect(storybookUrlIssue('not-a-url')).toMatch(/Invalid Storybook URL/);
  });

  it('creates, updates, copies, snapshots, and exports Storybook layers with assets', () => {
    const doc = new GridDocument();
    expect(doc.getStorybookUrl()).toBeNull();
    expect(doc.setStorybookUrl('http://localhost:6006/')).toBe('http://localhost:6006');
    expect(doc.getStorybookUrl()).toBe('http://localhost:6006');

    const board = doc.createNode({ type: 'frame', name: 'Page', frame: { x: 0, y: 0, width: 800, height: 600 } });
    const btnId = doc.createNode({
      type: 'frame',
      name: 'Button / Primary',
      parentId: board,
      storybook: {
        storyId: 'components-button--primary',
        title: 'Components/Button',
        args: { label: 'Deploy', primary: true },
        snapshot: { src: `asset:${SAMPLE_HASH}.png`, width: 120, height: 40 },
      },
    });

    const node = doc.getNode(btnId)!;
    expect(node.storybook).toEqual({
      storyId: 'components-button--primary',
      title: 'Components/Button',
      args: { label: 'Deploy', primary: true },
      snapshot: { src: `asset:${SAMPLE_HASH}.png`, width: 120, height: 40 },
    });

    // Cannot add children inside a Storybook component.
    expect(() => doc.createNode({ type: 'text', parentId: btnId, text: 'Nope' })).toThrow(/Storybook component/);

    // Updating args merges by key; null resets one arg back to default.
    doc.updateNode(btnId, { storybook: { args: { label: 'Ship it', primary: null } } });
    expect(doc.getNode(btnId)!.storybook!.args).toEqual({ label: 'Ship it' });

    // Snapshot assets are collected automatically for offline save/export.
    expect(assetNamesIn(doc.getNodes())).toEqual([`${SAMPLE_HASH}.png`]);

    // Export HTML renders the captured snapshot image cleanly.
    const html = exportArtboardHTML(doc, board);
    expect(html).toContain(`assets/${SAMPLE_HASH}.png`);
    expect(html).toContain('width="120" height="40"');

    // Duplicate & round-trip snapshot preserve storybook + storybookUrl.
    const copyId = doc.duplicateNode(btnId);
    expect(doc.getNode(copyId)!.storybook).toEqual(doc.getNode(btnId)!.storybook);

    const snap = doc.toSnapshot();
    expect(snap.storybookUrl).toBe('http://localhost:6006');
    const restored = new GridDocument();
    restored.loadSnapshot(snap);
    expect(restored.getStorybookUrl()).toBe('http://localhost:6006');
    expect(restored.getNode(btnId)!.storybook).toEqual(doc.getNode(btnId)!.storybook);

    // Switching storyId resets stale args & snapshot unless provided.
    doc.updateNode(btnId, { storybook: { storyId: 'components-badge--info', title: 'Components/Badge' } });
    expect(doc.getNode(btnId)!.storybook).toEqual({
      storyId: 'components-badge--info',
      title: 'Components/Badge',
      args: {},
    });
  });

  it('sanitizes HTML/CSS snapshots, orders @import first in globalCss, and exports Declarative Shadow DOM', () => {
    expect(sanitizeStorybookHtml('<button onclick="alert(1)">Hi</button><script>evil()</script><a href="javascript:x">x</a>')).toBe(
      '<button>Hi</button><a href="#">x</a>',
    );
    expect(sanitizeStorybookCss('body { background: url(javascript:x); }</style><script>')).not.toContain('</style>');
    expect(
      mergeStorybookGlobalCss([
        '@property --x { syntax: "*"; inherits: false; }\n@import url("https://fonts.example/a.css");',
        '@import url("https://fonts.example/a.css");\n@font-face { font-family: Test; }',
      ]),
    ).toBe(
      '@import url("https://fonts.example/a.css");\n@property --x { syntax: "*"; inherits: false; }\n@font-face { font-family: Test; }',
    );

    const doc = new GridDocument();
    const board = doc.createNode({ type: 'frame', name: 'Page', frame: { x: 0, y: 0, width: 640, height: 400 } });
    const id = doc.createNode({
      type: 'frame',
      name: 'Input',
      parentId: board,
      styles: { width: '100%' },
      storybook: {
        storyId: 'ui-input--default',
        args: { placeholder: 'Email' },
        snapshot: {
          src: `asset:${SAMPLE_HASH}.png`,
          width: 320,
          height: 36,
          html: '<input placeholder="Email" onclick="bad()" />',
          css: ':host { display: block; } input { border: 1px solid #ccc; }',
          globalCss: '@import url("https://fonts.example/g.css");\n@property --tw-ring { syntax: "*"; inherits: false; }',
        },
      },
    });
    expect(doc.getNode(id)!.storybook!.snapshot!.html).toBe('<input placeholder="Email" />');

    const exported = exportArtboardHTML(doc, board);
    expect(exported).toContain('<template shadowrootmode="open">');
    expect(exported).toContain('<div class="weft-sb-root"><input placeholder="Email" /></div>');
    expect(exported).toContain('.weft-sb-root > * { width: 100% !important');
    expect(exported).toContain('@property --tw-ring { syntax: "*"; inherits: false; }');
    expect(exported).not.toContain('@import');
    const face = '@font-face { font-family: "G"; }';
    expect(exportArtboardHTML(doc, board, { storybookFonts: new Map([['https://fonts.example/g.css', face]]) })).toContain(face);

    doc.updateNode(id, { storybook: { live: true } });
    expect(doc.getNode(id)!.storybook!.live).toBe(true);
    doc.updateNode(id, { storybook: { live: false } });
    expect(doc.getNode(id)!.storybook!.live).toBeUndefined();
  });

  it('supports default and named slots on Storybook components across create, move, duplicate, snapshot, and HTML export', () => {
    const doc = new GridDocument();
    const board = doc.createNode({ type: 'frame', name: 'Page', frame: { x: 0, y: 0, width: 640, height: 480 } });
    const cardId = doc.createNode({
      type: 'frame',
      name: 'Card / Default',
      parentId: board,
      storybook: {
        storyId: 'components-card--default',
        title: 'Components/Card',
        args: { heading: 'Billing' },
        snapshot: {
          src: `asset:${SAMPLE_HASH}.png`,
          width: 360,
          height: 180,
          html: '<article class="card"><h3>Billing</h3><div class="body"><slot>Fallback body</slot></div><div class="footer"><slot name="footer">Fallback footer</slot></div></article>',
          css: '.card { border: 1px solid #ddd; padding: 16px; }',
          slots: ['children', 'footer'],
        },
      },
    });

    // Adding children to default and named slots works; unknown slot names are rejected.
    const bodyText = doc.createNode({ type: 'text', parentId: cardId, name: 'Body', text: 'Custom slotted copy' });
    const actionBtn = doc.createNode({ type: 'text', tag: 'button', parentId: cardId, name: 'Save', text: 'Save', slot: 'footer' });
    expect(doc.getNode(actionBtn)!.slot).toBe('footer');
    expect(() => doc.createNode({ type: 'text', parentId: cardId, text: 'Bad', slot: 'sidebar' })).toThrow(/has no slot "sidebar"/);

    // Export projects default-slot children with no slot attr and named-slot children with slot="footer" in light DOM.
    const exported = exportArtboardHTML(doc, board);
    expect(exported).toContain('<slot>Fallback body</slot>');
    expect(exported).toContain('<slot name="footer">Fallback footer</slot>');
    expect(exported).toContain(`data-gf-id="${bodyText}"`);
    expect(exported).not.toContain(`data-gf-id="${bodyText}" slot=`);
    expect(exported).toContain(`data-gf-id="${actionBtn}" slot="footer"`);

    // Moving a slotted child out of the Storybook card clears its stale slot target.
    doc.moveNode(actionBtn, board);
    expect(doc.getNode(actionBtn)!.slot).toBeUndefined();
    doc.moveNode(actionBtn, cardId);
    doc.updateNode(actionBtn, { slot: 'footer' });
    expect(doc.getNode(actionBtn)!.slot).toBe('footer');

    // Duplicate and snapshot round-trip keep slots and slotted children.
    const copyId = doc.duplicateNode(cardId);
    const copyKids = doc.getChildren(copyId);
    expect(copyKids.map((k) => [k.text, k.slot])).toEqual([
      ['Custom slotted copy', undefined],
      ['Save', 'footer'],
    ]);

    const snap = doc.toSnapshot();
    const restored = new GridDocument();
    restored.loadSnapshot(snap);
    expect(restored.getNode(cardId)!.storybook!.snapshot!.slots).toEqual(['children', 'footer']);
    expect(restored.getChildren(cardId).map((k) => k.slot)).toEqual([undefined, 'footer']);
  });
});

describe('page CSS of captured components', () => {
  const load = (sheets: Record<string, string>) => async (url: string) => (url in sheets ? { css: sheets[url]!, url } : null);
  const from = async (css: string) => (await loadStorybookFonts(['@import url("https://kit.example/a/all.css");'], load({ 'https://kit.example/a/all.css': css }))).get('https://kit.example/a/all.css');

  it('takes only font and property rules from an imported stylesheet, with absolute URLs', async () => {
    const css = await from(`@charset "utf-8"; /* @font-face { font-family: "Commented"; } */
      html, body { font: inherit; line-height: 1 } .a { color: red; .b { color: blue } }
      @font-face{font-family:Kit;src:url(../kit.woff2) format("woff2"),url(data:font/woff2;base64,AA==)}
      @layer base { @font-face { font-family: "Layered"; src: url('l.woff2'); } p { margin: 0 } }
      @media print { @font-face { font-family: "Print"; } body { color: red } } @media screen { body { color: red } }
      @property --kit { syntax: "*"; inherits: false; }`);
    expect(css!.split('\n')).toEqual([
      '@font-face { font-family:Kit;src:url("https://kit.example/kit.woff2") format("woff2"),url(data:font/woff2;base64,AA==) }',
      '@font-face { font-family: "Layered"; src: url("https://kit.example/a/l.woff2"); }',
      '@media print { @font-face { font-family: "Print"; } }',
      '@property --kit { syntax: "*"; inherits: false; }',
    ]);
  });

  it("isn't fooled by braces, comments or line breaks in strings", async () => {
    expect(await from('.a::before { content: "} @font-face { font-family: X; }"; } .b { background: url(}@font-face{}); } .c\\{ { color: red }')).toBe('');
    // The browser ends an unclosed string at the line break, so the block ends there too.
    expect(await from('@font-face { font-family: "Open\n } body { color: red } "" }')).toBe('@font-face { font-family: "Open }');
  });

  it('follows imports a few levels, even in a circle', async () => {
    const sheets = {
      'https://kit.example/1.css': "@import '2.css'; @font-face { font-family: One; }",
      'https://kit.example/2.css': '@import url(1.css); @import "gone.css"; @font-face { font-family: Two; }',
    };
    const fonts = await loadStorybookFonts(['@import "https://kit.example/1.css";', undefined], load(sheets));
    expect([...fonts.keys()]).toEqual(['https://kit.example/1.css']);
    expect(fonts.get('https://kit.example/1.css')).toMatch(/Two.*\n.*One/);
  });

  it('writes each rule once, links Google Fonts, and names a stylesheet it has no fonts for', () => {
    const google = '@import url("https://fonts.googleapis.com/css2?family=Geist:wght@0,400;0,700&display=swap");';
    const css = storybookPageCss([
      '@property --x { syntax: "*"; inherits: false; }\nbody { color: red; }',
      `@property --x { syntax: "*"; inherits: false; }\n${google}\n@import url("https://kit.example/*/</style>.css");`,
    ]);
    expect(css.split('\n')).toEqual([
      google,
      '@property --x { syntax: "*"; inherits: false; }',
      "/* Fonts left out, this stylesheet couldn't be read: https://kit.example/*%2F%3C/style%3E.css */",
    ]);
  });
});
