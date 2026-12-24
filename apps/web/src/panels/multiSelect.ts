import { STYLE_PROPS, type SceneNode, type StyleProp } from '@weft/core';

export const MIXED = Symbol('mixed');
export type Aggregated<T> = T | typeof MIXED;

/** Returns the shared value when every item agrees, or `MIXED` when values differ. */
export function commonValue<T>(values: readonly T[]): Aggregated<T> {
  if (values.length === 0) return MIXED;
  const first = values[0]!;
  for (let i = 1; i < values.length; i++) {
    if (values[i] !== first) return MIXED;
  }
  return first;
}

/**
 * Aggregates style maps across one or more selected nodes.
 * Every property present on *any* selected node is included: if every node has
 * the exact same value, that string is returned; if values differ or only some
 * nodes set the property, `MIXED` is returned.
 */
export function aggregateStyles(
  maps: readonly Partial<Record<StyleProp, string>>[],
): Partial<Record<StyleProp, Aggregated<string>>> {
  if (maps.length === 0) return {};
  if (maps.length === 1) return { ...maps[0] };
  const result: Partial<Record<StyleProp, Aggregated<string>>> = {};
  for (const prop of STYLE_PROPS) {
    let anyPresent = false;
    let allSame = true;
    const first = maps[0]![prop];
    if (first !== undefined) anyPresent = true;
    for (let i = 1; i < maps.length; i++) {
      const val = maps[i]![prop];
      if (val !== undefined) anyPresent = true;
      if (val !== first) allSame = false;
    }
    if (anyPresent) {
      result[prop] = allSame && first !== undefined ? first : MIXED;
    }
  }
  return result;
}

/** Effective theme for a node: its own `theme`, or its nearest themed ancestor's. */
export function effectiveThemeOf(id: string | undefined, nodes: ReadonlyMap<string, SceneNode>): string | undefined {
  for (let node = id ? nodes.get(id) : undefined; node; node = node.parentId ? nodes.get(node.parentId) : undefined) {
    if (node.theme) return node.theme;
  }
  return undefined;
}
