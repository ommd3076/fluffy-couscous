import * as THREE from 'three';
import { createFaceOccluderMesh } from '../three/characterModels';

export interface HeadBlend {
  jawOpen: number;
  blinkL: number;
  blinkR: number;
  browUp: number;
}

export interface HeadRig {
  root: THREE.Group;
  update: (b: HeadBlend) => void;
  dispose: () => void;
}

export type BuiltinKind = 'fox' | 'bunny';

type V3 = [number, number, number];

/** A soft bump on the head: pushes the surface out around a direction. */
interface Bump {
  dir: V3;
  push: number;
  width: number;
}

interface HeadStyle {
  size: V3;
  bumps: Bump[];
  /** Colour of the fur at a point of the unit sphere. */
  paint: (d: THREE.Vector3) => THREE.Color;
  fur: number;
  pale: number;
  inner: number;
  tip: number;
  nose: number;
  iris: number;
  eye: V3;
  eyeSize: number;
  /** Lid colour of the right eye when it lies in a patch. */
  lidRight?: number;
  /** Resting eyelid: 0 is wide open, 1 is closed. */
  lidRest: number;
  noseAt: V3;
  noseSize: V3;
  jawAt: V3;
  jawSize: V3;
  teeth: boolean;
}

function mat(color: number, roughness = 0.75): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color, roughness, metalness: 0 });
}

function ball(scale: V3, at: V3, material: THREE.Material): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 40, 28), material);
  mesh.scale.set(...scale);
  mesh.position.set(...at);
  return mesh;
}

function smooth(edge0: number, edge1: number, x: number): number {
  const t = Math.min(Math.max((x - edge0) / (edge1 - edge0), 0), 1);
  return t * t * (3 - 2 * t);
}

/** One smooth skin with muzzle and cheeks pulled out of it, coloured per vertex. */
function sculptHead(s: HeadStyle): THREE.Mesh {
  const g = new THREE.SphereGeometry(1, 128, 96);
  const pos = g.attributes.position as THREE.BufferAttribute;
  const colors = new Float32Array(pos.count * 3);
  const dirs = s.bumps.map((b) => new THREE.Vector3(...b.dir).normalize());
  const d = new THREE.Vector3();
  const p = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    d.fromBufferAttribute(pos, i).normalize();
    p.set(d.x * s.size[0], d.y * s.size[1], d.z * s.size[2]);
    s.bumps.forEach((b, k) => {
      const away = 1 - d.dot(dirs[k]);
      p.addScaledVector(dirs[k], b.push * Math.exp(-away / b.width));
    });
    pos.setXYZ(i, p.x, p.y, p.z);
    s.paint(d).toArray(colors, i * 3);
  }
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  g.computeVertexNormals();
  return new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 }));
}

function makeEye(side: number, s: HeadStyle) {
  const group = new THREE.Group();
  group.position.set(side * s.eye[0], s.eye[1], s.eye[2]);
  group.rotation.y = side * 0.32;
  group.scale.setScalar(s.eyeSize);
  group.add(ball([1, 1.12, 0.6], [0, 0, 0], mat(0xffffff, 0.2)));
  group.add(ball([0.66, 0.74, 0.3], [-side * 0.1, 0, 0.42], mat(s.iris, 0.25)));
  group.add(ball([0.4, 0.5, 0.2], [-side * 0.12, 0, 0.58], mat(0x0d0b0c, 0.15)));
  const light = new THREE.MeshBasicMaterial({ color: 0xffffff });
  group.add(ball([0.15, 0.17, 0.08], [0.14, 0.26, 0.76], light));
  group.add(ball([0.07, 0.08, 0.05], [-0.24, -0.2, 0.74], light));
  // The lid is a half shell that turns down over the eye.
  const lid = new THREE.Mesh(
    new THREE.SphereGeometry(1.1, 40, 20, 0, Math.PI * 2, 0, Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: side > 0 ? s.lidRight ?? s.fur : s.fur, roughness: 0.8, side: THREE.DoubleSide })
  );
  // The stretch sits on a parent, so that the lid keeps the shape of the eye while it turns.
  const socket = new THREE.Group();
  socket.scale.set(1, 1.12, 0.72);
  socket.add(lid);
  group.add(socket);
  return { group, lid };
}

/** A flat, softly pointed ear. `lean` tilts it outwards, `fold` bends the upper half forward. */
function makeEar(side: number, s: HeadStyle, o: { at: V3; width: number; length: number; point: number; lean: number; fold: number }) {
  const build = (w: number, l: number, depth: number, color: number, tip: number) => {
    const g = new THREE.SphereGeometry(1, 48, 48);
    const pos = g.attributes.position as THREE.BufferAttribute;
    const colors = new Float32Array(pos.count * 3);
    const base = new THREE.Color(color);
    const end = new THREE.Color(tip);
    for (let i = 0; i < pos.count; i++) {
      const t = (pos.getY(i) + 1) / 2;
      const taper = 1 - o.point * t * t;
      let y = t * l;
      let z = pos.getZ(i) * depth;
      const half = o.length * 0.5;
      if (o.fold > 0 && y > half) {
        // Bend around a circle, keeping the thickness at a right angle to the bend.
        const r = half / o.fold;
        const a = (y - half) / r;
        const inside = r - z;
        y = half + Math.sin(a) * inside;
        z = r - Math.cos(a) * inside;
      }
      pos.setXYZ(i, pos.getX(i) * w * taper, y, z);
      base.clone().lerp(end, smooth(0.68, 0.8, t)).toArray(colors, i * 3);
    }
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    g.computeVertexNormals();
    return new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 }));
  };
  const ear = new THREE.Group();
  ear.add(build(o.width, o.length, 0.12, s.fur, s.tip));
  const inner = build(o.width * 0.64, o.length * 0.76, 0.07, s.inner, s.inner);
  inner.position.set(0, o.length * 0.05, 0.085);
  ear.add(inner);
  ear.position.set(side * o.at[0], o.at[1], o.at[2]);
  ear.rotation.set(-0.08, side * 0.25, -side * o.lean);
  return ear;
}

function makeBrow(side: number, s: HeadStyle, color: number) {
  const brow = new THREE.Mesh(new THREE.CapsuleGeometry(0.03, 0.17, 6, 14), mat(color, 0.9));
  brow.rotation.set(0, side * 0.35, Math.PI / 2 - side * 0.22);
  brow.position.set(side * s.eye[0], s.eye[1] + s.eyeSize * 1.75, s.eye[2] + 0.02);
  return brow;
}

function assemble(s: HeadStyle, ears: THREE.Group[], browColor: number): HeadRig {
  const root = new THREE.Group();
  root.add(createFaceOccluderMesh());
  root.add(sculptHead(s));
  ears.forEach((ear) => root.add(ear));
  root.add(ball(s.noseSize, s.noseAt, mat(s.nose, 0.3)));

  const jaw = new THREE.Group();
  jaw.position.set(0, s.jawAt[1], s.jawAt[2] - s.jawSize[2]);
  jaw.add(ball(s.jawSize, [0, 0, s.jawSize[2]], mat(s.pale)));
  jaw.add(ball([s.jawSize[0] * 0.8, s.jawSize[1] * 0.55, s.jawSize[2] * 0.86], [0, s.jawSize[1] * 0.52, s.jawSize[2]], mat(0x4a1820, 0.6)));
  jaw.add(ball([s.jawSize[0] * 0.5, s.jawSize[1] * 0.4, s.jawSize[2] * 0.6], [0, s.jawSize[1] * 0.74, s.jawSize[2] * 1.05], mat(0xd9707f, 0.5)));
  root.add(jaw);
  if (s.teeth) {
    for (const side of [-1, 1]) {
      root.add(ball([0.048, 0.075, 0.03], [side * 0.05, s.jawAt[1] + 0.05, s.jawAt[2] + s.jawSize[2] * 0.9], mat(0xffffff, 0.3)));
    }
  }

  const eyes = [makeEye(-1, s), makeEye(1, s)];
  eyes.forEach((e) => root.add(e.group));
  const brows = [makeBrow(-1, s, browColor), makeBrow(1, s, browColor)];
  brows.forEach((b) => root.add(b));
  const browY = brows[0].position.y;

  const clamp = (v: number) => Math.min(Math.max(v || 0, 0), 1);
  const update = (b: HeadBlend) => {
    jaw.rotation.x = clamp(b.jawOpen) * 0.55;
    [b.blinkL, b.blinkR].forEach((blink, i) => {
      const closed = s.lidRest + clamp(blink) * (1 - s.lidRest);
      eyes[i].lid.rotation.x = -1 + closed * 2.05;
    });
    brows.forEach((brow) => (brow.position.y = browY + clamp(b.browUp) * 0.1));
  };
  update({ jawOpen: 0, blinkL: 0, blinkR: 0, browUp: 0 });

  const dispose = () => {
    root.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.geometry.dispose();
        (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m.dispose());
      }
    });
  };
  return { root, update, dispose };
}

/** Original fox: rust fur, cream mask, narrow snout, amber eyes, dark ear tips. */
export function buildFoxHead(): HeadRig {
  const fur = new THREE.Color(0xc9551f);
  const pale = new THREE.Color(0xfbeedb);
  const s: HeadStyle = {
    size: [1, 0.86, 0.86],
    bumps: [
      { dir: [0, -0.3, 1], push: 0.62, width: 0.07 },
      { dir: [-0.95, -0.42, 0.25], push: 0.3, width: 0.06 },
      { dir: [0.95, -0.42, 0.25], push: 0.3, width: 0.06 },
    ],
    paint: (d) => {
      // Cream below a line that dips at the snout and climbs over the cheeks.
      const line = -0.3 + 0.34 * smooth(0.1, 0.6, Math.abs(d.x));
      const cream = smooth(line + 0.05, line - 0.05, d.y) * smooth(-0.35, 0, d.z);
      return fur.clone().lerp(pale, cream);
    },
    fur: 0xc9551f, pale: 0xfbeedb, inner: 0xf3d3b8, tip: 0x33201a, nose: 0x1a1213, iris: 0xd9921e,
    eye: [0.36, 0.1, 0.8], eyeSize: 0.2, lidRest: 0.2,
    noseAt: [0, -0.32, 1.44], noseSize: [0.115, 0.085, 0.08],
    jawAt: [0, -0.56, 0.86], jawSize: [0.17, 0.09, 0.34], teeth: false,
  };
  const ears = [-1, 1].map((side) =>
    makeEar(side, s, { at: [0.6, 0.5, -0.05], width: 0.42, length: 1.05, point: 0.86, lean: 0.3, fold: 0 })
  );
  return assemble(s, ears, 0x6b2a12);
}

/** Original bunny: warm cream fur, cocoa patches, hazel eyes, one ear folded over. */
export function buildBunnyHead(): HeadRig {
  const fur = new THREE.Color(0xeadbc8);
  const pale = new THREE.Color(0xfffaf2);
  const cocoa = new THREE.Color(0xa87b5b);
  const s: HeadStyle = {
    size: [0.94, 0.9, 0.86],
    bumps: [
      { dir: [-0.17, -0.34, 1], push: 0.2, width: 0.035 },
      { dir: [0.17, -0.34, 1], push: 0.2, width: 0.035 },
      { dir: [-0.8, -0.5, 0.5], push: 0.16, width: 0.09 },
      { dir: [0.8, -0.5, 0.5], push: 0.16, width: 0.09 },
    ],
    paint: (d) => {
      const c = fur.clone().lerp(pale, smooth(0.62, 0.86, d.z - Math.abs(d.y + 0.35) * 0.4));
      const patch = smooth(0.62, 0.5, Math.hypot(d.x - 0.52, (d.y - 0.32) * 0.9, d.z - 0.72));
      return c.lerp(cocoa, patch);
    },
    fur: 0xeadbc8, pale: 0xfffaf2, inner: 0xf0b3ac, tip: 0xa87b5b, nose: 0xd9808a, iris: 0x7a5a2c,
    eye: [0.37, 0.12, 0.77], eyeSize: 0.23, lidRest: 0.06, lidRight: 0xa87b5b,
    noseAt: [0, -0.18, 1.0], noseSize: [0.085, 0.06, 0.05],
    jawAt: [0, -0.52, 0.76], jawSize: [0.13, 0.08, 0.2], teeth: true,
  };
  const ears = [
    makeEar(-1, s, { at: [0.36, 0.66, -0.08], width: 0.25, length: 1.65, point: 0.45, lean: 0.14, fold: 0 }),
    makeEar(1, s, { at: [0.38, 0.66, -0.08], width: 0.25, length: 1.6, point: 0.45, lean: 0.28, fold: 2 }),
  ];
  return assemble(s, ears, 0x8a6246);
}

export function buildBuiltinHead(kind: BuiltinKind): HeadRig {
  return kind === 'fox' ? buildFoxHead() : buildBunnyHead();
}

/** Soft three-point lighting for the character layer. */
export function addCharacterLights(scene: THREE.Scene): void {
  scene.add(new THREE.HemisphereLight(0xffffff, 0x6a6470, 1.7));
  const key = new THREE.DirectionalLight(0xfff6ea, 1.9);
  key.position.set(2, 3, 4);
  scene.add(key);
  const fill = new THREE.DirectionalLight(0xc9d6ff, 0.5);
  fill.position.set(-3, 0, 3);
  scene.add(fill);
}
