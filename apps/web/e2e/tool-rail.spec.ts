import { expect, test } from '@playwright/test';

test('floating tool rail picks tools and follows shortcuts', async ({ page }) => {
  await page.goto('/?ephemeral');
  await page.waitForFunction(() => window.weft?.scene.nodes.size > 0);
  await page.evaluate(() => window.weft.editor.getState().setCamera({ x: 120, y: 40, zoom: 0.5 }));
  const rail = page.getByTestId('tool-rail');
  const canvas = (await page.getByTestId('canvas').boundingBox())!;
  const railBox = (await rail.boundingBox())!;
  // Floats 1rem in from the canvas's top-left corner.
  expect(Math.round(railBox.x - canvas.x)).toBe(16);
  expect(Math.round(railBox.y - canvas.y)).toBe(16);

  const move = rail.getByRole('button', { name: 'Move' });
  const frame = rail.getByRole('button', { name: 'Frame' });
  await expect(move).toHaveAttribute('aria-pressed', 'true');
  await frame.click();
  await expect(frame).toHaveAttribute('aria-pressed', 'true');
  await expect(move).toHaveAttribute('aria-pressed', 'false');
  await expect(rail.getByRole('button', { name: 'Image' })).toBeVisible();
  await expect(page.locator('.gf-toolbar').getByRole('button', { name: /Image/ })).toHaveCount(0);
  await page.screenshot({ path: 'test-results/m3-tool-rail.png' });

  // The click didn't take focus from the canvas: a drag draws a frame, then V goes back to Move.
  await page.mouse.move(canvas.x + 860, canvas.y + 100);
  await page.mouse.down();
  await page.mouse.move(canvas.x + 960, canvas.y + 250, { steps: 5 });
  await page.mouse.up();
  expect(await page.evaluate(() => window.weft.doc.getChildren(null).length)).toBe(2);
  await page.keyboard.press('v');
  await expect(move).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('t');
  await expect(rail.getByRole('button', { name: 'Text' })).toHaveAttribute('aria-pressed', 'true');
});
