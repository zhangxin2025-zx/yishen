// IndexedDB 的极简封装。数据只存在这台设备的浏览器里。

const DB_NAME = 'yishen-db';
const DB_VERSION = 1;

let dbPromise = null;

export function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('items')) db.createObjectStore('items', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('outfits')) db.createObjectStore('outfits', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
  });
  return dbPromise;
}

function ask(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB request failed'));
  });
}

export async function getAll(store) {
  const db = await openDb();
  return ask(db.transaction(store, 'readonly').objectStore(store).getAll());
}

export async function putOne(store, value) {
  const db = await openDb();
  await ask(db.transaction(store, 'readwrite').objectStore(store).put(value));
  return value;
}

export async function delOne(store, key) {
  const db = await openDb();
  await ask(db.transaction(store, 'readwrite').objectStore(store).delete(key));
}

export async function clearOne(store) {
  const db = await openDb();
  await ask(db.transaction(store, 'readwrite').objectStore(store).clear());
}

export async function getMetaAll() {
  const rows = await getAll('meta');
  const out = {};
  for (const row of rows) out[row.key] = row.value;
  return out;
}

export async function setMeta(key, value) {
  await putOne('meta', { key, value });
}
