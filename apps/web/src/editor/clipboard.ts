import { GridError, VOID_TAGS, readClipboard, type ClipboardPayload, type SceneTree } from '@weft/core';
import { imageFiles, insertImages } from './assets';
import { canHoldChildren } from './components';
import { doc, history, run, scene } from './editor';
import { isTyping, outermost } from './shortcuts';
import { useEditor } from './store';
import { viewCenter } from './viewport';

/**
 * Layer copy/cut/paste through the browser's clipboard events, so ⌘C/⌘X/⌘V and
 * the browser's Edit menu both work. Text fields, text editing and selected
 * page text (e.g. an Assist reply) keep the native behavior.
 */

const MIME = 'application/x-weft+json';
const MAX_PASTED_TEXT = 10_000;
/**
 * The last copy, matched by its plain text: the fallback for browsers that drop
 * custom clipboard types, and what the context menu pastes, since a page can
 * read only plain text and images from the clipboard. Kept in localStorage so
 * another Weft tab can paste it too.
 */
const LAST_COPY_KEY = 'weft:last-copy';
let lastCopy: { text: string; json: string } | null = null;
const rememberCopy = (copy: { text: string; json: string }) => {
  lastCopy = copy;
  try {
    localStorage.setItem(LAST_COPY_KEY, JSON.stringify(copy));
  } catch {
    // Too big for storage: this tab still has it.
  }
};
const storedCopy = (): { text: string; json: string } | null => {
  if (lastCopy) return lastCopy;
  try {
    return JSON.parse(localStorage.getItem(LAST_COPY_KEY) ?? 'null') as { text: string; json: string } | null;
  } catch {
    return null;
  }
};
const copyMatching = (text: string): string => {
  const copy = storedCopy();
  return copy?.text === text ? copy.json : '';
};

const plainText = (trees: SceneTree[]): string => {
  const parts: string[] = [];
  const walk = (t: SceneTree) => (t.text ? parts.push(t.text) : t.children.forEach(walk));
  trees.forEach(walk);
  return parts.join('\n') || trees.map((t) => t.name).join('\n');
};

/** Text the user highlighted on the page: ⌘C copies it, not the selected layers. */
const selectingText = () => !!document.getSelection()?.toString().trim();

function onCopy(e: ClipboardEvent, cut: boolean) {
  // ⌘X on highlighted text does nothing natively; it must not delete the layers either.
  if (isTyping(e) || selectingText() || !e.clipboardData) return;
  const { selection, select } = useEditor.getState();
  const ids = outermost(selection).filter((id) => scene.nodes.has(id));
  if (ids.length === 0) return;
  e.preventDefault();
  const payload: ClipboardPayload = { format: 'weft-clipboard', version: 1, nodes: doc.copyNodes(ids) };
  const json = JSON.stringify(payload);
  const text = plainText(payload.nodes);
  e.clipboardData.setData(MIME, json);
  e.clipboardData.setData('text/plain', text);
  rememberCopy({ text, json });
  if (cut) {
    run(() => doc.deleteNodes(ids));
    select([]);
  }
}

/**
 * Where pasted layers go, from the last selected layer: into it if it can hold
 * layers (unless it's one of the copied layers), otherwise right after it.
 */
export function pasteTarget(copied: ReadonlySet<string> = new Set()): { parentId: string | null; beforeId: string | null } {
  const { selection } = useEditor.getState();
  const node = scene.nodes.get(selection.at(-1) ?? '');
  if (!node) return { parentId: null, beforeId: null };
  if (canHoldChildren(node) && !copied.has(node.id)) return { parentId: node.id, beforeId: null };
  const siblings = scene.children(node.parentId);
  return { parentId: node.parentId, beforeId: siblings[siblings.indexOf(node.id) + 1] ?? null };
}

/** Where new images go: like a paste, or on their own artboard in the middle of the view. */
export function imageTarget(): Parameters<typeof insertImages>[1] {
  const target = pasteTarget();
  return target.parentId ? { parentId: target.parentId, beforeId: target.beforeId } : { at: viewCenter() };
}

function onPaste(e: ClipboardEvent) {
  if (isTyping(e) || !e.clipboardData) return;
  const images = imageFiles(e.clipboardData.files);
  const text = e.clipboardData.getData('text/plain');
  const json = e.clipboardData.getData(MIME) || copyMatching(text);
  if (!images.length && !json && !text.trim()) return;
  e.preventDefault();
  paste({ images, json, text }, (copied) => pasteTarget(copied));
}

interface ClipboardContent {
  images: File[];
  json: string;
  text: string;
}
type Target = { parentId: string | null; beforeId: string | null; at?: { x: number; y: number } };

/** The layers a paste would add, or null (with a notice) when the clipboard holds something unreadable. */
function treesFrom({ json, text }: ClipboardContent): SceneTree[] | null {
  if (json) {
    try {
      return readClipboard(json);
    } catch (err) {
      if (err instanceof GridError) {
        useEditor.getState().setNotice(err.message);
        return null;
      }
      throw err;
    }
  }
  // Plain text from elsewhere becomes a paragraph.
  return text.trim() ? [{ id: '', type: 'text', tag: 'p', name: 'Text', text: text.trim().slice(0, MAX_PASTED_TEXT), styles: {}, attributes: {}, children: [] }] : [];
}

/** Pastes `content` where `target` says (given the copied layers' ids) and selects what was added. */
function paste(content: ClipboardContent, target: (copied: ReadonlySet<string>) => Target): string[] {
  // An image (a screenshot, or one copied from a page) beats the text that may come with it.
  if (content.images.length) {
    const to = target(new Set());
    void insertImages(content.images, to.parentId ? { parentId: to.parentId, beforeId: to.beforeId } : { at: to.at ?? viewCenter() });
    return [];
  }
  const trees = treesFrom(content);
  if (!trees?.length) return [];
  const pasted = run(() => doc.insertTrees(trees, target(new Set(trees.map((t) => t.id))))) ?? [];
  if (pasted.length) useEditor.getState().select(pasted);
  return pasted;
}

/** What the clipboard holds, read without a paste event (the context menu). */
async function readContent(): Promise<ClipboardContent> {
  const content: ClipboardContent = { images: [], json: '', text: '' };
  try {
    for (const item of await navigator.clipboard.read()) {
      for (const type of item.types) {
        if (type === 'text/plain') content.text = await (await item.getType(type)).text();
        else if (type.startsWith('image/')) {
          const blob = await item.getType(type);
          content.images.push(new File([blob], `Pasted.${type.slice(6)}`, { type }));
        }
      }
    }
  } catch {
    // Reading was refused (or isn't supported): the last copy made here is still pasteable.
    return { images: [], json: storedCopy()?.json ?? '', text: '' };
  }
  content.images = imageFiles(content.images);
  content.json = copyMatching(content.text);
  return content;
}

/** Copies the selected layers, as ⌘C does. */
export function copySelection(): void {
  // Fires the copy event (with clipboardData) from a menu click, like the Edit menu.
  document.execCommand('copy');
}

/**
 * The context menu's Paste here: into the layer that was right-clicked (or after
 * it), or onto the canvas at `point`.
 */
export async function pasteHere(onLayer: boolean, point: { x: number; y: number }): Promise<void> {
  const content = await readContent();
  if (!content.images.length && !content.json && !content.text.trim()) return useEditor.getState().setNotice('The clipboard is empty');
  paste(content, (copied) => (onLayer ? pasteTarget(copied) : { parentId: null, beforeId: null, at: point }));
}

/**
 * Paste to replace: each selected layer gives way to a copy of what's on the
 * clipboard, in its place (an artboard at its corner), as one undo step.
 */
export async function pasteToReplace(): Promise<void> {
  const ids = outermost(useEditor.getState().selection).filter((id) => scene.nodes.has(id));
  if (ids.length === 0) return;
  const content = await readContent();
  if (content.images.length) return useEditor.getState().setNotice('Paste to replace takes copied layers, not images');
  const trees = treesFrom(content);
  if (!trees?.length) return useEditor.getState().setNotice('The clipboard has no layers to paste');
  history.beginGesture();
  try {
    const added: string[] = [];
    for (const id of ids) {
      const node = scene.nodes.get(id);
      if (!node) continue;
      const at = node.frame ? { x: node.frame.x, y: node.frame.y } : undefined;
      const pasted = run(() => doc.insertTrees(trees, { parentId: node.parentId, beforeId: id, at }));
      if (!pasted) break;
      // A layer that can't go (a component in use) keeps its place, and its copies go too.
      if (!run(() => (doc.deleteNodes([id]), true))) {
        const error = useEditor.getState().notice;
        doc.deleteNodes(pasted);
        useEditor.getState().setNotice(error);
        break;
      }
      added.push(...pasted);
    }
    if (added.length) useEditor.getState().select(added);
  } finally {
    history.endGesture();
  }
}

export function installClipboard(): () => void {
  const copy = (e: ClipboardEvent) => onCopy(e, false);
  const cut = (e: ClipboardEvent) => onCopy(e, true);
  document.addEventListener('copy', copy);
  document.addEventListener('cut', cut);
  document.addEventListener('paste', onPaste);
  return () => {
    document.removeEventListener('copy', copy);
    document.removeEventListener('cut', cut);
    document.removeEventListener('paste', onPaste);
  };
}
