import { describe, expect, it } from 'vitest';
import {
  GridDocument,
  assetNamesIn,
  encodeStorybookArgs,
  exportArtboardHTML,
  storybookIframeUrl,
  storybookUrlIssue,
} from './index';

const SAMPLE_HASH = 'a'.repeat(64);

describe('storybook components in core', () => {
  it('encodes Storybook args and builds iframe URLs', () => {
    expect(encodeStorybookArgs({})).toBe('');
    expect(encodeStorybookArgs({ label: 'Save changes', primary: true, disabled: false, size: 16 })).toBe(
      'label:Save+changes;primary:!true;disabled:!false;size:16',
    );
    expect(storybookIframeUrl('http://localhost:6006/', 'components-button--primary', { primary: true, label: 'Go' })).toBe(
      'http://localhost:6006/iframe.html?id=components-button--primary&viewMode=story&args=primary:!true;label:Go',
    );
    expect(storybookUrlIssue('http://localhost:6006')).toBeNull();
    expect(storybookUrlIssue('ftp://localhost:6006')).toMatch(/http/);
    expect(storybookUrlIssue('not-a-url')).toMatch(/Invalid Storybook URL/);
  });

  it('creates, updates, copies, snapshots, and exports Storybook layers with assets', () => {
    const doc = new GridDocument();
    expect(doc.getStorybookUrl()).toBeNull();
    expect(doc.setStorybookUrl('http://localhost:6006/')).toBe('http://localhost:6006');
    expect(doc.getStorybookUrl()).toBe('http://localhost:6006');

    const board = doc.createNode({ type: 'frame', name: 'Page', frame: { x: 0, y: 0, width: 800, height: 600 } });
    const btnId = doc.createNode({
      type: 'frame',
      name: 'Button / Primary',
      parentId: board,
      storybook: {
        storyId: 'components-button--primary',
        title: 'Components/Button',
        args: { label: 'Deploy', primary: true },
        snapshot: { src: `asset:${SAMPLE_HASH}.png`, width: 120, height: 40 },
      },
    });

    const node = doc.getNode(btnId)!;
    expect(node.storybook).toEqual({
      storyId: 'components-button--primary',
      title: 'Components/Button',
      args: { label: 'Deploy', primary: true },
      snapshot: { src: `asset:${SAMPLE_HASH}.png`, width: 120, height: 40 },
    });

    // Cannot add children inside a Storybook component.
    expect(() => doc.createNode({ type: 'text', parentId: btnId, text: 'Nope' })).toThrow(/Storybook component/);

    // Updating args merges by key; null resets one arg back to default.
    doc.updateNode(btnId, { storybook: { args: { label: 'Ship it', primary: null } } });
    expect(doc.getNode(btnId)!.storybook!.args).toEqual({ label: 'Ship it' });

    // Snapshot assets are collected automatically for offline save/export.
    expect(assetNamesIn(doc.getNodes())).toEqual([`${SAMPLE_HASH}.png`]);

    // Export HTML renders the captured snapshot image cleanly.
    const html = exportArtboardHTML(doc, board);
    expect(html).toContain(`assets/${SAMPLE_HASH}.png`);
    expect(html).toContain('width="120" height="40"');

    // Duplicate & round-trip snapshot preserve storybook + storybookUrl.
    const copyId = doc.duplicateNode(btnId);
    expect(doc.getNode(copyId)!.storybook).toEqual(doc.getNode(btnId)!.storybook);

    const snap = doc.toSnapshot();
    expect(snap.storybookUrl).toBe('http://localhost:6006');
    const restored = new GridDocument();
    restored.loadSnapshot(snap);
    expect(restored.getStorybookUrl()).toBe('http://localhost:6006');
    expect(restored.getNode(btnId)!.storybook).toEqual(doc.getNode(btnId)!.storybook);

    // Switching storyId resets stale args & snapshot unless provided.
    doc.updateNode(btnId, { storybook: { storyId: 'components-badge--info', title: 'Components/Badge' } });
    expect(doc.getNode(btnId)!.storybook).toEqual({
      storyId: 'components-badge--info',
      title: 'Components/Badge',
      args: {},
    });
  });
});
