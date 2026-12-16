import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import app from '../src/app.js';
import { initDb } from '../src/db/init.js';
import { pool } from '../src/db/pool.js';

let server;
let base;
let alice;
let bob;
const createdPostIds = [];

async function api(method, path, { user, body, rawBody } = {}) {
  const headers = {};
  if (user !== undefined) headers['X-User-Id'] = String(user);
  if (body !== undefined || rawBody !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    body: rawBody ?? (body !== undefined ? JSON.stringify(body) : undefined),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

function assertError(res, status, code) {
  assert.equal(res.status, status, JSON.stringify(res.body));
  assert.equal(res.body.error.code, code);
  assert.equal(typeof res.body.error.message, 'string');
}

async function createPost(user, title = 'Test post', body = 'Test body') {
  const res = await api('POST', '/api/posts', { user, body: { title, body } });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  createdPostIds.push(res.body.id);
  return res.body;
}

before(async () => {
  await initDb();
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  const users = await api('GET', '/api/users');
  assert.ok(users.body.length >= 2, 'seed users expected');
  [alice, bob] = users.body;
});

after(async () => {
  if (createdPostIds.length) await pool.query('DELETE FROM posts WHERE id = ANY($1::int[])', [createdPostIds]);
  await new Promise((resolve) => server.close(resolve));
  await pool.end();
});

describe('basics', () => {
  test('health', async () => {
    const res = await api('GET', '/api/health');
    assert.deepEqual(res, { status: 200, body: { ok: true } });
  });

  test('CORS preflight', async () => {
    const res = await fetch(`${base}/api/posts`, { method: 'OPTIONS' });
    assert.equal(res.status, 204);
    assert.equal(res.headers.get('access-control-allow-origin'), '*');
    assert.match(res.headers.get('access-control-allow-headers'), /X-User-Id/);
  });

  test('unknown route -> 404 NOT_FOUND', async () => {
    assertError(await api('GET', '/api/nope'), 404, 'NOT_FOUND');
  });

  test('malformed JSON -> 400', async () => {
    assertError(await api('POST', '/api/posts', { user: alice.id, rawBody: '{bad' }), 400, 'VALIDATION_ERROR');
  });
});

describe('users', () => {
  test('list users shape', async () => {
    const res = await api('GET', '/api/users');
    assert.equal(res.status, 200);
    const u = res.body[0];
    for (const key of ['id', 'username', 'displayName', 'avatarUrl', 'bio', 'createdAt']) assert.ok(key in u, key);
    assert.ok(!Number.isNaN(Date.parse(u.createdAt)));
  });

  test('profile with stats; 404 for missing', async () => {
    const res = await api('GET', `/api/users/${alice.id}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.username, alice.username);
    for (const key of ['posts', 'likesReceived', 'comments']) assert.equal(typeof res.body.stats[key], 'number');
    assertError(await api('GET', '/api/users/999999'), 404, 'NOT_FOUND');
    assertError(await api('GET', '/api/users/abc'), 404, 'NOT_FOUND');
  });

  test('patch self only, validation', async () => {
    const original = (await api('GET', `/api/users/${alice.id}`)).body;
    assertError(await api('PATCH', `/api/users/${alice.id}`, { body: { bio: 'x' } }), 401, 'UNAUTHORIZED');
    assertError(await api('PATCH', `/api/users/${alice.id}`, { user: bob.id, body: { bio: 'x' } }), 403, 'FORBIDDEN');
    assertError(await api('PATCH', `/api/users/${alice.id}`, { user: alice.id, body: { displayName: '  ' } }), 400, 'VALIDATION_ERROR');
    assertError(await api('PATCH', `/api/users/${alice.id}`, { user: alice.id, body: { bio: 'b'.repeat(281) } }), 400, 'VALIDATION_ERROR');

    const res = await api('PATCH', `/api/users/${alice.id}`, { user: alice.id, body: { bio: '  new bio  ' } });
    assert.equal(res.status, 200);
    assert.equal(res.body.bio, 'new bio');
    assert.equal(res.body.displayName, original.displayName);
    assert.equal('stats' in res.body, false);

    await api('PATCH', `/api/users/${alice.id}`, { user: alice.id, body: { bio: original.bio, displayName: original.displayName } });
  });

  test('user posts newest first', async () => {
    const p1 = await createPost(bob.id, 'older');
    const p2 = await createPost(bob.id, 'newer');
    const res = await api('GET', `/api/users/${bob.id}/posts`);
    assert.equal(res.status, 200);
    assert.ok(res.body.every((p) => p.author.id === bob.id));
    const ids = res.body.map((p) => p.id);
    assert.ok(ids.indexOf(p2.id) < ids.indexOf(p1.id));
    assertError(await api('GET', '/api/users/999999/posts'), 404, 'NOT_FOUND');
  });
});

describe('posts', () => {
  test('401 without header on mutations; unknown user also 401', async () => {
    assertError(await api('POST', '/api/posts', { body: { title: 't', body: 'b' } }), 401, 'UNAUTHORIZED');
    assertError(await api('POST', '/api/posts', { user: 999999, body: { title: 't', body: 'b' } }), 401, 'UNAUTHORIZED');
    assertError(await api('POST', '/api/posts', { user: 'abc', body: { title: 't', body: 'b' } }), 401, 'UNAUTHORIZED');
  });

  test('400 validation on create', async () => {
    const u = alice.id;
    assertError(await api('POST', '/api/posts', { user: u, body: { body: 'b' } }), 400, 'VALIDATION_ERROR');
    assertError(await api('POST', '/api/posts', { user: u, body: { title: '   ', body: 'b' } }), 400, 'VALIDATION_ERROR');
    assertError(await api('POST', '/api/posts', { user: u, body: { title: 't'.repeat(201), body: 'b' } }), 400, 'VALIDATION_ERROR');
    assertError(await api('POST', '/api/posts', { user: u, body: { title: 't', body: 'b'.repeat(10001) } }), 400, 'VALIDATION_ERROR');
    assertError(await api('POST', '/api/posts', { user: u, body: { title: 5, body: 'b' } }), 400, 'VALIDATION_ERROR');
  });

  test('create / get / edit / delete with author checks', async () => {
    const post = await createPost(alice.id, '  Hello  ', 'World');
    assert.equal(post.title, 'Hello');
    assert.equal(post.author.id, alice.id);
    assert.deepEqual(Object.keys(post.author).sort(), ['avatarUrl', 'displayName', 'id', 'username']);
    assert.equal(post.likes, 0);
    assert.equal(post.dislikes, 0);
    assert.equal(post.commentCount, 0);
    assert.equal(post.myReaction, 0);

    const got = await api('GET', `/api/posts/${post.id}`);
    assert.equal(got.status, 200);
    assert.equal(got.body.id, post.id);

    assertError(await api('PATCH', `/api/posts/${post.id}`, { user: bob.id, body: { title: 'x' } }), 403, 'FORBIDDEN');
    assertError(await api('PATCH', `/api/posts/${post.id}`, { user: alice.id, body: {} }), 400, 'VALIDATION_ERROR');
    const edited = await api('PATCH', `/api/posts/${post.id}`, { user: alice.id, body: { title: 'Edited' } });
    assert.equal(edited.status, 200);
    assert.equal(edited.body.title, 'Edited');
    assert.equal(edited.body.body, 'World');
    assert.ok(Date.parse(edited.body.updatedAt) >= Date.parse(post.updatedAt));

    assertError(await api('DELETE', `/api/posts/${post.id}`, { user: bob.id }), 403, 'FORBIDDEN');
    const del = await api('DELETE', `/api/posts/${post.id}`, { user: alice.id });
    assert.equal(del.status, 204);
    assertError(await api('GET', `/api/posts/${post.id}`), 404, 'NOT_FOUND');
    assertError(await api('DELETE', `/api/posts/${post.id}`, { user: alice.id }), 404, 'NOT_FOUND');
  });

  test('feed pagination shape', async () => {
    const res = await api('GET', '/api/posts?limit=2&offset=1');
    assert.equal(res.status, 200);
    assert.deepEqual(Object.keys(res.body).sort(), ['items', 'limit', 'offset', 'total']);
    assert.equal(res.body.limit, 2);
    assert.equal(res.body.offset, 1);
    assert.ok(res.body.items.length <= 2);
    assert.equal(typeof res.body.total, 'number');

    const all = await api('GET', '/api/posts?limit=50');
    const times = all.body.items.map((p) => Date.parse(p.createdAt));
    assert.deepEqual(times, [...times].sort((a, b) => b - a));
    assert.equal(all.body.items[1].id, res.body.items[0].id);

    const def = await api('GET', '/api/posts');
    assert.equal(def.body.limit, 20);
    assert.equal(def.body.offset, 0);

    assertError(await api('GET', '/api/posts?limit=0'), 400, 'VALIDATION_ERROR');
    assertError(await api('GET', '/api/posts?limit=51'), 400, 'VALIDATION_ERROR');
    assertError(await api('GET', '/api/posts?offset=-1'), 400, 'VALIDATION_ERROR');
  });
});

describe('comments', () => {
  test('list, create, delete with author checks', async () => {
    const post = await createPost(alice.id);
    assertError(await api('POST', `/api/posts/${post.id}/comments`, { body: { body: 'hi' } }), 401, 'UNAUTHORIZED');
    assertError(await api('POST', `/api/posts/${post.id}/comments`, { user: bob.id, body: { body: ' ' } }), 400, 'VALIDATION_ERROR');
    assertError(await api('POST', `/api/posts/${post.id}/comments`, { user: bob.id, body: { body: 'c'.repeat(2001) } }), 400, 'VALIDATION_ERROR');

    const c1 = await api('POST', `/api/posts/${post.id}/comments`, { user: bob.id, body: { body: 'first' } });
    assert.equal(c1.status, 201);
    assert.equal(c1.body.postId, post.id);
    assert.equal(c1.body.author.id, bob.id);
    const c2 = await api('POST', `/api/posts/${post.id}/comments`, { user: alice.id, body: { body: 'second' } });

    const list = await api('GET', `/api/posts/${post.id}/comments`);
    assert.equal(list.status, 200);
    assert.deepEqual(list.body.map((c) => c.id), [c1.body.id, c2.body.id]);
    assert.equal((await api('GET', `/api/posts/${post.id}`)).body.commentCount, 2);

    assertError(await api('DELETE', `/api/comments/${c1.body.id}`, { user: alice.id }), 403, 'FORBIDDEN');
    assert.equal((await api('DELETE', `/api/comments/${c1.body.id}`, { user: bob.id })).status, 204);
    assertError(await api('DELETE', `/api/comments/${c1.body.id}`, { user: bob.id }), 404, 'NOT_FOUND');
    assert.equal((await api('GET', `/api/posts/${post.id}/comments`)).body.length, 1);

    assertError(await api('GET', '/api/posts/999999/comments'), 404, 'NOT_FOUND');
    assertError(await api('POST', '/api/posts/999999/comments', { user: bob.id, body: { body: 'x' } }), 404, 'NOT_FOUND');
  });
});

describe('reactions', () => {
  test('toggle 1 -> -1 -> 0 updates counts', async () => {
    const post = await createPost(alice.id);
    const path = `/api/posts/${post.id}/reaction`;

    assertError(await api('PUT', path, { body: { value: 1 } }), 401, 'UNAUTHORIZED');
    assertError(await api('PUT', path, { user: bob.id, body: { value: 2 } }), 400, 'VALIDATION_ERROR');
    assertError(await api('PUT', path, { user: bob.id, body: { value: '1' } }), 400, 'VALIDATION_ERROR');
    assertError(await api('PUT', '/api/posts/999999/reaction', { user: bob.id, body: { value: 1 } }), 404, 'NOT_FOUND');

    let res = await api('PUT', path, { user: bob.id, body: { value: 1 } });
    assert.deepEqual(res.body, { postId: post.id, likes: 1, dislikes: 0, myReaction: 1 });

    res = await api('PUT', path, { user: alice.id, body: { value: 1 } });
    assert.deepEqual(res.body, { postId: post.id, likes: 2, dislikes: 0, myReaction: 1 });

    res = await api('PUT', path, { user: bob.id, body: { value: -1 } });
    assert.deepEqual(res.body, { postId: post.id, likes: 1, dislikes: 1, myReaction: -1 });

    const asBob = await api('GET', `/api/posts/${post.id}`, { user: bob.id });
    assert.equal(asBob.body.myReaction, -1);
    assert.equal(asBob.body.likes, 1);
    assert.equal(asBob.body.dislikes, 1);
    assert.equal((await api('GET', `/api/posts/${post.id}`)).body.myReaction, 0);

    res = await api('PUT', path, { user: bob.id, body: { value: 0 } });
    assert.deepEqual(res.body, { postId: post.id, likes: 1, dislikes: 0, myReaction: 0 });

    // Removing again is idempotent
    res = await api('PUT', path, { user: bob.id, body: { value: 0 } });
    assert.deepEqual(res.body, { postId: post.id, likes: 1, dislikes: 0, myReaction: 0 });
  });

  test('deleting a post cascades comments and reactions', async () => {
    const post = await createPost(alice.id);
    await api('POST', `/api/posts/${post.id}/comments`, { user: bob.id, body: { body: 'bye' } });
    await api('PUT', `/api/posts/${post.id}/reaction`, { user: bob.id, body: { value: 1 } });
    assert.equal((await api('DELETE', `/api/posts/${post.id}`, { user: alice.id })).status, 204);
    const { rows } = await pool.query(
      `SELECT (SELECT count(*) FROM comments WHERE post_id = $1)::int AS c,
              (SELECT count(*) FROM reactions WHERE post_id = $1)::int AS r`,
      [post.id],
    );
    assert.deepEqual(rows[0], { c: 0, r: 0 });
  });
});
