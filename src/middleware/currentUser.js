import { query } from '../db/pool.js';
import { asyncHandler, unauthorized } from './errors.js';

const MUTATING = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);

/**
 * Resolves X-User-Id into req.userId (number | null).
 * Mutating requests require a valid, existing user (401 otherwise).
 */
export const currentUser = asyncHandler(async (req, res, next) => {
  req.userId = null;
  const raw = req.get('X-User-Id');
  if (raw !== undefined && /^\d+$/.test(raw.trim())) {
    const id = Number(raw.trim());
    if (Number.isSafeInteger(id) && id <= 2147483647) {
      const { rowCount } = await query('SELECT 1 FROM users WHERE id = $1', [id]);
      if (rowCount > 0) req.userId = id;
    }
  }
  if (MUTATING.has(req.method) && req.userId === null) throw unauthorized();
  next();
});
