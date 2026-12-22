import { LEGACY_COLOR_ROLES, type ColorRole } from './material';

/**
 * Weft's first color names (`color.text`, `color.accent`…) are aliases of
 * Material roles, kept so an old design still renders. They can't be set any
 * more, and the token lists leave them out.
 */

/** The role an old color name stands for: `color.text` → `on-surface`. */
export function legacyColorRole(path: string): ColorRole | undefined {
  const name = /^color\.([\w-]+)$/.exec(path)?.[1];
  return name !== undefined && Object.hasOwn(LEGACY_COLOR_ROLES, name) ? LEGACY_COLOR_ROLES[name] : undefined;
}

/**
 * Setting an old name is refused (removing one is fine): it would start a
 * second palette the role pickers can't show. Unchanged values pass, so
 * resending a theme as it is works.
 */
export function legacyColorIssues(
  entries: Readonly<Record<string, string | null>>,
  current: Readonly<Record<string, string>>,
  prefix = '',
): string[] {
  return Object.entries(entries).flatMap(([path, value]) => {
    const role = legacyColorRole(path);
    if (!role || value === null || value.trim() === current[path]) return [];
    return [`${prefix}"${path}" is an old name for color.${role}; set color.${role} instead`];
  });
}

/**
 * Weft's first palette (white, Tailwind's slate grays, three blues), no
 * longer default tokens: designs use the roles. A document that still uses
 * one gets it back as its own token, with the same value, so it renders as
 * saved (`retiredColorsIn`, `GridDocument.restoreRetiredColors`).
 */
export const RETIRED_COLORS: Readonly<Record<string, string>> = {
  'color.white': '#ffffff',
  'color.neutral.50': '#f8fafc',
  'color.neutral.100': '#f1f5f9',
  'color.neutral.200': '#e2e8f0',
  'color.neutral.400': '#94a3b8',
  'color.neutral.600': '#475569',
  'color.neutral.800': '#1e293b',
  'color.neutral.900': '#0f172a',
  'color.neutral.950': '#020617',
  'color.blue.500': '#3b82f6',
  'color.blue.600': '#2563eb',
  'color.blue.700': '#1d4ed8',
};

/** The retired colors `text` (any JSON: styles, token values, theme keys) uses, by token path. */
export function retiredColorsIn(text: string): Record<string, string> {
  const used: Record<string, string> = {};
  for (const m of text.matchAll(/--color-(white|neutral-\d+|blue-\d+)(?![\w-])|color\.(white|neutral\.\d+|blue\.\d+)(?![\w.-])/g)) {
    const path = m[1] ? `color.${m[1].replace('-', '.')}` : `color.${m[2]}`;
    if (path in RETIRED_COLORS) used[path] = RETIRED_COLORS[path]!;
  }
  return used;
}
