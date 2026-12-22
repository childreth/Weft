import { memo, useEffect, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent } from 'react';
import { create } from 'zustand';
import { VOID_TAGS, type SceneNode } from '@weft/core';
import { canHoldChildren, goToComponent, insertInstance, useDocumentComponents } from '../editor/components';
import {
  connectStorybook,
  disconnectStorybook,
  insertStorybookComponent,
  loadStorybookIndex,
  refreshAllStorybookSnapshots,
  useStorybookCatalog,
  useStorybookUrl,
} from '../editor/storybook';
import { doc, run, scene, useChildren, useNode } from '../editor/editor';
import { useEditor } from '../editor/store';

type DropPosition = 'before' | 'after' | 'inside';

interface DropTarget {
  id: string;
  position: DropPosition;
}

/** Drag-and-drop state, local to the panel. */
const useLayerDrag = create<{ dragging: string[]; target: DropTarget | null }>()(() => ({ dragging: [], target: null }));

/** Last plainly clicked layer: the anchor for shift-click range selection. */
let anchorId: string | null = null;

const canContain = (node: SceneNode) => canHoldChildren(node);

/** Layer ids top to bottom as the panel shows them, skipping collapsed subtrees. */
function visibleLayerIds(): string[] {
  const { collapsed } = useEditor.getState();
  const out: string[] = [];
  const walk = (parentId: string | null) => {
    for (const id of scene.children(parentId)) {
      out.push(id);
      if (!collapsed.has(id)) walk(id);
    }
  };
  walk(null);
  return out;
}

function isWithin(id: string, ancestors: ReadonlySet<string>): boolean {
  for (let cur = scene.nodes.get(id); cur; cur = cur.parentId ? scene.nodes.get(cur.parentId) : undefined) {
    if (ancestors.has(cur.id)) return true;
  }
  return false;
}

/** The layers a drag of `id` carries: the selection (outermost only) if `id` is in it. */
function dragSet(id: string): string[] {
  const { selection } = useEditor.getState();
  if (!selection.includes(id)) return [id];
  const set = new Set(selection);
  const outermost = selection.filter((s) => {
    const parentId = scene.nodes.get(s)?.parentId;
    return !(parentId && isWithin(parentId, set));
  });
  const order = new Map(visibleLayerIds().map((v, i) => [v, i]));
  return outermost.sort((a, b) => (order.get(a) ?? Infinity) - (order.get(b) ?? Infinity));
}

function dropPosition(e: DragEvent<HTMLElement>, node: SceneNode): DropPosition {
  const rect = e.currentTarget.getBoundingClientRect();
  const f = (e.clientY - rect.top) / rect.height;
  if (!canContain(node)) return f < 0.5 ? 'before' : 'after';
  return f < 0.25 ? 'before' : f > 0.75 ? 'after' : 'inside';
}

/** Moves the dragged layers to the drop target in one undo step. */
function drop(ids: string[], { id, position }: DropTarget) {
  const target = scene.nodes.get(id);
  if (!target) return;
  const moving = new Set(ids);
  let parentId: string | null;
  let beforeId: string | null;
  const firstChild = scene.children(id).find((c) => !moving.has(c));
  if (position === 'inside') {
    parentId = id;
    beforeId = null;
  } else if (position === 'after' && firstChild && !useEditor.getState().collapsed.has(id)) {
    // Just below an expanded container is visually its first child slot.
    parentId = id;
    beforeId = firstChild;
  } else {
    parentId = target.parentId;
    const siblings = scene.children(parentId).filter((s) => s === id || !moving.has(s));
    const at = siblings.indexOf(id);
    beforeId = position === 'before' ? id : (siblings[at + 1] ?? null);
  }
  if (parentId === null && ids.some((m) => scene.nodes.get(m)?.type !== 'frame')) {
    useEditor.getState().setNotice('Only frames can be artboards');
    return;
  }
  run(() => doc.transact(() => ids.forEach((m) => doc.moveNode(m, parentId, beforeId))));
  if (position === 'inside') useEditor.getState().setCollapsed(id, false);
  useEditor.getState().select(ids);
}

function selectFromClick(id: string, e: MouseEvent) {
  const { selection, select } = useEditor.getState();
  if (e.metaKey || e.ctrlKey) {
    select(selection.includes(id) ? selection.filter((s) => s !== id) : [...selection, id]);
    anchorId = id;
  } else if (e.shiftKey && anchorId) {
    const order = visibleLayerIds();
    const a = order.indexOf(anchorId);
    const b = order.indexOf(id);
    if (a < 0 || b < 0) return select([id]);
    select(order.slice(Math.min(a, b), Math.max(a, b) + 1));
  } else {
    select([id]);
    anchorId = id;
  }
}

const EyeIcon = ({ off }: { off: boolean }) => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
    <path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8s-2.4 4.5-6.5 4.5S1.5 8 1.5 8z" />
    <circle cx="8" cy="8" r="2" />
    {off && <path d="M2.5 13.5l11-11" />}
  </svg>
);

const LockIcon = ({ off }: { off: boolean }) => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
    <rect x="3.5" y="7" width="9" height="6.5" rx="1.2" />
    <path d={off ? 'M5.5 7V5a2.5 2.5 0 0 1 4.9-.7' : 'M5.5 7V5a2.5 2.5 0 0 1 5 0v2'} />
  </svg>
);

function RenameInput({ node, onDone }: { node: SceneNode; onDone: () => void }) {
  const done = useRef(false);
  const finish = (value: string | null) => {
    if (done.current) return;
    done.current = true;
    const name = value?.trim();
    if (name && name !== node.name) run(() => doc.updateNode(node.id, { name }));
    onDone();
  };
  return (
    <input
      className="gf-input gf-layer-rename"
      defaultValue={node.name}
      autoFocus
      onFocus={(e) => e.currentTarget.select()}
      onClick={(e) => e.stopPropagation()}
      onBlur={(e) => finish(e.currentTarget.value)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') finish(e.currentTarget.value);
        if (e.key === 'Escape') finish(null);
      }}
      aria-label="Layer name"
    />
  );
}

// Named apart from the constant: inside a function called LayerRow, <LayerRow> would be that function, without the memo.
const LayerRow = memo(function LayerRowContent({ id, depth }: { id: string; depth: number }) {
  const node = useNode(id);
  // An instance is drawn as its component's element, whatever tag it stores itself.
  const component = useNode(node?.instance?.component ?? '');
  const childIds = useChildren(id);
  const selected = useEditor((s) => s.selection.includes(id));
  const hovered = useEditor((s) => s.hoveredId === id);
  const collapsed = useEditor((s) => s.collapsed.has(id));
  const dropAt = useLayerDrag((s) => (s.target?.id === id ? s.target.position : null));
  const [renaming, setRenaming] = useState(false);
  const rowRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (selected) rowRef.current?.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  if (!node) return null;

  const icon = node.component ? '◆' : node.instance ? '◇' : node.storybook ? '✦' : node.parentId === null ? '▣' : node.type === 'text' ? 'T' : node.tag === 'img' ? '◪' : node.styles.display === 'grid' ? '▦' : '▢';
  // Text layers created on the canvas keep the default name; show their text instead.
  const label = node.type === 'text' && node.text && node.name === 'Text' ? node.text : node.name;
  const toggle = (flag: 'hidden' | 'locked') => (e: MouseEvent) => {
    e.stopPropagation();
    run(() => doc.updateNode(id, { [flag]: !node[flag] }));
  };
  const className = [
    'gf-layer',
    selected && 'is-selected',
    hovered && 'is-hovered',
    node.hidden && 'is-hidden',
    node.locked && 'is-locked',
    dropAt && `drop-${dropAt}`,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <>
      <div
        ref={rowRef}
        className={className}
        style={{ paddingLeft: 4 + depth * 14 }}
        data-layer-id={id}
        draggable={!renaming}
        onClick={(e) => selectFromClick(id, e)}
        onDoubleClick={() => setRenaming(true)}
        onMouseEnter={() => useEditor.getState().setHovered(id)}
        onMouseLeave={() => useEditor.getState().setHovered(null)}
        onDragStart={(e) => {
          const ids = dragSet(id);
          useLayerDrag.setState({ dragging: ids, target: null });
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('application/x-weft-layers', ids.join(','));
        }}
        onDragOver={(e) => {
          const { dragging } = useLayerDrag.getState();
          if (!dragging.length || isWithin(id, new Set(dragging))) return;
          e.preventDefault();
          const position = dropPosition(e, node);
          const t = useLayerDrag.getState().target;
          if (t?.id !== id || t.position !== position) useLayerDrag.setState({ target: { id, position } });
        }}
        onDrop={(e) => {
          e.preventDefault();
          const { dragging, target } = useLayerDrag.getState();
          useLayerDrag.setState({ dragging: [], target: null });
          if (target) drop(dragging, target);
        }}
        onDragEnd={() => useLayerDrag.setState({ dragging: [], target: null })}
      >
        <span
          className="gf-layer-twisty"
          data-testid={childIds.length ? `twisty-${id}` : undefined}
          onClick={(e) => {
            if (!childIds.length) return;
            e.stopPropagation();
            useEditor.getState().setCollapsed(id, !collapsed);
          }}
        >
          {childIds.length > 0 && (
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" style={{ transform: collapsed ? 'rotate(-90deg)' : undefined }}>
              <path d="M2 3.5l3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.4" />
            </svg>
          )}
        </span>
        <span className="gf-layer-icon">{icon}</span>
        {renaming ? (
          <RenameInput node={node} onDone={() => setRenaming(false)} />
        ) : (
          <span className="gf-layer-name">{label}</span>
        )}
        <span
          className="gf-layer-tag"
          title={
            node.instance
              ? component
                ? `Instance of ${component.name}`
                : 'Its component is missing'
              : node.storybook
                ? `Storybook: ${node.storybook.storyId}`
                : node.bind?.slot
                  ? `Slot "${node.bind.slot}"`
                  : node.slot
                    ? `Fills slot "${node.slot}"`
                    : undefined
          }
        >
          {node.instance
            ? (component?.tag ?? '?')
            : node.storybook
              ? 'SB'
              : node.bind?.slot
                ? `⊞ ${node.bind.slot}`
                : node.slot
                  ? `→ ${node.slot}`
                  : node.tag}
        </span>
        <button
          className={`gf-layer-toggle${node.locked ? ' is-on' : ''}`}
          title={node.locked ? 'Unlock' : 'Lock'}
          aria-label={node.locked ? 'Unlock' : 'Lock'}
          aria-pressed={!!node.locked}
          onClick={toggle('locked')}
        >
          <LockIcon off={!node.locked} />
        </button>
        <button
          className={`gf-layer-toggle${node.hidden ? ' is-on' : ''}`}
          title={node.hidden ? 'Show' : 'Hide'}
          aria-label={node.hidden ? 'Show' : 'Hide'}
          aria-pressed={!!node.hidden}
          onClick={toggle('hidden')}
        >
          <EyeIcon off={!!node.hidden} />
        </button>
      </div>
      {!collapsed && childIds.map((childId) => <LayerRow key={childId} id={childId} depth={depth + 1} />)}
    </>
  );
});

function ComponentsList() {
  const components = useDocumentComponents();
  const selection = useEditor((s) => s.selection);
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const filtered = q ? components.filter((c) => c.name.toLowerCase().includes(q) || c.tag.toLowerCase().includes(q)) : components;

  return (
    <div className="gf-comp-list" data-testid="components-panel">
      {components.length > 3 && (
        <div className="gf-comp-search">
          <input
            className="gf-input"
            aria-label="Filter components"
            placeholder="Filter components…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      )}
      {components.length === 0 ? (
        <p className="gf-empty">No components yet. Select a layer and press ⌥⌘K or right-click → Create component.</p>
      ) : filtered.length === 0 ? (
        <p className="gf-empty">No components match “{query}”.</p>
      ) : (
        filtered.map((c) => {
          const active = selection.length === 1 && selection[0] === c.id;
          return (
            <div
              key={c.id}
              className={`gf-comp-item${active ? ' is-selected' : ''}`}
              data-testid={`component-item-${c.id}`}
              title={`${c.name} <${c.tag}> · Click to go to component, double-click or + to insert an instance`}
              onClick={() => goToComponent(c.id)}
              onDoubleClick={() => void insertInstance(c.id)}
            >
              <span className="gf-comp-icon" aria-hidden="true">
                ◆
              </span>
              <span className="gf-comp-name">{c.name}</span>
              <span className="gf-comp-counts" title={`${c.propCount} props, ${c.instances} instances`}>
                {c.instances}×
              </span>
              <button
                type="button"
                className="gf-comp-insert"
                aria-label={`Insert ${c.name}`}
                data-testid={`insert-component-${c.id}`}
                title={`Insert an instance of ${c.name}`}
                onClick={(e) => {
                  e.stopPropagation();
                  void insertInstance(c.id);
                }}
              >
                +
              </button>
            </div>
          );
        })
      )}
      <StorybookBrowser />
    </div>
  );
}

function StorybookBrowser() {
  const savedUrl = useStorybookUrl();
  const catalog = useStorybookCatalog();
  const [urlInput, setUrlInput] = useState(savedUrl ?? 'http://localhost:6006');
  const [filter, setFilter] = useState('');
  const [insertingId, setInsertingId] = useState<string | null>(null);

  useEffect(() => {
    if (savedUrl) {
      setUrlInput(savedUrl);
      if (catalog.url !== savedUrl && catalog.status === 'idle') void loadStorybookIndex(savedUrl);
    }
  }, [savedUrl, catalog.url, catalog.status]);

  const onConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!urlInput.trim()) return;
    await connectStorybook(urlInput.trim());
  };

  const q = filter.trim().toLowerCase();
  const matching = q
    ? catalog.stories.filter((s) => s.title.toLowerCase().includes(q) || s.name.toLowerCase().includes(q) || s.id.toLowerCase().includes(q))
    : catalog.stories;

  // Group stories by component title (`Components/Button` -> [Primary, Danger, ...]).
  const groups = new Map<string, typeof matching>();
  for (const s of matching) {
    const list = groups.get(s.title) ?? [];
    list.push(s);
    groups.set(s.title, list);
  }

  return (
    <div className="gf-sb-section" data-testid="storybook-browser">
      <div className="gf-sb-header">
        <span className={`gf-sb-dot is-${catalog.status}`} aria-hidden="true" />
        <span className="gf-sb-heading">Storybook</span>
        {savedUrl && (
          <div className="gf-sb-header-actions">
            <button
              type="button"
              className="gf-sb-icon-btn"
              title="Refresh Storybook index and all layers"
              aria-label="Refresh Storybook"
              onClick={() => {
                void loadStorybookIndex(savedUrl);
                void refreshAllStorybookSnapshots();
              }}
            >
              ↻
            </button>
            <button
              type="button"
              className="gf-sb-icon-btn"
              title="Disconnect Storybook"
              aria-label="Disconnect Storybook"
              onClick={() => disconnectStorybook()}
            >
              ×
            </button>
          </div>
        )}
      </div>

      <form className="gf-sb-connect" onSubmit={(e) => void onConnect(e)}>
        <input
          className="gf-input"
          aria-label="Storybook URL"
          placeholder="http://localhost:6006"
          value={urlInput}
          onChange={(e) => setUrlInput(e.target.value)}
        />
        <button type="submit" className="gf-input gf-sb-btn" disabled={catalog.status === 'loading'}>
          {catalog.status === 'loading' ? '…' : savedUrl && catalog.status === 'connected' ? 'Sync' : 'Connect'}
        </button>
      </form>

      {catalog.status === 'error' && catalog.error && (
        <p className="gf-sb-error" role="status">
          {catalog.error}
        </p>
      )}

      {catalog.status === 'connected' && catalog.stories.length > 0 && (
        <>
          <div className="gf-comp-search">
            <input
              className="gf-input"
              aria-label="Filter Storybook stories"
              placeholder={`Search ${catalog.stories.length} stories…`}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
          </div>
          {matching.length === 0 ? (
            <p className="gf-empty">No stories match “{filter}”.</p>
          ) : (
            <div className="gf-sb-groups">
              {[...groups.entries()].map(([title, stories]) => (
                <div key={title} className="gf-sb-group">
                  <div className="gf-sb-group-title" title={title}>
                    {title}
                  </div>
                  {stories.map((story) => {
                    const busy = insertingId === story.id;
                    const insert = async () => {
                      if (busy) return;
                      setInsertingId(story.id);
                      try {
                        await insertStorybookComponent(story);
                      } finally {
                        setInsertingId(null);
                      }
                    };
                    return (
                      <div
                        key={story.id}
                        className="gf-comp-item gf-sb-item"
                        data-testid={`storybook-item-${story.id}`}
                        title={`Insert ${story.title} / ${story.name}`}
                        onClick={() => void insert()}
                      >
                        <span className="gf-sb-story-icon" aria-hidden="true">
                          ✦
                        </span>
                        <span className="gf-comp-name">{story.name}</span>
                        <button
                          type="button"
                          className="gf-comp-insert"
                          aria-label={`Insert ${story.title} ${story.name}`}
                          data-testid={`insert-storybook-${story.id}`}
                          disabled={busy}
                          onClick={(e) => {
                            e.stopPropagation();
                            void insert();
                          }}
                        >
                          {busy ? '…' : '+'}
                        </button>
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

export function LayersPanel() {
  const rootIds = useChildren(null);
  const selection = useEditor((s) => s.selection);
  const components = useDocumentComponents();
  const [tab, setTab] = useState<'layers' | 'components'>('layers');
  const layersTabRef = useRef<HTMLButtonElement>(null);
  const compsTabRef = useRef<HTMLButtonElement>(null);

  // Reveal layers selected elsewhere (canvas, agents) by expanding their ancestors.
  useEffect(() => {
    const { setCollapsed } = useEditor.getState();
    for (const id of selection) {
      for (let p = scene.nodes.get(id)?.parentId; p; p = scene.nodes.get(p)?.parentId) setCollapsed(p, false);
    }
  }, [selection]);

  const onTabKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    const next =
      e.key === 'Home' ? 'layers' : e.key === 'End' ? 'components' : tab === 'layers' ? 'components' : 'layers';
    setTab(next);
    (next === 'layers' ? layersTabRef : compsTabRef).current?.focus();
  };

  return (
    <aside className="gf-panel gf-layers" data-testid="layers">
      <div className="gf-sidebar-tabs" role="tablist" aria-label="Sidebar" onKeyDown={onTabKeyDown}>
        <button
          ref={layersTabRef}
          type="button"
          role="tab"
          id="sidebar-tab-layers"
          className="gf-sidebar-tab"
          aria-selected={tab === 'layers'}
          tabIndex={tab === 'layers' ? 0 : -1}
          onClick={() => setTab('layers')}
        >
          Layers
        </button>
        <button
          ref={compsTabRef}
          type="button"
          role="tab"
          id="sidebar-tab-components"
          className="gf-sidebar-tab"
          data-testid="components-tab"
          aria-selected={tab === 'components'}
          tabIndex={tab === 'components' ? 0 : -1}
          onClick={() => setTab('components')}
        >
          Components
          {components.length > 0 && <span className="gf-tab-count">{components.length}</span>}
        </button>
      </div>
      <div role="tabpanel" aria-labelledby="sidebar-tab-layers" hidden={tab !== 'layers'}>
        {rootIds.map((id) => (
          <LayerRow key={id} id={id} depth={0} />
        ))}
      </div>
      <div role="tabpanel" aria-labelledby="sidebar-tab-components" hidden={tab !== 'components'}>
        <ComponentsList />
      </div>
    </aside>
  );
}
