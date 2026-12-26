import { compileBreakpointCSS, compileStateCSS, GridError, type GridDocument } from './document';
import { TILT_CSS, TILT_EXPORT_SCRIPT } from './behaviors';
import { ARTBOARD_RESET_CSS } from './defaults';
import { VOID_TAGS, type SceneTree } from './schema';
import { defaultSlotName, flattenTree } from './components';
import { compileTokensCSS, type TokenSet } from './tokens';
import { googleFontsCSSUrl } from './fonts';
import { assetName, loadableSrc } from './assets';
import { canBreakLines, compileStyleClasses, keepsWhiteSpace, type StyleClasses } from './style-classes';
import { sanitizeStorybookCss, sanitizeStorybookHtml, storybookPageCss, storybookSlots } from './storybook';

/**
 * Standalone HTML for one artboard: the same tokens, reset, styles and
 * breakpoint rules the canvas renders, with breakpoints as `@media` queries
 * (the page is as wide as the artboard). Two forms that must draw the same:
 * with `classes`, the page people and agents export; without, the one the
 * server screenshots, measures and tests, which finds layers by `data-gf-id`.
 */

const escapeText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttr = (s: string) => escapeText(s).replace(/"/g, '&quot;');
const kebab = (prop: string) => prop.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

function styleAttr(node: SceneTree, isRoot: boolean): string {
  const styles: Record<string, string> = { ...node.styles };
  if (isRoot) {
    styles.width = '100%';
    styles.height = '100%';
  }
  if (node.hidden) styles.display = 'none';
  const css = Object.entries(styles)
    .map(([prop, value]) => `${kebab(prop)}: ${value}`)
    .join('; ');
  return css ? ` style="${escapeAttr(css)}"` : '';
}

type AssetUrl = (name: string) => string | undefined;

interface RenderContext {
  assetUrl: AssetUrl;
  /** Set when styles go in a stylesheet; layers then carry a class instead of their id and inline styles. */
  classes?: StyleClasses;
  /** Some layer on the page keeps white space, so only flex and grid layers may break lines. */
  preserved?: boolean;
}

function renderNode(node: SceneTree, isRoot: boolean, ctx: RenderContext, slotAttr?: string, depth = 0): string {
  const { assetUrl, classes } = ctx;
  const attributes: Record<string, string> = { ...node.attributes };
  if (attributes.src !== undefined) {
    // Asset refs become the caller's URLs; sources nothing may load (old remote URLs) are dropped.
    const name = assetName(attributes.src);
    const src = name ? assetUrl(name) : loadableSrc(attributes.src);
    if (src === undefined) delete attributes.src;
    else attributes.src = src;
  }
  const attrs = Object.entries(attributes)
    .map(([name, value]) => ` ${name}="${escapeAttr(value)}"`)
    .join('');
  const theme = node.theme ? ` data-theme="${escapeAttr(node.theme)}"` : '';
  const slotPart = slotAttr ? ` slot="${escapeAttr(slotAttr)}"` : '';
  // A layer drawn for an instance has no id of its own; its override rules find it by the component layer it comes from.
  const mark = node.source !== undefined ? `data-gf-src="${escapeAttr(node.source)}"` : `data-gf-id="${escapeAttr(node.id)}"`;
  const className = classes?.classOf(node);
  const open = classes
    ? `<${node.tag}${className ? ` class="${className}"` : ''}${slotPart}${theme}${attrs}>`
    : `<${node.tag} ${mark}${slotPart}${theme}${attrs}${styleAttr(node, isRoot)}>`;
  if (VOID_TAGS.has(node.tag)) return open;
  if (node.storybook) {
    const snap = node.storybook.snapshot;
    const snapName = snap ? assetName(snap.src) : null;
    const snapUrl = snapName ? assetUrl(snapName) : undefined;
    const label = escapeAttr(node.storybook.title ?? node.name ?? node.storybook.storyId);
    if (snap?.html && snap?.css) {
      const wantsFill =
        Boolean(node.styles.width?.trim()) ||
        node.styles.alignSelf === 'stretch' ||
        node.styles.flex === '1' ||
        node.styles.flexGrow === '1';
      const fillCss = wantsFill
        ? '\n.weft-sb-root > * { width: 100% !important; max-width: 100% !important; box-sizing: border-box !important; }\n.weft-sb-root > * > input, .weft-sb-root > * > button, .weft-sb-root > * > select, .weft-sb-root > * > textarea { width: 100% !important; max-width: 100% !important; }'
        : '';
      const cleanCss = sanitizeStorybookCss(snap.css) + fillCss;
      const cleanHtml = sanitizeStorybookHtml(snap.html);
      const slots = storybookSlots(node.storybook);
      const defaultSlot = defaultSlotName(slots);
      const slotted =
        slots.length > 0
          ? node.children
              .map((c) => {
                const target = c.slot && slots.includes(c.slot) ? c.slot : defaultSlot;
                const childSlotAttr = target && target !== 'children' ? target : undefined;
                return renderNode(c, false, ctx, childSlotAttr, depth);
              })
              .join('')
          : '';
      return `${open}<template shadowrootmode="open"><style>${cleanCss}</style><div class="weft-sb-root">${cleanHtml}</div></template>${slotted}</${node.tag}>`;
    }
    if (snap && snapUrl) {
      const imgW = `${snap.width}px`;
      const imgH = node.styles.height ? '100%' : `${snap.height}px`;
      return `${open}<img src="${escapeAttr(snapUrl)}" alt="${label}" width="${snap.width}" height="${snap.height}" style="display: block; width: ${imgW}; max-width: 100%; height: ${imgH}; object-fit: contain;"></${node.tag}>`;
    }
    const w = snap?.width ?? 160;
    const h = snap?.height ?? 44;
    return `${open}<div style="display:flex;align-items:center;justify-content:center;width:${w}px;height:${h}px;border:1px dashed #64748b;border-radius:6px;font:12px/1.2 sans-serif;color:#64748b;padding:4px 8px;box-sizing:border-box;">${escapeText(node.storybook.title ?? node.storybook.storyId)}</div></${node.tag}>`;
  }
  if (classes && node.type !== 'text' && canBreakLines(node, Boolean(ctx.preserved))) {
    const pad = '  '.repeat(depth + 1);
    const lines = node.children.map((c) => `${pad}${renderNode(c, false, ctx, undefined, depth + 1)}\n`);
    return `${open}\n${lines.join('')}${'  '.repeat(depth)}</${node.tag}>`;
  }
  const inner = node.type === 'text' ? escapeText(node.text ?? '') : node.children.map((c) => renderNode(c, false, ctx, undefined, depth)).join('');
  return `${open}${inner}</${node.tag}>`;
}

export interface ArtboardHTMLOptions {
  /** Styles as shared, named classes in the page's `<style>`, without the editor's layer ids: the page to hand to someone. */
  classes?: boolean;
  tokens?: TokenSet;
  /** Render at this width instead of the artboard's (e.g. 390 to preview mobile). */
  width?: number;
  title?: string;
  /** Stylesheet for the document's fonts; defaults to Google Fonts, null for none. */
  fontCSSUrl?: string | null;
  /**
   * Where an image's file is, by asset name (`<sha256>.<ext>`): a data URI for
   * a single-file export, a routed URL for screenshots. Defaults to
   * `assets/<name>`, beside the page. Undefined leaves the image out.
   */
  assetUrl?: (name: string) => string | undefined;
  /** Optional browser runtime module URL for `<weft-3d>` layers (injected only when the artboard contains one). */
  runtimeUrl?: string;
  /** Font rules of the stylesheets Storybook components import, by URL (`loadStorybookFonts`); without them those fonts are left out. */
  storybookFonts?: ReadonlyMap<string, string>;
}

/** Document-level CSS of the Storybook components an artboard draws. */
export function storybookGlobals(doc: GridDocument, artboardId: string): (string | undefined)[] {
  return flattenTree(doc.getExpandedTree(artboardId)).map((n) => n.storybook?.snapshot?.globalCss);
}

export function exportArtboardHTML(doc: GridDocument, artboardId: string, options: ArtboardHTMLOptions = {}): string {
  // As drawn: instances are their components' layers here, since the page has no components.
  const tree = doc.getExpandedTree(artboardId);
  if (!tree.frame) throw new GridError(`Node ${artboardId} is not an artboard`);
  const width = options.width ?? tree.frame.width;
  const height = tree.frame.heightMode === 'hug' ? 'auto' : `${tree.frame.height}px`;
  const fontCSS = options.fontCSSUrl === undefined ? googleFontsCSSUrl(doc.getFonts()) : options.fontCSSUrl;
  const fontLink = fontCSS ? `\n<link rel="stylesheet" href="${escapeAttr(fontCSS)}">` : '';
  const subtree = flattenTree(tree);
  const has3D = subtree.some((n) => n.tag === 'weft-3d');
  const hasTilt = subtree.some((n) => n.attributes['data-tilt'] !== undefined);
  const rootTilt = tree.attributes['data-tilt'] !== undefined;
  const runtimeScript = has3D && options.runtimeUrl ? `\n<script type="module" src="${escapeAttr(options.runtimeUrl)}"></script>` : '';
  const tiltScript = hasTilt ? `\n<script>${TILT_EXPORT_SCRIPT}</script>` : '';
  // Only the themes this artboard uses; each one declares every token.
  const set = doc.tokenSet(options.tokens);
  const used = new Set(subtree.flatMap((n) => n.theme ?? []));
  const modes = Object.fromEntries(Object.entries(set.modes ?? {}).filter(([name]) => used.has(name)));
  const classes = options.classes ? compileStyleClasses(tree, ['weft-artboard', 'weft-sb-root']) : undefined;
  const css = [
    storybookPageCss(subtree.map((n) => n.storybook?.snapshot?.globalCss), options.storybookFonts),
    compileTokensCSS({ ...set, modes }, ':root', (mode) => `[data-theme="${mode}"]`),
    'html, body { margin: 0; }',
    ARTBOARD_RESET_CSS.trim(),
    has3D ? 'weft-3d { display: block; position: relative; }' : '',
    hasTilt ? TILT_CSS : '',
    `.weft-artboard { width: ${width}px; height: ${height}; overflow: ${rootTilt ? 'visible' : 'hidden'}; }`,
    ...(classes ? [classes.css] : [compileBreakpointCSS(subtree), compileStateCSS(subtree)]),
  ]
    .filter(Boolean)
    .join('\n');
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeText(options.title ?? tree.name)}</title>${fontLink}
<style>
${css}
</style>
</head>
<body>
<div class="weft-artboard">${classes ? '\n' : ''}${renderNode(tree, true, { assetUrl: options.assetUrl ?? ((name) => `assets/${name}`), classes, preserved: keepsWhiteSpace(tree) })}${classes ? '\n' : ''}</div>${runtimeScript}${tiltScript}
</body>
</html>
`;
}
