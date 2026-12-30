import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';

import {
  PART_SIZE_BYTES,
  USER_QUOTA_BYTES,
  GLOBAL_QUOTA_BYTES,
} from '../src/utils/validation.js';
import { createFilesRouter } from '../src/api/files.js';
import { createShareRouter, SHARE_UNAVAILABLE_ERROR } from '../src/api/share.js';
import { createHistoryRouter, HISTORY_LIMIT } from '../src/api/history.js';
import { runCleanup, createCleanupRunner } from '../src/services/cleanup.js';

function buildManifest(totalSize, partSize = PART_SIZE_BYTES) {
  const count = Math.ceil(totalSize / partSize);
  const parts = [];
  for (let i = 0; i < count; i++) {
    const size = i < count - 1 ? partSize : totalSize - i * partSize;
    const md5 = crypto.createHash('md5').update(`life-part-${i + 1}-${size}`).digest('base64');
    parts.push({ partNumber: i + 1, size, md5 });
  }
  return parts;
}

function startServer(app) {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${address.port}`,
      });
    });
    server.on('error', reject);
  });
}

function closeServer(server) {
  return new Promise((resolve, reject) => {
    server.closeAllConnections?.();
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

function createFakeStorage(overrides = {}) {
  const calls = {
    createMultipartUpload: [],
    abortMultipartUpload: [],
    deleteObject: [],
    getDownloadUrl: [],
  };
  let uploadCounter = 0;

  return {
    calls,
    async createMultipartUpload(args) {
      calls.createMultipartUpload.push(args);
      if (overrides.createMultipartUpload) return overrides.createMultipartUpload(args);
      uploadCounter += 1;
      return `upload-${uploadCounter}`;
    },
    async abortMultipartUpload(args) {
      calls.abortMultipartUpload.push(args);
      if (overrides.abortMultipartUpload) return overrides.abortMultipartUpload(args);
    },
    async deleteObject(args) {
      calls.deleteObject.push(args);
      if (overrides.deleteObject) return overrides.deleteObject(args);
    },
    async getDownloadUrl(args) {
      calls.getDownloadUrl.push(args);
      if (overrides.getDownloadUrl) return overrides.getDownloadUrl(args);
      return `https://b2.example/download/${args.key}`;
    },
    async getUploadPartUrl(args) {
      return `https://b2.example/upload/${args.key}/${args.partNumber}`;
    },
    async completeMultipartUpload() {},
    async headObject() {
      return { contentLength: 0 };
    },
    async listParts() {
      return [];
    },
  };
}

function createLifecycleApp({ dbPool, storage, userId = null, userQuotaBytes, globalQuotaBytes }) {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    const headerUserId = req.headers['x-test-user-id'];
    if (headerUserId !== undefined) {
      req.session = { userId: Number(headerUserId) };
    } else if (userId !== null) {
      req.session = { userId };
    } else {
      req.session = {};
    }
    next();
  });
  app.use(
    '/api/files',
    createFilesRouter({
      dbPool,
      storage,
      ...(userQuotaBytes !== undefined ? { userQuotaBytes } : {}),
      ...(globalQuotaBytes !== undefined ? { globalQuotaBytes } : {}),
    })
  );
  app.use('/api/share', createShareRouter({ dbPool, storage, limiter: null }));
  app.use('/api/history', createHistoryRouter({ dbPool }));
  return app;
}

function createInMemoryDbPool() {
  const state = {
    nextFileId: 1,
    nextHistoryId: 1,
    files: [],
    parts: [],
    history: [],
    releasedCount: 0,
    clientEvents: [],
    lockAcquisitions: 0,
  };

  // Realistic advisory lock serialization using promise chains per lock key
  const advisoryLocks = new Map();

  function acquireLock(key) {
    state.lockAcquisitions += 1;
    const prev = advisoryLocks.get(key) || Promise.resolve();
    let release;
    const current = new Promise((resolve) => {
      release = resolve;
    });
    const tail = prev.then(() => current);
    advisoryLocks.set(key, tail);

    return prev.then(() => {
      let released = false;
      return () => {
        if (!released) {
          released = true;
          release();
          if (advisoryLocks.get(key) === tail) {
            advisoryLocks.delete(key);
          }
        }
      };
    });
  }

  function runQuery(store, sql, params = []) {
    const normalized = sql.replace(/\s+/g, ' ').trim();

    if (normalized === 'BEGIN' || normalized === 'COMMIT' || normalized === 'ROLLBACK') {
      state.clientEvents.push(normalized);
      return { rows: [] };
    }

    // Active usage aggregation for quota enforcement
    if (normalized.includes('AS user_bytes') && normalized.includes('AS global_bytes')) {
      const [userId] = params;
      const active = store.files.filter((f) => ['uploading', 'completing', 'ready'].includes(f.status));
      const userBytes = active
        .filter((f) => f.owner_id === userId)
        .reduce((sum, f) => sum + Number(f.size), 0);
      const globalBytes = active.reduce((sum, f) => sum + Number(f.size), 0);
      return { rows: [{ user_bytes: String(userBytes), global_bytes: String(globalBytes) }] };
    }

    // Idempotent file lookup
    if (normalized.startsWith('SELECT id, name, size, mime_type, part_size, status, share_code, expires_at FROM files WHERE owner_id = $1 AND idempotency_key = $2')) {
      const [ownerId, idempotencyKey] = params;
      const found = store.files.filter((f) => f.owner_id === ownerId && f.idempotency_key === idempotencyKey);
      return {
        rows: found.map((f) => ({
          id: f.id,
          name: f.name,
          size: f.size,
          mime_type: f.mime_type,
          part_size: f.part_size,
          status: f.status,
          share_code: f.share_code,
          expires_at: f.expires_at,
        })),
      };
    }

    // Parts lookup for idempotency
    if (normalized.startsWith('SELECT part_number, size, md5, etag FROM parts WHERE file_id = $1 ORDER BY part_number ASC')) {
      const [fileId] = params;
      return {
        rows: store.parts
          .filter((p) => p.file_id === fileId)
          .sort((a, b) => a.part_number - b.part_number)
          .map((p) => ({ part_number: p.part_number, size: p.size, md5: p.md5, etag: p.etag })),
      };
    }

    // INSERT INTO files
    if (normalized.startsWith('INSERT INTO files')) {
      const [ownerId, name, size, mimeType, storageKey, uploadId, partSize, idempotencyKey, hours] = params;
      const duplicate = store.files.find(
        (f) => f.owner_id === ownerId && f.idempotency_key === idempotencyKey
      );
      if (duplicate) {
        const err = new Error('duplicate key value violates unique constraint');
        err.code = '23505';
        throw err;
      }
      const id = state.nextFileId++;
      const row = {
        id,
        owner_id: ownerId,
        name,
        size,
        mime_type: mimeType,
        storage_key: storageKey,
        upload_id: uploadId,
        part_size: partSize,
        status: 'uploading',
        share_code: null,
        idempotency_key: idempotencyKey,
        expires_at: new Date(Date.now() + hours * 3600 * 1000).toISOString(),
        storage_deleted_at: null,
        created_at: new Date().toISOString(),
      };
      store.files.push(row);
      return {
        rows: [{
          id: row.id,
          name: row.name,
          size: row.size,
          mime_type: row.mime_type,
          part_size: row.part_size,
          status: row.status,
          share_code: row.share_code,
          expires_at: row.expires_at,
        }],
      };
    }

    // Bulk INSERT INTO parts
    if (normalized.startsWith('INSERT INTO parts (file_id, part_number, size, md5, etag) VALUES')) {
      const inserted = [];
      for (let i = 0; i < params.length; i += 4) {
        const row = {
          file_id: params[i],
          part_number: params[i + 1],
          size: params[i + 2],
          md5: params[i + 3],
          etag: null,
        };
        store.parts.push(row);
        inserted.push({
          part_number: row.part_number,
          size: row.size,
          md5: row.md5,
          etag: row.etag,
        });
      }
      return { rows: inserted };
    }

    // File lookup for revoke
    if (normalized.startsWith('SELECT id, name, size, mime_type, part_size, status, share_code, expires_at FROM files WHERE id = $1 AND owner_id = $2')) {
      const [fileId, ownerId] = params;
      const f = store.files.find((x) => x.id === fileId && x.owner_id === ownerId);
      return {
        rows: f
          ? [{
              id: f.id,
              name: f.name,
              size: f.size,
              mime_type: f.mime_type,
              part_size: f.part_size,
              status: f.status,
              share_code: f.share_code,
              expires_at: f.expires_at,
            }]
          : [],
      };
    }

    // Atomic revoke UPDATE
    if (normalized.startsWith("UPDATE files SET status = 'revoked' WHERE id = $1 AND owner_id = $2 AND status = 'ready'")) {
      const [fileId, ownerId] = params;
      const f = store.files.find((x) => x.id === fileId && x.owner_id === ownerId && x.status === 'ready');
      if (!f) return { rows: [] };
      f.status = 'revoked';
      return {
        rows: [{
          id: f.id,
          name: f.name,
          size: f.size,
          mime_type: f.mime_type,
          part_size: f.part_size,
          status: f.status,
          share_code: f.share_code,
          expires_at: f.expires_at,
        }],
      };
    }

    // Share metadata lookup
    if (normalized.startsWith('SELECT id, name, size, mime_type, status, expires_at FROM files WHERE share_code = $1')) {
      const [code] = params;
      const f = store.files.find((x) => x.share_code === code);
      return {
        rows: f
          ? [{
              id: f.id,
              name: f.name,
              size: f.size,
              mime_type: f.mime_type,
              status: f.status,
              expires_at: f.expires_at,
            }]
          : [],
      };
    }

    // Share download lookup
    if (normalized.startsWith('SELECT id, name, size, storage_key, status, expires_at FROM files WHERE share_code = $1')) {
      const [code] = params;
      const f = store.files.find((x) => x.share_code === code);
      return {
        rows: f
          ? [{
              id: f.id,
              name: f.name,
              size: f.size,
              storage_key: f.storage_key,
              status: f.status,
              expires_at: f.expires_at,
            }]
          : [],
      };
    }

    // Transfer history insert
    if (normalized.startsWith('INSERT INTO transfer_history (file_id, user_id, type, result) VALUES')) {
      const [fileId, userId] = params;
      const typeMatch = normalized.match(/VALUES \(\$1, \$2, '([^']+)', '([^']+)'\)/);
      const row = {
        id: state.nextHistoryId++,
        file_id: fileId,
        user_id: userId,
        type: typeMatch ? typeMatch[1] : 'unknown',
        result: typeMatch ? typeMatch[2] : 'unknown',
        created_at: new Date().toISOString(),
      };
      store.history.push(row);
      return { rows: [row] };
    }

    // Cleanup Phase A: SELECT abandoned uploads
    if (normalized.startsWith("SELECT id, owner_id, storage_key, upload_id FROM files WHERE status = 'uploading' AND created_at < NOW() - $1 * interval '1 hour'")) {
      const [hours] = params;
      const cutoff = Date.now() - hours * 3600 * 1000;
      const rows = store.files
        .filter((f) => f.status === 'uploading' && new Date(f.created_at).getTime() < cutoff)
        .map((f) => ({
          id: f.id,
          owner_id: f.owner_id,
          storage_key: f.storage_key,
          upload_id: f.upload_id,
        }));
      return { rows };
    }

    // Cleanup Phase A: Atomic claim
    if (normalized.startsWith("UPDATE files SET status = 'failed' WHERE id = $1 AND status = 'uploading' RETURNING id")) {
      const [fileId] = params;
      const f = store.files.find((x) => x.id === fileId && x.status === 'uploading');
      if (!f) return { rows: [] };
      f.status = 'failed';
      return { rows: [{ id: f.id }] };
    }

    // Cleanup Phase B: Mark expired
    if (normalized.startsWith("UPDATE files SET status = 'expired' WHERE status = 'ready' AND expires_at IS NOT NULL AND expires_at <= NOW() RETURNING id")) {
      const now = Date.now();
      const updated = [];
      for (const f of store.files) {
        if (f.status === 'ready' && f.expires_at != null && new Date(f.expires_at).getTime() <= now) {
          f.status = 'expired';
          updated.push({ id: f.id });
        }
      }
      return { rows: updated };
    }

    // Cleanup Phase C: SELECT delete candidates
    if (normalized.startsWith("SELECT id, storage_key FROM files WHERE status IN ('expired', 'revoked') AND storage_deleted_at IS NULL")) {
      const rows = store.files
        .filter((f) => (f.status === 'expired' || f.status === 'revoked') && f.storage_deleted_at == null)
        .map((f) => ({ id: f.id, storage_key: f.storage_key }));
      return { rows };
    }

    // Cleanup Phase C: Mark storage_deleted_at
    if (normalized.startsWith('UPDATE files SET storage_deleted_at = NOW() WHERE id = $1')) {
      const [fileId] = params;
      const f = store.files.find((x) => x.id === fileId);
      if (f) f.storage_deleted_at = new Date().toISOString();
      return { rows: f ? [{ id: f.id }] : [] };
    }

    // History GET query
    if (normalized.includes('FROM transfer_history th LEFT JOIN files f ON f.id = th.file_id')) {
      const [userId, limit] = params;
      const joined = store.history
        .map((th) => {
          const f = th.file_id === null ? null : store.files.find((x) => x.id === th.file_id) || null;
          return {
            id: th.id,
            file_id: th.file_id,
            user_id: th.user_id,
            type: th.type,
            result: th.result,
            created_at: th.created_at,
            file_owner_id: f ? f.owner_id : null,
            file_name: f ? f.name : null,
            file_size: f ? f.size : null,
            file_status: f ? f.status : null,
            share_code: f ? f.share_code : null,
          };
        })
        .filter((row) => row.file_owner_id === userId || (row.file_id === null && row.user_id === userId))
        .sort((a, b) => {
          const timeDiff = new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
          if (timeDiff !== 0) return timeDiff;
          return b.id - a.id;
        })
        .slice(0, limit);
      return { rows: joined };
    }

    throw new Error(`Unhandled SQL in life test pool: ${normalized}`);
  }

  const dbPool = {
    state,
    async query(sql, params) {
      return runQuery(state, sql, params);
    },
    async connect() {
      let inTx = false;
      let released = false;
      let heldLocks = [];

      function releaseAllLocks() {
        while (heldLocks.length > 0) {
          const fn = heldLocks.pop();
          fn();
        }
      }

      return {
        async query(sql, params = []) {
          const normalized = sql.replace(/\s+/g, ' ').trim();
          if (normalized === 'BEGIN') {
            inTx = true;
            return runQuery(state, sql, params);
          }
          if (normalized === 'SELECT pg_advisory_xact_lock($1)') {
            const unlock = await acquireLock(params[0]);
            heldLocks.push(unlock);
            return { rows: [{ pg_advisory_xact_lock: '' }] };
          }
          if (normalized === 'COMMIT') {
            inTx = false;
            const res = runQuery(state, sql, params);
            releaseAllLocks();
            return res;
          }
          if (normalized === 'ROLLBACK') {
            inTx = false;
            const res = runQuery(state, sql, params);
            releaseAllLocks();
            return res;
          }
          return runQuery(state, sql, params);
        },
        release() {
          if (inTx) {
            inTx = false;
          }
          releaseAllLocks();
          if (!released) {
            released = true;
            state.releasedCount += 1;
          }
        },
      };
    },
  };

  return dbPool;
}

describe('Phase 5 Plan 5.1 — Revocation, Quotas, Cleanup & History (LIFE-01..04)', () => {
  let server;
  let baseUrl;

  afterEach(async () => {
    if (server) {
      await closeServer(server);
      server = null;
      baseUrl = null;
    }
  });

  // ── LIFE-01: Revocation ────────────────────────────────────────────────────

  it('LIFE-01 (1): rejects unauthenticated revoke (401) and invalid/missing/foreign IDs (404)', async () => {
    const dbPool = createInMemoryDbPool();
    const storage = createFakeStorage();
    dbPool.state.files.push({
      id: 10,
      owner_id: 2,
      name: 'secret.pdf',
      size: 1024,
      mime_type: 'application/pdf',
      storage_key: 'k-10',
      upload_id: 'u-10',
      part_size: PART_SIZE_BYTES,
      status: 'ready',
      share_code: 'SECR1234',
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
      storage_deleted_at: null,
      created_at: new Date().toISOString(),
    });

    ({ server, baseUrl } = await startServer(createLifecycleApp({ dbPool, storage })));

    const unauth = await fetch(`${baseUrl}/api/files/10/revoke`, { method: 'POST' });
    assert.equal(unauth.status, 401);

    for (const badId of ['abc', '0', '-1', '99999', '10']) {
      const res = await fetch(`${baseUrl}/api/files/${badId}/revoke`, {
        method: 'POST',
        headers: { 'x-test-user-id': '1' },
      });
      assert.equal(res.status, 404, `Expected 404 for id=${badId}`);
      assert.deepEqual(await res.json(), { error: 'File not found' });
    }
  });

  it('LIFE-01 (2): revokes owned ready file, records history, and blocks share GET + download with uniform 404', async () => {
    const dbPool = createInMemoryDbPool();
    const storage = createFakeStorage();
    dbPool.state.files.push({
      id: 1,
      owner_id: 1,
      name: 'report.pdf',
      size: 2048,
      mime_type: 'application/pdf',
      storage_key: 'k-1',
      upload_id: 'u-1',
      part_size: PART_SIZE_BYTES,
      status: 'ready',
      share_code: 'REVK2345',
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
      storage_deleted_at: null,
      created_at: new Date().toISOString(),
    });

    ({ server, baseUrl } = await startServer(createLifecycleApp({ dbPool, storage })));

    const revokeRes = await fetch(`${baseUrl}/api/files/1/revoke`, {
      method: 'POST',
      headers: { 'x-test-user-id': '1' },
    });
    assert.equal(revokeRes.status, 200);
    const revokeBody = await revokeRes.json();
    assert.equal(revokeBody.file.status, 'revoked');
    assert.equal(revokeBody.file.storage_key, undefined);
    assert.equal(revokeBody.file.upload_id, undefined);

    assert.equal(dbPool.state.history.length, 1);
    assert.equal(dbPool.state.history[0].file_id, 1);
    assert.equal(dbPool.state.history[0].user_id, 1);
    assert.equal(dbPool.state.history[0].type, 'revoke');
    assert.equal(dbPool.state.history[0].result, 'success');

    const shareGet = await fetch(`${baseUrl}/api/share/REVK2345`);
    assert.equal(shareGet.status, 404);
    assert.deepEqual(await shareGet.json(), { error: SHARE_UNAVAILABLE_ERROR });

    const shareDl = await fetch(`${baseUrl}/api/share/REVK2345/download`, { method: 'POST' });
    assert.equal(shareDl.status, 404);
    assert.deepEqual(await shareDl.json(), { error: SHARE_UNAVAILABLE_ERROR });
    assert.equal(storage.calls.getDownloadUrl.length, 0);
  });

  it('LIFE-01 (3): returns idempotent 200 on already-revoked file without duplicating history', async () => {
    const dbPool = createInMemoryDbPool();
    const storage = createFakeStorage();
    dbPool.state.files.push({
      id: 1,
      owner_id: 1,
      name: 'already.pdf',
      size: 2048,
      mime_type: 'application/pdf',
      storage_key: 'k-1',
      upload_id: 'u-1',
      part_size: PART_SIZE_BYTES,
      status: 'revoked',
      share_code: 'ALRD2345',
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
      storage_deleted_at: null,
      created_at: new Date().toISOString(),
    });

    ({ server, baseUrl } = await startServer(createLifecycleApp({ dbPool, storage })));

    const res = await fetch(`${baseUrl}/api/files/1/revoke`, {
      method: 'POST',
      headers: { 'x-test-user-id': '1' },
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.file.status, 'revoked');
    assert.equal(dbPool.state.history.length, 0);
  });

  it('LIFE-01 (4): rejects revoke with 409 for uploading, completing, cancelled, failed, and expired files', async () => {
    const dbPool = createInMemoryDbPool();
    const storage = createFakeStorage();
    const badStatuses = ['uploading', 'completing', 'cancelled', 'failed', 'expired'];
    badStatuses.forEach((status, idx) => {
      dbPool.state.files.push({
        id: idx + 1,
        owner_id: 1,
        name: `${status}.bin`,
        size: 1024,
        mime_type: 'application/octet-stream',
        storage_key: `k-${idx + 1}`,
        upload_id: `u-${idx + 1}`,
        part_size: PART_SIZE_BYTES,
        status,
        share_code: null,
        expires_at: new Date(Date.now() + 3600_000).toISOString(),
        storage_deleted_at: null,
        created_at: new Date().toISOString(),
      });
    });

    ({ server, baseUrl } = await startServer(createLifecycleApp({ dbPool, storage })));

    for (let i = 0; i < badStatuses.length; i++) {
      const res = await fetch(`${baseUrl}/api/files/${i + 1}/revoke`, {
        method: 'POST',
        headers: { 'x-test-user-id': '1' },
      });
      assert.equal(res.status, 409, `Expected 409 for status=${badStatuses[i]}`);
    }
    assert.equal(dbPool.state.history.length, 0);
  });

  // ── LIFE-02: Transactional Quotas ──────────────────────────────────────────

  it('LIFE-02 (5): exports 2 GiB / 9.0 GiB constants and enforces per-user active-only quota with 413 and 0 B2 calls', async () => {
    assert.equal(USER_QUOTA_BYTES, 2 * 1024 * 1024 * 1024);
    assert.equal(GLOBAL_QUOTA_BYTES, Math.round(9.0 * 1024 * 1024 * 1024));

    const dbPool = createInMemoryDbPool();
    const storage = createFakeStorage();

    // Seed active statuses summing to 3000 bytes + inactive statuses summing to 999999 bytes
    const seeded = [
      { status: 'uploading', size: 1000 },
      { status: 'completing', size: 1000 },
      { status: 'ready', size: 1000 },
      { status: 'cancelled', size: 250000 },
      { status: 'failed', size: 250000 },
      { status: 'revoked', size: 250000 },
      { status: 'expired', size: 249999 },
    ];
    seeded.forEach((item, idx) => {
      dbPool.state.files.push({
        id: idx + 1,
        owner_id: 1,
        name: `seed-${idx}.bin`,
        size: item.size,
        mime_type: 'application/octet-stream',
        storage_key: `k-seed-${idx}`,
        upload_id: `u-seed-${idx}`,
        part_size: PART_SIZE_BYTES,
        status: item.status,
        share_code: null,
        idempotency_key: `seed-${idx}`,
        expires_at: new Date(Date.now() + 3600_000).toISOString(),
        storage_deleted_at: null,
        created_at: new Date().toISOString(),
      });
    });

    ({ server, baseUrl } = await startServer(
      createLifecycleApp({ dbPool, storage, userQuotaBytes: 4000, globalQuotaBytes: 10000 })
    ));

    // 3000 + 1024 = 4024 > 4000 -> 413 with 0 B2 calls
    const overRes = await fetch(`${baseUrl}/api/files/init`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-test-user-id': '1' },
      body: JSON.stringify({
        name: 'over.bin',
        size: 1024,
        idempotencyKey: 'quota-over-1',
        parts: buildManifest(1024),
      }),
    });
    assert.equal(overRes.status, 413);
    assert.equal(storage.calls.createMultipartUpload.length, 0);

    // 3000 + 1000 = 4000 <= 4000 -> 201 (inactive rows excluded)
    const exactRes = await fetch(`${baseUrl}/api/files/init`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-test-user-id': '1' },
      body: JSON.stringify({
        name: 'exact.bin',
        size: 1000,
        idempotencyKey: 'quota-exact-1',
        parts: buildManifest(1000),
      }),
    });
    assert.equal(exactRes.status, 201);
    assert.equal(storage.calls.createMultipartUpload.length, 1);
  });

  it('LIFE-02 (6): enforces global quota across multiple users with 413', async () => {
    const dbPool = createInMemoryDbPool();
    const storage = createFakeStorage();

    dbPool.state.files.push({
      id: 1,
      owner_id: 1,
      name: 'user1.bin',
      size: 4000,
      mime_type: 'application/octet-stream',
      storage_key: 'k-u1',
      upload_id: 'u-u1',
      part_size: PART_SIZE_BYTES,
      status: 'ready',
      share_code: 'GLOB1234',
      idempotency_key: 'u1-k1',
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
      storage_deleted_at: null,
      created_at: new Date().toISOString(),
    });

    ({ server, baseUrl } = await startServer(
      createLifecycleApp({ dbPool, storage, userQuotaBytes: 4000, globalQuotaBytes: 4500 })
    ));

    // User 2 has 0 bytes used, but global is 4000 + 1000 = 5000 > 4500 -> 413
    const res = await fetch(`${baseUrl}/api/files/init`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-test-user-id': '2' },
      body: JSON.stringify({
        name: 'user2.bin',
        size: 1000,
        idempotencyKey: 'u2-k1',
        parts: buildManifest(1000),
      }),
    });
    assert.equal(res.status, 413);
    assert.match((await res.json()).error, /Global storage quota/i);
    assert.equal(storage.calls.createMultipartUpload.length, 0);
  });

  it('LIFE-02 (7): serializes concurrent init requests on advisory lock; winner gets 201, loser rolls back, aborts B2 upload, gets 413', async () => {
    const dbPool = createInMemoryDbPool();
    let enteredCreate = 0;
    let releaseBarrier;
    const bothPassedPrecheck = new Promise((resolve) => {
      releaseBarrier = resolve;
    });

    const storage = createFakeStorage({
      async createMultipartUpload() {
        enteredCreate += 1;
        if (enteredCreate === 2) {
          releaseBarrier();
        }
        await bothPassedPrecheck;
        return `race-upload-${enteredCreate}`;
      },
    });

    // Quota allows exactly ONE 1000-byte upload, not two
    ({ server, baseUrl } = await startServer(
      createLifecycleApp({ dbPool, storage, userQuotaBytes: 1500, globalQuotaBytes: 5000 })
    ));

    const manifest = buildManifest(1000);
    const [resA, resB] = await Promise.all([
      fetch(`${baseUrl}/api/files/init`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-test-user-id': '1' },
        body: JSON.stringify({
          name: 'race-a.bin',
          size: 1000,
          idempotencyKey: 'race-key-a',
          parts: manifest,
        }),
      }),
      fetch(`${baseUrl}/api/files/init`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-test-user-id': '1' },
        body: JSON.stringify({
          name: 'race-b.bin',
          size: 1000,
          idempotencyKey: 'race-key-b',
          parts: manifest,
        }),
      }),
    ]);

    const statuses = [resA.status, resB.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [201, 413]);
    assert.equal(dbPool.state.lockAcquisitions, 2);
    assert.equal(dbPool.state.files.length, 1);
    assert.equal(storage.calls.createMultipartUpload.length, 2);
    assert.equal(storage.calls.abortMultipartUpload.length, 1);
    assert.equal(dbPool.state.releasedCount, 2);
    assert.ok(dbPool.state.clientEvents.includes('COMMIT'));
    assert.ok(dbPool.state.clientEvents.includes('ROLLBACK'));
  });

  it('LIFE-02 (8): allows idempotent init retry (200) even when user quota is at 100%', async () => {
    const dbPool = createInMemoryDbPool();
    const storage = createFakeStorage();

    ({ server, baseUrl } = await startServer(
      createLifecycleApp({ dbPool, storage, userQuotaBytes: 1000, globalQuotaBytes: 1000 })
    ));

    const payload = {
      name: 'full.bin',
      size: 1000,
      idempotencyKey: 'full-idem-1',
      parts: buildManifest(1000),
    };

    const first = await fetch(`${baseUrl}/api/files/init`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-test-user-id': '1' },
      body: JSON.stringify(payload),
    });
    assert.equal(first.status, 201);

    const retry = await fetch(`${baseUrl}/api/files/init`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-test-user-id': '1' },
      body: JSON.stringify(payload),
    });
    assert.equal(retry.status, 200);
    assert.equal(storage.calls.createMultipartUpload.length, 1);
  });

  it('LIFE-02 (8b): concurrent duplicate idempotencyKey at tight quota returns 201 + 200 (not 413) and aborts redundant B2 upload', async () => {
    const dbPool = createInMemoryDbPool();
    let enteredCreate = 0;
    let releaseBarrier;
    const bothPassedPrecheck = new Promise((resolve) => {
      releaseBarrier = resolve;
    });

    const storage = createFakeStorage({
      async createMultipartUpload() {
        enteredCreate += 1;
        if (enteredCreate === 2) {
          releaseBarrier();
        }
        await bothPassedPrecheck;
        return `dup-race-upload-${enteredCreate}`;
      },
    });

    // Quota fits only one 1000-byte upload
    ({ server, baseUrl } = await startServer(
      createLifecycleApp({ dbPool, storage, userQuotaBytes: 1500, globalQuotaBytes: 5000 })
    ));

    const payload = {
      name: 'dup-race.bin',
      size: 1000,
      idempotencyKey: 'same-race-key',
      parts: buildManifest(1000),
    };

    const [resA, resB] = await Promise.all([
      fetch(`${baseUrl}/api/files/init`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-test-user-id': '1' },
        body: JSON.stringify(payload),
      }),
      fetch(`${baseUrl}/api/files/init`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-test-user-id': '1' },
        body: JSON.stringify(payload),
      }),
    ]);

    const bodyA = await resA.json();
    const bodyB = await resB.json();
    const statuses = [resA.status, resB.status].sort((a, b) => a - b);

    assert.deepEqual(statuses, [200, 201]);
    assert.equal(bodyA.file.id, bodyB.file.id);
    assert.equal(dbPool.state.lockAcquisitions, 2);
    assert.equal(dbPool.state.files.length, 1);
    assert.equal(storage.calls.createMultipartUpload.length, 2);
    assert.equal(storage.calls.abortMultipartUpload.length, 1);
    assert.equal(dbPool.state.releasedCount, 2);
  });

  // ── LIFE-03: Cleanup Service ───────────────────────────────────────────────

  it('LIFE-03 (9): aborts abandoned uploading files (> 24h) and leaves fresh uploads untouched', async () => {
    const dbPool = createInMemoryDbPool();
    const storage = createFakeStorage();

    dbPool.state.files.push(
      {
        id: 1,
        owner_id: 1,
        name: 'stale.bin',
        size: 1024,
        storage_key: 'k-stale',
        upload_id: 'u-stale',
        status: 'uploading',
        expires_at: new Date(Date.now() + 24 * 3600_000).toISOString(),
        storage_deleted_at: null,
        created_at: new Date(Date.now() - 25 * 3600_000).toISOString(),
      },
      {
        id: 2,
        owner_id: 1,
        name: 'fresh.bin',
        size: 1024,
        storage_key: 'k-fresh',
        upload_id: 'u-fresh',
        status: 'uploading',
        expires_at: new Date(Date.now() + 24 * 3600_000).toISOString(),
        storage_deleted_at: null,
        created_at: new Date(Date.now() - 2 * 3600_000).toISOString(),
      }
    );

    const summary = await runCleanup({ dbPool, storage });
    assert.equal(summary.abortedUploads, 1);
    assert.equal(summary.errors, 0);

    assert.equal(dbPool.state.files[0].status, 'failed');
    assert.equal(dbPool.state.files[1].status, 'uploading');
    assert.equal(storage.calls.abortMultipartUpload.length, 1);
    assert.deepEqual(storage.calls.abortMultipartUpload[0], { key: 'k-stale', uploadId: 'u-stale' });

    assert.equal(dbPool.state.history.length, 1);
    assert.equal(dbPool.state.history[0].file_id, 1);
    assert.equal(dbPool.state.history[0].user_id, 1);
    assert.equal(dbPool.state.history[0].type, 'upload');
    assert.equal(dbPool.state.history[0].result, 'failed');
  });

  it('LIFE-03 (10): expires due ready files, deletes B2 objects (tolerating NotFound), skips deleted, retries transient errors', async () => {
    const dbPool = createInMemoryDbPool();
    const storage = createFakeStorage({
      async deleteObject({ key }) {
        if (key === 'k-notfound') {
          const err = new Error('NoSuchKey');
          err.name = 'NoSuchKey';
          throw err;
        }
        if (key === 'k-transient') {
          throw new Error('503 Service Unavailable');
        }
      },
    });

    dbPool.state.files.push(
      {
        id: 1,
        owner_id: 1,
        name: 'due.bin',
        size: 100,
        storage_key: 'k-due',
        upload_id: 'u-1',
        status: 'ready',
        expires_at: new Date(Date.now() - 60_000).toISOString(),
        storage_deleted_at: null,
        created_at: new Date().toISOString(),
      },
      {
        id: 2,
        owner_id: 1,
        name: 'not-due.bin',
        size: 100,
        storage_key: 'k-future',
        upload_id: 'u-2',
        status: 'ready',
        expires_at: new Date(Date.now() + 3600_000).toISOString(),
        storage_deleted_at: null,
        created_at: new Date().toISOString(),
      },
      {
        id: 3,
        owner_id: 1,
        name: 'already-deleted.bin',
        size: 100,
        storage_key: 'k-gone',
        upload_id: 'u-3',
        status: 'revoked',
        expires_at: new Date(Date.now() + 3600_000).toISOString(),
        storage_deleted_at: new Date().toISOString(),
        created_at: new Date().toISOString(),
      },
      {
        id: 4,
        owner_id: 1,
        name: 'missing-in-b2.bin',
        size: 100,
        storage_key: 'k-notfound',
        upload_id: 'u-4',
        status: 'revoked',
        expires_at: new Date(Date.now() + 3600_000).toISOString(),
        storage_deleted_at: null,
        created_at: new Date().toISOString(),
      },
      {
        id: 5,
        owner_id: 1,
        name: 'transient.bin',
        size: 100,
        storage_key: 'k-transient',
        upload_id: 'u-5',
        status: 'revoked',
        expires_at: new Date(Date.now() + 3600_000).toISOString(),
        storage_deleted_at: null,
        created_at: new Date().toISOString(),
      }
    );

    const summary = await runCleanup({ dbPool, storage });
    assert.equal(summary.expiredFiles, 1);
    assert.equal(summary.deletedObjects, 2); // k-due + k-notfound
    assert.equal(summary.errors, 1); // k-transient

    assert.equal(dbPool.state.files[0].status, 'expired');
    assert.ok(dbPool.state.files[0].storage_deleted_at);
    assert.equal(dbPool.state.files[1].status, 'ready');
    assert.equal(dbPool.state.files[1].storage_deleted_at, null);
    assert.ok(dbPool.state.files[3].storage_deleted_at); // NotFound treated as deleted
    assert.equal(dbPool.state.files[4].storage_deleted_at, null); // left NULL for retry

    const deletedKeys = storage.calls.deleteObject.map((c) => c.key).sort();
    assert.deepEqual(deletedKeys, ['k-due', 'k-notfound', 'k-transient']);
  });

  it('LIFE-03 (11): overlap guard skips concurrent runner.runOnce() while a pass is active', async () => {
    const dbPool = createInMemoryDbPool();
    let releaseFirst;
    const firstGate = new Promise((resolve) => {
      releaseFirst = resolve;
    });

    dbPool.state.files.push({
      id: 1,
      owner_id: 1,
      name: 'slow.bin',
      size: 100,
      storage_key: 'k-slow',
      upload_id: 'u-slow',
      status: 'revoked',
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
      storage_deleted_at: null,
      created_at: new Date().toISOString(),
    });

    const storage = createFakeStorage({
      async deleteObject() {
        await firstGate;
      },
    });

    const runner = createCleanupRunner({ dbPool, storage });
    const firstPassPromise = runner.runOnce();
    const secondPassResult = await runner.runOnce();

    assert.deepEqual(secondPassResult, { skipped: true });

    releaseFirst();
    const firstPassResult = await firstPassPromise;
    assert.equal(firstPassResult.deletedObjects, 1);
    assert.equal(firstPassResult.errors, 0);
  });

  // ── LIFE-04: Transfer History API ──────────────────────────────────────────

  it('LIFE-04 (12): rejects unauthenticated GET /api/history with 401', async () => {
    const dbPool = createInMemoryDbPool();
    const storage = createFakeStorage();
    ({ server, baseUrl } = await startServer(createLifecycleApp({ dbPool, storage })));

    const res = await fetch(`${baseUrl}/api/history`);
    assert.equal(res.status, 401);
  });

  it('LIFE-04 (13): returns latest 50 owner-scoped events newest-first without leaking internal fields', async () => {
    assert.equal(HISTORY_LIMIT, 50);

    const dbPool = createInMemoryDbPool();
    const storage = createFakeStorage();

    dbPool.state.files.push(
      {
        id: 1,
        owner_id: 1,
        name: 'owned.pdf',
        size: 4096,
        storage_key: 'secret-storage-key-1',
        upload_id: 'secret-upload-id-1',
        status: 'ready',
        share_code: 'OWND1234',
        expires_at: new Date(Date.now() + 3600_000).toISOString(),
        storage_deleted_at: null,
        created_at: new Date().toISOString(),
      },
      {
        id: 2,
        owner_id: 2,
        name: 'other.pdf',
        size: 8192,
        storage_key: 'secret-storage-key-2',
        upload_id: 'secret-upload-id-2',
        status: 'ready',
        share_code: 'OTHR1234',
        expires_at: new Date(Date.now() + 3600_000).toISOString(),
        storage_deleted_at: null,
        created_at: new Date().toISOString(),
      }
    );

    const baseTime = Date.UTC(2026, 0, 1, 0, 0, 0);

    // Other user's events (must be excluded)
    dbPool.state.history.push(
      {
        id: 1,
        file_id: 2,
        user_id: 2,
        type: 'upload',
        result: 'success',
        created_at: new Date(baseTime + 999_000).toISOString(),
      },
      {
        id: 2,
        file_id: 2,
        user_id: null, // anonymous download of another user's file
        type: 'download',
        result: 'success',
        created_at: new Date(baseTime + 998_000).toISOString(),
      },
      {
        id: 3,
        file_id: null,
        user_id: 2, // deleted file belonging to another user
        type: 'upload',
        result: 'cancelled',
        created_at: new Date(baseTime + 997_000).toISOString(),
      }
    );

    // 55 owner-scoped events for user 1
    for (let i = 1; i <= 53; i++) {
      dbPool.state.history.push({
        id: 10 + i,
        file_id: 1,
        user_id: 1,
        type: 'upload',
        result: 'success',
        created_at: new Date(baseTime + i * 1000).toISOString(),
      });
    }
    // Deleted-file own event (file_id: null, user_id: 1)
    dbPool.state.history.push({
      id: 200,
      file_id: null,
      user_id: 1,
      type: 'revoke',
      result: 'success',
      created_at: new Date(baseTime + 60_000).toISOString(),
    });
    // Anonymous download on user 1's file (user_id: null)
    dbPool.state.history.push({
      id: 201,
      file_id: 1,
      user_id: null,
      type: 'download',
      result: 'success',
      created_at: new Date(baseTime + 61_000).toISOString(),
    });

    ({ server, baseUrl } = await startServer(createLifecycleApp({ dbPool, storage })));

    const res = await fetch(`${baseUrl}/api/history`, {
      headers: { 'x-test-user-id': '1' },
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.events.length, 50);

    // Newest first: id 201 (anonymous download on owned file), then id 200 (deleted-file event)
    assert.equal(body.events[0].id, 201);
    assert.equal(body.events[0].is_anonymous, true);
    assert.equal(body.events[0].file_id, 1);
    assert.equal(body.events[0].file_name, 'owned.pdf');
    assert.equal(body.events[0].file_size, 4096);
    assert.equal(body.events[0].file_status, 'ready');
    assert.equal(body.events[0].share_code, 'OWND1234');

    assert.equal(body.events[1].id, 200);
    assert.equal(body.events[1].is_anonymous, false);
    assert.equal(body.events[1].file_id, null);
    assert.equal(body.events[1].file_name, null);
    assert.equal(body.events[1].file_size, null);
    assert.equal(body.events[1].file_status, null);
    assert.equal(body.events[1].share_code, null);

    // Verify descending order & no leakage of excluded ids or internal columns
    for (let i = 0; i < body.events.length; i++) {
      const ev = body.events[i];
      assert.ok(![1, 2, 3].includes(ev.id));
      assert.equal('storage_key' in ev, false);
      assert.equal('upload_id' in ev, false);
      assert.equal('user_id' in ev, false);
      if (i > 0) {
        assert.ok(new Date(body.events[i - 1].created_at).getTime() >= new Date(ev.created_at).getTime());
      }
    }
  });
});
