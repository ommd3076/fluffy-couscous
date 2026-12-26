import { describe, it, expect } from 'vitest';
import { validateCharacterFile, MAX_CHARACTER_BYTES } from '../../src/ar/characterFile';

const enc = (s: string) => new TextEncoder().encode(s);

function glb(version = 2): Uint8Array {
  const b = new Uint8Array(20);
  b.set(enc('glTF'), 0);
  new DataView(b.buffer).setUint32(4, version, true);
  return b;
}
function png(): Uint8Array {
  const b = new Uint8Array(24);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  return b;
}
function webp(): Uint8Array {
  const b = new Uint8Array(24);
  b.set(enc('RIFF'), 0);
  b.set(enc('WEBP'), 8);
  return b;
}

describe('validateCharacterFile', () => {
  it('accepts a glb by its magic and version 2', () => {
    const r = validateCharacterFile(glb(), 5000);
    expect(r).toEqual({ ok: true, kind: 'glb', mime: 'model/gltf-binary' });
  });

  it('accepts a png and a webp by content', () => {
    expect(validateCharacterFile(png(), 900)).toEqual({ ok: true, kind: 'image', mime: 'image/png' });
    expect(validateCharacterFile(webp(), 900)).toEqual({ ok: true, kind: 'image', mime: 'image/webp' });
  });

  it('ignores any file name or claimed type: the content decides', () => {
    // Text bytes are refused even when the caller claims a png.
    expect(validateCharacterFile(enc('hello world, not an image'), 40).ok).toBe(false);
  });

  it('refuses a glb with the wrong version', () => {
    expect(validateCharacterFile(glb(1), 5000).ok).toBe(false);
  });

  it('refuses a RIFF file that is not webp (e.g. wav)', () => {
    const wav = new Uint8Array(24);
    wav.set(enc('RIFF'), 0);
    wav.set(enc('WAVE'), 8);
    expect(validateCharacterFile(wav, 24).ok).toBe(false);
  });

  it('refuses empty files and files over 25 MB', () => {
    expect(validateCharacterFile(png(), 0).ok).toBe(false);
    expect(MAX_CHARACTER_BYTES).toBe(25 * 1024 * 1024);
    expect(validateCharacterFile(png(), MAX_CHARACTER_BYTES + 1).ok).toBe(false);
    expect(validateCharacterFile(png(), MAX_CHARACTER_BYTES).ok).toBe(true);
  });

  it('refuses unknown or very short content', () => {
    expect(validateCharacterFile(new Uint8Array([1, 2]), 2).ok).toBe(false);
  });
});
