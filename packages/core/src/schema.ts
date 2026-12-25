import type { StorybookRef } from './storybook';

export type NodeType = 'frame' | 'text';

export const CONTAINER_TAGS = [
  'div', 'section', 'header', 'footer', 'main', 'nav', 'aside', 'article',
  'form', 'ul', 'ol', 'li', 'button', 'a', 'label', 'dialog', 'figure',
  // Native behavior without scripts: disclosure, popovers (any frame with "popover"), menus.
  'details', 'summary', 'select',
  // Text blocks as containers, for mixed inline styles: an h1 frame holding span text nodes.
  'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'span', 'blockquote', 'figcaption',
  'dl', 'dt', 'dd',
  'table', 'caption', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td',
  // Interactive 3D viewport (Three.js: `.glb` assets and declarative `data-scene` schematics).
  'weft-3d',
] as const;

export const MODEL_TAG = 'weft-3d' as const;
export const isModelTag = (tag: string): tag is typeof MODEL_TAG => tag === MODEL_TAG;

export const TEXT_TAGS = [
  'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'span', 'a', 'button', 'label',
  'li', 'strong', 'em', 'small', 'blockquote', 'figcaption',
  'dt', 'dd', 'caption', 'th', 'td',
  'summary', 'option', 'textarea',
] as const;

export const VOID_TAGS: ReadonlySet<string> = new Set(['input', 'img', 'hr']);

export type SemanticTag =
  | (typeof CONTAINER_TAGS)[number]
  | (typeof TEXT_TAGS)[number]
  | 'input' | 'img' | 'hr'
  | `ds-${string}`;

const CUSTOM_ELEMENT = /^ds-[a-z0-9]+(-[a-z0-9]+)*$/;

export function isValidTag(type: NodeType, tag: string): tag is SemanticTag {
  if (CUSTOM_ELEMENT.test(tag)) return true;
  if (type === 'text') return (TEXT_TAGS as readonly string[]).includes(tag);
  return (CONTAINER_TAGS as readonly string[]).includes(tag) || VOID_TAGS.has(tag);
}

export function tagsFor(type: NodeType): readonly string[] {
  return type === 'text' ? TEXT_TAGS : [...CONTAINER_TAGS, ...VOID_TAGS];
}

export type StyleGroup =
  | 'layout' | 'grid' | 'child' | 'position' | 'size' | 'spacing' | 'fill' | 'border' | 'type' | 'effects' | 'forms';

/** Group names, in the order the Inspector and the skill list them. */
export const STYLE_GROUP_LABELS: Readonly<Record<StyleGroup, string>> = {
  layout: 'Layout',
  grid: 'Grid',
  child: 'Flex & grid child',
  position: 'Position',
  size: 'Size',
  spacing: 'Spacing',
  fill: 'Fill',
  border: 'Border',
  type: 'Type',
  effects: 'Effects',
  forms: 'Forms & tables',
};

export interface StylePropMeta {
  group: StyleGroup;
  /** Token groups (top-level token keys) suggested for this property. */
  tokenGroups?: readonly string[];
  options?: readonly string[];
}

const ALIGN = ['stretch', 'start', 'center', 'end', 'baseline'] as const;
const JUSTIFY = ['start', 'center', 'end', 'space-between', 'space-around', 'space-evenly', 'stretch'] as const;
const SPACE = ['space'] as const;
const COLOR = ['color'] as const;

export const STYLE_PROP_META = {
  display: { group: 'layout', options: ['block', 'flex', 'grid', 'inline-flex', 'inline-grid', 'inline', 'inline-block', '-webkit-box', 'none'] },
  flexDirection: { group: 'layout', options: ['row', 'column', 'row-reverse', 'column-reverse'] },
  flexWrap: { group: 'layout', options: ['nowrap', 'wrap'] },
  alignItems: { group: 'layout', options: ALIGN },
  justifyContent: { group: 'layout', options: JUSTIFY },
  justifyItems: { group: 'layout', options: ['stretch', 'start', 'center', 'end'] },
  alignContent: { group: 'layout', options: ['normal', 'start', 'center', 'end', 'space-between', 'space-around', 'stretch'] },
  placeItems: { group: 'layout' },
  placeContent: { group: 'layout' },
  flexFlow: { group: 'layout' },
  columns: { group: 'layout' },
  columnCount: { group: 'layout' },
  gap: { group: 'layout', tokenGroups: SPACE },
  rowGap: { group: 'layout', tokenGroups: SPACE },
  columnGap: { group: 'layout', tokenGroups: SPACE },
  gridTemplateColumns: { group: 'grid' },
  gridTemplateRows: { group: 'grid' },
  gridTemplateAreas: { group: 'grid' },
  gridAutoFlow: { group: 'grid', options: ['row', 'column', 'dense', 'row dense', 'column dense'] },
  gridAutoColumns: { group: 'grid' },
  gridAutoRows: { group: 'grid' },
  gridColumn: { group: 'child' },
  gridRow: { group: 'child' },
  gridArea: { group: 'child' },
  gridColumnStart: { group: 'child' },
  gridColumnEnd: { group: 'child' },
  gridRowStart: { group: 'child' },
  gridRowEnd: { group: 'child' },
  alignSelf: { group: 'child', options: ['auto', ...ALIGN] },
  justifySelf: { group: 'child', options: ['auto', 'stretch', 'start', 'center', 'end'] },
  placeSelf: { group: 'child' },
  flex: { group: 'child' },
  flexGrow: { group: 'child' },
  flexShrink: { group: 'child' },
  flexBasis: { group: 'child' },
  order: { group: 'child' },
  position: { group: 'position', options: ['static', 'relative', 'absolute', 'sticky', 'fixed'] },
  top: { group: 'position', tokenGroups: SPACE },
  right: { group: 'position', tokenGroups: SPACE },
  bottom: { group: 'position', tokenGroups: SPACE },
  left: { group: 'position', tokenGroups: SPACE },
  inset: { group: 'position', tokenGroups: SPACE },
  insetInline: { group: 'position', tokenGroups: SPACE },
  insetBlock: { group: 'position', tokenGroups: SPACE },
  zIndex: { group: 'position' },
  width: { group: 'size' },
  height: { group: 'size' },
  minWidth: { group: 'size' },
  minHeight: { group: 'size' },
  maxWidth: { group: 'size' },
  maxHeight: { group: 'size' },
  aspectRatio: { group: 'size' },
  inlineSize: { group: 'size' },
  blockSize: { group: 'size' },
  minInlineSize: { group: 'size' },
  minBlockSize: { group: 'size' },
  maxInlineSize: { group: 'size' },
  maxBlockSize: { group: 'size' },
  boxSizing: { group: 'size', options: ['border-box', 'content-box'] },
  padding: { group: 'spacing', tokenGroups: SPACE },
  paddingInline: { group: 'spacing', tokenGroups: SPACE },
  paddingBlock: { group: 'spacing', tokenGroups: SPACE },
  paddingTop: { group: 'spacing', tokenGroups: SPACE },
  paddingRight: { group: 'spacing', tokenGroups: SPACE },
  paddingBottom: { group: 'spacing', tokenGroups: SPACE },
  paddingLeft: { group: 'spacing', tokenGroups: SPACE },
  margin: { group: 'spacing', tokenGroups: SPACE },
  marginInline: { group: 'spacing', tokenGroups: SPACE },
  marginBlock: { group: 'spacing', tokenGroups: SPACE },
  marginTop: { group: 'spacing', tokenGroups: SPACE },
  marginRight: { group: 'spacing', tokenGroups: SPACE },
  marginBottom: { group: 'spacing', tokenGroups: SPACE },
  marginLeft: { group: 'spacing', tokenGroups: SPACE },
  backgroundColor: { group: 'fill', tokenGroups: COLOR },
  /** Gradients only: url() and other external images are rejected. */
  backgroundImage: { group: 'fill' },
  backgroundSize: { group: 'fill', options: ['auto', 'cover', 'contain'] },
  backgroundPosition: { group: 'fill' },
  backgroundRepeat: { group: 'fill', options: ['repeat', 'no-repeat', 'repeat-x', 'repeat-y'] },
  /** "text" paints a gradient through the letters (with a transparent color). */
  backgroundClip: { group: 'fill', options: ['border-box', 'padding-box', 'content-box', 'text'] },
  opacity: { group: 'fill' },
  border: { group: 'border' },
  borderTop: { group: 'border' },
  borderRight: { group: 'border' },
  borderBottom: { group: 'border' },
  borderLeft: { group: 'border' },
  borderWidth: { group: 'border' },
  borderStyle: { group: 'border', options: ['none', 'solid', 'dashed', 'dotted'] },
  borderColor: { group: 'border', tokenGroups: COLOR },
  borderRadius: { group: 'border', tokenGroups: ['radius'] },
  borderTopLeftRadius: { group: 'border', tokenGroups: ['radius'] },
  borderTopRightRadius: { group: 'border', tokenGroups: ['radius'] },
  borderBottomRightRadius: { group: 'border', tokenGroups: ['radius'] },
  borderBottomLeftRadius: { group: 'border', tokenGroups: ['radius'] },
  /** Experimental (Chrome): the shape borderRadius cuts, e.g. squircle. Other browsers draw round corners. */
  cornerShape: { group: 'border', options: ['round', 'squircle', 'scoop', 'bevel', 'notch', 'square'] },
  borderTopWidth: { group: 'border' },
  borderRightWidth: { group: 'border' },
  borderBottomWidth: { group: 'border' },
  borderLeftWidth: { group: 'border' },
  borderTopStyle: { group: 'border', options: ['none', 'solid', 'dashed', 'dotted'] },
  borderRightStyle: { group: 'border', options: ['none', 'solid', 'dashed', 'dotted'] },
  borderBottomStyle: { group: 'border', options: ['none', 'solid', 'dashed', 'dotted'] },
  borderLeftStyle: { group: 'border', options: ['none', 'solid', 'dashed', 'dotted'] },
  borderTopColor: { group: 'border', tokenGroups: COLOR },
  borderRightColor: { group: 'border', tokenGroups: COLOR },
  borderBottomColor: { group: 'border', tokenGroups: COLOR },
  borderLeftColor: { group: 'border', tokenGroups: COLOR },
  outline: { group: 'border' },
  outlineOffset: { group: 'border' },
  color: { group: 'type', tokenGroups: COLOR },
  fontFamily: { group: 'type', tokenGroups: ['font-family'] },
  fontSize: { group: 'type', tokenGroups: ['font-size'] },
  fontWeight: { group: 'type', tokenGroups: ['font-weight'] },
  lineHeight: { group: 'type', tokenGroups: ['line-height'] },
  letterSpacing: { group: 'type', tokenGroups: ['letter-spacing'] },
  textAlign: { group: 'type', options: ['start', 'center', 'end', 'justify'] },
  textTransform: { group: 'type', options: ['none', 'uppercase', 'lowercase', 'capitalize'] },
  textDecoration: { group: 'type', options: ['none', 'underline', 'line-through'] },
  textDecorationLine: { group: 'type', options: ['none', 'underline', 'overline', 'line-through'] },
  textDecorationStyle: { group: 'type', options: ['solid', 'double', 'dotted', 'dashed', 'wavy'] },
  textDecorationColor: { group: 'type', tokenGroups: COLOR },
  textDecorationThickness: { group: 'type' },
  textUnderlineOffset: { group: 'type' },
  fontStyle: { group: 'type', options: ['normal', 'italic'] },
  whiteSpace: { group: 'type', options: ['normal', 'nowrap', 'pre', 'pre-wrap', 'pre-line'] },
  textOverflow: { group: 'type', options: ['clip', 'ellipsis'] },
  fontVariantNumeric: { group: 'type', options: ['normal', 'tabular-nums', 'oldstyle-nums', 'lining-nums'] },
  listStyle: { group: 'type', options: ['none', 'disc', 'decimal'] },
  listStyleType: { group: 'type', options: ['none', 'disc', 'circle', 'square', 'decimal'] },
  listStylePosition: { group: 'type', options: ['outside', 'inside'] },
  /** balance evens out heading lines; pretty avoids a lone last word in paragraphs. */
  textWrap: { group: 'type', options: ['wrap', 'nowrap', 'balance', 'pretty'] },
  textIndent: { group: 'type' },
  textShadow: { group: 'type' },
  wordBreak: { group: 'type', options: ['normal', 'break-all', 'keep-all'] },
  overflowWrap: { group: 'type', options: ['normal', 'break-word', 'anywhere'] },
  hyphens: { group: 'type', options: ['manual', 'auto', 'none'] },
  verticalAlign: { group: 'type', options: ['baseline', 'top', 'middle', 'bottom', 'text-top', 'text-bottom'] },
  /** e.g. '"FILL" 1' for filled Material Symbols. */
  fontVariationSettings: { group: 'type' },
  fontFeatureSettings: { group: 'type' },
  /** Clamp to N lines: with display -webkit-box and WebkitBoxOrient vertical (and overflow hidden). */
  WebkitLineClamp: { group: 'type' },
  WebkitBoxOrient: { group: 'type', options: ['vertical', 'horizontal'] },
  direction: { group: 'type', options: ['ltr', 'rtl'] },
  writingMode: { group: 'type', options: ['horizontal-tb', 'vertical-rl', 'vertical-lr'] },
  boxShadow: { group: 'effects', tokenGroups: ['shadow'] },
  overflow: { group: 'effects', options: ['visible', 'hidden', 'auto', 'clip'] },
  overflowX: { group: 'effects', options: ['visible', 'hidden', 'auto', 'clip'] },
  overflowY: { group: 'effects', options: ['visible', 'hidden', 'auto', 'clip'] },
  transform: { group: 'effects' },
  transformOrigin: { group: 'effects' },
  perspective: { group: 'effects' },
  transformStyle: { group: 'effects', options: ['flat', 'preserve-3d'] },
  backfaceVisibility: { group: 'effects', options: ['visible', 'hidden'] },
  rotate: { group: 'effects' },
  scale: { group: 'effects' },
  translate: { group: 'effects' },
  filter: { group: 'effects' },
  backdropFilter: { group: 'effects' },
  mixBlendMode: { group: 'effects', options: ['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'difference'] },
  isolation: { group: 'effects', options: ['auto', 'isolate'] },
  /** Shapes only (inset(), circle(), polygon()); url() is rejected. */
  clipPath: { group: 'effects' },
  visibility: { group: 'effects', options: ['visible', 'hidden'] },
  /** none lets clicks through: on the canvas, select the layer in the Layers panel. */
  pointerEvents: { group: 'effects', options: ['auto', 'none'] },
  objectFit: { group: 'effects', options: ['fill', 'contain', 'cover', 'none', 'scale-down'] },
  objectPosition: { group: 'effects' },
  cursor: { group: 'effects', options: ['auto', 'default', 'pointer', 'text', 'not-allowed'] },
  /** For states: e.g. background-color 150ms ease. */
  transition: { group: 'effects' },
  accentColor: { group: 'forms', tokenGroups: COLOR },
  caretColor: { group: 'forms', tokenGroups: COLOR },
  appearance: { group: 'forms', options: ['auto', 'none'] },
  resize: { group: 'forms', options: ['none', 'vertical', 'horizontal', 'both'] },
  borderCollapse: { group: 'forms', options: ['separate', 'collapse'] },
  borderSpacing: { group: 'forms' },
  tableLayout: { group: 'forms', options: ['auto', 'fixed'] },
} as const satisfies Record<string, StylePropMeta>;

export type StyleProp = keyof typeof STYLE_PROP_META;
export const STYLE_PROPS = Object.keys(STYLE_PROP_META) as StyleProp[];
export type StyleMap = Partial<Record<StyleProp, string>>;

export function isStyleProp(key: string): key is StyleProp {
  return Object.hasOwn(STYLE_PROP_META, key);
}

export function getStyleMeta(prop: StyleProp): StylePropMeta {
  return STYLE_PROP_META[prop];
}

export const UNSAFE_STYLE_VALUE = /[;{}<>]/;
/** Values that would make the browser fetch something: url(), image-set(), …, or escapes that could hide them. */
export const EXTERNAL_STYLE_VALUE = /\b(?:url|image|image-set|-webkit-image-set|cross-fade|element|expression)\s*\(|\\/i;
export const GRADIENT = /\b(?:repeating-)?(?:linear|radial|conic)-gradient\s*\(/i;
/** A gradient in a color property is dropped by CSS: the element paints nothing. */
export const isColorProp = (prop: StyleProp) => getStyleMeta(prop).tokenGroups?.includes('color') ?? false;

/**
 * Why `value` can't be the style `prop`, or null when it can. Here rather than
 * with the other validation so components can check a prop's value where they
 * draw it.
 */
export function styleValueIssue(prop: StyleProp, value: string): string | null {
  if (UNSAFE_STYLE_VALUE.test(value)) return `Style "${prop}" contains forbidden characters`;
  if (EXTERNAL_STYLE_VALUE.test(value)) return `Style "${prop}" can't load external resources (url(), image-set()); gradients are fine`;
  if (GRADIENT.test(value) && isColorProp(prop)) return `Style "${prop}" takes a color, not a gradient${prop === 'backgroundColor' ? ': put the gradient in backgroundImage' : ''}`;
  return null;
}

/**
 * Responsive breakpoints. A node's base styles apply at every width; its
 * override styles for a breakpoint apply when the artboard (canvas) or
 * viewport (export) is wider than `above`, or at most `maxWidth` wide.
 *
 * Desktop is everything wider than tablet, so a desktop override never reaches
 * a smaller screen and nothing has to undo it there. Tablet and mobile are
 * "this width and narrower", so both hold on a phone: keep those widest-first,
 * because later blocks win the cascade and the narrower one must override.
 */
export const BREAKPOINTS = [
  { id: 'desktop', label: 'Desktop', above: 1024 },
  { id: 'tablet', label: 'Tablet', maxWidth: 1024 },
  { id: 'mobile', label: 'Mobile', maxWidth: 600 },
] as const;
export type Breakpoint = (typeof BREAKPOINTS)[number];

/** A breakpoint's width condition for a media or container query: `max-width: 600px`, `width > 1024px`. */
export const breakpointCondition = (bp: Breakpoint): string => ('above' in bp ? `width > ${bp.above}px` : `max-width: ${bp.maxWidth}px`);

/** The widths a breakpoint covers, for labels and instructions: "≤ 600px", "> 1024px". */
export const breakpointRange = (bp: Breakpoint): string => ('above' in bp ? `> ${bp.above}px` : `≤ ${bp.maxWidth}px`);

/** Artboard widths that preview each layout, for quick resizing. */
export const ARTBOARD_PRESETS = [
  { label: 'Desktop', width: 1440 },
  { label: 'Tablet', width: 768 },
  { label: 'Mobile', width: 390 },
] as const;
export type BreakpointId = (typeof BREAKPOINTS)[number]['id'];
export const BREAKPOINT_IDS = BREAKPOINTS.map((b) => b.id) as BreakpointId[];
export type BreakpointStyles = Partial<Record<BreakpointId, StyleMap>>;

export function isBreakpointId(key: string): key is BreakpointId {
  return (BREAKPOINT_IDS as string[]).includes(key);
}

/**
 * Interaction states. A node's override styles for a state apply while the
 * element is in it (export: the selector; canvas: only while the artboard is
 * in interact mode, or when previewed). Later entries win when several apply.
 */
export const STATES = [
  { id: 'hover', label: 'Hover', selector: ':hover' },
  { id: 'focus', label: 'Focus', selector: ':focus-visible' },
  { id: 'active', label: 'Pressed', selector: ':active' },
] as const;
export type StateId = (typeof STATES)[number]['id'];
export const STATE_IDS = STATES.map((s) => s.id) as StateId[];
export type StateStyles = Partial<Record<StateId, StyleMap>>;

export function isStateId(key: string): key is StateId {
  return (STATE_IDS as string[]).includes(key);
}

/** Align commands, named by the edge or center they line up. */
export const ALIGNMENTS = ['left', 'center', 'right', 'top', 'middle', 'bottom'] as const;
export type Alignment = (typeof ALIGNMENTS)[number];
export const AXES = ['horizontal', 'vertical'] as const;
export type Axis = (typeof AXES)[number];

/** Canvas-space placement; only top-level nodes (artboards) have one. */
export interface ArtboardFrame {
  x: number;
  y: number;
  width: number;
  /** Fixed height, or the last measured content height when `heightMode` is 'hug'. */
  height: number;
  /** 'hug' sizes the artboard to its content; omitted means fixed (overflow is clipped). */
  heightMode?: 'fixed' | 'hug';
}

export interface SceneNode {
  id: string;
  type: NodeType;
  name: string;
  tag: SemanticTag;
  /** null = top-level artboard on the page. */
  parentId: string | null;
  /** Fractional index key; siblings sort by (index, id). */
  index: string;
  text?: string;
  styles: StyleMap;
  /** Style overrides per breakpoint, layered over `styles`. */
  breakpoints?: BreakpointStyles;
  /** Style overrides per interaction state (hover, focus, active), layered over everything else. */
  states?: StateStyles;
  attributes: Record<string, string>;
  frame?: ArtboardFrame;
  /** A theme applied to this frame and everything in it (`data-theme`). */
  theme?: string;
  hidden?: boolean;
  locked?: boolean;
  /** A main component: the definition its instances draw. Never an artboard, an instance, or inside another component. */
  component?: true;
  /** Which of this layer's fields take a prop of the component it's in: `{ text: 'label', slot: 'children' }`. */
  bind?: NodeBindings;
  /** An instance: this frame draws its component's layers with these prop values, and may hold children for its component's slots. */
  instance?: InstanceRef;
  /** A Storybook component: renders the live story (Interact mode) or its cached 2× PNG snapshot (Edit mode / offline / export). */
  storybook?: StorybookRef;
  /** On a direct child of an instance: which named slot of the component it fills (omitted = default slot). */
  slot?: string;
  /**
   * Only on layers drawn for an instance (`instanceTree`), never stored: the
   * component layer this one comes from. Such a layer has no id of its own to
   * select or style by, so renderers mark it `data-gf-src` instead of `data-gf-id`.
   */
  source?: string;
}

export interface SceneTree extends Omit<SceneNode, 'parentId' | 'index'> {
  children: SceneTree[];
  /**
   * For an instance leaving its document (the clipboard): what it draws, used
   * as plain layers where its component isn't available.
   */
  expanded?: SceneTree;
}

/** A layer's fields that a component prop can set: its text, style properties, attributes, or slot children. */
export const BIND_FIELDS = ['text', 'styles', 'attributes', 'slot'] as const;
export type BindField = (typeof BIND_FIELDS)[number];
export interface NodeBindings {
  /** The prop that sets this text layer's text. */
  text?: string;
  /** Style properties and the prop that sets each: `{ height: 'barHeight' }`. */
  styles?: Partial<Record<StyleProp, string>>;
  /** Attributes and the prop that sets each: `{ 'aria-current': 'current' }`. */
  attributes?: Record<string, string>;
  /** Marks this container frame as a named slot (e.g. `'children'`, `'actions'`) that instances can fill with their own children. */
  slot?: string;
}
/** A change to a layer's bindings: merged by field (and by style property or attribute); null removes. */
export interface NodeBindingsPatch {
  text?: string | null;
  styles?: Partial<Record<string, string | null>> | null;
  attributes?: Record<string, string | null> | null;
  slot?: string | null;
}

export const ATTRIBUTE_NAME = /^[a-zA-Z_:][-a-zA-Z0-9_:.]*$/;

/** Why `name` can't be an attribute on a layer, or null. */
export function attributeNameIssue(name: string): string | null {
  if (!ATTRIBUTE_NAME.test(name)) return `Invalid attribute name "${name}"`;
  if (/^on/i.test(name)) return `Event handler attributes are not allowed ("${name}")`;
  if (name === 'style' || name === 'class') return `Use styles instead of the "${name}" attribute`;
  return null;
}

/** Why `value` can't be `name`'s value, or null (an image's `src` is checked separately, against the asset store). */
export function attributeValueIssue(name: string, value: string): string | null {
  return /^\s*javascript:/i.test(value) ? `Unsafe URL in "${name}"` : null;
}

/** Attributes a prop can't set: an image has to come from the asset store, which collects what a page uses from its layers. */
export const UNBINDABLE_ATTRIBUTES: readonly string[] = ['src', 'srcset'];

/** The component an instance draws (a node id in this document) and its values for that component's props. */
export interface InstanceRef {
  component: string;
  props: Record<string, string>;
}
