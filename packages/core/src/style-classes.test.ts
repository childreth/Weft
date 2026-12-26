import { describe, expect, it } from 'vitest';
import { GridDocument } from './document';
import { exportArtboardHTML } from './export';
import { isClosedValue } from './style-classes';

const FRAME = { x: 0, y: 0, width: 800, height: 600, heightMode: 'hug' } as const;
const setup = () => {
  const doc = new GridDocument();
  const board = doc.createNode({ type: 'frame', tag: 'main', name: 'Pricing page', frame: FRAME, styles: { display: 'grid' } });
  const html = () => exportArtboardHTML(doc, board, { classes: true, fontCSSUrl: null });
  const body = () => html().split('<body>\n')[1]!.split('\n</body>')[0]!;
  return { doc, board, html, body };
};

describe('exported styles as classes', () => {
  it('writes named classes, with no inline styles, editor ids or !important', () => {
    const { doc, board, html, body } = setup();
    const card = doc.createNode({ type: 'frame', tag: 'section', name: 'Plan card', parentId: board, styles: { display: 'flex', padding: '8px' } });
    doc.createNode({ type: 'text', tag: 'h2', name: 'Title', parentId: card, text: 'Pro', styles: { fontSize: '20px' } });
    doc.createNode({ type: 'text', tag: 'p', name: 'Note', parentId: card, text: 'Plain' });
    expect(body()).toBe(
      [
        '<div class="weft-artboard">',
        '<main class="pricing-page">',
        '  <section class="plan-card">',
        '    <h2 class="title">Pro</h2>',
        '    <p>Plain</p>',
        '  </section>',
        '</main>',
        '</div>',
      ].join('\n'),
    );
    expect(html()).toContain('.plan-card {\n  display: flex;\n  padding: 8px;\n}');
    expect(html().split('.pricing-page {')[1]).not.toContain('!important');
    // The page the server measures and tests still finds layers by id.
    expect(exportArtboardHTML(doc, board)).toContain(`data-gf-id="${card}" style="display: flex; padding: 8px"`);
  });

  it('gives layers that look the same one class, whatever order their styles were set in', () => {
    const { doc, board, html, body } = setup();
    const add = (name: string, styles: Record<string, string>) => doc.createNode({ type: 'frame', name, parentId: board, styles });
    add('Card 1', { color: 'red', gap: '4px' });
    add('Card 2', { gap: '4px', color: 'red' });
    add('Card 3', { gap: '8px', color: 'red' });
    // Here the order is the difference: the second has no left padding of its own.
    add('Pad', { padding: '4px', paddingLeft: '9px' });
    add('Pad', { paddingLeft: '9px', padding: '4px' });
    expect(body().match(/class="[^"]+"/g)).toEqual(['weft-artboard', 'pricing-page', 'card', 'card', 'card-3', 'pad', 'pad-2'].map((c) => `class="${c}"`));
    expect(html().match(/^\.card \{/gm)).toHaveLength(1);
  });

  it('names a layer after what it shares with the others, then the layers around it, then its tag', () => {
    const { doc, board, body } = setup();
    for (const name of ['HP value', 'AC value']) doc.createNode({ type: 'text', parentId: board, name, text: '1', styles: { color: 'red' } });
    const stat = doc.createNode({ type: 'frame', name: 'Mileage stat', parentId: board });
    doc.createNode({ type: 'text', parentId: stat, text: '14', styles: { fontSize: '30px' } });
    doc.createNode({ type: 'text', tag: 'span', parentId: board, name: '日本', text: 'x', styles: { fontSize: '9px' } });
    doc.createNode({ type: 'text', tag: 'span', parentId: board, name: '3 days', text: 'x', styles: { fontSize: '8px' } });
    doc.createNode({ type: 'text', tag: 'span', parentId: board, name: 'Weft artboard', text: 'x', styles: { fontSize: '7px' } });
    expect(body().match(/class="[^"]+"/g)!.slice(2)).toEqual(['value', 'value', 'mileage-stat-text', 'text', 'text-3-days', 'weft-artboard-2'].map((c) => `class="${c}"`));
  });

  it('puts mobile after tablet whatever order the layers come in, and states after both', () => {
    const { doc, board, html } = setup();
    doc.createNode({ type: 'frame', name: 'First', parentId: board, breakpoints: { mobile: { gap: '1px' } } });
    doc.createNode({ type: 'frame', name: 'Second', parentId: board, styles: { gap: '9px' }, breakpoints: { mobile: { gap: '2px' }, tablet: { gap: '5px' } }, states: { hover: { opacity: '0.5' } } });
    const css = html();
    const at = (text: string) => {
      expect(css).toContain(text);
      return css.indexOf(text);
    };
    const order = [at('.second {\n  gap: 9px;'), at('@media (max-width: 1024px)'), at('@media (max-width: 600px)'), at('.second:hover {\n  opacity: 0.5;')];
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("keeps a hidden layer hidden at every width, and a tilting layer's own hover", () => {
    const { doc, board, html } = setup();
    const gone = doc.createNode({ type: 'frame', name: 'Gone', parentId: board, breakpoints: { mobile: { display: 'flex' } } });
    doc.updateNode(gone, { hidden: true });
    doc.createNode({ type: 'frame', name: 'Tilt', parentId: board, attributes: { 'data-tilt': '8' }, states: { hover: { transform: 'scale(1.1)', opacity: '0.9' } } });
    expect(html()).toContain('.gone {\n  display: none;\n}');
    expect(html()).not.toContain('@media (max-width: 600px)');
    expect(html()).toContain('.tilt:hover {\n  transform: scale(1.1) !important;\n  opacity: 0.9;\n}');
  });

  it('never adds a space between words: only children that ignore line breaks get their own lines', () => {
    const { doc, board, body } = setup();
    const h1 = doc.createNode({ type: 'frame', tag: 'h1', parentId: board });
    for (const text of ['Un', 'broken']) doc.createNode({ type: 'text', tag: 'span', parentId: h1, text });
    const inline = doc.createNode({ type: 'frame', parentId: board, styles: { display: 'flex' }, breakpoints: { mobile: { display: 'block' } } });
    for (const text of ['a', 'b']) doc.createNode({ type: 'text', tag: 'span', parentId: inline, text });
    expect(body()).toContain('<h1><span>Un</span><span>broken</span></h1>');
    expect(body()).toContain('<span>a</span><span>b</span></div>');
  });

  it('leaves out a value that would swallow the rules after it', () => {
    for (const value of ['1px', 'rgb(0 0 0 / 0.5)', '"A (b" "c"', "'it\"s'", 'calc((1px + 2px) * 2)', '[full-start] 1fr [full-end]', '4 / 3']) expect(isClosedValue(value), value).toBe(true);
    for (const value of ['rgb(1', '"open', "it's", '1px)', 'red /* note', '[a) 1fr (b]']) expect(isClosedValue(value), value).toBe(false);
  });
});
