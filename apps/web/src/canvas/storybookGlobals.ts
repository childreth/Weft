import { loadStorybookFonts, storybookPageCss, type LoadStylesheet } from '@weft/core';

/**
 * The document-level CSS Storybook snapshots need goes in one `<style>` in the editor's
 * page: only font and property rules (see `storybookPageCss`), so a component's
 * stylesheets can't restyle the editor. One that can't be fetched (offline, or a host
 * without CORS) is left out: the component falls back to its next font.
 */
const chunks = new Set<string>();
const fonts = new Map<string, string>();
const sheets = new Map<string, ReturnType<LoadStylesheet>>();

export function hoistStorybookGlobalCss(globalCss: string | undefined): void {
  if (!globalCss || chunks.has(globalCss)) return;
  chunks.add(globalCss);
  write();
  void loadStorybookFonts([globalCss], fetchStylesheet).then((found) => {
    if (!found.size) return;
    for (const [url, css] of found) fonts.set(url, css);
    write();
  });
}

function write(): void {
  let el = document.getElementById('weft-storybook-globals');
  if (!el) {
    el = document.createElement('style');
    el.id = 'weft-storybook-globals';
    document.head.appendChild(el);
  }
  const css = storybookPageCss(chunks, fonts);
  // Rewriting it reloads its fonts.
  if (el.textContent !== css) el.textContent = css;
}

/** Fetches a stylesheet once; a failed one is tried again the next time it's needed. */
export const fetchStylesheet: LoadStylesheet = (url) => {
  let sheet = sheets.get(url);
  if (!sheet) {
    sheet = fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(10_000) })
      .then(async (res) => (res.ok ? { css: await res.text(), url: res.url } : null))
      .catch(() => null);
    sheets.set(url, sheet);
    void sheet.then((found) => found ?? sheets.delete(url));
  }
  return sheet;
};
