import { validateCharacterFile } from './characterFile';
import { RecordStore, CHARACTER_STORE, createIndexedDbStore } from './store';

export type CharacterKind = 'builtin' | 'glb' | 'image';

export interface CharacterDef {
  id: string;
  name: string;
  kind: CharacterKind;
  /** Multiplies the head size. 1 means the head size of the built-in characters. */
  scale: number;
  /** Moves the character up (negative) or down (positive), in head radii. */
  offsetY: number;
  accent: string;
}

/** Stored record for a user character: the file itself stays in IndexedDB on this device. */
export interface StoredCharacter extends CharacterDef {
  blob: Blob;
  createdAt: number;
}

export const BUILTIN_CHARACTERS: CharacterDef[] = [
  { id: 'fox', name: 'Fox', kind: 'builtin', scale: 1, offsetY: 0, accent: '#e2702f' },
  { id: 'bunny', name: 'Bunny', kind: 'builtin', scale: 1, offsetY: 0, accent: '#bfc6d6' },
];

const NAME_MAX = 40;

function newId(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return `c-${c.randomUUID()}`;
  return `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function createCharacterRegistry(store: RecordStore<StoredCharacter>) {
  return {
    /** Built-in characters first, then user characters in the order they were added. */
    async listCharacters(): Promise<CharacterDef[]> {
      const custom = (await store.getAll()).sort((a, b) => a.createdAt - b.createdAt);
      return [
        ...BUILTIN_CHARACTERS,
        ...custom.map(({ blob: _blob, createdAt: _created, ...def }) => def),
      ];
    },

    /** Validates the file by its content and stores it. Throws a readable error when refused. */
    async addCharacter(file: Blob, name: string): Promise<CharacterDef> {
      const trimmed = name.trim();
      if (trimmed.length === 0 || trimmed.length > NAME_MAX) {
        throw new Error(`The name must be 1 to ${NAME_MAX} characters.`);
      }
      const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
      const check = validateCharacterFile(head, file.size);
      if (!check.ok) throw new Error(check.reason);
      const record: StoredCharacter = {
        id: newId(),
        name: trimmed,
        kind: check.kind,
        scale: 1,
        offsetY: 0,
        accent: '#7c83ff',
        blob: file,
        createdAt: Date.now(),
      };
      await store.put(record);
      const { blob: _blob, createdAt: _created, ...def } = record;
      return def;
    },

    async removeCharacter(id: string): Promise<void> {
      if (BUILTIN_CHARACTERS.some((c) => c.id === id)) {
        throw new Error('Built-in characters cannot be removed.');
      }
      await store.delete(id);
    },

    async getCharacterBlob(id: string): Promise<Blob | undefined> {
      return (await store.get(id))?.blob;
    },
  };
}

type Registry = ReturnType<typeof createCharacterRegistry>;
let defaultRegistry: Registry | null = null;

/** Registry backed by IndexedDB in the browser. Created on first use, so tests never touch it. */
export function getDefaultRegistry(): Registry {
  if (!defaultRegistry) {
    defaultRegistry = createCharacterRegistry(createIndexedDbStore<StoredCharacter>(CHARACTER_STORE));
  }
  return defaultRegistry;
}

export const listCharacters = () => getDefaultRegistry().listCharacters();
export const addCharacter = (file: Blob, name: string) => getDefaultRegistry().addCharacter(file, name);
export const removeCharacter = (id: string) => getDefaultRegistry().removeCharacter(id);
export const getCharacterBlob = (id: string) => getDefaultRegistry().getCharacterBlob(id);
