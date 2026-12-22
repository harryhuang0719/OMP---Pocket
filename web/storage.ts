import { scoped, activeSite } from "./sites.ts";
export async function storage<T>(
  mode: IDBTransactionMode,
  fn: (s: IDBObjectStore) => IDBRequest<T>,
  site = activeSite,
): Promise<T> {
  const req = indexedDB.open(scoped("omp-pocket-local", site), 1);
  req.onupgradeneeded = () => req.result.createObjectStore("keys");
  const db = await new Promise<IDBDatabase>((ok, fail) => {
    req.onsuccess = () => ok(req.result);
    req.onerror = () => fail(req.error);
  });
  try {
    return await new Promise<T>((ok, fail) => {
      const tx = db.transaction("keys", mode);
      const q = fn(tx.objectStore("keys"));
      tx.oncomplete = () => ok(q.result);
      tx.onabort = () => fail(tx.error);
    });
  } finally {
    db.close();
  }
}
