import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';

import {
  PART_SIZE_BYTES,
  MAX_FILE_SIZE_BYTES,
  ALLOWED_EXPIRY_HOURS,
  normalizePartMd5,
  validatePartsManifest,
} from '../src/utils/validation.js';
import { createFilesRouter } from '../src/api/files.js';
import { getUploadPartUrl as realGetUploadPartUrl } from '../src/services/storage.js';

function md5Hex(data) {
  return crypto.createHash('md5').update(data).digest('hex');
}

function md5Base64(data) {
  return crypto.createHash('md5').update(data).digest('base64');
}

function buildManifest(totalSize, partSize = PART_SIZE_BYTES, { useHex = false } = {}) {
  const count = Math.ceil(totalSize / partSize);
  const parts = [];
  for (let i = 0; i < count; i++) {
    const size = i < count - 1 ? partSize : totalSize - i * partSize;
    const digest = crypto.createHash('md5').update(`part-${i + 1}-${size}`).digest();
    parts.push({
      partNumber: i + 1,
      size,
      md5: useHex ? digest.toString('hex') : digest.toString('base64'),
    });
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

function createFakeApp({ dbPool, storage, userId = 1 }) {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.session = { userId };
    next();
  });
  app.use('/api/files', createFilesRouter({ dbPool, storage }));
  return app;
}

function createFakeStorage(overrides = {}) {
  const calls = {
    createMultipartUpload: [],
    abortMultipartUpload: [],
    getUploadPartUrl: [],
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
    async getUploadPartUrl(args) {
      calls.getUploadPartUrl.push(args);
      if (overrides.getUploadPartUrl) return overrides.getUploadPartUrl(args);
      return `https://b2.example/upload/${args.key}/${args.partNumber}`;
    },
    async completeMultipartUpload() {},
    async deleteObject() {},
  };
}

function createInMemoryDbPool({ hookBeforeCommit } = {}) {
  const state = {
    nextFileId: 1,
    files: [],
    parts: [],
    clientEvents: [],
    releasedCount: 0,
    connectCalls: 0,
    simulateRaceOnFirstInitInsert: null,
    simulateErrorOnInitInsert: null,
    simulateStatusChangeBeforePartUpdate: null,
  };

  function runQuery(store, sql, params = []) {
    const normalized = sql.replace(/\s+/g, ' ').trim();

    if (normalized === 'BEGIN' || normalized === 'COMMIT' || normalized === 'ROLLBACK') {
      state.clientEvents.push(normalized);
      return { rows: [] };
    }

    if (normalized === 'SELECT pg_advisory_xact_lock($1)') {
      return { rows: [{ pg_advisory_xact_lock: '' }] };
    }

    if (normalized.includes('AS user_bytes') && normalized.includes('AS global_bytes')) {
      const [userId] = params;
      const active = store.files.filter((f) => ['uploading', 'completing', 'ready'].includes(f.status));
      const userBytes = active.filter((f) => f.owner_id === userId).reduce((sum, f) => sum + Number(f.size), 0);
      const globalBytes = active.reduce((sum, f) => sum + Number(f.size), 0);
      return { rows: [{ user_bytes: String(userBytes), global_bytes: String(globalBytes) }] };
    }

    // SELECT existing file by owner_id + idempotency_key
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

    // SELECT parts for idempotent lookup
    if (normalized.startsWith('SELECT part_number, size, md5, etag FROM parts WHERE file_id = $1 ORDER BY part_number ASC')) {
      const [fileId] = params;
      const rows = store.parts
        .filter((p) => p.file_id === fileId)
        .sort((a, b) => a.part_number - b.part_number)
        .map((p) => ({ part_number: p.part_number, size: p.size, md5: p.md5, etag: p.etag }));
      return { rows };
    }

    // INSERT INTO files
    if (normalized.startsWith('INSERT INTO files')) {
      if (state.simulateErrorOnInitInsert) {
        const err = state.simulateErrorOnInitInsert;
        state.simulateErrorOnInitInsert = null;
        throw err;
      }

      const [ownerId, name, size, mimeType, storageKey, uploadId, partSize, idempotencyKey, hours] = params;
      const duplicate = store.files.find(
        (f) => f.owner_id === ownerId && f.idempotency_key === idempotencyKey
      );
      if (duplicate) {
        const err = new Error('duplicate key value violates unique constraint');
        err.code = '23505';
        throw err;
      }

      if (state.simulateRaceOnFirstInitInsert) {
        const winning = state.simulateRaceOnFirstInitInsert;
        state.simulateRaceOnFirstInitInsert = null;
        // Commit the winning upload into the committed state
        const winnerId = state.nextFileId++;
        state.files.push({
          id: winnerId,
          owner_id: winning.owner_id,
          name: winning.name,
          size: winning.size,
          mime_type: winning.mime_type ?? 'application/octet-stream',
          storage_key: `winner-key-${winnerId}`,
          upload_id: `winner-upload-${winnerId}`,
          part_size: PART_SIZE_BYTES,
          status: winning.status ?? 'uploading',
          share_code: winning.share_code ?? null,
          idempotency_key: winning.idempotency_key,
          expires_at: '2026-12-30T00:00:00.000Z',
        });
        for (const p of winning.parts) {
          state.parts.push({
            file_id: winnerId,
            part_number: p.partNumber,
            size: p.size,
            md5: p.md5,
            etag: p.etag ?? null,
          });
        }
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

    // part-url file lookup
    if (normalized.startsWith('SELECT id, storage_key, upload_id, status FROM files WHERE id = $1 AND owner_id = $2')) {
      const [fileId, ownerId] = params;
      const found = store.files.find((f) => f.id === fileId && f.owner_id === ownerId);
      return {
        rows: found
          ? [{ id: found.id, storage_key: found.storage_key, upload_id: found.upload_id, status: found.status }]
          : [],
      };
    }

    // parts status check
    if (normalized.startsWith('SELECT status FROM files WHERE id = $1 AND owner_id = $2')) {
      const [fileId, ownerId] = params;
      const found = store.files.find((f) => f.id === fileId && f.owner_id === ownerId);
      return { rows: found ? [{ status: found.status }] : [] };
    }

    // single part lookup
    if (normalized.startsWith('SELECT part_number, size, md5 FROM parts WHERE file_id = $1 AND part_number = $2')) {
      const [fileId, partNumber] = params;
      const found = store.parts.find((p) => p.file_id === fileId && p.part_number === partNumber);
      return {
        rows: found ? [{ part_number: found.part_number, size: found.size, md5: found.md5 }] : [],
      };
    }

    // atomic UPDATE parts ... FROM files ...
    if (normalized.startsWith('UPDATE parts p SET etag = $1 FROM files f')) {
      const [etag, fileId, partNumber, ownerId] = params;
      if (state.simulateStatusChangeBeforePartUpdate) {
        const target = store.files.find((f) => f.id === fileId);
        if (target) target.status = state.simulateStatusChangeBeforePartUpdate;
        state.simulateStatusChangeBeforePartUpdate = null;
      }
      const file = store.files.find((f) => f.id === fileId && f.owner_id === ownerId && f.status === 'uploading');
      if (!file) return { rows: [] };
      const part = store.parts.find((p) => p.file_id === fileId && p.part_number === partNumber);
      if (!part) return { rows: [] };
      part.etag = etag;
      return {
        rows: [{
          file_id: part.file_id,
          part_number: part.part_number,
          size: part.size,
          md5: part.md5,
          etag: part.etag,
        }],
      };
    }

    throw new Error(`Unhandled SQL in fake pool: ${normalized}`);
  }

  const dbPool = {
    state,
    async query(sql, params) {
      return runQuery(state, sql, params);
    },
    async connect() {
      state.connectCalls += 1;
      let txStore = null;
      let released = false;

      return {
        async query(sql, params) {
          const normalized = sql.replace(/\s+/g, ' ').trim();
          if (normalized === 'BEGIN') {
            txStore = {
              files: state.files.map((f) => ({ ...f })),
              parts: state.parts.map((p) => ({ ...p })),
            };
            return runQuery(txStore, sql, params);
          }
          if (normalized === 'COMMIT') {
            if (hookBeforeCommit) await hookBeforeCommit();
            state.files = txStore.files;
            state.parts = txStore.parts;
            txStore = null;
            return runQuery(state, sql, params);
          }
          if (normalized === 'ROLLBACK') {
            txStore = null;
            return runQuery(state, sql, params);
          }
          return runQuery(txStore ?? state, sql, params);
        },
        release() {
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

describe('normalizePartMd5', () => {
  it('converts 32-char hex (lower and upper) to canonical 24-char base64', () => {
    const sample = 'hello world';
    const expected = md5Base64(sample);
    assert.equal(normalizePartMd5(md5Hex(sample)), expected);
    assert.equal(normalizePartMd5(md5Hex(sample).toUpperCase()), expected);
    assert.equal(normalizePartMd5(`  ${md5Hex(sample)}  `), expected);
  });

  it('accepts valid canonical 24-char base64 and preserves it', () => {
    const sample = md5Base64('test-chunk-data');
    assert.equal(normalizePartMd5(sample), sample);
    assert.equal(normalizePartMd5(` ${sample} `), sample);
  });

  it('rejects non-canonical padding/trailing bits, wrong length, and non-strings', () => {
    const canonical = md5Base64('test-chunk-data'); // ends with ==
    // Flip the unused lower 4 bits of char index 21 so Buffer.from(...).toString('base64') differs
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    const idx = chars.indexOf(canonical[21]);
    const nonCanonicalChar = chars[idx ^ 1];
    const nonCanonical = `${canonical.slice(0, 21)}${nonCanonicalChar}==`;
    assert.notEqual(Buffer.from(nonCanonical, 'base64').toString('base64'), nonCanonical);
    assert.equal(normalizePartMd5(nonCanonical), null);

    const invalid = [
      '',
      '   ',
      'd41d8cd98f00b204e9800998ecf8427', // 31 hex
      'd41d8cd98f00b204e9800998ecf8427ee', // 33 hex
      'g41d8cd98f00b204e9800998ecf8427e', // non-hex
      canonical.slice(0, 22), // missing ==
      canonical.slice(0, 23), // single =
      `${canonical}==`, // too long
      12345,
      null,
      undefined,
      {},
      [],
    ];

    for (const val of invalid) {
      assert.equal(normalizePartMd5(val), null, `Expected null for ${String(val)}`);
    }
  });
});

describe('validatePartsManifest', () => {
  it('validates constants match Phase 2 specs', () => {
    assert.equal(PART_SIZE_BYTES, 8 * 1024 * 1024);
    assert.equal(MAX_FILE_SIZE_BYTES, 500 * 1024 * 1024);
    assert.deepEqual([...ALLOWED_EXPIRY_HOURS], [1, 24, 168]);
  });

  it('accepts small 1-part file, exact 8 MiB, 20 MiB (8+8+4), and exact 500 MiB (63 parts)', () => {
    const small = validatePartsManifest(buildManifest(1024, PART_SIZE_BYTES, { useHex: true }), 1024);
    assert.ok(small.parts);
    assert.equal(small.parts.length, 1);
    assert.equal(small.parts[0].size, 1024);
    assert.equal(small.parts[0].md5.length, 24);

    const exact8 = validatePartsManifest(buildManifest(PART_SIZE_BYTES), PART_SIZE_BYTES);
    assert.ok(exact8.parts);
    assert.equal(exact8.parts.length, 1);
    assert.equal(exact8.parts[0].size, PART_SIZE_BYTES);

    const twentyMiB = 20 * 1024 * 1024;
    const multi = validatePartsManifest(buildManifest(twentyMiB), twentyMiB);
    assert.ok(multi.parts);
    assert.deepEqual(multi.parts.map((p) => p.size), [8 * 1024 * 1024, 8 * 1024 * 1024, 4 * 1024 * 1024]);

    const maxManifest = buildManifest(MAX_FILE_SIZE_BYTES);
    assert.equal(maxManifest.length, 63);
    const maxRes = validatePartsManifest(maxManifest, MAX_FILE_SIZE_BYTES);
    assert.ok(maxRes.parts);
    assert.equal(maxRes.parts.length, 63);
    assert.equal(maxRes.parts[61].size, PART_SIZE_BYTES);
    assert.equal(maxRes.parts[62].size, 4 * 1024 * 1024);
  });

  it('rejects wrong count, non-contiguous partNumber, wrong sizes, bad MD5, and non-objects', () => {
    const twentyMiB = 20 * 1024 * 1024;
    const valid = buildManifest(twentyMiB);

    assert.ok(validatePartsManifest('not-an-array', twentyMiB).error);
    assert.ok(validatePartsManifest(valid.slice(0, 2), twentyMiB).error);
    assert.ok(validatePartsManifest([...valid, { partNumber: 4, size: 1, md5: md5Base64('x') }], twentyMiB).error);

    const badOrder = [valid[0], { ...valid[1], partNumber: 3 }, { ...valid[2], partNumber: 2 }];
    assert.ok(validatePartsManifest(badOrder, twentyMiB).error);

    const badMiddleSize = [valid[0], { ...valid[1], size: PART_SIZE_BYTES - 1 }, valid[2]];
    assert.ok(validatePartsManifest(badMiddleSize, twentyMiB).error);

    const badFinalSize = [valid[0], valid[1], { ...valid[2], size: valid[2].size - 1 }];
    assert.ok(validatePartsManifest(badFinalSize, twentyMiB).error);

    const badMd5 = [valid[0], { ...valid[1], md5: 'invalid-md5' }, valid[2]];
    assert.ok(validatePartsManifest(badMd5, twentyMiB).error);

    const nonObj = [valid[0], null, valid[2]];
    assert.ok(validatePartsManifest(nonObj, twentyMiB).error);
  });
});

describe('POST /api/files/init, /part-url, and /parts routes', () => {
  let server;
  let baseUrl;

  afterEach(async () => {
    if (server) {
      await closeServer(server);
      server = null;
      baseUrl = null;
    }
  });

  it('initializes upload transactionally with canonical base64 MD5s and 8 MiB part_size', async () => {
    const dbPool = createInMemoryDbPool();
    const storage = createFakeStorage();
    ({ server, baseUrl } = await startServer(createFakeApp({ dbPool, storage })));

    const totalSize = 20 * 1024 * 1024;
    const hexManifest = buildManifest(totalSize, PART_SIZE_BYTES, { useHex: true });
    const b64Manifest = buildManifest(totalSize, PART_SIZE_BYTES, { useHex: false });

    const res = await fetch(`${baseUrl}/api/files/init`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'dir/sub\\video.mp4',
        size: totalSize,
        expiresInHours: 168,
        idempotencyKey: 'idem-init-1',
        parts: hexManifest,
      }),
    });

    assert.equal(res.status, 201);
    const data = await res.json();
    assert.equal(data.file.name, 'dir_sub_video.mp4');
    assert.equal(data.file.size, totalSize);
    assert.equal(data.file.mime_type, 'application/octet-stream');
    assert.equal(data.file.part_size, PART_SIZE_BYTES);
    assert.equal(data.file.status, 'uploading');
    assert.deepEqual(data.uploadedParts, []);
    assert.equal(data.parts.length, 3);
    assert.deepEqual(
      data.parts.map((p) => p.md5),
      b64Manifest.map((p) => p.md5)
    );
    assert.deepEqual(dbPool.state.clientEvents, ['BEGIN', 'COMMIT']);
    assert.equal(dbPool.state.releasedCount, 1);
    assert.equal(storage.calls.createMultipartUpload.length, 1);
    assert.equal(storage.calls.createMultipartUpload[0].contentType, 'application/octet-stream');
  });

  it('accepts expiresInHours 1, 24, 168 and rejects 72, non-8 MiB partSize, missing idempotencyKey, invalid parts', async () => {
    const dbPool = createInMemoryDbPool();
    const storage = createFakeStorage();
    ({ server, baseUrl } = await startServer(createFakeApp({ dbPool, storage })));

    const manifest = buildManifest(1024);

    for (const [idx, hours] of [1, 24, 168].entries()) {
      const res = await fetch(`${baseUrl}/api/files/init`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: `file-${hours}.bin`,
          size: 1024,
          partSize: PART_SIZE_BYTES,
          expiresInHours: hours,
          idempotencyKey: `idem-hours-${idx}`,
          parts: manifest,
        }),
      });
      assert.equal(res.status, 201, `Expected 201 for expiresInHours=${hours}`);
    }

    const badPayloads = [
      { name: 'a.bin', size: 1024, expiresInHours: 72, idempotencyKey: 'k1', parts: manifest },
      { name: 'a.bin', size: 1024, partSize: 5 * 1024 * 1024, idempotencyKey: 'k2', parts: manifest },
      { name: 'a.bin', size: 1024, expiresInHours: 24, parts: manifest },
      { name: 'a.bin', size: 1024, expiresInHours: 24, idempotencyKey: 'k3' },
      { name: 'a.bin', size: 1024, expiresInHours: 24, idempotencyKey: 'k4', parts: [] },
      { name: 'a.bin', size: 1024, mimeType: 'x'.repeat(256), idempotencyKey: 'k5', parts: manifest },
      { name: 'a.bin', size: 1024, mimeType: 'text/plain\r\nX-Injected: 1', idempotencyKey: 'k6', parts: manifest },
      { name: 'a.bin', size: 1024, mimeType: 'text/plain\x00', idempotencyKey: 'k7', parts: manifest },
    ];

    for (const body of badPayloads) {
      const res = await fetch(`${baseUrl}/api/files/init`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      assert.equal(res.status, 400, `Expected 400 for ${JSON.stringify(body)}`);
    }
  });

  it('returns 200 on duplicate init with matching manifest without creating another B2 upload, and 409 on mismatch', async () => {
    const dbPool = createInMemoryDbPool();
    const storage = createFakeStorage();
    ({ server, baseUrl } = await startServer(createFakeApp({ dbPool, storage })));

    const manifest = buildManifest(1024);
    const body = {
      name: 'doc.pdf',
      size: 1024,
      idempotencyKey: 'idem-dup-1',
      parts: manifest,
    };

    const first = await fetch(`${baseUrl}/api/files/init`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.equal(first.status, 201);
    const firstData = await first.json();
    // Simulate part 1 already uploaded
    dbPool.state.parts[0].etag = '"etag-1"';

    const dup = await fetch(`${baseUrl}/api/files/init`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.equal(dup.status, 200);
    const dupData = await dup.json();
    assert.equal(dupData.file.id, firstData.file.id);
    assert.equal(dupData.parts.length, 1);
    assert.equal(dupData.uploadedParts.length, 1);
    assert.equal(dupData.uploadedParts[0].etag, '"etag-1"');
    assert.equal(storage.calls.createMultipartUpload.length, 1);

    const mismatchName = await fetch(`${baseUrl}/api/files/init`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...body, name: 'other.pdf' }),
    });
    assert.equal(mismatchName.status, 409);

    const mismatchMd5 = await fetch(`${baseUrl}/api/files/init`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ...body,
        parts: [{ partNumber: 1, size: 1024, md5: md5Base64('different-content') }],
      }),
    });
    assert.equal(mismatchMd5.status, 409);
  });

  it('handles concurrent 23505 race: rolls back, releases client, aborts redundant B2 upload, returns 200 or 409', async () => {
    const dbPool = createInMemoryDbPool();
    const storage = createFakeStorage();
    ({ server, baseUrl } = await startServer(createFakeApp({ dbPool, storage })));

    const manifest = buildManifest(1024);

    // Matching race winner -> 200
    dbPool.state.simulateRaceOnFirstInitInsert = {
      owner_id: 1,
      name: 'race.bin',
      size: 1024,
      idempotency_key: 'idem-race-ok',
      parts: [{ partNumber: 1, size: 1024, md5: manifest[0].md5, etag: '"winner-etag"' }],
    };

    const resOk = await fetch(`${baseUrl}/api/files/init`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'race.bin',
        size: 1024,
        idempotencyKey: 'idem-race-ok',
        parts: manifest,
      }),
    });
    assert.equal(resOk.status, 200);
    const okData = await resOk.json();
    assert.equal(okData.file.name, 'race.bin');
    assert.equal(okData.uploadedParts[0].etag, '"winner-etag"');
    assert.equal(dbPool.state.releasedCount, 1);
    assert.equal(dbPool.state.clientEvents.includes('ROLLBACK'), true);
    assert.equal(storage.calls.abortMultipartUpload.length, 1);
    assert.equal(storage.calls.abortMultipartUpload[0].uploadId, 'upload-1');

    // Mismatched race winner -> 409
    dbPool.state.simulateRaceOnFirstInitInsert = {
      owner_id: 1,
      name: 'other.bin',
      size: 1024,
      idempotency_key: 'idem-race-conflict',
      parts: [{ partNumber: 1, size: 1024, md5: manifest[0].md5 }],
    };

    const resConflict = await fetch(`${baseUrl}/api/files/init`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'race.bin',
        size: 1024,
        idempotencyKey: 'idem-race-conflict',
        parts: manifest,
      }),
    });
    assert.equal(resConflict.status, 409);
    assert.equal(dbPool.state.releasedCount, 2);
    assert.equal(storage.calls.abortMultipartUpload.length, 2);
    assert.equal(storage.calls.abortMultipartUpload[1].uploadId, 'upload-2');
  });

  it('handles non-23505 DB error during init: rolls back, releases client, aborts B2 upload, returns 500', async () => {
    const dbPool = createInMemoryDbPool();
    const storage = createFakeStorage();
    ({ server, baseUrl } = await startServer(createFakeApp({ dbPool, storage })));

    dbPool.state.simulateErrorOnInitInsert = new Error('connection terminated unexpectedly');

    const res = await fetch(`${baseUrl}/api/files/init`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'fail.bin',
        size: 1024,
        idempotencyKey: 'idem-fail-500',
        parts: buildManifest(1024),
      }),
    });

    assert.equal(res.status, 500);
    assert.deepEqual(await res.json(), { error: 'Failed to initialize upload' });
    assert.equal(dbPool.state.clientEvents.includes('ROLLBACK'), true);
    assert.equal(dbPool.state.releasedCount, 1);
    assert.equal(storage.calls.abortMultipartUpload.length, 1);
  });

  it('part-url signs exact manifest Content-MD5 and Content-Length, enforces 404/409/400', async () => {
    const dbPool = createInMemoryDbPool();
    const storage = createFakeStorage();
    const manifest = buildManifest(10 * 1024 * 1024);

    // Seed file 1 owned by user 1 (uploading)
    dbPool.state.files.push({
      id: 1,
      owner_id: 1,
      name: 'big.bin',
      size: 10 * 1024 * 1024,
      mime_type: 'application/octet-stream',
      storage_key: 'storage-1',
      upload_id: 'upload-1',
      part_size: PART_SIZE_BYTES,
      status: 'uploading',
      share_code: null,
      idempotency_key: 'k1',
      expires_at: '2026-12-30T00:00:00.000Z',
    });
    for (const p of manifest) {
      dbPool.state.parts.push({ file_id: 1, part_number: p.partNumber, size: p.size, md5: p.md5, etag: null });
    }
    // Seed file 2 owned by user 2
    dbPool.state.files.push({
      id: 2,
      owner_id: 2,
      name: 'other.bin',
      size: 1024,
      mime_type: 'application/octet-stream',
      storage_key: 'storage-2',
      upload_id: 'upload-2',
      part_size: PART_SIZE_BYTES,
      status: 'uploading',
      share_code: null,
      idempotency_key: 'k2',
      expires_at: '2026-12-30T00:00:00.000Z',
    });
    // Seed file 3 owned by user 1 (ready)
    dbPool.state.files.push({
      id: 3,
      owner_id: 1,
      name: 'done.bin',
      size: 1024,
      mime_type: 'application/octet-stream',
      storage_key: 'storage-3',
      upload_id: 'upload-3',
      part_size: PART_SIZE_BYTES,
      status: 'ready',
      share_code: 'ABCDEFGH',
      idempotency_key: 'k3',
      expires_at: '2026-12-30T00:00:00.000Z',
    });

    ({ server, baseUrl } = await startServer(createFakeApp({ dbPool, storage, userId: 1 })));

    // Valid part 2 (trailing 2 MiB chunk)
    const okRes = await fetch(`${baseUrl}/api/files/1/part-url`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ partNumber: 2 }),
    });
    assert.equal(okRes.status, 200);
    const okData = await okRes.json();
    assert.equal(okData.partNumber, 2);
    assert.equal(okData.contentMd5, manifest[1].md5);
    assert.equal(okData.contentLength, manifest[1].size);
    assert.deepEqual(storage.calls.getUploadPartUrl[0], {
      key: 'storage-1',
      uploadId: 'upload-1',
      partNumber: 2,
      contentMd5: manifest[1].md5,
      contentLength: manifest[1].size,
    });

    // Wrong owner -> 404
    const wrongOwner = await fetch(`${baseUrl}/api/files/2/part-url`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ partNumber: 1 }),
    });
    assert.equal(wrongOwner.status, 404);

    // Non-uploading status -> 409
    const notUploading = await fetch(`${baseUrl}/api/files/3/part-url`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ partNumber: 1 }),
    });
    assert.equal(notUploading.status, 409);

    // Out of range part -> 400
    const outOfRange = await fetch(`${baseUrl}/api/files/1/part-url`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ partNumber: 3 }),
    });
    assert.equal(outOfRange.status, 400);
  });

  it('real getUploadPartUrl signs content-length;content-md5;host in X-Amz-SignedHeaders (offline)', async () => {
    const keys = ['B2_ENDPOINT', 'B2_ACCESS_KEY_ID', 'B2_SECRET_ACCESS_KEY', 'B2_BUCKET_NAME', 'B2_REGION'];
    const backup = Object.fromEntries(keys.map((k) => [k, process.env[k]]));

    process.env.B2_ENDPOINT = 'https://s3.us-west-004.backblazeb2.com';
    process.env.B2_ACCESS_KEY_ID = 'test-access-key-id';
    process.env.B2_SECRET_ACCESS_KEY = 'test-secret-access-key';
    process.env.B2_BUCKET_NAME = 'test-bucket';
    process.env.B2_REGION = 'us-west-004';

    try {
      const contentMd5 = md5Base64('offline-signing-check');
      const signedUrl = await realGetUploadPartUrl({
        key: 'test-key-1',
        uploadId: 'test-upload-1',
        partNumber: 1,
        contentMd5,
        contentLength: 8192,
      });

      const parsed = new URL(signedUrl);
      assert.equal(parsed.searchParams.get('X-Amz-SignedHeaders'), 'content-length;content-md5;host');
      assert.equal(parsed.searchParams.get('partNumber'), '1');
      assert.equal(parsed.searchParams.get('uploadId'), 'test-upload-1');
    } finally {
      for (const k of keys) {
        if (backup[k] === undefined) delete process.env[k];
        else process.env[k] = backup[k];
      }
    }
  });

  it('parts records etag without overwriting manifest size/md5 and rejects mismatch, wrong owner, and non-uploading statuses', async () => {
    const dbPool = createInMemoryDbPool();
    const storage = createFakeStorage();
    const manifest = buildManifest(2048);

    dbPool.state.files.push({
      id: 1,
      owner_id: 1,
      name: 'active.bin',
      size: 2048,
      mime_type: 'application/octet-stream',
      storage_key: 'storage-1',
      upload_id: 'upload-1',
      part_size: PART_SIZE_BYTES,
      status: 'uploading',
      share_code: null,
      idempotency_key: 'k1',
      expires_at: '2026-12-30T00:00:00.000Z',
    });
    dbPool.state.parts.push({
      file_id: 1,
      part_number: 1,
      size: manifest[0].size,
      md5: manifest[0].md5,
      etag: null,
    });
    // Wrong owner
    dbPool.state.files.push({
      id: 2,
      owner_id: 2,
      name: 'other.bin',
      size: 2048,
      mime_type: 'application/octet-stream',
      storage_key: 'storage-2',
      upload_id: 'upload-2',
      part_size: PART_SIZE_BYTES,
      status: 'uploading',
      share_code: null,
      idempotency_key: 'k2',
      expires_at: '2026-12-30T00:00:00.000Z',
    });

    const nonUploadingStatuses = ['ready', 'completing', 'cancelled', 'failed'];
    nonUploadingStatuses.forEach((status, idx) => {
      dbPool.state.files.push({
        id: 10 + idx,
        owner_id: 1,
        name: `${status}.bin`,
        size: 2048,
        mime_type: 'application/octet-stream',
        storage_key: `storage-${status}`,
        upload_id: `upload-${status}`,
        part_size: PART_SIZE_BYTES,
        status,
        share_code: null,
        idempotency_key: `k-${status}`,
        expires_at: '2026-12-30T00:00:00.000Z',
      });
    });

    ({ server, baseUrl } = await startServer(createFakeApp({ dbPool, storage, userId: 1 })));

    // Record etag with only partNumber + etag
    const okRes = await fetch(`${baseUrl}/api/files/1/parts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ partNumber: 1, etag: ' "etag-abc" ' }),
    });
    assert.equal(okRes.status, 200);
    const okData = await okRes.json();
    assert.deepEqual(okData.part, {
      file_id: 1,
      part_number: 1,
      size: manifest[0].size,
      md5: manifest[0].md5,
      etag: '"etag-abc"',
    });

    // Reject malformed etag containing whitespace or control chars -> 400
    for (const badEtag of ['"etag bad"', '"etag"\r\nX: 1', '"etag\t1"']) {
      const res = await fetch(`${baseUrl}/api/files/1/parts`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ partNumber: 1, etag: badEtag }),
      });
      assert.equal(res.status, 400, `Expected 400 for malformed etag ${JSON.stringify(badEtag)}`);
    }

    // Reject mismatched size -> 400
    const badSize = await fetch(`${baseUrl}/api/files/1/parts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ partNumber: 1, size: 1024, etag: '"etag-2"' }),
    });
    assert.equal(badSize.status, 400);

    // Reject mismatched md5 -> 400
    const badMd5 = await fetch(`${baseUrl}/api/files/1/parts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ partNumber: 1, md5: md5Base64('wrong'), etag: '"etag-2"' }),
    });
    assert.equal(badMd5.status, 400);

    // Ensure manifest size/md5/etag were not altered by rejected requests
    assert.equal(dbPool.state.parts[0].size, manifest[0].size);
    assert.equal(dbPool.state.parts[0].md5, manifest[0].md5);
    assert.equal(dbPool.state.parts[0].etag, '"etag-abc"');

    // Out of range partNumber -> 400
    const badPart = await fetch(`${baseUrl}/api/files/1/parts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ partNumber: 2, etag: '"etag-2"' }),
    });
    assert.equal(badPart.status, 400);

    // Wrong owner -> 404
    const wrongOwner = await fetch(`${baseUrl}/api/files/2/parts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ partNumber: 1, etag: '"etag-x"' }),
    });
    assert.equal(wrongOwner.status, 404);

    // Non-uploading statuses -> 409
    for (let idx = 0; idx < nonUploadingStatuses.length; idx++) {
      const res = await fetch(`${baseUrl}/api/files/${10 + idx}/parts`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ partNumber: 1, etag: '"etag-late"' }),
      });
      assert.equal(res.status, 409, `Expected 409 for status ${nonUploadingStatuses[idx]}`);
    }

    // Atomic guard race condition -> 409
    dbPool.state.simulateStatusChangeBeforePartUpdate = 'completing';
    const raceRes = await fetch(`${baseUrl}/api/files/1/parts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ partNumber: 1, etag: '"etag-race"' }),
    });
    assert.equal(raceRes.status, 409);
    assert.equal(dbPool.state.parts[0].etag, '"etag-abc"');
  });
});
