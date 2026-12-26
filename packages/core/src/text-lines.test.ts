import { describe, expect, it } from 'vitest';
import type { StyleMap } from './schema';
import { readFamily, withoutOverlaps, writeFamily, type StylePatch } from './style-families';
import { canLimitLines, maxLinesOf, maxLinesPatch, textWrapOf, textWrapPatch } from './text-lines';

const apply = (styles: StyleMap, patch: StylePatch | null): StyleMap =>
  Object.fromEntries(Object.entries({ ...styles, ...patch! }).filter(([, v]) => v !== null)) as StyleMap;

const CUT: StyleMap = { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' };
const clamp = (n: number, display = '-webkit-box') => ({ display, WebkitBoxOrient: 'vertical', WebkitLineClamp: String(n), overflow: 'hidden' });

describe('text wrap', () => {
  it('reads both properties that decide it, in the order they apply', () => {
    expect(textWrapOf({})).toBeUndefined();
    expect(textWrapOf({ whiteSpace: 'nowrap' })).toBe('nowrap');
    expect(textWrapOf({ whiteSpace: 'normal' })).toBe('wrap');
    expect(textWrapOf({ textWrap: 'balance', whiteSpace: 'nowrap' })).toBe('nowrap');
    expect(textWrapOf({ whiteSpace: 'nowrap', textWrap: 'balance' })).toBe('balance');
    expect(textWrapOf({ textWrap: 'balance', whiteSpace: 'normal' })).toBe('balance');
    expect(textWrapOf({ whiteSpace: 'pre-line' })).toBeNull();
  });

  it('leaves one property saying it', () => {
    expect(apply({ whiteSpace: 'nowrap', color: 'red' }, textWrapPatch({ whiteSpace: 'nowrap' }, 'p', 'balance', 'block'))).toEqual({ color: 'red', textWrap: 'balance' });
    expect(apply({ whiteSpace: 'nowrap' }, textWrapPatch({ whiteSpace: 'nowrap' }, 'p', null, 'block'))).toEqual({});
  });
});

describe('max lines', () => {
  it('reads both ways of cutting text off, and only when they work', () => {
    expect(maxLinesOf(CUT)).toBe(1);
    expect(maxLinesOf(clamp(3))).toBe(3);
    expect(maxLinesOf({ textOverflow: 'ellipsis' })).toBeNull();
    expect(maxLinesOf({ ...clamp(3), display: 'block' })).toBeNull();
    expect(maxLinesOf({ ...clamp(3), overflow: 'visible' })).toBeNull();
  });

  it('sets, changes and removes the limit without leaving anything behind', () => {
    const three = apply({ color: 'red' }, maxLinesPatch({ color: 'red' }, 'p', 3, 'block'));
    expect(three).toEqual({ color: 'red', ...clamp(3) });
    expect(maxLinesPatch(three, 'p', 2, 'block')).toEqual({ WebkitLineClamp: '2' });
    expect(apply(three, maxLinesPatch(three, 'p', null, 'block'))).toEqual({ color: 'red' });
    expect(apply(CUT, maxLinesPatch(CUT, 'p', 2, 'block'))).toEqual(clamp(2));
    expect(apply(CUT, maxLinesPatch(CUT, 'p', null, 'block'))).toEqual({ whiteSpace: 'nowrap' });
    expect(apply({ whiteSpace: 'nowrap' }, maxLinesPatch({ whiteSpace: 'nowrap' }, 'p', 1, 'item'))).toEqual(CUT);
    expect(maxLinesPatch({}, 'p', null, 'block')).toEqual({});
  });

  it('keeps the kind of box the layer was', () => {
    const inline = apply({}, maxLinesPatch({}, 'span', 2, 'inline'));
    expect(inline.display).toBe('-webkit-inline-box');
    expect(apply(inline, maxLinesPatch(inline, 'span', null, 'inline'))).toEqual({});
    expect(apply({ ...inline, width: '80px' }, maxLinesPatch({ ...inline, width: '80px' }, 'span', null, 'inline'))).toEqual({ width: '80px', display: 'inline-block' });
    expect(apply(clamp(2) as StyleMap, maxLinesPatch(clamp(2), 'span', null, 'block'))).toEqual({ display: 'block' });
    expect(apply({ ...inline, width: '80px' }, maxLinesPatch({ ...inline, width: '80px' }, 'button', null, 'inline'))).toEqual({ width: '80px' });
    // In a row, column or grid its display makes no difference, so none is left behind.
    expect(apply(clamp(2) as StyleMap, maxLinesPatch(clamp(2), 'span', null, 'item'))).toEqual({});
    expect(canLimitLines({ display: 'flex' })).toBe(false);
  });

  it('text that stops wrapping, or starts to, keeps a limit that can hold', () => {
    const line = apply(clamp(3), textWrapPatch(clamp(3), 'p', 'nowrap', 'block'));
    expect(line).toEqual({ textWrap: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' });
    expect(maxLinesOf(line)).toBe(1);
    expect(apply(line, textWrapPatch(line, 'p', 'pretty', 'block'))).toEqual({ textWrap: 'pretty' });
    expect(apply(clamp(3), textWrapPatch(clamp(3), 'p', 'balance', 'block'))).toEqual({ ...clamp(3), textWrap: 'balance' });
  });
});

describe('text decoration', () => {
  it('is one thing however it was written', () => {
    expect(readFamily('decoration', { textDecoration: 'underline' })).toEqual({ line: 'underline', style: 'solid', color: 'currentcolor', thickness: 'auto' });
    expect(readFamily('decoration', { textDecoration: '2px wavy line-through var(--color-error) underline' })).toEqual({ line: 'line-through underline', style: 'wavy', color: 'var(--color-error)', thickness: '2px' });
    expect(readFamily('decoration', { textDecoration: 'underline', textDecorationThickness: '1px' })).toMatchObject({ line: 'underline', thickness: '1px' });
    expect(readFamily('decoration', { textDecoration: 'var(--link)' })).toBeNull();
    expect(writeFamily('decoration', { textDecoration: 'none' }, { line: 'underline' })).toEqual({ textDecoration: 'underline' });
    expect(writeFamily('decoration', { textDecoration: 'underline' }, { line: 'underline line-through', color: 'red' })).toEqual({ textDecoration: 'underline line-through red' });
    expect(writeFamily('decoration', {}, { line: 'underline' })).toEqual({ textDecorationLine: 'underline' });
    expect(withoutOverlaps({ textDecoration: 'underline', textDecorationColor: 'red' })).toEqual({
      textDecorationLine: 'underline', textDecorationStyle: 'solid', textDecorationColor: 'red', textDecorationThickness: 'auto',
    });
  });
});
