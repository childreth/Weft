import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ARTBOARD_RESET_CSS, TILT_CSS, compileBreakpointCSS, compileStateCSS, compileTokensCSS, expandTree, flattenTree, type SceneNode, type TokenSet } from '@weft/core';
import { scene, useNode, useOverrideVersion } from '../editor/editor';
import { useEditor } from '../editor/store';
import { installBehaviors } from './behaviors';
import { startInteracting } from './interact';
import { getDocTokens, subscribeTokens, useDocTokens } from '../editor/fonts';
import { NodeView } from './NodeView';

// color-scheme: the editor's own (dark) would inherit into artboards and restyle default controls, unlike an exported page.
// Text that sets no size or line height takes the browser's, as on an exported page, not the editor's own 12px.
// contain: layout style paint isolates mutations and style/paint invalidation within each artboard (:host already clips via overflow: hidden).
const ARTBOARD_BASE_CSS = `
:host { display: block; width: 100%; height: 100%; overflow: hidden; user-select: none; container: artboard / inline-size; color-scheme: normal; contain: layout style paint; }
:host { font-size: medium; line-height: normal; }
:host > * { --gf-zoom: 1; }
:host([data-interact]) { user-select: auto; }
:host([data-interact][data-tilt-root]) { overflow: visible; contain: none; }
/* Popovers and dialogs open inside the artboard (layout containment makes the host their containing block), not in the browser's top layer. */
[data-gf-open] { display: block; z-index: 1000; }
dialog[data-gf-open] { position: fixed; inset: 0; max-width: calc(100% - 2em); max-height: calc(100% - 2em); overflow: auto; }
dialog[data-gf-open='modal'], [popover][data-gf-open='modal'] { box-shadow: 0 0 0 100vmax rgb(0 0 0 / 0.4); }
${ARTBOARD_RESET_CSS}
${TILT_CSS}
[contenteditable] { user-select: text; cursor: text; outline: none; min-height: 1lh; min-width: 1ch; }
`;

function compileArtboardTokens(tokens: TokenSet): string {
  return `${compileTokensCSS(tokens, ':host', (mode) => `[data-theme="${mode}"]`)}\n${ARTBOARD_BASE_CSS}`;
}

/**
 * One constructed CSSStyleSheet shared by every artboard shadow root via
 * `adoptedStyleSheets`: avoids duplicating and re-parsing token CSS per artboard.
 */
const supportsAdoptedSheets =
  typeof CSSStyleSheet === 'function' &&
  'replaceSync' in CSSStyleSheet.prototype &&
  typeof ShadowRoot === 'function' &&
  'adoptedStyleSheets' in ShadowRoot.prototype;

let sharedTokenSheet: CSSStyleSheet | null = null;
let sharedTokenSubscribed = false;

function getSharedTokenSheet(): CSSStyleSheet | null {
  if (!supportsAdoptedSheets) return null;
  if (!sharedTokenSheet) {
    sharedTokenSheet = new CSSStyleSheet();
    sharedTokenSheet.replaceSync(compileArtboardTokens(getDocTokens()));
  }
  if (!sharedTokenSubscribed) {
    sharedTokenSubscribed = true;
    subscribeTokens(() => {
      sharedTokenSheet?.replaceSync(compileArtboardTokens(getDocTokens()));
    });
  }
  return sharedTokenSheet;
}

/** Fallback `<style>` when constructable stylesheets are unavailable. */
function FallbackArtboardStyles() {
  const tokens = useDocTokens();
  const css = useMemo(() => compileArtboardTokens(tokens), [tokens]);
  return <style>{css}</style>;
}

/** One artboard: a canvas-positioned host with its own shadow root. */
export const Artboard = memo(function Artboard({ id }: { id: string }) {
  const node = useNode(id);
  const hostRef = useRef<HTMLDivElement>(null);
  const [root, setRoot] = useState<ShadowRoot | null>(null);
  const bpSheetRef = useRef<CSSStyleSheet | null>(null);

  const interacting = useEditor((s) => s.interacting.has(id));
  const selected = useEditor((s) => s.selection.includes(id));

  useLayoutEffect(() => {
    const host = hostRef.current!;
    const shadow = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
    const tokenSheet = getSharedTokenSheet();
    if (tokenSheet) {
      if (!bpSheetRef.current) bpSheetRef.current = new CSSStyleSheet();
      shadow.adoptedStyleSheets = [tokenSheet, bpSheetRef.current];
    }
    setRoot(shadow);
  }, []);

  // Links, forms, popovers and dialogs: see installBehaviors.
  useLayoutEffect(() => (root ? installBehaviors(root, id) : undefined), [root, id]);

  // Turning interact off puts the page back as the document has it (inputs, open details, scroll).
  const [epoch, setEpoch] = useState(0);
  const wasInteracting = useRef(interacting);
  useLayoutEffect(() => {
    if (wasInteracting.current && !interacting) setEpoch((n) => n + 1);
    wasInteracting.current = interacting;
  }, [interacting]);

  if (!node?.frame) return null;
  const { x, y, width, height, heightMode } = node.frame;
  const hug = heightMode === 'hug';
  return (
    <div
      className="gf-artboard"
      style={{ left: x, top: y, width, height: hug ? undefined : height }}
      data-artboard-id={id}
      data-height-mode={hug ? 'hug' : 'fixed'}
      data-interact={interacting || undefined}
    >
      <div className="gf-artboard-label" data-artboard-label={id}>
        {node.name}
      </div>
      <button
        type="button"
        className="gf-artboard-interact"
        data-artboard-chrome=""
        data-show={selected || interacting || undefined}
        data-testid={`interact-${id}`}
        aria-pressed={interacting}
        title={interacting ? 'Stop interacting to edit this artboard' : 'Interact: use this artboard like a web page (hover, inputs, scrolling, links)'}
        onClick={() => (interacting ? useEditor.getState().setInteracting(id, false) : startInteracting(id))}
      >
        {interacting ? 'Interacting' : 'Interact'}
      </button>
      <div
        className="gf-artboard-host"
        ref={hostRef}
        data-testid={`artboard-${id}`}
        data-interact={interacting || undefined}
        data-tilt-root={node.attributes['data-tilt'] !== undefined || undefined}
      />
      {!hug && root && <ClipMarker root={root} />}
      {root &&
        createPortal(
          <>
            {!supportsAdoptedSheets && <FallbackArtboardStyles />}
            <BreakpointStyles rootId={id} sheet={bpSheetRef.current} />
            <NodeView key={epoch} id={id} isRoot />
          </>,
          root,
        )}
    </div>
  );
});

/**
 * Marks a fixed-height artboard whose content is clipped at the bottom edge.
 * Content can change size without a document change (fonts, images), so it
 * watches the root and its children rather than the scene.
 */
function ClipMarker({ root }: { root: ShadowRoot }) {
  const [clipped, setClipped] = useState(false);
  useLayoutEffect(() => {
    let el: Element | null = null;
    const observed = new Set<Element>();
    let raf = 0;

    const checkNow = () => {
      raf = 0;
      if (!el) return setClipped(false);
      setClipped(el.scrollHeight > el.clientHeight + 1);
    };
    const scheduleCheck = () => {
      if (!raf) raf = requestAnimationFrame(checkNow);
    };

    const resize = new ResizeObserver(scheduleCheck);
    const syncObserved = () => {
      const nextEl = [...root.children].find((c) => c.tagName !== 'STYLE') ?? null;
      if (nextEl !== el) {
        resize.disconnect();
        observed.clear();
        el = nextEl;
        if (el) {
          resize.observe(el);
          observed.add(el);
        }
      }
      if (el) {
        const nextChildren = new Set<Element>(el.children);
        for (const prev of observed) {
          if (prev !== el && !nextChildren.has(prev)) {
            resize.unobserve(prev);
            observed.delete(prev);
          }
        }
        for (const child of nextChildren) {
          if (!observed.has(child)) {
            resize.observe(child);
            observed.add(child);
          }
        }
      }
    };

    const mutations = new MutationObserver(() => {
      syncObserved();
      scheduleCheck();
    });
    mutations.observe(root, { childList: true, subtree: true, characterData: true });
    syncObserved();
    checkNow();
    return () => {
      if (raf) cancelAnimationFrame(raf);
      resize.disconnect();
      mutations.disconnect();
    };
  }, [root]);
  return clipped ? <div className="gf-artboard-clipped" data-testid="artboard-clipped" title="Content is clipped: set height to Hug to fit it" /> : null;
}

/**
 * Breakpoint and state overrides for one artboard. Breakpoints key off the
 * artboard's own width (a container query), so resizing an artboard previews
 * them. Real states (:hover…) apply only in interact mode, so editing doesn't
 * flicker through them; the Inspector's Preview forces one on a layer.
 */
const BreakpointStyles = memo(function BreakpointStyles({ rootId, sheet }: { rootId: string; sheet: CSSStyleSheet | null }) {
  const version = useOverrideVersion(rootId);
  const css = useMemo(() => {
    // As drawn: an instance's layers take their rules from its component, which may be on another artboard.
    const tree = expandTree(rootId, { node: (id) => scene.nodes.get(id), children: (id) => scene.children(id) });
    const subtree: SceneNode[] = tree ? flattenTree(tree) : [];
    return [
      compileBreakpointCSS(subtree, (condition) => `@container artboard (${condition})`),
      compileStateCSS(subtree, { scope: ':host([data-interact])', preview: (state) => `[data-gf-preview="${state}"]` }),
    ]
      .filter(Boolean)
      .join('\n');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rootId, version]);

  const lastCss = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!sheet || css === lastCss.current) return;
    lastCss.current = css;
    sheet.replaceSync(css);
  }, [sheet, css]);

  if (sheet) return null;
  return css ? <style data-breakpoints>{css}</style> : null;
});
