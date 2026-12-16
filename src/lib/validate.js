import { badRequest, notFound } from '../middleware/errors.js';

/** Parse a route :id param; non-integer ids are treated as not found. */
export function parseId(raw, what = 'Resource') {
  if (!/^\d+$/.test(raw)) throw notFound(`${what} not found`);
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id < 1 || id > 2147483647) throw notFound(`${what} not found`);
  return id;
}

export function requireBody(req) {
  if (req.body === null || typeof req.body !== 'object' || Array.isArray(req.body)) {
    throw badRequest('Request body must be a JSON object');
  }
  return req.body;
}

/**
 * Validate a string field. Returns the trimmed value, or undefined when the
 * field is absent and optional.
 */
export function stringField(body, name, { min, max, optional = false }) {
  const value = body[name];
  if (value === undefined) {
    if (optional) return undefined;
    throw badRequest(`${name} is required`);
  }
  if (typeof value !== 'string') throw badRequest(`${name} must be a string`);
  const trimmed = value.trim();
  if (trimmed.length < min || trimmed.length > max) {
    throw badRequest(`${name} must be between ${min} and ${max} characters`);
  }
  return trimmed;
}

export function intQuery(raw, name, { min, max, fallback }) {
  if (raw === undefined || raw === '') return fallback;
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) throw badRequest(`${name} must be an integer`);
  const n = Number(raw);
  if (n < min || n > max) throw badRequest(`${name} must be between ${min} and ${max}`);
  return n;
}
