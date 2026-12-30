import { describe, it, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import session from 'express-session';

import { createAuthRouter } from '../src/api/auth.js';
import { createFilesRouter } from '../src/api/files.js';
import { createShareRouter, SHARE_UNAVAILABLE_ERROR } from '../src/api/share.js';
import { createHistoryRouter } from '../src/api/history.js';
import { runCleanup } from '../src/services/cleanup.js';
import { PART_SIZE_BYTES } from '../src/utils/validation.js';

const SHARE_CODE_RE = /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{8}$/;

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

function sha256Hex(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function md5Base64(buffer) {
  return crypto.createHash('md5').update(buffer).digest('base64');
}

function md5Hex(buffer) {
  return crypto.createHash('md5').update(buffer).digest('hex');
}

function buildManifest(buffer, partSize = PART_SIZE_BYTES) {
  const parts = [];
  const count = Math.ceil(buffer.length / partSize);
  for (let i = 0; i < count; i++) {
    const start = i * partSize;
    const end = Math.min(buffer.length, start + partSize);
    const slice = buffer.subarray(start, end);
    parts.push({
      partNumber: i + 1,
      size: slice.length,
      md5: md5Base64(slice),
      slice,
    });
  }
  return parts;
}

function createCookieClient(baseUrl) {
  let cookieHeader = '';

  async function request(path, options = {}) {
    const headers = new Headers(options.headers || {});
    if (cookieHeader && !headers.has('cookie')) {
      headers.set('cookie', cookieHeader);
    }
    const res = await fetch(`${baseUrl}${path}`, { ...options, headers });
    const setCookies = typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : (res.headers.get('set-cookie') ? [res.headers.get('set-cookie')] : []);
    if (setCookies.length > 0) {
      cookieHeader = setCookies.map((c) => c.split(';')[0]).join('; ');
    }
    return res;
  }

  return {
    request,
    async json(path, { method = 'GET', body } = {}) {
      const headers = body !== undefined ? { 'content-type': 'application/json' } : {};
      const res = await request(path, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      const data = text ? JSON.parse(text) : null;
      return { status: res.status, ok: res.ok, data, headers: res.headers };
    },
    getCookie() {
      return cookieHeader;
    },
  };
}

function createUniqueViolation(message = 'duplicate key value violates unique constraint') {
  const err = new Error(message);
  err.code = '23505';
  return err;
}

/**
 * In-memory relational database implementing the SQL statements used by
 * auth, files, share, history, and cleanup services.
 */
function createInMemoryDb() {
  const state = {
    nextUserId: 1,
    nextFileId: 1,
    nextHistoryId: 1,
    users: [],
    files: [],
    parts: [],
    history: [],
  };

  let lockChain = Promise.resolve();

  function snapshot() {
    return {
      nextUserId: state.nextUserId,
      nextFileId: state.nextFileId,
      nextHistoryId: state.nextHistoryId,
      users: state.users.map((r) => ({ ...r })),
      files: state.files.map((r) => ({ ...r })),
      parts: state.parts.map((r) => ({ ...r })),
      history: state.history.map((r) => ({ ...r })),
    };
  }

  function restore(snap) {
    state.nextUserId = snap.nextUserId;
    state.nextFileId = snap.nextFileId;
    state.nextHistoryId = snap.nextHistoryId;
    state.users = snap.users;
    state.files = snap.files;
    state.parts = snap.parts;
    state.history = snap.history;
  }

  function pick(row, fields) {
    const out = {};
    for (const f of fields) {
      out[f] = row[f] ?? null;
    }
    return out;
  }

  async function executeQuery(sql, params = []) {
    const norm = sql.replace(/\s+/g, ' ').trim();

    // --- Auth queries ---
    if (norm === 'SELECT id FROM users WHERE email = $1') {
      const user = state.users.find((u) => u.email === params[0]);
      return { rows: user ? [{ id: user.id }] : [] };
    }

    if (norm.startsWith('INSERT INTO users (email, password_hash) VALUES ($1, $2)')) {
      if (state.users.some((u) => u.email === params[0])) {
        throw createUniqueViolation('users_email_key');
      }
      const row = {
        id: state.nextUserId++,
        email: params[0],
        password_hash: params[1],
        created_at: new Date().toISOString(),
      };
      state.users.push(row);
      return { rows: [pick(row, ['id', 'email', 'created_at'])] };
    }

    if (norm === 'SELECT id, email, password_hash FROM users WHERE email = $1') {
      const user = state.users.find((u) => u.email === params[0]);
      return { rows: user ? [pick(user, ['id', 'email', 'password_hash'])] : [] };
    }

    if (norm === 'SELECT id, email, created_at FROM users WHERE id = $1') {
      const user = state.users.find((u) => u.id === Number(params[0]));
      return { rows: user ? [pick(user, ['id', 'email', 'created_at'])] : [] };
    }

    // --- Quota SUM query ---
    if (norm.includes('AS user_bytes') && norm.includes('AS global_bytes')) {
      const userId = Number(params[0]);
      let userBytes = 0;
      let globalBytes = 0;
      for (const f of state.files) {
        if (f.status === 'uploading' || f.status === 'completing' || f.status === 'ready') {
          const sz = Number(f.size);
          globalBytes += sz;
          if (f.owner_id === userId) {
            userBytes += sz;
          }
        }
      }
      return { rows: [{ user_bytes: String(userBytes), global_bytes: String(globalBytes) }] };
    }

    // --- Idempotency lookup ---
    if (norm.includes('FROM files WHERE owner_id = $1 AND idempotency_key = $2')) {
      const ownerId = Number(params[0]);
      const key = params[1];
      const file = state.files.find((f) => f.owner_id === ownerId && f.idempotency_key === key);
      return {
        rows: file
          ? [pick(file, ['id', 'name', 'size', 'mime_type', 'part_size', 'status', 'share_code', 'expires_at'])]
          : [],
      };
    }

    // --- Insert file ---
    if (norm.startsWith('INSERT INTO files')) {
      const [ownerId, name, size, mimeType, storageKey, uploadId, partSize, idempotencyKey, hours] = params;
      if (state.files.some((f) => f.owner_id === Number(ownerId) && f.idempotency_key === idempotencyKey)) {
        throw createUniqueViolation('files_owner_id_idempotency_key_key');
      }
      if (state.files.some((f) => f.storage_key === storageKey)) {
        throw createUniqueViolation('files_storage_key_key');
      }
      const now = Date.now();
      const row = {
        id: state.nextFileId++,
        owner_id: Number(ownerId),
        name,
        size: String(size),
        mime_type: mimeType,
        storage_key: storageKey,
        upload_id: uploadId,
        part_size: Number(partSize),
        status: 'uploading',
        share_code: null,
        expires_at: new Date(now + Number(hours) * 3600 * 1000).toISOString(),
        storage_deleted_at: null,
        idempotency_key: idempotencyKey,
        created_at: new Date(now).toISOString(),
      };
      state.files.push(row);
      return {
        rows: [pick(row, ['id', 'name', 'size', 'mime_type', 'part_size', 'status', 'share_code', 'expires_at'])],
      };
    }

    // --- Insert parts ---
    if (norm.startsWith('INSERT INTO parts (file_id, part_number, size, md5, etag)')) {
      const inserted = [];
      for (let i = 0; i < params.length; i += 4) {
        const part = {
          file_id: Number(params[i]),
          part_number: Number(params[i + 1]),
          size: Number(params[i + 2]),
          md5: params[i + 3],
          etag: null,
        };
        const existingIdx = state.parts.findIndex(
          (p) => p.file_id === part.file_id && p.part_number === part.part_number
        );
        if (existingIdx !== -1) {
          throw createUniqueViolation('parts_pkey');
        }
        state.parts.push(part);
        inserted.push(pick(part, ['part_number', 'size', 'md5', 'etag']));
      }
      return { rows: inserted };
    }

    // --- Select parts for file ---
    if (norm.includes('FROM parts WHERE file_id = $1 AND part_number = $2')) {
      const fileId = Number(params[0]);
      const partNum = Number(params[1]);
      const part = state.parts.find((p) => p.file_id === fileId && p.part_number === partNum);
      return { rows: part ? [pick(part, ['part_number', 'size', 'md5'])] : [] };
    }

    if (norm.includes('FROM parts WHERE file_id = $1 ORDER BY part_number ASC')) {
      const fileId = Number(params[0]);
      const includeMd5 = norm.includes('md5');
      const rows = state.parts
        .filter((p) => p.file_id === fileId)
        .sort((a, b) => a.part_number - b.part_number)
        .map((p) => pick(p, includeMd5 ? ['part_number', 'size', 'md5', 'etag'] : ['part_number', 'size', 'etag']));
      return { rows };
    }

    // --- Update part etag ---
    if (norm.startsWith('UPDATE parts p SET etag = $1 FROM files f')) {
      const [etag, fileIdRaw, partNumRaw, ownerIdRaw] = params;
      const fileId = Number(fileIdRaw);
      const partNum = Number(partNumRaw);
      const ownerId = Number(ownerIdRaw);
      const file = state.files.find((f) => f.id === fileId && f.owner_id === ownerId && f.status === 'uploading');
      if (!file) return { rows: [] };
      const part = state.parts.find((p) => p.file_id === fileId && p.part_number === partNum);
      if (!part) return { rows: [] };
      part.etag = etag;
      const fields = norm.includes('p.file_id')
        ? ['file_id', 'part_number', 'size', 'md5', 'etag']
        : ['part_number', 'size', 'md5', 'etag'];
      return { rows: [pick(part, fields)] };
    }

    // --- Share lookup by share_code ---
    if (norm.includes('FROM files WHERE share_code = $1')) {
      const code = params[0];
      const file = state.files.find((f) => f.share_code === code);
      if (!file) return { rows: [] };
      const fields = norm.includes('storage_key')
        ? ['id', 'name', 'size', 'storage_key', 'status', 'expires_at']
        : ['id', 'name', 'size', 'mime_type', 'status', 'expires_at'];
      return { rows: [pick(file, fields)] };
    }

    // --- List user files ---
    if (norm.startsWith('SELECT id, name, size, mime_type, status, share_code, expires_at, created_at FROM files WHERE owner_id = $1')) {
      const ownerId = Number(params[0]);
      const rows = state.files
        .filter((f) => f.owner_id === ownerId)
        .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
        .map((f) => pick(f, ['id', 'name', 'size', 'mime_type', 'status', 'share_code', 'expires_at', 'created_at']));
      return { rows };
    }

    // --- Single file lookup by id + owner_id ---
    if (norm.startsWith('SELECT ') && norm.includes('FROM files WHERE id = $1 AND owner_id = $2')) {
      const fileId = Number(params[0]);
      const ownerId = Number(params[1]);
      const file = state.files.find((f) => f.id === fileId && f.owner_id === ownerId);
      if (!file) return { rows: [] };
      const selectPart = norm.slice('SELECT '.length, norm.indexOf(' FROM files'));
      const fields = selectPart.split(',').map((s) => s.trim());
      return { rows: [pick(file, fields)] };
    }

    // --- File status transitions ---
    if (norm.startsWith("UPDATE files SET status = 'completing' WHERE id = $1 AND owner_id = $2 AND status = 'uploading'")) {
      const file = state.files.find((f) => f.id === Number(params[0]) && f.owner_id === Number(params[1]) && f.status === 'uploading');
      if (!file) return { rows: [] };
      file.status = 'completing';
      return {
        rows: [pick(file, ['id', 'name', 'size', 'mime_type', 'storage_key', 'upload_id', 'part_size', 'status', 'share_code', 'expires_at'])],
      };
    }

    if (norm.startsWith("UPDATE files SET status = 'failed' WHERE id = $1 AND owner_id = $2 AND status = 'completing'")) {
      const file = state.files.find((f) => f.id === Number(params[0]) && f.owner_id === Number(params[1]) && f.status === 'completing');
      if (!file) return { rows: [] };
      file.status = 'failed';
      return { rows: [{ id: file.id }] };
    }

    if (norm.startsWith("UPDATE files SET status = 'ready', share_code = COALESCE(share_code, $1) WHERE id = $2 AND owner_id = $3 AND status = 'completing'")) {
      const [candidateCode, fileIdRaw, ownerIdRaw] = params;
      const file = state.files.find((f) => f.id === Number(fileIdRaw) && f.owner_id === Number(ownerIdRaw) && f.status === 'completing');
      if (!file) return { rows: [] };
      const nextCode = file.share_code ?? candidateCode;
      if (state.files.some((f) => f.id !== file.id && f.share_code === nextCode)) {
        throw createUniqueViolation('files_share_code_key');
      }
      file.status = 'ready';
      file.share_code = nextCode;
      return {
        rows: [pick(file, ['id', 'name', 'size', 'mime_type', 'part_size', 'status', 'share_code', 'expires_at'])],
      };
    }

    if (norm.startsWith("UPDATE files SET status = 'cancelled' WHERE id = $1 AND owner_id = $2 AND status = 'uploading'")) {
      const file = state.files.find((f) => f.id === Number(params[0]) && f.owner_id === Number(params[1]) && f.status === 'uploading');
      if (!file) return { rows: [] };
      file.status = 'cancelled';
      return {
        rows: [pick(file, ['id', 'name', 'size', 'mime_type', 'part_size', 'status', 'share_code', 'expires_at'])],
      };
    }

    if (norm.startsWith("UPDATE files SET status = 'uploading' WHERE id = $1 AND owner_id = $2 AND status = 'cancelled'")) {
      const file = state.files.find((f) => f.id === Number(params[0]) && f.owner_id === Number(params[1]) && f.status === 'cancelled');
      if (!file) return { rows: [] };
      file.status = 'uploading';
      return { rows: [{ id: file.id }] };
    }

    if (norm.startsWith("UPDATE files SET status = 'revoked' WHERE id = $1 AND owner_id = $2 AND status = 'ready'")) {
      const file = state.files.find((f) => f.id === Number(params[0]) && f.owner_id === Number(params[1]) && f.status === 'ready');
      if (!file) return { rows: [] };
      file.status = 'revoked';
      return {
        rows: [pick(file, ['id', 'name', 'size', 'mime_type', 'part_size', 'status', 'share_code', 'expires_at'])],
      };
    }

    // --- Delete file (ON DELETE CASCADE parts, ON DELETE SET NULL transfer_history.file_id) ---
    if (norm === 'DELETE FROM files WHERE id = $1 AND owner_id = $2 AND status = $3 RETURNING id') {
      const [fileIdRaw, ownerIdRaw, expectedStatus] = params;
      const idx = state.files.findIndex(
        (f) => f.id === Number(fileIdRaw) && f.owner_id === Number(ownerIdRaw) && f.status === expectedStatus
      );
      if (idx === -1) return { rows: [] };
      const [removed] = state.files.splice(idx, 1);
      state.parts = state.parts.filter((p) => p.file_id !== removed.id);
      for (const h of state.history) {
        if (h.file_id === removed.id) {
          h.file_id = null;
        }
      }
      return { rows: [{ id: removed.id }] };
    }

    // --- Transfer history insert ---
    if (norm.startsWith('INSERT INTO transfer_history')) {
      const match = norm.match(/VALUES \(\$1, \$2, '([^']+)', '([^']+)'\)/);
      if (!match) {
        throw new Error(`Unsupported transfer_history INSERT: ${norm}`);
      }
      const row = {
        id: state.nextHistoryId++,
        file_id: params[0] === null ? null : Number(params[0]),
        user_id: params[1] === null ? null : Number(params[1]),
        type: match[1],
        result: match[2],
        created_at: new Date().toISOString(),
      };
      state.history.push(row);
      return { rows: [{ id: row.id }] };
    }

    // --- Transfer history list ---
    if (norm.includes('FROM transfer_history th LEFT JOIN files f ON f.id = th.file_id')) {
      const userId = Number(params[0]);
      const limit = Number(params[1] || 50);
      const joined = state.history
        .map((th) => {
          const f = th.file_id !== null ? state.files.find((row) => row.id === th.file_id) : null;
          return { th, f };
        })
        .filter(({ th, f }) => (f && f.owner_id === userId) || (th.file_id === null && th.user_id === userId))
        .sort((a, b) => {
          const tDiff = new Date(b.th.created_at).getTime() - new Date(a.th.created_at).getTime();
          return tDiff !== 0 ? tDiff : b.th.id - a.th.id;
        })
        .slice(0, limit)
        .map(({ th, f }) => ({
          id: th.id,
          file_id: th.file_id,
          user_id: th.user_id,
          type: th.type,
          result: th.result,
          created_at: th.created_at,
          file_name: f ? f.name : null,
          file_size: f ? f.size : null,
          file_status: f ? f.status : null,
          share_code: f ? f.share_code : null,
        }));
      return { rows: joined };
    }

    // --- Cleanup queries ---
    if (norm.includes("WHERE status = 'uploading' AND created_at < NOW() - $1 * interval '1 hour'")) {
      const cutoffMs = Date.now() - Number(params[0]) * 3600 * 1000;
      const rows = state.files
        .filter((f) => f.status === 'uploading' && new Date(f.created_at).getTime() < cutoffMs)
        .map((f) => pick(f, ['id', 'owner_id', 'storage_key', 'upload_id']));
      return { rows };
    }

    if (norm.startsWith("UPDATE files SET status = 'failed' WHERE id = $1 AND status = 'uploading' RETURNING id")) {
      const file = state.files.find((f) => f.id === Number(params[0]) && f.status === 'uploading');
      if (!file) return { rows: [] };
      file.status = 'failed';
      return { rows: [{ id: file.id }] };
    }

    if (norm.startsWith("UPDATE files SET status = 'expired' WHERE status = 'ready' AND expires_at IS NOT NULL AND expires_at <= NOW()")) {
      const now = Date.now();
      const updated = [];
      for (const f of state.files) {
        if (f.status === 'ready' && f.expires_at !== null && new Date(f.expires_at).getTime() <= now) {
          f.status = 'expired';
          updated.push({ id: f.id });
        }
      }
      return { rows: updated };
    }

    if (norm.includes("WHERE status IN ('expired', 'revoked') AND storage_deleted_at IS NULL")) {
      const rows = state.files
        .filter((f) => (f.status === 'expired' || f.status === 'revoked') && f.storage_deleted_at === null)
        .map((f) => pick(f, ['id', 'storage_key']));
      return { rows };
    }

    if (norm === 'UPDATE files SET storage_deleted_at = NOW() WHERE id = $1') {
      const file = state.files.find((f) => f.id === Number(params[0]));
      if (file) {
        file.storage_deleted_at = new Date().toISOString();
      }
      return { rows: [] };
    }

    throw new Error(`Unhandled SQL in integration test DB: ${norm}`);
  }

  return {
    state,
    query: executeQuery,
    async connect() {
      let inTx = false;
      let snap = null;
      let releaseLock = null;

      return {
        async query(sql, params = []) {
          const norm = sql.replace(/\s+/g, ' ').trim();

          if (norm === 'BEGIN') {
            inTx = true;
            snap = snapshot();
            return { rows: [] };
          }

          if (norm.startsWith('SELECT pg_advisory_xact_lock(')) {
            const prev = lockChain;
            let unlock;
            lockChain = new Promise((resolve) => {
              unlock = resolve;
            });
            await prev;
            releaseLock = unlock;
            // Refresh snapshot after acquiring lock so rollback reflects pre-lock commits cleanly
            snap = snapshot();
            return { rows: [{ pg_advisory_xact_lock: '' }] };
          }

          if (norm === 'COMMIT') {
            inTx = false;
            snap = null;
            if (releaseLock) {
              const fn = releaseLock;
              releaseLock = null;
              fn();
            }
            return { rows: [] };
          }

          if (norm === 'ROLLBACK') {
            if (inTx && snap) {
              restore(snap);
            }
            inTx = false;
            snap = null;
            if (releaseLock) {
              const fn = releaseLock;
              releaseLock = null;
              fn();
            }
            return { rows: [] };
          }

          return executeQuery(sql, params);
        },
        release() {
          if (inTx && snap) {
            restore(snap);
          }
          inTx = false;
          snap = null;
          if (releaseLock) {
            const fn = releaseLock;
            releaseLock = null;
            fn();
          }
        },
      };
    },
  };
}

/**
 * In-memory S3/B2 storage simulator mounted on the test Express server.
 */
function createB2Simulator(baseUrlRef) {
  const uploads = new Map(); // `${key}::${uploadId}` -> { key, uploadId, contentType, parts: Map }
  const presignedPuts = new Map(); // token -> { key, uploadId, partNumber, contentMd5, contentLength }
  const objects = new Map(); // key -> { key, contentType, buffer, eTag, contentLength }
  const putCounts = new Map(); // `${key}:${partNumber}` -> count

  const router = express.Router();
  router.put('/part/:token', (req, res) => {
    const spec = presignedPuts.get(req.params.token);
    if (!spec) {
      return res.status(403).type('application/xml').send('<Error><Code>SignatureDoesNotMatch</Code></Error>');
    }
    const upload = uploads.get(`${spec.key}::${spec.uploadId}`);
    if (!upload) {
      return res.status(404).type('application/xml').send('<Error><Code>NoSuchUpload</Code></Error>');
    }

    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('error', () => {
      res.status(500).end();
    });
    req.on('end', () => {
      const buf = Buffer.concat(chunks);
      if (spec.contentLength !== undefined && buf.length !== spec.contentLength) {
        return res.status(400).type('application/xml').send('<Error><Code>BadRequest</Code><Message>Content-Length mismatch</Message></Error>');
      }

      const actualMd5 = md5Base64(buf);
      if (spec.contentMd5 && actualMd5 !== spec.contentMd5) {
        return res.status(400).type('application/xml').send('<Error><Code>BadDigest</Code><Message>The Content-MD5 you specified did not match what we received.</Message></Error>');
      }

      const etag = `"${md5Hex(buf)}"`;
      upload.parts.set(spec.partNumber, {
        partNumber: spec.partNumber,
        etag,
        size: buf.length,
        buffer: Buffer.from(buf),
      });

      const countKey = `${spec.key}:${spec.partNumber}`;
      putCounts.set(countKey, (putCounts.get(countKey) || 0) + 1);

      res.setHeader('ETag', etag);
      return res.status(200).end();
    });
  });

  router.get('/object/:key', (req, res) => {
    const key = decodeURIComponent(req.params.key);
    const obj = objects.get(key);
    if (!obj) {
      return res.status(404).type('application/xml').send('<Error><Code>NoSuchKey</Code></Error>');
    }
    const safeName = String(req.query.filename ?? '').replace(/[\\"\r\n]/g, '_').trim() || 'download';
    res.setHeader('Content-Type', obj.contentType || 'application/octet-stream');
    res.setHeader('Content-Length', String(obj.contentLength));
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
    res.setHeader('ETag', obj.eTag);
    return res.status(200).send(obj.buffer);
  });

  const storage = {
    async createMultipartUpload({ key, contentType }) {
      const uploadId = `sim-upload-${crypto.randomUUID()}`;
      uploads.set(`${key}::${uploadId}`, {
        key,
        uploadId,
        contentType,
        parts: new Map(),
      });
      return uploadId;
    },

    async getUploadPartUrl({ key, uploadId, partNumber, contentMd5, contentLength }) {
      const token = crypto.randomUUID();
      presignedPuts.set(token, { key, uploadId, partNumber, contentMd5, contentLength });
      return `${baseUrlRef.current}/__b2/part/${token}`;
    },

    async listParts({ key, uploadId }) {
      const upload = uploads.get(`${key}::${uploadId}`);
      if (!upload) {
        const err = new Error('NoSuchUpload');
        err.name = 'NoSuchUpload';
        err.Code = 'NoSuchUpload';
        throw err;
      }
      return [...upload.parts.values()]
        .sort((a, b) => a.partNumber - b.partNumber)
        .map((p) => ({
          PartNumber: p.partNumber,
          ETag: p.etag,
          Size: p.size,
        }));
    },

    async completeMultipartUpload({ key, uploadId, parts }) {
      const uploadKey = `${key}::${uploadId}`;
      const upload = uploads.get(uploadKey);
      if (!upload) {
        const err = new Error('NoSuchUpload');
        err.name = 'NoSuchUpload';
        err.Code = 'NoSuchUpload';
        throw err;
      }
      const sorted = [...parts].sort((a, b) => a.PartNumber - b.PartNumber);
      const buffers = [];
      for (const p of sorted) {
        const stored = upload.parts.get(p.PartNumber);
        if (!stored || stored.etag !== p.ETag) {
          throw new Error(`InvalidPart ${p.PartNumber}`);
        }
        buffers.push(stored.buffer);
      }
      const fullBuffer = Buffer.concat(buffers);
      const eTag = `"${md5Hex(fullBuffer)}-${sorted.length}"`;
      objects.set(key, {
        key,
        contentType: upload.contentType,
        buffer: fullBuffer,
        eTag,
        contentLength: fullBuffer.length,
      });
      uploads.delete(uploadKey);
      return { ETag: eTag };
    },

    async headObject({ key }) {
      const obj = objects.get(key);
      if (!obj) {
        const err = new Error('NotFound');
        err.name = 'NotFound';
        err.Code = 'NotFound';
        err.$metadata = { httpStatusCode: 404 };
        throw err;
      }
      return {
        contentLength: obj.contentLength,
        contentType: obj.contentType,
        eTag: obj.eTag,
      };
    },

    async getDownloadUrl({ key, filename, expiresIn = 300 }) {
      return `${baseUrlRef.current}/__b2/object/${encodeURIComponent(key)}?filename=${encodeURIComponent(filename ?? '')}&expiresIn=${expiresIn}`;
    },

    async abortMultipartUpload({ key, uploadId }) {
      uploads.delete(`${key}::${uploadId}`);
    },

    async deleteObject({ key }) {
      objects.delete(key);
    },
  };

  return { router, storage, objects, uploads, putCounts };
}

function createIntegrationApp({ dbPool, b2 }) {
  const app = express();
  app.use('/__b2', b2.router);
  app.use(express.json());
  app.use(
    session({
      store: new session.MemoryStore(),
      secret: 'qual-01-test-session-secret',
      resave: false,
      saveUninitialized: false,
      cookie: { httpOnly: true, sameSite: 'lax' },
    })
  );

  app.use('/api/auth', createAuthRouter({ dbPool }));
  app.use('/api/files', createFilesRouter({ dbPool, storage: b2.storage }));
  app.use('/api/share', createShareRouter({ dbPool, storage: b2.storage, limiter: null }));
  app.use('/api/history', createHistoryRouter({ dbPool }));
  return app;
}

async function uploadFileFull(client, { name, mimeType = 'application/octet-stream', buffer, expiresInHours = 24 }) {
  const manifest = buildManifest(buffer);
  const initRes = await client.json('/api/files/init', {
    method: 'POST',
    body: {
      name,
      size: buffer.length,
      mimeType,
      partSize: PART_SIZE_BYTES,
      idempotencyKey: `idem-${crypto.randomUUID()}`,
      expiresInHours,
      parts: manifest.map(({ partNumber, size, md5 }) => ({ partNumber, size, md5 })),
    },
  });
  assert.equal(initRes.status, 201, `init failed for ${name}: ${JSON.stringify(initRes.data)}`);
  const fileId = initRes.data.file.id;

  for (const part of manifest) {
    const urlRes = await client.json(`/api/files/${fileId}/part-url`, {
      method: 'POST',
      body: { partNumber: part.partNumber },
    });
    assert.equal(urlRes.status, 200);

    const putRes = await fetch(urlRes.data.url, {
      method: 'PUT',
      body: part.slice,
      headers: { 'Content-MD5': part.md5 },
    });
    assert.equal(putRes.status, 200);
    const etag = putRes.headers.get('etag');
    assert.ok(etag, 'PUT response must include ETag');

    const recRes = await client.json(`/api/files/${fileId}/parts`, {
      method: 'POST',
      body: { partNumber: part.partNumber, size: part.size, md5: part.md5, etag },
    });
    assert.equal(recRes.status, 200);
  }

  const completeRes = await client.json(`/api/files/${fileId}/complete`, { method: 'POST' });
  assert.equal(completeRes.status, 200);
  assert.equal(completeRes.data.file.status, 'ready');
  return completeRes.data.file;
}

describe('QUAL-01: full-stack end-to-end integration tests', () => {
  let dbPool;
  let b2;
  let server;
  let baseUrl;
  let baseUrlRef;

  beforeEach(async () => {
    baseUrlRef = { current: '' };
    dbPool = createInMemoryDb();
    b2 = createB2Simulator(baseUrlRef);
    const app = createIntegrationApp({ dbPool, b2 });
    const started = await startServer(app);
    server = started.server;
    baseUrl = started.baseUrl;
    baseUrlRef.current = baseUrl;
  });

  afterEach(async () => {
    if (server) {
      await closeServer(server);
      server = null;
    }
  });

  it('1. supports multi-user simultaneous uploads with strict cross-user 404 isolation', async () => {
    const userA = createCookieClient(baseUrl);
    const userB = createCookieClient(baseUrl);

    const regA = await userA.json('/api/auth/register', {
      method: 'POST',
      body: { email: 'alice@example.com', password: 'password123' },
    });
    const regB = await userB.json('/api/auth/register', {
      method: 'POST',
      body: { email: 'bob@example.com', password: 'password123' },
    });
    assert.equal(regA.status, 201);
    assert.equal(regB.status, 201);
    assert.notEqual(userA.getCookie(), userB.getCookie());

    const bufA = crypto.randomBytes(PART_SIZE_BYTES + 1024);
    const bufB = crypto.randomBytes(PART_SIZE_BYTES + 2048);

    const [fileA, fileB] = await Promise.all([
      uploadFileFull(userA, { name: 'alice.bin', buffer: bufA }),
      uploadFileFull(userB, { name: 'bob.bin', buffer: bufB }),
    ]);

    assert.equal(fileA.status, 'ready');
    assert.equal(fileB.status, 'ready');
    assert.match(fileA.share_code, SHARE_CODE_RE);
    assert.match(fileB.share_code, SHARE_CODE_RE);
    assert.notEqual(fileA.share_code, fileB.share_code);

    // User B must receive 404 on every User A file endpoint
    const crossChecks = [
      userB.json(`/api/files/${fileA.id}`),
      userB.json(`/api/files/${fileA.id}/part-url`, { method: 'POST', body: { partNumber: 1 } }),
      userB.json(`/api/files/${fileA.id}/parts`, {
        method: 'POST',
        body: { partNumber: 1, size: PART_SIZE_BYTES, md5: md5Base64(bufA.subarray(0, PART_SIZE_BYTES)), etag: '"abc"' },
      }),
      userB.json(`/api/files/${fileA.id}/complete`, { method: 'POST' }),
      userB.json(`/api/files/${fileA.id}/abort`, { method: 'POST' }),
      userB.json(`/api/files/${fileA.id}/revoke`, { method: 'POST' }),
      userB.json(`/api/files/${fileA.id}`, { method: 'DELETE' }),
    ];
    const results = await Promise.all(crossChecks);
    for (const r of results) {
      assert.equal(r.status, 404, `Expected 404 for cross-user access, got ${r.status}`);
    }

    const listB = await userB.json('/api/files');
    assert.equal(listB.status, 200);
    assert.equal(listB.data.files.length, 1);
    assert.equal(listB.data.files[0].id, fileB.id);
    assert.equal(listB.data.files.some((f) => f.id === fileA.id), false);

    const histB = await userB.json('/api/history');
    assert.equal(histB.status, 200);
    assert.ok(histB.data.events.length >= 1);
    assert.equal(histB.data.events.some((e) => e.file_id === fileA.id), false);
    assert.equal(histB.data.events.some((e) => e.file_name === 'alice.bin'), false);
  });

  it('2. rejects wrong-MD5 part PUT and matches SHA-256 on anonymous multi-part download', async () => {
    const userA = createCookieClient(baseUrl);
    await userA.json('/api/auth/register', {
      method: 'POST',
      body: { email: 'integrity@example.com', password: 'password123' },
    });

    const payload = crypto.randomBytes(PART_SIZE_BYTES + 65536);
    const expectedHash = sha256Hex(payload);
    const manifest = buildManifest(payload);
    assert.equal(manifest.length, 2);

    const initRes = await userA.json('/api/files/init', {
      method: 'POST',
      body: {
        name: 'integrity-test.bin',
        size: payload.length,
        mimeType: 'application/octet-stream',
        partSize: PART_SIZE_BYTES,
        idempotencyKey: `idem-${crypto.randomUUID()}`,
        expiresInHours: 24,
        parts: manifest.map(({ partNumber, size, md5 }) => ({ partNumber, size, md5 })),
      },
    });
    assert.equal(initRes.status, 201);
    const fileId = initRes.data.file.id;

    // Request Part 1 URL and send corrupted copy (1 byte flipped)
    const part1UrlRes = await userA.json(`/api/files/${fileId}/part-url`, {
      method: 'POST',
      body: { partNumber: 1 },
    });
    assert.equal(part1UrlRes.status, 200);

    const corruptedPart1 = Buffer.from(manifest[0].slice);
    corruptedPart1[0] ^= 0xff;
    const badPutRes = await fetch(part1UrlRes.data.url, {
      method: 'PUT',
      body: corruptedPart1,
      headers: { 'Content-MD5': manifest[0].md5 },
    });
    assert.equal(badPutRes.status, 400);
    const badPutBody = await badPutRes.text();
    assert.match(badPutBody, /BadDigest/);

    // Upload valid Part 1 and Part 2
    for (const part of manifest) {
      const urlRes = await userA.json(`/api/files/${fileId}/part-url`, {
        method: 'POST',
        body: { partNumber: part.partNumber },
      });
      assert.equal(urlRes.status, 200);
      const putRes = await fetch(urlRes.data.url, {
        method: 'PUT',
        body: part.slice,
        headers: { 'Content-MD5': part.md5 },
      });
      assert.equal(putRes.status, 200);
      const etag = putRes.headers.get('etag');
      const recRes = await userA.json(`/api/files/${fileId}/parts`, {
        method: 'POST',
        body: { partNumber: part.partNumber, size: part.size, md5: part.md5, etag },
      });
      assert.equal(recRes.status, 200);
    }

    const completeRes = await userA.json(`/api/files/${fileId}/complete`, { method: 'POST' });
    assert.equal(completeRes.status, 200);
    const code = completeRes.data.file.share_code;
    assert.match(code, SHARE_CODE_RE);

    // Anonymous metadata + download (no session cookie)
    const metaRes = await fetch(`${baseUrl}/api/share/${code}`);
    assert.equal(metaRes.status, 200);
    const meta = await metaRes.json();
    assert.equal(meta.file.name, 'integrity-test.bin');
    assert.equal(Number(meta.file.size), payload.length);

    const dlRes = await fetch(`${baseUrl}/api/share/${code}/download`, { method: 'POST' });
    assert.equal(dlRes.status, 200);
    const dl = await dlRes.json();

    const fileRes = await fetch(dl.url);
    assert.equal(fileRes.status, 200);
    const downloaded = Buffer.from(await fileRes.arrayBuffer());
    assert.equal(downloaded.length, payload.length);
    assert.equal(sha256Hex(downloaded), expectedHash);
  });

  it('3. reconciles lost reply via ListParts and completes by uploading missing parts only', async () => {
    const userA = createCookieClient(baseUrl);
    await userA.json('/api/auth/register', {
      method: 'POST',
      body: { email: 'resume@example.com', password: 'password123' },
    });

    const payload = crypto.randomBytes(PART_SIZE_BYTES + 32768);
    const expectedHash = sha256Hex(payload);
    const manifest = buildManifest(payload);
    assert.equal(manifest.length, 2);

    const initRes = await userA.json('/api/files/init', {
      method: 'POST',
      body: {
        name: 'resume-file.bin',
        size: payload.length,
        mimeType: 'application/octet-stream',
        partSize: PART_SIZE_BYTES,
        idempotencyKey: `idem-${crypto.randomUUID()}`,
        expiresInHours: 24,
        parts: manifest.map(({ partNumber, size, md5 }) => ({ partNumber, size, md5 })),
      },
    });
    assert.equal(initRes.status, 201);
    const fileId = initRes.data.file.id;
    const storageKey = dbPool.state.files.find((f) => f.id === fileId).storage_key;

    // Upload Part 1 to storage WITHOUT calling POST /api/files/:id/parts
    const part1UrlRes = await userA.json(`/api/files/${fileId}/part-url`, {
      method: 'POST',
      body: { partNumber: 1 },
    });
    assert.equal(part1UrlRes.status, 200);
    const put1Res = await fetch(part1UrlRes.data.url, {
      method: 'PUT',
      body: manifest[0].slice,
      headers: { 'Content-MD5': manifest[0].md5 },
    });
    assert.equal(put1Res.status, 200);
    assert.equal(b2.putCounts.get(`${storageKey}:1`), 1);

    // Reconcile via GET /api/files/:id
    const statusRes = await userA.json(`/api/files/${fileId}`);
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.data.uploadedParts.length, 1);
    assert.equal(statusRes.data.uploadedParts[0].part_number, 1);
    assert.ok(statusRes.data.uploadedParts[0].etag);
    const part2Row = statusRes.data.parts.find((p) => p.part_number === 2);
    assert.equal(part2Row.etag, null);

    // Upload ONLY the missing parts (Part 2)
    const missingParts = statusRes.data.parts.filter((p) => !p.etag);
    assert.deepEqual(missingParts.map((p) => p.part_number), [2]);

    const part2 = manifest[1];
    const part2UrlRes = await userA.json(`/api/files/${fileId}/part-url`, {
      method: 'POST',
      body: { partNumber: 2 },
    });
    assert.equal(part2UrlRes.status, 200);
    const put2Res = await fetch(part2UrlRes.data.url, {
      method: 'PUT',
      body: part2.slice,
      headers: { 'Content-MD5': part2.md5 },
    });
    assert.equal(put2Res.status, 200);
    const etag2 = put2Res.headers.get('etag');
    const rec2Res = await userA.json(`/api/files/${fileId}/parts`, {
      method: 'POST',
      body: { partNumber: 2, size: part2.size, md5: part2.md5, etag: etag2 },
    });
    assert.equal(rec2Res.status, 200);

    // Confirm Part 1 was never re-uploaded
    assert.equal(b2.putCounts.get(`${storageKey}:1`), 1);
    assert.equal(b2.putCounts.get(`${storageKey}:2`), 1);

    const completeRes = await userA.json(`/api/files/${fileId}/complete`, { method: 'POST' });
    assert.equal(completeRes.status, 200);
    const code = completeRes.data.file.share_code;

    const dlRes = await fetch(`${baseUrl}/api/share/${code}/download`, { method: 'POST' });
    assert.equal(dlRes.status, 200);
    const dl = await dlRes.json();
    const downloaded = Buffer.from(await (await fetch(dl.url)).arrayBuffer());
    assert.equal(sha256Hex(downloaded), expectedHash);
  });

  it('4. enforces revocation, uniform 404 denial, cleanup B2 deletion, and preserves transfer history', async () => {
    const userA = createCookieClient(baseUrl);
    await userA.json('/api/auth/register', {
      method: 'POST',
      body: { email: 'owner@example.com', password: 'password123' },
    });

    const payload = crypto.randomBytes(4096);
    const file = await uploadFileFull(userA, { name: 'audit-target.txt', buffer: payload });
    const storageKey = dbPool.state.files.find((f) => f.id === file.id).storage_key;
    assert.ok(b2.objects.has(storageKey), 'Object should exist in B2 before revocation/cleanup');

    // Insert an already-expired ready file directly to compare uniform 404 responses
    const expiredCode = 'EXPD2345';
    dbPool.state.files.push({
      id: dbPool.state.nextFileId++,
      owner_id: dbPool.state.users[0].id,
      name: 'already-expired.txt',
      size: '12',
      mime_type: 'text/plain',
      storage_key: 'expired-key-1',
      upload_id: null,
      part_size: PART_SIZE_BYTES,
      status: 'ready',
      share_code: expiredCode,
      expires_at: new Date(Date.now() - 60 * 1000).toISOString(),
      storage_deleted_at: null,
      idempotency_key: 'expired-idem-1',
      created_at: new Date(Date.now() - 2 * 3600 * 1000).toISOString(),
    });

    // Anonymous download succeeds and records anonymous history event
    const dlRes = await fetch(`${baseUrl}/api/share/${file.share_code}/download`, { method: 'POST' });
    assert.equal(dlRes.status, 200);

    const histBefore = await userA.json('/api/history');
    assert.equal(histBefore.status, 200);
    assert.ok(
      histBefore.data.events.some(
        (e) => e.file_id === file.id && e.type === 'upload' && e.result === 'success'
      )
    );
    assert.ok(
      histBefore.data.events.some(
        (e) => e.file_id === file.id && e.type === 'download' && e.result === 'success' && e.is_anonymous === true
      )
    );

    // Revoke
    const revokeRes = await userA.json(`/api/files/${file.id}/revoke`, { method: 'POST' });
    assert.equal(revokeRes.status, 200);
    assert.equal(revokeRes.data.file.status, 'revoked');

    // Uniform 404 across revoked, unknown, and expired share codes
    for (const code of [file.share_code, 'ZZZZZZZZ', expiredCode]) {
      const getRes = await fetch(`${baseUrl}/api/share/${code}`);
      assert.equal(getRes.status, 404, `GET /api/share/${code}`);
      assert.deepEqual(await getRes.json(), { error: SHARE_UNAVAILABLE_ERROR });

      const postRes = await fetch(`${baseUrl}/api/share/${code}/download`, { method: 'POST' });
      assert.equal(postRes.status, 404, `POST /api/share/${code}/download`);
      assert.deepEqual(await postRes.json(), { error: SHARE_UNAVAILABLE_ERROR });
    }

    const histAfterRevoke = await userA.json('/api/history');
    assert.equal(histAfterRevoke.status, 200);
    assert.ok(
      histAfterRevoke.data.events.some(
        (e) => e.file_id === file.id && e.type === 'revoke' && e.result === 'success'
      )
    );

    // Run cleanup — should expire expired row and delete B2 object for revoked file
    const summary = await runCleanup({ dbPool, storage: b2.storage });
    assert.ok(summary.deletedObjects >= 1, `Expected deletedObjects >= 1, got ${summary.deletedObjects}`);

    const updatedFile = dbPool.state.files.find((f) => f.id === file.id);
    assert.ok(updatedFile.storage_deleted_at, 'storage_deleted_at should be populated');
    assert.equal(b2.objects.has(storageKey), false, 'B2 object should be deleted');

    // History still preserves filename and all events
    const histAfterCleanup = await userA.json('/api/history');
    assert.equal(histAfterCleanup.status, 200);
    const fileEvents = histAfterCleanup.data.events.filter((e) => e.file_id === file.id);
    assert.ok(fileEvents.every((e) => e.file_name === 'audit-target.txt'));
    assert.ok(fileEvents.some((e) => e.type === 'upload' && e.result === 'success'));
    assert.ok(fileEvents.some((e) => e.type === 'download' && e.result === 'success' && e.is_anonymous === true));
    assert.ok(fileEvents.some((e) => e.type === 'revoke' && e.result === 'success'));
  });
});

describe('QUAL-01: getDownloadUrl (storage.js) unit test', () => {
  const B2_KEYS = [
    'B2_ENDPOINT',
    'B2_ACCESS_KEY_ID',
    'B2_SECRET_ACCESS_KEY',
    'B2_BUCKET_NAME',
    'B2_REGION',
  ];
  const savedEnv = {};

  for (const key of B2_KEYS) {
    savedEnv[key] = process.env[key];
  }

  after(() => {
    for (const key of B2_KEYS) {
      if (savedEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = savedEnv[key];
      }
    }
  });

  it('signs 300s URLs with attachment disposition, sanitizes special chars, and falls back to download', async () => {
    process.env.B2_ENDPOINT = 'https://s3.us-west-004.backblazeb2.com';
    process.env.B2_ACCESS_KEY_ID = 'dummy-access-key';
    process.env.B2_SECRET_ACCESS_KEY = 'dummy-secret-key';
    process.env.B2_BUCKET_NAME = 'dummy-bucket';
    process.env.B2_REGION = 'us-west-004';

    const r2 = await import(`../src/services/storage.js?t=${Date.now()}`);

    // Normal filename
    const normalRaw = await r2.getDownloadUrl({ key: 'obj-1', filename: 'report.pdf', expiresIn: 300 });
    const normalUrl = new URL(normalRaw);
    assert.equal(normalUrl.searchParams.get('X-Amz-Expires'), '300');
    assert.equal(
      normalUrl.searchParams.get('response-content-disposition'),
      'attachment; filename="report.pdf"'
    );

    // Special chars: backslash, double quote, CR, LF
    const dirtyRaw = await r2.getDownloadUrl({ key: 'obj-2', filename: 'a\\b"c\rd\ne.txt', expiresIn: 300 });
    const dirtyUrl = new URL(dirtyRaw);
    assert.equal(dirtyUrl.searchParams.get('X-Amz-Expires'), '300');
    const dirtyDisp = dirtyUrl.searchParams.get('response-content-disposition');
    assert.equal(dirtyDisp, 'attachment; filename="a_b_c_d_e.txt"');
    assert.equal(/[\r\n\\]/.test(dirtyDisp), false);

    // Fallback filenames: null, "", "   "
    for (const emptyName of [null, '', '   ']) {
      const fbRaw = await r2.getDownloadUrl({ key: 'obj-3', filename: emptyName, expiresIn: 300 });
      const fbUrl = new URL(fbRaw);
      assert.equal(fbUrl.searchParams.get('X-Amz-Expires'), '300');
      assert.equal(
        fbUrl.searchParams.get('response-content-disposition'),
        'attachment; filename="download"'
      );
    }
  });
});
