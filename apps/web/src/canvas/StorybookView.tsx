import { createElement, type CSSProperties } from 'react';
import { encodeStorybookArgs, normalizeStorybookUrl, type SceneNode } from '@weft/core';
import { HTTP_URL, displaySrc } from '../editor/assets';
import { scene } from '../editor/editor';
import { useEditor } from '../editor/store';
import { useStorybookUrl } from '../editor/storybook';

/** Extra transparent gutter around Interact-mode iframes so focus rings, outlines, and drop shadows aren't clipped. */
const INTERACT_BLEED = 8;

/** Encodes a Storybook base URL into a URL-safe base64 path segment for `/storybook/embed/<base>/iframe.html`. */
function toBase64Url(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Walks `node.parentId` up to its enclosing artboard id. */
function artboardIdOf(node: SceneNode): string {
  let cur: SceneNode | undefined = node;
  while (cur?.parentId) cur = scene.nodes.get(cur.parentId);
  return cur?.id ?? node.id;
}

/**
 * Renders a Storybook component layer on the Weft canvas:
 * - Edit mode (or offline): crisp 2× cached transparent PNG snapshot (`asset:<sha256>.png`)
 *   at exact intrinsic CSS size (fast pan/zoom, zero CSS leakage, works without Storybook running).
 * - Interact mode (when Storybook is connected): live `<iframe src="<url>/iframe.html?...">`
 *   so real clicks, hovers, dropdowns, and framework state run 1:1.
 */
export function StorybookView({ node, props }: { node: SceneNode; props: Record<string, unknown> }) {
  const sb = node.storybook!;
  const storybookUrl = useStorybookUrl();
  const artboardId = artboardIdOf(node);
  const interacting = useEditor((s) => s.interacting.has(artboardId));

  const snap = sb.snapshot;
  const hasExplicitWidth = Boolean(node.styles.width);
  const hasExplicitHeight = Boolean(node.styles.height);
  const baseStyle = (props.style as CSSProperties | undefined) ?? {};
  const wrapperStyle: CSSProperties = {
    display: baseStyle.display ?? 'inline-block',
    ...baseStyle,
    ...(!hasExplicitWidth && snap ? { width: `${snap.width}px` } : {}),
    ...(!hasExplicitHeight && snap ? { height: `${snap.height}px` } : {}),
  };

  const mergedProps: Record<string, unknown> = {
    ...props,
    'data-storybook-story': sb.storyId,
    style: wrapperStyle,
  };

  if (interacting && storybookUrl) {
    const rawW = node.styles.width?.trim();
    const fillWidth =
      Boolean(rawW) || node.styles.alignSelf === 'stretch' || node.styles.flex === '1' || node.styles.flexGrow === '1';
    const encodedBase = toBase64Url(normalizeStorybookUrl(storybookUrl));
    const qs = new URLSearchParams({ id: sb.storyId, viewMode: 'story', weft_bleed: String(INTERACT_BLEED) });
    if (fillWidth) qs.set('weft_fill', '1');
    const encodedArgs = encodeStorybookArgs(sb.args);
    const src = `${HTTP_URL}/storybook/embed/${encodedBase}/iframe.html?${qs.toString()}${encodedArgs ? `&args=${encodedArgs}` : ''}`;
    const interactWrapperStyle: CSSProperties = {
      ...wrapperStyle,
      position: baseStyle.position ?? 'relative',
      ...(!hasExplicitWidth && !snap ? { width: '180px' } : {}),
      ...(!hasExplicitHeight && !snap ? { height: '44px' } : {}),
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
