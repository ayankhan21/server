import { Router } from 'express';
import { query } from '../db/pool.js';
import { asyncHandler, forbidden, notFound } from '../middleware/errors.js';
import { parseId, requireBody, stringField } from '../lib/validate.js';
import { COMMENT_SELECT, toComment } from '../lib/serializers.js';

// Mounted at /api
const router = Router();

async function assertPostExists(postId) {
  const { rowCount } = await query('SELECT 1 FROM posts WHERE id = $1', [postId]);
  if (rowCount === 0) throw notFound('Post not found');
}

router.get('/posts/:id/comments', asyncHandler(async (req, res) => {
  const postId = parseId(req.params.id, 'Post');
  await assertPostExists(postId);
  const { rows } = await query(
    `${COMMENT_SELECT} WHERE cm.post_id = $1 ORDER BY cm.created_at ASC, cm.id ASC`,
    [postId],
  );
  res.json(rows.map(toComment));
}));

router.post('/posts/:id/comments', asyncHandler(async (req, res) => {
  const postId = parseId(req.params.id, 'Post');
  await assertPostExists(postId);
  const body = stringField(requireBody(req), 'body', { min: 1, max: 2000 });
  const inserted = await query(
    'INSERT INTO comments (post_id, author_id, body) VALUES ($1, $2, $3) RETURNING id',
    [postId, req.userId, body],
  );
  const { rows } = await query(`${COMMENT_SELECT} WHERE cm.id = $1`, [inserted.rows[0].id]);
  res.status(201).json(toComment(rows[0]));
}));

router.delete('/comments/:id', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id, 'Comment');
  const { rows } = await query('SELECT author_id FROM comments WHERE id = $1', [id]);
  if (rows.length === 0) throw notFound('Comment not found');
  if (rows[0].author_id !== req.userId) throw forbidden('Only the author can delete this comment');
  await query('DELETE FROM comments WHERE id = $1', [id]);
  res.status(204).end();
}));

export default router;
