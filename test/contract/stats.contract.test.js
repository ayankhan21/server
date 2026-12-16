// Profile stats deltas. Uses users[3] as the subject; no other contract file acts as or
// creates content for that user, so exact deltas are safe even when files run in parallel.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, createComment, createPost, expectStatus, start, stop } from './helpers.js';

let subject;
let other;
let other2;

before(async () => {
  const users = await start();
  subject = users[3];
  [other, other2] = users;
});
after(stop);

const stats = async () => {
  const res = await api('GET', `/api/users/${subject.id}`);
  expectStatus(res, 200);
  return res.body.stats;
};

test('posts / comments / likesReceived react to activity and to cascading delete', async () => {
  const s0 = await stats();

  const post = await createPost(subject.id, 'Stats post', 'body');
  assert.deepEqual(await stats(), { ...s0, posts: s0.posts + 1 });

  // A comment by someone else on subject's post does not count toward subject.comments.
  await createComment(other.id, post.id, 'from other');
  assert.deepEqual(await stats(), { ...s0, posts: s0.posts + 1 });

  // Subject's own comment counts.
  await createComment(subject.id, post.id, 'from subject');
  assert.deepEqual(await stats(), { ...s0, posts: s0.posts + 1, comments: s0.comments + 1 });

  // Likes received.
  await api('PUT', `/api/posts/${post.id}/reaction`, { user: other.id, body: { value: 1 } });
  await api('PUT', `/api/posts/${post.id}/reaction`, { user: other2.id, body: { value: 1 } });
  let s = await stats();
  assert.equal(s.likesReceived, s0.likesReceived + 2);

  // Dislikes are not likes.
  await api('PUT', `/api/posts/${post.id}/reaction`, { user: other2.id, body: { value: -1 } });
  s = await stats();
  assert.equal(s.likesReceived, s0.likesReceived + 1);

  // Liking your own post: contract does not forbid it; server counts it as received.
  await api('PUT', `/api/posts/${post.id}/reaction`, { user: subject.id, body: { value: 1 } });
  s = await stats();
  assert.equal(s.likesReceived, s0.likesReceived + 2);

  // Delete cascades: post, its comments and its reactions disappear from the stats.
  expectStatus(await api('DELETE', `/api/posts/${post.id}`, { user: subject.id }), 204);
  assert.deepEqual(await stats(), s0);
});

test('comments on someone else\'s post count for the commenter; deleting the comment reverts', async () => {
  const s0 = await stats();
  const post = await createPost(other.id, 'Other post for stats', 'body');
  const cm = await createComment(subject.id, post.id, 'subject comment');
  assert.equal((await stats()).comments, s0.comments + 1);
  expectStatus(await api('DELETE', `/api/comments/${cm.id}`, { user: subject.id }), 204);
  assert.deepEqual(await stats(), s0);
});

test('subject liking someone else\'s post does not change subject.likesReceived', async () => {
  const s0 = await stats();
  const post = await createPost(other.id, 'Liked by subject', 'body');
  await api('PUT', `/api/posts/${post.id}/reaction`, { user: subject.id, body: { value: 1 } });
  assert.deepEqual(await stats(), s0);
});
