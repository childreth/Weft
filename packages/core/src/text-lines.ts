import type { StyleMap } from './schema';
import { clearFamily, readFamily, type StylePatch } from './style-families';

/**
 * How a text layer breaks into lines and where it's cut off. CSS spreads this
 * over several properties: `white-space` and `text-wrap` both decide wrapping,
 * and cutting text off with an ellipsis takes a set of properties that only
 * work together.
 */

const SPACES = /^(normal|nowrap)$/i;

/**
 * The `text-wrap` a layer has, whichever of the two properties says it;
 * undefined if neither does, null if `white-space` also keeps line breaks or
 * spaces (`pre-line`), which `text-wrap` can't say.
 */
export function textWrapOf(styles: StyleMap): string | null | undefined {
  const { whiteSpace, textWrap } = styles;
  if (whiteSpace === undefined) return textWrap;
  if (!SPACES.test(whiteSpace)) return null;
  const spaces = /^nowrap$/i.test(whiteSpace) ? 'nowrap' : 'wrap';
  if (textWrap === undefined) return spaces;
  // The one set last wins on whether lines wrap; how they balance is only text-wrap's.
  const order = Object.keys(styles);
  if (order.indexOf('textWrap') > order.indexOf('whiteSpace')) return textWrap;
  return spaces === 'nowrap' || textWrap === 'nowrap' ? spaces : textWrap;
}

const hides = (styles: StyleMap) => {
  const { x, y } = readFamily('overflow', styles) ?? {};
  return [x, y].every((v) => v === 'hidden' || v === 'clip');
};
const isClamped = (s: StyleMap) =>
  /^\d+$/.test(s.WebkitLineClamp ?? '') && s.WebkitBoxOrient === 'vertical' && /^-webkit-(inline-)?box$/.test(s.display ?? '') && hides(s);
const isCutLine = (s: StyleMap) => s.textOverflow === 'ellipsis' && textWrapOf(s) === 'nowrap' && hides(s);

/** How many lines show before the text is cut off with an ellipsis; null if it isn't. */
export function maxLinesOf(styles: StyleMap): number | null {
  if (isClamped(styles)) return Number(styles.WebkitLineClamp);
  return isCutLine(styles) ? 1 : null;
}

/** The properties that cut the text off, when they do. */
export function maxLinesProps(styles: StyleMap): string[] {
  if (isClamped(styles)) return ['display', 'WebkitBoxOrient', 'WebkitLineClamp', 'overflow', 'overflowX', 'overflowY'];
  return isCutLine(styles) ? ['textOverflow', 'overflow', 'overflowX', 'overflowY'] : [];
}

/** Whether a layer can be cut off after some lines: that takes its `display`, so not one that lays text out itself (`flex`). */
export const canLimitLines = (styles: StyleMap) => /^(block|inline|inline-block|flow-root|-webkit-(inline-)?box)$/.test(styles.display ?? 'block');

/** Text tags the browser lays out inside a line unless told otherwise. */
const INLINE_TAGS: ReadonlySet<string> = new Set(['span', 'a', 'label', 'strong', 'em', 'small', 'button', 'textarea']);

/**
 * How a layer sits in its parent, which decides what its own `display` does:
 * `item` in a row, column or grid (it makes no difference there), otherwise
 * `inline` in a line of text or `block` on its own.
 */
export type TextPlace = 'item' | 'inline' | 'block';

const noWrapProps = (styles: StyleMap): StylePatch => ({
  ...(styles.whiteSpace !== undefined && { whiteSpace: null }),
  ...(styles.textWrap !== undefined && { textWrap: null }),
});

/** The ones among them that take a size anyway. */
const SIZED_INLINE: ReadonlySet<string> = new Set(['button', 'textarea']);

function unlimited(styles: StyleMap, tag: string, place: TextPlace): StylePatch {
  if (isClamped(styles)) {
    // Keep the kind of box it was: a width or height does nothing on an inline one.
    const sized = !SIZED_INLINE.has(tag) && (styles.width !== undefined || styles.height !== undefined);
    const display = place === 'item' ? null : styles.display === '-webkit-inline-box' ? (sized ? 'inline-block' : null) : INLINE_TAGS.has(tag) ? 'block' : null;
    return { ...clearFamily(styles, 'overflow'), WebkitLineClamp: null, WebkitBoxOrient: null, display };
  }
  return isCutLine(styles) ? { ...clearFamily(styles, 'overflow'), textOverflow: null } : {};
}

/** Cuts the text off after `lines` lines, or stops doing so (null). Whether it wraps is only changed when more than one line needs it to. */
export function maxLinesPatch(styles: StyleMap, tag: string, lines: number | null, place: TextPlace): StylePatch {
  if (lines === null) return unlimited(styles, tag, place);
  if (isClamped(styles)) return { WebkitLineClamp: String(lines) };
  const stays = textWrapOf(styles) === 'nowrap';
  // Text that can't wrap already has one line. (Inline, its box would grow with it and never cut.)
  if (stays && lines === 1 && place !== 'inline') return { ...clearFamily(styles, 'overflow'), overflow: 'hidden', textOverflow: 'ellipsis' };
  return {
    ...unlimited(styles, tag, place),
    ...(stays && noWrapProps(styles)),
    ...clearFamily(styles, 'overflow'),
    display: place === 'inline' ? '-webkit-inline-box' : '-webkit-box',
    WebkitBoxOrient: 'vertical',
    WebkitLineClamp: String(lines),
    overflow: 'hidden',
  };
}

/** Sets `text-wrap`. A layer cut off after some lines stays cut off if it can: text that can't wrap has one line. */
export function textWrapPatch(styles: StyleMap, tag: string, wrap: string | null, place: TextPlace): StylePatch {
  const own: StylePatch = { textWrap: wrap, ...(styles.whiteSpace !== undefined && { whiteSpace: null }) };
  if (wrap === 'nowrap' && isClamped(styles)) return { ...unlimited(styles, tag, place), ...own, overflow: 'hidden', textOverflow: 'ellipsis' };
  if (wrap !== 'nowrap' && isCutLine(styles)) return { ...unlimited(styles, tag, place), ...own };
  return own;
}
