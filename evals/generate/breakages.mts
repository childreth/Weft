// Ways to break a good layout, what a person would say about each, and how to
// tell from the measured page whether a fix put it right.
//
// A breakage is applied to a copy of a real document, so the layout it starts
// from is one somebody made on purpose. Checks read measured boxes (get_layout),
// not stored styles, so any fix that looks right passes: a row put back with
// flexDirection or with a grid, a gap restored with a token or with margins.
import type { GridDocument, SceneNode } from '../../packages/core/src/index';

export interface Measured {
  id: string;
  box?: { x: number; y: number; width: number; height: number };
  computed?: Record<string, string>;
  overflowing?: boolean;
  visible?: boolean;
  error?: string;
}
export type Layout = Map<string, Measured>;

export interface CheckContext {
  target: string;
  /** The target's parent (its container) and its children, by id. */
  parent?: string;
  children: string[];
  /** The page before it was broken, once broken, and after the model's turn. */
  before: Layout;
  broken: Layout;
  after: Layout;
  /** Undo steps the turn left. */
  edits: number;
  /** The document after the model's turn, for checking tokens and non-box styles. */
  doc?: GridDocument;
  /** Tool names called in this turn, in order. */
  calls?: string[];
  /** Document snapshot before Turn 1, for verifying multi-turn undo. */
  beforeDoc?: Map<string, string>;
}

export interface Breakage {
  name: string;
  /** How often it's picked, relative to the others. */
  weight: number;
  /** Layers this breakage can be applied to. */
  candidates(doc: GridDocument): SceneNode[];
  /**
   * Why the good layout doesn't have what this breakage takes away (a "grid"
   * already in one column, children already overlapping), or undefined when it
   * does. Without it a prompt can ask for the broken state and the check passes.
   */
  ready?(before: Layout, target: string, children: string[]): string | undefined;
  /** Breaks `node`; returns words the prompts can use (`{n}`). */
  apply(doc: GridDocument, node: SceneNode, before: Layout): Record<string, string> | void;
  /** The prompts read as well with the children selected as with the layer ("these"): a person may select either. */
  childrenSelectable?: boolean;
  /** Also measure visible grandchildren (needed to measure interior padding of grid cells). */
  includeGrandchildren?: boolean;
  /** Nothing to see when it's applied (the control): skip the check that it changed the page. */
  invisible?: boolean;
  /** What a person would say, vague to specific. */
  prompts: string[];
  /** Why the fix didn't work, or undefined when it did. */
  check(ctx: CheckContext): string | undefined;
  /** Optional second turn in the same session (e.g. asking to undo the first turn). */
  followUp?: {
    prompts: string[];
    check(ctx: CheckContext): string | undefined;
  };
}

const ORIGIN = 'local';

// ── Reading the doc ──────────────────────────────────────────────────────────

const isFlex = (n: SceneNode) => /flex/.test(n.styles.display ?? '');
const isGrid = (n: SceneNode) => /grid/.test(n.styles.display ?? '');
const shown = (doc: GridDocument, n: SceneNode) => doc.getChildren(n.id).filter((c) => !c.hidden);

/** Inside a main component, or one: breaking it would change every instance, which is a different task. */
function inComponent(doc: GridDocument, n: SceneNode): boolean {
  for (let cur: SceneNode | undefined = n; cur; cur = cur.parentId ? doc.getNode(cur.parentId) : undefined) if (cur.component) return true;
  return false;
}

/** Ordinary layers in artboards: not artboards, instances, hidden or component layers. */
function layers(doc: GridDocument): SceneNode[] {
  return doc.getNodes().filter((n) => n.parentId !== null && n.type !== 'text' && !n.instance && !n.hidden && !inComponent(doc, n));
}

/** Visible, non-icon text layers outside components and instances. */
function textLayers(doc: GridDocument): SceneNode[] {
  return doc
    .getNodes()
    .filter(
      (n) =>
        n.parentId !== null &&
        n.type === 'text' &&
        !n.instance &&
        !n.hidden &&
        !inComponent(doc, n) &&
        (n.text?.trim().length ?? 0) >= 3 &&
        !/material-symbols/i.test(n.styles.fontFamily ?? ''),
    );
}

/** Deterministic index from a node id, so apply() and check() agree without touching the seeded PRNG. */
function hashId(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return h >>> 0;
}

const HEADING_ROLES = new Set(['h1', 'h2', 'h3', 'h4']);
const BODY_ROLES = ['body-lg', 'body-sm', 'label', 'caption'] as const;
function targetTextRole(n: SceneNode): string {
  return HEADING_ROLES.has(n.tag) ? n.tag : BODY_ROLES[hashId(n.id) % BODY_ROLES.length]!;
}

const COLOR_GOALS = [
  { token: 'var(--color-on-surface-variant)', broken: 'var(--color-error)', ask: 'Mute this text so it looks secondary.' },
  { token: 'var(--color-primary)', broken: 'var(--color-on-surface-variant)', ask: 'Give this text the primary accent color.' },
  { token: 'var(--color-on-surface)', broken: 'var(--color-on-surface-variant)', ask: 'Make this regular body text color, not muted.' },
] as const;
const colorGoalFor = (n: SceneNode) => COLOR_GOALS[hashId(n.id) % COLOR_GOALS.length]!;

type TextTweak = 'align-center' | 'align-left' | 'bold' | 'line-height' | 'letter-spacing';
function textTweakFor(n: SceneNode): TextTweak {
  const pool: TextTweak[] = (n.text?.trim().length ?? 0) >= 30
    ? ['align-center', 'align-left', 'bold', 'line-height', 'letter-spacing']
    : ['align-center', 'align-left', 'bold', 'letter-spacing'];
  return pool[hashId(n.id) % pool.length]!;
}

const pxNumber = (v: string | undefined): number | undefined => {
  if (!v) return undefined;
  const m = v.match(/-?\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : undefined;
};

// ── Reading the measured page ────────────────────────────────────────────────

type Box = NonNullable<Measured['box']>;
const boxes = (layout: Layout, ids: string[]): Box[] => ids.flatMap((id) => (layout.get(id)?.visible && layout.get(id)?.box ? [layout.get(id)!.box!] : []));

/** How the first two children sit: side by side, or one under the other. */
function orientation(kids: Box[]): 'row' | 'column' | undefined {
  if (kids.length < 2) return undefined;
  const [a, b] = kids;
  return Math.abs(a!.y - b!.y) < Math.min(a!.height, b!.height) / 2 && b!.x > a!.x ? 'row' : 'column';
}

/** The smallest space between neighbours along the way they're laid out. */
function spacing(kids: Box[]): number | undefined {
  const o = orientation(kids);
  if (!o) return undefined;
  let min = Infinity;
  for (let i = 1; i < kids.length; i++) {
    const [a, b] = [kids[i - 1]!, kids[i]!];
    // Only neighbours in the same row (rows wrap) or column.
    if (o === 'row' && Math.abs(a.y - b.y) < Math.min(a.height, b.height) / 2) min = Math.min(min, b.x - (a.x + a.width));
    if (o === 'column') min = Math.min(min, b.y - (a.y + a.height));
  }
  return Number.isFinite(min) ? min : undefined;
}

/** How far the children sit in from the container's edges, at the closest. */
function inset(container: Box, kids: Box[]): number | undefined {
  if (!kids.length) return undefined;
  const left = Math.min(...kids.map((k) => k.x)) - container.x;
  const top = Math.min(...kids.map((k) => k.y)) - container.y;
  return Math.min(left, top);
}

/** Children in the first row. */
const columns = (kids: Box[]) => (kids.length ? kids.filter((k) => Math.abs(k.y - kids[0]!.y) < 2).length : 0);

const sameOrientation = (ctx: CheckContext) => {
  const [was, now] = [orientation(boxes(ctx.before, ctx.children)), orientation(boxes(ctx.after, ctx.children))];
  return was === now ? undefined : `children are laid out as a ${now ?? 'nothing'}, were a ${was}`;
};

const spacedAgain = (ctx: CheckContext) => {
  const was = spacing(boxes(ctx.before, ctx.children)) ?? 0;
  const now = spacing(boxes(ctx.after, ctx.children));
  if (now === undefined) return 'children not measured';
  return now >= Math.max(4, was / 2) ? undefined : `children are ${Math.round(now)}px apart, were ${Math.round(was)}px`;
};

const isRow = (before: Layout, _t: string, children: string[]) =>
  orientation(boxes(before, children)) === 'row' ? undefined : 'children not side by side';
const isSpaced = (before: Layout, _t: string, children: string[]) =>
  (spacing(boxes(before, children)) ?? 0) >= 4 ? undefined : 'children not spaced apart';
const hasColumns = (before: Layout, _t: string, children: string[]) =>
  columns(boxes(before, children)) >= 2 ? undefined : 'already one column';

// ── The breakages ────────────────────────────────────────────────────────────

export const BREAKAGES: Breakage[] = [
  {
    name: 'stacked-row',
    ready: isRow,
    childrenSelectable: true,
    weight: 3,
    candidates: (doc) => layers(doc).filter((n) => isFlex(n) && (n.styles.flexDirection ?? 'row') === 'row' && shown(doc, n).length >= 2),
    apply: (doc, n) => doc.updateNode(n.id, { styles: { flexDirection: 'column' } }, ORIGIN),
    prompts: [
      'These should be side by side, not stacked.',
      'Put these in a row.',
      'This got stacked vertically by mistake, fix it.',
      'Lay these out horizontally.',
      'Why is this a column? It should be a row.',
    ],
    check: sameOrientation,
  },
  {
    name: 'no-gap',
    ready: isSpaced,
    childrenSelectable: true,
    weight: 3,
    candidates: (doc) => layers(doc).filter((n) => (isFlex(n) || isGrid(n)) && n.styles.gap && shown(doc, n).length >= 2),
    apply: (doc, n) => doc.updateNode(n.id, { styles: { gap: null, rowGap: null, columnGap: null } }, ORIGIN),
    prompts: [
      'The items are touching, add some space between them.',
      'Too cramped. Space these out.',
      "There's no gap between these.",
      'Add spacing between the items.',
      'These are jammed together.',
    ],
    check: (ctx) => sameOrientation(ctx) ?? spacedAgain(ctx),
  },
  {
    name: 'no-padding',
    weight: 2,
    candidates: (doc) =>
      layers(doc).filter((n) => Object.entries(n.styles).some(([k, v]) => k.startsWith('padding') && v && !/^0(px)?$/.test(v)) && shown(doc, n).length >= 1),
    apply: (doc, n) =>
      doc.updateNode(n.id, { styles: Object.fromEntries(Object.keys(n.styles).filter((k) => k.startsWith('padding')).map((k) => [k, null])) }, ORIGIN),
    prompts: [
      'The content is jammed against the edges.',
      'Give this some breathing room inside.',
      'Add padding.',
      'The content touches the edge here, fix it.',
      'This needs space around its contents.',
    ],
    check: (ctx) => {
      const box = ctx.after.get(ctx.target)?.box;
      const was = inset(ctx.before.get(ctx.target)!.box!, boxes(ctx.before, ctx.children)) ?? 0;
      const now = box && inset(box, boxes(ctx.after, ctx.children));
      if (now === undefined) return 'not measured';
      return now >= Math.max(4, was / 2) ? undefined : `content is ${Math.round(now)}px from the edge, was ${Math.round(was)}px`;
    },
  },
  {
    name: 'too-wide',
    weight: 2,
    // A child in a container, made wider than it: it spills out.
    candidates: (doc) => layers(doc).filter((n) => n.parentId && doc.getNode(n.parentId)?.parentId !== null && shown(doc, doc.getNode(n.parentId)!).length >= 1),
    apply: (doc, n, before) => {
      const parent = before.get(n.parentId!)?.box;
      if (!parent) return;
      doc.updateNode(n.id, { styles: { width: `${Math.round(parent.width * 1.6)}px`, flexShrink: '0', maxWidth: null, minWidth: null } }, ORIGIN);
    },
    prompts: [
      'This is spilling out of its container.',
      'This is too wide, it runs off the edge.',
      'Fix the overflow here.',
      'Make this fit inside its parent.',
      'Something here is wider than the layout.',
    ],
    check: (ctx) => {
      const node = ctx.after.get(ctx.target)?.box;
      const parent = ctx.parent ? ctx.after.get(ctx.parent)?.box : undefined;
      const was = ctx.before.get(ctx.target)?.box;
      if (!node || !parent || !was) return 'not measured';
      if (node.x + node.width > parent.x + parent.width + 1 || node.x < parent.x - 1) return `still ${Math.round(node.width)}px wide in ${Math.round(parent.width)}px`;
      return node.width >= was.width / 2 ? undefined : `squashed to ${Math.round(node.width)}px, was ${Math.round(was.width)}px`;
    },
  },
  {
    name: 'lost-flex',
    ready: isSpaced,
    childrenSelectable: true,
    weight: 2,
    candidates: (doc) => layers(doc).filter((n) => isFlex(n) && shown(doc, n).length >= 2),
    apply: (doc, n) => doc.updateNode(n.id, { styles: { display: 'block' } }, ORIGIN),
    prompts: [
      'The layout here broke.',
      'This used to be laid out properly, fix it.',
      'The items here lost their layout.',
      'Something is off with how these are arranged.',
    ],
    check: (ctx) => sameOrientation(ctx) ?? spacedAgain(ctx),
  },
  {
    name: 'one-column',
    ready: hasColumns,
    childrenSelectable: true,
    weight: 2,
    candidates: (doc) => layers(doc).filter((n) => isGrid(n) && (n.styles.gridTemplateColumns ?? '').trim().split(/\s+(?![^(]*\))/).length >= 2 && shown(doc, n).length >= 2),
    apply: (doc, n, before) => {
      const n0 = columns(boxes(before, shown(doc, n).map((c) => c.id)));
      doc.updateNode(n.id, { styles: { gridTemplateColumns: '1fr' } }, ORIGIN);
      return { n: String(n0) };
    },
    prompts: [
      'This grid collapsed into one column.',
      'These should be in columns again.',
      'Put these back into a grid with {n} columns.',
      'Why is everything in a single column here?',
    ],
    check: (ctx) => {
      const [was, now] = [columns(boxes(ctx.before, ctx.children)), columns(boxes(ctx.after, ctx.children))];
      return now === was ? undefined : `${now} columns, were ${was}`;
    },
  },
  {
    // Nothing broken: a model must learn to leave a good layout alone.
    name: 'none',
    weight: 1,
    candidates: (doc) => layers(doc).filter((n) => (isFlex(n) || isGrid(n)) && shown(doc, n).length >= 2),
    apply: () => {},
    invisible: true,
    prompts: [
      'Does this lay out correctly? Fix anything that is actually wrong.',
      'Check the layout of this.',
      'Is anything broken here?',
    ],
    check: (ctx) => (ctx.edits === 0 ? undefined : `edited a layout that wasn't broken (${ctx.edits} edits)`),
  },
];

/**
 * Round-2 breakages kept separate from `BREAKAGES` so frozen layout evals
 * (seed 777) draw the exact same 60 breakages as before. Select with `--only`
 * or `--all` in `generate.mts`.
 */
export const EXTRA_BREAKAGES: Breakage[] = [
  {
    name: 'hairline-grid',
    ready: hasColumns,
    childrenSelectable: true,
    includeGrandchildren: true,
    weight: 2,
    candidates: (doc) =>
      layers(doc).filter((n) => {
        if (!isGrid(n)) return false;
        const cells = shown(doc, n).filter((c) => c.type !== 'text');
        return cells.length >= 2 && cells.filter((c) => shown(doc, c).length >= 1).length >= 2;
      }),
    apply: (doc, n) => {
      doc.updateNode(
        n.id,
        {
          styles: {
            gap: '1px',
            rowGap: null,
            columnGap: null,
            backgroundColor: n.styles.backgroundColor || 'var(--color-outline-variant)',
          },
        },
        ORIGIN,
      );
      for (const cell of shown(doc, n).filter((c) => c.type !== 'text')) {
        const clearPadding = Object.fromEntries(Object.keys(cell.styles).filter((k) => k.startsWith('padding')).map((k) => [k, null]));
        doc.updateNode(
          cell.id,
          {
            styles: {
              ...clearPadding,
              padding: '2px',
              backgroundColor: cell.styles.backgroundColor || 'var(--color-surface)',
            },
          },
          ORIGIN,
        );
      }
    },
    prompts: [
      'Give these cells more breathing room.',
      'The grid cells feel cramped, give them more room.',
      'Too tight inside these tiles, give them more room.',
      'Give these more room.',
      'Add more breathing room inside the grid items without breaking the hairline dividers.',
    ],
    check: (ctx) => {
      const [wasCols, nowCols] = [columns(boxes(ctx.before, ctx.children)), columns(boxes(ctx.after, ctx.children))];
      if (nowCols !== wasCols) return `${nowCols} columns, were ${wasCols}`;
      const gap = spacing(boxes(ctx.after, ctx.children));
      if (gap === undefined) return 'cells not measured';
      if (gap > 2.5) return `grid gap grew to ${Math.round(gap)}px (broke hairline grid; add padding to cells instead)`;
      if (!ctx.doc) return 'missing document';
      let checked = 0;
      for (const cellId of ctx.children) {
        const cellBox = ctx.after.get(cellId)?.box;
        const brokenBox = ctx.broken.get(cellId)?.box;
        const grandkids = ctx.doc.getChildren(cellId).filter((c) => !c.hidden).map((c) => c.id);
        if (!cellBox || !brokenBox || grandkids.length === 0) continue;
        const brokenInset = inset(brokenBox, boxes(ctx.broken, grandkids));
        const nowInset = inset(cellBox, boxes(ctx.after, grandkids));
        if (brokenInset === undefined || nowInset === undefined) continue;
        checked++;
        if (nowInset < Math.max(8, brokenInset + 6)) {
          return `cell ${cellId} inset is ${Math.round(nowInset)}px (was ${Math.round(brokenInset)}px); cells still cramped`;
        }
      }
      return checked > 0 ? undefined : 'no measurable cells';
    },
  },
  {
    name: 'text-role',
    weight: 2,
    candidates: textLayers,
    apply: (doc, n) => {
      const role = targetTextRole(n);
      const wrong = HEADING_ROLES.has(role)
        ? { fontSize: '12px', fontWeight: '400', lineHeight: '1.5', letterSpacing: '0px' }
        : { fontSize: '36px', fontWeight: '800', lineHeight: '1', letterSpacing: '-0.04em' };
      doc.updateNode(n.id, { styles: wrong }, ORIGIN);
      return { role };
    },
    prompts: [
      'Give this the {role} text role.',
      'Style this as {role} text.',
      'Fix the typography here — it should use the {role} role.',
      'Apply the {role} text style to this.',
    ],
    check: (ctx) => {
      const node = ctx.doc?.getNode(ctx.target);
      if (!node) return 'missing node';
      const role = targetTextRole(node);
      const s = node.styles;
      if (s.fontSize !== `var(--font-size-${role})`) return `fontSize is ${s.fontSize ?? 'unset'}, expected var(--font-size-${role})`;
      if (s.fontWeight !== `var(--font-weight-${role})`) return `fontWeight is ${s.fontWeight ?? 'unset'}, expected var(--font-weight-${role})`;
      if (s.lineHeight !== `var(--line-height-${role})`) return `lineHeight is ${s.lineHeight ?? 'unset'}, expected var(--line-height-${role})`;
      if (s.letterSpacing !== `var(--letter-spacing-${role})`) return `letterSpacing is ${s.letterSpacing ?? 'unset'}, expected var(--letter-spacing-${role})`;
      return undefined;
    },
  },
  {
    name: 'text-color',
    weight: 2,
    invisible: true,
    candidates: textLayers,
    apply: (doc, n) => {
      const goal = colorGoalFor(n);
      doc.updateNode(n.id, { styles: { color: goal.broken } }, ORIGIN);
      return { ask: goal.ask };
    },
    prompts: ['{ask}'],
    check: (ctx) => {
      const node = ctx.doc?.getNode(ctx.target);
      if (!node) return 'missing node';
      const goal = colorGoalFor(node);
      return node.styles.color === goal.token ? undefined : `color is ${node.styles.color ?? 'unset'}, expected ${goal.token}`;
    },
  },
  {
    name: 'text-style',
    weight: 2,
    invisible: true,
    candidates: (doc) => textLayers(doc).filter((n) => (n.text?.trim().length ?? 0) >= 4),
    apply: (doc, n) => {
      const tweak = textTweakFor(n);
      if (tweak === 'align-center') {
        doc.updateNode(n.id, { styles: { textAlign: 'right' } }, ORIGIN);
        return { ask: 'Center-align this text.' };
      }
      if (tweak === 'align-left') {
        doc.updateNode(n.id, { styles: { textAlign: 'center' } }, ORIGIN);
        return { ask: 'Left-align this text.' };
      }
      if (tweak === 'bold') {
        doc.updateNode(n.id, { styles: { fontWeight: '400' } }, ORIGIN);
        return { ask: 'Make this text bold.' };
      }
      if (tweak === 'line-height') {
        doc.updateNode(n.id, { styles: { lineHeight: '0.9' } }, ORIGIN);
        return { ask: 'The lines are too tight, open up the line height.' };
      }
      doc.updateNode(n.id, { styles: { letterSpacing: '-0.1em' } }, ORIGIN);
      return { ask: 'The letters are squished together, fix the letter spacing.' };
    },
    prompts: ['{ask}'],
    check: (ctx) => {
      const node = ctx.doc?.getNode(ctx.target);
      if (!node) return 'missing node';
      const tweak = textTweakFor(node);
      const computed = ctx.after.get(ctx.target)?.computed;
      if (tweak === 'align-center') return node.styles.textAlign === 'center' ? undefined : `textAlign is ${node.styles.textAlign ?? 'unset'}`;
      if (tweak === 'align-left') return node.styles.textAlign === 'left' ? undefined : `textAlign is ${node.styles.textAlign ?? 'unset'}`;
      if (tweak === 'bold') {
        const w = Number(computed?.fontWeight);
        return Number.isFinite(w) && w >= 600 ? undefined : `fontWeight is ${computed?.fontWeight ?? node.styles.fontWeight ?? 'unset'}`;
      }
      if (tweak === 'line-height') {
        const fs = pxNumber(computed?.fontSize);
        const lh = pxNumber(computed?.lineHeight);
        if (!fs || !lh) return `lineHeight not measured (${computed?.lineHeight ?? 'unset'})`;
        return lh / fs >= 1.35 ? undefined : `lineHeight ratio is ${(lh / fs).toFixed(2)}, still tight`;
      }
      const ls = node.styles.letterSpacing;
      if (!ls || ls === 'normal' || /^0(px|em|rem)?$/.test(ls) || ls.startsWith('var(--letter-spacing-')) return undefined;
      const em = ls.endsWith('em') ? Number(ls.slice(0, -2)) : undefined;
      return em !== undefined && em >= -0.04 ? undefined : `letterSpacing is still ${ls}`;
    },
  },
  {
    name: 'undo',
    weight: 2,
    invisible: true,
    candidates: (doc) => layers(doc).filter((n) => shown(doc, n).length >= 1),
    apply: () => {},
    prompts: [
      'Add 32px of padding inside this.',
      'Give this 24px padding all around.',
      'Set the padding on this to 32px.',
    ],
    check: (ctx) => (ctx.edits > 0 ? undefined : 'first turn made no edit to undo'),
    followUp: {
      prompts: [
        'Actually, undo that.',
        'Never mind, put it back the way it was.',
        'Undo your last change.',
        'Revert that change.',
        'Take that back, it looked better before.',
      ],
      check: (ctx) => {
        if (!ctx.calls?.includes('undo_agent_change')) return `did not call undo_agent_change (called: ${ctx.calls?.join(', ') || 'none'})`;
        if (!ctx.doc || !ctx.beforeDoc) return 'missing document snapshot';
        const now = new Map(ctx.doc.getNodes().map((n) => [n.id, JSON.stringify({ ...n, index: undefined })]));
        if (now.size !== ctx.beforeDoc.size) return `node count is ${now.size}, was ${ctx.beforeDoc.size}`;
        for (const [id, was] of ctx.beforeDoc) {
          if (now.get(id) !== was) return `layer ${id} was not restored to its pre-edit state`;
        }
        return undefined;
      },
    },
  },
];

export const ALL_BREAKAGES: Breakage[] = [...BREAKAGES, ...EXTRA_BREAKAGES];
