import { useEffect, useMemo, useRef, useState } from 'react';
import {
  STYLE_PROPS,
  VOID_TAGS,
  componentPropSpecs,
  componentSlots,
  defaultSlotName,
  getStyleMeta,
  storybookSlots,
  type PropSpec,
  type SceneNode,
  type StyleProp,
} from '@weft/core';
import {
  detachInstance,
  goToComponent,
  insertInstance,
  instanceCountOf,
  removeComponent,
  sceneLookup,
  suggestPropName,
} from '../editor/components';
import { doc, run, scene, useComponentVersion, useNode } from '../editor/editor';
import { useDocFonts } from '../editor/fonts';
import { useEditor } from '../editor/store';
import { CommitInput, Row, Section } from './controls';
import { ExportCodeModal } from './ExportCodeModal';
import { FontPicker, fontForValue, fontVar } from './FontPicker';
import { StylePicker, styleLabel } from './StylePicker';
import { TokenPicker } from './TokenPicker';

const COMMON_BIND_ATTRS = ['aria-current', 'aria-label', 'href', 'title', 'disabled', 'placeholder'] as const;

function propTargetSummary(spec: PropSpec): string {
  const parts: string[] = [];
  if (spec.text) parts.push('text');
  for (const s of spec.styles) parts.push(styleLabel(s).toLowerCase());
  for (const a of spec.attributes) parts.push(a);
  return parts.join(', ');
}

/** Component actions and prop overview shown when a main component root is selected. */
export function MainComponentSection({ node }: { node: SceneNode }) {
  const version = useComponentVersion(node.id);
  const specs = useMemo(() => componentPropSpecs(node.id, sceneLookup), [node.id, version]);
  const slots = useMemo(() => componentSlots(node.id, sceneLookup), [node.id, version]);
  const instances = instanceCountOf(node.id);
  const entries = Object.entries(specs);
  const [exportOpen, setExportOpen] = useState(false);

  return (
    <Section title="Component" testId="component-section">
      <p className="gf-meta gf-comp-meta">
        {instances === 0 ? 'No instances yet' : instances === 1 ? '1 instance' : `${instances} instances`}
      </p>
      <div className="gf-presets">
        <button
          type="button"
          className="gf-input gf-preset"
          data-testid="insert-instance-btn"
          title="Insert an instance of this component"
          onClick={() => void insertInstance(node.id)}
        >
          + Insert instance
        </button>
        <button
          type="button"
          className="gf-input gf-preset"
          data-testid="export-component-react-btn"
          title="Export this component as typed React/TSX + CSS Modules"
          onClick={() => setExportOpen(true)}
        >
          Export React
        </button>
        <button
          type="button"
          className="gf-input gf-preset"
          data-testid="remove-component-btn"
          disabled={instances > 0}
          title={
            instances > 0
              ? `Delete or detach ${instances === 1 ? 'its instance' : `all ${instances} instances`} first`
              : 'Stop being a component (keeps layers as-is)'
          }
          onClick={() => removeComponent(node.id)}
        >
          Remove
        </button>
      </div>
      {exportOpen && <ExportCodeModal nodeId={node.id} onClose={() => setExportOpen(false)} />}
      {(entries.length > 0 || slots.length > 0) && (
        <div className="gf-prop-summary" data-testid="component-prop-summary">
          {slots.map((slot) => (
            <div key={`slot:${slot}`} className="gf-prop-summary-row" title={`Slot "${slot}": instances can place children here`}>
              <span className="gf-prop-chip">⊞ {slot}</span>
              <span className="gf-prop-target">slot</span>
            </div>
          ))}
          {entries.map(([name, spec]) => (
            <div key={name} className="gf-prop-summary-row" title={`Sets ${propTargetSummary(spec)}`}>
              <span className="gf-prop-chip">◆ {name}</span>
              <span className="gf-prop-target">{propTargetSummary(spec)}</span>
            </div>
          ))}
        </div>
      )}
    </Section>
  );
}

/** Inline text-prop binding row shown inside the Text section for text layers in a component. */
export function TextPropBindRow({ node, componentId }: { node: SceneNode; componentId: string }) {
  const version = useComponentVersion(componentId);
  const existing = useMemo(
    () => new Set(Object.keys(componentPropSpecs(componentId, sceneLookup))),
    [componentId, version],
  );
  const bound = node.bind?.text;
  return (
    <div className="gf-bind-inline">
      <span className="gf-row-label" title="Expose this text as a component prop">
        Prop
      </span>
      <CommitInput
        label="Bind text to prop"
        value={bound ?? ''}
        placeholder="Not bound"
        onCommit={(raw) => {
          const name = raw.trim();
          run(() => doc.updateNode(node.id, { bind: { text: name || null } }));
        }}
      />
      {bound ? (
        <button
          type="button"
          className="gf-icon-btn"
          aria-label="Unbind text prop"
          title="Unbind text from this prop"
          onClick={() => run(() => doc.updateNode(node.id, { bind: { text: null } }))}
        >
          ×
        </button>
      ) : (
        <button
          type="button"
          className="gf-badge gf-badge-bind"
          data-testid="bind-text-btn"
          title="Bind this text to a component prop"
          onClick={() => {
            const suggested = suggestPropName(node.name === 'Text' ? 'label' : node.name, existing);
            run(() => doc.updateNode(node.id, { bind: { text: suggested } }));
          }}
        >
          Bind
        </button>
      )}
    </div>
  );
}

/** Style and attribute prop bindings for any layer inside a main component. */
export function PropBindingsSection({ node, componentId }: { node: SceneNode; componentId: string }) {
  const version = useComponentVersion(componentId);
  const existing = useMemo(
    () => new Set(Object.keys(componentPropSpecs(componentId, sceneLookup))),
    [componentId, version],
  );
  const existingSlots = useMemo(() => new Set(componentSlots(componentId, sceneLookup)), [componentId, version]);
  const [addingAttr, setAddingAttr] = useState(false);
  const [attrDraft, setAttrDraft] = useState('');

  const canBeSlot = node.type === 'frame' && !VOID_TAGS.has(node.tag);
  const boundSlot = node.bind?.slot;
  const styleBindings = Object.entries(node.bind?.styles ?? {}) as Array<[StyleProp, string]>;
  const attrBindings = Object.entries(node.bind?.attributes ?? {});
  const unboundStyles = STYLE_PROPS.filter((p) => !node.bind?.styles?.[p]);

  const bindAttribute = (rawAttr: string) => {
    const attr = rawAttr.trim().toLowerCase();
    if (!attr) return;
    const propName = suggestPropName(attr, existing);
    run(() => doc.updateNode(node.id, { bind: { attributes: { [attr]: propName } } }));
    if (doc.getNode(node.id)?.bind?.attributes?.[attr]) {
      setAttrDraft('');
      setAddingAttr(false);
    }
  };

  return (
    <Section
      title="Prop bindings"
      testId="prop-bindings"
      actions={
        <div className="gf-bind-actions">
          <StylePicker
            props={unboundStyles}
            label="Bind style to prop"
            buttonText="+ Style"
            onPick={(prop) => {
              const propName = suggestPropName(prop, existing);
              run(() => doc.updateNode(node.id, { bind: { styles: { [prop]: propName } } }));
            }}
          />
          <button
            type="button"
            className={`gf-tool gf-add-style${addingAttr ? ' is-active' : ''}`}
            data-testid="bind-attr-toggle"
            aria-expanded={addingAttr}
            title="Bind an HTML attribute (such as aria-current, aria-label, href) to a prop"
            onClick={() => setAddingAttr((v) => !v)}
          >
            + Attr
          </button>
        </div>
      }
    >
      {canBeSlot && (
        <div className="gf-bind-row" data-testid="bind-slot-row">
          <span className="gf-row-label" title="Allow instances to place their own children inside this frame">
            Slot
          </span>
          <CommitInput
            label="Slot name"
            value={boundSlot ?? ''}
            placeholder="Not a slot"
            onCommit={(next) => {
              const trimmed = next.trim();
              run(() => doc.updateNode(node.id, { bind: { slot: trimmed || null } }));
            }}
          />
          {boundSlot ? (
            <button
              type="button"
              className="gf-icon-btn"
              aria-label="Remove slot"
              title="Stop being a slot"
              onClick={() => run(() => doc.updateNode(node.id, { bind: { slot: null } }))}
            >
              ×
            </button>
          ) : (
            <button
              type="button"
              className="gf-badge gf-badge-bind"
              data-testid="make-slot-btn"
              title="Mark this frame as a slot instances can fill with children"
              onClick={() => {
                const name = existingSlots.size === 0 ? 'children' : suggestPropName(node.name, existingSlots);
                run(() => doc.updateNode(node.id, { bind: { slot: name } }));
              }}
            >
              Slot
            </button>
          )}
        </div>
      )}

      {addingAttr && (
        <div className="gf-bind-attr-form">
          <input
            className="gf-input"
            aria-label="Attribute name to bind"
            placeholder="Attribute (e.g. aria-current)"
            list="weft-bind-attrs"
            autoFocus
            value={attrDraft}
            onChange={(e) => setAttrDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                bindAttribute(attrDraft);
              } else if (e.key === 'Escape') {
                setAddingAttr(false);
                setAttrDraft('');
              }
            }}
          />
          <datalist id="weft-bind-attrs">
            {COMMON_BIND_ATTRS.filter((a) => !node.bind?.attributes?.[a]).map((a) => (
              <option key={a} value={a} />
            ))}
          </datalist>
          <button type="button" className="gf-input gf-preset" onClick={() => bindAttribute(attrDraft)}>
            Bind
          </button>
        </div>
      )}

      {styleBindings.length === 0 && attrBindings.length === 0 && !addingAttr && !canBeSlot && (
        <p className="gf-empty">No style or attribute bindings</p>
      )}

      {styleBindings.map(([styleProp, propName]) => (
        <div key={`style:${styleProp}`} className="gf-bind-row" data-testid={`bind-style-${styleProp}`}>
          <span className="gf-row-label" title={`Style: ${styleProp}`}>
            {styleLabel(styleProp)}
          </span>
          <CommitInput
            label={`Prop for ${styleProp}`}
            value={propName}
            onCommit={(next) => {
              const trimmed = next.trim();
              run(() => doc.updateNode(node.id, { bind: { styles: { [styleProp]: trimmed || null } } }));
            }}
          />
          <button
            type="button"
            className="gf-icon-btn"
            aria-label={`Unbind ${styleProp}`}
            onClick={() => run(() => doc.updateNode(node.id, { bind: { styles: { [styleProp]: null } } }))}
          >
            ×
          </button>
        </div>
      ))}

      {attrBindings.map(([attr, propName]) => (
        <div key={`attr:${attr}`} className="gf-bind-row" data-testid={`bind-attr-${attr}`}>
          <span className="gf-row-label" title={`Attribute: ${attr}`}>
            {attr}
          </span>
          <CommitInput
            label={`Prop for ${attr}`}
            value={propName}
            onCommit={(next) => {
              const trimmed = next.trim();
              run(() => doc.updateNode(node.id, { bind: { attributes: { [attr]: trimmed || null } } }));
            }}
          />
          <button
            type="button"
            className="gf-icon-btn"
            aria-label={`Unbind ${attr}`}
            onClick={() => run(() => doc.updateNode(node.id, { bind: { attributes: { [attr]: null } } }))}
          >
            ×
          </button>
        </div>
      ))}
    </Section>
  );
}

/** Style-aware prop editor row when a component prop drives a single CSS style property. */
function InstanceStylePropRow({
  name,
  styleProp,
  value,
  isOverridden,
  isFocused,
  set,
  reset,
}: {
  name: string;
  styleProp: StyleProp;
  value: string;
  isOverridden: boolean;
  isFocused: boolean;
  set: (v: string) => void;
  reset: () => void;
}) {
  const meta = getStyleMeta(styleProp);
  const boundToken = value.includes('var(--');
  const [picking, setPicking] = useState<'font' | 'token' | null>(null);
  const toggle = (which: 'font' | 'token') => setPicking((p) => (p === which ? null : which));
  const fonts = useDocFonts();

  return (
    <>
      <div
        className={`gf-style-row gf-prop-style-row${isOverridden ? ' is-overridden' : ''}${isFocused ? ' is-focused' : ''}`}
        data-style-prop={styleProp}
        data-testid={`instance-prop-${name}`}
      >
        <span className="gf-row-label" title={`${name} → ${styleProp}`}>
          {name}
        </span>
        {meta.group === 'fill' || meta.tokenGroups?.includes('color') ? (
          meta.tokenGroups ? (
            <button
              type="button"
              className="gf-swatch gf-swatch-btn"
              style={{ background: value || 'transparent' }}
              aria-label={`Choose a token for ${name}`}
              onClick={() => toggle('token')}
            />
          ) : (
            <span className="gf-swatch" style={{ background: value || 'transparent' }} />
          )
        ) : null}
        {meta.options ? (
          <select className="gf-input" aria-label={name} value={value} onChange={(e) => set(e.target.value)}>
            {(meta.options.includes(value) || !value ? meta.options : [value, ...meta.options]).map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </select>
        ) : (
          <CommitInput label={name} value={value} placeholder={styleProp} onCommit={set} />
        )}
        {meta.tokenGroups && (
          <button
            type="button"
            className={`gf-badge ${boundToken ? 'gf-badge-token' : 'gf-badge-raw'}${picking === 'token' ? ' is-active' : ''}`}
            aria-label={`Choose a token for ${name}`}
            aria-expanded={picking === 'token'}
            onClick={() => toggle('token')}
          >
            {boundToken ? 'token' : 'raw'}
          </button>
        )}
        {styleProp === 'fontFamily' && (
          <button
            type="button"
            className={`gf-icon-btn${picking === 'font' ? ' is-active' : ''}`}
            aria-label={`Choose a font for ${name}`}
            aria-expanded={picking === 'font'}
            title={fontForValue(value, fonts)?.family ?? 'Choose a Google Font'}
            onClick={() => toggle('font')}
          >
            Aa
          </button>
        )}
        <button
          type="button"
          className="gf-icon-btn"
          aria-label={`Reset ${name}`}
          title={isOverridden ? 'Reset to component default' : 'Using component default'}
          disabled={!isOverridden}
          onClick={reset}
        >
          ↺
        </button>
      </div>
      {picking === 'token' && (
        <TokenPicker prop={styleProp} value={value} onPick={(v) => set(v)} onClose={() => setPicking(null)} />
      )}
      {picking === 'font' && (
        <FontPicker
          label={`Search fonts for ${name}`}
          autoFocus
          onPick={(family) => {
            set(fontVar(family));
            setPicking(null);
          }}
        />
      )}
    </>
  );
}

/** Instance controls (Go to component, Detach) and prop editors shown when an instance is selected. */
export function InstancePropsSection({ node }: { node: SceneNode }) {
  const instance = node.instance!;
  const component = useNode(instance.component);
  const compVersion = useComponentVersion(instance.component);
  const focusedProp = useEditor((s) => (s.focusedProp?.instanceId === node.id ? s.focusedProp : null));
  const sectionRef = useRef<HTMLDivElement>(null);
  const specs = useMemo(
    () => (component?.component ? componentPropSpecs(component.id, sceneLookup) : {}),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [component?.id, component?.component, compVersion],
  );
  const slots = useMemo(
    () => (component?.component ? componentSlots(component.id, sceneLookup) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [component?.id, component?.component, compVersion],
  );

  useEffect(() => {
    if (!focusedProp) return;
    const row = sectionRef.current?.querySelector<HTMLElement>(`[data-testid="instance-prop-${focusedProp.propName}"]`);
    if (!row) return;
    row.scrollIntoView({ block: 'nearest' });
    row.querySelector<HTMLElement>('input, select')?.focus();
  }, [focusedProp]);

  const entries = Object.entries(specs);
  const stale = Object.keys(instance.props).filter((k) => !(k in specs));
  const setProp = (name: string, value: string | null) => run(() => doc.updateNode(node.id, { props: { [name]: value } }));

  return (
    <Section title="Props" testId="instance-props">
      <div ref={sectionRef} className="gf-props-body">
      <div className="gf-presets">
        <button
          type="button"
          className="gf-input gf-preset"
          data-testid="go-to-component-btn"
          disabled={!component || !scene.nodes.has(instance.component)}
          title="Select and jump to the main component"
          onClick={() => goToComponent(instance.component)}
        >
          Go to component
        </button>
        <button
          type="button"
          className="gf-input gf-preset"
          data-testid="detach-instance-btn"
          title="Turn this instance into ordinary editable layers"
          onClick={() => detachInstance(node.id)}
        >
          Detach
        </button>
      </div>

      {slots.length > 0 && (
        <p className="gf-meta gf-comp-meta" data-testid="instance-slots-info" title="Add, paste, or drag layers inside this instance to fill its slots">
          Slots: {slots.join(', ')}
        </p>
      )}

      {!component?.component ? (
        <p className="gf-empty">Its component is missing. Detach to edit these layers directly.</p>
      ) : entries.length === 0 ? (
        <p className="gf-empty">
          {slots.length > 0
            ? `No value props yet. Add or drag layers inside this instance to fill ${slots.join(', ')}.`
            : `No props yet. Select a layer inside ${component.name} to bind text, styles, or attributes.`}
        </p>
      ) : (
        entries.map(([name, spec]) => {
          const override = instance.props[name];
          const isOverridden = override !== undefined;
          const isFocused = focusedProp?.propName === name;
          const shown = isOverridden ? override : spec.default;

          if (!spec.text && spec.attributes.length === 0 && spec.styles.length === 1) {
            return (
              <InstanceStylePropRow
                key={name}
                name={name}
                styleProp={spec.styles[0]!}
                value={shown}
                isOverridden={isOverridden}
                isFocused={isFocused}
                set={(v) => setProp(name, v)}
                reset={() => setProp(name, null)}
              />
            );
          }

          return (
            <div
              key={name}
              className={`gf-prop-row${isOverridden ? ' is-overridden' : ''}${isFocused ? ' is-focused' : ''}`}
              data-testid={`instance-prop-${name}`}
            >
              <span className="gf-row-label" title={`${name} (${propTargetSummary(spec)})`}>
                {name}
              </span>
              <CommitInput
                label={name}
                value={shown}
                placeholder={spec.attributes.length > 0 && !spec.text ? 'Off (empty)' : spec.default || name}
                onCommit={(v) => setProp(name, v)}
              />
              <button
                type="button"
                className="gf-icon-btn"
                aria-label={`Reset ${name}`}
                title={isOverridden ? 'Reset to component default' : 'Using component default'}
                disabled={!isOverridden}
                onClick={() => setProp(name, null)}
              >
                ↺
              </button>
            </div>
          );
        })
      )}

      {stale.length > 0 && (
        <div className="gf-stale-props">
          <p className="gf-meta">Unused overrides</p>
          {stale.map((name) => (
            <Row key={name} label={name}>
              <div className="gf-bind-inline">
                <input className="gf-input" readOnly value={instance.props[name] ?? ''} aria-label={`Unused prop ${name}`} />
                <button
                  type="button"
                  className="gf-icon-btn"
                  aria-label={`Clear ${name}`}
                  title="Clear unused prop override"
                  onClick={() => setProp(name, null)}
                >
                  ×
                </button>
              </div>
            </Row>
          ))}
        </div>
      )}
      </div>
    </Section>
  );
}

/** Shown in the Layer section for a direct child of a multi-slot instance or slotted Storybook component so the user can pick which slot it fills. */
export function ChildSlotRow({ node }: { node: SceneNode }) {
  const parent = useNode(node.parentId ?? '');
  const compId = parent?.instance?.component ?? '';
  const compVersion = useComponentVersion(compId);
  const compSlots = useMemo(
    () => (compId ? componentSlots(compId, sceneLookup) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [compId, compVersion],
  );
  const sbSlots = parent?.storybook ? storybookSlots(parent.storybook) : [];
  const slots = parent?.instance ? compSlots : sbSlots;
  if ((!parent?.instance && !parent?.storybook) || (slots.length <= 1 && !node.slot)) return null;
  const fallback = defaultSlotName(slots) ?? '';
  const current = node.slot && slots.includes(node.slot) ? node.slot : fallback;
  return (
    <Row label="Slot">
      <select
        className="gf-input"
        aria-label="Target slot"
        data-testid="child-slot-select"
        value={current}
        title="Which slot of the parent component this layer fills"
        onChange={(e) => {
          const next = e.target.value;
          run(() => doc.updateNode(node.id, { slot: next === fallback ? null : next }));
        }}
      >
        {slots.map((s) => (
          <option key={s} value={s}>
            {s === fallback ? `${s} (default)` : s}
          </option>
        ))}
      </select>
    </Row>
  );
}
