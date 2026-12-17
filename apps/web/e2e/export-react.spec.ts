import { expect, test } from '@playwright/test';

test('Export React modal: previews typed TSX + CSS Modules for artboards and components, switches tabs, and copies', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/?ephemeral');
  await page.waitForFunction(() => window.weft?.scene.nodes.size > 0);

  const { boardId, compId } = await page.evaluate(() => {
    const { doc, editor } = window.weft;
    for (const a of doc.getChildren(null)) doc.deleteNodes([a.id]);
    const board = doc.createNode({
      type: 'frame',
      tag: 'main',
      name: 'Pricing — Desktop',
      frame: { x: 0, y: 0, width: 960, height: 600, heightMode: 'hug' },
      styles: { display: 'flex', flexDirection: 'column', gap: 'var(--space-6)', padding: 'var(--space-6)', backgroundColor: 'var(--color-surface)' },
    });
    const badge = doc.createNode({
      type: 'frame',
      name: 'Status Pill',
      parentId: board,
      component: true,
      styles: { display: 'inline-flex', padding: '4px 10px', borderRadius: '999px', backgroundColor: 'var(--color-primary-container)' },
    });
    doc.createNode({
      type: 'text',
      tag: 'span',
      name: 'Label',
      parentId: badge,
      text: 'Active',
      bind: { text: 'label' },
      styles: { color: 'var(--color-on-primary-container)', fontSize: '12px', fontWeight: '600' },
    });
    doc.createNode({
      type: 'frame',
      name: 'Beta Pill',
      parentId: board,
      instance: { component: badge, props: { label: 'Beta' } },
      styles: { alignSelf: 'flex-start' },
    });
    editor.getState().select([board]);
    return { boardId: board, compId: badge };
  });

  // 1. Open Export React from the selected Artboard.
  await page.getByTestId('export-react-btn').click();
  const dialog = page.getByTestId('export-code-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('Export React · PricingDesktop');
  await expect(dialog.getByTestId('export-file-tab-PricingDesktop.tsx')).toBeVisible();
  await expect(dialog.getByTestId('export-file-tab-PricingDesktop.module.css')).toBeVisible();
  await expect(dialog.getByTestId('export-file-tab-StatusPill.tsx')).toBeVisible();
  await expect(dialog.getByTestId('export-file-tab-tokens.css')).toBeVisible();

  const code = dialog.getByTestId('export-code-content');
  await expect(code).toContainText("import { StatusPill } from './StatusPill';");
  await expect(code).toContainText('<StatusPill className={styles.betaPill} label="Beta" />');
  await page.screenshot({ path: 'test-results/m5-export-react.png' });

  // 2. Switch to the generated Weft component file and copy it.
  await dialog.getByTestId('export-file-tab-StatusPill.tsx').click();
  await expect(code).toContainText('export interface StatusPillProps');
  await expect(code).toContainText('label = "Active"');
  await dialog.getByTestId('export-code-copy').click();
  await expect(dialog.getByTestId('export-code-copy')).toHaveText('Copied');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('export function StatusPill');

  // 3. Close with Escape, then test Export React directly on the component itself.
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  await page.evaluate((id) => window.weft.editor.getState().select([id]), compId);
  await page.getByTestId('export-component-react-btn').click();
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('Export React · StatusPill');
  await expect(code).toContainText('export interface StatusPillProps');
  expect(boardId).toBeTruthy();
});
