// X-User-Id handling, check ordering and error-body format across all routes.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, assertError, createComment, createPost, expectStatus, start, stop, UNKNOWN_ID } from './helpers.js';

let users;
let a;
let b;
let post;
let comment;

before(async () => {
  users = await start();
  [a, b] = users;
  post = await createPost(a.id, 'auth fixture', 'auth fixture body');
  comment = await createComment(a.id, post.id, 'auth fixture comment');
});
after(stop);

// Mutating routes with a VALID body, so only auth decides the outcome.
const mutations = () => [
  ['POST', '/api/posts', { title: 't', body: 'b' }],
  ['PATCH', `/api/posts/${post.id}`, { title: 'x' }],
  ['DELETE', `/api/posts/${post.id}`, undefined],
  ['POST', `/api/posts/${post.id}/comments`, { body: 'x' }],
  ['DELETE', `/api/comments/${comment.id}`, undefined],
  ['PUT', `/api/posts/${post.id}/reaction`, { value: 1 }],
  ['PATCH', `/api/users/${a.id}`, { bio: 'x' }],
];

const BAD_HEADERS = [
  ['missing', undefined],
  ['empty', ''],
  ['non-numeric', 'abc'],
  ['numeric prefix', '1abc'],
  ['negative', '-1'],
  ['zero', '0'],
  ['decimal', '1.5'],
  ['unknown user', String(UNKNOWN_ID)],
  ['overflow', '99999999999999999999'],
];

describe('X-User-Id on mutating routes -> 401 UNAUTHORIZED', () => {
  for (const [label, header] of BAD_HEADERS) {
    test(`${label} header`, async () => {
      for (const [method, path, body] of mutations()) {
        const res = await api(method, path, { user: header, body });
        assert.equal(res.status, 401, `${method} ${path} with ${label} header -> ${res.status}`);
        assertError(res, 401, 'UNAUTHORIZED');
      }
      // Nothing was mutated.
      expectStatus(await api('GET', `/api/posts/${post.id}`), 200);
      const comments = await api('GET', `/api/posts/${post.id}/comments`);
      assert.ok(comments.body.some((c) => c.id === comment.id));
    });
  }

  test('401 takes precedence over 404 for unknown resources', async () => {
    assertError(await api('PATCH', `/api/posts/${UNKNOWN_ID}`, { body: { title: 'x' } }), 401, 'UNAUTHORIZED');
    assertError(await api('DELETE', `/api/posts/${UNKNOWN_ID}`), 401, 'UNAUTHORIZED');
    assertError(await api('DELETE', `/api/comments/${UNKNOWN_ID}`), 401, 'UNAUTHORIZED');
    assertError(await api('PUT', `/api/posts/${UNKNOWN_ID}/reaction`, { body: { value: 1 } }), 401, 'UNAUTHORIZED');
    assertError(await api('POST', `/api/posts/${UNKNOWN_ID}/comments`, { body: { body: 'x' } }), 401, 'UNAUTHORIZED');
    assertError(await api('PATCH', `/api/users/${UNKNOWN_ID}`, { body: { bio: 'x' } }), 401, 'UNAUTHORIZED');
  });

  test('401 takes precedence over 400 for invalid bodies', async () => {
    assertError(await api('POST', '/api/posts', { body: { title: '' } }), 401, 'UNAUTHORIZED');
    assertError(await api('PUT', `/api/posts/${post.id}/reaction`, { body: { value: 5 } }), 401, 'UNAUTHORIZED');
  });
});

describe('X-User-Id is optional on GETs', () => {
  const gets = () => [
    '/api/health',
    '/api/users',
    `/api/users/${a.id}`,
    `/api/users/${a.id}/posts`,
    '/api/posts',
    `/api/posts/${post.id}`,
    `/api/posts/${post.id}/comments`,
  ];

  test('every GET works without the header', async () => {
    for (const path of gets()) expectStatus(await api('GET', path), 200);
  });

  test('invalid / unknown header on GET is ignored (not 401)', async () => {
    for (const header of ['abc', '0', String(UNKNOWN_ID), '']) {
      for (const path of gets()) {
        const res = await api('GET', path, { user: header });
        assert.equal(res.status, 200, `GET ${path} with header ${JSON.stringify(header)} -> ${res.status}`);
      }
    }
  });

  test('myReaction is 0 without a header, and with an unknown user', async () => {
    const r = await api('PUT', `/api/posts/${post.id}/reaction`, { user: b.id, body: { value: 1 } });
    expectStatus(r, 200);
    assert.equal((await api('GET', `/api/posts/${post.id}`, { user: b.id })).body.myReaction, 1);
    assert.equal((await api('GET', `/api/posts/${post.id}`)).body.myReaction, 0);
    assert.equal((await api('GET', `/api/posts/${post.id}`, { user: UNKNOWN_ID })).body.myReaction, 0);
    await api('PUT', `/api/posts/${post.id}/reaction`, { user: b.id, body: { value: 0 } });
  });
});

describe('check order for PATCH/DELETE: 401 -> 404 -> 403 -> 400', () => {
  test('unknown post with a non-author and an invalid body -> 404', async () => {
    assertError(await api('PATCH', `/api/posts/${UNKNOWN_ID}`, { user: b.id, body: { title: '' } }), 404, 'NOT_FOUND');
  });

  test('existing post, non-author, invalid body -> 403', async () => {
    assertError(await api('PATCH', `/api/posts/${post.id}`, { user: b.id, body: { title: '' } }), 403, 'FORBIDDEN');
    assertError(await api('PATCH', `/api/users/${a.id}`, { user: b.id, body: { displayName: '' } }), 403, 'FORBIDDEN');
  });

  test('existing post, author, invalid body -> 400', async () => {
    assertError(await api('PATCH', `/api/posts/${post.id}`, { user: a.id, body: { title: '' } }), 400, 'VALIDATION_ERROR');
  });
});

describe('error body format', () => {
  test('unknown route, unknown method and non-JSON body all use {error:{code,message}}', async () => {
    assertError(await api('GET', '/api/does-not-exist'), 404, 'NOT_FOUND');
    assertError(await api('DELETE', '/api/users', { user: a.id }), 404, 'NOT_FOUND');
    assertError(await api('POST', '/api/posts', { user: a.id, rawBody: '{"title":' }), 400, 'VALIDATION_ERROR');
    assertError(await api('POST', '/api/posts', { user: a.id, rawBody: '[]' }), 400, 'VALIDATION_ERROR');
    assertError(await api('POST', '/api/posts', { user: a.id, rawBody: 'null' }), 400, 'VALIDATION_ERROR');
    assertError(await api('POST', '/api/posts', { user: a.id }), 400, 'VALIDATION_ERROR');
    assertError(
      await api('POST', '/api/posts', { user: a.id, rawBody: 'title=x', headers: { 'Content-Type': 'text/plain' } }),
      400,
      'VALIDATION_ERROR',
    );
  });

  test('responses are JSON', async () => {
    const res = await api('GET', '/api/posts');
    assert.match(res.headers.get('content-type'), /application\/json/);
    const err = await api('GET', '/api/posts/abc');
    assert.match(err.headers.get('content-type'), /application\/json/);
  });
});
