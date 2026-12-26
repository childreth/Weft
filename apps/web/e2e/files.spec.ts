import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { markLayers } from './exported';

async function open(page: Page) {
  await page.goto('/?ephemeral');
  await page.waitForFunction(() => window.weft?.scene.nodes.size > 0);
}

const artboards = (page: Page) => page.evaluate(() => window.weft.doc.getChildren(null).map((n) => n.id));

test('Save downloads a .weft file; Open adds its artboards beside the others as one undo step', async ({ page }) => {
  await open(page);
  const [original] = await artboards(page);

  const saving = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const saved = await saving;
  expect(saved.suggestedFilename()).toBe('default.weft');
  const path = await saved.path();
  expect(JSON.parse(await readFile(path, 'utf8'))).toMatchObject({ format: 'weft', version: 1 });

  const choosing = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Open…' }).click();
  await (await choosing).setFiles(path);
  await expect.poll(() => artboards(page)).toHaveLength(2);
  const [, imported] = await artboards(page);
  expect(await page.evaluate(() => window.weft.editor.getState().selection)).toEqual([imported]);
  await page.screenshot({ path: 'test-results/m3-files.png' });

  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => artboards(page)).toEqual([original]);

  const choosingBad = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Open…' }).click();
  await (await choosingBad).setFiles({ name: 'notes.weft', mimeType: 'application/json', buffer: Buffer.from('{"hello": 1}') });
  await expect(page.getByRole('status').filter({ hasText: 'notes.weft: Not a Weft file' })).toBeVisible();
  expect(await artboards(page)).toEqual([original]);
});

test('Export HTML downloads the selected artboard as a standalone page', async ({ page }) => {
  await open(page);
  const [id] = await artboards(page);
  await page.evaluate((s) => window.weft.editor.getState().select(s), [id!]);
  const exporting = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export HTML' }).click();
  const file = await exporting;
  expect(file.suggestedFilename()).toMatch(/\.html$/);
  const html = await readFile(await file.path(), 'utf8');
  expect(html).toMatch(/^<!doctype html>/);
  expect(html).toContain('class="weft-artboard"');
  // Written like a page, not like the canvas: named classes, no inline styles or editor ids.
  expect(html.split('<body>')[1]).not.toMatch(/ style="|data-gf-/);
  await page.getByTestId('inspector').screenshot({ path: 'test-results/m3-export.png' });
});

test('an exported page draws every layer as the canvas does, at phone width and on hover too', async ({ page, context }) => {
  await open(page);
  const [board] = await artboards(page);
  const [button] = await page.evaluate((board) => {
    const { doc, editor } = window.weft;
    const button = doc.createNode({
      type: 'text',
      tag: 'button',
      name: 'Try it',
      text: 'Try it',
      parentId: board,
      styles: { backgroundColor: '#112233', padding: '4px', paddingLeft: '20px' },
      breakpoints: { mobile: { backgroundColor: '#445566' }, tablet: { backgroundColor: '#778899' } },
      states: { hover: { backgroundColor: '#aa0000' } },
    });
    editor.getState().select([board]);
    return [button];
  }, board!);
  const exporting = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export HTML' }).click();
  const html = await readFile(await (await exporting).path(), 'utf8');
  const exported = await context.newPage();
  await exported.setViewportSize({ width: 1400, height: 900 });
  await exported.setContent(html, { waitUntil: 'load' });
  await markLayers(page, board!, exported);

  const looks = (p: typeof page) =>
    p.evaluate((board) => {
      const roots: ParentNode[] = [document, ...[...document.querySelectorAll('.gf-artboard-host')].map((h) => h.shadowRoot!)];
      const root = roots.map((r) => r.querySelector(`[data-gf-id="${board}"]`)).find(Boolean)!;
      return [root, ...root.querySelectorAll('[data-gf-id]')].map((el) => {
        const c = getComputedStyle(el);
        return [el.getAttribute('data-gf-id'), c.font, c.color, c.backgroundColor, c.padding, c.margin, c.border, c.borderRadius, c.display, c.gap, c.width, c.height].join(' | ');
      });
    }, board!);
  const canvas = await looks(page);
  expect(canvas.length).toBeGreaterThan(10);
  expect(await looks(exported)).toEqual(canvas);

  const target = exported.locator(`[data-gf-id="${button}"]`);
  await expect(target).toHaveCSS('background-color', 'rgb(17, 34, 51)');
  await exported.setViewportSize({ width: 800, height: 900 });
  await expect(target).toHaveCSS('background-color', 'rgb(119, 136, 153)');
  await exported.setViewportSize({ width: 390, height: 900 });
  await expect(target).toHaveCSS('background-color', 'rgb(68, 85, 102)');
  await target.hover();
  await expect(target).toHaveCSS('background-color', 'rgb(170, 0, 0)');
});
