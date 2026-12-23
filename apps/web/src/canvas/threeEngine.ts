import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { parseScene3D, type Material3D, type Part3D, type ParticleStream3D, type Scene3D, type Spin3D } from '@weft/core';
import { airfoilGeometry } from './airfoil';
import { createOcclusion, studioTexture } from './sceneLighting';
import type { OrbitState } from './orbit';

let sharedRenderer: THREE.WebGLRenderer | null = null;
let glowSpriteTexture: THREE.CanvasTexture | null = null;
const gltfCache = new Map<string, Promise<THREE.Group>>();
const loader = new GLTFLoader();

function getGlowTexture(): THREE.CanvasTexture {
  if (!glowSpriteTexture) {
    const size = 64;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const ctx = c.getContext('2d')!;
    const grad = ctx.createRadialGradient(size / 2, size / 2, 1, size / 2, size / 2, size / 2);
    grad.addColorStop(0, 'rgba(255, 255, 255, 1)');
    grad.addColorStop(0.28, 'rgba(255, 255, 255, 0.85)');
    grad.addColorStop(0.65, 'rgba(255, 255, 255, 0.22)');
    grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
    glowSpriteTexture = new THREE.CanvasTexture(c);
  }
  return glowSpriteTexture;
}

interface ParticleRunner {
  update: (elapsedSec: number) => void;
  dispose: () => void;
}

function buildParticleStream(stream: ParticleStream3D, hostEl: HTMLElement | null): { points: THREE.Points; runner: ParticleRunner } {
  const count = Math.floor(stream.count);
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  const seeds = new Float32Array(count * 3); // [phase, radialFrac, baseAngle]

  const axis = stream.axis ?? 'x';
  const from = stream.from ?? stream.fromX ?? 0;
  const to = stream.to ?? stream.toX ?? 1;
  const [ox, oy, oz] = stream.origin ?? [0, 0, 0];
  const endOuter = stream.endOuterRadius ?? stream.outerRadius;

  // Deterministic pseudo-random distribution so screenshots & reloads look consistent.
  let s = (count * 7919 + Math.round(from * 100) * 101 + (axis.charCodeAt(0) * 31)) >>> 0;
  const rand = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0xffffffff;
  };
  for (let i = 0; i < count; i++) {
    seeds[i * 3] = rand();
    seeds[i * 3 + 1] = rand();
    seeds[i * 3 + 2] = rand() * Math.PI * 2;
  }

  const startColor = new THREE.Color(resolveColor(stream.color, hostEl, '#7cc4f8'));
  const endColor = new THREE.Color(resolveColor(stream.endColor ?? stream.color, hostEl, '#7cc4f8'));
  const tmpColor = new THREE.Color();

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  const mat = new THREE.PointsMaterial({
    size: stream.size ?? 0.14,
    map: getGlowTexture(),
    vertexColors: true,
    transparent: true,
    opacity: stream.opacity ?? 0.85,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    sizeAttenuation: true,
  });

  const points = new THREE.Points(geom, mat);
  if (stream.name) points.name = stream.name;

  const span = to - from || 1;
  const swirl = stream.swirl ?? 0;

  const update = (elapsedSec: number) => {
    const posAttr = geom.getAttribute('position') as THREE.BufferAttribute;
    const colAttr = geom.getAttribute('color') as THREE.BufferAttribute;
    for (let i = 0; i < count; i++) {
      const phase = seeds[i * 3]!;
      const rFrac = seeds[i * 3 + 1]!;
      const baseAngle = seeds[i * 3 + 2]!;
      const t = (((phase + (elapsedSec * stream.speed) / Math.abs(span)) % 1) + 1) % 1;
      const along = from + t * span;
      const outer = stream.outerRadius + (endOuter - stream.outerRadius) * t;
      const r = stream.innerRadius + rFrac * (outer - stream.innerRadius);
      const angle = baseAngle + t * span * swirl;
      const c = Math.cos(angle) * r;
      const sn = Math.sin(angle) * r;
      if (axis === 'y') posAttr.setXYZ(i, ox + c, oy + along, oz + sn);
      else if (axis === 'z') posAttr.setXYZ(i, ox + c, oy + sn, oz + along);
      else posAttr.setXYZ(i, ox + along, oy + c, oz + sn);

      // Smooth fade-in at entry and fade-out at exit of each streamline.
      const fade = Math.sin(t * Math.PI);
      const brightness = 0.25 + 0.75 * fade;
      tmpColor.copy(startColor).lerp(endColor, t).multiplyScalar(brightness);
      colAttr.setXYZ(i, tmpColor.r, tmpColor.g, tmpColor.b);
    }
    posAttr.needsUpdate = true;
    colAttr.needsUpdate = true;
  };

  update(0);
  return {
    points,
    runner: {
      update,
      dispose() {
        geom.dispose();
        mat.dispose();
      },
    },
  };
}

function getRenderer(): THREE.WebGLRenderer {
  if (!sharedRenderer) {
    sharedRenderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    });
    sharedRenderer.localClippingEnabled = true;
    sharedRenderer.toneMapping = THREE.ACESFilmicToneMapping;
    sharedRenderer.toneMappingExposure = 1.15;
    sharedRenderer.outputColorSpace = THREE.SRGBColorSpace;
  }
  return sharedRenderer;
}

/** Largest drawing buffer kept for the next viewport, in pixels: a deep zoom shouldn't hold on to its memory. */
const MAX_KEPT_PIXELS = 2048 * 2048;
const buffer = { width: 0, height: 0 };

/**
 * Readies the shared renderer to draw `width`×`height` in the bottom-left corner of
 * its buffer. Resizing reallocates the buffer, and viewports of different sizes
 * take turns every frame, so it only grows, within `MAX_KEPT_PIXELS`.
 */
function prepareRenderer(width: number, height: number): THREE.WebGLRenderer {
  const renderer = getRenderer();
  const grown = { width: Math.max(width, buffer.width), height: Math.max(height, buffer.height) };
  const next = grown.width * grown.height <= MAX_KEPT_PIXELS ? grown : { width, height };
  if (next.width !== buffer.width || next.height !== buffer.height) {
    Object.assign(buffer, next);
    renderer.setPixelRatio(1);
    renderer.setSize(next.width, next.height, false);
  }
  renderer.setViewport(0, 0, width, height);
  renderer.setScissor(0, 0, width, height);
  renderer.setScissorTest(true);
  return renderer;
}

/** Resolves a hex color or `var(--token)` CSS expression against `hostEl`. */
function resolveColor(raw: string | undefined, hostEl: HTMLElement | null, fallback = '#94a3b8'): string {
  if (!raw) return fallback;
  const trimmed = raw.trim();
  const varMatch = /^var\((--[a-z0-9-]+)\)$/i.exec(trimmed);
  if (varMatch && hostEl) {
    const resolved = getComputedStyle(hostEl).getPropertyValue(varMatch[1]!).trim();
    if (resolved) return resolved;
  }
  return trimmed;
}

function createMaterial(mat: Material3D | undefined, hostEl: HTMLElement | null, clipPlanes: THREE.Plane[]): THREE.MeshStandardMaterial {
  const side =
    mat?.side === 'double' ? THREE.DoubleSide : mat?.side === 'back' ? THREE.BackSide : THREE.FrontSide;
  const opacity = mat?.opacity ?? 1;
  return new THREE.MeshStandardMaterial({
    color: new THREE.Color(resolveColor(mat?.color, hostEl, '#8ea4b8')),
    metalness: mat?.metalness ?? 0.55,
    roughness: mat?.roughness ?? 0.35,
    ...(mat?.emissive
      ? {
          emissive: new THREE.Color(resolveColor(mat.emissive, hostEl, '#000000')),
          emissiveIntensity: mat.emissiveIntensity ?? 1,
        }
      : {}),
    transparent: opacity < 1,
    opacity,
    wireframe: mat?.wireframe ?? false,
    side,
    clippingPlanes: clipPlanes,
    clipShadows: true,
  });
}

function createGeometry(part: Part3D): THREE.BufferGeometry | null {
  switch (part.type) {
    case 'airfoil':
      return airfoilGeometry(part);
    case 'box':
      return new THREE.BoxGeometry(part.width ?? 1, part.height ?? 1, part.depth ?? 1);
    case 'cylinder':
      return new THREE.CylinderGeometry(
        part.radiusTop ?? part.radius ?? 0.5,
        part.radiusBottom ?? part.radius ?? 0.5,
        part.height ?? 1,
        part.radialSegments ?? 32,
        1,
        part.openEnded ?? false,
        part.thetaStart ?? 0,
        part.thetaLength ?? Math.PI * 2,
      );
    case 'cone':
      return new THREE.ConeGeometry(
        part.radius ?? 0.5,
        part.height ?? 1,
        part.radialSegments ?? 32,
        1,
        part.openEnded ?? false,
        part.thetaStart ?? 0,
        part.thetaLength ?? Math.PI * 2,
      );
    case 'sphere':
      return new THREE.SphereGeometry(
        part.radius ?? 0.5,
        part.radialSegments ?? 32,
        Math.max(12, Math.floor((part.radialSegments ?? 32) / 2)),
      );
    case 'torus':
      return new THREE.TorusGeometry(
        part.radius ?? 0.7,
        part.tube ?? 0.14,
        16,
        part.tubularSegments ?? 48,
        part.thetaLength ?? Math.PI * 2,
      );
    case 'ring':
      return new THREE.RingGeometry(
        part.innerRadius ?? 0.35,
        part.outerRadius ?? 0.7,
        part.radialSegments ?? 32,
        1,
        part.thetaStart ?? 0,
        part.thetaLength ?? Math.PI * 2,
      );
    case 'capsule':
      return new THREE.CapsuleGeometry(part.radius ?? 0.35, part.height ?? 0.8, 8, part.radialSegments ?? 24);
    case 'lathe': {
      const pts = (part.points ?? [[0.5, -0.5], [0.5, 0.5]]).map(([r, y]) => new THREE.Vector2(r, y));
      return new THREE.LatheGeometry(
        pts,
        part.radialSegments ?? 44,
        part.thetaStart ?? 0,
        part.thetaLength ?? Math.PI * 2,
      );
    }
    case 'group':
      return null;
  }
}

function applyTransform(obj: THREE.Object3D, part: Part3D): void {
  if (part.position) obj.position.set(part.position[0], part.position[1], part.position[2]);
  if (part.rotation) obj.rotation.set(part.rotation[0], part.rotation[1], part.rotation[2]);
  if (typeof part.scale === 'number') obj.scale.setScalar(part.scale);
  else if (Array.isArray(part.scale)) obj.scale.set(part.scale[0], part.scale[1], part.scale[2]);
}

interface SpinTarget {
  obj: THREE.Object3D;
  spin: Spin3D;
  base: [number, number, number];
}

interface ExplodeTarget {
  obj: THREE.Object3D;
  base: [number, number, number];
  offset: [number, number, number];
}

function buildSinglePart(
  part: Part3D,
  hostEl: HTMLElement | null,
  clipPlanes: THREE.Plane[],
  spinners: SpinTarget[],
  exploders: ExplodeTarget[],
  sharedGeometry?: THREE.BufferGeometry,
): THREE.Object3D {
  if (part.type === 'group') {
    const group = new THREE.Group();
    if (part.name) group.name = part.name;
    applyTransform(group, part);
    for (const child of part.children ?? []) {
      group.add(buildPart(child, hostEl, clipPlanes, spinners, exploders));
    }
    if (part.spin) {
      spinners.push({ obj: group, spin: part.spin, base: [group.rotation.x, group.rotation.y, group.rotation.z] });
    }
    if (part.explodeOffset) {
      exploders.push({ obj: group, base: [group.position.x, group.position.y, group.position.z], offset: [...part.explodeOffset] });
    }
    return group;
  }
  const geom = sharedGeometry ?? createGeometry(part);
  if (!geom) return new THREE.Group();
  const mat = createMaterial(part.material, hostEl, clipPlanes);
  const mesh = new THREE.Mesh(geom, mat);
  if (part.name) mesh.name = part.name;
  applyTransform(mesh, part);
  if (part.spin) {
    spinners.push({ obj: mesh, spin: part.spin, base: [mesh.rotation.x, mesh.rotation.y, mesh.rotation.z] });
  }
  if (part.explodeOffset) {
    exploders.push({ obj: mesh, base: [mesh.position.x, mesh.position.y, mesh.position.z], offset: [...part.explodeOffset] });
  }
  return mesh;
}

function buildPart(
  part: Part3D,
  hostEl: HTMLElement | null,
  clipPlanes: THREE.Plane[],
  spinners: SpinTarget[],
  exploders: ExplodeTarget[],
): THREE.Object3D {
  if (!part.repeat) return buildSinglePart(part, hostEl, clipPlanes, spinners, exploders);
  const { count, axis, radius = 0, step = 0, arc = Math.PI * 2 } = part.repeat;
  const group = new THREE.Group();
  if (part.name) group.name = `${part.name}-array`;
  // Each row of blades shares one vertex buffer but keeps independent transforms.
  const geometry = createGeometry(part) ?? undefined;
  for (let i = 0; i < count; i++) {
    const item = buildSinglePart({ ...part, repeat: undefined, spin: undefined, explodeOffset: undefined }, hostEl, clipPlanes, spinners, exploders, geometry);
    if (step !== 0) {
      const offset = (i - (count - 1) / 2) * step;
      if (axis === 'x') item.position.x += offset;
      else if (axis === 'y') item.position.y += offset;
      else item.position.z += offset;
    } else {
      const angle = (i / count) * arc;
      const pivot = new THREE.Group();
      if (axis === 'x') {
        item.position.y += radius;
        pivot.rotation.x = angle;
      } else if (axis === 'y') {
        item.position.x += radius;
        pivot.rotation.y = angle;
      } else {
        item.position.y += radius;
        pivot.rotation.z = angle;
      }
      pivot.add(item);
      group.add(pivot);
      continue;
    }
    group.add(item);
  }
  if (part.spin) {
    spinners.push({ obj: group, spin: part.spin, base: [group.rotation.x, group.rotation.y, group.rotation.z] });
  }
  if (part.explodeOffset) {
    exploders.push({ obj: group, base: [group.position.x, group.position.y, group.position.z], offset: [...part.explodeOffset] });
  }
  return group;
}

function addLights(scene: THREE.Scene, spec: Scene3D | null, hostEl: HTMLElement | null): void {
  if (spec?.lights && spec.lights.length > 0) {
    for (const l of spec.lights) {
      const color = new THREE.Color(resolveColor(l.color, hostEl, '#ffffff'));
      const intensity = l.intensity ?? 1;
      if (l.type === 'ambient') {
        scene.add(new THREE.AmbientLight(color, intensity));
      } else if (l.type === 'hemisphere') {
        const ground = new THREE.Color(resolveColor(l.groundColor, hostEl, '#1e293b'));
        scene.add(new THREE.HemisphereLight(color, ground, intensity));
      } else if (l.type === 'point') {
        const pt = new THREE.PointLight(color, intensity);
        if (l.position) pt.position.set(...l.position);
        scene.add(pt);
      } else {
        const dir = new THREE.DirectionalLight(color, intensity);
        if (l.position) dir.position.set(...l.position);
        scene.add(dir);
      }
    }
    return;
  }

  const preset = spec?.lighting ?? 'studio';
  const hemi = new THREE.HemisphereLight(0xeef6ff, 0x1c222a, preset === 'cad' ? 1.15 : 0.9);
  scene.add(hemi);
  const key = new THREE.DirectionalLight(0xffffff, preset === 'dramatic' ? 2.5 : 1.9);
  key.position.set(5, 7, 6);
  scene.add(key);
  const rim = new THREE.DirectionalLight(0x7cc4f8, preset === 'dramatic' ? 1.5 : 0.9);
  rim.position.set(-6, 3, -5);
  scene.add(rim);
  const fill = new THREE.DirectionalLight(0xf5a664, 0.65);
  fill.position.set(2, -4, 4);
  scene.add(fill);
}

function loadGlb(url: string): Promise<THREE.Group> {
  let cached = gltfCache.get(url);
  if (!cached) {
    cached = new Promise<THREE.Group>((resolve, reject) => {
      loader.load(
        url,
        (gltf) => {
          const root = gltf.scene || new THREE.Group();
          const box = new THREE.Box3().setFromObject(root);
          const center = box.getCenter(new THREE.Vector3());
          const size = box.getSize(new THREE.Vector3());
          const maxDim = Math.max(size.x, size.y, size.z, 0.001);
          const scale = 3.8 / maxDim;
          root.position.sub(center).multiplyScalar(scale);
          root.scale.multiplyScalar(scale);
          const wrapper = new THREE.Group();
          wrapper.add(root);
          resolve(wrapper);
        },
        undefined,
        reject,
      );
    });
    gltfCache.set(url, cached);
  }
  return cached.then((g) => g.clone(true));
}

export interface Weft3DSceneHandle {
  render: (
    canvas: HTMLCanvasElement,
    hostEl: HTMLElement,
    orbit: OrbitState,
    elapsedSec?: number,
    highlight?: string[],
    explodeFactor?: number,
  ) => void;
  dispose: () => void;
}

/** Builds a reusable Three.js scene once so 60fps spin animation never reallocates geometry. */
export async function buildWeft3DScene(hostEl: HTMLElement, src?: string, sceneJson?: string): Promise<Weft3DSceneHandle> {
  const spec = parseScene3D(sceneJson);
  const scene = new THREE.Scene();
  if (spec?.background && spec.background !== 'transparent') {
    scene.background = new THREE.Color(resolveColor(spec.background, hostEl, '#0b0e11'));
  }

  const clipPlanes: THREE.Plane[] = [];
  if (spec?.clipPlane) {
    const [nx, ny, nz] = spec.clipPlane.normal;
    clipPlanes.push(new THREE.Plane(new THREE.Vector3(nx, ny, nz).normalize(), spec.clipPlane.constant));
  }

  addLights(scene, spec, hostEl);

  const spinners: SpinTarget[] = [];
  const exploders: ExplodeTarget[] = [];
  const particleRunners: ParticleRunner[] = [];
  if (spec) {
    for (const part of spec.parts ?? []) {
      scene.add(buildPart(part, hostEl, clipPlanes, spinners, exploders));
    }
    for (const stream of spec.particles ?? []) {
      const { points, runner } = buildParticleStream(stream, hostEl);
      scene.add(points);
      particleRunners.push(runner);
    }
  }
  if (src) {
    try {
      const glb = await loadGlb(src);
      // Cached GLB clones share materials. Keep shader uniforms and highlight state local.
      glb.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.material = Array.isArray(obj.material) ? obj.material.map((m: THREE.Material) => m.clone()) : obj.material.clone();
        }
      });
      scene.add(glb);
    } catch {
      const fallback = new THREE.Mesh(
        new THREE.BoxGeometry(1.5, 1.5, 1.5),
        new THREE.MeshStandardMaterial({ color: 0x7cc4f8, wireframe: true }),
      );
      scene.add(fallback);
    }
  }

  const camera = new THREE.PerspectiveCamera(38, 1, 0.05, 200);
  if (spec?.environmentIntensity) {
    scene.environment = studioTexture(getRenderer());
    scene.environmentIntensity = spec.environmentIntensity;
  }
  const ao = spec?.ambientOcclusion ? createOcclusion(scene, camera, clipPlanes, spec.ambientOcclusion) : null;
  let disposed = false;

  // Record base material values so view highlighting can dim non-focused parts and restore cleanly.
  interface MeshMeta {
    mesh: THREE.Mesh;
    mat: THREE.MeshStandardMaterial;
    names: string[];
    baseOpacity: number;
    baseTransparent: boolean;
    baseEmissive: THREE.Color;
    baseEmissiveIntensity: number;
  }
  const meshMeta: MeshMeta[] = [];
  scene.traverse((obj) => {
    if (obj instanceof THREE.Mesh && obj.material instanceof THREE.MeshStandardMaterial) {
      const names: string[] = [];
      for (let cur: THREE.Object3D | null = obj; cur; cur = cur.parent) {
        if (cur.name) names.push(cur.name.toLowerCase());
      }
      meshMeta.push({
        mesh: obj,
        mat: obj.material,
        names,
        baseOpacity: obj.material.opacity,
        baseTransparent: obj.material.transparent,
        baseEmissive: obj.material.emissive.clone(),
        baseEmissiveIntensity: obj.material.emissiveIntensity,
      });
    }
  });
  // Three.js scales points by the buffer's height, not the viewport's: `render` corrects for the difference.
  const pointSizes: { mat: THREE.PointsMaterial; size: number }[] = [];
  scene.traverse((obj) => {
    if (obj instanceof THREE.Points && obj.material instanceof THREE.PointsMaterial && obj.material.sizeAttenuation) {
      pointSizes.push({ mat: obj.material, size: obj.material.size });
    }
  });
  let lastHighlightKey = '';

  const applyHighlight = (highlight?: string[]) => {
    const key = highlight && highlight.length ? highlight.join('|').toLowerCase() : '';
    if (key === lastHighlightKey) return;
    lastHighlightKey = key;
    const needles = key ? key.split('|') : [];
    for (const m of meshMeta) {
      if (needles.length === 0) {
        m.mat.opacity = m.baseOpacity;
        m.mat.transparent = m.baseTransparent;
        m.mat.emissive.copy(m.baseEmissive);
        m.mat.emissiveIntensity = m.baseEmissiveIntensity;
      } else {
        const matched = needles.some((n) => m.names.some((name) => name.includes(n)));
        if (matched) {
          m.mat.opacity = m.baseOpacity;
          m.mat.transparent = m.baseTransparent;
          if (m.baseEmissiveIntensity > 0) {
            m.mat.emissive.copy(m.baseEmissive);
            m.mat.emissiveIntensity = Math.min(1.6, m.baseEmissiveIntensity * 1.35);
          } else {
            m.mat.emissive.copy(m.mat.color);
            m.mat.emissiveIntensity = 0.28;
          }
        } else {
          m.mat.transparent = true;
          m.mat.opacity = Math.min(m.baseOpacity, 0.22);
          m.mat.emissive.copy(m.baseEmissive);
          m.mat.emissiveIntensity = m.baseEmissiveIntensity * 0.2;
        }
      }
      m.mat.needsUpdate = true;
    }
  };

  return {
    render(canvas, el, orbit, elapsedSec = 0, highlight, explodeFactor = 1) {
      if (disposed) return;
      applyHighlight(highlight);
      for (const e of exploders) {
        e.obj.position.set(
          e.base[0] + e.offset[0] * explodeFactor,
          e.base[1] + e.offset[1] * explodeFactor,
          e.base[2] + e.offset[2] * explodeFactor,
        );
      }
      const rect = el.getBoundingClientRect();
      const cssW = Math.max(1, Math.round(rect.width || canvas.clientWidth || 400));
      const cssH = Math.max(1, Math.round(rect.height || canvas.clientHeight || 300));
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const pixelW = Math.max(1, Math.round(cssW * dpr));
      const pixelH = Math.max(1, Math.round(cssH * dpr));

      for (const s of spinners) {
        const delta = elapsedSec * s.spin.speed;
        s.obj.rotation.set(
          s.base[0] + (s.spin.axis === 'x' ? delta : 0),
          s.base[1] + (s.spin.axis === 'y' ? delta : 0),
          s.base[2] + (s.spin.axis === 'z' ? delta : 0),
        );
      }
      for (const p of particleRunners) p.update(elapsedSec);

      const autoTheta = spec?.autoRotate
        ? elapsedSec * (typeof spec.autoRotate === 'number' ? spec.autoRotate : 0.35)
        : 0;
      camera.fov = orbit.fov;
      camera.aspect = cssW / cssH;
      camera.updateProjectionMatrix();

      const phi = Math.max(0.08, Math.min(Math.PI - 0.08, orbit.phi));
      const r = Math.max(0.5, orbit.radius);
      const theta = orbit.theta + autoTheta;
      camera.position.set(
        orbit.target[0] + r * Math.sin(phi) * Math.sin(theta),
        orbit.target[1] + r * Math.cos(phi),
        orbit.target[2] + r * Math.sin(phi) * Math.cos(theta),
      );
      camera.lookAt(orbit.target[0], orbit.target[1], orbit.target[2]);

      const renderer = prepareRenderer(pixelW, pixelH);
      for (const p of pointSizes) p.mat.size = (p.size * pixelH) / buffer.height;
      ao?.render(renderer, pixelW, pixelH);
      renderer.render(scene, camera);

      if (canvas.width !== pixelW || canvas.height !== pixelH) {
        canvas.width = pixelW;
        canvas.height = pixelH;
      }
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.clearRect(0, 0, pixelW, pixelH);
        ctx.drawImage(renderer.domElement, 0, buffer.height - pixelH, pixelW, pixelH, 0, 0, pixelW, pixelH);
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      ao?.dispose();
      for (const p of particleRunners) p.dispose();
      const geometries = new Set<THREE.BufferGeometry>();
      scene.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          geometries.add(obj.geometry);
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const m of mats) m.dispose();
        }
      });
      for (const geometry of geometries) geometry.dispose();
    },
  };
}
