import { Router } from 'express';
import { query } from '../db/pool.js';
import { asyncHandler, badRequest, forbidden, notFound } from '../middleware/errors.js';
import { intQuery, parseId, requireBody, stringField } from '../lib/validate.js';
import { POST_SELECT, toPost } from '../lib/serializers.js';

const router = Router();

async function loadPost(postId, userId) {
  const { rows } = await query(`${POST_SELECT} WHERE p.id = $2`, [userId, postId]);
  if (rows.length === 0) throw notFound('Post not found');
  return toPost(rows[0]);
}

async function loadAuthorId(postId) {
  const { rows } = await query('SELECT author_id FROM posts WHERE id = $1', [postId]);
  if (rows.length === 0) throw notFound('Post not found');
  return rows[0].author_id;
}

router.get('/', asyncHandler(async (req, res) => {
  const limit = intQuery(req.query.limit, 'limit', { min: 1, max: 50, fallback: 20 });
  const offset = intQuery(req.query.offset, 'offset', { min: 0, max: Number.MAX_SAFE_INTEGER, fallback: 0 });
  const [items, total] = await Promise.all([
    query(`${POST_SELECT} ORDER BY p.created_at DESC, p.id DESC LIMIT $2 OFFSET $3`, [req.userId, limit, offset]),
    query('SELECT count(*)::int AS n FROM posts'),
  ]);
  res.json({ items: items.rows.map(toPost), total: total.rows[0].n, limit, offset });
}));

router.get('/:id', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id, 'Post');
  res.json(await loadPost(id, req.userId));
}));

router.post('/', asyncHandler(async (req, res) => {
  const body = requireBody(req);
  const title = stringField(body, 'title', { min: 1, max: 200 });
  const text = stringField(body, 'body', { min: 1, max: 10000 });
  const { rows } = await query(
    'INSERT INTO posts (author_id, title, body) VALUES ($1, $2, $3) RETURNING id',
    [req.userId, title, text],
  );
  res.status(201).json(await loadPost(rows[0].id, req.userId));
}));

router.patch('/:id', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id, 'Post');
  if ((await loadAuthorId(id)) !== req.userId) throw forbidden('Only the author can edit this post');

  const body = requireBody(req);
  const title = stringField(body, 'title', { min: 1, max: 200, optional: true });
  const text = stringField(body, 'body', { min: 1, max: 10000, optional: true });
  if (title === undefined && text === undefined) throw badRequest('Provide at least one of title, body');

  await query(
    `UPDATE posts SET title = COALESCE($2, title), body = COALESCE($3, body), updated_at = now()
     WHERE id = $1`,
    [id, title ?? null, text ?? null],
  );
  res.json(await loadPost(id, req.userId));
}));

router.delete('/:id', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id, 'Post');
  if ((await loadAuthorId(id)) !== req.userId) throw forbidden('Only the author can delete this post');
  await query('DELETE FROM posts WHERE id = $1', [id]);
  res.status(204).end();
}));

router.put('/:id/reaction', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id, 'Post');
  const body = requireBody(req);
  const { value } = body;
  if (value !== 1 && value !== -1 && value !== 0) throw badRequest('value must be 1, -1 or 0');
  await loadAuthorId(id); // 404 if missing

  if (value === 0) {
    await query('DELETE FROM reactions WHERE post_id = $1 AND user_id = $2', [id, req.userId]);
  } else {
    await query(
      `INSERT INTO reactions (post_id, user_id, value) VALUES ($1, $2, $3)
       ON CONFLICT (post_id, user_id) DO UPDATE SET value = EXCLUDED.value`,
      [id, req.userId, value],
    );
  }

  const { rows } = await query(
    `SELECT count(*) FILTER (WHERE value = 1)::int  AS likes,
            count(*) FILTER (WHERE value = -1)::int AS dislikes,
            COALESCE(max(value) FILTER (WHERE user_id = $2), 0)::int AS my_reaction
     FROM reactions WHERE post_id = $1`,
    [id, req.userId],
  );
  const r = rows[0];
  res.json({ postId: id, likes: r.likes, dislikes: r.dislikes, myReaction: r.my_reaction });
}));

export default router;
