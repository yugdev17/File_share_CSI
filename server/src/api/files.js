import express from 'express';
import { v4 as uuidv4 } from 'uuid';
import { pool } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';
import { createMultipartUpload, getUploadPartUrl, completeMultipartUpload, abortMultipartUpload, deleteObject } from '../services/r2.js';
import { generateShareCode } from '../utils/shareCode.js';
import { parsePositiveInt, parseFileId } from '../utils/validation.js';

const router = express.Router();

// Apply requireAuth to all routes in this router
router.use(requireAuth);

/**
 * POST /api/files/init
 * Purpose: Start an upload and get an upload ID
 */
router.post('/init', async (req, res) => {
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
    return res.status(400).json({ error: 'Invalid request body' });
  }

  const { name, size, mimeType, partSize, idempotencyKey, expiresInHours = 24 } = req.body;

  // Validation
  if (typeof name !== 'string') {
    return res.status(400).json({ error: 'Valid file name is required (1-255 characters)' });
  }
  const cleanName = name.trim().replace(/[/\\]/g, '_'); // Strip path separators
  if (!cleanName || cleanName.length > 255) {
    return res.status(400).json({ error: 'Valid file name is required (1-255 characters)' });
  }

  const parsedSize = parsePositiveInt(size, { min: 1, max: 500 * 1024 * 1024 });
  if (!parsedSize) {
    return res.status(400).json({ error: 'Size must be between 1 byte and 500 MB' });
  }

  const parsedPartSize = parsePositiveInt(partSize, { min: 5 * 1024 * 1024, max: 100 * 1024 * 1024 });
  if (!parsedPartSize) {
    return res.status(400).json({ error: 'Part size must be between 5 MiB and 100 MiB' });
  }

  const hours = parsePositiveInt(expiresInHours, { min: 1, max: 168 });
  if (!hours) {
    return res.status(400).json({ error: 'Expiry must be between 1 and 168 hours' });
  }

  if (mimeType !== undefined && mimeType !== null && typeof mimeType !== 'string') {
    return res.status(400).json({ error: 'Invalid mimeType' });
  }

  let normalizedIdempotencyKey = null;
  if (idempotencyKey !== undefined && idempotencyKey !== null) {
    if (typeof idempotencyKey !== 'string' || !idempotencyKey.trim() || idempotencyKey.length > 128) {
      return res.status(400).json({ error: 'Invalid idempotencyKey' });
    }
    normalizedIdempotencyKey = idempotencyKey.trim();
  }

  const userId = req.session.userId;

  try {
    // Check for existing idempotency key
    if (normalizedIdempotencyKey) {
      const existing = await pool.query(
        'SELECT id, name, size, mime_type, status, expires_at FROM files WHERE owner_id = $1 AND idempotency_key = $2',
        [userId, normalizedIdempotencyKey]
      );
      if (existing.rows.length > 0) {
        const file = existing.rows[0];
        const partsRes = await pool.query(
          'SELECT part_number, size, etag FROM parts WHERE file_id = $1 ORDER BY part_number ASC',
          [file.id]
        );
        return res.json({ file, uploadedParts: partsRes.rows });
      }
    }

    const storageKey = uuidv4();
    const uploadId = await createMultipartUpload({ key: storageKey, contentType: mimeType || 'application/octet-stream' });

    const result = await pool.query(
      `INSERT INTO files 
       (owner_id, name, size, mime_type, storage_key, upload_id, part_size, status, idempotency_key, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'uploading', $8, NOW() + $9 * interval '1 hour')
       RETURNING id, name, size, mime_type, status, expires_at`,
      [userId, cleanName, parsedSize, mimeType, storageKey, uploadId, parsedPartSize, normalizedIdempotencyKey, hours]
    );

    res.status(201).json({ file: result.rows[0], uploadedParts: [] });
  } catch (err) {
    console.error('File init error:', err);
    res.status(500).json({ error: 'Failed to initialize upload' });
  }
});

/**
 * POST /api/files/:id/part-url
 * Purpose: Get a presigned URL for a specific part
 */
router.post('/:id/part-url', async (req, res) => {
  const fileId = parseFileId(req.params.id);
  if (!fileId) return res.status(404).json({ error: 'File not found' });

  const { partNumber } = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  const userId = req.session.userId;

  const num = parsePositiveInt(partNumber, { min: 1, max: 10000 });
  if (!num) {
    return res.status(400).json({ error: 'Invalid part number (1-10000)' });
  }

  try {
    const result = await pool.query(
      'SELECT storage_key, upload_id, status FROM files WHERE id = $1 AND owner_id = $2',
      [fileId, userId]
    );

    if (result.rows.length === 0) return res.status(404).json({ error: 'File not found' });
    const file = result.rows[0];

    if (file.status !== 'uploading') {
      return res.status(400).json({ error: `Cannot get part URL for file in status: ${file.status}` });
    }

    const url = await getUploadPartUrl({
      key: file.storage_key,
      uploadId: file.upload_id,
      partNumber: num
    });

    res.json({ url, partNumber: num });
  } catch (err) {
    console.error('Part URL error:', err);
    res.status(500).json({ error: 'Failed to generate part URL' });
  }
});

/**
 * POST /api/files/:id/parts
 * Purpose: Record a finished part
 */
router.post('/:id/parts', async (req, res) => {
  const fileId = parseFileId(req.params.id);
  if (!fileId) return res.status(404).json({ error: 'File not found' });

  const { partNumber, size, md5, etag } = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  const userId = req.session.userId;

  const num = parsePositiveInt(partNumber, { min: 1, max: 10000 });
  const sz = parsePositiveInt(size, { min: 1, max: 100 * 1024 * 1024 });
  const cleanMd5 = typeof md5 === 'string' ? md5.trim() : '';
  const cleanEtag = typeof etag === 'string' ? etag.trim() : '';
  if (!num || !sz || !cleanMd5 || !cleanEtag) {
    return res.status(400).json({ error: 'Valid partNumber, size, md5, and etag are required' });
  }

  try {
    const fileCheck = await pool.query(
      'SELECT status FROM files WHERE id = $1 AND owner_id = $2',
      [fileId, userId]
    );
    if (fileCheck.rows.length === 0) return res.status(404).json({ error: 'File not found' });
    if (fileCheck.rows[0].status !== 'uploading') {
      return res.status(400).json({ error: 'Upload is not in progress' });
    }

    const result = await pool.query(
      `INSERT INTO parts (file_id, part_number, size, md5, etag)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (file_id, part_number) 
       DO UPDATE SET size = EXCLUDED.size, md5 = EXCLUDED.md5, etag = EXCLUDED.etag
       RETURNING file_id, part_number, size, md5, etag`,
      [fileId, num, sz, cleanMd5, cleanEtag]
    );

    res.json({ part: result.rows[0] });
  } catch (err) {
    console.error('Part record error:', err);
    res.status(500).json({ error: 'Failed to record part' });
  }
});


/**
 * POST /api/files/:id/complete
 * Purpose: Complete the multipart upload and issue a share code
 */
router.post('/:id/complete', async (req, res) => {
  const fileId = parseFileId(req.params.id);
  if (!fileId) return res.status(404).json({ error: 'File not found' });
  const userId = req.session.userId;

  try {
    const fileRes = await pool.query(
      'SELECT storage_key, upload_id, status, name FROM files WHERE id = $1 AND owner_id = $2',
      [fileId, userId]
    );

    if (fileRes.rows.length === 0) return res.status(404).json({ error: 'File not found' });
    const file = fileRes.rows[0];

    if (file.status !== 'uploading') {
      return res.status(400).json({ error: 'File is not in uploading status' });
    }

    const partsRes = await pool.query(
      'SELECT part_number as "PartNumber", etag as "ETag" FROM parts WHERE file_id = $1 ORDER BY part_number ASC',
      [fileId]
    );

    if (partsRes.rows.length === 0) {
      return res.status(400).json({ error: 'No parts uploaded for this file' });
    }

    // Complete multipart upload
    await completeMultipartUpload({
      key: file.storage_key,
      uploadId: file.upload_id,
      parts: partsRes.rows
    });

    // Update status and generate share code
    let shareCode;
    let success = false;
    let attempts = 0;

    while (!success && attempts < 5) {
      try {
        shareCode = generateShareCode();
        await pool.query(
          "UPDATE files SET status = 'ready', share_code = $1 WHERE id = $2",
          [shareCode, fileId]
        );
        success = true;
      } catch (err) {
        if (err.code === '23505') { // Unique violation
          attempts++;
        } else {
          throw err;
        }
      }
    }

    if (!success) throw new Error('Failed to generate unique share code after 5 attempts');

    // Record history
    await pool.query(
      "INSERT INTO transfer_history (file_id, user_id, type, result) VALUES ($1, $2, 'upload', 'success')",
      [fileId, userId]
    );

    const finalFile = await pool.query(
      'SELECT id, name, size, mime_type, status, share_code, expires_at FROM files WHERE id = $1',
      [fileId]
    );

    res.json({ file: finalFile.rows[0] });
  } catch (err) {
    console.error('Complete upload error:', err);
    res.status(500).json({ error: 'Failed to complete upload' });
  }
});

/**
 * POST /api/files/:id/abort
 * Purpose: Cancel an upload in progress
 */
router.post('/:id/abort', async (req, res) => {
  const fileId = parseFileId(req.params.id);
  if (!fileId) return res.status(404).json({ error: 'File not found' });
  const userId = req.session.userId;

  try {
    const result = await pool.query(
      'SELECT storage_key, upload_id, status FROM files WHERE id = $1 AND owner_id = $2',
      [fileId, userId]
    );

    if (result.rows.length === 0) return res.status(404).json({ error: 'File not found' });
    const file = result.rows[0];

    if (file.status === 'uploading' && file.upload_id) {
      try {
        await abortMultipartUpload({ key: file.storage_key, uploadId: file.upload_id });
      } catch (err) {
        console.warn('Abort failed (might already be aborted):', err.message);
      }
    }

    await pool.query("UPDATE files SET status = 'failed' WHERE id = $1", [fileId]);
    
    await pool.query(
      "INSERT INTO transfer_history (file_id, user_id, type, result) VALUES ($1, $2, 'upload', 'aborted')",
      [fileId, userId]
    );

    const updated = await pool.query(
      'SELECT id, name, size, status FROM files WHERE id = $1',
      [fileId]
    );

    res.json({ file: updated.rows[0] });
  } catch (err) {
    console.error('Abort error:', err);
    res.status(500).json({ error: 'Failed to abort upload' });
  }
});

/**
 * GET /api/files
 * Purpose: List user's files
 */
router.get('/', async (req, res) => {
  try {
    const result = await pool.query(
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
 * DELETE /api/files/:id
 * Purpose: Remove a file record and storage object
 */
router.delete('/:id', async (req, res) => {
  const fileId = parseFileId(req.params.id);
  if (!fileId) return res.status(404).json({ error: 'File not found' });
  const userId = req.session.userId;

  try {
    const result = await pool.query(
      'SELECT storage_key, upload_id, status FROM files WHERE id = $1 AND owner_id = $2',
      [fileId, userId]
    );

    if (result.rows.length === 0) return res.status(404).json({ error: 'File not found' });
    const file = result.rows[0];

    if (file.status === 'uploading' && file.upload_id) {
      try {
        await abortMultipartUpload({ key: file.storage_key, uploadId: file.upload_id });
      } catch (err) {}
    } else if (file.status === 'ready' || file.status === 'revoked') {
      try {
        await deleteObject({ key: file.storage_key });
      } catch (err) {}
    }

    await pool.query('DELETE FROM parts WHERE file_id = $1', [fileId]);
    await pool.query('DELETE FROM files WHERE id = $1', [fileId]);

    res.json({ success: true });
  } catch (err) {
    console.error('Delete error:', err);
    res.status(500).json({ error: 'Failed to delete file' });
  }
});

export default router;

