import { Router } from 'express';
import { query } from '../db/pool.js';
import { asyncHandler, badRequest, forbidden, notFound } from '../middleware/errors.js';
import { parseId, requireBody, stringField } from '../lib/validate.js';
import { POST_SELECT, USER_COLUMNS, toPost, toUser } from '../lib/serializers.js';

const router = Router();

router.get('/', asyncHandler(async (req, res) => {
  const { rows } = await query(`SELECT ${USER_COLUMNS} FROM users u ORDER BY u.id`);
  res.json(rows.map(toUser));
}));

router.get('/:id', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id, 'User');
  const { rows } = await query(
    `SELECT ${USER_COLUMNS},
            (SELECT count(*)::int FROM posts WHERE author_id = u.id) AS posts_count,
            (SELECT count(*)::int FROM reactions r JOIN posts p ON p.id = r.post_id
              WHERE p.author_id = u.id AND r.value = 1) AS likes_received,
            (SELECT count(*)::int FROM comments WHERE author_id = u.id) AS comments_count
     FROM users u WHERE u.id = $1`,
    [id],
  );
  if (rows.length === 0) throw notFound('User not found');
  const row = rows[0];
  res.json({
    ...toUser(row),
    stats: { posts: row.posts_count, likesReceived: row.likes_received, comments: row.comments_count },
  });
}));

router.patch('/:id', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id, 'User');
  const exists = await query('SELECT 1 FROM users WHERE id = $1', [id]);
  if (exists.rowCount === 0) throw notFound('User not found');
  if (req.userId !== id) throw forbidden('You can only edit your own profile');

  const body = requireBody(req);
  const displayName = stringField(body, 'displayName', { min: 1, max: 50, optional: true });
  const bio = stringField(body, 'bio', { min: 0, max: 280, optional: true });
  if (displayName === undefined && bio === undefined) {
    throw badRequest('Provide at least one of displayName, bio');
  }

  const { rows } = await query(
    `UPDATE users u SET display_name = COALESCE($2, display_name), bio = COALESCE($3, bio)
     WHERE id = $1 RETURNING ${USER_COLUMNS}`,
    [id, displayName ?? null, bio ?? null],
  );
  res.json(toUser(rows[0]));
}));

router.get('/:id/posts', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id, 'User');
  const exists = await query('SELECT 1 FROM users WHERE id = $1', [id]);
  if (exists.rowCount === 0) throw notFound('User not found');
  const { rows } = await query(
    `${POST_SELECT} WHERE p.author_id = $2 ORDER BY p.created_at DESC, p.id DESC`,
    [req.userId, id],
  );
  res.json(rows.map(toPost));
}));

export default router;
