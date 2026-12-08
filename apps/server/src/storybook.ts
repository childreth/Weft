import {
  assetRef,
  normalizeStorybookUrl,
  storybookIframeUrl,
  storybookUrlIssue,
  type StorybookArgType,
  type StorybookArgValue,
  type StorybookSnapshot,
  type StorybookStoryEntry,
} from '@weft/core';
import type { AssetStore } from './assets';
import type { Renderer } from './render';

/**
 * Server-side bridge to a running Storybook dev server (e.g. `http://localhost:6006`).
 *
 * - Reads `/index.json` (or `/stories.json`) with zero extra Storybook addons required.
 * - Uses Weft's headless Playwright Chromium (`Renderer`) to open `/iframe.html` at 2× DPI,
 *   measure `#storybook-root`, capture a transparent PNG into Weft's `AssetStore`, and extract
 *   `argTypes` + `initialArgs` from Storybook's preview store in the same visit.
 */

export interface StorybookRenderResult {
  snapshot: StorybookSnapshot;
  argTypes: StorybookArgType[];
  initialArgs: Record<string, StorybookArgValue>;
}

interface RawStoryEntry {
  id?: string;
  title?: string;
  name?: string;
  type?: string;
  tags?: string[];
}

interface RawStorybookIndex {
  entries?: Record<string, RawStoryEntry>;
  stories?: Record<string, RawStoryEntry>;
}

const MAX_CACHE = 200;
const HEX_COLOR = /^#[0-9a-f]{3,8}$/i;

/**
 * Runs inside Storybook's `/iframe.html` page to wait for `#storybook-root` to mount,
 * extract its `argTypes` + `initialArgs` (if Storybook's preview store is present),
 * apply transparent/tight layout CSS, and return the component's tight bounding box.
 * Kept as source text (same pattern as `MEASURE_BOXES` in `render.ts`).
 */
/** Shared CSS injected into both 2× snapshot captures and live Interact-mode `/storybook/embed` iframes so Edit and Interact align 1:1. */
export function storybookEmbedCss(opts: { width?: number; fillWidth?: boolean; noScroll?: boolean; bleed?: number } = {}): string {
  const { width, fillWidth, noScroll } = opts;
  const bleed = opts.bleed && Number.isFinite(opts.bleed) && opts.bleed > 0 ? Math.min(32, Math.round(opts.bleed)) : 0;
  return [
    `html, body, html.sb-show-main, body.sb-show-main { background: transparent !important; background-color: transparent !important; margin: 0 !important; padding: 0 !important; min-height: 0 !important;${noScroll ? ' overflow: hidden !important;' : ''} }`,
    '.sb-main-centered, .sb-main-padded, .sb-show-main { display: block !important; padding: 0 !important; margin: 0 !important; min-height: 0 !important; background: transparent !important; }',
    '.sb-preparing-story, .sb-preparing-docs { background: transparent !important; }',
    `#storybook-root, .sb-show-main.sb-main-centered #storybook-root { display: block !important; ${width ? `width: ${Math.round(width)}px !important; ` : noScroll ? 'width: 100% !important; ' : ''}box-sizing: border-box !important; padding: ${bleed}px !important; margin: 0 !important; }`,
    ...(fillWidth
      ? [
          '#storybook-root > * { width: 100% !important; max-width: 100% !important; box-sizing: border-box !important; }',
          '#storybook-root > * > input, #storybook-root > * > button, #storybook-root > * > select, #storybook-root > * > textarea { width: 100% !important; max-width: 100% !important; }',
        ]
      : []),
  ].join(' ');
}

export interface StorybookProxyResponse {
  status: number;
  contentType: string;
  cacheControl: string;
  body: Buffer | string;
}

/** Encodes a Storybook base URL as a URL-safe base64 path segment for `/storybook/embed/<base>/...`. */
export function encodeStorybookProxyBase(rawUrl: string): string {
  return Buffer.from(normalizeStorybookUrl(rawUrl), 'utf8').toString('base64url');
}

/** Decodes a `/storybook/embed/<base>/...` segment back to a validated Storybook base URL. */
export function decodeStorybookProxyBase(encoded: string): string {
  if (!encoded || !/^[A-Za-z0-9_-]+$/.test(encoded)) throw new Error('Invalid Storybook proxy target');
  const decoded = Buffer.from(encoded, 'base64url').toString('utf8');
  const issue = storybookUrlIssue(decoded);
  if (issue) throw new Error(issue);
  return normalizeStorybookUrl(decoded);
}

/** Rewrites root-relative HTML `src`/`href` attributes so root-hosted Storybooks also stay inside the proxy prefix. */
function rewriteEmbedHtmlPaths(html: string, baseUrl: string, proxyPrefix: string): string {
  const basePath = new URL(baseUrl).pathname.replace(/\/+$/, '');
  if (basePath) {
    const escaped = basePath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return html.replace(
      new RegExp(`(\\b(?:src|href)\\s*=\\s*["'])${escaped}/`, 'gi'),
      `$1${proxyPrefix}/`,
    );
  }
  return html.replace(/(\b(?:src|href)\s*=\s*["'])\/(?!\/)/gi, `$1${proxyPrefix}/`);
}

const EXTRACT_AND_MEASURE = `async function ({ storyId, width, fillWidth }) {
  var root = document.getElementById('storybook-root') || document.getElementById('root') || document.body;
  // Wait briefly for React/Vue/Svelte to mount into #storybook-root.
  var deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    var hasContent = root && (root.children.length > 0 || (root.textContent || '').trim().length > 0);
    if (hasContent) break;
    await new Promise(function (r) { setTimeout(r, 40); });
  }
  if (document.fonts && document.fonts.ready) {
    await document.fonts.ready.catch(function () {});
  }

  // Apply transparent background without shrinking block/w-full stories to min-content width.
  var style = document.createElement('style');
  style.textContent =
    'html, body { background: transparent !important; margin: 0 !important; padding: 0 !important; min-height: 0 !important; } ' +
    '.sb-main-centered, .sb-main-padded, .sb-show-main { display: block !important; padding: 0 !important; margin: 0 !important; min-height: 0 !important; } ' +
    '#storybook-root { display: block !important; ' +
    (width ? 'width: ' + Math.round(width) + 'px !important; box-sizing: border-box !important; ' : '') +
    'padding: 0 !important; margin: 0 !important; }' +
    (width && fillWidth
      ? ' #storybook-root > * { width: 100% !important; max-width: 100% !important; box-sizing: border-box !important; }' +
        ' #storybook-root > * > input, #storybook-root > * > button, #storybook-root > * > select, #storybook-root > * > textarea { width: 100% !important; max-width: 100% !important; }'
      : '');
  document.head.appendChild(style);

  var measureKids = function () {
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    var kids = root ? Array.from(root.children) : [];
    for (var i = 0; i < kids.length; i++) {
      var kr = kids[i].getBoundingClientRect();
      if (kr.width > 0 && kr.height > 0) {
        if (kr.left < minX) minX = kr.left;
        if (kr.top < minY) minY = kr.top;
        if (kr.right > maxX) maxX = kr.right;
        if (kr.bottom > maxY) maxY = kr.bottom;
      }
    }
    var rr = root ? root.getBoundingClientRect() : { left: 0, top: 0, width: 160, height: 48 };
    if (!isFinite(minX) || maxX <= minX || maxY <= minY) {
      minX = rr.left;
      minY = rr.top;
      maxX = rr.left + Math.max(1, rr.width);
      maxY = rr.top + Math.max(1, rr.height);
    }
    return { minX: minX, minY: minY, maxX: maxX, maxY: maxY, rootW: rr.width, rootLeft: rr.left };
  };

  await new Promise(function (r) { requestAnimationFrame(function () { requestAnimationFrame(r); }); });
  var m = measureKids();

  // If no explicit width was requested and a fluid block component stretched across the entire
  // 1280px viewport (e.g. a w-full form or input), re-measure at a natural 380px container width.
  if (!width && m.rootW >= 600 && (m.maxX - m.minX) >= m.rootW * 0.92) {
    style.textContent += ' #storybook-root { width: 380px !important; box-sizing: border-box !important; }';
    await new Promise(function (r) { requestAnimationFrame(function () { requestAnimationFrame(r); }); });
    m = measureKids();
  }

  var minX = m.minX, minY = m.minY, maxX = m.maxX, maxY = m.maxY;
  if (width) {
    minX = m.rootLeft;
    maxX = m.rootLeft + Math.max(Math.round(width), maxX - minX);
  }

  // Pull argTypes & initialArgs from Storybook's preview store when available.
  var rawArgTypes = null;
  var rawInitialArgs = null;
  try {
    var preview = window.__STORYBOOK_PREVIEW__;
    var store = preview && (preview.storyStoreValue || preview.storyStore);
    if (store) {
      var story = typeof store.fromId === 'function' ? store.fromId(storyId) : null;
      if (!story && typeof store.loadStory === 'function') {
        story = await store.loadStory({ storyId: storyId }).catch(function () { return null; });
      }
      if (story) {
        rawArgTypes = story.argTypes || null;
        rawInitialArgs = story.initialArgs || story.args || null;
      }
    }
  } catch (_) {}

  // Also check window.__WEFT_STORYBOOK_META__ (lightweight test fixtures).
  if (!rawArgTypes && window.__WEFT_STORYBOOK_META__) {
    rawArgTypes = window.__WEFT_STORYBOOK_META__.argTypes || null;
    rawInitialArgs = window.__WEFT_STORYBOOK_META__.initialArgs || null;
  }

  return {
    box: {
      x: Math.max(0, Math.floor(minX)),
      y: Math.max(0, Math.floor(minY)),
      width: Math.max(1, Math.min(2400, Math.ceil(maxX - minX))),
      height: Math.max(1, Math.min(2400, Math.ceil(maxY - minY))),
    },
    rawArgTypes: rawArgTypes,
    rawInitialArgs: rawInitialArgs,
  };
}`;

function toPrimitive(value: unknown): StorybookArgValue | undefined {
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') return value;
  return undefined;
}

/** Normalizes raw Storybook `argTypes` + `initialArgs` into Weft's Inspector-friendly control schema. */
export function normalizeStoryMeta(
  rawArgTypes: Record<string, Record<string, unknown>> | null | undefined,
  rawInitialArgs: Record<string, unknown> | null | undefined,
): { argTypes: StorybookArgType[]; initialArgs: Record<string, StorybookArgValue> } {
  const initialArgs: Record<string, StorybookArgValue> = {};
  for (const [k, v] of Object.entries(rawInitialArgs ?? {})) {
    const prim = toPrimitive(v);
    if (prim !== undefined) initialArgs[k] = prim;
  }

  const argTypes: StorybookArgType[] = [];
  const seen = new Set<string>();

  for (const [name, raw] of Object.entries(rawArgTypes ?? {})) {
    if (!raw || typeof raw !== 'object') continue;
    const table = raw.table as { disable?: boolean } | undefined;
    if (table?.disable) continue;
    if (raw.action || raw.control === false) continue;
    // Skip event handlers like onClick/onChange unless explicitly given a non-action control.
    if (/^on[A-Z]/.test(name) && !raw.control) continue;

    const ctrlObj = typeof raw.control === 'object' && raw.control !== null ? (raw.control as Record<string, unknown>) : undefined;
    const ctrlType = typeof raw.control === 'string' ? raw.control : typeof ctrlObj?.type === 'string' ? ctrlObj.type : undefined;
    const options = Array.isArray(raw.options)
      ? raw.options.filter((o): o is string | number => typeof o === 'string' || typeof o === 'number')
      : undefined;
    const initVal = initialArgs[name];
    const typeName = typeof (raw.type as { name?: unknown } | undefined)?.name === 'string' ? (raw.type as { name: string }).name : undefined;

    let control: StorybookArgType['control'];
    if (options && options.length > 0 && (!ctrlType || ['select', 'radio', 'inline-radio', 'check', 'inline-check'].includes(ctrlType))) {
      control = 'select';
    } else if (ctrlType === 'boolean' || typeName === 'boolean' || typeof initVal === 'boolean') {
      control = 'boolean';
    } else if (ctrlType === 'number' || ctrlType === 'range' || typeName === 'number' || typeof initVal === 'number') {
      control = 'number';
    } else if (ctrlType === 'color' || (typeof initVal === 'string' && HEX_COLOR.test(initVal))) {
      control = 'color';
    } else if (ctrlType === 'object' || ctrlType === 'file' || typeName === 'function') {
      continue;
    } else {
      control = 'text';
    }

    seen.add(name);
    argTypes.push({
      name,
      ...(typeof raw.description === 'string' && raw.description.trim() ? { description: raw.description.trim() } : {}),
      control,
      ...(control === 'select' && options?.length ? { options } : {}),
      ...(initVal !== undefined ? { defaultValue: initVal } : {}),
      ...(typeof ctrlObj?.min === 'number' ? { min: ctrlObj.min } : {}),
      ...(typeof ctrlObj?.max === 'number' ? { max: ctrlObj.max } : {}),
      ...(typeof ctrlObj?.step === 'number' ? { step: ctrlObj.step } : {}),
    });
  }

  // Include primitive initialArgs that had no explicit argType entry so every simple prop is editable.
  for (const [name, value] of Object.entries(initialArgs)) {
    if (seen.has(name) || /^on[A-Z]/.test(name)) continue;
    const control: StorybookArgType['control'] =
      typeof value === 'boolean'
        ? 'boolean'
        : typeof value === 'number'
          ? 'number'
          : typeof value === 'string' && HEX_COLOR.test(value)
            ? 'color'
            : 'text';
    argTypes.push({ name, control, defaultValue: value });
  }

  return { argTypes, initialArgs };
}

export class StorybookBridge {
  private readonly cache = new Map<string, StorybookRenderResult>();
  private readonly metaCache = new Map<string, { argTypes: StorybookArgType[]; initialArgs: Record<string, StorybookArgValue> }>();

  constructor(
    private readonly renderer: Renderer,
    private readonly assets: AssetStore,
  ) {}

  /** Fetches the story index from `<baseUrl>/index.json` (with `/stories.json` fallback). */
  async fetchIndex(rawUrl: string): Promise<{ url: string; stories: StorybookStoryEntry[] }> {
    const issue = storybookUrlIssue(rawUrl);
    if (issue) throw new Error(issue);
    const url = normalizeStorybookUrl(rawUrl);

    let res: Response | null = null;
    for (const path of ['/index.json', '/stories.json']) {
      try {
        const attempt = await fetch(`${url}${path}`, { signal: AbortSignal.timeout(5000) });
        if (attempt.ok) {
          res = attempt;
          break;
        }
      } catch (err) {
        if (path === '/stories.json') {
          throw new Error(`Could not reach Storybook at ${url}: ${(err as Error).message}`);
        }
      }
    }
    if (!res) throw new Error(`Storybook at ${url} did not return /index.json or /stories.json`);

    const data = (await res.json()) as RawStorybookIndex;
    const rawEntries = data.entries ?? data.stories ?? {};
    const stories: StorybookStoryEntry[] = [];
    for (const [key, entry] of Object.entries(rawEntries)) {
      if (!entry || entry.type === 'docs') continue;
      const id = entry.id ?? key;
      const title = entry.title ?? id;
      const name = entry.name ?? 'Default';
      stories.push({
        id,
        title,
        name,
        ...(Array.isArray(entry.tags) && entry.tags.length ? { tags: entry.tags } : {}),
      });
    }
    stories.sort((a, b) => a.title.localeCompare(b.title) || a.name.localeCompare(b.name));
    return { url, stories };
  }

  /**
   * Renders one story with `args` in headless Chromium at 2× DPI, saves the transparent PNG
   * in `AssetStore`, extracts its `argTypes` + `initialArgs`, and caches the result.
   */
  async renderStory(
    rawUrl: string,
    storyId: string,
    opts: { args?: Record<string, StorybookArgValue>; width?: number; fillWidth?: boolean; force?: boolean } = {},
  ): Promise<StorybookRenderResult> {
    const issue = storybookUrlIssue(rawUrl);
    if (issue) throw new Error(issue);
    const url = normalizeStorybookUrl(rawUrl);
    const width = opts.width && Number.isFinite(opts.width) && opts.width > 0 ? Math.round(opts.width) : undefined;
    const fillWidth = Boolean(opts.fillWidth && width);
    const sortedArgs = Object.fromEntries(
      Object.entries(opts.args ?? {})
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => a.localeCompare(b)),
    );
    const cacheKey = `${url}|${storyId}|${width ?? 'auto'}|${fillWidth ? 'fill' : 'fit'}|${JSON.stringify(sortedArgs)}`;
    if (!opts.force && this.cache.has(cacheKey)) {
      return this.cache.get(cacheKey)!;
    }

    const iframeUrl = storybookIframeUrl(url, storyId, sortedArgs);
    const { context, page } = await this.renderer.openUrl(iframeUrl, {
      width: Math.max(width ?? 1280, 640),
      height: 900,
      scale: 2,
    });
    try {
      const measured = (await page.evaluate(`(${EXTRACT_AND_MEASURE})(${JSON.stringify({ storyId, width, fillWidth })})`)) as {
        box: { x: number; y: number; width: number; height: number };
        rawArgTypes: Record<string, Record<string, unknown>> | null;
        rawInitialArgs: Record<string, unknown> | null;
      };
      const png = await page.screenshot({
        clip: measured.box,
        omitBackground: true,
        type: 'png',
      });
      const stored = this.assets.put(png);
      const snapshot: StorybookSnapshot = {
        src: assetRef(stored.name),
        width: measured.box.width,
        height: measured.box.height,
      };
      const meta = normalizeStoryMeta(measured.rawArgTypes, measured.rawInitialArgs);
      const result: StorybookRenderResult = { snapshot, ...meta };

      const metaKey = `${url}|${storyId}`;
      if (meta.argTypes.length > 0 || !this.metaCache.has(metaKey)) {
        this.metaCache.set(metaKey, meta);
      }
      if (this.cache.size >= MAX_CACHE) {
        const first = this.cache.keys().next().value;
        if (first) this.cache.delete(first);
      }
      this.cache.set(cacheKey, result);
      return result;
    } finally {
      await context.close();
    }
  }

  /** Returns `argTypes` + `initialArgs` for a story (using cached metadata or capturing once). */
  async inspectStory(rawUrl: string, storyId: string): Promise<StorybookRenderResult> {
    return this.renderStory(rawUrl, storyId);
  }

  /**
   * Same-origin proxy for Interact-mode Storybook iframes (`/storybook/embed/<base64url>/<subpath>`).
   *
   * Keeping `iframe.html`, `index.json`, and all relative JS/CSS/font chunks on Weft's own origin:
   * - avoids cross-origin `history.replaceState` SecurityErrors from `<base href>` in Storybook 8–11,
   * - works even when the upstream Storybook does not send CORS headers or sets `X-Frame-Options`, and
   * - injects `storybookEmbedCss` into `iframe.html` so components have transparent backgrounds,
   *   zero padding shift, exact `fillWidth` sizing, and no inner scrollbars.
   */
  async proxyEmbed(encodedBase: string, rawSubpath: string, rawSearch: string): Promise<StorybookProxyResponse> {
    const base = decodeStorybookProxyBase(encodedBase);
    const subpath = rawSubpath.replace(/^\/+/, '') || 'iframe.html';
    if (subpath.split('/').some((seg) => seg === '..' || seg === '.')) {
      throw new Error('Invalid Storybook asset path');
    }

    const parts = rawSearch ? rawSearch.split('&').filter(Boolean) : [];
    const fillWidth = parts.some((p) => p === 'weft_fill=1');
    const bleedPart = parts.find((p) => p.startsWith('weft_bleed='));
    const bleed = bleedPart ? Number(bleedPart.slice('weft_bleed='.length)) : 0;
    const upstreamParts = parts.filter((p) => !p.startsWith('weft_fill=') && !p.startsWith('weft_bleed='));
    const upstreamQuery = upstreamParts.length ? `?${upstreamParts.join('&')}` : '';
    const target = `${base}/${subpath}${upstreamQuery}`;

    const res = await fetch(target, { signal: AbortSignal.timeout(10000) });
    const contentType = res.headers.get('content-type') || 'application/octet-stream';

    if (subpath === 'iframe.html' && res.ok) {
      let html = await res.text();
      html = rewriteEmbedHtmlPaths(html, base, `/storybook/embed/${encodedBase}`);
      const styleTag = `<style data-weft-embed>${storybookEmbedCss({ fillWidth, noScroll: true, bleed })}</style>`;
      if (/<\/head>/i.test(html)) {
        html = html.replace(/<\/head>/i, `${styleTag}\n</head>`);
      } else {
        html = `${html}\n${styleTag}`;
      }
      return {
        status: res.status,
        contentType: 'text/html; charset=utf-8',
        cacheControl: 'no-cache',
        body: html,
      };
    }

    const body = Buffer.from(await res.arrayBuffer());
    const isDynamic = subpath === 'index.json' || subpath === 'stories.json' || contentType.includes('text/html');
    return {
      status: res.status,
      contentType,
      cacheControl: isDynamic ? 'no-cache' : (res.headers.get('cache-control') || 'public, max-age=300'),
      body,
    };
  }
}
