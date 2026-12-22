import { parseCameraOrbit, type Scene3D } from '@weft/core';

/** Where the camera of a `<weft-3d>` viewport is. Kept apart from `threeEngine.ts`, which brings all of Three.js with it. */
export interface OrbitState {
  theta: number;
  phi: number;
  radius: number;
  target: [number, number, number];
  fov: number;
}

const DEFAULT_ORBIT: OrbitState = {
  theta: (34 * Math.PI) / 180,
  phi: (72 * Math.PI) / 180,
  radius: 6.4,
  target: [0, 0, 0],
  fov: 38,
};

export function initialOrbit(cameraOrbitAttr: string | undefined, sceneSpec: Scene3D | null): OrbitState {
  const base: OrbitState = {
    ...DEFAULT_ORBIT,
    target: sceneSpec?.camera?.target ? [...sceneSpec.camera.target] : [0, 0, 0],
    fov: sceneSpec?.camera?.fov ?? DEFAULT_ORBIT.fov,
  };
  if (sceneSpec?.camera?.position) {
    const [x, y, z] = sceneSpec.camera.position;
    const dx = x - base.target[0];
    const dy = y - base.target[1];
    const dz = z - base.target[2];
    const r = Math.hypot(dx, dy, dz) || DEFAULT_ORBIT.radius;
    base.radius = r;
    base.phi = Math.acos(Math.max(-1, Math.min(1, dy / r)));
    base.theta = Math.atan2(dx, dz);
  }
  const parsed = parseCameraOrbit(cameraOrbitAttr);
  if (parsed) {
    base.theta = parsed.theta;
    base.phi = parsed.phi;
    base.radius = parsed.radius;
  }
  return base;
}
