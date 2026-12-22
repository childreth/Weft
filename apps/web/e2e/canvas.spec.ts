import { expect, test, type Page } from '@playwright/test';

async function open(page: Page) {
  await page.goto('/?ephemeral');
  await page.waitForFunction(() => window.weft?.scene.nodes.size > 0);
  // Pin the camera so screen coordinates are predictable: artboard at (0,0), 50%.
  await page.evaluate(() => window.weft.editor.getState().setCamera({ x: 40, y: 40, zoom: 0.5 }));
  return (await page.getByTestId('canvas').boundingBox())!;
}

const rootIds = (page: Page) =>
  page.evaluate(() => window.weft.doc.getChildren(null).map((n) => n.id));

test('renders the seeded artboard as real DOM inside a shadow root', async ({ page }) => {
  await open(page);
  const h1 = page.locator('h1');
  await expect(h1).toHaveText("Design in the browser's own layout engine.");
  const info = await h1.evaluate((el) => ({
    inShadow: el.getRootNode() instanceof ShadowRoot,
    columns: getComputedStyle(el.closest('section')!).gridTemplateColumns,
    accent: getComputedStyle(el.getRootNode() instanceof ShadowRoot ? (el.getRootNode() as ShadowRoot).host : el)
      .getPropertyValue('--color-primary')
      .trim(),
  }));
  expect(info.inShadow).toBe(true);
  expect(info.columns.split(' ')).toHaveLength(2);
  expect(info.accent).toBe('#004ac6');
  await expect(page.locator('button', { hasText: 'Get started' })).toHaveCSS('background-color', 'rgb(0, 74, 198)');
});

test('frame tool drag creates an artboard; undo and redo', async ({ page }) => {
  const box = await open(page);
  await page.keyboard.press('f');
  await page.mouse.move(box.x + 760, box.y + 100);
  await page.mouse.down();
  await page.mouse.move(box.x + 860, box.y + 250, { steps: 5 });
  await page.mouse.up();
  const ids = await rootIds(page);
  expect(ids).toHaveLength(2);
  const created = await page.evaluate((id) => window.weft.doc.getNode(id)!.frame, ids[1]!);
  expect(created).toEqual({ x: 1440, y: 120, width: 200, height: 300 });
  await expect(page.locator('.gf-size-badge')).toHaveText('200 × 300');

  await page.keyboard.press('Meta+z');
  expect(await rootIds(page)).toHaveLength(1);
  await page.keyboard.press('Meta+Shift+z');
  expect(await rootIds(page)).toHaveLength(2);
});

test('text tool inserts editable text into the clicked container', async ({ page }) => {
  await open(page);
  const nav = page.locator('nav');
  await page.keyboard.press('t');
  await nav.click();
  await page.keyboard.type('Blog');
  await page.keyboard.press('Enter');
  await expect(nav.locator('p')).toHaveText('Blog');
  const parentTag = await page.evaluate(() => {
    const { doc, editor } = window.weft;
    const node = doc.getNode(editor.getState().selection[0]!)!;
    return doc.getNode(node.parentId!)!.tag;
  });
  expect(parentTag).toBe('nav');

  // Insert + typing is a single undo step.
  await page.keyboard.press('Meta+z');
  await expect(nav.locator('p')).toHaveCount(0);
});

test('double-click edits existing text', async ({ page }) => {
  await open(page);
  const title = page.locator('h2', { hasText: 'Governed tokens' });
  await title.dblclick();
  await page.keyboard.press('Meta+a');
  await page.keyboard.type('Token governance');
  await page.keyboard.press('Escape');
  await expect(page.locator('h2', { hasText: 'Token governance' })).toBeVisible();
});

test('drag artboard label to move it; resize with a handle', async ({ page }) => {
  const box = await open(page);
  // Clear of the floating tool rail in the canvas's top-left corner.
  await page.evaluate(() => window.weft.editor.getState().setCamera({ x: 120, y: 40, zoom: 0.5 }));
  const label = page.locator('.gf-artboard-label').first();
  const lb = (await label.boundingBox())!;
  await page.mouse.move(lb.x + 10, lb.y + lb.height / 2);
  await page.mouse.down();
  await page.mouse.move(lb.x + 110, lb.y + lb.height / 2 + 50, { steps: 5 });
  await page.mouse.up();
  const frame = () => page.evaluate(() => window.weft.doc.getChildren(null)[0]!.frame!);
  expect(await frame()).toMatchObject({ x: 200, y: 100 });

  const handle = page.locator('[data-handle="e"]');
  const hb = (await handle.boundingBox())!;
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
  await page.mouse.down();
  await page.mouse.move(hb.x + hb.width / 2 - 160, hb.y + hb.height / 2, { steps: 5 });
  await page.mouse.up();
  expect((await frame()).width).toBe(960);
  expect(box.width).toBeGreaterThan(0);
});

test('inspector edits styles and rejects unknown values', async ({ page }) => {
  await open(page);
  await page.locator('figure').click();
  const inspector = page.getByTestId('inspector');
  await expect(inspector.getByLabel('Name')).toHaveValue('Hero visual');
  const bg = inspector.getByLabel('backgroundColor', { exact: true });
  await bg.fill('var(--color-accent)');
  await bg.press('Enter');
  await expect(page.locator('figure')).toHaveCSS('background-color', 'rgb(0, 74, 198)');
  await expect(inspector.locator('[data-style-prop="backgroundColor"] .gf-badge')).toHaveText('token');

  await bg.fill('#ff0000');
  await bg.press('Enter');
  await expect(inspector.locator('[data-style-prop="backgroundColor"] .gf-badge')).toHaveText('raw');
});

test('agent API edits show up live on the canvas', async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    const { agent } = window.weft;
    const [page] = agent.getTree();
    const features = page!.children.find((c) => c.name === 'Features')!;
    agent.updateNode(features.id, { styles: { gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))' } });
    const card = agent.createNode({ type: 'frame', tag: 'article', parentId: features.id, name: 'Agent card' });
    agent.createNode({ type: 'text', tag: 'h2', parentId: card, text: 'Added by an agent' });
  });
  await expect(page.locator('h2', { hasText: 'Added by an agent' })).toBeVisible();
  // Agent edits are not on the user's undo stack.
  expect(await page.evaluate(() => window.weft.history.canUndo())).toBe(false);
});

test('wheel pans and pinch zooms around the cursor', async ({ page }) => {
  const box = await open(page);
  await page.mouse.move(box.x + 200, box.y + 200);
  await page.mouse.wheel(0, 100);
  expect(await page.evaluate(() => window.weft.editor.getState().camera.y)).toBe(-60);

  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -50);
  await page.keyboard.up('Control');
  const cam = await page.evaluate(() => window.weft.editor.getState().camera);
  expect(cam.zoom).toBeGreaterThan(0.5);
  // Canvas point under the cursor stays put: (200-40)/0.5 = 320 before the zoom.
  expect((200 - cam.x) / cam.zoom).toBeCloseTo(320, 3);
});

test('screenshot', async ({ page }) => {
  await page.goto('/?ephemeral');
  await page.waitForFunction(() => window.weft?.scene.nodes.size > 0);
  await page.keyboard.press('Shift+Digit1');
  await page.locator('h1').click();
  await page.screenshot({ path: 'test-results/m1-editor.png' });
});

test('⌘0 zooms to 100% centred on the selection; ⇧2 fits any selected layer', async ({ page }) => {
  await open(page);
  const ids = await page.evaluate(() => Object.fromEntries(window.weft.doc.getNodes().map((n) => [n.name, n.id])) as Record<string, string>);
  // Centre of an artboard's rendered box, relative to the canvas centre (0 = centred).
  const offCentre = (id: string) =>
    page.evaluate((id) => {
      const canvas = document.querySelector('[data-canvas]')!.getBoundingClientRect();
      const box = document.querySelector(`[data-artboard-id="${id}"]`)!.getBoundingClientRect();
      return { x: box.left + box.width / 2 - (canvas.left + canvas.width / 2), y: box.top + box.height / 2 - (canvas.top + canvas.height / 2) };
    }, id);

  const board = ids['Landing — Desktop']!;
  await page.evaluate((s) => window.weft.editor.getState().select(s), [board]);
  await page.evaluate(() => window.weft.editor.getState().setCamera({ x: -2000, y: -1500, zoom: 0.3 }));
  await page.keyboard.press('ControlOrMeta+0');
  expect(await page.evaluate(() => window.weft.editor.getState().camera.zoom)).toBe(1);
  const centred = await offCentre(board);
  expect(Math.abs(centred.x)).toBeLessThan(2);
  expect(Math.abs(centred.y)).toBeLessThan(2);

  // ⇧2 on a card inside the artboard fits that card, zooming in past 100%.
  const card = await page.evaluate(() => window.weft.doc.getNodes().find((n) => n.tag === 'article')!.id);
  await page.evaluate((s) => window.weft.editor.getState().select(s), [card]);
  await page.evaluate(() => window.weft.editor.getState().setCamera({ x: 0, y: 0, zoom: 0.25 }));
  await page.keyboard.press('Shift+Digit2');
  expect(await page.evaluate(() => window.weft.editor.getState().camera.zoom)).toBeGreaterThan(1);
  await page.screenshot({ path: 'test-results/m3-zoom-selection.png' });
});

test("text with no size of its own takes the browser's, as an exported page does, not the editor's", async ({ page, context }) => {
  await page.goto('/?ephemeral');
  await page.waitForFunction(() => window.weft?.scene.nodes.size > 0);
  const id = await page.evaluate(() => {
    const { doc } = window.weft;
    const board = doc.createNode({ type: 'frame', name: 'Plain', frame: { x: 2000, y: 0, width: 400, height: 200 } });
    return doc.createNode({ type: 'text', tag: 'p', parentId: board, text: 'No size set' });
  });
  const type = (el: Element) => [getComputedStyle(el).fontSize, getComputedStyle(el).lineHeight];
  const plain = await context.newPage();
  await plain.setContent('<!doctype html><p>No size set</p>');
  expect(await page.locator(`[data-gf-id="${id}"]`).evaluate(type)).toEqual(await plain.locator('p').evaluate(type));
});
