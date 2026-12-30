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

function createFakeApp({ dbPool, storage, codeGen, userId = 1 }) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const headerUser = req.headers['x-test-user-id'];
    req.session = { userId: headerUser ? Number(headerUser) : userId };
    next();
  });
  app.use('/api/files', createFilesRouter({ dbPool, storage, codeGen }));
  return app;
}

function publicFileRow(row) {
  return {
    id: row.id,
    name: row.name,
    size: row.size,
    mime_type: row.mime_type,
    part_size: row.part_size,
    status: row.status,
    share_code: row.share_code,
    expires_at: row.expires_at,
  };
}

function privateFileRow(row) {
  return {
    ...publicFileRow(row),
    storage_key: row.storage_key,
    upload_id: row.upload_id,
  };
}

function createInMemoryCompleteDb({ files = [], parts = [], transferHistory = [] } = {}) {
  const state = {
    files: files.map((f) => ({ ...f })),
    parts: parts.map((p) => ({ ...p })),
    transferHistory: transferHistory.map((h) => ({ ...h })),
    queries: [],
  };

  async function query(sql, params = []) {
    const normalized = sql.replace(/\s+/g, ' ').trim();
    state.queries.push({ sql: normalized, params });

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
        'SELECT part_number, size, etag FROM parts WHERE file_id = $1 ORDER BY part_number ASC'
      )
    ) {
      const [fileId] = params;
      const rows = state.parts
        .filter((p) => p.file_id === fileId)
        .sort((a, b) => a.part_number - b.part_number)
        .map((p) => ({ part_number: p.part_number, size: p.size, etag: p.etag }));
      return { rows };
    }

    if (
      normalized.startsWith(
        "UPDATE files SET status = 'completing' WHERE id = $1 AND owner_id = $2 AND status = 'uploading' RETURNING"
      )
    ) {
      const [id, ownerId] = params;
      const row = state.files.find(
        (f) => f.id === id && f.owner_id === ownerId && f.status === 'uploading'
      );
      if (!row) return { rows: [] };
      row.status = 'completing';
      return { rows: [privateFileRow(row)] };
    }

    if (
      normalized.startsWith(
        "UPDATE files SET status = 'failed' WHERE id = $1 AND owner_id = $2 AND status = 'completing' RETURNING id"
      )
    ) {
      const [id, ownerId] = params;
      const row = state.files.find(
        (f) => f.id === id && f.owner_id === ownerId && f.status === 'completing'
      );
      if (!row) return { rows: [] };
      row.status = 'failed';
      return { rows: [{ id: row.id }] };
    }

    if (
      normalized.startsWith(
        "UPDATE files SET status = 'ready', share_code = COALESCE(share_code, $1) WHERE id = $2 AND owner_id = $3 AND status = 'completing' RETURNING"
      )
    ) {
      const [candidateCode, id, ownerId] = params;
      const row = state.files.find(
        (f) => f.id === id && f.owner_id === ownerId && f.status === 'completing'
      );
      if (!row) return { rows: [] };

      const nextCode = row.share_code ?? candidateCode;
      const collision = state.files.some(
        (other) => other.id !== row.id && other.share_code === nextCode
      );
      if (collision) {
        const err = new Error('duplicate key value violates unique constraint "files_share_code_key"');
        err.code = '23505';
        throw err;
      }

      row.status = 'ready';
      row.share_code = nextCode;
      return { rows: [publicFileRow(row)] };
    }

    if (
      normalized.startsWith(
        "INSERT INTO transfer_history (file_id, user_id, type, result) VALUES ($1, $2, 'upload', 'success')"
      )
    ) {
      const [fileId, userId] = params;
      state.transferHistory.push({ file_id: fileId, user_id: userId, type: 'upload', result: 'success' });
      return { rows: [] };
    }

    if (
      normalized.startsWith(
        "INSERT INTO transfer_history (file_id, user_id, type, result) VALUES ($1, $2, 'upload', 'failed')"
      )
    ) {
      const [fileId, userId] = params;
      state.transferHistory.push({ file_id: fileId, user_id: userId, type: 'upload', result: 'failed' });
      return { rows: [] };
    }

    throw new Error(`Unexpected SQL in fake DB: ${normalized}`);
  }

  return { state, query };
}

function createFakeStorage(overrides = {}) {
  const calls = {
    completeMultipartUpload: [],
    headObject: [],
    deleteObject: [],
  };

  return {
    calls,
    async completeMultipartUpload(args) {
      calls.completeMultipartUpload.push(args);
      if (overrides.completeMultipartUpload) {
        return overrides.completeMultipartUpload(args, calls);
      }
      return { ETag: '"final-etag"' };
    },
    async headObject(args) {
      calls.headObject.push(args);
      if (overrides.headObject) {
        return overrides.headObject(args, calls);
      }
      return { contentLength: 0, contentType: 'application/octet-stream', eTag: '"final-etag"' };
    },
    async deleteObject(args) {
      calls.deleteObject.push(args);
      if (overrides.deleteObject) {
        return overrides.deleteObject(args, calls);
      }
    },
    async createMultipartUpload() {
      return 'unused';
    },
    async abortMultipartUpload() {},
    async getUploadPartUrl() {
      return 'https://b2.example/unused';
    },
  };
}

function makeFile(overrides = {}) {
  return {
    id: 10,
    owner_id: 1,
    name: 'archive.bin',
    size: PART_SIZE_BYTES + 1024,
    mime_type: 'application/octet-stream',
    storage_key: 'storage-key-10',
    upload_id: 'upload-id-10',
    part_size: PART_SIZE_BYTES,
    status: 'uploading',
    share_code: null,
    expires_at: '2026-12-30T00:00:00.000Z',
    ...overrides,
  };
}

function makeTwoParts(fileId = 10, { secondEtag = '"etag-2"' } = {}) {
  return [
    { file_id: fileId, part_number: 1, size: PART_SIZE_BYTES, md5: 'AAAAAAAAAAAAAAAAAAAAAA==', etag: '"etag-1"' },
    { file_id: fileId, part_number: 2, size: 1024, md5: 'BBBBBBBBBBBBBBBBBBBBBB==', etag: secondEtag },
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

describe('UPLD-05: POST /api/files/:id/complete', () => {
  it('1. rejects incomplete uploads (etag === null) with 400, keeps status uploading, and skips B2 complete', async () => {
    const db = createInMemoryCompleteDb({
      files: [makeFile()],
      parts: makeTwoParts(10, { secondEtag: null }),
    });
    const storage = createFakeStorage();

    await withTestApp({ dbPool: db, storage, codeGen: () => 'ABCD2345' }, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/files/10/complete`, { method: 'POST' });
      const body = await res.json();

      assert.equal(res.status, 400);
      assert.match(body.error, /incomplete/i);
      assert.equal(db.state.files[0].status, 'uploading');
      assert.equal(storage.calls.completeMultipartUpload.length, 0);
      assert.equal(storage.calls.headObject.length, 0);
      assert.equal(db.state.transferHistory.length, 0);
    });
  });

  it('2. happy path transitions uploading -> completing -> ready, verifies size, sets share_code, and logs 1 success', async () => {
    const file = makeFile();
    const db = createInMemoryCompleteDb({
      files: [file],
      parts: makeTwoParts(10),
    });
    const storage = createFakeStorage({
      headObject: async () => ({ contentLength: file.size, contentType: file.mime_type, eTag: '"final"' }),
    });

    await withTestApp({ dbPool: db, storage, codeGen: () => 'WXYZ6789' }, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/files/10/complete`, { method: 'POST' });
      const body = await res.json();

      assert.equal(res.status, 200);
      assert.equal(body.file.status, 'ready');
      assert.equal(body.file.share_code, 'WXYZ6789');
      assert.equal(body.file.share_code.length, 8);
      assert.equal('storage_key' in body.file, false);
      assert.equal('upload_id' in body.file, false);

      assert.equal(storage.calls.completeMultipartUpload.length, 1);
      assert.deepEqual(storage.calls.completeMultipartUpload[0], {
        key: 'storage-key-10',
        uploadId: 'upload-id-10',
        parts: [
          { PartNumber: 1, ETag: '"etag-1"' },
          { PartNumber: 2, ETag: '"etag-2"' },
        ],
      });
      assert.equal(storage.calls.headObject.length, 1);
      assert.deepEqual(storage.calls.headObject[0], { key: 'storage-key-10' });

      assert.equal(db.state.files[0].status, 'ready');
      assert.deepEqual(db.state.transferHistory, [
        { file_id: 10, user_id: 1, type: 'upload', result: 'success' },
      ]);
    });
  });

  it('3. duplicate /complete on ready file returns 200 with same share_code and zero extra B2/history calls', async () => {
    const file = makeFile({ status: 'ready', share_code: 'SAME2345' });
    const db = createInMemoryCompleteDb({
      files: [file],
      parts: makeTwoParts(10),
      transferHistory: [{ file_id: 10, user_id: 1, type: 'upload', result: 'success' }],
    });
    const storage = createFakeStorage();

    await withTestApp({ dbPool: db, storage, codeGen: () => 'OTHER999' }, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/files/10/complete`, { method: 'POST' });
      const body = await res.json();

      assert.equal(res.status, 200);
      assert.equal(body.file.status, 'ready');
      assert.equal(body.file.share_code, 'SAME2345');
      assert.equal('storage_key' in body.file, false);
      assert.equal('upload_id' in body.file, false);
      assert.equal(storage.calls.completeMultipartUpload.length, 0);
      assert.equal(storage.calls.headObject.length, 0);
      assert.equal(db.state.transferHistory.length, 1);
    });
  });

  it('4. two concurrent /complete requests return 200 with the exact same share_code and only 1 history entry', async () => {
    const file = makeFile();
    const db = createInMemoryCompleteDb({
      files: [file],
      parts: makeTwoParts(10),
    });

    let completedInB2 = false;
    let codeCounter = 0;
    const codes = ['CONC1111', 'CONC2222', 'CONC3333'];

    const storage = createFakeStorage({
      completeMultipartUpload: async () => {
        await new Promise((r) => setTimeout(r, 30));
        if (completedInB2) {
          const err = new Error('The specified upload does not exist.');
          err.name = 'NoSuchUpload';
          throw err;
        }
        completedInB2 = true;
        return { ETag: '"final"' };
      },
      headObject: async () => {
        if (!completedInB2) {
          const err = new Error('Not Found');
          err.name = 'NotFound';
          err.$metadata = { httpStatusCode: 404 };
          throw err;
        }
        return { contentLength: file.size, contentType: file.mime_type, eTag: '"final"' };
      },
    });

    await withTestApp(
      { dbPool: db, storage, codeGen: () => codes[codeCounter++ % codes.length] },
      async (baseUrl) => {
        const [res1, res2] = await Promise.all([
          fetch(`${baseUrl}/api/files/10/complete`, { method: 'POST' }),
          fetch(`${baseUrl}/api/files/10/complete`, { method: 'POST' }),
        ]);
        const [body1, body2] = await Promise.all([res1.json(), res2.json()]);

        assert.equal(res1.status, 200);
        assert.equal(res2.status, 200);
        assert.equal(body1.file.status, 'ready');
        assert.equal(body2.file.status, 'ready');
        assert.equal(body1.file.share_code, body2.file.share_code);
        assert.equal(db.state.files[0].share_code, body1.file.share_code);
        assert.equal(db.state.transferHistory.length, 1);
        assert.deepEqual(db.state.transferHistory[0], {
          file_id: 10,
          user_id: 1,
          type: 'upload',
          result: 'success',
        });
      }
    );
  });

  it('5. crash recovery A: status completing with existing B2 object skips completeMultipartUpload and marks ready', async () => {
    const file = makeFile({ status: 'completing' });
    const db = createInMemoryCompleteDb({
      files: [file],
      parts: makeTwoParts(10),
    });
    const storage = createFakeStorage({
      headObject: async () => ({ contentLength: file.size, contentType: file.mime_type, eTag: '"already-there"' }),
    });

    await withTestApp({ dbPool: db, storage, codeGen: () => 'RCVR1111' }, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/files/10/complete`, { method: 'POST' });
      const body = await res.json();

      assert.equal(res.status, 200);
      assert.equal(body.file.status, 'ready');
      assert.equal(body.file.share_code, 'RCVR1111');
      assert.equal(storage.calls.completeMultipartUpload.length, 0);
      assert.equal(storage.calls.headObject.length, 1);
      assert.equal(db.state.transferHistory.length, 1);
    });
  });

  it('6. crash recovery B: status completing with NotFound headObject completes in B2, verifies size, and marks ready', async () => {
    const file = makeFile({ status: 'completing' });
    const db = createInMemoryCompleteDb({
      files: [file],
      parts: makeTwoParts(10),
    });
    let headAttempt = 0;
    const storage = createFakeStorage({
      headObject: async () => {
        headAttempt++;
        if (headAttempt === 1) {
          const err = new Error('Not Found');
          err.name = 'NotFound';
          err.$metadata = { httpStatusCode: 404 };
          throw err;
        }
        return { contentLength: file.size, contentType: file.mime_type, eTag: '"recovered"' };
      },
    });

    await withTestApp({ dbPool: db, storage, codeGen: () => 'RCVR2222' }, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/files/10/complete`, { method: 'POST' });
      const body = await res.json();

      assert.equal(res.status, 200);
      assert.equal(body.file.status, 'ready');
      assert.equal(body.file.share_code, 'RCVR2222');
      assert.equal(storage.calls.completeMultipartUpload.length, 1);
      assert.equal(storage.calls.headObject.length, 2);
      assert.equal(db.state.transferHistory.length, 1);
    });
  });

  it('7. headObject size mismatch deletes B2 object, marks failed, logs failed history, and returns 400', async () => {
    const file = makeFile();
    const db = createInMemoryCompleteDb({
      files: [file],
      parts: makeTwoParts(10),
    });
    const storage = createFakeStorage({
      headObject: async () => ({ contentLength: file.size - 128, contentType: file.mime_type, eTag: '"wrong-size"' }),
    });

    await withTestApp({ dbPool: db, storage, codeGen: () => 'FAIL1111' }, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/files/10/complete`, { method: 'POST' });
      const body = await res.json();

      assert.equal(res.status, 400);
      assert.match(body.error, /size/i);
      assert.equal(storage.calls.deleteObject.length, 1);
      assert.deepEqual(storage.calls.deleteObject[0], { key: 'storage-key-10' });
      assert.equal(db.state.files[0].status, 'failed');
      assert.deepEqual(db.state.transferHistory, [
        { file_id: 10, user_id: 1, type: 'upload', result: 'failed' },
      ]);
    });
  });

  it('8. retries share-code generation on 23505 collision and succeeds with the second code', async () => {
    const existing = makeFile({ id: 9, status: 'ready', share_code: 'TAKEN123', storage_key: 'k-9' });
    const file = makeFile({ id: 10 });
    const db = createInMemoryCompleteDb({
      files: [existing, file],
      parts: makeTwoParts(10),
    });
    const storage = createFakeStorage({
      headObject: async () => ({ contentLength: file.size, contentType: file.mime_type, eTag: '"final"' }),
    });
    const generated = ['TAKEN123', 'FRESH456'];
    let idx = 0;

    await withTestApp(
      { dbPool: db, storage, codeGen: () => generated[idx++] },
      async (baseUrl) => {
        const res = await fetch(`${baseUrl}/api/files/10/complete`, { method: 'POST' });
        const body = await res.json();

        assert.equal(res.status, 200);
        assert.equal(body.file.status, 'ready');
        assert.equal(body.file.share_code, 'FRESH456');
        assert.equal(idx, 2);
        assert.equal(db.state.transferHistory.length, 1);
      }
    );
  });

  it('9. returns 409 for failed/revoked statuses and 404 for wrong owner', async () => {
    const db = createInMemoryCompleteDb({
      files: [
        makeFile({ id: 11, owner_id: 1, status: 'failed' }),
        makeFile({ id: 12, owner_id: 1, status: 'revoked' }),
        makeFile({ id: 13, owner_id: 2, status: 'uploading' }),
      ],
      parts: [...makeTwoParts(11), ...makeTwoParts(12), ...makeTwoParts(13)],
    });
    const storage = createFakeStorage();

    await withTestApp({ dbPool: db, storage, codeGen: () => 'NOPE1234', userId: 1 }, async (baseUrl) => {
      const failedRes = await fetch(`${baseUrl}/api/files/11/complete`, { method: 'POST' });
      assert.equal(failedRes.status, 409);

      const revokedRes = await fetch(`${baseUrl}/api/files/12/complete`, { method: 'POST' });
      assert.equal(revokedRes.status, 409);

      const wrongOwnerRes = await fetch(`${baseUrl}/api/files/13/complete`, { method: 'POST' });
      assert.equal(wrongOwnerRes.status, 404);
      const wrongOwnerBody = await wrongOwnerRes.json();
      assert.equal(wrongOwnerBody.error, 'File not found');

      assert.equal(storage.calls.completeMultipartUpload.length, 0);
      assert.equal(storage.calls.headObject.length, 0);
    });
  });

  it('10. concurrent size-mismatch /complete calls delete object and log failed history only once', async () => {
    const file = makeFile({ status: 'completing' });
    const db = createInMemoryCompleteDb({
      files: [file],
      parts: makeTwoParts(10),
    });
    const storage = createFakeStorage({
      headObject: async () => {
        await new Promise((r) => setTimeout(r, 25));
        return { contentLength: file.size - 64, contentType: file.mime_type, eTag: '"wrong-size"' };
      },
    });

    await withTestApp({ dbPool: db, storage, codeGen: () => 'FAIL2222' }, async (baseUrl) => {
      const [res1, res2] = await Promise.all([
        fetch(`${baseUrl}/api/files/10/complete`, { method: 'POST' }),
        fetch(`${baseUrl}/api/files/10/complete`, { method: 'POST' }),
      ]);

      assert.equal(res1.status, 400);
      assert.equal(res2.status, 400);
      assert.equal(db.state.files[0].status, 'failed');
      assert.equal(storage.calls.deleteObject.length, 1);
      assert.deepEqual(db.state.transferHistory, [
        { file_id: 10, user_id: 1, type: 'upload', result: 'failed' },
      ]);
    });
  });
});
