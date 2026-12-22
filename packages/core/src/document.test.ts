import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { GridDocument, GridError, ORIGIN_AGENT, ORIGIN_LOCAL, compileBreakpointCSS, compileStateCSS, readClipboard, readWeftFile, styleIssues, treeIssues } from './document';
import { exportArtboardHTML } from './export';
import { History } from './history';
import { seedLandingPage } from './seed';
import { compileTokensCSS, flattenTokens, modeChangedVars, resolvedTokenValues } from './tokens';
import { ARTBOARD_RESET_CSS, DEFAULT_ARTBOARD_STYLES } from './defaults';
import { TEXT_ROLES, TEXT_ROLE_GROUPS, textRoleForTagChange, textRoleOf, textRoleStyles, withTagTextRole } from './typography';
import { defaultTokens } from './default-tokens';
import { COLOR_ROLES, DEFAULT_SEED, LEGACY_COLOR_ROLES, materialScheme } from './material';
import { legacyColorOfValue, renameLegacyColors } from './legacy-colors';

function artboard(doc: GridDocument) {
  return doc.createNode({ type: 'frame', name: 'A', frame: { x: 0, y: 0, width: 100, height: 100 } });
}

describe('GridDocument', () => {
  it('creates nodes and orders siblings', () => {
    const doc = new GridDocument();
    const root = artboard(doc);
    const a = doc.createNode({ type: 'text', parentId: root, text: 'a' });
    const c = doc.createNode({ type: 'text', parentId: root, text: 'c' });
    const b = doc.createNode({ type: 'text', parentId: root, text: 'b', beforeId: c });
    expect(doc.getChildren(root).map((n) => n.id)).toEqual([a, b, c]);
    expect(doc.getNode(root)?.frame).toEqual({ x: 0, y: 0, width: 100, height: 100 });
  });

  it('validates tags, styles, attributes and containment', () => {
    const doc = new GridDocument();
    const root = artboard(doc);
    const t = doc.createNode({ type: 'text', parentId: root });
    expect(() => doc.createNode({ type: 'text' })).toThrow(GridError);
    expect(() => doc.createNode({ type: 'frame', parentId: t })).toThrow(/cannot contain/);
    expect(() => doc.createNode({ type: 'text', parentId: root, tag: 'section' })).toThrow(/not valid/);
    expect(() => doc.updateNode(root, { styles: { colour: 'red' } as never })).toThrow(/Unknown style/);
    expect(() => doc.updateNode(root, { styles: { color: 'red; background: url(x)' } })).toThrow(/forbidden/);
    expect(() => doc.updateNode(root, { attributes: { onclick: 'x()' } })).toThrow(/Event handler/);
    expect(() => doc.updateNode(t, { attributes: { href: 'javascript:alert(1)' } })).toThrow(/Unsafe/);
    doc.createNode({ type: 'frame', parentId: root, tag: 'ds-card' });
  });

  it('stores, merges and compiles breakpoint overrides', () => {
    const doc = new GridDocument();
    const root = artboard(doc);
    const grid = doc.createNode({
      type: 'frame',
      parentId: root,
      styles: { display: 'grid', gridTemplateColumns: '1fr 1fr' },
      breakpoints: { mobile: { gridTemplateColumns: '1fr' } },
    });
    expect(doc.getNode(grid)?.breakpoints).toEqual({ mobile: { gridTemplateColumns: '1fr' } });
    doc.updateNode(grid, { breakpoints: { mobile: { gap: 'var(--space-4)', gridTemplateColumns: null } } });
    expect(doc.getNode(grid)?.breakpoints).toEqual({ mobile: { gap: 'var(--space-4)' } });
    expect(compileBreakpointCSS(doc.getNodes())).toBe(
      `@media (max-width: 600px) {\n  [data-gf-id="${grid}"] { gap: var(--space-4) !important; }\n}`,
    );
    expect(() => doc.updateNode(grid, { breakpoints: { watch: {} } as never })).toThrow(/Unknown breakpoint/);
    expect(() => doc.updateNode(grid, { breakpoints: { mobile: { gap: '1px} *{color:red' } } })).toThrow(/forbidden/);
    doc.updateNode(grid, { breakpoints: { mobile: null } });
    expect(doc.getNode(grid)?.breakpoints).toBeUndefined();
    expect(compileBreakpointCSS(doc.getNodes())).toBe('');
  });

  it('stores, merges, copies and compiles interaction states', () => {
    const doc = new GridDocument();
    const root = artboard(doc);
    const button = doc.createNode({
      type: 'text',
      tag: 'button',
      parentId: root,
      text: 'Save',
      styles: { backgroundColor: 'var(--color-primary)', transition: 'background-color 150ms ease' },
      states: { hover: { backgroundColor: 'var(--color-primary-container)' }, active: { transform: 'scale(0.98)' } },
    });
    expect(doc.getNode(button)?.states).toEqual({ hover: { backgroundColor: 'var(--color-primary-container)' }, active: { transform: 'scale(0.98)' } });
    doc.updateNode(button, { states: { focus: { outline: '2px solid var(--color-primary)' }, active: null } });
    expect(doc.getNode(button)?.states).toEqual({ hover: { backgroundColor: 'var(--color-primary-container)' }, focus: { outline: '2px solid var(--color-primary)' } });
    expect(compileStateCSS(doc.getNodes())).toBe(
      [
        `[data-gf-id="${button}"]:hover { background-color: var(--color-primary-container) !important; }`,
        `[data-gf-id="${button}"]:focus-visible { outline: 2px solid var(--color-primary) !important; }`,
      ].join('\n'),
    );
    // The canvas scopes real states to interact mode and adds a preview selector.
    expect(compileStateCSS(doc.getNodes(), { scope: ':host([data-interact])', preview: (s) => `[data-gf-preview="${s}"]` })).toContain(
      `:host([data-interact]) [data-gf-id="${button}"]:hover, [data-gf-id="${button}"][data-gf-preview="hover"] {`,
    );
    expect(() => doc.updateNode(button, { states: { disabled: {} } as never })).toThrow(/Unknown state "disabled"/);
    expect(treeIssues([{ type: 'frame', states: { hover: { colr: 'red' } } }])[0]).toContain('hover:');
    // Duplicates and exports carry them.
    const copy = doc.duplicateNode(button);
    expect(doc.getNode(copy)?.states?.hover).toEqual({ backgroundColor: 'var(--color-primary-container)' });
    expect(exportArtboardHTML(doc, root)).toContain(':focus-visible { outline: 2px solid var(--color-primary) !important; }');
    doc.updateNode(button, { states: { hover: null, focus: null } });
    expect(doc.getNode(button)?.states).toBeUndefined();
  });

  it('compiles a desktop override for widths above tablet only, so the two never apply together', () => {
    const doc = new GridDocument();
    const root = artboard(doc);
    const photo = doc.createNode({ type: 'frame', parentId: root, breakpoints: { tablet: { gap: '2px' }, desktop: { borderWidth: '16px' } } });
    expect(compileBreakpointCSS(doc.getNodes())).toBe(
      [
        `@media (width > 1024px) {\n  [data-gf-id="${photo}"] { border-width: 16px !important; }\n}`,
        `@media (max-width: 1024px) {\n  [data-gf-id="${photo}"] { gap: 2px !important; }\n}`,
      ].join('\n'),
    );
    // The canvas asks the same question of the artboard instead of the viewport.
    expect(compileBreakpointCSS(doc.getNodes(), (condition) => `@container artboard (${condition})`)).toContain('@container artboard (width > 1024px) {');
    expect(exportArtboardHTML(doc, root)).toContain('@media (width > 1024px) {');
    expect(treeIssues([{ type: 'frame', breakpoints: { desktop: { colr: 'red' } } }])[0]).toContain('desktop:');
  });

  it('emits wider breakpoints first so narrower ones win the cascade', () => {
    const doc = new GridDocument();
    const root = artboard(doc);
    const box = doc.createNode({
      type: 'frame',
      parentId: root,
      breakpoints: { mobile: { gap: '1px' }, tablet: { gap: '2px' } },
    });
    const css = compileBreakpointCSS(doc.getNodes());
    expect(css.indexOf('max-width: 1024px')).toBeGreaterThanOrEqual(0);
    expect(css.indexOf('max-width: 1024px')).toBeLessThan(css.indexOf('max-width: 600px'));
    expect(css).toContain(`[data-gf-id="${box}"] { gap: 2px !important; }`);
  });

  it('updates and removes styles', () => {
    const doc = new GridDocument();
    const root = artboard(doc);
    doc.updateNode(root, { styles: { display: 'grid', gap: 'var(--space-4)' } });
    doc.updateNode(root, { styles: { gap: null } });
    expect(doc.getNode(root)?.styles).toEqual({ display: 'grid' });
  });

  it('moves nodes and prevents cycles', () => {
    const doc = new GridDocument();
    const root = artboard(doc);
    const outer = doc.createNode({ type: 'frame', parentId: root });
    const inner = doc.createNode({ type: 'frame', parentId: outer });
    expect(() => doc.moveNode(outer, inner)).toThrow(/itself/);
    doc.moveNode(inner, root, outer);
    expect(doc.getChildren(root).map((n) => n.id)).toEqual([inner, outer]);
    doc.moveNode(inner, null);
    expect(doc.getNode(inner)?.frame).toBeDefined();
  });

  it('deletes descendants', () => {
    const doc = new GridDocument();
    const root = artboard(doc);
    const f = doc.createNode({ type: 'frame', parentId: root });
    doc.createNode({ type: 'text', parentId: f });
    doc.deleteNodes([root]);
    expect(doc.nodes.size).toBe(0);
  });

  it('round-trips snapshots and builds trees', () => {
    const doc = new GridDocument();
    seedLandingPage(doc);
    const copy = new GridDocument();
    copy.loadSnapshot(JSON.parse(JSON.stringify(doc.toSnapshot())));
    expect(copy.getTree()).toEqual(doc.getTree());
    expect(doc.getTree()[0]?.children.length).toBe(3);
  });

  it('syncs between replicas', () => {
    const a = new GridDocument();
    const b = new GridDocument(new Y.Doc());
    a.ydoc.on('update', (u: Uint8Array) => Y.applyUpdate(b.ydoc, u));
    const root = artboard(a);
    expect(b.getNode(root)?.name).toBe('A');
  });
});

describe('History', () => {
  it('makes each command one step and gestures one step', () => {
    const doc = new GridDocument();
    const history = new History(doc);
    const root = artboard(doc);
    doc.updateNode(root, { name: 'B' });
    history.beginGesture();
    for (let x = 1; x <= 5; x++) doc.updateNode(root, { frame: { x } });
    history.endGesture();
    history.undo();
    expect(doc.getNode(root)?.frame?.x).toBe(0);
    expect(doc.getNode(root)?.name).toBe('B');
    history.undo();
    expect(doc.getNode(root)?.name).toBe('A');
    history.redo();
    expect(doc.getNode(root)?.name).toBe('B');
  });

  it('does not track agent edits on the local stack', () => {
    const doc = new GridDocument();
    const history = new History(doc);
    const root = artboard(doc);
    doc.updateNode(root, { name: 'agent' }, ORIGIN_AGENT);
    history.undo();
    expect(doc.has(root)).toBe(false);
  });
});

describe('tokens', () => {
  it('flattens and resolves aliases', () => {
    const flat = flattenTokens(defaultTokens.tokens);
    expect(flat.find((t) => t.name === 'color.accent')).toMatchObject({
      cssVar: '--color-accent',
      value: 'var(--color-primary)',
      type: 'color',
    });
    expect(flat.find((t) => t.name === 'font-family.sans')?.value).toContain('system-ui, -apple-system');
  });

  it('compiles modes', () => {
    const css = compileTokensCSS(defaultTokens, ':host', (m) => `:host([data-theme="${m}"])`);
    expect(css).toContain('--space-4: 16px;');
    expect(css).toContain(':host([data-theme="dark"])');
  });
  it("adds and overrides a document's own tokens, undoably, for every consumer", () => {
    const doc = new GridDocument();
    const history = new History(doc);
    const board = artboard(doc);
    doc.setTokens({ 'color.ember-500': '#c2410c', 'font-size.h1': '{font-size.4xl}', 'space.18': '72px' });
    const flat = flattenTokens(doc.tokenSet().tokens);
    expect(flat.find((t) => t.name === 'color.ember-500')).toMatchObject({ cssVar: '--color-ember-500', type: 'color', value: '#c2410c' });
    expect(flat.find((t) => t.name === 'font-size.h1')?.value).toBe('var(--font-size-4xl)');
    expect(flat.find((t) => t.name === 'space.18')?.type).toBe('dimension');
    // Defaults aren't changed, and export ships the document's tokens.
    expect(flattenTokens(defaultTokens.tokens).find((t) => t.name === 'font-size.h1')?.value).toBe('var(--font-size-5xl)');
    expect(exportArtboardHTML(doc, board)).toContain('--color-ember-500: #c2410c;');

    doc.setTokens({ 'font-size.h1': null });
    expect(flattenTokens(doc.tokenSet().tokens).find((t) => t.name === 'font-size.h1')?.value).toBe('var(--font-size-5xl)');
    history.undo();
    expect(doc.getTokens()['font-size.h1']).toBe('{font-size.4xl}');

    const copy = new GridDocument();
    copy.loadSnapshot(doc.toSnapshot());
    expect(copy.getTokens()).toEqual(doc.getTokens());
  });

  it('checks document tokens and changes nothing when one is wrong', () => {
    const doc = new GridDocument();
    const issues = (entries: Record<string, string | null>) => {
      try {
        doc.setTokens(entries);
        return '';
      } catch (err) {
        return (err as Error).message;
      }
    };
    expect(issues({ 'color.ok': '#fff', 'color.bad': 'linear-gradient(red, blue)' })).toContain('"color.bad": expected a color');
    expect(doc.getTokens()).toEqual({});
    expect(issues({ 'color.x': 'red; background: url(x)' })).toContain('expected a color');
    expect(issues({ 'space.x': '12' })).toContain('expected a length');
    expect(issues({ 'font-family.x': 'Inter' })).toContain('add_fonts');
    expect(issues({ 'colour.x': '#fff' })).toContain('unknown group');
    expect(issues({ 'color.Ember': '#fff' })).toContain('kebab-case');
    doc.setTokens({ 'color.brand.500': '#c2410c' });
    expect(issues({ 'color.brand': '#fff' })).toContain('is a group');
    expect(issues({ 'color.accent.soft': '#fff' })).toContain('is a token, not a group');
    expect(issues({ 'color.x': '{color.nope}' })).toContain("isn't a token");
    expect(issues({ 'color.x': '{space.4}' })).toContain('another color token');
    expect(issues({ 'color.a': '{color.b}', 'color.b': '{color.a}' })).toContain('in a circle');
    expect(issues({ 'color.surface': null })).toContain('nothing to remove');
    expect(issues({ 'color.mix': 'color-mix(in oklab, var(--color-accent) 40%, white)', 'font-size.hero': 'clamp(40px, 6vw, 72px)' })).toBe('');
  });

  it("imports a file's tokens without overriding the document's own", () => {
    const doc = new GridDocument();
    doc.setTokens({ 'color.brand': '#111111' });
    const board = { id: 'a', type: 'frame', tag: 'main', name: 'A', parentId: null, index: 'a0', styles: {}, attributes: {}, frame: { x: 0, y: 0, width: 100, height: 100 } };
    const file = JSON.stringify({
      format: 'weft',
      version: 1,
      nodes: [board],
      tokens: { 'color.brand': '#222222', 'color.ember': '#c2410c', 'color.glow': '{color.ember}', 'color.bad': 'url(x)', 'color.lost': '{color.bad}' },
    });
    doc.importFile(readWeftFile(file));
    expect(doc.getTokens()).toEqual({ 'color.brand': '#111111', 'color.ember': '#c2410c', 'color.glow': '{color.ember}' });
  });
});

describe('themes', () => {
  it('declares every token in a theme block, so aliases follow an overridden primitive', () => {
    const css = compileTokensCSS({ tokens: defaultTokens.tokens, modes: { ember: { color: { primary: { $value: '#c2410c' } } } } }, ':host', (m) => `[data-theme="${m}"]`);
    const block = css.slice(css.indexOf('[data-theme="ember"]'));
    expect(block).toContain('--color-primary: #c2410c;');
    expect(block).toContain('--color-accent: var(--color-primary);');
    expect(block).toContain('--space-4: 16px;');
  });

  it('creates themes over existing tokens, applies them to frames, and undoes', () => {
    const doc = new GridDocument();
    const history = new History(doc);
    const board = artboard(doc);
    const section = doc.createNode({ type: 'frame', parentId: board, tag: 'section' });
    const title = doc.createNode({ type: 'text', parentId: section, text: 'Hi' });
    expect(doc.getThemeNames()).toEqual(['dark']);

    doc.setTokens({ 'color.ember-500': '#c2410c' });
    doc.setTheme('ember', { 'color.primary': '{color.ember-500}', 'color.surface': '#fff7ed' });
    expect(doc.getThemeNames()).toEqual(['dark', 'ember']);
    const ember = flattenTokens(doc.tokenSet().modes!.ember!);
    expect(ember.find((t) => t.name === 'color.primary')?.value).toBe('var(--color-ember-500)');

    // The document can override the built-in dark theme too; its other overrides stay.
    doc.setTheme('dark', { 'color.primary': '#f97316' });
    const dark = flattenTokens(doc.tokenSet().modes!.dark!);
    expect(dark.find((t) => t.name === 'color.primary')?.value).toBe('#f97316');
    expect(dark.find((t) => t.name === 'color.surface')?.value).toBe(materialScheme(DEFAULT_SEED, { variant: 'fidelity', dark: true }).surface);

    doc.updateNode(board, { theme: 'ember' });
    doc.updateNode(section, { theme: 'dark' });
    expect(doc.getNode(board)?.theme).toBe('ember');
    expect(() => doc.updateNode(title, { theme: 'dark' })).toThrow('Only frames take a theme');
    expect(() => doc.updateNode(board, { theme: 'nope' })).toThrow('Unknown theme "nope"');

    const html = exportArtboardHTML(doc, board);
    expect(html).toContain(`data-gf-id="${board}" data-theme="ember"`);
    expect(html).toContain('[data-theme="ember"] {');
    expect(html).toContain('[data-theme="dark"] {');

    doc.updateNode(section, { theme: null });
    expect(doc.getNode(section)?.theme).toBeUndefined();
    expect(exportArtboardHTML(doc, board)).not.toContain('[data-theme="dark"]');
    history.undo();
    expect(doc.getNode(section)?.theme).toBe('dark');

    // Removing a theme clears it from frames, as one step; the built-in dark stays.
    doc.removeTheme('ember');
    expect(doc.getNode(board)?.theme).toBeUndefined();
    history.undo();
    expect(doc.getNode(board)?.theme).toBe('ember');
    doc.removeTheme('dark');
    expect(doc.getNode(section)?.theme).toBe('dark');
    expect(doc.getThemes()).toEqual({ ember: { 'color.primary': '{color.ember-500}', 'color.surface': '#fff7ed' } });
  });

  it('checks theme names and overrides, and changes nothing when one is wrong', () => {
    const doc = new GridDocument();
    const issues = (name: string, entries: Record<string, string | null>) => {
      try {
        doc.setTheme(name, entries);
        return '';
      } catch (err) {
        return (err as Error).message;
      }
    };
    expect(issues('Ember', {})).toContain('kebab-case');
    expect(issues('default', {})).toContain('without a theme');
    expect(issues('ember', { 'color.surface': '#000', 'color.brand': '#111' })).toContain(`"color.brand" isn't a token`);
    expect(doc.getThemes()).toEqual({});
    expect(issues('ember', { 'space.4': 'red' })).toContain('expected a length');
    expect(issues('ember', { 'font-family.sans': 'Inter' })).toContain('through their roles');
    expect(issues('ember', { 'font-family.heading': 'Inter' })).toContain('a reference to a font');
    expect(issues('ember', { 'font-family.heading': '{color.accent}' })).toContain('another font-family token');
    expect(issues('ember', { 'color.surface': '{color.nope}' })).toContain("isn't a token");
    expect(issues('ember', { 'color.primary': '{color.accent}' })).toContain('in a circle');
    expect(issues('ember', { 'color.surface': null })).toContain('nothing to remove');
    expect(issues('ember', { 'color.surface': '{color.inverse-surface}', 'space.4': '20px' })).toBe('');
  });

  it('points the font roles at document fonts, per document and per theme', () => {
    const doc = new GridDocument();
    const board = artboard(doc);
    doc.addFonts([{ family: 'Fraunces' }, { family: 'Inter' }]);
    doc.setTokens({ 'font-family.heading': '{font-family.fraunces}', 'font-family.body': '{font-family.inter}' });
    expect(() => doc.setTokens({ 'font-family.inter': '{font-family.fraunces}' })).toThrow('font-family.heading and font-family.body');
    doc.setTheme('plain', { 'font-family.heading': '{font-family.inter}' });
    doc.updateNode(board, { theme: 'plain' });

    const css = compileTokensCSS(doc.tokenSet());
    expect(css).toContain('--font-family-heading: var(--font-family-fraunces);');
    expect(css).toMatch(/\[data-theme="plain"\] \{[^}]*--font-family-heading: var\(--font-family-inter\);/);
    expect([...modeChangedVars(doc.tokenSet(), 'plain')]).toEqual(['--font-family-heading']);
    expect(DEFAULT_ARTBOARD_STYLES.fontFamily).toBe('var(--font-family-body)');

    // A font a role points at can't be removed out from under it.
    expect(() => doc.removeFonts(['Fraunces'])).toThrow('font-family.heading uses {font-family.fraunces}');
    expect(() => doc.removeFonts(['Inter'])).toThrow('in the plain theme');
    doc.setTokens({ 'font-family.heading': null });
    doc.removeFonts(['Fraunces']);
    expect(doc.getFonts().map((f) => f.family)).toEqual(['Inter']);
  });

  it('round-trips themes through snapshots and files, and drops themes a document lacks from pasted layers', () => {
    const doc = new GridDocument();
    const board = artboard(doc);
    doc.setTheme('ember', { 'color.surface': '#fff7ed' });
    doc.updateNode(board, { theme: 'ember' });

    const copy = new GridDocument();
    copy.loadSnapshot(doc.toSnapshot());
    expect(copy.getThemes()).toEqual(doc.getThemes());
    expect(copy.getNode(board)?.theme).toBe('ember');

    // Opening the file elsewhere brings its themes; the document's own win.
    const other = new GridDocument();
    other.setTheme('ember', { 'color.surface': '#000000' });
    other.importFile(readWeftFile(JSON.stringify({ ...doc.toSnapshot(), themes: { ember: { 'color.surface': '#fff7ed' }, sea: { 'color.accent': '#0ea5e9', 'color.bad': '#fff' } } })));
    expect(other.getThemes()).toEqual({ ember: { 'color.surface': '#000000' }, sea: { 'color.accent': '#0ea5e9' } });

    const bare = new GridDocument();
    const [pasted] = bare.insertTrees(doc.getTree(board), { parentId: null });
    expect(bare.getNode(pasted!)?.theme).toBeUndefined();
  });
});

describe('align and distribute', () => {
  const board = (doc: GridDocument, x: number, y: number, width: number, height: number) =>
    doc.createNode({ type: 'frame', frame: { x, y, width, height } });

  it('aligns and distributes artboards by frame, as one undo step', () => {
    const doc = new GridDocument();
    const history = new History(doc);
    const a = board(doc, 0, 0, 100, 100);
    const b = board(doc, 300, 40, 200, 50);
    const c = board(doc, 900, 10, 100, 80);
    const xs = () => [a, b, c].map((id) => doc.getNode(id)!.frame!.x);
    const ys = () => [a, b, c].map((id) => doc.getNode(id)!.frame!.y);

    expect(doc.alignNodes([a, b, c], 'bottom')).toEqual([b, c]);
    expect(ys()).toEqual([0, 50, 20]);
    history.undo();
    expect(ys()).toEqual([0, 40, 10]);

    doc.alignNodes([a, b, c], 'middle');
    expect(ys()).toEqual([0, 25, 10]);
    doc.alignNodes([a, b], 'right');
    expect(xs()).toEqual([400, 300, 900]);

    // b (0..200), a, c (900..1000): 600px of space left over makes 300px gaps; the outer two stay put.
    doc.updateNode(a, { frame: { x: 300 } });
    doc.updateNode(b, { frame: { x: 0 } });
    doc.distributeNodes([a, b, c], 'horizontal');
    expect(xs()).toEqual([500, 0, 900]);

    expect(() => doc.alignNodes([a], 'left')).toThrow(/at least two/);
    expect(() => doc.distributeNodes([a, b], 'vertical')).toThrow(/at least three/);
  });

  it('maps element alignment to flex and grid CSS on the child or parent', () => {
    const doc = new GridDocument();
    const root = artboard(doc);
    const row = doc.createNode({ type: 'frame', parentId: root, styles: { display: 'flex' } });
    const col = doc.createNode({ type: 'frame', parentId: root, styles: { display: 'flex', flexDirection: 'column' } });
    const grid = doc.createNode({ type: 'frame', parentId: root, styles: { display: 'grid' } });
    const block = doc.createNode({ type: 'frame', parentId: root, name: 'Plain' });
    const inRow = doc.createNode({ type: 'text', parentId: row });
    const inCol = doc.createNode({ type: 'text', parentId: col });
    const inGrid = doc.createNode({ type: 'text', parentId: grid });
    const inBlock = doc.createNode({ type: 'text', parentId: block });
    const styles = (id: string) => doc.getNode(id)!.styles;

    expect(doc.alignNodes([inRow], 'center')).toEqual([row]);
    expect(styles(row).justifyContent).toBe('center');
    doc.alignNodes([inRow], 'bottom');
    expect(styles(inRow).alignSelf).toBe('end');
    doc.alignNodes([inCol], 'right');
    expect(styles(inCol).alignSelf).toBe('end');
    doc.alignNodes([inCol], 'top');
    expect(styles(col).justifyContent).toBe('start');
    doc.alignNodes([inGrid], 'center');
    doc.alignNodes([inGrid], 'middle');
    expect(styles(inGrid)).toMatchObject({ justifySelf: 'center', alignSelf: 'center' });
    expect(() => doc.alignNodes([inBlock], 'left')).toThrow(/"Plain" isn't a flex or grid/);

    doc.distributeNodes([inRow], 'horizontal');
    expect(styles(row).justifyContent).toBe('space-between');
    expect(() => doc.distributeNodes([inRow], 'vertical')).toThrow(/in a row/);
    expect(() => doc.distributeNodes([inGrid], 'horizontal')).toThrow(/grid/);
    // planning never mutates
    expect(doc.planAlign([inCol], 'bottom')).toEqual([{ id: col, patch: { styles: { justifyContent: 'end' } } }]);
    expect(styles(col).justifyContent).toBe('start');
  });
});

describe('duplicateNode', () => {
  it('deep-copies a subtree with fresh ids right after the original, as one undo step', () => {
    const doc = new GridDocument();
    const history = new History(doc);
    const root = artboard(doc);
    const card = doc.createNode({ type: 'frame', parentId: root, name: 'Card', styles: { gap: '4px' }, breakpoints: { mobile: { gap: '2px' } } });
    doc.createNode({ type: 'text', parentId: card, text: 'hi', attributes: { title: 't' } });
    const last = doc.createNode({ type: 'text', parentId: root, text: 'end' });
    doc.updateNode(card, { hidden: true });

    const copy = doc.duplicateNode(card);
    expect(doc.getChildren(root).map((n) => n.id)).toEqual([card, copy, last]);
    const [tree] = doc.getTree(copy);
    expect(tree).toMatchObject({ name: 'Card', hidden: true, styles: { gap: '4px' }, breakpoints: { mobile: { gap: '2px' } } });
    expect(tree!.children[0]).toMatchObject({ text: 'hi', attributes: { title: 't' } });
    expect(tree!.children[0]!.id).not.toBe(doc.getChildren(card)[0]!.id);
    expect(() => doc.duplicateNode(card, { frame: { width: 10 } })).toThrow(/Only artboards/);

    history.undo();
    expect(doc.getChildren(root).map((n) => n.id)).toEqual([card, last]);
  });

  it('clones an artboard at another width, beside the artboards on its row', () => {
    const doc = new GridDocument();
    const a = doc.createNode({ type: 'frame', name: 'Page', frame: { x: 0, y: 0, width: 1440, height: 900 } });
    doc.createNode({ type: 'frame', name: 'Other row', frame: { x: 5000, y: 2000, width: 100, height: 100 } });
    doc.createNode({ type: 'frame', name: 'Same row', frame: { x: 1600, y: 400, width: 400, height: 900 } });
    const mobile = doc.duplicateNode(a, { name: 'Page — Mobile', frame: { width: 390 } });
    expect(doc.getNode(mobile)).toMatchObject({ name: 'Page — Mobile', frame: { x: 2100, y: 0, width: 390, height: 900 } });
  });
});

describe('artboard heightMode', () => {
  it('defaults new artboards without a frame to hug; explicit frames stay fixed', () => {
    const doc = new GridDocument();
    expect(doc.getNode(doc.createNode({ type: 'frame' }))?.frame?.heightMode).toBe('hug');
    expect(doc.getNode(artboard(doc))?.frame).toEqual({ x: 0, y: 0, width: 100, height: 100 });
  });

  it('setting a height without a mode makes the artboard fixed; width keeps hug', () => {
    const doc = new GridDocument();
    const a = doc.createNode({ type: 'frame' });
    doc.updateNode(a, { frame: { width: 390 } });
    expect(doc.getNode(a)?.frame?.heightMode).toBe('hug');
    doc.updateNode(a, { frame: { height: 640, heightMode: 'hug' } });
    expect(doc.getNode(a)?.frame).toMatchObject({ height: 640, heightMode: 'hug' });
    doc.updateNode(a, { frame: { height: 500 } });
    expect(doc.getNode(a)?.frame?.heightMode).toBeUndefined();
    expect(() => doc.updateNode(a, { frame: { heightMode: 'auto' as never } })).toThrow(/heightMode/);
  });

  it('clones at another width hug their content unless a height is given', () => {
    const doc = new GridDocument();
    const a = artboard(doc);
    expect(doc.getNode(doc.duplicateNode(a, { frame: { width: 390 } }))?.frame?.heightMode).toBe('hug');
    expect(doc.getNode(doc.duplicateNode(a, { frame: { width: 390, height: 700 } }))?.frame?.heightMode).toBeUndefined();
    expect(doc.getNode(doc.duplicateNode(a))?.frame?.heightMode).toBeUndefined();
  });
});

describe('clipboard', () => {
  it('copies outermost subtrees in document order and pastes them with fresh ids, as one undo step', () => {
    const doc = new GridDocument();
    const history = new History(doc);
    const root = artboard(doc);
    const a = doc.createNode({ type: 'frame', parentId: root, name: 'A1', styles: { gap: '4px' } });
    const inner = doc.createNode({ type: 'text', parentId: a, text: 'inner' });
    const b = doc.createNode({ type: 'text', parentId: root, text: 'b' });

    const trees = doc.copyNodes([b, inner, a]);
    expect(trees.map((t) => t.id)).toEqual([a, b]);
    const json = JSON.stringify({ format: 'weft-clipboard', version: 1, nodes: trees });

    const pasted = doc.insertTrees(readClipboard(json), { parentId: root, beforeId: b });
    expect(pasted).toHaveLength(2);
    expect(pasted).not.toContain(a);
    expect(doc.getChildren(root).map((n) => n.id)).toEqual([a, ...pasted, b]);
    expect(doc.getTree(pasted[0]!)[0]).toMatchObject({ name: 'A1', styles: { gap: '4px' }, children: [{ text: 'inner' }] });

    history.undo();
    expect(doc.getChildren(root).map((n) => n.id)).toEqual([a, b]);
  });

  it('pastes artboards beside their row and refuses loose elements on the page', () => {
    const doc = new GridDocument();
    const root = artboard(doc);
    const el = doc.createNode({ type: 'text', parentId: root, text: 'x' });
    const [copy] = doc.insertTrees(doc.copyNodes([root]), { parentId: null });
    expect(doc.getNode(copy!)).toMatchObject({ parentId: null, frame: { x: 200, y: 0, width: 100 } });
    expect(() => doc.insertTrees(doc.copyNodes([el]), { parentId: null })).toThrow(/paste into/);
  });

  it('pastes artboards at a point, keeping their places relative to the first', () => {
    const doc = new GridDocument();
    const a = artboard(doc);
    const b = doc.createNode({ type: 'frame', frame: { x: 300, y: 50, width: 100, height: 80 } });
    const [ca, cb] = doc.insertTrees(doc.copyNodes([a, b]), { parentId: null, at: { x: 40.4, y: 900 } });
    expect(doc.getNode(ca!)?.frame).toMatchObject({ x: 40, y: 900 });
    expect(doc.getNode(cb!)?.frame).toMatchObject({ x: 340, y: 950, width: 100, height: 80 });
  });

  it('validates pasted content like any create, atomically', () => {
    const doc = new GridDocument();
    const root = artboard(doc);
    const payload = (nodes: unknown[]) => JSON.stringify({ format: 'weft-clipboard', version: 1, nodes });
    expect(() => readClipboard('plain text')).toThrow(GridError);
    expect(() => readClipboard(payload([{ type: 'script', children: [] }]))).toThrow(/Malformed/);
    expect(() => readClipboard(payload([{ type: 'text', text: 42, children: [] }]))).toThrow(/Malformed/);
    const evil = readClipboard(
      payload([
        { type: 'text', text: 'ok', children: [] },
        { type: 'frame', attributes: { onclick: 'alert(1)' }, children: [] },
      ]),
    );
    const before = doc.getNodes().length;
    expect(() => doc.insertTrees(evil, { parentId: root })).toThrow(/Event handler/);
    expect(doc.getNodes()).toHaveLength(before);
    expect(() => doc.insertTrees(readClipboard(payload([{ type: 'text', styles: { color: 'red; x: url(y)' }, children: [] }])), { parentId: root })).toThrow(/forbidden/);
  });
});

describe('weft files', () => {
  it('round-trips a document: artboards beside the existing ones, fonts, one undo step', () => {
    const source = new GridDocument();
    seedLandingPage(source);
    source.addFonts([{ family: 'Inter', weights: [400, 700] }]);
    const [page] = source.getTree();
    const json = JSON.stringify(source.toSnapshot());

    const doc = new GridDocument();
    const history = new History(doc);
    const mine = artboard(doc);
    const [id] = doc.importFile(readWeftFile(json));
    const [copy] = doc.getTree(id!);
    expect(copy!.id).not.toBe(page!.id);
    expect(copy!.name).toBe(page!.name);
    expect(JSON.stringify(copy!.children.map((c) => c.name))).toBe(JSON.stringify(page!.children.map((c) => c.name)));
    expect(copy!.frame!.x).toBeGreaterThan(doc.getNode(mine)!.frame!.x);
    expect(doc.getFonts()).toEqual([{ family: 'Inter', weights: [400, 700] }]);

    history.undo();
    expect(doc.getChildren(null).map((n) => n.id)).toEqual([mine]);
    expect(doc.getFonts()).toEqual([]);
  });

  it('rejects bad files without changing anything, and drops unknown fonts', () => {
    const doc = new GridDocument();
    const file = (nodes: unknown[], fonts?: unknown[]) => JSON.stringify({ format: 'weft', version: 1, nodes, fonts });
    const board = { id: 'a', type: 'frame', tag: 'main', name: 'A', parentId: null, index: 'a0', styles: {}, attributes: {}, frame: { x: 0, y: 0, width: 100, height: 100 } };
    expect(() => readWeftFile('nope')).toThrow(/Not a Weft file/);
    expect(() => readWeftFile(JSON.stringify({ format: 'weft-clipboard', version: 1, nodes: [] }))).toThrow(/Not a Weft file/);
    expect(() => readWeftFile(file([{ ...board, frame: undefined }]))).toThrow(/not an artboard/);
    expect(() => readWeftFile(file([{ ...board, type: 'script' }]))).toThrow(/Malformed/);
    const evil = readWeftFile(file([board, { ...board, id: 'b', parentId: 'a', type: 'text', tag: 'p', frame: undefined, styles: { color: 'red; x: url(y)' } }]));
    expect(() => doc.importFile(evil)).toThrow(/forbidden/);
    expect(doc.getChildren(null)).toEqual([]);
    // A cycle is never reached from the roots.
    expect(readWeftFile(file([board, { ...board, id: 'x', parentId: 'y', frame: undefined }, { ...board, id: 'y', parentId: 'x', frame: undefined }])).artboards).toHaveLength(1);
    expect(readWeftFile(file([board], [{ family: 'Not A Font' }, { family: 'inter', weights: [400, 999] }])).fonts).toEqual([{ family: 'Inter', weights: [400] }]);
  });

  it('repairs gradients saved in color properties when opening a file', () => {
    const doc = new GridDocument();
    const gradient = 'linear-gradient(180deg, #fff 0%, #f9fafb 100%)';
    const board = {
      id: 'a', type: 'frame', tag: 'main', name: 'A', parentId: null, index: 'a0', attributes: {}, frame: { x: 0, y: 0, width: 100, height: 100 },
      styles: { backgroundColor: gradient, color: 'linear-gradient(red, blue)' },
      breakpoints: { mobile: { backgroundColor: 'radial-gradient(red, blue)' } },
    };
    const [id] = doc.importFile(readWeftFile(JSON.stringify({ format: 'weft', version: 1, nodes: [board] })));
    const node = doc.getNode(id!)!;
    expect(node.styles).toEqual({ backgroundImage: gradient });
    expect(node.breakpoints).toEqual({ mobile: { backgroundImage: 'radial-gradient(red, blue)' } });
  });

  it('repairs gradients stored in a document, and copies layers that still have them', () => {
    const doc = new GridDocument();
    const board = doc.createNode({ type: 'frame', name: 'Board', frame: { x: 0, y: 0, width: 400, height: 300 } });
    const card = doc.createNode({ type: 'frame', parentId: board, styles: { backgroundImage: 'linear-gradient(#000, #111)' } });
    // Saved before color properties rejected gradients.
    const stored = (id: string) => doc.nodes.get(id)!.get('styles') as Y.Map<string>;
    stored(board).set('backgroundColor', 'linear-gradient(#fff, #eee)');
    stored(card).set('backgroundColor', 'linear-gradient(#fff, #eee)');

    const copy = doc.duplicateNode(board);
    expect(doc.getNode(copy)!.styles).toEqual({ backgroundImage: 'linear-gradient(#fff, #eee)' });
    expect(doc.getTree(copy)[0]!.children[0]!.styles).toEqual({ backgroundImage: 'linear-gradient(#000, #111)' });

    expect(doc.repairGradients()).toBe(2);
    expect(doc.getNode(board)!.styles).toEqual({ backgroundImage: 'linear-gradient(#fff, #eee)' });
    expect(doc.getNode(card)!.styles).toEqual({ backgroundImage: 'linear-gradient(#000, #111)' });
    expect(doc.repairGradients()).toBe(0);
  });
});

describe('validation', () => {
  it('suggests the property to use for unknown styles', () => {
    expect(styleIssues({ 'padding-left': '4px' })).toEqual(['Unknown style property "padding-left" (use "paddingLeft")']);
    expect(styleIssues({ colour: 'red' })[0]).toContain('did you mean "color"?');
    expect(styleIssues({ background: 'red' })[0]).toContain('use backgroundColor, or backgroundImage for a gradient');
    expect(styleIssues({ marginTop: '4px', whiteSpace: 'nowrap', textDecoration: 'underline', borderLeft: '2px solid red' })).toEqual([]);
  });

  it('takes standard CSS beyond the basics, still without external resources', () => {
    expect(
      styleIssues({
        textWrap: 'balance',
        borderTopLeftRadius: 'var(--radius-lg)',
        backgroundClip: 'text',
        backdropFilter: 'blur(12px)',
        clipPath: 'polygon(0 0, 100% 0, 100% 80%, 0 100%)',
        WebkitLineClamp: '3',
        fontVariationSettings: '"FILL" 1',
        placeItems: 'center',
      }),
    ).toEqual([]);
    expect(styleIssues({ clipPath: 'url(#shape)' })[0]).toContain("can't load external resources");
    expect(styleIssues({ float: 'left' })[0]).toContain('use flex or grid');
    expect(styleIssues({ transition: 'all 0.2s' })).toEqual([]);
    expect(styleIssues({ animation: 'spin 1s' })[0]).toContain('use states');
    expect(styleIssues({ borderTopLeftRadious: '4px' })[0]).toContain('did you mean "borderTopLeftRadius"?');
    expect(styleIssues({ textDecorationColor: 'linear-gradient(red, blue)' })[0]).toContain('takes a color, not a gradient');
  });

  it('allows gradients but nothing the browser would fetch', () => {
    expect(styleIssues({ backgroundImage: 'linear-gradient(90deg, #fff, var(--color-accent))' })).toEqual([]);
    for (const value of ['url(https://x.example/a.png)', 'image-set("a.png" 1x)', 'linear-gradient(red, blue), URL( x )', 'u\\72l(x)']) {
      expect(styleIssues({ backgroundImage: value })[0]).toMatch(/external resources/);
    }
    expect(styleIssues({ boxShadow: '0 0 0 1px url(x)' })[0]).toMatch(/external resources/);
  });

  it('rejects gradients in color properties, which CSS would drop', () => {
    expect(styleIssues({ backgroundColor: 'linear-gradient(180deg, #fff, #f9fafb)' })).toEqual([
      'Style "backgroundColor" takes a color, not a gradient: put the gradient in backgroundImage',
    ]);
    expect(styleIssues({ color: 'conic-gradient(red, blue)' })).toEqual(['Style "color" takes a color, not a gradient']);
    expect(styleIssues({ backgroundColor: 'color-mix(in srgb, var(--color-accent) 20%, transparent)' })).toEqual([]);
  });

  it('lets headings and paragraphs hold inline spans', () => {
    const doc = new GridDocument();
    const h1 = doc.createNode({ type: 'frame', tag: 'h1', parentId: artboard(doc) });
    doc.createNode({ type: 'text', tag: 'span', parentId: h1, text: 'Hi' });
    expect(() => doc.createNode({ type: 'text', tag: 'section' as never, parentId: h1 })).toThrow(/use type "frame"/);
  });

  it('lists every problem in a tree with its path, and throws them together', () => {
    const issues = treeIssues([{ type: 'frame', styles: { colr: 'x' }, children: [{ type: 'text', children: [{ type: 'text' }] }] }]);
    expect(issues).toEqual([
      'nodes[0]: Unknown style property "colr" (did you mean "color"?)',
      'nodes[0].children[0]: Text nodes cannot have children (make it a frame with the same tag and span text children)',
    ]);
    const doc = new GridDocument();
    expect(() => doc.createNode({ type: 'frame', styles: { colr: 'x', bg: 'y' } as never, attributes: { onclick: 'x' } })).toThrow(/3 problems/);
  });
});

describe('exportArtboardHTML', () => {
  it('renders the tree with tokens, reset, escaped content and @media breakpoints', async () => {
    const { exportArtboardHTML } = await import('./export');
    const doc = new GridDocument();
    const board = doc.createNode({ type: 'frame', tag: 'main', name: 'Page <1>', frame: { x: 0, y: 0, width: 800, height: 600, heightMode: 'hug' } });
    const h1 = doc.createNode({ type: 'frame', tag: 'h1', parentId: board, styles: { fontSize: '40px' }, breakpoints: { mobile: { fontSize: '28px' } } });
    doc.createNode({ type: 'text', tag: 'span', parentId: h1, text: '<script>alert(1)</script> & co' });
    doc.createNode({ type: 'text', tag: 'a', parentId: board, text: 'x', attributes: { href: '/a?b="c"' } });
    const gone = doc.createNode({ type: 'text', parentId: board, text: 'hidden' });
    doc.updateNode(gone, { hidden: true });

    const html = exportArtboardHTML(doc, board);
    expect(html).toContain('<title>Page &lt;1&gt;</title>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; &amp; co');
    expect(html).not.toContain('<script>');
    expect(html).toContain('href="/a?b=&quot;c&quot;"');
    expect(html).toContain(`<h1 data-gf-id="${h1}" style="font-size: 40px">`);
    expect(html).toMatch(/@media \(max-width: 600px\)[\s\S]*font-size: 28px !important/);
    expect(html).toContain('.weft-artboard { width: 800px; height: auto;');
    expect(html).toMatch(/--space-4:/);
    expect(html).toContain('display: none');
    expect(exportArtboardHTML(doc, board, { width: 390 })).toContain('width: 390px');
    expect(() => exportArtboardHTML(doc, h1)).toThrow(/not an artboard/);
  });
});

describe('icons', () => {
  it('finds Material Symbols names by name and meaning, and adds the icon fonts to the catalog', async () => {
    const { searchIcons, isIconName, ICON_FONTS } = await import('./icons');
    const { findFont, defaultWeights, fontStack } = await import('./fonts');
    expect(searchIcons('search')[0]!.name).toBe('search');
    expect(searchIcons('heart').map((i) => i.name)).toContain('favorite');
    expect(searchIcons('pin', 5).map((i) => i.name)).toContain('location_on');
    expect(searchIcons('chevron down', 10).map((i) => i.name)).toContain('expand_more');
    expect(searchIcons('', 3)).toHaveLength(3);
    expect(isIconName('expand_more')).toBe(true);
    expect(isIconName('chevron_down')).toBe(false);
    for (const family of ICON_FONTS) expect(findFont(family)?.category).toBe('icons');
    expect(defaultWeights(findFont('Material Symbols Rounded')!)).toEqual([400]);
    expect(fontStack('Material Symbols Outlined')).toEqual(['"Material Symbols Outlined"']);
  });
});

describe('fonts', () => {
  it('searches the bundled catalog and builds tokens and Google URLs', async () => {
    const { searchFonts, findFont, fontSlug, withFontTokens, googleFontsCSSUrl, encodeFontQuery, decodeFontQuery } = await import('./fonts');
    const { defaultTokens } = await import('./default-tokens');
    const { flattenTokens } = await import('./tokens');
    expect(searchFonts('inter')[0]!.family).toBe('Inter');
    expect(searchFonts('playfair').map((f) => f.family)).toContain('Playfair Display');
    expect(searchFonts('', { category: 'monospace', limit: 3 }).every((f) => f.category === 'monospace')).toBe(true);
    expect(findFont('PLAYFAIR display')?.category).toBe('serif');
    expect(fontSlug('Playfair Display')).toBe('playfair-display');

    const fonts = [{ family: 'Playfair Display', weights: [700, 400] }, { family: 'Inter', weights: [400] }];
    const tokens = flattenTokens(withFontTokens(defaultTokens, fonts).tokens);
    expect(tokens.find((t) => t.cssVar === '--font-family-playfair-display')!.value).toBe('"Playfair Display", Georgia, serif');
    expect(tokens.find((t) => t.cssVar === '--font-family-sans')).toBeDefined();
    expect(googleFontsCSSUrl(fonts)).toBe('https://fonts.googleapis.com/css2?family=Inter:wght@400&family=Playfair+Display:wght@400;700&display=swap');
    // Icon fonts load their FILL axis, so fontVariationSettings "'FILL' 1" draws filled icons.
    const icons = [{ family: 'Material Symbols Rounded', weights: [400] }];
    expect(googleFontsCSSUrl(icons)).toBe('https://fonts.googleapis.com/css2?family=Material+Symbols+Rounded:wght,FILL@400,0..1&display=swap');
    expect(googleFontsCSSUrl(icons, undefined, { iconFill: false })).toBe('https://fonts.googleapis.com/css2?family=Material+Symbols+Rounded:wght@400&display=swap');
    expect(decodeFontQuery(encodeFontQuery(fonts))).toEqual([{ family: 'Inter', weights: [400] }, { family: 'Playfair Display', weights: [400, 700] }]);
    expect(decodeFontQuery('Nope:400|Inter:999|<x>')).toEqual([{ family: 'Inter', weights: [400, 500, 600, 700] }]);
  });

  it('adds and removes document fonts as undoable, validated commands', () => {
    const doc = new GridDocument();
    const history = new History(doc);
    expect(doc.addFonts([{ family: 'inter' }])).toEqual([{ family: 'Inter', weights: [400, 500, 600, 700] }]);
    doc.addFonts([{ family: 'Inter', weights: [800] }]);
    expect(doc.getFonts()).toEqual([{ family: 'Inter', weights: [400, 500, 600, 700, 800] }]);
    expect(() => doc.addFonts([{ family: 'Comic Sans MS' }, { family: 'Inter', weights: [450] }])).toThrow(/2 problems[\s\S]*Unknown font[\s\S]*no weight 450/);
    history.undo();
    expect(doc.getFonts()[0]!.weights).not.toContain(800);
    doc.removeFonts(['inter']);
    expect(doc.getFonts()).toEqual([]);
    expect(() => doc.removeFonts(['Lora'])).toThrow(/Not in this document/);
  });

  it('round-trips fonts through snapshots and exports them', async () => {
    const { exportArtboardHTML } = await import('./export');
    const doc = new GridDocument();
    const board = doc.createNode({ type: 'frame', name: 'A', frame: { x: 0, y: 0, width: 400, height: 300 } });
    doc.addFonts([{ family: 'Lora', weights: [400] }]);
    const copy = new GridDocument();
    copy.loadSnapshot(doc.toSnapshot());
    expect(copy.getFonts()).toEqual([{ family: 'Lora', weights: [400] }]);
    const html = exportArtboardHTML(doc, board);
    expect(html).toContain('<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Lora:wght@400&amp;display=swap">');
    expect(html).toContain('--font-family-lora: "Lora", Georgia, serif;');
    expect(exportArtboardHTML(doc, board, { fontCSSUrl: null })).not.toContain('<link rel="stylesheet"');
  });
});

describe('images', () => {
  const hash = 'a'.repeat(64);
  const src = `asset:${hash}.png`;

  it('sniffs image types from their bytes', async () => {
    const { sniffImage } = await import('./assets');
    expect(sniffImage(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))).toBe('png');
    expect(sniffImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('jpg');
    expect(sniffImage(new TextEncoder().encode('RIFF\0\0\0\0WEBPVP8 '))).toBe('webp');
    expect(sniffImage(new TextEncoder().encode('GIF89a'))).toBe('gif');
    expect(sniffImage(new TextEncoder().encode('\0\0\0\x1cftypavif'))).toBe('avif');
    expect(sniffImage(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
  });

  it('takes uploaded assets and small data URIs as src, never remote URLs, and needs alt text', () => {
    const doc = new GridDocument();
    const root = artboard(doc);
    const img = doc.createNode({ type: 'frame', tag: 'img', parentId: root, attributes: { src, alt: 'A dog' } });
    doc.createNode({ type: 'frame', tag: 'img', parentId: root, attributes: { src: 'data:image/svg+xml,%3Csvg%2F%3E', alt: '' } });
    expect(() => doc.createNode({ type: 'frame', tag: 'img', parentId: root, attributes: { src: 'https://x.example/a.png', alt: 'x' } })).toThrow(/remote URLs/);
    expect(() => doc.createNode({ type: 'frame', tag: 'img', parentId: root, attributes: { src: `asset:${hash}.svg`, alt: 'x' } })).toThrow(/uploaded image/);
    expect(() => doc.createNode({ type: 'frame', tag: 'img', parentId: root, attributes: { src, srcset: `${src} 2x`, alt: 'x' } })).toThrow(/srcset/);
    expect(() => doc.createNode({ type: 'frame', tag: 'img', parentId: root, attributes: { src } })).toThrow(/alt/);
    expect(() => doc.createNode({ type: 'frame', tag: 'img', parentId: root, attributes: { src: `data:image/png;base64,${'A'.repeat(100_001)}`, alt: '' } })).toThrow(/too large/);
    expect(() => doc.updateNode(img, { attributes: { alt: null } })).toThrow(/alt/);
    const div = doc.createNode({ type: 'frame', parentId: root });
    expect(() => doc.updateNode(div, { tag: 'img' })).toThrow(/alt/);
    doc.updateNode(div, { tag: 'img', attributes: { alt: '' } });
    expect(treeIssues([{ type: 'frame', tag: 'img', attributes: { src } }])).toEqual([expect.stringMatching(/alt/)]);
  });

  it('repairs images from older files: remote sources dropped, missing alt made decorative', () => {
    const board = { id: 'a', type: 'frame', tag: 'div', name: 'A', parentId: null, index: 'a0', styles: {}, attributes: {}, frame: { x: 0, y: 0, width: 100, height: 100 } };
    const img = { ...board, id: 'i', parentId: 'a', tag: 'img', frame: undefined, attributes: { src: 'https://x.example/a.png', srcset: 'b.png 2x' } };
    const kept = { ...img, id: 'k', index: 'a1', attributes: { src, alt: 'Kept' } };
    const file = readWeftFile(JSON.stringify({ format: 'weft', version: 1, nodes: [board, img, kept], assets: { [`${hash}.png`]: 'iVBO', 'bad.png': 'x', [`${hash}.jpg`]: 7 } }));
    expect(file.artboards[0]!.children.map((c) => c.attributes)).toEqual([{ alt: '' }, { src, alt: 'Kept' }]);
    expect(file.assets).toEqual({ [`${hash}.png`]: 'iVBO' });
    new GridDocument().importFile(file);
  });

  it('export resolves asset refs, keeps data URIs and drops sources that would load remotely', () => {
    const doc = new GridDocument();
    const root = artboard(doc);
    doc.createNode({ type: 'frame', tag: 'img', parentId: root, attributes: { src, alt: 'A dog' } });
    // An old document synced before src was checked.
    doc.createNode({ type: 'frame', tag: 'img', parentId: root, attributes: { alt: 'Remote' } });
    const remote = doc.getChildren(root)[1]!.id;
    ((doc as unknown as { nodes: Y.Map<Y.Map<unknown>> }).nodes.get(remote)!.get('attributes') as Y.Map<string>).set('src', 'https://x.example/a.png');
    expect(exportArtboardHTML(doc, root)).toContain(`src="assets/${hash}.png" alt="A dog"`);
    const html = exportArtboardHTML(doc, root, { assetUrl: (name) => `data:image/png;base64,${name.slice(0, 4)}` });
    expect(html).toContain('src="data:image/png;base64,aaaa"');
    expect(html).not.toContain('x.example');
    expect(html).toContain('<img data-gf-id');
  });
});

describe('material color roles', () => {
  it('gives every document all the Material 3 roles, light by default and dark as the built-in theme', () => {
    const flat = new Map(flattenTokens(defaultTokens.tokens).map((t) => [t.name, t.value]));
    const dark = new Map(flattenTokens(defaultTokens.modes!.dark!).map((t) => [t.name, t.value]));
    expect(COLOR_ROLES).toHaveLength(49);
    for (const role of COLOR_ROLES) {
      expect(flat.get(`color.${role}`)).toMatch(/^#[0-9a-f]{6}$/);
      expect(dark.get(`color.${role}`)).toMatch(/^#[0-9a-f]{6}$/);
    }
    // The old names are aliases, so older designs follow the roles and every theme.
    for (const [name, role] of Object.entries(LEGACY_COLOR_ROLES)) expect(flat.get(`color.${name}`)).toBe(`var(--color-${role})`);
    expect(flat.get('color.surface-container-lowest')).toBe('#ffffff');
    expect(flat.get('color.on-surface')).not.toBe(dark.get('color.on-surface'));
  });

  it('derives schemes from a seed color', () => {
    const light = materialScheme('#b85c38');
    expect(light).toMatchObject({ primary: '#8f4c33', 'on-primary': '#ffffff', surface: '#fff8f6' });
    expect(materialScheme('#b85c38', { dark: true }).primary).toBe('#ffb59a');
    // Fidelity keeps the seed itself as the container color.
    expect(materialScheme('#b85c38', { variant: 'fidelity' })['primary-container']).toBe('#b85c38');
    expect(() => materialScheme('orange')).toThrow('expected a hex color');
  });

  it("sets the document's roles and its dark theme from a seed, or a theme pair, in one undo step", () => {
    const doc = new GridDocument();
    const history = new History(doc);
    // Old documents can still override the legacy names (setTokens refuses them now).
    doc.loadSnapshot({ ...doc.toSnapshot(), tokens: { 'color.accent': '#ff0000' } });
    expect(doc.setSeedColor('#b85c38')).toEqual(['dark']);
    expect(doc.getTokens()['color.primary']).toBe('#8f4c33');
    // A legacy override would stop the old name following the new primary.
    expect('color.accent' in doc.getTokens()).toBe(false);
    expect(doc.getThemes().dark!['color.primary']).toBe('#ffb59a');
    history.undo();
    expect(doc.getTokens()).toEqual({ 'color.accent': '#ff0000' });
    expect(doc.getThemes()).toEqual({});

    expect(doc.setSeedColor('#3f7d4e', { theme: 'forest', variant: 'fidelity' })).toEqual(['forest', 'forest-dark']);
    expect(doc.getThemeNames()).toEqual(['dark', 'forest', 'forest-dark']);
    expect(doc.getThemes().forest!['color.primary-container']).toBe('#3f7d4e');
    expect(() => doc.setSeedColor('#3f7d4e', { theme: 'dark' })).toThrow('leave it out');
    expect(() => doc.setSeedColor('green')).toThrow('expected a hex color');
    expect(() => doc.setSeedColor('#3f7d4e', { variant: 'loud' as never })).toThrow('isn\'t one of');
  });
});

describe('removing tokens themes use', () => {
  it("won't remove a token something still refers to", () => {
    const doc = new GridDocument();
    doc.setTokens({ 'color.ember-500': '#c2410c', 'color.ember-glow': '{color.ember-500}' });
    doc.setTheme('ember', { 'color.primary': '{color.ember-500}' });
    expect(() => doc.setTokens({ 'color.ember-500': null })).toThrow(/color.ember-glow refers to it[\s\S]*color.primary in the ember theme refers to it/);
    // Removing an override of a default is fine: the token still exists.
    doc.setTokens({ 'color.primary': '#111111' });
    doc.setTheme('ember', { 'color.surface': '{color.primary}' });
    doc.setTokens({ 'color.primary': null });
  });

  it("drops themes' overrides of a removed token, so saved files stay loadable", () => {
    const doc = new GridDocument();
    doc.setTokens({ 'color.ember-500': '#c2410c' });
    doc.setTheme('ember', { 'color.ember-500': '#ff0000', 'color.surface': '#fff7ed' });
    doc.setTokens({ 'color.ember-500': null });
    expect(doc.getThemes()).toEqual({ ember: { 'color.surface': '#fff7ed' } });
    const copy = new GridDocument();
    copy.loadSnapshot(doc.toSnapshot());
    expect(copy.getThemes()).toEqual({ ember: { 'color.surface': '#fff7ed' } });
  });

  it('leaves stale overrides from older documents out of snapshots and loads them anyway', () => {
    const doc = new GridDocument();
    doc.themes.set('ember', { 'color.gone': '#ff0000', 'color.surface': '#fff7ed' });
    expect(doc.toSnapshot().themes).toEqual({ ember: { 'color.surface': '#fff7ed' } });
    const copy = new GridDocument();
    copy.loadSnapshot({ ...doc.toSnapshot(), themes: { ember: { 'color.gone': '#ff0000', 'color.surface': '#fff7ed' } } });
    expect(copy.getThemes()).toEqual({ ember: { 'color.surface': '#fff7ed' } });
  });
});

describe('theme edge cases', () => {
  const issue = (fn: () => void) => {
    try {
      fn();
      return '';
    } catch (err) {
      return (err as Error).message;
    }
  };
  const syncedPair = () => {
    const a = new GridDocument();
    const b = new GridDocument();
    const sync = () => {
      Y.applyUpdate(b.ydoc, Y.encodeStateAsUpdate(a.ydoc));
      Y.applyUpdate(a.ydoc, Y.encodeStateAsUpdate(b.ydoc));
    };
    return { a, b, sync };
  };

  it("won't let a document token close a circle through a default alias", () => {
    const doc = new GridDocument();
    // font-size.h1 is a default alias of font-size.5xl.
    expect(issue(() => doc.setTokens({ 'font-size.5xl': '{font-size.h1}' }))).toContain('in a circle');
    expect(doc.getTokens()).toEqual({});
    // Overriding the alias in the same call breaks the circle.
    expect(issue(() => doc.setTokens({ 'font-size.h1': '64px', 'font-size.5xl': '{font-size.h1}' }))).toBe('');
  });

  it("won't let removing a token's override bring back a default alias that closes a circle", () => {
    const doc = new GridDocument();
    doc.setTokens({ 'font-size.h1': '64px', 'font-size.5xl': '{font-size.h1}' });
    expect(issue(() => doc.setTokens({ 'font-size.h1': null }))).toContain('in a circle');
    expect(doc.getTokens()['font-size.h1']).toBe('64px');
  });

  it("won't let a document token close a circle through a theme", () => {
    const doc = new GridDocument();
    doc.setTheme('ember', { 'color.surface': '{color.primary}' });
    expect(issue(() => doc.setTokens({ 'color.primary': '{color.surface}' }))).toMatch(/ember[\s\S]*in a circle|in a circle[\s\S]*ember/);
    expect(doc.getTokens()).toEqual({});
  });

  it('creates a seed theme pair completely or not at all at the theme limit', () => {
    const doc = new GridDocument();
    for (let i = 0; i < 19; i++) doc.setTheme(`t-${String.fromCharCode(97 + i)}`, {});
    expect(issue(() => doc.setSeedColor('#3f7d4e', { theme: 'forest' }))).toContain('at most 20 themes');
    expect(doc.getThemeNames()).not.toContain('forest');
    // The built-in dark doesn't take a new slot; a twentieth theme still fits.
    expect(issue(() => doc.setTheme('dark', { 'color.surface': '#000000' }))).toBe('');
    expect(doc.themes.size).toBe(20);
    expect(issue(() => doc.setTheme('one-more', {}))).toContain('at most 20 themes');
  });

  it('loads a snapshot whose frame names a theme that no longer exists', () => {
    // One client removes a theme while another applies it; both changes survive the merge.
    const { a, b, sync } = syncedPair();
    const board = artboard(a);
    a.setTheme('ember', { 'color.surface': '#fff7ed' });
    sync();
    a.removeTheme('ember');
    b.updateNode(board, { theme: 'ember' });
    sync();
    expect(a.getNode(board)?.theme).toBe('ember');
    expect(a.getThemeNames()).toEqual(['dark']);
    expect(exportArtboardHTML(a, board)).not.toContain('[data-theme="ember"]');

    const copy = new GridDocument();
    copy.loadSnapshot(a.toSnapshot());
    expect(copy.getNode(board)).toBeDefined();
    expect(copy.getNode(board)?.theme).toBeUndefined();
  });

  it('opens a file whose theme overrides only form a circle together, dropping them', () => {
    const doc = new GridDocument();
    const source = new GridDocument();
    artboard(source);
    const file = { ...source.toSnapshot(), themes: { loop: { 'color.surface': '{color.primary}', 'color.primary': '{color.surface}', 'color.outline': '#111111' } } };
    expect(issue(() => doc.importFile(readWeftFile(JSON.stringify(file))))).toBe('');
    expect(doc.getThemes().loop?.['color.outline']).toBe('#111111');
    const loop = doc.getThemes().loop!;
    expect('color.surface' in loop && 'color.primary' in loop).toBe(false);
  });

  it('opens a file whose tokens would close a circle through a theme here, dropping those tokens', () => {
    const doc = new GridDocument();
    doc.setTheme('ember', { 'color.surface': '{color.primary}' });
    const source = new GridDocument();
    artboard(source);
    source.setTokens({ 'color.primary': '{color.surface}', 'color.brand': '#123456' });
    expect(issue(() => doc.importFile(readWeftFile(JSON.stringify(source.toSnapshot()))))).toBe('');
    expect(doc.getTokens()).toEqual({ 'color.brand': '#123456' });
  });

  it('keeps nested themes through duplicate, paste and export, and only exports the ones in use', () => {
    const doc = new GridDocument();
    const board = artboard(doc);
    const section = doc.createNode({ type: 'frame', parentId: board, tag: 'section' });
    const inner = doc.createNode({ type: 'frame', parentId: section });
    doc.setTheme('ember', { 'color.surface': '#fff7ed' });
    doc.setTheme('unused', { 'color.surface': '#000000' });
    doc.updateNode(board, { theme: 'dark' });
    doc.updateNode(inner, { theme: 'ember' });

    const copy = doc.duplicateNode(board);
    const [copied] = doc.getTree(copy);
    expect(copied!.theme).toBe('dark');
    expect(copied!.children[0]!.children[0]!.theme).toBe('ember');

    const html = exportArtboardHTML(doc, board);
    expect(html).toContain('[data-theme="dark"] {');
    expect(html).toContain('[data-theme="ember"] {');
    expect(html).not.toContain('[data-theme="unused"]');

    // Pasted elsewhere, a nested theme the document lacks goes; one it has stays.
    const other = new GridDocument();
    other.setTheme('sea', { 'color.surface': '#e0f2fe' });
    const [pasted] = other.insertTrees(doc.getTree(board), { parentId: null });
    const [tree] = other.getTree(pasted!);
    expect(tree!.theme).toBe('dark');
    expect(tree!.children[0]!.children[0]!.theme).toBeUndefined();
  });

  it('overrides nested token paths, and a theme alias follows the token it points to', () => {
    const doc = new GridDocument();
    doc.setTokens({ 'color.ember.500': '#c2410c' });
    doc.setTheme('ember', { 'color.ember.500': '#ea580c', 'color.primary': '{color.ember.500}' });
    const flat = new Map(flattenTokens(doc.tokenSet().modes!.ember!).map((t) => [t.name, t.value]));
    expect(flat.get('color.ember.500')).toBe('#ea580c');
    expect(flat.get('color.primary')).toBe('var(--color-ember-500)');
    expect(flattenTokens(doc.tokenSet().tokens).find((t) => t.name === 'color.ember.500')?.value).toBe('#c2410c');
    expect([...modeChangedVars(doc.tokenSet(), 'ember')]).toEqual(expect.arrayContaining(['--color-primary', '--color-accent', '--color-ember-500']));
  });

  it('syncs themes and their removal between replicas, and each undo stays with its author', () => {
    const { a, b, sync } = syncedPair();
    const board = artboard(a);
    sync();
    const historyA = new History(a);
    a.setTheme('ember', { 'color.surface': '#fff7ed' });
    a.updateNode(board, { theme: 'ember' });
    sync();
    expect(b.getThemes()).toEqual(a.getThemes());
    expect(b.getNode(board)?.theme).toBe('ember');
    historyA.undo();
    historyA.undo();
    sync();
    expect(b.getThemes()).toEqual({});
    expect(b.getNode(board)?.theme).toBeUndefined();
  });

  it('converges when two replicas set the same theme at once', () => {
    const { a, b, sync } = syncedPair();
    a.setTheme('ember', { 'color.surface': '#fff7ed' });
    sync();
    a.setTheme('ember', { 'color.primary': '#c2410c' });
    b.setTheme('ember', { 'color.outline': '#111111' });
    sync();
    expect(a.getThemes()).toEqual(b.getThemes());
  });

  // A theme is stored as one value in a Y.Map, so the last write replaces the whole theme.
  it.fails('keeps both edits when two replicas change different tokens of a theme at once', () => {
    const { a, b, sync } = syncedPair();
    a.setTheme('ember', { 'color.surface': '#fff7ed' });
    sync();
    a.setTheme('ember', { 'color.primary': '#c2410c' });
    b.setTheme('ember', { 'color.outline': '#111111' });
    sync();
    expect(a.getThemes().ember).toMatchObject({ 'color.primary': '#c2410c', 'color.outline': '#111111' });
  });

  it('can apply a seed to a document that already has many tokens of its own', () => {
    const doc = new GridDocument();
    const palette = Object.fromEntries(Array.from({ length: 160 }, (_, i) => [`color.brand-${i}`, '#123456']));
    doc.setTokens(palette);
    expect(issue(() => doc.setSeedColor('#b85c38'))).toBe('');
    expect(doc.getTokens()['color.primary']).toBe('#8f4c33');
  });
});

describe('text roles', () => {
  const value = (doc: GridDocument, name: string, mode?: string) => resolvedTokenValues(doc.tokenSet(), mode).get(name);

  it('gives every document H1 to H6, three body sizes, label and caption, each with all its tokens', () => {
    const doc = new GridDocument();
    expect(TEXT_ROLES).toEqual(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'body-lg', 'body-md', 'body-sm', 'label', 'caption']);
    for (const role of TEXT_ROLES) {
      for (const group of Object.values(TEXT_ROLE_GROUPS)) expect(value(doc, `${group}.${role}`), `${group}.${role}`).toBeTruthy();
    }
    expect(['font-size', 'font-weight', 'line-height', 'letter-spacing'].map((g) => value(doc, `${g}.h1`))).toEqual(['56px', '700', '1.15', '-0.03em']);
    expect((['body-lg', 'body-md', 'body-sm', 'label', 'caption'] as const).map((r) => value(doc, `font-size.${r}`))).toEqual(['18px', '16px', '14px', '14px', '12px']);
    // A label is the same size as secondary text, and stands out by weight.
    expect(value(doc, 'font-weight.label')).toBe('500');
    expect(value(doc, 'font-weight.body-sm')).toBe('400');
    // Sizes step down from H1 to H6.
    const sizes = (['h1', 'h2', 'h3', 'h4', 'h5', 'h6'] as const).map((r) => parseFloat(value(doc, `font-size.${r}`)!));
    expect(sizes).toEqual([...sizes].sort((a, b) => b - a));
    expect(new Set(sizes).size).toBe(6);
  });

  it('points headings at the heading font and the rest at the body font', () => {
    expect(textRoleStyles('h3').fontFamily).toBe('var(--font-family-heading)');
    expect(textRoleStyles('body-md').fontFamily).toBe('var(--font-family-body)');
    for (const role of ['body-lg', 'body-sm', 'label', 'caption'] as const) expect(textRoleStyles(role).fontFamily).toBe('var(--font-family-body)');
    expect(textRoleOf(DEFAULT_ARTBOARD_STYLES)).toBe('body-md');
  });

  it('lets a document and each theme change any part of a role, as one undo step each', () => {
    const doc = new GridDocument();
    const history = new History(doc);
    doc.setTokens({ 'font-size.h1': '72px', 'letter-spacing.h1': '-0.04em' });
    doc.setTheme('poster', { 'font-size.h1': '{font-size.5xl}', 'font-weight.h1': '{font-weight.regular}', 'line-height.h1': '1', 'letter-spacing.h2': '1px' });
    expect(value(doc, 'font-size.h1')).toBe('72px');
    expect(value(doc, 'font-size.h1', 'poster')).toBe('56px');
    expect(value(doc, 'font-weight.h1', 'poster')).toBe('400');
    // What the theme leaves alone comes from the document.
    expect(value(doc, 'letter-spacing.h1', 'poster')).toBe('-0.04em');
    expect(value(doc, 'font-weight.h1')).toBe('700');
    expect([...modeChangedVars(doc.tokenSet(), 'poster')]).toEqual(expect.arrayContaining(['--font-size-h1', '--font-weight-h1', '--line-height-h1', '--letter-spacing-h2']));
    history.undo();
    expect(doc.getThemes()).toEqual({});
    history.undo();
    expect(value(doc, 'font-size.h1')).toBe('56px');
  });

  it('checks role values by their kind', () => {
    const doc = new GridDocument();
    expect(() => doc.setTokens({ 'letter-spacing.h1': 'wide' })).toThrow('expected a length');
    expect(() => doc.setTokens({ 'font-weight.h1': 'heavy' })).toThrow('a weight from 100 to 900');
    expect(() => doc.setTheme('x', { 'font-size.h1': 'big' })).toThrow('expected a length');
    expect(() => doc.setTokens({ 'font-size.h1': '{color.primary}' })).toThrow('another font-size token');
    expect(() => doc.setTokens({ 'font-size.5xl': '{font-size.h1}' })).toThrow('in a circle');
  });

  it('knows the role a layer uses, and calls any change to it custom', () => {
    expect(textRoleOf(textRoleStyles('h2'))).toBe('h2');
    expect(textRoleOf({ ...textRoleStyles('h2'), color: 'red' })).toBe('h2');
    expect(textRoleOf({ ...textRoleStyles('h2'), fontSize: '99px' })).toBeNull();
    expect(textRoleOf({})).toBeNull();
  });

  it('starts new layers with their tag\'s role, keeping what was asked for', () => {
    expect(withTagTextRole('h2', undefined)).toEqual(textRoleStyles('h2'));
    expect(withTagTextRole('h2', { fontSize: '99px', color: 'red' })).toEqual({ ...textRoleStyles('h2'), fontSize: '99px', color: 'red' });
    expect(withTagTextRole('figcaption', {})).toEqual(textRoleStyles('caption'));
    expect(withTagTextRole('button', {})).toEqual(textRoleStyles('label'));
    expect(withTagTextRole('label', {})).toEqual(textRoleStyles('label'));
    expect(withTagTextRole('p', { color: 'red' })).toEqual({ color: 'red' });
    expect(withTagTextRole(undefined, undefined)).toBeUndefined();
  });

  it('follows a tag change only if the layer follows a role or has no type of its own', () => {
    expect(textRoleForTagChange('h2', {})).toEqual(textRoleStyles('h2'));
    expect(textRoleForTagChange('h2', { color: 'red' })).toEqual(textRoleStyles('h2'));
    expect(textRoleForTagChange('h2', textRoleStyles('h1'))).toEqual(textRoleStyles('h2'));
    expect(textRoleForTagChange('h2', { fontSize: '99px' })).toBeUndefined();
    expect(textRoleForTagChange('p', textRoleStyles('h1'))).toBeUndefined();
  });

  it('leaves designs made before the roles as they were', () => {
    const doc = new GridDocument();
    const board = artboard(doc);
    const old = doc.createNode({ type: 'text', tag: 'h1', parentId: board, text: 'Old', styles: { fontSize: '40px' } });
    expect(doc.getNode(old)!.styles).toEqual({ fontSize: '40px' });
    expect(ARTBOARD_RESET_CSS).not.toMatch(/\bh[1-6]\b/);
    const html = exportArtboardHTML(doc, board);
    expect(html).toContain('style="font-size: 40px"');
    // Older snapshots that have these names as their own tokens still load, and win.
    const copy = new GridDocument();
    copy.loadSnapshot({ ...doc.toSnapshot(), tokens: { 'font-size.h1': '33px' } });
    expect(value(copy, 'font-size.h1')).toBe('33px');
  });

  it('exports the tokens a role uses, with a theme\'s values in its block', () => {
    const doc = new GridDocument();
    const board = artboard(doc);
    doc.createNode({ type: 'text', tag: 'h1', parentId: board, text: 'Hi', styles: textRoleStyles('h1') });
    doc.setTheme('poster', { 'font-size.h1': '80px' });
    doc.updateNode(board, { theme: 'poster' });
    const html = exportArtboardHTML(doc, board);
    expect(html).toContain('font-size: var(--font-size-h1)');
    expect(html).toContain('--font-size-h1: var(--font-size-5xl);');
    expect(html).toMatch(/\[data-theme="poster"\] \{[^}]*--font-size-h1: 80px;/);
    expect(html).toContain('--letter-spacing-h1: var(--letter-spacing-tighter);');
  });
});

describe('old color names', () => {
  /** A document saved before the Material roles: old names in its tokens, themes and layers. */
  const oldDocument = (tokens: Record<string, string>, themes: Record<string, Record<string, string>>) => {
    const doc = new GridDocument();
    artboard(doc);
    doc.loadSnapshot({ ...doc.toSnapshot(), tokens, themes });
    return { doc, board: doc.getTree()[0]!.id };
  };

  it('refuses setting an old name, but opening a file keeps the ones it has', () => {
    const doc = new GridDocument();
    expect(() => doc.setTokens({ 'color.text': '#111111' })).toThrow('"color.text" is an old name for color.on-surface; set color.on-surface instead');
    expect(() => doc.setTheme('smoky', { 'color.accent': '#b85c38' })).toThrow('smoky: "color.accent" is an old name for color.primary');
    const { doc: old } = oldDocument({}, { smoky: { 'color.text': '#3d2e1f' } });
    expect(old.getThemes().smoky).toEqual({ 'color.text': '#3d2e1f' });
    // Resending a theme unchanged, or removing the old name, still works.
    old.setTheme('smoky', { 'color.text': '#3d2e1f', 'color.surface': '#faf5ee' });
    old.setTheme('smoky', { 'color.text': null });
    expect(old.getThemes().smoky).toEqual({ 'color.surface': '#faf5ee' });
  });

  it('moves themes and layers onto the roles, keeping their colors, in one undo step', () => {
    const { doc, board } = oldDocument(
      { 'color.brand': '{color.accent}' },
      { smoky: { 'color.text': '#3d2e1f', 'color.accent': '#b85c38', 'color.border': '{color.surface-dim}', 'color.surface': '#faf5ee' } },
    );
    doc.updateNode(board, { theme: 'smoky' });
    const card = doc.createNode({
      type: 'frame',
      parentId: board,
      styles: { color: 'var(--color-text)', border: '1px solid var(--color-border)', boxShadow: '0 0 0 2px var(--color-text-muted)' },
      breakpoints: { mobile: { backgroundColor: 'var(--color-surface-subtle)' } },
    });
    // A button that already used the role: the theme's accent reaches it now.
    const button = doc.createNode({ type: 'frame', parentId: board, tag: 'button', styles: { backgroundColor: 'var(--color-primary)' } });
    const outside = doc.createNode({ type: 'frame', name: 'B', frame: { x: 200, y: 0, width: 100, height: 100 }, styles: { backgroundColor: 'var(--color-primary)' } });
    const history = new History(doc);
    const resolved = () => resolvedTokenValues(doc.tokenSet(), 'smoky');
    const before = resolved();
    expect(doc.legacyColorUsage()).toEqual({ layers: 1, overrides: 4 });

    const result = doc.migrateLegacyColors();
    // Restyled: the button, now in the theme's accent.
    expect(result).toMatchObject({ layers: 1, restyled: 1, themes: ['smoky'], skipped: [] });
    expect([doc.getNode(button)?.styles.backgroundColor, doc.getNode(outside)?.styles.backgroundColor]).toEqual(['var(--color-primary)', 'var(--color-primary)']);
    expect(result.renamed).toMatchObject({ text: 'on-surface', accent: 'primary' });
    // The old names' values became the roles' values (a reference too); an old name that only pointed at its own role goes.
    expect(doc.getThemes().smoky).toEqual({ 'color.on-surface': '#3d2e1f', 'color.primary': '#b85c38', 'color.outline-variant': '{color.surface-dim}', 'color.surface': '#faf5ee' });
    expect(doc.getTokens()).toEqual({ 'color.brand': '{color.primary}' });
    expect(doc.getNode(card)?.styles).toMatchObject({
      color: 'var(--color-on-surface)',
      border: '1px solid var(--color-outline-variant)',
      boxShadow: '0 0 0 2px var(--color-on-surface-variant)',
    });
    expect(doc.getNode(card)?.breakpoints?.mobile).toEqual({ backgroundColor: 'var(--color-surface-container)' });
    expect(doc.legacyColorUsage()).toEqual({ layers: 0, overrides: 0 });
    // Every token the theme uses resolves as before; the old names now follow the roles.
    const after = resolved();
    expect(after.get('color.on-surface')).toBe('#3d2e1f');
    for (const name of ['color.text', 'color.accent', 'color.border', 'color.brand', 'color.surface']) expect(after.get(name), name).toBe(before.get(name));

    history.undo();
    expect(doc.getThemes().smoky).toMatchObject({ 'color.text': '#3d2e1f' });
    expect(doc.getNode(card)?.styles.color).toBe('var(--color-text)');
  });

  it('skips an old name whose move would change a color', () => {
    const { doc } = oldDocument(
      { 'color.text': '#222222' },
      {
        // Both names set, differently: layers using each show a different color.
        clash: { 'color.accent': '#ff0000', 'color.primary': '#0000ff' },
        // The role points at the old name.
        loop: { 'color.border': '#cccccc', 'color.outline-variant': '{color.border}' },
      },
    );
    const card = doc.createNode({ type: 'frame', parentId: doc.getTree()[0]!.id, styles: { color: 'var(--color-text)', backgroundColor: 'var(--color-accent)', borderColor: 'var(--color-border)', textDecorationColor: 'var(--color-text-muted)' } });
    const result = doc.migrateLegacyColors();
    const skipped = Object.fromEntries(result.skipped.map((s) => [s.name, s.reason]));
    expect(skipped.accent).toContain('the clash theme sets color.accent (#ff0000) and color.primary (#0000ff)');
    expect(skipped.border).toContain('the loop theme sets color.outline-variant to {color.border}');
    // The document sets color.text, and the built-in dark theme sets on-surface: dark layers would change.
    expect(skipped.text).toContain('the document sets color.text, but the dark theme sets color.on-surface');
    expect(result.renamed).toEqual({ 'on-accent': 'on-primary', 'text-muted': 'on-surface-variant', 'surface-subtle': 'surface-container' });
    expect(doc.getNode(card)?.styles).toMatchObject({
      color: 'var(--color-text)',
      backgroundColor: 'var(--color-accent)',
      borderColor: 'var(--color-border)',
      textDecorationColor: 'var(--color-on-surface-variant)',
    });
    expect(doc.getTokens()).toEqual({ 'color.text': '#222222' });
  });

  it('skips an old name that refers to a role another old name moves onto', () => {
    // muted text is on-surface here; moving text onto on-surface would recolor it.
    const { doc } = oldDocument({}, { chain: { 'color.text': '#111111', 'color.text-muted': '{color.on-surface}' } });
    const before = resolvedTokenValues(doc.tokenSet(), 'chain').get('color.text-muted');
    const result = doc.migrateLegacyColors();
    expect(result.skipped).toEqual([
      { name: 'text', reason: 'moving it would recolor text-muted in the chain theme' },
      { name: 'text-muted', reason: 'its color would change in the chain theme' },
    ]);
    expect(doc.getThemes().chain).toEqual({ 'color.text': '#111111', 'color.text-muted': '{color.on-surface}' });
    expect(resolvedTokenValues(doc.tokenSet(), 'chain').get('color.text-muted')).toBe(before);
  });

  it("gives a document that uses Weft's first palette those colors back as its own tokens", () => {
    expect(flattenTokens(defaultTokens.tokens).some((t) => /^color\.(white|neutral|blue)/.test(t.name))).toBe(false);
    // A saved document: a layer and a theme use retired colors.
    const saved = new GridDocument();
    const board = artboard(saved);
    saved.createNode({ type: 'frame', parentId: board, styles: { color: 'var(--color-neutral-600)', borderColor: 'var(--color-white)' } });
    const snapshot = { ...saved.toSnapshot(), themes: { night: { 'color.surface': '{color.neutral.900}', 'color.blue.600': '#60a5fa' } } };
    const doc = new GridDocument();
    doc.loadSnapshot(snapshot);
    expect(doc.getTokens()).toEqual({ 'color.white': '#ffffff', 'color.neutral.600': '#475569', 'color.neutral.900': '#0f172a', 'color.blue.600': '#2563eb' });
    expect(doc.getThemes().night).toEqual({ 'color.surface': '{color.neutral.900}', 'color.blue.600': '#60a5fa' });
    // A stored live document (no snapshot) gets them when opened; nothing to add the second time.
    const live = new GridDocument();
    live.createNode({ type: 'frame', name: 'A', frame: { x: 0, y: 0, width: 100, height: 100 }, styles: { backgroundColor: 'var(--color-blue-700)' } });
    expect(live.restoreRetiredColors()).toEqual(['color.blue.700']);
    expect(live.restoreRetiredColors()).toEqual([]);
    // A file brings them along too.
    const other = new GridDocument();
    other.importFile(readWeftFile(JSON.stringify(saved.toSnapshot())));
    expect(other.getTokens()).toMatchObject({ 'color.neutral.600': '#475569', 'color.white': '#ffffff' });
  });

  it('reads old names in values, longest first', () => {
    expect(renameLegacyColors('var(--color-text-muted) var(--color-text) {color.text} var(--color-textual)', ['text', 'text-muted'])).toBe(
      'var(--color-on-surface-variant) var(--color-on-surface) {color.on-surface} var(--color-textual)',
    );
    expect(legacyColorOfValue(' var(--color-border) ')).toBe('border');
    expect(legacyColorOfValue('var(--color-primary)')).toBeUndefined();
  });
});

describe('child index', () => {
  /** The structure read by a document that has never cached anything, from the same Yjs state. */
  const fresh = (doc: GridDocument) => {
    const ydoc = new Y.Doc();
    Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(doc.ydoc));
    return new GridDocument(ydoc).getTree();
  };
  const board = (doc: GridDocument) => doc.createNode({ type: 'frame', frame: { x: 0, y: 0, width: 100, height: 100 } });

  it('is right in the middle of a transaction', () => {
    const doc = new GridDocument();
    const a = board(doc);
    const b = board(doc);
    expect(doc.getChildren(a)).toEqual([]); // builds the index
    doc.transact(() => {
      const [x, y, z] = ['x', 'y', 'z'].map((text) => doc.createNode({ type: 'text', text, parentId: a })) as [string, string, string];
      expect(doc.getChildren(a).map((n) => n.id)).toEqual([x, y, z]);
      doc.moveNode(z, a, x);
      expect(doc.getChildren(a).map((n) => n.id)).toEqual([z, x, y]);
      doc.moveNode(x, b);
      doc.deleteNodes([y]);
      expect(doc.getChildren(a).map((n) => n.id)).toEqual([z]);
      expect(doc.getDescendantIds(b)).toEqual([x]);
    });
    expect(doc.getTree()).toEqual(fresh(doc));
  });

  it('follows undo, redo and edits from another editor', () => {
    const doc = new GridDocument();
    const a = board(doc);
    const text = doc.createNode({ type: 'text', text: 'one', parentId: a });
    const undo = new Y.UndoManager(doc.undoScope, { trackedOrigins: new Set([ORIGIN_LOCAL]), captureTimeout: 0 });
    doc.deleteNodes([text]);
    expect(doc.getChildren(a)).toEqual([]);
    undo.undo();
    expect(doc.getChildren(a).map((n) => n.id)).toEqual([text]);
    undo.redo();
    expect(doc.getChildren(a)).toEqual([]);

    const other = new GridDocument();
    Y.applyUpdate(other.ydoc, Y.encodeStateAsUpdate(doc.ydoc));
    const remote = other.createNode({ type: 'text', text: 'remote', parentId: a });
    // An observer reads the document before the transaction's own caller gets to.
    const seen: string[][] = [];
    doc.nodes.observeDeep(() => seen.push(doc.getChildren(a).map((n) => n.id)));
    Y.applyUpdate(doc.ydoc, Y.encodeStateAsUpdate(other.ydoc));
    expect(seen).toEqual([[remote]]);
    expect(doc.getTree()).toEqual(fresh(doc));
  });
});
