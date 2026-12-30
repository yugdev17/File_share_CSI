import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

import { createFilesRouter } from '../src/api/files.js';
import { PART_SIZE_BYTES } from '../src/utils/validation.js';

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

function createFakeApp({ dbPool, storage, codeGen, userId = 1, authenticated = true }) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    if (!authenticated) {
      req.session = {};
    } else {
      const headerUser = req.headers['x-test-user-id'];
      req.session = { userId: headerUser ? Number(headerUser) : userId };
    }
    next();
  });
  app.use('/api/files', createFilesRouter({ dbPool, storage, codeGen }));
  return app;
}

function publicFileRow(row, { includeCreatedAt = false } = {}) {
  const pub = {
    id: row.id,
    name: row.name,
    size: row.size,
    mime_type: row.mime_type,
    part_size: row.part_size,
    status: row.status,
    share_code: row.share_code,
    expires_at: row.expires_at,
  };
  if (includeCreatedAt) {
    pub.created_at = row.created_at;
  }
  return pub;
}

function privateFileRow(row, { includeCreatedAt = false } = {}) {
  return {
    ...publicFileRow(row, { includeCreatedAt }),
    storage_key: row.storage_key,
    upload_id: row.upload_id,
  };
}

function createInMemoryDb({ files = [], parts = [], transferHistory = [], hooks = {} } = {}) {
  const state = {
    files: files.map((f) => ({ ...f })),
    parts: parts.map((p) => ({ ...p })),
    transferHistory: transferHistory.map((h) => ({ ...h })),
    queries: [],
  };

  async function query(sql, params = []) {
    const normalized = sql.replace(/\s+/g, ' ').trim();
    state.queries.push({ sql: normalized, params });

    if (hooks.beforeQuery) {
      await hooks.beforeQuery(normalized, params, state);
    }

    if (
      normalized.startsWith(
        'SELECT id, name, size, mime_type, storage_key, upload_id, part_size, status, share_code, expires_at, created_at FROM files WHERE id = $1 AND owner_id = $2'
      )
    ) {
      const [id, ownerId] = params;
      const row = state.files.find((f) => f.id === id && f.owner_id === ownerId);
      return { rows: row ? [privateFileRow(row, { includeCreatedAt: true })] : [] };
    }

    if (
      normalized.startsWith(
        'SELECT id, name, size, mime_type, part_size, status, share_code, expires_at, created_at FROM files WHERE id = $1 AND owner_id = $2'
      )
    ) {
      const [id, ownerId] = params;
      const row = state.files.find((f) => f.id === id && f.owner_id === ownerId);
      return { rows: row ? [publicFileRow(row, { includeCreatedAt: true })] : [] };
    }

    if (
      normalized.startsWith(
        'SELECT id, name, size, mime_type, storage_key, upload_id, part_size, status, share_code, expires_at FROM files WHERE id = $1 AND owner_id = $2'
      )
    ) {
      const [id, ownerId] = params;
      const row = state.files.find((f) => f.id === id && f.owner_id === ownerId);
      return { rows: row ? [privateFileRow(row)] : [] };
    }

    if (
      normalized.startsWith(
        'SELECT id, name, size, mime_type, part_size, status, share_code, expires_at FROM files WHERE id = $1 AND owner_id = $2'
      )
    ) {
      const [id, ownerId] = params;
      const row = state.files.find((f) => f.id === id && f.owner_id === ownerId);
      return { rows: row ? [publicFileRow(row)] : [] };
    }

    if (
      normalized.startsWith(
        'SELECT id, storage_key, upload_id, status FROM files WHERE id = $1 AND owner_id = $2'
      )
    ) {
      const [id, ownerId] = params;
      const row = state.files.find((f) => f.id === id && f.owner_id === ownerId);
      return {
        rows: row
          ? [{ id: row.id, storage_key: row.storage_key, upload_id: row.upload_id, status: row.status }]
          : [],
      };
    }

    if (
      normalized.startsWith(
        'SELECT storage_key, upload_id, status FROM files WHERE id = $1 AND owner_id = $2'
      )
    ) {
      const [id, ownerId] = params;
      const row = state.files.find((f) => f.id === id && f.owner_id === ownerId);
      return {
        rows: row
          ? [{ storage_key: row.storage_key, upload_id: row.upload_id, status: row.status }]
          : [],
      };
    }

    if (normalized.startsWith('SELECT status FROM files WHERE id = $1 AND owner_id = $2')) {
      const [id, ownerId] = params;
      const row = state.files.find((f) => f.id === id && f.owner_id === ownerId);
      return { rows: row ? [{ status: row.status }] : [] };
    }

    if (
      normalized ===
      "UPDATE files SET status = 'uploading' WHERE id = $1 AND owner_id = $2 AND status = 'cancelled'"
    ) {
      const [id, ownerId] = params;
      const row = state.files.find(
        (f) => f.id === id && f.owner_id === ownerId && f.status === 'cancelled'
      );
      if (!row) return { rows: [] };
      row.status = 'uploading';
      return { rows: [] };
    }

    if (normalized === 'DELETE FROM files WHERE id = $1 AND owner_id = $2 AND status = $3 RETURNING id') {
      const [id, ownerId, expectedStatus] = params;
      const idx = state.files.findIndex(
        (f) => f.id === id && f.owner_id === ownerId && f.status === expectedStatus
      );
      if (idx === -1) return { rows: [] };
      state.files.splice(idx, 1);
      // Mirror schema.sql ON DELETE CASCADE on parts.file_id
      state.parts = state.parts.filter((p) => p.file_id !== id);
      return { rows: [{ id }] };
    }

    if (
      normalized.startsWith(
        'SELECT part_number, size, md5, etag FROM parts WHERE file_id = $1 ORDER BY part_number ASC'
      )
    ) {
      const [fileId] = params;
      const rows = state.parts
        .filter((p) => p.file_id === fileId)
        .sort((a, b) => a.part_number - b.part_number)
        .map((p) => ({ part_number: p.part_number, size: p.size, md5: p.md5, etag: p.etag }));
      return { rows };
    }

    if (
      normalized.startsWith(
        "UPDATE parts p SET etag = $1 FROM files f WHERE p.file_id = $2 AND p.part_number = $3 AND f.id = p.file_id AND f.owner_id = $4 AND f.status = 'uploading' RETURNING"
      )
    ) {
      const [etag, fileId, partNumber, ownerId] = params;
      const file = state.files.find(
        (f) => f.id === fileId && f.owner_id === ownerId && f.status === 'uploading'
      );
      if (!file) return { rows: [] };
      const part = state.parts.find((p) => p.file_id === fileId && p.part_number === partNumber);
      if (!part) return { rows: [] };
      part.etag = etag;
      return {
        rows: [{ part_number: part.part_number, size: part.size, md5: part.md5, etag: part.etag }],
      };
    }

    if (
      normalized.startsWith(
        "UPDATE files SET status = 'cancelled' WHERE id = $1 AND owner_id = $2 AND status = 'uploading' RETURNING"
      )
    ) {
      const [id, ownerId] = params;
      const row = state.files.find(
        (f) => f.id === id && f.owner_id === ownerId && f.status === 'uploading'
      );
      if (!row) return { rows: [] };
      row.status = 'cancelled';
      return { rows: [publicFileRow(row)] };
    }

    if (
      normalized.startsWith(
        "INSERT INTO transfer_history (file_id, user_id, type, result) VALUES ($1, $2, 'upload', 'cancelled')"
      )
    ) {
      const [fileId, userId] = params;
      state.transferHistory.push({ file_id: fileId, user_id: userId, type: 'upload', result: 'cancelled' });
      return { rows: [] };
    }

    throw new Error(`Unexpected SQL in fake DB: ${normalized}`);
  }

  return { state, query };
}

function createFakeStorage(overrides = {}) {
  const calls = {
    listParts: [],
    abortMultipartUpload: [],
    deleteObject: [],
  };

  return {
    calls,
    async listParts(args) {
      calls.listParts.push(args);
      if (overrides.listParts) {
        return overrides.listParts(args, calls);
      }
      return [];
    },
    async abortMultipartUpload(args) {
      calls.abortMultipartUpload.push(args);
      if (overrides.abortMultipartUpload) {
        return overrides.abortMultipartUpload(args, calls);
      }
    },
    async createMultipartUpload() {
      return 'unused';
    },
    async getUploadPartUrl() {
      return 'https://b2.example/unused';
    },
    async completeMultipartUpload() {
      return { ETag: '"unused"' };
    },
    async headObject() {
      return { contentLength: 0, contentType: 'application/octet-stream', eTag: '"unused"' };
    },
    async deleteObject(args) {
      calls.deleteObject.push(args);
      if (overrides.deleteObject) {
        return overrides.deleteObject(args, calls);
      }
    },
  };
}

function makeFile(overrides = {}) {
  return {
    id: 20,
    owner_id: 1,
    name: 'video.mp4',
    size: PART_SIZE_BYTES * 2 + 512,
    mime_type: 'video/mp4',
    storage_key: 'storage-key-20',
    upload_id: 'upload-id-20',
    part_size: PART_SIZE_BYTES,
    status: 'uploading',
    share_code: null,
    expires_at: '2026-12-30T00:00:00.000Z',
    created_at: '2026-12-29T12:00:00.000Z',
    ...overrides,
  };
}

function makeThreeParts(fileId = 20, { etag1 = '"etag-1"', etag2 = null, etag3 = null } = {}) {
  return [
    { file_id: fileId, part_number: 1, size: PART_SIZE_BYTES, md5: 'AAAAAAAAAAAAAAAAAAAAAA==', etag: etag1 },
    { file_id: fileId, part_number: 2, size: PART_SIZE_BYTES, md5: 'BBBBBBBBBBBBBBBBBBBBBB==', etag: etag2 },
    { file_id: fileId, part_number: 3, size: 512, md5: 'CCCCCCCCCCCCCCCCCCCCCC==', etag: etag3 },
  ];
}

async function withTestApp(options, fn) {
  const app = createFakeApp(options);
  const { server, baseUrl } = await startServer(app);
  try {
    await fn(baseUrl);
  } finally {
    await closeServer(server);
  }
}

describe('RESM-04: GET /api/files/:id upload reconciliation', () => {
  it('1. rejects unauthenticated with 401 and invalid, missing, or foreign IDs with 404', async () => {
    const db = createInMemoryDb({
      files: [makeFile({ id: 21, owner_id: 2 })],
      parts: makeThreeParts(21),
    });
    const storage = createFakeStorage();

    await withTestApp({ dbPool: db, storage, authenticated: false }, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/files/21`);
      assert.equal(res.status, 401);
      assert.deepEqual(await res.json(), { error: 'Authentication required' });
    });

    await withTestApp({ dbPool: db, storage, userId: 1 }, async (baseUrl) => {
      for (const pathId of ['abc', '0', '-1', '99999999999', '999', '21']) {
        const res = await fetch(`${baseUrl}/api/files/${pathId}`);
        assert.equal(res.status, 404, `Expected 404 for id=${pathId}`);
        assert.deepEqual(await res.json(), { error: 'File not found' });
      }
      assert.equal(storage.calls.listParts.length, 0);
    });
  });

  it('2. reconciles B2 listParts onto DB manifest without leaking storage_key or upload_id', async () => {
    const db = createInMemoryDb({
      files: [makeFile({ id: 20 })],
      parts: makeThreeParts(20, { etag1: '"etag-1"', etag2: null, etag3: null }),
    });
    const storage = createFakeStorage({
      listParts: async () => [
        { PartNumber: 1, ETag: '"etag-1"', Size: PART_SIZE_BYTES },
        { PartNumber: 2, ETag: ' "etag-2" ', Size: PART_SIZE_BYTES },
      ],
    });

    await withTestApp({ dbPool: db, storage }, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/files/20`);
      const body = await res.json();

      assert.equal(res.status, 200);
      assert.equal(storage.calls.listParts.length, 1);
      assert.deepEqual(storage.calls.listParts[0], {
        key: 'storage-key-20',
        uploadId: 'upload-id-20',
      });

      assert.equal(body.file.id, 20);
      assert.equal(body.file.created_at, '2026-12-29T12:00:00.000Z');
      assert.equal('storage_key' in body.file, false);
      assert.equal('upload_id' in body.file, false);

      assert.equal(db.state.parts[1].etag, '"etag-2"');
      assert.deepEqual(
        body.parts.map((p) => ({ part_number: p.part_number, etag: p.etag })),
        [
          { part_number: 1, etag: '"etag-1"' },
          { part_number: 2, etag: '"etag-2"' },
          { part_number: 3, etag: null },
        ]
      );
      assert.deepEqual(
        body.uploadedParts.map((p) => p.part_number),
        [1, 2]
      );
    });
  });

  it('3. ignores B2 listParts entries with mismatched Size, unknown PartNumber, or invalid ETags', async () => {
    const db = createInMemoryDb({
      files: [makeFile({ id: 20 })],
      parts: makeThreeParts(20, { etag1: '"etag-1"', etag2: null, etag3: null }),
    });
    const storage = createFakeStorage({
      listParts: async () => [
        { PartNumber: 2, ETag: '"wrong-size-etag"', Size: PART_SIZE_BYTES - 10 },
        { PartNumber: 99, ETag: '"unknown-part"', Size: 512 },
        { PartNumber: 3, ETag: '   ', Size: 512 },
        { PartNumber: 3, ETag: '"bad etag"', Size: 512 },
        { PartNumber: 3, ETag: '"bad\netag"', Size: 512 },
        { PartNumber: 3, ETag: 'a'.repeat(257), Size: 512 },
      ],
    });

    await withTestApp({ dbPool: db, storage }, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/files/20`);
      const body = await res.json();

      assert.equal(res.status, 200);
      assert.equal(db.state.parts[0].etag, '"etag-1"');
      assert.equal(db.state.parts[1].etag, null);
      assert.equal(db.state.parts[2].etag, null);
      assert.equal(body.uploadedParts.length, 1);
      assert.equal(body.uploadedParts[0].part_number, 1);
    });
  });

  it('4. skips calling storage.listParts when file status is ready or cancelled', async () => {
    const db = createInMemoryDb({
      files: [
        makeFile({ id: 30, status: 'ready', share_code: 'READY123' }),
        makeFile({ id: 31, status: 'cancelled' }),
      ],
      parts: [
        ...makeThreeParts(30, { etag1: '"e1"', etag2: '"e2"', etag3: '"e3"' }),
        ...makeThreeParts(31, { etag1: '"e1"', etag2: null, etag3: null }),
      ],
    });
    const storage = createFakeStorage();

    await withTestApp({ dbPool: db, storage }, async (baseUrl) => {
      const readyRes = await fetch(`${baseUrl}/api/files/30`);
      assert.equal(readyRes.status, 200);
      const readyBody = await readyRes.json();
      assert.equal(readyBody.file.status, 'ready');
      assert.equal(readyBody.uploadedParts.length, 3);

      const cancelledRes = await fetch(`${baseUrl}/api/files/31`);
      assert.equal(cancelledRes.status, 200);
      const cancelledBody = await cancelledRes.json();
      assert.equal(cancelledBody.file.status, 'cancelled');
      assert.equal(cancelledBody.uploadedParts.length, 1);

      assert.equal(storage.calls.listParts.length, 0);
    });
  });

  it('5. handles storage.listParts NoSuchUpload: 409 if still uploading, 200 with latest state if concurrently ready', async () => {
    const uploadingDb = createInMemoryDb({
      files: [makeFile({ id: 40, status: 'uploading' })],
      parts: makeThreeParts(40, { etag1: '"e1"', etag2: null, etag3: null }),
    });
    const noSuchStorage = createFakeStorage({
      listParts: async () => {
        const err = new Error('The specified upload does not exist.');
        err.name = 'NoSuchUpload';
        throw err;
      },
    });

    await withTestApp({ dbPool: uploadingDb, storage: noSuchStorage }, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/files/40`);
      const body = await res.json();
      assert.equal(res.status, 409);
      assert.match(body.error, /no longer exists/i);
    });

    const raceDb = createInMemoryDb({
      files: [makeFile({ id: 41, status: 'uploading' })],
      parts: makeThreeParts(41, { etag1: '"e1"', etag2: '"e2"', etag3: '"e3"' }),
    });
    const raceStorage = createFakeStorage({
      listParts: async () => {
        raceDb.state.files[0].status = 'ready';
        raceDb.state.files[0].share_code = 'DONE1234';
        const err = new Error('NoSuchUpload');
        err.Code = 'NoSuchUpload';
        throw err;
      },
    });

    await withTestApp({ dbPool: raceDb, storage: raceStorage }, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/files/41`);
      const body = await res.json();
      assert.equal(res.status, 200);
      assert.equal(body.file.status, 'ready');
      assert.equal(body.file.share_code, 'DONE1234');
      assert.equal('storage_key' in body.file, false);
      assert.equal('upload_id' in body.file, false);
      assert.equal(body.uploadedParts.length, 3);
    });
  });

  it('5b. stops reconciling and returns latest file & parts when UPDATE parts returns 0 rows due to concurrent transition', async () => {
    let flipped = false;
    const db = createInMemoryDb({
      files: [makeFile({ id: 42, status: 'uploading' })],
      parts: makeThreeParts(42, { etag1: '"e1"', etag2: null, etag3: null }),
      hooks: {
        beforeQuery: (sql, _params, state) => {
          if (!flipped && sql.startsWith('UPDATE parts p SET etag = $1')) {
            flipped = true;
            state.files[0].status = 'cancelled';
          }
        },
      },
    });
    const storage = createFakeStorage({
      listParts: async () => [
        { PartNumber: 2, ETag: '"etag-2"', Size: PART_SIZE_BYTES },
        { PartNumber: 3, ETag: '"etag-3"', Size: 512 },
      ],
    });

    await withTestApp({ dbPool: db, storage }, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/files/42`);
      const body = await res.json();

      assert.equal(res.status, 200);
      assert.equal(body.file.status, 'cancelled');
      assert.equal(db.state.parts[1].etag, null);
      assert.equal(db.state.parts[2].etag, null);
      assert.equal(body.uploadedParts.length, 1);
      const updateQueries = db.state.queries.filter((q) => q.sql.startsWith('UPDATE parts p SET etag = $1'));
      assert.equal(updateQueries.length, 1);
    });
  });
});

describe('RESM-05: POST /api/files/:id/abort safe cancellation', () => {
  it('6. returns 404 for invalid ID, missing ID, or another user file ID', async () => {
    const db = createInMemoryDb({
      files: [makeFile({ id: 50, owner_id: 2 })],
      parts: makeThreeParts(50),
    });
    const storage = createFakeStorage();

    await withTestApp({ dbPool: db, storage, userId: 1 }, async (baseUrl) => {
      for (const pathId of ['abc', '0', '-5', '99999999999', '999', '50']) {
        const res = await fetch(`${baseUrl}/api/files/${pathId}/abort`, { method: 'POST' });
        assert.equal(res.status, 404, `Expected 404 for id=${pathId}`);
        assert.deepEqual(await res.json(), { error: 'File not found' });
      }
      assert.equal(storage.calls.abortMultipartUpload.length, 0);
      assert.equal(db.state.files[0].status, 'uploading');
    });
  });

  it('7. transitions uploading -> cancelled, aborts B2, logs cancelled history, and blocks follow-up upload endpoints with 409', async () => {
    const db = createInMemoryDb({
      files: [makeFile({ id: 51, status: 'uploading' })],
      parts: makeThreeParts(51, { etag1: '"e1"', etag2: '"e2"', etag3: '"e3"' }),
    });
    const storage = createFakeStorage();

    await withTestApp({ dbPool: db, storage }, async (baseUrl) => {
      const abortRes = await fetch(`${baseUrl}/api/files/51/abort`, { method: 'POST' });
      const abortBody = await abortRes.json();

      assert.equal(abortRes.status, 200);
      assert.equal(abortBody.file.status, 'cancelled');
      assert.equal('storage_key' in abortBody.file, false);
      assert.equal('upload_id' in abortBody.file, false);
      assert.equal(db.state.files[0].status, 'cancelled');
      assert.deepEqual(storage.calls.abortMultipartUpload, [
        { key: 'storage-key-20', uploadId: 'upload-id-20' },
      ]);
      assert.deepEqual(db.state.transferHistory, [
        { file_id: 51, user_id: 1, type: 'upload', result: 'cancelled' },
      ]);

      const partUrlRes = await fetch(`${baseUrl}/api/files/51/part-url`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ partNumber: 1 }),
      });
      assert.equal(partUrlRes.status, 409);

      const partsRes = await fetch(`${baseUrl}/api/files/51/parts`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          partNumber: 1,
          size: PART_SIZE_BYTES,
          md5: 'AAAAAAAAAAAAAAAAAAAAAA==',
          etag: '"e1"',
        }),
      });
      assert.equal(partsRes.status, 409);

      const completeRes = await fetch(`${baseUrl}/api/files/51/complete`, { method: 'POST' });
      assert.equal(completeRes.status, 409);
    });
  });

  it('8. duplicate abort on already-cancelled file is idempotent (200) with no extra B2 or history calls', async () => {
    const db = createInMemoryDb({
      files: [makeFile({ id: 52, status: 'cancelled' })],
      parts: makeThreeParts(52),
      transferHistory: [{ file_id: 52, user_id: 1, type: 'upload', result: 'cancelled' }],
    });
    const storage = createFakeStorage();

    await withTestApp({ dbPool: db, storage }, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/files/52/abort`, { method: 'POST' });
      const body = await res.json();

      assert.equal(res.status, 200);
      assert.equal(body.file.status, 'cancelled');
      assert.equal(storage.calls.abortMultipartUpload.length, 0);
      assert.equal(db.state.transferHistory.length, 1);
    });
  });

  it('9. rejects abort with 409 on ready, completing, revoked, expired, and failed files without mutation', async () => {
    const statuses = ['ready', 'completing', 'revoked', 'expired', 'failed'];
    const files = statuses.map((status, idx) =>
      makeFile({ id: 60 + idx, status, share_code: status === 'ready' ? 'SAFE1234' : null })
    );
    const db = createInMemoryDb({ files });
    const storage = createFakeStorage();

    await withTestApp({ dbPool: db, storage }, async (baseUrl) => {
      for (let i = 0; i < statuses.length; i++) {
        const id = 60 + i;
        const expectedStatus = statuses[i];
        const res = await fetch(`${baseUrl}/api/files/${id}/abort`, { method: 'POST' });
        const body = await res.json();

        assert.equal(res.status, 409, `Expected 409 for status=${expectedStatus}`);
        assert.match(body.error, new RegExp(expectedStatus));
        assert.equal(db.state.files[i].status, expectedStatus);
      }
      assert.equal(storage.calls.abortMultipartUpload.length, 0);
      assert.equal(db.state.transferHistory.length, 0);
    });
  });

  it('10. handles concurrent race where /complete moves uploading -> completing before conditional UPDATE', async () => {
    let raced = false;
    const db = createInMemoryDb({
      files: [makeFile({ id: 70, status: 'uploading' })],
      parts: makeThreeParts(70, { etag1: '"e1"', etag2: '"e2"', etag3: '"e3"' }),
      hooks: {
        beforeQuery: (sql, _params, state) => {
          if (!raced && sql.startsWith("UPDATE files SET status = 'cancelled'")) {
            raced = true;
            state.files[0].status = 'completing';
          }
        },
      },
    });
    const storage = createFakeStorage();

    await withTestApp({ dbPool: db, storage }, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/files/70/abort`, { method: 'POST' });
      const body = await res.json();

      assert.equal(res.status, 409);
      assert.match(body.error, /completing/);
      assert.equal(db.state.files[0].status, 'completing');
      assert.equal(storage.calls.abortMultipartUpload.length, 0);
      assert.equal(db.state.transferHistory.length, 0);
    });
  });

  it('11. tolerates storage.abortMultipartUpload throwing NoSuchUpload and still transitions to cancelled', async () => {
    const db = createInMemoryDb({
      files: [makeFile({ id: 71, status: 'uploading' })],
      parts: makeThreeParts(71),
    });
    const storage = createFakeStorage({
      abortMultipartUpload: async () => {
        const err = new Error('The specified upload does not exist.');
        err.name = 'NoSuchUpload';
        throw err;
      },
    });

    await withTestApp({ dbPool: db, storage }, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/files/71/abort`, { method: 'POST' });
      const body = await res.json();

      assert.equal(res.status, 200);
      assert.equal(body.file.status, 'cancelled');
      assert.equal(db.state.files[0].status, 'cancelled');
      assert.equal(storage.calls.abortMultipartUpload.length, 1);
      assert.deepEqual(db.state.transferHistory, [
        { file_id: 71, user_id: 1, type: 'upload', result: 'cancelled' },
      ]);
    });
  });
});

describe('DELETE /api/files/:id', () => {
  it('1. rejects missing, invalid, or another user ID with 404 without calling storage', async () => {
    const db = createInMemoryDb({
      files: [makeFile({ id: 80, owner_id: 2, status: 'ready', share_code: 'OTHER123' })],
      parts: makeThreeParts(80, { etag1: '"e1"', etag2: '"e2"', etag3: '"e3"' }),
    });
    const storage = createFakeStorage();

    await withTestApp({ dbPool: db, storage, userId: 1 }, async (baseUrl) => {
      for (const pathId of ['abc', '0', '-3', '99999999999', '999', '80']) {
        const res = await fetch(`${baseUrl}/api/files/${pathId}`, { method: 'DELETE' });
        assert.equal(res.status, 404, `Expected 404 for id=${pathId}`);
        assert.deepEqual(await res.json(), { error: 'File not found' });
      }
      assert.equal(storage.calls.abortMultipartUpload.length, 0);
      assert.equal(storage.calls.deleteObject.length, 0);
      assert.equal(db.state.files.length, 1);
      assert.equal(db.state.parts.length, 3);
    });
  });

  it('2. rejects completing file with 409 without calling storage or deleting DB rows', async () => {
    const db = createInMemoryDb({
      files: [makeFile({ id: 81, status: 'completing' })],
      parts: makeThreeParts(81, { etag1: '"e1"', etag2: '"e2"', etag3: '"e3"' }),
    });
    const storage = createFakeStorage();

    await withTestApp({ dbPool: db, storage }, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/files/81`, { method: 'DELETE' });
      const body = await res.json();

      assert.equal(res.status, 409);
      assert.match(body.error, /completion is in progress/i);
      assert.equal(storage.calls.abortMultipartUpload.length, 0);
      assert.equal(storage.calls.deleteObject.length, 0);
      assert.equal(db.state.files.length, 1);
      assert.equal(db.state.parts.length, 3);
    });
  });

  it('3. deletes ready, revoked, and expired files via deleteObject and tolerates NotFound/NoSuchKey', async () => {
    const db = createInMemoryDb({
      files: [
        makeFile({ id: 82, status: 'ready', storage_key: 'key-ready', share_code: 'READY820' }),
        makeFile({ id: 83, status: 'revoked', storage_key: 'key-revoked' }),
        makeFile({ id: 84, status: 'expired', storage_key: 'key-expired' }),
      ],
      parts: [
        ...makeThreeParts(82, { etag1: '"e1"', etag2: '"e2"', etag3: '"e3"' }),
        ...makeThreeParts(83, { etag1: '"e1"', etag2: '"e2"', etag3: '"e3"' }),
        ...makeThreeParts(84, { etag1: '"e1"', etag2: '"e2"', etag3: '"e3"' }),
      ],
    });
    const storage = createFakeStorage({
      deleteObject: async ({ key }) => {
        if (key === 'key-revoked') {
          const err = new Error('Not found');
          err.name = 'NotFound';
          throw err;
        }
        if (key === 'key-expired') {
          const err = new Error('No such key');
          err.name = 'NoSuchKey';
          throw err;
        }
      },
    });

    await withTestApp({ dbPool: db, storage }, async (baseUrl) => {
      for (const id of [82, 83, 84]) {
        const res = await fetch(`${baseUrl}/api/files/${id}`, { method: 'DELETE' });
        assert.equal(res.status, 200);
        assert.deepEqual(await res.json(), { success: true });
      }
      assert.deepEqual(storage.calls.deleteObject, [
        { key: 'key-ready' },
        { key: 'key-revoked' },
        { key: 'key-expired' },
      ]);
      assert.equal(storage.calls.abortMultipartUpload.length, 0);
      assert.equal(db.state.files.length, 0);
      assert.equal(db.state.parts.length, 0);
    });
  });

  it('4. deletes uploading file via abortMultipartUpload and tolerates NoSuchUpload', async () => {
    const db = createInMemoryDb({
      files: [
        makeFile({ id: 85, status: 'uploading', storage_key: 'key-up-1', upload_id: 'up-1' }),
        makeFile({ id: 86, status: 'uploading', storage_key: 'key-up-2', upload_id: 'up-2' }),
      ],
      parts: [...makeThreeParts(85), ...makeThreeParts(86)],
    });
    const storage = createFakeStorage({
      abortMultipartUpload: async ({ uploadId }) => {
        if (uploadId === 'up-2') {
          const err = new Error('The specified upload does not exist.');
          err.name = 'NoSuchUpload';
          throw err;
        }
      },
    });

    await withTestApp({ dbPool: db, storage }, async (baseUrl) => {
      for (const id of [85, 86]) {
        const res = await fetch(`${baseUrl}/api/files/${id}`, { method: 'DELETE' });
        assert.equal(res.status, 200);
        assert.deepEqual(await res.json(), { success: true });
      }
      assert.deepEqual(storage.calls.abortMultipartUpload, [
        { key: 'key-up-1', uploadId: 'up-1' },
        { key: 'key-up-2', uploadId: 'up-2' },
      ]);
      assert.equal(storage.calls.deleteObject.length, 0);
      assert.equal(db.state.files.length, 0);
      assert.equal(db.state.parts.length, 0);
    });
  });

  it('5. returns 500 and preserves DB rows on transient non-404 storage errors', async () => {
    const db = createInMemoryDb({
      files: [
        makeFile({ id: 87, status: 'ready', storage_key: 'key-ready-err', share_code: 'ERR87000' }),
        makeFile({ id: 88, status: 'uploading', storage_key: 'key-up-err', upload_id: 'up-err' }),
      ],
      parts: [
        ...makeThreeParts(87, { etag1: '"e1"', etag2: '"e2"', etag3: '"e3"' }),
        ...makeThreeParts(88),
      ],
    });
    const storage = createFakeStorage({
      deleteObject: async () => {
        const err = new Error('ServiceUnavailable');
        err.$metadata = { httpStatusCode: 503 };
        throw err;
      },
      abortMultipartUpload: async () => {
        const err = new Error('InternalError');
        err.$metadata = { httpStatusCode: 500 };
        throw err;
      },
    });

    await withTestApp({ dbPool: db, storage }, async (baseUrl) => {
      const delReady = await fetch(`${baseUrl}/api/files/87`, { method: 'DELETE' });
      assert.equal(delReady.status, 500);
      assert.match((await delReady.json()).error, /delete file from storage/i);

      const delUploading = await fetch(`${baseUrl}/api/files/88`, { method: 'DELETE' });
      assert.equal(delUploading.status, 500);
      assert.match((await delUploading.json()).error, /abort upload in storage/i);

      assert.equal(db.state.files.length, 2);
      assert.equal(db.state.files.find((f) => f.id === 88)?.status, 'uploading');
      assert.equal(db.state.parts.length, 6);
    });
  });

  it('6. returns 409 without aborting storage if concurrent /complete transitions uploading -> completing', async () => {
    let raced = false;
    const db = createInMemoryDb({
      files: [makeFile({ id: 89, status: 'uploading', storage_key: 'key-race-del', upload_id: 'up-race-del' })],
      parts: makeThreeParts(89, { etag1: '"e1"', etag2: '"e2"', etag3: '"e3"' }),
      hooks: {
        beforeQuery: (sql, _params, state) => {
          if (!raced && sql.startsWith("UPDATE files SET status = 'cancelled'")) {
            raced = true;
            state.files[0].status = 'completing';
          }
        },
      },
    });
    const storage = createFakeStorage();

    await withTestApp({ dbPool: db, storage }, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/files/89`, { method: 'DELETE' });
      const body = await res.json();

      assert.equal(res.status, 409);
      assert.match(body.error, /status is changing/i);
      assert.equal(db.state.files.length, 1);
      assert.equal(db.state.files[0].status, 'completing');
      assert.equal(db.state.parts.length, 3);
      assert.equal(storage.calls.abortMultipartUpload.length, 0);
      assert.equal(storage.calls.deleteObject.length, 0);
    });
  });

  it('7. deletes cancelled and failed files from DB (cascading parts) with zero storage calls', async () => {
    const db = createInMemoryDb({
      files: [
        makeFile({ id: 90, status: 'cancelled', storage_key: 'key-cancelled' }),
        makeFile({ id: 91, status: 'failed', storage_key: 'key-failed' }),
      ],
      parts: [...makeThreeParts(90), ...makeThreeParts(91)],
    });
    const storage = createFakeStorage();

    await withTestApp({ dbPool: db, storage }, async (baseUrl) => {
      for (const id of [90, 91]) {
        const res = await fetch(`${baseUrl}/api/files/${id}`, { method: 'DELETE' });
        assert.equal(res.status, 200);
        assert.deepEqual(await res.json(), { success: true });
      }
      assert.equal(storage.calls.abortMultipartUpload.length, 0);
      assert.equal(storage.calls.deleteObject.length, 0);
      assert.equal(db.state.files.length, 0);
      assert.equal(db.state.parts.length, 0);
    });
  });
});
