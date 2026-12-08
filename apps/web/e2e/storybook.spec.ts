import { expect, test } from '@playwright/test';
import { startExampleStorybook } from '../../../examples/storybook/server.mjs';

let sb: { url: string; close: () => Promise<void> };

test.beforeAll(async () => {
  sb = await startExampleStorybook(0);
});

test.afterAll(async () => {
  await sb.close();
});

test('Storybook: connect in Components tab, insert 1:1 components, edit props, and interact live', async ({ page }, info) => {
  const docName = `sb-e2e-${info.workerIndex}-${Date.now()}`;
  await page.goto(`/?doc=${docName}`);
  await expect(page.getByTestId('connection')).toHaveText('Live');
  await page.waitForFunction(() => window.weft.scene.nodes.size > 0);

  // Set up a clean showcase artboard so our screenshot is crystal clear.
  const boardId = await page.evaluate(() => {
    const { doc, editor } = window.weft;
    for (const a of doc.getChildren(null)) doc.deleteNodes([a.id]);
    const board = doc.createNode({
      type: 'frame',
      tag: 'main',
      name: 'Storybook Showcase',
      frame: { x: 0, y: 0, width: 460, height: 340, heightMode: 'hug' },
      styles: {
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'flex-start',
        gap: '16px',
        padding: '28px',
        backgroundColor: '#f8fafc',
        borderRadius: '16px',
      },
    });
    doc.createNode({
      type: 'text',
      tag: 'h2',
      parentId: board,
      text: 'Live Storybook Components',
      styles: { fontSize: '20px', fontWeight: '700', color: '#0f172a', margin: '0' },
    });
    editor.getState().setCamera({ x: 180, y: 120, zoom: 1 });
    editor.getState().select([board]);
    return board;
  });

  // 1. Switch to Components tab and connect our Storybook server.
  await page.getByTestId('components-tab').click();
  const sbPanel = page.getByTestId('storybook-browser');
  await sbPanel.getByLabel('Storybook URL').fill(sb.url);
  await sbPanel.getByRole('button', { name: /Connect|Sync/ }).click();

  // Stories load and group cleanly.
  await expect(page.getByTestId('storybook-item-components-profilecard--default')).toBeVisible();
  await expect(page.getByTestId('storybook-item-components-button--primary')).toBeVisible();

  // 2. Insert ProfileCard and Button directly onto the showcase artboard.
  await page.getByTestId('insert-storybook-components-profilecard--default').click();
  await page.waitForFunction(() => [...window.weft.scene.nodes.values()].some((n) => n.storybook?.storyId === 'components-profilecard--default'));

  await page.getByTestId('insert-storybook-components-button--primary').click();
  await page.waitForFunction(() => [...window.weft.scene.nodes.values()].some((n) => n.storybook?.storyId === 'components-button--primary'));

  const btnId = await page.evaluate(() => [...window.weft.scene.nodes.values()].find((n) => n.storybook?.storyId === 'components-button--primary')!.id);
  const firstSnapSrc = await page.evaluate((id) => window.weft.scene.nodes.get(id)!.storybook!.snapshot!.src, btnId);
  expect(firstSnapSrc).toMatch(/^asset:[0-9a-f]{64}\.png$/);

  // 3. Edit props in the Inspector (text + select variant) and verify the snapshot updates automatically.
  const inspector = page.getByTestId('storybook-props');
  await expect(inspector).toBeVisible();
  const labelInput = inspector.getByLabel('label');
  await labelInput.fill('Ship v2.0');
  await labelInput.press('Enter');
  await inspector.getByLabel('variant').selectOption('danger');

  await expect
    .poll(() => page.evaluate((id) => window.weft.scene.nodes.get(id)!.storybook!.snapshot!.src, btnId))
    .not.toBe(firstSnapSrc);

  // Screenshot Edit mode with Components panel + 1:1 rendered Storybook cards + Inspector props!
  await page.screenshot({ path: 'test-results/m5-storybook.png' });

  // 4. Turn on Interact mode -> swaps to the live Storybook <iframe> and handles real clicks!
  await page.evaluate((id) => window.weft.editor.getState().setInteracting(id, true), boardId);
  const frameLoc = page.locator(`[data-testid="artboard-${boardId}"]`).locator(`[data-gf-id="${btnId}"] iframe`);
  await expect(frameLoc).toBeVisible();
  const iframeBtn = page.locator(`[data-testid="artboard-${boardId}"]`).frameLocator(`[data-gf-id="${btnId}"] iframe`).locator('button');
  await expect(iframeBtn).toHaveText('Ship v2.0');
  await iframeBtn.click();
  await expect(iframeBtn).toHaveText('Ship v2.0 (1)');
  await page.screenshot({ path: 'test-results/m5-storybook-interact.png' });
});
