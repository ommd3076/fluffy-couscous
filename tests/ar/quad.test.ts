import { describe, it, expect } from 'vitest';
import {
  orderQuad,
  alignQuad,
  isSimpleQuad,
  quadArea,
  pointInQuad,
  pickWindowHands,
  quadFromHands,
  QuadTracker,
  HAND_HOLD_MS,
  type Pt,
  type HandTips,
  type Quad,
} from '../../src/ar/quad';

// Small deterministic random generator so the property tests are repeatable.
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

describe('orderQuad', () => {
  it('turns a bow-tie input into a simple quadrilateral', () => {
    // Index tips and thumb tips of two crossed hands: the naive order self-crosses.
    const bow: Pt[] = [
      { x: 0.1, y: 0.1 },
      { x: 0.9, y: 0.1 },
      { x: 0.1, y: 0.9 },
      { x: 0.9, y: 0.9 },
    ];
    const q = orderQuad(bow);
    expect(isSimpleQuad(q)).toBe(true);
    expect(quadArea(q)).toBeCloseTo(0.64, 6);
  });

  it('keeps every random four-point set simple', () => {
    const r = rng(42);
    for (let k = 0; k < 2000; k++) {
      const pts: Pt[] = [0, 1, 2, 3].map(() => ({ x: r(), y: r() }));
      const q = orderQuad(pts);
      expect(isSimpleQuad(q)).toBe(true);
    }
  });

  it('keeps the four original corners', () => {
    const pts: Pt[] = [
      { x: 0.2, y: 0.3 },
      { x: 0.7, y: 0.2 },
      { x: 0.8, y: 0.6 },
      { x: 0.3, y: 0.7 },
    ];
    const q = orderQuad(pts);
    for (const p of pts) {
      expect(q.some((c) => c.x === p.x && c.y === p.y)).toBe(true);
    }
  });

  it('throws when not given four points', () => {
    expect(() => orderQuad([{ x: 0, y: 0 }])).toThrow();
  });
});

describe('alignQuad', () => {
  it('rotates the new corner order to match the previous one', () => {
    const prev: Quad = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
      { x: 0, y: 1 },
    ];
    const rotated: Quad = [prev[2], prev[3], prev[0], prev[1]];
    const aligned = alignQuad(prev, rotated);
    expect(aligned).toEqual(prev);
  });
});

describe('pointInQuad', () => {
  const square: Quad = [
    { x: 0, y: 0 },
    { x: 1, y: 0 },
    { x: 1, y: 1 },
    { x: 0, y: 1 },
  ];

  it('is true inside and false outside', () => {
    expect(pointInQuad({ x: 0.5, y: 0.5 }, square)).toBe(true);
    expect(pointInQuad({ x: 1.5, y: 0.5 }, square)).toBe(false);
    expect(pointInQuad({ x: 0.5, y: -0.2 }, square)).toBe(false);
  });

  it('handles a concave (dart) shape', () => {
    const dart: Quad = [
      { x: 0, y: 0 },
      { x: 1, y: 0.5 },
      { x: 0, y: 1 },
      { x: 0.3, y: 0.5 },
    ];
    expect(pointInQuad({ x: 0.5, y: 0.5 }, dart)).toBe(true);
    // The notch of the dart is outside even though it is inside the bounding box.
    expect(pointInQuad({ x: 0.1, y: 0.5 }, dart)).toBe(false);
    expect(pointInQuad({ x: 0.7, y: 0.3 }, dart)).toBe(false);
  });
});

describe('thin strips', () => {
  it('a very thin horizontal strip still contains its middle and not the outside', () => {
    const strip = orderQuad([
      { x: 0.2, y: 0.5 },
      { x: 0.8, y: 0.5 },
      { x: 0.8, y: 0.503 },
      { x: 0.2, y: 0.503 },
    ]);
    expect(quadArea(strip)).toBeGreaterThan(0);
    expect(pointInQuad({ x: 0.5, y: 0.5015 }, strip)).toBe(true);
    expect(pointInQuad({ x: 0.5, y: 0.52 }, strip)).toBe(false);
    expect(pointInQuad({ x: 0.5, y: 0.48 }, strip)).toBe(false);
  });

  it('a strip tilted by the hands contains points along its diagonal', () => {
    // Two hands whose tips line up on a tilted line, a sliver of a window.
    const hands: HandTips[] = [
      { thumb: { x: 0.2, y: 0.3 }, index: { x: 0.25, y: 0.32 }, handedness: 'Left' },
      { thumb: { x: 0.8, y: 0.7 }, index: { x: 0.78, y: 0.72 }, handedness: 'Right' },
    ];
    const q = quadFromHands(hands, 1);
    expect(q).not.toBeNull();
    expect(isSimpleQuad(q!)).toBe(true);
    expect(pointInQuad({ x: 0.5, y: 0.5 }, q!)).toBe(true);
    expect(pointInQuad({ x: 0.5, y: 0.2 }, q!)).toBe(false);
  });

  it('a sliver with almost no area is rejected as no window', () => {
    const hands: HandTips[] = [
      { thumb: { x: 0.2, y: 0.5 }, index: { x: 0.4, y: 0.5 } },
      { thumb: { x: 0.6, y: 0.5 }, index: { x: 0.8, y: 0.5 } },
    ];
    expect(quadFromHands(hands, 1)).toBeNull();
  });
});

describe('quadFromHands and hand pairing', () => {
  const left: HandTips = {
    thumb: { x: 0.3, y: 0.4 },
    index: { x: 0.35, y: 0.3 },
    handedness: 'Left',
  };
  const right: HandTips = {
    thumb: { x: 0.7, y: 0.4 },
    index: { x: 0.65, y: 0.3 },
    handedness: 'Right',
  };

  it('needs two hands', () => {
    expect(quadFromHands([left], 1)).toBeNull();
    expect(quadFromHands([], 1)).toBeNull();
  });

  it('uses the four tips of two hands as corners', () => {
    const q = quadFromHands([left, right], 1)!;
    const corners = [left.index, right.index, right.thumb, left.thumb];
    for (const c of corners) {
      expect(q.some((p) => Math.abs(p.x - c.x) < 1e-9 && Math.abs(p.y - c.y) < 1e-9)).toBe(true);
    }
    expect(isSimpleQuad(q)).toBe(true);
  });

  it('prefers opposite handedness when four hands are visible', () => {
    const leftB: HandTips = { thumb: { x: 0.1, y: 0.9 }, index: { x: 0.12, y: 0.95 }, handedness: 'Left' };
    const rightB: HandTips = { thumb: { x: 0.2, y: 0.9 }, index: { x: 0.18, y: 0.95 }, handedness: 'Right' };
    const pair = pickWindowHands([leftB, left, right, rightB], 1)!;
    expect(pair[0].handedness).not.toBe(pair[1].handedness);
  });

  it('falls back to the largest pair when handedness is unknown', () => {
    const a: HandTips = { thumb: { x: 0.1, y: 0.1 }, index: { x: 0.2, y: 0.1 } };
    const b: HandTips = { thumb: { x: 0.9, y: 0.9 }, index: { x: 0.8, y: 0.9 } };
    const c: HandTips = { thumb: { x: 0.45, y: 0.44 }, index: { x: 0.5, y: 0.44 } };
    const pair = pickWindowHands([a, c, b], 1)!;
    const pairIsAB =
      (pair[0] === a && pair[1] === b) || (pair[0] === b && pair[1] === a);
    expect(pairIsAB).toBe(true);
  });

  it('uses the aspect ratio when measuring area', () => {
    const wide: HandTips[] = [
      { thumb: { x: 0.1, y: 0.5 }, index: { x: 0.1, y: 0.2 } },
      { thumb: { x: 0.9, y: 0.5 }, index: { x: 0.9, y: 0.2 } },
    ];
    const areaNarrow = quadArea(quadFromHands(wide, 1)!, 1);
    const areaWide = quadArea(quadFromHands(wide, 16 / 9)!, 16 / 9);
    expect(areaWide).toBeGreaterThan(areaNarrow);
  });
});

describe('QuadTracker hold', () => {
  const q: Quad = [
    { x: 0.2, y: 0.2 },
    { x: 0.8, y: 0.2 },
    { x: 0.8, y: 0.8 },
    { x: 0.2, y: 0.8 },
  ];

  it('returns the window straight away when hands appear', () => {
    const t = new QuadTracker();
    expect(t.update(q, 0)).not.toBeNull();
  });

  it('holds the window for 300 ms when the hands drop out', () => {
    const t = new QuadTracker();
    t.update(q, 1000);
    expect(t.update(null, 1000 + 100)).not.toBeNull();
    expect(t.update(null, 1000 + HAND_HOLD_MS - 1)).not.toBeNull();
    expect(t.update(null, 1000 + HAND_HOLD_MS)).toBeNull();
  });

  it('returns null immediately when no window was ever seen', () => {
    const t = new QuadTracker();
    expect(t.update(null, 500)).toBeNull();
  });

  it('forgets the window after the hold, so a later loss gives null without a new hold', () => {
    const t = new QuadTracker();
    t.update(q, 0);
    expect(t.update(null, 400)).toBeNull();
    expect(t.update(null, 410)).toBeNull();
  });

  it('smooths a jittery corner but stays close to the raw position', () => {
    const t = new QuadTracker();
    t.update(q, 0);
    const moved: Quad = [
      { x: 0.21, y: 0.2 },
      { x: 0.8, y: 0.2 },
      { x: 0.8, y: 0.8 },
      { x: 0.2, y: 0.8 },
    ];
    const out = t.update(moved, 33)!;
    expect(Math.abs(out[0].x - 0.2)).toBeLessThan(0.01 + 1e-9);
    expect(out[0].x).toBeGreaterThan(0.2);
  });
});
