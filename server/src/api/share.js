import express from 'express';
import { pool } from '../config/db.js';
import { codeLookupLimiter } from '../middleware/rateLimit.js';
import { getDownloadUrl } from '../services/r2.js';

const router = express.Router();

// Apply codeLookupLimiter to all routes in this router (10 per minute per IP)
router.use(codeLookupLimiter);

/**
 * GET /api/share/:code
 * Purpose: Get file metadata by share code
 */
router.get('/:code', async (req, res) => {
  const code = req.params.code.trim().toUpperCase();

  try {
    const result = await pool.query(
      `SELECT id, name, size, mime_type, status, expires_at 
       FROM files 
       WHERE share_code = $1`,
      [code]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Invalid share code' });
    }

    const file = result.rows[0];

    if (file.status !== 'ready') {
      return res.status(404).json({ error: 'File is not available' });
    }

    if (new Date(file.expires_at) <= new Date()) {
      return res.status(410).json({ error: 'Share code has expired' });
    }

    res.json({
      file: {
        name: file.name,
        size: file.size,
        mime_type: file.mime_type,
        expires_at: file.expires_at
      }
    });
  } catch (err) {
    console.error('Share lookup error:', err);
    res.status(500).json({ error: 'Failed to look up share code' });
  }
});

/**
 * POST /api/share/:code/download
 * Purpose: Get a signed download URL
 */
router.post('/:code/download', async (req, res) => {
  const code = req.params.code.trim().toUpperCase();
  const userId = req.session?.userId || null;

  try {
    const result = await pool.query(
      `SELECT id, name, size, storage_key, status, expires_at 
       FROM files 
       WHERE share_code = $1`,
      [code]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Invalid share code' });
    }

    const file = result.rows[0];

    if (file.status !== 'ready') {
      return res.status(404).json({ error: 'File is not available' });
    }

    if (new Date(file.expires_at) <= new Date()) {
      return res.status(410).json({ error: 'Share code has expired' });
    }

    const url = await getDownloadUrl({
      key: file.storage_key,
      filename: file.name
    });

    // Log history
    await pool.query(
      "INSERT INTO transfer_history (file_id, user_id, type, result) VALUES ($1, $2, 'download', 'success')",
      [file.id, userId]
    );

    res.json({
      url,
      name: file.name,
      size: file.size,
      expiresAt: new Date(Date.now() + 5 * 60 * 1000).toISOString() // Signed URL valid for 5 mins
    });
  } catch (err) {
    console.error('Download error:', err);
    res.status(500).json({ error: 'Failed to generate download link' });
  }
});

export default router;
