import { expect, test, type Page } from '@playwright/test';

async function open(page: Page) {
  await page.goto('/?ephemeral');
  await page.waitForFunction(() => window.weft?.scene.nodes.size > 0);
}

const select = (page: Page, ...names: string[]) =>
  page.evaluate((ns) => {
    const { doc, editor } = window.weft;
    editor.getState().select(ns.map((name) => doc.getNodes().find((n) => n.name === name)!.id));
  }, names);
const styles = (page: Page, name: string) => page.evaluate((n) => ({ ...window.weft.doc.getNodes().find((x) => x.name === n)!.styles }), name);
const setStyles = (page: Page, name: string, next: Record<string, string | null>) =>
  page.evaluate(([n, s]) => window.weft.doc.updateNode(window.weft.doc.getNodes().find((x) => x.name === n)!.id, { styles: s }), [name, next] as const);
const design = (page: Page) => page.getByRole('button', { name: 'Design', exact: true }).click();
async function type(page: Page, label: string, value: string) {
  const field = page.getByLabel(label, { exact: true });
  await field.fill(value);
  await field.press('Enter');
}

test('the Design view shows the same styles as the CSS view, and is remembered', async ({ page }) => {
  await open(page);
  await select(page, 'Read the docs');
  const before = await styles(page, 'Read the docs');
  // The CSS view is the default.
  await expect(page.locator('[data-style-prop="padding"]')).toBeVisible();
  await design(page);
  await expect(page.locator('[data-style-prop="padding"]')).toHaveCount(0);
  await expect(page.getByLabel('Padding top and bottom', { exact: true })).toHaveValue('space-3');
  await expect(page.getByLabel('Padding left and right', { exact: true })).toHaveValue('space-5');
  await expect(page.getByRole('button', { name: 'Border color: outline-variant' })).toBeVisible();
  await expect(page.getByLabel('Font size', { exact: true })).toHaveValue('label');
  // Every style is in a control, so nothing is left to list.
  await expect(page.getByTestId('design-more')).toHaveCount(0);
  // Looking changes nothing.
  expect(await styles(page, 'Read the docs')).toEqual(before);

  await page.reload();
  await page.waitForFunction(() => window.weft?.scene.nodes.size > 0);
  await select(page, 'Read the docs');
  await expect(page.getByTestId('design-panel')).toBeVisible();
  await setStyles(page, 'Read the docs', { opacity: '0.9' });
  await expect(page.getByTestId('design-more').getByRole('listitem')).toHaveText(['Opacity']);
  await page.getByTestId('design-more').getByRole('button', { name: 'Edit in CSS' }).click();
  await expect(page.locator('[data-style-prop="padding"]')).toBeVisible();
});

test('layout: direction, the alignment pad, spacing with a gap, wrap and grid columns', async ({ page }) => {
  await open(page);
  await select(page, 'Actions');
  await design(page);
  const layout = page.getByTestId('design-layout');
  await expect(layout.getByRole('button', { name: 'Row' })).toHaveAttribute('aria-pressed', 'true');
  await layout.getByRole('button', { name: 'Align middle right' }).click();
  expect(await styles(page, 'Actions')).toEqual({ display: 'flex', gap: 'var(--space-3)', justifyContent: 'end', alignItems: 'center' });
  // In a column the same place is said with the other two properties.
  await layout.getByRole('button', { name: 'Column' }).click();
  await layout.getByRole('button', { name: 'Align top right' }).click();
  expect(await styles(page, 'Actions')).toMatchObject({ flexDirection: 'column', justifyContent: 'start', alignItems: 'end' });
  // Space between keeps the gap: CSS uses it as the least space.
  await layout.getByLabel('Justify content').selectOption('space-between');
  await expect(layout.getByText('Gap (at least)')).toBeVisible();
  expect(await styles(page, 'Actions')).toMatchObject({ justifyContent: 'space-between', gap: 'var(--space-3)' });
  await layout.getByLabel('Wrap').check();
  await type(page, 'Gap between rows', '4');
  expect(await styles(page, 'Actions')).toMatchObject({ flexWrap: 'wrap', gap: '4px var(--space-3)' });

  await select(page, 'Features');
  await expect(layout.getByLabel('Columns', { exact: true })).toHaveValue('3');
  await type(page, 'Columns', '2');
  expect(await styles(page, 'Features')).toMatchObject({ gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' });
  await expect(layout.getByRole('button', { name: 'Grid' })).toHaveAttribute('title', /display: grid/);
});

test('the Justify and Align menus list real CSS values and follow the pad', async ({ page }) => {
  await open(page);
  await select(page, 'Actions');
  await design(page);
  const layout = page.getByTestId('design-layout');
  const justify = layout.getByLabel('Justify content');
  const align = layout.getByLabel('Align items');
  // Every option is a value the browser accepts for the property the menu is named after.
  const refused = async (label: string, prop: string) =>
    page.getByLabel(label, { exact: true }).evaluate((el, p) => [...(el as HTMLSelectElement).options].map((o) => o.value).filter((v) => !CSS.supports(p, v)), prop);
  expect(await refused('Justify content', 'justify-content')).toEqual([]);
  expect(await refused('Align items', 'align-items')).toEqual([]);

  await layout.getByRole('button', { name: 'Align bottom center' }).click();
  await expect(justify).toHaveValue('center');
  await expect(align).toHaveValue('end');
  await align.selectOption('baseline');
  await justify.selectOption('end');
  expect(await styles(page, 'Actions')).toMatchObject({ justifyContent: 'end', alignItems: 'baseline' });
  // With nothing set they show what the browser does, and a value not on the list as it is.
  await setStyles(page, 'Actions', { justifyContent: null, alignItems: null });
  await expect(justify).toHaveValue('start');
  await expect(align).toHaveValue('stretch');
  await setStyles(page, 'Actions', { justifyContent: 'flex-end' });
  await expect(justify.locator('option:checked')).toHaveText('Flex end');
  await setStyles(page, 'Actions', { justifyContent: null, flexDirection: 'row-reverse' });
  await expect(justify.locator('option:checked')).toHaveText('Flex start');

  // A grid places items in their cells with justify-items, one direction at a time.
  await select(page, 'Features');
  expect(await refused('Justify items', 'justify-items')).toEqual([]);
  await expect(layout.getByLabel('Justify content')).toHaveCount(0);
  await layout.getByLabel('Justify items').selectOption('center');
  const grid = await styles(page, 'Features');
  expect(grid).toMatchObject({ justifyItems: 'center' });
  expect(grid).not.toHaveProperty('alignItems');
  await expect(align).toHaveValue('stretch');
});

test('the alignment pad shows where items really sit, in reversed lines too', async ({ page }) => {
  await open(page);
  await select(page, 'Actions');
  await design(page);
  await setStyles(page, 'Actions', { height: '120px' });
  const pressed = page.getByRole('group', { name: 'Alignment' }).locator('[aria-pressed="true"]');
  /** Where the buttons are in their frame, read from the page. */
  const drawn = () =>
    page.evaluate(() => {
      const { doc } = window.weft;
      const frame = doc.getNodes().find((n) => n.name === 'Actions')!;
      const root = document.querySelector('.gf-artboard-host')!.shadowRoot!;
      const box = (id: string) => root.querySelector(`[data-gf-id="${id}"]`)!.getBoundingClientRect();
      const outer = box(frame.id);
      const items = doc.getChildren(frame.id).map((n) => box(n.id));
      const side = (lo: number, hi: number, names: [string, string, string]) => (Math.abs(lo - hi) < 1 ? names[1] : lo < hi ? names[0] : names[2]);
      const x = side(Math.min(...items.map((b) => b.left)) - outer.left, outer.right - Math.max(...items.map((b) => b.right)), ['left', 'center', 'right']);
      const y = side(Math.min(...items.map((b) => b.top)) - outer.top, outer.bottom - Math.max(...items.map((b) => b.bottom)), ['top', 'middle', 'bottom']);
      return `Align ${y} ${x}`;
    });
  const seen = new Set<string>();
  for (const flexDirection of ['row', 'row-reverse', 'column', 'column-reverse'])
    for (const flexWrap of ['nowrap', 'wrap-reverse'])
      for (const justifyContent of [null, 'start', 'flex-start', 'center', 'end', 'flex-end'])
        for (const alignItems of ['start', 'flex-start', 'flex-end']) {
          // Lines stretch across the frame by default, so one line fills it.
          await setStyles(page, 'Actions', { flexDirection, flexWrap, justifyContent, alignItems });
          const where = await drawn();
          await expect(pressed, JSON.stringify({ flexDirection, flexWrap, justifyContent, alignItems })).toHaveAttribute('aria-label', where);
          seen.add(where);
        }
  expect(seen.size).toBeGreaterThan(5);
  // Clicking a place puts them there, reversed or not.
  await setStyles(page, 'Actions', { flexDirection: 'row-reverse', flexWrap: null, justifyContent: null, alignItems: null });
  await page.getByRole('button', { name: 'Align top left' }).click();
  expect(await drawn()).toBe('Align top left');
});

test('wrapped lines stay the gap apart in a taller layer, and move together', async ({ page }) => {
  await open(page);
  await setStyles(page, 'Actions', { alignItems: 'start', width: '180px', height: '300px', gap: '8px' });
  await select(page, 'Actions');
  await design(page);
  const layout = page.getByTestId('design-layout');
  const lines = layout.getByLabel('Align content');
  const pressed = page.getByRole('group', { name: 'Alignment' }).locator('[aria-pressed="true"]');
  /** Room above the first line, between the two, and below the last. */
  const room = () =>
    page.evaluate(() => {
      const { doc } = window.weft;
      const frame = doc.getNodes().find((n) => n.name === 'Actions')!;
      const root = document.querySelector('.gf-artboard-host')!.shadowRoot!;
      const box = (id: string) => root.querySelector(`[data-gf-id="${id}"]`)!.getBoundingClientRect();
      const scale = box(frame.id).height / 300;
      const [a, b] = doc.getChildren(frame.id).map((n) => box(n.id));
      return [a!.top - box(frame.id).top, b!.top - a!.bottom, box(frame.id).bottom - b!.bottom].map((v) => Math.round(v / scale));
    });

  await expect(lines).toHaveCount(0);
  await layout.getByLabel('Wrap').check();
  expect(await styles(page, 'Actions')).toMatchObject({ flexWrap: 'wrap', alignContent: 'start', alignItems: 'start' });
  await expect(lines).toHaveValue('start');
  await expect.poll(async () => (await room()).slice(0, 2)).toEqual([0, 8]);
  // The pad moves the lines as one.
  await layout.getByRole('button', { name: 'Align bottom left' }).click();
  await expect.poll(async () => (await room()).slice(1)).toEqual([8, 0]);
  await layout.getByRole('button', { name: 'Align middle left' }).click();
  await expect.poll(async () => { const [top, gap, bottom] = await room(); return gap === 8 && Math.abs(top! - bottom!) <= 1; }).toBe(true);
  await expect(pressed).toHaveAttribute('aria-label', 'Align middle left');

  // While it wraps, the menu that moves the lines comes first; the other works inside each line.
  const menus = () => layout.locator('select').evaluateAll((all) => all.map((el) => el.getAttribute('aria-label')));
  expect(await menus()).toEqual(['Justify content', 'Align content', 'Align items']);
  await lines.selectOption('end');
  await expect.poll(async () => (await room()).slice(1)).toEqual([8, 0]);
  await expect(pressed).toHaveAttribute('aria-label', 'Align bottom left');
  await layout.getByLabel('Align items').selectOption('start');
  expect(await styles(page, 'Actions')).toMatchObject({ alignContent: 'end', alignItems: 'start' });
  await expect(layout.locator('label', { hasText: 'Align items' })).toHaveAttribute('title', 'Within each row. Only shows if items differ in height.\nalign-items: start');

  // Every option is real, and spreading the lines is still there to choose.
  expect(await lines.evaluate((el) => [...(el as HTMLSelectElement).options].map((o) => o.value).filter((v) => !CSS.supports('align-content', v)))).toEqual([]);
  await expect(layout.getByText('Gap', { exact: true })).toBeVisible();
  for (const v of ['space-evenly', 'space-between']) await lines.selectOption(v);
  await expect(layout.getByText('Gap (at least)')).toBeVisible();
  await expect.poll(async () => { const [top, gap, bottom] = await room(); return top === 0 && bottom === 0 && gap! > 100; }).toBe(true);
  await expect(pressed).toHaveCount(3);

  // A layer that wraps without saying where its lines go shows what CSS does, and one click settles it.
  await setStyles(page, 'Actions', { alignContent: null, alignItems: 'start' });
  await expect(lines).toHaveValue('stretch');
  await expect(layout.getByText('Gap (at least)')).toBeVisible();
  await layout.getByRole('button', { name: 'Align top left' }).click();
  await expect.poll(async () => (await room()).slice(0, 2)).toEqual([0, 8]);

  await layout.getByLabel('Wrap').uncheck();
  expect(await styles(page, 'Actions')).not.toHaveProperty('alignContent');
  expect(await menus()).toEqual(['Justify content', 'Align items']);
  await page.evaluate(() => window.weft.history.undo());
  expect(await styles(page, 'Actions')).toMatchObject({ flexWrap: 'wrap', alignContent: 'start' });
});

test('size: Fill, Hug and Fixed write the CSS that does it where the layer sits', async ({ page }) => {
  await open(page);
  await select(page, 'Get started');
  await design(page);
  const width = page.getByLabel('Width mode');
  const box = () => page.evaluate(() => {
    const { doc } = window.weft;
    const el = document.querySelector('[data-artboard-id]')!.querySelector('.gf-artboard-host')!.shadowRoot!.querySelector<HTMLElement>(`[data-gf-id="${doc.getNodes().find((n) => n.name === 'Get started')!.id}"]`)!;
    return el.offsetWidth;
  });
  await expect(width).toHaveValue('hug');
  const hugged = await box();
  await width.selectOption('fill');
  expect(await styles(page, 'Get started')).toMatchObject({ flex: '1' });
  await expect.poll(box).toBeGreaterThan(hugged * 2);
  // Fixed starts from the size it has, so nothing jumps.
  const filled = await box();
  await width.selectOption('fixed');
  const fixed = await styles(page, 'Get started');
  expect(fixed).not.toHaveProperty('flex');
  expect(fixed.width).toBe(`${filled}px`);
  await type(page, 'Width', '200');
  await expect.poll(box).toBe(200);
  await width.selectOption('hug');
  expect(await styles(page, 'Get started')).not.toHaveProperty('width');
  await expect.poll(box).toBe(hugged);
});

test('spacing: one side changes without moving the others, however they were written', async ({ page }) => {
  await open(page);
  await setStyles(page, 'Hero visual', { padding: '8px', paddingLeft: '20px' });
  await select(page, 'Hero visual');
  await design(page);
  // Uneven sides open one by one.
  await expect(page.getByLabel('Padding left', { exact: true })).toHaveValue('20');
  await type(page, 'Padding left', 'space-1');
  const after = await styles(page, 'Hero visual');
  expect(after).toMatchObject({ padding: '8px 8px 8px var(--space-1)' });
  expect(after).not.toHaveProperty('paddingLeft');
  await page.evaluate(() => window.weft.history.undo());
  expect(await styles(page, 'Hero visual')).toMatchObject({ padding: '8px', paddingLeft: '20px' });

  // A token from the list.
  await page.getByRole('button', { name: 'Padding top: choose a token' }).click();
  await page.getByTestId('token-picker').getByRole('option').filter({ hasText: '16px' }).click();
  expect(await styles(page, 'Hero visual')).toMatchObject({ padding: 'var(--space-4) 8px 8px' , paddingLeft: '20px' });
});

test('fill, border, outline and corners', async ({ page }) => {
  await open(page);
  await select(page, 'Hero visual');
  await design(page);
  await page.getByRole('button', { name: '+ Gradient' }).click();
  await page.getByRole('button', { name: 'Gradient 1: edit' }).click();
  await type(page, 'Gradient 1 angle', '45');
  await type(page, 'Stop 2 position', '80');
  await page.getByRole('button', { name: 'Add border' }).click();
  expect(await styles(page, 'Hero visual')).toMatchObject({
    backgroundImage: 'linear-gradient(45deg, var(--color-primary), var(--color-tertiary) 80%)',
    border: '1px solid var(--color-outline-variant)',
  });
  await page.getByRole('button', { name: 'Weight: edit each one' }).click();
  for (const side of ['top', 'left', 'right']) await type(page, `Weight ${side}`, '0');
  await type(page, 'Weight bottom', '3');
  await page.getByLabel('Border style').selectOption('dashed');
  await page.getByRole('button', { name: 'Add outline' }).click();
  await type(page, 'Outline offset', '6');
  await page.getByLabel('Corner shape').selectOption('squircle');
  const drawn = await page.evaluate(() => {
    const id = window.weft.doc.getNodes().find((n) => n.name === 'Hero visual')!.id;
    const el = document.querySelector('.gf-artboard-host')!.shadowRoot!.querySelector(`[data-gf-id="${id}"]`)!;
    const c = getComputedStyle(el);
    return { bottom: `${c.borderBottomWidth} ${c.borderBottomStyle}`, top: c.borderTopWidth, outline: `${c.outlineWidth} ${c.outlineStyle} ${c.outlineOffset}` };
  });
  expect(drawn).toEqual({ bottom: '3px dashed', top: '0px', outline: '2px solid 6px' });
  await page.screenshot({ path: 'test-results/m7-design-view.png' });

  await page.getByRole('button', { name: 'Remove border' }).click();
  await page.getByRole('button', { name: 'Remove outline' }).click();
  await page.getByRole('button', { name: 'Remove gradient 1' }).click();
  expect(await styles(page, 'Hero visual')).toEqual({
    minHeight: '320px',
    backgroundColor: 'var(--color-surface-container)',
    borderRadius: 'var(--radius-xl)',
    cornerShape: 'squircle',
  });
});

test('several layers at once, in one undo step', async ({ page }) => {
  await open(page);
  await select(page, 'Get started', 'Read the docs');
  await design(page);
  await expect(page.getByRole('button', { name: 'Background color: Mixed' })).toBeVisible();
  const before = [await styles(page, 'Get started'), await styles(page, 'Read the docs')];
  await type(page, 'Padding left and right', '40');
  for (const name of ['Get started', 'Read the docs']) expect(await styles(page, name)).toMatchObject({ padding: 'var(--space-3) 40px' });
  await page.evaluate(() => window.weft.history.undo());
  expect([await styles(page, 'Get started'), await styles(page, 'Read the docs')]).toEqual(before);
});

test('what it can not edit is said, not hidden', async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    const { doc } = window.weft;
    const id = (name: string) => doc.getNodes().find((n) => n.name === name)!.id;
    doc.updateNode(id('Hero visual'), { styles: { borderRadius: '40px / 10px', opacity: '0.5' }, breakpoints: { mobile: { display: 'none' } }, states: { hover: { opacity: '1' } } });
    doc.updateNode(id('Actions'), { component: true });
    doc.updateNode(id('Get started'), { bind: { styles: { backgroundColor: 'fill' } } });
  });
  await select(page, 'Hero visual');
  await design(page);
  await expect(page.getByTestId('design-corners')).toContainText('written in a way these controls can’t edit');
  await expect(page.getByTestId('design-more').getByRole('listitem')).toHaveText(['Opacity', 'Mobile: 1 change', 'Hover: 1 change']);
  await select(page, 'Get started');
  await expect(page.getByTestId('design-fill')).toContainText('comes from the component prop “fill”');
  await expect(page.getByRole('button', { name: /^Background color/ })).toHaveCount(0);
});

test('a layer with overlapping properties looks the same live as it does drawn fresh', async ({ page }) => {
  await page.goto('/?ephemeral');
  await page.waitForFunction(() => window.weft?.scene.nodes.size > 0);
  const result = await page.evaluate(async () => {
    const { doc } = window.weft;
    const id = doc.getNodes().find((n) => n.name === 'Hero visual')!.id;
    const el = () => document.querySelector('.gf-artboard-host')!.shadowRoot!.querySelector<HTMLElement>(`[data-gf-id="${id}"]`)!;
    const paint = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const seen: string[] = [];
    const step = async (styles: Record<string, string | null>) => {
      doc.updateNode(id, { styles });
      await paint();
      seen.push(getComputedStyle(el()).padding);
    };
    await step({ padding: '8px', paddingLeft: '20px' });
    await step({ padding: '10px' });
    await step({ paddingLeft: null });
    return seen;
  });
  expect(result).toEqual(['8px 8px 8px 20px', '10px 10px 10px 20px', '10px']);
});
