import type { StyleMap } from './schema';
import { readFamily, writeFamily, type StylePatch } from './style-families';

/**
 * Fill, Hug and Fixed in CSS terms. What a missing width means depends on
 * where the layer sits: it stretches in a column, hugs in a row, and fills a
 * plain block. So the mode is read from the layer and its parent's layout, and
 * choosing one writes the least CSS that gives it there.
 */
export type SizeMode = 'fill' | 'hug' | 'fixed';
export type SizeAxis = 'width' | 'height';

export interface SizeContext {
  /** How the parent lays out its children. */
  layout: 'row' | 'column' | 'grid' | 'block';
  /** The parent's `align-items` and `justify-items`, if it sets them. */
  alignItems?: string;
  justifyItems?: string;
  /** The layer's own display. In a flex or grid parent an inline one doesn't matter. */
  display: string;
  /** Buttons, inputs and images keep their own size where a plain box would stretch. */
  shrinks: boolean;
}

/** Tags the browser sizes to their content (or intrinsic size) in block layout, whatever their display. */
export const SHRINKING_TAGS: ReadonlySet<string> = new Set(['button', 'input', 'select', 'textarea', 'img']);

const isAuto = (v: string | undefined) => v === undefined || /^auto$/i.test(v);
const isStretch = (v: string | undefined) => v === undefined || /^(auto|normal|stretch)$/i.test(v);
const FULL = /^(100%|stretch|-webkit-fill-available)$/i;
const CONTENT = /^(fit-content|max-content|min-content)$/i;

/** The layout a parent gives its children, from its stored styles. */
export function parentLayout(styles: StyleMap): Pick<SizeContext, 'layout' | 'alignItems' | 'justifyItems'> {
  const display = styles.display ?? '';
  const items = readFamily('items', styles) ?? {};
  const both = { ...(items.align && { alignItems: items.align }), ...(items.justify && { justifyItems: items.justify }) };
  if (/grid$/.test(display)) return { layout: 'grid', ...both };
  if (/flex$/.test(display)) return { layout: readFamily('flow', styles)?.direction?.startsWith('column') ? 'column' : 'row', ...both };
  return { layout: 'block' };
}

const isMain = (axis: SizeAxis, ctx: SizeContext) => (axis === 'width' ? ctx.layout === 'row' : ctx.layout === 'column');
const outOfFlow = (styles: StyleMap) => styles.position === 'absolute' || styles.position === 'fixed';

export function sizeMode(axis: SizeAxis, styles: StyleMap, ctx: SizeContext): SizeMode {
  const own = styles[axis];
  if (own !== undefined && FULL.test(own)) return 'fill';
  if (own !== undefined && CONTENT.test(own)) return 'hug';
  if (outOfFlow(styles)) return isAuto(own) ? 'hug' : 'fixed';
  if (isMain(axis, ctx) && Number(readFamily('flex', styles)?.grow ?? 0) > 0) return 'fill';
  if (!isAuto(own)) return 'fixed';
  if (isMain(axis, ctx)) return 'hug';
  if (ctx.layout === 'block') return axis === 'height' || ctx.shrinks || ctx.display.startsWith('inline') ? 'hug' : 'fill';
  // Across a flex line, or in a grid cell: stretched unless something aligns it.
  const across = ctx.layout === 'grid' && axis === 'width';
  const self = across ? styles.justifySelf : styles.alignSelf;
  const items = across ? ctx.justifyItems : ctx.alignItems;
  const stretched = isStretch(self) && (self === 'stretch' || isStretch(items));
  if (ctx.layout === 'grid' && styles.aspectRatio && self !== 'stretch') return 'hug';
  return stretched ? 'fill' : 'hug';
}

/** The style changes that give a layer this size mode. `fixed` takes the size to set. */
export function sizePatch(axis: SizeAxis, mode: SizeMode, styles: StyleMap, ctx: SizeContext, size = 'auto'): StylePatch {
  const patch: StylePatch = {};
  const main = isMain(axis, ctx) && !outOfFlow(styles);
  const flex = readFamily('flex', styles);
  // Growing is how a flex item fills its line, so any other mode ends it.
  if (main && mode !== 'fill' && Number(flex?.grow ?? 0) > 0) {
    Object.assign(patch, writeFamily('flex', styles, { grow: null, basis: null, ...(flex?.shrink === '1' && { shrink: null }) }));
  }
  const without = (): StyleMap => {
    const next: StyleMap = { ...styles };
    delete next[axis];
    for (const [k, v] of Object.entries(patch)) {
      if (v === null) delete next[k as keyof StyleMap];
      else next[k as keyof StyleMap] = v;
    }
    return next;
  };
  // An inline box ignores its width and height.
  const sized: StylePatch = ctx.layout === 'block' && !outOfFlow(styles) && ctx.display === 'inline' ? { display: 'inline-block' } : {};
  if (mode === 'fixed') return { ...patch, ...sized, [axis]: size };
  if (mode === 'fill' && sizeMode(axis, styles, ctx) === 'fill' && !sized.display) return patch;
  if (styles[axis] !== undefined) patch[axis] = null;
  if (sizeMode(axis, without(), ctx) === mode) return patch;
  if (mode === 'hug') return { ...patch, [axis]: 'fit-content' };
  if (main) return { ...patch, ...(writeFamily('flex', styles, { grow: '1', shrink: '1', basis: '0%' }) ?? { flex: '1' }) };
  if (ctx.layout === 'block' || outOfFlow(styles)) return { ...patch, ...sized, [axis]: '100%' };
  return { ...patch, [ctx.layout === 'grid' && axis === 'width' ? 'justifySelf' : 'alignSelf']: 'stretch' };
}
