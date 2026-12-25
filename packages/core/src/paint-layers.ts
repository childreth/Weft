import type { StyleMap, StyleProp } from './schema';
import { splitValue, type StylePatch } from './style-families';

/**
 * A layer's gradients. CSS paints one `background-color` with any number of
 * `background-image` layers over it, the first on top; size, position, repeat
 * and clip can be lists that pair up with them.
 */
const PAIRED: ReadonlyArray<[StyleProp, string]> = [
  ['backgroundSize', 'auto'],
  ['backgroundPosition', '0% 0%'],
  ['backgroundRepeat', 'repeat'],
  ['backgroundClip', 'border-box'],
];

export const gradientLayers = (styles: StyleMap): string[] =>
  styles.backgroundImage && styles.backgroundImage !== 'none' ? splitValue(styles.backgroundImage, 'comma') : [];

/** Lists that pair one to one with the layers have to change with them; a single value covers any number. */
function repair(styles: StyleMap, count: number, change: (list: string[], initial: string) => string[]): StylePatch {
  return Object.fromEntries(
    PAIRED.flatMap(([prop, initial]) => {
      const list = splitValue(styles[prop] ?? '', 'comma');
      return list.length > 1 && list.length === count ? [[prop, change(list, initial).join(', ') || null]] : [];
    }),
  );
}

/** Adds a gradient over the others. */
export function addGradient(styles: StyleMap, gradient: string): StylePatch {
  const layers = gradientLayers(styles);
  return { backgroundImage: [gradient, ...layers].join(', '), ...repair(styles, layers.length, (list, initial) => [initial, ...list]) };
}

export function setGradient(styles: StyleMap, index: number, gradient: string): StylePatch {
  return { backgroundImage: gradientLayers(styles).map((g, i) => (i === index ? gradient : g)).join(', ') };
}

export function removeGradient(styles: StyleMap, index: number): StylePatch {
  const layers = gradientLayers(styles);
  const drop = (list: string[]) => list.filter((_, i) => i !== index);
  return { backgroundImage: drop(layers).join(', ') || null, ...repair(styles, layers.length, drop) };
}

export type GradientKind = 'linear' | 'radial' | 'conic';

export interface Gradient {
  kind: GradientKind;
  repeating: boolean;
  /** Angle, shape or position, as written: `90deg`, `circle at top`. Empty for CSS's default. */
  line: string;
  stops: Array<{ color: string; at: string }>;
}

const LINE = /^(to\s|from\s|at\s|circle|ellipse|closest-|farthest-|in\s|[+-]?[\d.]+(deg|turn|rad|grad)\b|0$)/i;
const POSITION = /^([+-]?[\d.]+(%|[a-z]+)?|(calc|min|max|clamp)\(.*\))$/i;

/** A gradient taken apart, or null for one that needs editing as text (color hints, sized shapes in variables). */
export function parseGradient(value: string): Gradient | null {
  const match = /^(repeating-)?(linear|radial|conic)-gradient\((.*)\)$/is.exec(value.trim());
  if (!match) return null;
  const parts = splitValue(match[3]!, 'comma');
  const line = parts[0] && (LINE.test(parts[0]) || POSITION.test(splitValue(parts[0], 'space')[0]!)) ? parts.shift()! : '';
  const stops = parts.map((part) => {
    const [color, ...at] = splitValue(part, 'space');
    return color && !POSITION.test(color) && at.every((p) => POSITION.test(p)) ? { color, at: at.join(' ') } : null;
  });
  if (stops.length < 2 || stops.some((s) => s === null)) return null;
  return { kind: match[2]!.toLowerCase() as GradientKind, repeating: !!match[1], line, stops: stops as Gradient['stops'] };
}

export function formatGradient({ kind, repeating, line, stops }: Gradient): string {
  const parts = [...(line ? [line] : []), ...stops.map((s) => (s.at ? `${s.color} ${s.at}` : s.color))];
  return `${repeating ? 'repeating-' : ''}${kind}-gradient(${parts.join(', ')})`;
}
