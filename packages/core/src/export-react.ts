import { assetName, loadableSrc } from './assets';
import {
  componentPropSpecs,
  componentSlots,
  defaultSlotName,
  type SceneLookup,
} from './components';
import { ARTBOARD_RESET_CSS } from './defaults';
import { GridError, type GridDocument } from './document';
import { googleFontsCSSUrl } from './fonts';
import {
  BREAKPOINTS,
  STATES,
  VOID_TAGS,
  breakpointCondition,
  type SceneNode,
  type SceneTree,
  type StyleMap,
} from './schema';
import { storybookSlots } from './storybook';
import { compileTokensCSS, type TokenSet } from './tokens';

/**
 * Exports a Weft artboard, component, or frame as clean React / TypeScript (`.tsx`)
 * and CSS Modules (`.module.css` + `tokens.css`).
 *
 * - Weft components become typed reusable React components (`export function Card(props: CardProps)`)
 *   wired to their bound text/style/attribute props and `children`/named `React.ReactNode` slots.
 * - Weft instances render as real `<Card title="…" />` calls instead of flattened HTML.
 * - Storybook layers render as real component imports & JSX calls (`<Button variant="primary" />`),
 *   including slotted `children` and named slot props (`footer={...}`).
 * - Styles compile to semantic camelCase CSS Module classes with `@media` breakpoints and
 *   `:hover` / `:focus-visible` / `:active` states, backed by `tokens.css`.
 */

export interface ExportedFile {
  path: string;
  content: string;
  language: 'tsx' | 'css';
}

export interface ReactExportOptions {
  /** Override the exported entry component name (defaults to PascalCase of the node's name). */
  componentName?: string;
  /** Optional map from Storybook title (e.g. `"Components/Button"`) or storyId to an import specifier (e.g. `"@/components/ui/button"`). */
  storybookImports?: Record<string, string>;
  /** Asset URL resolver for `asset:<sha256>.<ext>` image sources (defaults to `./assets/<name>`). */
  assetUrl?: (name: string) => string | undefined;
  /** Token set override (defaults to the document's token set). */
  tokens?: TokenSet;
  /** Whether to emit `tokens.css` alongside component files (default `true`). */
  includeTokens?: boolean;
}

export interface ReactExportResult {
  entryComponent: string;
  files: ExportedFile[];
}

const JS_RESERVED = new Set([
  'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default', 'delete',
  'do', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'for', 'function', 'if',
  'import', 'in', 'instanceof', 'new', 'null', 'return', 'super', 'switch', 'this', 'throw',
  'true', 'try', 'typeof', 'var', 'void', 'while', 'with', 'yield',
]);

const HTML_TO_JSX_ATTR: Record<string, string> = {
  class: 'className',
  for: 'htmlFor',
  tabindex: 'tabIndex',
  readonly: 'readOnly',
  maxlength: 'maxLength',
  minlength: 'minLength',
  colspan: 'colSpan',
  rowspan: 'rowSpan',
  autocomplete: 'autoComplete',
  autofocus: 'autoFocus',
  autoplay: 'autoPlay',
  contenteditable: 'contentEditable',
  crossorigin: 'crossOrigin',
  datetime: 'dateTime',
  enctype: 'encType',
  formaction: 'formAction',
  inputmode: 'inputMode',
  novalidate: 'noValidate',
  popovertarget: 'popoverTarget',
  popovertargetaction: 'popoverTargetAction',
  spellcheck: 'spellCheck',
  srcset: 'srcSet',
};

const BOOLEAN_HTML_ATTRS = new Set([
  'disabled', 'open', 'checked', 'required', 'readonly', 'autofocus', 'autoplay',
  'controls', 'loop', 'muted', 'multiple', 'novalidate', 'hidden', 'selected',
]);

const kebab = (prop: string) => prop.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

function splitWords(raw: string): string[] {
  return raw
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean);
}

/** Converts a layer or story title to a valid PascalCase React component identifier. */
export function toComponentName(raw: string, fallback = 'Component'): string {
  const words = splitWords(raw);
  if (words.length === 0) return fallback;
  const joined = words
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join('');
  if (/^[0-9]/.test(joined)) return `${fallback}${joined}`;
  return joined;
}

/** Allocates a unique semantic camelCase CSS Module class name derived from a layer's name. */
function allocClassName(raw: string, fallback: string, used: Set<string>): string {
  const words = splitWords(raw);
  let base =
    words.length > 0
      ? words[0]!.toLowerCase() +
        words
          .slice(1)
          .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
          .join('')
      : fallback;
  if (!base || /^[0-9]/.test(base) || JS_RESERVED.has(base)) base = `${fallback}${base ? base[0]!.toUpperCase() + base.slice(1) : ''}`;
  let candidate = base;
  let n = 2;
  while (used.has(candidate)) candidate = `${base}${n++}`;
  used.add(candidate);
  return candidate;
}

/** Formats a string as a clean JSX attribute literal (`"foo"` or `{"foo \"bar\""}`). */
function jsxStringAttr(val: string): string {
  if (!val.includes('"') && !val.includes('\n') && !val.includes('\r')) return `"${val}"`;
  return `{${JSON.stringify(val)}}`;
}

/** Escapes text content for JSX children while keeping prose readable. */
function jsxText(text: string): string {
  if (!text) return '';
  if (/[{}<>]|\n/.test(text)) return `{${JSON.stringify(text)}}`;
  return text;
}

/** Formats a CSS declaration list from a Weft StyleMap. */
function cssDecls(styles: StyleMap, hidden = false): string[] {
  const map: Record<string, string> = { ...styles };
  if (hidden) map.display = 'none';
  return Object.entries(map).map(([prop, val]) => `${kebab(prop)}: ${val};`);
}

function storybookComponentName(sb: NonNullable<SceneNode['storybook']>): string {
  if (sb.title) {
    const tail = sb.title.split('/').filter(Boolean).at(-1) ?? sb.title;
    return toComponentName(tail, 'StorybookComponent');
  }
  const prefix = sb.storyId.split('--')[0] ?? sb.storyId;
  const tail = prefix.split('-').filter(Boolean).at(-1) ?? prefix;
  return toComponentName(tail, 'StorybookComponent');
}

function storybookImportPath(
  sb: NonNullable<SceneNode['storybook']>,
  compName: string,
  overrides?: Record<string, string>,
): string {
  if (overrides) {
    if (overrides[sb.storyId]) return overrides[sb.storyId]!;
    if (sb.title && overrides[sb.title]) return overrides[sb.title]!;
    const prefix = sb.storyId.split('--')[0];
    if (prefix && overrides[prefix]) return overrides[prefix]!;
  }
  return `./components/${compName}`;
}

interface StyleSheetBuilder {
  used: Set<string>;
  baseRules: string[];
  stateRules: string[];
  bpRules: Map<string, string[]>;
}

function createSheet(): StyleSheetBuilder {
  return { used: new Set(), baseRules: [], stateRules: [], bpRules: new Map() };
}

/** Registers a layer's styles, states, and breakpoints into the CSS Module, returning its class name (or null if unstyled). */
function addNodeStyles(sheet: StyleSheetBuilder, node: SceneTree, fallbackName: string, isArtboardRoot = false): string | null {
  const baseStyles: StyleMap = { ...node.styles };
  if (isArtboardRoot && node.frame) {
    if (!baseStyles.width) baseStyles.width = '100%';
    if (node.frame.heightMode === 'fixed' && !baseStyles.height) baseStyles.height = `${node.frame.height}px`;
  }
  const baseDecls = cssDecls(baseStyles, Boolean(node.hidden));
  const hasStates = Boolean(node.states && Object.values(node.states).some((s) => s && Object.keys(s).length > 0));
  const hasBps = Boolean(node.breakpoints && Object.values(node.breakpoints).some((b) => b && Object.keys(b).length > 0));
  if (baseDecls.length === 0 && !hasStates && !hasBps) return null;

  const cls = allocClassName(node.name || node.tag, fallbackName, sheet.used);
  if (baseDecls.length > 0) {
    sheet.baseRules.push(`.${cls} {\n${baseDecls.map((d) => `  ${d}`).join('\n')}\n}`);
  }
  if (node.states) {
    for (const st of STATES) {
      const overrides = node.states[st.id];
      if (!overrides) continue;
      const decls = cssDecls(
        Object.fromEntries(Object.entries(overrides).filter(([p]) => !(node.hidden && p === 'display'))) as StyleMap,
      );
      if (decls.length > 0) {
        sheet.stateRules.push(`.${cls}${st.selector} {\n${decls.map((d) => `  ${d}`).join('\n')}\n}`);
      }
    }
  }
  if (node.breakpoints) {
    for (const bp of BREAKPOINTS) {
      const overrides = node.breakpoints[bp.id];
      if (!overrides) continue;
      const decls = cssDecls(
        Object.fromEntries(Object.entries(overrides).filter(([p]) => !(node.hidden && p === 'display'))) as StyleMap,
      );
      if (decls.length > 0) {
        const cond = breakpointCondition(bp);
        const list = sheet.bpRules.get(cond) ?? [];
        list.push(`  .${cls} {\n${decls.map((d) => `    ${d}`).join('\n')}\n  }`);
        sheet.bpRules.set(cond, list);
      }
    }
  }
  return cls;
}

function compileSheet(sheet: StyleSheetBuilder): string {
  const parts: string[] = [...sheet.baseRules, ...sheet.stateRules];
  for (const [cond, rules] of sheet.bpRules) {
    parts.push(`@media (${cond}) {\n${rules.join('\n')}\n}`);
  }
  return parts.join('\n\n') + (parts.length ? '\n' : '');
}

interface ComponentEmitContext {
  doc: GridDocument;
  scene: SceneLookup;
  /** Maps Weft component node id -> exported PascalCase component name. */
  compNames: Map<string, string>;
  /** Tracks imported local Weft components (`name -> ./Name`). */
  localImports: Set<string>;
  /** Tracks imported Storybook components (`name -> { path, storyId }`). */
  sbImports: Map<string, { path: string; storyId: string }>;
  /** True when `React.ReactNode` or `React.CSSProperties` is referenced in props. */
  usesReactType: boolean;
  /** Whether we're emitting inside a reusable component definition (enables `bind.*` props). */
  isComponentDef: boolean;
  /** The root node id of the component currently being emitted. */
  rootId: string;
  sheet: StyleSheetBuilder;
  assetUrl: (name: string) => string | undefined;
  storybookImports?: Record<string, string>;
  /** Collects themes used anywhere in emitted trees (for `tokens.css`). */
  usedThemes: Set<string>;
}

function emitJsxNode(node: SceneTree, ctx: ComponentEmitContext, indent: string, isRoot: boolean): string {
  if (node.theme) ctx.usedThemes.add(node.theme);

  // 1. Nested Weft component definition appearing inside an artboard: render it as a call to its exported component.
  if (!isRoot && node.component && ctx.compNames.has(node.id)) {
    const compName = ctx.compNames.get(node.id)!;
    ctx.localImports.add(compName);
    return `${indent}<${compName} />`;
  }

  // 2. Weft component instance -> `<CompName ...props />`
  if (node.instance) {
    const compId = node.instance.component;
    const compName = ctx.compNames.get(compId);
    const compNode = ctx.doc.getNode(compId);
    if (!compName || !compNode) {
      return `${indent}{/* Missing component ${compId} */}\n${indent}<div />`;
    }
    ctx.localImports.add(compName);
    const cls = addNodeStyles(ctx.sheet, node, 'instance');
    const propsList: string[] = [];
    if (cls) propsList.push(`className={styles.${cls}}`);
    if (node.theme) propsList.push(`data-theme=${jsxStringAttr(node.theme)}`);
    for (const [k, v] of Object.entries(node.instance.props)) {
      propsList.push(`${k}=${jsxStringAttr(v)}`);
    }
    const slots = componentSlots(compId, ctx.scene);
    const defaultSlot = defaultSlotName(slots);
    const bySlot = new Map<string, SceneTree[]>();
    for (const child of node.children) {
      const target = child.slot && slots.includes(child.slot) ? child.slot : defaultSlot;
      if (!target) continue;
      const list = bySlot.get(target) ?? [];
      list.push(child);
      bySlot.set(target, list);
    }
    for (const [slotName, kids] of bySlot) {
      if (slotName === 'children') continue;
      if (kids.length === 1) {
        const rendered = emitJsxNode(kids[0]!, ctx, '', false).trim();
        propsList.push(`${slotName}={${rendered}}`);
      } else {
        const rendered = kids.map((k) => emitJsxNode(k, ctx, `${indent}    `, false)).join('\n');
        propsList.push(`${slotName}={(\n${indent}  <>\n${rendered}\n${indent}  </>\n${indent})}`);
      }
    }
    const defaultKids = bySlot.get('children') ?? [];
    const propStr = propsList.length ? ` ${propsList.join(' ')}` : '';
    if (defaultKids.length === 0) return `${indent}<${compName}${propStr} />`;
    const body = defaultKids.map((k) => emitJsxNode(k, ctx, `${indent}  `, false)).join('\n');
    return `${indent}<${compName}${propStr}>\n${body}\n${indent}</${compName}>`;
  }

  // 3. Storybook component -> real imported JSX component `<Button variant="primary" />` (with slotted children/props!)
  if (node.storybook) {
    const sb = node.storybook;
    const compName = storybookComponentName(sb);
    if (!ctx.sbImports.has(compName)) {
      ctx.sbImports.set(compName, {
        path: storybookImportPath(sb, compName, ctx.storybookImports),
        storyId: sb.storyId,
      });
    }
    const cls = addNodeStyles(ctx.sheet, node, compName.charAt(0).toLowerCase() + compName.slice(1));
    const propsList: string[] = [];
    if (cls) propsList.push(`className={styles.${cls}}`);
    if (node.theme) propsList.push(`data-theme=${jsxStringAttr(node.theme)}`);
    for (const [k, v] of Object.entries(sb.args)) {
      if (v === null || v === undefined) continue;
      if (typeof v === 'boolean') propsList.push(v ? k : `${k}={false}`);
      else if (typeof v === 'number') propsList.push(`${k}={${v}}`);
      else propsList.push(`${k}=${jsxStringAttr(v)}`);
    }
    const slots = storybookSlots(sb);
    const defaultSlot = defaultSlotName(slots);
    const bySlot = new Map<string, SceneTree[]>();
    for (const child of node.children) {
      const target = child.slot && slots.includes(child.slot) ? child.slot : defaultSlot;
      if (!target) continue;
      const list = bySlot.get(target) ?? [];
      list.push(child);
      bySlot.set(target, list);
    }
    for (const [slotName, kids] of bySlot) {
      if (slotName === 'children') continue;
      if (kids.length === 1) {
        const rendered = emitJsxNode(kids[0]!, ctx, '', false).trim();
        propsList.push(`${slotName}={${rendered}}`);
      } else {
        const rendered = kids.map((k) => emitJsxNode(k, ctx, `${indent}    `, false)).join('\n');
        propsList.push(`${slotName}={(\n${indent}  <>\n${rendered}\n${indent}  </>\n${indent})}`);
      }
    }
    const defaultKids = bySlot.get('children') ?? [];
    const propStr = propsList.length ? ` ${propsList.join(' ')}` : '';
    if (defaultKids.length === 0) return `${indent}<${compName}${propStr} />`;
    const body = defaultKids.map((k) => emitJsxNode(k, ctx, `${indent}  `, false)).join('\n');
    return `${indent}<${compName}${propStr}>\n${body}\n${indent}</${compName}>`;
  }

  // 4. Plain semantic HTML element (frame or text)
  const isArtboardRoot = isRoot && Boolean(node.frame);
  const cls = addNodeStyles(ctx.sheet, node, isRoot ? 'root' : node.tag, isArtboardRoot);
  const jsxProps: string[] = [];

  // className (on a reusable component root, merge optional incoming `className` prop)
  if (isRoot && ctx.isComponentDef) {
    if (cls) jsxProps.push(`className={[styles.${cls}, className].filter(Boolean).join(' ')}`);
    else jsxProps.push('className={className}');
  } else if (cls) {
    jsxProps.push(`className={styles.${cls}}`);
  }

  // Bound style overrides + optional incoming root `style` prop
  const boundStyles = ctx.isComponentDef && node.bind?.styles ? Object.entries(node.bind.styles) : [];
  if (boundStyles.length > 0 || (isRoot && ctx.isComponentDef)) {
    const parts: string[] = [];
    for (const [cssProp, propName] of boundStyles) {
      parts.push(`...(${propName} !== undefined && { ${cssProp}: ${propName} })`);
    }
    if (isRoot && ctx.isComponentDef) parts.push('...style');
    if (boundStyles.length > 0) {
      jsxProps.push(`style={{ ${parts.join(', ')} }}`);
    } else if (isRoot && ctx.isComponentDef) {
      jsxProps.push('style={style}');
    }
  }

  if (node.theme) jsxProps.push(`data-theme=${jsxStringAttr(node.theme)}`);

  // HTML attributes (handling bound attributes when inside a component definition)
  const boundAttrs = ctx.isComponentDef && node.bind?.attributes ? node.bind.attributes : {};
  const emittedAttrKeys = new Set<string>();
  for (const [rawKey, rawVal] of Object.entries(node.attributes)) {
    emittedAttrKeys.add(rawKey);
    const jsxKey = HTML_TO_JSX_ATTR[rawKey.toLowerCase()] ?? rawKey;
    if (boundAttrs[rawKey]) {
      const propName = boundAttrs[rawKey]!;
      if (BOOLEAN_HTML_ATTRS.has(rawKey.toLowerCase())) {
        jsxProps.push(`${jsxKey}={Boolean(${propName})}`);
      } else {
        jsxProps.push(`${jsxKey}={${propName} || undefined}`);
      }
      continue;
    }
    if (rawKey === 'src') {
      const name = assetName(rawVal);
      const resolved = name ? ctx.assetUrl(name) : loadableSrc(rawVal);
      if (resolved !== undefined) jsxProps.push(`src=${jsxStringAttr(resolved)}`);
      continue;
    }
    if (BOOLEAN_HTML_ATTRS.has(rawKey.toLowerCase()) && rawVal === '') {
      jsxProps.push(jsxKey);
    } else {
      jsxProps.push(`${jsxKey}=${jsxStringAttr(rawVal)}`);
    }
  }
  // Bound attributes that aren't currently present on the component's own defaults
  for (const [rawKey, propName] of Object.entries(boundAttrs)) {
    if (emittedAttrKeys.has(rawKey)) continue;
    const jsxKey = HTML_TO_JSX_ATTR[rawKey.toLowerCase()] ?? rawKey;
    if (BOOLEAN_HTML_ATTRS.has(rawKey.toLowerCase())) {
      jsxProps.push(`${jsxKey}={Boolean(${propName})}`);
    } else {
      jsxProps.push(`${jsxKey}={${propName} || undefined}`);
    }
  }

  const propStr = jsxProps.length ? ` ${jsxProps.join(' ')}` : '';
  if (VOID_TAGS.has(node.tag)) return `${indent}<${node.tag}${propStr} />`;

  // Text node
  if (node.type === 'text') {
    if (ctx.isComponentDef && node.bind?.text) {
      return `${indent}<${node.tag}${propStr}>{${node.bind.text}}</${node.tag}>`;
    }
    return `${indent}<${node.tag}${propStr}>${jsxText(node.text ?? '')}</${node.tag}>`;
  }

  // Slot container inside a reusable Weft component definition
  if (ctx.isComponentDef && node.bind?.slot) {
    const slotProp = node.bind.slot;
    if (node.children.length === 0) {
      return `${indent}<${node.tag}${propStr}>{${slotProp}}</${node.tag}>`;
    }
    const fallback = node.children.map((c) => emitJsxNode(c, ctx, `${indent}    `, false)).join('\n');
    const wrappedFallback =
      node.children.length === 1
        ? node.children.map((c) => emitJsxNode(c, ctx, `${indent}    `, false)).join('\n')
        : `${indent}    <>\n${fallback}\n${indent}    </>`;
    return `${indent}<${node.tag}${propStr}>\n${indent}  {${slotProp} ?? (\n${wrappedFallback}\n${indent}  )}\n${indent}</${node.tag}>`;
  }

  if (node.children.length === 0) return `${indent}<${node.tag}${propStr} />`;
  const inner = node.children.map((c) => emitJsxNode(c, ctx, `${indent}  `, false)).join('\n');
  return `${indent}<${node.tag}${propStr}>\n${inner}\n${indent}</${node.tag}>`;
}

function emitComponentFiles(
  doc: GridDocument,
  scene: SceneLookup,
  tree: SceneTree,
  compName: string,
  compNames: Map<string, string>,
  isComponentDef: boolean,
  assetUrl: (name: string) => string | undefined,
  storybookImports: Record<string, string> | undefined,
  usedThemes: Set<string>,
): ExportedFile[] {
  const sheet = createSheet();
  const ctx: ComponentEmitContext = {
    doc,
    scene,
    compNames,
    localImports: new Set(),
    sbImports: new Map(),
    usesReactType: isComponentDef,
    isComponentDef,
    rootId: tree.id,
    sheet,
    assetUrl,
    storybookImports,
    usedThemes,
  };

  const jsx = emitJsxNode(tree, ctx, '    ', true);
  const css = compileSheet(sheet);
  const hasCss = css.trim().length > 0;

  // Build TypeScript props interface + defaults for reusable Weft component definitions
  const propFields: string[] = [];
  const destructured: string[] = [];
  if (isComponentDef) {
    const specs = componentPropSpecs(tree.id, scene);
    const slots = componentSlots(tree.id, scene);
    const seenProps = new Set<string>();
    for (const [name, spec] of Object.entries(specs)) {
      if (seenProps.has(name)) continue;
      seenProps.add(name);
      propFields.push(`  ${name}?: string;`);
      if (spec.text) {
        destructured.push(`${name} = ${JSON.stringify(spec.default)}`);
      } else if (spec.attributes.length > 0 && spec.default !== '') {
        destructured.push(`${name} = ${JSON.stringify(spec.default)}`);
      } else {
        destructured.push(name);
      }
    }
    for (const slot of slots) {
      if (seenProps.has(slot)) continue;
      seenProps.add(slot);
      propFields.push(`  ${slot}?: React.ReactNode;`);
      destructured.push(slot);
    }
    propFields.push('  className?: string;');
    propFields.push('  style?: React.CSSProperties;');
    destructured.push('className', 'style');
  }

  const imports: string[] = [];
  if (ctx.usesReactType) imports.push("import type React from 'react';");
  for (const local of [...ctx.localImports].sort()) {
    if (local !== compName) imports.push(`import { ${local} } from './${local}';`);
  }
  for (const [sbName, info] of [...ctx.sbImports.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    imports.push(`import { ${sbName} } from '${info.path}'; // Storybook: ${info.storyId}`);
  }
  if (hasCss) imports.push(`import styles from './${compName}.module.css';`);

  const lines: string[] = [];
  if (imports.length > 0) lines.push(imports.join('\n'), '');
  if (isComponentDef) {
    lines.push(`export interface ${compName}Props {`);
    lines.push(...propFields);
    lines.push('}', '');
    lines.push(`export function ${compName}({ ${destructured.join(', ')} }: ${compName}Props) {`);
  } else {
    lines.push(`export function ${compName}() {`);
  }
  lines.push('  return (');
  lines.push(jsx);
  lines.push('  );');
  lines.push('}', '');

  const files: ExportedFile[] = [{ path: `${compName}.tsx`, content: lines.join('\n'), language: 'tsx' }];
  if (hasCss) files.push({ path: `${compName}.module.css`, content: css, language: 'css' });
  return files;
}

/** Collects every Weft component id transitively referenced by `rootTree` (both instances and nested definitions). */
function collectReferencedComponents(doc: GridDocument, rootTree: SceneTree): string[] {
  const order: string[] = [];
  const seen = new Set<string>();
  const walk = (node: SceneTree, isRoot: boolean) => {
    if (!isRoot && node.component && !seen.has(node.id)) {
      seen.add(node.id);
      order.push(node.id);
    }
    if (node.instance && !seen.has(node.instance.component) && doc.has(node.instance.component)) {
      seen.add(node.instance.component);
      order.push(node.instance.component);
      const compTree = doc.getTree(node.instance.component)[0];
      if (compTree) walk(compTree, true);
    }
    for (const c of node.children) walk(c, false);
  };
  walk(rootTree, true);
  return order;
}

export function exportReactCode(doc: GridDocument, nodeId: string, options: ReactExportOptions = {}): ReactExportResult {
  const tree = doc.getTree(nodeId)[0];
  if (!tree) throw new GridError(`Node ${nodeId} not found`);

  const scene: SceneLookup = {
    node: (id) => doc.getNode(id),
    children: (id) => doc.getChildren(id).map((n) => n.id),
  };

  // Allocate unique PascalCase names for the entry component and every referenced Weft component.
  const usedCompNames = new Set<string>();
  const allocCompName = (raw: string, fallback: string) => {
    const base = toComponentName(raw, fallback);
    let candidate = base;
    let n = 2;
    while (usedCompNames.has(candidate)) candidate = `${base}${n++}`;
    usedCompNames.add(candidate);
    return candidate;
  };

  const entryComponent = allocCompName(options.componentName ?? tree.name, tree.frame ? 'Artboard' : 'Component');
  const compNames = new Map<string, string>();
  if (tree.component) compNames.set(tree.id, entryComponent);

  const refCompIds = collectReferencedComponents(doc, tree).filter((id) => id !== tree.id);
  for (const cid of refCompIds) {
    const cNode = doc.getNode(cid);
    if (cNode) compNames.set(cid, allocCompName(cNode.name, 'Component'));
  }

  const assetUrl = options.assetUrl ?? ((name: string) => `./assets/${name}`);
  const usedThemes = new Set<string>();

  const files: ExportedFile[] = [];
  files.push(
    ...emitComponentFiles(
      doc,
      scene,
      tree,
      entryComponent,
      compNames,
      Boolean(tree.component),
      assetUrl,
      options.storybookImports,
      usedThemes,
    ),
  );

  for (const cid of refCompIds) {
    const compTree = doc.getTree(cid)[0];
    const name = compNames.get(cid);
    if (!compTree || !name) continue;
    files.push(
      ...emitComponentFiles(
        doc,
        scene,
        compTree,
        name,
        compNames,
        true,
        assetUrl,
        options.storybookImports,
        usedThemes,
      ),
    );
  }

  if (options.includeTokens !== false) {
    const set = doc.tokenSet(options.tokens);
    const modes = Object.fromEntries(Object.entries(set.modes ?? {}).filter(([name]) => usedThemes.has(name)));
    const fontUrl = googleFontsCSSUrl(doc.getFonts());
    const tokenParts = [
      fontUrl ? `@import url("${fontUrl}");` : '',
      compileTokensCSS({ ...set, modes }, ':root', (mode) => `[data-theme="${mode}"]`),
      ARTBOARD_RESET_CSS.trim(),
    ].filter(Boolean);
    files.push({ path: 'tokens.css', content: `${tokenParts.join('\n\n')}\n`, language: 'css' });
  }

  return { entryComponent, files };
}
