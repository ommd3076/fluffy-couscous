import { describe, it, expect } from 'vitest';
import { createMemoryStore } from '../../src/ar/store';
import { createCharacterRegistry, BUILTIN_CHARACTERS } from '../../src/ar/characters';

function pngBlob(extra = 0): Blob {
  const bytes = new Uint8Array(24 + extra);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  return new Blob([bytes], { type: 'application/octet-stream' });
}

describe('record store (memory implementation)', () => {
  it('puts, gets, lists and deletes records', async () => {
    const s = createMemoryStore<{ id: string; v: number }>();
    await s.put({ id: 'a', v: 1 });
    await s.put({ id: 'b', v: 2 });
    expect(await s.get('a')).toEqual({ id: 'a', v: 1 });
    expect((await s.getAll()).map((r) => r.id).sort()).toEqual(['a', 'b']);
    await s.delete('a');
    expect(await s.get('a')).toBeUndefined();
    expect((await s.getAll()).length).toBe(1);
  });

  it('overwrites a record with the same id', async () => {
    const s = createMemoryStore<{ id: string; v: number }>();
    await s.put({ id: 'a', v: 1 });
    await s.put({ id: 'a', v: 9 });
    expect(await s.get('a')).toEqual({ id: 'a', v: 9 });
  });
});

describe('character registry', () => {
  it('lists the built-in fox and bunny first', async () => {
    const reg = createCharacterRegistry(createMemoryStore());
    const list = await reg.listCharacters();
    expect(list.map((c) => c.id)).toEqual(['fox', 'bunny']);
    expect(BUILTIN_CHARACTERS.every((c) => c.kind === 'builtin')).toBe(true);
  });

  it('adds a valid png and lists it after the built-ins', async () => {
    const reg = createCharacterRegistry(createMemoryStore());
    const added = await reg.addCharacter(pngBlob(), '  Wolf ');
    expect(added.kind).toBe('image');
    expect(added.name).toBe('Wolf');
    const list = await reg.listCharacters();
    expect(list.map((c) => c.id)).toEqual(['fox', 'bunny', added.id]);
    expect(await reg.getCharacterBlob(added.id)).toBeInstanceOf(Blob);
  });

  it('refuses an invalid file and stores nothing', async () => {
    const reg = createCharacterRegistry(createMemoryStore());
    await expect(reg.addCharacter(new Blob(['not an image at all']), 'x')).rejects.toThrow();
    expect((await reg.listCharacters()).length).toBe(2);
  });

  it('refuses an empty name', async () => {
    const reg = createCharacterRegistry(createMemoryStore());
    await expect(reg.addCharacter(pngBlob(), '   ')).rejects.toThrow();
  });

  it('removes a user character but never a built-in', async () => {
    const reg = createCharacterRegistry(createMemoryStore());
    const added = await reg.addCharacter(pngBlob(), 'Owl');
    await reg.removeCharacter(added.id);
    expect((await reg.listCharacters()).map((c) => c.id)).toEqual(['fox', 'bunny']);
    await expect(reg.removeCharacter('fox')).rejects.toThrow();
  });
});
