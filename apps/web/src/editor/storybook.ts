import { useSyncExternalStore } from 'react';
import {
  mergeStorybookRef,
  type StorybookArgType,
  type StorybookArgValue,
  type StorybookSnapshot,
  type StorybookStoryEntry,
} from '@weft/core';
import { nodeElements } from '../canvas/elements';
import { HTTP_URL } from './assets';
import { canHoldChildren } from './components';
import { doc, isLocked, run, scene } from './editor';
import { useEditor } from './store';

/**
 * Editor-side Storybook client: syncs the document's `storybookUrl` via Yjs,
 * caches the connected Storybook index + per-story `argTypes`/`initialArgs`,
 * and calls the local Weft server's `/storybook/*` routes for 2× PNG captures.
 */

export interface StorybookCatalogState {
  url: string | null;
  status: 'idle' | 'loading' | 'connected' | 'error';
  stories: StorybookStoryEntry[];
  error: string | null;
}

export interface StorybookMetaCacheEntry {
  status: 'loading' | 'ready' | 'error';
  argTypes: StorybookArgType[];
  initialArgs: Record<string, StorybookArgValue>;
  snapshot?: StorybookSnapshot;
  error?: string;
}

let catalog: StorybookCatalogState = { url: null, status: 'idle', stories: [], error: null };
const catalogListeners = new Set<() => void>();
const notifyCatalog = () => catalogListeners.forEach((fn) => fn());

const metaStore = new Map<string, StorybookMetaCacheEntry>();
const metaListeners = new Set<() => void>();
const notifyMeta = () => metaListeners.forEach((fn) => fn());

// Subscribe to Yjs `doc.settings` for document-level `storybookUrl`.
let currentUrl: string | null = doc.getStorybookUrl();
const urlListeners = new Set<() => void>();
doc.settings.observe(() => {
  const next = doc.getStorybookUrl();
  if (next !== currentUrl) {
    currentUrl = next;
    urlListeners.forEach((fn) => fn());
    if (next && catalog.url !== next) void loadStorybookIndex(next);
    if (!next) {
      catalog = { url: null, status: 'idle', stories: [], error: null };
      notifyCatalog();
    }
  }
});

/** Reactive hook for the document's connected Storybook URL (or null). */
export function useStorybookUrl(): string | null {
  return useSyncExternalStore(
    (cb) => {
      urlListeners.add(cb);
      return () => urlListeners.delete(cb);
    },
    () => currentUrl,
  );
}

/** Reactive hook for the connected Storybook catalog (stories list + connection status). */
export function useStorybookCatalog(): StorybookCatalogState {
  return useSyncExternalStore(
    (cb) => {
      catalogListeners.add(cb);
      return () => catalogListeners.delete(cb);
    },
    () => catalog,
  );
}

/** Reactive hook for a single story's extracted `argTypes` and `initialArgs`. */
export function useStorybookMeta(url: string | null, storyId: string | undefined): StorybookMetaCacheEntry | null {
  const key = url && storyId ? `${url}|${storyId}` : '';
  return useSyncExternalStore(
    (cb) => {
      metaListeners.add(cb);
      return () => metaListeners.delete(cb);
    },
    () => (key ? (metaStore.get(key) ?? null) : null),
  );
}

/** Fetches `<url>/index.json` via the Weft server without modifying the document. */
export async function loadStorybookIndex(url: string): Promise<StorybookStoryEntry[]> {
  catalog = { url, status: 'loading', stories: catalog.url === url ? catalog.stories : [], error: null };
  notifyCatalog();
  try {
    const res = await fetch(`${HTTP_URL}/storybook/index?url=${encodeURIComponent(url)}`);
    const data = (await res.json()) as { url?: string; stories?: StorybookStoryEntry[]; error?: string };
    if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
    const stories = data.stories ?? [];
    catalog = { url: data.url ?? url, status: 'connected', stories, error: null };
    notifyCatalog();
    return stories;
  } catch (err) {
    catalog = { url, status: 'error', stories: [], error: (err as Error).message };
    notifyCatalog();
    return [];
  }
}

/** Saves `url` on the document and loads its story index. */
export async function connectStorybook(rawUrl: string): Promise<boolean> {
  const saved = run(() => doc.setStorybookUrl(rawUrl));
  if (!saved) return false;
  await loadStorybookIndex(saved);
  return catalog.status === 'connected';
}

export function disconnectStorybook(): void {
  run(() => doc.setStorybookUrl(null));
  catalog = { url: null, status: 'idle', stories: [], error: null };
  notifyCatalog();
}

/** Loads (and caches) `argTypes`, `initialArgs`, and an initial snapshot for one story. */
export async function fetchStoryMeta(url: string, storyId: string, force = false): Promise<StorybookMetaCacheEntry> {
  const key = `${url}|${storyId}`;
  const existing = metaStore.get(key);
  if (!force && existing && (existing.status === 'ready' || existing.status === 'loading')) return existing;

  const loading: StorybookMetaCacheEntry = {
    status: 'loading',
    argTypes: existing?.argTypes ?? [],
    initialArgs: existing?.initialArgs ?? {},
    snapshot: existing?.snapshot,
  };
  metaStore.set(key, loading);
  notifyMeta();
  try {
    const res = await fetch(`${HTTP_URL}/storybook/meta?url=${encodeURIComponent(url)}&storyId=${encodeURIComponent(storyId)}`);
    const data = (await res.json()) as {
      argTypes?: StorybookArgType[];
      initialArgs?: Record<string, StorybookArgValue>;
      snapshot?: StorybookSnapshot;
      error?: string;
    };
    if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
    const ready: StorybookMetaCacheEntry = {
      status: 'ready',
      argTypes: data.argTypes ?? [],
      initialArgs: data.initialArgs ?? {},
      snapshot: data.snapshot,
    };
    metaStore.set(key, ready);
    notifyMeta();
    return ready;
  } catch (err) {
    const failed: StorybookMetaCacheEntry = {
      status: 'error',
      argTypes: existing?.argTypes ?? [],
      initialArgs: existing?.initialArgs ?? {},
      error: (err as Error).message,
    };
    metaStore.set(key, failed);
    notifyMeta();
    return failed;
  }
}

const parsePxWidth = (raw: string | undefined): number | undefined => {
  if (!raw) return undefined;
  const m = /^(\d+(?:\.\d+)?)px$/.exec(raw.trim());
  return m ? Math.round(parseFloat(m[1]!)) : undefined;
};

/** Computes `{ width, fillWidth }` for a Storybook node on the canvas, supporting `width: "100%"`. */
function captureSizeFor(nodeId: string): { width?: number; fillWidth: boolean } {
  const node = scene.nodes.get(nodeId);
  if (!node) return { width: undefined, fillWidth: false };
  const explicit = parsePxWidth(node.styles.width);
  if (explicit) return { width: explicit, fillWidth: true };
  const rawW = node.styles.width?.trim();
  const wantsFill = Boolean(rawW && rawW.endsWith('%')) || node.styles.alignSelf === 'stretch' || node.styles.flex === '1';
  if (!wantsFill) return { width: undefined, fillWidth: false };
  const el = nodeElements.get(nodeId);
  const measured = el ? Math.round(el.getBoundingClientRect().width / Math.max(useEditor.getState().camera.zoom, 0.05)) : 0;
  return measured >= 40 ? { width: measured, fillWidth: true } : { width: undefined, fillWidth: false };
}

/** Captures a 2× transparent PNG snapshot for one `(storyId, args, width)` via the Weft server. */
export async function renderStorySnapshot(
  url: string,
  storyId: string,
  args: Record<string, StorybookArgValue> = {},
  width?: number,
  force = false,
  fillWidth = false,
): Promise<{ snapshot: StorybookSnapshot; argTypes: StorybookArgType[]; initialArgs: Record<string, StorybookArgValue> }> {
  const res = await fetch(`${HTTP_URL}/storybook/render`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      url,
      storyId,
      args,
      ...(width ? { width } : {}),
      ...(fillWidth ? { fillWidth: true } : {}),
      ...(force ? { force: true } : {}),
    }),
  });
  const data = (await res.json()) as {
    snapshot?: StorybookSnapshot;
    argTypes?: StorybookArgType[];
    initialArgs?: Record<string, StorybookArgValue>;
    error?: string;
  };
  if (!res.ok || !data.snapshot) throw new Error(data.error ?? `Failed to render ${storyId}`);
  const key = `${url}|${storyId}`;
  if (data.argTypes && data.argTypes.length > 0) {
    metaStore.set(key, { status: 'ready', argTypes: data.argTypes, initialArgs: data.initialArgs ?? {}, snapshot: data.snapshot });
    notifyMeta();
  }
  return { snapshot: data.snapshot, argTypes: data.argTypes ?? [], initialArgs: data.initialArgs ?? {} };
}

/** Picks a sensible container & insertion position near the current selection. */
function insertionTarget(): { parentId: string; beforeId: string | null } | null {
  const { selection } = useEditor.getState();
  const selected = selection.length === 1 ? scene.nodes.get(selection[0]!) : undefined;
  if (selected && !isLocked(selected.id)) {
    if (canHoldChildren(selected)) return { parentId: selected.id, beforeId: null };
    if (selected.parentId && !isLocked(selected.parentId)) {
      const siblings = scene.children(selected.parentId);
      const after = siblings[siblings.indexOf(selected.id) + 1] ?? null;
      return { parentId: selected.parentId, beforeId: after };
    }
  }
  const firstArtboard = scene.children(null)[0];
  return firstArtboard ? { parentId: firstArtboard, beforeId: null } : null;
}

/** Inserts a Storybook story into the document, capturing its 2× snapshot first. */
export async function insertStorybookComponent(story: StorybookStoryEntry): Promise<string | undefined> {
  const url = doc.getStorybookUrl() ?? catalog.url;
  const target = insertionTarget();
  if (!target) return undefined;

  let snapshot: StorybookSnapshot | undefined;
  let initialArgs: Record<string, StorybookArgValue> = {};
  if (url) {
    try {
      const rendered = await renderStorySnapshot(url, story.id, {});
      snapshot = rendered.snapshot;
      initialArgs = rendered.initialArgs;
    } catch {
      // Fall back to inserting without a snapshot so the user still gets the layer.
    }
  }

  const shortTitle = story.title.split('/').at(-1) ?? story.title;
  const name = story.name === 'Default' ? shortTitle : `${shortTitle} / ${story.name}`;
  const id = run(() =>
    doc.createNode({
      type: 'frame',
      tag: 'div',
      name,
      parentId: target.parentId,
      beforeId: target.beforeId,
      storybook: {
        storyId: story.id,
        title: story.title,
        args: initialArgs,
        ...(snapshot && { snapshot }),
      },
    }),
  );
  if (id) useEditor.getState().select([id]);
  return id;
}

const renderQueue = new Map<string, number>();

/** Updates a Storybook node's args immediately and refreshes its 2× snapshot asynchronously. */
export function updateStorybookArgs(nodeId: string, argsPatch: Record<string, StorybookArgValue | null>): void {
  const node = scene.nodes.get(nodeId);
  if (!node?.storybook) return;
  const next = mergeStorybookRef(node.storybook, { args: argsPatch });
  run(() => doc.updateNode(nodeId, { storybook: { args: argsPatch } }));

  const url = doc.getStorybookUrl() ?? catalog.url;
  if (!url) return;
  const seq = (renderQueue.get(nodeId) ?? 0) + 1;
  renderQueue.set(nodeId, seq);
  const { width, fillWidth } = captureSizeFor(nodeId);
  void renderStorySnapshot(url, next.storyId, next.args, width, false, fillWidth)
    .then(({ snapshot }) => {
      if (renderQueue.get(nodeId) !== seq) return;
      if (!scene.nodes.has(nodeId)) return;
      doc.updateNode(nodeId, { storybook: { snapshot } });
    })
    .catch(() => undefined);
}

/** Switches a Storybook node to another story (e.g. Button / Primary → Button / Danger) and captures its snapshot. */
export async function switchStorybookStory(nodeId: string, story: StorybookStoryEntry): Promise<void> {
  const node = scene.nodes.get(nodeId);
  if (!node?.storybook) return;
  const url = doc.getStorybookUrl() ?? catalog.url;
  let snapshot: StorybookSnapshot | undefined;
  let initialArgs: Record<string, StorybookArgValue> = {};
  if (url) {
    try {
      const { width, fillWidth } = captureSizeFor(nodeId);
      const rendered = await renderStorySnapshot(url, story.id, {}, width, false, fillWidth);
      snapshot = rendered.snapshot;
      initialArgs = rendered.initialArgs;
    } catch {
      // Keep switching even if Storybook is momentarily unreachable.
    }
  }
  const shortTitle = story.title.split('/').at(-1) ?? story.title;
  const name = story.name === 'Default' ? shortTitle : `${shortTitle} / ${story.name}`;
  run(() =>
    doc.updateNode(nodeId, {
      name,
      storybook: {
        storyId: story.id,
        title: story.title,
        args: initialArgs,
        snapshot: snapshot ?? null,
      },
    }),
  );
}

/** Toggles whether a Storybook layer uses the live iframe in Interact mode (for JS-stateful widgets) instead of Shadow DOM. */
export function setStorybookLive(nodeId: string, live: boolean): void {
  const node = scene.nodes.get(nodeId);
  if (!node?.storybook) return;
  run(() => doc.updateNode(nodeId, { storybook: { live } }));
}

/** Forces a fresh snapshot capture (Shadow DOM + 2× PNG) from Storybook for `nodeId`. */
export async function refreshStorybookSnapshot(nodeId: string): Promise<void> {
  const node = scene.nodes.get(nodeId);
  const url = doc.getStorybookUrl() ?? catalog.url;
  if (!node?.storybook || !url) return;
  const { width, fillWidth } = captureSizeFor(nodeId);
  const { snapshot } = await renderStorySnapshot(url, node.storybook.storyId, node.storybook.args, width, true, fillWidth);
  doc.updateNode(nodeId, { storybook: { snapshot } });
}

/** Refreshes every Storybook layer in the document from the connected Storybook server. */
export async function refreshAllStorybookSnapshots(): Promise<number> {
  const url = doc.getStorybookUrl() ?? catalog.url;
  if (!url) return 0;
  const sbNodes = [...scene.nodes.values()].filter((n) => Boolean(n.storybook));
  let updated = 0;
  for (const node of sbNodes) {
    try {
      await refreshStorybookSnapshot(node.id);
      updated += 1;
    } catch {
      // Keep refreshing remaining layers if one story fails.
    }
  }
  return updated;
}
