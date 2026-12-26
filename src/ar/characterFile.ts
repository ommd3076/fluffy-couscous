/** Largest character file accepted, in bytes. */
export const MAX_CHARACTER_BYTES = 25 * 1024 * 1024;

export type CharacterFileResult =
  | { ok: true; kind: 'glb' | 'image'; mime: 'model/gltf-binary' | 'image/png' | 'image/webp' }
  | { ok: false; reason: string };

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function ascii(bytes: Uint8Array, offset: number, text: string): boolean {
  if (bytes.length < offset + text.length) return false;
  for (let i = 0; i < text.length; i++) {
    if (bytes[offset + i] !== text.charCodeAt(i)) return false;
  }
  return true;
}

/**
 * Decides what a file is from its first bytes, never from its name or claimed type.
 * `head` must hold at least the first 12 bytes of the file; `size` is the whole file size.
 */
export function validateCharacterFile(head: Uint8Array, size: number): CharacterFileResult {
  if (!Number.isFinite(size) || size <= 0) {
    return { ok: false, reason: 'The file is empty.' };
  }
  if (size > MAX_CHARACTER_BYTES) {
    return { ok: false, reason: 'The file is larger than 25 MB.' };
  }
  if (ascii(head, 0, 'glTF')) {
    if (head.length < 8) return { ok: false, reason: 'The model file is cut short.' };
    const version = new DataView(head.buffer, head.byteOffset, head.byteLength).getUint32(4, true);
    if (version !== 2) return { ok: false, reason: 'Only glTF 2.0 (.glb) models are supported.' };
    return { ok: true, kind: 'glb', mime: 'model/gltf-binary' };
  }
  if (head.length >= PNG_MAGIC.length && PNG_MAGIC.every((b, i) => head[i] === b)) {
    return { ok: true, kind: 'image', mime: 'image/png' };
  }
  if (ascii(head, 0, 'RIFF') && ascii(head, 8, 'WEBP')) {
    return { ok: true, kind: 'image', mime: 'image/webp' };
  }
  return { ok: false, reason: 'Use a .glb model, or a .png or .webp image.' };
}
