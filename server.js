/*
 * Finance Tracker server.
 * - Serves the static frontend from ./public
 * - Password-protects the data API (bcrypt hash + signed long-lived cookie,
 *   so the browser's password manager can remember the password and the
 *   session survives restarts)
 * - Persists all app data as JSON in ./data (atomic writes)
 */
const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');

const PORT = process.env.PORT || 3000;
const DATA_DIR = path.join(__dirname, 'data');
const CONFIG_PATH = path.join(DATA_DIR, 'config.json');
const DATA_PATH = path.join(DATA_DIR, 'data.json');
const COOKIE_NAME = 'ft_auth';
const COOKIE_MAX_AGE = 60 * 60 * 24 * 180; // 180 days

fs.mkdirSync(DATA_DIR, { recursive: true });

function readJSON(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return fallback;
  }
}

function writeJSON(file, obj) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  fs.renameSync(tmp, file);
}

let config = readJSON(CONFIG_PATH, null);
if (!config) {
  config = { passwordHash: null, secret: crypto.randomBytes(32).toString('hex') };
  writeJSON(CONFIG_PATH, config);
}

const DEFAULT_DATA = { budgets: [], bills: [], subscriptions: [], months: {} };

const app = express();
app.use(express.json({ limit: '10mb' }));

// ---- auth helpers -------------------------------------------------------

function authToken() {
  return crypto.createHmac('sha256', config.secret).update('auth-v1').digest('hex');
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
  if (!config.passwordHash) return false;
  const cookie = getCookies(req)[COOKIE_NAME];
  if (!cookie) return false;
  const expected = authToken();
  return (
    cookie.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(cookie), Buffer.from(expected))
  );
}

function setAuthCookie(res) {
  res.setHeader(
    'Set-Cookie',
    `${COOKIE_NAME}=${authToken()}; HttpOnly; Path=/; Max-Age=${COOKIE_MAX_AGE}; SameSite=Lax`
  );
}

function clearAuthCookie(res) {
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax`);
}

function requireAuth(req, res, next) {
  if (!isAuthed(req)) return res.status(401).json({ error: 'unauthorized' });
  next();
}

// Small brake on password guessing.
let lastFailedLogin = 0;

// ---- routes -------------------------------------------------------------

app.get('/api/status', (req, res) => {
  res.json({ needsSetup: !config.passwordHash, authed: isAuthed(req) });
});

app.post('/api/setup', (req, res) => {
  if (config.passwordHash) return res.status(403).json({ error: 'already set up' });
  const password = String((req.body && req.body.password) || '');
  if (password.length < 4) return res.status(400).json({ error: 'Password must be at least 4 characters' });
  config.passwordHash = bcrypt.hashSync(password, 10);
  writeJSON(CONFIG_PATH, config);
  setAuthCookie(res);
  res.json({ ok: true });
});

app.post('/api/login', (req, res) => {
  const wait = lastFailedLogin + 1000 - Date.now();
  const finish = () => {
    const password = String((req.body && req.body.password) || '');
    if (config.passwordHash && bcrypt.compareSync(password, config.passwordHash)) {
      setAuthCookie(res);
      res.json({ ok: true });
    } else {
      lastFailedLogin = Date.now();
      res.status(401).json({ error: 'Incorrect password' });
    }
  };
  if (wait > 0) setTimeout(finish, wait);
  else finish();
});

app.post('/api/logout', (req, res) => {
  clearAuthCookie(res);
  res.json({ ok: true });
});

app.get('/api/data', requireAuth, (req, res) => {
  res.json(readJSON(DATA_PATH, DEFAULT_DATA));
});

app.put('/api/data', requireAuth, (req, res) => {
  const body = req.body;
  if (!body || typeof body !== 'object' || !Array.isArray(body.budgets)) {
    return res.status(400).json({ error: 'invalid data' });
  }
  writeJSON(DATA_PATH, body);
  res.json({ ok: true });
});

app.use(express.static(path.join(__dirname, 'public')));

app.listen(PORT, () => {
  console.log(`Finance Tracker running at http://localhost:${PORT}`);
});
