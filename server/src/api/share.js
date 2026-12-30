import express from 'express';
import { pool } from '../config/db.js';
import { codeLookupLimiter } from '../middleware/rateLimit.js';
import { getDownloadUrl } from '../services/storage.js';
import { SHARE_CODE_LENGTH } from '../utils/shareCode.js';

export const SHARE_UNAVAILABLE_ERROR = 'Share code is invalid or no longer available';

function normalizeShareCode(raw) {
  return typeof raw === 'string' ? raw.trim().toUpperCase() : '';
}

function isShareFileAvailable(file) {
  if (!file || file.status !== 'ready' || file.expires_at == null) {
    return false;
  }
  const expMs = new Date(file.expires_at).getTime();
  return Number.isFinite(expMs) && expMs > Date.now();
}

export function createShareRouter({
  dbPool = pool,
  storage = { getDownloadUrl },
  limiter = codeLookupLimiter,
} = {}) {
  const router = express.Router();

  // Apply codeLookupLimiter to all routes in this router (10 per minute per IP)
  if (limiter) {
    router.use(limiter);
  }

  /**
   * GET /api/share/:code
   * Purpose: Get file metadata by share code
   */
  router.get('/:code', async (req, res) => {
    const code = normalizeShareCode(req.params.code);

    if (!code || code.length !== SHARE_CODE_LENGTH) {
      return res.status(404).json({ error: SHARE_UNAVAILABLE_ERROR });
    }

    try {
      const result = await dbPool.query(
        `SELECT id, name, size, mime_type, status, expires_at
         FROM files
         WHERE share_code = $1`,
        [code]
      );

      if (result.rows.length === 0 || !isShareFileAvailable(result.rows[0])) {
        return res.status(404).json({ error: SHARE_UNAVAILABLE_ERROR });
      }

      const file = result.rows[0];

      return res.json({
        file: {
          name: file.name,
          size: file.size,
          mime_type: file.mime_type,
          expires_at: file.expires_at,
        },
      });
    } catch (err) {
      console.error('Share lookup error:', err);
      return res.status(500).json({ error: 'Failed to look up share code' });
    }
  });

  /**
   * POST /api/share/:code/download
   * Purpose: Get a signed download URL
   */
  router.post('/:code/download', async (req, res) => {
    const code = normalizeShareCode(req.params.code);
    const userId = req.session?.userId ?? null;

    if (!code || code.length !== SHARE_CODE_LENGTH) {
      return res.status(404).json({ error: SHARE_UNAVAILABLE_ERROR });
    }

    try {
      const result = await dbPool.query(
        `SELECT id, name, size, storage_key, status, expires_at
         FROM files
         WHERE share_code = $1`,
        [code]
      );

      if (result.rows.length === 0 || !isShareFileAvailable(result.rows[0])) {
        return res.status(404).json({ error: SHARE_UNAVAILABLE_ERROR });
      }

      const file = result.rows[0];

      const url = await storage.getDownloadUrl({
        key: file.storage_key,
        filename: file.name,
        expiresIn: 300,
      });

      // Log history (non-fatal if history insert fails)
      try {
        await dbPool.query(
          "INSERT INTO transfer_history (file_id, user_id, type, result) VALUES ($1, $2, 'download', 'success')",
          [file.id, userId]
        );
      } catch (histErr) {
        console.warn('Download history insert failed:', histErr?.message);
      }

      return res.json({
        url,
        name: file.name,
        size: file.size,
        expiresAt: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
      });
    } catch (err) {
      console.error('Download error:', err);
      return res.status(500).json({ error: 'Failed to generate download link' });
    }
  });

  return router;
}

export default createShareRouter();
