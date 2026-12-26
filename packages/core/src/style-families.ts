import type { StyleMap, StyleProp } from './schema';

/**
 * CSS writes one thing several ways: `padding`, `padding-inline` and
 * `padding-left` all set the left padding. A family is the set of properties
 * that overlap like that, split into cells (one per value CSS keeps), so a
 * control can read what a layer has however it was written, and change one
 * cell without disturbing the rest.
 *
 * Styles apply in the order they were set, so a shorthand and a longhand that
 * cover the same cell are ambiguous to edit in place. `writeFamily` edits the
 * property that's there when only one covers a cell, and rewrites the family
 * without overlaps when several do.
 */

export type StylePatch = Partial<Record<StyleProp, string | null>>;

interface FamilyProp {
  prop: StyleProp;
  cells: readonly string[];
  /** The value of each cell, or null when it can't be told (`border: var(--x)`). */
  parse(value: string): string[] | null;
  /** The property's value for these cells, or null when it can't say them. */
  build(cells: readonly string[]): string | null;
}

const WIDE_KEYWORD = /^(inherit|initial|unset|revert|revert-layer)$/i;

/** Splits on whitespace or commas that aren't inside parentheses or quotes. */
export function splitValue(value: string, separator: 'space' | 'comma'): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = '';
  let part = '';
  for (const c of value) {
    if (quote) {
      if (c === quote) quote = '';
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (depth === 0 && (separator === 'comma' ? c === ',' : /\s/.test(c))) {
      if (part.trim()) parts.push(part.trim());
      part = '';
      continue;
    }
    part += c;
  }
  if (part.trim()) parts.push(part.trim());
  return parts;
}

const allEqual = (cells: readonly string[]) => cells.every((c) => c === cells[0]);

/** A property whose value is `cells.length` parts; a CSS-wide keyword fills them all and can't be mixed. */
function family(prop: StyleProp, cells: readonly string[], split: (parts: string[]) => string[] | null, join: (cells: readonly string[]) => string | null): FamilyProp {
  return {
    prop,
    cells,
    parse(value) {
      if (WIDE_KEYWORD.test(value.trim())) return cells.map(() => value.trim());
      return split(splitValue(value, 'space'));
    },
    build(values) {
      if (values.some((v) => WIDE_KEYWORD.test(v))) return allEqual(values) ? values[0]! : null;
      return join(values);
    },
  };
}

const one = (prop: StyleProp, cell: string) => family(prop, [cell], (p) => (p.length === 1 ? p : null), ([v]) => v!);

/** One or two values: `gap: row column`, `padding-block: top bottom`. */
const two = (prop: StyleProp, a: string, b: string) =>
  family(
    prop,
    [a, b],
    (p) => (p.length === 1 ? [p[0]!, p[0]!] : p.length === 2 ? p : null),
    ([x, y]) => (x === y ? x! : `${x} ${y}`),
  );

/** One to four values, clockwise from the top (or the top left). */
const four = (prop: StyleProp, cells: readonly [string, string, string, string]) =>
  family(
    prop,
    cells,
    (p) => (p.length < 1 || p.length > 4 || p.includes('/') ? null : [p[0]!, p[1] ?? p[0]!, p[2] ?? p[0]!, p[3] ?? p[1] ?? p[0]!]),
    ([t, r, b, l]) => (r !== l ? `${t} ${r} ${b} ${l}` : t !== b ? `${t} ${r} ${b}` : t !== r ? `${t} ${r}` : t!),
  );

const LINE_STYLE = /^(none|hidden|solid|dashed|dotted|double|groove|ridge|inset|outset|auto)$/i;
const LINE_WIDTH = /^(thin|medium|thick|[+-]?(\d+\.?\d*|\.\d+)([a-z]+)?|(calc|min|max|clamp)\(.*\))$/i;

/** `1px solid red`, in any order, into width, style and color. What's left out is CSS's own default. */
function parseLine(parts: string[]): [string, string, string] | null {
  let width: string | undefined;
  let style: string | undefined;
  let color: string | undefined;
  for (const part of parts) {
    if (LINE_STYLE.test(part) && style === undefined) style = part;
    else if (LINE_WIDTH.test(part) && width === undefined) width = part;
    // A variable's type doesn't show in the value: only color tokens say so in their name.
    else if (/^var\(/i.test(part) && !/^var\(--color-/i.test(part)) return null;
    else if (color === undefined) color = part;
    else return null;
  }
  return parts.length ? [width ?? 'medium', style ?? 'none', color ?? 'currentcolor'] : null;
}

const buildLine = (w: string, s: string, c: string) => {
  const color = /^currentcolor$/i.test(c) ? [] : [c];
  if (/^none$/i.test(s) && !color.length && /^(medium|0)$/i.test(w)) return w === '0' ? '0' : 'none';
  return [w, s, ...color].join(' ');
};

const line = (prop: StyleProp, side: string) =>
  family(prop, [`${side}Width`, `${side}Style`, `${side}Color`], parseLine, ([w, s, c]) => buildLine(w!, s!, c!));

const DECORATION_LINES = ['underline', 'overline', 'line-through'];

/** `underline wavy red 2px`, in any order; several lines stay one cell (`underline line-through`). */
function parseDecoration(parts: string[]): [string, string, string, string] | null {
  const lines: string[] = [];
  let style: string | undefined;
  let color: string | undefined;
  let thickness: string | undefined;
  for (const part of parts) {
    if (DECORATION_LINES.includes(part) || part === 'none') lines.push(part);
    else if (/^(solid|double|dotted|dashed|wavy)$/.test(part) && style === undefined) style = part;
    else if (/^(auto|from-font|[+-]?(\d+\.?\d*|\.\d+)([a-z]+|%)?|(calc|min|max|clamp)\(.*\))$/.test(part) && thickness === undefined) thickness = part;
    else if (/^var\(/i.test(part) && !/^var\(--color-/i.test(part)) return null;
    else if (color === undefined) color = part;
    else return null;
  }
  if (!parts.length || (lines.includes('none') && lines.length > 1)) return null;
  return [lines.join(' ') || 'none', style ?? 'solid', color ?? 'currentcolor', thickness ?? 'auto'];
}

export const SIDES = ['top', 'right', 'bottom', 'left'] as const;
export const CORNERS = ['topLeft', 'topRight', 'bottomRight', 'bottomLeft'] as const;
export type Side = (typeof SIDES)[number];
export type Corner = (typeof CORNERS)[number];

const box = (name: 'padding' | 'margin'): FamilyProp[] => [
  four(name, SIDES),
  two(`${name}Block`, 'top', 'bottom'),
  two(`${name}Inline`, 'left', 'right'),
  one(`${name}Top`, 'top'),
  one(`${name}Right`, 'right'),
  one(`${name}Bottom`, 'bottom'),
  one(`${name}Left`, 'left'),
];

const sideCells = (part: 'Width' | 'Style' | 'Color') => SIDES.map((s) => `${s}${part}`) as [string, string, string, string];

/**
 * Widest property first in each family: a rewrite uses the first that fits.
 * `padding-inline` is left and right, so these read left-to-right text.
 */
const FAMILIES = {
  padding: box('padding'),
  margin: box('margin'),
  radius: [
    four('borderRadius', CORNERS),
    one('borderTopLeftRadius', 'topLeft'),
    one('borderTopRightRadius', 'topRight'),
    one('borderBottomRightRadius', 'bottomRight'),
    one('borderBottomLeftRadius', 'bottomLeft'),
  ],
  border: [
    family(
      'border',
      SIDES.flatMap((s) => [`${s}Width`, `${s}Style`, `${s}Color`]),
      (p) => {
        const parsed = parseLine(p);
        return parsed && SIDES.flatMap(() => parsed);
      },
      (v) => (v.every((x, i) => x === v[i % 3]) ? buildLine(v[0]!, v[1]!, v[2]!) : null),
    ),
    four('borderWidth', sideCells('Width')),
    four('borderStyle', sideCells('Style')),
    four('borderColor', sideCells('Color')),
    line('borderTop', 'top'),
    line('borderRight', 'right'),
    line('borderBottom', 'bottom'),
    line('borderLeft', 'left'),
    ...(['Width', 'Style', 'Color'] as const).flatMap((part) => [
      one(`borderTop${part}`, `top${part}`),
      one(`borderRight${part}`, `right${part}`),
      one(`borderBottom${part}`, `bottom${part}`),
      one(`borderLeft${part}`, `left${part}`),
    ]),
  ],
  outline: [family('outline', ['width', 'style', 'color'], parseLine, ([w, s, c]) => buildLine(w!, s!, c!))],
  decoration: [
    family('textDecoration', ['line', 'style', 'color', 'thickness'], parseDecoration, ([l, s, c, t]) =>
      [l, ...(s === 'solid' ? [] : [s]), ...(/^currentcolor$/i.test(c!) ? [] : [c]), ...(t === 'auto' ? [] : [t])].join(' '),
    ),
    family('textDecorationLine', ['line'], (p) => (p.length ? [p.join(' ')] : null), ([l]) => l!),
    one('textDecorationStyle', 'style'),
    one('textDecorationColor', 'color'),
    one('textDecorationThickness', 'thickness'),
  ],
  inset: [four('inset', SIDES), two('insetBlock', 'top', 'bottom'), two('insetInline', 'left', 'right'), ...SIDES.map((s) => one(s, s))],
  overflow: [two('overflow', 'x', 'y'), one('overflowX', 'x'), one('overflowY', 'y')],
  gap: [two('gap', 'row', 'column'), one('rowGap', 'row'), one('columnGap', 'column')],
  /** How items sit in their line or cell: `align` is up and down in a row, `justify` across in a grid. */
  items: [two('placeItems', 'align', 'justify'), one('alignItems', 'align'), one('justifyItems', 'justify')],
  content: [two('placeContent', 'align', 'justify'), one('alignContent', 'align'), one('justifyContent', 'justify')],
  flow: [
    family(
      'flexFlow',
      ['direction', 'wrap'],
      (p) => {
        const wrap = p.find((x) => /wrap/i.test(x));
        const direction = p.find((x) => /^(row|column)/i.test(x));
        return p.length === Number(!!wrap) + Number(!!direction) ? [direction ?? 'row', wrap ?? 'nowrap'] : null;
      },
      (v) => v.join(' '),
    ),
    one('flexDirection', 'direction'),
    one('flexWrap', 'wrap'),
  ],
  flex: [
    family(
      'flex',
      ['grow', 'shrink', 'basis'],
      (p) => {
        const isNumber = (x: string | undefined) => x !== undefined && /^(\d+\.?\d*|\.\d+)$/.test(x);
        if (p.length === 1 && p[0] === 'auto') return ['1', '1', 'auto'];
        if (p.length === 1 && p[0] === 'none') return ['0', '0', 'auto'];
        if (p.some((x) => /^var\(/i.test(x)) || p.length > 3) return null;
        const numbers = p.filter(isNumber);
        const basis = p.filter((x) => !isNumber(x));
        if (p.length === 3 && numbers.length === 3 && Number(p[2]) === 0) return [p[0]!, p[1]!, '0%'];
        if (numbers.length > 2 || basis.length > 1) return null;
        return [numbers[0] ?? '1', numbers[1] ?? '1', basis[0] ?? '0%'];
      },
      ([g, s, b]) => (s === '1' && b === '0%' ? g! : `${g} ${s} ${b}`),
    ),
    one('flexGrow', 'grow'),
    one('flexShrink', 'shrink'),
    one('flexBasis', 'basis'),
  ],
} as const satisfies Record<string, readonly FamilyProp[]>;

export type StyleFamily = keyof typeof FAMILIES;
export type FamilyCells = Readonly<Record<string, string | undefined>>;

const members = (name: StyleFamily): readonly FamilyProp[] => FAMILIES[name];

/** Every property that belongs to these families. */
export const familyProps = (...names: StyleFamily[]): StyleProp[] => names.flatMap((n) => members(n).map((m) => m.prop));

/** The family's properties a layer sets, in the order they apply. */
function present(name: StyleFamily, styles: StyleMap): Array<{ member: FamilyProp; value: string }> {
  const byProp = new Map(members(name).map((m) => [m.prop as string, m]));
  return Object.entries(styles).flatMap(([prop, value]) => {
    const member = byProp.get(prop);
    return member && value !== undefined ? [{ member, value }] : [];
  });
}

/**
 * The value of each cell a layer sets, or null when one of the family's
 * properties can't be taken apart (it's still valid CSS, only not something a
 * control can edit piece by piece).
 */
export function readFamily(name: StyleFamily, styles: StyleMap): FamilyCells | null {
  const cells: Record<string, string> = {};
  for (const { member, value } of present(name, styles)) {
    const values = member.parse(value);
    if (!values) return null;
    member.cells.forEach((cell, i) => (cells[cell] = values[i]!));
  }
  return cells;
}

/** Removes everything a layer sets in these families. */
export function clearFamily(styles: StyleMap, ...names: StyleFamily[]): StylePatch {
  return Object.fromEntries(names.flatMap((n) => present(n, styles).map(({ member }) => [member.prop, null])));
}

/** The fewest properties that say these cells without overlapping, widest first. */
function compose(name: StyleFamily, cells: Readonly<Record<string, string>>): StylePatch {
  const left = new Set(Object.keys(cells));
  const patch: StylePatch = {};
  for (const member of members(name)) {
    if (!member.cells.every((c) => left.has(c))) continue;
    const value = member.build(member.cells.map((c) => cells[c]!));
    if (value === null) continue;
    patch[member.prop] = value;
    for (const c of member.cells) left.delete(c);
  }
  return patch;
}

/**
 * The style changes that give these cells new values (null unsets one) and
 * leave every other cell as it is. A family that can't be read is only
 * replaced, never patched: null unless `changes` covers all of it.
 */
export function writeFamily(name: StyleFamily, styles: StyleMap, changes: Readonly<Record<string, string | null>>): StylePatch | null {
  const set = present(name, styles);
  const current = readFamily(name, styles);
  const changed = Object.keys(changes);
  if (!current) {
    const every = new Set(members(name).flatMap((m) => m.cells));
    if (![...every].every((c) => typeof changes[c] === 'string')) return null;
    return { ...clearFamily(styles, name), ...compose(name, changes as Record<string, string>) };
  }

  const covering = (cell: string) => set.filter(({ member }) => member.cells.includes(cell));
  if (changed.every((c) => covering(c).length <= 1)) {
    const patch: StylePatch = {};
    let inPlace = true;
    for (const { member, value } of set) {
      if (!member.cells.some((c) => c in changes)) continue;
      const own = member.parse(value)!;
      const next = member.cells.map((c, i) => (c in changes ? changes[c]! : own[i]!));
      const built = next.every((v) => v === null) ? null : next.some((v) => v === null) ? undefined : member.build(next);
      if (built === undefined || (built === null && next.some((v) => v !== null))) {
        inPlace = false;
        break;
      }
      patch[member.prop] = built;
    }
    if (inPlace) {
      const fresh = changed.filter((c) => covering(c).length === 0 && changes[c] !== null);
      return { ...patch, ...compose(name, Object.fromEntries(fresh.map((c) => [c, changes[c]!]))) };
    }
  }

  const next = Object.fromEntries(
    Object.entries({ ...current, ...changes }).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
  );
  return { ...clearFamily(styles, name), ...compose(name, next) };
}

const FAMILY_OF = new Map(Object.entries(FAMILIES).flatMap(([name, list]) => list.map((m) => [m.prop as string, name as StyleFamily] as const)));

/**
 * The same styles with no two properties setting one cell: where a shorthand
 * and a longhand overlap, each cell gets its own property. For renderers that
 * update an element property by property (React), where setting `padding` again
 * would wipe out a `padding-left` that didn't change.
 */
export function withoutOverlaps(styles: StyleMap): StyleMap {
  const counts = new Map<StyleFamily, number>();
  for (const prop in styles) {
    const name = FAMILY_OF.get(prop);
    if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  let result = styles;
  for (const [name, count] of counts) {
    if (count < 2) continue;
    const set = present(name, styles);
    const cells = readFamily(name, styles);
    if (!cells || set.reduce((n, { member }) => n + member.cells.length, 0) === Object.keys(cells).length) continue;
    const next: Record<string, string> = { ...result } as Record<string, string>;
    for (const { member } of set) delete next[member.prop];
    for (const member of members(name)) if (member.cells.length === 1) next[member.prop] = cells[member.cells[0]!] ?? '';
    result = Object.fromEntries(Object.entries(next).filter(([, v]) => v !== '')) as StyleMap;
  }
  return result;
}

const kebab = (prop: string) => prop.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/** A style change as CSS, for showing what a control writes: `display: flex; flex-direction: row`. */
export function describePatch(patch: StylePatch): string {
  const entries = Object.entries(patch);
  const sets = entries.filter(([, v]) => v !== null).map(([p, v]) => `${kebab(p)}: ${v}`);
  const removes = entries.filter(([, v]) => v === null).map(([p]) => `removes ${kebab(p)}`);
  return [...sets, ...removes].join('; ');
}
