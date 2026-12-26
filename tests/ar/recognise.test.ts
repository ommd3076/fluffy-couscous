import { describe, it, expect } from 'vitest';
import { createMemoryStore } from '../../src/ar/store';
import { createRecogniser } from '../../src/ar/recognise';

// Vectors are 128 long. Person A and person B differ in the first components.
function vec(first: number, second: number): number[] {
  const v = new Array(128).fill(0);
  v[0] = first;
  v[1] = second;
  return v;
}
function samples(first: number, second: number, n = 5, jitter = 0.01): number[][] {
  return Array.from({ length: n }, (_, i) => vec(first + i * jitter, second));
}

describe('recogniser enrol / match / forget', () => {
  it('refuses enrolment with fewer than 5 samples', async () => {
    const r = createRecogniser(createMemoryStore());
    await expect(r.enrol('Ann', 'fox', samples(0, 0, 4))).rejects.toThrow();
  });

  it('refuses a sample of the wrong length', async () => {
    const r = createRecogniser(createMemoryStore());
    const bad = samples(0, 0);
    bad[2] = [1, 2, 3];
    await expect(r.enrol('Ann', 'fox', bad)).rejects.toThrow();
  });

  it('matches a known person and returns their character', async () => {
    const r = createRecogniser(createMemoryStore());
    await r.enrol('Ann', 'fox', samples(0, 0));
    await r.enrol('Bea', 'bunny', samples(5, 5));
    const m = await r.match(vec(0.02, 0.01));
    expect(m).not.toBeNull();
    expect(m!.name).toBe('Ann');
    expect(m!.characterId).toBe('fox');
  });

  it('returns null for an unknown face', async () => {
    const r = createRecogniser(createMemoryStore());
    await r.enrol('Ann', 'fox', samples(0, 0));
    expect(await r.match(vec(3, 3))).toBeNull();
  });

  it('returns null when two enrolled people look similar', async () => {
    const r = createRecogniser(createMemoryStore());
    await r.enrol('Ann', 'fox', samples(0, 0));
    await r.enrol('Twin', 'bunny', samples(0.05, 0));
    // Equally close to both: the margin rule refuses to guess.
    expect(await r.match(vec(0.025, 0))).toBeNull();
  });

  it('forgets a person so their face is unknown again', async () => {
    const store = createMemoryStore();
    const r = createRecogniser(store);
    const rec = await r.enrol('Ann', 'fox', samples(0, 0));
    expect((await r.list()).length).toBe(1);
    await r.forget(rec.id);
    expect((await r.list()).length).toBe(0);
    expect(await r.match(vec(0, 0))).toBeNull();
  });
});
