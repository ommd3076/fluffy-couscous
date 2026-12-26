import { describe, expect, it } from 'vitest';
import { glide, Pose } from '../../src/ar/glide';

const pose = (x: number, roll = 0): Pose => ({
  center: { x, y: 0.5 },
  box: { xMin: x - 0.1, yMin: 0.4, width: 0.2, height: 0.2 },
  rotation: { pitch: 0, yaw: 0, roll },
});

describe('glide', () => {
  it('starts exactly on a new face', () => expect(glide(undefined, pose(0.7), 16)).toEqual(pose(0.7)));
  it('covers part of the way in one picture and nearly all in 300 ms', () => {
    const one = glide(pose(0), pose(1), 16).center.x;
    expect(one).toBeGreaterThan(0.1);
    expect(one).toBeLessThan(0.5);
    expect(glide(pose(0), pose(1), 300).center.x).toBeGreaterThan(0.99);
  });
  it('turns the short way round', () => {
    const roll = glide(pose(0, 3.1), pose(0, -3.1), 20).rotation.roll;
    expect(roll).toBeGreaterThan(3.1);
  });
});
