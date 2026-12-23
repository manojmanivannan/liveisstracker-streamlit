import * as THREE from 'three';

/** Scale multiplier for the primitive ISS icon (~10 globe units span). */
export const ISS_MARKER_SCALE = 1.35;

/** Globe radius fraction for the nadir glow pool slightly above the surface. */
export const NADIR_POOL_ALTITUDE = 0.004;

/** Diameter scale of the nadir light pool mesh in globe units. */
export const NADIR_POOL_SCALE = 6.5;

const EARTH_MEAN_RADIUS_KM = 6371;
const MIN_DISPLAY_ALTITUDE_KM = 200;

interface IssMaterials {
  readonly truss: THREE.MeshStandardMaterial;
  readonly modules: THREE.MeshStandardMaterial;
  readonly panels: THREE.MeshStandardMaterial;
  readonly radiators: THREE.MeshStandardMaterial;
}

interface IssUserData {
  issMaterials?: IssMaterials;
  desaturated?: boolean;
}

const NORMAL_COLORS = {
  truss: 0xc7ced8,
  modules: 0xf3efe4,
  panels: 0x1b3a8f,
  panelsEmissive: 0x081536,
  panelsEmissiveIntensity: 0.6,
  radiators: 0xe9e9e9,
} as const;

const DESATURATED_COLORS = {
  truss: 0x8d95a3,
  modules: 0xa7aeb8,
  panels: 0x5c6473,
  panelsEmissive: 0x1d2129,
  panelsEmissiveIntensity: 0.25,
  radiators: 0x9aa1ac,
} as const;

/** Convert physical altitude in km to the relative Earth-radius fraction expected by `globe.getCoords`. */
export function altitudeKmToGlobeFraction(altKm: number): number {
  return Math.max(MIN_DISPLAY_ALTITUDE_KM, altKm) / EARTH_MEAN_RADIUS_KM;
}

/**
 * Primitive-built 3D ISS icon: truss along local X, pressurised modules along local Z
 * (direction of travel), four solar-array pairs fore/aft of the truss, and two radiators.
 * No GLTF, no external assets.
 */
export function buildIssModel(): THREE.Group {
  const group = new THREE.Group();

  const trussMat = new THREE.MeshStandardMaterial({
    color: NORMAL_COLORS.truss,
    metalness: 0.6,
    roughness: 0.4,
  });
  const moduleMat = new THREE.MeshStandardMaterial({
    color: NORMAL_COLORS.modules,
    metalness: 0.15,
    roughness: 0.7,
  });
  const panelMat = new THREE.MeshStandardMaterial({
    color: NORMAL_COLORS.panels,
    metalness: 0.3,
    roughness: 0.35,
    emissive: NORMAL_COLORS.panelsEmissive,
    emissiveIntensity: NORMAL_COLORS.panelsEmissiveIntensity,
    side: THREE.DoubleSide,
  });
  const radiatorMat = new THREE.MeshStandardMaterial({
    color: NORMAL_COLORS.radiators,
    metalness: 0.1,
    roughness: 0.85,
    side: THREE.DoubleSide,
  });

  // Main truss + two lattice rails along local X.
  group.add(new THREE.Mesh(new THREE.BoxGeometry(7.6, 0.24, 0.24), trussMat));
  const railGeo = new THREE.BoxGeometry(7.6, 0.06, 0.06);
  for (const y of [0.2, -0.2]) {
    const rail = new THREE.Mesh(railGeo, trussMat);
    rail.position.y = y;
    group.add(rail);
  }

  // Four solar-array pairs extending fore and aft of the truss.
  const wingGeo = new THREE.BoxGeometry(1.15, 0.04, 2.1);
  const mastGeo = new THREE.BoxGeometry(0.06, 0.06, 1.1);
  for (const x of [-2.95, -1.5, 1.5, 2.95]) {
    for (const zSign of [-1, 1]) {
      const wing = new THREE.Mesh(wingGeo, panelMat);
      wing.position.set(x, 0, zSign * 1.5);
      group.add(wing);

      const mast = new THREE.Mesh(mastGeo, trussMat);
      mast.position.set(x, 0, zSign * 0.6);
      group.add(mast);
    }
  }

  // Pressurised modules along local Z (direction of travel).
  const moduleGeo = new THREE.CylinderGeometry(0.4, 0.4, 1.05, 16);
  moduleGeo.rotateX(Math.PI / 2);
  for (const z of [-1.3, -0.15, 1.0]) {
    const mod = new THREE.Mesh(moduleGeo, moduleMat);
    mod.position.set(0, 0, z);
    group.add(mod);
  }

  const node = new THREE.Mesh(new THREE.SphereGeometry(0.38, 14, 12), moduleMat);
  node.position.set(0, 0, -1.95);
  group.add(node);

  const dock = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.5, 10), moduleMat);
  dock.rotation.x = Math.PI / 2;
  dock.position.set(0, 0, 1.75);
  group.add(dock);

  // Two vertical white radiators flanking the module stack.
  const radiatorGeo = new THREE.BoxGeometry(0.05, 0.75, 1.5);
  for (const x of [-0.85, 0.85]) {
    const rad = new THREE.Mesh(radiatorGeo, radiatorMat);
    rad.position.set(x, 0.55, 0.1);
    group.add(rad);
  }

  const userData = group.userData as IssUserData;
  userData.issMaterials = {
    truss: trussMat,
    modules: moduleMat,
    panels: panelMat,
    radiators: radiatorMat,
  };
  userData.desaturated = false;

  return group;
}

/**
 * Toggle desaturated greyscale styling on the ISS marker (used for the `lastKnown` staleness tier).
 */
export function setIssDesaturated(group: THREE.Group, desaturated: boolean): void {
  const userData = group.userData as IssUserData;
  const mats = userData.issMaterials;
  if (!mats || userData.desaturated === desaturated) return;
  userData.desaturated = desaturated;

  const palette = desaturated ? DESATURATED_COLORS : NORMAL_COLORS;
  const opacity = desaturated ? 0.72 : 1;

  mats.truss.color.setHex(palette.truss);
  mats.modules.color.setHex(palette.modules);
  mats.panels.color.setHex(palette.panels);
  mats.panels.emissive.setHex(palette.panelsEmissive);
  mats.panels.emissiveIntensity = palette.panelsEmissiveIntensity;
  mats.radiators.color.setHex(palette.radiators);

  for (const mat of [mats.truss, mats.modules, mats.panels, mats.radiators]) {
    mat.transparent = desaturated;
    mat.opacity = opacity;
    mat.needsUpdate = true;
  }
}

// Pre-allocated math scratch objects for zero-GC 60 fps updates.
const _up = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _side = new THREE.Vector3();
const _basis = new THREE.Matrix4();
const _normal = new THREE.Vector3();
const _zAxis = new THREE.Vector3(0, 0, 1);

/**
 * Orient the ISS along its orbit:
 * - local Z: direction of travel (modules forward)
 * - local Y: radial up from Earth centre
 * - local X: truss axis, perpendicular to motion
 */
export function orientIss(
  group: THREE.Object3D,
  position: THREE.Vector3,
  forward: THREE.Vector3,
): void {
  _up.copy(position).normalize();
  _fwd.copy(forward);
  if (_fwd.lengthSq() < 1e-12) return;
  _fwd.normalize();
  _fwd.addScaledVector(_up, -_fwd.dot(_up));
  if (_fwd.lengthSq() < 1e-8) return;
  _fwd.normalize();
  _side.crossVectors(_up, _fwd).normalize();
  _basis.makeBasis(_side, _up, _fwd);
  group.quaternion.setFromRotationMatrix(_basis);
}

let cachedSpotTexture: THREE.Texture | null = null;

function getNadirSpotTexture(): THREE.Texture {
  if (cachedSpotTexture) return cachedSpotTexture;

  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  if (ctx) {
    const gradient = ctx.createRadialGradient(
      size / 2,
      size / 2,
      0,
      size / 2,
      size / 2,
      size / 2,
    );
    gradient.addColorStop(0, 'rgba(215, 245, 255, 0.95)');
    gradient.addColorStop(0.35, 'rgba(140, 220, 255, 0.5)');
    gradient.addColorStop(0.75, 'rgba(90, 180, 255, 0.14)');
    gradient.addColorStop(1, 'rgba(90, 180, 255, 0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, size, size);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  cachedSpotTexture = texture;
  return texture;
}

/** Build the soft additive radial light pool rendered directly beneath the ISS on the surface. */
export function buildNadirPool(): THREE.Mesh {
  const mesh = new THREE.Mesh(
    new THREE.CircleGeometry(1, 32),
    new THREE.MeshBasicMaterial({
      map: getNadirSpotTexture(),
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }),
  );
  mesh.visible = false;
  mesh.renderOrder = 2;
  return mesh;
}

/** Build the faint vertical tether line connecting the ISS to its sub-satellite nadir point. */
export function buildNadirTether(): THREE.Line {
  const geometry = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(0, 0, 0),
  ]);
  const material = new THREE.LineBasicMaterial({
    color: 0x8fd8ff,
    transparent: true,
    opacity: 0.5,
    depthWrite: false,
  });
  const line = new THREE.Line(geometry, material);
  line.frustumCulled = false;
  line.visible = false;
  return line;
}

/** Imperatively update the nadir light pool and tether line vertices without allocations. */
export function updateNadirVisuals(
  pool: THREE.Mesh | null,
  tether: THREE.Line | null,
  issPos: THREE.Vector3,
  nadirPos: THREE.Vector3,
  desaturated = false,
): void {
  if (pool) {
    _normal.copy(nadirPos).normalize();
    pool.position.copy(nadirPos);
    pool.quaternion.setFromUnitVectors(_zAxis, _normal);
    pool.scale.setScalar(NADIR_POOL_SCALE);
    const mat = pool.material as THREE.MeshBasicMaterial;
    mat.opacity = desaturated ? 0.45 : 1;
    pool.visible = true;
  }

  if (tether) {
    const positionAttr = tether.geometry.getAttribute('position') as THREE.BufferAttribute;
    positionAttr.setXYZ(0, issPos.x, issPos.y, issPos.z);
    positionAttr.setXYZ(1, nadirPos.x, nadirPos.y, nadirPos.z);
    positionAttr.needsUpdate = true;
    const mat = tether.material as THREE.LineBasicMaterial;
    mat.opacity = desaturated ? 0.25 : 0.5;
    tether.visible = true;
  }
}

/** Dispose geometries and materials owned by a Three.js object subtree (skipping shared textures). */
export function disposeThreeObject(root: THREE.Object3D): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();

  root.traverse((child) => {
    if (child instanceof THREE.Mesh || child instanceof THREE.Line) {
      if (child.geometry instanceof THREE.BufferGeometry) {
        geometries.add(child.geometry);
      }
      if (Array.isArray(child.material)) {
        for (const mat of child.material) materials.add(mat);
      } else if (child.material instanceof THREE.Material) {
        materials.add(child.material);
      }
    }
  });

  for (const geo of geometries) geo.dispose();
  for (const mat of materials) mat.dispose();
}
