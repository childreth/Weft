import { imageSrcIssue } from './assets';
import { PROP_NAME } from './components';

/**
 * Storybook components as first-class Weft layers.
 *
 * Mirrors native Weft `instance` nodes: one leaf layer stores `{ storyId, title, args, snapshot }`,
 * keeping pure data in Yjs. The server captures a 2× transparent PNG snapshot into Weft's asset
 * store so Edit mode, `.weft` files, `get_screenshot`, and HTML exports work 1:1 even offline,
 * while Interact mode swaps to the live Storybook `/iframe.html` viewport.
 */

export type StorybookArgValue = string | number | boolean | null;

export interface StorybookSnapshot {
  /** Content-addressed PNG stored in Weft's asset store (`asset:<sha256>.png`), kept as fallback. */
  src: string;
  /** Intrinsic CSS width measured from `#storybook-root`. */
  width: number;
  /** Intrinsic CSS height measured from `#storybook-root`. */
  height: number;
  /** Sanitized component HTML extracted from `#storybook-root` (rendered inside an isolated Shadow Root). */
  html?: string;
  /** Scoped CSS (matched rules, theme variables, hover/focus states) for the Shadow Root. */
  css?: string;
  /** Document-level CSS (`@import`, `@font-face`, `@property`) hoisted once into the outer document. */
  globalCss?: string;
  /** Named content slots exposed by this Storybook component (e.g. `['children']` or `['children', 'footer']`). */
  slots?: string[];
}

export interface StorybookRef {
  /** Storybook story id (e.g. "components-button--primary"). */
  storyId: string;
  /** Human-readable story title (e.g. "Components/Button"). */
  title?: string;
  /** Component prop overrides (Storybook args). */
  args: Record<string, StorybookArgValue>;
  /** Last server-captured snapshot so the layer renders 1:1 in Edit mode, Interact mode, and offline. */
  snapshot?: StorybookSnapshot;
  /** When true, Interact mode loads Storybook's live iframe instead of the Shadow DOM snapshot (for JS-stateful widgets). */
  live?: boolean;
}

export interface StorybookInput {
  storyId: string;
  title?: string;
  args?: Record<string, StorybookArgValue>;
  snapshot?: StorybookSnapshot;
  live?: boolean;
}

export interface StorybookPatch {
  storyId?: string;
  title?: string | null;
  /** Merged per key; `null` clears an override back to the story's default arg. */
  args?: Record<string, StorybookArgValue | null>;
  snapshot?: StorybookSnapshot | null;
  live?: boolean;
}

/** One story entry from Storybook's `/index.json`. */
export interface StorybookStoryEntry {
  id: string;
  title: string;
  name: string;
  tags?: string[];
}

/** Simplified control schema extracted from a story's `argTypes`, driving Inspector controls & MCP hints. */
export interface StorybookArgType {
  name: string;
  description?: string;
  control: 'text' | 'boolean' | 'number' | 'select' | 'color';
  options?: Array<string | number>;
  defaultValue?: StorybookArgValue;
  min?: number;
  max?: number;
  step?: number;
}

/** Full metadata for a story: index entry + extracted argTypes and default args. */
export interface StorybookStoryMeta extends StorybookStoryEntry {
  argTypes: StorybookArgType[];
  initialArgs: Record<string, StorybookArgValue>;
}

const STORY_ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,200}$/;
const ARG_KEY = /^[a-zA-Z_$][a-zA-Z0-9_$.-]{0,80}$/;
const MAX_ARGS = 64;
const MAX_ARG_STRING = 2000;
const MAX_SLOTS = 16;
export const MAX_SNAPSHOT_HTML_CHARS = 100_000;
export const MAX_SNAPSHOT_CSS_CHARS = 150_000;

/** Named slots exposed by a Storybook layer's latest snapshot (empty when the component has no slots). */
export function storybookSlots(sb: StorybookRef | StorybookInput | undefined): string[] {
  const raw = sb?.snapshot?.slots;
  if (!Array.isArray(raw) || raw.length === 0) return [];
  return raw.filter((s): s is string => typeof s === 'string' && PROP_NAME.test(s));
}

/** Strips active scripts, embedded frames, inline `on*` handlers, and `javascript:` URLs from snapshot HTML. */
export function sanitizeStorybookHtml(raw: string): string {
  return raw
    .replace(/<(script|noscript|iframe|object|embed)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(script|noscript|iframe|object|embed)\b[^>]*\/?>/gi, '')
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(\b(?:href|src|action|formaction)\s*=\s*["'])\s*javascript:[^"']*(["'])/gi, '$1#$2')
    .replace(/url\(\s*(['"]?)\s*javascript:[^)]*\)/gi, 'url()');
}

/** Prevents `<style>` tag breakout and strips `javascript:` inside CSS `url(...)`. */
export function sanitizeStorybookCss(raw: string): string {
  return raw
    .replace(/<\/style/gi, '<\\/style')
    .replace(/url\(\s*(['"]?)\s*javascript:[^)]*\)/gi, 'url()');
}

/**
 * Deduplicates and merges document-level Storybook CSS (`@import`, `@font-face`, `@property`),
 * always placing `@import` statements first as required by CSS syntax. This is what a snapshot
 * stores; a page gets `storybookPageCss`, never the imports themselves.
 */
export function mergeStorybookGlobalCss(chunks: Iterable<string | undefined>): string {
  const imports = new Set<string>();
  const other = new Set<string>();
  for (const chunk of chunks) {
    if (!chunk) continue;
    const clean = sanitizeStorybookCss(chunk);
    for (const line of clean.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      if (/^@import\b/i.test(trimmed)) imports.add(trimmed);
      else other.add(trimmed);
    }
  }
  return [...imports, ...other].join('\n');
}

/**
 * CSS a captured component needs in the page itself: `@font-face` and `@property` are
 * ignored inside shadow roots. A capture also names the stylesheets it couldn't read, as
 * `@import`. Those can hold anything (IBM's plex.css starts with a reset and body styles),
 * and imported whole they restyle the page around the component. So each is read, and only
 * its font and property rules are used.
 */
const IMPORT_URL = /^@import\s+(?:url\(\s*)?(?:"([^"]+)"|'([^']+)'|([^\s"');]+))/i;
/** A stylesheet that imports others (a font list, usually) is followed this far, and to this many in all. */
const MAX_IMPORT_DEPTH = 3;
const MAX_IMPORTED_SHEETS = 20;

/** Reads a stylesheet: its text and the address it came from in the end, or null if it can't be had. */
export type LoadStylesheet = (url: string) => Promise<{ css: string; url: string } | null>;

/** Strings, `url()` and escapes are single tokens, so what's in them isn't read as CSS. A string ends at a line break, as in browsers. */
const CSS_TOKEN = /"(?:\\[\s\S]|[^"\\\n])*"?|'(?:\\[\s\S]|[^'\\\n])*'?|url\(\s*(?!["'\s])(?:\\[\s\S]|[^)\\])*\)?|\/\*[\s\S]*?(?:\*\/|$)|\\[\s\S]|[{};]/gi;

function cssRules(css: string): { prelude: string; body?: string }[] {
  const rules: { prelude: string; body?: string }[] = [];
  let depth = 0;
  let start = 0;
  let open = 0;
  for (const { 0: token, index } of css.matchAll(CSS_TOKEN)) {
    if (token === '{') {
      if (depth++ === 0) open = index;
    } else if (token === '}') {
      if (depth > 0 && --depth > 0) continue;
      if (open >= start) rules.push({ prelude: css.slice(start, open).trim(), body: css.slice(open + 1, index).trim() });
      start = index + 1;
    } else if (token === ';' && depth === 0) {
      rules.push({ prelude: css.slice(start, index).trim() });
      start = index + 1;
    }
  }
  return rules;
}

function httpUrl(ref: string, base?: string): string | null {
  try {
    const url = new URL(ref, base);
    return /^https?:$/.test(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

/** The font and property rules in a stylesheet, and the stylesheets it imports; URLs are made absolute against `base`. */
function pageRules(css: string, base?: string): { imports: string[]; rules: string[] } {
  const imports: string[] = [];
  const keep = (text: string): string[] =>
    cssRules(text).flatMap(({ prelude, body }) => {
      const name = /^@([\w-]+)/.exec(prelude)?.[1]?.toLowerCase();
      if (body === undefined) {
        const ref = name === 'import' ? IMPORT_URL.exec(prelude) : null;
        const url = ref && httpUrl(ref[1] ?? ref[2] ?? ref[3]!, base);
        if (url) imports.push(url);
        return [];
      }
      if (name === 'font-face' || name === 'property') {
        const absolute = body.replace(/url\(\s*(["']?)([^"')]+)\1\s*\)/gi, (all, _quote, ref: string) => {
          const url = httpUrl(ref.trim(), base);
          return url ? `url("${url}")` : all;
        });
        return [`${prelude} { ${absolute} }`];
      }
      if (name === 'layer') return keep(body);
      if (name !== 'media' && name !== 'supports') return [];
      const inner = keep(body);
      return inner.length ? [`${prelude} { ${inner.join(' ')} }`] : [];
    });
  const rules = keep(css.replace(CSS_TOKEN, (token) => (token.startsWith('/*') ? ' ' : token)));
  return { imports, rules };
}

/** Google's stylesheets hold only font faces, picked for the browser that asks: they stay linked. */
const isFontService = (url: string) => new URL(url).host === 'fonts.googleapis.com';

/** The font and property rules of every stylesheet `chunks` import, by URL. One that can't be read is left out. */
export async function loadStorybookFonts(chunks: Iterable<string | undefined>, load: LoadStylesheet): Promise<Map<string, string>> {
  const urls = new Set([...chunks].flatMap((chunk) => (chunk ? pageRules(chunk).imports : [])));
  let left = MAX_IMPORTED_SHEETS;
  const read = async (url: string, depth: number): Promise<string | null> => {
    if (left-- <= 0) return null;
    const sheet = await load(url).catch(() => null);
    if (!sheet) return null;
    const { imports, rules } = pageRules(sheet.css, sheet.url);
    const nested = depth < MAX_IMPORT_DEPTH ? await Promise.all(imports.map((u) => read(u, depth + 1))) : [];
    return [...nested, ...rules].filter(Boolean).join('\n');
  };
  const found = await Promise.all([...urls].filter((url) => !isFontService(url)).map(async (url) => [url, await read(url, 1)] as const));
  return new Map(found.filter((entry): entry is [string, string] => entry[1] !== null));
}

/** The page's CSS for captured components, each rule once: `fonts` (from `loadStorybookFonts`) stands in for the stylesheets they import. */
export function storybookPageCss(chunks: Iterable<string | undefined>, fonts: ReadonlyMap<string, string> = new Map()): string {
  const links = new Set<string>();
  const rules = new Set<string>();
  for (const chunk of chunks) {
    if (!chunk) continue;
    const page = pageRules(chunk);
    for (const url of page.imports) {
      if (isFontService(url)) links.add(`@import url("${url}");`);
      else rules.add(fonts.get(url) ?? `/* Fonts left out, this stylesheet couldn't be read: ${url.replaceAll('*/', '*%2F')} */`);
    }
    for (const rule of page.rules) rules.add(rule);
  }
  return sanitizeStorybookCss([...links, ...rules].filter(Boolean).join('\n'));
}

/** Normalizes a Storybook base URL (trims whitespace and trailing slashes). */
export function normalizeStorybookUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

/** Why `raw` isn't a valid Storybook server URL, or null. */
export function storybookUrlIssue(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return 'Storybook URL cannot be empty';
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return `Invalid Storybook URL "${trimmed}" (expected http://localhost:6006)`;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return 'Storybook URL must start with http:// or https://';
  }
  return null;
}

function isArgValue(value: unknown): value is StorybookArgValue {
  if (value === null || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'string') return value.length <= MAX_ARG_STRING;
  return false;
}

function snapshotIssues(snapshot: unknown): string[] {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
    return ['storybook.snapshot must be { src, width, height }'];
  }
  const s = snapshot as Record<string, unknown>;
  const issues: string[] = [];
  if (typeof s.src !== 'string') issues.push('storybook.snapshot.src must be an asset:<sha256>.png reference');
  else {
    const err = imageSrcIssue(s.src);
    if (err) issues.push(`storybook.snapshot.src: ${err}`);
  }
  if (typeof s.width !== 'number' || !Number.isFinite(s.width) || s.width <= 0 || s.width > 10_000) {
    issues.push('storybook.snapshot.width must be a positive number');
  }
  if (typeof s.height !== 'number' || !Number.isFinite(s.height) || s.height <= 0 || s.height > 10_000) {
    issues.push('storybook.snapshot.height must be a positive number');
  }
  if (s.html !== undefined && (typeof s.html !== 'string' || s.html.length > MAX_SNAPSHOT_HTML_CHARS)) {
    issues.push(`storybook.snapshot.html must be a string (≤ ${MAX_SNAPSHOT_HTML_CHARS} chars)`);
  }
  if (s.css !== undefined && (typeof s.css !== 'string' || s.css.length > MAX_SNAPSHOT_CSS_CHARS)) {
    issues.push(`storybook.snapshot.css must be a string (≤ ${MAX_SNAPSHOT_CSS_CHARS} chars)`);
  }
  if (s.globalCss !== undefined && (typeof s.globalCss !== 'string' || s.globalCss.length > MAX_SNAPSHOT_CSS_CHARS)) {
    issues.push(`storybook.snapshot.globalCss must be a string (≤ ${MAX_SNAPSHOT_CSS_CHARS} chars)`);
  }
  if (s.slots !== undefined) {
    if (!Array.isArray(s.slots) || s.slots.length > MAX_SLOTS) {
      issues.push(`storybook.snapshot.slots must be an array of at most ${MAX_SLOTS} slot names`);
    } else {
      for (const slot of s.slots) {
        if (typeof slot !== 'string' || !PROP_NAME.test(slot)) {
          issues.push(`Invalid storybook slot name "${String(slot)}" (must be camelCase, e.g. "children", "footer")`);
        }
      }
    }
  }
  return issues;
}

function cleanSnapshot(s: StorybookSnapshot): StorybookSnapshot {
  const html = typeof s.html === 'string' && s.html.trim() ? sanitizeStorybookHtml(s.html) : undefined;
  const css = typeof s.css === 'string' && s.css.trim() ? sanitizeStorybookCss(s.css) : undefined;
  const globalCss = typeof s.globalCss === 'string' && s.globalCss.trim() ? sanitizeStorybookCss(s.globalCss) : undefined;
  const slots = Array.isArray(s.slots)
    ? [...new Set(s.slots.filter((name): name is string => typeof name === 'string' && PROP_NAME.test(name)))].slice(0, MAX_SLOTS)
    : [];
  return {
    src: s.src,
    width: Math.round(s.width),
    height: Math.round(s.height),
    ...(html && css ? { html, css } : {}),
    ...(html && css && globalCss ? { globalCss } : {}),
    ...(html && css && slots.length > 0 ? { slots } : {}),
  };
}

/** Validates a Storybook create input or patch; returns error messages (empty when valid). */
export function storybookIssues(input: StorybookInput | StorybookPatch, requireStoryId: boolean): string[] {
  const issues: string[] = [];
  if (requireStoryId || input.storyId !== undefined) {
    if (typeof input.storyId !== 'string' || !STORY_ID.test(input.storyId)) {
      issues.push(`Invalid storybook.storyId "${String(input.storyId ?? '')}" (e.g. "components-button--primary")`);
    }
  }
  if (input.title !== undefined && input.title !== null && (typeof input.title !== 'string' || input.title.length > 200)) {
    issues.push('storybook.title must be a short string');
  }
  if (input.args !== undefined) {
    if (!input.args || typeof input.args !== 'object' || Array.isArray(input.args)) {
      issues.push('storybook.args must be an object mapping prop names to string/number/boolean values');
    } else {
      const entries = Object.entries(input.args);
      if (entries.length > MAX_ARGS) issues.push(`storybook.args can set at most ${MAX_ARGS} props`);
      for (const [key, value] of entries) {
        if (!ARG_KEY.test(key)) issues.push(`Invalid storybook arg name "${key}"`);
        else if (!isArgValue(value)) issues.push(`storybook.args.${key} must be a string (≤ ${MAX_ARG_STRING} chars), finite number, boolean, or null`);
      }
    }
  }
  if (input.snapshot !== undefined && input.snapshot !== null) {
    issues.push(...snapshotIssues(input.snapshot));
  }
  if (input.live !== undefined && typeof input.live !== 'boolean') {
    issues.push('storybook.live must be a boolean');
  }
  return issues;
}

/** Produces a clean stored `StorybookRef` from a validated create input. */
export function cleanStorybookRef(input: StorybookInput): StorybookRef {
  const args: Record<string, StorybookArgValue> = {};
  for (const [k, v] of Object.entries(input.args ?? {})) {
    if (v !== null && v !== undefined && isArgValue(v)) args[k] = v;
  }
  return {
    storyId: input.storyId,
    ...(input.title ? { title: input.title } : {}),
    args,
    ...(input.snapshot ? { snapshot: cleanSnapshot(input.snapshot) } : {}),
    ...(input.live ? { live: true } : {}),
  };
}

/** Merges a `StorybookPatch` into an existing `StorybookRef`. */
export function mergeStorybookRef(current: StorybookRef, patch: StorybookPatch): StorybookRef {
  const storyId = patch.storyId ?? current.storyId;
  // Switching to another story clears old args/snapshot unless the patch supplies new ones.
  const switched = patch.storyId !== undefined && patch.storyId !== current.storyId;
  const args: Record<string, StorybookArgValue> = switched ? {} : { ...current.args };
  if (patch.args) {
    for (const [k, v] of Object.entries(patch.args)) {
      if (v === null) delete args[k];
      else if (isArgValue(v)) args[k] = v;
    }
  }
  const title = patch.title === null ? undefined : patch.title ?? (switched ? undefined : current.title);
  const snapshot =
    patch.snapshot === null
      ? undefined
      : patch.snapshot
        ? cleanSnapshot(patch.snapshot)
        : switched
          ? undefined
          : current.snapshot;
  const live = patch.live !== undefined ? patch.live : current.live;
  return {
    storyId,
    ...(title ? { title } : {}),
    args,
    ...(snapshot ? { snapshot } : {}),
    ...(live ? { live: true } : {}),
  };
}

/**
 * Encodes args into Storybook's `args=` query parameter syntax (`key:val;key2:!true`).
 * Follows Storybook's URL arg encoding so both server Playwright captures and live
 * Interact-mode iframes pass identical prop values.
 */
export function encodeStorybookArgs(args: Readonly<Record<string, StorybookArgValue>> | undefined): string {
  if (!args) return '';
  const parts: string[] = [];
  for (const [key, value] of Object.entries(args)) {
    if (value === undefined) continue;
    let encoded: string;
    if (value === true) encoded = '!true';
    else if (value === false) encoded = '!false';
    else if (value === null) encoded = '!null';
    else if (typeof value === 'number') encoded = String(value);
    else {
      // Storybook uses `;` as pair delimiter and `:` as key/value separator; encode special chars.
      encoded = encodeURIComponent(value).replace(/%20/g, '+');
    }
    parts.push(`${encodeURIComponent(key)}:${encoded}`);
  }
  return parts.join(';');
}

/** Full Storybook `/iframe.html` URL for rendering one story with `args`. */
export function storybookIframeUrl(
  baseUrl: string,
  storyId: string,
  args?: Readonly<Record<string, StorybookArgValue>>,
): string {
  const base = normalizeStorybookUrl(baseUrl);
  const qs = new URLSearchParams({ id: storyId, viewMode: 'story' });
  const encodedArgs = encodeStorybookArgs(args);
  return `${base}/iframe.html?${qs.toString()}${encodedArgs ? `&args=${encodedArgs}` : ''}`;
}
