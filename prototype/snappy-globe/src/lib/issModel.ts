import * as THREE from 'three';

/**
 * A deliberately crude, primitive-built ISS: truss along local X, pressurised
 * modules along local Z (the direction of travel), solar wings on the truss.
 * An icon, not a model — no external asset, no loader, no scale realism.
 */
export function buildIssModel(): THREE.Group {
  const group = new THREE.Group();

  const trussMat = new THREE.MeshStandardMaterial({
    color: 0xc7ced8,
    metalness: 0.6,
    roughness: 0.4,
  });
  const moduleMat = new THREE.MeshStandardMaterial({
    color: 0xf3efe4,
    metalness: 0.15,
    roughness: 0.7,
  });
  const panelMat = new THREE.MeshStandardMaterial({
    color: 0x1b3a8f,
    metalness: 0.3,
    roughness: 0.35,
    emissive: 0x081536,
    emissiveIntensity: 0.6,
    side: THREE.DoubleSide,
  });
  const radiatorMat = new THREE.MeshStandardMaterial({
    color: 0xe9e9e9,
    metalness: 0.1,
    roughness: 0.85,
    side: THREE.DoubleSide,
  });

  // Main truss + two rails, so it reads as a lattice at a glance.
  group.add(
    new THREE.Mesh(new THREE.BoxGeometry(7.6, 0.24, 0.24), trussMat),
  );
  for (const y of [0.2, -0.2]) {
    const rail = new THREE.Mesh(
      new THREE.BoxGeometry(7.6, 0.06, 0.06),
      trussMat,
    );
    rail.position.y = y;
    group.add(rail);
  }

  // Four solar array pairs, extending fore and aft of the truss.
  const wingGeo = new THREE.BoxGeometry(1.15, 0.04, 2.1);
  for (const x of [-2.95, -1.5, 1.5, 2.95]) {
    for (const zSign of [-1, 1]) {
      const wing = new THREE.Mesh(wingGeo, panelMat);
      wing.position.set(x, 0, zSign * 1.5);
      group.add(wing);
      const mast = new THREE.Mesh(
        new THREE.BoxGeometry(0.06, 0.06, 1.1),
        trussMat,
      );
      mast.position.set(x, 0, zSign * 0.6);
      group.add(mast);
    }
  }

  // Pressurised modules along the direction of travel (local Z).
  const moduleGeo = new THREE.CylinderGeometry(0.4, 0.4, 1.05, 16);
  moduleGeo.rotateX(Math.PI / 2);
  for (const z of [-1.3, -0.15, 1.0]) {
    const mod = new THREE.Mesh(moduleGeo, moduleMat);
    mod.position.set(0, 0, z);
    group.add(mod);
  }
  const node = new THREE.Mesh(
    new THREE.SphereGeometry(0.38, 14, 12),
    moduleMat,
  );
  node.position.set(0, 0, -1.95);
  group.add(node);
  const dock = new THREE.Mesh(
    new THREE.CylinderGeometry(0.16, 0.16, 0.5, 10),
    moduleMat,
  );
  dock.rotation.x = Math.PI / 2;
  dock.position.set(0, 0, 1.75);
  group.add(dock);

  // Radiators: white panels, vertical, either side of the module stack.
  const radiatorGeo = new THREE.BoxGeometry(0.05, 0.75, 1.5);
  for (const x of [-0.85, 0.85]) {
    const rad = new THREE.Mesh(radiatorGeo, radiatorMat);
    rad.position.set(x, 0.55, 0.1);
    group.add(rad);
  }

  return group;
}

const _up = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _side = new THREE.Vector3();
const _basis = new THREE.Matrix4();

/**
 * Point the model along the orbit: local Z = direction of travel, local Y =
 * radial up, local X = the truss axis, perpendicular to motion.
 */
export function orientIss(
  group: THREE.Object3D,
  position: THREE.Vector3,
  forward: THREE.Vector3,
): void {
  _up.copy(position).normalize();
  _fwd.copy(forward).normalize();
  _fwd.addScaledVector(_up, -_fwd.dot(_up));
  if (_fwd.lengthSq() < 1e-8) return;
  _fwd.normalize();
  _side.crossVectors(_up, _fwd).normalize();
  _basis.makeBasis(_side, _up, _fwd);
  group.quaternion.setFromRotationMatrix(_basis);
}
