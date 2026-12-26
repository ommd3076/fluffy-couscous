import { OneEuroPoint2DFilter } from '../utils/smoothing';

/** Normalised image point (0..1 in both axes, camera space, not mirrored). */
export interface Pt {
  x: number;
  y: number;
}

/** One hand as needed for the window: thumb tip (landmark 4) and index tip (landmark 8). */
export interface HandTips {
  thumb: Pt;
  index: Pt;
  handedness?: 'Left' | 'Right' | string;
}

/** Four corners in a non-self-crossing order. */
export type Quad = [Pt, Pt, Pt, Pt];

/** Quads smaller than this area (in aspect-corrected units) are treated as no window. */
export const MIN_QUAD_AREA = 1e-6;

/** How long a window survives after its hands disappear. */
export const HAND_HOLD_MS = 300;

/**
 * Sorts four points by angle around their centroid. For four points that are not
 * collinear the centroid lies inside their hull, so the result is always a simple
 * polygon: a bow-tie input comes back as the convex quadrilateral.
 * The starting corner is the one at the smallest angle, so the order is deterministic.
 */
export function orderQuad(points: Pt[]): Quad {
  if (points.length !== 4) {
    throw new Error('orderQuad needs exactly four points');
  }
  const cx = (points[0].x + points[1].x + points[2].x + points[3].x) / 4;
  const cy = (points[0].y + points[1].y + points[2].y + points[3].y) / 4;
  const sorted = points
    .map((p) => ({ p, a: Math.atan2(p.y - cy, p.x - cx) }))
    .sort((u, v) => u.a - v.a)
    .map((e) => ({ x: e.p.x, y: e.p.y }));
  return [sorted[0], sorted[1], sorted[2], sorted[3]];
}

/**
 * Rotates the corner order of `next` so that corner i is the one closest to corner i of `prev`.
 * Keeps the smoothing filters attached to the same physical corner across frames.
 */
export function alignQuad(prev: Quad, next: Quad): Quad {
  let best = next;
  let bestCost = Infinity;
  for (let shift = 0; shift < 4; shift++) {
    const candidate: Quad = [
      next[shift % 4],
      next[(shift + 1) % 4],
      next[(shift + 2) % 4],
      next[(shift + 3) % 4],
    ];
    let cost = 0;
    for (let i = 0; i < 4; i++) {
      cost += Math.hypot(candidate[i].x - prev[i].x, candidate[i].y - prev[i].y);
    }
    if (cost < bestCost) {
      bestCost = cost;
      best = candidate;
    }
  }
  return best;
}

function segmentsCross(a: Pt, b: Pt, c: Pt, d: Pt): boolean {
  const cross = (o: Pt, p: Pt, q: Pt) => (p.x - o.x) * (q.y - o.y) - (p.y - o.y) * (q.x - o.x);
  const d1 = cross(c, d, a);
  const d2 = cross(c, d, b);
  const d3 = cross(a, b, c);
  const d4 = cross(a, b, d);
  return d1 * d2 < 0 && d3 * d4 < 0;
}

/** True when the four edges of the quad do not cross each other. */
export function isSimpleQuad(q: Quad): boolean {
  // Edges 0-1 and 2-3 are non-adjacent, as are 1-2 and 3-0.
  return !segmentsCross(q[0], q[1], q[2], q[3]) && !segmentsCross(q[1], q[2], q[3], q[0]);
}

/** Absolute area by the shoelace formula, with x scaled by the video aspect ratio. */
export function quadArea(q: Quad, aspect = 1): number {
  let sum = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i];
    const b = q[(i + 1) % 4];
    sum += a.x * aspect * b.y - b.x * aspect * a.y;
  }
  return Math.abs(sum) / 2;
}

/** Even-odd point-in-polygon test. Points exactly on an edge may fall either way. */
export function pointInQuad(p: Pt, q: Quad): boolean {
  let inside = false;
  for (let i = 0, j = 3; i < 4; j = i++) {
    const a = q[i];
    const b = q[j];
    const crosses = a.y > p.y !== b.y > p.y;
    if (crosses && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

/**
 * Chooses the two hands that form the window. Only hands with both tips are considered.
 * Pairs of opposite handedness are preferred when available (one hand per side of the
 * window). Among the candidates the pair with the largest window area wins, so a pair of
 * hands that stretch a window is picked over two hands that sit close together.
 */
export function pickWindowHands(hands: HandTips[], aspect = 1): [HandTips, HandTips] | null {
  if (hands.length < 2) return null;

  const pairs: { a: HandTips; b: HandTips; area: number; opposite: boolean }[] = [];
  for (let i = 0; i < hands.length; i++) {
    for (let j = i + 1; j < hands.length; j++) {
      const a = hands[i];
      const b = hands[j];
      const area = quadArea(orderQuad([a.index, b.index, b.thumb, a.thumb]), aspect);
      const opposite =
        a.handedness !== undefined && b.handedness !== undefined && a.handedness !== b.handedness;
      pairs.push({ a, b, area, opposite });
    }
  }

  const anyOpposite = pairs.some((p) => p.opposite);
  const pool = anyOpposite ? pairs.filter((p) => p.opposite) : pairs;
  let best = pool[0];
  for (const p of pool) {
    if (p.area > best.area) best = p;
  }
  return [best.a, best.b];
}

/**
 * Window quadrilateral from the tips of two hands:
 * index tip of A, index tip of B, thumb tip of B, thumb tip of A, then ordered so it never crosses.
 * Returns null when fewer than two hands are given or when the corners have no area.
 * Strips of any width are accepted; there is no minimum size.
 */
export function quadFromHands(hands: HandTips[], aspect = 1): Quad | null {
  const pair = pickWindowHands(hands, aspect);
  if (!pair) return null;
  const [a, b] = pair;
  const quad = orderQuad([a.index, b.index, b.thumb, a.thumb]);
  if (quadArea(quad, aspect) < MIN_QUAD_AREA) return null;
  return quad;
}

/**
 * Keeps the window steady: smooths each corner with a One Euro filter and holds the
 * last window for up to HAND_HOLD_MS when the hands drop out for a moment.
 */
export class QuadTracker {
  private filters: OneEuroPoint2DFilter[] = [
    new OneEuroPoint2DFilter(),
    new OneEuroPoint2DFilter(),
    new OneEuroPoint2DFilter(),
    new OneEuroPoint2DFilter(),
  ];
  private last: Quad | null = null;
  private lastSeenMs = -Infinity;

  constructor(private readonly holdMs: number = HAND_HOLD_MS) {}

  /** Feed the raw quad (or null when no hands). Returns the quad to draw, or null. */
  update(raw: Quad | null, nowMs: number): Quad | null {
    if (raw) {
      const aligned = this.last ? alignQuad(this.last, raw) : raw;
      const smoothed = aligned.map((p, i) =>
        this.filters[i].filter(p, nowMs)
      ) as Quad;
      this.last = smoothed;
      this.lastSeenMs = nowMs;
      return smoothed;
    }
    if (this.last && nowMs - this.lastSeenMs < this.holdMs) {
      return this.last;
    }
    this.reset();
    return null;
  }

  reset(): void {
    this.last = null;
    this.lastSeenMs = -Infinity;
    this.filters.forEach((f) => f.reset());
  }
}
