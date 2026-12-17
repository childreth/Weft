import {
  assetRef,
  MAX_SNAPSHOT_CSS_CHARS,
  MAX_SNAPSHOT_HTML_CHARS,
  mergeStorybookGlobalCss,
  normalizeStorybookUrl,
  PROP_NAME,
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

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const prev = new Array<number>(b.length + 1);
  const curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j]! + 1, curr[j - 1]! + 1, prev[j - 1]! + cost);
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j]!;
  }
  return prev[b.length]!;
}

/** Finds the closest matching Storybook story IDs when an exact storyId is not found. */
export function suggestStoryIds(
  queryId: string,
  stories: readonly Pick<StorybookStoryEntry, 'id'>[],
  limit = 3,
): string[] {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const qNorm = norm(queryId);
  const qPrefix = norm(queryId.split('--')[0] ?? queryId);
  if (!qNorm) return [];
  const scored = stories
    .map((s) => {
      const sNorm = norm(s.id);
      const sPrefix = norm(s.id.split('--')[0] ?? s.id);
      const fullDist = levenshtein(qNorm, sNorm);
      const prefixDist = levenshtein(qPrefix, sPrefix);
      const samePrefix = sPrefix === qPrefix ? -10 : 0;
      const contains = sNorm.includes(qPrefix) || qNorm.includes(sPrefix) ? -3 : 0;
      return { id: s.id, score: fullDist + prefixDist * 0.5 + samePrefix + contains, fullDist, prefixDist };
    })
    .filter((x) => x.fullDist <= Math.max(5, Math.floor(qNorm.length * 0.35)) || x.prefixDist <= Math.max(2, Math.floor(qPrefix.length * 0.25)))
    .sort((a, b) => a.score - b.score || a.id.localeCompare(b.id));
  const best = scored[0];
  const filtered = best && best.fullDist <= 2 ? scored.filter((x) => x.fullDist <= 4 || x.prefixDist === 0) : scored;
  return filtered.slice(0, limit).map((x) => x.id);
}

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

  // Wait for custom elements (Lit / Carbon / Shoelace / FAST) inside #storybook-root to upgrade and finish rendering.
  var waitCustomElements = async function () {
    if (!root) return;
    var seen = new Set();
    var walkCE = function (container) {
      var all = container.querySelectorAll ? container.querySelectorAll('*') : [];
      for (var i = 0; i < all.length; i++) {
        var el = all[i];
        if (el.tagName && el.tagName.indexOf('-') !== -1) seen.add(el);
        if (el.shadowRoot) walkCE(el.shadowRoot);
      }
    };
    walkCE(root);
    var tasks = [];
    seen.forEach(function (el) {
      var tag = el.tagName.toLowerCase();
      if (window.customElements && window.customElements.whenDefined) {
        tasks.push(Promise.race([window.customElements.whenDefined(tag), new Promise(function (r) { setTimeout(r, 1500); })]).catch(function () {}));
      }
      if (el.updateComplete && typeof el.updateComplete.then === 'function') {
        tasks.push(Promise.race([el.updateComplete, new Promise(function (r) { setTimeout(r, 1500); })]).catch(function () {}));
      }
    });
    if (tasks.length) await Promise.all(tasks);
  };

  // Wait for React/Vue/Svelte/Lit to mount and paint a non-zero height into #storybook-root.
  var deadline = Date.now() + 8000;
  var contentSince = 0;
  while (Date.now() < deadline) {
    if (document.body.classList.contains('sb-show-errordisplay') || document.body.classList.contains('sb-show-nopreview')) {
      var errMsg = (document.getElementById('error-message') && document.getElementById('error-message').textContent || '').trim();
      return { storyError: errMsg || ('Story "' + storyId + '" failed to render in Storybook') };
    }
    var hasContent = root && (root.children.length > 0 || (root.textContent || '').trim().length > 0);
    if (hasContent) {
      if (!contentSince) contentSince = Date.now();
      await waitCustomElements();
      var rr0 = root.getBoundingClientRect();
      if (rr0.height > 2 || Date.now() - contentSince > 1500) break;
    }
    await new Promise(function (r) { setTimeout(r, 50); });
  }
  if (document.body.classList.contains('sb-show-errordisplay') || document.body.classList.contains('sb-show-nopreview')) {
    var errMsg2 = (document.getElementById('error-message') && document.getElementById('error-message').textContent || '').trim();
    return { storyError: errMsg2 || ('Story "' + storyId + '" failed to render in Storybook') };
  }
  await waitCustomElements();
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
    // Unwrap Storybook's @storybook/web-components #root-inner wrapper so intrinsic widths measure the component itself.
    var target = (root && root.children.length === 1 && root.firstElementChild.id === 'root-inner')
      ? root.firstElementChild
      : root;
    var kids = target ? Array.from(target.children) : [];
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

  // Extract sanitized HTML (including nested Web Component Shadow DOM + adoptedStyleSheets),
  // matched active-theme CSS (with unused custom properties pruned), and hoisted global CSS.
  var domSnapshot = null;
  try {
    if (root) {
      var resolveUrls = function (cssText, baseHref) {
        if (!baseHref || cssText.indexOf('url(') === -1) return cssText;
        return cssText.replace(/url\\(\\s*(['"]?)([^)'"]+)\\1\\s*\\)/g, function (full, q, u) {
          if (!u || /^(?:data:|https?:|#|blob:)/i.test(u)) return full;
          try { return 'url("' + new URL(u, baseHref).href + '")'; } catch (_) { return full; }
        });
      };
      var escHtml = function (s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); };
      var escAttr = function (s) { return escHtml(s).replace(/"/g, '&quot;'); };
      var stripPseudos = function (sel) {
        return sel
          .replace(/::[a-zA-Z-]+(?:\\([^)]*\\))?/g, '')
          .replace(/:(?:focus-visible|focus-within|focus|hover|active|visited|target|enabled|disabled|checked|indeterminate|placeholder-shown|autofill|read-only|read-write|required|optional|user-valid|user-invalid|valid|invalid|in-range|out-of-range|popover-open|open|modal)(?![a-zA-Z0-9_-])/g, '')
          .trim();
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
      // Prunes a Web Component's shadowRoot.adoptedStyleSheets to only rules matching the host or its shadow subtree.
      var pruneShadowRules = function (rules, hostEl, srEls, baseHref) {
        var out = [];
        var matchShadowSel = function (rawSel) {
          var s = rawSel.trim();
          if (!s) return false;
          if (s.indexOf('::slotted') !== -1) return true;
          if (s.indexOf(':host') === 0) {
            var hostFn = /^:host\\(([^)]*)\\)/.exec(s);
            if (!hostFn) return true;
            var hostCond = stripPseudos(hostFn[1]);
            if (!hostCond) return true;
            try { return hostEl.matches(hostCond); } catch (_) { return true; }
          }
          var stripped = stripPseudos(s);
          if (!stripped) return true;
          try {
            for (var k = 0; k < srEls.length; k++) {
              if (srEls[k].matches && srEls[k].matches(stripped)) return true;
            }
          } catch (_) {
            var simple = stripped.replace(/:[a-zA-Z-]+\\([^()]*\\)/g, '').replace(/:[a-zA-Z-]+/g, '').trim();
            if (!simple) return false;
            try {
              for (var k2 = 0; k2 < srEls.length; k2++) {
                if (srEls[k2].matches && srEls[k2].matches(simple)) return true;
              }
            } catch (_) { return false; }
          }
          return false;
        };
        for (var ri = 0; ri < rules.length; ri++) {
          var r = rules[ri];
          if (r.type === 1) {
            var sels = splitSels(r.selectorText || '');
            var kept = [];
            for (var sj = 0; sj < sels.length; sj++) {
              if (matchShadowSel(sels[sj])) kept.push(sels[sj]);
            }
            if (kept.length > 0 && r.style && r.style.cssText) {
              out.push(kept.join(', ') + ' { ' + resolveUrls(r.style.cssText, baseHref) + ' }');
            }
          } else if (r.type === 7) {
            out.push(r.cssText);
          } else if (r.cssRules && r.cssRules.length > 0) {
            var inner = pruneShadowRules(r.cssRules, hostEl, srEls, baseHref);
            if (inner.length > 0) {
              var header = r.cssText.slice(0, r.cssText.indexOf('{')).trim();
              out.push(header + ' { ' + inner.join(' ') + ' }');
            }
          }
        }
        return out;
      };
      var VOID_HTML = { area:1, base:1, br:1, col:1, embed:1, hr:1, img:1, input:1, link:1, meta:1, param:1, source:1, track:1, wbr:1 };
      var SKIP_TAGS = { SCRIPT:1, NOSCRIPT:1, IFRAME:1, OBJECT:1, EMBED:1 };
      var nestedShadowCss = [];
      var inlineStyleTexts = [];

      // Slot detection (3 priorities):
      // 1. Explicit data-weft-slot="<name>" attributes
      // 2. Container Web Component Shadow DOM <slot> / <slot name="...">
      // 3. Shadcn/Radix data-slot container regions (card-content, dialog-content, card-footer, ...)
      var toSlotName = function (raw) {
        var trimmed = (raw || '').trim();
        if (!trimmed) return 'children';
        var words = trimmed.split(/[^a-zA-Z0-9]+/).filter(Boolean);
        if (!words.length) return 'children';
        var joined = words.map(function (w) {
          var s = w === w.toUpperCase() ? w.toLowerCase() : w;
          return s.charAt(0).toUpperCase() + s.slice(1);
        }).join('');
        var camel = joined.charAt(0).toLowerCase() + joined.slice(1);
        return /^[a-z][a-zA-Z0-9]{0,39}$/.test(camel) ? camel : 'children';
      };
      var slotMap = new Map();
      var detectedSlots = [];
      var claimedEls = [];
      var isUnderClaimed = function (el) {
        for (var ci = 0; ci < claimedEls.length; ci++) {
          if (claimedEls[ci] === el || claimedEls[ci].contains(el)) return true;
        }
        return false;
      };
      var claimElementSlot = function (el, name) {
        if (!el || isUnderClaimed(el) || detectedSlots.indexOf(name) !== -1 || detectedSlots.length >= 16) return;
        slotMap.set(el, { kind: 'element', name: name });
        detectedSlots.push(name);
        claimedEls.push(el);
      };

      // Priority 1: Explicit data-weft-slot markers.
      var explicitSlotEls = root.querySelectorAll('[data-weft-slot]');
      for (var exi = 0; exi < explicitSlotEls.length; exi++) {
        var exEl = explicitSlotEls[exi];
        claimElementSlot(exEl, toSlotName(exEl.getAttribute('data-weft-slot')));
      }

      // Priority 2: Native Shadow DOM <slot> on container Web Components (Carbon, Shoelace, Lit, FAST).
      if (detectedSlots.length === 0) {
        var NON_CONTAINER_CE = /(?:button|link|tag|badge|chip|icon|spinner|loading|skeleton|divider|progress|checkbox|radio|toggle|switch|slider|input|textarea|select|date-picker|search|tooltip|breadcrumb-item|tab)$/i;
        var allLight = Array.from(root.querySelectorAll('*'));
        for (var lci = 0; lci < allLight.length; lci++) {
          var ce = allLight[lci];
          if (!ce.tagName || ce.tagName.indexOf('-') === -1 || !ce.shadowRoot || isUnderClaimed(ce)) continue;
          if (NON_CONTAINER_CE.test(ce.tagName)) continue;
          var srSlots = Array.from(ce.shadowRoot.querySelectorAll('slot'));
          if (srSlots.length === 0) continue;
          var hostSlots = [];
          for (var sli = 0; sli < srSlots.length; sli++) {
            var rawSName = (srSlots[sli].getAttribute('name') || '').trim();
            var weftSName = rawSName ? toSlotName(rawSName) : 'children';
            if (detectedSlots.indexOf(weftSName) !== -1 || detectedSlots.length >= 16) continue;
            hostSlots.push({ rawName: rawSName, weftName: weftSName });
            detectedSlots.push(weftSName);
          }
          if (hostSlots.length > 0) {
            slotMap.set(ce, { kind: 'host', slots: hostSlots });
            claimedEls.push(ce);
          }
        }
      }

      // Priority 3: Shadcn / Radix data-slot container regions.
      if (detectedSlots.length === 0) {
        var DATA_SLOT_CONTENT = {
          'card-content': 'children',
          'dialog-content': 'children',
          'sheet-content': 'children',
          'drawer-content': 'children',
          'popover-content': 'children',
          'accordion-content': 'children',
          'tabs-content': 'children',
          'collapsible-content': 'children',
          'hover-card-content': 'children',
          'alert-description': 'children',
          'content': 'children',
          'body': 'children',
          'children': 'children',
        };
        var DATA_SLOT_AUX = {
          'card-header': 'header',
          'dialog-header': 'header',
          'sheet-header': 'header',
          'drawer-header': 'header',
          'header': 'header',
          'card-footer': 'footer',
          'dialog-footer': 'footer',
          'sheet-footer': 'footer',
          'drawer-footer': 'footer',
          'footer': 'footer',
          'card-action': 'actions',
          'actions': 'actions',
        };
        var dsEls = Array.from(root.querySelectorAll('[data-slot]'));
        var hasContentSlot = dsEls.some(function (el) {
          var v = (el.getAttribute('data-slot') || '').trim().toLowerCase();
          return Boolean(DATA_SLOT_CONTENT[v]);
        });
        if (hasContentSlot) {
          for (var dsi = 0; dsi < dsEls.length; dsi++) {
            var dsEl = dsEls[dsi];
            var dsVal = (dsEl.getAttribute('data-slot') || '').trim().toLowerCase();
            var mappedName = DATA_SLOT_CONTENT[dsVal] || DATA_SLOT_AUX[dsVal];
            if (mappedName) claimElementSlot(dsEl, mappedName);
          }
        }
      }

      var serializeNode = function (n, parentTag) {
        if (n.nodeType === 3) {
          return (parentTag === 'STYLE') ? n.nodeValue : escHtml(n.nodeValue);
        } else if (n.nodeType === 1) {
          return serializeElement(n);
        }
        return '';
      };

      var serializeChildren = function (parent) {
        var out = '';
        var kids = parent.childNodes;
        for (var i = 0; i < kids.length; i++) {
          out += serializeNode(kids[i], parent.tagName);
        }
        return out;
      };

      var serializeElement = function (el) {
        var upper = el.tagName ? el.tagName.toUpperCase() : '';
        if (SKIP_TAGS[upper]) return '';
        var isSvg = el.namespaceURI === 'http://www.w3.org/2000/svg';
        var tag = isSvg ? el.tagName : upper.toLowerCase();

        var attrs = '';
        var sawChecked = false;
        var sawValue = false;
        for (var ai = 0; ai < el.attributes.length; ai++) {
          var attr = el.attributes[ai];
          var an = attr.name.toLowerCase();
          if (an.indexOf('on') === 0) continue;
          var val = attr.value;
          if ((an === 'href' || an === 'src' || an === 'action' || an === 'formaction') && /^\\s*javascript:/i.test(val)) continue;
          if ((an === 'src' || an === 'href') && val && !/^(?:data:|https?:|#|mailto:|tel:|blob:)/i.test(val)) {
            try { val = new URL(val, location.href).href; } catch (_) {}
          }
          if (upper === 'INPUT' && an === 'checked') {
            sawChecked = true;
            if (!el.checked) continue;
          }
          if (upper === 'INPUT' && an === 'value') {
            sawValue = true;
            val = el.value;
          }
          if (upper === 'OPTION' && an === 'selected') {
            if (!el.selected) continue;
          }
          if (an === 'style' && val) inlineStyleTexts.push(val);
          attrs += ' ' + attr.name + '="' + escAttr(val) + '"';
        }
        if (upper === 'INPUT') {
          if ((el.type === 'checkbox' || el.type === 'radio') && el.checked && !sawChecked) attrs += ' checked=""';
          else if (el.type !== 'checkbox' && el.type !== 'radio' && el.value && !sawValue) attrs += ' value="' + escAttr(el.value) + '"';
        }
        if (upper === 'OPTION' && el.selected && attrs.indexOf(' selected=') === -1) attrs += ' selected=""';

        if (!isSvg && VOID_HTML[tag]) return '<' + tag + attrs + '>';

        var inner = '';
        if (el.shadowRoot) {
          var adoptedParts = [];
          var srEls = Array.from(el.shadowRoot.querySelectorAll('*'));
          try {
            var adopted = el.shadowRoot.adoptedStyleSheets || [];
            for (var si = 0; si < adopted.length; si++) {
              var pruned = pruneShadowRules(adopted[si].cssRules, el, srEls, adopted[si].href || location.href);
              if (pruned.length > 0) adoptedParts.push(pruned.join('\\n'));
            }
          } catch (_) {}
          var shadowCss = adoptedParts.join('\\n').replace(/<\\/style/gi, '<\\\\/style');
          if (shadowCss) nestedShadowCss.push(shadowCss);
          // Also capture inline <style> inside shadowRoot for var(--*) scanning.
          var srStyles = el.shadowRoot.querySelectorAll('style');
          for (var ssi = 0; ssi < srStyles.length; ssi++) {
            if (srStyles[ssi].textContent) nestedShadowCss.push(srStyles[ssi].textContent);
          }
          inner += '<template shadowrootmode="open">' +
            (shadowCss ? '<style>' + shadowCss + '</style>' : '') +
            serializeChildren(el.shadowRoot) +
            '</template>';
        }
        var slotSpec = slotMap.get(el);
        if (upper === 'TEXTAREA') {
          inner += escHtml(el.value || '');
        } else if (slotSpec && slotSpec.kind === 'element') {
          var fallbackHtml = serializeChildren(el);
          var slotTag = slotSpec.name === 'children' ? '<slot>' : '<slot name="' + escAttr(slotSpec.name) + '">';
          inner += slotTag + fallbackHtml + '</slot>';
        } else if (slotSpec && slotSpec.kind === 'host') {
          var byRawSlot = new Map();
          var unclaimed = '';
          var rawNameSet = new Set(slotSpec.slots.map(function (s) { return s.rawName; }));
          var hostKids = el.childNodes;
          for (var hki = 0; hki < hostKids.length; hki++) {
            var hk = hostKids[hki];
            var hkSlot = hk.nodeType === 1 && hk.getAttribute ? (hk.getAttribute('slot') || '').trim() : '';
            if (rawNameSet.has(hkSlot)) {
              byRawSlot.set(hkSlot, (byRawSlot.get(hkSlot) || '') + serializeNode(hk, el.tagName));
            } else {
              unclaimed += serializeNode(hk, el.tagName);
            }
          }
          for (var hsi = 0; hsi < slotSpec.slots.length; hsi++) {
            var hs = slotSpec.slots[hsi];
            var namePart = hs.weftName === 'children' ? '' : ' name="' + escAttr(hs.weftName) + '"';
            var forwardPart = hs.rawName ? ' slot="' + escAttr(hs.rawName) + '"' : '';
            inner += '<slot' + namePart + forwardPart + '>' + (byRawSlot.get(hs.rawName) || '') + '</slot>';
          }
          inner += unclaimed;
        } else {
          inner += serializeChildren(el);
        }
        return '<' + tag + attrs + '>' + inner + '</' + tag + '>';
      };

      var snapHtml = serializeChildren(root).trim();

      var elements = [root].concat(Array.from(root.querySelectorAll('*')));
      var isSbChrome = function (sel) { return /\\.sb-(?:wrapper|preparing|nopreview|errordisplay|loader|previewBlock|argstableBlock|heading|main-)/.test(sel); };
      // Check if selector has a top-level combinator (outside [...] and (...)).
      var firstCombinatorIndex = function (sel) {
        var depth = 0;
        for (var i = 0; i < sel.length; i++) {
          var ch = sel[i];
          if (ch === '(' || ch === '[') depth++;
          else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
          else if (depth === 0 && (ch === ' ' || ch === '>' || ch === '+' || ch === '~')) return i;
        }
        return -1;
      };
      var matchAndRemapSelector = function (rawSel) {
        var s = rawSel.trim();
        if (!s || isSbChrome(s)) return null;
        var rootMatch = /^(:root|:host|html|body)(?=$|[\\s.,#\\[:>+~])/.exec(s);
        if (rootMatch) {
          var comb = firstCombinatorIndex(s);
          if (comb === -1) {
            // Pure root selector (e.g. :root, :root[storybook-carbon-theme="g90"], body.dark): only keep if active!
            if (rootMatch[1] === ':host') return ':host';
            var targetEl = rootMatch[1] === 'body' ? document.body : document.documentElement;
            try {
              var strippedRoot = stripPseudos(s);
              if (strippedRoot && targetEl.matches(strippedRoot)) return ':host';
            } catch (_) {}
            return null;
          } else {
            // Descendant selector starting at :root/html/body (e.g. html[theme="white"] .btn).
            var prefix = s.slice(0, comb).trim();
            var rest = s.slice(comb);
            if (rootMatch[1] !== ':host') {
              var pTarget = rootMatch[1] === 'body' ? document.body : document.documentElement;
              try {
                if (!pTarget.matches(stripPseudos(prefix))) return null;
              } catch (_) { return null; }
            }
            var strippedFull = stripPseudos(s);
            try {
              for (var ek = 0; ek < elements.length; ek++) {
                if (elements[ek].matches && elements[ek].matches(strippedFull)) return ':host' + rest;
              }
            } catch (_) {}
            return null;
          }
        }
        var stripped = stripPseudos(s);
        if (!stripped) return s;
        try {
          for (var ei = 0; ei < elements.length; ei++) {
            if (elements[ei].matches && elements[ei].matches(stripped)) return s;
          }
        } catch (_) {
          var simplified = stripped.replace(/:[a-zA-Z-]+\\([^()]*\\)/g, '').replace(/:[a-zA-Z-]+/g, '').trim();
          if (!simplified) return null;
          try {
            for (var ej = 0; ej < elements.length; ej++) {
              if (elements[ej].matches && elements[ej].matches(simplified)) return s;
            }
          } catch (_) { return null; }
        }
        return null;
      };

      // Collect structured rules so we can prune unused --* custom properties in :host rules cleanly.
      var globalParts = [];
      var usedKeyframes = new Set();
      var allKeyframes = new Map();
      var nonVarCssTexts = [];
      var varDefs = new Map(); // varName -> Set of value strings (for transitive var(--*) closure)

      var collectVarRefs = function (text, into) {
        var re = /var\\(\\s*(--[a-zA-Z0-9_-]+)/g;
        var m;
        while ((m = re.exec(text)) !== null) into.add(m[1]);
      };

      var walkRules = function (rules, baseHref) {
        var out = [];
        for (var ri = 0; ri < rules.length; ri++) {
          var r = rules[ri];
          if (r.type === 1) {
            var sels = splitSels(r.selectorText || '');
            var kept = [];
            for (var sj = 0; sj < sels.length; sj++) {
              var mapped = matchAndRemapSelector(sels[sj]);
              if (mapped && kept.indexOf(mapped) === -1) kept.push(mapped);
            }
            if (kept.length > 0 && r.style && r.style.length > 0) {
              var anim = r.style.animationName || r.style.animation;
              if (anim) anim.split(/[\\s,]+/).forEach(function (tok) { if (tok) usedKeyframes.add(tok); });
              var hostOnly = kept.every(function (k) { return k === ':host'; });
              if (hostOnly) {
                var decls = [];
                for (var di = 0; di < r.style.length; di++) {
                  var prop = r.style[di];
                  var val = resolveUrls(r.style.getPropertyValue(prop), baseHref);
                  var prio = r.style.getPropertyPriority(prop);
                  if (prop.indexOf('--') === 0) {
                    if (!varDefs.has(prop)) varDefs.set(prop, []);
                    varDefs.get(prop).push(val);
                  } else {
                    nonVarCssTexts.push(val);
                  }
                  decls.push({ prop: prop, val: val, prio: prio });
                }
                out.push({ kind: 'host', decls: decls });
              } else {
                var body = resolveUrls(r.style.cssText, baseHref);
                nonVarCssTexts.push(body);
                out.push({ kind: 'raw', text: kept.join(', ') + ' { ' + body + ' }' });
              }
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
              out.push({ kind: 'group', header: header, inner: inner });
            }
          } else if (r.cssText && r.cssText.trimStart().indexOf('@layer ') === 0) {
            out.push({ kind: 'raw', text: r.cssText });
          }
        }
        return out;
      };

      var sheetTrees = [];
      for (var shi = 0; shi < document.styleSheets.length; shi++) {
        var sheet = document.styleSheets[shi];
        var owner = sheet.ownerNode;
        if (owner && owner.getAttribute && owner.getAttribute('data-weft-measure') === '1') continue;
        try {
          if (!sheet.cssRules) continue;
          var baseHref = sheet.href || location.href;
          var rulesOut = walkRules(sheet.cssRules, baseHref);
          if (rulesOut.length > 0) sheetTrees.push(rulesOut);
        } catch (_) {
          if (sheet.href) globalParts.push('@import url("' + sheet.href + '");');
        }
      }

      // Compute transitive closure of var(--*) custom properties referenced anywhere in scoped CSS, nested Shadow DOM, or inline styles.
      var usedVars = new Set();
      for (var nvi = 0; nvi < nonVarCssTexts.length; nvi++) collectVarRefs(nonVarCssTexts[nvi], usedVars);
      for (var nsi = 0; nsi < nestedShadowCss.length; nsi++) collectVarRefs(nestedShadowCss[nsi], usedVars);
      for (var isi = 0; isi < inlineStyleTexts.length; isi++) collectVarRefs(inlineStyleTexts[isi], usedVars);
      allKeyframes.forEach(function (cssText, name) {
        if (usedKeyframes.has(name)) collectVarRefs(cssText, usedVars);
      });
      for (var pass = 0; pass < 10; pass++) {
        var before = usedVars.size;
        usedVars.forEach(function (v) {
          var vals = varDefs.get(v);
          if (vals) {
            for (var vi = 0; vi < vals.length; vi++) collectVarRefs(vals[vi], usedVars);
          }
        });
        if (usedVars.size === before) break;
      }

      var emitTree = function (nodes) {
        var out = [];
        for (var i = 0; i < nodes.length; i++) {
          var item = nodes[i];
          if (item.kind === 'raw') {
            out.push(item.text);
          } else if (item.kind === 'host') {
            var keptDecls = [];
            for (var d = 0; d < item.decls.length; d++) {
              var decl = item.decls[d];
              if (decl.prop.indexOf('--') === 0 && !usedVars.has(decl.prop)) continue;
              keptDecls.push(decl.prop + ': ' + decl.val + (decl.prio ? ' !' + decl.prio : '') + ';');
            }
            if (keptDecls.length > 0) out.push(':host { ' + keptDecls.join(' ') + ' }');
          } else if (item.kind === 'group') {
            var inner = emitTree(item.inner);
            if (inner.length > 0) out.push(item.header + ' { ' + inner.join(' ') + ' }');
          }
        }
        return out;
      };

      var scopedParts = [];
      for (var sti = 0; sti < sheetTrees.length; sti++) {
        var emitted = emitTree(sheetTrees[sti]);
        if (emitted.length > 0) scopedParts.push(emitted.join('\\n'));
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
          slots: detectedSlots,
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
        storyError?: string;
        box: { x: number; y: number; width: number; height: number };
        rawArgTypes: Record<string, Record<string, unknown>> | null;
        rawInitialArgs: Record<string, unknown> | null;
        domSnapshot: { html: string; css: string; globalCss: string; slots?: string[] } | null;
      };
      if (measured.storyError) {
        let hint = '';
        try {
          const idx = await this.fetchIndex(url);
          if (!idx.stories.some((s) => s.id === storyId)) {
            const suggestions = suggestStoryIds(storyId, idx.stories);
            if (suggestions.length) hint = ` Did you mean: ${suggestions.join(', ')}?`;
          }
        } catch {
          // Keep original Storybook error if index lookup fails.
        }
        throw new Error(`${measured.storyError}${hint}`);
      }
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
      const detectedSlots = Array.isArray(measured.domSnapshot?.slots)
        ? [...new Set(measured.domSnapshot!.slots.filter((s): s is string => typeof s === 'string' && PROP_NAME.test(s)))]
        : [];
      const snapshot: StorybookSnapshot = {
        src: assetRef(stored.name),
        width: measured.box.width,
        height: measured.box.height,
        ...(includeDom ? { html: cleanHtml, css: cleanCss } : {}),
        ...(includeDom && cleanGlobalCss ? { globalCss: cleanGlobalCss } : {}),
        ...(includeDom && detectedSlots.length > 0 ? { slots: detectedSlots } : {}),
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
