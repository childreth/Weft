import { useEffect, useState } from 'react';
import { storybookSlots, type SceneNode, type StorybookArgType, type StorybookArgValue } from '@weft/core';
import { useChildren } from '../editor/editor';
import {
  fetchStoryMeta,
  refreshStorybookSnapshot,
  setStorybookLive,
  switchStorybookStory,
  updateStorybookArgs,
  useStorybookCatalog,
  useStorybookMeta,
  useStorybookUrl,
} from '../editor/storybook';
import { CommitInput, Row, Section } from './controls';

/**
 * Inspector section for a Storybook component layer: mirrors `InstancePropsSection`
 * with a story variant switcher, auto-generated `argTypes` controls, reset, and snapshot refresh.
 */
export function StorybookPropsSection({ node }: { node: SceneNode }) {
  const sb = node.storybook!;
  const childIds = useChildren(node.id);
  const slots = storybookSlots(sb);
  const url = useStorybookUrl();
  const catalog = useStorybookCatalog();
  const meta = useStorybookMeta(url, sb.storyId);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    if (url) void fetchStoryMeta(url, sb.storyId);
  }, [url, sb.storyId]);

  // Sibling stories belonging to the same component title (e.g. Button / Primary, Secondary, Danger).
  const currentEntry = catalog.stories.find((s) => s.id === sb.storyId);
  const groupTitle = currentEntry?.title ?? sb.title;
  const variants = groupTitle ? catalog.stories.filter((s) => s.title === groupTitle) : [];

  const argTypes: StorybookArgType[] = meta?.argTypes ?? [];
  // Also show any stored arg that wasn't in argTypes (e.g. offline document).
  const extraKeys = Object.keys(sb.args).filter((k) => !argTypes.some((a) => a.name === k));
  const allControls: StorybookArgType[] = [
    ...argTypes,
    ...extraKeys.map((name): StorybookArgType => {
      const v = sb.args[name];
      return {
        name,
        control: typeof v === 'boolean' ? 'boolean' : typeof v === 'number' ? 'number' : 'text',
        defaultValue: v,
      };
    }),
  ];

  const onRefresh = async () => {
    setRefreshing(true);
    try {
      await refreshStorybookSnapshot(node.id);
    } finally {
      setRefreshing(false);
    }
  };

  const resetAll = () => {
    if (!meta?.initialArgs) return;
    const clear: Record<string, StorybookArgValue | null> = {};
    for (const k of Object.keys(sb.args)) clear[k] = meta.initialArgs[k] ?? null;
    for (const [k, v] of Object.entries(meta.initialArgs)) clear[k] = v;
    updateStorybookArgs(node.id, clear);
  };

  return (
    <Section title="Storybook" testId="storybook-props">
      <div className="gf-component-summary">
        <span className="gf-component-badge is-storybook">SB</span>
        <span className="gf-component-name" title={sb.storyId}>
          {sb.title ?? sb.storyId}
        </span>
      </div>

      {variants.length > 1 && (
        <Row label="Story">
          <select
            className="gf-input"
            aria-label="Storybook story"
            value={sb.storyId}
            onChange={(e) => {
              const chosen = variants.find((s) => s.id === e.target.value);
              if (chosen) void switchStorybookStory(node.id, chosen);
            }}
          >
            {variants.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </Row>
      )}

      {!url && <p className="gf-note">Connect a Storybook URL in the Components tab to edit live props and refresh snapshots.</p>}
      {url && meta?.status === 'loading' && allControls.length === 0 && <p className="gf-note">Loading props from Storybook…</p>}
      {url && meta?.status === 'error' && allControls.length === 0 && <p className="gf-note">{meta.error ?? 'Could not load props'}</p>}

      {allControls.map((arg) => {
        const value = sb.args[arg.name] ?? arg.defaultValue ?? '';
        const isOverridden = arg.name in sb.args && sb.args[arg.name] !== arg.defaultValue;
        const setArg = (next: StorybookArgValue | null) => updateStorybookArgs(node.id, { [arg.name]: next });

        return (
          <Row key={arg.name} label={arg.name}>
            <div className="gf-prop-value">
              {arg.control === 'boolean' ? (
                <label className="gf-sb-check">
                  <input
                    type="checkbox"
                    aria-label={arg.name}
                    checked={Boolean(value)}
                    onChange={(e) => setArg(e.target.checked)}
                  />
                  <span>{Boolean(value) ? 'true' : 'false'}</span>
                </label>
              ) : arg.control === 'select' && arg.options?.length ? (
                <select
                  className="gf-input"
                  aria-label={arg.name}
                  value={String(value)}
                  onChange={(e) => {
                    const raw = e.target.value;
                    const match = arg.options!.find((o) => String(o) === raw);
                    setArg(match ?? raw);
                  }}
                >
                  {arg.options.map((opt) => (
                    <option key={String(opt)} value={String(opt)}>
                      {String(opt)}
                    </option>
                  ))}
                </select>
              ) : arg.control === 'number' ? (
                <CommitInput
                  label={arg.name}
                  numeric
                  value={value === null ? '' : String(value)}
                  onCommit={(v) => {
                    const n = Number(v);
                    if (Number.isFinite(n)) setArg(n);
                  }}
                />
              ) : arg.control === 'color' ? (
                <div className="gf-sb-color">
                  <input
                    type="color"
                    aria-label={`${arg.name} color`}
                    value={typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : '#4f46e5'}
                    onChange={(e) => setArg(e.target.value)}
                  />
                  <CommitInput label={arg.name} value={String(value)} onCommit={(v) => setArg(v)} />
                </div>
              ) : (
                <CommitInput label={arg.name} value={value === null ? '' : String(value)} onCommit={(v) => setArg(v)} />
              )}
              {isOverridden && (
                <button
                  type="button"
                  className="gf-x"
                  title={`Reset ${arg.name} to default`}
                  aria-label={`Reset ${arg.name}`}
                  onClick={() => setArg(arg.defaultValue ?? null)}
                >
                  ↺
                </button>
              )}
            </div>
          </Row>
        );
      })}

      {slots.length > 0 && (
        <Row label="Slots">
          <div className="gf-sb-slots" data-testid="storybook-slots" title="Drop or insert Weft layers inside this Storybook component to fill its slots">
            {slots.map((s) => (
              <span key={s} className="gf-sb-slot-pill">
                ⊞ {s}
              </span>
            ))}
          </div>
        </Row>
      )}

      <Row label="Interact">
        <label
          className="gf-sb-check"
          title="Use live Storybook iframe in Interact mode for JS-driven menus, dialogs, or framework state (otherwise renders directly in Shadow DOM)"
        >
          <input
            type="checkbox"
            aria-label="Live JS iframe"
            checked={Boolean(sb.live)}
            onChange={(e) => setStorybookLive(node.id, e.target.checked)}
          />
          <span>Live JS iframe</span>
        </label>
      </Row>
      {sb.live && childIds.length > 0 && (
        <p className="gf-note">Slotted Weft layers stay in Shadow DOM during Interact mode so your children remain visible.</p>
      )}

      <div className="gf-presets">
        {url && (
          <button type="button" className="gf-input gf-preset" disabled={refreshing} onClick={() => void onRefresh()}>
            {refreshing ? 'Refreshing…' : 'Refresh'}
          </button>
        )}
        {meta && Object.keys(sb.args).length > 0 && (
          <button type="button" className="gf-input gf-preset" onClick={resetAll}>
            Reset props
          </button>
        )}
      </div>
    </Section>
  );
}
