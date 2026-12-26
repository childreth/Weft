import { createContext, useContext, useId, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  SHRINKING_TAGS,
  describePatch,
  familyProps,
  getStyleMeta,
  parentLayout,
  readFamily,
  writeFamily,
  type SceneNode,
  type SizeContext,
  type StyleFamily,
  type StylePatch,
  type StyleProp,
} from '@weft/core';
import { nodeElements } from '../canvas/elements';
import { scene } from '../editor/editor';
import { useFlatTokens } from '../editor/fonts';
import { useEditor } from '../editor/store';
import { CommitInput } from './controls';
import { MIXED, commonValue, type Aggregated } from './multiSelect';
import { TokenPicker, tokenOptions } from './TokenPicker';

/**
 * What the Design view's sections are built from: the fields, menus and token
 * lists, and reading and writing styles across the selection.
 */

export type PatchFor = (node: SceneNode) => StylePatch;
export type Value = Aggregated<string | undefined>;

export interface Panel {
  nodes: readonly SceneNode[];
  apply(patchFor: PatchFor): void;
  measured: Measured | null;
}
export const PanelContext = createContext<Panel>(null!);
export const usePanel = () => useContext(PanelContext);

export const capital = (s: string) => s[0]!.toUpperCase() + s.slice(1);
export const named = (values: readonly string[]) => values.map((v) => [v, valueName(v)] as const);

export function Segmented<T extends string>({ label, value, options, onPick }: {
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

export const Icon = ({ d, turn }: { d: string; turn?: number }) => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={d} transform={turn ? `rotate(${turn} 8 8)` : undefined} />
  </svg>
);

/* What the browser gives the layer now, shown greyed where nothing is set. */

export type Measured = Record<string, string>;
export const MEASURED: readonly StyleProp[] = [
  'display', 'flexDirection', 'rowGap', 'columnGap', 'color',
  'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
  'marginTop', 'marginRight', 'marginBottom', 'marginLeft',
  'borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomRightRadius', 'borderBottomLeftRadius',
  'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth',
  'fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'textAlign', 'textTransform', 'fontStyle', 'textDecorationLine', 'textWrap',
];

export const round = (n: number) => String(Math.round(n * 100) / 100);

export function measure(el: HTMLElement): Measured {
  const computed = getComputedStyle(el);
  const values: Measured = Object.fromEntries(MEASURED.map((p) => [p, String(computed[p as keyof CSSStyleDeclaration] ?? '')]));
  // Not the on-screen box: the canvas zoom scales that.
  values.width = `${el.offsetWidth}px`;
  values.height = `${el.offsetHeight}px`;
  return values;
}

export function useMeasured(node: SceneNode | null): Measured | null {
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

/* Values as people type them: 16 for 16px, space-4 for var(--space-4), h1 for var(--font-size-h1) in a size. */

export const TOKEN = /^var\(--([\w-]+)\)$/;
/** What a type token's name starts with, which the field it's in already says. */
const typePrefix = (prop?: StyleProp) => (prop && getStyleMeta(prop).group === 'type' && prop !== 'color' ? `${getStyleMeta(prop).tokenGroups?.[0]}-` : '');
export const showValue = (v: string, prop?: StyleProp) => {
  const token = TOKEN.exec(v)?.[1];
  const prefix = typePrefix(prop);
  if (token) return prefix && token.startsWith(prefix) ? token.slice(prefix.length) : token;
  // A line height's plain number is a multiple of the text size, so its px has to show.
  return prop === 'lineHeight' ? v : (/^(-?[\d.]+)px$/.exec(v)?.[1] ?? v);
};
/** A bare line height above this is meant in px: no one sets lines this many times the text size apart. */
const MAX_LINE_MULTIPLE = 4;

export function useReadValue(prop: StyleProp): (typed: string) => string | null {
  const tokens = useFlatTokens();
  return (typed) => {
    const text = typed.trim();
    if (!text) return null;
    if (/^-?(\d+\.?\d*|\.\d+)$/.test(text)) {
      if (Number(text) === 0 || (prop === 'lineHeight' && Number(text) <= MAX_LINE_MULTIPLE)) return String(Number(text));
      return `${Number(text)}px`;
    }
    // The same amount in a unit every browser takes: letter spacing in % is new.
    if (prop === 'letterSpacing' && /^-?[\d.]+%$/.test(text)) return `${Number((parseFloat(text) / 100).toFixed(4))}em`;
    const name = `--${text.replace(/^--/, '')}`;
    const token = tokenOptions(tokens, prop).find((t) => t.cssVar === name || t.cssVar === `--${typePrefix(prop)}${text}`);
    return token ? `var(${token.cssVar})` : text;
  };
}

/** A row of fields, with room under it for the token list of whichever field opened one. */
export const PickerContext = createContext<{ open: string | null; setOpen(id: string | null): void; slot: HTMLElement | null }>(null!);

export function Fields({ label, action, children, className = '' }: { label?: string; action?: ReactNode; children: ReactNode; className?: string }) {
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

export function Picker({ id, prop, value, onPick }: { id: string; prop: StyleProp; value: Value; onPick(v: string): void }) {
  const { open, setOpen, slot } = useContext(PickerContext);
  if (open !== id || !slot) return null;
  return createPortal(<TokenPicker prop={prop} value={typeof value === 'string' ? value : ''} onPick={onPick} onClose={() => setOpen(null)} />, slot);
}

/** One length: a number, a token's name, or any CSS value. Empty takes the style off. */
export function ValueField({ label, prefix, prop, value, placeholder, css, onSet }: {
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
  const shown = typeof value === 'string' ? showValue(value, prop) : '';
  const isToken = typeof value === 'string' && TOKEN.test(value);
  return (
    <div className={`gf-dz-field${isToken ? ' is-token' : ''}`} title={css}>
      <span className="gf-dz-prefix" aria-hidden="true">{prefix}</span>
      <CommitInput label={label} value={shown} mixed={mixed} placeholder={placeholder === undefined ? '' : showValue(placeholder, prop)} onCommit={(v) => onSet(read(v))} />
      {isToken && placeholder && <span className="gf-dz-resolved">{showValue(placeholder, prop)}</span>}
      {tokenOptions(tokens, prop).length > 0 && (
        <button type="button" className="gf-dz-token" aria-label={`${label}: choose a token`} aria-expanded={open === id} onClick={() => setOpen(open === id ? null : id)}>
          <Icon d="M8 3 13 8 8 13 3 8z" />
        </button>
      )}
      <Picker id={id} prop={prop} value={value} onPick={onSet} />
    </div>
  );
}

export function ColorField({ label, prop, value, inherited, unset, css, onSet, onRemove }: {
  label: string;
  prop: StyleProp;
  value: Value;
  /** The color it has from the layers around it when it sets none. */
  inherited?: string;
  /** What to call the color it has when it sets none. */
  unset?: string;
  css: string;
  onSet(value: string): void;
  onRemove?(): void;
}) {
  const id = useId();
  const { open, setOpen } = useContext(PickerContext);
  const mixed = value === MIXED;
  const text = mixed ? 'Mixed' : value === undefined ? (unset ?? (inherited ? 'Inherited' : 'Not set')) : showValue(value).replace(/^color-/, '');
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

export function IconButton({ label, d, onClick, pressed, title }: { label: string; d: string; onClick(): void; pressed?: boolean; title?: string }) {
  return (
    <button type="button" className="gf-dz-icon" aria-label={label} aria-pressed={pressed} title={title ?? label} onClick={onClick}>
      <Icon d={d} />
    </button>
  );
}
export const PLUS = 'M8 3.5v9 M3.5 8h9';

/** A keyword as the menus write it (`flex-start` → Flex start); anything else as it is. */
export const valueName = (v: string) => (/^[a-z][a-z-]*$/.test(v) ? capital(v.replace(/-/g, ' ')) : v);

export function Choice({ label, prefix, value, options, css, onPick }: {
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
export function cellsValue(nodes: readonly SceneNode[], name: StyleFamily, cells: readonly string[]): Value {
  return commonValue(nodes.flatMap((n) => { const f = readFamily(name, n.styles) ?? {}; return cells.map((c) => f[c]); }));
}
export const propValue = (nodes: readonly SceneNode[], prop: StyleProp): Value => commonValue(nodes.map((n) => n.styles[prop]));
export const all = (cells: readonly string[], value: string | null) => Object.fromEntries(cells.map((c) => [c, value]));

/** The CSS a family has now, or what setting these cells would write. */
export function familyCSS(node: SceneNode, name: StyleFamily, cells: readonly string[]): string {
  const set = Object.fromEntries(familyProps(name).flatMap((p) => (node.styles[p] !== undefined ? [[p, node.styles[p]!]] : [])));
  return Object.keys(set).length ? describePatch(set) : describePatch(writeFamily(name, node.styles, all(cells, '…')) ?? {});
}
export const propCSS = (node: SceneNode, prop: StyleProp) => describePatch({ [prop]: node.styles[prop] ?? '…' });

/**
 * Shows controls only where they'd be true: styles a component prop sets are
 * the prop's, and a value that can't be taken apart is edited as CSS.
 */
export function Editable({ what, families = [], props = [], children }: { what: string; families?: readonly StyleFamily[]; props?: readonly StyleProp[]; children: ReactNode }) {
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

export const ShowCSS = ({ children }: { children: ReactNode }) => (
  <button type="button" className="gf-dz-link" onClick={() => useEditor.getState().setInspectorView('css')}>
    {children}
  </button>
);

/** Four sides or corners: together (or in pairs), or one by one. */
export function FourField({ label, name, cells, short, propFor, pairs, single, onSet }: {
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

/** Where a layer sits, which decides what fill and hug mean for it. */
export function sizeContext(node: SceneNode): SizeContext {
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
