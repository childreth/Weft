import { TEXT_ROLES } from '@weft/core';

/**
 * Prompt profiles: what Assist sends a model. `full` is the normal prompt (the
 * server instructions, every tool with its whole description, the selection
 * with every style), written for a general model that has to be told how Weft
 * works each time. `small` is for a model fine-tuned on Weft: a few lines of
 * instructions, the tools quick fixes need with one-line descriptions, and the
 * selection with only layout, text and background styles. What it learned replaces
 * what the full prompt explains.
 *
 * A model is trained on what it will be sent, so Assist (for a tuned model) and
 * `evals/traces/export.mts --profile small` (building its training data) both
 * build the small prompt here, and must never build it anywhere else.
 */

export type ProfileName = 'full' | 'small';
export const PROFILE_NAMES: readonly ProfileName[] = ['full', 'small'];

/** A model you built for Weft (`weft-…`, `user/weft-…`, or `hf.co/user/weft-…`) gets the small profile unless a request says otherwise. */
export const TUNED_MODEL = /(?:^|\/)weft-/i;

export function profileFor(model: string, requested?: string): ProfileName {
  if (requested === 'full' || requested === 'small') return requested;
  return TUNED_MODEL.test(model) ? 'small' : 'full';
}

/**
 * The tools a quick fix uses: change layers, wrap them (`adopt`), remove them,
 * revert its last change (`undo_agent_change`), read more when the selection
 * isn't enough, and measure what the browser drew (`get_layout`: overflow and
 * real sizes, which stored styles don't show; the second most used tool in
 * traces). `delete_nodes` and `get_canvas` are there partly so the model still
 * has to choose.
 */
export const SMALL_TOOLS: readonly string[] = ['update_nodes', 'create_nodes', 'delete_nodes', 'undo_agent_change', 'get_canvas', 'get_layout'];

/**
 * Picks and trims the small profile's tools. `undo_agent_change` is only
 * offered when the session already has an edit to revert (`canUndo`), so a
 * small model can't misfire it on a fresh single-turn request ("this used to
 * be laid out properly").
 */
export function smallTools<T extends { function: { name: string; description: string; parameters: Json } }>(
  tools: readonly T[],
  options?: { canUndo?: boolean },
): T[] {
  return tools
    .filter((t) => SMALL_TOOLS.includes(t.function.name) && (options?.canUndo || t.function.name !== 'undo_agent_change'))
    .map(smallTool);
}

/** Styles that decide layout, text styling and surfaces (for hairline grids and contrast). Other decoration is left out. */
const SMALL_STYLE =
  /^(display|position|inset|top|right|bottom|left|zIndex|flex.*|grid.*|gap|rowGap|columnGap|align.*|justify.*|place.*|order|(min|max)?(Width|Height)|width|height|overflow.*|padding.*|margin.*|boxSizing|aspectRatio|listStyle.*|fontSize|fontWeight|lineHeight|letterSpacing|color|textAlign|backgroundColor)$/;

type Json = Record<string, unknown>;

const smallStyles = (styles: unknown): Json | undefined => {
  if (!styles || typeof styles !== 'object') return undefined;
  const kept = Object.fromEntries(Object.entries(styles as Json).filter(([name]) => SMALL_STYLE.test(name)));
  return Object.keys(kept).length ? kept : undefined;
};

/** A selected layer (as `compact` gives it) with only its layout, text and background styles, here and in its breakpoints; states are dropped. */
export function smallSelection(node: Json): Json {
  const out: Json = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === 'states') continue;
    if (key === 'styles') {
      const kept = smallStyles(value);
      if (kept) out.styles = kept;
    } else if (key === 'breakpoints' && value && typeof value === 'object') {
      const kept = Object.fromEntries(Object.entries(value as Json).flatMap(([bp, styles]) => (smallStyles(styles) ? [[bp, smallStyles(styles)]] : [])));
      if (Object.keys(kept).length) out.breakpoints = kept;
    } else if (key === 'children' && Array.isArray(value)) out.children = value.map((c) => smallSelection(c as Json));
    else if (key === 'parent' && value && typeof value === 'object') out.parent = smallSelection(value as Json);
    else out[key] = value;
  }
  return out;
}

/**
 * The selection as a prompt shows it. Assist records each selected layer with
 * its `parent` inline (a summary: no children, `childCount` instead), so a trace
 * can be rebuilt for any profile; this is where that turns into prompt.
 *
 * A parent is shown only when two or more selected layers share it: selected
 * siblings ("space these out") are laid out by it, and without it a model had
 * no id for the layer whose gap does that (4B models kept 1–2 of 10 such fixes;
 * with it, 8–9). A single selected layer is usually the one to change, and
 * showing its parent too sent models there: on 60 layout fixes, adding parents
 * to every selected layer took one from 23 to 10 of 50 where the layer itself
 * was selected.
 */
export function selectionParts(selected: Json[]): { layers: Json[]; parents: Json[] } {
  const parentOf = (layer: Json) => (layer.parent && typeof layer.parent === 'object' ? (layer.parent as Json) : undefined);
  const siblings = new Map<string, number>();
  for (const layer of selected) {
    const id = parentOf(layer)?.id as string | undefined;
    if (id) siblings.set(id, (siblings.get(id) ?? 0) + 1);
  }
  const parents = new Map<string, Json>();
  const layers = selected.map(({ parent: _parent, ...layer }, i) => {
    const p = parentOf(selected[i]!);
    if (!p || (siblings.get(p.id as string) ?? 0) < 2) return layer;
    parents.set(p.id as string, p);
    return { ...layer, parentId: p.id };
  });
  // A parent that is itself selected is already shown in full.
  const shown = new Set(layers.map((l) => l.id));
  return { layers, parents: [...parents.values()].filter((p) => !shown.has(p.id as string)) };
}

/** What the prompts say about the parents, after the selection. */
export function parentsText(parents: Json[]): string {
  return parents.length
    ? `\n\nThe selected layers with a parentId share this parent, which lays them out: a fix to how they sit together (gap, direction, columns, alignment) goes on it.\n${JSON.stringify(parents)}`
    : '';
}

/** The small profile's system prompt around the selected layers (already trimmed with `smallSelection`). */
export function smallSystemPrompt(selected: Json[]): string {
  const { layers, parents } = selectionParts(selected);
  const selection = selected.length
    ? `Selected layers ("this", "these" and "it" mean them), with their layout and text styles:\n${JSON.stringify(layers)}${parentsText(parents)}`
    : 'Nothing is selected. Call get_canvas to read the document.';
  return `You make small fixes to a design in Weft, whose layers are HTML elements styled with CSS. Make the change the user asks for in as few calls as possible, using node ids exactly as given. Then say in one sentence what you changed.
Text roles are ${TEXT_ROLES.join(', ')}: set fontSize, fontWeight, lineHeight and letterSpacing to var(--font-size-<role>), var(--font-weight-<role>), var(--line-height-<role>) and var(--letter-spacing-<role>); for colors use tokens like var(--color-on-surface), var(--color-on-surface-variant) or var(--color-primary).

${selection}`;
}

/** Schema keys that tell a model nothing it needs: Weft checks them anyway, and refuses with a reason. */
const QUIET_KEYS = new Set(['$schema', 'default', 'minItems', 'maxItems', 'minimum', 'maximum', 'exclusiveMinimum', 'maxLength', 'pattern']);

/**
 * Arguments the small profile doesn't show, by tool: added after the tuned models were trained, so showing them
 * would change the tool list a model learned on and make its scores incomparable. The server still takes them.
 * `create_nodes`' flat list (`key` / `parent`) is for building whole pages; the small profile makes small fixes.
 */
const SMALL_HIDDEN: Record<string, readonly string[]> = { create_nodes: ['key', 'parent'] };

/**
 * A tool with its descriptions cut to their first sentence, at every level, and
 * the schema keys that say nothing to a model (limits, `additionalProperties:
 * false`, `propertyNames` that are just strings) left out. Names, types, enums
 * and required fields stay, and the server still checks every call in full. A
 * tuned model learned the rest from examples.
 */
export function smallTool<T extends { function: { name: string; description: string; parameters: Json } }>(tool: T): T {
  /** `names` is true for a `properties` map, whose keys are property names, not schema keywords. */
  const hidden = SMALL_HIDDEN[tool.function.name] ?? [];
  const trim = (value: unknown, names = false): unknown => {
    if (Array.isArray(value)) return value.map((v) => trim(v));
    if (!value || typeof value !== 'object') return value;
    const out: Json = {};
    for (const [key, v] of Object.entries(value as Json)) {
      if (names) {
        if (!hidden.includes(key)) out[key] = trim(v);
      }
      else if (QUIET_KEYS.has(key) || (key === 'additionalProperties' && v === false)) continue;
      else if (key === 'propertyNames' && JSON.stringify(v) === '{"type":"string"}') continue;
      else if (key === 'description' && typeof v === 'string') out[key] = firstSentence(v);
      else out[key] = trim(v, key === 'properties');
    }
    return out;
  };
  return { ...tool, function: { ...tool.function, description: firstSentence(tool.function.description), parameters: trim(tool.function.parameters) as Json } };
}

/** Up to the first full stop that ends a sentence ("e.g." doesn't). */
function firstSentence(text: string): string {
  const end = text.search(/(?<!\b(?:e\.g|i\.e|etc|vs))\.(\s|$)/);
  return (end === -1 ? text : text.slice(0, end + 1)).trim();
}
