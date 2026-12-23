import { describe, expect, it } from 'vitest';
import {
  GridDocument,
  altIssue,
  exportArtboardHTML,
  formatCameraOrbit,
  modelSrcIssue,
  parseCameraOrbit,
  parseScene3D,
  scene3DIssue,
  sniffAsset,
  sniffModel,
} from './index';

const VALID_SCENE = JSON.stringify({
  lighting: 'studio',
  camera: { position: [3, 2, 5], target: [0, 0, 0], fov: 38 },
  parts: [
    {
      type: 'cylinder',
      name: 'Core',
      radiusTop: 0.6,
      radiusBottom: 0.8,
      height: 2,
      material: { color: 'var(--color-primary)', metalness: 0.7, roughness: 0.3 },
    },
    {
      type: 'box',
      name: 'Fan blade',
      width: 0.08,
      height: 0.7,
      depth: 0.25,
      repeat: { count: 16, axis: 'x', radius: 0.7 },
      material: { color: 'var(--color-on-surface-variant)' },
    },
  ],
});

describe('scene3d and .glb assets', () => {
  it('validates declarative 3D scenes and rejects invalid ones', () => {
    expect(scene3DIssue(VALID_SCENE)).toBeNull();
    expect(parseScene3D(VALID_SCENE)?.parts).toHaveLength(2);

    expect(scene3DIssue('not json')).toMatch(/valid JSON/);
    expect(scene3DIssue(JSON.stringify({ parts: [] }))).toMatch(/non-empty/);
    expect(scene3DIssue(JSON.stringify({ parts: [{ type: 'teapot' }] }))).toMatch(/type must be/);
    expect(scene3DIssue(JSON.stringify({ parts: [{ type: 'box', material: { color: 'url(evil)' } }] }))).toMatch(/hex color/);
    expect(scene3DIssue(JSON.stringify({ parts: [{ type: 'lathe', points: [[1, 0]] }] }))).toMatch(/at least two/);

    // Vertical particle-only scenes (parts: [] or omitted) + axis/origin/endOuterRadius.
    const risingSparkles = JSON.stringify({
      parts: [],
      particles: [
        {
          count: 90,
          axis: 'y',
          from: -0.8,
          to: 1.4,
          origin: [0, -0.2, 0],
          innerRadius: 0.02,
          outerRadius: 0.2,
          endOuterRadius: 0.65,
          speed: 0.7,
          swirl: 1.4,
          size: 0.2,
          color: '#e9d5ff',
          endColor: '#7c3aed',
          opacity: 0.9,
        },
      ],
    });
    expect(scene3DIssue(risingSparkles)).toBeNull();
    expect(parseScene3D(risingSparkles)?.particles).toHaveLength(1);
    expect(
      scene3DIssue(
        JSON.stringify({
          particles: [{ count: 20, fromX: -1, toX: 1, innerRadius: 0, outerRadius: 0.5, speed: 1, color: '#fff' }],
        }),
      ),
    ).toBeNull();
    expect(
      scene3DIssue(
        JSON.stringify({
          parts: [],
          particles: [{ count: 20, axis: 'w', from: 0, to: 1, innerRadius: 0, outerRadius: 0.5, speed: 1, color: '#fff' }],
        }),
      ),
    ).toMatch(/axis must be/);
  });

  it('parses and formats camera-orbit values', () => {
    const orbit = parseCameraOrbit('35deg 72deg 6.5');
    expect(orbit).not.toBeNull();
    expect(formatCameraOrbit(orbit!.theta, orbit!.phi, orbit!.radius)).toBe('35deg 72deg 6.5');
    expect(parseCameraOrbit('bad')).toBeNull();
  });

  it('sniffs glTF 2.0 .glb headers and validates model src + alt', () => {
    const glbHeader = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0, 20, 0, 0, 0]);
    expect(sniffModel(glbHeader)).toBe('glb');
    expect(sniffAsset(glbHeader)).toBe('glb');
    expect(sniffModel(new Uint8Array([0x67, 0x6c, 0x54, 0x46, 1, 0, 0, 0, 20, 0, 0, 0]))).toBeNull();

    const hash = 'a'.repeat(64);
    expect(modelSrcIssue(`asset:${hash}.glb`)).toBeNull();
    expect(modelSrcIssue(`asset:${hash}.png`)).toMatch(/\.glb/);
    expect(modelSrcIssue('https://example.com/engine.glb')).toMatch(/remote URLs/);
    expect(altIssue('weft-3d', {})).toMatch(/alt/);
    expect(altIssue('weft-3d', { alt: 'Turbofan cutaway' })).toBeNull();
  });

  it('creates <weft-3d> nodes in GridDocument and injects runtimeUrl on export', () => {
    const doc = new GridDocument();
    const board = doc.createNode({ type: 'frame', tag: 'main', name: '3D Board', frame: { x: 0, y: 0, width: 800, height: 500, heightMode: 'hug' } });
    const viewer = doc.createNode({
      type: 'frame',
      tag: 'weft-3d',
      name: 'Jet Engine 3D',
      parentId: board,
      styles: { width: '100%', height: '400px' },
      attributes: { alt: '3D turbofan schematic', 'data-scene': VALID_SCENE, 'camera-orbit': '32deg 70deg 6.2' },
    });
    expect(doc.getNode(viewer)?.tag).toBe('weft-3d');

    const htmlWithRuntime = exportArtboardHTML(doc, board, { runtimeUrl: 'https://assets.weft.invalid/__weft3d.js' });
    expect(htmlWithRuntime).toContain('<weft-3d');
    expect(htmlWithRuntime).toContain('weft-3d { display: block; position: relative; }');
    expect(htmlWithRuntime).toContain('<script type="module" src="https://assets.weft.invalid/__weft3d.js"></script>');

    // Artboards without <weft-3d> never receive the runtime script.
    const plainBoard = doc.createNode({ type: 'frame', tag: 'main', name: 'Plain', frame: { x: 900, y: 0, width: 400, height: 300 } });
    const plainHtml = exportArtboardHTML(doc, plainBoard, { runtimeUrl: 'https://assets.weft.invalid/__weft3d.js' });
    expect(plainHtml).not.toContain('__weft3d.js');
  });
});

describe('scene limits', () => {
  const scene = (part: Record<string, unknown>) => JSON.stringify({ parts: [{ type: 'cylinder', ...part }] });

  it('refuses geometry detailed enough to freeze every editor that opens it', () => {
    expect(scene3DIssue(scene({ radialSegments: 64 }))).toBeNull();
    expect(scene3DIssue(scene({ radialSegments: 10_000_000 }))).toMatch(/radialSegments must be between 3 and 256/);
    expect(scene3DIssue(JSON.stringify({ parts: [{ type: 'torus', tubularSegments: 5000 }] }))).toMatch(/tubularSegments/);
    const points = Array.from({ length: 300 }, (_, i) => [1, i / 100]);
    expect(scene3DIssue(JSON.stringify({ parts: [{ type: 'lathe', points }] }))).toMatch(/at most 256 pairs/);
    expect(scene3DIssue(scene({ height: 'tall' }))).toMatch(/height must be a number/);
  });

  it('counts repeats, nested ones multiplied, toward the parts a scene draws', () => {
    const blades = { type: 'box', repeat: { count: 100, axis: 'x', radius: 1 } };
    expect(scene3DIssue(JSON.stringify({ parts: [{ type: 'group', repeat: { count: 40, axis: 'x', step: 0.1 }, children: [blades] }] }))).toBeNull();
    expect(scene3DIssue(JSON.stringify({ parts: [{ type: 'group', repeat: { count: 41, axis: 'x', step: 0.1 }, children: [blades] }] }))).toMatch(/more than 4096 parts/);
  });
});

describe('airfoil geometry and studio lighting', () => {
  const blade = { type: 'airfoil', width: 0.05, depth: 0.25, height: 1, twist: -0.8, tipRatio: 2 };
  it('retains blade profiles and lighting in parsed scenes', () => {
    const scene = { parts: [blade], environmentIntensity: 0.15, ambientOcclusion: 1 };
    expect(parseScene3D(JSON.stringify(scene))).toEqual(scene);
  });
  it.each([{ twist: 4 }, { tipRatio: 0 }, { width: -1 }, { height: 0 }, { depth: 0 }])('rejects invalid profiles %o', (bad) => {
    expect(scene3DIssue(JSON.stringify({ parts: [{ ...blade, ...bad }] }))).toContain(Object.keys(bad)[0]);
  });
  it.each([{ environmentIntensity: 3 }, { ambientOcclusion: -1 }, { ambientOcclusion: true }])('rejects invalid lighting %o', (bad) => {
    expect(scene3DIssue(JSON.stringify({ parts: [blade], ...bad }))).toContain(Object.keys(bad)[0]);
  });
});
