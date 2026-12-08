import {
  assetRef,
  MAX_SNAPSHOT_CSS_CHARS,
  MAX_SNAPSHOT_HTML_CHARS,
  mergeStorybookGlobalCss,
  normalizeStorybookUrl,
  sanitizeStorybookCss,
  sanitizeStorybookHtml,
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
  style.setAttribute('data-weft-measure', '1');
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

  // Extract sanitized HTML + matched Shadow DOM CSS + hoisted global CSS (@import/@font-face/@property).
  var domSnapshot = null;
  try {
    if (root) {
      var clone = root.cloneNode(true);
      clone.querySelectorAll('script, noscript, iframe, object, embed').forEach(function (el) { el.remove(); });
      var origFields = root.querySelectorAll('input, textarea, select');
      var cloneFields = clone.querySelectorAll('input, textarea, select');
      for (var fi = 0; fi < origFields.length && fi < cloneFields.length; fi++) {
        var of = origFields[fi], cf = cloneFields[fi];
        if (of.tagName === 'INPUT') {
          if (of.type === 'checkbox' || of.type === 'radio') {
            if (of.checked) cf.setAttribute('checked', ''); else cf.removeAttribute('checked');
          } else if (of.value) {
            cf.setAttribute('value', of.value);
          }
        } else if (of.tagName === 'TEXTAREA') {
          cf.textContent = of.value;
        } else if (of.tagName === 'SELECT') {
          var oOpts = of.querySelectorAll('option');
          var cOpts = cf.querySelectorAll('option');
          for (var oi = 0; oi < oOpts.length && oi < cOpts.length; oi++) {
            if (oOpts[oi].selected) cOpts[oi].setAttribute('selected', ''); else cOpts[oi].removeAttribute('selected');
          }
        }
      }
      clone.querySelectorAll('*').forEach(function (el) {
        for (var ai = el.attributes.length - 1; ai >= 0; ai--) {
          var attr = el.attributes[ai];
          var an = attr.name.toLowerCase();
          if (an.indexOf('on') === 0) { el.removeAttribute(attr.name); continue; }
          if ((an === 'href' || an === 'src' || an === 'action' || an === 'formaction') && /^\\s*javascript:/i.test(attr.value)) {
            el.removeAttribute(attr.name); continue;
          }
          if ((an === 'src' || an === 'href') && attr.value && !/^(?:data:|https?:|#|mailto:|tel:|blob:)/i.test(attr.value)) {
            try { el.setAttribute(attr.name, new URL(attr.value, location.href).href); } catch (_) {}
          }
        }
      });
      var snapHtml = clone.innerHTML.trim();

      var elements = [root].concat(Array.from(root.querySelectorAll('*')));
      var stripPseudos = function (sel) {
        return sel
          .replace(/::[a-zA-Z-]+(?:\\([^)]*\\))?/g, '')
          .replace(/:(?:focus-visible|focus-within|focus|hover|active|visited|target|enabled|disabled|checked|indeterminate|placeholder-shown|autofill|read-only|read-write|required|optional|user-valid|user-invalid|valid|invalid|in-range|out-of-range|popover-open|open|modal)(?![a-zA-Z0-9_-])/g, '')
          .trim();
      };
      var isRootSel = function (sel) { return /^(?::root|:host|html|body)(?:[\\s.,#\\[:]|$)/.test(sel.trim()); };
      var isSbChrome = function (sel) { return /\\.sb-(?:wrapper|preparing|nopreview|errordisplay|loader|previewBlock|argstableBlock|heading|main-)/.test(sel); };
      var remapRoot = function (sel) {
        return sel.replace(/(^|[\\s,+~>])(?::root|html|body)(?=$|[\\s.,#\\[:>+~])/g, '$1:host');
      };
      var splitSels = function (selectorText) {
        var parts = [], depth = 0, cur = '';
        for (var si = 0; si < selectorText.length; si++) {
          var ch = selectorText[si];
          if (ch === '(' || ch === '[') depth++;
          else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
          if (ch === ',' && depth === 0) { parts.push(cur.trim()); cur = ''; }
          else cur += ch;
        }
        if (cur.trim()) parts.push(cur.trim());
        return parts;
      };
      var selMatches = function (sel) {
        var s = sel.trim();
        if (!s || isSbChrome(s)) return false;
        if (isRootSel(s)) return true;
        var stripped = stripPseudos(s);
        if (!stripped) return true;
        try {
          for (var ei = 0; ei < elements.length; ei++) {
            if (elements[ei].matches && elements[ei].matches(stripped)) return true;
          }
        } catch (_) {
          var simplified = stripped.replace(/:[a-zA-Z-]+\\([^()]*\\)/g, '').replace(/:[a-zA-Z-]+/g, '').trim();
          if (!simplified) return false;
          try {
            for (var ej = 0; ej < elements.length; ej++) {
              if (elements[ej].matches && elements[ej].matches(simplified)) return true;
            }
          } catch (_) { return false; }
        }
        return false;
      };
      var resolveUrls = function (cssText, baseHref) {
        if (!baseHref || cssText.indexOf('url(') === -1) return cssText;
        return cssText.replace(/url\\(\\s*(['"]?)([^)'"]+)\\1\\s*\\)/g, function (full, q, u) {
          if (!u || /^(?:data:|https?:|#|blob:)/i.test(u)) return full;
          try { return 'url("' + new URL(u, baseHref).href + '")'; } catch (_) { return full; }
        });
      };

      var scopedParts = [];
      var globalParts = [];
      var usedKeyframes = new Set();
      var allKeyframes = new Map();

      var walkRules = function (rules, baseHref) {
        var out = [];
        for (var ri = 0; ri < rules.length; ri++) {
          var r = rules[ri];
          if (r.type === 1) {
            var sels = splitSels(r.selectorText || '');
            var kept = [];
            for (var sj = 0; sj < sels.length; sj++) {
              if (selMatches(sels[sj])) kept.push(remapRoot(sels[sj]));
            }
            if (kept.length > 0 && r.style && r.style.cssText) {
              var anim = r.style.animationName || r.style.animation;
              if (anim) anim.split(/[\\s,]+/).forEach(function (tok) { if (tok) usedKeyframes.add(tok); });
              out.push(kept.join(', ') + ' { ' + resolveUrls(r.style.cssText, baseHref) + ' }');
            }
          } else if (r.type === 5) {
            var ff = resolveUrls(r.cssText, baseHref);
            if (ff.indexOf('sb-common-assets/nunito-sans') === -1) globalParts.push(ff);
          } else if (r.type === 7) {
            allKeyframes.set(r.name, r.cssText);
          } else if (r.cssText && r.cssText.trimStart().indexOf('@property ') === 0) {
            globalParts.push(r.cssText);
          } else if (r.cssRules && r.cssRules.length > 0) {
            var inner = walkRules(r.cssRules, baseHref);
            if (inner.length > 0) {
              var header = r.cssText.slice(0, r.cssText.indexOf('{')).trim();
              out.push(header + ' { ' + inner.join(' ') + ' }');
            }
          } else if (r.cssText && r.cssText.trimStart().indexOf('@layer ') === 0) {
            out.push(r.cssText);
          }
        }
        return out;
      };

      for (var shi = 0; shi < document.styleSheets.length; shi++) {
        var sheet = document.styleSheets[shi];
        var owner = sheet.ownerNode;
        if (owner && owner.getAttribute && owner.getAttribute('data-weft-measure') === '1') continue;
        try {
          if (!sheet.cssRules) continue;
          var baseHref = sheet.href || location.href;
          var rulesOut = walkRules(sheet.cssRules, baseHref);
          if (rulesOut.length > 0) scopedParts.push(rulesOut.join('\\n'));
        } catch (_) {
          if (sheet.href) globalParts.push('@import url("' + sheet.href + '");');
        }
      }

      allKeyframes.forEach(function (cssText, name) {
        if (usedKeyframes.has(name)) scopedParts.push(cssText);
      });

      var bodyCS = getComputedStyle(document.body);
      var htmlCS = getComputedStyle(document.documentElement);
      var scheme = htmlCS.colorScheme && htmlCS.colorScheme !== 'normal' ? htmlCS.colorScheme : 'light';
      var hostStart = ':host { ' +
        'all: initial; ' +
        'display: block; ' +
        'color-scheme: ' + scheme + '; ' +
        'font-family: ' + bodyCS.fontFamily + '; ' +
        'font-size: ' + htmlCS.fontSize + '; ' +
        'line-height: ' + bodyCS.lineHeight + '; ' +
        'color: ' + bodyCS.color + '; ' +
        '-webkit-font-smoothing: antialiased; ' +
        'box-sizing: border-box; ' +
      '}';
      var hostEnd = ':host { background: transparent !important; background-color: transparent !important; margin: 0 !important; padding: 0 !important; min-height: 0 !important; }';

      if (snapHtml) {
        domSnapshot = {
          html: snapHtml,
          css: hostStart + '\\n' + scopedParts.join('\\n') + '\\n' + hostEnd,
          globalCss: globalParts.join('\\n'),
        };
      }
    }
  } catch (_) {}

  return {
    box: {
      x: Math.max(0, Math.floor(minX)),
      y: Math.max(0, Math.floor(minY)),
      width: Math.max(1, Math.min(2400, Math.ceil(maxX - minX))),
      height: Math.max(1, Math.min(2400, Math.ceil(maxY - minY))),
    },
    rawArgTypes: rawArgTypes,
    rawInitialArgs: rawInitialArgs,
    domSnapshot: domSnapshot,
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
        domSnapshot: { html: string; css: string; globalCss: string } | null;
      };
      const png = await page.screenshot({
        clip: measured.box,
        omitBackground: true,
        type: 'png',
      });
      const stored = this.assets.put(png);
      const cleanHtml = measured.domSnapshot?.html ? sanitizeStorybookHtml(measured.domSnapshot.html) : undefined;
      const cleanCss = measured.domSnapshot?.css ? sanitizeStorybookCss(measured.domSnapshot.css) : undefined;
      const cleanGlobalCss = measured.domSnapshot?.globalCss
        ? mergeStorybookGlobalCss([measured.domSnapshot.globalCss])
        : undefined;
      const includeDom =
        Boolean(cleanHtml && cleanCss) &&
        cleanHtml!.length <= MAX_SNAPSHOT_HTML_CHARS &&
        cleanCss!.length <= MAX_SNAPSHOT_CSS_CHARS &&
        (!cleanGlobalCss || cleanGlobalCss.length <= MAX_SNAPSHOT_CSS_CHARS);
      const snapshot: StorybookSnapshot = {
        src: assetRef(stored.name),
        width: measured.box.width,
        height: measured.box.height,
        ...(includeDom ? { html: cleanHtml, css: cleanCss } : {}),
        ...(includeDom && cleanGlobalCss ? { globalCss: cleanGlobalCss } : {}),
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
