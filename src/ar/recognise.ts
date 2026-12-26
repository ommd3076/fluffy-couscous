import {
  Enrolment,
  MatchResult,
  matchDescriptor,
  validateSamples,
} from './matching';
import { RecordStore, ENROLMENT_STORE, createIndexedDbStore } from './store';

const NAME_MAX = 40;

function newId(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return `p-${c.randomUUID()}`;
  return `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function createRecogniser(store: RecordStore<Enrolment>) {
  let cache: Enrolment[] | null = null;
  const load = async (): Promise<Enrolment[]> => {
    if (!cache) cache = await store.getAll();
    return cache;
  };
  return {
    /** Stores a person with a character. Needs at least five descriptor samples. */
    async enrol(name: string, characterId: string, samples: number[][]): Promise<Enrolment> {
      const trimmed = name.trim();
      if (trimmed.length === 0 || trimmed.length > NAME_MAX) {
        throw new Error(`The name must be 1 to ${NAME_MAX} characters.`);
      }
      if (characterId.length === 0) throw new Error('Choose a character first.');
      const problem = validateSamples(samples);
      if (problem) throw new Error(problem);
      const record: Enrolment = { id: newId(), name: trimmed, characterId, samples };
      await store.put(record);
      cache = [...(await load()).filter((e) => e.id !== record.id), record];
      return record;
    },

    /** Best match, or null when the face is unknown or ambiguous. */
    async match(vector: ArrayLike<number>): Promise<MatchResult | null> {
      const people = await load();
      return matchDescriptor(vector, people);
    },

    async forget(id: string): Promise<void> {
      await store.delete(id);
      cache = (await load()).filter((e) => e.id !== id);
    },

    async list(): Promise<Enrolment[]> {
      return [...(await load())];
    },
  };
}

type Recogniser = ReturnType<typeof createRecogniser>;
let defaultRecogniser: Recogniser | null = null;

function getDefault(): Recogniser {
  if (!defaultRecogniser) {
    defaultRecogniser = createRecogniser(createIndexedDbStore<Enrolment>(ENROLMENT_STORE));
  }
  return defaultRecogniser;
}

export const enrol = (name: string, characterId: string, samples: number[][]) =>
  getDefault().enrol(name, characterId, samples);
export const match = (vector: ArrayLike<number>) => getDefault().match(vector);
export const forget = (id: string) => getDefault().forget(id);
export const listEnrolments = () => getDefault().list();

export { describeFace, warmUp } from './faceVector';
