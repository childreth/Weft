import { useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import {
  ARTBOARD_PRESETS,
  BREAKPOINTS,
  breakpointRange,
  STATES,
  GridError,
  IMAGE_TYPES,
  STYLE_PROPS,
  TEXT_ROLES,
  compileTokensCSS,
  componentPropSpecs,
  flattenTokens,
  getStyleMeta,
  legacyColorRole,
  resolvedTokenValues,
  tagsFor,
  textRoleForTag,
  textRoleForTagChange,
  textRoleOf,
  textRoleStyles,
  type ArtboardFrame,
  type BreakpointId,
  type NodePatch,
  type SceneNode,
  type StateId,
  type SemanticTag,
  type StyleMap,
  type StyleProp,
  type TextRole,
} from '@weft/core';
import { artboardHeight } from '../canvas/elements';
import { displaySrc, imageAttributes, imageFiles } from '../editor/assets';
import { canCreateComponent, createComponent, enclosingComponentOf, sceneLookup, suggestPropName } from '../editor/components';
import { doc, history, recordHugHeight, run, scene, updateArtboardFrame, useNode } from '../editor/editor';
import { useDocFonts, useDocTokens, useFlatTokens } from '../editor/fonts';
import { exportArtboard } from '../editor/files';
import { DesignPanel, InspectorViewSwitch } from './DesignPanel';
import { DocumentColors } from './DocumentColors';
import { useEditor } from '../editor/store';
import { zoomToFit } from '../editor/viewport';
import { AlignSection } from './AlignSection';
import { ChildSlotRow, InstancePropsSection, MainComponentSection, PropBindingsSection, TextPropBindRow } from './ComponentInspector';
import { StorybookPropsSection } from './StorybookInspector';
import { CommitInput, Row, Section } from './controls';
import { DocumentType, textRoleLabel } from './DocumentType';
import { DocumentTokens } from './DocumentTokens';
import { ExportCodeModal } from './ExportCodeModal';
import { DocumentFonts, FontPicker, fontForValue, fontVar } from './FontPicker';
import { StylePicker, styleLabel } from './StylePicker';
import { TokenPicker, tokenOptions } from './TokenPicker';
import { MIXED, aggregateStyles, commonValue, effectiveThemeOf, type Aggregated } from './multiSelect';

const MIXED_SELECT = '__mixed__';
const VOID_FRAME_TAGS = new Set<SemanticTag>(['img', 'input', 'hr']);

const PRESET_SUFFIX = new RegExp(` — (${ARTBOARD_PRESETS.map((p) => p.label).join('|')})$`);

/** Copies an artboard at a preset's width beside the original, then shows both. */
function cloneAtPreset(id: string, name: string, preset: (typeof ARTBOARD_PRESETS)[number]) {
  history.beginGesture();
  const copy = run(() =>
    doc.duplicateNode(id, { name: `${name.replace(PRESET_SUFFIX, '')} — ${preset.label}`, frame: { width: preset.width } }),
  );
  requestAnimationFrame(() => {
    if (copy) recordHugHeight(copy);
    history.endGesture();
  });
  if (!copy) return;
  useEditor.getState().select([copy]);
  zoomToFit([id, copy]);
}


/** Subscribes to a list of selected nodes with a referentially stable snapshot. */
function useNodes(ids: readonly string[]): SceneNode[] {
  const cache = useRef<SceneNode[]>([]);
  return useSyncExternalStore(scene.subscribe, () => {
    const next: SceneNode[] = [];
    for (const id of ids) {
      const node = scene.nodes.get(id);
      if (node) next.push(node);
    }
    const prev = cache.current;
    if (prev.length === next.length && prev.every((n, i) => n === next[i])) return prev;
    cache.current = next;
    return next;
  });
}

/** Applies a patch across multiple nodes in one Yjs transaction (single undo step). */
function updateSelected(ids: readonly string[], patchFor: (node: SceneNode) => NodePatch | null): void {
  run(() =>
    doc.transact(() => {
      for (const id of ids) {
        const node = scene.nodes.get(id);
        if (!node) continue;
        const patch = patchFor(node);
        if (patch) doc.updateNode(id, patch);
      }
    }),
  );
}

/** Applies an artboard frame change across multiple artboards in one undo step, recording hug heights after layout. */
function updateArtboardFrames(ids: readonly string[], frameFor: (node: SceneNode) => Partial<ArtboardFrame>): void {
  history.beginGesture();
  run(() =>
    doc.transact(() => {
      for (const id of ids) {
        const node = scene.nodes.get(id);
        if (node?.frame) doc.updateNode(id, { frame: frameFor(node) });
      }
    }),
  );
  requestAnimationFrame(() => {
    doc.transact(() => {
      for (const id of ids) recordHugHeight(id);
    });
    history.endGesture();
  });
}

/** The shared effective theme for one or more selected nodes (undefined if none or mixed). */
function useEffectiveTheme(ids: readonly string[]): string | undefined {
  return useSyncExternalStore(scene.subscribe, () => {
    if (ids.length === 0) return undefined;
    const first = effectiveThemeOf(ids[0], scene.nodes);
    for (let i = 1; i < ids.length; i++) {
      if (effectiveThemeOf(ids[i], scene.nodes) !== first) return undefined;
    }
    return first;
  });
}

export function Inspector() {
  const selection = useEditor((s) => s.selection);
  const tokens = useDocTokens();
  // Token values resolve inside the panel too, for swatches and font samples, in the selection's theme.
  const scopeCSS = useMemo(() => compileTokensCSS(tokens, '.gf-token-scope'), [tokens]);
  const selected = useEffectiveTheme(selection);
  // With nothing selected, one menu picks the theme the document sections show and edit.
  const [docTheme, setDocTheme] = useState('');
  const themes = Object.keys(tokens.modes ?? {}).sort();
  const shown = themes.includes(docTheme) ? docTheme : '';
  const theme = selection.length === 0 ? shown || undefined : selected;
  return (
    <aside className="gf-panel gf-inspector gf-token-scope" data-testid="inspector" data-theme={theme}>
      <style>{scopeCSS}</style>
      {selection.length === 0 && (
        <>
          <p className="gf-empty">Select a layer to inspect it.</p>
          <section className="gf-section" data-testid="document-theme">
            <Row label="Theme">
              <select
                className="gf-input"
                aria-label="Document theme"
                title="The theme the Colors, Type and Tokens sections show and edit"
                value={shown}
                onChange={(e) => setDocTheme(e.target.value)}
              >
                <option value="">Document</option>
                {themes.map((name) => (
                  <option key={name} value={name}>
                    {themeLabel(name)}
                  </option>
                ))}
              </select>
            </Row>
          </section>
          <DocumentFonts />
          <DocumentColors />
          <DocumentType theme={shown} />
          <DocumentTokens theme={shown} />
        </>
      )}
      {selection.length > 0 && <InspectorViewSwitch />}
      {selection.length > 0 && <AlignSection ids={selection} />}
      {selection.length > 1 && <MultiNodeInspector key={selection.join(',')} ids={selection} />}
      {selection.length === 1 && <NodeInspector key={selection[0]} id={selection[0]!} />}
    </aside>
  );
}

const themeLabel = (name: string) => name.charAt(0).toUpperCase() + name.slice(1).replace(/-/g, ' ');

/** The theme a frame and its contents use: its token values come from that theme. */
function ThemeRow({ id, theme, isArtboard }: { id: string; theme: string | undefined; isArtboard: boolean }) {
  const tokens = useDocTokens();
  const names = Object.keys(tokens.modes ?? {}).sort();
  return (
    <Row label="Theme">
      <select
        className="gf-input"
        aria-label="Theme"
        value={theme ?? ''}
        title="Token values for this layer and everything in it"
        onChange={(e) => run(() => doc.updateNode(id, { theme: e.target.value || null }))}
      >
        {/* Without a theme, a nested frame uses its parent's. */}
        <option value="">{isArtboard ? 'Default' : 'Inherit'}</option>
        {names.map((name) => (
          <option key={name} value={name}>
            {themeLabel(name)}
          </option>
        ))}
      </select>
    </Row>
  );
}

/** The text role a layer uses. Changing one of its styles by hand makes it Custom. */
function TextStyleRow({ id, styles }: { id: string; styles: StyleMap }) {
  const tokens = useDocTokens();
  const values = resolvedTokenValues(tokens, useEffectiveTheme([id]));
  const role = textRoleOf(styles);
  return (
    <Row label="Text style">
      <select
        className="gf-input"
        aria-label="Text style"
        value={role ?? ''}
        onChange={(e) => run(() => doc.updateNode(id, { styles: textRoleStyles(e.target.value as TextRole) }))}
      >
        <option value="" disabled>
          Custom
        </option>
        {TEXT_ROLES.map((r) => (
          <option key={r} value={r}>
            {textRoleLabel(r)} · {values.get(`font-size.${r}`)}
          </option>
        ))}
      </select>
    </Row>
  );
}

function NodeInspector({ id }: { id: string }) {
  const node = useNode(id);
  const component = useNode(node?.instance?.component ?? '');
  const view = useEditor((s) => s.inspectorView);
  const [exportReactId, setExportReactId] = useState<string | null>(null);
  if (!node) return null;

  const compOwner = !node.instance ? enclosingComponentOf(id) : null;
  const creatable = canCreateComponent(id);

  const setFrame = (key: keyof ArtboardFrame, value: string) => {
    const n = Number(value);
    if (Number.isFinite(n)) updateArtboardFrame(id, { [key]: n });
  };

  return (
    <>
      <Section title="Layer">
        <Row label="Name">
          <CommitInput label="Name" value={node.name} onCommit={(name) => run(() => doc.updateNode(id, { name }))} />
        </Row>
        {node.instance ? (
          // Its element is the component's: there's no tag to pick here.
          <Row label="Instance">
            <input
              className="gf-input"
              aria-label="Instance of"
              readOnly
              value={component ? `${component.name} <${component.tag}>` : 'Missing component'}
              title="An instance takes its tag and layers from its component"
            />
          </Row>
        ) : node.storybook ? (
          <Row label="Story">
            <input
              className="gf-input"
              aria-label="Storybook story id"
              readOnly
              value={node.storybook.storyId}
              title="Rendered from the connected Storybook server"
            />
          </Row>
        ) : (
        <Row label="Tag">
          <select
            className="gf-input"
            aria-label="Tag"
            value={node.tag}
            onChange={(e) => {
              const tag = e.target.value as SemanticTag;
              const styles = textRoleForTagChange(tag, node.styles);
              run(() => doc.updateNode(id, { tag, ...(styles && { styles }) }));
            }}
          >
            {(tagsFor(node.type).includes(node.tag) ? tagsFor(node.type) : [node.tag, ...tagsFor(node.type)]).map((t) => (
              <option key={t} value={t}>{`<${t}>`}</option>
            ))}
          </select>
        </Row>
        )}
        {(node.type === 'text' || node.frame || textRoleForTag(node.tag)) && <TextStyleRow id={id} styles={node.styles} />}
        {node.type === 'frame' && <ThemeRow id={id} theme={node.theme} isArtboard={!!node.frame} />}
        <ChildSlotRow node={node} />
        {creatable && (
          <div className="gf-presets">
            <button
              type="button"
              className="gf-input gf-preset"
              data-testid="create-component-btn"
              title="Make this layer a reusable component (⌥⌘K)"
              onClick={() => createComponent(id)}
            >
              ◆ Create component
            </button>
          </div>
        )}
        <p className="gf-meta">{node.id}</p>
      </Section>

      {node.instance && <InstancePropsSection node={node} />}
      {node.storybook && <StorybookPropsSection node={node} />}
      {node.component && <MainComponentSection node={node} />}

      {node.frame && (
        <Section title="Artboard">
          <div className="gf-grid-2">
            {(['x', 'y', 'width', 'height'] as const).map((key) => (
              <Row key={key} label={key === 'width' ? 'W' : key === 'height' ? 'H' : key.toUpperCase()}>
                <CommitInput label={key} numeric value={String(node.frame![key])} onCommit={(v) => setFrame(key, v)} />
              </Row>
            ))}
          </div>
          <div className="gf-presets" role="group" aria-label="Height">
            {(['fixed', 'hug'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                className={`gf-input gf-preset${(node.frame!.heightMode ?? 'fixed') === mode ? ' is-active' : ''}`}
                aria-pressed={(node.frame!.heightMode ?? 'fixed') === mode}
                title={mode === 'hug' ? 'Height fits the content' : 'Fixed height; overflowing content is clipped'}
                onClick={() =>
                  updateArtboardFrame(
                    id,
                    mode === 'hug' ? { heightMode: 'hug' } : { height: artboardHeight(id) ?? node.frame!.height, heightMode: 'fixed' },
                  )
                }
              >
                {mode === 'hug' ? 'Hug height' : 'Fixed height'}
              </button>
            ))}
          </div>
          <div className="gf-presets" role="group" aria-label="Preview width">
            {ARTBOARD_PRESETS.map((p) => (
              <button
                key={p.label}
                type="button"
                className={`gf-input gf-preset${node.frame!.width === p.width ? ' is-active' : ''}`}
                title={`Resize to ${p.width}px`}
                onClick={() => updateArtboardFrame(id, { width: p.width })}
              >
                {p.label}
              </button>
            ))}
          </div>
          <div className="gf-presets" role="group" aria-label="Clone at width">
            {ARTBOARD_PRESETS.filter((p) => p.width !== node.frame!.width).map((p) => (
              <button
                key={p.label}
                type="button"
                className="gf-input gf-preset"
                title={`Duplicate this artboard at ${p.width}px, beside it`}
                onClick={() => cloneAtPreset(id, node.name, p)}
              >
                + {p.label}
              </button>
            ))}
          </div>
          <div className="gf-presets" role="group" aria-label="Export">
            <button
              type="button"
              className="gf-input gf-preset"
              title="Download this artboard as a standalone HTML page"
              onClick={() => void exportArtboard(id)}
            >
              Export HTML
            </button>
            <button
              type="button"
              className="gf-input gf-preset"
              data-testid="export-react-btn"
              title="Export this artboard and its components as React/TSX + CSS Modules"
              onClick={() => setExportReactId(id)}
            >
              Export React
            </button>
          </div>
          {exportReactId && <ExportCodeModal nodeId={exportReactId} onClose={() => setExportReactId(null)} />}
        </Section>
      )}

      {node.tag === 'img' && <ImageSection id={id} attributes={node.attributes} />}

      {node.type === 'text' && (
        <Section title="Text">
          <CommitInput
            label="Text content"
            multiline
            value={node.text ?? ''}
            onCommit={(text) => run(() => doc.updateNode(id, { text }))}
          />
          {compOwner && <TextPropBindRow node={node} componentId={compOwner} />}
        </Section>
      )}

      {compOwner && <PropBindingsSection node={node} componentId={compOwner} />}

      {view === 'design' ? (
        <DesignPanel nodes={[node]} apply={(patchFor) => updateSelected([id], (n) => ({ styles: patchFor(n) }))} />
      ) : (
        <>
          <StyleSection
            title="Styles"
            styles={node.styles}
            boundStyles={node.bind?.styles}
            onToggleBind={
              compOwner
                ? (prop) => {
                    if (node.bind?.styles?.[prop]) {
                      run(() => doc.updateNode(id, { bind: { styles: { [prop]: null } } }));
                    } else {
                      const existing = new Set(Object.keys(componentPropSpecs(compOwner, sceneLookup)));
                      const propName = suggestPropName(prop, existing);
                      run(() => doc.updateNode(id, { bind: { styles: { [prop]: propName } } }));
                    }
                  }
                : undefined
            }
            set={(prop, v) => run(() => doc.updateNode(id, { styles: { [prop]: v } }))}
          />

          {BREAKPOINTS.map((bp) => (
            <StyleSection
              key={bp.id}
              title={`${bp.label} ${breakpointRange(bp)}`}
              breakpoint={bp.id}
              styles={node.breakpoints?.[bp.id] ?? {}}
              set={(prop, v) => run(() => doc.updateNode(id, { breakpoints: { [bp.id]: { [prop]: v } } }))}
              initialFor={(prop) => node.styles[prop]}
            />
          ))}

          <StatesSection id={id} node={node} />
        </>
      )}
    </>
  );
}

/** Shared-property Inspector for multi-selection (Figma/Pen.dev style: common values + Mixed). */
function MultiNodeInspector({ ids }: { ids: readonly string[] }) {
  const nodes = useNodes(ids);
  const view = useEditor((s) => s.inspectorView);
  const tokens = useDocTokens();
  const effectiveTheme = useEffectiveTheme(ids);
  const themeNames = Object.keys(tokens.modes ?? {}).sort();
  if (nodes.length === 0) return null;

  const allFrames = nodes.every((n) => n.type === 'frame');
  const allArtboards = nodes.every((n) => !!n.frame);
  const sameType = nodes.every((n) => n.type === nodes[0]!.type);
  const allTagEditable = sameType && nodes.every((n) => !n.instance && !n.storybook);
  const allTextRoleEligible = nodes.every((n) => n.type === 'text' || !!n.frame || !!textRoleForTag(n.tag));

  const sharedTag = allTagEditable ? commonValue(nodes.map((n) => n.tag)) : MIXED;
  const sharedTextRole = allTextRoleEligible ? commonValue(nodes.map((n) => textRoleOf(n.styles) ?? '')) : MIXED;
  const sharedTheme = allFrames ? commonValue(nodes.map((n) => n.theme ?? '')) : MIXED;
  const tokenValues = resolvedTokenValues(tokens, effectiveTheme);

  const baseStyles = aggregateStyles(nodes.map((n) => n.styles));
  const initialFor = (prop: StyleProp) => {
    const v = commonValue(nodes.map((n) => n.styles[prop]));
    return v === MIXED ? undefined : v;
  };

  const setFrameKey = (key: keyof ArtboardFrame, value: string) => {
    const n = Number(value);
    if (Number.isFinite(n)) updateArtboardFrames(ids, () => ({ [key]: n }));
  };

  const tagOptions = allTagEditable
    ? Array.from(new Set([...tagsFor(nodes[0]!.type), ...nodes.map((n) => n.tag)]))
    : [];

  return (
    <>
      <Section
        title="Layer"
        actions={
          <span className="gf-section-count" data-testid="selection-count">
            {nodes.length} selected
          </span>
        }
      >
        {allTagEditable && (
          <Row label="Tag">
            <select
              className={`gf-input${sharedTag === MIXED ? ' is-mixed' : ''}`}
              aria-label="Tag"
              value={sharedTag === MIXED ? MIXED_SELECT : sharedTag}
              onChange={(e) => {
                const tag = e.target.value as SemanticTag;
                if (VOID_FRAME_TAGS.has(tag) && nodes.some((n) => scene.children(n.id).length > 0)) {
                  useEditor.getState().setNotice(`<${tag}> cannot have children`);
                  return;
                }
                updateSelected(ids, (n) => {
                  const styles = textRoleForTagChange(tag, n.styles);
                  return { tag, ...(styles && { styles }) };
                });
              }}
            >
              {sharedTag === MIXED && (
                <option value={MIXED_SELECT} disabled>
                  Mixed
                </option>
              )}
              {tagOptions.map((t) => (
                <option key={t} value={t}>{`<${t}>`}</option>
              ))}
            </select>
          </Row>
        )}
        {allTextRoleEligible && (
          <Row label="Text style">
            <select
              className={`gf-input${sharedTextRole === MIXED ? ' is-mixed' : ''}`}
              aria-label="Text style"
              value={sharedTextRole === MIXED ? MIXED_SELECT : sharedTextRole}
              onChange={(e) => {
                const role = e.target.value as TextRole;
                updateSelected(ids, () => ({ styles: textRoleStyles(role) }));
              }}
            >
              {sharedTextRole === MIXED && (
                <option value={MIXED_SELECT} disabled>
                  Mixed
                </option>
              )}
              <option value="" disabled>
                Custom
              </option>
              {TEXT_ROLES.map((r) => (
                <option key={r} value={r}>
                  {textRoleLabel(r)} · {tokenValues.get(`font-size.${r}`)}
                </option>
              ))}
            </select>
          </Row>
        )}
        {allFrames && (
          <Row label="Theme">
            <select
              className={`gf-input${sharedTheme === MIXED ? ' is-mixed' : ''}`}
              aria-label="Theme"
              value={sharedTheme === MIXED ? MIXED_SELECT : sharedTheme}
              title="Token values for all selected layers and everything in them"
              onChange={(e) => updateSelected(ids, () => ({ theme: e.target.value || null }))}
            >
              {sharedTheme === MIXED && (
                <option value={MIXED_SELECT} disabled>
                  Mixed
                </option>
              )}
              <option value="">{allArtboards ? 'Default' : 'Inherit'}</option>
              {themeNames.map((name) => (
                <option key={name} value={name}>
                  {themeLabel(name)}
                </option>
              ))}
            </select>
          </Row>
        )}
      </Section>

      {allArtboards && (() => {
        const sharedHeightMode = commonValue(nodes.map((n) => n.frame!.heightMode ?? 'fixed'));
        const sharedWidth = commonValue(nodes.map((n) => n.frame!.width));
        return (
          <Section title="Artboard">
            <div className="gf-grid-2">
              {(['x', 'y', 'width', 'height'] as const).map((key) => {
                const agg = commonValue(nodes.map((n) => n.frame![key]));
                return (
                  <Row key={key} label={key === 'width' ? 'W' : key === 'height' ? 'H' : key.toUpperCase()}>
                    <CommitInput
                      label={key}
                      numeric
                      mixed={agg === MIXED}
                      value={agg === MIXED ? '' : String(agg)}
                      onCommit={(v) => setFrameKey(key, v)}
                    />
                  </Row>
                );
              })}
            </div>
            <div className="gf-presets" role="group" aria-label="Height">
              {(['fixed', 'hug'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  className={`gf-input gf-preset${sharedHeightMode === mode ? ' is-active' : ''}`}
                  aria-pressed={sharedHeightMode === mode}
                  title={mode === 'hug' ? 'Height fits the content' : 'Fixed height; overflowing content is clipped'}
                  onClick={() =>
                    updateArtboardFrames(ids, (n) =>
                      mode === 'hug' ? { heightMode: 'hug' } : { height: artboardHeight(n.id) ?? n.frame!.height, heightMode: 'fixed' },
                    )
                  }
                >
                  {mode === 'hug' ? 'Hug height' : 'Fixed height'}
                </button>
              ))}
            </div>
            <div className="gf-presets" role="group" aria-label="Preview width">
              {ARTBOARD_PRESETS.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  className={`gf-input gf-preset${sharedWidth === p.width ? ' is-active' : ''}`}
                  title={`Resize all selected artboards to ${p.width}px`}
                  onClick={() => updateArtboardFrames(ids, () => ({ width: p.width }))}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </Section>
        );
      })()}

      {view === 'design' ? (
        <DesignPanel nodes={nodes} apply={(patchFor) => updateSelected(ids, (n) => ({ styles: patchFor(n) }))} />
      ) : (
        <>
          <StyleSection
            title="Styles"
            styles={baseStyles}
            set={(prop, v) => updateSelected(ids, () => ({ styles: { [prop]: v } }))}
          />

          {BREAKPOINTS.map((bp) => (
            <StyleSection
              key={bp.id}
              title={`${bp.label} ${breakpointRange(bp)}`}
              breakpoint={bp.id}
              styles={aggregateStyles(nodes.map((n) => n.breakpoints?.[bp.id] ?? {}))}
              set={(prop, v) => updateSelected(ids, () => ({ breakpoints: { [bp.id]: { [prop]: v } } }))}
              initialFor={initialFor}
            />
          ))}

          <MultiStatesSection ids={ids} nodes={nodes} initialFor={initialFor} />
        </>
      )}
    </>
  );
}

function MultiStatesSection({
  ids,
  nodes,
  initialFor,
}: {
  ids: readonly string[];
  nodes: readonly SceneNode[];
  initialFor: (prop: StyleProp) => string | undefined;
}) {
  const [state, setState] = useState<StateId>('hover');
  return (
    <StyleSection
      title="States"
      state={state}
      styles={aggregateStyles(nodes.map((n) => n.states?.[state] ?? {}))}
      set={(prop, v) => updateSelected(ids, () => ({ states: { [state]: { [prop]: v } } }))}
      initialFor={initialFor}
      before={
        <div className="gf-state-tabs" role="tablist" aria-label="State">
          {STATES.map((s) => (
            <button
              key={s.id}
              type="button"
              role="tab"
              aria-selected={state === s.id}
              className="gf-state-tab"
              data-testid={`state-tab-${s.id}`}
              title={`${s.label} (${s.selector})`}
              onClick={() => setState(s.id)}
            >
              {s.label}
              {nodes.some((n) => n.states?.[s.id]) && <span className="gf-state-dot" aria-label="has styles" />}
            </button>
          ))}
        </div>
      }
    />
  );
}

/**
 * Hover, focus and pressed overrides, one state at a time. Preview shows the
 * layer in that state on the canvas; the real states work in interact mode.
 */
function StatesSection({ id, node }: { id: string; node: SceneNode }) {
  const [state, setState] = useState<StateId>('hover');
  const preview = useEditor((s) => (s.statePreview?.id === id ? s.statePreview.state : null));
  const shown = preview ?? state;
  const pick = (next: StateId) => {
    setState(next);
    if (preview) useEditor.getState().setStatePreview({ id, state: next });
  };
  return (
    <StyleSection
      title="States"
      state={shown}
      styles={node.states?.[shown] ?? {}}
      set={(prop, v) => run(() => doc.updateNode(id, { states: { [shown]: { [prop]: v } } }))}
      initialFor={(prop) => node.styles[prop]}
      before={
        <div className="gf-state-tabs" role="tablist" aria-label="State">
          {STATES.map((s) => (
            <button
              key={s.id}
              type="button"
              role="tab"
              aria-selected={shown === s.id}
              className="gf-state-tab"
              data-testid={`state-tab-${s.id}`}
              title={`${s.label} (${s.selector})`}
              onClick={() => pick(s.id)}
            >
              {s.label}
              {node.states?.[s.id] && <span className="gf-state-dot" aria-label="has styles" />}
            </button>
          ))}
          <button
            type="button"
            className="gf-state-preview"
            aria-pressed={preview !== null}
            data-testid="state-preview"
            title="Show this layer in the state on the canvas. Interact on the artboard to try the real thing."
            onClick={() => useEditor.getState().setStatePreview(preview ? null : { id, state: shown })}
          >
            Preview
          </button>
        </div>
      }
    />
  );
}

/** An image layer: what it shows, its alt text, and swapping the file. */
function ImageSection({ id, attributes }: { id: string; attributes: Record<string, string> }) {
  const src = displaySrc(attributes.src);
  const replace = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = Object.values(IMAGE_TYPES).join(',');
    input.onchange = async () => {
      const [file] = imageFiles(input.files ?? []);
      if (!file) return;
      try {
        const next = await imageAttributes(file);
        // Sizes from the old file would distort the new one.
        run(() => doc.updateNode(id, { attributes: { width: null, height: null, ...next } }));
      } catch (err) {
        if (err instanceof GridError) useEditor.getState().setNotice(err.message);
        else throw err;
      }
    };
    input.click();
  };
  return (
    <Section title="Image">
      <div className="gf-image-preview">{src ? <img src={src} alt="" /> : <span className="gf-empty">No image</span>}</div>
      {attributes.width && attributes.height && (
        <p className="gf-meta">
          {attributes.width} × {attributes.height}
        </p>
      )}
      <Row label="Alt text">
        <CommitInput
          label="Alt text"
          value={attributes.alt ?? ''}
          placeholder="Describe the image"
          onCommit={(alt) => run(() => doc.updateNode(id, { attributes: { alt: alt.trim() } }))}
        />
      </Row>
      {!attributes.alt?.trim() && <p className="gf-meta gf-hint">No alt text: screen readers skip this image. Describe it unless it's only decoration.</p>}
      <div className="gf-presets">
        <button type="button" className="gf-input gf-preset" onClick={replace}>
          Replace…
        </button>
      </div>
    </Section>
  );
}

type SetStyle = (prop: StyleProp, value: string | null) => void;

function StyleSection({
  title,
  styles,
  set,
  breakpoint,
  state,
  before,
  initialFor,
  boundStyles,
  onToggleBind,
}: {
  title: string;
  styles: Partial<Record<StyleProp, Aggregated<string>>>;
  set: SetStyle;
  breakpoint?: BreakpointId;
  state?: StateId;
  /** Above the rows (the state tabs). */
  before?: ReactNode;
  /** Starting value for a newly added property (breakpoints start from the base style). */
  initialFor?: (prop: StyleProp) => string | undefined;
  /** Style properties bound to component props on this layer. */
  boundStyles?: Partial<Record<StyleProp, string>>;
  /** When inside a component, toggles binding a style row directly to a prop. */
  onToggleBind?: (prop: StyleProp) => void;
}) {
  const tokens = useFlatTokens();
  const present = STYLE_PROPS.filter((p) => styles[p] !== undefined);
  const missing = STYLE_PROPS.filter((p) => styles[p] === undefined);
  return (
    <Section
      title={title}
      actions={
        <StylePicker
          props={missing}
          label={breakpoint ? `Add ${breakpoint} override` : state ? `Add ${state} style` : 'Add style property'}
          onPick={(prop) => {
            const meta = getStyleMeta(prop);
            const initial =
              initialFor?.(prop) ??
              meta.options?.[0] ??
              (tokenOptions(tokens, prop)[0] ? `var(${tokenOptions(tokens, prop)[0]!.cssVar})` : 'auto');
            set(prop, initial);
          }}
        />
      }
    >
      {before}
      <div {...(state ? { 'data-state': state } : { 'data-breakpoint': breakpoint ?? 'base' })}>
        {present.length === 0 && <p className="gf-empty">{breakpoint || state ? 'No overrides' : 'No styles'}</p>}
        {present.map((prop) => (
          <StyleRow
            key={prop}
            prop={prop}
            value={styles[prop]!}
            boundProp={boundStyles?.[prop]}
            onToggleBind={onToggleBind ? () => onToggleBind(prop) : undefined}
            set={(v) => set(prop, v)}
          />
        ))}
      </div>
    </Section>
  );
}

/**
 * What a color token stands for, when its name doesn't say: an old name
 * (`text` is `on-surface`, and what the selection's theme sets it to) or an
 * alias of another color (`brand` → `primary`).
 */
function ColorTokenHint({ value }: { value: string }) {
  const tokens = useDocTokens();
  const selection = useEditor((s) => s.selection);
  const theme = useEffectiveTheme(selection);
  const name = /^var\(--color-([\w-]+)\)$/.exec(value.trim())?.[1];
  if (!name) return null;
  const path = `color.${name}`;
  const themed = theme ? flattenTokens(tokens.modes?.[theme] ?? {}).find((t) => t.name === path)?.value : undefined;
  const own = themed ?? flattenTokens(tokens.tokens).find((t) => t.name === path)?.value;
  const target = own && /^var\(--color-([\w-]+)\)$/.exec(own)?.[1];
  const role = legacyColorRole(path);
  let hint: string | null = null;
  if (role) {
    hint = `Old name for ${role}`;
    if (target && target !== role) hint += `; here it's ${target}`;
    else if (!target && own) hint += `; ${themed !== undefined ? themeLabel(theme!) : 'this document'} sets it to ${own}`;
  } else if (target) hint = `${name} → ${target}`;
  if (!hint) return null;
  return (
    <p className="gf-style-hint" data-testid="color-token-hint" title={role ? `Weft's first color names are aliases of Material roles. Use var(--color-${role}) instead.` : undefined}>
      {hint}
    </p>
  );
}

function StyleRow({
  prop,
  value,
  boundProp,
  onToggleBind,
  set,
}: {
  prop: StyleProp;
  value: Aggregated<string>;
  boundProp?: string;
  onToggleBind?: () => void;
  set: (v: string | null) => void;
}) {
  const meta = getStyleMeta(prop);
  const mixed = value === MIXED;
  const strValue = mixed ? '' : value;
  const bound = !mixed && strValue.includes('var(--');
  const [picking, setPicking] = useState<'font' | 'token' | null>(null);
  const toggle = (which: 'font' | 'token') => setPicking((p) => (p === which ? null : which));
  const fonts = useDocFonts();
  const tokenTitle = mixed
    ? 'Mixed values across selected layers. Choose a token for all'
    : bound
      ? 'Bound to a design token. Choose another'
      : 'Raw value, not bound to a token. Choose a token';
  const row = (
    <>
    <div className={`gf-style-row${onToggleBind ? ' has-bind' : ''}`} data-style-prop={prop}>
      <span className="gf-row-label" title={prop}>{styleLabel(prop)}</span>
      {meta.group === 'fill' || meta.tokenGroups?.includes('color') ? (
        meta.tokenGroups ? (
          <button
            type="button"
            className={`gf-swatch gf-swatch-btn${mixed ? ' is-mixed' : ''}`}
            style={mixed ? undefined : { background: strValue }}
            aria-label={`Choose a ${styleLabel(prop).toLowerCase()} token`}
            title={tokenTitle}
            onClick={() => toggle('token')}
          />
        ) : (
          <span className={`gf-swatch${mixed ? ' is-mixed' : ''}`} style={mixed ? undefined : { background: strValue }} />
        )
      ) : null}
      {meta.options ? (
        <select
          className={`gf-input${mixed ? ' is-mixed' : ''}`}
          aria-label={prop}
          value={mixed ? MIXED_SELECT : strValue}
          onChange={(e) => set(e.target.value)}
        >
          {mixed && (
            <option value={MIXED_SELECT} disabled>
              Mixed
            </option>
          )}
          {(mixed || meta.options.includes(strValue) ? meta.options : [strValue, ...meta.options]).map((o) => (
            <option key={o} value={o}>{o}</option>
          ))}
        </select>
      ) : (
        <CommitInput label={prop} value={strValue} mixed={mixed} onCommit={set} />
      )}
      {meta.tokenGroups && (
        <button
          type="button"
          className={`gf-badge ${mixed ? 'gf-badge-mixed' : bound ? 'gf-badge-token' : 'gf-badge-raw'}${picking === 'token' ? ' is-active' : ''}`}
          aria-label={`${mixed ? 'Mixed' : bound ? 'Token' : 'Raw'}: choose a token for ${prop}`}
          aria-expanded={picking === 'token'}
          title={tokenTitle}
          onClick={() => toggle('token')}
        >
          {mixed ? 'mixed' : bound ? 'token' : 'raw'}
        </button>
      )}
      {prop === 'fontFamily' && (
        <button
          className={`gf-icon-btn${picking === 'font' ? ' is-active' : ''}`}
          aria-label="Choose a font"
          aria-expanded={picking === 'font'}
          title={mixed ? 'Mixed fonts — choose a Google Font for all' : (fontForValue(strValue, fonts)?.family ?? 'Choose a Google Font')}
          onClick={() => toggle('font')}
        >
          Aa
        </button>
      )}
      {onToggleBind && (
        <button
          type="button"
          className={`gf-icon-btn gf-bind-toggle${boundProp ? ' is-bound' : ''}`}
          aria-label={boundProp ? `Unbind ${prop} prop` : `Bind ${prop} to prop`}
          aria-pressed={!!boundProp}
          title={boundProp ? `Bound to prop "${boundProp}" (click to unbind)` : `Expose ${prop} as a component prop`}
          onClick={onToggleBind}
        >
          ◆
        </button>
      )}
      <button className="gf-icon-btn" aria-label={`Remove ${prop}`} onClick={() => set(null)}>
        ×
      </button>
    </div>
    {boundProp && (
      <p className="gf-style-hint gf-style-bound-hint" title={`Instances can override ${prop} through prop "${boundProp}"`}>
        ◆ {boundProp}
      </p>
    )}
    {!mixed && meta.tokenGroups?.includes('color') && <ColorTokenHint value={strValue} />}
    </>
  );
  if (picking === 'token') {
    return (
      <>
        {row}
        <TokenPicker prop={prop} value={strValue} onPick={set} onClose={() => setPicking(null)} />
      </>
    );
  }
  if (picking !== 'font') return row;
  return (
    <>
      {row}
      <FontPicker
        label="Search fonts"
        autoFocus
        onPick={(family) => {
          set(fontVar(family));
          setPicking(null);
        }}
      />
    </>
  );
}
