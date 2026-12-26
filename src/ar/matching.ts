/** Face-api descriptors are 128 numbers. */
export const DESCRIPTOR_LENGTH = 128;
/** Enrolment needs at least this many samples. */
export const MIN_ENROL_SAMPLES = 5;
/** A face whose nearest enrolled sample is farther than this is "unknown". */
export const MATCH_THRESHOLD = 0.5;
/** The best person must beat the second-best person by at least this much. */
export const MATCH_MARGIN = 0.1;

export interface Enrolment {
  id: string;
  name: string;
  characterId: string;
  samples: number[][];
}

export interface MatchResult {
  id: string;
  name: string;
  characterId: string;
  distance: number;
}

export function euclidean(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let sum = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const d = a[i] - b[i];
    sum += d * d;
  }
  return Math.sqrt(sum);
}

/** Checks the samples before anything is stored: enough of them, right length, all finite. */
export function validateSamples(samples: ArrayLike<number>[]): string | null {
  if (samples.length < MIN_ENROL_SAMPLES) {
    return `Need at least ${MIN_ENROL_SAMPLES} samples, got ${samples.length}.`;
  }
  for (const s of samples) {
    if (s.length !== DESCRIPTOR_LENGTH) {
      return 'A sample has the wrong length.';
    }
    for (let i = 0; i < s.length; i++) {
      if (!Number.isFinite(s[i])) return 'A sample contains an invalid number.';
    }
  }
  return null;
}

/**
 * Matches one face descriptor against the enrolled people.
 * Distance to a person is the distance to their closest sample.
 * Returns null ("unknown") when no one is close enough, or when the best two people
 * are too close to tell apart.
 */
export function matchDescriptor(
  vector: ArrayLike<number>,
  enrolments: Enrolment[],
  threshold = MATCH_THRESHOLD,
  margin = MATCH_MARGIN
): MatchResult | null {
  const scored: MatchResult[] = [];
  for (const person of enrolments) {
    if (person.samples.length === 0) continue;
    let best = Infinity;
    for (const s of person.samples) {
      const d = euclidean(vector, s);
      if (d < best) best = d;
    }
    scored.push({ id: person.id, name: person.name, characterId: person.characterId, distance: best });
  }
  if (scored.length === 0) return null;
  scored.sort((a, b) => a.distance - b.distance);
  const first = scored[0];
  if (first.distance > threshold) return null;
  if (scored.length > 1 && scored[1].distance - first.distance < margin) return null;
  return first;
}
