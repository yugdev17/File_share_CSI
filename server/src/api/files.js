import express from 'express';
import { v4 as uuidv4 } from 'uuid';
import { pool } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';
import { createMultipartUpload, getUploadPartUrl, completeMultipartUpload, abortMultipartUpload, deleteObject } from '../services/r2.js';
import { generateShareCode } from '../utils/shareCode.js';

const router = express.Router();

// Apply requireAuth to all routes in this router
router.use(requireAuth);

/**
 * POST /api/files/init
 * Purpose: Start an upload and get an upload ID
 */
router.post('/init', async (req, res) => {
  const { name, size, mimeType, partSize, idempotencyKey, expiresInHours = 24 } = req.body;

  // Validation
  if (!name || typeof name !== 'string') {
    return res.status(400).json({ error: 'Valid file name is required' });
  }
  const cleanName = name.replace(/[/\\]/g, '_'); // Strip path separators

  const parsedSize = parseInt(size);
  if (isNaN(parsedSize) || parsedSize <= 0 || parsedSize > 500 * 1024 * 1024) {
    return res.status(400).json({ error: 'Size must be between 1 byte and 500 MB' });
  }

  const parsedPartSize = parseInt(partSize);
  if (isNaN(parsedPartSize) || parsedPartSize < 5 * 1024 * 1024 || parsedPartSize > 100 * 1024 * 1024) {
    return res.status(400).json({ error: 'Part size must be between 5 MiB and 100 MiB' });
  }

  const hours = parseInt(expiresInHours);
  if (isNaN(hours) || hours < 1 || hours > 168) {
    return res.status(400).json({ error: 'Expiry must be between 1 and 168 hours' });
  }

  const userId = req.session.userId;

  try {
    // Check for existing idempotency key
    if (idempotencyKey) {
      const existing = await pool.query(
        'SELECT id, name, size, mime_type, status, expires_at FROM files WHERE owner_id = $1 AND idempotency_key = $2',
        [userId, idempotencyKey]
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
      [userId, cleanName, parsedSize, mimeType, storageKey, uploadId, parsedPartSize, idempotencyKey, hours]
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
  const { id } = req.params;
  const { partNumber } = req.body;
  const userId = req.session.userId;

  const num = parseInt(partNumber);
  if (isNaN(num) || num < 1 || num > 10000) {
    return res.status(400).json({ error: 'Invalid part number (1-10000)' });
  }

  try {
    const result = await pool.query(
      'SELECT storage_key, upload_id, status FROM files WHERE id = $1 AND owner_id = $2',
      [id, userId]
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
  const { id } = req.params;
  const { partNumber, size, md5, etag } = req.body;
  const userId = req.session.userId;

  const num = parseInt(partNumber);
  const sz = parseInt(size);
  if (isNaN(num) || isNaN(sz) || !md5 || !etag) {
    return res.status(400).json({ error: 'partNumber, size, md5, and etag are required' });
  }

  try {
    const fileCheck = await pool.query(
      'SELECT status FROM files WHERE id = $1 AND owner_id = $2',
      [id, userId]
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
       RETURNING *`,
      [id, num, sz, md5, etag]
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
  const { id } = req.params;
  const userId = req.session.userId;

  try {
    const fileRes = await pool.query(
      'SELECT storage_key, upload_id, status, name FROM files WHERE id = $1 AND owner_id = $2',
      [id, userId]
    );

    if (fileRes.rows.length === 0) return res.status(404).json({ error: 'File not found' });
    const file = fileRes.rows[0];

    if (file.status !== 'uploading') {
      return res.status(400).json({ error: 'File is not in uploading status' });
    }

    const partsRes = await pool.query(
      'SELECT part_number as "PartNumber", etag as "ETag" FROM parts WHERE file_id = $1 ORDER BY part_number ASC',
      [id]
    );

    if (partsRes.rows.length === 0) {
      return res.status(400).json({ error: 'No parts uploaded for this file' });
    }

    // Call R2 to complete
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
          [shareCode, id]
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
      [id, userId]
    );

    const finalFile = await pool.query(
      'SELECT id, name, size, mime_type, status, share_code, expires_at FROM files WHERE id = $1',
      [id]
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
  const { id } = req.params;
  const userId = req.session.userId;

  try {
    const result = await pool.query(
      'SELECT storage_key, upload_id, status FROM files WHERE id = $1 AND owner_id = $2',
      [id, userId]
    );

    if (result.rows.length === 0) return res.status(404).json({ error: 'File not found' });
    const file = result.rows[0];

    if (file.status === 'uploading' && file.upload_id) {
      try {
        await abortMultipartUpload({ key: file.storage_key, uploadId: file.upload_id });
      } catch (err) {
        console.warn('R2 abort failed (might already be aborted):', err.message);
      }
    }

    await pool.query("UPDATE files SET status = 'failed' WHERE id = $1", [id]);
    
    await pool.query(
      "INSERT INTO transfer_history (file_id, user_id, type, result) VALUES ($1, $2, 'upload', 'aborted')",
      [id, userId]
    );

    const updated = await pool.query(
      'SELECT id, name, size, status FROM files WHERE id = $1',
      [id]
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
  const { id } = req.params;
  const userId = req.session.userId;

  try {
    const result = await pool.query(
      'SELECT storage_key, upload_id, status FROM files WHERE id = $1 AND owner_id = $2',
      [id, userId]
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

    await pool.query('DELETE FROM parts WHERE file_id = $1', [id]);
    await pool.query('DELETE FROM files WHERE id = $1', [id]);

    res.json({ success: true });
  } catch (err) {
    console.error('Delete error:', err);
    res.status(500).json({ error: 'Failed to delete file' });
  }
});

export default router;

