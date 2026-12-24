import { expect, test, type Page } from '@playwright/test';

/** Three artboards at a 20% camera: A (seeded) left, B and C stacked on the right. */
async function open(page: Page) {
  await page.goto('/?ephemeral');
  await page.waitForFunction(() => window.weft?.scene.nodes.size > 0);
  const ids = await page.evaluate(() => {
    const { doc, editor } = window.weft;
    const a = doc.getChildren(null)[0]!.id;
    const make = (name: string, y: number) =>
      doc.createNode({ type: 'frame', name, frame: { x: 1400, y, width: 400, height: 300 }, styles: { backgroundColor: '#fff' } });
    const b = make('B', 0);
    const c = make('C', 400);
    editor.getState().setCamera({ x: 40, y: 40, zoom: 0.2 });
    editor.getState().select([]);
    return { a, b, c };
  });
  const box = (await page.getByTestId('canvas').boundingBox())!;
  return { ids, at: (x: number, y: number) => ({ x: box.x + x, y: box.y + y }) };
}

const selection = (page: Page) => page.evaluate(() => window.weft.editor.getState().selection);
const frames = (page: Page) =>
  page.evaluate(() => Object.fromEntries(window.weft.doc.getChildren(null).map((n) => [n.name, n.frame!])));

test('marquee on empty canvas selects the artboards it touches', async ({ page }) => {
  const { ids, at } = await open(page);
  const from = at(440, 220);
  const to = at(310, 50);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await expect(page.locator('.gf-box-draft')).toBeVisible();
  await page.mouse.up();
  await expect(page.locator('.gf-box-draft')).toHaveCount(0);
  expect(new Set(await selection(page))).toEqual(new Set([ids.b, ids.c]));
  await expect(page.getByTestId('group-box')).toBeVisible();
});

test('dragging one selected artboard moves the whole selection as one undo step', async ({ page }) => {
  const { ids, at } = await open(page);
  await page.evaluate(([b, c]) => window.weft.editor.getState().select([b!, c!]), [ids.b, ids.c]);
  const before = await frames(page);
  const grab = at(360, 70); // inside B
  await page.keyboard.down('ControlOrMeta'); // no snapping
  await page.mouse.move(grab.x, grab.y);
  await page.mouse.down();
  await page.mouse.move(grab.x + 40, grab.y + 20, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.up('ControlOrMeta');
  const after = await frames(page);
  expect(after.B).toMatchObject({ x: before.B!.x + 200, y: before.B!.y + 100 });
  expect(after.C).toMatchObject({ x: before.C!.x + 200, y: before.C!.y + 100 });
  expect(new Set(await selection(page))).toEqual(new Set([ids.b, ids.c]));
  await page.evaluate(() => window.weft.history.undo());
  expect(await frames(page)).toEqual(before);
});

test('a plain click inside a multi-selection narrows it; shift-click toggles; ⌘A selects siblings', async ({ page }) => {
  const { ids, at } = await open(page);
  await page.evaluate(([b, c]) => window.weft.editor.getState().select([b!, c!]), [ids.b, ids.c]);
  const p = at(360, 70);
  await page.mouse.click(p.x, p.y);
  expect(await selection(page)).toEqual([ids.b]);

  const q = at(360, 140); // inside C
  await page.keyboard.down('Shift');
  await page.mouse.click(q.x, q.y);
  await page.keyboard.up('Shift');
  expect(new Set(await selection(page))).toEqual(new Set([ids.b, ids.c]));

  await page.keyboard.press('ControlOrMeta+a');
  expect(new Set(await selection(page))).toEqual(new Set([ids.a, ids.b, ids.c]));
});

test('multi-select Inspector shows shared values and Mixed conflicts, edits all selected layers in one undo step', async ({ page }) => {
  await page.goto('/?ephemeral');
  await page.waitForFunction(() => window.weft?.scene.nodes.size > 0);

  // Pick two feature headings and give them one shared style (fontWeight), one conflicting style (fontSize), and one partial style (letterSpacing).
  const [t1, t2] = await page.evaluate(() => {
    const { doc, editor } = window.weft;
    const headings = doc.getNodes().filter((n) => n.type === 'text' && n.tag === 'h2');
    const a = headings[0]!.id;
    const b = headings[1]!.id;
    doc.updateNode(a, { styles: { fontSize: '18px', fontWeight: '600', color: '#111111', letterSpacing: '0.02em' } });
    doc.updateNode(b, { styles: { fontSize: '24px', fontWeight: '600', color: '#555555' } });
    editor.getState().select([a, b]);
    return [a, b] as const;
  });

  const inspector = page.getByTestId('inspector');
  await expect(inspector.getByTestId('selection-count')).toHaveText('2 selected');
  await expect(inspector.getByLabel('Tag')).toHaveValue('h2');

  // Shared style shows its value; conflicting & partial styles show Mixed.
  const base = inspector.locator('[data-breakpoint="base"]');
  await expect(base.getByLabel('fontWeight', { exact: true })).toHaveValue('600');
  const fontSizeInput = base.getByLabel('fontSize', { exact: true });
  await expect(fontSizeInput).toHaveValue('');
  await expect(fontSizeInput).toHaveAttribute('placeholder', 'Mixed');
  const colorInput = base.getByLabel('color', { exact: true });
  await expect(colorInput).toHaveAttribute('placeholder', 'Mixed');
  await expect(base.locator('[data-style-prop="color"] .gf-badge')).toHaveText('mixed');
  await expect(base.getByLabel('letterSpacing', { exact: true })).toHaveAttribute('placeholder', 'Mixed');

  await page.screenshot({ path: 'test-results/m3-multiselect-inspector.png' });

  // Focusing and blurring a Mixed input without typing leaves both layers untouched.
  await fontSizeInput.focus();
  await fontSizeInput.blur();
  expect(
    await page.evaluate(([a, b]) => [window.weft.doc.getNode(a!)?.styles.fontSize, window.weft.doc.getNode(b!)?.styles.fontSize], [t1, t2]),
  ).toEqual(['18px', '24px']);

  // Editing a Mixed style applies to every selected layer as one undo step.
  await fontSizeInput.fill('20px');
  await fontSizeInput.press('Enter');
  await expect(fontSizeInput).toHaveValue('20px');
  expect(
    await page.evaluate(([a, b]) => [window.weft.doc.getNode(a!)?.styles.fontSize, window.weft.doc.getNode(b!)?.styles.fontSize], [t1, t2]),
  ).toEqual(['20px', '20px']);

  await page.evaluate(() => window.weft.history.undo());
  expect(
    await page.evaluate(([a, b]) => [window.weft.doc.getNode(a!)?.styles.fontSize, window.weft.doc.getNode(b!)?.styles.fontSize], [t1, t2]),
  ).toEqual(['18px', '24px']);
  await expect(fontSizeInput).toHaveAttribute('placeholder', 'Mixed');

  // Picking a token on a Mixed color applies to both layers in one undo step.
  await base.locator('[data-style-prop="color"] .gf-swatch-btn').click();
  await inspector.getByTestId('token-picker').getByRole('option', { name: 'primary', exact: true }).click();
  expect(
    await page.evaluate(([a, b]) => [window.weft.doc.getNode(a!)?.styles.color, window.weft.doc.getNode(b!)?.styles.color], [t1, t2]),
  ).toEqual(['var(--color-primary)', 'var(--color-primary)']);
  await expect(base.locator('[data-style-prop="color"] .gf-badge')).toHaveText('token');

  // Removing a style clears it from every selected layer in one undo step.
  await base.getByRole('button', { name: 'Remove letterSpacing' }).click();
  expect(
    await page.evaluate(([a, b]) => [window.weft.doc.getNode(a!)?.styles.letterSpacing, window.weft.doc.getNode(b!)?.styles.letterSpacing], [t1, t2]),
  ).toEqual([undefined, undefined]);

  // Adding a style via + Add sets it on every selected layer in one undo step.
  await inspector.getByRole('button', { name: 'Add style property' }).click();
  await inspector.getByLabel('Add style property: search').fill('textAlign');
  await inspector.getByLabel('Add style property: search').press('Enter');
  expect(
    await page.evaluate(([a, b]) => [window.weft.doc.getNode(a!)?.styles.textAlign, window.weft.doc.getNode(b!)?.styles.textAlign], [t1, t2]),
  ).toEqual(['start', 'start']);

  // Changing Text style updates every selected text layer in one undo step.
  await inspector.getByLabel('Text style').selectOption('h3');
  expect(
    await page.evaluate(([a, b]) => [window.weft.doc.getNode(a!)?.styles.fontSize, window.weft.doc.getNode(b!)?.styles.fontSize], [t1, t2]),
  ).toEqual(['var(--font-size-h3)', 'var(--font-size-h3)']);
});

test('multi-selecting frames and artboards supports Mixed selects, themes, and batch artboard presets', async ({ page }) => {
  const { ids } = await open(page);
  await page.evaluate(([b, c]) => {
    const { doc, editor } = window.weft;
    doc.updateNode(b!, { theme: 'dark', styles: { display: 'flex', padding: '16px' } });
    doc.updateNode(c!, { styles: { display: 'grid', padding: '16px' } });
    editor.getState().select([b!, c!]);
  }, [ids.b, ids.c]);

  const inspector = page.getByTestId('inspector');
  await expect(inspector.getByTestId('selection-count')).toHaveText('2 selected');
  // Theme and display are mixed; padding is shared.
  await expect(inspector.getByLabel('Theme', { exact: true })).toHaveValue('__mixed__');
  await expect(inspector.locator('[data-breakpoint="base"]').getByLabel('display', { exact: true })).toHaveValue('__mixed__');
  await expect(inspector.locator('[data-breakpoint="base"]').getByLabel('padding', { exact: true })).toHaveValue('16px');
  // Artboard X & W are shared; Y is mixed.
  await expect(inspector.getByLabel('width', { exact: true })).toHaveValue('400');
  await expect(inspector.getByLabel('y', { exact: true })).toHaveAttribute('placeholder', 'Mixed');

  // Changing display and clicking Mobile width preset update both artboards.
  await inspector.locator('[data-breakpoint="base"]').getByLabel('display', { exact: true }).selectOption('flex');
  await inspector.getByLabel('Theme', { exact: true }).selectOption('dark');
  await inspector.getByRole('button', { name: 'Mobile', exact: true }).click();

  const updated = await page.evaluate(([b, c]) => {
    const nb = window.weft.doc.getNode(b!)!;
    const nc = window.weft.doc.getNode(c!)!;
    return {
      displays: [nb.styles.display, nc.styles.display],
      themes: [nb.theme, nc.theme],
      widths: [nb.frame!.width, nc.frame!.width],
    };
  }, [ids.b, ids.c]);
  expect(updated).toEqual({ displays: ['flex', 'flex'], themes: ['dark', 'dark'], widths: [390, 390] });
});
