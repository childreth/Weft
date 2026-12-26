import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { startExampleStorybook } from '../../../examples/storybook/server.mjs';
import { markLayers } from './exported';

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

  // Screenshot Edit mode with Components panel + 1:1 Shadow DOM Storybook cards + Inspector props!
  const artboard = page.locator(`[data-testid="artboard-${boardId}"]`);
  // Zero iframes in default Shadow DOM mode!
  await expect(artboard.locator('iframe')).toHaveCount(0);
  await expect(artboard.locator(`[data-gf-id="${btnId}"] .weft-sb-host`)).toBeVisible();
  await expect(artboard.locator(`[data-gf-id="${btnId}"] .weft-sb-host >> button`)).toHaveText('Ship v2.0');
  await page.screenshot({ path: 'test-results/m5-storybook.png' });

  // 4. Turn on Interact mode -> stays in Shadow DOM (zero iframes) by default!
  await page.evaluate((id) => window.weft.editor.getState().setInteracting(id, true), boardId);
  await expect(artboard.locator('iframe')).toHaveCount(0);
  await expect(artboard.locator(`[data-gf-id="${btnId}"] .weft-sb-host >> button`)).toHaveText('Ship v2.0');
  await page.screenshot({ path: 'test-results/m5-storybook-interact.png' });

  // 5. Opt in to "Live JS iframe" in Inspector -> swaps to live Storybook iframe and runs click JS!
  await inspector.getByLabel('Live JS iframe').check();
  const frameLoc = artboard.locator(`[data-gf-id="${btnId}"] iframe`);
  await expect(frameLoc).toBeVisible();
  const iframeBtn = artboard.frameLocator(`[data-gf-id="${btnId}"] iframe`).locator('button');
  await expect(iframeBtn).toHaveText('Ship v2.0');
  await iframeBtn.click();
  await expect(iframeBtn).toHaveText('Ship v2.0 (1)');
});

test('Storybook slots: drop real editable Weft layers into default & named slots and switch slots in Inspector', async ({ page }, info) => {
  const docName = `sb-slots-${info.workerIndex}-${Date.now()}`;
  await page.goto(`/?doc=${docName}`);
  await expect(page.getByTestId('connection')).toHaveText('Live');
  await page.waitForFunction(() => window.weft.scene.nodes.size > 0);

  const boardId = await page.evaluate(() => {
    const { doc, editor } = window.weft;
    for (const a of doc.getChildren(null)) doc.deleteNodes([a.id]);
    const board = doc.createNode({
      type: 'frame',
      tag: 'main',
      name: 'Storybook Slots',
      frame: { x: 0, y: 0, width: 460, height: 340, heightMode: 'hug' },
      styles: {
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'flex-start',
        gap: '16px',
        padding: '28px',
        backgroundColor: '#f1f5f9',
        borderRadius: '16px',
      },
    });
    editor.getState().setCamera({ x: 180, y: 120, zoom: 1 });
    editor.getState().select([board]);
    return board;
  });

  // Connect Storybook and insert Components/Card (which exposes `children` and `footer` slots).
  await page.getByTestId('components-tab').click();
  const sbPanel = page.getByTestId('storybook-browser');
  await sbPanel.getByLabel('Storybook URL').fill(sb.url);
  await sbPanel.getByRole('button', { name: /Connect|Sync/ }).click();
  await expect(page.getByTestId('storybook-item-components-card--default')).toBeVisible();
  await page.getByTestId('insert-storybook-components-card--default').click();
  await page.waitForFunction(() => [...window.weft.scene.nodes.values()].some((n) => n.storybook?.storyId === 'components-card--default'));

  // Inspector shows the detected Storybook slots.
  const slotsBox = page.getByTestId('storybook-slots');
  await expect(slotsBox).toContainText('⊞ children');
  await expect(slotsBox).toContainText('⊞ footer');

  // Add real Weft layers directly inside the Storybook Card (body + footer slots), including a nested Storybook Button in the footer!
  const { cardId, bodyId, ctaId } = await page.evaluate(() => {
    const { doc } = window.weft;
    const card = [...window.weft.scene.nodes.values()].find((n) => n.storybook?.storyId === 'components-card--default')!;
    const body = doc.createNode({
      type: 'text',
      tag: 'p',
      parentId: card.id,
      name: 'Summary copy',
      text: 'This editable Weft paragraph is projected straight into the Storybook Card body slot.',
      styles: { fontSize: '13px', lineHeight: '1.5', color: '#334155', margin: '0' },
    });
    const cta = doc.createNode({
      type: 'text',
      tag: 'button',
      parentId: card.id,
      name: 'Publish button',
      text: 'Publish',
      styles: {
        padding: '7px 14px',
        borderRadius: '8px',
        backgroundColor: '#4f46e5',
        color: '#ffffff',
        fontSize: '12px',
        fontWeight: '600',
        border: 'none',
      },
    });
    return { cardId: card.id, bodyId: body, ctaId: cta };
  });

  // Select the button child and move it from default `children` slot to `footer` via the Inspector Slot dropdown.
  await page.evaluate((id) => window.weft.editor.getState().select([id]), ctaId);
  const slotSelect = page.getByTestId('child-slot-select');
  await expect(slotSelect).toBeVisible();
  await slotSelect.selectOption('footer');

  // Verify DOM slot attributes and real rendered geometry inside the Storybook card!
  const artboard = page.locator(`[data-testid="artboard-${boardId}"]`);
  const bodyEl = artboard.locator(`[data-gf-id="${bodyId}"]`);
  const ctaEl = artboard.locator(`[data-gf-id="${ctaId}"]`);
  await expect(bodyEl).toBeVisible();
  await expect(ctaEl).toBeVisible();
  await expect(ctaEl).toHaveAttribute('slot', 'footer');

  const boxes = await page.evaluate(
    ({ cardId, bodyId, ctaId }) => {
      const cardEl = document.querySelector(`[data-testid^="artboard-"]`)!.shadowRoot!.querySelector(`[data-gf-id="${cardId}"]`)!;
      const bodyNode = document.querySelector(`[data-testid^="artboard-"]`)!.shadowRoot!.querySelector(`[data-gf-id="${bodyId}"]`)!;
      const ctaNode = document.querySelector(`[data-testid^="artboard-"]`)!.shadowRoot!.querySelector(`[data-gf-id="${ctaId}"]`)!;
      return {
        card: cardEl.getBoundingClientRect(),
        body: bodyNode.getBoundingClientRect(),
        cta: ctaNode.getBoundingClientRect(),
      };
    },
    { cardId, bodyId, ctaId },
  );
  // Both slotted children sit inside the card, with the footer CTA positioned below the body text!
  expect(boxes.body.height).toBeGreaterThan(10);
  expect(boxes.cta.top).toBeGreaterThan(boxes.body.bottom);
  expect(boxes.cta.bottom).toBeLessThanOrEqual(boxes.card.bottom + 2);

  // Switch back to Layers tab so our screenshot shows the slotted hierarchy (`→ footer`) AND the Inspector Slot selector!
  await page.getByRole('tab', { name: 'Layers' }).click();
  await page.screenshot({ path: 'test-results/m5-storybook-slots.png' });
});

test('a captured component loads its fonts without restyling the editor or the exported page', async ({ page, context }) => {
  const font = 'd09GMgABAAAAAAA='; // never decoded: only its URL matters here
  await context.route('https://styles.example/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    const css = {
      '/kit/all.css': `/* @import "skipped.css"; */ @import url("more.css"); html, body, div, button { font: inherit; font-size: 100%; padding: 0; }
        body { font-family: "Leaky"; line-height: 1; } .gf-layer { display: none; }
        @font-face { font-family: "Kit Sans"; src: url(../fonts/kit.woff2) format("woff2"); }
        @media (min-width: 1px) { @font-face { font-family: "Kit Wide"; src: url("wide.woff2"); } body { color: red; } }`,
      '/kit/more.css': '@font-face { font-family: "Kit Mono"; src: url("mono.woff2"); } button { display: none; }',
    }[path];
    const headers = { 'access-control-allow-origin': '*' };
    return css ? route.fulfill({ contentType: 'text/css', headers, body: css }) : route.fulfill({ contentType: 'font/woff2', headers, body: Buffer.from(font, 'base64') });
  });
  await page.goto('/?ephemeral');
  await page.waitForFunction(() => window.weft?.scene.nodes.size > 0);
  const looks = () =>
    page.evaluate(() =>
      ['body', '.gf-layer', '.gf-layer-name', '.gf-tool', '.gf-panel-title, .gf-section-header h2'].map((s) => {
        const c = getComputedStyle(document.querySelector(s)!);
        return [s, c.font, c.color, c.display, c.padding].join(' | ');
      }),
    );
  const before = await looks();
  // How every layer looks in the page Export HTML downloads.
  const exported = async () => {
    await page.evaluate(() => window.weft.editor.getState().select([window.weft.doc.getChildren(null)[0]!.id]));
    const downloading = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export HTML' }).click();
    const html = await readFile(await (await downloading).path(), 'utf8');
    const view = await context.newPage();
    await view.setContent(html);
    await markLayers(page, await page.evaluate(() => window.weft.doc.getChildren(null)[0]!.id), view);
    const layers = await view.evaluate(() =>
      [...document.querySelectorAll('[data-gf-id]')]
        .map((el) => [el.getAttribute('data-gf-id')!, getComputedStyle(el)] as const)
        .map(([id, c]) => [id, c.font, c.padding, c.color, c.display].join(' | ')),
    );
    const fonts = await view.evaluate(() => [...document.fonts].map((f) => f.family.replaceAll('"', '')));
    await view.close();
    return { html, layers, fonts };
  };
  const plain = await exported();
  await page.evaluate(() => {
    const { doc } = window.weft;
    doc.createNode({
      type: 'frame',
      name: 'Kit button',
      parentId: doc.getChildren(null)[0]!.id,
      storybook: {
        storyId: 'kit-button--default',
        args: {},
        snapshot: {
          src: `asset:${'a'.repeat(64)}.png`,
          width: 120,
          height: 40,
          html: '<button>Buy</button>',
          css: ':host { display: block; font-family: "Kit Sans"; }',
          globalCss: '@import url("https://styles.example/kit/all.css");\n@import url("https://down.invalid/x.css");\n@property --kit-ring { syntax: "*"; inherits: false; }',
        },
      },
    });
  });
  const globals = () => page.evaluate(() => document.getElementById('weft-storybook-globals')?.textContent ?? '');
  await expect.poll(globals).toContain('Kit Sans');
  const css = await globals();
  expect(css).toContain('https://styles.example/fonts/kit.woff2');
  expect(css).toContain('https://styles.example/kit/mono.woff2');
  expect(css).toContain('Kit Wide');
  expect(css).toContain('@property --kit-ring');
  expect(css).not.toMatch(/@import|Leaky|inherit;|display/);
  expect(await looks()).toEqual(before);

  const withKit = await exported();
  expect(withKit.fonts).toEqual(expect.arrayContaining(['Kit Sans', 'Kit Wide', 'Kit Mono']));
  expect(withKit.html).toContain("couldn't be read: https://down.invalid/x.css");
  expect(withKit.layers.filter((l) => plain.layers.includes(l))).toEqual(plain.layers);
});
