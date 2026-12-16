// Comments: list (oldest first), create, delete, validation, ownership.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  api, assertComment, assertError, BAD_IDS, createComment, createPost, expectStatus, sleep, start, stop, UNKNOWN_ID,
} from './helpers.js';

let a;
let b;
let c;

before(async () => {
  [a, b, c] = await start();
});
after(stop);

describe('GET /api/posts/:id/comments', () => {
  test('empty array for a fresh post', async () => {
    const post = await createPost(a.id, 'No comments', 'body');
    const res = await api('GET', `/api/posts/${post.id}/comments`);
    expectStatus(res, 200);
    assert.deepEqual(res.body, []);
  });

  test('Comment[] oldest first, only for that post', async () => {
    const post = await createPost(a.id, 'Ordering', 'body');
    const other = await createPost(a.id, 'Other', 'body');
    const c1 = await createComment(b.id, post.id, 'first');
    await sleep(10);
    await createComment(b.id, other.id, 'elsewhere');
    const c2 = await createComment(a.id, post.id, 'second');
    await sleep(10);
    const c3 = await createComment(c.id, post.id, 'third');

    const res = await api('GET', `/api/posts/${post.id}/comments`);
    expectStatus(res, 200);
    res.body.forEach(assertComment);
    assert.deepEqual(res.body.map((x) => x.id), [c1.id, c2.id, c3.id]);
    assert.deepEqual(res.body.map((x) => x.body), ['first', 'second', 'third']);
    assert.ok(res.body.every((x) => x.postId === post.id));
    for (let i = 1; i < res.body.length; i++) {
      assert.ok(Date.parse(res.body[i - 1].createdAt) <= Date.parse(res.body[i].createdAt));
    }
    assert.deepEqual(res.body[0], c1, 'listed comment equals the created one');
  });

  test('404 for unknown / non-integer post id', async () => {
    assertError(await api('GET', `/api/posts/${UNKNOWN_ID}/comments`), 404, 'NOT_FOUND');
    for (const id of BAD_IDS) assertError(await api('GET', `/api/posts/${id}/comments`), 404, 'NOT_FOUND');
  });
});

describe('POST /api/posts/:id/comments', () => {
  test('201 Comment shape, author = current user, postId set, body trimmed', async () => {
    const post = await createPost(a.id, 'Commentable', 'body');
    const res = await api('POST', `/api/posts/${post.id}/comments`, { user: b.id, body: { body: '  hello  ' } });
    expectStatus(res, 201);
    assertComment(res.body);
    assert.equal(res.body.body, 'hello');
    assert.equal(res.body.postId, post.id);
    assert.deepEqual(res.body.author, { id: b.id, username: b.username, displayName: b.displayName, avatarUrl: b.avatarUrl });
    assert.ok(Math.abs(Date.parse(res.body.createdAt) - Date.now()) < 60_000);
  });

  test('commentCount on the post increments and decrements', async () => {
    const post = await createPost(a.id, 'Counted', 'body');
    const cm = await createComment(b.id, post.id, 'x');
    await createComment(a.id, post.id, 'y');
    assert.equal((await api('GET', `/api/posts/${post.id}`)).body.commentCount, 2);
    expectStatus(await api('DELETE', `/api/comments/${cm.id}`, { user: b.id }), 204);
    assert.equal((await api('GET', `/api/posts/${post.id}`)).body.commentCount, 1);
  });

  test('body boundaries: 1 and 2000 accepted', async () => {
    const post = await createPost(a.id, 'Bounds', 'body');
    assert.equal((await createComment(b.id, post.id, 'k')).body, 'k');
    assert.equal((await createComment(b.id, post.id, 'k'.repeat(2000))).body.length, 2000);
  });

  const invalid = [
    ['missing body', {}],
    ['empty body', { body: '' }],
    ['whitespace-only body', { body: ' \n\t ' }],
    ['2001-char body', { body: 'k'.repeat(2001) }],
    ['numeric body', { body: 7 }],
    ['null body', { body: null }],
    ['array body', { body: ['x'] }],
  ];
  for (const [label, body] of invalid) {
    test(`400 VALIDATION_ERROR: ${label}`, async () => {
      const post = await createPost(a.id, `Invalid ${label}`, 'body');
      assertError(await api('POST', `/api/posts/${post.id}/comments`, { user: b.id, body }), 400, 'VALIDATION_ERROR');
      assert.deepEqual((await api('GET', `/api/posts/${post.id}/comments`)).body, []);
    });
  }

  test('400 for a non-object JSON body', async () => {
    const post = await createPost(a.id, 'Raw', 'body');
    assertError(await api('POST', `/api/posts/${post.id}/comments`, { user: b.id, rawBody: '"just a string"' }), 400, 'VALIDATION_ERROR');
    assertError(await api('POST', `/api/posts/${post.id}/comments`, { user: b.id, rawBody: '[]' }), 400, 'VALIDATION_ERROR');
  });

  test('404 for unknown / non-integer post id', async () => {
    assertError(await api('POST', `/api/posts/${UNKNOWN_ID}/comments`, { user: b.id, body: { body: 'x' } }), 404, 'NOT_FOUND');
    for (const id of BAD_IDS) {
      assertError(await api('POST', `/api/posts/${id}/comments`, { user: b.id, body: { body: 'x' } }), 404, 'NOT_FOUND');
    }
  });

  test('401 without / with unknown X-User-Id', async () => {
    const post = await createPost(a.id, 'Auth', 'body');
    assertError(await api('POST', `/api/posts/${post.id}/comments`, { body: { body: 'x' } }), 401, 'UNAUTHORIZED');
    assertError(await api('POST', `/api/posts/${post.id}/comments`, { user: UNKNOWN_ID, body: { body: 'x' } }), 401, 'UNAUTHORIZED');
  });
});

describe('DELETE /api/comments/:id', () => {
  test('204 empty body for the comment author; comment disappears', async () => {
    const post = await createPost(a.id, 'Delete comment', 'body');
    const keep = await createComment(a.id, post.id, 'keep');
    const gone = await createComment(b.id, post.id, 'gone');
    const res = await api('DELETE', `/api/comments/${gone.id}`, { user: b.id });
    expectStatus(res, 204);
    assert.equal(res.body, null);
    const list = (await api('GET', `/api/posts/${post.id}/comments`)).body;
    assert.deepEqual(list.map((x) => x.id), [keep.id]);
    assertError(await api('DELETE', `/api/comments/${gone.id}`, { user: b.id }), 404, 'NOT_FOUND');
  });

  test('403 for the post author who did not write the comment, and for third parties', async () => {
    const post = await createPost(a.id, 'Not yours', 'body');
    const cm = await createComment(b.id, post.id, 'mine');
    assertError(await api('DELETE', `/api/comments/${cm.id}`, { user: a.id }), 403, 'FORBIDDEN');
    assertError(await api('DELETE', `/api/comments/${cm.id}`, { user: c.id }), 403, 'FORBIDDEN');
    const list = (await api('GET', `/api/posts/${post.id}/comments`)).body;
    assert.ok(list.some((x) => x.id === cm.id), 'comment survives forbidden deletes');
  });

  test('401 without header; 404 for unknown / non-integer id', async () => {
    const post = await createPost(a.id, 'Del auth', 'body');
    const cm = await createComment(b.id, post.id, 'x');
    assertError(await api('DELETE', `/api/comments/${cm.id}`), 401, 'UNAUTHORIZED');
    assertError(await api('DELETE', `/api/comments/${UNKNOWN_ID}`, { user: b.id }), 404, 'NOT_FOUND');
    for (const id of BAD_IDS) assertError(await api('DELETE', `/api/comments/${id}`, { user: b.id }), 404, 'NOT_FOUND');
  });
});
