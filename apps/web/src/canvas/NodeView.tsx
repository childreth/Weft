import { createElement, memo, useLayoutEffect, useMemo, useRef, useSyncExternalStore, type CSSProperties, type ReactElement } from 'react';
import { VOID_TAGS, defaultSlotName, instanceTree, storybookSlots, withoutOverlaps, type SceneLookup, type SceneNode, type SceneTree } from '@weft/core';
import { displaySrc } from '../editor/assets';
import { doc, history, run, scene, useChildren, useComponentVersion, useNode, useSlotVersion } from '../editor/editor';
import { useEditor, type EditingProp } from '../editor/store';
import { holdsSelection, isRevealable, reactAttributes } from './behaviors';
import { nodeElements } from './elements';
import { Model3DView } from './Model3DView';
import { StorybookView } from './StorybookView';

type RefCleanup = (el: HTMLElement | null) => (() => void) | void;
const refCallbacks = new Map<string, RefCleanup>();

function registerRef(id: string): RefCleanup {
  let fn = refCallbacks.get(id);
  if (!fn) {
    fn = (el: HTMLElement | null) => {
      if (!el) return;
      nodeElements.set(id, el);
      return () => {
        if (nodeElements.get(id) === el) nodeElements.delete(id);
        if (refCallbacks.get(id) === fn) refCallbacks.delete(id);
      };
    };
    refCallbacks.set(id, fn);
  }
  return fn;
}

function toStyle(node: Pick<SceneNode, 'styles' | 'hidden'>, isRoot: boolean): CSSProperties {
  // React updates styles one property at a time, so a shorthand and a longhand for the same side can't both be there.
  const style: CSSProperties = { ...withoutOverlaps(node.styles) } as CSSProperties;
  if (isRoot) {
    style.width = '100%';
    style.height = '100%';
  }
  if (node.hidden) style.display = 'none';
  return style;
}

/** Commit hook for the text node currently being edited, if any. */
export let commitActiveText: (() => void) | null = null;

function EditableText({ node, props }: { node: SceneNode; props: Record<string, unknown> }) {
  const ref = useRef<HTMLElement | null>(null);
  const register = (props.ref as (el: HTMLElement | null) => void | (() => void));

  useLayoutEffect(() => {
    const el = ref.current!;
    el.textContent = node.text ?? '';
    el.focus();
    getSelection()?.selectAllChildren(el);
    let done = false;
    const commit = () => {
      if (done) return;
      done = true;
      commitActiveText = null;
      const text = el.innerText.replace(/\n$/, '');
      if (doc.has(node.id)) {
        run(() => (text.trim() === '' ? doc.deleteNodes([node.id]) : doc.updateNode(node.id, { text })));
      }
      history.endGesture();
      useEditor.getState().setEditingText(null);
    };
    commitActiveText = commit;
    return () => {
      if (commitActiveText === commit) commitActiveText = null;
    };
    // Only on mount: the DOM owns the text while editing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return createElement(node.tag, {
    ...props,
    ref: (el: HTMLElement | null) => {
      ref.current = el;
      return register(el);
    },
    contentEditable: 'plaintext-only',
    suppressContentEditableWarning: true,
    spellCheck: false,
    onBlur: () => commitActiveText?.(),
    onKeyDown: (e: KeyboardEvent) => {
      e.stopPropagation();
      if (e.key === 'Escape' || (e.key === 'Enter' && !e.shiftKey)) {
        e.preventDefault();
        commitActiveText?.();
      }
    },
  });
}

/** Inline canvas text editor for a bound text prop on a component instance. */
function EditablePropText({
  tag,
  text,
  instanceId,
  propName,
  props,
}: {
  tag: string;
  text: string;
  instanceId: string;
  propName: string;
  props: Record<string, unknown>;
}) {
  const ref = useRef<HTMLElement | null>(null);
  const register = props.ref as ((el: HTMLElement | null) => void | (() => void)) | undefined;

  useLayoutEffect(() => {
    const el = ref.current!;
    el.textContent = text;
    el.focus();
    getSelection()?.selectAllChildren(el);
    let done = false;
    const commit = () => {
      if (done) return;
      done = true;
      commitActiveText = null;
      const next = el.innerText.replace(/\n$/, '');
      if (doc.has(instanceId)) {
        run(() => doc.updateNode(instanceId, { props: { [propName]: next } }));
      }
      history.endGesture();
      useEditor.getState().setEditingProp(null);
    };
    commitActiveText = commit;
    return () => {
      if (commitActiveText === commit) commitActiveText = null;
    };
    // Only on mount: the DOM owns the text while editing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return createElement(tag, {
    ...props,
    ref: (el: HTMLElement | null) => {
      ref.current = el;
      return register?.(el);
    },
    contentEditable: 'plaintext-only',
    suppressContentEditableWarning: true,
    spellCheck: false,
    onBlur: () => commitActiveText?.(),
    onKeyDown: (e: KeyboardEvent) => {
      e.stopPropagation();
      if (e.key === 'Escape' || (e.key === 'Enter' && !e.shiftKey)) {
        e.preventDefault();
        commitActiveText?.();
      }
    },
  });
}

const sceneLookup: SceneLookup = { node: (id) => scene.nodes.get(id), children: (id) => scene.children(id) };

/**
 * A layer drawn for an instance. It has no id of its own: a click lands on the
 * instance, and its breakpoint and state rules find it by `data-gf-src`, the
 * component layer it comes from.
 */
function drawnLayer(layer: SceneTree, editingProp: EditingProp | null): ReactElement {
  // Real child projected into a component slot: render as a full interactive NodeView with its own id.
  if (layer.source === undefined) return <NodeView key={layer.id} id={layer.id} />;
  const props: Record<string, unknown> = {
    ...reactAttributes(layer.attributes),
    key: layer.id,
    'data-gf-src': layer.source,
    ...(layer.theme && { 'data-theme': layer.theme }),
    style: toStyle(layer, false),
  };
  if (layer.attributes.src !== undefined) props.src = displaySrc(layer.attributes.src);
  if (layer.tag === 'img') props.draggable = false;
  if (layer.tag === 'weft-3d') {
    return (
      <Model3DView
        key={layer.id}
        props={props}
        src={props.src as string | undefined}
        sceneJson={layer.attributes['data-scene']}
        cameraOrbit={layer.attributes['camera-orbit']}
        animateAttr={layer.attributes['data-animate']}
        explodedAttr={layer.attributes['data-exploded']}
        alt={layer.attributes.alt}
      />
    );
  }
  if (layer.type === 'text') {
    if (layer.tag === 'textarea') return createElement(layer.tag, { ...props, defaultValue: layer.text ?? '' });
    if (editingProp && layer.source === editingProp.sourceId) {
      const { key, ...rest } = props;
      return (
        <EditablePropText
          key={key as string}
          tag={layer.tag}
          text={layer.text ?? ''}
          instanceId={editingProp.instanceId}
          propName={editingProp.propName}
          props={rest}
        />
      );
    }
    return createElement(layer.tag, props, layer.text);
  }
  if (VOID_TAGS.has(layer.tag)) return createElement(layer.tag, props);
  return createElement(layer.tag, props, layer.children.map((child) => drawnLayer(child, editingProp)));
}

/**
 * An instance: its component's layers, worked out from the scene only when
 * this instance or its component's subtree changes, under the instance's own element.
 */
function InstanceView({ node, childIds, props }: { node: SceneNode; childIds: readonly string[]; props: Record<string, unknown> }) {
  const componentVersion = useComponentVersion(node.instance!.component);
  const slotVersion = useSlotVersion(node.id);
  const editingProp = useEditor((s) => (s.editingProp?.instanceId === node.id ? s.editingProp : null));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const tree = useMemo(() => instanceTree(node, sceneLookup), [node, componentVersion, childIds, slotVersion]);
  // Its component is gone: an empty frame that can still be selected and fixed.
  if (!tree) return createElement('div', { ...props, 'data-gf-missing': '' });
  const own: Record<string, unknown> = { ...props, ...reactAttributes(tree.attributes), style: toStyle(tree, false) };
  if (tree.theme) own['data-theme'] = tree.theme;
  if (tree.attributes.src !== undefined) own.src = displaySrc(tree.attributes.src);
  if (tree.tag === 'weft-3d') {
    return (
      <Model3DView
        props={own}
        src={own.src as string | undefined}
        sceneJson={tree.attributes['data-scene']}
        cameraOrbit={tree.attributes['camera-orbit']}
        animateAttr={tree.attributes['data-animate']}
        explodedAttr={tree.attributes['data-exploded']}
        alt={tree.attributes.alt}
      />
    );
  }
  if (tree.type === 'text') {
    if (editingProp && editingProp.sourceId === node.instance!.component && tree.tag !== 'textarea') {
      return (
        <EditablePropText
          tag={tree.tag}
          text={tree.text ?? ''}
          instanceId={editingProp.instanceId}
          propName={editingProp.propName}
          props={own}
        />
      );
    }
    return createElement(tree.tag, own, tree.text);
  }
  if (VOID_TAGS.has(tree.tag)) return createElement(tree.tag, own);
  return createElement(tree.tag, own, tree.children.map((child) => drawnLayer(child, editingProp)));
}

/** Projects real editable `<NodeView>` children into a Storybook component's Shadow DOM `<slot>`s. */
function SlottedStorybookView({ node, childIds, props }: { node: SceneNode; childIds: readonly string[]; props: Record<string, unknown> }) {
  useSlotVersion(node.id);
  const slots = storybookSlots(node.storybook);
  const defaultSlot = defaultSlotName(slots);
  const slotted =
    slots.length > 0 && childIds.length > 0
      ? childIds.map((childId) => {
          const child = scene.nodes.get(childId);
          const target = child?.slot && slots.includes(child.slot) ? child.slot : defaultSlot;
          const slotAttr = target && target !== 'children' ? target : undefined;
          return <NodeView key={childId} id={childId} slotAttr={slotAttr} />;
        })
      : undefined;
  return (
    <StorybookView node={node} props={props} hasSlottedChildren={Boolean(slotted?.length)}>
      {slotted}
    </StorybookView>
  );
}

const subscribeNever = () => () => {};
const subscribeSceneAndEditor = (listener: () => void) => {
  const offScene = scene.subscribe(listener);
  const offEditor = useEditor.subscribe(listener);
  return () => {
    offScene();
    offEditor();
  };
};

/** Whether `id` holds the selection: changes when the selection does, or when a selected layer moves in or out. */
function useHoldsSelection(id: string, enabled: boolean): boolean {
  return useSyncExternalStore(enabled ? subscribeSceneAndEditor : subscribeNever, () => enabled && holdsSelection(id, useEditor.getState().selection));
}

// Named apart from the constant: inside a function called NodeView, <NodeView> would be that function, without the memo.
export const NodeView = memo(function NodeViewContent({ id, isRoot = false, slotAttr }: { id: string; isRoot?: boolean; slotAttr?: string }) {
  const node = useNode(id);
  const childIds = useChildren(id);
  const editing = useEditor((s) => s.editingTextId === id);
  const preview = useEditor((s) => (s.statePreview?.id === id ? s.statePreview.state : undefined));
  // A popover, dialog or details shows its content while it or a layer inside is selected, so it can be edited.
  const revealable = !!node && isRevealable(node.tag, node.attributes);
  const revealed = useHoldsSelection(id, revealable);
  if (!node) return null;

  const props: Record<string, unknown> = {
    ...reactAttributes(node.attributes),
    'data-gf-id': id,
    ...(slotAttr && { slot: slotAttr }),
    ...(node.theme && { 'data-theme': node.theme }),
    ...(preview && { 'data-gf-preview': preview }),
    ref: registerRef(id),
    style: toStyle(node, isRoot),
  };
  if (node.attributes.src !== undefined) props.src = displaySrc(node.attributes.src);
  if (revealed) {
    if (node.tag === 'details') props.open = true;
    else props['data-gf-open'] = '';
  }
  // The canvas handles drags itself; a dragged image would start the browser's own.
  if (node.tag === 'img') props.draggable = false;
  if (node.instance) return <InstanceView node={node} childIds={childIds} props={props} />;
  if (node.storybook) return <SlottedStorybookView node={node} childIds={childIds} props={props} />;

  if (node.type === 'text') {
    // A textarea's text is its starting value; it's edited in the Inspector.
    if (node.tag === 'textarea') return createElement(node.tag, { ...props, defaultValue: node.text ?? '' });
    if (editing) return <EditableText node={node} props={props} />;
    return createElement(node.tag, props, node.text);
  }
  if (node.tag === 'weft-3d') {
    return (
      <Model3DView
        nodeId={id}
        props={props}
        src={props.src as string | undefined}
        sceneJson={node.attributes['data-scene']}
        cameraOrbit={node.attributes['camera-orbit']}
        animateAttr={node.attributes['data-animate']}
        explodedAttr={node.attributes['data-exploded']}
        alt={node.attributes.alt}
      />
    );
  }
  if (VOID_TAGS.has(node.tag)) return createElement(node.tag, props);
  return createElement(
    node.tag,
    props,
    childIds.map((childId) => <NodeView key={childId} id={childId} />),
  );
});
