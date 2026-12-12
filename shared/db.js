const DB_NAME = 'PortofolioAR_DB';
const DB_VERSION = 2;
const STORE_TARGETS = 'targets';
const STORE_META = 'meta';
const STORE_GALLERY = 'gallery';

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_TARGETS)) {
        db.createObjectStore(STORE_TARGETS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(STORE_GALLERY)) {
        db.createObjectStore(STORE_GALLERY, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function getAllCustomTargets() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_TARGETS, 'readonly');
    const store = tx.objectStore(STORE_TARGETS);
    const req = store.getAll();
    req.onsuccess = () => {
      const items = req.result || [];
      items.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
      resolve(items);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function saveCustomTargets(targets, compiledMindBuffer) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_TARGETS, STORE_META], 'readwrite');
    const targetStore = tx.objectStore(STORE_TARGETS);
    const metaStore = tx.objectStore(STORE_META);

    targetStore.clear();
    targets.forEach((item, idx) => {
      targetStore.put({ ...item, order: idx });
    });

    if (compiledMindBuffer) {
      metaStore.put({ key: 'compiledMind', buffer: compiledMindBuffer });
    } else {
      metaStore.delete('compiledMind');
    }

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getCompiledMind() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_META, 'readonly');
    const req = tx.objectStore(STORE_META).get('compiledMind');
    req.onsuccess = () => resolve(req.result ? req.result.buffer : null);
    req.onerror = () => reject(req.error);
  });
}

export async function clearCustomTargets() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_TARGETS, STORE_META], 'readwrite');
    tx.objectStore(STORE_TARGETS).clear();
    tx.objectStore(STORE_META).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function saveGalleryPhoto(photo) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_GALLERY, 'readwrite');
    tx.objectStore(STORE_GALLERY).put(photo);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getGalleryPhotos() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_GALLERY, 'readonly');
    const req = tx.objectStore(STORE_GALLERY).getAll();
    req.onsuccess = () => {
      const items = req.result || [];
      items.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
      resolve(items);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function deleteGalleryPhoto(id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_GALLERY, 'readwrite');
    tx.objectStore(STORE_GALLERY).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
