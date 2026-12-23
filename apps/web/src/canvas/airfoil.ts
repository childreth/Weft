import * as THREE from 'three';
import type { Part3D } from '@weft/core';

/** Loft cambered cross sections along Y. Fixed sampling bounds the cost of radial arrays. */
export function airfoilGeometry({ width = 0.05, height = 1, depth = 0.3, twist = 0, tipRatio = 1 }: Part3D) {
  const rows = 10;
  const sides = 32;
  const vertices: number[] = [];
  const indices: number[] = [];
  for (let row = 0; row <= rows; row++) {
    const t = row / rows;
    const ratio = 1 + (tipRatio - 1) * t;
    const angle = twist * t;
    for (let i = 0; i < sides; i++) {
      // Cosine spacing concentrates samples at the nose and trailing edge.
      const u = (1 - Math.cos(2 * Math.PI * i / sides)) / 2;
      // Closed trailing-edge NACA thickness distribution with a parabolic camber line.
      const thickness = 5 * width * (0.2969 * Math.sqrt(u) - 0.126 * u - 0.3516 * u ** 2 + 0.2843 * u ** 3 - 0.1036 * u ** 4);
      const x = ratio * (0.16 * depth * u * (1 - u) + (i < sides / 2 ? thickness : -thickness));
      const z = ratio * depth * (u - 0.5);
      vertices.push(x * Math.cos(angle) + z * Math.sin(angle), height * (t - 0.5), z * Math.cos(angle) - x * Math.sin(angle));
      if (row < rows) {
        const a = row * sides + i;
        const b = row * sides + (i + 1) % sides;
        indices.push(a, a + sides, b, b, a + sides, b + sides);
      }
    }
  }
  // Separate cap vertices for crisp end normals. Stitch the two skins across the chord.
  for (const row of [0, rows]) {
    const base = vertices.length / 3;
    vertices.push(...vertices.slice(row * sides * 3, (row + 1) * sides * 3));
    const cap: number[] = [];
    for (let i = 0; i < sides / 2; i++) {
      const opposite = (sides - i) % sides;
      if (i > 0) cap.push(base + i, base + i + 1, base + opposite);
      if (i + 1 < sides / 2) cap.push(base + i + 1, base + sides - i - 1, base + opposite);
    }
    indices.push(...(row === 0 ? cap : cap.reverse()));
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}
