import { describe, expect, it } from 'vitest';
import type { StyleMap } from './schema';
import { clearFamily, describePatch, familyProps, readFamily, splitValue, withoutOverlaps, writeFamily, type StyleFamily, type StylePatch } from './style-families';
import { sizeMode, sizePatch, parentLayout, type SizeContext } from './sizing';
import { addGradient, formatGradient, gradientLayers, parseGradient, removeGradient, setGradient } from './paint-layers';

const apply = (styles: StyleMap, patch: StylePatch | null): StyleMap => {
  const next: Record<string, string> = { ...styles } as Record<string, string>;
  for (const [k, v] of Object.entries(patch!)) {
    if (v === null) delete next[k];
    else next[k] = v;
  }
  return next as StyleMap;
};

describe('style families', () => {
  it('reads one value however it was written', () => {
    const sides = { top: '8px', right: '16px', bottom: '8px', left: '16px' };
    expect(readFamily('padding', { padding: '8px 16px' })).toEqual(sides);
    expect(readFamily('padding', { paddingBlock: '8px', paddingInline: '16px' })).toEqual(sides);
    expect(readFamily('padding', { padding: '8px', paddingLeft: '16px', paddingRight: '16px' })).toEqual(sides);
    expect(readFamily('padding', { padding: 'calc(1px + 2px) var(--space-4)' })).toMatchObject({ top: 'calc(1px + 2px)', left: 'var(--space-4)' });
    expect(readFamily('border', { border: 'solid var(--color-outline) 2px' })).toMatchObject({ topWidth: '2px', leftStyle: 'solid', bottomColor: 'var(--color-outline)' });
    expect(readFamily('border', { border: '0' })).toMatchObject({ topWidth: '0', topStyle: 'none' });
    expect(readFamily('flex', { flex: '1' })).toEqual({ grow: '1', shrink: '1', basis: '0%' });
    expect(readFamily('flow', { flexFlow: 'wrap' })).toEqual({ direction: 'row', wrap: 'wrap' });
  });

  it('applies the last of two overlapping properties, as the browser does', () => {
    expect(readFamily('padding', { padding: '8px', paddingLeft: '20px' })?.left).toBe('20px');
    expect(readFamily('padding', { paddingLeft: '20px', padding: '8px' })?.left).toBe('8px');
  });

  it('says when a value can not be taken apart, and replaces it only whole', () => {
    expect(readFamily('radius', { borderRadius: '10px / 20px' })).toBeNull();
    expect(readFamily('border', { border: 'var(--line)' })).toBeNull();
    expect(writeFamily('radius', { borderRadius: '10px / 20px' }, { topLeft: '4px' })).toBeNull();
    const all = { topLeft: '4px', topRight: '4px', bottomRight: '4px', bottomLeft: '4px' };
    expect(writeFamily('radius', { borderRadius: '10px / 20px' }, all)).toEqual({ borderRadius: '4px' });
  });

  it('edits the property that is there', () => {
    expect(writeFamily('padding', { padding: '8px 16px' }, { left: '4px' })).toEqual({ padding: '8px 16px 8px 4px' });
    expect(writeFamily('padding', { paddingBlock: '8px' }, { top: '4px', bottom: '4px' })).toEqual({ paddingBlock: '4px' });
    expect(writeFamily('padding', { paddingTop: '8px', paddingLeft: '2px' }, { top: '4px' })).toEqual({ paddingTop: '4px' });
    expect(writeFamily('gap', { gap: '8px' }, { row: '4px' })).toEqual({ gap: '4px 8px' });
  });

  it('adds only what was changed', () => {
    expect(writeFamily('padding', {}, { left: '4px', right: '4px' })).toEqual({ paddingInline: '4px' });
    expect(writeFamily('padding', { paddingInline: '4px' }, { top: '8px' })).toEqual({ paddingTop: '8px' });
    expect(writeFamily('radius', {}, { topLeft: '4px' })).toEqual({ borderTopLeftRadius: '4px' });
  });

  it('rewrites overlapping properties without the overlap', () => {
    expect(writeFamily('padding', { padding: '8px', paddingLeft: '20px' }, { left: '4px' })).toEqual({ padding: '8px 8px 8px 4px', paddingLeft: null });
    // A side with no overlap is left alone.
    expect(writeFamily('padding', { padding: '8px', paddingLeft: '20px' }, { top: '4px' })).toEqual({ padding: '4px 8px 8px' });
  });

  it('splits a border that no longer fits its shorthand', () => {
    expect(writeFamily('border', { border: '1px solid red' }, { rightWidth: '0', leftWidth: '0' })).toEqual({
      border: null,
      borderWidth: '1px 0',
      borderStyle: 'solid',
      borderColor: 'red',
    });
    expect(writeFamily('border', { borderBottom: '1px solid red' }, { bottomWidth: '2px' })).toEqual({ borderBottom: '2px solid red' });
  });

  it('unsets a cell', () => {
    expect(writeFamily('padding', { paddingLeft: '4px' }, { left: null })).toEqual({ paddingLeft: null });
    expect(writeFamily('padding', { padding: '4px' }, { left: null })).toEqual({ padding: null, paddingBlock: '4px', paddingRight: '4px' });
    expect(clearFamily({ padding: '4px', paddingLeft: '2px', gap: '1px' }, 'padding')).toEqual({ padding: null, paddingLeft: null });
  });

  it('never mixes a CSS-wide keyword with another value', () => {
    expect(writeFamily('padding', { padding: 'inherit' }, { left: '4px' })).toEqual({ padding: null, paddingBlock: 'inherit', paddingRight: 'inherit', paddingLeft: '4px' });
  });

  /** Every family, from many starting points: the changed cell gets its value and no other cell moves. */
  it('changes one cell and nothing else, whatever the layer had', () => {
    const names: StyleFamily[] = ['padding', 'margin', 'radius', 'gap', 'border', 'flex', 'flow', 'items', 'content', 'outline'];
    const valuesFor = (prop: string): string[] => {
      if (/^border(Top|Right|Bottom|Left)?$|^outline$/.test(prop)) return ['1px solid red', 'none', '0', '2px dashed'];
      if (/Width$/.test(prop)) return prop === 'borderWidth' ? ['1px', '1px 0'] : ['1px'];
      if (/Style$/.test(prop)) return prop === 'borderStyle' ? ['solid', 'none solid'] : ['dashed'];
      if (/Color$/.test(prop)) return prop === 'borderColor' ? ['red', 'red blue'] : ['green'];
      if (prop === 'flex') return ['1', '0 0 40px', 'none'];
      if (/^flex(Grow|Shrink)$/.test(prop)) return ['2'];
      if (prop === 'flexBasis') return ['10px'];
      if (prop === 'flexFlow') return ['column', 'row wrap'];
      if (prop === 'flexDirection') return ['column'];
      if (prop === 'flexWrap') return ['wrap'];
      if (/^place/.test(prop)) return ['center', 'start end'];
      if (/^(align|justify)/.test(prop)) return ['end'];
      if (/^(padding|margin|borderRadius)$/.test(prop)) return ['1px', '2px 3px', '1px 2px 3px 4px'];
      return /^(gap|\w+(Block|Inline))$/.test(prop) ? ['1px', '1px 2px'] : ['5px'];
    };
    const other = (cell: string) => (/style$/i.test(cell) ? 'dotted' : /color$/i.test(cell) ? 'pink' : cell === 'direction' ? 'column-reverse' : cell === 'wrap' ? 'wrap-reverse' : /grow|shrink/.test(cell) ? '3' : '9px');
    let checked = 0;
    for (const name of names) {
      const props = familyProps(name);
      for (const a of props)
        for (const b of props)
          for (const va of valuesFor(a))
            for (const vb of valuesFor(b)) {
              const start: StyleMap = { [a]: va, [b]: vb };
              const before = readFamily(name, start)!;
              expect(before, JSON.stringify(start)).not.toBeNull();
              for (const cell of Object.keys(before)) {
                const after = apply(start, writeFamily(name, start, { [cell]: other(cell) }));
                expect(readFamily(name, after), JSON.stringify([start, cell, after])).toEqual({ ...before, [cell]: other(cell) });
                checked++;
              }
            }
    }
    expect(checked).toBeGreaterThan(1000);
  });

  it('separates overlapping properties, and only those', () => {
    const plain: StyleMap = { padding: '8px', gap: '4px', paddingBlock: undefined, color: 'red' };
    expect(withoutOverlaps(plain)).toBe(plain);
    const apart: StyleMap = { paddingTop: '8px', paddingInline: '4px', borderTop: '1px solid red', borderLeft: 'none' };
    expect(withoutOverlaps(apart)).toBe(apart);
    expect(withoutOverlaps({ color: 'red', padding: '8px', paddingLeft: '20px' })).toEqual({ color: 'red', paddingTop: '8px', paddingRight: '8px', paddingBottom: '8px', paddingLeft: '20px' });
    expect(withoutOverlaps({ inset: '0', top: 'auto' })).toEqual({ top: 'auto', right: '0', bottom: '0', left: '0' });
    expect(withoutOverlaps({ paddingBlock: '8px', paddingTop: '2px' })).toEqual({ paddingTop: '2px', paddingBottom: '8px' });
  });

  it('shows a change as CSS', () => {
    expect(describePatch({ display: 'flex', flexDirection: 'row', gridTemplateColumns: null })).toBe('display: flex; flex-direction: row; removes grid-template-columns');
    expect(splitValue('a b(c, d e) "f g"', 'space')).toEqual(['a', 'b(c, d e)', '"f g"']);
  });
});

describe('Fill, Hug and Fixed', () => {
  const ctx = (layout: SizeContext['layout'], more: Partial<SizeContext> = {}): SizeContext => ({ layout, display: 'block', shrinks: false, ...more });

  it('reads what a missing size means where the layer sits', () => {
    expect(sizeMode('width', {}, ctx('block'))).toBe('fill');
    expect(sizeMode('width', {}, ctx('block', { shrinks: true }))).toBe('hug');
    expect(sizeMode('height', {}, ctx('block'))).toBe('hug');
    expect(sizeMode('width', {}, ctx('row'))).toBe('hug');
    expect(sizeMode('height', {}, ctx('row'))).toBe('fill');
    expect(sizeMode('height', {}, ctx('row', { alignItems: 'center' }))).toBe('hug');
    expect(sizeMode('width', {}, ctx('column'))).toBe('fill');
    expect(sizeMode('width', { flex: '1' }, ctx('row'))).toBe('fill');
    expect(sizeMode('width', { flex: '1' }, ctx('column'))).toBe('fill');
    expect(sizeMode('width', { width: '100%' }, ctx('row'))).toBe('fill');
    expect(sizeMode('width', { width: '240px' }, ctx('grid'))).toBe('fixed');
    expect(sizeMode('width', { position: 'absolute' }, ctx('column'))).toBe('hug');
  });

  it('writes the least CSS that gives the mode', () => {
    expect(sizePatch('width', 'fill', { width: '240px' }, ctx('column'))).toEqual({ width: null });
    expect(sizePatch('width', 'fill', {}, ctx('row'))).toEqual({ flex: '1' });
    expect(sizePatch('width', 'fill', {}, ctx('column', { alignItems: 'center' }))).toEqual({ alignSelf: 'stretch' });
    expect(sizePatch('width', 'hug', {}, ctx('column'))).toEqual({ width: 'fit-content' });
    expect(sizePatch('width', 'hug', { flex: '1' }, ctx('row'))).toEqual({ flex: null });
    expect(sizePatch('width', 'fixed', { flex: '1' }, ctx('row'), '240px')).toEqual({ flex: null, width: '240px' });
    expect(sizePatch('width', 'fixed', {}, ctx('block', { display: 'inline' }), '80px')).toEqual({ display: 'inline-block', width: '80px' });
    expect(sizePatch('width', 'fill', {}, ctx('block', { display: 'inline' }))).toEqual({ display: 'inline-block', width: '100%' });
    // Already filling: nothing to rewrite.
    expect(sizePatch('width', 'fill', { width: '100%' }, ctx('block'))).toEqual({});
  });

  it('gives the mode it was asked for, everywhere', () => {
    const starts: StyleMap[] = [{}, { width: '100%' }, { width: '240px', height: '40px' }, { flex: '1' }, { flexGrow: '1' }, { flex: '1 0 auto' }, { alignSelf: 'center' }, { justifySelf: 'end' }, { position: 'absolute' }];
    for (const layout of ['row', 'column', 'grid', 'block'] as const)
      for (const alignItems of [undefined, 'center', 'stretch'])
        for (const shrinks of [true, false])
          for (const styles of starts)
            for (const axis of ['width', 'height'] as const)
              for (const mode of ['fill', 'hug', 'fixed'] as const) {
                const c = ctx(layout, { shrinks, ...(alignItems && { alignItems }) });
                const after = apply(styles, sizePatch(axis, mode, styles, c, '50px'));
                expect(sizeMode(axis, after, c), JSON.stringify({ c, styles, axis, mode, after })).toBe(mode);
              }
  });

  it('reads the parent layout from its styles', () => {
    expect(parentLayout({ display: 'flex', flexFlow: 'column wrap', alignItems: 'center' })).toEqual({ layout: 'column', alignItems: 'center' });
    expect(parentLayout({ display: 'inline-grid', placeItems: 'center' })).toEqual({ layout: 'grid', alignItems: 'center', justifyItems: 'center' });
    expect(parentLayout({})).toEqual({ layout: 'block' });
  });
});

describe('gradient layers', () => {
  const two: StyleMap = { backgroundImage: 'linear-gradient(90deg, red, rgb(0, 0, 255)), radial-gradient(circle at top, white, black 40%)', backgroundSize: 'auto, 10px 10px' };

  it('splits, adds, changes and removes them with the lists that pair up', () => {
    expect(gradientLayers(two)).toHaveLength(2);
    expect(removeGradient(two, 0)).toEqual({ backgroundImage: 'radial-gradient(circle at top, white, black 40%)', backgroundSize: '10px 10px' });
    expect(removeGradient({ backgroundImage: 'linear-gradient(red, blue)' }, 0)).toEqual({ backgroundImage: null });
    expect(addGradient(two, 'linear-gradient(red, blue)').backgroundSize).toBe('auto, auto, 10px 10px');
    expect(gradientLayers(apply(two, setGradient(two, 1, 'linear-gradient(red, blue)')))[1]).toBe('linear-gradient(red, blue)');
  });

  it('takes a gradient apart and puts it back the same', () => {
    for (const g of [...gradientLayers(two), 'linear-gradient(var(--color-primary), transparent)', 'repeating-conic-gradient(from 45deg, #fff 0 25%, #000 0 50%)', 'radial-gradient(90% 70% at 12% 8%, red, blue 40%)'])
      expect(formatGradient(parseGradient(g)!)).toBe(g);
    expect(parseGradient('linear-gradient(red, 30%, blue)')).toBeNull();
  });
});
