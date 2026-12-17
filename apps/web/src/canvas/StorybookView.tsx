import { createElement, useEffect, useLayoutEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import {
  encodeStorybookArgs,
  mergeStorybookGlobalCss,
  normalizeStorybookUrl,
  sanitizeStorybookCss,
  sanitizeStorybookHtml,
  type SceneNode,
} from '@weft/core';
import { HTTP_URL, displaySrc } from '../editor/assets';
import { scene } from '../editor/editor';
import { useEditor } from '../editor/store';
import { useStorybookUrl } from '../editor/storybook';

/** Extra transparent gutter around Live-JS iframes so focus rings, outlines, and drop shadows aren't clipped. */
const INTERACT_BLEED = 8;

/** Deduplicated document-level `<style>` for Storybook `@import`, `@font-face`, and `@property` rules. */
const hoistedGlobalChunks = new Set<string>();
function hoistStorybookGlobalCss(globalCss: string | undefined): void {
  if (!globalCss || hoistedGlobalChunks.has(globalCss)) return;
  hoistedGlobalChunks.add(globalCss);
  let el = document.getElementById('weft-storybook-globals') as HTMLStyleElement | null;
  if (!el) {
    el = document.createElement('style');
    el.id = 'weft-storybook-globals';
    document.head.appendChild(el);
  }
  el.textContent = mergeStorybookGlobalCss(hoistedGlobalChunks);
}

/** Encodes a Storybook base URL into a URL-safe base64 path segment for `/storybook/embed/<base>/iframe.html`. */
function toBase64Url(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Walks `node.parentId` up to its enclosing artboard id. */
function artboardIdOf(node: SceneNode): string {
  let cur: SceneNode | undefined = node;
  while (cur?.parentId) cur = scene.nodes.get(cur.parentId);
  return cur?.id ?? node.id;
}

const SHADOW_FILL_CSS = [
  '.weft-sb-root > * { width: 100% !important; max-width: 100% !important; box-sizing: border-box !important; }',
  '.weft-sb-root > * > input, .weft-sb-root > * > button, .weft-sb-root > * > select, .weft-sb-root > * > textarea { width: 100% !important; max-width: 100% !important; }',
].join('\n');

const SHADOW_EDIT_GUARD_CSS =
  '.weft-sb-root { pointer-events: none !important; user-select: none !important; }\n::slotted(*) { pointer-events: auto !important; }';

/** Sets sanitized HTML while hydrating nested `<template shadowrootmode="open">` (for Web Components like Carbon/Shoelace). */
function setDeclarativeHtml(container: HTMLElement, html: string): void {
  const unsafe = container as HTMLElement & { setHTMLUnsafe?: (s: string) => void };
  if (typeof unsafe.setHTMLUnsafe === 'function') {
    unsafe.setHTMLUnsafe(html);
    return;
  }
  container.innerHTML = html;
  const hydrate = (root: ParentNode) => {
    for (const tmpl of Array.from(root.querySelectorAll<HTMLTemplateElement>('template[shadowrootmode]'))) {
      const mode = tmpl.getAttribute('shadowrootmode');
      const parent = tmpl.parentElement;
      if (!parent || (mode !== 'open' && mode !== 'closed')) continue;
      const sr = parent.shadowRoot ?? parent.attachShadow({ mode });
      sr.appendChild(tmpl.content.cloneNode(true));
      tmpl.remove();
      hydrate(sr);
    }
  };
  hydrate(container);
}

/**
 * Renders a Storybook component's extracted HTML + CSS inside an isolated Shadow Root:
 * - Zero iframes, crisp vector text at any zoom, unclipped focus rings & shadows, real Tab order.
 * - Preserves live form input values across Edit ↔ Interact toggles by only rewriting DOM when `html` changes.
 */
function StorybookShadowHost({
  html,
  css,
  globalCss,
  fillWidth,
  interacting,
  hasExplicitHeight,
  children,
}: {
  html: string;
  css: string;
  globalCss?: string;
  fillWidth: boolean;
  interacting: boolean;
  hasExplicitHeight: boolean;
  children?: ReactNode;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const lastHtmlRef = useRef<string | null>(null);

  useEffect(() => {
    hoistStorybookGlobalCss(globalCss);
  }, [globalCss]);

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const sr = host.shadowRoot ?? host.attachShadow({ mode: 'open' });

    let styleEl = sr.querySelector('style[data-weft-sb]') as HTMLStyleElement | null;
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.setAttribute('data-weft-sb', '1');
      sr.appendChild(styleEl);
    }
    const parts = [sanitizeStorybookCss(css)];
    if (fillWidth) parts.push(SHADOW_FILL_CSS);
    if (!interacting) parts.push(SHADOW_EDIT_GUARD_CSS);
    styleEl.textContent = parts.join('\n');

    let rootEl = sr.querySelector('.weft-sb-root') as HTMLDivElement | null;
    if (!rootEl) {
      rootEl = document.createElement('div');
      rootEl.className = 'weft-sb-root';
      sr.appendChild(rootEl);
    }
    if (lastHtmlRef.current !== html) {
      setDeclarativeHtml(rootEl, sanitizeStorybookHtml(html));
      lastHtmlRef.current = html;
    }
  }, [html, css, fillWidth, interacting]);

  return (
    <div
      ref={hostRef}
      className="weft-sb-host"
      style={{
        display: 'block',
        width: '100%',
        height: hasExplicitHeight ? '100%' : 'auto',
      }}
    >
      {children}
    </div>
  );
}

/**
 * Renders a Storybook component layer on the Weft canvas:
 * - Default (HTML+CSS snapshot): isolated Shadow DOM in BOTH Edit and Interact modes — zero iframes,
 *   crisp vectors at any zoom, real inputs/hover/focus rings, and offline-safe.
 * - Opt-in `storybook.live` (or legacy PNG-only snapshot) in Interact mode: live same-origin
 *   `/storybook/embed/<base>/iframe.html` viewport for JS-stateful widgets (menus, dialogs, state).
 * - Fallback when only PNG snapshot is available: crisp 2× cached transparent PNG.
 */
export function StorybookView({
  node,
  props,
  hasSlottedChildren = false,
  children,
}: {
  node: SceneNode;
  props: Record<string, unknown>;
  hasSlottedChildren?: boolean;
  children?: ReactNode;
}) {
  const sb = node.storybook!;
  const storybookUrl = useStorybookUrl();
  const artboardId = artboardIdOf(node);
  const interacting = useEditor((s) => s.interacting.has(artboardId));

  const snap = sb.snapshot;
  const hasShadow = Boolean(snap?.html && snap?.css);
  const hasExplicitWidth = Boolean(node.styles.width);
  const hasExplicitHeight = Boolean(node.styles.height);
  const rawW = node.styles.width?.trim();
  const fillWidth =
    Boolean(rawW) || node.styles.alignSelf === 'stretch' || node.styles.flex === '1' || node.styles.flexGrow === '1';

  const baseStyle = (props.style as CSSProperties | undefined) ?? {};
  const wrapperStyle: CSSProperties = {
    display: baseStyle.display ?? 'inline-block',
    ...baseStyle,
    ...(!hasExplicitWidth && snap ? { width: `${snap.width}px` } : {}),
    ...(!hasExplicitHeight && snap && !hasShadow ? { height: `${snap.height}px` } : {}),
  };

  const mergedProps: Record<string, unknown> = {
    ...props,
    'data-storybook-story': sb.storyId,
    style: wrapperStyle,
  };

  // Live JS iframe when explicitly opted in (`sb.live`) or for legacy PNG-only snapshots without Shadow DOM.
  // When slotted Weft children are present, stay in Shadow DOM so the real Weft layers remain projected inside the slots.
  if (interacting && storybookUrl && !hasSlottedChildren && (sb.live || !hasShadow)) {
    const encodedBase = toBase64Url(normalizeStorybookUrl(storybookUrl));
    const qs = new URLSearchParams({ id: sb.storyId, viewMode: 'story', weft_bleed: String(INTERACT_BLEED) });
    if (fillWidth) qs.set('weft_fill', '1');
    const encodedArgs = encodeStorybookArgs(sb.args);
    const src = `${HTTP_URL}/storybook/embed/${encodedBase}/iframe.html?${qs.toString()}${encodedArgs ? `&args=${encodedArgs}` : ''}`;
    const interactWrapperStyle: CSSProperties = {
      ...wrapperStyle,
      position: baseStyle.position ?? 'relative',
      ...(!hasExplicitWidth && !snap ? { width: '180px' } : {}),
      ...(!hasExplicitHeight && snap ? { height: `${snap.height}px` } : !hasExplicitHeight ? { height: '44px' } : {}),
    };
    return createElement(
      node.tag,
      { ...mergedProps, style: interactWrapperStyle },
      <iframe
        src={src}
        title={sb.title ?? node.name ?? sb.storyId}
        style={{
          position: 'absolute',
          top: -INTERACT_BLEED,
          left: -INTERACT_BLEED,
          display: 'block',
          border: 0,
          width: `calc(100% + ${INTERACT_BLEED * 2}px)`,
          height: `calc(100% + ${INTERACT_BLEED * 2}px)`,
          background: 'transparent',
          colorScheme: 'normal',
          overflow: 'hidden',
        }}
      />,
    );
  }

  if (hasShadow && snap?.html && snap?.css) {
    return createElement(
      node.tag,
      mergedProps,
      <StorybookShadowHost
        html={snap.html}
        css={snap.css}
        globalCss={snap.globalCss}
        fillWidth={fillWidth}
        interacting={interacting}
        hasExplicitHeight={hasExplicitHeight}
      >
        {children}
      </StorybookShadowHost>,
    );
  }

  if (snap) {
    return createElement(
      node.tag,
      mergedProps,
      <img
        src={displaySrc(snap.src)}
        alt={sb.title ?? node.name ?? sb.storyId}
        width={snap.width}
        height={snap.height}
        draggable={false}
        style={{
          display: 'block',
          width: `${snap.width}px`,
          maxWidth: '100%',
          height: hasExplicitHeight ? '100%' : `${snap.height}px`,
          objectFit: 'contain',
          pointerEvents: 'none',
        }}
      />,
    );
  }

  return createElement(
    node.tag,
    mergedProps,
    <div
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        minWidth: 140,
        minHeight: 40,
        padding: '6px 12px',
        border: '1px dashed rgba(148, 163, 184, 0.7)',
        borderRadius: 6,
        font: '500 12px/1.3 system-ui, sans-serif',
        color: '#94a3b8',
        background: 'rgba(15, 23, 42, 0.06)',
        boxSizing: 'border-box',
      }}
    >
      {sb.title ?? sb.storyId}
    </div>,
  );
}
