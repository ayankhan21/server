// PUT /api/posts/:id/reaction state machine and count consistency across views.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  api, assertError, assertReactionSummary, BAD_IDS, createPost, expectStatus, start, stop, UNKNOWN_ID,
} from './helpers.js';

let a;
let b;
let c;

before(async () => {
  [a, b, c] = await start();
});
after(stop);

const react = (user, postId, value) => api('PUT', `/api/posts/${postId}/reaction`, { user, body: { value } });

async function expectSummary(res, expected) {
  expectStatus(res, 200);
  assertReactionSummary(res.body);
  assert.deepEqual(res.body, expected);
}

describe('state machine for a single user', () => {
  test('none -> 1 -> 1 (idempotent) -> -1 -> -1 -> 0 -> 0 -> -1 -> 1', async () => {
    const post = await createPost(a.id, 'Reactions', 'body');
    const s = (likes, dislikes, myReaction) => ({ postId: post.id, likes, dislikes, myReaction });

    await expectSummary(await react(b.id, post.id, 0), s(0, 0, 0)); // removing when none is fine
    await expectSummary(await react(b.id, post.id, 1), s(1, 0, 1));
    await expectSummary(await react(b.id, post.id, 1), s(1, 0, 1));
    await expectSummary(await react(b.id, post.id, -1), s(0, 1, -1));
    await expectSummary(await react(b.id, post.id, -1), s(0, 1, -1));
    await expectSummary(await react(b.id, post.id, 0), s(0, 0, 0));
    await expectSummary(await react(b.id, post.id, 0), s(0, 0, 0));
    await expectSummary(await react(b.id, post.id, -1), s(0, 1, -1));
    await expectSummary(await react(b.id, post.id, 1), s(1, 0, 1));
  });

  test('author may react to their own post', async () => {
    const post = await createPost(a.id, 'Self like', 'body');
    await expectSummary(await react(a.id, post.id, 1), { postId: post.id, likes: 1, dislikes: 0, myReaction: 1 });
  });
});

describe('multiple users', () => {
  test('one reaction per user; myReaction is per viewer; counts agree across summary, detail, feed, user posts', async () => {
    const post = await createPost(a.id, 'Multi', 'body');
    await react(a.id, post.id, 1);
    await react(b.id, post.id, 1);
    await react(b.id, post.id, 1); // still one reaction for b
    const last = await react(c.id, post.id, -1);
    await expectSummary(last, { postId: post.id, likes: 2, dislikes: 1, myReaction: -1 });

    for (const [viewer, mine] of [[a.id, 1], [b.id, 1], [c.id, -1], [undefined, 0]]) {
      const detail = (await api('GET', `/api/posts/${post.id}`, { user: viewer })).body;
      const feedItem = (await api('GET', '/api/posts?limit=50', { user: viewer })).body.items.find((p) => p.id === post.id);
      const userItem = (await api('GET', `/api/users/${a.id}/posts`, { user: viewer })).body.find((p) => p.id === post.id);
      for (const [label, p] of [['detail', detail], ['feed', feedItem], ['user posts', userItem]]) {
        assert.ok(p, `${label} should contain the post`);
        assert.equal(p.likes, 2, `${label}.likes`);
        assert.equal(p.dislikes, 1, `${label}.dislikes`);
        assert.equal(p.myReaction, mine, `${label}.myReaction for viewer ${viewer}`);
      }
    }

    // Reactions on one post never leak into another.
    const other = await createPost(a.id, 'Untouched', 'body');
    const o = (await api('GET', `/api/posts/${other.id}`, { user: b.id })).body;
    assert.equal(o.likes, 0);
    assert.equal(o.dislikes, 0);
    assert.equal(o.myReaction, 0);
  });

  test('removing a reaction only affects the caller', async () => {
    const post = await createPost(a.id, 'Remove one', 'body');
    await react(b.id, post.id, 1);
    await react(c.id, post.id, 1);
    await expectSummary(await react(b.id, post.id, 0), { postId: post.id, likes: 1, dislikes: 0, myReaction: 0 });
    assert.equal((await api('GET', `/api/posts/${post.id}`, { user: c.id })).body.myReaction, 1);
  });
});

describe('validation and errors', () => {
  const invalid = [
    ['2', { value: 2 }],
    ['-2', { value: -2 }],
    ['"1" (string)', { value: '1' }],
    ['"0" (string)', { value: '0' }],
    ['null', { value: null }],
    ['true', { value: true }],
    ['1.5', { value: 1.5 }],
    ['[1]', { value: [1] }],
    ['missing value', {}],
  ];
  for (const [label, body] of invalid) {
    test(`400 VALIDATION_ERROR for value ${label}; state unchanged`, async () => {
      const post = await createPost(a.id, `Invalid ${label}`, 'body');
      await react(b.id, post.id, 1);
      const res = await api('PUT', `/api/posts/${post.id}/reaction`, { user: b.id, body });
      assertError(res, 400, 'VALIDATION_ERROR');
      const p = (await api('GET', `/api/posts/${post.id}`, { user: b.id })).body;
      assert.equal(p.myReaction, 1);
      assert.equal(p.likes, 1);
    });
  }

  test('400 for a non-object body', async () => {
    const post = await createPost(a.id, 'Raw reaction', 'body');
    assertError(await api('PUT', `/api/posts/${post.id}/reaction`, { user: b.id, rawBody: '1' }), 400, 'VALIDATION_ERROR');
    assertError(await api('PUT', `/api/posts/${post.id}/reaction`, { user: b.id }), 400, 'VALIDATION_ERROR');
  });

  test('404 for unknown / non-integer post id', async () => {
    assertError(await react(b.id, UNKNOWN_ID, 1), 404, 'NOT_FOUND');
    assertError(await react(b.id, UNKNOWN_ID, 0), 404, 'NOT_FOUND');
    for (const id of BAD_IDS) assertError(await react(b.id, id, 1), 404, 'NOT_FOUND');
  });

  test('401 without / with invalid X-User-Id', async () => {
    const post = await createPost(a.id, 'Reaction auth', 'body');
    assertError(await react(undefined, post.id, 1), 401, 'UNAUTHORIZED');
    assertError(await react('abc', post.id, 1), 401, 'UNAUTHORIZED');
    assertError(await react(UNKNOWN_ID, post.id, 1), 401, 'UNAUTHORIZED');
    const p = (await api('GET', `/api/posts/${post.id}`)).body;
    assert.equal(p.likes, 0);
  });
});
