import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { componentPropSpecs } from '@weft/core';
import { copySelection, pasteHere, pasteToReplace } from '../editor/clipboard';
import {
  canCreateComponent,
  createComponent,
  detachInstance,
  goToComponent,
  insertInstance,
  instanceCountOf,
  removeComponent,
  sceneLookup,
  suggestPropName,
} from '../editor/components';
import { doc, history, run, scene } from '../editor/editor';
import { useEditor } from '../editor/store';

type Item = { label: string; keys?: string; disabled?: boolean; run: () => void } | 'divider';

const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
const MOD = isMac ? '⌘' : 'Ctrl+';
const OPT = isMac ? '⌥' : 'Alt+';

/** The canvas's right-click menu. Opened by the canvas (`setContextMenu`); closes on any outside click, Escape, scroll or blur. */
export function ContextMenu() {
  const menu = useEditor((s) => s.contextMenu);
  const selection = useEditor((s) => s.selection);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const close = () => useEditor.getState().setContextMenu(null);

  // Keep it on screen: flip left or up when it would run past the window's edge.
  useLayoutEffect(() => {
    if (!menu || !ref.current) return setPos(null);
    const { width, height } = ref.current.getBoundingClientRect();
    setPos({
      left: menu.x + width > innerWidth - 8 ? Math.max(8, menu.x - width) : menu.x,
      top: menu.y + height > innerHeight - 8 ? Math.max(8, menu.y - height) : menu.y,
    });
  }, [menu]);
  // Take the keys once it's placed (hidden while measuring, it can't hold focus).
  useEffect(() => {
    if (pos) ref.current?.focus();
  }, [pos]);

  useEffect(() => {
    if (!menu) return;
    const outside = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    // Escape closes it wherever focus is, before the shortcuts see it (Escape there selects the parent).
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      close();
    };
    window.addEventListener('keydown', escape, true);
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('wheel', close, true);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('keydown', escape, true);
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('wheel', close, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
    };
  }, [menu]);

  if (!menu) return null;

  const node = selection.length === 1 ? scene.nodes.get(selection[0]!) : undefined;
  const instance = node?.instance;
  const items: Item[] = [
    { label: 'Copy', keys: `${MOD}C`, disabled: selection.length === 0, run: copySelection },
    { label: 'Paste here', keys: `${MOD}V`, run: () => void pasteHere(menu.onLayer, menu.point) },
    { label: 'Paste to replace', disabled: selection.length === 0, run: () => void pasteToReplace() },
  ];
  if (node && instance) {
    const main = instance.component;
    const source = menu.sourceId ? scene.nodes.get(menu.sourceId) : undefined;
    items.push('divider');
    if (source?.type === 'text' && source.tag !== 'textarea' && !node.locked) {
      if (source.bind?.text) {
        const propName = source.bind.text;
        items.push({
          label: `Edit "${propName}" text`,
          run: () => {
            history.beginGesture();
            useEditor.getState().select([node.id]);
            useEditor.getState().setEditingProp({ instanceId: node.id, sourceId: source.id, propName });
          },
        });
      } else {
        items.push({
          label: 'Bind text to prop',
          run: () => {
            const existing = new Set(Object.keys(componentPropSpecs(main, sceneLookup)));
            const propName = suggestPropName(source.name === 'Text' ? 'label' : source.name, existing);
            run(() => doc.updateNode(source.id, { bind: { text: propName } }));
            if (doc.getNode(source.id)?.bind?.text === propName) {
              history.beginGesture();
              useEditor.getState().select([node.id]);
              useEditor.getState().setEditingProp({ instanceId: node.id, sourceId: source.id, propName });
            }
          },
        });
      }
    }
    if (source && source.id !== main && scene.nodes.has(source.id)) {
      items.push({
        label: `Edit "${source.name}" in component`,
        run: () => goToComponent(source.id),
      });
    }
    items.push({
      label: 'Go to component',
      disabled: !scene.nodes.has(main),
      run: () => goToComponent(main),
    });
    items.push({ label: 'Detach instance', run: () => detachInstance(node.id) });
  } else if (node?.component) {
    const count = instanceCountOf(node.id);
    items.push(
      'divider',
      { label: 'Insert instance', run: () => void insertInstance(node.id) },
      { label: 'Remove component', disabled: count > 0, run: () => removeComponent(node.id) },
    );
  } else if (node && canCreateComponent(node.id)) {
    items.push('divider', {
      label: 'Create component',
      keys: `${OPT}${MOD}K`,
      run: () => createComponent(node.id),
    });
  }

  const buttons = () => [...(ref.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [])];
  const onKeyDown = (e: React.KeyboardEvent) => {
    // Shortcuts (V, Delete…) must not act while the menu has the keys.
    e.stopPropagation();
    if (e.key === 'Escape') return close();
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const all = buttons();
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    const next = e.key === 'ArrowDown' ? (at + 1) % all.length : (at - 1 + all.length) % all.length;
    all[next]?.focus();
  };

  return (
    <div
      ref={ref}
      className="gf-context-menu"
      role="menu"
      tabIndex={-1}
      data-testid="context-menu"
      style={pos ?? { left: menu.x, top: menu.y, visibility: 'hidden' }}
      onKeyDown={onKeyDown}
      onContextMenu={(e) => e.preventDefault()}
    >
      {items.map((item, i) =>
        item === 'divider' ? (
          <div key={i} className="gf-menu-divider" role="separator" />
        ) : (
          <button
            key={item.label}
            role="menuitem"
            className="gf-menu-item"
            disabled={item.disabled}
            onClick={() => {
              close();
              item.run();
            }}
          >
            <span>{item.label}</span>
            {item.keys && <kbd>{item.keys}</kbd>}
          </button>
        ),
      )}
    </div>
  );
}
