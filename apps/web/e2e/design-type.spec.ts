import { expect, test, type Page } from '@playwright/test';

const HEADLINE = "Design in the browser's ";
const BODY = 'Every artboard is real D';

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
const styles = (page: Page, name: string) => page.evaluate((n) => ({ ...window.weft.doc.getNodes().find((x) => x.name === n)!.styles }), name);
const setStyles = (page: Page, name: string, next: Record<string, string | null>) =>
  page.evaluate(([n, s]) => window.weft.doc.updateNode(window.weft.doc.getNodes().find((x) => x.name === n)!.id, { styles: s }), [name, next] as const);
/** What the browser gives the layer, and its height in lines. */
const drawn = (page: Page, name: string) =>
  page.evaluate((n) => {
    const id = window.weft.doc.getNodes().find((x) => x.name === n)!.id;
    const el = document.querySelector('.gf-artboard-host')!.shadowRoot!.querySelector<HTMLElement>(`[data-gf-id="${id}"]`)!;
    const c = getComputedStyle(el);
    return {
      size: c.fontSize, weight: c.fontWeight, line: c.lineHeight, spacing: c.letterSpacing, align: c.textAlign, italic: c.fontStyle, case: c.textTransform,
      decoration: c.textDecorationLine, lines: Math.round(el.offsetHeight / parseFloat(c.lineHeight)), cut: el.scrollHeight > el.offsetHeight + 1 || el.scrollWidth > el.offsetWidth,
    };
  }, name);
async function type(page: Page, label: string, value: string) {
  const field = page.getByLabel(label, { exact: true });
  await field.fill(value);
  await field.press('Enter');
}

test('type: size, weight, line height and spacing, as tokens or as typed', async ({ page }) => {
  await open(page, HEADLINE);
  const section = page.getByTestId('design-type');
  // A token goes by the name it has in its group, with what it comes to beside it.
  await expect(page.getByLabel('Font size', { exact: true })).toHaveValue('h1');
  await expect(section).toContainText('56');
  await expect(page.getByLabel('Font weight')).toHaveValue('700');
  await type(page, 'Font size', '40');
  await type(page, 'Line height', '1.2');
  await type(page, 'Letter spacing', '-2%');
  await page.getByLabel('Font weight').selectOption('600');
  expect(await styles(page, HEADLINE)).toMatchObject({ fontSize: '40px', lineHeight: '1.2', letterSpacing: '-0.02em', fontWeight: 'var(--font-weight-semibold)' });
  expect(await drawn(page, HEADLINE)).toMatchObject({ size: '40px', weight: '600', line: '48px', spacing: '-0.8px' });
  // A bigger line height is meant in px, and shows it.
  await type(page, 'Line height', '52');
  await expect(page.getByLabel('Line height', { exact: true })).toHaveValue('52px');
  expect((await drawn(page, HEADLINE)).line).toBe('52px');
  await type(page, 'Font size', 'h2');
  expect(await styles(page, HEADLINE)).toMatchObject({ fontSize: 'var(--font-size-h2)', lineHeight: '52px' });
  await type(page, 'Letter spacing', '');
  expect(await styles(page, HEADLINE)).not.toHaveProperty('letterSpacing');
  await page.screenshot({ path: 'test-results/m7-design-type.png' });
});

test('fonts: roles first, then Google Fonts, with the weights the font has', async ({ page }) => {
  await open(page, HEADLINE);
  await page.getByRole('button', { name: 'Font: Headings' }).click();
  const options = page.getByTestId('font-picker').getByRole('option');
  await expect(options.first()).toContainText('Headings');
  await options.filter({ hasText: 'Body' }).first().click();
  expect(await styles(page, HEADLINE)).toMatchObject({ fontFamily: 'var(--font-family-body)' });

  await page.getByRole('button', { name: 'Font: Body' }).click();
  await page.getByLabel('Search fonts').fill('Lora');
  await options.filter({ hasText: /^Lora/ }).first().click();
  await expect(page.getByRole('button', { name: 'Font: Lora' })).toBeVisible();
  expect(await styles(page, HEADLINE)).toMatchObject({ fontFamily: 'var(--font-family-lora)' });
  const fonts = () => page.evaluate(() => window.weft.doc.getFonts());
  // Lora has no 800 or 900, so they aren't offered: the browser would fake them.
  expect(await page.getByLabel('Font weight').locator('option').evaluateAll((all) => all.map((o) => (o as HTMLOptionElement).value))).toEqual(['400', '500', '600', '700']);

  await page.getByRole('button', { name: 'Font: Lora' }).click();
  await page.getByLabel('Search fonts').fill('Inter');
  await options.filter({ hasText: /^Inter(?! )/ }).first().click();
  expect((await fonts()).find((f) => f.family === 'Inter')!.weights).not.toContain(900);
  await page.getByLabel('Font weight').selectOption('900');
  // Picking a weight the document doesn't load yet loads it, in the same undo step.
  expect((await fonts()).find((f) => f.family === 'Inter')!.weights).toContain(900);
  expect(await styles(page, HEADLINE)).toMatchObject({ fontWeight: '900' });
  await page.evaluate(() => window.weft.history.undo());
  expect((await fonts()).find((f) => f.family === 'Inter')!.weights).not.toContain(900);
  expect(await styles(page, HEADLINE)).toMatchObject({ fontWeight: 'var(--font-weight-h1)' });
});

test('alignment, case, italic and lines through and under', async ({ page }) => {
  await open(page, BODY);
  const before = await styles(page, BODY);
  const press = (name: string) => page.getByTestId('design-type').getByRole('button', { name, exact: true }).click();
  await expect(page.getByRole('button', { name: 'Text align start' })).toHaveAttribute('aria-pressed', 'true');
  for (const name of ['Text align center', 'Uppercase', 'Italic', 'Underline', 'Strikethrough']) await press(name);
  expect(await drawn(page, BODY)).toMatchObject({ align: 'center', case: 'uppercase', italic: 'italic', decoration: 'underline line-through' });
  await page.getByLabel('Decoration style').selectOption('wavy');
  await type(page, 'Underline offset', '4');
  expect(await styles(page, BODY)).toMatchObject({ textDecorationLine: 'underline line-through', textDecorationStyle: 'wavy', textUnderlineOffset: '4px' });
  await press('Underline');
  expect((await drawn(page, BODY)).decoration).toBe('line-through');
  expect(await styles(page, BODY)).not.toHaveProperty('textUnderlineOffset');
  // Off again leaves nothing behind.
  for (const name of ['Strikethrough', 'Italic']) await press(name);
  expect(await styles(page, BODY)).toEqual({ ...before, textAlign: 'center', textTransform: 'uppercase' });
});

test('max lines cuts text off, and wrapping keeps a limit that can hold', async ({ page }) => {
  await open(page, BODY);
  await setStyles(page, BODY, { width: '160px', lineHeight: '24px' });
  const before = await styles(page, BODY);
  const full = (await drawn(page, BODY)).lines;
  expect(full).toBeGreaterThan(3);
  await type(page, 'Max lines', '2');
  expect(await drawn(page, BODY)).toMatchObject({ lines: 2, cut: true });
  await type(page, 'Max lines', '3');
  expect(await drawn(page, BODY)).toMatchObject({ lines: 3, cut: true });
  await type(page, 'Max lines', 'lots');
  await expect(page.getByLabel('Max lines')).toHaveValue('3');
  // Nothing it writes is left out of the controls.
  await expect(page.getByTestId('design-more')).toHaveCount(0);

  await page.getByLabel('Text wrap').selectOption('nowrap');
  expect(await drawn(page, BODY)).toMatchObject({ lines: 1, cut: true });
  await expect(page.getByLabel('Max lines')).toHaveValue('1');
  await page.getByLabel('Text wrap').selectOption('pretty');
  expect(await drawn(page, BODY)).toMatchObject({ lines: full, cut: false });
  await expect(page.getByLabel('Max lines')).toHaveValue('');
  await type(page, 'Max lines', '2');
  await type(page, 'Max lines', '');
  expect(await styles(page, BODY)).toEqual({ ...before, textWrap: 'pretty' });

  // The older way of saying it reads the same, and line breaks kept on purpose stay.
  await setStyles(page, BODY, { textWrap: null, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' });
  await expect(page.getByLabel('Text wrap')).toHaveValue('nowrap');
  await expect(page.getByLabel('Max lines')).toHaveValue('1');
  await setStyles(page, BODY, { whiteSpace: 'pre-line', overflow: null, textOverflow: null });
  await expect(page.getByLabel('Text wrap')).toHaveCount(0);
  await expect(page.getByLabel('White space')).toHaveValue('pre-line');
});

test('a box sets the type the layers inside start from', async ({ page }) => {
  await open(page, 'Hero visual');
  const section = page.getByTestId('design-type');
  await expect(section.getByLabel('Font size', { exact: true })).toHaveCount(0);
  await section.getByRole('button', { name: 'Set type for the layers inside' }).click();
  await type(page, 'Font size', 'lg');
  expect(await styles(page, 'Hero visual')).toMatchObject({ fontSize: 'var(--font-size-lg)' });
  await section.getByRole('button', { name: 'Remove type' }).click();
  expect(await styles(page, 'Hero visual')).not.toHaveProperty('fontSize');
  await expect(section.getByLabel('Font size', { exact: true })).toHaveCount(0);

  // Several layers: what they share, and what they don't.
  await select(page, HEADLINE, BODY);
  await expect(page.getByLabel('Font size', { exact: true })).toHaveAttribute('placeholder', 'Mixed');
  await type(page, 'Line height', '1.4');
  for (const name of [HEADLINE, BODY]) expect(await styles(page, name)).toMatchObject({ lineHeight: '1.4' });
  await page.evaluate(() => window.weft.history.undo());
  expect(await styles(page, BODY)).not.toHaveProperty('lineHeight');
});
