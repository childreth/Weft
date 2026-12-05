import { describe, expect, it } from 'vitest';
import { SMALL_TOOLS, profileFor, selectionParts, smallSelection, smallSystemPrompt, smallTool, smallTools } from './profiles';

describe('prompt profiles', () => {
  it('gives models built for Weft the small profile, unless asked otherwise', () => {
    expect(profileFor('weft-fix:270m')).toBe('small');
    expect(profileFor('thepickledegg/weft-fix-qwen35:latest')).toBe('small');
    expect(profileFor('hf.co/Thepickledegg/Weft-Fix-GGUF:Q4_K_M')).toBe('small');
    expect(profileFor('my-weft:latest')).toBe('full');
    expect(profileFor('qwen3.8:27b-mlx')).toBe('full');
    expect(profileFor('qwen3.8:27b-mlx', 'small')).toBe('small');
    expect(profileFor('weft-fix:270m', 'full')).toBe('full');
    expect(profileFor('weft-fix:270m', 'huge')).toBe('small');
    expect(SMALL_TOOLS).toContain('undo_agent_change');
    const dummy = (name: string) => ({ type: 'function' as const, function: { name, description: 'Desc.', parameters: { type: 'object', properties: {} } } });
    const all = ['update_nodes', 'undo_agent_change', 'list_tokens'].map(dummy);
    expect(smallTools(all).map((t) => t.function.name)).toEqual(['update_nodes']);
    expect(smallTools(all, { canUndo: true }).map((t) => t.function.name)).toEqual(['update_nodes', 'undo_agent_change']);
  });

  it("keeps a selection's layout, text and background styles, everywhere in it, and drops the rest", () => {
    const row = {
      id: 'a',
      tag: 'li',
      styles: {
        display: 'grid',
        gridTemplateColumns: '1fr 40px',
        gap: 'var(--space-2)',
        padding: '8px',
        color: 'var(--color-on-surface)',
        backgroundColor: 'var(--color-surface)',
        fontSize: '14px',
        lineHeight: '1.4',
        letterSpacing: '-0.01em',
        textAlign: 'left',
        borderRadius: '8px',
        boxShadow: '0 2px 4px black',
      },
      breakpoints: { mobile: { gridTemplateColumns: '1fr', backgroundColor: 'red', borderRadius: '4px' }, tablet: { color: 'blue', opacity: '0.5' } },
      states: { hover: { backgroundColor: 'var(--color-surface-container)' } },
      attributes: { 'aria-label': 'Row' },
      children: [{ id: 'b', tag: 'span', text: 'Hi', styles: { fontWeight: '600', textDecoration: 'underline' } }],
    };
    expect(smallSelection(row)).toEqual({
      id: 'a',
      tag: 'li',
      styles: {
        display: 'grid',
        gridTemplateColumns: '1fr 40px',
        gap: 'var(--space-2)',
        padding: '8px',
        color: 'var(--color-on-surface)',
        backgroundColor: 'var(--color-surface)',
        fontSize: '14px',
        lineHeight: '1.4',
        letterSpacing: '-0.01em',
        textAlign: 'left',
      },
      breakpoints: { mobile: { gridTemplateColumns: '1fr', backgroundColor: 'red' }, tablet: { color: 'blue' } },
      attributes: { 'aria-label': 'Row' },
      children: [{ id: 'b', tag: 'span', text: 'Hi', styles: { fontWeight: '600' } }],
    });
    expect(smallSystemPrompt([])).toContain('Nothing is selected');
    expect(smallSystemPrompt([])).toContain('var(--font-size-<role>)');
    expect(smallSystemPrompt([{ id: 'a' }])).toContain('[{"id":"a"}]');
  });

  it("shows each selected layer's parent once, trimmed like the selection", () => {
    const nav = { id: 'nav', tag: 'nav', name: 'Nav', styles: { display: 'flex', gap: '24px', borderRadius: '8px' }, childCount: 3 };
    const link = (id: string) => ({ id, tag: 'a', text: id, parent: nav });
    expect(selectionParts([link('a'), link('b')])).toEqual({
      layers: [{ id: 'a', tag: 'a', text: 'a', parentId: 'nav' }, { id: 'b', tag: 'a', text: 'b', parentId: 'nav' }],
      parents: [nav],
    });
    // A selected parent is shown in full already, not again as a parent.
    expect(selectionParts([link('a'), link('b'), { id: 'nav', tag: 'nav' }]).parents).toEqual([]);
    // One selected layer is the one to change: no parent, which pulled models away from it.
    expect(selectionParts([link('a')])).toEqual({ layers: [{ id: 'a', tag: 'a', text: 'a' }], parents: [] });
    const prompt = smallSystemPrompt([link('a'), link('b')].map(smallSelection));
    expect(prompt).toContain('"parentId":"nav"');
    expect(prompt.match(/"id":"nav"/g)).toHaveLength(1);
    expect(prompt).toContain('"styles":{"display":"flex","gap":"24px"}');
    expect(prompt).not.toContain('borderRadius');
  });

  it("cuts a tool's descriptions to a sentence and drops what tells a model nothing", () => {
    const tool = {
      type: 'function' as const,
      function: {
        name: 'update_nodes',
        description: 'Applies patches in one step. styles are merged; null removes one.',
        parameters: {
          $schema: 'http://json-schema.org/draft-07/schema#',
          type: 'object',
          additionalProperties: false,
          required: ['updates'],
          properties: {
            updates: {
              type: 'array',
              minItems: 1,
              items: {
                type: 'object',
                properties: {
                  // Property names that look like schema keywords are kept.
                  default: { type: 'string', description: 'A name, e.g. a default. Second sentence.' },
                  styles: { type: 'object', propertyNames: { type: 'string' }, additionalProperties: { type: ['string', 'null'] } },
                  mode: { type: 'string', enum: ['fixed', 'hug'], description: '"hug" sizes it to its content: height follows.' },
                },
              },
            },
          },
        },
      },
    };
    expect(smallTool(tool).function).toEqual({
      name: 'update_nodes',
      description: 'Applies patches in one step.',
      parameters: {
        type: 'object',
        required: ['updates'],
        properties: {
          updates: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                default: { type: 'string', description: 'A name, e.g. a default.' },
                styles: { type: 'object', additionalProperties: { type: ['string', 'null'] } },
                mode: { type: 'string', enum: ['fixed', 'hug'], description: '"hug" sizes it to its content: height follows.' },
              },
            },
          },
        },
      },
    });
  });
});
