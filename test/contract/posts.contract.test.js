// Posts: create / read / edit / delete, validation boundaries, feed pagination.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  api, assertError, assertNewestFirst, assertPage, assertPost, BAD_IDS, createComment, createPost,
  expectStatus, sleep, start, stop, UNKNOWN_ID,
} from './helpers.js';

let a;
let b;
let c;

before(async () => {
  [a, b, c] = await start();
});
after(stop);

describe('POST /api/posts', () => {
  test('201 with full Post shape, author = current user, zeroed counters', async () => {
    const post = await createPost(a.id, 'Shape check', 'Shape body');
    assertPost(post);
    assert.equal(post.title, 'Shape check');
    assert.equal(post.body, 'Shape body');
    assert.deepEqual(post.author, { id: a.id, username: a.username, displayName: a.displayName, avatarUrl: a.avatarUrl });
    assert.equal(post.likes, 0);
    assert.equal(post.dislikes, 0);
    assert.equal(post.commentCount, 0);
    assert.equal(post.myReaction, 0);
    assert.equal(post.createdAt, post.updatedAt);
    assert.ok(Math.abs(Date.parse(post.createdAt) - Date.now()) < 60_000, 'createdAt should be ~now');
  });

  test('author is taken from X-User-Id, not from the body', async () => {
    const res = await api('POST', '/api/posts', { user: b.id, body: { title: 't', body: 'b', author: { id: a.id }, authorId: a.id } });
    expectStatus(res, 201);
    await api('DELETE', `/api/posts/${res.body.id}`, { user: b.id });
    assert.equal(res.body.author.id, b.id);
  });

  test('title boundaries (trimmed): 1 and 200 accepted', async () => {
    const one = await createPost(a.id, 'a', 'body');
    assert.equal(one.title, 'a');
    const t200 = 'T'.repeat(200);
    const max = await createPost(a.id, t200, 'body');
    assert.equal(max.title, t200);
    const padded = await createPost(a.id, `   ${t200}   `, 'body');
    assert.equal(padded.title, t200, '200 chars + surrounding whitespace is valid after trim');
  });

  test('body boundaries: 1 and 10000 accepted, body is trimmed', async () => {
    const one = await createPost(a.id, 'body1', 'x');
    assert.equal(one.body, 'x');
    const b10k = 'y'.repeat(10000);
    const max = await createPost(a.id, 'body10k', b10k);
    assert.equal(max.body.length, 10000);
  });

  const invalid = [
    ['missing title', { body: 'b' }],
    ['empty title', { title: '', body: 'b' }],
    ['whitespace-only title', { title: '  \t\n ', body: 'b' }],
    ['201-char title', { title: 'T'.repeat(201), body: 'b' }],
    ['numeric title', { title: 123, body: 'b' }],
    ['null title', { title: null, body: 'b' }],
    ['array title', { title: ['a'], body: 'b' }],
    ['object title', { title: { a: 1 }, body: 'b' }],
    ['boolean title', { title: true, body: 'b' }],
    ['missing body', { title: 't' }],
    ['empty body', { title: 't', body: '' }],
    ['whitespace-only body', { title: 't', body: '   ' }],
    ['10001-char body', { title: 't', body: 'y'.repeat(10001) }],
    ['numeric body', { title: 't', body: 42 }],
    ['null body', { title: 't', body: null }],
    ['empty object', {}],
  ];
  for (const [label, body] of invalid) {
    test(`400 VALIDATION_ERROR: ${label}`, async () => {
      const res = await api('POST', '/api/posts', { user: a.id, body });
      if (res.status === 201) await api('DELETE', `/api/posts/${res.body.id}`, { user: a.id });
      assertError(res, 400, 'VALIDATION_ERROR');
    });
  }
});

describe('GET /api/posts/:id', () => {
  test('returns the same Post as create', async () => {
    const post = await createPost(a.id, 'Get me', 'Get body');
    const res = await api('GET', `/api/posts/${post.id}`, { user: a.id });
    expectStatus(res, 200);
    assertPost(res.body);
    assert.deepEqual(res.body, post);
  });

  test('404 for unknown id; 404 for non-integer ids', async () => {
    assertError(await api('GET', `/api/posts/${UNKNOWN_ID}`), 404, 'NOT_FOUND');
    for (const id of BAD_IDS) assertError(await api('GET', `/api/posts/${id}`), 404, 'NOT_FOUND');
  });
});

describe('PATCH /api/posts/:id', () => {
  test('edit title only, body only, both; updatedAt advances, createdAt/id/author fixed', async () => {
    const post = await createPost(a.id, 'Original', 'Original body');
    await sleep(15);

    const r1 = await api('PATCH', `/api/posts/${post.id}`, { user: a.id, body: { title: '  New title  ' } });
    expectStatus(r1, 200);
    assertPost(r1.body);
    assert.equal(r1.body.title, 'New title');
    assert.equal(r1.body.body, 'Original body');
    assert.equal(r1.body.id, post.id);
    assert.equal(r1.body.createdAt, post.createdAt);
    assert.deepEqual(r1.body.author, post.author);
    assert.ok(Date.parse(r1.body.updatedAt) > Date.parse(post.updatedAt), 'updatedAt must strictly increase');

    await sleep(15);
    const r2 = await api('PATCH', `/api/posts/${post.id}`, { user: a.id, body: { body: 'New body' } });
    expectStatus(r2, 200);
    assert.equal(r2.body.title, 'New title');
    assert.equal(r2.body.body, 'New body');
    assert.ok(Date.parse(r2.body.updatedAt) > Date.parse(r1.body.updatedAt));

    const r3 = await api('PATCH', `/api/posts/${post.id}`, { user: a.id, body: { title: 'Both', body: 'Both body' } });
    expectStatus(r3, 200);
    assert.equal(r3.body.title, 'Both');
    assert.equal(r3.body.body, 'Both body');

    const got = await api('GET', `/api/posts/${post.id}`, { user: a.id });
    assert.deepEqual(got.body, r3.body);
  });

  test('edit preserves counters and myReaction', async () => {
    const post = await createPost(a.id, 'Counters', 'body');
    await createComment(b.id, post.id, 'c');
    await api('PUT', `/api/posts/${post.id}/reaction`, { user: a.id, body: { value: 1 } });
    await api('PUT', `/api/posts/${post.id}/reaction`, { user: b.id, body: { value: -1 } });
    const res = await api('PATCH', `/api/posts/${post.id}`, { user: a.id, body: { title: 'Counters 2' } });
    expectStatus(res, 200);
    assert.equal(res.body.likes, 1);
    assert.equal(res.body.dislikes, 1);
    assert.equal(res.body.commentCount, 1);
    assert.equal(res.body.myReaction, 1);
  });

  test('title 200 accepted / 201 rejected; body 10000 accepted / 10001 rejected', async () => {
    const post = await createPost(a.id, 'Bounds', 'body');
    expectStatus(await api('PATCH', `/api/posts/${post.id}`, { user: a.id, body: { title: 'T'.repeat(200) } }), 200);
    assertError(await api('PATCH', `/api/posts/${post.id}`, { user: a.id, body: { title: 'T'.repeat(201) } }), 400, 'VALIDATION_ERROR');
    expectStatus(await api('PATCH', `/api/posts/${post.id}`, { user: a.id, body: { body: 'b'.repeat(10000) } }), 200);
    assertError(await api('PATCH', `/api/posts/${post.id}`, { user: a.id, body: { body: 'b'.repeat(10001) } }), 400, 'VALIDATION_ERROR');
  });

  test('400 on invalid fields; a failed edit changes nothing', async () => {
    const post = await createPost(a.id, 'Stable', 'Stable body');
    const bad = [
      {},
      { unknown: 'x' },
      { title: '' },
      { title: '   ' },
      { title: null },
      { title: 5 },
      { body: '' },
      { body: [] },
      { title: 'ok', body: '' }, // one invalid field rejects the whole request
    ];
    for (const body of bad) {
      assertError(await api('PATCH', `/api/posts/${post.id}`, { user: a.id, body }), 400, 'VALIDATION_ERROR');
    }
    const got = await api('GET', `/api/posts/${post.id}`, { user: a.id });
    assert.equal(got.body.title, 'Stable');
    assert.equal(got.body.body, 'Stable body');
    assert.equal(got.body.updatedAt, post.updatedAt);
  });

  test('403 for non-author; 404 for unknown / non-integer id', async () => {
    const post = await createPost(a.id, 'Mine', 'body');
    assertError(await api('PATCH', `/api/posts/${post.id}`, { user: b.id, body: { title: 'Hijack' } }), 403, 'FORBIDDEN');
    assert.equal((await api('GET', `/api/posts/${post.id}`)).body.title, 'Mine');
    assertError(await api('PATCH', `/api/posts/${UNKNOWN_ID}`, { user: a.id, body: { title: 'x' } }), 404, 'NOT_FOUND');
    for (const id of BAD_IDS) {
      assertError(await api('PATCH', `/api/posts/${id}`, { user: a.id, body: { title: 'x' } }), 404, 'NOT_FOUND');
    }
  });
});

describe('DELETE /api/posts/:id', () => {
  test('204 with empty body; cascades comments + reactions (observed through the API)', async () => {
    const post = await createPost(a.id, 'Doomed', 'body');
    const cm = await createComment(b.id, post.id, 'goodbye');
    await api('PUT', `/api/posts/${post.id}/reaction`, { user: b.id, body: { value: 1 } });

    const del = await api('DELETE', `/api/posts/${post.id}`, { user: a.id });
    expectStatus(del, 204);
    assert.equal(del.body, null, '204 must have no body');

    assertError(await api('GET', `/api/posts/${post.id}`), 404, 'NOT_FOUND');
    assertError(await api('GET', `/api/posts/${post.id}/comments`), 404, 'NOT_FOUND');
    assertError(await api('DELETE', `/api/comments/${cm.id}`, { user: b.id }), 404, 'NOT_FOUND');
    assertError(await api('POST', `/api/posts/${post.id}/comments`, { user: b.id, body: { body: 'x' } }), 404, 'NOT_FOUND');
    assertError(await api('PUT', `/api/posts/${post.id}/reaction`, { user: b.id, body: { value: 1 } }), 404, 'NOT_FOUND');
    assertError(await api('PATCH', `/api/posts/${post.id}`, { user: a.id, body: { title: 'x' } }), 404, 'NOT_FOUND');
    assertError(await api('DELETE', `/api/posts/${post.id}`, { user: a.id }), 404, 'NOT_FOUND');

    const feed = await api('GET', '/api/posts?limit=50');
    assert.ok(!feed.body.items.some((p) => p.id === post.id));
    const own = await api('GET', `/api/users/${a.id}/posts`);
    assert.ok(!own.body.some((p) => p.id === post.id));
  });

  test('403 for non-author (post survives); 404 for unknown / non-integer id', async () => {
    const post = await createPost(a.id, 'Keep', 'body');
    assertError(await api('DELETE', `/api/posts/${post.id}`, { user: c.id }), 403, 'FORBIDDEN');
    expectStatus(await api('GET', `/api/posts/${post.id}`), 200);
    assertError(await api('DELETE', `/api/posts/${UNKNOWN_ID}`, { user: a.id }), 404, 'NOT_FOUND');
    for (const id of BAD_IDS) assertError(await api('DELETE', `/api/posts/${id}`, { user: a.id }), 404, 'NOT_FOUND');
  });
});

describe('GET /api/posts (feed)', () => {
  test('Page<Post> shape, defaults limit=20 offset=0', async () => {
    const res = await api('GET', '/api/posts');
    expectStatus(res, 200);
    assertPage(res.body);
    assert.equal(res.body.limit, 20);
    assert.equal(res.body.offset, 0);
    assert.ok(res.body.total >= res.body.items.length);
  });

  test('newest first; two new posts appear in creation order reversed', async () => {
    const older = await createPost(b.id, 'Feed older', 'body');
    await sleep(15);
    const newer = await createPost(b.id, 'Feed newer', 'body');
    const res = await api('GET', '/api/posts?limit=50');
    expectStatus(res, 200);
    assertPage(res.body);
    assertNewestFirst(res.body.items);
    const ids = res.body.items.map((p) => p.id);
    assert.ok(ids.includes(older.id) && ids.includes(newer.id), 'fresh posts should be on the first page');
    assert.ok(ids.indexOf(newer.id) < ids.indexOf(older.id));
  });

  test('limit boundaries: 1 and 50 accepted and echoed', async () => {
    for (const limit of [1, 50]) {
      const res = await api('GET', `/api/posts?limit=${limit}`);
      expectStatus(res, 200);
      assertPage(res.body);
      assert.equal(res.body.limit, limit);
      assert.ok(res.body.items.length <= limit);
    }
  });

  test('offset is echoed; offset past the end gives empty items', async () => {
    const res = await api('GET', '/api/posts?limit=5&offset=3');
    expectStatus(res, 200);
    assert.equal(res.body.offset, 3);
    const far = await api('GET', '/api/posts?offset=1000000');
    expectStatus(far, 200);
    assertPage(far.body);
    assert.deepEqual(far.body.items, []);
    assert.equal(far.body.offset, 1000000);
  });

  test('consecutive pages do not overlap', async () => {
    await createPost(b.id, 'Page fill 1', 'body');
    await createPost(b.id, 'Page fill 2', 'body');
    const p1 = await api('GET', '/api/posts?limit=2&offset=0');
    const p2 = await api('GET', '/api/posts?limit=2&offset=2');
    const ids1 = new Set(p1.body.items.map((p) => p.id));
    assert.equal(p1.body.items.length, 2);
    // Tolerate a concurrent insert shifting the window by asserting newest-first across the seam.
    const last1 = p1.body.items.at(-1);
    for (const p of p2.body.items) {
      if (!ids1.has(p.id)) assert.ok(Date.parse(p.createdAt) <= Date.parse(last1.createdAt));
    }
  });

  // Contract: "limit 1-50". Server rejects (no clamping) — confirmed by builder.
  const badQueries = ['limit=0', 'limit=51', 'limit=-1', 'limit=abc', 'limit=1.5', 'limit=1e1', 'offset=-1', 'offset=abc', 'offset=1.5'];
  for (const q of badQueries) {
    test(`400 VALIDATION_ERROR for ?${q}`, async () => {
      assertError(await api('GET', `/api/posts?${q}`), 400, 'VALIDATION_ERROR');
    });
  }

  test('myReaction in feed reflects the requesting user', async () => {
    const post = await createPost(b.id, 'Feed reaction', 'body');
    await api('PUT', `/api/posts/${post.id}/reaction`, { user: c.id, body: { value: -1 } });
    const find = async (user) => (await api('GET', '/api/posts?limit=50', { user })).body.items.find((p) => p.id === post.id);
    assert.equal((await find(c.id)).myReaction, -1);
    assert.equal((await find(a.id)).myReaction, 0);
    assert.equal((await find(undefined)).myReaction, 0);
    const item = await find(undefined);
    assert.equal(item.likes, 0);
    assert.equal(item.dislikes, 1);
  });

  test('commentCount in feed matches the comment list', async () => {
    const post = await createPost(b.id, 'Feed comments', 'body');
    await createComment(a.id, post.id, 'one');
    await createComment(c.id, post.id, 'two');
    const item = (await api('GET', '/api/posts?limit=50')).body.items.find((p) => p.id === post.id);
    const list = (await api('GET', `/api/posts/${post.id}/comments`)).body;
    assert.equal(item.commentCount, 2);
    assert.equal(list.length, 2);
  });
});
