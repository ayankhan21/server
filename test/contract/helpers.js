// Shared helpers for the contract test suite (API_CONTRACT.md v1).
// Each *.contract.test.js file runs in its own process and boots its own app on port 0.
//
// User allocation (to stay robust while other test files run concurrently):
//   users[0], users[1]  - shared actors (also used by test/api.test.js)
//   users[2]            - the only user whose profile is PATCHed (users.contract.test.js)
//   users[3]            - reserved for stats.contract.test.js; no other contract file acts as it
import assert from 'node:assert/strict';
import app from '../../src/app.js';
import { initDb } from '../../src/db/init.js';
import { pool } from '../../src/db/pool.js';

let server;
let base;
const created = []; // { id, userId }

export async function start() {
  await initDb();
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  const res = await api('GET', '/api/users');
  assert.equal(res.status, 200);
  assert.ok(res.body.length >= 4, 'expected at least 4 seeded users');
  return res.body;
}

export async function stop() {
  // Delete our own posts through the API (cascades comments + reactions).
  for (const { id, userId } of created.splice(0)) {
    await api('DELETE', `/api/posts/${id}`, { user: userId });
  }
  await new Promise((resolve) => server.close(resolve));
  await pool.end();
}

/**
 * user: value for X-User-Id (omitted when undefined).
 * body: JSON-serialised. rawBody: sent as-is with JSON content type.
 */
export async function api(method, path, { user, body, rawBody, headers = {} } = {}) {
  const h = { ...headers };
  if (user !== undefined) h['X-User-Id'] = String(user);
  if (body !== undefined || rawBody !== undefined) h['Content-Type'] ??= 'application/json';
  const res = await fetch(`${base}${path}`, {
    method,
    headers: h,
    body: rawBody ?? (body !== undefined ? JSON.stringify(body) : undefined),
  });
  const text = await res.text();
  let parsed = null;
  if (text) {
    try { parsed = JSON.parse(text); } catch { parsed = text; }
  }
  return { status: res.status, body: parsed, headers: res.headers };
}

export function expectStatus(res, status) {
  assert.equal(res.status, status, `expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
}

/** Asserts the error body is exactly { error: { code, message } }. */
export function assertError(res, status, code) {
  expectStatus(res, status);
  assert.deepEqual(Object.keys(res.body).sort(), ['error']);
  assert.deepEqual(Object.keys(res.body.error).sort(), ['code', 'message']);
  assert.equal(res.body.error.code, code);
  assert.equal(typeof res.body.error.message, 'string');
  assert.ok(res.body.error.message.length > 0);
}

export async function createPost(userId, title = 'Contract post', body = 'Contract body') {
  const res = await api('POST', '/api/posts', { user: userId, body: { title, body } });
  expectStatus(res, 201);
  created.push({ id: res.body.id, userId });
  return res.body;
}

export async function createComment(userId, postId, body = 'Contract comment') {
  const res = await api('POST', `/api/posts/${postId}/comments`, { user: userId, body: { body } });
  expectStatus(res, 201);
  return res.body;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- shape validators ----------
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

export function assertIso(v, name = 'timestamp') {
  assert.equal(typeof v, 'string', `${name} must be a string`);
  assert.match(v, ISO, `${name} must be ISO-8601`);
  assert.ok(!Number.isNaN(Date.parse(v)), `${name} must parse`);
}

function assertId(v, name = 'id') {
  assert.ok(Number.isInteger(v) && v > 0, `${name} must be a positive integer, got ${JSON.stringify(v)}`);
}

function assertCount(v, name) {
  assert.ok(Number.isInteger(v) && v >= 0, `${name} must be a non-negative integer, got ${JSON.stringify(v)}`);
}

function assertKeys(o, keys) {
  assert.equal(typeof o, 'object');
  assert.ok(o !== null && !Array.isArray(o));
  assert.deepEqual(Object.keys(o).sort(), [...keys].sort());
}

export function assertReaction(v, name = 'myReaction') {
  assert.ok([1, -1, 0].includes(v), `${name} must be 1|-1|0, got ${JSON.stringify(v)}`);
}

export function assertUserSummary(u) {
  assertKeys(u, ['id', 'username', 'displayName', 'avatarUrl']);
  assertId(u.id);
  assert.equal(typeof u.username, 'string');
  assert.equal(typeof u.displayName, 'string');
  assert.ok(u.avatarUrl === null || typeof u.avatarUrl === 'string');
}

export function assertUser(u) {
  assertKeys(u, ['id', 'username', 'displayName', 'avatarUrl', 'bio', 'createdAt']);
  const { bio, createdAt, ...summary } = u;
  assertUserSummary(summary);
  assert.equal(typeof bio, 'string');
  assertIso(createdAt, 'createdAt');
}

export function assertUserProfile(u) {
  assertKeys(u, ['id', 'username', 'displayName', 'avatarUrl', 'bio', 'createdAt', 'stats']);
  const { stats, ...user } = u;
  assertUser(user);
  assertKeys(stats, ['posts', 'likesReceived', 'comments']);
  for (const k of ['posts', 'likesReceived', 'comments']) assertCount(stats[k], `stats.${k}`);
}

export function assertPost(p) {
  assertKeys(p, ['id', 'title', 'body', 'author', 'createdAt', 'updatedAt', 'likes', 'dislikes', 'commentCount', 'myReaction']);
  assertId(p.id);
  assert.equal(typeof p.title, 'string');
  assert.equal(typeof p.body, 'string');
  assertUserSummary(p.author);
  assertIso(p.createdAt, 'createdAt');
  assertIso(p.updatedAt, 'updatedAt');
  assertCount(p.likes, 'likes');
  assertCount(p.dislikes, 'dislikes');
  assertCount(p.commentCount, 'commentCount');
  assertReaction(p.myReaction);
}

export function assertComment(c) {
  assertKeys(c, ['id', 'postId', 'body', 'author', 'createdAt']);
  assertId(c.id);
  assertId(c.postId, 'postId');
  assert.equal(typeof c.body, 'string');
  assertUserSummary(c.author);
  assertIso(c.createdAt, 'createdAt');
}

export function assertReactionSummary(r) {
  assertKeys(r, ['postId', 'likes', 'dislikes', 'myReaction']);
  assertId(r.postId, 'postId');
  assertCount(r.likes, 'likes');
  assertCount(r.dislikes, 'dislikes');
  assertReaction(r.myReaction);
}

export function assertPage(p) {
  assertKeys(p, ['items', 'total', 'limit', 'offset']);
  assert.ok(Array.isArray(p.items));
  assertCount(p.total, 'total');
  assert.ok(Number.isInteger(p.limit) && p.limit >= 1 && p.limit <= 50);
  assertCount(p.offset, 'offset');
  assert.ok(p.items.length <= p.limit);
  p.items.forEach(assertPost);
}

/** Asserts posts are newest first (createdAt desc). */
export function assertNewestFirst(posts) {
  for (let i = 1; i < posts.length; i++) {
    assert.ok(
      Date.parse(posts[i - 1].createdAt) >= Date.parse(posts[i].createdAt),
      `posts not newest-first at index ${i}: ${posts[i - 1].createdAt} < ${posts[i].createdAt}`,
    );
  }
}

/** Non-integer / invalid id path segments. Contract is silent; server returns 404. */
export const BAD_IDS = ['abc', '1.5', '-1', '0', '1e3', '99999999999'];
export const UNKNOWN_ID = 2147483000;
