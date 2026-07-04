/*
 * Finance Tracker API — an Express app exported as a Vercel serverless
 * function (also mounted by server.js for local dev).
 *
 * Auth: fixed password from the APP_PASSWORD env var (required — set it in
 * Vercel project settings, or inline for local dev), checked timing-safely;
 * a signed long-lived HttpOnly cookie keeps the browser unlocked. The cookie
 * signature is deterministic (env secret or derived from the password) so it
 * stays valid across serverless cold starts and deploys.
 */
const express = require('express');
const crypto = require('crypto');
const { loadData, saveData } = require('../lib/storage');

const PASSWORD = process.env.APP_PASSWORD || '';
if (!PASSWORD) {
  console.error('APP_PASSWORD is not set — logins are disabled until it is configured.');
}
const SECRET =
  process.env.SESSION_SECRET ||
  crypto.createHash('sha256').update('finance-tracker-secret:' + PASSWORD).digest('hex');
const COOKIE_NAME = 'ft_auth';
const COOKIE_MAX_AGE = 60 * 60 * 24 * 180; // 180 days

const app = express();
app.use(express.json({ limit: '10mb' }));

// ---- auth helpers -------------------------------------------------------

function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

function authToken() {
  return crypto.createHmac('sha256', SECRET).update('auth-v1').digest('hex');
}

function getCookies(req) {
  const out = {};
  const header = req.headers.cookie;
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

function isAuthed(req) {
  // Without a configured password the derived cookie signature would be
  // publicly predictable, so fail closed.
  if (!PASSWORD) return false;
  const cookie = getCookies(req)[COOKIE_NAME];
  return !!cookie && safeEqual(cookie, authToken());
}

function cookieAttrs(req) {
  const secure = (req.headers['x-forwarded-proto'] || req.protocol) === 'https' ? '; Secure' : '';
  return `; HttpOnly; Path=/; SameSite=Lax${secure}`;
}

function setAuthCookie(req, res) {
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=${authToken()}; Max-Age=${COOKIE_MAX_AGE}${cookieAttrs(req)}`);
}

function clearAuthCookie(req, res) {
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=; Max-Age=0${cookieAttrs(req)}`);
}

function requireAuth(req, res, next) {
  if (!isAuthed(req)) return res.status(401).json({ error: 'unauthorized' });
  next();
}

// ---- routes -------------------------------------------------------------

app.get('/api/status', (req, res) => {
  res.json({ authed: isAuthed(req) });
});

app.post('/api/login', (req, res) => {
  if (!PASSWORD) {
    return res.status(500).json({ error: 'Server is missing the APP_PASSWORD environment variable' });
  }
  // small fixed delay to blunt password guessing
  setTimeout(() => {
    if (safeEqual((req.body && req.body.password) || '', PASSWORD)) {
      setAuthCookie(req, res);
      res.json({ ok: true });
    } else {
      res.status(401).json({ error: 'Incorrect password' });
    }
  }, 400);
});

app.post('/api/logout', (req, res) => {
  clearAuthCookie(req, res);
  res.json({ ok: true });
});

app.get('/api/data', requireAuth, async (req, res) => {
  try {
    res.json(await loadData());
  } catch (e) {
    console.error('loadData failed:', e);
    res.status(500).json({ error: 'database error' });
  }
});

app.put('/api/data', requireAuth, async (req, res) => {
  const body = req.body;
  if (!body || typeof body !== 'object' || !Array.isArray(body.budgets)) {
    return res.status(400).json({ error: 'invalid data' });
  }
  try {
    await saveData(body);
    res.json({ ok: true });
  } catch (e) {
    console.error('saveData failed:', e);
    res.status(500).json({ error: 'database error' });
  }
});

module.exports = app;
