// Users: list, profile, PATCH (only users[2] is edited, and always restored), user posts.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  api, assertError, assertNewestFirst, assertPost, assertUser, assertUserProfile, BAD_IDS, createPost,
  expectStatus, sleep, start, stop, UNKNOWN_ID,
} from './helpers.js';

let users;
let a;
let b;
let editable; // users[2]
let original;

before(async () => {
  users = await start();
  [a, b, editable] = users;
  original = (await api('GET', `/api/users/${editable.id}`)).body;
});
after(async () => {
  await api('PATCH', `/api/users/${editable.id}`, {
    user: editable.id,
    body: { displayName: original.displayName, bio: original.bio },
  });
  await stop();
});

const patchSelf = (body) => api('PATCH', `/api/users/${editable.id}`, { user: editable.id, body });

describe('GET /api/users', () => {
  test('User[] with exact fields, unique ids and usernames, no stats', async () => {
    const res = await api('GET', '/api/users');
    expectStatus(res, 200);
    assert.ok(Array.isArray(res.body));
    res.body.forEach(assertUser);
    assert.equal(new Set(res.body.map((u) => u.id)).size, res.body.length);
    assert.equal(new Set(res.body.map((u) => u.username)).size, res.body.length);
  });
});

describe('GET /api/users/:id', () => {
  test('UserProfile with stats matching the list entry', async () => {
    const res = await api('GET', `/api/users/${a.id}`);
    expectStatus(res, 200);
    assertUserProfile(res.body);
    const { stats, ...rest } = res.body;
    assert.equal(rest.id, a.id);
    assert.equal(rest.username, a.username);
    assert.equal(rest.createdAt, a.createdAt);
  });

  test('stats.posts equals the length of /users/:id/posts', async () => {
    await createPost(b.id, 'Stat sanity', 'body');
    const [profile, posts] = await Promise.all([
      api('GET', `/api/users/${b.id}`),
      api('GET', `/api/users/${b.id}/posts`),
    ]);
    // Builder tests may create/delete b's posts concurrently; tolerate small drift by re-reading on mismatch.
    if (profile.body.stats.posts !== posts.body.length) {
      await sleep(200);
      const p2 = await api('GET', `/api/users/${b.id}`);
      const l2 = await api('GET', `/api/users/${b.id}/posts`);
      assert.equal(p2.body.stats.posts, l2.body.length);
    }
  });

  test('404 for unknown / non-integer id', async () => {
    assertError(await api('GET', `/api/users/${UNKNOWN_ID}`), 404, 'NOT_FOUND');
    for (const id of BAD_IDS) assertError(await api('GET', `/api/users/${id}`), 404, 'NOT_FOUND');
  });
});

describe('PATCH /api/users/:id', () => {
  test('returns User (no stats); trims; persists; other field untouched', async () => {
    const res = await patchSelf({ displayName: '  Contract Name  ' });
    expectStatus(res, 200);
    assertUser(res.body);
    assert.equal(res.body.displayName, 'Contract Name');
    assert.equal(res.body.bio, original.bio);
    assert.equal(res.body.username, original.username);
    assert.equal(res.body.createdAt, original.createdAt);

    const got = (await api('GET', `/api/users/${editable.id}`)).body;
    assert.equal(got.displayName, 'Contract Name');

    const res2 = await patchSelf({ bio: 'Contract bio' });
    expectStatus(res2, 200);
    assert.equal(res2.body.bio, 'Contract bio');
    assert.equal(res2.body.displayName, 'Contract Name');
  });

  test('new displayName shows up in the author summary of posts', async () => {
    const post = await createPost(editable.id, 'By editable', 'body');
    await patchSelf({ displayName: 'Renamed Author' });
    const got = (await api('GET', `/api/posts/${post.id}`)).body;
    assert.equal(got.author.displayName, 'Renamed Author');
  });

  test('displayName boundaries: 1 and 50 accepted; 0, whitespace, 51 rejected', async () => {
    expectStatus(await patchSelf({ displayName: 'Z' }), 200);
    const n50 = 'N'.repeat(50);
    assert.equal((await patchSelf({ displayName: n50 })).body.displayName, n50);
    assertError(await patchSelf({ displayName: '' }), 400, 'VALIDATION_ERROR');
    assertError(await patchSelf({ displayName: '    ' }), 400, 'VALIDATION_ERROR');
    assertError(await patchSelf({ displayName: 'N'.repeat(51) }), 400, 'VALIDATION_ERROR');
    assert.equal((await api('GET', `/api/users/${editable.id}`)).body.displayName, n50, 'rejected edits change nothing');
  });

  test('bio boundaries: empty and 280 accepted; 281 rejected', async () => {
    const empty = await patchSelf({ bio: '' });
    expectStatus(empty, 200);
    assert.equal(empty.body.bio, '');
    const ws = await patchSelf({ bio: '   ' });
    expectStatus(ws, 200);
    assert.equal(ws.body.bio, '');
    const b280 = 'b'.repeat(280);
    assert.equal((await patchSelf({ bio: b280 })).body.bio, b280);
    assertError(await patchSelf({ bio: 'b'.repeat(281) }), 400, 'VALIDATION_ERROR');
    assert.equal((await api('GET', `/api/users/${editable.id}`)).body.bio, b280);
  });

  const invalid = [
    ['empty object', {}],
    ['only unknown fields', { username: 'hacker', foo: 1 }],
    ['numeric displayName', { displayName: 5 }],
    ['null displayName', { displayName: null }],
    ['array bio', { bio: ['x'] }],
    ['null bio', { bio: null }],
    ['valid bio + invalid displayName', { bio: 'ok', displayName: '' }],
  ];
  for (const [label, body] of invalid) {
    test(`400 VALIDATION_ERROR: ${label}`, async () => {
      assertError(await patchSelf(body), 400, 'VALIDATION_ERROR');
    });
  }

  test('username is not editable via PATCH', async () => {
    const res = await patchSelf({ bio: 'x', username: 'renamed' });
    expectStatus(res, 200);
    assert.equal(res.body.username, original.username);
  });

  test('403 when editing someone else (and their profile is unchanged)', async () => {
    const before = (await api('GET', `/api/users/${b.id}`)).body;
    assertError(await api('PATCH', `/api/users/${b.id}`, { user: editable.id, body: { bio: 'nope' } }), 403, 'FORBIDDEN');
    const afterB = (await api('GET', `/api/users/${b.id}`)).body;
    assert.equal(afterB.bio, before.bio);
  });

  test('401 without header; 404 for unknown / non-integer id', async () => {
    assertError(await api('PATCH', `/api/users/${editable.id}`, { body: { bio: 'x' } }), 401, 'UNAUTHORIZED');
    assertError(await api('PATCH', `/api/users/${UNKNOWN_ID}`, { user: editable.id, body: { bio: 'x' } }), 404, 'NOT_FOUND');
    for (const id of BAD_IDS) {
      assertError(await api('PATCH', `/api/users/${id}`, { user: editable.id, body: { bio: 'x' } }), 404, 'NOT_FOUND');
    }
  });
});

describe('GET /api/users/:id/posts', () => {
  test('Post[] by that author only, newest first', async () => {
    const p1 = await createPost(a.id, 'UP older', 'body');
    await sleep(15);
    const p2 = await createPost(a.id, 'UP newer', 'body');
    await createPost(b.id, 'Not a', 'body');
    const res = await api('GET', `/api/users/${a.id}/posts`);
    expectStatus(res, 200);
    assert.ok(Array.isArray(res.body));
    res.body.forEach(assertPost);
    assert.ok(res.body.every((p) => p.author.id === a.id));
    assertNewestFirst(res.body);
    const ids = res.body.map((p) => p.id);
    assert.ok(ids.indexOf(p2.id) >= 0 && ids.indexOf(p2.id) < ids.indexOf(p1.id));
  });

  test('empty array for a user with no posts is still 200 (shape check only)', async () => {
    // We cannot create users, so just verify a valid user always yields an array.
    for (const u of users) {
      const res = await api('GET', `/api/users/${u.id}/posts`);
      expectStatus(res, 200);
      assert.ok(Array.isArray(res.body));
    }
  });

  test('404 for unknown / non-integer id', async () => {
    assertError(await api('GET', `/api/users/${UNKNOWN_ID}/posts`), 404, 'NOT_FOUND');
    for (const id of BAD_IDS) assertError(await api('GET', `/api/users/${id}/posts`), 404, 'NOT_FOUND');
  });
});
