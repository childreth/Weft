import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  ALIGNMENTS,
  AXES,
  BREAKPOINTS,
  breakpointRange,
  STATES,
  STATE_IDS,
  BREAKPOINT_IDS,
  COLOR_ROLES,
  DEFAULT_ARTBOARD_STYLES,
  TEXT_ROLES,
  withTagTextRole,
  DOCUMENT_TOKEN_GROUPS,
  GridError,
  SCHEME_VARIANT_NAMES,
  UNSUPPORTED_STYLES,
  attributeIssues,
  breakpointIssues,
  invokerIssues,
  accessibilityIssues,
  linkedArtboard,
  stateIssues,
  defaultTokens,
  exportArtboardHTML,
  exportReactCode,
  fontSlug,
  ICON_FONTS,
  ICON_STYLES,
  isIconName,
  searchIcons,
  searchFonts,
  type FontCategory,
  styleIssues,
  tagIssue,
  throwIssues,
  treeIssues,
  flattenTokens,
  resolvedTokenValues,
  legacyColorRole,
  modeChangedVars,
  readWeftFile,
  loadStorybookFonts,
  mergeStorybookRef,
  storybookGlobals,
  type SchemeVariant,
  type ArtboardFrame,
  type BreakpointStyles,
  type StateStyles,
  type NodePatch,
  type SceneTree,
  type SemanticTag,
  type StorybookArgValue,
  type StorybookInput,
  type StorybookPatch,
  type StyleMap,
} from '@weft/core';
import type { AgentIdentity, AgentPresence, FocusKind } from './agents';
import { AssetError, type AssetStore } from './assets';
import type { FontCache } from './fonts';
import { ImportError, type ImageImporter } from './import-image';
import { get3DRuntime } from './runtime3d';
import { strictObject, styleValue } from './strict';
import { describeTarget, FLOW_ACTIONS, FLOW_STATES, flowStepIssues, runFlow, type FlowPage } from './flow';
import type { MeasuredLayer, Renderer, Resource } from './render';
import { StorybookBridge, suggestStoryIds, type StorybookRenderResult } from './storybook';
import { ROOM_NAME, type Room, type RoomRegistry } from './room';
import { readSkill, skillFiles } from './skill';

/** MCP sessions end after this long without a request (and when the server restarts). */
export const SESSION_IDLE_MINUTES = 30;

export const SERVER_INSTRUCTIONS = `Weft is a design canvas whose artboards are real HTML + CSS rendered by the browser. You edit a scene graph of semantic HTML nodes; the user sees your changes live.

Model:
- Top-level nodes are artboards (type "frame" with a canvas "frame" {x, y, width, height, heightMode}). Everything inside is laid out by CSS (flex/grid), not absolute coordinates.
- Artboard height: heightMode "hug" (the default for new artboards and clones at another width) grows and shrinks with the content, like a real page; "fixed" keeps the set height and clips overflow. Passing a height without heightMode makes it fixed. A hugging artboard's stored height can lag the content; use get_layout for the exact box.
- Node types: "frame" (container; tag div/section/header/nav/main/article/ul/li/button/a/form/figure/… or a ds-* custom element) and "text" (tag p/h1–h6/span/a/button/label/li/…; has "text").
- Mixed styles in one line of text (a heading with one colored word): make the heading a frame with tag h1 (p, h2… and span work too) and give it text children with tag span.
- styles are camelCase CSS properties (e.g. gridTemplateColumns, backgroundColor, marginTop). Values are CSS strings. Standard CSS works except ${Object.keys(UNSUPPORTED_STYLES).join(', ')}; read_skill lists every supported property by kind. Pass null to remove one. backgroundImage takes gradients (linear-gradient(…)); url() and other external resources are rejected. Images: an img node's src is an asset the user added (asset:<sha256>.<ext>) or a small data:image URI, and alt is required ("" if decorative); remote URLs aren't loaded: import_image fetches one into the store and returns its src. Fonts: any Google Font via search_fonts → add_fonts, then point a role at it with set_tokens {"font-family.heading": "{font-family.<slug>}"} (and font-family.body) and set fontFamily var(--font-family-heading) / var(--font-family-body). Icons: Material Symbols via search_icons (a text span whose text is the icon name, in the icon font added with add_fonts).
- A rejected call lists every problem with its path (nodes[0].children[2]) and applies nothing: fix them all, then resend.
- Text roles work like the color roles: ${TEXT_ROLES.join(', ')}. A role is its tokens: var(--font-size-<role>), var(--font-weight-<role>), var(--line-height-<role>), var(--letter-spacing-<role>), with var(--font-family-heading) on headings and var(--font-family-body) otherwise. body-lg is lead text, body-md the default, body-sm secondary text, label for buttons and form labels, caption for what explains something else. A node with a heading tag, button, label, figcaption or small starts with its role; styles you pass win. For other text, set the role's styles. Change a role with set_tokens ("font-size.h1": "64px"), for the document or a theme, not layer by layer.\n- Prefer design tokens over raw values: var(--space-4), var(--color-primary), var(--font-size-lg), var(--radius-md). Call list_tokens to see them.
- Colors are the Material 3 color roles (md.sys.color.<role> in Material is color.<role> here: var(--color-surface), var(--color-on-surface), var(--color-primary), var(--color-on-primary), var(--color-surface-container-high), var(--color-outline-variant)…). Style layers with roles only, each background with its on- color (surface/on-surface, primary-container/on-primary-container). For a brand palette, set_tokens with "seed" (one hex color) generates every role, light and dark; don't add shade tokens and style layers with them.
- Prefer CSS Grid/Flexbox with gap over margins and nested wrappers. Keep trees flat and semantic. A grid with gap "1px" and a backgroundColor is a hairline-divider grid (the parent's background draws 1px rules between cells): to give its cells more room, increase padding on the cells and keep gap "1px".
- Themes: a theme is a named set of token overrides (built in: "dark"); set "theme" on an artboard or any frame and everything inside uses that theme's token values. Make a light/dark pair with duplicate_node, then update_nodes {"theme": "dark"} on the copy, not by restyling layers. That only works for colors and fonts set with the roles (var(--color-surface), var(--color-on-surface), var(--color-primary)…, var(--font-family-heading), var(--font-family-body)), so use them; a theme can swap the font roles too. Create a theme with set_tokens "seed" and "theme" (makes <theme> and <theme>-dark), with "tokens" in the same call for its fonts, type and accent; "tokens" that aren't colors also reach <theme>-dark, so set them once. Set the dark accent with theme "<theme>-dark".
- Responsive: "styles" apply at every width; "breakpoints" holds per-node style overrides, e.g. {"mobile": {"gridTemplateColumns": "1fr"}}. ${BREAKPOINTS.map((b) => `"${b.id}" applies at ${breakpointRange(b)}`).join('; ')} — on the canvas that is the artboard's width, so resize an artboard to preview it. Build the layout in styles and adapt it with tablet and mobile (both apply on a phone; mobile wins). Use desktop only for a rule that shouldn't reach smaller screens, so nothing has to undo it there.
- States: "states" holds per-node style overrides for hover, focus (keyboard focus, :focus-visible) and active (pressed), e.g. {"hover": {"backgroundColor": "var(--color-primary-container)"}}, with transition in styles ("background-color 150ms ease"). Give links, buttons and inputs a hover and a focus state.
- Components: when the same thing repeats (cards, list rows, buttons, nav items), build it once and reuse it. Mark the layer {"component": true} and, on each text layer inside whose text differs per use, {"bind": {"text": "planName"}} (a prop name is camelCase; an icon's name is text too). Create the others as {"instance": {"component": "<its name or id>", "props": {"planName": "…"}}}. An instance draws the component's layers and follows every change to them, so you restyle all of them by editing the component. Nothing inside an instance can be edited: set its props, style its root (width, gridColumn, alignSelf), or detach it into ordinary layers with update_nodes {"instance": null}. When instances differ by a style too (a chart bar's height, the active tab's color), bind it the same way: {"bind": {"styles": {"height": "barHeight"}}} on the layer, then "barHeight": "53px" in an instance's props; anything else inside comes from the component. An attribute that only some instances have works the same way: {"bind": {"attributes": {"aria-current": "current"}}}, then "current": "page" on the active one and "current": "" (off) on the rest; otherwise every instance gets the component's (all four tabs would say they're the current page). get_canvas lists the components with their props, and which of them set styles (styleProps) or attributes (attributeProps). A copy of a component is an instance of it. To reuse what a design already repeats, don't rebuild it: mark one of the look-alike layers as the component and bind its text, then turn the others into instances where they stand with update_nodes {"id": "<layer>", "instance": {"component": "<name or id>"}}; each one's own text, and its values for bound styles and attributes, fill the props. Bind the styles and attributes that differ before converting, or they're reported (changedLayers, addedAttributes) and lost.
- Native behavior, no scripts: details/summary for disclosure (same "name" attribute = only one open); a popover (any frame with attributes {"popover": ""} and an "id", opened by a button with {"popovertarget": "<id>"}); a dialog (tag dialog with an "id", opened by a button with {"commandfor": "<id>", "command": "show-modal"}, closed by one with "command": "close"); select with option children; textarea (its text is the starting value). Boolean attributes take "" (open, disabled, required). The user tries them with the artboard's Interact toggle; you try them with test_flow.
- Live 3D & animated particles: a <weft-3d> frame renders a live Three.js viewport from a declarative JSON "data-scene" attribute (plus required "alt" and optional "camera-orbit"). It supports live 60fps animation when attribute "data-animate": "true" is set: animated glowing particle streams in data-scene.particles ([{count, axis: "x"|"y"|"z", from, to, origin?: [x,y,z], innerRadius, outerRadius, endOuterRadius?, speed, swirl?, size?, color, endColor?, opacity?}]), spinning parts (spin: {axis, speed}), and autoRotate. Particle-only overlays over an image can use {"parts": [], "particles": [...]}, "data-animate": "true", and pointerEvents: "none" inside a position: relative wrapper (call get_screenshot with grid: true to aim coordinates on the image).
- 3D hover card tilt: add attributes {"data-tilt": "12", "data-tilt-glare": "0.25", "data-tilt-scale": "1.03"} (optional "data-tilt-perspective": "900px") to any card or artboard for live pointer-position 3D tilt + specular glare in Interact mode and Export HTML (inner layers can float in 3D with transform: "translateZ(24px)" when the tilted container doesn't clip with overflow: hidden).
- Storybook components: if a Storybook dev server is running (e.g. http://localhost:6006), call storybook_components (pass url once to connect, query to search, or storyId to inspect argTypes/initialArgs) and place real components via create_nodes / update_nodes with {"storybook": {"storyId": "<id>", "args": {...}}} instead of redrawing them. Weft captures a 2× PNG snapshot automatically for Edit mode and screenshots, and renders the live Storybook iframe in Interact mode.

- Responsive comparison: duplicate_node with frame {"width": 390} (or 768) clones an artboard at mobile (or tablet) width beside the original, so both layouts show side by side.
- Building a whole page or screen in one create_nodes call: send it flat, not as one deep tree. Give a node a "key" and list what goes inside it after it, each with "parent": that key: {"nodes": [{"key": "page", "tag": "main", "frame": {"width": 390}}, {"key": "hero", "parent": "page", "tag": "section"}, {"parent": "hero", "tag": "h1", "text": "…"}]}. Children can still be nested as "children" where a branch is small.
- Wrapping: to put existing layers inside a new one (a card's contents into a button or a link, a few rows into a section), create it with "adopt": the ids to move into it, in order. With no parentId, the new node goes where the first of them was, so one call wraps several cards: {"nodes": [{"tag": "button", "adopt": ["<thumb 1>", "<title 1>"]}, {"tag": "button", "adopt": ["<thumb 2>", "<title 2>"]}]}. Moving them one by one would be a call each. They keep their ids, styles and everything else.
- Arranging: align_nodes / distribute_nodes line artboards up by their frames; for elements they set CSS alignment on the flex or grid parent (justifyContent) or the child (alignSelf/justifySelf), never coordinates.

Always pass your model name in "model" (e.g. "Claude Opus 5.5", "Qwen3 Coder 30B") — at least on your first call. The user sees it on your cursor, which follows the nodes you read and edit.

Before designing or restyling anything, call read_skill with no path: it returns Weft's whole design guide (layout recipes, style and taste rules, how to check your work). Once per session is enough; read it again only when it's no longer in your context.

Workflow: get_selection or get_canvas (detail "outline" first) to orient → create_nodes / update_nodes (batched; each call is atomic and undoable via undo_agent_change) → get_screenshot to see the result (works with no editor open; pass width 390 to check mobile; image false for just the boxes), and test_flow for anything interactive → select_nodes to show the user what you changed.

Sessions end after ${SESSION_IDLE_MINUTES} minutes without a call, and when the Weft server restarts. On HTTP 404 "Session not found", initialize again: documents are saved, so nothing is lost.`;

// Agents know CSS: name what isn't allowed rather than list the ~170 properties that are (read_skill has them by kind).
const AUTHORED_STYLES = `Standard CSS properties in camelCase (gridTemplateColumns, backgroundColor, textWrap, WebkitLineClamp), values as CSS strings. Not supported: ${Object.keys(UNSUPPORTED_STYLES).join(', ')}. No url() or other external resources. An unknown property is rejected with the closest match.`;

const docParam = z.string().regex(ROOM_NAME).default('default').describe('Document name; omit for the default document');
const ignoredDoc = z.string().optional().describe('Not used by this tool');
const modelParam = z
  .string()
  .max(60)
  .optional()
  .describe('Your model name, e.g. "Claude Opus 5.5" — shown on your cursor in the editor');
/**
 * Treats null as "not sent" for top-level arguments that can be left out:
 * some models (gpt-oss) send null for parameters they skip, and coerced
 * numbers would read it as 0. Arguments
 * where null means something (parentId: null) are left alone. The published
 * JSON schema is unchanged.
 */
function nullAsMissing<S extends z.ZodRawShape>(shape: S): S {
  // Coerced numbers accept null too (as 0), so ask whether null stays null.
  const meansSomething = (schema: z.core.$ZodType) => {
    const parsed = z.safeParse(schema, null);
    return parsed.success && parsed.data === null;
  };
  return Object.fromEntries(
    Object.entries(shape).map(([key, schema]) => [
      key,
      meansSomething(schema) || !z.safeParse(schema, undefined).success ? schema : z.preprocess((v) => (v === null ? undefined : v), schema),
    ]),
  ) as S;
}

const THEME_PARAM = 'Theme for this frame and everything in it (list_tokens lists themes; "dark" is built in): its token values replace the defaults inside it. Frames only';
const BREAKPOINT_STYLES = `Style overrides per breakpoint (${BREAKPOINT_IDS.join(', ')}), layered over styles`;
const breakpointKey = z.enum(BREAKPOINT_IDS as [string, ...string[]]);
const STATE_STYLES = `Style overrides per interaction state (${STATES.map((s) => `${s.id} = ${s.selector}`).join(', ')}), layered over styles and breakpoints`;
const stateKey = z.enum(STATE_IDS as [string, ...string[]]);

const frameSchema = strictObject({
  x: z.coerce.number(),
  y: z.coerce.number(),
  width: z.coerce.number().positive(),
  height: z.coerce.number().positive().describe('Fixed height; setting it without heightMode makes the artboard fixed'),
  heightMode: z
    .enum(['fixed', 'hug'])
    .describe('"hug" sizes the artboard to its content (height is then the last measured value); "fixed" clips overflow'),
}).partial();

interface NodeSpec {
  type: 'frame' | 'text';
  tag?: string;
  name?: string;
  text?: string;
  styles?: Record<string, string>;
  breakpoints?: Partial<Record<string, Record<string, string>>>;
  states?: Partial<Record<string, Record<string, string>>>;
  attributes?: Record<string, string>;
  frame?: Partial<ArtboardFrame>;
  theme?: string;
  component?: boolean;
  bind?: { text?: string; styles?: Record<string, string>; attributes?: Record<string, string>; slot?: string };
  instance?: { component: string; props?: Record<string, string> };
  storybook?: StorybookInput;
  slot?: string;
  adopt?: string[];
  children?: NodeSpec[];
}

type NodeSpecInput = Omit<NodeSpec, 'type' | 'children'> & { type?: NodeSpec['type']; children?: NodeSpecInput[]; key?: string; parent?: string };

/**
 * A flat create_nodes list made into the nested trees everything else checks and builds: a node with `parent`
 * goes, in list order, at the end of the children of the node earlier in the list whose `key` that is.
 * Flat because a model writing a whole page as one nested tree has to close fifteen levels of brackets at the
 * end, and that is where it miscounts: Inkling 2 lost 6 calls in 10 that way, each correct up to its last few
 * characters. Only earlier nodes can be parents, which also rules out cycles.
 */
function nestFlat(input: readonly NodeSpecInput[], isLayer: (id: string) => boolean): NodeSpecInput[] {
  const issues: string[] = [];
  const byKey = new Map<string, NodeSpecInput>();
  const roots: NodeSpecInput[] = [];
  const copy = ({ key, parent: _parent, children, ...spec }: NodeSpecInput, at: string): NodeSpecInput => {
    const node: NodeSpecInput = { ...spec, ...(children && { children: children.map((c, i) => copy(c, `${at}.children[${i}]`)) }) };
    if (key !== undefined) {
      if (byKey.has(key)) issues.push(`${at}.key: "${key}" is already the key of another node in this call`);
      byKey.set(key, node);
    }
    return node;
  };
  input.forEach((spec, i) => {
    const at = `nodes[${i}]`;
    if (spec.parent === undefined) return roots.push(copy(spec, at));
    // Looked up before this node's own keys are added: a parent has to come earlier in the list.
    const parent = byKey.get(spec.parent);
    const node = copy(spec, at);
    if (!parent && isLayer(spec.parent)) {
      issues.push(`${at}.parent: "${spec.parent}" is an existing layer; "parent" names a "key" in this call. To add to an existing layer, pass its id as the call's parentId`);
    } else if (!parent) {
      const known = [...byKey.keys()];
      issues.push(
        `${at}.parent: no node before it has the key "${spec.parent}"${known.length ? ` (keys so far: ${some(known.map((k) => `"${k}"`))})` : ''}. List a parent before its children, with "key"`,
      );
    } else (parent.children ??= []).push(node);
  });
  throwIssues(issues);
  return roots;
}

/** Small models often leave `type` out: a node with text and no children is text, anything else a frame. */
const withTypes = ({ children, ...spec }: NodeSpecInput): NodeSpec => ({
  ...spec,
  type: spec.type ?? (spec.text !== undefined && !children?.length && !spec.instance ? 'text' : 'frame'),
  ...(children && { children: children.map(withTypes) }),
});

const nodeSpec: z.ZodType<NodeSpecInput> = z.lazy(() =>
  strictObject({
    type: z
      .enum(['frame', 'text'])
      .optional()
      .describe('Inferred when left out: "text" for a node with text and no children, otherwise "frame"'),
    tag: z.string().optional().describe('Semantic HTML tag; defaults to div (frame) or p (text)'),
    name: z.string().optional().describe('Layer name shown in the layers panel'),
    text: z.string().optional().describe('Text content (text nodes only)'),
    styles: z.record(z.string(), styleValue()).optional().describe(AUTHORED_STYLES),
    breakpoints: z.partialRecord(breakpointKey, z.record(z.string(), z.string())).optional().describe(BREAKPOINT_STYLES),
    states: z.partialRecord(stateKey, z.record(z.string(), z.string())).optional().describe(STATE_STYLES),
    attributes: z.record(z.string(), z.string()).optional().describe('HTML attributes such as aria-label, href, type, alt'),
    frame: frameSchema.optional().describe('Canvas placement; only for new artboards (parentId null)'),
    theme: z.string().optional().describe(THEME_PARAM),
    component: z.boolean().optional().describe('true makes this layer a component, to place instances of. Not an artboard, and not inside another component'),
    bind: strictObject({
      text: z.string().optional(),
      styles: z.record(z.string(), z.string()).optional(),
      attributes: z.record(z.string(), z.string()).optional(),
      slot: z.string().optional(),
    })
      .optional()
      .describe(
        'Inside a component: {"text": "buttonLabel"} exposes text as a prop; {"styles": {"height": "barHeight"}} exposes a style; {"attributes": {"aria-current": "current"}} an attribute; {"slot": "children"} marks a container frame as a slot instances can fill with children. Names are camelCase',
      ),
    instance: strictObject({
      component: z.string().describe("The component's id, or its name"),
      props: z.record(z.string(), z.string()).optional().describe("Values for its props (a style prop takes a CSS value; an attribute prop set to \"\" leaves the attribute off); one left out shows the component's own"),
    })
      .optional()
      .describe("Makes this node an instance: it draws that component's layers and follows its changes. Children fill the component's declared slots (bind.slot); styles apply to its root (width, gridColumn, alignSelf)"),
    storybook: strictObject({
      storyId: z.string().describe('Storybook story id (from storybook_components), e.g. "components-button--primary"'),
      title: z.string().optional().describe('Display title (e.g. "Components/Button")'),
      args: z
        .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))
        .optional()
        .describe('Component prop overrides (Storybook args)'),
      snapshot: strictObject({
        src: z.string(),
        width: z.number(),
        height: z.number(),
      })
        .optional()
        .describe('Auto-captured from the connected Storybook server when omitted'),
      live: z.boolean().optional().describe('Set true only for JS-stateful widgets (menus, dialogs, popovers) to use a live iframe in Interact mode instead of Shadow DOM'),
    })
      .optional()
      .describe('Places a real Storybook component on the canvas; Weft captures a 2× PNG snapshot automatically when Storybook is connected'),
    slot: z.string().optional().describe('On a direct child of an instance: which named slot of the component it fills (omitted = default slot)'),
    key: z
      .string()
      .optional()
      .describe('A name for this new node within this call only, for later nodes in the list to name as their "parent"'),
    parent: z
      .string()
      .optional()
      .describe(
        'The "key" of a node earlier in this call\'s nodes list: this node goes inside it, after the ones before it. Lets a page be sent as a flat list instead of one deeply nested tree. Top-level list entries only',
      ),
    adopt: z
      .array(z.string())
      .min(1)
      .optional()
      .describe(
        'Ids of existing layers to move into this new node, in this order and ahead of any children: wraps them (a card\'s contents in a button, rows in a section). They keep their ids and everything else',
      ),
    children: z.array(nodeSpec).optional().describe('Child nodes (frames only)'),
  }),
);

type ToolResult = { content: Array<{ type: 'text'; text: string }>; isError?: boolean };

const ok = (data: unknown): ToolResult => ({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] });
/** Unindented, for reads that can be long: indenting a token list made it a third bigger. */
const okCompact = (data: unknown): ToolResult => ({ content: [{ type: 'text', text: JSON.stringify(data) }] });
/** The colors a theme is shown by in a brief list_tokens: what sets its look. */
const THEME_BRIEF_COLORS = new Set(['primary', 'on-primary', 'primary-container', 'secondary', 'tertiary', 'surface', 'on-surface', 'surface-container', 'outline-variant'].map((r) => `color.${r}`));
const fail = (message: string): ToolResult => ({ content: [{ type: 'text', text: message }], isError: true });

const OUTLINE_TEXT = 60;
/**
 * The most a whole-canvas outline sends before it gets shallower. A model shown part of a read asks for it
 * again: on a 110,000-character outline, Inkling read the canvas and then the tokens again and again, minutes
 * per read. One level fewer at a time, so a small document still comes back whole.
 */
const OUTLINE_BUDGET = 24_000;
/** The same for a read in full: enough for a detailed artboard, not for a large canvas (one of 1,000 layers was 290,000). */
const FULL_BUDGET = 100_000;

/** Finds a node, to read what an instance's component is. */
type NodeLookup = { getNode(id: string): { tag: string } | undefined };

/**
 * The element a node is drawn as. An instance's is its component's: what it
 * stores itself is whatever it was before (a converted row stores `div`), and
 * an agent reading that would think a list row isn't an `li`.
 */
const shownTag = (tree: SceneTree, nodes: NodeLookup): string => (tree.instance ? (nodes.getNode(tree.instance.component)?.tag ?? tree.tag) : tree.tag);

const compactStorybook = (sb: NonNullable<SceneTree['storybook']>) => ({
  storyId: sb.storyId,
  ...(sb.title ? { title: sb.title } : {}),
  args: sb.args,
  ...(sb.live ? { live: true } : {}),
  ...(sb.snapshot?.slots?.length ? { slots: sb.snapshot.slots } : {}),
  ...(sb.snapshot ? { snapshot: { src: sb.snapshot.src, width: sb.snapshot.width, height: sb.snapshot.height } } : {}),
});

/** What makes a node a component, a bound layer, an instance, or a Storybook component. */
const componentFields = (tree: SceneTree): Record<string, unknown> => ({
  ...(tree.component && { component: true }),
  ...(tree.bind && { bind: tree.bind }),
  ...(tree.instance && { instance: tree.instance }),
  ...(tree.storybook && { storybook: compactStorybook(tree.storybook) }),
  ...(tree.slot && { slot: tree.slot }),
});

/** The components a subtree contains or places as instances, and those they place in turn. */
function usedComponents(trees: SceneTree[], treeOf: (id: string) => SceneTree[]): Set<string> {
  const ids = new Set<string>();
  const walk = (t: SceneTree) => {
    if (t.component) ids.add(t.id);
    if (t.instance && !ids.has(t.instance.component)) {
      ids.add(t.instance.component);
      treeOf(t.instance.component).forEach(walk);
    }
    t.children.forEach(walk);
  };
  trees.forEach(walk);
  return ids;
}

/** Structure only: what each node is and says, for finding ids cheaply. */
export function outline(tree: SceneTree, depth: number, nodes: NodeLookup): Record<string, unknown> {
  const out: Record<string, unknown> = { id: tree.id, tag: shownTag(tree, nodes) };
  // Text layers are usually named after their text; don't send it twice.
  if (tree.text === undefined || !tree.text.startsWith(tree.name)) out.name = tree.name;
  if (tree.text !== undefined) out.text = tree.text.length > OUTLINE_TEXT ? `${tree.text.slice(0, OUTLINE_TEXT)}…` : tree.text;
  if (tree.frame) out.frame = { x: tree.frame.x, y: tree.frame.y, width: tree.frame.width, heightMode: tree.frame.heightMode ?? 'fixed' };
  if (tree.theme) out.theme = tree.theme;
  if (tree.hidden) out.hidden = true;
  Object.assign(out, componentFields(tree));
  if (tree.children.length) {
    if (depth > 0) out.children = tree.children.map((c) => outline(c, depth - 1, nodes));
    else out.childCount = tree.children.length;
  }
  return out;
}

/** Drops empty fields and truncates deep trees to keep responses small. */
export function compact(tree: SceneTree, depth: number, nodes: NodeLookup): Record<string, unknown> {
  const out: Record<string, unknown> = { id: tree.id, type: tree.type, tag: shownTag(tree, nodes), name: tree.name };
  if (tree.text !== undefined) out.text = tree.text;
  if (tree.frame) out.frame = tree.frame;
  if (tree.theme) out.theme = tree.theme;
  if (Object.keys(tree.styles).length) out.styles = tree.styles;
  if (tree.breakpoints) out.breakpoints = tree.breakpoints;
  if (tree.states) out.states = tree.states;
  if (Object.keys(tree.attributes).length) out.attributes = tree.attributes;
  if (tree.hidden) out.hidden = true;
  if (tree.locked) out.locked = true;
  Object.assign(out, componentFields(tree));
  if (tree.children.length) {
    if (depth > 0) out.children = tree.children.map((c) => compact(c, depth - 1, nodes));
    else out.childCount = tree.children.length;
  }
  return out;
}

/**
 * Runs an agent mutation as one atomic, undoable step. If it throws halfway,
 * the partial transaction is reverted so the document never sees half an edit.
 */
/** What an edit tells the editors: label, cursor path and what to flash (default: everything touched). */
interface EditReport {
  action: string;
  kind: FocusKind;
  focus?: string[];
  flash?: string[];
  roots?: string[];
}

function mutate<T>(
  room: Room,
  agent: AgentPresence,
  tool: string,
  fn: (touched: Set<string>, report: EditReport) => T,
): ToolResult {
  const touched = new Set<string>();
  const report: EditReport = { action: tool.replace(/_/g, ' '), kind: 'edit' };
  const { undo } = agent;
  undo.stopCapturing();
  const before = undo.undoStack.length;
  try {
    const result = room.doc.transact(() => fn(touched, report), agent.identity.origin);
    undo.stopCapturing();
    const alive = (ids: Iterable<string>) => [...ids].filter((id) => room.doc.has(id));
    agent.reportEdit(
      tool,
      report.action,
      alive(report.flash ?? touched),
      alive(report.focus ?? touched),
      report.kind,
      report.roots && alive(report.roots),
    );
    return ok(result);
  } catch (err) {
    if (undo.undoStack.length > before) {
      undo.undo();
      undo.redoStack.pop();
    }
    if (err instanceof GridError) {
      // Typos get a "did you mean" from core; the full list (~170 names) is in read_skill, not repeated per error.
      const more = /Unknown style property/.test(err.message) ? '\nread_skill lists every supported style property, by kind.' : '';
      return fail(`${err.message} (no changes were applied)${more}`);
    }
    throw err;
  }
}

/**
 * Updates that set a background color the node's backgroundImage paints over:
 * models recoloring (e.g. a light version of a dark page) miss it and report
 * the change as done.
 */
function backgroundWarnings(room: Room, updates: Array<{ id: string; styles?: Record<string, string | null> }>): string[] {
  return updates.flatMap(({ id, styles }) => {
    const node = room.doc.getNode(id);
    const image = node?.styles.backgroundImage;
    if (!node || !image || !styles?.backgroundColor || 'backgroundImage' in styles) return [];
    return [
      `${node.name} (${id}): its backgroundImage (${image.length > 60 ? `${image.slice(0, 60)}…` : image}) paints over backgroundColor, so the new color won't show. Set backgroundImage to null, or to a gradient in the new colors`,
    ];
  });
}

/** Text styles a layer passes down to the text inside it. */
const INHERITED_TEXT_STYLES: Array<keyof StyleMap & string> = ['color', 'fontSize', 'fontWeight', 'fontFamily', 'fontStyle', 'lineHeight', 'letterSpacing', 'textAlign', 'textTransform'];

/**
 * A text style set on a container whose text all sets its own: nothing changes, and models report it as
 * applied (a font size raised on a list three times while each label kept var(--font-size-body-sm)).
 */
function inheritedWarnings(room: Room, updates: Array<{ id: string; styles?: Record<string, string | null> }>): string[] {
  return updates.flatMap(({ id, styles }) => {
    const node = room.doc.getNode(id);
    if (!node || node.type === 'text' || node.instance || !styles) return [];
    return INHERITED_TEXT_STYLES.filter((prop) => styles[prop]).flatMap((prop) => {
      const own: string[] = [];
      let follows = false;
      // A value relative to the parent's (1.2em, inherit, currentColor) still follows it.
      const sets = (value: string | undefined) => value !== undefined && !/\d(em|%)|inherit|currentcolor/i.test(value);
      const walk = (parent: string) => {
        for (const child of room.doc.getChildren(parent)) {
          if (follows) return;
          if (child.instance) follows = true; // what it draws isn't stored here: assume it follows
          else if (sets(child.styles[prop])) {
            if (child.type === 'text' || room.doc.getDescendantIds(child.id).some((d) => room.doc.getNode(d)?.type === 'text')) own.push(child.id);
          } else if (child.type === 'text') follows = true;
          else walk(child.id);
        }
      };
      walk(id);
      if (follows || own.length === 0) return [];
      return [
        `${node.name} (${id}): its ${prop} reaches no text, because ${own.length === 1 ? 'the layer' : `all ${own.length} layers`} holding the text inside set their own ${prop}, so nothing changes. Set it on ${own.length === 1 ? 'that layer' : 'those layers'} instead (${some(own)}), and remove it here`,
      ];
    });
  });
}

/**
 * Themed frames where nothing inside uses a token the theme changes (raw hex
 * colors): the theme can't show, and models report it as applied.
 */
function themeWarnings(room: Room, ids: Iterable<string>): string[] {
  const set = room.doc.tokenSet();
  return [...ids].flatMap((id) => {
    const node = room.doc.getNode(id);
    if (!node?.theme) return [];
    const changed = modeChangedVars(set, node.theme);
    const values = [id, ...room.doc.getDescendantIds(id)].flatMap((d) => {
      const n = room.doc.getNode(d)!;
      return [n.styles, ...Object.values(n.breakpoints ?? {}), ...Object.values(n.states ?? {})].flatMap((styles) => Object.values(styles ?? {}));
    });
    const uses = values.some((v) => [...v.matchAll(/var\((--[\w-]+)\)/g)].some((m) => changed.has(m[1]!)));
    if (uses) return [];
    const raw = values.find((v) => /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i.test(v));
    return [
      `${node.name} (${id}): nothing in it uses a token the "${node.theme}" theme changes${raw ? ` (its colors are raw values like ${raw.length > 40 ? `${raw.slice(0, 40)}…` : raw})` : ''}, so it looks the same. Replace its colors with the color roles (var(--color-surface), var(--color-on-surface), var(--color-primary)…), and fonts with var(--font-family-heading) / var(--font-family-body), for the theme to show`,
    ];
  });
}

/**
 * Icon nodes the font can't draw: a name that isn't a Material Symbols icon, or
 * an icon font the document hasn't added. Either way the name shows as text.
 */
function iconWarnings(room: Room, ids: Iterable<string>): string[] {
  const added = new Set(room.doc.getFonts().map((f) => fontSlug(f.family)));
  const missingFonts = new Set<string>();
  const warnings: string[] = [];
  for (const id of ids) {
    const node = room.doc.getNode(id);
    const slug = node?.type === 'text' ? /var\(--font-family-(material-symbols-[a-z]+)\)/.exec(node.styles.fontFamily ?? '')?.[1] : undefined;
    if (!node || !slug) continue;
    if (!added.has(slug)) missingFonts.add(ICON_FONTS.find((f) => fontSlug(f) === slug) ?? slug);
    const name = node.text ?? '';
    if (!isIconName(name)) {
      const near = searchIcons(name, 3).map((i) => i.name);
      warnings.push(`${node.name} (${id}): "${name}" isn't a Material Symbols icon, so it shows as text${near.length ? `. Try ${near.join(', ')}` : ''}; search_icons lists the names`);
    }
  }
  for (const family of missingFonts) warnings.unshift(`The document doesn't have ${family} yet: add it with add_fonts, or icons show as their names`);
  return warnings;
}

/** Invokers (popovertarget, commandfor) in the touched artboards that can't work: a missing id, a wrong command or target. */
function invokerWarnings(room: Room, ids: Iterable<string>): string[] {
  const artboards = new Set<string>();
  for (const id of ids) {
    let node = room.doc.getNode(id);
    while (node?.parentId) node = room.doc.getNode(node.parentId);
    if (node) artboards.add(node.id);
  }
  return [...artboards].flatMap((a) => invokerIssues([a, ...room.doc.getDescendantIds(a)].map((d) => room.doc.getNode(d)!)));
}

/**
 * Where a top-level new node goes. The call's parentId when it has one; else a
 * node that adopts layers (and isn't given a frame, which makes an artboard)
 * takes the place of the first of them, the way wrapping a selection in a frame
 * does: same parent, same position.
 */
function placeOf(room: Room, spec: NodeSpec, parentId: string | null, beforeId: string | null): { parentId: string | null; beforeId: string | null } {
  if (parentId !== null || !spec.adopt?.length || spec.frame) return { parentId, beforeId };
  const first = room.doc.getNode(spec.adopt[0]!);
  // A missing or top-level first layer is reported by adoptIssues; this only has to not throw.
  return first?.parentId ? { parentId: first.parentId, beforeId: first.id } : { parentId, beforeId };
}

/**
 * Problems with the layers new nodes would adopt, found before anything is made:
 * each must exist and be inside an artboard, be adopted once, and not hold the
 * place the new node goes (it would have to move inside itself). A node that
 * adopts must be able to hold them: a frame, not an instance.
 */
function adoptIssues(room: Room, nodes: readonly NodeSpec[], places: ReadonlyArray<{ parentId: string | null }>): string[] {
  const issues: string[] = [];
  const seen = new Map<string, string>();
  let above = new Set<string>();
  const visit = (spec: NodeSpec, at: string) => {
    if (spec.adopt?.length) {
      if (spec.type !== 'frame') issues.push(`${at}.adopt: only a frame can hold other layers`);
      spec.adopt.forEach((id, i) => {
        const where = `${at}.adopt[${i}]`;
        const node = room.doc.getNode(id);
        if (!node) return issues.push(`${where}: no layer ${id}`);
        if (node.parentId === null) return issues.push(`${where}: "${node.name}" is an artboard; adopt the layers inside it`);
        if (above.has(id)) return issues.push(`${where}: "${node.name}" holds the place this node goes, so it can't move inside it. Create the wrapper in "${node.name}"'s parent instead (beforeId "${id}")`);
        const earlier = seen.get(id);
        if (earlier) return issues.push(`${where}: "${node.name}" is already adopted by ${earlier}`);
        seen.set(id, where);
      });
    }
    spec.children?.forEach((child, i) => visit(child, `${at}.children[${i}]`));
  };
  nodes.forEach((spec, i) => {
    // New nodes inside this one can only adopt from outside it, so what's above this one is what matters for all of them.
    above = new Set<string>();
    for (let cur = places[i]!.parentId; cur !== null; cur = room.doc.getNode(cur)?.parentId ?? null) above.add(cur);
    visit(spec, `nodes[${i}]`);
  });
  // A layer and something inside it: moving the outer one already brings the inner one.
  for (const [id, where] of seen) {
    for (let cur = room.doc.getNode(id)?.parentId ?? null; cur !== null; cur = room.doc.getNode(cur)?.parentId ?? null) {
      if (seen.has(cur)) {
        issues.push(`${where}: "${room.doc.getNode(id)!.name}" is inside "${room.doc.getNode(cur)!.name}", which ${seen.get(cur)} already adopts`);
        break;
      }
    }
  }
  return issues;
}

const MAX_ACCESSIBILITY_WARNINGS = 6;

/**
 * Accessibility problems in the touched artboards, as they're drawn (instances
 * expanded), that involve what was touched or what holds it (an icon changed
 * inside a button with no name). Not what a touched layer holds: a theme set on
 * an artboard isn't the time to hear about every heading in it. A problem
 * elsewhere on the page isn't this call's to fix, and repeating it on every
 * edit would bury the ones that are. create_nodes touches everything it makes.
 */
function accessibilityWarnings(room: Room, ids: Iterable<string>): string[] {
  const touched = [...ids].filter((id) => room.doc.has(id));
  if (!touched.length) return [];
  const near = new Set<string>();
  const artboards = new Set<string>();
  for (const id of touched) {
    let node = room.doc.getNode(id);
    while (node) {
      near.add(node.id);
      if (!node.parentId) artboards.add(node.id);
      node = node.parentId ? room.doc.getNode(node.parentId) : undefined;
    }
  }
  const found = [...artboards].flatMap((a) => accessibilityIssues(room.doc.getExpandedTree(a))).filter((issue) => issue.ids.some((id) => near.has(id)));
  const shown = found.slice(0, MAX_ACCESSIBILITY_WARNINGS).map((issue) => `Accessibility: ${issue.message}`);
  if (found.length > shown.length) shown.push(`Accessibility: ${found.length - shown.length} more like these`);
  return shown;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function nextArtboardPosition(room: Room): { x: number; y: number } {
  const frames = room.doc.getChildren(null).flatMap((n) => (n.frame ? [n.frame] : []));
  if (frames.length === 0) return { x: 0, y: 0 };
  return { x: Math.max(...frames.map((f) => f.x + f.width)) + 120, y: Math.min(...frames.map((f) => f.y)) };
}

/** A long list cut to its start, saying how many more there are. */
const some = (list: readonly string[], max = 6): string => `${list.slice(0, max).join(', ')}${list.length > max ? ` and ${list.length - max} more` : ''}`;

const CONVERT_NOTE =
  "droppedText is text the instance no longer shows, changedLayers are layers inside that now look like the component's, and addedAttributes are attributes of the component's root the layer didn't have and the instance now does (check they're true of it: aria-current, selected, open). If that matters: undo_agent_change, then bind a layer in the component to a prop for it (its text, the styles that differ: bind.styles, or the attribute: bind.attributes), or leave that layer as it was. Tell the user what changed.";

/** A component by id, or by name when only one has that name. */
function resolveComponent(room: Room, ref: string): string {
  if (room.doc.has(ref)) return ref;
  const components = room.doc.getComponents();
  const named = components.filter((c) => c.name.toLowerCase() === ref.toLowerCase());
  if (named.length === 1) return named[0]!.id;
  if (named.length > 1) throw new GridError(`${named.length} components are named "${ref}": pass the id of the one you mean (${named.map((c) => c.id).join(', ')})`);
  throw new GridError(
    components.length
      ? `No component "${ref}". This document has: ${components.map((c) => `${c.name} (${c.id})`).join(', ')}`
      : `No component "${ref}": this document has none yet. Make one by creating a layer with component: true`,
  );
}

interface CreatedNode {
  id: string;
  name: string;
  /** Existing layers it now holds. */
  adopted?: string[];
  children?: CreatedNode[];
}

function createTree(
  room: Room,
  origin: string,
  spec: NodeSpec,
  parentId: string | null,
  beforeId: string | null,
  touched: Set<string>,
): CreatedNode {
  let frame: ArtboardFrame | undefined;
  let styles = spec.styles as StyleMap | undefined;
  if (parentId === null) {
    const heightMode = spec.frame?.heightMode ?? (spec.frame?.height === undefined ? 'hug' : 'fixed');
    frame = { ...nextArtboardPosition(room), width: 1280, height: 800, ...spec.frame, heightMode };
    styles ??= DEFAULT_ARTBOARD_STYLES;
  } else if (spec.frame) {
    throw new GridError('Only new artboards (parentId null) take a "frame"; nested nodes are positioned by CSS');
  }
  if (spec.type === 'text' && spec.children?.length) throw new GridError('Text nodes cannot have children');
  styles = withTagTextRole(spec.tag ?? undefined, styles);
  // Resolved here, in creation order, so an instance can name a component made earlier in the same call.
  const instance = spec.instance && { ...spec.instance, component: resolveComponent(room, spec.instance.component) };
  const id = room.doc.createNode(
    {
      type: spec.type,
      tag: spec.tag as SemanticTag | undefined,
      name: spec.name,
      text: spec.text,
      styles,
      breakpoints: spec.breakpoints as BreakpointStyles | undefined,
      states: spec.states as StateStyles | undefined,
      attributes: spec.attributes,
      frame,
      theme: spec.theme,
      component: spec.component,
      bind: spec.bind,
      instance,
      storybook: spec.storybook,
      slot: spec.slot,
      parentId,
      beforeId,
    },
    origin,
  );
  touched.add(id);
  const node = room.doc.getNode(id)!;
  const created: CreatedNode = { id, name: node.name };
  for (const layer of spec.adopt ?? []) {
    room.doc.moveNode(layer, id, null, origin);
    touched.add(layer);
  }
  if (spec.adopt?.length) created.adopted = spec.adopt;
  if (spec.children?.length) created.children = spec.children.map((c) => createTree(room, origin, c, id, null, touched));
  return created;
}

interface LayoutBox {
  id: string;
  artboardId: string;
  box: { x: number; y: number; width: number; height: number };
  [key: string]: unknown;
}

/** One MCP server per agent session; `identity` is who the editors see. */
/** Server-wide services the tools share. */
export interface ToolServices {
  renderer: Renderer;
  fonts: FontCache;
  assets: AssetStore;
  images: ImageImporter;
  storybook?: StorybookBridge;
}

const parsePx = (raw: string | null | undefined, tokens: ReadonlyMap<string, string>): number | undefined => {
  if (!raw) return undefined;
  let v = raw.trim();
  const varMatch = /^var\(--([a-z0-9-]+)\)$/i.exec(v);
  if (varMatch) v = tokens.get(varMatch[1]!.replace(/-/g, '.')) ?? tokens.get(varMatch[1]!) ?? v;
  const px = /^(\d+(?:\.\d+)?)px$/.exec(v);
  if (px) return parseFloat(px[1]!);
  const rem = /^(\d+(?:\.\d+)?)rem$/.exec(v);
  if (rem) return parseFloat(rem[1]!) * 16;
  return undefined;
};

/** Horizontal padding + border inset of one container frame, in CSS px. */
function horizontalInset(styles: Partial<Record<string, string | null>> | undefined, tokens: ReadonlyMap<string, string>): number {
  if (!styles) return 0;
  let left = 0;
  let right = 0;
  if (styles.padding) {
    const parts = styles.padding.trim().split(/\s+/);
    const l = parts.length === 1 ? parts[0] : parts.length === 2 || parts.length === 3 ? parts[1] : parts[3];
    const r = parts.length === 1 ? parts[0] : parts[1];
    left = parsePx(l, tokens) ?? 0;
    right = parsePx(r, tokens) ?? 0;
  }
  if (styles.paddingInline) {
    const parts = styles.paddingInline.trim().split(/\s+/);
    left = parsePx(parts[0], tokens) ?? left;
    right = parsePx(parts[1] ?? parts[0], tokens) ?? right;
  }
  if (styles.paddingLeft) left = parsePx(styles.paddingLeft, tokens) ?? left;
  if (styles.paddingRight) right = parsePx(styles.paddingRight, tokens) ?? right;
  const border = styles.border && !/^none|0\b/i.test(styles.border.trim()) ? 2 : 0;
  return left + right + border;
}

/** Resolves target capture `{ width, fillWidth }` for a Storybook node from its own styles + ancestor chain. */
function storybookCaptureSize(
  room: Room,
  styles: Partial<Record<string, string | null>> | undefined,
  ancestors: ReadonlyArray<{ frame?: { width?: number }; styles?: Partial<Record<string, string | null>> }>,
): { width?: number; fillWidth: boolean } {
  const tokens = resolvedTokenValues(room.doc.tokenSet());
  const rawW = styles?.width?.trim();
  const explicit = parsePx(rawW, tokens);
  if (explicit && explicit > 0) return { width: Math.round(explicit), fillWidth: true };

  const pctMatch = rawW ? /^(\d+(?:\.\d+)?)%$/.exec(rawW) : null;
  const wantsFill = Boolean(pctMatch) || styles?.alignSelf === 'stretch' || styles?.flex === '1' || styles?.flexGrow === '1';
  if (!wantsFill) return { width: undefined, fillWidth: false };

  // Walk from outermost ancestor (artboard) inward to compute inner content width.
  let containerW = 480;
  for (const anc of [...ancestors].reverse()) {
    const ancPx = anc.frame?.width ?? parsePx(anc.styles?.width, tokens);
    if (ancPx && ancPx > 0) containerW = ancPx;
    const ancMax = parsePx(anc.styles?.maxWidth, tokens);
    if (ancMax && ancMax > 0) containerW = Math.min(containerW, ancMax);
    containerW = Math.max(80, containerW - horizontalInset(anc.styles, tokens));
  }
  const pct = pctMatch ? Math.min(100, Math.max(10, parseFloat(pctMatch[1]!))) / 100 : 1;
  return { width: Math.max(60, Math.round(containerW * pct)), fillWidth: true };
}

function docAncestorsOf(room: Room, parentId: string | null): Array<{ frame?: { width?: number }; styles?: Partial<Record<string, string | null>> }> {
  const out: Array<{ frame?: { width?: number }; styles?: Partial<Record<string, string | null>> }> = [];
  for (let cur = parentId; cur; cur = room.doc.getNode(cur)?.parentId ?? null) {
    const n = room.doc.getNode(cur);
    if (n) out.push({ frame: n.frame, styles: n.styles });
  }
  return out;
}

function storybookArgWarnings(
  storyId: string,
  args: Readonly<Record<string, StorybookArgValue | null | undefined>> | undefined,
  rendered: Pick<StorybookRenderResult, 'argTypes' | 'initialArgs'>,
): string[] {
  if (!args) return [];
  const known = new Set<string>([...rendered.argTypes.map((a) => a.name), ...Object.keys(rendered.initialArgs)]);
  if (known.size === 0) return [];
  const declaredList = [...known];
  const declaredPreview = `${declaredList.slice(0, 12).join(', ')}${declaredList.length > 12 ? ', …' : ''}`;
  const warnings: string[] = [];
  for (const [key, val] of Object.entries(args)) {
    if (val === null || val === undefined) continue;
    if (!known.has(key)) {
      warnings.push(`Storybook "${storyId}": unknown arg "${key}" (ignored by story). Declared args: ${declaredPreview}`);
    }
  }
  return warnings;
}

async function hydrateStorybookTree(
  room: Room,
  services: ToolServices,
  nodes: NodeSpec[],
  parentId: string | null,
): Promise<string[]> {
  const sbUrl = room.doc.getStorybookUrl();
  if (!sbUrl || !services.storybook) return [];
  const baseAncestors = docAncestorsOf(room, parentId);
  const warnings: string[] = [];
  const visit = async (spec: NodeSpec, ancestors: Array<{ frame?: { width?: number }; styles?: Partial<Record<string, string | null>> }>) => {
    if (spec.storybook) {
      const { width, fillWidth } = storybookCaptureSize(room, spec.styles, ancestors);
      const staleWidth = width !== undefined && spec.storybook.snapshot && Math.abs(spec.storybook.snapshot.width - width) > 4;
      if (!spec.storybook.snapshot || staleWidth) {
        const rendered = await services.storybook!.renderStory(sbUrl, spec.storybook.storyId, {
          args: spec.storybook.args,
          width,
          fillWidth,
        });
        warnings.push(...storybookArgWarnings(spec.storybook.storyId, spec.storybook.args, rendered));
        spec.storybook = { ...spec.storybook, snapshot: rendered.snapshot };
      }
    }
    const nextAncestors = [{ frame: spec.frame, styles: spec.styles }, ...ancestors];
    for (const child of spec.children ?? []) await visit(child, nextAncestors);
  };
  for (const n of nodes) await visit(n, baseAncestors);
  return warnings;
}

/** Where rendered pages fetch fonts and images from; the renderer answers these itself from the caches. */
const RENDER_FONTS = 'https://fonts.weft.invalid';
const RENDER_ASSETS = 'https://assets.weft.invalid';

/** `remindSkill`: nudge an agent that creates or restyles nodes without having read the style guide (off where read_skill isn't offered). */
export interface McpServerOptions {
  remindSkill?: boolean;
}

const SKILL_REMINDER =
  "You haven't read Weft's style guide this session. Call read_skill (no path) before styling further: it covers color, type, composition and the generic looks to avoid.";

/** An artboard as the page the renderer loads: fonts and images come from the server's caches. */
function renderHTML(room: Room, artboardId: string, width?: number): string {
  return exportArtboardHTML(room.doc, artboardId, {
    width,
    fontCSSUrl: room.doc.getFonts().length ? `${RENDER_FONTS}/fonts.css` : null,
    assetUrl: (name) => `${RENDER_ASSETS}/${name}`,
    runtimeUrl: `${RENDER_ASSETS}/__weft3d.js`,
  });
}

function renderResource(room: Room, services: ToolServices): Resource {
  return async (url) => {
    if (url === `${RENDER_FONTS}/fonts.css`) return { body: await services.fonts.css(room.doc.getFonts(), `${RENDER_FONTS}/files`), type: 'text/css' };
    if (url.startsWith(`${RENDER_FONTS}/files/`)) return services.fonts.file(url.slice(`${RENDER_FONTS}/files/`.length));
    if (url === `${RENDER_ASSETS}/__weft3d.js`) return get3DRuntime();
    if (url.startsWith(`${RENDER_ASSETS}/`)) return services.assets.get(url.slice(`${RENDER_ASSETS}/`.length));
    return null;
  };
}

/** Most layers one get_layout call measures, as in the editor (`LAYOUT_LIMIT`). */
const LAYOUT_LIMIT = 400;

/**
 * get_layout with no editor open: the same answer as the editor's `getLayout`,
 * measured in the renderer on each artboard's exported page at its own width.
 * With no editor there's no selection, so it defaults to the artboards.
 */
async function measureHeadless(room: Room, services: ToolServices, ids: string[] | undefined, includeDescendants: boolean): Promise<unknown[]> {
  let targets = ids?.length ? ids : room.doc.getChildren(null).map((n) => n.id);
  if (includeDescendants) {
    const all: string[] = [];
    const walk = (id: string) => {
      if (all.length >= LAYOUT_LIMIT) return;
      all.push(id);
      room.doc.getChildren(id).forEach((c) => walk(c.id));
    };
    targets.forEach(walk);
    targets = all;
  }
  const artboardOf = (id: string) => {
    let node = room.doc.getNode(id);
    while (node?.parentId) node = room.doc.getNode(node.parentId);
    return node?.id ?? id;
  };
  const byArtboard = new Map<string, string[]>();
  for (const id of targets) if (room.doc.has(id)) byArtboard.set(artboardOf(id), [...(byArtboard.get(artboardOf(id)) ?? []), id]);
  const measured = new Map<string, MeasuredLayer>();
  for (const [artboardId, layerIds] of byArtboard) {
    const width = room.doc.getNode(artboardId)!.frame!.width;
    const text = layerIds.filter((id) => room.doc.getNode(id)!.type === 'text');
    for (const m of await services.renderer.measure(renderHTML(room, artboardId, width), { width, ids: layerIds, text, resource: renderResource(room, services) })) {
      measured.set(m.id, m);
    }
  }
  return targets.map((id) => {
    const node = room.doc.getNode(id);
    if (!node) return { id, error: 'not found' };
    const m = measured.get(id);
    if (!m?.rendered) return { id, name: node.name, error: 'not rendered' };
    return { id, name: node.name, tag: node.tag, artboardId: artboardOf(id), box: m.box, computed: m.computed, overflowing: m.overflowing, visible: m.visible };
  });
}

export function createMcpServer(
  rooms: RoomRegistry,
  identity: AgentIdentity,
  services: ToolServices,
  { remindSkill = true }: McpServerOptions = {},
): McpServer {
  const server = new McpServer({ name: 'weft', version: '0.1.0' }, { instructions: SERVER_INSTRUCTIONS });
  const register = server.registerTool.bind(server);
  // Arguments are strict (unknown keys are refused, naming the closest), except `doc` and `model`, which every tool takes:
  // agents are told to pass their model on every call, and many pass the document everywhere too.
  server.registerTool = ((name, config, callback) => {
    const shape = { doc: ignoredDoc, model: modelParam, ...(config.inputSchema as z.ZodRawShape | undefined) };
    return register(name, { ...config, inputSchema: strictObject(nullAsMissing(shape)) as unknown as typeof config.inputSchema }, callback);
  }) as typeof server.registerTool;
  /** Reading the whole skill, or style.md, counts as reading the style guide. */
  const markRead = (path?: string) => {
    if (path === undefined || path.replace(/^\.\//, '') === 'style.md') identity.readStyleGuide = true;
  };

  server.registerTool(
    'read_skill',
    {
      title: 'Read the Weft design skill',
      description: `Weft's design guide: how to build good pages on this canvas. Call it with no path before designing: that returns the whole guide (${[...skillFiles().keys()].join(', ')}) in one text. Pass a path to reread one file.`,
      inputSchema: { path: z.string().optional().describe('One file from the skill, e.g. "style.md"; omit for the whole guide') },
      annotations: { readOnlyHint: true },
    },
    async ({ path }) => {
      try {
        const text = readSkill(path);
        markRead(path);
        return { content: [{ type: 'text', text }] };
      } catch (err) {
        return fail((err as Error).message);
      }
    },
  );
  for (const name of skillFiles().keys()) {
    server.registerResource(
      `skill-${name.replace(/\.md$/, '')}`,
      `weft://skill/${name}`,
      { title: `Weft design skill: ${name}`, mimeType: 'text/markdown' },
      async (uri) => {
        markRead(name);
        return { contents: [{ uri: uri.href, mimeType: 'text/markdown', text: readSkill(name) }] };
      },
    );
  }

  /** Resolves the document and this agent's presence in it (its cursor). */
  const nameOf = (room: Room, id: string | null | undefined) => (id && room.doc.getNode(id)?.name) || 'node';
  const open = (doc: string, model?: string) => {
    const room = rooms.get(doc);
    const client = server.server.getClientVersion();
    identity.client ??= client?.title ?? client?.name ?? null;
    identity.setModel(model);
    return { room, agent: room.agent(identity) };
  };

  server.registerTool(
    'get_canvas',
    {
      title: 'Get canvas tree',
      description:
        'Returns the scene graph as nested JSON: every artboard, or the subtree under rootId (with only the components it uses). Deep subtrees are truncated to childCount past maxDepth. detail "outline" returns only id, name, tag and short text per node (far smaller): use it to orient and find ids, then read the parts you will restyle in full.',
      inputSchema: {
        doc: docParam,
        rootId: z.string().optional().describe('Return only this node and its descendants'),
        maxDepth: z.coerce.number().int().min(0).max(50).optional().describe('Levels below each root (default 12; a large canvas comes back shallower unless you pass it)'),
        detail: z.enum(['full', 'outline']).default('full').describe('"outline": structure and text only, no styles or attributes'),
        model: modelParam,
      },
      annotations: { readOnlyHint: true },
    },
    async ({ doc, rootId, maxDepth: depth, detail, model }) => {
      const maxDepth = depth ?? 12;
      try {
        const { room, agent } = open(doc, model);
        agent.look(rootId ? [rootId] : [], rootId ? `Looking at ${nameOf(room, rootId)}` : 'Reading the canvas');
        // What can be placed as an instance, with each one's props and what it shows by default. A read of one part
        // lists only the components in it or used by its instances: the whole list came with every such read, about a
        // third of Inkling's 18,600-character read of one section, and the canvas read already had it.
        const used = rootId ? usedComponents(room.doc.getTree(rootId), (id) => (room.doc.has(id) ? room.doc.getTree(id) : [])) : undefined;
        const all = room.doc.getComponents().filter((c) => !used || used.has(c.id));
        const components = all.length ? { components: all } : {};
        const outlined = detail === 'outline';
        const [show, budget] = outlined ? [outline, OUTLINE_BUDGET] : [compact, FULL_BUDGET];
        const trees = room.doc.getTree(rootId);
        // Unindented: indenting made a full read of a large canvas more than twice as long.
        const read = (levels: number, note?: string) =>
          JSON.stringify({ document: doc, ...(note && { note }), ...components, nodes: trees.map((t) => show(t, levels, room.doc)) });
        let levels = maxDepth;
        let text = read(levels);
        // Asked for a depth: it gets that depth. Otherwise a large canvas comes back as much as fits.
        while (depth === undefined && text.length > budget && levels > 1) text = read(--levels);
        // First, so it's read even if the rest is cut.
        if (levels < maxDepth) text = read(levels, `Large canvas, so this ${outlined ? 'outline' : 'read'} stops ${levels} level${levels === 1 ? '' : 's'} below each ${rootId ? 'root' : 'artboard'} (deeper layers are counted in childCount). To see one part all the way down, call get_canvas with its id as rootId${outlined ? ' and detail "outline"' : ''}.`);
        return { content: [{ type: 'text', text }] };
      } catch (err) {
        return fail((err as Error).message);
      }
    },
  );

  server.registerTool(
    'get_selection',
    {
      title: 'Get user selection',
      description: 'Returns what each person with the document open has selected, with each selected subtree.',
      inputSchema: { doc: docParam, maxDepth: z.coerce.number().int().min(0).max(50).default(6), model: modelParam },
      annotations: { readOnlyHint: true },
    },
    async ({ doc, maxDepth, model }) => {
      const { room, agent } = open(doc, model);
      agent.look(room.humans().flatMap((h) => h.selection.filter((id) => room.doc.has(id))), 'Looking at your selection');
      const users = room.humans().map((h) => ({
        user: h.user.name,
        selection: h.selection.filter((id) => room.doc.has(id)).map((id) => compact(room.doc.getTree(id)[0]!, maxDepth, room.doc)),
      }));
      if (users.length === 0) return ok({ users, note: 'No editor is connected to this document.' });
      return ok({ users });
    },
  );

  server.registerTool(
    'create_nodes',
    {
      title: 'Create nodes',
      description:
        'Creates one or more node subtrees in a single atomic step. parentId null (or omitted) creates new artboards, auto-placed to the right of existing ones unless frame is given. A new node can wrap existing layers: "adopt" moves them into it, and with no parentId it goes where the first of them was, so one call can wrap layers in several places. Returns the new ids.',
      inputSchema: {
        doc: docParam,
        parentId: z.string().nullable().default(null).describe('Container to insert into; null for new artboards'),
        beforeId: z.string().nullable().default(null).describe('Insert before this sibling; null appends'),
        nodes: z.array(nodeSpec).min(1),
        model: modelParam,
      },
    },
    async ({ doc, parentId, beforeId, nodes: input, model }) => {
      const { room, agent } = open(doc, model);
      let preNodes: NodeSpec[];
      let sbWarnings: string[] = [];
      try {
        preNodes = nestFlat(input, (id) => room.doc.has(id)).map(withTypes);
        sbWarnings = await hydrateStorybookTree(room, services, preNodes, parentId);
      } catch (err) {
        return fail((err as Error).message);
      }
      return mutate(room, agent, 'create_nodes', (touched, report) => {
        const nodes = preNodes;
        const places = nodes.map((spec) => placeOf(room, spec, parentId, beforeId));
        throwIssues([...treeIssues(nodes), ...adoptIssues(room, nodes, places)]);
        const created = nodes.map((spec, i) => createTree(room, agent.identity.origin, spec, places[i]!.parentId, places[i]!.beforeId, touched));
        const roots = created.map((c) => c.id);
        // `touched` is in creation (document) order, so the cursor visits parents before children.
        Object.assign(report, {
          kind: 'create',
          roots,
          flash: roots,
          action: places[0]!.parentId
            ? `Adding ${plural(touched.size, 'node')} to ${nameOf(room, places[0]!.parentId)}`
            : `Creating ${created.map((c) => c.name).join(', ')}`,
        });
        const warnings = [...sbWarnings, ...themeWarnings(room, touched), ...iconWarnings(room, touched), ...invokerWarnings(room, touched), ...accessibilityWarnings(room, touched)];
        return {
          created,
          ...(warnings.length && { warnings }),
          ...(remindSkill && !identity.readStyleGuide && { note: SKILL_REMINDER }),
        };
      });
    },
  );

  server.registerTool(
    'update_nodes',
    {
      title: 'Update nodes',
      description:
        'Applies patches to existing nodes in one atomic step. styles/attributes are merged; a null value removes that property. frame applies to artboards only.',
      inputSchema: {
        doc: docParam,
        updates: z
          .array(
            strictObject({
              id: z.string(),
              type: z
                .enum(['frame', 'text'])
                .optional()
                .describe("The node's type as get_canvas shows it. Never changed: accepted when it matches, so a node copied from get_canvas can be sent back"),
              name: z.string().optional(),
              tag: z.string().optional(),
              text: z.string().optional(),
              hidden: z.boolean().optional(),
              locked: z.boolean().optional(),
              frame: frameSchema.optional(),
              theme: z.string().nullable().optional().describe(`${THEME_PARAM}; null removes it`),
              styles: z.record(z.string(), styleValue().nullable()).optional().describe(AUTHORED_STYLES),
              breakpoints: z
                .partialRecord(breakpointKey, z.record(z.string(), z.string().nullable()).nullable())
                .optional()
                .describe(`${BREAKPOINT_STYLES}; merged like styles, null clears a whole breakpoint`),
              states: z
                .partialRecord(stateKey, z.record(z.string(), z.string().nullable()).nullable())
                .optional()
                .describe(`${STATE_STYLES}; merged like styles, null clears a whole state`),
              attributes: z.record(z.string(), z.string().nullable()).optional(),
              component: z.boolean().optional().describe('true makes this layer a component; false unmarks one that has no instances'),
              bind: strictObject({
                text: z.string().nullable().optional(),
                styles: z.record(z.string(), z.string().nullable()).nullable().optional(),
                attributes: z.record(z.string(), z.string().nullable()).nullable().optional(),
                slot: z.string().nullable().optional(),
              })
                .nullable()
                .optional()
                .describe(
                  'Inside a component: {"text": "buttonLabel"} exposes text as a prop; {"styles": {"height": "barHeight"}} exposes a style; {"attributes": {"aria-current": "current"}} an attribute; {"slot": "children"} marks a container frame as a slot instances can fill. Prop names are camelCase; null removes a binding, or all of them',
                ),
              slot: z.string().nullable().optional().describe('On a direct child of an instance or slotted Storybook component: which named slot it fills; null resets to the default slot'),
              props: z
                .record(z.string(), z.string().nullable())
                .optional()
.describe("An instance's prop values, merged (a style prop takes a CSS value, and \"\" shows the component's; an attribute prop set to \"\" leaves the attribute off); null goes back to the component's own"),
              instance: strictObject({
                component: z.string().describe("The component's id, or its name"),
                props: z.record(z.string(), z.string()).optional().describe('Only for text the layer does not already hold'),
              })
                .nullable()
                .optional()
                .describe(
                  '{"component": "<name or id>"} turns this existing layer into an instance of that component, in place: its own text fills the props and the component\'s layers replace its own. null detaches an instance into ordinary layers under the same id; send it with only the id',
                ),
              storybook: strictObject({
                storyId: z.string().optional(),
                title: z.string().nullable().optional(),
                args: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).optional(),
                snapshot: strictObject({ src: z.string(), width: z.number(), height: z.number() }).nullable().optional(),
                live: z.boolean().optional(),
              })
                .nullable()
                .optional()
                .describe('Updates a Storybook component storyId or args (merged per key; set a key to null to clear it back to the story default). Snapshot re-captures automatically when Storybook is connected'),
            }),
          )
          .min(1),
        model: modelParam,
      },
    },
    async ({ doc, updates, model }) => {
      const { room, agent } = open(doc, model);
      const sbUrl = room.doc.getStorybookUrl();
      const sbWarnings: string[] = [];
      if (sbUrl && services.storybook) {
        try {
          for (const u of updates) {
            const existingNode = room.doc.getNode(u.id);
            const current = existingNode?.storybook;
            const widthChanged = current && u.styles?.width !== undefined && u.styles.width !== existingNode?.styles.width;
            const storyOrArgsChanged = Boolean(
              u.storybook && u.storybook.snapshot === undefined && (u.storybook.storyId !== undefined || u.storybook.args !== undefined),
            );
            if (!storyOrArgsChanged && !widthChanged) continue;
            const merged = u.storybook
              ? current
                ? mergeStorybookRef(current, u.storybook as StorybookPatch)
                : u.storybook.storyId
                  ? {
                      storyId: u.storybook.storyId,
                      args: Object.fromEntries(Object.entries(u.storybook.args ?? {}).filter(([, v]) => v !== null)) as Record<string, StorybookArgValue>,
                    }
                  : null
              : current ?? null;
            if (!merged) continue;
            const mergedStyles = { ...existingNode?.styles, ...u.styles };
            const { width, fillWidth } = storybookCaptureSize(room, mergedStyles, docAncestorsOf(room, existingNode?.parentId ?? null));
            const rendered = await services.storybook.renderStory(sbUrl, merged.storyId, { args: merged.args, width, fillWidth });
            sbWarnings.push(...storybookArgWarnings(merged.storyId, u.storybook?.args, rendered));
            u.storybook = { ...(u.storybook ?? {}), snapshot: rendered.snapshot };
          }
        } catch (err) {
          return fail((err as Error).message);
        }
      }
      return mutate(room, agent, 'update_nodes', (touched, report) => {
        const only = updates.length === 1 ? updates[0]! : undefined;
        if (only?.text !== undefined) Object.assign(report, { kind: 'text', action: `Writing ${nameOf(room, only.id)}` });
        else if (only) report.action = `${only.styles || only.breakpoints || only.states ? 'Styling' : 'Editing'} ${nameOf(room, only.id)}`;
        else report.action = `${updates.every((u) => u.styles || u.breakpoints || u.states) ? 'Styling' : 'Editing'} ${plural(updates.length, 'node')}`;
        throwIssues(
          updates.flatMap((u, i) => {
            const node = room.doc.getNode(u.id);
            const issues = [
              ...(node ? [] : [`Node ${u.id} not found`]),
              ...(node && u.type && u.type !== node.type
                ? [
                    `"${node.name}" is a ${node.type} layer, and a layer's type can't change. ${
                      node.type === 'text' ? 'For mixed styles, make a frame with this tag holding text children' : 'Give it a text child, or create a text node in its place'
                    }, or leave type out`,
                  ]
                : []),
              ...(node && u.tag ? [tagIssue(node.type, u.tag) ?? []].flat() : []),
              ...(u.styles ? styleIssues(u.styles) : []),
              ...(u.breakpoints ? breakpointIssues(u.breakpoints) : []),
              ...(u.states ? stateIssues(u.states) : []),
              ...(u.attributes ? attributeIssues(u.attributes) : []),
            ];
            return issues.map((m) => `updates[${i}]: ${m}`);
          }),
        );
        const converted: Array<Record<string, unknown>> = [];
        const mismatched: string[] = [];
        updates.forEach(({ id, instance, type: _type, ...patch }, i) => {
          touched.add(id);
          if (!instance) return room.doc.updateNode(id, { ...patch, ...(instance === null && { instance }) } as NodePatch, agent.identity.origin);
          // An existing layer becomes an instance where it stands; what it held is matched to the component's props.
          const { props, ...rest } = patch;
          const given = Object.fromEntries(Object.entries(props ?? {}).filter((entry): entry is [string, string] => entry[1] !== null));
          const component = resolveComponent(room, instance.component);
          const name = nameOf(room, id);
          const match = room.doc.convertToInstance(id, { component, props: { ...instance.props, ...given } }, agent.identity.origin);
          if (Object.values(rest).some((value) => value !== undefined)) room.doc.updateNode(id, rest as NodePatch, agent.identity.origin);
          // Showing the component's text in another layer's place is wrong content, not a loss to report: refuse, with what to pass.
          if (match.defaulted.length) {
            mismatched.push(
              `updates[${i}]: "${name}" (${id}) isn't built like "${nameOf(room, component)}", so nothing in it supplies ${match.defaulted.join(', ')}: the instance would show the component's own text there. Pass ${match.defaulted.length === 1 ? 'it' : 'them'} in instance.props${match.droppedText.length ? ` (its text that found no prop: ${some(match.droppedText.map((t) => JSON.stringify(t)))})` : ''}`,
            );
          }
          converted.push({
            id,
            props: match.props,
            ...(match.droppedText.length && { droppedText: some(match.droppedText) }),
            ...(match.changedLayers.length && { changedLayers: some(match.changedLayers) }),
            ...(match.addedAttributes.length && { addedAttributes: match.addedAttributes }),
          });
        });
        throwIssues(mismatched);
        const lossy = converted.some((c) => c.droppedText || c.changedLayers || c.addedAttributes);
        const warnings = [
          ...sbWarnings,
          ...backgroundWarnings(room, updates),
          ...inheritedWarnings(room, updates),
          ...themeWarnings(room, updates.filter((u) => u.theme).map((u) => u.id)),
          ...iconWarnings(room, touched),
          ...invokerWarnings(room, touched),
          ...accessibilityWarnings(room, touched),
        ];
        const restyled = updates.some((u) => u.styles || u.breakpoints || u.states);
        return {
          updated: updates.map((u) => u.id),
          ...(converted.length && { converted }),
          ...(lossy && { convertedNote: CONVERT_NOTE }),
          ...(warnings.length && { warnings }),
          ...(remindSkill && restyled && !identity.readStyleGuide && { note: SKILL_REMINDER }),
        };
      });
    },
  );

  server.registerTool(
    'move_node',
    {
      title: 'Move node',
      description: 'Moves a node to a new parent and/or position among its siblings.',
      inputSchema: {
        doc: docParam,
        id: z.string(),
        parentId: z.string().nullable().describe('New parent; null makes it a top-level artboard'),
        beforeId: z.string().nullable().default(null).describe('Insert before this sibling; null appends'),
        model: modelParam,
      },
    },
    async ({ doc, id, parentId, beforeId, model }) => {
      const { room, agent } = open(doc, model);
      return mutate(room, agent, 'move_node', (touched, report) => {
        report.action = `Moving ${nameOf(room, id)}`;
        room.doc.moveNode(id, parentId, beforeId, agent.identity.origin);
        touched.add(id);
        return { moved: id };
      });
    },
  );

  server.registerTool(
    'duplicate_node',
    {
      title: 'Duplicate node',
      description:
        'Deep-copies a node and its subtree with fresh ids, and returns ids: a map from every original node id to its copy, so you can edit the copy without reading it again. A copy of a component is an instance of it. A copied artboard lands to the right of the artboards on its row; pass frame (e.g. {"width": 390}) to clone it at another width, which previews its breakpoint overrides. Other nodes are inserted right after the original.',
      inputSchema: {
        doc: docParam,
        id: z.string(),
        name: z.string().optional().describe("Name for the copy; defaults to the original's"),
        frame: frameSchema.optional().describe('Artboards only: placement/size overrides for the copy'),
        model: modelParam,
      },
    },
    async ({ doc, id, name, frame, model }) => {
      const { room, agent } = open(doc, model);
      return mutate(room, agent, 'duplicate_node', (touched, report) => {
        const copy = room.doc.duplicateNode(id, { name, frame }, agent.identity.origin);
        touched.add(copy);
        for (const d of room.doc.getDescendantIds(copy)) touched.add(d);
        Object.assign(report, { kind: 'create', roots: [copy], flash: [copy], action: `Duplicating ${nameOf(room, id)}` });
        // The copy has the original's shape, so walking both trees pairs every node with its copy.
        // A component's copy is an instance of it, with no layers of its own to pair.
        const ids: Record<string, string> = {};
        const pair = (from: SceneTree, to: SceneTree) => {
          ids[from.id] = to.id;
          if (to.children.length === from.children.length) from.children.forEach((child, i) => pair(child, to.children[i]!));
        };
        pair(room.doc.getTree(id)[0]!, room.doc.getTree(copy)[0]!);
        return { id: copy, ids };
      });
    },
  );

  server.registerTool(
    'align_nodes',
    {
      title: 'Align nodes',
      description:
        "Aligns nodes to an edge or center. Artboards (two or more) line up by canvas frame. Elements are aligned with CSS through their flex or grid parent: the flex main axis sets the parent's justifyContent (affecting all its children), the cross axis sets the child's alignSelf, and grid children get justifySelf/alignSelf. Fails if a parent is not a flex or grid container.",
      inputSchema: {
        doc: docParam,
        ids: z.array(z.string()).min(1),
        align: z.enum(ALIGNMENTS).describe('left/center/right are horizontal, top/middle/bottom vertical'),
        model: modelParam,
      },
    },
    async ({ doc, ids, align, model }) => {
      const { room, agent } = open(doc, model);
      return mutate(room, agent, 'align_nodes', (touched, report) => {
        report.action = `Aligning ${ids.length === 1 ? nameOf(room, ids[0]) : plural(ids.length, 'node')} ${align}`;
        report.focus = ids;
        const changed = room.doc.alignNodes(ids, align, agent.identity.origin);
        for (const id of changed) touched.add(id);
        return { changed };
      });
    },
  );

  server.registerTool(
    'distribute_nodes',
    {
      title: 'Distribute nodes',
      description:
        'Spaces nodes evenly along an axis. Artboards (three or more) get equal gaps between their frames, the outermost staying put. Flex children set justifyContent: space-between on their parent when the axis is its main axis. Fails for grid children and for the flex cross axis.',
      inputSchema: { doc: docParam, ids: z.array(z.string()).min(1), axis: z.enum(AXES), model: modelParam },
    },
    async ({ doc, ids, axis, model }) => {
      const { room, agent } = open(doc, model);
      return mutate(room, agent, 'distribute_nodes', (touched, report) => {
        report.action = `Distributing ${plural(ids.length, 'node')} ${axis}ly`;
        report.focus = ids;
        const changed = room.doc.distributeNodes(ids, axis, agent.identity.origin);
        for (const id of changed) touched.add(id);
        return { changed };
      });
    },
  );

  server.registerTool(
    'delete_nodes',
    {
      title: 'Delete nodes',
      description: 'Deletes nodes and all their descendants in one atomic step.',
      inputSchema: { doc: docParam, ids: z.array(z.string()).min(1), model: modelParam },
      annotations: { destructiveHint: true },
    },
    async ({ doc, ids, model }) => {
      const { room, agent } = open(doc, model);
      const missing = ids.filter((id) => !room.doc.has(id));
      if (missing.length) return fail(`Unknown node ids: ${missing.join(', ')}`);
      return mutate(room, agent, 'delete_nodes', (_touched, report) => {
        // The cursor lands on whatever contained the deleted nodes.
        report.focus = [...new Set(ids.flatMap((id) => room.doc.getNode(id)?.parentId ?? []))];
        report.action = `Deleting ${plural(ids.length, 'node')}`;
        room.doc.deleteNodes(ids, agent.identity.origin);
        return { deleted: ids };
      });
    },
  );

  server.registerTool(
    'undo_agent_change',
    {
      title: 'Undo last agent change',
      description:
        'Reverts your most recent tool call (create/update/move/delete). Edits by people and by other agents are not affected.',
      inputSchema: { doc: docParam, model: modelParam },
    },
    async ({ doc, model }) => {
      const { agent } = open(doc, model);
      agent.look([], 'Undoing last change');
      if (!agent.undo.canUndo()) return fail('Nothing to undo');
      agent.undo.undo();
      return ok({ undone: true, remaining: agent.undo.undoStack.length });
    },
  );

  server.registerTool(
    'list_tokens',
    {
      title: 'List design tokens',
      description:
        'Lists design tokens with the CSS value to use in styles, e.g. "var(--space-4)".',
      inputSchema: {
        doc: docParam,
        group: z.string().optional().describe('Filter by top-level group: color, space, radius, font-family, font-size, …'),
        theme: z.string().optional().describe('List every token this theme overrides (without it, each theme shows only its main colors and its non-color overrides)'),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ doc, group, theme }) => {
      // The document's own tokens and its Google Fonts (as font-family tokens) are included.
      const { doc: document } = rooms.get(doc);
      const own = document.getTokens();
      const set = document.tokenSet();
      const tokens = flattenTokens(set.tokens)
        // Weft's first color names (color.text…) are aliases kept for rendering only: agents use the roles.
        .filter((t) => (!group || t.path[0] === group) && !legacyColorRole(t.name))
        .map((t) => ({
          name: t.name,
          use: `var(${t.cssVar})`,
          type: t.type,
          value: t.value,
          ...(t.name in own && { document: true }),
        }));
      // Each theme's overrides; a frame with that theme uses them in place of the values above.
      const modes = set.modes ?? {};
      if (theme !== undefined && !(theme in modes)) return fail(`Unknown theme "${theme}". Themes: ${Object.keys(modes).join(', ')}`);
      // Every theme declares every color role, so a document with many themes listed thousands of values
      // (48,000 characters for 19 themes): a model shown part of that read asks for it again. In brief, a theme is
      // the colors that set its look and whatever else it changes; "theme" lists one in full.
      const brief = theme === undefined && Object.keys(modes).length > 2;
      const themes = Object.fromEntries(
        Object.entries(modes)
          .filter(([name]) => theme === undefined || name === theme)
          .map(([name, overrides]) => [
            name,
            Object.fromEntries(
              flattenTokens(overrides)
                .filter((t) => (!group || t.path[0] === group) && (!brief || t.path[0] !== 'color' || THEME_BRIEF_COLORS.has(t.name)))
                .map((t) => [t.name, t.value]),
            ),
          ]),
      );
      const note = brief ? { note: 'Each theme shows only its main colors and the other tokens it changes. list_tokens with "theme" lists all of one.' } : {};
      return okCompact({ ...note, tokens, themes });
    },
  );

  server.registerTool(
    'set_tokens',
    {
      title: 'Set design tokens',
      description: `Sets this document's design tokens. Colors are the Material 3 color roles (${COLOR_ROLES.length}: color.primary, color.on-surface, color.surface-container-high…; Material's md.sys.color.<role>), which every document has. For a brand palette, pass "seed" (one hex color): it generates every role from it, light (the document's colors) and dark (the built-in "dark" theme), with contrast built in, like Material Theme Builder; "variant" picks how (${SCHEME_VARIANT_NAMES.join(', ')}; "fidelity" keeps the seed's own color for primary-container). With "seed" and "theme" ("ember"), it makes the theme pair "ember" and "ember-dark" instead. "tokens" changes single tokens: {"color.primary": "#c2410c"}; with "seed" in the same call they apply after it, so they override what it generated. Groups: ${DOCUMENT_TOKEN_GROUPS.join(', ')}; font-family only for the roles font-family.heading and font-family.body, pointed at a font add_fonts added ({"font-family.heading": "{font-family.fraunces}"}). An existing name overrides it everywhere it's used; a new name adds a token (style layers with roles, not new color tokens). "{group.name}" refers to another token. null removes one of the document's tokens, bringing back the default it replaced. With "theme", "tokens" override existing tokens only inside frames with that theme (creating it if new, or changing the built-in "dark"). For a pair, tokens set on "ember" that aren't colors (fonts, type, radius, spacing) also go to "ember-dark"; colors stay per theme, so set the dark accent with theme "ember-dark". "theme" with tokens null removes that theme. One atomic, undoable step.`,
      inputSchema: {
        doc: docParam,
        tokens: z
          .record(z.string(), z.string().nullable())
          .nullable()
          .optional()
          .describe('Token path → value, or null to remove one; null for all of them removes the theme'),
        seed: z.string().optional().describe('A hex color (#b85c38) to generate every color role from, light and dark'),
        variant: z.enum(SCHEME_VARIANT_NAMES as [SchemeVariant, ...SchemeVariant[]]).optional().describe('How the seed becomes roles (default tonal-spot, Material\'s default)'),
        theme: z.string().optional().describe('Kebab-case theme name (dark, ember, high-contrast); apply it with update_nodes {"theme"}'),
        model: modelParam,
      },
    },
    async ({ doc, tokens, seed, variant, theme, model }) => {
      const { room, agent } = open(doc, model);
      return mutate(room, agent, 'set_tokens', (_touched, report) => {
        if (tokens === null) {
          if (theme === undefined) throw new GridError('Pass the tokens to set, or a theme with tokens null to remove it');
          if (seed !== undefined) throw new GridError('tokens null removes a theme; leave out "seed"');
          report.action = `Removing the ${theme} theme`;
          room.doc.removeTheme(theme, agent.identity.origin);
          return { removedTheme: theme, themes: room.doc.getThemeNames() };
        }
        if (seed === undefined && tokens === undefined) throw new GridError('Pass "tokens" to set, a "seed" color, or both');
        const result: Record<string, unknown> = {};
        if (seed !== undefined) {
          const themes = room.doc.setSeedColor(seed, { theme, variant }, agent.identity.origin);
          const set = room.doc.tokenSet();
          // The light values of the roles most designs use; list_tokens has them all.
          const light = new Map(flattenTokens(theme === undefined ? set.tokens : set.modes![theme]!).map((t) => [t.name, t.value]));
          const KEY_ROLES = ['primary', 'on-primary', 'primary-container', 'surface', 'on-surface', 'on-surface-variant', 'surface-container', 'outline-variant'];
          Object.assign(result, { seed, ...(theme === undefined && { colors: 'document' }), themes });
          result.roles = Object.fromEntries(KEY_ROLES.map((role) => [`color.${role}`, light.get(`color.${role}`)]));
        }
        if (tokens) {
          // After the seed, so single tokens override what it generated.
          if (theme === undefined) room.doc.setTokens(tokens, agent.identity.origin);
          else room.doc.setTheme(theme, tokens, agent.identity.origin);
          // A theme's dark partner shares everything but colors, as the document's own tokens reach its dark theme:
          // fonts, type, radius and spacing are set once. Colors stay per theme (a light accent seldom passes on dark).
          const partner = theme !== undefined && theme !== 'dark' && !theme.endsWith('-dark') ? `${theme}-dark` : null;
          const shared = Object.fromEntries(Object.entries(tokens).filter(([path]) => !path.startsWith('color.')));
          if (partner && room.doc.getThemeNames().includes(partner) && Object.keys(shared).length) {
            room.doc.setTheme(partner, shared, agent.identity.origin);
            result.alsoIn = { theme: partner, tokens: Object.keys(shared) };
          }
          const paths = Object.keys(tokens);
          const set = room.doc.tokenSet();
          const flat = new Map(flattenTokens(theme === undefined ? set.tokens : set.modes![theme]!).map((t) => [t.name, t]));
          if (theme !== undefined) result.theme = theme;
          result.set = paths.filter((p) => tokens[p] !== null).map((p) => ({ name: p, use: `var(${flat.get(p)!.cssVar})`, value: flat.get(p)!.value }));
          if (paths.some((p) => tokens[p] === null)) result.removed = paths.filter((p) => tokens[p] === null);
        }
        const what = tokens ? plural(Object.keys(tokens).length, 'token') : '';
        report.action =
          seed !== undefined
            ? `${theme === undefined ? 'Coloring' : 'Theming'} from ${seed}${tokens ? ` and ${what}` : ''}${theme === undefined ? '' : ` (${theme})`}`
            : theme === undefined
              ? `Setting ${what}`
              : `Theming ${what} (${theme})`;
        return result;
      });
    },
  );

  server.registerTool(
    'get_layout',
    {
      title: 'Get rendered layout',
      description:
        "Measures nodes as actually rendered by the browser: boxes relative to their artboard (CSS px), key computed styles, and overflow flags. Defaults to the user selection, else all artboards. With no editor open, each artboard is measured at its own width in a headless browser, and there's no selection to default to.",
      inputSchema: {
        doc: docParam,
        ids: z.array(z.string()).optional(),
        includeDescendants: z.boolean().default(false),
        model: modelParam,
      },
      annotations: { readOnlyHint: true },
    },
    async ({ doc, ids, includeDescendants, model }) => {
      try {
        const { room, agent } = open(doc, model);
        agent.look(ids ?? [], ids?.length === 1 ? `Measuring ${nameOf(room, ids[0])}` : 'Measuring layout');
        const layout = room.hasEditorOpen
          ? await room.callEditor<LayoutBox[]>('getLayout', { ids, includeDescendants })
          : await measureHeadless(room, services, ids, includeDescendants);
        return ok({ nodes: layout });
      } catch (err) {
        return fail((err as Error).message);
      }
    },
  );

  server.registerTool(
    'select_nodes',
    {
      title: 'Select and show nodes',
      description: 'Selects nodes in every open editor and (by default) zooms the viewport to them, to show the user your work.',
      inputSchema: { doc: docParam, ids: z.array(z.string()), focus: z.boolean().default(true), model: modelParam },
    },
    async ({ doc, ids, focus, model }) => {
      const { room, agent } = open(doc, model);
      const missing = ids.filter((id) => !room.doc.has(id));
      if (missing.length) return fail(`Unknown node ids: ${missing.join(', ')}`);
      agent.look(ids, 'Showing you the result');
      const editors = room.notifyEditors('select', { ids, focus });
      return ok({ selected: ids, editors });
    },
  );

  server.registerTool(
    'import_image',
    {
      title: 'Import an image from a URL',
      description:
        "Fetches an image from a public http(s) URL into Weft's image store. From then on it's local: it works offline and is saved and exported with the document. Returns its src (asset:…) and pixel size, with an img node to copy into create_nodes (or set the src with update_nodes). Only use a URL the user gave you or that you have seen in a page or search result; a guessed URL fails or returns the wrong picture. PNG, JPEG, WebP, GIF or AVIF up to 10 MB; not SVG. Needs a network.",
      inputSchema: {
        doc: docParam,
        url: z.string().max(2000).describe('Address of the image file itself (https://…), not of a page that shows it'),
        model: modelParam,
      },
    },
    async ({ doc, url, model }) => {
      const { agent } = open(doc, model);
      agent.look([], 'Importing an image');
      try {
        const image = await services.images.import(url);
        const size = image.width && image.height ? { width: String(image.width), height: String(image.height) } : {};
        return ok({
          ...image,
          node: {
            type: 'frame',
            tag: 'img',
            name: 'Image',
            styles: { display: 'block', maxWidth: '100%', height: 'auto' },
            attributes: { src: image.src, alt: '<what the image shows, or "" if decorative>', ...size },
          },
          howTo: 'Keep width and height in attributes so the layout holds the image\'s shape. To crop into a fixed box, set width, height or aspectRatio in styles with objectFit "cover".',
        });
      } catch (err) {
        if (err instanceof ImportError) return fail(err.message);
        throw err;
      }
    },
  );

  server.registerTool(
    'import_model',
    {
      title: 'Import a 3D .glb model from a URL',
      description:
        "Fetches a binary glTF 2.0 (.glb) 3D model from a public http(s) URL into Weft's local asset store. Returns its src (asset:….glb) and a ready-to-use <weft-3d> node to copy into create_nodes. Up to 50 MB. For procedural 3D schematics without an external file, create a <weft-3d> node with a declarative JSON data-scene attribute instead.",
      inputSchema: {
        doc: docParam,
        url: z.string().max(2000).describe('Address of the .glb file (https://…)'),
        model: modelParam,
      },
    },
    async ({ doc, url, model }) => {
      const { agent } = open(doc, model);
      agent.look([], 'Importing a 3D model');
      try {
        const imported = await services.images.importModel(url);
        return ok({
          ...imported,
          node: {
            type: 'frame',
            tag: 'weft-3d',
            name: '3D Model',
            styles: { display: 'block', width: '100%', height: '420px' },
            attributes: {
              src: imported.src,
              alt: '<what the 3D model shows>',
              'camera-orbit': '34deg 72deg 6.4',
            },
          },
          howTo: 'Set width and height (or aspectRatio) in styles. Turn on Interact mode on the artboard to orbit and zoom live.',
        });
      } catch (err) {
        if (err instanceof ImportError) return fail(err.message);
        throw err;
      }
    },
  );

  server.registerTool(
    'search_icons',
    {
      title: 'Search Material Symbols icons',
      description:
        'Searches the bundled Material Symbols icon names (works offline) by name or meaning ("heart" finds favorite), most popular first. An icon is a text node whose text is the name, set in an icon font added with add_fonts; the result includes a node to copy.',
      inputSchema: {
        query: z.string().optional().describe('What the icon shows, e.g. "search", "heart", "chevron down"; omit for the most popular'),
        limit: z.coerce.number().int().min(1).max(50).default(12),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ query, limit }) =>
      ok({
        icons: searchIcons(query, limit).map(({ name, tags }) => ({ name, tags })),
        fonts: ICON_FONTS,
        node: {
          type: 'text',
          tag: 'span',
          name: 'Icon',
          text: '<icon name>',
          styles: { ...ICON_STYLES, fontFamily: `var(--font-family-${fontSlug(ICON_FONTS[0])})` },
          attributes: { 'aria-hidden': 'true' },
        },
        howTo: `Add the font once (add_fonts "${ICON_FONTS[0]}"), then create the node with the icon's name as its text. Set color and fontSize like text. Keep aria-hidden on decorative icons; an icon-only button needs its own aria-label.`,
      }),
  );

  server.registerTool(
    'search_fonts',
    {
      title: 'Search Google Fonts',
      description:
        'Searches the bundled Google Fonts catalog (works offline), most popular first. Returns each family with its category and available weights. Add the ones you use with add_fonts.',
      inputSchema: {
        query: z.string().optional().describe('Part of a family name, e.g. "playfair"; omit for the most popular'),
        category: z.enum(['sans-serif', 'serif', 'display', 'handwriting', 'monospace', 'icons']).optional(),
        limit: z.coerce.number().int().min(1).max(50).default(12),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ query, category, limit }) =>
      ok({ fonts: searchFonts(query, { category: category as FontCategory | undefined, limit }).map(({ family, category, weights, italic }) => ({ family, category, weights, italic })) }),
  );

  server.registerTool(
    'add_fonts',
    {
      title: 'Add Google Fonts',
      description:
        'Adds Google Fonts to the document (or more weights to one it has). Each becomes a token, e.g. "Playfair Display" → {font-family.playfair-display}: point a role at it with set_tokens {"font-family.heading": "{font-family.playfair-display}"} and style with var(--font-family-heading) (or font-family.body / var(--font-family-body)), so themes can swap it. Weights default to the usual 400–700 the family has. Fonts are cached locally after first use, so they keep working offline.',
      inputSchema: {
        doc: docParam,
        fonts: z.array(strictObject({ family: z.string(), weights: z.array(z.coerce.number().int()).optional() })).min(1).max(10),
        model: modelParam,
      },
    },
    async ({ doc, fonts, model }) => {
      const { room, agent } = open(doc, model);
      return mutate(room, agent, 'add_fonts', (_touched, report) => {
        const added = room.doc.addFonts(fonts, agent.identity.origin);
        report.action = `Adding ${added.map((f) => f.family).join(', ')}`;
        return { fonts: added, use: Object.fromEntries(added.map((f) => [f.family, `var(--font-family-${fontSlug(f.family)})`])) };
      });
    },
  );

  server.registerTool(
    'remove_fonts',
    {
      title: 'Remove fonts',
      description: 'Removes Google Fonts from the document. Text that used them falls back to the token fallback stack (e.g. system-ui, sans-serif).',
      inputSchema: { doc: docParam, families: z.array(z.string()).min(1), model: modelParam },
    },
    async ({ doc, families, model }) => {
      const { room, agent } = open(doc, model);
      return mutate(room, agent, 'remove_fonts', (_touched, report) => {
        room.doc.removeFonts(families, agent.identity.origin);
        report.action = `Removing ${families.join(', ')}`;
        return { removed: families, fonts: room.doc.getFonts() };
      });
    },
  );

  server.registerTool(
    'import_file',
    {
      title: 'Import a Weft file',
      description:
        "Adds the artboards from a saved Weft document (the JSON of a .weft or .weft.json file) to this document, beside the existing ones, with its fonts. One atomic, undoable step. Returns the new artboard ids.",
      inputSchema: {
        doc: docParam,
        json: z.string().max(20_000_000).describe('The file contents'),
        model: modelParam,
      },
    },
    async ({ doc, json, model }) => {
      const { room, agent } = open(doc, model);
      return mutate(room, agent, 'import_file', (touched, report) => {
        const file = readWeftFile(json);
        for (const [name, data] of Object.entries(file.assets)) {
          try {
            services.assets.put(Buffer.from(data, 'base64'), name);
          } catch (err) {
            throw err instanceof AssetError ? new GridError(err.message) : err;
          }
        }
        const ids = room.doc.importFile(file, agent.identity.origin);
        Object.assign(report, { kind: 'create', roots: ids, flash: ids, focus: ids, action: `Importing ${plural(ids.length, 'artboard')}` });
        ids.forEach((id) => touched.add(id));
        return { created: ids };
      });
    },
  );

  server.registerTool(
    'export_html',
    {
      title: 'Export an artboard as HTML',
      description:
        'Returns an artboard as a standalone HTML page: tokens, reset, styles as classes named after the layers, breakpoints as @media rules and states (:hover…), with the document\'s Google Fonts linked. It looks the same as get_screenshot. Use it when the user wants the code.',
      inputSchema: {
        doc: docParam,
        id: z.string().optional().describe('Artboard id; defaults to the first artboard'),
        model: modelParam,
      },
      annotations: { readOnlyHint: true },
    },
    async ({ doc, id, model }) => {
      try {
        const { room, agent } = open(doc, model);
        const targetId = id ?? room.doc.getChildren(null)[0]?.id;
        if (!targetId) return fail('This document has no artboards');
        agent.look([targetId], `Exporting ${nameOf(room, targetId)}`);
        const storybookFonts = await loadStorybookFonts(storybookGlobals(room.doc, targetId), (url) => services.images.stylesheet(url));
        return { content: [{ type: 'text', text: exportArtboardHTML(room.doc, targetId, { classes: true, storybookFonts }) }] };
      } catch (err) {
        if (err instanceof GridError) return fail(err.message);
        throw err;
      }
    },
  );

  server.registerTool(
    'export_code',
    {
      title: 'Export an artboard, component, or frame as React/TSX + CSS Modules',
      description:
        'Exports any artboard, Weft component, or frame as typed React/TypeScript (.tsx) components + semantic CSS Modules (.module.css) + tokens.css. Weft components export with typed props and slots; instances render as real <Component /> calls; Storybook layers export as real component imports and JSX tags with their args and slots.',
      inputSchema: {
        doc: docParam,
        id: z.string().optional().describe('Artboard, component, or frame id to export; defaults to the first artboard'),
        componentName: z.string().optional().describe('Override the exported PascalCase root component name'),
        storybookImports: z
          .record(z.string(), z.string())
          .optional()
          .describe('Optional map of Storybook title (e.g. "Components/Button") or storyId to import path (e.g. "@/components/ui/button")'),
        includeTokens: z.boolean().optional().describe('Include tokens.css with CSS variables and theme overrides (default true)'),
        model: modelParam,
      },
      annotations: { readOnlyHint: true },
    },
    async ({ doc, id, componentName, storybookImports, includeTokens, model }) => {
      try {
        const { room, agent } = open(doc, model);
        const targetId = id ?? room.doc.getChildren(null)[0]?.id;
        if (!targetId) return fail('This document has no artboards');
        agent.look([targetId], `Exporting React code for ${nameOf(room, targetId)}`);
        const result = exportReactCode(room.doc, targetId, { componentName, storybookImports, includeTokens });
        return ok(result);
      } catch (err) {
        if (err instanceof GridError) return fail(err.message);
        throw err;
      }
    },
  );

  server.registerTool(
    'get_screenshot',
    {
      title: 'Screenshot an artboard or node',
      description:
        'Renders an artboard (or one node within it) to a PNG exactly as the browser lays it out, plus the boxes of its children (x, y, width, height relative to the image, and overflows when content is clipped or spills well past its box). Works with no editor open. Pass width to render the artboard at another width (390 mobile, 768 tablet) and check its breakpoints. Pass grid: true to overlay a 10% coordinate grid (left/top %) on the PNG when placing graphics on a specific spot of an image. Use it after each section you build, and to compare with a reference image.',
      inputSchema: {
        doc: docParam,
        id: z.string().optional().describe('Artboard or node id; defaults to the first artboard'),
        width: z.coerce.number().int().min(200).max(3840).optional().describe("Render width in CSS px; defaults to the artboard's width"),
        depth: z.coerce.number().int().min(0).max(6).default(2).describe('Levels of child boxes to report'),
        image: z.boolean().default(true).describe('false returns only the boxes (sizes and overflow flags), far smaller than the PNG'),
        grid: z.boolean().default(false).describe('Overlay a 10% left/top coordinate grid on the PNG to place elements over an image (never modifies the document)'),
        model: modelParam,
      },
      annotations: { readOnlyHint: true },
    },
    async ({ doc, id, width, depth, image, grid, model }) => {
      try {
        const { room, agent } = open(doc, model);
        const targetId = id ?? room.doc.getChildren(null)[0]?.id;
        if (!targetId) return fail('This document has no artboards');
        if (!room.doc.has(targetId)) return fail(`Node ${targetId} not found`);
        let artboard = room.doc.getNode(targetId)!;
        while (artboard.parentId) artboard = room.doc.getNode(artboard.parentId)!;
        agent.look([targetId], `Looking at ${nameOf(room, targetId)}`);
        const renderWidth = width ?? artboard.frame!.width;
        const shot = await services.renderer.screenshot(renderHTML(room, artboard.id, renderWidth), {
          width: renderWidth,
          resource: renderResource(room, services),
          target: targetId === artboard.id ? undefined : targetId,
          depth,
          grid: image && grid,
        });
        const names = new Map(room.doc.getNodes().map((n) => [n.id, n.name]));
        const summary = {
          id: targetId,
          name: nameOf(room, targetId),
          artboard: artboard.id,
          renderWidth,
          size: { width: shot.width, height: shot.height },
          ...(shot.scale !== 1 && { imageScale: shot.scale }),
          ...(shot.truncated && { truncated: 'Only the top of this tall artboard is shown' }),
          boxes: shot.boxes.map((b) => ({ ...b, name: names.get(b.id) })),
        };
        const text = { type: 'text' as const, text: JSON.stringify(summary, null, 2) };
        if (!image) return { content: [text] };
        return { content: [{ type: 'image' as const, data: shot.png.toString('base64'), mimeType: 'image/png' }, text] };
      } catch (err) {
        return fail((err as Error).message);
      }
    },
  );

  const flowTarget = strictObject({
    id: z.string().optional().describe('Node id'),
    role: z.string().optional().describe('ARIA role: button, link, textbox, checkbox, combobox, dialog, heading, group…'),
    name: z.string().optional().describe('Accessible name, with role (a button\'s text, a field\'s label, a dialog\'s aria-label)'),
    label: z.string().optional().describe("A form field's label text"),
    text: z.string().optional().describe('Visible text'),
    exact: z.boolean().optional().describe('Match name, label or text exactly (default: case-insensitive substring)'),
  }).describe('What to act on: a node id, or how a person finds it (role + name is best)');

  server.registerTool(
    'test_flow',
    {
      title: 'Test a flow through an artboard',
      description:
        "Clicks, types and checks through an artboard's exported page in headless Chromium, the way a person would, with no editor open. Popovers, dialogs, details, selects and forms work natively; a link to another artboard (#id or #artboard-name) opens it. Returns each step's result (stops at the first failure), the ARIA snapshot where it ended, console errors and resources that didn't load, and screenshots of steps marked screenshot. Use it after building something interactive: open it, check what appears, close it, check focus.",
      inputSchema: {
        doc: docParam,
        id: z.string().optional().describe('Artboard to start on; defaults to the first artboard'),
        width: z.coerce.number().int().min(200).max(3840).optional().describe("Viewport width in CSS px; defaults to the artboard's width"),
        steps: z
          .array(
            strictObject({
              action: z
                .enum(FLOW_ACTIONS)
                .describe('click, hover, focus, fill (replace a field\'s text), press (a key, on the target or the page), select (an option), check, uncheck, expect'),
              target: flowTarget.optional(),
              text: z.string().optional().describe('fill: the text to enter; expect: text the target should contain'),
              key: z.string().optional().describe('press: Enter, Escape, Tab, Shift+Tab, ArrowDown, Space…'),
              value: z.string().optional().describe("select: an option's label or value; expect: a field's value"),
              state: z.enum(FLOW_STATES).optional().describe('expect: open/closed for dialogs, popovers and details; hidden also passes when nothing matches'),
              screenshot: z.boolean().optional().describe('Capture the page after this step (up to 4 per call)'),
            }),
          )
          .min(1)
          .max(40),
        model: modelParam,
      },
      annotations: { readOnlyHint: true },
    },
    async ({ doc, id, width, steps, model }) => {
      try {
        const issues = flowStepIssues(steps);
        if (issues.length) return fail(issues.join('\n'));
        const { room, agent } = open(doc, model);
        const artboards = room.doc.getChildren(null).filter((n) => n.frame);
        const startId = id ?? artboards[0]?.id;
        if (!startId) return fail('This document has no artboards');
        const start = artboards.find((a) => a.id === startId);
        if (!start) return fail(room.doc.has(startId) ? `${startId} isn't an artboard; pass the artboard it's in` : `Node ${startId} not found`);
        agent.look([start.id], `Testing ${start.name}`);
        const page = (board: { id: string; name: string }): FlowPage => ({ id: board.id, name: board.name, html: renderHTML(room, board.id, width) });
        const viewportWidth = width ?? start.frame!.width;
        const result = await runFlow(services.renderer, page(start), steps, {
          width: viewportWidth,
          height: Math.max(800, start.frame!.heightMode === 'fixed' ? start.frame!.height : 0),
          resource: renderResource(room, services),
          link: (href) => {
            const target = linkedArtboard(href, artboards);
            return target ? page(artboards.find((a) => a.id === target)!) : null;
          },
        });
        const failed = result.steps.find((s) => !s.ok);
        const summary = {
          passed: result.passed,
          ...(failed && { failedAt: `steps[${failed.step}] (${failed.action}${failed.target ? ` ${failed.target}` : ''}): ${failed.error}` }),
          ...(result.steps.length < steps.length && { skipped: steps.slice(result.steps.length).map((s, i) => `steps[${result.steps.length + i}] ${s.action}${s.target ? ` ${describeTarget(s.target)}` : ''}`) }),
          steps: result.steps,
          endedOn: result.artboard,
          ...(result.errors.length && { errors: result.errors }),
          snapshot: result.snapshot,
        };
        const content: Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }> = [{ type: 'text', text: JSON.stringify(summary, null, 2) }];
        for (const shot of result.screenshots) {
          content.push({ type: 'text', text: `After steps[${shot.step}]:` }, { type: 'image', data: shot.png.toString('base64'), mimeType: 'image/png' });
        }
        return { content };
      } catch (err) {
        return fail((err as Error).message);
      }
    },
  );

  server.registerTool(
    'storybook_components',
    {
      title: 'Browse & inspect Storybook components',
      description:
        'Connects to a running Storybook server (e.g. http://localhost:6006), searches available stories, or inspects one storyId to get its real props (argTypes + initialArgs) and a ready-to-use create_nodes node. Use this before placing real Storybook components onto the canvas.',
      inputSchema: {
        doc: docParam,
        url: z.string().optional().describe('Storybook server URL (e.g. "http://localhost:6006"); saved on the document when given'),
        query: z
          .string()
          .optional()
          .describe('Filter stories by title, name, or id (substring match; supports comma-separated terms like "Button, Tag, Tile")'),
        storyId: z.string().optional().describe('Inspect one story id to get its argTypes, default args, and initial 2× snapshot'),
        model: modelParam,
      },
      annotations: { readOnlyHint: false },
    },
    async ({ doc, url, query, storyId, model }) => {
      try {
        const { room, agent } = open(doc, model);
        if (!services.storybook) return fail('Storybook bridge is not available on this server');
        const targetUrl = url ? room.doc.setStorybookUrl(url, agent.identity.origin)! : room.doc.getStorybookUrl();
        if (!targetUrl) {
          return fail('No Storybook URL is configured for this document yet. Pass url (e.g. "http://localhost:6006") or connect in the Components panel.');
        }
        const index = await services.storybook.fetchIndex(targetUrl);
        if (storyId) {
          const entry = index.stories.find((s) => s.id === storyId);
          if (!entry && index.stories.length > 0) {
            const suggestions = suggestStoryIds(storyId, index.stories);
            return fail(
              `Story "${storyId}" was not found in Storybook at ${index.url}.${suggestions.length ? ` Did you mean: ${suggestions.join(', ')}?` : ' Call storybook_components with a query to list available stories.'}`,
            );
          }
          const rendered = await services.storybook.inspectStory(index.url, storyId);
          return ok({
            url: index.url,
            story: {
              id: storyId,
              title: entry?.title ?? storyId,
              name: entry?.name ?? 'Default',
              argTypes: rendered.argTypes,
              initialArgs: rendered.initialArgs,
              ...(rendered.snapshot.slots?.length ? { slots: rendered.snapshot.slots } : {}),
              snapshot: { src: rendered.snapshot.src, width: rendered.snapshot.width, height: rendered.snapshot.height },
            },
            example: {
              type: 'frame',
              name: entry ? `${entry.title.split('/').at(-1)} / ${entry.name}` : storyId,
              storybook: {
                storyId,
                title: entry?.title ?? storyId,
                args: rendered.initialArgs,
              },
            },
          });
        }
        const rawQ = query?.trim() ?? '';
        const terms = rawQ
          .split(',')
          .map((t) => t.trim().toLowerCase())
          .filter(Boolean);
        const brief = (s: { id: string; title: string; name: string }) => ({ id: s.id, title: s.title, name: s.name });
        const pickDefaultStory = (list: Array<{ id: string; name: string }>) =>
          (list.find((s) => /^(default|primary|basic|playground)$/i.test(s.name.trim())) ?? list[0])!.id;
        const groupedComponents = () => {
          const byTitle = new Map<string, Array<{ id: string; name: string }>>();
          for (const s of index.stories) {
            const list = byTitle.get(s.title) ?? [];
            list.push({ id: s.id, name: s.name });
            byTitle.set(s.title, list);
          }
          return [...byTitle.entries()].map(([title, list]) => ({
            title,
            defaultStoryId: pickDefaultStory(list),
            stories: list.length,
          }));
        };
        const hint =
          'Pick only the 2-5 components you need, inspect their storyId (or search multiple at once with comma-separated query like "Button, Tag, Tile"), then build with create_nodes — do not browse the whole catalog. Set styles.width ("100%" or "360px") for full-width components.';

        if (terms.length === 0 && index.stories.length > 60) {
          const components = groupedComponents();
          return ok({
            url: index.url,
            total: index.stories.length,
            componentCount: components.length,
            components,
            hint,
          });
        }

        const matches = terms.length
          ? index.stories.filter((s) => {
              const title = s.title.toLowerCase();
              const name = s.name.toLowerCase();
              const id = s.id.toLowerCase();
              return terms.some((t) => title.includes(t) || name.includes(t) || id.includes(t));
            })
          : index.stories;
        return ok({
          url: index.url,
          total: index.stories.length,
          shown: Math.min(matches.length, 60),
          stories: matches.slice(0, 60).map(brief),
          ...(matches.length === 0 ? { components: groupedComponents().map((c) => c.title) } : {}),
          hint,
        });
      } catch (err) {
        return fail((err as Error).message);
      }
    },
  );

  return server;
}
