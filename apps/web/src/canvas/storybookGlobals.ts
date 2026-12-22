import { mergeStorybookGlobalCss } from '@weft/core';

/**
 * The document-level CSS Storybook snapshots need: `@font-face` and `@property`
 * don't work inside shadow roots, so they go in one `<style>` in the editor's page.
 *
 * A snapshot also names stylesheets that couldn't be read when it was captured, as
 * `@import`. Those can hold anything (IBM's plex.css starts with a reset and body
 * styles), and imported they restyled the editor itself. So each is fetched, and only
 * its font and property rules are used. One that can't be fetched (offline, or a host
 * without CORS) is left out: the component falls back to its next font.
 */
const chunks = new Set<string>();
/** Font and property rules by stylesheet URL; empty until it has loaded. */
const imported = new Map<string, string>();

const IMPORT = /@import\s+(?:url\(\s*)?(?:"([^"]+)"|'([^']+)'|([^\s"');]+))[^;]*;/gi;
/** A stylesheet that imports others (a font list, usually) is followed this far. */
const MAX_IMPORT_DEPTH = 3;

export function hoistStorybookGlobalCss(globalCss: string | undefined): void {
  if (!globalCss || chunks.has(globalCss)) return;
  chunks.add(globalCss);
  for (const url of importsOf(globalCss, document.baseURI)) {
    if (imported.has(url)) continue;
    imported.set(url, '');
    void fontRules(url).then((css) => {
      imported.set(url, css);
      if (css) write();
    });
  }
  write();
}

function write(): void {
  let el = document.getElementById('weft-storybook-globals');
  if (!el) {
    el = document.createElement('style');
    el.id = 'weft-storybook-globals';
    document.head.appendChild(el);
  }
  el.textContent = [...imported.values(), mergeStorybookGlobalCss(chunks).replace(IMPORT, '')].filter(Boolean).join('\n');
}

function importsOf(css: string, base: string): string[] {
  return [...css.matchAll(IMPORT)].flatMap((m) => {
    const url = URL.parse(m[1] ?? m[2] ?? m[3] ?? '', base);
    return url && /^https?:$/.test(url.protocol) ? [url.href] : [];
  });
}

async function fontRules(url: string, depth = 1): Promise<string> {
  try {
    const res = await fetch(url, { credentials: 'omit' });
    if (!res.ok) return '';
    const text = (await res.text()).replace(/\/\*[\s\S]*?\*\//g, '');
    const nested = depth < MAX_IMPORT_DEPTH ? await Promise.all(importsOf(text, res.url).map((u) => fontRules(u, depth + 1))) : [];
    const sheet = new CSSStyleSheet();
    // Relative to the stylesheet, not to the editor's page.
    sheet.replaceSync(text.replace(IMPORT, '').replace(/url\(\s*(["']?)([^"')]+)\1\s*\)/gi, (all, _q, ref: string) => {
      const abs = URL.parse(ref.trim(), res.url);
      return abs ? `url("${abs.href}")` : all;
    }));
    return [...nested, ...keepFontRules(sheet.cssRules)].filter(Boolean).join('\n');
  } catch {
    return '';
  }
}

function keepFontRules(rules: CSSRuleList): string[] {
  return [...rules].flatMap((rule) => {
    if (rule instanceof CSSFontFaceRule || rule instanceof CSSPropertyRule) return [rule.cssText];
    // Grouped in a layer or a condition that holds.
    if (rule instanceof CSSLayerBlockRule) return keepFontRules(rule.cssRules);
    if (rule instanceof CSSMediaRule) return matchMedia(rule.conditionText).matches ? keepFontRules(rule.cssRules) : [];
    if (rule instanceof CSSSupportsRule) return CSS.supports(rule.conditionText) ? keepFontRules(rule.cssRules) : [];
    return [];
  });
}
