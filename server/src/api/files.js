import express from 'express';
import { v4 as uuidv4 } from 'uuid';
import { pool } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';
import * as defaultStorage from '../services/storage.js';
import { generateShareCode } from '../utils/shareCode.js';
import {
  PART_SIZE_BYTES,
  MAX_FILE_SIZE_BYTES,
  ALLOWED_EXPIRY_HOURS,
  USER_QUOTA_BYTES,
  GLOBAL_QUOTA_BYTES,
  QUOTA_LOCK_KEY,
  parsePositiveInt,
  parseFileId,
  normalizePartMd5,
  validatePartsManifest,
} from '../utils/validation.js';

async function getActiveUsage(queryable, userId) {
  const res = await queryable.query(
    `SELECT
       COALESCE(SUM(CASE WHEN owner_id = $1 THEN size ELSE 0 END), 0) AS user_bytes,
       COALESCE(SUM(size), 0) AS global_bytes
     FROM files
     WHERE status IN ('uploading', 'completing', 'ready')`,
    [userId]
  );
  const row = res.rows[0] || {};
  return {
    userBytes: Number(row.user_bytes || 0),
    globalBytes: Number(row.global_bytes || 0),
  };
}

function checkQuota(usage, parsedSize, { userQuotaBytes, globalQuotaBytes }) {
  if (usage.userBytes + parsedSize > userQuotaBytes) {
    return { error: 'User storage quota exceeded (2 GiB limit)' };
  }
  if (usage.globalBytes + parsedSize > globalQuotaBytes) {
    return { error: 'Global storage quota exceeded. Please try again later.' };
  }
  return null;
}

async function loadExistingIdempotentUpload(queryable, userId, idempotencyKey, cleanName, parsedSize, manifestParts) {
  const existing = await queryable.query(
    'SELECT id, name, size, mime_type, part_size, status, share_code, expires_at FROM files WHERE owner_id = $1 AND idempotency_key = $2',
    [userId, idempotencyKey]
  );

  if (existing.rows.length === 0) {
    return null;
  }

  const file = existing.rows[0];
  const partsRes = await queryable.query(
    'SELECT part_number, size, md5, etag FROM parts WHERE file_id = $1 ORDER BY part_number ASC',
    [file.id]
  );
  const existingParts = partsRes.rows;

  const matchesFile =
    file.name === cleanName &&
    Number(file.size) === parsedSize &&
    Number(file.part_size) === PART_SIZE_BYTES &&
    existingParts.length === manifestParts.length;

  const matchesParts =
    matchesFile &&
    manifestParts.every((part, idx) => {
      const row = existingParts[idx];
      return (
        Number(row.part_number) === part.partNumber &&
        Number(row.size) === part.size &&
        row.md5 === part.md5
      );
    });

  if (!matchesParts) {
    return { conflict: true };
  }

  return {
    file,
    parts: existingParts,
    uploadedParts: existingParts.filter((p) => Boolean(p.etag)),
  };
}

function isNotFoundStorageError(err) {
  return (
    err?.name === 'NotFound' ||
    err?.name === 'NoSuchKey' ||
    err?.Code === 'NotFound' ||
    err?.Code === 'NoSuchKey' ||
    err?.$metadata?.httpStatusCode === 404
  );
}

function isNoSuchUploadError(err) {
  return (
    err?.name === 'NoSuchUpload' ||
    err?.Code === 'NoSuchUpload' ||
    /NoSuchUpload/i.test(err?.message || '')
  );
}

function verifyCompleteParts(partsRows, file) {
  const expectedPartSize = Number(file.part_size || PART_SIZE_BYTES);
  const expectedTotalSize = Number(file.size);
  if (
    !Number.isSafeInteger(expectedPartSize) ||
    expectedPartSize < 1 ||
    !Number.isSafeInteger(expectedTotalSize) ||
    expectedTotalSize < 1
  ) {
    return false;
  }

  const expectedCount = Math.ceil(expectedTotalSize / expectedPartSize);
  if (partsRows.length !== expectedCount) {
    return false;
  }

  let totalSize = 0;
  for (let i = 0; i < partsRows.length; i++) {
    const row = partsRows[i];
    if (Number(row.part_number) !== i + 1) return false;
    if (typeof row.etag !== 'string' || row.etag.trim().length === 0) return false;
    totalSize += Number(row.size);
  }

  return totalSize === expectedTotalSize;
}

function toPublicFile(file) {
  const pub = {
    id: file.id,
    name: file.name,
    size: file.size,
    mime_type: file.mime_type,
    part_size: file.part_size,
    status: file.status,
    share_code: file.share_code,
    expires_at: file.expires_at,
  };
  if (file.created_at !== undefined) {
    pub.created_at = file.created_at;
  }
  return pub;
}

export function createFilesRouter({
  dbPool = pool,
  storage = defaultStorage,
  codeGen = generateShareCode,
  userQuotaBytes = USER_QUOTA_BYTES,
  globalQuotaBytes = GLOBAL_QUOTA_BYTES,
} = {}) {
  const router = express.Router();

  // Apply requireAuth to all routes in this router
  router.use(requireAuth);

  /**
   * POST /api/files/init
   * Purpose: Start an upload and persist the verified 8 MiB part manifest
   */
  router.post('/init', async (req, res) => {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return res.status(400).json({ error: 'Invalid request body' });
    }

    const { name, size, mimeType, partSize, idempotencyKey, expiresInHours = 24, parts } = req.body;

    // Validation
    if (typeof name !== 'string') {
      return res.status(400).json({ error: 'Valid file name is required (1-255 characters)' });
    }
    const cleanName = name.trim().replace(/[/\\]/g, '_'); // Strip path separators
    if (!cleanName || cleanName.length > 255) {
      return res.status(400).json({ error: 'Valid file name is required (1-255 characters)' });
    }

    const parsedSize = parsePositiveInt(size, { min: 1, max: MAX_FILE_SIZE_BYTES });
    if (!parsedSize) {
      return res.status(400).json({ error: 'Size must be between 1 byte and 500 MB' });
    }

    if (partSize !== undefined) {
      const parsedPartSize = parsePositiveInt(partSize);
      if (parsedPartSize !== PART_SIZE_BYTES) {
        return res.status(400).json({ error: 'Part size must be 8 MiB (8388608 bytes)' });
      }
    }

    const hours = parsePositiveInt(expiresInHours);
    if (!hours || !ALLOWED_EXPIRY_HOURS.has(hours)) {
      return res.status(400).json({ error: 'Expiry must be 1, 24, or 168 hours' });
    }

    let cleanMimeType = 'application/octet-stream';
    if (mimeType !== undefined && mimeType !== null) {
      if (typeof mimeType !== 'string') {
        return res.status(400).json({ error: 'Invalid mimeType' });
      }
      const trimmedMime = mimeType.trim();
      if (trimmedMime.length > 255 || /[\r\n\x00-\x1f\x7f]/.test(trimmedMime)) {
        return res.status(400).json({ error: 'Invalid mimeType' });
      }
      cleanMimeType = trimmedMime || 'application/octet-stream';
    }

    if (typeof idempotencyKey !== 'string') {
      return res.status(400).json({ error: 'Valid idempotencyKey is required (1-128 characters)' });
    }
    const normalizedIdempotencyKey = idempotencyKey.trim();
    if (!normalizedIdempotencyKey || normalizedIdempotencyKey.length > 128) {
      return res.status(400).json({ error: 'Valid idempotencyKey is required (1-128 characters)' });
    }

    const manifest = validatePartsManifest(parts, parsedSize, PART_SIZE_BYTES);
    if (manifest.error) {
      return res.status(400).json({ error: manifest.error });
    }
    const manifestParts = manifest.parts;

    const userId = req.session.userId;

    try {
      // Check for existing idempotency key before creating a multipart upload in B2
      const existing = await loadExistingIdempotentUpload(
        dbPool,
        userId,
        normalizedIdempotencyKey,
        cleanName,
        parsedSize,
        manifestParts
      );
      if (existing) {
        if (existing.conflict) {
          return res.status(409).json({ error: 'Idempotency key already used for a different file' });
        }
        return res.status(200).json(existing);
      }

      // Fast-path quota pre-check before creating a multipart upload in B2
      const preUsage = await getActiveUsage(dbPool, userId);
      const preQuotaError = checkQuota(preUsage, parsedSize, { userQuotaBytes, globalQuotaBytes });
      if (preQuotaError) {
        return res.status(413).json({ error: preQuotaError.error });
      }

      const storageKey = uuidv4();
      const uploadId = await storage.createMultipartUpload({ key: storageKey, contentType: cleanMimeType });

      let client;
      let rollbackErr = null;
      try {
        client = await dbPool.connect();
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock($1)', [QUOTA_LOCK_KEY]);

        // Authoritative race-proof quota check under advisory lock
        const lockedUsage = await getActiveUsage(client, userId);
        const lockedQuotaError = checkQuota(lockedUsage, parsedSize, { userQuotaBytes, globalQuotaBytes });
        if (lockedQuotaError) {
          const quotaErr = new Error(lockedQuotaError.error);
          quotaErr.quotaStatus = 413;
          quotaErr.quotaMessage = lockedQuotaError.error;
          throw quotaErr;
        }

        const fileResult = await client.query(
          `INSERT INTO files 
           (owner_id, name, size, mime_type, storage_key, upload_id, part_size, status, idempotency_key, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'uploading', $8, NOW() + $9 * interval '1 hour')
           RETURNING id, name, size, mime_type, part_size, status, share_code, expires_at`,
          [userId, cleanName, parsedSize, cleanMimeType, storageKey, uploadId, PART_SIZE_BYTES, normalizedIdempotencyKey, hours]
        );
        const createdFile = fileResult.rows[0];

        const values = [];
        const placeholders = manifestParts.map((part, idx) => {
          const offset = idx * 4;
          values.push(createdFile.id, part.partNumber, part.size, part.md5);
          return `($${offset + 1}, $${offset + 2}, $${offset + 3}, $${offset + 4}, NULL)`;
        });

        const partsResult = await client.query(
          `INSERT INTO parts (file_id, part_number, size, md5, etag)
           VALUES ${placeholders.join(', ')}
           RETURNING part_number, size, md5, etag`,
          values
        );
        const insertedParts = [...partsResult.rows].sort((a, b) => Number(a.part_number) - Number(b.part_number));

        await client.query('COMMIT');
        return res.status(201).json({ file: createdFile, parts: insertedParts, uploadedParts: [] });
      } catch (err) {
        if (client) {
          try {
            await client.query('ROLLBACK');
          } catch (rbErr) {
            rollbackErr = rbErr;
            console.warn('Rollback failed after file init error:', rbErr.message);
          }
        }

        try {
          await storage.abortMultipartUpload({ key: storageKey, uploadId });
        } catch (abortErr) {
          console.warn('Abort failed after file init error:', abortErr.message);
        }

        if (err?.quotaStatus === 413 || err?.code === '23505') {
          const winner = await loadExistingIdempotentUpload(
            dbPool,
            userId,
            normalizedIdempotencyKey,
            cleanName,
            parsedSize,
            manifestParts
          );
          if (winner) {
            if (winner.conflict) {
              return res.status(409).json({ error: 'Idempotency key already used for a different file' });
            }
            return res.status(200).json(winner);
          }
          if (err?.quotaStatus === 413) {
            return res.status(413).json({ error: err.quotaMessage });
          }
        }

        console.error('File init error:', err);
        return res.status(500).json({ error: 'Failed to initialize upload' });
      } finally {
        if (client) {
          client.release(rollbackErr || undefined);
        }
      }
    } catch (err) {
      console.error('File init error:', err);
      return res.status(500).json({ error: 'Failed to initialize upload' });
    }
  });

  /**
   * POST /api/files/:id/part-url
   * Purpose: Get a presigned URL bound to the manifest part's Content-MD5 and Content-Length
   */
  router.post('/:id/part-url', async (req, res) => {
    const fileId = parseFileId(req.params.id);
    if (!fileId) return res.status(404).json({ error: 'File not found' });

    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return res.status(400).json({ error: 'Invalid request body' });
    }

    const { partNumber } = req.body;
    const userId = req.session.userId;

    const num = parsePositiveInt(partNumber, { min: 1, max: 10000 });
    if (!num) {
      return res.status(400).json({ error: 'Invalid part number (1-10000)' });
    }

    try {
      const result = await dbPool.query(
        'SELECT id, storage_key, upload_id, status FROM files WHERE id = $1 AND owner_id = $2',
        [fileId, userId]
      );

      if (result.rows.length === 0) return res.status(404).json({ error: 'File not found' });
      const file = result.rows[0];

      if (file.status !== 'uploading') {
        return res.status(409).json({ error: `Cannot get part URL for file in status: ${file.status}` });
      }

      const partRes = await dbPool.query(
        'SELECT part_number, size, md5 FROM parts WHERE file_id = $1 AND part_number = $2',
        [fileId, num]
      );
      if (partRes.rows.length === 0) {
        return res.status(400).json({ error: 'Part number out of range for this upload' });
      }
      const partRow = partRes.rows[0];
      const contentLength = Number(partRow.size);

      const url = await storage.getUploadPartUrl({
        key: file.storage_key,
        uploadId: file.upload_id,
        partNumber: num,
        contentMd5: partRow.md5,
        contentLength,
      });

      res.json({ url, partNumber: num, contentMd5: partRow.md5, contentLength });
    } catch (err) {
      console.error('Part URL error:', err);
      res.status(500).json({ error: 'Failed to generate part URL' });
    }
  });

  /**
   * POST /api/files/:id/parts
   * Purpose: Record the ETag for a finished manifest part
   */
  router.post('/:id/parts', async (req, res) => {
    const fileId = parseFileId(req.params.id);
    if (!fileId) return res.status(404).json({ error: 'File not found' });

    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return res.status(400).json({ error: 'Invalid request body' });
    }

    const { partNumber, size, md5, etag } = req.body;
    const userId = req.session.userId;

    const num = parsePositiveInt(partNumber, { min: 1, max: 10000 });
    const cleanEtag = typeof etag === 'string' ? etag.trim() : '';
    if (!num || !cleanEtag || cleanEtag.length > 256 || /[\s\x00-\x1f\x7f]/.test(cleanEtag)) {
      return res.status(400).json({ error: 'Valid partNumber, size, md5, and etag are required' });
    }

    let suppliedSize = null;
    if (size !== undefined) {
      suppliedSize = parsePositiveInt(size, { min: 1, max: 100 * 1024 * 1024 });
      if (!suppliedSize) {
        return res.status(400).json({ error: 'Invalid part size' });
      }
    }

    let suppliedMd5 = null;
    if (md5 !== undefined) {
      suppliedMd5 = normalizePartMd5(md5);
      if (!suppliedMd5) {
        return res.status(400).json({ error: 'Invalid part MD5' });
      }
    }

    try {
      const fileCheck = await dbPool.query(
        'SELECT status FROM files WHERE id = $1 AND owner_id = $2',
        [fileId, userId]
      );
      if (fileCheck.rows.length === 0) return res.status(404).json({ error: 'File not found' });
      if (fileCheck.rows[0].status !== 'uploading') {
        return res.status(409).json({ error: 'Upload is not in progress' });
      }

      const existingPartRes = await dbPool.query(
        'SELECT part_number, size, md5 FROM parts WHERE file_id = $1 AND part_number = $2',
        [fileId, num]
      );
      if (existingPartRes.rows.length === 0) {
        return res.status(400).json({ error: 'Part number out of range for this upload' });
      }
      const existingPart = existingPartRes.rows[0];

      if (
        (suppliedSize !== null && suppliedSize !== Number(existingPart.size)) ||
        (suppliedMd5 !== null && suppliedMd5 !== existingPart.md5)
      ) {
        return res.status(400).json({ error: 'Part metadata does not match initialized manifest' });
      }

      const result = await dbPool.query(
        `UPDATE parts p
         SET etag = $1
         FROM files f
         WHERE p.file_id = $2
           AND p.part_number = $3
           AND f.id = p.file_id
           AND f.owner_id = $4
           AND f.status = 'uploading'
         RETURNING p.file_id, p.part_number, p.size, p.md5, p.etag`,
        [cleanEtag, fileId, num, userId]
      );

      if (result.rows.length === 0) {
        return res.status(409).json({ error: 'Upload is not in progress' });
      }

      res.json({ part: result.rows[0] });
    } catch (err) {
      console.error('Part record error:', err);
      res.status(500).json({ error: 'Failed to record part' });
    }
  });


  /**
   * POST /api/files/:id/complete
   * Purpose: Atomically complete multipart upload, verify size via HeadObject, repair crashed completions, and issue a share code
   */
  router.post('/:id/complete', async (req, res) => {
    const fileId = parseFileId(req.params.id);
    if (!fileId) return res.status(404).json({ error: 'File not found' });
    const userId = req.session.userId;

    try {
      const fileRes = await dbPool.query(
        'SELECT id, name, size, mime_type, storage_key, upload_id, part_size, status, share_code, expires_at FROM files WHERE id = $1 AND owner_id = $2',
        [fileId, userId]
      );

      if (fileRes.rows.length === 0) return res.status(404).json({ error: 'File not found' });
      const file = fileRes.rows[0];

      if (file.status === 'ready') {
        return res.status(200).json({ file: toPublicFile(file) });
      }

      if (file.status !== 'uploading' && file.status !== 'completing') {
        return res.status(409).json({ error: `Cannot complete upload in status: ${file.status}` });
      }

      let activeFile = file;
      let alreadyCompleting = file.status === 'completing';

      if (activeFile.status === 'uploading') {
        const prePartsRes = await dbPool.query(
          'SELECT part_number, size, etag FROM parts WHERE file_id = $1 ORDER BY part_number ASC',
          [fileId]
        );
        if (!verifyCompleteParts(prePartsRes.rows, activeFile)) {
          return res.status(400).json({ error: 'Upload incomplete: all parts must be uploaded before completion' });
        }

        const claimRes = await dbPool.query(
          `UPDATE files
           SET status = 'completing'
           WHERE id = $1 AND owner_id = $2 AND status = 'uploading'
           RETURNING id, name, size, mime_type, storage_key, upload_id, part_size, status, share_code, expires_at`,
          [fileId, userId]
        );

        if (claimRes.rows.length === 1) {
          activeFile = claimRes.rows[0];
        } else {
          const latestRes = await dbPool.query(
            'SELECT id, name, size, mime_type, storage_key, upload_id, part_size, status, share_code, expires_at FROM files WHERE id = $1 AND owner_id = $2',
            [fileId, userId]
          );
          if (latestRes.rows.length === 0) {
            return res.status(404).json({ error: 'File not found' });
          }
          const latest = latestRes.rows[0];
          if (latest.status === 'ready') {
            return res.status(200).json({ file: toPublicFile(latest) });
          }
          if (latest.status !== 'completing') {
            return res.status(409).json({ error: `Cannot complete upload in status: ${latest.status}` });
          }
          activeFile = latest;
          alreadyCompleting = true;
        }
      }

      const partsRes = await dbPool.query(
        'SELECT part_number, size, etag FROM parts WHERE file_id = $1 ORDER BY part_number ASC',
        [fileId]
      );
      const partsRows = partsRes.rows;

      let head = null;
      if (alreadyCompleting) {
        try {
          head = await storage.headObject({ key: activeFile.storage_key });
        } catch (err) {
          if (!isNotFoundStorageError(err)) {
            throw err;
          }
          head = null;
        }
      }

      if (!head) {
        if (!verifyCompleteParts(partsRows, activeFile)) {
          return res.status(400).json({ error: 'Upload incomplete: all parts must be uploaded before completion' });
        }

        try {
          await storage.completeMultipartUpload({
            key: activeFile.storage_key,
            uploadId: activeFile.upload_id,
            parts: partsRows.map((p) => ({ PartNumber: Number(p.part_number), ETag: p.etag })),
          });
        } catch (err) {
          if (!isNoSuchUploadError(err)) {
            throw err;
          }
        }

        head = await storage.headObject({ key: activeFile.storage_key });
      }

      if (Number(head?.contentLength) !== Number(activeFile.size)) {
        const failRes = await dbPool.query(
          "UPDATE files SET status = 'failed' WHERE id = $1 AND owner_id = $2 AND status = 'completing' RETURNING id",
          [fileId, userId]
        );
        if (failRes.rows.length === 1) {
          try {
            await storage.deleteObject({ key: activeFile.storage_key });
          } catch (deleteErr) {
            console.warn('Failed to delete size-mismatched object:', deleteErr.message);
          }
          await dbPool.query(
            "INSERT INTO transfer_history (file_id, user_id, type, result) VALUES ($1, $2, 'upload', 'failed')",
            [fileId, userId]
          );
        }
        return res.status(400).json({ error: 'Uploaded object size does not match declared file size' });
      }

      let attempts = 0;
      while (attempts < 10) {
        const candidateCode = codeGen();
        try {
          const updateRes = await dbPool.query(
            `UPDATE files
             SET status = 'ready', share_code = COALESCE(share_code, $1)
             WHERE id = $2 AND owner_id = $3 AND status = 'completing'
             RETURNING id, name, size, mime_type, part_size, status, share_code, expires_at`,
            [candidateCode, fileId, userId]
          );

          if (updateRes.rows.length === 1) {
            try {
              await dbPool.query(
                "INSERT INTO transfer_history (file_id, user_id, type, result) VALUES ($1, $2, 'upload', 'success')",
                [fileId, userId]
              );
            } catch (histErr) {
              console.warn('History insert failed after ready:', histErr.message);
            }
            return res.status(200).json({ file: updateRes.rows[0] });
          }

          const latestRes = await dbPool.query(
            'SELECT id, name, size, mime_type, part_size, status, share_code, expires_at FROM files WHERE id = $1 AND owner_id = $2',
            [fileId, userId]
          );
          const latest = latestRes.rows[0];
          if (latest?.status === 'ready') {
            return res.status(200).json({ file: latest });
          }
          return res.status(409).json({ error: `Cannot complete upload in status: ${latest?.status || 'unknown'}` });
        } catch (err) {
          if (err?.code === '23505') {
            attempts++;
            continue;
          }
          throw err;
        }
      }

      throw new Error('Failed to generate unique share code after 10 attempts');
    } catch (err) {
      console.error('Complete upload error:', err);
      res.status(500).json({ error: 'Failed to complete upload' });
    }
  });

  /**
   * POST /api/files/:id/abort
   * Purpose: Safely cancel an upload in progress without affecting finalized or concurrent uploads
   */
  router.post('/:id/abort', async (req, res) => {
    const fileId = parseFileId(req.params.id);
    if (!fileId) return res.status(404).json({ error: 'File not found' });
    const userId = req.session.userId;

    try {
      const result = await dbPool.query(
        'SELECT id, name, size, mime_type, storage_key, upload_id, part_size, status, share_code, expires_at FROM files WHERE id = $1 AND owner_id = $2',
        [fileId, userId]
      );

      if (result.rows.length === 0) return res.status(404).json({ error: 'File not found' });
      const file = result.rows[0];

      if (file.status === 'cancelled') {
        return res.status(200).json({ file: toPublicFile(file) });
      }

      if (file.status !== 'uploading') {
        return res.status(409).json({ error: `Cannot abort upload in status: ${file.status}` });
      }

      const claimRes = await dbPool.query(
        `UPDATE files
         SET status = 'cancelled'
         WHERE id = $1 AND owner_id = $2 AND status = 'uploading'
         RETURNING id, name, size, mime_type, part_size, status, share_code, expires_at`,
        [fileId, userId]
      );

      if (claimRes.rows.length === 0) {
        const latestRes = await dbPool.query(
          'SELECT id, name, size, mime_type, part_size, status, share_code, expires_at FROM files WHERE id = $1 AND owner_id = $2',
          [fileId, userId]
        );
        if (latestRes.rows.length === 0) {
          return res.status(404).json({ error: 'File not found' });
        }
        const latest = latestRes.rows[0];
        if (latest.status === 'cancelled') {
          return res.status(200).json({ file: toPublicFile(latest) });
        }
        return res.status(409).json({ error: `Cannot abort upload in status: ${latest.status}` });
      }

      const tasks = [];
      if (file.upload_id) {
        tasks.push(
          (async () => {
            try {
              await storage.abortMultipartUpload({ key: file.storage_key, uploadId: file.upload_id });
            } catch (err) {
              console.warn('Abort failed (might already be aborted):', err?.message);
            }
          })()
        );
      }

      tasks.push(
        (async () => {
          try {
            await dbPool.query(
              "INSERT INTO transfer_history (file_id, user_id, type, result) VALUES ($1, $2, 'upload', 'cancelled')",
              [fileId, userId]
            );
          } catch (histErr) {
            console.warn('History insert failed after abort:', histErr?.message);
          }
        })()
      );

      await Promise.all(tasks);

      return res.status(200).json({ file: toPublicFile(claimRes.rows[0]) });
    } catch (err) {
      console.error('Abort error:', err);
      res.status(500).json({ error: 'Failed to abort upload' });
    }
  });

  /**
   * POST /api/files/:id/revoke
   * Purpose: Immediately revoke a ready file's share code so downloads return 404
   */
  router.post('/:id/revoke', async (req, res) => {
    const fileId = parseFileId(req.params.id);
    if (!fileId) return res.status(404).json({ error: 'File not found' });
    const userId = req.session.userId;

    try {
      const result = await dbPool.query(
        'SELECT id, name, size, mime_type, part_size, status, share_code, expires_at FROM files WHERE id = $1 AND owner_id = $2',
        [fileId, userId]
      );

      if (result.rows.length === 0) return res.status(404).json({ error: 'File not found' });
      const file = result.rows[0];

      if (file.status === 'revoked') {
        return res.status(200).json({ file: toPublicFile(file) });
      }

      if (file.status !== 'ready') {
        return res.status(409).json({ error: `Cannot revoke file in status: ${file.status}` });
      }

      const claimRes = await dbPool.query(
        `UPDATE files
         SET status = 'revoked'
         WHERE id = $1 AND owner_id = $2 AND status = 'ready'
         RETURNING id, name, size, mime_type, part_size, status, share_code, expires_at`,
        [fileId, userId]
      );

      if (claimRes.rows.length === 0) {
        const latestRes = await dbPool.query(
          'SELECT id, name, size, mime_type, part_size, status, share_code, expires_at FROM files WHERE id = $1 AND owner_id = $2',
          [fileId, userId]
        );
        if (latestRes.rows.length === 0) {
          return res.status(404).json({ error: 'File not found' });
        }
        const latest = latestRes.rows[0];
        if (latest.status === 'revoked') {
          return res.status(200).json({ file: toPublicFile(latest) });
        }
        return res.status(409).json({ error: `Cannot revoke file in status: ${latest.status}` });
      }

      try {
        await dbPool.query(
          "INSERT INTO transfer_history (file_id, user_id, type, result) VALUES ($1, $2, 'revoke', 'success')",
          [fileId, userId]
        );
      } catch (histErr) {
        console.warn('History insert failed after revoke:', histErr?.message);
      }

      return res.status(200).json({ file: toPublicFile(claimRes.rows[0]) });
    } catch (err) {
      console.error('Revoke error:', err);
      return res.status(500).json({ error: 'Failed to revoke file' });
    }
  });

  /**
   * GET /api/files
   * Purpose: List user's files
   */
  router.get('/', async (req, res) => {
    try {
      const result = await dbPool.query(
        'SELECT id, name, size, mime_type, status, share_code, expires_at, created_at FROM files WHERE owner_id = $1 ORDER BY created_at DESC',
        [req.session.userId]
      );
      res.json({ files: result.rows });
    } catch (err) {
      console.error('Get files error:', err);
      res.status(500).json({ error: 'Failed to fetch files' });
    }
  });

  /**
   * GET /api/files/:id
   * Purpose: Fetch file status and reconcile in-progress uploads against Backblaze B2 listParts
   */
  router.get('/:id', async (req, res) => {
    const fileId = parseFileId(req.params.id);
    if (!fileId) return res.status(404).json({ error: 'File not found' });
    const userId = req.session.userId;

    try {
      const fileRes = await dbPool.query(
        'SELECT id, name, size, mime_type, storage_key, upload_id, part_size, status, share_code, expires_at, created_at FROM files WHERE id = $1 AND owner_id = $2',
        [fileId, userId]
      );

      if (fileRes.rows.length === 0) return res.status(404).json({ error: 'File not found' });
      let activeFile = fileRes.rows[0];

      const partsRes = await dbPool.query(
        'SELECT part_number, size, md5, etag FROM parts WHERE file_id = $1 ORDER BY part_number ASC',
        [fileId]
      );
      let partsRows = partsRes.rows;

      if (activeFile.status === 'uploading' && activeFile.upload_id) {
        let b2Parts;
        try {
          b2Parts = await storage.listParts({
            key: activeFile.storage_key,
            uploadId: activeFile.upload_id,
          });
        } catch (err) {
          if (!isNoSuchUploadError(err)) {
            throw err;
          }
          const latestRes = await dbPool.query(
            'SELECT id, name, size, mime_type, part_size, status, share_code, expires_at, created_at FROM files WHERE id = $1 AND owner_id = $2',
            [fileId, userId]
          );
          if (latestRes.rows.length === 0) {
            return res.status(404).json({ error: 'File not found' });
          }
          const latest = latestRes.rows[0];
          if (latest.status !== 'uploading') {
            const latestPartsRes = await dbPool.query(
              'SELECT part_number, size, md5, etag FROM parts WHERE file_id = $1 ORDER BY part_number ASC',
              [fileId]
            );
            const latestParts = latestPartsRes.rows;
            return res.status(200).json({
              file: toPublicFile(latest),
              parts: latestParts,
              uploadedParts: latestParts.filter((p) => Boolean(p.etag)),
            });
          }
          return res.status(409).json({ error: 'Upload session no longer exists in storage' });
        }

        if (Array.isArray(b2Parts)) {
          const partByNumber = new Map(partsRows.map((row) => [Number(row.part_number), row]));

          for (const b2Part of b2Parts) {
            const partNum = Number(b2Part?.PartNumber);
            const b2Size = Number(b2Part?.Size);
            const cleanEtag = typeof b2Part?.ETag === 'string' ? b2Part.ETag.trim() : '';
            const dbPart = partByNumber.get(partNum);

            const isValidEtag =
              cleanEtag.length > 0 &&
              cleanEtag.length <= 256 &&
              !/[\s\x00-\x1f\x7f]/.test(cleanEtag);

            if (!dbPart || b2Size !== Number(dbPart.size) || !isValidEtag || dbPart.etag === cleanEtag) {
              continue;
            }

            // Treat Backblaze B2 listParts as authoritative so stale DB ETags self-heal on reconciliation
            const updateRes = await dbPool.query(
              `UPDATE parts p
               SET etag = $1
               FROM files f
               WHERE p.file_id = $2
                 AND p.part_number = $3
                 AND f.id = p.file_id
                 AND f.owner_id = $4
                 AND f.status = 'uploading'
               RETURNING p.part_number, p.size, p.md5, p.etag`,
              [cleanEtag, fileId, partNum, userId]
            );

            if (updateRes.rows.length === 1) {
              dbPart.etag = updateRes.rows[0].etag;
            } else {
              const latestRes = await dbPool.query(
                'SELECT id, name, size, mime_type, part_size, status, share_code, expires_at, created_at FROM files WHERE id = $1 AND owner_id = $2',
                [fileId, userId]
              );
              if (latestRes.rows.length === 0) {
                return res.status(404).json({ error: 'File not found' });
              }
              activeFile = latestRes.rows[0];
              const latestPartsRes = await dbPool.query(
                'SELECT part_number, size, md5, etag FROM parts WHERE file_id = $1 ORDER BY part_number ASC',
                [fileId]
              );
              partsRows = latestPartsRes.rows;
              break;
            }
          }
        }
      }

      return res.status(200).json({
        file: toPublicFile(activeFile),
        parts: partsRows,
        uploadedParts: partsRows.filter((p) => Boolean(p.etag)),
      });
    } catch (err) {
      console.error('Get file status error:', err);
      return res.status(500).json({ error: 'Failed to fetch upload status' });
    }
  });

  /**
   * DELETE /api/files/:id
   * Purpose: Remove a file record and storage object
   */
  router.delete('/:id', async (req, res) => {
    const fileId = parseFileId(req.params.id);
    if (!fileId) return res.status(404).json({ error: 'File not found' });
    const userId = req.session.userId;

    try {
      const result = await dbPool.query(
        'SELECT storage_key, upload_id, status FROM files WHERE id = $1 AND owner_id = $2',
        [fileId, userId]
      );

      if (result.rows.length === 0) return res.status(404).json({ error: 'File not found' });
      const file = result.rows[0];

      if (file.status === 'completing') {
        return res.status(409).json({ error: 'Cannot delete file while completion is in progress' });
      }

      let expectedDeleteStatus = file.status;

      if (file.status === 'uploading') {
        const claimRes = await dbPool.query(
          `UPDATE files
           SET status = 'cancelled'
           WHERE id = $1 AND owner_id = $2 AND status = 'uploading'
           RETURNING id`,
          [fileId, userId]
        );
        if (claimRes.rows.length === 0) {
          return res.status(409).json({ error: 'Cannot delete file while its status is changing' });
        }
        expectedDeleteStatus = 'cancelled';

        if (file.upload_id) {
          try {
            await storage.abortMultipartUpload({ key: file.storage_key, uploadId: file.upload_id });
          } catch (err) {
            if (isNoSuchUploadError(err) || isNotFoundStorageError(err)) {
              console.warn('Abort failed during delete (already absent):', err.message);
            } else {
              try {
                await dbPool.query(
                  `UPDATE files
                   SET status = 'uploading'
                   WHERE id = $1 AND owner_id = $2 AND status = 'cancelled'`,
                  [fileId, userId]
                );
              } catch (restoreErr) {
                console.warn('Failed to restore status after delete abort error:', restoreErr.message);
              }
              console.error('Delete abort error:', err);
              return res.status(500).json({ error: 'Failed to abort upload in storage. Please try again.' });
            }
          }
        }
      } else if (file.status === 'ready' || file.status === 'revoked' || file.status === 'expired') {
        try {
          await storage.deleteObject({ key: file.storage_key });
        } catch (err) {
          if (isNotFoundStorageError(err)) {
            console.warn('Delete object already absent in storage:', err.message);
          } else {
            console.error('Delete object error:', err);
            return res.status(500).json({ error: 'Failed to delete file from storage. Please try again.' });
          }
        }
      }

      const deleteRes = await dbPool.query(
        'DELETE FROM files WHERE id = $1 AND owner_id = $2 AND status = $3 RETURNING id',
        [fileId, userId, expectedDeleteStatus]
      );
      if (deleteRes.rows.length === 0) {
        return res.status(409).json({ error: 'Cannot delete file because its status changed' });
      }

      res.json({ success: true });
    } catch (err) {
      console.error('Delete error:', err);
      res.status(500).json({ error: 'Failed to delete file' });
    }
  });

  return router;
}

export default createFilesRouter();

