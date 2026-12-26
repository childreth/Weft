import type { Page } from '@playwright/test';

/**
 * Exported pages carry classes, not layer ids. Marks each layer of one with the
 * id it has on the canvas, by its place in the page, so a test can compare the
 * two. Fails if the page doesn't have the same layers.
 */
export async function markLayers(editor: Page, board: string, exported: Page) {
  const layers = await editor.evaluate((id) => {
    const root = [...document.querySelectorAll('.gf-artboard-host')].map((host) => host.shadowRoot!.querySelector(`[data-gf-id="${id}"]`)).find(Boolean)!;
    return [root, ...root.querySelectorAll('[data-gf-id], [data-gf-src]')].map((el) => ({ id: el.getAttribute('data-gf-id'), tag: el.tagName }));
  }, board);
  await exported.evaluate((layers) => {
    const found = [...document.querySelectorAll('.weft-artboard *')];
    const tags = (list: Array<{ tagName: string } | { tag: string }>) => list.map((l) => ('tag' in l ? l.tag : l.tagName)).join();
    if (tags(found) !== tags(layers)) throw new Error(`The exported page has other layers: ${tags(found)} instead of ${tags(layers)}`);
    found.forEach((el, i) => layers[i]!.id && el.setAttribute('data-gf-id', layers[i]!.id));
  }, layers);
}
