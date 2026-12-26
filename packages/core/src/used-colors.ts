import type { NodePatch } from './document';
import type { SceneNode, StyleMap, StyleProp } from './schema';
import { getStyleMeta } from './schema';
import type { StylePatch } from './style-families';

/**
 * The colors a layer sets, wherever CSS lets one appear: on its own, in a
 * border, a shadow, a gradient or a mix, at any screen size and in any state.
 * Listing them and swapping one go through the same reader, so what's listed
 * is what changes.
 */

const NAMES = new Set(
  ('aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan ' +
    'darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet ' +
    'deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki ' +
    'lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow ' +
    'lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin ' +
    'navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue ' +
    'saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen').split(' '),
);

/** Properties that hold a color beside other values. */
const WITH_COLOR: ReadonlySet<StyleProp> = new Set<StyleProp>([
  'border', 'borderTop', 'borderRight', 'borderBottom', 'borderLeft', 'outline', 'backgroundImage', 'boxShadow', 'textShadow', 'textDecoration', 'filter', 'backdropFilter',
]);
export const canHoldColor = (prop: StyleProp) => WITH_COLOR.has(prop) || !!getStyleMeta(prop).tokenGroups?.includes('color');

/** One color as a whole. A mix isn't one: it's made of the colors inside it. */
const COLOR_FUNCTION = /^(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)$/i;

const closing = (value: string, open: number) => {
  let depth = 0;
  for (let i = open; i < value.length; i++) {
    if (value[i] === '(') depth++;
    else if (value[i] === ')' && --depth === 0) return i + 1;
  }
  return value.length;
};

interface Found {
  start: number;
  end: number;
  color: string;
}

function find(value: string): Found[] {
  const found: Found[] = [];
  const word = /#[0-9a-f]+\b|-{0,2}[a-z][\w-]*/gi;
  for (let m = word.exec(value); m; m = word.exec(value)) {
    const start = m.index;
    let end = start + m[0].length;
    const name = m[0].toLowerCase();
    if (value[end] === '(') {
      const isVar = name === 'var';
      if (!isVar && !COLOR_FUNCTION.test(name)) continue;
      end = closing(value, end);
      word.lastIndex = end;
      // Only a color token's name says that it holds a color.
      if (isVar && !/^var\(\s*--color-/i.test(value.slice(start, end))) continue;
    } else if (name[0] === '#' ? ![4, 5, 7, 9].includes(name.length) : !NAMES.has(name)) continue;
    found.push({ start, end, color: colorKey(value.slice(start, end)) });
  }
  return found;
}

/** The same color written the same way: `#FFF` is `#ffffff`, `rgb( 0,0,0 )` is `rgb(0, 0, 0)`. */
export function colorKey(color: string): string {
  const text = color.trim();
  if (/^#[0-9a-f]{3,4}$/i.test(text)) return `#${[...text.slice(1)].map((c) => c + c).join('')}`.toLowerCase();
  if (/^var\(/i.test(text)) return text.replace(/\s+/g, '');
  return text.toLowerCase().replace(/\s+/g, ' ').replace(/\s*,\s*/g, ', ').replace(/\(\s+/g, '(').replace(/\s+\)/g, ')');
}

/** The colors in a CSS value. `transparent`, `currentColor` and `inherit` aren't colors someone chose. */
export const colorsInValue = (value: string): string[] => [...new Set(find(value).map((f) => f.color))];

/** A CSS value with one color swapped for another, everything else as it was. */
export function swapColor(value: string, from: string, to: string): string {
  let out = '';
  let at = 0;
  for (const { start, end, color } of find(value)) {
    if (color !== from) continue;
    out += value.slice(at, start) + to;
    at = end;
  }
  return out + value.slice(at);
}

/** Which of an instance's props set styles (`componentStyleProps`). */
export type StyleProps = Readonly<Record<string, readonly StyleProp[]>>;

const styleMaps = (node: SceneNode): StyleMap[] => [node.styles, ...Object.values(node.breakpoints ?? {}), ...Object.values(node.states ?? {})];
const colorProps = (props: StyleProps) => Object.entries(props).flatMap(([name, styles]) => (styles.some(canHoldColor) ? [[name, styles.filter(canHoldColor)] as const] : []));

/** Each color a layer sets, with the properties it's in. */
export function nodeColors(node: SceneNode, props: StyleProps = {}): Map<string, Set<StyleProp>> {
  const colors = new Map<string, Set<StyleProp>>();
  const add = (value: string, where: readonly StyleProp[]) => {
    for (const color of colorsInValue(value)) {
      const set = colors.get(color) ?? new Set();
      where.forEach((p) => set.add(p));
      colors.set(color, set);
    }
  };
  for (const styles of styleMaps(node)) {
    for (const [prop, value] of Object.entries(styles) as Array<[StyleProp, string]>) if (canHoldColor(prop)) add(value, [prop]);
  }
  for (const [name, where] of colorProps(props)) add(node.instance?.props[name] ?? '', where);
  return colors;
}

/** The patch that swaps one color for another everywhere a layer sets it, or null when it doesn't. */
export function swapNodeColor(node: SceneNode, from: string, to: string, props: StyleProps = {}): NodePatch | null {
  const swap = (styles: StyleMap): StylePatch | null => {
    const changed = (Object.entries(styles) as Array<[StyleProp, string]>).flatMap(([prop, value]) => {
      const next = canHoldColor(prop) ? swapColor(value, from, to) : value;
      return next === value ? [] : [[prop, next]];
    });
    return changed.length ? Object.fromEntries(changed) : null;
  };
  const swapEach = (maps: Readonly<Record<string, StyleMap>> = {}) => {
    const changed = Object.entries(maps).flatMap(([id, styles]) => { const s = swap(styles); return s ? [[id, s]] : []; });
    return changed.length ? Object.fromEntries(changed) : null;
  };
  const styles = swap(node.styles);
  const breakpoints = swapEach(node.breakpoints as Record<string, StyleMap>);
  const states = swapEach(node.states as Record<string, StyleMap>);
  const values = colorProps(props).flatMap(([name]) => {
    const value = node.instance?.props[name];
    const next = value === undefined ? value : swapColor(value, from, to);
    return next === value ? [] : [[name, next!]];
  });
  const patch: NodePatch = { ...(styles && { styles }), ...(breakpoints && { breakpoints }), ...(states && { states }), ...(values.length && { props: Object.fromEntries(values) }) };
  return Object.keys(patch).length ? patch : null;
}
