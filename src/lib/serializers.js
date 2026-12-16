// Shared SQL fragments and row -> API shape mappers.

export const USER_COLUMNS = 'u.id, u.username, u.display_name, u.avatar_url, u.bio, u.created_at';

/**
 * SELECT for posts with aggregated reactions/comment counts.
 * $1 must be the current user id (or null) for myReaction.
 */
export const POST_SELECT = `
  SELECT p.id, p.title, p.body, p.created_at, p.updated_at,
         u.id AS author_id, u.username AS author_username,
         u.display_name AS author_display_name, u.avatar_url AS author_avatar_url,
         COALESCE(r.likes, 0)::int    AS likes,
         COALESCE(r.dislikes, 0)::int AS dislikes,
         COALESCE(c.cnt, 0)::int      AS comment_count,
         COALESCE(mr.value, 0)::int   AS my_reaction
  FROM posts p
  JOIN users u ON u.id = p.author_id
  LEFT JOIN LATERAL (
    SELECT count(*) FILTER (WHERE value = 1)  AS likes,
           count(*) FILTER (WHERE value = -1) AS dislikes
    FROM reactions WHERE post_id = p.id
  ) r ON true
  LEFT JOIN LATERAL (
    SELECT count(*) AS cnt FROM comments WHERE post_id = p.id
  ) c ON true
  LEFT JOIN reactions mr ON mr.post_id = p.id AND mr.user_id = $1::int
`;

const iso = (d) => (d instanceof Date ? d.toISOString() : new Date(d).toISOString());

export const toUserSummary = (row, prefix = '') => ({
  id: row[`${prefix}id`],
  username: row[`${prefix}username`],
  displayName: row[`${prefix}display_name`],
  avatarUrl: row[`${prefix}avatar_url`] ?? null,
});

export const toUser = (row) => ({
  ...toUserSummary(row),
  bio: row.bio,
  createdAt: iso(row.created_at),
});

export const toPost = (row) => ({
  id: row.id,
  title: row.title,
  body: row.body,
  author: toUserSummary(row, 'author_'),
  createdAt: iso(row.created_at),
  updatedAt: iso(row.updated_at),
  likes: row.likes,
  dislikes: row.dislikes,
  commentCount: row.comment_count,
  myReaction: row.my_reaction,
});

export const COMMENT_SELECT = `
  SELECT cm.id, cm.post_id, cm.body, cm.created_at,
         u.id AS author_id, u.username AS author_username,
         u.display_name AS author_display_name, u.avatar_url AS author_avatar_url
  FROM comments cm
  JOIN users u ON u.id = cm.author_id
`;

export const toComment = (row) => ({
  id: row.id,
  postId: row.post_id,
  body: row.body,
  author: toUserSummary(row, 'author_'),
  createdAt: iso(row.created_at),
});
