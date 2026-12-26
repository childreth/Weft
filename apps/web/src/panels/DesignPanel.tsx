import { createContext, useContext, useId, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  BREAKPOINTS,
  CORNERS,
  SHRINKING_TAGS,
  SIDES,
  STATES,
  STYLE_PROPS,
  VOID_TAGS,
  addGradient,
  clearFamily,
  describePatch,
  familyProps,
  formatGradient,
  gradientLayers,
  parentLayout,
  parseGradient,
  readFamily,
  removeGradient,
  setGradient,
  sizeMode,
  sizePatch,
  writeFamily,
  type Gradient,
  type SceneNode,
  type SizeAxis,
  type SizeContext,
  type SizeMode,
  type StyleFamily,
  type StyleMap,
  type StylePatch,
  type StyleProp,
} from '@weft/core';
import { nodeElements } from '../canvas/elements';
import { scene } from '../editor/editor';
import { useFlatTokens } from '../editor/fonts';
import { useEditor, type InspectorView } from '../editor/store';
import { CommitInput, Section } from './controls';
import { MIXED, commonValue, type Aggregated } from './multiSelect';
import { styleLabel } from './StylePicker';
import { TokenPicker, tokenOptions } from './TokenPicker';

/**
 * The Inspector's Design view: the same styles as the CSS view, through
 * controls named for what they do. A control only exists if it writes real
 * CSS, and its tooltip is that CSS. Nothing is stored for this view, and what
 * it has no control for is listed at the end, never hidden.
 */

type PatchFor = (node: SceneNode) => StylePatch;
type Value = Aggregated<string | undefined>;

interface Panel {
  nodes: readonly SceneNode[];
  apply(patchFor: PatchFor): void;
  measured: Measured | null;
}
const PanelContext = createContext<Panel>(null!);
const usePanel = () => useContext(PanelContext);

const VIEWS: ReadonlyArray<{ id: InspectorView; label: string; title: string }> = [
  { id: 'design', label: 'Design', title: 'Edit styles with design controls' },
  { id: 'css', label: 'CSS', title: 'Edit every CSS property, screen size and state' },
];

export function InspectorViewSwitch() {
  const view = useEditor((s) => s.inspectorView);
  return (
    <div className="gf-dz-view">
      <Segmented label="Inspector view" value={view} options={VIEWS} onPick={(v) => useEditor.getState().setInspectorView(v)} />
    </div>
  );
}

function Segmented<T extends string>({ label, value, options, onPick }: {
  label: string;
  value: T | typeof MIXED | undefined;
  options: ReadonlyArray<{ id: T; label: string; title: string; icon?: ReactNode }>;
  onPick(id: T): void;
}) {
  return (
    <div className="gf-dz-segmented" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.id} type="button" aria-label={o.label} aria-pressed={value === o.id} title={o.title} onClick={() => onPick(o.id)}>
          {o.icon ?? o.label}
        </button>
      ))}
    </div>
  );
}

const Icon = ({ d, turn }: { d: string; turn?: number }) => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={d} transform={turn ? `rotate(${turn} 8 8)` : undefined} />
  </svg>
);

/* What the browser gives the layer now, shown greyed where nothing is set. */

type Measured = Record<string, string>;
const MEASURED: readonly StyleProp[] = [
  'display', 'flexDirection', 'rowGap', 'columnGap', 'color',
  'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
  'marginTop', 'marginRight', 'marginBottom', 'marginLeft',
  'borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomRightRadius', 'borderBottomLeftRadius',
  'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth',
];

const round = (n: number) => String(Math.round(n * 100) / 100);

function measure(el: HTMLElement): Measured {
  const computed = getComputedStyle(el);
  const values: Measured = Object.fromEntries(MEASURED.map((p) => [p, String(computed[p as keyof CSSStyleDeclaration] ?? '')]));
  // Not the on-screen box: the canvas zoom scales that.
  values.width = `${el.offsetWidth}px`;
  values.height = `${el.offsetHeight}px`;
  return values;
}

function useMeasured(node: SceneNode | null): Measured | null {
  const [measured, setMeasured] = useState<Measured | null>(null);
  useLayoutEffect(() => {
    const el = node && nodeElements.get(node.id);
    if (!el) return setMeasured(null);
    const read = () => {
      const next = measure(el);
      setMeasured((prev) => (prev && Object.keys(next).every((k) => prev[k] === next[k]) ? prev : next));
    };
    read();
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, [node]);
  return measured;
}

/* Values as people type them: 16 for 16px, space-4 for var(--space-4). */

const TOKEN = /^var\(--([\w-]+)\)$/;
const showValue = (v: string) => TOKEN.exec(v)?.[1] ?? /^(-?[\d.]+)px$/.exec(v)?.[1] ?? v;

function useReadValue(prop: StyleProp): (typed: string) => string | null {
  const tokens = useFlatTokens();
  return (typed) => {
    const text = typed.trim();
    if (!text) return null;
    if (/^-?(\d+\.?\d*|\.\d+)$/.test(text)) return Number(text) === 0 ? '0' : `${Number(text)}px`;
    const name = `--${text.replace(/^--/, '')}`;
    return tokenOptions(tokens, prop).some((t) => t.cssVar === name) ? `var(${name})` : text;
  };
}

/** A row of fields, with room under it for the token list of whichever field opened one. */
const PickerContext = createContext<{ open: string | null; setOpen(id: string | null): void; slot: HTMLElement | null }>(null!);

function Fields({ label, action, children, className = '' }: { label?: string; action?: ReactNode; children: ReactNode; className?: string }) {
  const [open, setOpen] = useState<string | null>(null);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const context = useMemo(() => ({ open, setOpen, slot }), [open, slot]);
  return (
    <PickerContext.Provider value={context}>
      <div className="gf-dz-group">
        {label && <span className="gf-dz-label">{label}</span>}
        <div className={`gf-dz-fields ${className}`}>
          {children}
          {action}
        </div>
        <div ref={setSlot} className="gf-dz-slot" />
      </div>
    </PickerContext.Provider>
  );
}

function Picker({ id, prop, value, onPick }: { id: string; prop: StyleProp; value: Value; onPick(v: string): void }) {
  const { open, setOpen, slot } = useContext(PickerContext);
  if (open !== id || !slot) return null;
  return createPortal(<TokenPicker prop={prop} value={typeof value === 'string' ? value : ''} onPick={onPick} onClose={() => setOpen(null)} />, slot);
}

/** One length: a number, a token's name, or any CSS value. Empty takes the style off. */
function ValueField({ label, prefix, prop, value, placeholder, css, onSet }: {
  label: string;
  prefix: ReactNode;
  /** The property it stands for: decides the tokens offered. */
  prop: StyleProp;
  value: Value;
  placeholder?: string;
  css: string;
  onSet(value: string | null): void;
}) {
  const id = useId();
  const { open, setOpen } = useContext(PickerContext);
  const read = useReadValue(prop);
  const tokens = useFlatTokens();
  const mixed = value === MIXED;
  const shown = typeof value === 'string' ? showValue(value) : '';
  const isToken = typeof value === 'string' && TOKEN.test(value);
  return (
    <div className={`gf-dz-field${isToken ? ' is-token' : ''}`} title={css}>
      <span className="gf-dz-prefix" aria-hidden="true">{prefix}</span>
      <CommitInput label={label} value={shown} mixed={mixed} placeholder={placeholder === undefined ? '' : showValue(placeholder)} onCommit={(v) => onSet(read(v))} />
      {isToken && placeholder && <span className="gf-dz-resolved">{showValue(placeholder)}</span>}
      {tokenOptions(tokens, prop).length > 0 && (
        <button type="button" className="gf-dz-token" aria-label={`${label}: choose a token`} aria-expanded={open === id} onClick={() => setOpen(open === id ? null : id)}>
          <Icon d="M8 3 13 8 8 13 3 8z" />
        </button>
      )}
      <Picker id={id} prop={prop} value={value} onPick={onSet} />
    </div>
  );
}

function ColorField({ label, prop, value, inherited, css, onSet, onRemove }: {
  label: string;
  prop: StyleProp;
  value: Value;
  /** The color it has from the layers around it when it sets none. */
  inherited?: string;
  css: string;
  onSet(value: string): void;
  onRemove?(): void;
}) {
  const id = useId();
  const { open, setOpen } = useContext(PickerContext);
  const mixed = value === MIXED;
  const text = mixed ? 'Mixed' : value === undefined ? (inherited ? 'Inherited' : 'Not set') : showValue(value).replace(/^color-/, '');
  return (
    <>
      <button
        type="button"
        className={`gf-dz-color${typeof value === 'string' && TOKEN.test(value) ? ' is-token' : ''}`}
        aria-label={`${label}: ${text}`}
        aria-expanded={open === id}
        title={css}
        onClick={() => setOpen(open === id ? null : id)}
      >
        <span className={`gf-swatch${mixed ? ' is-mixed' : ''}`} style={typeof value === 'string' ? { background: value } : inherited ? { background: inherited } : undefined} />
        <span>{text}</span>
      </button>
      {onRemove && <IconButton label={`Remove ${label.toLowerCase()}`} d="M4 8h8" onClick={onRemove} />}
      <Picker id={id} prop={prop} value={value} onPick={onSet} />
    </>
  );
}

function IconButton({ label, d, onClick, pressed, title }: { label: string; d: string; onClick(): void; pressed?: boolean; title?: string }) {
  return (
    <button type="button" className="gf-dz-icon" aria-label={label} aria-pressed={pressed} title={title ?? label} onClick={onClick}>
      <Icon d={d} />
    </button>
  );
}
const PLUS = 'M8 3.5v9 M3.5 8h9';

/** A keyword as the menus write it (`flex-start` → Flex start); anything else as it is. */
const valueName = (v: string) => (/^[a-z][a-z-]*$/.test(v) ? capital(v.replace(/-/g, ' ')) : v);

function Choice({ label, prefix, value, options, css, onPick }: {
  label: string;
  /** A visible name, for a menu whose values don't say what they're for. */
  prefix?: string;
  value: Value;
  options: ReadonlyArray<readonly [value: string, label: string]>;
  css: string;
  onPick(value: string): void;
}) {
  const current = typeof value === 'string' ? value : '';
  return (
    <label className={`gf-dz-choice${prefix ? ' has-label' : ''}`} title={css}>
      {prefix && <span className="gf-dz-label">{prefix}</span>}
      <select className={`gf-input${value === MIXED ? ' is-mixed' : ''}`} aria-label={label} value={value === MIXED ? '\0' : current} onChange={(e) => onPick(e.target.value)}>
        {value === MIXED && <option value={'\0'} disabled>Mixed</option>}
        {value !== MIXED && !options.some(([v]) => v === current) && <option value={current}>{valueName(current) || 'Not set'}</option>}
        {options.map(([v, text]) => (
          <option key={v} value={v}>{text}</option>
        ))}
      </select>
    </label>
  );
}

/* Reading and writing across the selection. */

/** The value these cells share, in every selected layer. */
function cellsValue(nodes: readonly SceneNode[], name: StyleFamily, cells: readonly string[]): Value {
  return commonValue(nodes.flatMap((n) => { const f = readFamily(name, n.styles) ?? {}; return cells.map((c) => f[c]); }));
}
const propValue = (nodes: readonly SceneNode[], prop: StyleProp): Value => commonValue(nodes.map((n) => n.styles[prop]));
const all = (cells: readonly string[], value: string | null) => Object.fromEntries(cells.map((c) => [c, value]));

/** The CSS a family has now, or what setting these cells would write. */
function familyCSS(node: SceneNode, name: StyleFamily, cells: readonly string[]): string {
  const set = Object.fromEntries(familyProps(name).flatMap((p) => (node.styles[p] !== undefined ? [[p, node.styles[p]!]] : [])));
  return Object.keys(set).length ? describePatch(set) : describePatch(writeFamily(name, node.styles, all(cells, '…')) ?? {});
}
const propCSS = (node: SceneNode, prop: StyleProp) => describePatch({ [prop]: node.styles[prop] ?? '…' });

/**
 * Shows controls only where they'd be true: styles a component prop sets are
 * the prop's, and a value that can't be taken apart is edited as CSS.
 */
function Editable({ what, families = [], props = [], children }: { what: string; families?: readonly StyleFamily[]; props?: readonly StyleProp[]; children: ReactNode }) {
  const { nodes } = usePanel();
  const covered = [...familyProps(...families), ...props];
  const bound = nodes.flatMap((n) => covered.map((p) => n.bind?.styles?.[p])).find(Boolean);
  const unreadable = nodes.some((n) => families.some((f) => readFamily(f, n.styles) === null));
  if (!bound && !unreadable) return <>{children}</>;
  return (
    <p className="gf-dz-note">
      {bound ? `${what} comes from the component prop “${bound}”. ` : `${what} is written in a way these controls can’t edit. `}
      <ShowCSS>Edit in CSS</ShowCSS>
    </p>
  );
}

const ShowCSS = ({ children }: { children: ReactNode }) => (
  <button type="button" className="gf-dz-link" onClick={() => useEditor.getState().setInspectorView('css')}>
    {children}
  </button>
);

/** Four sides or corners: together (or in pairs), or one by one. */
function FourField({ label, name, cells, short, propFor, pairs, single, onSet }: {
  label: string;
  name: StyleFamily;
  cells: readonly string[];
  /** Names for each cell: [prefix, spoken]. */
  short: ReadonlyArray<readonly [ReactNode, string]>;
  propFor(i: number): StyleProp;
  /** Top and bottom, left and right, as two fields; otherwise one field for all four. */
  pairs?: boolean;
  single?: ReactNode;
  onSet?(cells: readonly string[], value: string | null): void;
}) {
  const { nodes, apply, measured } = usePanel();
  const [toggled, setToggled] = useState<boolean | null>(null);
  const groups = pairs ? [[0, 2], [1, 3]] : [[0, 1, 2, 3]];
  const values = cells.map((c) => cellsValue(nodes, name, [c]));
  const uneven = nodes.length === 1 && groups.some((g) => g.some((i) => values[i] !== values[g[0]!]));
  const open = toggled ?? uneven;
  const set = onSet ?? ((which: readonly string[], v: string | null) => apply((n) => writeFamily(name, n.styles, all(which, v)) ?? {}));
  const field = (indexes: readonly number[], prefix: ReactNode, spoken: string) => {
    const which = indexes.map((i) => cells[i]!);
    const now = indexes.map((i) => measured?.[propFor(i)]);
    return (
      <ValueField
        key={spoken}
        label={spoken}
        prefix={prefix}
        prop={propFor(indexes[0]!)}
        value={cellsValue(nodes, name, which)}
        placeholder={now.every((v) => v === now[0]) ? now[0] : undefined}
        css={familyCSS(nodes[0]!, name, which)}
        onSet={(v) => set(which, v)}
      />
    );
  };
  return (
    <Fields
      label={label}
      className={open ? 'is-open' : ''}
      action={<IconButton label={`${label}: ${open ? 'edit together' : 'edit each one'}`} pressed={open} d="M3 6V3h3 M10 3h3v3 M13 10v3h-3 M6 13H3v-3" onClick={() => setToggled(!open)} />}
    >
      {open
        ? short.map(([prefix, spoken], i) => field([i], prefix, `${label} ${spoken}`))
        : pairs
          ? [field([0, 2], <Icon d="M3 2.5h10 M3 13.5h10 M5 6h6v4H5z" />, `${label} top and bottom`), field([1, 3], <Icon d="M2.5 3v10 M13.5 3v10 M6 5h4v6H6z" />, `${label} left and right`)]
          : field([0, 1, 2, 3], single, label)}
    </Fields>
  );
}

/* Sections */

type Flow = 'block' | 'row' | 'column' | 'grid';
const FLOWS: ReadonlyArray<{ id: Flow; label: string; icon: ReactNode }> = [
  { id: 'block', label: 'Block', icon: <Icon d="M3 4h10 M3 8h10 M3 12h6" /> },
  { id: 'row', label: 'Row', icon: <Icon d="M3 3v10 M5.5 8H13 M10.5 5.5 13 8l-2.5 2.5" /> },
  { id: 'column', label: 'Column', icon: <Icon d="M3 3v10 M5.5 8H13 M10.5 5.5 13 8l-2.5 2.5" turn={90} /> },
  { id: 'grid', label: 'Grid', icon: <Icon d="M3 3h4v4H3z M9 3h4v4H9z M3 9h4v4H3z M9 9h4v4H9z" /> },
];

const flowOf = (node: SceneNode, measured: Measured | null): Flow | undefined => {
  const display = node.styles.display ?? measured?.display ?? 'block';
  if (/grid$/.test(display)) return 'grid';
  if (/flex$/.test(display)) return (readFamily('flow', node.styles)?.direction ?? measured?.flexDirection ?? 'row').startsWith('column') ? 'column' : 'row';
  return /^(block|inline-block|inline|flow-root|list-item)$/.test(display) ? 'block' : undefined;
};

function flowPatch(node: SceneNode, flow: Flow): StylePatch {
  const { display = '', gridTemplateColumns } = node.styles;
  const inline = display.startsWith('inline');
  if (flow === 'block') return { display: inline ? 'inline-block' : 'block' };
  if (flow === 'grid') return { display: inline ? 'inline-grid' : 'grid', ...(!gridTemplateColumns && { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' }) };
  return { display: inline ? 'inline-flex' : 'flex', ...writeFamily('flow', node.styles, { direction: flow }) };
}

const PLACES = ['start', 'center', 'end'] as const;
type Place = (typeof PLACES)[number];
/**
 * Where a value puts items on screen; anything else isn't one of the three.
 * `start` is always the left or top, but `flex-start` is where the line
 * starts, which is the other end when it's reversed.
 */
const placeOf = (v: Value, reversed = false): Place | undefined => {
  if (typeof v !== 'string') return undefined;
  if (reversed && v === 'flex-start') return 'end';
  if (reversed && v === 'flex-end') return 'start';
  const name = v.replace(/^flex-/, '');
  return PLACES.find((p) => p === name);
};
const named = (values: readonly string[]) => values.map((v) => [v, valueName(v)] as const);
const SPREADS = ['space-between', 'space-around', 'space-evenly'];
const COLUMNS = /^repeat\(\s*(\d+)\s*,\s*(?:1fr|minmax\(\s*0(?:px)?\s*,\s*1fr\s*\))\s*\)$/;

function LayoutSection() {
  const { nodes, apply, measured } = usePanel();
  const flow = commonValue(nodes.map((n) => flowOf(n, measured)));
  const first = nodes[0]!;
  return (
    <Section title="Layout" testId="design-layout">
      <Editable what="Layout" families={['flow']} props={['display']}>
        <Segmented
          label="Layout direction"
          value={flow}
          options={FLOWS.map((f) => ({ ...f, title: `${f.label}\n${describePatch(flowPatch(first, f.id))}` }))}
          onPick={(id) => apply((n) => flowPatch(n, id))}
        />
      </Editable>
      {(flow === 'row' || flow === 'column' || flow === 'grid') && <Arrange flow={flow} />}
    </Section>
  );
}

function Arrange({ flow }: { flow: 'row' | 'column' | 'grid' }) {
  const { nodes, apply, measured } = usePanel();
  const first = nodes[0]!;
  const grid = flow === 'grid';
  // Across and down, in the properties that do it: they swap when a column turns the line.
  const along = { family: grid ? 'items' : 'content', cell: 'justify' } as const;
  const cross = { family: 'items', cell: 'align' } as const;
  const [x, y] = flow === 'column' ? [cross, along] : [along, cross];
  const alongValue = cellsValue(nodes, along.family, [along.cell]);
  const spread = !grid && typeof alongValue === 'string' && alongValue.startsWith('space-') ? alongValue : null;
  const isStretched = (v: Value) => v === undefined || v === 'stretch' || v === 'normal';
  const isSpread = (v: Value) => typeof v === 'string' && v.startsWith('space-');
  // Per layer: the same value is another place in a layer whose line is reversed.
  const places = nodes.map((n) => {
    const { direction = measured?.flexDirection ?? '', wrap = '' } = readFamily('flow', n.styles) ?? {};
    const justify = readFamily(along.family, n.styles)?.justify;
    const align = readFamily('items', n.styles)?.align;
    const reversed = !grid && direction.endsWith('-reverse');
    const wrapped = !grid && wrap.startsWith('wrap');
    // Once a layer wraps, `align-content` says where its lines go, and by default
    // they share out the spare room; `align-items` only places items in their line.
    const lines = wrapped ? readFamily('content', n.styles)?.align : undefined;
    // Items start their line when nothing says otherwise.
    const atStart = !grid && (justify === undefined || justify === 'normal');
    return {
      along: placeOf(atStart ? 'flex-start' : justify, reversed),
      cross: placeOf(isStretched(lines) ? align : lines, !grid && wrap === 'wrap-reverse'),
      stretched: isStretched(align) && isStretched(lines),
      spread: isSpread(lines),
      wrapped,
      // Lines sit further apart than the gap when there's room to spare.
      loose: wrapped && (isSpread(lines) || (isStretched(lines) && !isStretched(align))),
      // What the menus show: the value it has, or what the browser does without one.
      justify: atStart ? (reversed ? 'flex-start' : 'start') : isStretched(justify) && grid ? 'stretch' : justify,
      align: isStretched(align) ? 'stretch' : align,
      lines: isStretched(lines) ? 'stretch' : lines,
    };
  });
  // Items that stretch, or are spread out, sit at all three places along that axis.
  const stretched = places.every((p) => p.stretched);
  const stretches = { x: grid ? isStretched(alongValue) : flow === 'column' && stretched, y: flow !== 'column' && stretched };
  const linesSpread = places.every((p) => p.spread);
  const spreads = { x: flow === 'column' ? linesSpread : !!spread, y: flow === 'column' ? !!spread : linesSpread };
  const shared = (axis: 'along' | 'cross') => {
    const place = commonValue(places.map((p) => p[axis]));
    return place === MIXED ? undefined : place;
  };
  const [alongPlace, crossPlace] = [shared('along'), shared('cross')];
  const at = { x: x === along ? alongPlace : crossPlace, y: y === along ? alongPlace : crossPlace };
  const wraps = places.every((p) => p.wrapped);
  const twoGaps = grid || wraps || cellsValue(nodes, 'gap', ['row', 'column']) === MIXED;

  const place = (n: SceneNode, px: Place, py: Place): StylePatch => {
    const [alongTo, crossTo] = flow === 'column' ? [py, px] : [px, py];
    if (grid) return writeFamily('items', n.styles, { align: py, justify: px }) ?? {};
    const { wrap = '' } = readFamily('flow', n.styles) ?? {};
    const lines = wrap.startsWith('wrap') && !isSpread(readFamily('content', n.styles)?.align);
    return {
      ...writeFamily('content', n.styles, { ...(!spread && { justify: alongTo }), ...(lines && { align: crossTo }) }),
      ...writeFamily('items', n.styles, { align: crossTo }),
    };
  };
  /** Wrapping keeps the lines together, the gap apart, where the items were; left alone, CSS would share spare room between them. */
  const setWrap = (n: SceneNode, on: boolean): StylePatch => {
    const lines = readFamily('content', n.styles)?.align;
    return {
      ...writeFamily('flow', n.styles, { wrap: on ? 'wrap' : 'nowrap' }),
      ...(on ? lines === undefined && writeFamily('content', n.styles, { align: placeOf(readFamily('items', n.styles)?.align) ?? 'start' }) : lines !== undefined && writeFamily('content', n.styles, { align: null })),
    };
  };
  const gapField = (cells: readonly string[], prop: StyleProp, label: string, turn: number) => (
    <ValueField
      key={label}
      label={label}
      prefix={<Icon d="M3.5 3v10 M12.5 3v10 M8 6v4" turn={turn} />}
      prop={prop}
      value={cellsValue(nodes, 'gap', cells)}
      placeholder={(measured?.[prop === 'gap' ? 'rowGap' : prop] ?? '').replace('normal', '0')}
      css={familyCSS(first, 'gap', cells)}
      onSet={(v) => apply((n) => writeFamily('gap', n.styles, all(cells, v)) ?? {})}
    />
  );

  const alignItems = (
    <Choice
      label="Align items"
      prefix={wraps ? 'Align items' : 'Align'}
      value={commonValue(places.map((p) => p.align))}
      // Items in a column have no shared line of text to sit on.
      options={named(['stretch', ...PLACES, ...(flow === 'column' ? [] : ['baseline'])])}
      css={familyCSS(first, cross.family, [cross.cell])}
      onPick={(v) => apply((n) => writeFamily(cross.family, n.styles, { [cross.cell]: v }) ?? {})}
    />
  );
  // In a layer that wraps, this is the one that moves its lines, so it takes the main place.
  const alignContent = (
    <Choice
      label="Align content"
      prefix="Align content"
      value={commonValue(places.map((p) => p.lines))}
      options={named(['stretch', ...PLACES, ...SPREADS])}
      css={familyCSS(first, 'content', ['align'])}
      onPick={(v) => apply((n) => writeFamily('content', n.styles, { align: v }) ?? {})}
    />
  );

  return (
    <>
      {grid && (
        <Fields>
          {([['gridTemplateColumns', 'Columns'], ['gridTemplateRows', 'Rows']] as const).map(([prop, label]) => {
            const value = propValue(nodes, prop);
            const shown = typeof value === 'string' ? (COLUMNS.exec(value)?.[1] ?? value) : '';
            return (
              <div key={prop} className="gf-dz-field" title={propCSS(first, prop)}>
                <span className="gf-dz-prefix is-word" aria-hidden="true">{label}</span>
                <CommitInput
                  label={label}
                  value={shown}
                  mixed={value === MIXED}
                  placeholder="Auto"
                  onCommit={(v) => apply(() => ({ [prop]: !v.trim() ? null : /^\s*[1-9]\d?\s*$/.test(v) ? `repeat(${Number(v)}, minmax(0, 1fr))` : v }))}
                />
              </div>
            );
          })}
        </Fields>
      )}
      <Editable what="Alignment" families={grid ? ['items'] : ['items', 'content']}>
        <div className="gf-dz-arrange">
          <div className="gf-dz-pad" role="group" aria-label="Alignment" data-stretch-x={stretches.x || undefined} data-stretch-y={stretches.y || undefined}>
            {PLACES.flatMap((py) =>
              PLACES.map((px) => {
                const onX = at.x === px || stretches.x || spreads.x;
                const onY = at.y === py || stretches.y || spreads.y;
                const words = { start: ['left', 'top'], center: ['center', 'middle'], end: ['right', 'bottom'] } as const;
                return (
                  <button
                    key={`${px} ${py}`}
                    type="button"
                    aria-label={`Align ${words[py][1]} ${words[px][0]}`}
                    aria-pressed={!!(onX && onY)}
                    title={describePatch(place(first, px, py))}
                    onClick={() => apply((n) => place(n, px, py))}
                  />
                );
              }),
            )}
          </div>
          <div className={`gf-dz-stack${wraps ? ' has-long-labels' : ''}`}>
            <Choice
              label={grid ? 'Justify items' : 'Justify content'}
              prefix="Justify"
              value={commonValue(places.map((p) => p.justify))}
              options={named(grid ? ['stretch', ...PLACES] : [...PLACES, ...SPREADS])}
              css={familyCSS(first, along.family, [along.cell])}
              onPick={(v) => apply((n) => writeFamily(along.family, n.styles, { [along.cell]: v }) ?? {})}
            />
            {wraps ? alignContent : alignItems}
            {!grid && (
              <label className="gf-dz-check" title={describePatch(setWrap(first, !wraps))}>
                <input type="checkbox" checked={wraps} onChange={(e) => apply((n) => setWrap(n, e.target.checked))} />
                Wrap
              </label>
            )}
            {wraps && (
              <>
                {alignItems}
                <p className="gf-dz-note">Within each {flow}. Only shows if items differ in {flow === 'column' ? 'width' : 'height'}.</p>
              </>
            )}
          </div>
        </div>
      </Editable>
      <Editable what="Gap" families={['gap']}>
        <Fields label={spread || places.some((p) => p.loose) ? 'Gap (at least)' : 'Gap'}>
          {twoGaps
            ? [gapField(['column'], 'columnGap', 'Gap between columns', 0), gapField(['row'], 'rowGap', 'Gap between rows', 90)]
            : gapField(['row', 'column'], 'gap', 'Gap', flow === 'column' ? 90 : 0)}
        </Fields>
      </Editable>
    </>
  );
}

const MODES: ReadonlyArray<readonly [SizeMode, string]> = [['fill', 'Fill'], ['hug', 'Hug'], ['fixed', 'Fixed']];
const LIMITS = [['minWidth', 'Min W', 'Minimum width'], ['maxWidth', 'Max W', 'Maximum width'], ['minHeight', 'Min H', 'Minimum height'], ['maxHeight', 'Max H', 'Maximum height']] as const;

/** Where a layer sits, which decides what fill and hug mean for it. */
function sizeContext(node: SceneNode): SizeContext {
  const el = nodeElements.get(node.id);
  const parent = node.parentId ? scene.nodes.get(node.parentId) : undefined;
  let layout = parentLayout(parent?.styles ?? {});
  // A layer in a component's slot sits in a box the document doesn't store under it.
  if (parent?.instance && el?.parentElement) {
    const { display, flexDirection, alignItems, justifyItems } = getComputedStyle(el.parentElement);
    layout = parentLayout({ display, flexDirection, alignItems, justifyItems });
  }
  return { ...layout, display: node.styles.display ?? (el ? getComputedStyle(el).display : 'block'), shrinks: SHRINKING_TAGS.has(node.tag) };
}

function SizeSection() {
  const { nodes, apply, measured } = usePanel();
  const limited = LIMITS.some(([p]) => nodes.some((n) => n.styles[p] !== undefined));
  const [toggled, setToggled] = useState<boolean | null>(null);
  const open = toggled ?? limited;
  const first = nodes[0]!;
  const measuredSize = (n: SceneNode, axis: SizeAxis) => {
    const el = nodeElements.get(n.id);
    return `${round(el ? (axis === 'width' ? el.offsetWidth : el.offsetHeight) : 100)}px`;
  };
  return (
    <Section
      title="Size"
      testId="design-size"
      actions={<button type="button" className="gf-dz-link" aria-expanded={open} onClick={() => setToggled(!open)}>Min / max</button>}
    >
      <Editable what="Size" families={['flex']} props={['width', 'height']}>
        <Fields>
          {(['width', 'height'] as const).map((axis) => {
            const label = axis === 'width' ? 'Width' : 'Height';
            const mode = commonValue(nodes.map((n) => sizeMode(axis, n.styles, sizeContext(n))));
            const value = mode === 'fixed' || mode === MIXED ? propValue(nodes, axis) : undefined;
            return (
              <div key={axis} className="gf-dz-stack">
                <ValueField
                  label={label}
                  prefix={label[0]}
                  prop={axis}
                  value={value}
                  placeholder={measured?.[axis]}
                  css={first.styles[axis] !== undefined ? propCSS(first, axis) : `${label}, as the browser lays it out. Type a size to set it.`}
                  onSet={(v) => apply((n) => (v === null ? { [axis]: null } : sizePatch(axis, 'fixed', n.styles, sizeContext(n), v)))}
                />
                <Choice
                  label={`${label} mode`}
                  value={mode}
                  options={MODES}
                  css={MODES.map(([m, text]) => {
                    const css = describePatch(sizePatch(axis, m, first.styles, sizeContext(first), measuredSize(first, axis)));
                    return `${text}: ${m === mode ? 'now' : css || 'nothing to change'}`;
                  }).join('\n')}
                  onPick={(m) => apply((n) => sizePatch(axis, m as SizeMode, n.styles, sizeContext(n), measuredSize(n, axis)))}
                />
              </div>
            );
          })}
        </Fields>
      </Editable>
      {open && (
        <Editable what="Min / max" props={LIMITS.map(([p]) => p)}>
          <Fields className="is-open">
            {LIMITS.map(([prop, short, spoken]) => (
              <ValueField key={prop} label={spoken} prefix={<span className="is-word">{short}</span>} prop={prop} value={propValue(nodes, prop)} placeholder="None" css={propCSS(first, prop)} onSet={(v) => apply(() => ({ [prop]: v }))} />
            ))}
          </Fields>
        </Editable>
      )}
    </Section>
  );
}

const SIDE_NAMES = [['T', 'top'], ['R', 'right'], ['B', 'bottom'], ['L', 'left']] as const;
const capital = (s: string) => s[0]!.toUpperCase() + s.slice(1);

function SpacingSection({ artboard }: { artboard: boolean }) {
  const field = (name: 'padding' | 'margin') => (
    <Editable what={capital(name)} families={[name]}>
      <FourField label={capital(name)} name={name} cells={SIDES} short={SIDE_NAMES} pairs propFor={(i) => `${name}${capital(SIDES[i]!)}` as StyleProp} />
    </Editable>
  );
  return (
    <Section title="Spacing" testId="design-spacing">
      {field('padding')}
      {!artboard && field('margin')}
    </Section>
  );
}

const NEW_GRADIENT = 'linear-gradient(var(--color-primary), var(--color-tertiary))';

function FillSection() {
  const { nodes, apply, measured } = usePanel();
  const first = nodes[0]!;
  const isText = nodes.every((n) => n.type === 'text');
  const background = propValue(nodes, 'backgroundColor');
  const images = propValue(nodes, 'backgroundImage');
  const layers = typeof images === 'string' ? gradientLayers(first.styles) : [];
  return (
    <Section
      title="Fill"
      testId="design-fill"
      actions={
        <span className="gf-dz-actions">
          {background === undefined && (
            <button type="button" className="gf-dz-link" title={describePatch({ backgroundColor: 'var(--color-surface-container)' })} onClick={() => apply(() => ({ backgroundColor: 'var(--color-surface-container)' }))}>
              + Color
            </button>
          )}
          <button type="button" className="gf-dz-link" title={describePatch({ backgroundImage: NEW_GRADIENT })} onClick={() => apply((n) => addGradient(n.styles, NEW_GRADIENT))}>
            + Gradient
          </button>
        </span>
      }
    >
      {isText && (
        <Editable what="The text color" props={['color']}>
          <Fields label="Text">
            <ColorField label="Text color" prop="color" value={propValue(nodes, 'color')} inherited={measured?.color} css={propCSS(first, 'color')} onSet={(v) => apply(() => ({ color: v }))} onRemove={nodes.some((n) => n.styles.color !== undefined) ? () => apply(() => ({ color: null })) : undefined} />
          </Fields>
        </Editable>
      )}
      <Editable what="The gradient" props={['backgroundImage']}>
        {images === MIXED && <p className="gf-dz-note">These layers have different gradients. Select one to edit its own.</p>}
        {layers.map((g, i) => (
          <GradientRow
            key={i}
            value={g}
            index={i}
            onSet={(next) => apply((n) => setGradient(n.styles, i, next))}
            onRemove={() => apply((n) => removeGradient(n.styles, i))}
          />
        ))}
      </Editable>
      <Editable what="The background" props={['backgroundColor']}>
        {background !== undefined && (
          <Fields label={isText || layers.length ? 'Background' : undefined}>
            <ColorField label="Background color" prop="backgroundColor" value={background} css={propCSS(first, 'backgroundColor')} onSet={(v) => apply(() => ({ backgroundColor: v }))} onRemove={() => apply(() => ({ backgroundColor: null }))} />
          </Fields>
        )}
      </Editable>
      {!isText && background === undefined && images === undefined && <p className="gf-dz-note">No fill</p>}
    </Section>
  );
}

const degrees = (v: string) => (/^\s*-?[\d.]+\s*$/.test(v) ? `${Number(v)}deg` : v.trim());

function GradientRow({ value, index, onSet, onRemove }: { value: string; index: number; onSet(v: string): void; onRemove(): void }) {
  const [open, setOpen] = useState(false);
  const gradient = parseGradient(value);
  const name = `Gradient ${index + 1}`;
  const change = (patch: Partial<Gradient>) => onSet(formatGradient({ ...gradient!, ...patch }));
  const setStop = (i: number, stop: Partial<Gradient['stops'][number]>) => change({ stops: gradient!.stops.map((s, j) => (j === i ? { ...s, ...stop } : s)) });
  return (
    <div className="gf-dz-gradient" data-testid="design-gradient">
      <div className="gf-dz-fields">
        <button type="button" className="gf-dz-color" aria-label={`${name}: edit`} aria-expanded={open} title={`background-image: ${value}`} onClick={() => setOpen(!open)}>
          <span className="gf-swatch is-wide" style={{ background: value }} />
          <span>{gradient ? `${capital(gradient.kind)} gradient` : 'Gradient'}</span>
        </button>
        <IconButton label={`Remove ${name.toLowerCase()}`} d="M4 8h8" onClick={onRemove} />
      </div>
      {open && !gradient && <CommitInput label={`${name} CSS`} multiline value={value} onCommit={onSet} />}
      {open && gradient && (
        <>
          <div className="gf-dz-fields">
            <Choice
              label={`${name} type`}
              value={gradient.kind}
              options={[['linear', 'Linear'], ['radial', 'Radial'], ['conic', 'Conic']]}
              css="linear-gradient(), radial-gradient() or conic-gradient()"
              // An angle means nothing to another kind of gradient.
              onPick={(kind) => change({ kind: kind as Gradient['kind'], line: '' })}
            />
            <div className="gf-dz-field" title={gradient.kind === 'linear' ? 'The direction, as in linear-gradient(90deg, …)' : 'The shape and position, as in radial-gradient(circle at top, …)'}>
              <CommitInput
                label={gradient.kind === 'linear' ? `${name} angle` : `${name} position`}
                value={gradient.line.replace(/^(-?[\d.]+)deg$/, '$1°')}
                placeholder={gradient.kind === 'linear' ? '180°' : gradient.kind === 'conic' ? 'at center' : 'ellipse at center'}
                onCommit={(v) => change({ line: degrees(v.replace('°', '')) })}
              />
            </div>
          </div>
          {gradient.stops.map((stop, i) => (
            <Fields key={i} className="is-stop">
              <ColorField label={`Stop ${i + 1}`} prop="borderColor" value={stop.color} css={formatGradient(gradient)} onSet={(color) => setStop(i, { color })} onRemove={gradient.stops.length > 2 ? () => change({ stops: gradient.stops.filter((_, j) => j !== i) }) : undefined} />
              <div className="gf-dz-field">
                <CommitInput label={`Stop ${i + 1} position`} value={stop.at} placeholder="Auto" onCommit={(v) => setStop(i, { at: /^\s*[\d.]+\s*$/.test(v) ? `${Number(v)}%` : v.trim() })} />
              </div>
            </Fields>
          ))}
          <button type="button" className="gf-dz-link" onClick={() => change({ stops: [...gradient.stops, { color: gradient.stops.at(-1)!.color, at: '' }] })}>
            + Color stop
          </button>
        </>
      )}
    </div>
  );
}

const LINE_STYLES = [['solid', 'Solid'], ['dashed', 'Dashed'], ['dotted', 'Dotted']] as const;
const NEW_BORDER = { Width: '1px', Style: 'solid', Color: 'var(--color-outline-variant)' };
const sideCells = (part: 'Width' | 'Style' | 'Color', sides: readonly string[] = SIDES) => sides.map((s) => `${s}${part}`);
/** Browsers draw a border on these unless told not to. */
const BORDERED_TAGS: ReadonlySet<string> = new Set(['button', 'input', 'select', 'textarea', 'hr', 'dialog']);

const drawn = (width: string | undefined, style: string | undefined) => !!style && !/^(none|hidden)$/i.test(style) && !/^0[a-z]*$/i.test(width ?? '');

function BorderSection() {
  const { nodes, apply, measured } = usePanel();
  const first = nodes[0]!;
  const cells = nodes.map((n) => readFamily('border', n.styles));
  const has =
    cells.some((c) => c === null || SIDES.some((s) => drawn(c[`${s}Width`], c[`${s}Style`]))) ||
    // One the browser adds by itself, as on a button.
    (cells.every((c) => c && !Object.keys(c).length) && !!measured && SIDES.some((s) => parseFloat(measured[`border${capital(s)}Width`] ?? '0') > 0));
  /** Changes one part of the drawn sides, so a border on one side stays on that side. */
  const setPart = (part: 'Style' | 'Color', value: string) =>
    apply((n) => {
      const now = readFamily('border', n.styles) ?? {};
      const sides = SIDES.filter((s) => drawn(now[`${s}Width`], now[`${s}Style`]));
      // Among several layers, one without a border keeps none.
      if (!sides.length && nodes.length > 1) return {};
      return writeFamily('border', n.styles, all(sideCells(part, sides.length ? sides : SIDES), value)) ?? {};
    });
  const setWidth = (which: readonly string[], value: string | null) =>
    apply((n) => {
      const now = readFamily('border', n.styles) ?? {};
      // The other sides show what this one should look like, and a width alone draws nothing.
      const like = (part: 'Style' | 'Color') => SIDES.filter((s) => drawn(now[`${s}Width`], now[`${s}Style`])).map((s) => now[`${s}${part}`])[0] ?? NEW_BORDER[part];
      const changes: Record<string, string> = {};
      for (const cell of which) {
        const side = cell.replace('Width', '');
        changes[cell] = value ?? '0';
        if (value !== null && !drawn('1px', now[`${side}Style`])) {
          changes[`${side}Style`] = like('Style');
          changes[`${side}Color`] = like('Color');
        }
      }
      return writeFamily('border', n.styles, changes) ?? {};
    });
  /** What the drawn sides share: a side without a border has no color to disagree with. */
  const shared = (part: 'Style' | 'Color'): Value => {
    const values = cells.flatMap((c) => SIDES.filter((s) => c && drawn(c[`${s}Width`], c[`${s}Style`])).map((s) => c![`${s}${part}`]));
    return values.length ? commonValue(values) : undefined;
  };
  const add = Object.fromEntries((['Width', 'Style', 'Color'] as const).flatMap((p) => sideCells(p).map((c) => [c, NEW_BORDER[p]])));
  const remove = (n: SceneNode): StylePatch => ({ ...clearFamily(n.styles, 'border'), ...(BORDERED_TAGS.has(n.tag) && { border: 'none' }) });
  return (
    <Section
      title="Border"
      testId="design-border"
      actions={
        has ? (
          <IconButton label="Remove border" d="M4 8h8" title={describePatch(remove(first))} onClick={() => apply(remove)} />
        ) : (
          <IconButton label="Add border" d={PLUS} title="Add a border. It takes up space inside the layer's edge." onClick={() => apply((n) => writeFamily('border', n.styles, add) ?? {})} />
        )
      }
    >
      {has && (
        <Editable what="The border" families={['border']}>
          <Fields>
            <ColorField label="Border color" prop="borderColor" value={shared('Color')} css={familyCSS(first, 'border', sideCells('Color'))} onSet={(v) => setPart('Color', v)} />
            <Choice label="Border style" value={shared('Style')} options={LINE_STYLES} css={familyCSS(first, 'border', sideCells('Style'))} onPick={(v) => setPart('Style', v)} />
          </Fields>
          <FourField label="Weight" name="border" cells={sideCells('Width')} short={SIDE_NAMES} propFor={(i) => `border${capital(SIDES[i]!)}Width` as StyleProp} single={<Icon d="M3 4h10 M3 8h10 M3 8.6h10 M3 12h10 M3 12.6h10 M3 13.2h10" />} onSet={setWidth} />
        </Editable>
      )}
    </Section>
  );
}

const NEW_OUTLINE = { width: '2px', style: 'solid', color: 'var(--color-primary)' };

function OutlineSection() {
  const { nodes, apply } = usePanel();
  const first = nodes[0]!;
  const has = nodes.some((n) => { const o = readFamily('outline', n.styles); return o === null || drawn(o.width, o.style); });
  const set = (cell: string, value: string) => apply((n) => writeFamily('outline', n.styles, { ...(!n.styles.outline && NEW_OUTLINE), [cell]: value }) ?? {});
  const css = familyCSS(first, 'outline', ['width', 'style', 'color']);
  return (
    <Section
      title="Outline"
      testId="design-outline"
      actions={
        has ? (
          <IconButton label="Remove outline" d="M4 8h8" onClick={() => apply((n) => ({ ...clearFamily(n.styles, 'outline'), ...(n.styles.outlineOffset !== undefined && { outlineOffset: null }) }))} />
        ) : (
          <IconButton label="Add outline" d={PLUS} title={`Add an outline. It's drawn around the layer and takes up no space.\n${describePatch(writeFamily('outline', {}, NEW_OUTLINE)!)}`} onClick={() => apply((n) => writeFamily('outline', n.styles, NEW_OUTLINE) ?? {})} />
        )
      }
    >
      {has && (
        <Editable what="The outline" families={['outline']} props={['outlineOffset']}>
          <Fields>
            <ColorField label="Outline color" prop="borderColor" value={cellsValue(nodes, 'outline', ['color'])} css={css} onSet={(v) => set('color', v)} />
            <Choice label="Outline style" value={cellsValue(nodes, 'outline', ['style'])} options={LINE_STYLES} css={css} onPick={(v) => set('style', v)} />
          </Fields>
          <Fields>
            <ValueField label="Outline weight" prefix={<span className="is-word">Weight</span>} prop="borderTopWidth" value={cellsValue(nodes, 'outline', ['width'])} css={css} onSet={(v) => set('width', v ?? '0')} />
            <ValueField label="Outline offset" prefix={<span className="is-word">Offset</span>} prop="outlineOffset" value={propValue(nodes, 'outlineOffset')} placeholder="0" css={propCSS(first, 'outlineOffset')} onSet={(v) => apply(() => ({ outlineOffset: v }))} />
          </Fields>
          <p className="gf-dz-note">Drawn around the layer without taking up space. A negative offset moves it inside.</p>
        </Editable>
      )}
    </Section>
  );
}

const CORNER_NAMES = [
  [<Icon key="tl" d="M4 13V8a4 4 0 0 1 4-4h5" />, 'top left'],
  [<Icon key="tr" d="M4 13V8a4 4 0 0 1 4-4h5" turn={90} />, 'top right'],
  [<Icon key="br" d="M4 13V8a4 4 0 0 1 4-4h5" turn={180} />, 'bottom right'],
  [<Icon key="bl" d="M4 13V8a4 4 0 0 1 4-4h5" turn={270} />, 'bottom left'],
] as const;
const SHAPES = [['', 'Round'], ['squircle', 'Squircle'], ['scoop', 'Scoop'], ['bevel', 'Bevel'], ['notch', 'Notch'], ['square', 'Square']] as const;

function CornersSection() {
  const { nodes, apply } = usePanel();
  const first = nodes[0]!;
  const shape = commonValue(nodes.map((n) => (n.styles.cornerShape === 'round' ? '' : (n.styles.cornerShape ?? ''))));
  return (
    <Section title="Corners" testId="design-corners">
      <Editable what="Corner radius" families={['radius']}>
        <FourField label="Radius" name="radius" cells={CORNERS} short={CORNER_NAMES} propFor={(i) => `border${capital(CORNERS[i]!)}Radius` as StyleProp} single={<Icon d="M4 13V8a4 4 0 0 1 4-4h5" />} />
      </Editable>
      <Editable what="Corner shape" props={['cornerShape']}>
        <div className="gf-dz-group">
          <span className="gf-dz-label">
            Shape <span className="gf-badge gf-badge-raw" title="corner-shape is new CSS. Browsers without it draw round corners.">Experimental</span>
          </span>
          <Choice label="Corner shape" value={shape} options={SHAPES} css={propCSS(first, 'cornerShape')} onPick={(v) => apply(() => ({ cornerShape: v || null }))} />
        </div>
        {shape !== '' && !CSS.supports('corner-shape', 'squircle') && <p className="gf-dz-note">This browser doesn’t draw corner shapes yet, so you’ll see round corners.</p>}
        {shape !== '' && nodes.every((n) => Object.keys(readFamily('radius', n.styles) ?? { set: '' }).length === 0) && <p className="gf-dz-note">Set a radius to see the shape.</p>}
      </Editable>
    </Section>
  );
}

/** The properties the sections above show for a layer; the rest are listed. */
function shownProps(node: SceneNode, container: boolean, measured: Measured | null): Set<StyleProp> {
  const shown = new Set<StyleProp>([
    ...familyProps('padding', 'border', 'outline', 'radius'),
    'outlineOffset', 'cornerShape', 'backgroundColor', 'backgroundImage',
  ]);
  const add = (...props: StyleProp[]) => props.forEach((p) => shown.add(p));
  if (node.type === 'text') add('color');
  if (!node.frame) {
    add('width', 'height', 'minWidth', 'maxWidth', 'minHeight', 'maxHeight', ...familyProps('margin'));
    const { layout } = sizeContext(node);
    if (layout === 'row' || layout === 'column') add('flex', 'flexGrow');
    if (node.styles.alignSelf === 'stretch') add('alignSelf');
    if (node.styles.justifySelf === 'stretch') add('justifySelf');
  }
  const flow = container ? flowOf(node, measured) : undefined;
  if (flow) add('display');
  if (flow === 'grid') add('gridTemplateColumns', 'gridTemplateRows', ...familyProps('items', 'gap'));
  if (flow === 'row' || flow === 'column') add('justifyContent', 'alignItems', ...familyProps('flow', 'gap'));
  if ((flow === 'row' || flow === 'column') && readFamily('flow', node.styles)?.wrap?.startsWith('wrap')) add('alignContent', 'placeContent');
  return shown;
}

function MoreSection({ container }: { container: boolean }) {
  const { nodes, measured } = usePanel();
  const more = STYLE_PROPS.filter((p) => nodes.some((n) => n.styles[p] !== undefined && !shownProps(n, container, measured).has(p)));
  const count = (key: 'breakpoints' | 'states', id: string) =>
    new Set(nodes.flatMap((n) => Object.keys((n[key] as Record<string, StyleMap> | undefined)?.[id] ?? {}))).size;
  const overrides = [
    ...BREAKPOINTS.map((b) => [b.label, count('breakpoints', b.id)] as const),
    ...STATES.map((s) => [s.label, count('states', s.id)] as const),
  ].filter(([, n]) => n > 0);
  if (!more.length && !overrides.length) return null;
  return (
    <Section title="Also set" testId="design-more" actions={<ShowCSS>Edit in CSS</ShowCSS>}>
      <ul className="gf-dz-more">
        {more.map((p) => (
          <li key={p} title={describePatch(Object.fromEntries(nodes.flatMap((n) => (n.styles[p] !== undefined ? [[p, n.styles[p]!]] : [])).slice(0, 1)))}>
            {styleLabel(p)}
          </li>
        ))}
        {overrides.map(([label, n]) => (
          <li key={label} className="is-override">
            {label}: {n} {n === 1 ? 'change' : 'changes'}
          </li>
        ))}
      </ul>
    </Section>
  );
}

export function DesignPanel({ nodes, apply }: { nodes: readonly SceneNode[]; apply(patchFor: PatchFor): void }) {
  const measured = useMeasured(nodes.length === 1 ? nodes[0]! : null);
  // Layers that hold others arrange them; text, images and Storybook components don't.
  const container = nodes.every((n) => n.type === 'frame' && !VOID_TAGS.has(n.tag) && !n.storybook);
  const artboard = nodes.every((n) => !!n.frame);
  return (
    <PanelContext.Provider value={{ nodes, apply, measured }}>
      <div className="gf-dz" data-testid="design-panel">
        {nodes.some((n) => n.instance) && <p className="gf-dz-note is-block">What you set here changes this instance only, over its component’s own styles.</p>}
        {container && <LayoutSection />}
        {nodes.every((n) => !n.frame) && <SizeSection />}
        <SpacingSection artboard={artboard} />
        <FillSection />
        <BorderSection />
        <OutlineSection />
        <CornersSection />
        <MoreSection container={container} />
      </div>
    </PanelContext.Provider>
  );
}
