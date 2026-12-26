import { TrackedFace } from '../types';

export type Pose = Pick<TrackedFace, 'center' | 'box' | 'rotation'>;

/** Time in which most of the way to a new find is covered. */
const GLIDE_MS = 55;

/** Moves the drawn head towards the newest find, so that it glides between finds. */
export function glide(shown: Pose | undefined, target: Pose, elapsedMs: number): Pose {
  if (!shown) return { center: { ...target.center }, box: { ...target.box }, rotation: { ...target.rotation } };
  const k = 1 - Math.exp(-Math.max(elapsedMs, 0) / GLIDE_MS);
  const mix = (a: number, b: number) => a + (b - a) * k;
  const turn = (a: number, b: number) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * k;
  return {
    center: { x: mix(shown.center.x, target.center.x), y: mix(shown.center.y, target.center.y) },
    box: {
      xMin: mix(shown.box.xMin, target.box.xMin),
      yMin: mix(shown.box.yMin, target.box.yMin),
      width: mix(shown.box.width, target.box.width),
      height: mix(shown.box.height, target.box.height),
    },
    rotation: {
      pitch: turn(shown.rotation.pitch, target.rotation.pitch),
      yaw: turn(shown.rotation.yaw, target.rotation.yaw),
      roll: turn(shown.rotation.roll, target.rotation.roll),
    },
  };
}
