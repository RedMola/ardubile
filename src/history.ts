/** Recently opened games, kept in IndexedDB so large files fit. */
export interface RecentGame {
  name: string;
  fileName: string;
  data: ArrayBuffer;
  time: number;
  author?: string;
  version?: string;
  thumbnail?: string;
}

export interface RecentEntry {
  name: string;
  fileName: string;
  data: ArrayBuffer;
  author?: string;
  version?: string;
  thumbnail?: string;
}

const DB_NAME = 'arduboy-recent';
const STORE = 'games';
const LIMIT = 6;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'name' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function withStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest): Promise<T> {
  const db = await openDb();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const request = run(tx.objectStore(STORE));
    request.onsuccess = () => resolve(request.result as T);
    request.onerror = () => reject(request.error);
    tx.oncomplete = () => db.close();
    tx.onerror = () => reject(tx.error);
  });
}

export async function listRecent(): Promise<RecentGame[]> {
  const all = await withStore<RecentGame[]>('readonly', (store) => store.getAll());
  return all.sort((a, b) => b.time - a.time);
}

export async function addRecent(entry: RecentEntry): Promise<void> {
  const record: RecentGame = { ...entry, time: Date.now() };
  await withStore('readwrite', (store) => store.put(record));
  const all = await listRecent();
  for (const old of all.slice(LIMIT)) {
    await withStore('readwrite', (store) => store.delete(old.name));
  }
}

export async function removeRecent(name: string): Promise<void> {
  await withStore('readwrite', (store) => store.delete(name));
}

export async function clearRecent(): Promise<void> {
  await withStore('readwrite', (store) => store.clear());
}
