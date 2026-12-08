import { imageSrcIssue } from './assets';

/**
 * Storybook components as first-class Weft layers.
 *
 * Mirrors native Weft `instance` nodes: one leaf layer stores `{ storyId, title, args, snapshot }`,
 * keeping pure data in Yjs. The server captures a 2× transparent PNG snapshot into Weft's asset
 * store so Edit mode, `.weft` files, `get_screenshot`, and HTML exports work 1:1 even offline,
 * while Interact mode swaps to the live Storybook `/iframe.html` viewport.
 */

export type StorybookArgValue = string | number | boolean | null;

export interface StorybookSnapshot {
  /** Content-addressed PNG stored in Weft's asset store (`asset:<sha256>.png`). */
  src: string;
  /** Intrinsic CSS width measured from `#storybook-root`. */
  width: number;
  /** Intrinsic CSS height measured from `#storybook-root`. */
  height: number;
}

export interface StorybookRef {
  /** Storybook story id (e.g. "components-button--primary"). */
  storyId: string;
  /** Human-readable story title (e.g. "Components/Button"). */
  title?: string;
  /** Component prop overrides (Storybook args). */
  args: Record<string, StorybookArgValue>;
  /** Last server-captured snapshot so the layer renders 1:1 in Edit mode and offline. */
  snapshot?: StorybookSnapshot;
}

export interface StorybookInput {
  storyId: string;
  title?: string;
  args?: Record<string, StorybookArgValue>;
  snapshot?: StorybookSnapshot;
}

export interface StorybookPatch {
  storyId?: string;
  title?: string | null;
  /** Merged per key; `null` clears an override back to the story's default arg. */
  args?: Record<string, StorybookArgValue | null>;
  snapshot?: StorybookSnapshot | null;
}

/** One story entry from Storybook's `/index.json`. */
export interface StorybookStoryEntry {
  id: string;
  title: string;
  name: string;
  tags?: string[];
}

/** Simplified control schema extracted from a story's `argTypes`, driving Inspector controls & MCP hints. */
export interface StorybookArgType {
  name: string;
  description?: string;
  control: 'text' | 'boolean' | 'number' | 'select' | 'color';
  options?: Array<string | number>;
  defaultValue?: StorybookArgValue;
  min?: number;
  max?: number;
  step?: number;
}

/** Full metadata for a story: index entry + extracted argTypes and default args. */
export interface StorybookStoryMeta extends StorybookStoryEntry {
  argTypes: StorybookArgType[];
  initialArgs: Record<string, StorybookArgValue>;
}

const STORY_ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,200}$/;
const ARG_KEY = /^[a-zA-Z_$][a-zA-Z0-9_$.-]{0,80}$/;
const MAX_ARGS = 64;
const MAX_ARG_STRING = 2000;

/** Normalizes a Storybook base URL (trims whitespace and trailing slashes). */
export function normalizeStorybookUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

/** Why `raw` isn't a valid Storybook server URL, or null. */
export function storybookUrlIssue(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return 'Storybook URL cannot be empty';
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return `Invalid Storybook URL "${trimmed}" (expected http://localhost:6006)`;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return 'Storybook URL must start with http:// or https://';
  }
  return null;
}

function isArgValue(value: unknown): value is StorybookArgValue {
  if (value === null || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'string') return value.length <= MAX_ARG_STRING;
  return false;
}

function snapshotIssues(snapshot: unknown): string[] {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
    return ['storybook.snapshot must be { src, width, height }'];
  }
  const s = snapshot as Record<string, unknown>;
  const issues: string[] = [];
  if (typeof s.src !== 'string') issues.push('storybook.snapshot.src must be an asset:<sha256>.png reference');
  else {
    const err = imageSrcIssue(s.src);
    if (err) issues.push(`storybook.snapshot.src: ${err}`);
  }
  if (typeof s.width !== 'number' || !Number.isFinite(s.width) || s.width <= 0 || s.width > 10_000) {
    issues.push('storybook.snapshot.width must be a positive number');
  }
  if (typeof s.height !== 'number' || !Number.isFinite(s.height) || s.height <= 0 || s.height > 10_000) {
    issues.push('storybook.snapshot.height must be a positive number');
  }
  return issues;
}

/** Validates a Storybook create input or patch; returns error messages (empty when valid). */
export function storybookIssues(input: StorybookInput | StorybookPatch, requireStoryId: boolean): string[] {
  const issues: string[] = [];
  if (requireStoryId || input.storyId !== undefined) {
    if (typeof input.storyId !== 'string' || !STORY_ID.test(input.storyId)) {
      issues.push(`Invalid storybook.storyId "${String(input.storyId ?? '')}" (e.g. "components-button--primary")`);
    }
  }
  if (input.title !== undefined && input.title !== null && (typeof input.title !== 'string' || input.title.length > 200)) {
    issues.push('storybook.title must be a short string');
  }
  if (input.args !== undefined) {
    if (!input.args || typeof input.args !== 'object' || Array.isArray(input.args)) {
      issues.push('storybook.args must be an object mapping prop names to string/number/boolean values');
    } else {
      const entries = Object.entries(input.args);
      if (entries.length > MAX_ARGS) issues.push(`storybook.args can set at most ${MAX_ARGS} props`);
      for (const [key, value] of entries) {
        if (!ARG_KEY.test(key)) issues.push(`Invalid storybook arg name "${key}"`);
        else if (!isArgValue(value)) issues.push(`storybook.args.${key} must be a string (≤ ${MAX_ARG_STRING} chars), finite number, boolean, or null`);
      }
    }
  }
  if (input.snapshot !== undefined && input.snapshot !== null) {
    issues.push(...snapshotIssues(input.snapshot));
  }
  return issues;
}

/** Produces a clean stored `StorybookRef` from a validated create input. */
export function cleanStorybookRef(input: StorybookInput): StorybookRef {
  const args: Record<string, StorybookArgValue> = {};
  for (const [k, v] of Object.entries(input.args ?? {})) {
    if (v !== null && v !== undefined && isArgValue(v)) args[k] = v;
  }
  return {
    storyId: input.storyId,
    ...(input.title ? { title: input.title } : {}),
    args,
    ...(input.snapshot ? { snapshot: { src: input.snapshot.src, width: Math.round(input.snapshot.width), height: Math.round(input.snapshot.height) } } : {}),
  };
}

/** Merges a `StorybookPatch` into an existing `StorybookRef`. */
export function mergeStorybookRef(current: StorybookRef, patch: StorybookPatch): StorybookRef {
  const storyId = patch.storyId ?? current.storyId;
  // Switching to another story clears old args/snapshot unless the patch supplies new ones.
  const switched = patch.storyId !== undefined && patch.storyId !== current.storyId;
  const args: Record<string, StorybookArgValue> = switched ? {} : { ...current.args };
  if (patch.args) {
    for (const [k, v] of Object.entries(patch.args)) {
      if (v === null) delete args[k];
      else if (isArgValue(v)) args[k] = v;
    }
  }
  const title = patch.title === null ? undefined : patch.title ?? (switched ? undefined : current.title);
  const snapshot =
    patch.snapshot === null
      ? undefined
      : patch.snapshot
        ? { src: patch.snapshot.src, width: Math.round(patch.snapshot.width), height: Math.round(patch.snapshot.height) }
        : switched
          ? undefined
          : current.snapshot;
  return {
    storyId,
    ...(title ? { title } : {}),
    args,
    ...(snapshot ? { snapshot } : {}),
  };
}

/**
 * Encodes args into Storybook's `args=` query parameter syntax (`key:val;key2:!true`).
 * Follows Storybook's URL arg encoding so both server Playwright captures and live
 * Interact-mode iframes pass identical prop values.
 */
export function encodeStorybookArgs(args: Readonly<Record<string, StorybookArgValue>> | undefined): string {
  if (!args) return '';
  const parts: string[] = [];
  for (const [key, value] of Object.entries(args)) {
    if (value === undefined) continue;
    let encoded: string;
    if (value === true) encoded = '!true';
    else if (value === false) encoded = '!false';
    else if (value === null) encoded = '!null';
    else if (typeof value === 'number') encoded = String(value);
    else {
      // Storybook uses `;` as pair delimiter and `:` as key/value separator; encode special chars.
      encoded = encodeURIComponent(value).replace(/%20/g, '+');
    }
    parts.push(`${encodeURIComponent(key)}:${encoded}`);
  }
  return parts.join(';');
}

/** Full Storybook `/iframe.html` URL for rendering one story with `args`. */
export function storybookIframeUrl(
  baseUrl: string,
  storyId: string,
  args?: Readonly<Record<string, StorybookArgValue>>,
): string {
  const base = normalizeStorybookUrl(baseUrl);
  const qs = new URLSearchParams({ id: storyId, viewMode: 'story' });
  const encodedArgs = encodeStorybookArgs(args);
  return `${base}/iframe.html?${qs.toString()}${encodedArgs ? `&args=${encodedArgs}` : ''}`;
}
