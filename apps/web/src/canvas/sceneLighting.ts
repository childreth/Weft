import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

// The renderer is shared across all viewports. Only generate its offline studio once.
let studio: THREE.WebGLRenderTarget | undefined;
export function studioTexture(renderer: THREE.WebGLRenderer) {
  if (!studio) {
    const room = new RoomEnvironment();
    const generator = new THREE.PMREMGenerator(renderer);
    studio = generator.fromScene(room, 0.04, 0.1, 100, { size: 128 });
    room.dispose();
    generator.dispose();
  }
  return studio.texture;
}

// Sample neighbouring surfaces in view space. Only points above the tangent plane
// occlude, and the range cutoff prevents silhouettes darkening distant surfaces.
const occlusion = /* glsl */ `
  vec2 uvAO = gl_FragCoord.xy / viewportAO;
  float radiusAO = min(0.18, vViewPosition.z * 0.045);
  vec2 stepAO = radiusAO * 0.5 / (vViewPosition.z * vec2(inverseAO[0][0], inverseAO[1][1]));
  float shadowAO = 0.0;
  vec2 dirAO = vec2(1.0, 0.0);
  for (int i = 0; i < 16; i++) {
    dirAO = mat2(-0.73737, 0.67549, -0.67549, -0.73737) * dirAO;
    vec2 sampleAO = uvAO + dirAO * stepAO * ((float(i) + 1.0) / 16.0);
    if (any(lessThan(sampleAO, vec2(0.0))) || any(greaterThan(sampleAO, vec2(1.0)))) continue;
    float depthAO = texture2D(depthMapAO, sampleAO).x;
    vec4 viewAO = inverseAO * vec4(vec3(sampleAO, depthAO) * 2.0 - 1.0, 1.0);
    vec3 deltaAO = viewAO.xyz / viewAO.w + vViewPosition;
    float distAO = max(length(deltaAO), 0.0001);
    shadowAO += max(dot(normal, deltaAO) / distAO - 0.12, 0.0) * (1.0 - smoothstep(0.0, radiusAO, distAO));
  }
  float visibilityAO = 1.0 - strengthAO * clamp(shadowAO * 3.0 / 16.0, 0.0, 0.9);
  reflectedLight.indirectDiffuse *= visibilityAO;
  reflectedLight.indirectSpecular *= visibilityAO;
`;

export function createOcclusion(scene: THREE.Scene, camera: THREE.PerspectiveCamera, planes: THREE.Plane[], strength: number) {
  const target = new THREE.WebGLRenderTarget(1, 1, { depthTexture: new THREE.DepthTexture(1, 1) });
  const depth = new THREE.MeshDepthMaterial({ side: THREE.DoubleSide, clippingPlanes: planes, colorWrite: false });
  const viewport = new THREE.Vector2();
  const uniforms = {
    depthMapAO: { value: target.depthTexture },
    viewportAO: { value: viewport },
    inverseAO: { value: camera.projectionMatrixInverse },
    strengthAO: { value: strength },
  };
  const objects: (THREE.Mesh | THREE.Points)[] = [];
  scene.traverse((object) => {
    if (object instanceof THREE.Points) objects.push(object);
    if (!(object instanceof THREE.Mesh)) return;
    objects.push(object);
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
      if (!(material instanceof THREE.MeshStandardMaterial) || material.transparent) continue;
      material.onBeforeCompile = (shader) => {
        Object.assign(shader.uniforms, uniforms);
        shader.fragmentShader = `
          uniform sampler2D depthMapAO;
          uniform vec2 viewportAO;
          uniform mat4 inverseAO;
          uniform float strengthAO;
        ` + shader.fragmentShader.replace('#include <aomap_fragment>', '#include <aomap_fragment>' + occlusion);
      };
    }
  });
  const hidden: THREE.Object3D[] = [];
  return {
    render(renderer: THREE.WebGLRenderer, width: number, height: number) {
      viewport.set(width, height);
      const scale = Math.min(1, 1024 / Math.max(width, height));
      target.setSize(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
      for (const mesh of objects) {
        if (mesh.visible && (mesh instanceof THREE.Points || (Array.isArray(mesh.material) ? mesh.material.some(m => m.transparent) : mesh.material.transparent))) {
          hidden.push(mesh);
          mesh.visible = false;
        }
      }
      scene.overrideMaterial = depth;
      renderer.setRenderTarget(target);
      try {
        renderer.render(scene, camera);
      } finally {
        renderer.setRenderTarget(null);
        scene.overrideMaterial = null;
        for (const mesh of hidden) mesh.visible = true;
        hidden.length = 0;
      }
    },
    dispose() {
      target.dispose();
      depth.dispose();
    },
  };
}
