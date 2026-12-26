import { expect, test, type Page } from '@playwright/test';

const PAGE = 'Landing — Desktop';
const VARIANT = 'var(--color-on-surface-variant)';

async function open(page: Page, ...names: string[]) {
  await page.goto('/?ephemeral');
  await page.waitForFunction(() => window.weft?.scene.nodes.size > 0);
  await select(page, ...names);
  await page.getByRole('button', { name: 'Design', exact: true }).click();
}
const select = (page: Page, ...names: string[]) =>
  page.evaluate((ns) => {
    const { doc, editor } = window.weft;
    editor.getState().select(ns.map((name) => doc.getNodes().find((n) => n.name === name)!.id));
  }, names);
const update = (page: Page, name: string, patch: object) =>
  page.evaluate(([n, p]) => window.weft.doc.updateNode(window.weft.doc.getNodes().find((x) => x.name === n)!.id, p), [name, patch] as const);
const get = (page: Page, name: string) => page.evaluate((n) => window.weft.doc.getNodes().find((x) => x.name === n)!, name);
/** How many layers hold this text in their styles, at any screen size and in any state. */
const holding = (page: Page, text: string) =>
  page.evaluate((t) => window.weft.doc.getNodes().filter((n) => JSON.stringify([n.styles, n.breakpoints, n.states]).includes(t)).length, text);
const row = (page: Page, color: string) => page.getByTestId('design-colors').getByRole('button', { name: `Color in use: ${color}`, exact: true });

test('colors in use: listed, pointed out on the canvas, and selected', async ({ page }) => {
  await open(page, PAGE);
  const section = page.getByTestId('design-colors');
  const count = await holding(page, VARIANT);
  expect(count).toBeGreaterThan(5);
  // The most used comes first.
  await expect(section.getByRole('button', { name: /^Color in use/ }).first()).toHaveAccessibleName('Color in use: on-surface-variant');
  await expect(row(page, 'on-surface-variant')).toHaveAttribute('title', new RegExp(`${count} layers\\ncolor`));

  const marks = page.getByTestId('color-highlight');
  await expect(marks).toHaveCount(0);
  await row(page, 'on-surface-variant').hover();
  await expect(marks).toHaveCount(count);
  await page.screenshot({ path: 'test-results/m7-design-colors.png' });
  await page.mouse.move(600, 500);
  await expect(marks).toHaveCount(0);

  await section.getByRole('button', { name: `Select ${count} layers` }).click();
  expect(await page.evaluate(() => window.weft.editor.getState().selection.length)).toBe(count);
});

test('colors in use: one change reaches borders, gradients, screen sizes and states, and is one undo', async ({ page }) => {
  await open(page, PAGE);
  await update(page, 'Hero visual', { styles: { backgroundImage: 'linear-gradient(90deg, var(--color-primary) 10%, #FFF)', border: '1px solid var(--color-primary)' } });
  await update(page, 'Hero copy', { styles: { backgroundColor: 'color-mix(in srgb, var(--color-primary) 8%, transparent)' }, breakpoints: { mobile: { borderTop: '2px solid var(--color-primary)' } }, states: { hover: { outline: '1px solid var(--color-primary)' } } });
  await expect(page.getByTestId('design-colors').getByRole('button', { name: 'Select 3 layers' }).first()).toBeVisible();
  const before = await page.evaluate(() => JSON.stringify(window.weft.doc.toSnapshot()));

  await row(page, 'primary').click();
  await page.getByLabel('Search tokens').fill('tertiary');
  await page.getByRole('option', { name: 'tertiary', exact: true }).click();
  expect(await holding(page, 'var(--color-primary)')).toBe(0);
  expect((await get(page, 'Hero visual')).styles).toMatchObject({ backgroundImage: 'linear-gradient(90deg, var(--color-tertiary) 10%, #FFF)', border: '1px solid var(--color-tertiary)' });
  expect(await get(page, 'Hero copy')).toMatchObject({
    styles: { backgroundColor: 'color-mix(in srgb, var(--color-tertiary) 8%, transparent)' },
    breakpoints: { mobile: { borderTop: '2px solid var(--color-tertiary)' } },
    states: { hover: { outline: '1px solid var(--color-tertiary)' } },
  });
  await expect(row(page, 'tertiary')).toBeVisible();
  await expect(row(page, 'primary')).toHaveCount(0);

  await page.evaluate(() => window.weft.history.undo());
  expect(await page.evaluate(() => JSON.stringify(window.weft.doc.toSnapshot()))).toBe(before);

  // What isn't a color changes nothing.
  await row(page, 'primary').click();
  await page.getByLabel('Search tokens').fill('bluish');
  await page.getByLabel('Search tokens').press('Enter');
  await expect(page.getByText('“bluish” isn’t a color CSS knows.')).toBeVisible();
  expect(await page.evaluate(() => JSON.stringify(window.weft.doc.toSnapshot()))).toBe(before);
});

test('colors in use: only for more than one layer, and follows changes inside', async ({ page }) => {
  await open(page, 'Hero visual');
  await expect(page.getByTestId('design-fill')).toBeVisible();
  await expect(page.getByTestId('design-colors')).toHaveCount(0);
  await select(page, 'Hero visual', 'Header');
  await expect(row(page, 'surface-container')).toBeVisible();
  // A layer inside changes, not the selected one.
  await update(page, 'Product', { styles: { color: '#F00' } });
  await expect(row(page, '#ff0000')).toBeVisible();
  // Changing part of a page leaves the rest of it.
  await row(page, 'surface-container').click();
  await page.getByLabel('Search tokens').fill('primary-container');
  await page.getByRole('option', { name: 'primary-container', exact: true }).click();
  expect((await get(page, 'Hero visual')).styles.backgroundColor).toBe('var(--color-primary-container)');
  expect((await get(page, 'Agent-native')).styles.backgroundColor).toBe('var(--color-surface-container)');
});
