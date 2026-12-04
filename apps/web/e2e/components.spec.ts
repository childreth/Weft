import { expect, test } from '@playwright/test';

test('instances draw their component, follow its edits, and select as one layer', async ({ page }) => {
  await page.goto('/?ephemeral');
  await page.waitForFunction(() => window.weft?.scene.nodes.size > 0);
  const ids = await page.evaluate(() => {
    const { doc } = window.weft;
    const root = doc.getChildren(null)[0]!.id;
    const row = doc.createNode({
      type: 'frame',
      tag: 'section',
      name: 'Plans',
      parentId: root,
      styles: { display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 'var(--space-4)', padding: 'var(--space-6)' },
    });
    const main = doc.createNode({
      type: 'frame',
      tag: 'article',
      name: 'Plan card',
      parentId: row,
      component: true,
      styles: { display: 'grid', gap: 'var(--space-2)', padding: 'var(--space-4)', backgroundColor: 'var(--color-surface-container)', borderRadius: 'var(--radius-md)' },
    });
    const title = doc.createNode({ type: 'text', tag: 'h3', parentId: main, text: 'Starter', bind: { text: 'name' }, breakpoints: { mobile: { fontSize: '13px' } } });
    const price = doc.createNode({ type: 'text', parentId: main, text: 'Free forever' });
    const pro = doc.createNode({ type: 'frame', name: 'Pro', parentId: row, instance: { component: main, props: { name: 'Pro' } } });
    const team = doc.createNode({ type: 'frame', name: 'Team', parentId: row, instance: { component: main } });
    return { root, row, main, title, price, pro, team };
  });

  const layer = (id: string) => page.locator(`.gf-artboard-host [data-gf-id="${id}"]`);
  const drawn = (instance: string, source: string) => layer(instance).locator(`[data-gf-src="${source}"]`);
  await expect(drawn(ids.pro, ids.title)).toHaveText('Pro');
  await expect(drawn(ids.team, ids.title)).toHaveText('Starter');
  await expect(layer(ids.pro)).toHaveJSProperty('tagName', 'ARTICLE');
  // The component's layers are on the canvas once; an instance's layers have no id of their own.
  await expect(page.locator(`.gf-artboard-host [data-gf-id="${ids.title}"]`)).toHaveCount(1);
  await expect(layer(ids.pro).locator('[data-gf-id]')).toHaveCount(0);
  const size = (id: string) => layer(id).evaluate((el) => ({ w: Math.round(el.getBoundingClientRect().width), h: Math.round(el.getBoundingClientRect().height) }));
  expect(await size(ids.pro)).toEqual(await size(ids.main));

  // Edits to the component show in every instance at once; a prop keeps its own value.
  await page.evaluate(({ title, price, main }) => {
    const { doc } = window.weft;
    doc.updateNode(title, { text: 'Basic' });
    doc.updateNode(price, { text: '$0 a month' });
    doc.updateNode(main, { styles: { padding: 'var(--space-6)' } });
  }, ids);
  await expect(drawn(ids.team, ids.title)).toHaveText('Basic');
  await expect(drawn(ids.pro, ids.title)).toHaveText('Pro');
  await expect(drawn(ids.pro, ids.price)).toHaveText('$0 a month');
  expect(await size(ids.team)).toEqual(await size(ids.main));

  // A click anywhere in an instance selects the instance; the Layers panel marks both kinds.
  await drawn(ids.pro, ids.title).click();
  expect(await page.evaluate(() => window.weft.editor.getState().selection)).toEqual([ids.pro]);
  await expect(page.locator('.gf-layer-icon', { hasText: '◆' })).toHaveCount(1);
  await expect(page.locator('.gf-layer-icon', { hasText: '◇' })).toHaveCount(2);
  // An instance is the component's element: Layers and the Inspector say so, in place of a tag to pick.
  await expect(page.locator('.gf-layer').filter({ has: page.locator('.gf-layer-name', { hasText: /^Pro$/ }) }).locator('.gf-layer-tag')).toHaveText('article');
  await expect(page.getByLabel('Instance of')).toHaveValue('Plan card <article>');
  await expect(page.getByLabel('Tag', { exact: true })).toHaveCount(0);
  await page.evaluate(() => window.weft.editor.getState().setCamera({ x: 40, y: -260, zoom: 0.7 }));
  await page.screenshot({ path: 'test-results/m5-components.png' });

  // The component's breakpoint rules reach what instances draw.
  await page.evaluate((root) => window.weft.doc.updateNode(root, { frame: { width: 390 } }), ids.root);
  await expect.poll(() => drawn(ids.team, ids.title).evaluate((el) => getComputedStyle(el).fontSize)).toBe('13px');

  // Detached, it's ordinary layers that can be picked one by one; undo makes it an instance again.
  await page.evaluate((pro) => window.weft.doc.updateNode(pro, { instance: null }), ids.pro);
  await expect(layer(ids.pro).locator('[data-gf-id]')).toHaveCount(2);
  await expect(layer(ids.pro).locator('h3')).toHaveText('Pro');
  await page.evaluate(() => window.weft.history.undo());
  await expect(layer(ids.pro).locator('[data-gf-id]')).toHaveCount(0);
  await expect(drawn(ids.pro, ids.title)).toHaveText('Pro');
});

test('a row the design already repeats becomes an instance where it stands', async ({ page }) => {
  await page.goto('/?ephemeral');
  await page.waitForFunction(() => window.weft?.scene.nodes.size > 0);
  const ids = await page.evaluate(() => {
    const { doc } = window.weft;
    const root = doc.getChildren(null)[0]!.id;
    const list = doc.createNode({ type: 'frame', tag: 'ul', name: 'Order', parentId: root, styles: { display: 'grid', gap: 'var(--space-2)', padding: 'var(--space-6)' } });
    const row = (name: string, status: string, styles: Record<string, string> = {}) => {
      const id = doc.createNode({
        type: 'frame',
        tag: 'li',
        name,
        parentId: list,
        styles: { display: 'flex', justifyContent: 'space-between', padding: 'var(--space-3)', borderRadius: 'var(--radius-md)', backgroundColor: 'var(--color-surface-container)', ...styles },
      });
      const title = doc.createNode({ type: 'text', tag: 'span', parentId: id, text: name });
      const state = doc.createNode({ type: 'text', tag: 'span', parentId: id, text: status });
      return { id, title, state };
    };
    const vex = row('Vex', 'Ready');
    const boss = row('Goblin Boss', 'Acting now', { backgroundColor: 'var(--color-primary-container)' });
    doc.updateNode(vex.id, { component: true, name: 'Initiative row' });
    doc.updateNode(vex.title, { bind: { text: 'name' } });
    doc.updateNode(vex.state, { bind: { text: 'status' } });
    return { list, vex, boss };
  });

  const layer = (id: string) => page.locator(`.gf-artboard-host [data-gf-id="${id}"]`);
  const box = async (id: string) => layer(id).evaluate((el) => JSON.stringify(el.getBoundingClientRect()));
  const look = async (id: string) => layer(id).evaluate((el) => getComputedStyle(el).backgroundColor);
  await expect(layer(ids.boss.title)).toHaveText('Goblin Boss');
  const before = { box: await box(ids.boss.id), look: await look(ids.boss.id) };

  // Converted while it's on screen, through the same call an in-page agent makes.
  const match = await page.evaluate(({ boss, vex }) => window.weft.agent.convertToInstance(boss.id, { component: vex.id }), ids);
  expect(match).toEqual({ props: { name: 'Goblin Boss', status: 'Acting now' }, defaulted: [], droppedText: [], changedLayers: [], addedAttributes: [] });

  // Same place, size, highlight and words; its layers are now the component's.
  await expect(layer(ids.boss.id).locator(`[data-gf-src="${ids.vex.title}"]`)).toHaveText('Goblin Boss');
  await expect(layer(ids.boss.id).locator(`[data-gf-src="${ids.vex.state}"]`)).toHaveText('Acting now');
  await expect(layer(ids.boss.title)).toHaveCount(0);
  expect({ box: await box(ids.boss.id), look: await look(ids.boss.id) }).toEqual(before);
  await expect(page.locator('.gf-layer', { has: page.locator('.gf-layer-name', { hasText: /^Goblin Boss$/ }) }).locator('.gf-layer-tag')).toHaveText('li');

  // It follows the component from here on.
  await page.evaluate((vex) => window.weft.doc.updateNode(vex.id, { styles: { padding: 'var(--space-6)' } }), ids.vex);
  await expect.poll(() => layer(ids.boss.id).evaluate((el) => getComputedStyle(el).paddingTop)).toBe(await layer(ids.vex.id).evaluate((el) => getComputedStyle(el).paddingTop));
  await page.screenshot({ path: 'test-results/m5-convert.png' });
});

test('bars that differ in height and color become instances that keep them, through style props', async ({ page }) => {
  await page.goto('/?ephemeral');
  await page.waitForFunction(() => window.weft?.scene.nodes.size > 0);
  const ids = await page.evaluate(() => {
    const { doc } = window.weft;
    const root = doc.getChildren(null)[0]!.id;
    const chart = doc.createNode({
      type: 'frame',
      name: 'Volume chart',
      parentId: root,
      styles: { display: 'flex', alignItems: 'end', gap: 'var(--space-2)', height: '120px', padding: 'var(--space-6)' },
    });
    const day = (label: string, height: string, color: string) => {
      const id = doc.createNode({ type: 'frame', name: label, parentId: chart, styles: { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '4px', width: '40px' } });
      const bar = doc.createNode({ type: 'frame', name: 'Bar', parentId: id, styles: { width: '100%', borderRadius: '8px', height, backgroundColor: color } });
      doc.createNode({ type: 'text', tag: 'span', name: 'Label', parentId: id, text: label });
      return { id, bar };
    };
    const days = [day('M', '8px', 'var(--color-surface-container-highest)'), day('T', '40px', 'var(--color-primary)'), day('W', '72px', 'var(--color-primary)'), day('T', '56px', 'var(--color-tertiary)')];
    const [mon] = days;
    doc.updateNode(mon!.id, { component: true, name: 'Day' });
    doc.updateNode(mon!.bar, { bind: { styles: { height: 'barHeight', backgroundColor: 'barColor' } } });
    doc.updateNode(doc.getChildren(mon!.id)[1]!.id, { bind: { text: 'label' } });
    return days;
  });

  const bar = (i: number) =>
    i === 0 ? page.locator(`.gf-artboard-host [data-gf-id="${ids[0]!.bar}"]`) : page.locator(`.gf-artboard-host [data-gf-id="${ids[i]!.id}"] [data-gf-src="${ids[0]!.bar}"]`);
  const looks = async (from: (i: number) => ReturnType<typeof bar>) =>
    Promise.all(ids.map((_, i) => from(i).evaluate((el) => `${getComputedStyle(el).height} ${getComputedStyle(el).backgroundColor}`)));
  const before = await looks((i) => page.locator(`.gf-artboard-host [data-gf-id="${ids[i]!.bar}"]`));

  const matches = await page.evaluate((days) => days.slice(1).map((d) => window.weft.agent.convertToInstance(d.id, { component: days[0]!.id })), ids);
  expect(matches.map((m) => m.changedLayers)).toEqual([[], [], []]);
  expect(matches[2]!.props).toMatchObject({ barHeight: '56px', barColor: 'var(--color-tertiary)' });
  // Each bar is now the component's layer, drawn at its own height and color.
  await expect(bar(3)).toHaveCount(1);
  expect(await looks(bar)).toEqual(before);

  // The shape follows the component; the height stays each instance's own.
  await page.evaluate((mon) => window.weft.doc.updateNode(mon.bar, { styles: { borderRadius: '2px' } }), ids[0]!);
  await expect.poll(() => bar(2).evaluate((el) => getComputedStyle(el).borderTopLeftRadius)).toBe('2px');
  expect(await bar(2).evaluate((el) => getComputedStyle(el).height)).toBe('72px');
  await page.screenshot({ path: 'test-results/m5-style-props.png' });
});

test('editor UI: create component, bind text and style props, insert instance, edit and reset props', async ({ page }) => {
  await page.goto('/?ephemeral');
  await page.waitForFunction(() => window.weft?.scene.nodes.size > 0);
  const ids = await page.evaluate(() => {
    const nodes = window.weft.doc.getNodes();
    const card = nodes.find((n) => n.tag === 'article')!;
    const heading = window.weft.doc.getChildren(card.id).find((n) => n.tag === 'h2')!;
    return { card: card.id, heading: heading.id, cardName: card.name, defaultText: heading.text ?? '' };
  });

  // 1. Create a component from the Inspector.
  await page.evaluate((id) => window.weft.editor.getState().select([id]), ids.card);
  await page.getByTestId('create-component-btn').click();
  await expect(page.getByTestId('component-section')).toBeVisible();
  expect(await page.evaluate((id) => window.weft.doc.getNode(id)?.component, ids.card)).toBe(true);

  // 2. Bind the heading text to a prop inside the component.
  await page.evaluate((id) => window.weft.editor.getState().select([id]), ids.heading);
  await page.getByTestId('bind-text-btn').click();
  const textPropInput = page.getByLabel('Bind text to prop');
  await textPropInput.fill('heading');
  await textPropInput.press('Enter');
  expect(await page.evaluate((id) => window.weft.doc.getNode(id)?.bind?.text, ids.heading)).toBe('heading');

  // 3. Bind backgroundColor on the component root through Prop bindings.
  await page.evaluate((id) => window.weft.editor.getState().select([id]), ids.card);
  await page.getByLabel('Bind style to prop').click();
  const pickerInput = page.getByTestId('style-picker').locator('input');
  await pickerInput.fill('background color');
  await pickerInput.press('Enter');
  await expect(page.getByTestId('bind-style-backgroundColor')).toBeVisible();
  await expect(page.getByTestId('component-prop-summary')).toContainText('◆ heading');
  await expect(page.getByTestId('component-prop-summary')).toContainText('◆ backgroundColor');

  // 4. Open Components tab in the sidebar and insert an instance.
  await page.getByTestId('components-tab').click();
  await expect(page.getByTestId(`component-item-${ids.card}`)).toBeVisible();
  await page.getByTestId(`insert-component-${ids.card}`).click();
  const instanceId = await page.evaluate(() => window.weft.editor.getState().selection[0]!);
  expect(instanceId).not.toBe(ids.card);
  await expect(page.getByTestId('instance-props')).toBeVisible();

  // 5. Edit text and style props on the instance in the Inspector.
  const headingInput = page.getByTestId('instance-prop-heading').getByLabel('heading', { exact: true });
  await headingInput.fill('Custom card');
  await headingInput.press('Enter');
  const drawnHeading = page.locator(`.gf-artboard-host [data-gf-id="${instanceId}"] [data-gf-src="${ids.heading}"]`);
  await expect(drawnHeading).toHaveText('Custom card');

  const bgInput = page.getByTestId('instance-prop-backgroundColor').getByLabel('backgroundColor', { exact: true });
  await bgInput.fill('var(--color-primary-container)');
  await bgInput.press('Enter');
  await expect.poll(() =>
    page.evaluate((id) => window.weft.doc.getNode(id)?.instance?.props.backgroundColor, instanceId),
  ).toBe('var(--color-primary-container)');

  await page.screenshot({ path: 'test-results/m5-components-ui.png' });

  // Reset heading prop back to component default.
  await page.getByLabel('Reset heading').click();
  await expect(drawnHeading).toHaveText(ids.defaultText);

  // 6. Go to component: Remove is disabled while the instance exists.
  await page.getByTestId('go-to-component-btn').click();
  expect(await page.evaluate(() => window.weft.editor.getState().selection)).toEqual([ids.card]);
  await expect(page.getByTestId('remove-component-btn')).toBeDisabled();

  // 7. Detach the instance, then Remove the component cleanly.
  await page.evaluate((id) => window.weft.editor.getState().select([id]), instanceId);
  await page.getByTestId('detach-instance-btn').click();
  expect(await page.evaluate((id) => window.weft.doc.getNode(id)?.instance, instanceId)).toBeUndefined();

  await page.evaluate((id) => window.weft.editor.getState().select([id]), ids.card);
  await expect(page.getByTestId('remove-component-btn')).toBeEnabled();
  await page.getByTestId('remove-component-btn').click();
  expect(await page.evaluate((id) => window.weft.doc.getNode(id)?.component, ids.card)).toBeUndefined();
});

test('direct-edit props: double-click edits bound text inline, ⌘-click jumps to inner layer, style row ◆ toggles binding', async ({ page }) => {
  await page.goto('/?ephemeral');
  await page.waitForFunction(() => window.weft?.scene.nodes.size > 0);
  await page.evaluate(() => window.weft.editor.getState().setCamera({ x: 80, y: -220, zoom: 0.75 }));
  const ids = await page.evaluate(() => {
    const { doc } = window.weft;
    const root = doc.getChildren(null)[0]!.id;
    const row = doc.createNode({
      type: 'frame',
      name: 'Cards',
      parentId: root,
      styles: { display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '16px', padding: '24px' },
    });
    const main = doc.createNode({
      type: 'frame',
      tag: 'article',
      name: 'Feature card',
      parentId: row,
      component: true,
      styles: { display: 'grid', gap: '8px', padding: '16px', border: '1px solid var(--color-outline)', borderColor: 'var(--color-outline)' },
    });
    const title = doc.createNode({ type: 'text', tag: 'h3', name: 'Title', parentId: main, text: 'Fast', bind: { text: 'title' } });
    const sub = doc.createNode({ type: 'text', tag: 'p', name: 'Subtitle', parentId: main, text: 'Built on DOM' });
    const inst = doc.createNode({ type: 'frame', name: 'Card 2', parentId: row, instance: { component: main, props: { title: 'Direct' } } });
    return { main, title, sub, inst };
  });

  const drawnTitle = page.locator(`.gf-artboard-host [data-gf-id="${ids.inst}"] [data-gf-src="${ids.title}"]`);
  const drawnSub = page.locator(`.gf-artboard-host [data-gf-id="${ids.inst}"] [data-gf-src="${ids.sub}"]`);

  // 1. Double-clicking bound text inside an instance edits the prop directly on the canvas.
  await drawnTitle.dblclick();
  await page.keyboard.type('Edited inline');
  await page.keyboard.press('Enter');
  await expect(drawnTitle).toHaveText('Edited inline');
  expect(await page.evaluate((id) => window.weft.doc.getNode(id)?.instance?.props.title, ids.inst)).toBe('Edited inline');

  // Undo reverts the inline prop edit in one step.
  await page.keyboard.press('Meta+z');
  await expect(drawnTitle).toHaveText('Direct');

  // 2. Right-clicking unbound text inside an instance can bind it to a prop and start editing immediately.
  await drawnSub.click({ button: 'right' });
  await page.getByTestId('context-menu').getByRole('menuitem', { name: 'Bind text to prop' }).click();
  await page.keyboard.type('Zero drift');
  await page.keyboard.press('Enter');
  await expect(drawnSub).toHaveText('Zero drift');
  expect(await page.evaluate((id) => window.weft.doc.getNode(id)?.bind?.text, ids.sub)).toBe('subtitle');

  // 3. ⌘-clicking an inner layer of an instance jumps straight to that layer in the main component.
  await drawnSub.click({ modifiers: ['Meta'] });
  expect(await page.evaluate(() => window.weft.editor.getState().selection)).toEqual([ids.sub]);

  // 4. Clicking ◆ on a StyleRow inside the component binds borderColor in one click.
  await page.evaluate((id) => window.weft.editor.getState().select([id]), ids.main);
  await page.getByRole('button', { name: 'Bind borderColor to prop' }).click();
  expect(await page.evaluate((id) => window.weft.doc.getNode(id)?.bind?.styles?.borderColor, ids.main)).toBe('borderColor');
  await page.screenshot({ path: 'test-results/m5-component-main.png' });
});

test('slots: mark slot frames, project editable instance children into default and named slots, switch slot in Inspector', async ({ page }) => {
  await page.goto('/?ephemeral');
  await page.waitForFunction(() => window.weft?.scene.nodes.size > 0);
  await page.evaluate(() => window.weft.editor.getState().setCamera({ x: 40, y: -160, zoom: 0.58 }));

  const ids = await page.evaluate(() => {
    const { doc } = window.weft;
    const root = doc.getChildren(null)[0]!.id;
    const grid = doc.createNode({
      type: 'frame',
      name: 'Cards',
      parentId: root,
      styles: { display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '16px', padding: '24px' },
    });
    const card = doc.createNode({
      type: 'frame',
      tag: 'article',
      name: 'Panel',
      parentId: grid,
      component: true,
      styles: { display: 'grid', gap: '12px', padding: '16px', backgroundColor: 'var(--color-surface-container)', borderRadius: 'var(--radius-md)' },
    });
    doc.createNode({ type: 'text', tag: 'h3', name: 'Heading', parentId: card, text: 'Panel title', bind: { text: 'title' } });
    const body = doc.createNode({ type: 'frame', name: 'Body', parentId: card, styles: { display: 'grid', gap: '8px' } });
    const fallbackBody = doc.createNode({ type: 'text', name: 'Fallback', parentId: body, text: 'Default body content' });
    const actions = doc.createNode({ type: 'frame', tag: 'footer', name: 'Actions', parentId: card, styles: { display: 'flex', gap: '8px', justifyContent: 'flex-end' } });
    const fallbackBtn = doc.createNode({ type: 'text', tag: 'button', name: 'OK', parentId: actions, text: 'OK' });
    return { card, body, fallbackBody, actions, fallbackBtn };
  });

  // 1. Mark Body and Actions as slots from the Inspector.
  await page.evaluate((id) => window.weft.editor.getState().select([id]), ids.body);
  await page.getByTestId('make-slot-btn').click();
  expect(await page.evaluate((id) => window.weft.doc.getNode(id)?.bind?.slot, ids.body)).toBe('children');

  await page.evaluate((id) => window.weft.editor.getState().select([id]), ids.actions);
  await page.getByTestId('make-slot-btn').click();
  expect(await page.evaluate((id) => window.weft.doc.getNode(id)?.bind?.slot, ids.actions)).toBe('actions');

  await page.evaluate((id) => window.weft.editor.getState().select([id]), ids.card);
  await expect(page.getByTestId('component-prop-summary')).toContainText('⊞ children');
  await expect(page.getByTestId('component-prop-summary')).toContainText('⊞ actions');

  // 2. Insert an instance: shows both fallbacks initially.
  await page.getByTestId('insert-instance-btn').click();
  const instId = await page.evaluate(() => window.weft.editor.getState().selection[0]!);
  await expect(page.getByTestId('instance-slots-info')).toContainText('children, actions');
  const instEl = page.locator(`.gf-artboard-host [data-gf-id="${instId}"]`);
  await expect(instEl.locator(`[data-gf-src="${ids.fallbackBody}"]`)).toHaveText('Default body content');
  await expect(instEl.locator(`[data-gf-src="${ids.fallbackBtn}"]`)).toHaveText('OK');

  // 3. Add a text child and a button child inside the instance.
  const childIds = await page.evaluate((parentId) => {
    const { doc } = window.weft;
    doc.updateNode(parentId, { props: { title: 'Confirm delete' } });
    const copy = doc.createNode({ type: 'text', name: 'Message', parentId, text: 'This cannot be undone.' });
    const cta = doc.createNode({
      type: 'text',
      tag: 'button',
      name: 'Delete button',
      parentId,
      text: 'Delete',
      styles: { padding: '6px 12px', backgroundColor: 'var(--color-primary)', color: 'var(--color-on-primary)', borderRadius: '6px' },
    });
    return { copy, cta };
  }, instId);

  // Both start in the default `children` slot (inside Body); fallbackBody is replaced while fallbackBtn remains.
  const bodySlot = instEl.locator(`[data-gf-src="${ids.body}"]`);
  const actionsSlot = instEl.locator(`[data-gf-src="${ids.actions}"]`);
  await expect(bodySlot.locator(`[data-gf-id="${childIds.copy}"]`)).toHaveText('This cannot be undone.');
  await expect(bodySlot.locator(`[data-gf-id="${childIds.cta}"]`)).toHaveText('Delete');
  await expect(instEl.locator(`[data-gf-src="${ids.fallbackBody}"]`)).toHaveCount(0);
  await expect(actionsSlot.locator(`[data-gf-src="${ids.fallbackBtn}"]`)).toHaveCount(1);

  // 4. Clicking a slotted child on the canvas selects THAT child directly (not the instance root).
  await bodySlot.locator(`[data-gf-id="${childIds.cta}"]`).click();
  expect(await page.evaluate(() => window.weft.editor.getState().selection)).toEqual([childIds.cta]);

  // 5. Switch the button's target slot from `children` to `actions` in the Inspector!
  await page.getByTestId('child-slot-select').selectOption('actions');
  await expect(actionsSlot.locator(`[data-gf-id="${childIds.cta}"]`)).toHaveText('Delete');
  await expect(actionsSlot.locator(`[data-gf-src="${ids.fallbackBtn}"]`)).toHaveCount(0);
  await expect(bodySlot.locator(`[data-gf-id="${childIds.cta}"]`)).toHaveCount(0);

  await page.screenshot({ path: 'test-results/m5-slots.png' });

  // 6. Double-clicking a slotted text child edits it directly inline.
  await bodySlot.locator(`[data-gf-id="${childIds.copy}"]`).dblclick();
  await page.keyboard.type('Edited slotted text');
  await page.keyboard.press('Enter');
  await expect(bodySlot.locator(`[data-gf-id="${childIds.copy}"]`)).toHaveText('Edited slotted text');
});
