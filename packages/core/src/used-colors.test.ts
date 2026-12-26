import { describe, expect, it } from 'vitest';
import { GridDocument } from './document';
import { colorKey, colorsInValue, nodeColors, swapColor, swapNodeColor } from './used-colors';

const P = 'var(--color-primary)';
const S = 'var(--color-surface)';

describe('colors in a value', () => {
  it('finds them wherever CSS lets one appear', () => {
    expect(colorsInValue(P)).toEqual([P]);
    expect(colorsInValue(`1px solid ${P}`)).toEqual([P]);
    expect(colorsInValue(`0 1px 2px rgb(0 0 0 / 20%), 0 0 0 1px ${P}`)).toEqual(['rgb(0 0 0 / 20%)', P]);
    expect(colorsInValue(`linear-gradient(to right, red 0%, ${P} 50%, #FFF)`)).toEqual(['red', P, '#ffffff']);
    expect(colorsInValue(`color-mix(in srgb, ${P} 8%, ${S})`)).toEqual([P, S]);
    expect(colorsInValue('drop-shadow(0 1px 2px black)')).toEqual(['black']);
  });

  it('leaves out what isn’t a chosen color', () => {
    for (const v of ['transparent', 'currentColor', 'inherit', 'none', 'var(--shadow-md)', 'var(--red)', '1px solid', '#12', '#12345']) expect(colorsInValue(v)).toEqual([]);
  });

  it('takes one color written two ways as one', () => {
    expect(colorKey('#Fa0')).toBe('#ffaa00');
    expect(colorsInValue('linear-gradient(#FFF, #ffffff)')).toEqual(['#ffffff']);
    expect(colorKey('RGB( 0,0,0 )')).toBe('rgb(0, 0, 0)');
    expect(colorKey('var( --color-primary )')).toBe(P);
  });

  it('swaps one and leaves the rest as written', () => {
    expect(swapColor('linear-gradient(90deg, #FFF 10%, red, #ffffff)', '#ffffff', P)).toBe(`linear-gradient(90deg, ${P} 10%, red, ${P})`);
    expect(swapColor(`color-mix(in srgb, ${P} 8%, ${S})`, P, 'tan')).toBe(`color-mix(in srgb, tan 8%, ${S})`);
    // A name inside another name isn't that color.
    expect(swapColor('var(--color-primary-container)', P, 'red')).toBe('var(--color-primary-container)');
  });
});

describe('colors in a layer', () => {
  it('covers screen sizes and states, and only properties that take a color', () => {
    const doc = new GridDocument();
    const id = doc.createNode({ parentId: null, type: 'frame', name: 'A', tag: 'div', styles: { backgroundColor: P, border: `1px solid ${P}`, transition: 'color 1s' } });
    doc.updateNode(id, { breakpoints: { mobile: { color: S } }, states: { hover: { backgroundColor: P } } });
    const node = doc.getNode(id)!;
    expect([...nodeColors(node)].map(([c, props]) => [c, [...props]])).toEqual([[P, ['backgroundColor', 'border']], [S, ['color']]]);
    const patch = swapNodeColor(node, P, 'red')!;
    expect(patch).toEqual({ styles: { backgroundColor: 'red', border: '1px solid red' }, states: { hover: { backgroundColor: 'red' } } });
    doc.updateNode(id, patch);
    expect(nodeColors(doc.getNode(id)!).has(P)).toBe(false);
    expect(swapNodeColor(node, 'blue', 'red')).toBeNull();
  });

  it('covers the props an instance sets', () => {
    const props = { tint: ['backgroundColor'], tall: ['height'] } as const;
    const node = { styles: {}, instance: { component: 'c', props: { tint: P, tall: '4px' } } } as never;
    expect([...nodeColors(node, props).keys()]).toEqual([P]);
    expect(swapNodeColor(node, P, S, props)).toEqual({ props: { tint: S } });
  });
});
