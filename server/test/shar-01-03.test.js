import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

import {
  SHARE_CODE_ALPHABET,
  SHARE_CODE_LENGTH,
  generateShareCode,
} from '../src/utils/shareCode.js';
import {
  SHARE_UNAVAILABLE_ERROR,
  createShareRouter,
} from '../src/api/share.js';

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

function createFakeDb(filesByCode = new Map(), { historyShouldThrow = false } = {}) {
  const queries = [];
  const historyInserts = [];

  return {
    queries,
    historyInserts,
    async query(sql, params = []) {
      queries.push({ sql, params });
      const normalized = sql.replace(/\s+/g, ' ').trim();

      if (normalized.startsWith('SELECT') && normalized.includes('FROM files WHERE share_code = $1')) {
        const code = params[0];
        const row = filesByCode.get(code);
        return { rows: row ? [row] : [] };
      }

      if (normalized.startsWith('INSERT INTO transfer_history')) {
        if (historyShouldThrow) {
          throw new Error('simulated transfer_history outage');
        }
        historyInserts.push({
          fileId: params[0],
          userId: params[1],
        });
        return { rows: [{ id: historyInserts.length }] };
      }

      throw new Error(`Unexpected SQL in test: ${normalized}`);
    },
  };
}

function createTestApp({ dbPool, storage, limiter = null, sessionUserId = null }) {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.session = sessionUserId !== null ? { userId: sessionUserId } : {};
    next();
  });
  app.use('/api/share', createShareRouter({ dbPool, storage, limiter }));
  return app;
}

describe('SHAR-01: generateShareCode', () => {
  it('exports the exact 31-character unambiguous alphabet and default length 8', () => {
    assert.equal(SHARE_CODE_ALPHABET, '23456789ABCDEFGHJKMNPQRSTUVWXYZ');
    assert.equal(SHARE_CODE_ALPHABET.length, 31);
    assert.equal(SHARE_CODE_LENGTH, 8);
    assert.equal(/[01ILO]/.test(SHARE_CODE_ALPHABET), false);
  });

  it('generates 500 8-char unambiguous uppercase codes with high uniqueness', () => {
    const allowedRe = new RegExp(`^[${SHARE_CODE_ALPHABET}]{8}$`);
    const seen = new Set();

    for (let i = 0; i < 500; i++) {
      const code = generateShareCode();
      assert.equal(code.length, 8);
      assert.match(code, allowedRe);
      assert.equal(/[01ILO]/.test(code), false);
      assert.equal(code, code.toUpperCase());
      seen.add(code);
    }

    assert.ok(seen.size >= 495, `Expected >= 495 unique codes out of 500, got ${seen.size}`);
  });

  it('supports custom lengths', () => {
    const allowedRe = new RegExp(`^[${SHARE_CODE_ALPHABET}]+$`);
    const shortCode = generateShareCode(4);
    const longCode = generateShareCode(12);

    assert.equal(shortCode.length, 4);
    assert.match(shortCode, allowedRe);
    assert.equal(longCode.length, 12);
    assert.match(longCode, allowedRe);
  });
});

describe('SHAR-02: valid share lookup and presigned download', () => {
  const servers = [];

  afterEach(async () => {
    while (servers.length > 0) {
      await closeServer(servers.pop());
    }
  });

  it('returns public metadata without internal fields for lowercase/padded valid code', async () => {
    const futureExpiry = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const files = new Map([
      [
        'ABCD2345',
        {
          id: 42,
          owner_id: 7,
          storage_key: 'secret-storage-key',
          upload_id: 'secret-upload-id',
          name: 'report.pdf',
          size: '1048576',
          mime_type: 'application/pdf',
          status: 'ready',
          expires_at: futureExpiry,
        },
      ],
    ]);
    const dbPool = createFakeDb(files);
    const storageCalls = [];
    const storage = {
      async getDownloadUrl(args) {
        storageCalls.push(args);
        return 'https://b2.example/signed-url';
      },
    };

    const app = createTestApp({ dbPool, storage });
    const { server, baseUrl } = await startServer(app);
    servers.push(server);

    const encoded = encodeURIComponent('  abcd2345  ');
    const res = await fetch(`${baseUrl}/api/share/${encoded}`);
    const body = await res.json();

    assert.equal(res.status, 200);
    assert.deepEqual(body, {
      file: {
        name: 'report.pdf',
        size: '1048576',
        mime_type: 'application/pdf',
        expires_at: futureExpiry,
      },
    });
    assert.equal('id' in body.file, false);
    assert.equal('owner_id' in body.file, false);
    assert.equal('storage_key' in body.file, false);
    assert.equal('upload_id' in body.file, false);
    assert.equal(storageCalls.length, 0);
  });

  it('signs download URL (300s), returns ~5 min expiry, and logs anonymous and authenticated history', async () => {
    const futureExpiry = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const files = new Map([
      [
        'WXYZ6789',
        {
          id: 99,
          owner_id: 3,
          storage_key: 'objects/wxyz-key',
          upload_id: 'upload-123',
          name: 'archive.zip',
          size: '2048',
          mime_type: 'application/zip',
          status: 'ready',
          expires_at: futureExpiry,
        },
      ],
    ]);

    // Anonymous download
    const anonDb = createFakeDb(files);
    const anonStorageCalls = [];
    const anonStorage = {
      async getDownloadUrl(args) {
        anonStorageCalls.push(args);
        return 'https://b2.example/signed-download-anon';
      },
    };
    const anonApp = createTestApp({ dbPool: anonDb, storage: anonStorage, sessionUserId: null });
    const anonSrv = await startServer(anonApp);
    servers.push(anonSrv.server);

    const beforeMs = Date.now();
    const anonRes = await fetch(`${anonSrv.baseUrl}/api/share/wxyz6789/download`, {
      method: 'POST',
    });
    const afterMs = Date.now();
    const anonBody = await anonRes.json();

    assert.equal(anonRes.status, 200);
    assert.equal(anonBody.url, 'https://b2.example/signed-download-anon');
    assert.equal(anonBody.name, 'archive.zip');
    assert.equal(anonBody.size, '2048');
    assert.equal('storage_key' in anonBody, false);
    assert.equal('upload_id' in anonBody, false);

    const expMs = new Date(anonBody.expiresAt).getTime();
    assert.ok(expMs >= beforeMs + 5 * 60 * 1000 - 1000, 'expiresAt should be ~5 min ahead');
    assert.ok(expMs <= afterMs + 5 * 60 * 1000 + 1000, 'expiresAt should be ~5 min ahead');

    assert.deepEqual(anonStorageCalls, [
      {
        key: 'objects/wxyz-key',
        filename: 'archive.zip',
        expiresIn: 300,
      },
    ]);
    assert.deepEqual(anonDb.historyInserts, [{ fileId: 99, userId: null }]);

    // Authenticated download
    const authDb = createFakeDb(files);
    const authStorage = {
      async getDownloadUrl() {
        return 'https://b2.example/signed-download-auth';
      },
    };
    const authApp = createTestApp({ dbPool: authDb, storage: authStorage, sessionUserId: 15 });
    const authSrv = await startServer(authApp);
    servers.push(authSrv.server);

    const authRes = await fetch(`${authSrv.baseUrl}/api/share/WXYZ6789/download`, {
      method: 'POST',
    });
    const authBody = await authRes.json();

    assert.equal(authRes.status, 200);
    assert.equal(authBody.url, 'https://b2.example/signed-download-auth');
    assert.deepEqual(authDb.historyInserts, [{ fileId: 99, userId: 15 }]);
  });

  it('still returns 200 when transfer_history insert throws transiently', async () => {
    const futureExpiry = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const files = new Map([
      [
        'QRST2345',
        {
          id: 55,
          name: 'notes.txt',
          size: '128',
          storage_key: 'objects/notes-key',
          status: 'ready',
          expires_at: futureExpiry,
        },
      ],
    ]);
    const dbPool = createFakeDb(files, { historyShouldThrow: true });
    const storage = {
      async getDownloadUrl() {
        return 'https://b2.example/signed-resilient';
      },
    };

    const app = createTestApp({ dbPool, storage });
    const { server, baseUrl } = await startServer(app);
    servers.push(server);

    const res = await fetch(`${baseUrl}/api/share/QRST2345/download`, {
      method: 'POST',
    });
    const body = await res.json();

    assert.equal(res.status, 200);
    assert.equal(body.url, 'https://b2.example/signed-resilient');
    assert.equal(body.name, 'notes.txt');
    assert.equal(body.size, '128');
    assert.equal(dbPool.historyInserts.length, 0);
  });
});

describe('SHAR-03: uniform 404 responses and rate limiting', () => {
  const servers = [];

  afterEach(async () => {
    while (servers.length > 0) {
      await closeServer(servers.pop());
    }
  });

  it('returns identical 404 JSON for unknown, wrong-length, expired, revoked, uploading, cancelled, and failed codes without signing or logging', async () => {
    const future = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const past = new Date(Date.now() - 60 * 1000).toISOString();

    const files = new Map([
      ['EXPD2345', { id: 1, name: 'a', size: '10', mime_type: 'text/plain', storage_key: 'k1', status: 'expired', expires_at: future }],
      ['PAST2345', { id: 2, name: 'b', size: '10', mime_type: 'text/plain', storage_key: 'k2', status: 'ready', expires_at: past }],
      ['NULL2345', { id: 3, name: 'c', size: '10', mime_type: 'text/plain', storage_key: 'k3', status: 'ready', expires_at: null }],
      ['RVKD2345', { id: 4, name: 'd', size: '10', mime_type: 'text/plain', storage_key: 'k4', status: 'revoked', expires_at: future }],
      ['UPLD2345', { id: 5, name: 'e', size: '10', mime_type: 'text/plain', storage_key: 'k5', status: 'uploading', expires_at: future }],
      ['CNCL2345', { id: 6, name: 'f', size: '10', mime_type: 'text/plain', storage_key: 'k6', status: 'cancelled', expires_at: future }],
      ['FAIL2345', { id: 7, name: 'g', size: '10', mime_type: 'text/plain', storage_key: 'k7', status: 'failed', expires_at: future }],
    ]);

    const dbPool = createFakeDb(files);
    const storageCalls = [];
    const storage = {
      async getDownloadUrl(args) {
        storageCalls.push(args);
        return 'https://b2.example/should-not-be-called';
      },
    };

    const app = createTestApp({ dbPool, storage });
    const { server, baseUrl } = await startServer(app);
    servers.push(server);

    const wrongLengthCases = ['ABC', 'ABCD23456', encodeURIComponent('   ')];
    for (const code of wrongLengthCases) {
      const queriesBefore = dbPool.queries.length;

      const getRes = await fetch(`${baseUrl}/api/share/${code}`);
      assert.equal(getRes.status, 404, `GET wrong-length ${code}`);
      assert.deepEqual(await getRes.json(), { error: SHARE_UNAVAILABLE_ERROR });

      const postRes = await fetch(`${baseUrl}/api/share/${code}/download`, { method: 'POST' });
      assert.equal(postRes.status, 404, `POST wrong-length ${code}`);
      assert.deepEqual(await postRes.json(), { error: SHARE_UNAVAILABLE_ERROR });

      assert.equal(dbPool.queries.length, queriesBefore, `Expected no DB hit for wrong-length code ${code}`);
    }

    const dbCheckedCases = [
      'UNKN2345',
      'EXPD2345',
      'PAST2345',
      'NULL2345',
      'RVKD2345',
      'UPLD2345',
      'CNCL2345',
      'FAIL2345',
    ];

    for (const code of dbCheckedCases) {
      const getRes = await fetch(`${baseUrl}/api/share/${code}`);
      assert.equal(getRes.status, 404, `GET ${code}`);
      assert.deepEqual(await getRes.json(), { error: SHARE_UNAVAILABLE_ERROR });

      const postRes = await fetch(`${baseUrl}/api/share/${code}/download`, { method: 'POST' });
      assert.equal(postRes.status, 404, `POST ${code}`);
      assert.deepEqual(await postRes.json(), { error: SHARE_UNAVAILABLE_ERROR });
    }

    assert.equal(storageCalls.length, 0);
    assert.equal(dbPool.historyInserts.length, 0);
  });

  it('rate-limits share router lookups to 10 requests per IP and returns 429 JSON on the 11th', async () => {
    const dbPool = createFakeDb(new Map());
    const storage = {
      async getDownloadUrl() {
        return 'https://b2.example/unused';
      },
    };

    const app = express();
    app.use('/api/share', createShareRouter({ dbPool, storage }));
    const { server, baseUrl } = await startServer(app);
    servers.push(server);

    for (let i = 1; i <= 10; i++) {
      const res = await fetch(`${baseUrl}/api/share/UNKN2345`);
      assert.equal(res.status, 404, `Request ${i} should pass limiter and return 404`);
    }

    const limitedRes = await fetch(`${baseUrl}/api/share/UNKN2345`);
    assert.equal(limitedRes.status, 429);
    assert.deepEqual(await limitedRes.json(), {
      error: 'Too many code lookups. Try again in a minute.',
    });
  });
});
