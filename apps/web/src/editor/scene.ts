import { useSyncExternalStore } from 'react';
import { changedNodeIds, readNode, sortSiblings, type GridDocument, type SceneNode } from '@weft/core';

const ROOT_KEY = '\u0000root';
const EMPTY: readonly string[] = [];

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

function sameNestedStyles(
  a: Record<string, Record<string, string>> | undefined,
  b: Record<string, Record<string, string>> | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const ak = Object.keys(a);
  if (ak.length !== Object.keys(b).length) return false;
  for (const k of ak) {
    const av = a[k];
    const bv = b[k];
    if (!av || !bv) return false;
    const pk = Object.keys(av);
    if (pk.length !== Object.keys(bv).length) return false;
    for (const p of pk) if (av[p] !== bv[p]) return false;
  }
  return true;
}

/** Walks up to the top-level artboard id holding `node`, tolerating cycles or missing parents. */
function rootOf(node: SceneNode | undefined, map: ReadonlyMap<string, SceneNode>): string | null {
  if (!node) return null;
  let cur: SceneNode = node;
  const seen = new Set<string>([cur.id]);
  while (cur.parentId !== null) {
    if (seen.has(cur.parentId)) return null;
    const parent = map.get(cur.parentId);
    if (!parent) return null;
    seen.add(parent.id);
    cur = parent;
  }
  return cur.id;
}

/** Collects every main component id enclosing `node` (including `node` itself), tolerating cycles. */
function collectComponents(node: SceneNode | undefined, map: ReadonlyMap<string, SceneNode>, out: Set<string>): boolean {
  if (!node) return false;
  let found = false;
  let cur: SceneNode | undefined = node;
  const seen = new Set<string>();
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    if (cur.component) {
      out.add(cur.id);
      found = true;
    }
    cur = cur.parentId ? map.get(cur.parentId) : undefined;
  }
  return found;
}

function overridesChanged(prev: SceneNode | undefined, curr: SceneNode | undefined): boolean {
  if (!prev || !curr) return true;
  if (prev.parentId !== curr.parentId) return true;
  if (prev.hidden !== curr.hidden) return true;
  if (!!prev.component !== !!curr.component) return true;
  if (prev.instance?.component !== curr.instance?.component) return true;
  return !sameNestedStyles(prev.breakpoints, curr.breakpoints) || !sameNestedStyles(prev.states, curr.states);
}

/**
 * Immutable, structurally shared projection of the Yjs document for React.
 * Unchanged nodes keep their object identity so memoized views skip renders.
 */
export class SceneStore {
  nodes: ReadonlyMap<string, SceneNode> = new Map();
  private childIndex: ReadonlyMap<string, readonly string[]> = new Map();
  private instanceIds = new Set<string>();
  private versionSeq = 0;
  private globalOverrideVersion = 0;
  private artboardOverrideVersions = new Map<string, number>();
  private globalComponentVersion = 0;
  private componentVersions = new Map<string, number>();
  private globalSlotVersion = 0;
  private slotVersions = new Map<string, number>();
  private listeners = new Set<() => void>();

  constructor(private readonly doc: GridDocument) {
    this.refresh(null);
    doc.nodes.observeDeep((events) => this.refresh(changedNodeIds(events, doc.nodes)));
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  children(parentId: string | null): readonly string[] {
    return this.childIndex.get(parentId ?? ROOT_KEY) ?? EMPTY;
  }

  /** Bumps only when breakpoint/state CSS for `rootId` (or a component it could instantiate) may have changed. */
  overrideVersion(rootId: string): number {
    return Math.max(this.globalOverrideVersion, this.artboardOverrideVersions.get(rootId) ?? 0);
  }

  /** Bumps only when `componentId`'s subtree (or a component it nests) changes. */
  componentVersion(componentId: string): number {
    return Math.max(this.globalComponentVersion, this.componentVersions.get(componentId) ?? 0);
  }

  /** Bumps when any direct child of `instanceId` changes its target `slot`. */
  slotVersion(instanceId: string): number {
    return Math.max(this.globalSlotVersion, this.slotVersions.get(instanceId) ?? 0);
  }

  private refresh(changed: Set<string> | null): void {
    const prevNodes = this.nodes;
    const next = new Map(changed ? prevNodes : []);

    if (changed === null) {
      this.instanceIds.clear();
      for (const [id, y] of this.doc.nodes) {
        const node = readNode(y);
        next.set(id, node);
        if (node.instance) this.instanceIds.add(id);
      }
      this.nodes = next;

      const groups = new Map<string, SceneNode[]>();
      for (const node of next.values()) {
        const key = node.parentId ?? ROOT_KEY;
        const list = groups.get(key) ?? [];
        list.push(node);
        groups.set(key, list);
      }
      const childIndex = new Map<string, readonly string[]>();
      for (const [key, list] of groups) {
        const ids = sortSiblings(list).map((n) => n.id);
        const prev = this.childIndex.get(key);
        childIndex.set(key, prev && sameIds(prev, ids) ? prev : ids);
      }
      this.childIndex = childIndex;
      const v = ++this.versionSeq;
      this.globalOverrideVersion = v;
      this.artboardOverrideVersions.clear();
      this.globalComponentVersion = v;
      this.componentVersions.clear();
      this.globalSlotVersion = v;
      this.slotVersions.clear();
      for (const listener of this.listeners) listener();
      return;
    }

    const dirtyParents = new Set<string>();
    const removedFrom = new Map<string, Set<string>>();
    const addedTo = new Map<string, Set<string>>();
    const markSet = (map: Map<string, Set<string>>, key: string, id: string) => {
      let s = map.get(key);
      if (!s) map.set(key, (s = new Set()));
      s.add(id);
    };

    for (const id of changed) {
      const prev = prevNodes.get(id);
      const y = this.doc.nodes.get(id);
      const curr = y ? readNode(y) : undefined;
      if (curr) {
        next.set(id, curr);
        if (curr.instance) this.instanceIds.add(id);
        else this.instanceIds.delete(id);
      } else {
        next.delete(id);
        this.instanceIds.delete(id);
      }

      const oldKey = prev ? (prev.parentId ?? ROOT_KEY) : null;
      const newKey = curr ? (curr.parentId ?? ROOT_KEY) : null;
      if (oldKey !== newKey || prev?.index !== curr?.index) {
        if (oldKey !== null) {
          dirtyParents.add(oldKey);
          if (oldKey !== newKey) markSet(removedFrom, oldKey, id);
        }
        if (newKey !== null) {
          dirtyParents.add(newKey);
          if (oldKey !== newKey) markSet(addedTo, newKey, id);
        }
      }
    }
    this.nodes = next;

    if (dirtyParents.size > 0) {
      const childIndex = new Map(this.childIndex);
      for (const key of dirtyParents) {
        const ids = new Set(this.childIndex.get(key) ?? EMPTY);
        const rem = removedFrom.get(key);
        if (rem) for (const id of rem) ids.delete(id);
        const add = addedTo.get(key);
        if (add) for (const id of add) ids.add(id);
        const list: SceneNode[] = [];
        for (const id of ids) {
          const n = next.get(id);
          if (n) list.push(n);
        }
        if (list.length === 0) {
          childIndex.delete(key);
        } else {
          const sorted = sortSiblings(list).map((n) => n.id);
          const prev = this.childIndex.get(key);
          childIndex.set(key, prev && sameIds(prev, sorted) ? prev : sorted);
        }
      }
      this.childIndex = childIndex;
    }

    const dirtyComponents = new Set<string>();
    const dirtyOverrideArtboards = new Set<string>();
    const dirtySlotInstances = new Set<string>();
    let globalOverridesDirty = false;

    for (const id of changed) {
      const prev = prevNodes.get(id);
      const curr = next.get(id);
      if (prev?.slot !== curr?.slot) {
        if (prev?.parentId) dirtySlotInstances.add(prev.parentId);
        if (curr?.parentId) dirtySlotInstances.add(curr.parentId);
      }
      const inCompPrev = collectComponents(prev, prevNodes, dirtyComponents);
      const inCompCurr = collectComponents(curr, next, dirtyComponents);
      if (overridesChanged(prev, curr)) {
        if (inCompPrev || inCompCurr) {
          globalOverridesDirty = true;
        } else {
          const rPrev = rootOf(prev, prevNodes);
          const rCurr = rootOf(curr, next);
          if (rPrev) dirtyOverrideArtboards.add(rPrev);
          if (rCurr) dirtyOverrideArtboards.add(rCurr);
        }
      }
    }

    // Propagate component edits to outer components that nest an instance of them.
    if (dirtyComponents.size > 0) {
      let grew = true;
      while (grew) {
        grew = false;
        for (const instId of this.instanceIds) {
          const inst = next.get(instId);
          if (!inst?.instance || !dirtyComponents.has(inst.instance.component)) continue;
          const before = dirtyComponents.size;
          collectComponents(inst, next, dirtyComponents);
          if (dirtyComponents.size > before) grew = true;
        }
      }
      const v = ++this.versionSeq;
      for (const compId of dirtyComponents) this.componentVersions.set(compId, v);
    }

    if (globalOverridesDirty) {
      this.globalOverrideVersion = ++this.versionSeq;
    } else if (dirtyOverrideArtboards.size > 0) {
      const v = ++this.versionSeq;
      for (const rootId of dirtyOverrideArtboards) this.artboardOverrideVersions.set(rootId, v);
    }

    if (dirtySlotInstances.size > 0) {
      const v = ++this.versionSeq;
      for (const instId of dirtySlotInstances) this.slotVersions.set(instId, v);
    }

    for (const listener of this.listeners) listener();
  }
}

export function makeSceneHooks(scene: SceneStore) {
  return {
    useNode: (id: string) => useSyncExternalStore(scene.subscribe, () => scene.nodes.get(id)),
    useChildren: (parentId: string | null) => useSyncExternalStore(scene.subscribe, () => scene.children(parentId)),
    useOverrideVersion: (rootId: string) => useSyncExternalStore(scene.subscribe, () => scene.overrideVersion(rootId)),
    useComponentVersion: (componentId: string) => useSyncExternalStore(scene.subscribe, () => scene.componentVersion(componentId)),
    useSlotVersion: (instanceId: string) => useSyncExternalStore(scene.subscribe, () => scene.slotVersion(instanceId)),
  };
}
