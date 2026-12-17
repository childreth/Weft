import { describe, expect, it } from 'vitest';
import { GridDocument, exportReactCode, toComponentName } from './index';

const SAMPLE_HASH = 'b'.repeat(64);

describe('React/TSX + CSS Modules export', () => {
  it('converts layer and story names to clean PascalCase component names', () => {
    expect(toComponentName('Landing — Desktop')).toBe('LandingDesktop');
    expect(toComponentName('Status chip')).toBe('StatusChip');
    expect(toComponentName('2FA Card')).toBe('Component2FaCard');
    expect(toComponentName('hero_section')).toBe('HeroSection');
  });

  it('exports a reusable Weft component with typed props, bound styles/attributes, slots, states, and breakpoints', () => {
    const doc = new GridDocument();
    const board = doc.createNode({ type: 'frame', name: 'Design System', frame: { x: 0, y: 0, width: 800, height: 600 } });
    const cardId = doc.createNode({
      type: 'frame',
      tag: 'article',
      name: 'Metric Card',
      parentId: board,
      component: true,
      styles: { display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', padding: 'var(--space-4)', backgroundColor: 'var(--color-surface-container)' },
      breakpoints: { mobile: { padding: 'var(--space-2)' } },
      states: { hover: { backgroundColor: 'var(--color-surface-container-high)' } },
      bind: { styles: { backgroundColor: 'tone' }, attributes: { 'aria-current': 'current' } },
    });
    doc.createNode({
      type: 'text',
      tag: 'h3',
      name: 'Title',
      parentId: cardId,
      text: 'Revenue',
      bind: { text: 'heading' },
      styles: { fontSize: 'var(--font-size-h4)', margin: '0' },
    });
    const bodySlot = doc.createNode({
      type: 'frame',
      name: 'Body',
      parentId: cardId,
      bind: { slot: 'children' },
      styles: { display: 'flex', flexDirection: 'column', gap: '8px' },
    });
    doc.createNode({ type: 'text', tag: 'p', name: 'Fallback', parentId: bodySlot, text: 'No data yet' });
    doc.createNode({
      type: 'frame',
      tag: 'footer',
      name: 'Footer',
      parentId: cardId,
      bind: { slot: 'footer' },
      styles: { display: 'flex', justifyContent: 'flex-end' },
    });

    const result = exportReactCode(doc, cardId);
    expect(result.entryComponent).toBe('MetricCard');
    expect(result.files.map((f) => f.path)).toEqual(['MetricCard.tsx', 'MetricCard.module.css', 'tokens.css']);

    const tsx = result.files[0]!.content;
    expect(tsx).toContain("import type React from 'react';");
    expect(tsx).toContain("import styles from './MetricCard.module.css';");
    expect(tsx).toContain('export interface MetricCardProps {');
    expect(tsx).toContain('heading?: string;');
    expect(tsx).toContain('tone?: string;');
    expect(tsx).toContain('current?: string;');
    expect(tsx).toContain('children?: React.ReactNode;');
    expect(tsx).toContain('footer?: React.ReactNode;');
    expect(tsx).toContain('heading = "Revenue"');
    expect(tsx).toContain('...(tone !== undefined && { backgroundColor: tone })');
    expect(tsx).toContain('aria-current={current || undefined}');
    expect(tsx).toContain('{children ?? (');
    expect(tsx).toContain('No data yet');
    expect(tsx).toContain('{footer}');

    const css = result.files[1]!.content;
    expect(css).toContain('.metricCard {');
    expect(css).toContain('background-color: var(--color-surface-container);');
    expect(css).toContain('.metricCard:hover {');
    expect(css).toContain('@media (max-width: 600px)');
  });

  it('exports an artboard with Weft component instances, Storybook imports + slots, themes, and tokens.css', () => {
    const doc = new GridDocument();
    const lib = doc.createNode({ type: 'frame', name: 'Components', frame: { x: 0, y: 0, width: 400, height: 300 } });
    const badgeComp = doc.createNode({
      type: 'text',
      tag: 'span',
      name: 'Status Chip',
      parentId: lib,
      component: true,
      text: 'Active',
      bind: { text: 'label' },
      styles: { padding: '4px 8px', borderRadius: '999px', backgroundColor: 'var(--color-primary-container)' },
    });

    const page = doc.createNode({
      type: 'frame',
      tag: 'main',
      name: 'Dashboard — Desktop',
      frame: { x: 500, y: 0, width: 1200, height: 800, heightMode: 'hug' },
      theme: 'dark',
      styles: { display: 'flex', flexDirection: 'column', gap: '24px', padding: '32px' },
    });

    // Weft instance
    doc.createNode({
      type: 'frame',
      name: 'Live badge',
      parentId: page,
      instance: { component: badgeComp, props: { label: 'Operational' } },
      styles: { alignSelf: 'flex-start' },
    });

    // Slotted Storybook Card with Weft children in both body and footer slots + a nested Storybook Button!
    const sbCard = doc.createNode({
      type: 'frame',
      name: 'Billing Card',
      parentId: page,
      styles: { width: '100%' },
      storybook: {
        storyId: 'components-card--default',
        title: 'Components/Card',
        args: { heading: 'Billing', elevated: true },
        snapshot: {
          src: `asset:${SAMPLE_HASH}.png`,
          width: 360,
          height: 180,
          html: '<article><div class="body"><slot></slot></div><footer><slot name="footer"></slot></footer></article>',
          css: 'article { border: 1px solid #ddd; }',
          slots: ['children', 'footer'],
        },
      },
    });
    doc.createNode({
      type: 'text',
      tag: 'p',
      name: 'Plan copy',
      parentId: sbCard,
      text: 'Usage {100%}',
    });
    doc.createNode({
      type: 'frame',
      name: 'Upgrade CTA',
      parentId: sbCard,
      slot: 'footer',
      storybook: {
        storyId: 'components-button--primary',
        title: 'Components/Button',
        args: { label: 'Upgrade', variant: 'primary', disabled: false },
      },
    });

    const result = exportReactCode(doc, page, {
      storybookImports: { 'Components/Button': '@/components/ui/button' },
    });

    expect(result.entryComponent).toBe('DashboardDesktop');
    expect(result.files.map((f) => f.path)).toEqual([
      'DashboardDesktop.tsx',
      'DashboardDesktop.module.css',
      'StatusChip.tsx',
      'StatusChip.module.css',
      'tokens.css',
    ]);

    const pageTsx = result.files[0]!.content;
    expect(pageTsx).toContain("import { StatusChip } from './StatusChip';");
    expect(pageTsx).toContain("import { Button } from '@/components/ui/button'; // Storybook: components-button--primary");
    expect(pageTsx).toContain("import { Card } from './components/Card'; // Storybook: components-card--default");
    expect(pageTsx).toContain('data-theme="dark"');
    expect(pageTsx).toContain('<StatusChip className={styles.liveBadge} label="Operational" />');
    expect(pageTsx).toContain('<Card className={styles.billingCard} heading="Billing" elevated footer={<Button label="Upgrade" variant="primary" disabled={false} />}>');
    expect(pageTsx).toContain('<p>{"Usage {100%}"}</p>');

    const tokensCss = result.files.find((f) => f.path === 'tokens.css')!.content;
    expect(tokensCss).toContain(':root {');
    expect(tokensCss).toContain('[data-theme="dark"]');
  });
});
