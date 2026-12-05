import { expect, test, type Page } from '@playwright/test';

const nextFrames = (page: Page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

/** Two artboards: a sign-up form with a link to "Welcome", and the Welcome page. */
async function open(page: Page) {
  await page.goto('/?ephemeral');
  await page.waitForFunction(() => window.weft?.scene.nodes.size > 0);
  const ids = await page.evaluate(() => {
    const { doc, editor } = window.weft;
    for (const a of doc.getChildren(null)) doc.deleteNodes([a.id]);
    const card = { display: 'flex', flexDirection: 'column', gap: '12px', padding: '32px', backgroundColor: 'var(--color-surface)', color: 'var(--color-on-surface)' };
    const form = doc.createNode({ type: 'frame', name: 'Sign up', frame: { x: 0, y: 0, width: 480, height: 420 }, styles: card });
    const title = doc.createNode({ type: 'text', tag: 'h2', parentId: form, text: 'Create an account' });
    doc.createNode({ type: 'frame', tag: 'input', parentId: form, name: 'Email', attributes: { type: 'email', placeholder: 'you@example.com' }, styles: { padding: '8px' } });
    const list = doc.createNode({ type: 'frame', parentId: form, name: 'Scroller', styles: { height: '80px', overflowY: 'auto', backgroundColor: 'var(--color-surface-container)' } });
    for (let i = 1; i <= 8; i++) doc.createNode({ type: 'text', tag: 'p', parentId: list, text: `Plan ${i}` });
    const link = doc.createNode({ type: 'text', tag: 'a', parentId: form, text: 'Continue', attributes: { href: '#welcome' } });
    const welcome = doc.createNode({ type: 'frame', name: 'Welcome', frame: { x: 1400, y: 0, width: 480, height: 420 }, styles: card });
    doc.createNode({ type: 'text', tag: 'h2', parentId: welcome, text: 'Welcome!' });
    editor.getState().setCamera({ x: 120, y: 120, zoom: 1 });
    return { form, title, list, link, welcome };
  });
  await nextFrames(page);
  return ids;
}

const shadow = (page: Page, artboard: string, selector: string) => page.locator(`[data-testid="artboard-${artboard}"]`).locator(selector);
const selection = (page: Page) => page.evaluate(() => window.weft.editor.getState().selection);

test('interact mode: the artboard works like a page, links pan to another artboard, off edits again', async ({ page }) => {
  const { form, title, list, link, welcome } = await open(page);
  const toggle = page.getByTestId(`interact-${form}`);

  // Shown for a selected artboard (or on hover), hidden otherwise.
  await expect(toggle).toHaveCSS('opacity', '0');
  await page.evaluate((id) => window.weft.editor.getState().select([id]), title);
  await nextFrames(page);
  await expect(toggle).toHaveCSS('opacity', '0');
  await page.evaluate((id) => window.weft.editor.getState().select([id]), form);
  await expect(toggle).toHaveCSS('opacity', '1');

  // On: a layer selected inside moves up to the artboard.
  await page.evaluate((id) => window.weft.editor.getState().select([id]), title);
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect(toggle).toHaveText('Interacting');
  expect(await selection(page)).toEqual([form]);

  // Clicking content doesn't select; the input takes focus and typing (Backspace too) stays in it.
  await shadow(page, form, 'h2').click();
  expect(await selection(page)).toEqual([form]);
  await shadow(page, form, 'input').click();
  await page.keyboard.type('ada@example.comx');
  await page.keyboard.press('Backspace');
  await expect(shadow(page, form, 'input')).toHaveValue('ada@example.com');
  expect(await page.evaluate((id) => window.weft.doc.has(id), form)).toBe(true);
  expect(await page.evaluate(() => window.weft.editor.getState().hoveredId)).toBeNull();

  // The wheel scrolls a scrollable box inside instead of panning the canvas.
  const camera = await page.evaluate(() => window.weft.editor.getState().camera);
  const scroller = shadow(page, form, `[data-gf-id="${list}"]`);
  await scroller.hover();
  await page.mouse.wheel(0, 60);
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  expect(await page.evaluate(() => window.weft.editor.getState().camera)).toEqual(camera);
  await page.screenshot({ path: 'test-results/m4-interact.png' });

  // A link to another artboard pans there (same zoom) and turns interact on for it; the editor doesn't navigate.
  await shadow(page, form, `[data-gf-id="${link}"]`).click();
  await expect(page.getByTestId(`interact-${welcome}`)).toHaveAttribute('aria-pressed', 'true');
  expect(page.url()).not.toContain('#welcome');
  const moved = await page.evaluate(() => window.weft.editor.getState().camera);
  expect(moved.zoom).toBe(1);
  expect(moved.x).toBeLessThan(camera.x - 1000);

  // Off: clicks select layers again, and links still don't navigate.
  await page.evaluate((id) => window.weft.editor.getState().setInteracting(id, false), form);
  await page.evaluate(() => window.weft.editor.getState().setCamera({ x: 120, y: 120, zoom: 1 }));
  await nextFrames(page);
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await shadow(page, form, 'h2').click();
  expect(await selection(page)).toEqual([title]);
  await shadow(page, form, `[data-gf-id="${link}"]`).click();
  expect(page.url()).not.toContain('#welcome');
  expect(await selection(page)).toEqual([link]);
});

test('3D hover card tilt follows pointer position in interact mode and resets on leave', async ({ page }) => {
  await page.goto('/?ephemeral');
  await page.waitForFunction(() => window.weft?.scene.nodes.size > 0);
  const cardId = await page.evaluate(() => {
    const { doc, editor } = window.weft;
    for (const a of doc.getChildren(null)) doc.deleteNodes([a.id]);
    const card = doc.createNode({
      type: 'frame',
      tag: 'article',
      name: 'Mage hero card',
      theme: 'dark',
      frame: { x: 0, y: 0, width: 340, height: 440, heightMode: 'fixed' },
      attributes: { 'data-tilt': '16', 'data-tilt-glare': '0.32', 'data-tilt-scale': '1.03' },
      styles: {
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        padding: '24px',
        borderRadius: '20px',
        backgroundImage: 'linear-gradient(155deg, #1e1b4b 0%, #312e81 48%, #0f172a 100%)',
        color: '#f8fafc',
        border: '1px solid rgba(196, 181, 253, 0.35)',
        boxShadow: '0 20px 44px rgba(0, 0, 0, 0.45)',
        overflow: 'hidden',
      },
    });
    doc.createNode({
      type: 'text',
      tag: 'span',
      parentId: card,
      text: 'ARCANE MAGE · LVL 5',
      styles: { fontSize: '11px', letterSpacing: '0.12em', color: '#c4b5fd', fontWeight: '700' },
    });
    doc.createNode({
      type: 'text',
      tag: 'h2',
      parentId: card,
      text: 'Aeliana Moonwhisper',
      styles: { fontSize: '28px', lineHeight: '1.15', margin: '0', color: '#ffffff' },
    });
    doc.createNode({
      type: 'text',
      tag: 'p',
      parentId: card,
      text: 'Hover anywhere over the card to tilt in 3D with cursor-tracked glare.',
      styles: { fontSize: '14px', lineHeight: '1.5', color: '#cbd5e1', margin: '0' },
    });
    editor.getState().setCamera({ x: 260, y: 120, zoom: 1 });
    editor.getState().setInteracting(card, true);
    return card;
  });
  await nextFrames(page);

  const cardEl = shadow(page, cardId, `[data-gf-id="${cardId}"]`);
  const box = (await cardEl.boundingBox())!;
  expect(box).toBeTruthy();

  // Move pointer near the top-right corner of the card -> positive rotateX and positive rotateY.
  await page.mouse.move(box.x + box.width * 0.85, box.y + box.height * 0.15);
  await page.waitForTimeout(120);

  const state = await cardEl.evaluate((el) => ({
    tilting: el.hasAttribute('data-gf-tilting'),
    rx: el.style.getPropertyValue('--weft-tilt-rx'),
    ry: el.style.getPropertyValue('--weft-tilt-ry'),
    transform: getComputedStyle(el).transform,
  }));
  expect(state.tilting).toBe(true);
  expect(parseFloat(state.rx)).toBeGreaterThan(5);
  expect(parseFloat(state.ry)).toBeGreaterThan(5);
  expect(state.transform).toContain('matrix3d');

  await page.screenshot({ path: 'test-results/m5-card-tilt.png' });

  // Move pointer outside the card -> tilts smoothly back to flat.
  await page.mouse.move(box.x - 80, box.y - 80);
  await nextFrames(page);
  await expect(cardEl).not.toHaveAttribute('data-gf-tilting');
});
