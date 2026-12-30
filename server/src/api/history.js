import express from 'express';
import { pool } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';

export const HISTORY_LIMIT = 50;

export function createHistoryRouter({ dbPool = pool } = {}) {
  const router = express.Router();

  router.use(requireAuth);

  /**
   * GET /api/history
   * Purpose: List the latest transfer history events for the authenticated user's files
   */
  router.get('/', async (req, res) => {
    try {
      const result = await dbPool.query(
        `SELECT
           th.id,
           th.file_id,
           th.user_id,
           th.type,
           th.result,
           th.created_at,
           f.name AS file_name,
           f.size AS file_size,
           f.status AS file_status,
           f.share_code
         FROM transfer_history th
         LEFT JOIN files f ON f.id = th.file_id
         WHERE f.owner_id = $1 OR (th.file_id IS NULL AND th.user_id = $1)
         ORDER BY th.created_at DESC, th.id DESC
         LIMIT $2`,
        [req.session.userId, HISTORY_LIMIT]
      );

      const events = result.rows.map((row) => ({
        id: row.id,
        file_id: row.file_id,
        file_name: row.file_name || null,
        file_size: row.file_size ?? null,
        file_status: row.file_status || null,
        share_code: row.share_code || null,
        type: row.type,
        result: row.result,
        is_anonymous: row.user_id === null,
        created_at: row.created_at,
      }));

      return res.json({ events });
    } catch (err) {
      console.error('Get history error:', err);
      return res.status(500).json({ error: 'Failed to fetch transfer history' });
    }
  });

  return router;
}

export default createHistoryRouter();
