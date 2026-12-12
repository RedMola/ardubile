/** Games the user has opened, kept in IndexedDB so large files fit. */
export interface RecentGame {
  name: string;
  fileName: string;
  data: ArrayBuffer;
  time: number;
  author?: string;
  version?: string;
  thumbnail?: string;
  favorite?: boolean;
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
/** The library keeps every game a phone can hold. */
const LIMIT = 100;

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
  const old = await withStore<RecentGame | undefined>('readonly', (store) => store.get(entry.name));
  const record: RecentGame = { ...entry, time: Date.now(), favorite: old?.favorite ?? false };
  await withStore('readwrite', (store) => store.put(record));
  const all = await listRecent();
  for (const extra of all.slice(LIMIT)) {
    await withStore('readwrite', (store) => store.delete(extra.name));
  }
}

export async function setFavorite(name: string, favorite: boolean): Promise<void> {
  const game = await withStore<RecentGame | undefined>('readonly', (store) => store.get(name));
  if (game) await withStore('readwrite', (store) => store.put({ ...game, favorite }));
}

export async function renameRecent(oldName: string, newName: string): Promise<void> {
  const game = await withStore<RecentGame | undefined>('readonly', (store) => store.get(oldName));
  if (!game) return;
  await withStore('readwrite', (store) => store.delete(oldName));
  await withStore('readwrite', (store) => store.put({ ...game, name: newName }));
}

export async function removeRecent(name: string): Promise<void> {
  await withStore('readwrite', (store) => store.delete(name));
}

export async function clearRecent(): Promise<void> {
  await withStore('readwrite', (store) => store.clear());
}
