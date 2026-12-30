const DB_NAME = 'file_share_upload_cache';
const DB_VERSION = 1;
const UPLOADS_STORE = 'uploads';
const CHUNKS_STORE = 'chunks';

export const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

function makeUploadKey(userId, fileId) {
  return `${String(userId)}:${String(fileId)}`;
}

function makeChunkKey(userId, fileId, partNumber) {
  return `${String(userId)}:${String(fileId)}:${Number(partNumber)}`;
}

function reqToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB request failed'));
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
  });
}

function deleteByIndex(store, indexName, keyValue) {
  const index = store.index(indexName);
  const req = index.getAllKeys(IDBKeyRange.only(keyValue));
  req.onsuccess = () => {
    const keys = req.result || [];
    for (const key of keys) {
      store.delete(key);
    }
  };
}

export function createBrowserChunkStore({
  idb = typeof indexedDB !== 'undefined' ? indexedDB : null,
  storage = typeof navigator !== 'undefined' ? navigator.storage : null,
  ttlMs = CACHE_TTL_MS,
} = {}) {
  let dbPromise = null;

  const openDb = () => {
    if (!idb) return Promise.resolve(null);
    if (dbPromise) return dbPromise;

    dbPromise = new Promise((resolve) => {
      let settled = false;
      let req;
      try {
        req = idb.open(DB_NAME, DB_VERSION);
      } catch {
        dbPromise = null;
        resolve(null);
        return;
      }

      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(UPLOADS_STORE)) {
          const uploadsStore = db.createObjectStore(UPLOADS_STORE, { keyPath: 'key' });
          uploadsStore.createIndex('by_user', 'userId', { unique: false });
        }
        if (!db.objectStoreNames.contains(CHUNKS_STORE)) {
          const chunksStore = db.createObjectStore(CHUNKS_STORE, { keyPath: 'key' });
          chunksStore.createIndex('by_upload', 'uploadKey', { unique: false });
          chunksStore.createIndex('by_user', 'userId', { unique: false });
        }
      };

      req.onsuccess = () => {
        const db = req.result;
        if (settled) {
          db?.close?.();
          return;
        }
        settled = true;
        db.onclose = () => {
          dbPromise = null;
        };
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };

      req.onerror = () => {
        if (settled) return;
        settled = true;
        dbPromise = null;
        resolve(null);
      };

      req.onblocked = () => {
        if (settled) return;
        settled = true;
        dbPromise = null;
        resolve(null);
      };
    });

    return dbPromise;
  };

  async function hasEnoughQuota(bytesNeeded) {
    if (!storage?.estimate) {
      return true;
    }
    try {
      const estimate = await storage.estimate();
      if (Number.isFinite(estimate?.quota) && Number.isFinite(estimate?.usage)) {
        return estimate.quota - estimate.usage >= bytesNeeded * 1.25;
      }
      return true;
    } catch {
      return true;
    }
  }

  async function deleteUpload({ userId, fileId }) {
    if (!idb || userId == null || fileId == null) return;
    try {
      const db = await openDb();
      if (!db) return;
      const uploadKey = makeUploadKey(userId, fileId);
      const tx = db.transaction([UPLOADS_STORE, CHUNKS_STORE], 'readwrite');
      const done = txDone(tx);
      tx.objectStore(UPLOADS_STORE).delete(uploadKey);
      deleteByIndex(tx.objectStore(CHUNKS_STORE), 'by_upload', uploadKey);
      await done;
    } catch {
      // Best-effort cleanup; swallow all IndexedDB errors
    }
  }

  async function deleteChunk({ userId, fileId, partNumber }) {
    if (!idb || userId == null || fileId == null || partNumber == null) return;
    try {
      const db = await openDb();
      if (!db) return;
      const chunkKey = makeChunkKey(userId, fileId, partNumber);
      const tx = db.transaction([CHUNKS_STORE], 'readwrite');
      const done = txDone(tx);
      tx.objectStore(CHUNKS_STORE).delete(chunkKey);
      await done;
    } catch {
      // Best-effort cleanup; swallow all IndexedDB errors
    }
  }

  async function getChunk({ userId, fileId, partNumber }) {
    if (!idb || userId == null || fileId == null || partNumber == null) return null;
    try {
      const db = await openDb();
      if (!db) return null;
      const chunkKey = makeChunkKey(userId, fileId, partNumber);
      const tx = db.transaction([CHUNKS_STORE], 'readonly');
      const record = await reqToPromise(tx.objectStore(CHUNKS_STORE).get(chunkKey));
      return record?.blob || null;
    } catch {
      return null;
    }
  }

  async function saveChunks({ userId, fileId, file, chunks, signal, shouldSkipPart }) {
    if (
      !idb ||
      userId == null ||
      fileId == null ||
      !file ||
      !Array.isArray(chunks) ||
      chunks.length === 0
    ) {
      return false;
    }

    const totalPendingBytes = chunks.reduce((sum, c) => sum + Number(c.length || 0), 0);
    if (!(await hasEnoughQuota(totalPendingBytes))) {
      return false;
    }

    const userKey = String(userId);
    const uploadKey = makeUploadKey(userId, fileId);

    try {
      const db = await openDb();
      if (!db) return false;

      if (signal?.aborted) {
        return false;
      }

      // Write incomplete metadata marker first so crash recovery can prune orphan saves
      {
        const tx = db.transaction([UPLOADS_STORE], 'readwrite');
        const done = txDone(tx);
        tx.objectStore(UPLOADS_STORE).put({
          key: uploadKey,
          userId: userKey,
          fileId,
          size: file.size,
          complete: false,
          savedAt: Date.now(),
        });
        await done;
      }

      // Persist one chunk per transaction to keep peak RAM usage and IPC payloads bounded
      for (const chunk of chunks) {
        if (signal?.aborted) {
          await deleteUpload({ userId, fileId });
          return false;
        }
        if (shouldSkipPart?.(chunk.partNumber)) {
          continue;
        }
        const blob = file.slice(chunk.offset, chunk.offset + chunk.length);
        const tx = db.transaction([CHUNKS_STORE], 'readwrite');
        const done = txDone(tx);
        tx.objectStore(CHUNKS_STORE).put({
          key: makeChunkKey(userId, fileId, chunk.partNumber),
          uploadKey,
          userId: userKey,
          fileId,
          partNumber: Number(chunk.partNumber),
          size: Number(chunk.length),
          md5: chunk.md5,
          blob,
        });
        await done;
        if (!signal?.aborted && shouldSkipPart?.(chunk.partNumber)) {
          await deleteChunk({ userId, fileId, partNumber: chunk.partNumber });
        }
      }

      if (signal?.aborted) {
        await deleteUpload({ userId, fileId });
        return false;
      }

      {
        const tx = db.transaction([UPLOADS_STORE], 'readwrite');
        const done = txDone(tx);
        tx.objectStore(UPLOADS_STORE).put({
          key: uploadKey,
          userId: userKey,
          fileId,
          size: file.size,
          complete: true,
          savedAt: Date.now(),
        });
        await done;
      }

      return true;
    } catch {
      await deleteUpload({ userId, fileId });
      return false;
    }
  }

  async function hasUpload({ userId, fileId }) {
    if (!idb || userId == null || fileId == null) return false;
    try {
      const db = await openDb();
      if (!db) return false;
      const uploadKey = makeUploadKey(userId, fileId);
      const tx = db.transaction([UPLOADS_STORE], 'readonly');
      const record = await reqToPromise(tx.objectStore(UPLOADS_STORE).get(uploadKey));
      return Boolean(record && record.complete === true && Date.now() - record.savedAt <= ttlMs);
    } catch {
      return false;
    }
  }

  async function listUploadIds({ userId }) {
    if (!idb || userId == null) return [];
    try {
      const db = await openDb();
      if (!db) return [];
      const userKey = String(userId);
      const tx = db.transaction([UPLOADS_STORE], 'readonly');
      const records = await reqToPromise(
        tx.objectStore(UPLOADS_STORE).index('by_user').getAll(IDBKeyRange.only(userKey))
      );
      const now = Date.now();
      const validIds = [];
      const expiredIds = [];
      for (const record of records || []) {
        if (now - record.savedAt > ttlMs) {
          expiredIds.push(record.fileId);
        } else if (record.complete === true) {
          validIds.push(record.fileId);
        }
      }
      if (expiredIds.length > 0) {
        await Promise.all(expiredIds.map((fileId) => deleteUpload({ userId, fileId })));
      }
      return validIds;
    } catch {
      return [];
    }
  }

  async function clearUser({ userId }) {
    if (!idb || userId == null) return;
    try {
      const db = await openDb();
      if (!db) return;
      const userKey = String(userId);
      const tx = db.transaction([UPLOADS_STORE, CHUNKS_STORE], 'readwrite');
      const done = txDone(tx);
      deleteByIndex(tx.objectStore(UPLOADS_STORE), 'by_user', userKey);
      deleteByIndex(tx.objectStore(CHUNKS_STORE), 'by_user', userKey);
      await done;
    } catch {
      // Best-effort cleanup; swallow all IndexedDB errors
    }
  }

  async function pruneExpired({
    userId,
    activeUploadingIds,
    excludeFileId = null,
    maxAgeMs = ttlMs,
  } = {}) {
    if (!idb || userId == null) return;
    try {
      const db = await openDb();
      if (!db) return;
      const userKey = String(userId);
      const tx = db.transaction([UPLOADS_STORE], 'readonly');
      const records = await reqToPromise(
        tx.objectStore(UPLOADS_STORE).index('by_user').getAll(IDBKeyRange.only(userKey))
      );
      const activeSet = activeUploadingIds
        ? new Set([...activeUploadingIds].map(String))
        : null;
      const now = Date.now();
      const toDelete = [];
      for (const record of records || []) {
        if (excludeFileId != null && String(record.fileId) === String(excludeFileId)) {
          continue;
        }
        const isExpired = now - record.savedAt > maxAgeMs;
        const isInactive = activeSet && !activeSet.has(String(record.fileId));
        if (!record.complete || isExpired || isInactive) {
          toDelete.push(record.fileId);
        }
      }
      if (toDelete.length > 0) {
        await Promise.all(toDelete.map((fileId) => deleteUpload({ userId, fileId })));
      }
    } catch {
      // Best-effort cleanup; swallow all IndexedDB errors
    }
  }

  return {
    hasEnoughQuota,
    deleteUpload,
    deleteChunk,
    getChunk,
    saveChunks,
    hasUpload,
    listUploadIds,
    clearUser,
    pruneExpired,
  };
}

export const browserChunkStore = createBrowserChunkStore();

export const listCachedUploadIds = (userId) => browserChunkStore.listUploadIds({ userId });
export const clearUserUploadCache = (userId) => browserChunkStore.clearUser({ userId });
export const pruneUserUploadCache = (opts) => browserChunkStore.pruneExpired(opts);
export const deleteCachedUpload = (userId, fileId) =>
  browserChunkStore.deleteUpload({ userId, fileId });
