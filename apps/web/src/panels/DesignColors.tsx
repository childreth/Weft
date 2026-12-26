import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { componentPropSpecs, componentStyleProps, nodeColors, swapNodeColor, type SceneNode, type StyleProp, type StyleProps } from '@weft/core';
import { sceneLookup } from '../editor/components';
import { doc, run, scene } from '../editor/editor';
import { useEditor } from '../editor/store';
import { ColorField, Fields, usePanel } from './designControls';
import { Section } from './controls';

/**
 * Every color set in the selection and the layers inside it, to find where
 * one is used and to swap it everywhere at once.
 */

interface Used {
  color: string;
  ids: string[];
  props: Set<StyleProp>;
}

/** Colors shown before "Show all". */
const SHOWN = 8;

/** Layers keep their identity until they change, so an edit reads only the ones it touched. */
const read = new WeakMap<SceneNode, ReturnType<typeof nodeColors>>();
/** The props an instance's component lets it set; they depend on the component, so nothing keeps them. */
const stylePropsOf = (node: SceneNode): StyleProps | undefined => (node.instance ? componentStyleProps(componentPropSpecs(node.instance.component, sceneLookup)) : undefined);

function colorsOf(node: SceneNode) {
  const props = stylePropsOf(node);
  if (props) return nodeColors(node, props);
  let colors = read.get(node);
  if (!colors) read.set(node, (colors = nodeColors(node)));
  return colors;
}

/** The colors, most used first, and whether any layer draws some that aren't its own. */
function usedColors(roots: readonly SceneNode[]): { colors: Used[]; layers: number; borrowed: boolean } {
  const byColor = new Map<string, Used>();
  const seen = new Set<string>();
  let borrowed = false;
  const visit = (id: string) => {
    const node = scene.nodes.get(id);
    if (!node || seen.has(id)) return;
    seen.add(id);
    if (node.instance || node.storybook) borrowed = true;
    for (const [color, props] of colorsOf(node)) {
      const used = byColor.get(color) ?? { color, ids: [], props: new Set() };
      used.ids.push(id);
      props.forEach((p) => used.props.add(p));
      byColor.set(color, used);
    }
    scene.children(id).forEach(visit);
  };
  roots.forEach((n) => visit(n.id));
  return { colors: [...byColor.values()].sort((a, b) => b.ids.length - a.ids.length), layers: seen.size, borrowed };
}

export function ColorsSection() {
  const { nodes } = usePanel();
  // The layers inside can change without the selected ones changing.
  const all = useSyncExternalStore(scene.subscribe, () => scene.nodes);
  const { colors, layers, borrowed } = useMemo(() => usedColors(nodes), [nodes, all]);
  const [open, setOpen] = useState(false);
  // One layer's colors are already in the sections above.
  if (layers < 2 || !colors.length) return null;
  return (
    <Section title="Colors in use" testId="design-colors">
      {(open ? colors : colors.slice(0, SHOWN)).map((used) => <ColorRow key={used.color} used={used} />)}
      {colors.length > SHOWN && (
        <button type="button" className="gf-dz-link is-start" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Show fewer' : `Show all ${colors.length}`}
        </button>
      )}
      {borrowed && <p className="gf-dz-note">Colors that come from a component aren’t listed. Change those in the component.</p>}
    </Section>
  );
}

const cssName = (prop: string) => prop.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

function ColorRow({ used: { color, ids, props } }: { used: Used }) {
  const [pointed, setPointed] = useState(false);
  const [focused, setFocused] = useState(false);
  const active = pointed || focused;
  useEffect(() => {
    if (!active) return;
    const { setHighlighted } = useEditor.getState();
    setHighlighted(ids);
    return () => setHighlighted([]);
  }, [active, ids]);
  const count = ids.length === 1 ? '1 layer' : `${ids.length} layers`;
  const swap = (to: string) => {
    if (!CSS.supports('color', to)) return useEditor.getState().setNotice(`“${to}” isn’t a color CSS knows.`);
    run(() =>
      doc.transact(() => {
        for (const id of ids) {
          const node = scene.nodes.get(id);
          const patch = node && swapNodeColor(node, color, to, stylePropsOf(node));
          if (patch) doc.updateNode(id, patch);
        }
      }),
    );
  };
  return (
    <div
      onPointerEnter={() => setPointed(true)}
      onPointerLeave={() => setPointed(false)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
    >
      <Fields
        className="has-count"
        action={
          <button type="button" className="gf-dz-count" aria-label={`Select ${count}`} title={`Select the ${count} using it`} onClick={() => useEditor.getState().select(ids)}>
            {ids.length}
          </button>
        }
      >
        <ColorField label="Color in use" prop="borderColor" value={color} css={`Change it everywhere here: ${count}\n${[...props].map(cssName).join(', ')}`} onSet={swap} />
      </Fields>
    </div>
  );
}
