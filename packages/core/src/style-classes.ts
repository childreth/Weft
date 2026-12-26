import { BREAKPOINTS, STATES, breakpointCondition, type SceneTree, type StyleMap } from './schema';

/**
 * Turns the inline styles of a drawn tree into a stylesheet of named classes,
 * the way someone would write the page by hand. Layers that look the same
 * share a class, so a row of cards is one set of rules, not one per card.
 *
 * A class has the same weight as the reset's attribute rules and comes after
 * them, breakpoints come after the base rules and states add a pseudo-class,
 * so nothing here needs the `!important` that inline styles force on the canvas.
 */
export interface StyleClasses {
  /** The class of a layer in the tree; none when it sets no styles. */
  classOf(node: SceneTree): string | undefined;
  css: string;
}

const kebab = (prop: string) => prop.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/** Class names for a tag whose layers share no words in their names. */
const TAG_CLASS: Record<string, string> = { div: 'box', p: 'text', span: 'text', a: 'link', img: 'image', ul: 'list', ol: 'list', li: 'item' };
const HEADING = /^h[1-6]$/;
const MAX_WORDS = 4;

const wordsOf = (name: string) =>
  name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

/** The words every name shares, numbers aside: `Section 1`, `Section 2` → `section`; `HP value`, `AC value` → `value`. */
function commonWords(names: Iterable<string>): string[] {
  const all = [...names].map(wordsOf);
  const first = all[0] ?? [];
  const shared = all.length > 1 ? first.filter((word) => !/^\d+$/.test(word) && all.every((other) => other.includes(word))) : first;
  return shared.slice(0, MAX_WORDS);
}

/** Names layers get by default, which say what they are but not what they're for. */
const GENERIC = new Set(['text', 'frame', 'box', 'link', 'image', 'list', 'item', 'heading', 'div', 'span', 'p', 'a', 'li', 'ul', 'ol', 'img', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);

/** A class name from what the layers are called, else what the layers around them are called (`stat-text`), else the tag. */
function classBase(look: Look): string {
  const kind = TAG_CLASS[look.tag] ?? (HEADING.test(look.tag) ? 'heading' : look.tag);
  const own = commonWords(look.names);
  const generic = own.length === 0 || (own.length === 1 && GENERIC.has(own[0]!));
  if (!generic) return /^[a-z]/.test(own[0]!) ? own.join('-') : `${kind}-${own.join('-')}`;
  for (const names of look.around) {
    const words = commonWords(names).filter((word) => !GENERIC.has(word));
    if (words.length && /^[a-z]/.test(words[0]!)) return `${words.join('-')}-${kind}`;
  }
  return kind;
}

/**
 * Properties that can set each other, and which of them set more than one
 * thing. Only between these does the order in a rule change what's drawn.
 */
const OVERLAPS: ReadonlyArray<[group: RegExp, wide: RegExp]> = [
  [/^border.*radius$/, /^border-radius$/],
  [/^border(?!.*radius)(?!-(?:collapse|spacing))/, /^border(?:-(?:top|right|bottom|left|width|style|color))?$/],
  [/^padding/, /^padding(?:-block|-inline)?$/],
  [/^margin/, /^margin(?:-block|-inline)?$/],
  [/^(?:inset|top|right|bottom|left)/, /^inset/],
  [/^(?:width|height|inline-size|block-size)$/, /^(?:inline|block)/],
  [/^min-/, /^min-(?:inline|block)/],
  [/^max-/, /^max-(?:inline|block)/],
  [/^(?:row-|column-)?gap$/, /^gap$/],
  [/^column(?:s|-count)$/, /^columns$/],
  [/^flex/, /^flex(?:-flow)?$/],
  [/^grid-(?:area|row|column)/, /^grid-(?:area|row|column)$/],
  [/^(?:place|align|justify)-/, /^place-/],
  [/^overflow(?:-x|-y)?$/, /^overflow$/],
  [/^list-style/, /^list-style$/],
  [/^text-decoration/, /^text-decoration$/],
  [/^(?:white-space|text-wrap)$/, /./],
];

/** Declarations as a key: the same for two rules that draw the same with their lines in another order. */
function orderless(lines: string[]): string[] {
  const props = lines.map((line) => line.slice(0, line.indexOf(':')));
  const ordered = OVERLAPS.filter(([group, wide]) => props.filter((p) => group.test(p)).length > 1 && props.some((p) => group.test(p) && wide.test(p)));
  const isOrdered = (line: string, i: number) => ordered.some(([group]) => group.test(props[i]!));
  return [...lines.filter((l, i) => !isOrdered(l, i)).sort(), ...lines.filter(isOrdered)];
}

/**
 * Whether a value closes every quote, bracket and comment it opens. Inline, one
 * that doesn't spoils its own layer; in a stylesheet it would swallow the rules
 * after it.
 */
export function isClosedValue(value: string): boolean {
  const bare = value.replace(/"[^"\n\r\f]*"|'[^'\n\r\f]*'/g, '');
  if (/["']|\/\*|\*\//.test(bare)) return false;
  const open: string[] = [];
  for (const c of bare) {
    if (c === '(') open.push(')');
    else if (c === '[') open.push(']');
    else if ((c === ')' || c === ']') && open.pop() !== c) return false;
  }
  return open.length === 0;
}

function declarations(styles: StyleMap | Record<string, string>, important?: (prop: string) => boolean): string[] {
  return Object.entries(styles)
    .filter(([, value]) => isClosedValue(value))
    .map(([prop, value]) => `${kebab(prop)}: ${value}${important?.(prop) ? ' !important' : ''};`);
}

interface Look {
  tag: string;
  names: Set<string>;
  /** What the layers around it are called, nearest first (the page itself left out). */
  around: Array<Set<string>>;
  base: string[];
  breakpoints: Array<[condition: string, declarations: string[]]>;
  states: Array<[selector: string, declarations: string[]]>;
}

function lookOf(node: SceneTree, isRoot: boolean, around: string[]): Look {
  const base: Record<string, string> = { ...node.styles };
  if (isRoot) Object.assign(base, { width: '100%', height: '100%' });
  if (node.hidden) base.display = 'none';
  // Hidden layers stay hidden whatever a breakpoint or state says.
  const override = (styles: StyleMap | undefined) =>
    Object.fromEntries(Object.entries(styles ?? {}).filter(([prop]) => !(node.hidden && prop === 'display')));
  // The tilt rule moves its layer with `!important`; a state that sets a transform still has to win, as on the canvas.
  const overTilt = node.attributes['data-tilt'] === undefined ? undefined : (prop: string) => prop.startsWith('trans');
  return {
    tag: node.tag,
    names: new Set([node.name]),
    around: around.map((name) => new Set([name])),
    base: declarations(base),
    breakpoints: BREAKPOINTS.map((bp): [string, string[]] => [breakpointCondition(bp), declarations(override(node.breakpoints?.[bp.id]))]),
    states: STATES.map((state): [string, string[]] => [state.selector, declarations(override(node.states?.[state.id]), overTilt)]),
  };
}

const rule = (selector: string, lines: string[], indent = '') => `${indent}${selector} {\n${lines.map((l) => `${indent}  ${l}`).join('\n')}\n${indent}}`;

export function compileStyleClasses(root: SceneTree, reserved: readonly string[] = []): StyleClasses {
  const looks = new Map<string, Look>();
  const lookKeys = new Map<SceneTree, string>();
  const visit = (node: SceneTree, around: string[]) => {
    const look = lookOf(node, node === root, around);
    if (look.base.length || [...look.breakpoints, ...look.states].some(([, lines]) => lines.length)) {
      const key = JSON.stringify([look.tag, orderless(look.base), ...[...look.breakpoints, ...look.states].map(([, lines]) => orderless(lines))]);
      const same = looks.get(key);
      if (same) {
        same.names.add(node.name);
        // Only as far out as every layer of this look has a layer around it.
        same.around.length = Math.min(same.around.length, around.length);
        same.around.forEach((names, i) => names.add(around[i]!));
      } else looks.set(key, look);
      lookKeys.set(node, key);
    }
    const inside = node === root ? [] : [node.name, ...around];
    node.children.forEach((child) => visit(child, inside));
  };
  visit(root, []);

  const used = new Set(reserved);
  const classes = new Map<string, string>();
  for (const [key, look] of looks) {
    const base = classBase(look);
    let name = base;
    for (let n = 2; used.has(name); n++) name = `${base}-${n}`;
    used.add(name);
    classes.set(key, name);
  }

  const all = [...looks].map(([key, look]) => [`.${classes.get(key)!}`, look] as const);
  const css = [
    ...all.filter(([, look]) => look.base.length).map(([selector, look]) => rule(selector, look.base)),
    // Widest first, whatever order the layers come in: on a phone both tablet and mobile apply, and mobile has to win.
    ...BREAKPOINTS.flatMap((bp, i) => {
      const rules = all.filter(([, look]) => look.breakpoints[i]![1].length).map(([selector, look]) => rule(selector, look.breakpoints[i]![1], '  '));
      return rules.length ? [`@media (${breakpointCondition(bp)}) {\n${rules.join('\n')}\n}`] : [];
    }),
    ...STATES.flatMap((state, i) =>
      all.filter(([, look]) => look.states[i]![1].length).map(([selector, look]) => rule(`${selector}${state.selector}`, look.states[i]![1])),
    ),
  ].join('\n');
  return { css, classOf: (node) => classes.get(lookKeys.get(node) ?? '') };
}

const FLEX_OR_GRID = /^(?:inline-)?(?:flex|grid)$/;
const BLOCK_TAGS = new Set([
  'div', 'section', 'header', 'footer', 'main', 'nav', 'aside', 'article', 'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'figure', 'form', 'details',
]);

/**
 * Whether a layer's children can each go on a line of their own. The line
 * breaks are text to the browser: a flex or grid layer ignores them, and so
 * does one holding only blocks (unless it keeps white space, `preserved`), but
 * between words they would draw a space.
 */
export function canBreakLines(node: SceneTree, preserved: boolean): boolean {
  const displays = (n: SceneTree) =>
    [n.styles, ...Object.values(n.breakpoints ?? {}), ...Object.values(n.states ?? {})].flatMap((s) => (s?.display === undefined ? [] : [s.display.trim()]));
  const own = displays(node);
  if (node.storybook || node.children.length === 0) return false;
  if (node.styles.display !== undefined && own.every((d) => FLEX_OR_GRID.test(d))) return true;
  if (own.length > 0 || preserved) return false;
  return node.children.every((c) => BLOCK_TAGS.has(c.tag) && displays(c).every((d) => !d.startsWith('inline')));
}

/** Whether any layer keeps line breaks in its text (`white-space: pre-wrap`), which the layers in it inherit. */
export const keepsWhiteSpace = (node: SceneTree): boolean =>
  [node.styles, ...Object.values(node.breakpoints ?? {}), ...Object.values(node.states ?? {})].some((s) => /pre|break-spaces/.test(s?.whiteSpace ?? '')) ||
  node.children.some(keepsWhiteSpace);
