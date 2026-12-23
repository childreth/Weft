import { readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const BUNDLE_PATH = join(HERE, '../dist-runtime/weft-3d-runtime.js');

let cached: { body: Buffer; modified: number } | undefined;

/**
 * Returns the local offline Three.js browser runtime bundle for `<weft-3d>`
 * elements in headless screenshots and exported pages, or null if not built yet.
 */
export function get3DRuntime(): { body: Buffer; type: string } | null {
  // A running dev server can outlive several standalone renderer rebuilds.
  const stat = statSync(BUNDLE_PATH, { throwIfNoEntry: false });
  if (!stat) return null;
  if (cached?.modified !== stat.mtimeMs) {
    cached = { body: readFileSync(BUNDLE_PATH), modified: stat.mtimeMs };
  }
  return { body: cached.body, type: 'application/javascript' };
}
