import { useSyncExternalStore } from 'react';
import {
  PROP_NAME,
  VOID_TAGS,
  componentPropSpecs,
  componentSlots,
  enclosingComponent,
  storybookSlots,
  type SceneLookup,
  type SceneNode,
} from '@weft/core';
import { doc, isLocked, run, scene } from './editor';
import { useEditor } from './store';
import { zoomTo } from './viewport';

export const sceneLookup: SceneLookup = {
  node: (id) => scene.nodes.get(id),
  children: (id) => scene.children(id),
};

function hasDescendantComponent(id: string): boolean {
  const stack = [...scene.children(id)];
  while (stack.length) {
    const cur = stack.pop()!;
    const node = scene.nodes.get(cur);
    if (!node) continue;
    if (node.component) return true;
    stack.push(...scene.children(cur));
  }
  return false;
}

/** True when `node` can hold child layers (a non-void frame, a slotted Storybook component, or an instance whose component declares at least one slot). */
export function canHoldChildren(node: SceneNode | undefined): boolean {
  if (!node || node.type !== 'frame' || VOID_TAGS.has(node.tag)) return false;
  if (node.storybook) return storybookSlots(node.storybook).length > 0;
  if (!node.instance) return true;
  return componentSlots(node.instance.component, sceneLookup).length > 0;
}

/** True when `id` can be marked as a main component without violating core rules. */
export function canCreateComponent(id: string): boolean {
  const node = scene.nodes.get(id);
  if (!node || node.parentId === null || node.component || node.instance || node.storybook) return false;
  if (enclosingComponent(node.parentId, sceneLookup) !== null) return false;
  return !hasDescendantComponent(id);
}

/** Component id holding `id` (including `id` itself), or null. */
export function enclosingComponentOf(id: string): string | null {
  return enclosingComponent(id, sceneLookup);
}

/** Counts how many instances currently point at `componentId`. */
export function instanceCountOf(componentId: string): number {
  let count = 0;
  for (const node of scene.nodes.values()) {
    if (node.instance?.component === componentId) count++;
  }
  return count;
}

export function createComponent(id: string): void {
  run(() => doc.updateNode(id, { component: true }));
}

export function removeComponent(id: string): void {
  run(() => doc.updateNode(id, { component: false }));
}

export function detachInstance(id: string): void {
  run(() => doc.updateNode(id, { instance: null }));
}

export function goToComponent(componentId: string): void {
  if (!scene.nodes.has(componentId)) return;
  useEditor.getState().select([componentId]);
  zoomTo(useEditor.getState().camera.zoom, [componentId]);
}

/**
 * Inserts an instance of `componentId` into a sensible place near the current
 * selection (inside a selected container that isn't part of the component,
 * after a selected sibling or the component itself, or into the first artboard)
 * and selects the new instance.
 */
export function insertInstance(componentId: string): string | undefined {
  const comp = scene.nodes.get(componentId);
  if (!comp?.component) return undefined;

  const { selection } = useEditor.getState();
  const selected = selection.length === 1 ? scene.nodes.get(selection[0]!) : undefined;

  let parentId: string | null = null;
  let beforeId: string | null = null;

  if (selected && !isLocked(selected.id)) {
    const insideSameComp = enclosingComponent(selected.id, sceneLookup) === componentId;
    const isContainer = canHoldChildren(selected);
    if (isContainer && !insideSameComp && !selected.component) {
      parentId = selected.id;
      beforeId = null;
    } else if (selected.parentId !== null) {
      // Place right after the selected layer (or right after the component itself) in its parent.
      parentId = selected.parentId;
      const siblings = scene.children(parentId);
      const at = siblings.indexOf(selected.id);
      beforeId = at >= 0 ? (siblings[at + 1] ?? null) : null;
    }
  }

  if (parentId === null) {
    parentId = comp.parentId ?? scene.children(null)[0] ?? null;
  }
  if (parentId === null) {
    useEditor.getState().setNotice('Add an artboard before inserting a component instance');
    return undefined;
  }

  const id = run(() =>
    doc.createNode({
      type: 'frame',
      name: comp.name,
      parentId,
      beforeId,
      instance: { component: componentId },
    }),
  );
  if (id) useEditor.getState().select([id]);
  return id;
}

/** Derives a valid unique camelCase prop name from a layer name, style, or attribute. */
export function suggestPropName(raw: string, existing: ReadonlySet<string>): string {
  const words = raw.split(/[^a-zA-Z0-9]+/).filter(Boolean);
  const joined = words
    .map((word, i) => {
      const cleaned = word === word.toUpperCase() ? word.toLowerCase() : word;
      return i === 0 ? cleaned.slice(0, 1).toLowerCase() + cleaned.slice(1) : cleaned.slice(0, 1).toUpperCase() + cleaned.slice(1);
    })
    .join('');
  let base = joined.replace(/^[^a-z]+/i, '');
  base = base ? base.slice(0, 1).toLowerCase() + base.slice(1) : 'value';
  if (!PROP_NAME.test(base)) base = 'value';
  if (!existing.has(base)) return base;
  for (let i = 2; i < 100; i++) {
    const candidate = `${base}${i}`;
    if (!existing.has(candidate)) return candidate;
  }
  return base;
}

export interface ComponentSummary {
  id: string;
  name: string;
  tag: string;
  instances: number;
  propCount: number;
}

let cachedNodes: ReadonlyMap<string, SceneNode> | null = null;
let cachedComponents: ComponentSummary[] = [];

function getComponentSummaries(): ComponentSummary[] {
  if (cachedNodes === scene.nodes) return cachedComponents;
  cachedNodes = scene.nodes;
  const counts = new Map<string, number>();
  const mains: SceneNode[] = [];
  for (const node of scene.nodes.values()) {
    if (node.component) mains.push(node);
    if (node.instance) counts.set(node.instance.component, (counts.get(node.instance.component) ?? 0) + 1);
  }
  const next = mains
    .map((n) => ({
      id: n.id,
      name: n.name,
      tag: n.tag,
      instances: counts.get(n.id) ?? 0,
      propCount: Object.keys(componentPropSpecs(n.id, sceneLookup)).length,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  if (
    next.length === cachedComponents.length &&
    next.every(
      (c, i) =>
        c.id === cachedComponents[i]!.id &&
        c.name === cachedComponents[i]!.name &&
        c.tag === cachedComponents[i]!.tag &&
        c.instances === cachedComponents[i]!.instances &&
        c.propCount === cachedComponents[i]!.propCount,
    )
  ) {
    return cachedComponents;
  }
  cachedComponents = next;
  return cachedComponents;
}

/** Reactive list of all main components in the document. */
export function useDocumentComponents(): ComponentSummary[] {
  return useSyncExternalStore(scene.subscribe, getComponentSummaries);
}
