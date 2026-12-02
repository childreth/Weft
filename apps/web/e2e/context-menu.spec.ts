import { expect, test, type Page } from '@playwright/test';

const menu = (page: Page) => page.getByTestId('context-menu');
const item = (page: Page, name: string) => menu(page).getByRole('menuitem', { name });

test('context menu copies, pastes here, and pastes to replace', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/?ephemeral');
  await page.waitForFunction(() => window.weft?.scene.nodes.size > 0);
  await page.evaluate(() => window.weft.editor.getState().setCamera({ x: 120, y: 40, zoom: 0.5 }));

  // Right-clicking a layer selects it.
  await page.locator('figure').click({ button: 'right' });
  await expect(menu(page)).toBeVisible();
  expect(await page.evaluate(() => window.weft.doc.getNode(window.weft.editor.getState().selection[0]!)?.tag)).toBe('figure');
  await expect(menu(page).getByRole('menuitem')).toHaveText([/Copy/, /Paste here/, 'Paste to replace', /Create component/]);
  await expect(item(page, 'Go to component')).toHaveCount(0);
  await item(page, 'Copy').click();
  await expect(menu(page)).toHaveCount(0);

  // Paste here on the copied layer itself: right after it.
  await page.locator('figure').first().click({ button: 'right' });
  await item(page, 'Paste here').click();
  await expect(page.locator('.gf-artboard-host figure')).toHaveCount(2);

  // Paste to replace: the heading gives way to the figure, one undo step.
  await page.locator('h1').click({ button: 'right' });
  await item(page, 'Paste to replace').click();
  await expect(page.locator('.gf-artboard-host h1')).toHaveCount(0);
  await expect(page.locator('.gf-artboard-host figure')).toHaveCount(3);
  await page.keyboard.press('Meta+z');
  await expect(page.locator('.gf-artboard-host h1')).toHaveCount(1);
  await expect(page.locator('.gf-artboard-host figure')).toHaveCount(2);

  // An artboard copied, then pasted on the empty canvas, lands where you clicked.
  const canvas = (await page.getByTestId('canvas').boundingBox())!;
  await page.locator('.gf-artboard-label').first().click({ button: 'right' });
  await item(page, 'Copy').click();
  await page.mouse.click(canvas.x + 300, canvas.y + 600, { button: 'right' });
  await expect(item(page, 'Paste to replace')).toBeDisabled();
  await item(page, 'Paste here').click();
  await expect.poll(() => page.evaluate(() => window.weft.doc.getChildren(null).length)).toBe(2);
  const frames = await page.evaluate(() => window.weft.doc.getChildren(null).map((n) => n.frame));
  expect(frames).toHaveLength(2);
  // Camera x 120, y 40 at 50%: (300, 600) on screen is (360, 1120) on the canvas.
  expect(frames[1]).toMatchObject({ x: 360, y: 1120 });

  // Escape closes without doing anything.
  await page.mouse.click(canvas.x + 300, canvas.y + 600, { button: 'right' });
  await page.keyboard.press('Escape');
  await expect(menu(page)).toHaveCount(0);
});

test('context menu on an instance goes to its component or detaches it', async ({ page }) => {
  await page.goto('/?ephemeral');
  await page.waitForFunction(() => window.weft?.scene.nodes.size > 0);
  await page.evaluate(() => window.weft.editor.getState().setCamera({ x: 120, y: 40, zoom: 0.5 }));
  const ids = await page.evaluate(() => {
    const { doc } = window.weft;
    const root = doc.getChildren(null)[0]!.id;
    const main = doc.createNode({ type: 'frame', tag: 'article', name: 'Card', parentId: root, component: true, styles: { padding: '16px' } });
    doc.createNode({ type: 'text', parentId: main, text: 'Card title' });
    const copy = doc.createNode({ type: 'frame', name: 'Card copy', parentId: root, instance: { component: main } });
    return { main, copy };
  });
  const instance = page.locator(`.gf-artboard-host [data-gf-id="${ids.copy}"]`);
  await instance.scrollIntoViewIfNeeded();
  await instance.click({ button: 'right' });
  await expect(menu(page).getByRole('menuitem')).toHaveText([
    /Copy/,
    /Paste here/,
    'Paste to replace',
    'Bind text to prop',
    'Edit "Text" in component',
    'Go to component',
    'Detach instance',
  ]);
  await expect(menu(page).getByRole('separator')).toHaveCount(1);
  await page.screenshot({ path: 'test-results/m3-context-menu.png' });

  await item(page, 'Go to component').click();
  expect(await page.evaluate(() => window.weft.editor.getState().selection)).toEqual([ids.main]);

  await instance.click({ button: 'right' });
  await item(page, 'Detach instance').click();
  const detached = await page.evaluate((id) => {
    const { doc } = window.weft;
    return { instance: doc.getNode(id)?.instance, texts: doc.getTree(id)[0]!.children.map((c) => c.text) };
  }, ids.copy);
  expect(detached).toEqual({ instance: undefined, texts: ['Card title'] });
});
