/** Object stores used by the picture: user characters and face enrolments. */
export const DB_NAME = 'fluffy-couscous-ar';
export const DB_VERSION = 1;
export const CHARACTER_STORE = 'characters';
export const ENROLMENT_STORE = 'enrolments';

/** Small async record store. The IndexedDB version is used in the browser, the memory one in tests. */
export interface RecordStore<T extends { id: string }> {
  getAll(): Promise<T[]>;
  get(id: string): Promise<T | undefined>;
  put(value: T): Promise<void>;
  delete(id: string): Promise<void>;
}

export function createMemoryStore<T extends { id: string }>(): RecordStore<T> {
  const map = new Map<string, T>();
  return {
    async getAll() {
      return Array.from(map.values());
    },
    async get(id) {
      return map.get(id);
    },
    async put(value) {
      map.set(value.id, value);
    },
    async delete(id) {
      map.delete(id);
    },
  };
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(new Error('This browser has no IndexedDB, so characters cannot be saved.'));
        return;
      }
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        for (const name of [CHARACTER_STORE, ENROLMENT_STORE]) {
          if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        dbPromise = null;
        reject(req.error ?? new Error('Could not open storage'));
      };
    });
  }
  return dbPromise;
}

function request<R>(storeName: string, mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<R>): Promise<R> {
  return openDb().then(
    (db) =>
      new Promise<R>((resolve, reject) => {
        const tx = db.transaction(storeName, mode);
        const req = run(tx.objectStore(storeName));
        req.onsuccess = () => resolve(req.result);
        tx.onerror = () => reject(tx.error ?? new Error('Storage error'));
      })
  );
}

/** IndexedDB-backed record store for one object store (key path `id`). */
export function createIndexedDbStore<T extends { id: string }>(storeName: string): RecordStore<T> {
  return {
    async getAll() {
      return (await request<T[]>(storeName, 'readonly', (s) => s.getAll())) ?? [];
    },
    async get(id) {
      return request<T | undefined>(storeName, 'readonly', (s) => s.get(id));
    },
    async put(value) {
      await request(storeName, 'readwrite', (s) => s.put(value));
    },
    async delete(id) {
      await request(storeName, 'readwrite', (s) => s.delete(id));
    },
  };
}
