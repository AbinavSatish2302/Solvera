const crypto = require('crypto');

const COOKIE_NAME = 'solvera_admin_session';

function parseCookies(header = '') {
  const out = {};
  header.split(';').forEach(part => {
    const idx = part.indexOf('=');
    if (idx > 0) {
      out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
    }
  });
  return out;
}

function signSession(payload, secret) {
  const data = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(data).digest('base64url');
  return `${data}.${sig}`;
}

function verifySession(token, secret) {
  if (!token || !secret || !token.includes('.')) return null;
  const [data, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', secret).update(data).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
    if (!parsed.exp || Date.now() > parsed.exp) return null;
    return parsed;
  } catch (e) {
    return null;
  }
}

function verifyPassword(password) {
  const expectedHashHex = process.env.ADMIN_PASSWORD_HASH;
  const salt = process.env.ADMIN_PASSWORD_SALT || 'solvera_salt_v1';
  if (!expectedHashHex || !password) return false;
  const derived = crypto.scryptSync(String(password), salt, 64);
  const expected = Buffer.from(expectedHashHex, 'hex');
  return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
}

function makeCookieHeader(token, maxAgeSec = 43200, isHttps = true) {
  return `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly;${isHttps ? ' Secure;' : ''} SameSite=Strict; Max-Age=${maxAgeSec}`;
}

function clearCookieHeader(isHttps = true) {
  return `${COOKIE_NAME}=; Path=/; HttpOnly;${isHttps ? ' Secure;' : ''} SameSite=Strict; Max-Age=0`;
}

module.exports = {
  COOKIE_NAME,
  parseCookies,
  signSession,
  verifySession,
  verifyPassword,
  makeCookieHeader,
  clearCookieHeader
};
