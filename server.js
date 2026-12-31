'use strict';

const express = require('express');
const multer = require('multer');
const bcrypt = require('bcryptjs');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const config = require('./src/config');
const {
  db,
  nowIso,
  addDaysIso,
  logAction,
  expireStaleLicenses,
  getLicenseForUser,
  licenseToPublic,
  userToPublic,
  getSettings,
  saveSettings,
  getPlanCatalog,
  getPaymentMethods,
  getApiSetupConfig,
  API_SETUP_STATUS_LABELS,
  getStockStatuses,
  getCustomStatuses,
  getCustomStatus,
  getStatusCatalog,
} = require('./src/db');
const {
  generateLicenseKey,
  normalizeLicenseKey,
  isValidLicenseKeyFormat,
  hashLicenseKey,
  encryptLicenseKey,
  encryptSecret,
  sha256,
  randomToken,
} = require('./src/crypto');
const mt5Connector = require('./src/mt5-connector');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', config.TRUST_PROXY ? 1 : false);

const API = express.Router();
const PUBLIC_DIR = path.join(__dirname, 'public');
const VALID_STATUSES = ['PENDING_PAYMENT', 'UNDER_REVIEW', 'ACTIVE_UNLOCKED', 'LOCKED_SUSPENDED'];
const DUMMY_HASH = bcrypt.hashSync('not-the-password', 10);

/* ------------------------------------------------------------------ */
/* Security headers & parsers                                          */
/* ------------------------------------------------------------------ */

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (config.IS_PROD) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com",
      "img-src 'self' data: blob:",
      "connect-src 'self'",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'",
    ].join('; ')
  );
  next();
});

app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false, limit: '1mb' }));

/* ------------------------------------------------------------------ */
/* Sessions                                                            */
/* ------------------------------------------------------------------ */

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(part.slice(idx + 1).trim());
    } catch {
      // Ignore malformed cookie values instead of failing the request.
    }
  }
  return out;
}

function sessionCookie(token, maxAgeSeconds) {
  const bits = [
    `${config.SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (config.IS_PROD) bits.push('Secure');
  return bits.join('; ');
}

function createSession(user, req, res) {
  const token = randomToken(32);
  const created = nowIso();
  const expires = new Date(Date.now() + config.SESSION_DAYS * 86400000).toISOString();
  db.prepare(
    `INSERT INTO sessions (token_hash, user_id, created_at, expires_at, ip, user_agent)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(sha256(token), user.id, created, expires, req.ip || null, (req.get('user-agent') || '').slice(0, 300));
  res.setHeader('Set-Cookie', sessionCookie(token, config.SESSION_DAYS * 86400));
}

function getSessionUser(req) {
  const cookies = parseCookies(req.headers.cookie || '');
  const token = cookies[config.SESSION_COOKIE];
  if (!token) return null;
  const tokenHash = sha256(token);
  const row = db
    .prepare(
      `SELECT u.*, s.expires_at AS session_expires
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`
    )
    .get(tokenHash);
  if (!row) return null;
  if (new Date(row.session_expires).getTime() < Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    return null;
  }
  return row;
}

function destroySession(req, res) {
  const cookies = parseCookies(req.headers.cookie || '');
  const token = cookies[config.SESSION_COOKIE];
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
  res.setHeader('Set-Cookie', sessionCookie('', 0));
}

function requireUser(req, res, next) {
  const user = getSessionUser(req);
  if (!user) return res.status(401).json({ error: 'UNAUTHORIZED', message: 'Sign in to continue.' });
  req.user = user;
  next();
}

function requireAdmin(req, res, next) {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'FORBIDDEN', message: 'Administrator access required.' });
  }
  next();
}

/* ------------------------------------------------------------------ */
/* Rate limiting (in-memory, per IP)                                   */
/* ------------------------------------------------------------------ */

const buckets = new Map();
function rateLimit({ windowMs, max, key = 'default' }) {
  return (req, res, next) => {
    const now = Date.now();
    const id = `${key}:${req.ip}`;
    let bucket = buckets.get(id);
    if (!bucket || bucket.reset < now) {
      bucket = { count: 0, reset: now + windowMs };
      buckets.set(id, bucket);
    }
    bucket.count += 1;
    if (bucket.count > max) {
      res.setHeader('Retry-After', Math.ceil((bucket.reset - now) / 1000));
      return res.status(429).json({ error: 'RATE_LIMITED', message: 'Too many requests. Try again shortly.' });
    }
    next();
  };
}
setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of buckets) if (bucket.reset < now) buckets.delete(key);
}, 60000).unref();

/* ------------------------------------------------------------------ */
/* API middleware                                                      */
/* ------------------------------------------------------------------ */

API.use((req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  // Basic CSRF hardening: cross-origin browser writes are rejected.
  if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method) && req.path !== '/v1/license/verify') {
    const origin = req.get('origin');
    if (origin) {
      try {
        if (new URL(origin).host !== req.get('host')) {
          return res.status(403).json({ error: 'CSRF', message: 'Cross-origin request rejected.' });
        }
      } catch {
        return res.status(403).json({ error: 'CSRF', message: 'Invalid origin.' });
      }
    }
  }
  next();
});
app.use('/api', API);

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

const isEmail = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(value || '').trim());

function text(value, max = 500) {
  return String(value == null ? '' : value).trim().slice(0, max);
}

function toBool(value) {
  return value === true || value === 1 || value === '1' || value === 'true';
}

function clampInt(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(Math.trunc(n), min), max);
}

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function getActiveApk() {
  return db.prepare('SELECT * FROM apk_versions WHERE is_active = 1 ORDER BY id DESC LIMIT 1').get();
}

function apkToPublic(row) {
  if (!row) return null;
  return {
    id: row.id,
    version: row.version,
    sizeBytes: row.size_bytes,
    releasedAt: row.released_at,
    releaseNotes: row.release_notes,
    originalName: row.original_name,
  };
}

function getPublicConfig() {
  const settings = getSettings();
  const methods = getPaymentMethods();
  return {
    brand: config.BRAND,
    plans: getPlanCatalog(),
    security: settings.security,
    currency: settings.currency,
    messages: settings.messages,
    paymentMethods: Object.values(methods).map((m) => ({
      id: m.id,
      label: m.label,
      network: m.network,
      address: m.address,
      hint: m.hint,
    })),
    apiSetup: getApiSetupConfig(),
    supportEmail: settings.supportEmail || config.SUPPORT_EMAIL,
  };
}

function getApiSetupQueueRows() {
  return db
    .prepare(
      `SELECT * FROM users
       WHERE role = 'user' AND (api_setup_status != 'NOT_SUBMITTED' OR api_setup_proof_file IS NOT NULL)
       ORDER BY CASE api_setup_status
         WHEN 'PENDING_REVIEW' THEN 0
         WHEN 'REJECTED' THEN 1
         ELSE 2
       END, api_setup_submitted_at ASC`
    )
    .all()
    .map(userToPublic);
}

function issueLicense({ userId = null, durationDays = 30, maxDevices = 1, createdBy = 'system', notes = null }) {
  let key;
  let lastError;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    key = generateLicenseKey();
    try {
      db.prepare(
        `INSERT INTO licenses
          (key_hash, key_enc, key_last4, user_id, duration_days, max_devices, status, created_at, created_by, notes)
         VALUES (?, ?, ?, ?, ?, ?, 'READY_TO_ACTIVATE', ?, ?, ?)`
      ).run(
        hashLicenseKey(key),
        encryptLicenseKey(key),
        key.slice(-4),
        userId,
        durationDays,
        maxDevices,
        nowIso(),
        createdBy,
        notes
      );
      return { key, license: getLicenseForUser(userId) };
    } catch (err) {
      lastError = err;
      if (!String(err.message).includes('UNIQUE')) throw err;
    }
  }
  throw lastError;
}

function findLicenseByKey(rawKey) {
  return db
    .prepare(
      `SELECT l.*, u.email AS user_email, u.status AS user_status, u.role AS user_role,
              u.stage2_status AS user_stage2_status
       FROM licenses l LEFT JOIN users u ON u.id = l.user_id
       WHERE l.key_hash = ?`
    )
    .get(hashLicenseKey(rawKey));
}

function getUserRow(id) {
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id);
}

function removeReceiptFile(filename) {
  if (!filename) return;
  const full = path.join(config.RECEIPT_DIR, path.basename(filename));
  fs.promises.unlink(full).catch(() => {});
}

function removeApkFile(filename) {
  if (!filename) return;
  const full = path.join(config.APK_DIR, path.basename(filename));
  fs.promises.unlink(full).catch(() => {});
}

function removeApiSetupProofFile(filename) {
  if (!filename) return;
  const full = path.join(config.API_SETUP_DIR, path.basename(filename));
  fs.promises.unlink(full).catch(() => {});
}

function getPassedLicenseForUser(user) {
  if (!user || user.role !== 'user' || user.status !== 'ACTIVE_UNLOCKED') return null;
  const license = getLicenseForUser(user.id);
  if (!license || license.status !== 'ACTIVE') return null;
  if (license.expires_at && new Date(license.expires_at).getTime() <= Date.now()) return null;
  return license;
}

function requirePassedLicense(req, res, next) {
  expireStaleLicenses();
  const fresh = getUserRow(req.user.id);
  if (!fresh || fresh.role !== 'user') {
    return res.status(403).json({ error: 'FORBIDDEN', message: 'Subscriber access required.' });
  }
  if (fresh.status === 'LOCKED_SUSPENDED') {
    return res.status(403).json({
      error: 'ACCOUNT_LOCKED',
      message: 'Your account is locked by the administrator. Contact support to restore access.',
    });
  }
  if (fresh.status !== 'ACTIVE_UNLOCKED') {
    return res.status(403).json({
      error: 'LICENSE_REQUIRED',
      message: 'Verify and activate your license before using API Setup or MT5 connection.',
    });
  }
  const license = getPassedLicenseForUser(fresh);
  if (!license) {
    return res.status(403).json({
      error: 'LICENSE_REQUIRED',
      message: 'Your license is not active yet. Verify and activate your license first.',
    });
  }
  req.user = fresh;
  req.license = license;
  next();
}

function apiSetupProofContentType(filename) {
  const ext = path.extname(filename || '').toLowerCase();
  return {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.pdf': 'application/pdf',
  }[ext] || 'application/octet-stream';
}

function hasValidProofSignature(filePath, ext) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const head = Buffer.alloc(16);
    const bytes = fs.readSync(fd, head, 0, 16, 0);
    const magic = head.subarray(0, bytes);
    if (ext === '.pdf') return magic.subarray(0, 5).toString('ascii') === '%PDF-';
    if (ext === '.png') return magic.length >= 8 && magic.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    if (ext === '.jpg') return magic.length >= 3 && magic[0] === 0xff && magic[1] === 0xd8 && magic[2] === 0xff;
    if (ext === '.gif') {
      const sig = magic.subarray(0, 6).toString('ascii');
      return sig === 'GIF87a' || sig === 'GIF89a';
    }
    if (ext === '.webp') {
      return magic.length >= 12 && magic.subarray(0, 4).toString('ascii') === 'RIFF' && magic.subarray(8, 12).toString('ascii') === 'WEBP';
    }
    return false;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

/* ------------------------------------------------------------------ */
/* File uploads                                                        */
/* ------------------------------------------------------------------ */

const RECEIPT_EXT = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
};

const receiptStorage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, config.RECEIPT_DIR),
  filename: (req, file, cb) => {
    const ext = RECEIPT_EXT[file.mimetype] || '.img';
    cb(null, `receipt-${Date.now()}-${crypto.randomBytes(6).toString('hex')}${ext}`);
  },
});

const uploadReceipt = multer({
  storage: receiptStorage,
  limits: { fileSize: 6 * 1024 * 1024, files: 1, fields: 12, parts: 16 },
  fileFilter: (req, file, cb) => {
    const ok = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.mimetype);
    if (!ok) return cb(new Error('Receipt must be a PNG, JPG, WEBP or GIF image.'));
    cb(null, true);
  },
});

const API_SETUP_PROOF_EXT = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'application/pdf': '.pdf',
};

const apiSetupProofStorage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, config.API_SETUP_DIR),
  filename: (req, file, cb) => {
    const ext = API_SETUP_PROOF_EXT[file.mimetype] || '.bin';
    cb(null, `api-setup-${Date.now()}-${crypto.randomBytes(12).toString('hex')}${ext}`);
  },
});

const uploadApiSetupProof = multer({
  storage: apiSetupProofStorage,
  limits: { fileSize: 6 * 1024 * 1024, files: 1, fields: 12, parts: 16 },
  fileFilter: (req, file, cb) => {
    if (!API_SETUP_PROOF_EXT[file.mimetype]) {
      return cb(new Error('Proof must be a PNG, JPG, WEBP, GIF image or PDF document.'));
    }
    cb(null, true);
  },
});

const apkStorage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, config.APK_DIR),
  filename: (req, file, cb) => {
    cb(null, `apips-${Date.now()}-${crypto.randomBytes(6).toString('hex')}.apk`);
  },
});

const uploadApk = multer({
  storage: apkStorage,
  limits: { fileSize: 300 * 1024 * 1024, files: 1, fields: 12, parts: 16 },
  fileFilter: (req, file, cb) => {
    if (!file.originalname.toLowerCase().endsWith('.apk')) {
      return cb(new Error('Only .apk files can be uploaded.'));
    }
    cb(null, true);
  },
});

/* ------------------------------------------------------------------ */
/* Public routes                                                       */
/* ------------------------------------------------------------------ */

app.get('/api/health', (req, res) => {
  res.json({ ok: true, service: 'auto-pips-portal', time: nowIso() });
});

app.get('/api/config', (req, res) => {
  res.json(getPublicConfig());
});

app.post('/api/auth/register', rateLimit({ windowMs: 60 * 60 * 1000, max: 15, key: 'register' }), (req, res) => {
  const email = text(req.body?.email, 254).toLowerCase();
  const password = String(req.body?.password || '');
  if (!isEmail(email)) {
    return res.status(400).json({ error: 'VALIDATION', message: 'Enter a valid email address.' });
  }
  if (password.length < 8) {
    return res.status(400).json({ error: 'VALIDATION', message: 'Password must be at least 8 characters.' });
  }
  if (Buffer.byteLength(password, 'utf8') > 72) {
    return res.status(400).json({ error: 'VALIDATION', message: 'Password must be 72 bytes or fewer.' });
  }
  if (db.prepare('SELECT id FROM users WHERE email = ?').get(email)) {
    return res.status(409).json({ error: 'EMAIL_EXISTS', message: 'An account with this email already exists.' });
  }
  const ts = nowIso();
  const hash = bcrypt.hashSync(password, 10);
  const result = db
    .prepare(
      `INSERT INTO users (email, password_hash, role, status, created_at, updated_at)
       VALUES (?, ?, 'user', 'PENDING_PAYMENT', ?, ?)`
    )
    .run(email, hash, ts, ts);
  const user = getUserRow(Number(result.lastInsertRowid));
  createSession(user, req, res);
  logAction({
    actorId: user.id,
    actorEmail: email,
    action: 'ACCOUNT_CREATED',
    targetUserId: user.id,
    targetEmail: email,
    details: 'Subscriber registered with email and password',
  });
  res.status(201).json({ user: userToPublic(user) });
});

app.post('/api/auth/login', rateLimit({ windowMs: 15 * 60 * 1000, max: 30, key: 'login' }), (req, res) => {
  const email = text(req.body?.email, 254).toLowerCase();
  const password = String(req.body?.password || '');
  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  const ok = bcrypt.compareSync(password, user ? user.password_hash : DUMMY_HASH);
  if (!user || !ok) {
    return res.status(401).json({ error: 'INVALID_CREDENTIALS', message: 'Invalid email or password.' });
  }
  db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(nowIso(), user.id);
  createSession(user, req, res);
  res.json({ user: userToPublic(user) });
});

app.post('/api/auth/logout', (req, res) => {
  destroySession(req, res);
  res.json({ ok: true });
});

app.get('/api/me', requireUser, (req, res) => {
  expireStaleLicenses();
  res.json({
    user: userToPublic(getUserRow(req.user.id)),
    apk: apkToPublic(getActiveApk()),
    config: getPublicConfig(),
  });
});

/* ------------------------------------------------------------------ */
/* Subscriber: payment proof                                           */
/* ------------------------------------------------------------------ */

app.post('/api/payment/submit', requireUser, uploadReceipt.single('receipt'), (req, res) => {
  const cleanup = () => req.file && removeReceiptFile(req.file.filename);
  try {
    if (req.user.role === 'admin') {
      cleanup();
      return res.status(400).json({ error: 'ADMIN_ACCOUNT', message: 'Administrator accounts do not submit payments.' });
    }
    if (!['PENDING_PAYMENT', 'UNDER_REVIEW', 'LOCKED_SUSPENDED'].includes(req.user.status)) {
      cleanup();
      return res.status(409).json({ error: 'ALREADY_ACTIVE', message: 'Your account is already unlocked.' });
    }
    const planId = text(req.body?.plan, 30).toLowerCase();
    const plan = getPlanCatalog().find((item) => item.id === planId);
    if (!plan) {
      cleanup();
      return res.status(400).json({ error: 'VALIDATION', message: 'Select a valid plan.' });
    }
    const methodId = text(req.body?.payment_method, 30).toLowerCase();
    const method = getPaymentMethods()[methodId];
    if (!method) {
      cleanup();
      return res.status(400).json({ error: 'VALIDATION', message: 'Select a payment method.' });
    }
    const ref = text(req.body?.tx_ref, 160);
    if (ref.length < 6) {
      cleanup();
      return res.status(400).json({ error: 'VALIDATION', message: 'Enter the transaction ID or hash (at least 6 characters).' });
    }
    if (!req.file) {
      return res.status(400).json({ error: 'RECEIPT_REQUIRED', message: 'Attach a screenshot of your payment receipt.' });
    }

    const previousReceipt = req.user.receipt_file;
    const settings = getSettings();
    db.prepare(
      `UPDATE users SET
        status = 'UNDER_REVIEW', plan = ?, payment_method = ?, payment_ref = ?,
        receipt_file = ?, receipt_name = ?, payment_submitted_at = ?,
        payment_amount = ?, payment_currency = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      planId,
      method.label,
      ref,
      req.file.filename,
      text(req.file.originalname, 200) || 'receipt',
      nowIso(),
      Math.round(Number(plan.price) * 100),
      settings.currency,
      nowIso(),
      req.user.id
    );
    if (previousReceipt && previousReceipt !== req.file.filename) removeReceiptFile(previousReceipt);
    logAction({
      actorId: req.user.id,
      actorEmail: req.user.email,
      action: 'PAYMENT_PROOF_SUBMITTED',
      targetEmail: req.user.email,
      details: `${plan.name} (${settings.currency} ${Number(plan.price).toFixed(2)}) via ${method.label}; ref ${ref}`,
    });
    res.json({ user: userToPublic(getUserRow(req.user.id)) });
  } catch (err) {
    cleanup();
    throw err;
  }
});

/* ------------------------------------------------------------------ */
/* Subscriber: stage 2 security upgrade proof                          */
/* ------------------------------------------------------------------ */

app.post('/api/payment/stage2/submit', requireUser, uploadReceipt.single('receipt'), (req, res) => {
  const cleanup = () => req.file && removeReceiptFile(req.file.filename);
  try {
    if (req.user.role !== 'user') {
      cleanup();
      return res.status(400).json({ error: 'ADMIN_ACCOUNT', message: 'Administrator accounts do not submit payments.' });
    }
    if (req.user.status !== 'ACTIVE_UNLOCKED') {
      cleanup();
      return res.status(403).json({ error: 'STAGE1_REQUIRED', message: 'Stage 1 must be active before the security upgrade.' });
    }
    if (!req.user.stage2_gate_open) {
      cleanup();
      return res.status(403).json({ error: 'GATE_CLOSED', message: 'The security upgrade gate is not open yet. Contact support.' });
    }
    if (!['AVAILABLE', 'REJECTED'].includes(req.user.stage2_status)) {
      cleanup();
      return res.status(409).json({ error: 'STAGE2_NOT_AVAILABLE', message: 'The security upgrade is not ready for a new proof.' });
    }
    if (!req.file) {
      return res.status(400).json({ error: 'RECEIPT_REQUIRED', message: 'Attach a screenshot of the security upgrade payment.' });
    }
    const methodId = text(req.body?.payment_method, 30).toLowerCase();
    const method = getPaymentMethods()[methodId];
    if (!method) {
      cleanup();
      return res.status(400).json({ error: 'VALIDATION', message: 'Select a payment method.' });
    }
    const ref = text(req.body?.tx_ref, 160);
    if (ref.length < 6) {
      cleanup();
      return res.status(400).json({ error: 'VALIDATION', message: 'Enter the transaction ID or hash (at least 6 characters).' });
    }
    const settings = getSettings();
    const previous = req.user.stage2_receipt_file;
    db.prepare(
      `UPDATE users SET
        stage2_status = 'UNDER_REVIEW', stage2_ref = ?, stage2_method = ?,
        stage2_receipt_file = ?, stage2_receipt_name = ?, stage2_submitted_at = ?,
        stage2_amount = ?, stage2_currency = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      ref,
      method.label,
      req.file.filename,
      text(req.file.originalname, 200) || 'receipt',
      nowIso(),
      Math.round(Number(settings.security.price) * 100),
      settings.currency,
      nowIso(),
      req.user.id
    );
    if (previous && previous !== req.file.filename) removeReceiptFile(previous);
    logAction({
      actorId: req.user.id,
      actorEmail: req.user.email,
      action: 'STAGE2_PROOF_SUBMITTED',
      targetEmail: req.user.email,
      details: `${settings.security.name} (${settings.currency} ${Number(settings.security.price).toFixed(2)}) via ${method.label}; ref ${ref}`,
    });
    res.json({ user: userToPublic(getUserRow(req.user.id)) });
  } catch (err) {
    cleanup();
    throw err;
  }
});

/* ------------------------------------------------------------------ */
/* Subscriber: API setup fee proof                                     */
/* ------------------------------------------------------------------ */

app.get('/api/api-setup/proof', requireUser, requirePassedLicense, (req, res) => {
  const fresh = getUserRow(req.user.id);
  if (!fresh || !fresh.api_setup_proof_file) {
    return res.status(404).json({ error: 'NOT_FOUND', message: 'No API setup proof is on file.' });
  }
  const filePath = path.join(config.API_SETUP_DIR, path.basename(fresh.api_setup_proof_file));
  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ error: 'FILE_MISSING', message: 'Proof file is missing from storage.' });
  }
  res.setHeader('Content-Type', apiSetupProofContentType(fresh.api_setup_proof_file));
  res.setHeader('Content-Disposition', 'inline');
  res.setHeader('Cache-Control', 'private, no-store');
  res.sendFile(filePath);
});

app.post(
  '/api/api-setup/proof',
  requireUser,
  requirePassedLicense,
  uploadApiSetupProof.single('proof'),
  (req, res) => {
    const cleanup = () => req.file && removeApiSetupProofFile(req.file.filename);
    try {
      if (req.user.api_setup_status === 'PAID') {
        cleanup();
        return res.status(409).json({
          error: 'API_SETUP_ALREADY_PAID',
          message: 'Your API setup fee is already marked as paid by the administrator.',
        });
      }
      if (req.user.api_setup_status === 'PENDING_REVIEW' && req.user.api_setup_proof_file) {
        cleanup();
        return res.status(409).json({
          error: 'API_SETUP_UNDER_REVIEW',
          message: 'Your API setup payment proof is already pending review. Please wait for the administrator.',
        });
      }
      if (!req.file) {
        return res.status(400).json({ error: 'PROOF_REQUIRED', message: 'Attach an image or PDF of your payment proof.' });
      }
      const ext = API_SETUP_PROOF_EXT[req.file.mimetype] || '';
      if (!ext || !hasValidProofSignature(req.file.path, ext)) {
        cleanup();
        return res.status(400).json({
          error: 'UPLOAD',
          message: 'Proof must be a valid PNG, JPG, WEBP, GIF image or PDF document.',
        });
      }
      const ref = text(req.body?.tx_ref, 160);
      const methodId = text(req.body?.payment_method, 30).toLowerCase();
      const methods = getPaymentMethods();
      const method = methodId && methods[methodId] ? methods[methodId] : null;
      const methodLabel = methodId === 'usdt_trc20' || !method ? 'USDT (TRC20)' : method.label;
      const apiSetup = getApiSetupConfig();
      const previous = req.user.api_setup_proof_file;
      const ts = nowIso();
      db.prepare(
        `UPDATE users SET
          api_setup_status = 'PENDING_REVIEW', api_setup_ref = ?, api_setup_method = ?,
          api_setup_proof_file = ?, api_setup_proof_name = ?, api_setup_submitted_at = ?,
          api_setup_reviewed_at = NULL, api_setup_reviewed_by = NULL, api_setup_note = NULL,
          api_setup_amount = ?, api_setup_currency = ?, updated_at = ?
         WHERE id = ?`
      ).run(
        ref || null,
        methodLabel,
        req.file.filename,
        text(req.file.originalname, 200) || 'payment-proof',
        ts,
        Math.round(Number(apiSetup.price) * 100),
        apiSetup.currency,
        ts,
        req.user.id
      );
      if (previous && previous !== req.file.filename) removeApiSetupProofFile(previous);
      logAction({
        actorId: req.user.id,
        actorEmail: req.user.email,
        action: 'API_SETUP_PROOF_SUBMITTED',
        targetUserId: req.user.id,
        targetEmail: req.user.email,
        details: `${apiSetup.title} (${Number(apiSetup.price)} ${apiSetup.currency}) via ${methodLabel}${ref ? `; ref ${ref}` : ''} · status Pending Review`,
      });
      res.json({
        user: userToPublic(getUserRow(req.user.id)),
        message: 'Payment proof submitted. Status: Pending Review. An administrator will verify your payment.',
      });
    } catch (err) {
      cleanup();
      throw err;
    }
  }
);

/* ------------------------------------------------------------------ */
/* Subscriber: MT5 connection (gated by API setup fee)                 */
/* ------------------------------------------------------------------ */

app.post('/api/mt5/connect', requireUser, requirePassedLicense, async (req, res, next) => {
  try {
    if (req.user.api_setup_status !== 'PAID') {
      return res.status(403).json({
        error: 'API_SETUP_REQUIRED',
        message: 'The API setup fee must be marked Paid by the administrator before connecting MT5.',
        apiSetupStatus: req.user.api_setup_status || 'NOT_SUBMITTED',
      });
    }
    const brokerRaw = String(req.body?.broker == null ? '' : req.body.broker).trim();
    const serverRaw = String(req.body?.server == null ? '' : req.body.server).trim();
    const loginRaw = String(req.body?.login == null ? '' : req.body.login).trim();
    const password = String(req.body?.password == null ? '' : req.body.password);
    const fields = {};
    if (!brokerRaw) fields.broker = 'Broker name is required.';
    else if (brokerRaw.length > 120) fields.broker = 'Broker name is too long.';
    if (!serverRaw) fields.server = 'Server name is required.';
    else if (serverRaw.length > 120) fields.server = 'Server name is too long.';
    if (!loginRaw) fields.login = 'MT5 Login ID is required.';
    else if (loginRaw.length > 80) fields.login = 'MT5 Login ID is too long.';
    if (!password) fields.password = 'MT5 password is required.';
    else if (password.length > 256) fields.password = 'Password is too long.';
    if (Object.keys(fields).length) {
      return res.status(400).json({
        error: 'VALIDATION',
        message: 'Complete all required MT5 connection fields.',
        fields,
      });
    }

    const broker = brokerRaw;
    const server = serverRaw;
    const login = loginRaw;
    const ts = nowIso();
    // Persist the broker/credential record BEFORE starting the staged connection
    // sequence. The password is encrypted at rest and never logged or returned.
    const inserted = db.prepare(
      `INSERT INTO mt5_connection_attempts
        (user_id, broker, server, login, password_enc, status, reason, progress, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'CONNECTING', NULL, 0, ?, ?)`
    ).run(req.user.id, broker, server, login, encryptSecret(password), ts, ts);
    const attemptId = Number(inserted.lastInsertRowid);

    let result;
    try {
      result = await mt5Connector.connect({ broker, server, login, password });
    } catch {
      // Never leak stack traces or credential details to the subscriber.
      const failedAt = nowIso();
      db.prepare(
        `UPDATE mt5_connection_attempts
         SET status = 'FAILED', reason = 'CONNECTION_ERROR', progress = 0, updated_at = ?
         WHERE id = ?`
      ).run(failedAt, attemptId);
      logAction({
        actorId: req.user.id,
        actorEmail: req.user.email,
        action: 'MT5_CONNECTION_ATTEMPT',
        targetUserId: req.user.id,
        targetEmail: req.user.email,
        details: `${broker} · ${server} · login ${login} · FAILED`,
        createdAt: failedAt,
      });
      return res.status(200).json({
        ok: false,
        connected: false,
        status: 'FAILED',
        code: 'FAILED',
        progress: 0,
        message: 'Connection could not be started. Please try again or contact the admin.',
        attemptId,
        saved: true,
        attemptedAt: failedAt,
      });
    }

    const finalStatus = result.code || result.status || 'FAILED';
    const finalProgress = Math.min(Math.max(Number(result.progress ?? 90), 0), 90);
    const finishedAt = nowIso();
    db.prepare(
      `UPDATE mt5_connection_attempts
       SET status = ?, reason = ?, progress = ?, updated_at = ?
       WHERE id = ?`
    ).run(finalStatus, finalStatus, finalProgress, finishedAt, attemptId);
    logAction({
      actorId: req.user.id,
      actorEmail: req.user.email,
      action: 'MT5_CONNECTION_ATTEMPT',
      targetUserId: req.user.id,
      targetEmail: req.user.email,
      details: `${broker} · ${server} · login ${login} · ${finalStatus} at ${finalProgress}%`,
      createdAt: finishedAt,
    });
    return res.json({
      ok: false,
      connected: false,
      status: finalStatus,
      code: finalStatus,
      progress: finalProgress,
      message: result.message,
      attemptId,
      saved: true,
      attemptedAt: ts,
      completedAt: finishedAt,
    });
  } catch (err) {
    next(err);
  }
});

/* ------------------------------------------------------------------ */
/* Subscriber: license activation & device reset                       */
/* ------------------------------------------------------------------ */

app.post('/api/license/activate', requireUser, (req, res) => {
  if (req.user.status !== 'ACTIVE_UNLOCKED') {
    return res.status(403).json({ error: 'LOCKED', message: 'Access denied. Complete payment or contact Admin.' });
  }
  expireStaleLicenses();
  const license = getLicenseForUser(req.user.id);
  if (!license) {
    return res.status(404).json({ error: 'NO_LICENSE', message: 'No license has been issued yet. Contact support.' });
  }
  if (license.status === 'REVOKED') {
    return res.status(403).json({ error: 'REVOKED', message: 'This license has been revoked. Contact support.' });
  }
  if (license.status === 'EXPIRED') {
    return res.status(410).json({ error: 'EXPIRED', message: 'This license has expired. Renew your plan.' });
  }
  if (license.status === 'ACTIVE') {
    return res.json({ license: licenseToPublic(license), alreadyActive: true });
  }
  const activatedAt = nowIso();
  const expiresAt = addDaysIso(license.duration_days, new Date(activatedAt));
  db.prepare(
    `UPDATE licenses SET status = 'ACTIVE', activated_at = ?, expires_at = ? WHERE id = ?`
  ).run(activatedAt, expiresAt, license.id);
  logAction({
    actorId: req.user.id,
    actorEmail: req.user.email,
    action: 'LICENSE_ACTIVATED',
    targetEmail: req.user.email,
    details: `Self-activated in portal; ${license.duration_days === 0 ? 'Lifetime' : `${license.duration_days} days`}`,
  });
  res.json({ license: licenseToPublic(getLicenseForUser(req.user.id)), alreadyActive: false });
});

app.post('/api/license/device-reset-request', requireUser, (req, res) => {
  if (req.user.status !== 'ACTIVE_UNLOCKED') {
    return res.status(403).json({ error: 'LOCKED', message: 'Access denied. Complete payment or contact Admin.' });
  }
  const license = getLicenseForUser(req.user.id);
  if (!license) return res.status(404).json({ error: 'NO_LICENSE', message: 'No license found.' });
  const pending = db
    .prepare(`SELECT id FROM device_reset_requests WHERE user_id = ? AND status = 'PENDING'`)
    .get(req.user.id);
  if (pending) {
    return res.status(409).json({ error: 'REQUEST_PENDING', message: 'A device reset request is already pending.' });
  }
  const note = text(req.body?.note, 300);
  db.prepare(
    `INSERT INTO device_reset_requests (user_id, license_id, status, note, created_at)
     VALUES (?, ?, 'PENDING', ?, ?)`
  ).run(req.user.id, license.id, note || null, nowIso());
  logAction({
    actorId: req.user.id,
    actorEmail: req.user.email,
    action: 'DEVICE_RESET_REQUESTED',
    targetEmail: req.user.email,
    details: note || 'Subscriber requested an Android device reset',
  });
  res.status(201).json({ user: userToPublic(getUserRow(req.user.id)) });
});

/* ------------------------------------------------------------------ */
/* Subscriber: APK metadata & gated download                           */
/* ------------------------------------------------------------------ */

app.get('/api/apk/latest', requireUser, (req, res) => {
  res.json({ apk: apkToPublic(getActiveApk()) });
});

app.get('/api/v1/apk/download', requireUser, (req, res, next) => {
  if (req.user.status !== 'ACTIVE_UNLOCKED') {
    return res.status(403).json({
      error: 'LOCKED',
      message: 'Access denied. Your account must be active and payment verified to download the APK.',
    });
  }
  if (req.user.stage2_status !== 'CLEARED') {
    return res.status(403).json({
      error: 'STAGE2_REQUIRED',
      message: 'Step 2 of 2: security upgrade required to finish setup. The APK is released after stage 2 is verified.',
      stage2_status: req.user.stage2_status || 'WAITING',
      stage2_gate_open: Boolean(req.user.stage2_gate_open),
    });
  }
  expireStaleLicenses();
  const currentLicense = getLicenseForUser(req.user.id);
  if (currentLicense && ['REVOKED', 'EXPIRED'].includes(currentLicense.status)) {
    return res.status(403).json({
      error: 'LICENSE_INACTIVE',
      message: 'Access denied. Your license is no longer active. Contact Admin to renew.',
    });
  }
  const apk = getActiveApk();
  if (!apk) return res.status(404).json({ error: 'NO_APK', message: 'No APK build is currently published.' });
  const filePath = path.join(config.APK_DIR, path.basename(apk.filename));
  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ error: 'FILE_MISSING', message: 'The published APK file is missing. Contact support.' });
  }
  db.prepare(
    `INSERT INTO downloads (user_id, apk_id, version, ip, created_at) VALUES (?, ?, ?, ?, ?)`
  ).run(req.user.id, apk.id, apk.version, req.ip || null, nowIso());
  logAction({
    actorId: req.user.id,
    actorEmail: req.user.email,
    action: 'APK_DOWNLOADED',
    targetEmail: req.user.email,
    details: `${apk.version} (${apk.original_name})`,
  });
  res.setHeader('Content-Type', 'application/vnd.android.package-archive');
  res.setHeader('Content-Disposition', `attachment; filename="AUTO-PIPS-AI-BOT-${apk.version}.apk"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.download(filePath, `AUTO-PIPS-AI-BOT-${apk.version}.apk`, (err) => {
    if (err && !res.headersSent) next(err);
  });
});

/* ------------------------------------------------------------------ */
/* Android license verification API                                    */
/* ------------------------------------------------------------------ */

app.post(
  '/api/v1/license/verify',
  rateLimit({ windowMs: 60 * 1000, max: 180, key: 'verify' }),
  (req, res) => {
    const rawKey = normalizeLicenseKey(req.body?.license_key);
    const hwid = text(req.body?.device_hwid, 180);
    if (!rawKey || !isValidLicenseKeyFormat(rawKey) || hwid.length < 6) {
      return res.status(400).json({
        valid: false,
        status: 'LOCKED',
        message: 'Invalid request. A valid license_key and device_hwid are required.',
      });
    }

    let row = findLicenseByKey(rawKey);
    if (!row || !row.user_id) {
      return res.json({
        valid: false,
        status: 'LOCKED',
        reason: 'INVALID_KEY',
        message: 'Access denied. Complete payment or contact Admin.',
      });
    }

    if (row.status === 'ACTIVE' && row.expires_at && new Date(row.expires_at).getTime() < Date.now()) {
      db.prepare(`UPDATE licenses SET status = 'EXPIRED' WHERE id = ?`).run(row.id);
      row.status = 'EXPIRED';
      logAction({
        actorEmail: 'system',
        action: 'LICENSE_EXPIRED',
        targetEmail: row.user_email,
        details: `License …${row.key_last4} expired at ${row.expires_at}`,
      });
    }

    if (row.user_status !== 'ACTIVE_UNLOCKED') {
      return res.json({
        valid: false,
        status: 'LOCKED',
        reason: `ACCOUNT_${row.user_status}`,
        message: 'Access denied. Complete payment or contact Admin.',
      });
    }
    if (row.status === 'REVOKED') {
      return res.json({
        valid: false,
        status: 'LOCKED',
        reason: 'REVOKED',
        message: 'Access denied. This license has been revoked. Contact Admin.',
      });
    }
    if (row.status === 'EXPIRED') {
      return res.json({
        valid: false,
        status: 'LOCKED',
        reason: 'EXPIRED',
        message: 'License expired. Renew your plan to unlock the scalping engine.',
      });
    }
    if (row.status === 'READY_TO_ACTIVATE') {
      const activatedAt = nowIso();
      const expiresAt = addDaysIso(row.duration_days, new Date(activatedAt));
      // Conditional update prevents two devices racing to claim the same first activation.
      const activation = db
        .prepare(
          `UPDATE licenses
           SET status = 'ACTIVE', device_hwid = ?, activated_at = ?, expires_at = ?
           WHERE id = ? AND status = 'READY_TO_ACTIVATE'`
        )
        .run(hwid, activatedAt, expiresAt, row.id);
      if (activation.changes === 1) {
        logAction({
          actorEmail: row.user_email,
          action: 'LICENSE_ACTIVATED',
          targetEmail: row.user_email,
          details: `Auto-activated on first APK login; device ${hwid.slice(0, 6)}…${hwid.slice(-4)}`,
        });
        return res.json({
          valid: true,
          status: 'ACTIVE',
          expires_at: expiresAt,
          activated_at: activatedAt,
          duration_days: row.duration_days,
          stage2_cleared: row.user_stage2_status === 'CLEARED',
          message: 'License verified. Scalping engine unlocked.',
        });
      }
      // Another request won the activation race; continue with the fresh row.
      row = findLicenseByKey(rawKey);
      if (!row || row.status !== 'ACTIVE') {
        return res.json({
          valid: false,
          status: 'LOCKED',
          reason: 'RETRY',
          message: 'License state changed. Try verification again.',
        });
      }
    }

    // ACTIVE license.
    if (row.device_hwid && row.device_hwid !== hwid) {
      return res.json({
        valid: false,
        status: 'LOCKED',
        reason: 'DEVICE_MISMATCH',
        message: 'Access denied. This license is bound to another device. Request a device reset from the portal.',
      });
    }
    if (!row.device_hwid) {
      // Portal activation leaves HWID unbound; first APK launch locks it to this device.
      const bind = db
        .prepare('UPDATE licenses SET device_hwid = ? WHERE id = ? AND device_hwid IS NULL')
        .run(hwid, row.id);
      if (bind.changes === 1) {
        logAction({
          actorEmail: row.user_email,
          action: 'DEVICE_BOUND',
          targetEmail: row.user_email,
          details: `First APK login bound device ${hwid.slice(0, 6)}…${hwid.slice(-4)}`,
        });
      } else {
        row = findLicenseByKey(rawKey);
        if (row.device_hwid && row.device_hwid !== hwid) {
          return res.json({
            valid: false,
            status: 'LOCKED',
            reason: 'DEVICE_MISMATCH',
            message: 'Access denied. This license is bound to another device. Request a device reset from the portal.',
          });
        }
      }
    }
    return res.json({
      valid: true,
      status: 'ACTIVE',
      expires_at: row.expires_at,
      activated_at: row.activated_at,
      duration_days: row.duration_days,
      stage2_cleared: row.user_stage2_status === 'CLEARED',
      message: 'License verified. Scalping engine unlocked.',
    });
  }
);

/* ------------------------------------------------------------------ */
/* Admin: overview                                                     */
/* ------------------------------------------------------------------ */

app.get('/api/admin/stats', requireUser, requireAdmin, (req, res) => {
  expireStaleLicenses();
  const totalSubscribers = db.prepare(`SELECT COUNT(*) AS n FROM users WHERE role = 'user'`).get().n;
  const active = db
    .prepare(`SELECT COUNT(*) AS n FROM users WHERE role = 'user' AND status = 'ACTIVE_UNLOCKED'`)
    .get().n;
  const pending = db
    .prepare(`SELECT COUNT(*) AS n FROM users WHERE role = 'user' AND status = 'PENDING_PAYMENT'`)
    .get().n;
  const underReview = db
    .prepare(`SELECT COUNT(*) AS n FROM users WHERE role = 'user' AND status = 'UNDER_REVIEW'`)
    .get().n;
  const locked = db
    .prepare(`SELECT COUNT(*) AS n FROM users WHERE role = 'user' AND status = 'LOCKED_SUSPENDED'`)
    .get().n;
  const activeLicenses = db
    .prepare(
      `SELECT COUNT(*) AS n FROM licenses l
       JOIN users u ON u.id = l.user_id
       WHERE l.status = 'ACTIVE' AND u.status = 'ACTIVE_UNLOCKED'
         AND (l.expires_at IS NULL OR l.expires_at > ?)`
    )
    .get(nowIso()).n;
  const stage2Review = db
    .prepare(`SELECT COUNT(*) AS n FROM users WHERE role = 'user' AND stage2_status = 'UNDER_REVIEW'`)
    .get().n;
  const stage2Complete = db
    .prepare(`SELECT COUNT(*) AS n FROM users WHERE role = 'user' AND stage2_status = 'CLEARED'`)
    .get().n;
  const totalDownloads = db.prepare('SELECT COUNT(*) AS n FROM downloads').get().n;
  const pendingResets = db
    .prepare(`SELECT COUNT(*) AS n FROM device_reset_requests WHERE status = 'PENDING'`)
    .get().n;
  const apiSetupReview = db
    .prepare(`SELECT COUNT(*) AS n FROM users WHERE role = 'user' AND api_setup_status = 'PENDING_REVIEW'`)
    .get().n;
  res.json({
    totalSubscribers,
    active,
    pending,
    underReview,
    locked,
    activeLicenses,
    stage2Review,
    stage2Complete,
    totalDownloads,
    pendingResets,
    apiSetupReview,
  });
});

/* ------------------------------------------------------------------ */
/* Admin: plans, messages and custom statuses                          */
/* ------------------------------------------------------------------ */

app.get('/api/admin/settings', requireUser, requireAdmin, (req, res) => {
  res.json({
    settings: getSettings(),
    plans: getPlanCatalog(),
    statuses: getStatusCatalog(),
  });
});

app.put('/api/admin/settings', requireUser, requireAdmin, (req, res) => {
  const current = getSettings();
  const patch = {};
  if (req.body?.plans !== undefined) {
    if (!req.body.plans || typeof req.body.plans !== 'object' || Array.isArray(req.body.plans)) {
      return res.status(400).json({ error: 'VALIDATION', message: 'plans must be an object.' });
    }
    patch.plans = {};
    for (const plan of getPlanCatalog()) {
      const input = req.body.plans[plan.id];
      if (!input) continue;
      const price = Number(input.price ?? plan.price);
      if (!Number.isFinite(price) || price < 1 || price > 100000) {
        return res.status(400).json({ error: 'VALIDATION', message: `Invalid price for ${plan.name}.` });
      }
      const entry = {
        price: Math.round(price * 100) / 100,
        description: text(input.description ?? current.plans[plan.id]?.description ?? plan.description, 300),
      };
      if (input.name !== undefined) {
        const name = text(input.name, 60);
        if (name.length < 2) return res.status(400).json({ error: 'VALIDATION', message: `Invalid name for ${plan.name}.` });
        entry.name = name;
      }
      if (input.durationDays !== undefined) {
        const days = Number(input.durationDays);
        if (!Number.isInteger(days) || days < 0 || days > 3650) {
          return res.status(400).json({ error: 'VALIDATION', message: `Invalid duration for ${plan.name}.` });
        }
        entry.durationDays = days;
      }
      patch.plans[plan.id] = entry;
    }
  }
  if (req.body?.security !== undefined) {
    const price = Number(req.body.security.price);
    if (!Number.isFinite(price) || price < 1 || price > 100000) {
      return res.status(400).json({ error: 'VALIDATION', message: 'Invalid security upgrade price.' });
    }
    patch.security = {
      name: text(req.body.security.name ?? current.security.name, 80) || 'Security Upgrade',
      price: Math.round(price * 100) / 100,
      description: text(req.body.security.description ?? current.security.description, 400),
    };
  }
  if (req.body?.currency !== undefined) {
    const currency = text(req.body.currency, 8).toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) return res.status(400).json({ error: 'VALIDATION', message: 'Currency must be a 3-letter code.' });
    patch.currency = currency;
  }
  if (req.body?.wallets !== undefined) {
    patch.wallets = {
      trc20: text(req.body.wallets.trc20, 200),
      erc20: text(req.body.wallets.erc20, 200),
      bank: text(req.body.wallets.bank, 1000),
    };
  }
  if (req.body?.apiSetup !== undefined) {
    const input = req.body.apiSetup || {};
    const price = Number(input.price ?? current.apiSetup.price);
    if (!Number.isFinite(price) || price < 0 || price > 100000) {
      return res.status(400).json({ error: 'VALIDATION', message: 'Invalid API setup fee.' });
    }
    patch.apiSetup = {
      title: text(input.title ?? current.apiSetup.title, 80) || 'API Setup',
      price: Math.round(price * 100) / 100,
      message:
        text(input.message ?? current.apiSetup.message, 400) ||
        'An API setup fee is required before connecting your MT5 account to your broker.',
      extraOptions: text(input.extraOptions ?? current.apiSetup.extraOptions, 1000),
    };
  }
  if (req.body?.supportEmail !== undefined) {
    const email = text(req.body.supportEmail, 254).toLowerCase();
    if (!isEmail(email)) {
      return res.status(400).json({ error: 'VALIDATION', message: 'Enter a valid support/admin contact email.' });
    }
    patch.supportEmail = email;
  }
  if (req.body?.messages !== undefined) {
    patch.messages = {};
    for (const key of Object.keys(current.messages)) {
      if (req.body.messages[key] !== undefined) {
        patch.messages[key] = text(req.body.messages[key], 1200);
      }
    }
  }
  const saved = saveSettings(patch);
  logAction({
    actorId: req.user.id,
    actorEmail: req.user.email,
    action: 'SETTINGS_UPDATED',
    targetEmail: null,
    details: 'Plans, messages or wallet settings updated',
  });
  res.json({ settings: saved, plans: getPlanCatalog(), statuses: getStatusCatalog() });
});

app.post('/api/admin/statuses', requireUser, requireAdmin, (req, res) => {
  const label = text(req.body?.label, 40);
  const tone = text(req.body?.tone, 20).toLowerCase();
  if (!label) return res.status(400).json({ error: 'VALIDATION', message: 'Status label is required.' });
  if (!['emerald', 'blue', 'amber', 'red', 'slate'].includes(tone)) {
    return res.status(400).json({ error: 'VALIDATION', message: 'Choose a valid badge colour.' });
  }
  if (getCustomStatuses().some((status) => status.label.toLowerCase() === label.toLowerCase())) {
    return res.status(409).json({ error: 'DUPLICATE', message: 'A custom status with that label already exists.' });
  }
  const result = db.prepare('INSERT INTO custom_statuses (label, tone, created_at) VALUES (?, ?, ?)').run(label, tone, nowIso());
  logAction({ actorId: req.user.id, actorEmail: req.user.email, action: 'CUSTOM_STATUS_CREATED', targetEmail: null, details: `${label} (${tone})` });
  res.status(201).json({ status: getCustomStatus(Number(result.lastInsertRowid)), statuses: getStatusCatalog() });
});

app.delete('/api/admin/statuses/:id', requireUser, requireAdmin, (req, res) => {
  const status = getCustomStatus(Number(req.params.id));
  if (!status) return res.status(404).json({ error: 'NOT_FOUND', message: 'Custom status not found.' });
  db.prepare('UPDATE users SET custom_status_id = NULL WHERE custom_status_id = ?').run(status.id);
  db.prepare('DELETE FROM custom_statuses WHERE id = ?').run(status.id);
  logAction({ actorId: req.user.id, actorEmail: req.user.email, action: 'CUSTOM_STATUS_DELETED', targetEmail: null, details: status.label });
  res.json({ ok: true, statuses: getStatusCatalog() });
});

/* ------------------------------------------------------------------ */
/* Admin: plans manager                                                */
/* ------------------------------------------------------------------ */

app.get('/api/admin/plans', requireUser, requireAdmin, (req, res) => {
  res.json({ plans: getPlanCatalog() });
});

app.post('/api/admin/plans', requireUser, requireAdmin, (req, res) => {
  const name = text(req.body?.name, 60);
  if (name.length < 2) return res.status(400).json({ error: 'VALIDATION', message: 'Plan name must be at least 2 characters.' });
  const price = Number(req.body?.price);
  if (!Number.isFinite(price) || price < 1 || price > 100000) {
    return res.status(400).json({ error: 'VALIDATION', message: 'Enter a valid plan price.' });
  }
  const durationDays = Number(req.body?.durationDays);
  if (!Number.isInteger(durationDays) || durationDays < 0 || durationDays > 3650) {
    return res.status(400).json({ error: 'VALIDATION', message: 'Duration must be 0 (lifetime) or a whole number of days up to 3650.' });
  }
  const description = text(req.body?.description, 300);
  const existingIds = new Set([...Object.keys(config.PLANS), ...getPlanCatalog().map((plan) => plan.id)]);
  let id;
  do {
    id = `custom_${crypto.randomBytes(4).toString('hex')}`;
  } while (existingIds.has(id));
  const settings = getSettings();
  saveSettings({
    plans: {
      [id]: {
        custom: true,
        name,
        price: Math.round(price * 100) / 100,
        durationDays,
        description,
        currency: settings.currency || 'USD',
        createdAt: nowIso(),
      },
    },
  });
  const plan = getPlanCatalog().find((item) => item.id === id);
  logAction({
    actorId: req.user.id,
    actorEmail: req.user.email,
    action: 'PLAN_CREATED',
    targetEmail: null,
    details: `${name} · ${Math.round(price * 100) / 100} ${settings.currency || 'USD'} · ${durationDays === 0 ? 'Lifetime' : `${durationDays} days`}`,
  });
  res.status(201).json({ plan, plans: getPlanCatalog() });
});

app.put('/api/admin/plans/:id', requireUser, requireAdmin, (req, res) => {
  const id = text(req.params.id, 60);
  const current = getPlanCatalog().find((plan) => plan.id === id);
  if (!current) return res.status(404).json({ error: 'NOT_FOUND', message: 'Plan not found.' });
  const name = req.body?.name !== undefined ? text(req.body.name, 60) : current.name;
  if (name.length < 2) return res.status(400).json({ error: 'VALIDATION', message: 'Plan name must be at least 2 characters.' });
  const price = Number(req.body?.price ?? current.price);
  if (!Number.isFinite(price) || price < 1 || price > 100000) {
    return res.status(400).json({ error: 'VALIDATION', message: 'Enter a valid plan price.' });
  }
  const durationDays = Number(req.body?.durationDays ?? current.durationDays);
  if (!Number.isInteger(durationDays) || durationDays < 0 || durationDays > 3650) {
    return res.status(400).json({ error: 'VALIDATION', message: 'Duration must be 0 (lifetime) or a whole number of days up to 3650.' });
  }
  const description = req.body?.description !== undefined ? text(req.body.description, 300) : current.description;
  const settings = getSettings();
  const update = {
    name,
    price: Math.round(price * 100) / 100,
    durationDays,
    description,
    currency: settings.currency || current.currency || 'USD',
  };
  if (current.custom) update.custom = true;
  saveSettings({ plans: { [id]: update } });
  const plan = getPlanCatalog().find((item) => item.id === id);
  logAction({
    actorId: req.user.id,
    actorEmail: req.user.email,
    action: 'PLAN_UPDATED',
    targetEmail: null,
    details: `${name} · ${Math.round(price * 100) / 100} ${settings.currency || 'USD'} · ${durationDays === 0 ? 'Lifetime' : `${durationDays} days`}`,
  });
  res.json({ plan, plans: getPlanCatalog() });
});

/* ------------------------------------------------------------------ */
/* Admin: subscribers                                                  */
/* ------------------------------------------------------------------ */

app.get('/api/admin/users', requireUser, requireAdmin, (req, res) => {
  expireStaleLicenses();
  const q = text(req.query.q, 120).toLowerCase();
  const status = text(req.query.status, 40).toUpperCase();
  const rows = db.prepare(`SELECT * FROM users WHERE role = 'user' ORDER BY created_at DESC LIMIT 1000`).all();
  let users = rows.map((row) => {
    const pub = userToPublic(row);
    // Admins can see the full assigned key in the command center.
    pub.license = licenseToPublic(getLicenseForUser(row.id));
    const reset = db
      .prepare(
        `SELECT * FROM device_reset_requests WHERE user_id = ? ORDER BY id DESC LIMIT 1`
      )
      .get(row.id);
    return {
      ...pub,
      resetRequest: reset
        ? { id: reset.id, status: reset.status, note: reset.note, createdAt: reset.created_at }
        : null,
      downloads: db.prepare('SELECT COUNT(*) AS n FROM downloads WHERE user_id = ?').get(row.id).n,
    };
  });
  if (status && VALID_STATUSES.includes(status)) users = users.filter((u) => u.status === status);
  if (q) {
    users = users.filter((u) => {
      const haystack = [u.email, u.plan, u.planName, u.status, u.paymentRef, u.license?.key]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }
  res.json({ users });
});

app.post('/api/admin/users/:id/status', requireUser, requireAdmin, (req, res) => {
  const target = getUserRow(Number(req.params.id));
  if (!target || target.role !== 'user') {
    return res.status(404).json({ error: 'NOT_FOUND', message: 'Subscriber not found.' });
  }
  const status = text(req.body?.status, 40).toUpperCase();
  if (!VALID_STATUSES.includes(status)) {
    return res.status(400).json({ error: 'VALIDATION', message: 'Invalid account status.' });
  }
  if (target.status === status) {
    return res.json({ user: userToPublic(target), unchanged: true });
  }
  const ts = nowIso();
  db.prepare('UPDATE users SET status = ?, custom_status_id = NULL, updated_at = ? WHERE id = ?').run(status, ts, target.id);
  if (status === 'ACTIVE_UNLOCKED') {
    db.prepare(
      `UPDATE users SET
        stage2_gate_open = 1,
        stage2_status = CASE WHEN stage2_status = 'CLEARED' THEN 'CLEARED' ELSE 'AVAILABLE' END
       WHERE id = ?`
    ).run(target.id);
  }
  if (status === 'LOCKED_SUSPENDED') {
    // Cut every live browser session immediately; the subscriber can sign in again to submit a new proof.
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(target.id);
  }

  let autoLicense = null;
  if (status === 'ACTIVE_UNLOCKED') {
    const existing = getLicenseForUser(target.id);
    if (!existing || ['REVOKED', 'EXPIRED'].includes(existing.status)) {
      if (existing) {
        db.prepare(
          `UPDATE licenses SET status = 'REVOKED' WHERE user_id = ? AND status IN ('ACTIVE', 'READY_TO_ACTIVATE', 'EXPIRED')`
        ).run(target.id);
      }
      const plan = getPlanCatalog().find((item) => item.id === target.plan) || getPlanCatalog()[0];
      const issued = issueLicense({
        userId: target.id,
        durationDays: plan.durationDays,
        maxDevices: 1,
        createdBy: req.user.email,
        notes: `Auto-issued on access unlock (${plan.name})`,
      });
      autoLicense = issued.key;
      logAction({
        actorId: req.user.id,
        actorEmail: req.user.email,
        action: 'LICENSE_GENERATED',
        targetUserId: target.id,
        targetEmail: target.email,
        details: `Auto-issued on unlock: key ending ${issued.key.slice(-4)} (${plan.durationDays === 0 ? 'Lifetime' : `${plan.durationDays} days`})`,
      });
    }
  }

  const label = {
    ACTIVE_UNLOCKED: 'ACCESS_UNLOCKED',
    LOCKED_SUSPENDED: 'ACCESS_LOCKED',
    PENDING_PAYMENT: 'ACCESS_MARKED_PENDING',
    UNDER_REVIEW: 'ACCESS_UNDER_REVIEW',
  }[status];
  logAction({
    actorId: req.user.id,
    actorEmail: req.user.email,
    action: label,
    targetUserId: target.id,
    targetEmail: target.email,
    details: text(req.body?.note, 300) || `Status changed from ${target.status} to ${status}`,
  });
  res.json({ user: userToPublic(getUserRow(target.id)), autoLicense });
});

function assignUserPlan(req, res) {
  const target = getUserRow(Number(req.params.id));
  if (!target || target.role !== 'user') {
    return res.status(404).json({ error: 'NOT_FOUND', message: 'Subscriber not found.' });
  }
  const planId = text(req.body?.plan, 60).toLowerCase();
  const plan = getPlanCatalog().find((item) => item.id === planId);
  if (!plan) return res.status(400).json({ error: 'VALIDATION', message: 'Select a valid plan.' });
  const oldPlan = target.plan || null;
  const ts = nowIso();
  db.prepare('UPDATE users SET plan = ?, updated_at = ? WHERE id = ?').run(plan.id, ts, target.id);
  let licenseUpdated = false;
  const license = getLicenseForUser(target.id);
  if (license && ['READY_TO_ACTIVATE', 'ACTIVE'].includes(license.status)) {
    let expiresAt = license.expires_at;
    if (license.status === 'ACTIVE') {
      expiresAt = plan.durationDays === 0 ? null : addDaysIso(plan.durationDays, new Date(license.activated_at || ts));
    } else {
      expiresAt = null;
    }
    db.prepare('UPDATE licenses SET duration_days = ?, expires_at = ? WHERE id = ?').run(
      plan.durationDays,
      expiresAt,
      license.id
    );
    licenseUpdated = true;
  }
  logAction({
    actorId: req.user.id,
    actorEmail: req.user.email,
    action: 'PLAN_ASSIGNED',
    targetUserId: target.id,
    targetEmail: target.email,
    details: `${oldPlan || 'none'} → ${plan.id} (${plan.name}) · ${plan.durationDays === 0 ? 'Lifetime' : `${plan.durationDays} days`}`,
  });
  res.json({
    user: userToPublic(getUserRow(target.id)),
    plan,
    plans: getPlanCatalog(),
    licenseUpdated,
  });
}

app.post('/api/admin/users/:id/plan', requireUser, requireAdmin, assignUserPlan);
app.put('/api/admin/users/:id/plan', requireUser, requireAdmin, assignUserPlan);

app.get('/api/admin/payment-queue', requireUser, requireAdmin, (req, res) => {
  const stage1 = db
    .prepare(`SELECT * FROM users WHERE role = 'user' AND status = 'UNDER_REVIEW' ORDER BY updated_at ASC`)
    .all()
    .map(userToPublic);
  const stage2 = db
    .prepare(`SELECT * FROM users WHERE role = 'user' AND stage2_status = 'UNDER_REVIEW' ORDER BY stage2_submitted_at ASC`)
    .all()
    .map(userToPublic);
  res.json({ stage1, stage2, apiSetup: getApiSetupQueueRows() });
});

/* ------------------------------------------------------------------ */
/* Admin: API setup payment review                                     */
/* ------------------------------------------------------------------ */

app.get('/api/admin/api-setup-queue', requireUser, requireAdmin, (req, res) => {
  res.json({ queue: getApiSetupQueueRows() });
});

app.get('/api/admin/users/:id/api-setup/proof', requireUser, requireAdmin, (req, res) => {
  const target = getUserRow(Number(req.params.id));
  if (!target || target.role !== 'user' || !target.api_setup_proof_file) {
    return res.status(404).json({ error: 'NOT_FOUND', message: 'No API setup proof on file.' });
  }
  const filePath = path.join(config.API_SETUP_DIR, path.basename(target.api_setup_proof_file));
  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ error: 'FILE_MISSING', message: 'Proof file is missing from storage.' });
  }
  res.setHeader('Content-Type', apiSetupProofContentType(target.api_setup_proof_file));
  res.setHeader('Content-Disposition', 'inline');
  res.setHeader('Cache-Control', 'private, no-store');
  res.sendFile(filePath);
});

app.post('/api/admin/users/:id/api-setup/status', requireUser, requireAdmin, (req, res) => {
  const target = getUserRow(Number(req.params.id));
  if (!target || target.role !== 'user') {
    return res.status(404).json({ error: 'NOT_FOUND', message: 'Subscriber not found.' });
  }
  const rawStatus = text(req.body?.status, 40).toUpperCase();
  const status = rawStatus === 'PENDING' ? 'PENDING_REVIEW' : rawStatus;
  if (!['PENDING_REVIEW', 'PAID', 'REJECTED'].includes(status)) {
    return res.status(400).json({ error: 'VALIDATION', message: 'Status must be Paid, Pending or Rejected.' });
  }
  const note = text(req.body?.note, 500);
  const ts = nowIso();
  db.prepare(
    `UPDATE users SET
      api_setup_status = ?, api_setup_reviewed_at = ?, api_setup_reviewed_by = ?,
      api_setup_note = ?, updated_at = ?
     WHERE id = ?`
  ).run(status, ts, req.user.email, note || null, ts, target.id);
  const action = {
    PAID: 'API_SETUP_PAID',
    PENDING_REVIEW: 'API_SETUP_PENDING',
    REJECTED: 'API_SETUP_REJECTED',
  }[status];
  const settings = getSettings();
  logAction({
    actorId: req.user.id,
    actorEmail: req.user.email,
    action,
    targetUserId: target.id,
    targetEmail: target.email,
    details: `${API_SETUP_STATUS_LABELS[status]} · ${settings.currency} ${Number(settings.apiSetup.price).toFixed(2)}${note ? ` · ${note}` : ''}`,
  });
  res.json({ user: userToPublic(getUserRow(target.id)) });
});

app.post('/api/admin/users/:id/stage2/gate', requireUser, requireAdmin, (req, res) => {
  const target = getUserRow(Number(req.params.id));
  if (!target || target.role !== 'user') return res.status(404).json({ error: 'NOT_FOUND', message: 'Subscriber not found.' });
  const open = toBool(req.body?.open);
  db.prepare(
    `UPDATE users SET stage2_gate_open = ?,
      stage2_status = CASE
        WHEN ? = 1 AND stage2_status = 'WAITING' THEN 'AVAILABLE'
        ELSE stage2_status
      END,
      updated_at = ?
     WHERE id = ?`
  ).run(open ? 1 : 0, open ? 1 : 0, nowIso(), target.id);
  logAction({
    actorId: req.user.id,
    actorEmail: req.user.email,
    action: open ? 'STAGE2_GATE_OPENED' : 'STAGE2_GATE_CLOSED',
    targetUserId: target.id,
    targetEmail: target.email,
    details: open ? 'Security upgrade gate opened' : 'Security upgrade gate closed',
  });
  res.json({ user: userToPublic(getUserRow(target.id)) });
});

app.post('/api/admin/users/:id/stage2/clear', requireUser, requireAdmin, (req, res) => {
  const target = getUserRow(Number(req.params.id));
  if (!target || target.role !== 'user') return res.status(404).json({ error: 'NOT_FOUND', message: 'Subscriber not found.' });
  const ts = nowIso();
  db.prepare(
    `UPDATE users SET stage2_status = 'CLEARED', stage2_gate_open = 1,
      stage2_reviewed_at = ?, stage2_reviewed_by = ?, stage2_cleared_at = ?, updated_at = ?
     WHERE id = ?`
  ).run(ts, req.user.email, ts, ts, target.id);
  logAction({
    actorId: req.user.id,
    actorEmail: req.user.email,
    action: 'STAGE2_CLEARED',
    targetUserId: target.id,
    targetEmail: target.email,
    details: `Security upgrade approved${target.stage2_ref ? ` · ref ${target.stage2_ref}` : ''}`,
  });
  res.json({ user: userToPublic(getUserRow(target.id)) });
});

app.post('/api/admin/users/:id/stage2/reject', requireUser, requireAdmin, (req, res) => {
  const target = getUserRow(Number(req.params.id));
  if (!target || target.role !== 'user') return res.status(404).json({ error: 'NOT_FOUND', message: 'Subscriber not found.' });
  const note = text(req.body?.note, 300);
  db.prepare(
    `UPDATE users SET stage2_status = 'REJECTED', stage2_gate_open = 1,
      stage2_reviewed_at = ?, stage2_reviewed_by = ?, updated_at = ?
     WHERE id = ?`
  ).run(nowIso(), req.user.email, nowIso(), target.id);
  logAction({
    actorId: req.user.id,
    actorEmail: req.user.email,
    action: 'STAGE2_REJECTED',
    targetUserId: target.id,
    targetEmail: target.email,
    details: note || `Security upgrade proof rejected${target.stage2_ref ? ` · ref ${target.stage2_ref}` : ''}`,
  });
  res.json({ user: userToPublic(getUserRow(target.id)) });
});

app.get('/api/admin/users/:id/stage2/receipt', requireUser, requireAdmin, (req, res) => {
  const target = getUserRow(Number(req.params.id));
  if (!target || !target.stage2_receipt_file) {
    return res.status(404).json({ error: 'NOT_FOUND', message: 'No stage 2 receipt on file.' });
  }
  const filePath = path.join(config.RECEIPT_DIR, path.basename(target.stage2_receipt_file));
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'FILE_MISSING', message: 'Receipt file is missing.' });
  const ext = path.extname(filePath).toLowerCase();
  const type = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' }[ext] || 'application/octet-stream';
  res.setHeader('Content-Type', type);
  res.setHeader('Content-Disposition', 'inline');
  res.sendFile(filePath);
});

app.post('/api/admin/users/:id/custom-status', requireUser, requireAdmin, (req, res) => {
  const target = getUserRow(Number(req.params.id));
  if (!target || target.role !== 'user') return res.status(404).json({ error: 'NOT_FOUND', message: 'Subscriber not found.' });
  const statusId = req.body?.status_id === null || req.body?.status_id === '' ? null : Number(req.body?.status_id);
  if (statusId !== null) {
    const status = getCustomStatus(statusId);
    if (!status) return res.status(404).json({ error: 'NOT_FOUND', message: 'Custom status not found.' });
  }
  db.prepare('UPDATE users SET custom_status_id = ?, updated_at = ? WHERE id = ?').run(statusId, nowIso(), target.id);
  const label = statusId ? getCustomStatus(statusId).label : 'stock status';
  logAction({
    actorId: req.user.id,
    actorEmail: req.user.email,
    action: 'CUSTOM_STATUS_ASSIGNED',
    targetUserId: target.id,
    targetEmail: target.email,
    details: `Display status set to ${label}`,
  });
  res.json({ user: userToPublic(getUserRow(target.id)) });
});

app.get('/api/admin/users/:id/receipt', requireUser, requireAdmin, (req, res) => {
  const target = getUserRow(Number(req.params.id));
  if (!target || !target.receipt_file) {
    return res.status(404).json({ error: 'NOT_FOUND', message: 'No receipt on file for this subscriber.' });
  }
  const filePath = path.join(config.RECEIPT_DIR, path.basename(target.receipt_file));
  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ error: 'FILE_MISSING', message: 'Receipt file is missing from storage.' });
  }
  const ext = path.extname(filePath).toLowerCase();
  const type = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' }[ext] || 'application/octet-stream';
  res.setHeader('Content-Type', type);
  res.setHeader('Content-Disposition', 'inline');
  res.sendFile(filePath);
});

app.post('/api/admin/users/:id/reset-device', requireUser, requireAdmin, (req, res) => {
  const target = getUserRow(Number(req.params.id));
  if (!target || target.role !== 'user') {
    return res.status(404).json({ error: 'NOT_FOUND', message: 'Subscriber not found.' });
  }
  const license = getLicenseForUser(target.id);
  if (!license) return res.status(404).json({ error: 'NO_LICENSE', message: 'Subscriber has no license.' });
  db.prepare('UPDATE licenses SET device_hwid = NULL WHERE id = ?').run(license.id);
  db.prepare(
    `UPDATE device_reset_requests SET status = 'DONE', resolved_at = ?, resolved_by = ?
     WHERE user_id = ? AND status = 'PENDING'`
  ).run(nowIso(), req.user.email, target.id);
  logAction({
    actorId: req.user.id,
    actorEmail: req.user.email,
    action: 'DEVICE_HWID_RESET',
    targetUserId: target.id,
    targetEmail: target.email,
    details: 'Bound Android device cleared; license can bind a new device',
  });
  res.json({ user: userToPublic(getUserRow(target.id)), license: licenseToPublic(getLicenseForUser(target.id)) });
});

/* ------------------------------------------------------------------ */
/* Admin: license vault                                                */
/* ------------------------------------------------------------------ */

app.get('/api/admin/licenses', requireUser, requireAdmin, (req, res) => {
  expireStaleLicenses();
  const q = text(req.query.q, 120).toLowerCase();
  const status = text(req.query.status, 40).toUpperCase();
  const rows = db
    .prepare(
      `SELECT l.*, u.email AS user_email, u.status AS user_status
       FROM licenses l LEFT JOIN users u ON u.id = l.user_id
       ORDER BY l.id DESC LIMIT 1000`
    )
    .all();
  let licenses = rows.map((row) => ({
    ...licenseToPublic(row),
    userId: row.user_id,
    userEmail: row.user_email,
    userStatus: row.user_status,
    maxDevices: row.max_devices,
    createdBy: row.created_by,
  }));
  if (status) licenses = licenses.filter((l) => l.status === status);
  if (q) {
    licenses = licenses.filter((l) =>
      [l.key, l.keyMasked, l.userEmail, l.status, l.notes].filter(Boolean).join(' ').toLowerCase().includes(q)
    );
  }
  res.json({ licenses });
});

app.post('/api/admin/licenses/generate', requireUser, requireAdmin, (req, res) => {
  const userId = req.body?.user_id ? Number(req.body.user_id) : null;
  const durationRaw = req.body?.duration_days;
  if (durationRaw === undefined || durationRaw === null || durationRaw === '') {
    return res.status(400).json({ error: 'VALIDATION', message: 'Select a license duration.' });
  }
  const durationDays = Number(durationRaw);
  const maxDevices = req.body?.max_devices === undefined ? 1 : Number(req.body.max_devices);
  const count = req.body?.count === undefined ? 1 : Number(req.body.count);
  if (![0, 30, 90, 365].includes(durationDays)) {
    return res.status(400).json({ error: 'VALIDATION', message: 'Duration must be 30, 90, 365 days or lifetime (0).' });
  }
  if (maxDevices !== 1) {
    return res.status(400).json({ error: 'VALIDATION', message: 'This edition supports one Android device per license.' });
  }
  if (!Number.isInteger(count) || count < 1 || count > 50) {
    return res.status(400).json({ error: 'VALIDATION', message: 'Key count must be between 1 and 50.' });
  }
  const notes = text(req.body?.notes, 300) || null;
  const created = [];

  if (userId) {
    const target = getUserRow(userId);
    if (!target || target.role !== 'user') {
      return res.status(404).json({ error: 'NOT_FOUND', message: 'Subscriber not found.' });
    }
    const existing = getLicenseForUser(target.id);
    const activeRows = db
      .prepare(`SELECT id, key_last4 FROM licenses WHERE user_id = ? AND status != 'REVOKED'`)
      .all(target.id);
    if (activeRows.length) {
      db.prepare(`UPDATE licenses SET status = 'REVOKED' WHERE user_id = ? AND status != 'REVOKED'`).run(target.id);
      logAction({
        actorId: req.user.id,
        actorEmail: req.user.email,
        action: 'LICENSE_REVOKED',
        targetUserId: target.id,
        targetEmail: target.email,
        details: `${activeRows.length} previous key(s) replaced${existing && existing.key_last4 ? ` (latest …${existing.key_last4})` : ''}`,
      });
    }
    const issued = issueLicense({
      userId: target.id,
      durationDays,
      maxDevices,
      createdBy: req.user.email,
      notes,
    });
    logAction({
      actorId: req.user.id,
      actorEmail: req.user.email,
      action: 'LICENSE_GENERATED',
      targetUserId: target.id,
      targetEmail: target.email,
      details: `Key ending ${issued.key.slice(-4)} · ${durationDays === 0 ? 'Lifetime' : `${durationDays} days`} · ${maxDevices} device(s)`,
    });
    created.push({ key: issued.key, license: licenseToPublic(issued.license), userEmail: target.email });
  } else {
    for (let i = 0; i < count; i += 1) {
      const issued = issueLicense({ userId: null, durationDays, maxDevices, createdBy: req.user.email, notes });
      created.push({ key: issued.key, license: licenseToPublic(issued.license), userEmail: null });
    }
    logAction({
      actorId: req.user.id,
      actorEmail: req.user.email,
      action: 'LICENSES_BULK_GENERATED',
      targetEmail: null,
      details: `${count} standalone key(s) · ${durationDays === 0 ? 'Lifetime' : `${durationDays} days`}`,
    });
  }
  res.status(201).json({ created });
});

app.post('/api/admin/licenses/:id/activate', requireUser, requireAdmin, (req, res) => {
  const license = db.prepare('SELECT * FROM licenses WHERE id = ?').get(Number(req.params.id));
  if (!license) return res.status(404).json({ error: 'NOT_FOUND', message: 'License not found.' });
  if (license.status === 'REVOKED') {
    return res.status(409).json({ error: 'REVOKED', message: 'A revoked license cannot be re-activated. Generate a new key.' });
  }
  const target = license.user_id ? getUserRow(license.user_id) : null;
  const now = new Date();
  const activatedAt = license.activated_at || now.toISOString();
  let expiresAt = license.expires_at;
  if (license.duration_days > 0 && (!expiresAt || new Date(expiresAt) <= now)) {
    expiresAt = addDaysIso(license.duration_days, now);
  }
  db.prepare(
    `UPDATE licenses SET status = 'ACTIVE', activated_at = ?, expires_at = ? WHERE id = ?`
  ).run(activatedAt, license.duration_days === 0 ? null : expiresAt, license.id);
  logAction({
    actorId: req.user.id,
    actorEmail: req.user.email,
    action: 'LICENSE_FORCE_ACTIVATED',
    targetEmail: target ? target.email : null,
    details: `License …${license.key_last4} force-enabled by admin`,
  });
  res.json({ license: licenseToPublic(db.prepare('SELECT * FROM licenses WHERE id = ?').get(license.id)) });
});

app.post('/api/admin/licenses/:id/reset-hwid', requireUser, requireAdmin, (req, res) => {
  const license = db.prepare('SELECT * FROM licenses WHERE id = ?').get(Number(req.params.id));
  if (!license) return res.status(404).json({ error: 'NOT_FOUND', message: 'License not found.' });
  const target = license.user_id ? getUserRow(license.user_id) : null;
  db.prepare('UPDATE licenses SET device_hwid = NULL WHERE id = ?').run(license.id);
  if (license.user_id) {
    db.prepare(
      `UPDATE device_reset_requests SET status = 'DONE', resolved_at = ?, resolved_by = ?
       WHERE user_id = ? AND status = 'PENDING'`
    ).run(nowIso(), req.user.email, license.user_id);
  }
  logAction({
    actorId: req.user.id,
    actorEmail: req.user.email,
    action: 'DEVICE_HWID_RESET',
    targetEmail: target ? target.email : null,
    details: `Device binding cleared for license …${license.key_last4}`,
  });
  res.json({ license: licenseToPublic(db.prepare('SELECT * FROM licenses WHERE id = ?').get(license.id)) });
});

app.post('/api/admin/licenses/:id/revoke', requireUser, requireAdmin, (req, res) => {
  const license = db.prepare('SELECT * FROM licenses WHERE id = ?').get(Number(req.params.id));
  if (!license) return res.status(404).json({ error: 'NOT_FOUND', message: 'License not found.' });
  const target = license.user_id ? getUserRow(license.user_id) : null;
  db.prepare(`UPDATE licenses SET status = 'REVOKED' WHERE id = ?`).run(license.id);
  logAction({
    actorId: req.user.id,
    actorEmail: req.user.email,
    action: 'LICENSE_REVOKED',
    targetEmail: target ? target.email : null,
    details: `License …${license.key_last4} revoked (kill switch)`,
  });
  res.json({ license: licenseToPublic(db.prepare('SELECT * FROM licenses WHERE id = ?').get(license.id)) });
});

app.post('/api/admin/licenses/:id/assign', requireUser, requireAdmin, (req, res) => {
  const license = db.prepare('SELECT * FROM licenses WHERE id = ?').get(Number(req.params.id));
  if (!license) return res.status(404).json({ error: 'NOT_FOUND', message: 'License not found.' });
  if (license.user_id) {
    return res.status(409).json({ error: 'ALREADY_ASSIGNED', message: 'This license is already assigned to a subscriber.' });
  }
  if (['REVOKED', 'EXPIRED'].includes(license.status)) {
    return res.status(409).json({ error: 'LICENSE_INACTIVE', message: 'This license can no longer be assigned. Generate a new key.' });
  }
  const target = getUserRow(Number(req.body?.user_id));
  if (!target || target.role !== 'user') {
    return res.status(404).json({ error: 'NOT_FOUND', message: 'Subscriber not found.' });
  }
  const existing = getLicenseForUser(target.id);
  if (existing && ['ACTIVE', 'READY_TO_ACTIVATE'].includes(existing.status)) {
    return res.status(409).json({
      error: 'USER_HAS_LICENSE',
      message: 'Subscriber already has an active license. Revoke or replace it first.',
    });
  }
  if (existing && existing.status === 'EXPIRED') {
    db.prepare(`UPDATE licenses SET status = 'REVOKED' WHERE id = ?`).run(existing.id);
  }
  db.prepare('UPDATE licenses SET user_id = ? WHERE id = ?').run(target.id, license.id);
  logAction({
    actorId: req.user.id,
    actorEmail: req.user.email,
    action: 'LICENSE_ASSIGNED',
    targetUserId: target.id,
    targetEmail: target.email,
    details: `Standalone license …${license.key_last4} assigned to subscriber`,
  });
  res.json({ license: licenseToPublic(db.prepare('SELECT * FROM licenses WHERE id = ?').get(license.id)) });
});

/* ------------------------------------------------------------------ */
/* Admin: APK manager                                                  */
/* ------------------------------------------------------------------ */

app.get('/api/admin/apk', requireUser, requireAdmin, (req, res) => {
  const rows = db
    .prepare(
      `SELECT a.*,
        (SELECT COUNT(*) FROM downloads d WHERE d.apk_id = a.id) AS download_count
       FROM apk_versions a ORDER BY a.id DESC`
    )
    .all();
  res.json({
    versions: rows.map((row) => ({
      ...apkToPublic(row),
      id: row.id,
      isActive: Boolean(row.is_active),
      downloadCount: row.download_count,
      uploadedBy: row.uploaded_by,
      createdAt: row.created_at,
      filename: row.filename,
    })),
  });
});

app.post('/api/admin/apk', requireUser, requireAdmin, uploadApk.single('apk'), (req, res) => {
  const cleanup = () => req.file && removeApkFile(req.file.filename);
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'FILE_REQUIRED', message: 'Select an .apk file to upload.' });
    }
    const versionRaw = text(req.body?.version, 40);
    const version = versionRaw.startsWith('v') ? versionRaw : `v${versionRaw}`;
    if (!/^v\d+(\.\d+){1,3}(-[A-Za-z0-9.]+)?$/.test(version)) {
      cleanup();
      return res.status(400).json({ error: 'VALIDATION', message: 'Version must look like v2.5.0.' });
    }
    const notes = text(req.body?.release_notes, 2000);
    const activate = String(req.body?.activate ?? 'true') !== 'false';
    const ts = nowIso();
    if (activate) db.prepare('UPDATE apk_versions SET is_active = 0').run();
    const result = db
      .prepare(
        `INSERT INTO apk_versions
          (version, filename, original_name, size_bytes, release_notes, released_at, is_active, uploaded_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        version,
        req.file.filename,
        text(req.file.originalname, 200),
        req.file.size,
        notes || null,
        ts,
        activate ? 1 : 0,
        req.user.email,
        ts
      );
    logAction({
      actorId: req.user.id,
      actorEmail: req.user.email,
      action: 'APK_UPLOADED',
      targetEmail: null,
      details: `${version} · ${(req.file.size / 1048576).toFixed(2)} MB${activate ? ' · published' : ''}`,
    });
    const row = db.prepare('SELECT * FROM apk_versions WHERE id = ?').get(Number(result.lastInsertRowid));
    res.status(201).json({ apk: apkToPublic(row), isActive: Boolean(row.is_active) });
  } catch (err) {
    cleanup();
    throw err;
  }
});

app.patch('/api/admin/apk/:id', requireUser, requireAdmin, (req, res) => {
  const row = db.prepare('SELECT * FROM apk_versions WHERE id = ?').get(Number(req.params.id));
  if (!row) return res.status(404).json({ error: 'NOT_FOUND', message: 'APK version not found.' });
  const version = req.body?.version !== undefined ? text(req.body.version, 40) : row.version;
  const normalizedVersion = version.startsWith('v') ? version : `v${version}`;
  if (!/^v\d+(\.\d+){1,3}(-[A-Za-z0-9.]+)?$/.test(normalizedVersion)) {
    return res.status(400).json({ error: 'VALIDATION', message: 'Version must look like v2.5.0.' });
  }
  const notes = req.body?.release_notes !== undefined ? text(req.body.release_notes, 2000) : row.release_notes;
  const isActive = req.body?.is_active !== undefined ? toBool(req.body.is_active) : Boolean(row.is_active);
  if (!isActive && row.is_active) {
    const other = db
      .prepare('SELECT id FROM apk_versions WHERE is_active = 1 AND id != ? LIMIT 1')
      .get(row.id);
    if (!other) {
      return res.status(409).json({
        error: 'LAST_ACTIVE_BUILD',
        message: 'Publish another build before unpublishing the only active APK.',
      });
    }
  }
  if (isActive) db.prepare('UPDATE apk_versions SET is_active = 0').run();
  db.prepare(
    `UPDATE apk_versions SET version = ?, release_notes = ?, is_active = ? WHERE id = ?`
  ).run(normalizedVersion, notes, isActive ? 1 : 0, row.id);
  logAction({
    actorId: req.user.id,
    actorEmail: req.user.email,
    action: isActive && !row.is_active ? 'APK_PUBLISHED' : 'APK_UPDATED',
    targetEmail: null,
    details: `${normalizedVersion}${isActive ? ' · active build' : ''}`,
  });
  res.json({ apk: apkToPublic(db.prepare('SELECT * FROM apk_versions WHERE id = ?').get(row.id)), isActive });
});

app.get('/api/admin/downloads', requireUser, requireAdmin, (req, res) => {
  const limit = clampInt(req.query.limit, 100, 1, 500);
  const rows = db
    .prepare(
      `SELECT d.*, u.email AS user_email
       FROM downloads d JOIN users u ON u.id = d.user_id
       ORDER BY d.id DESC LIMIT ?`
    )
    .all(limit);
  res.json({
    downloads: rows.map((row) => ({
      id: row.id,
      email: row.user_email,
      version: row.version,
      ip: row.ip,
      createdAt: row.created_at,
    })),
  });
});

/* ------------------------------------------------------------------ */
/* Admin: audit log                                                    */
/* ------------------------------------------------------------------ */

app.get('/api/admin/logs', requireUser, requireAdmin, (req, res) => {
  const limit = clampInt(req.query.limit, 150, 1, 500);
  const q = text(req.query.q, 120).toLowerCase();
  let rows = db.prepare('SELECT * FROM action_logs ORDER BY id DESC LIMIT ?').all(limit);
  if (q) {
    rows = rows.filter((row) =>
      [row.actor_id, row.admin_id, row.actor_email, row.action, row.target_user_id, row.client_id, row.target_email, row.details]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(q)
    );
  }
  res.json({
    logs: rows.map((row) => ({
      id: row.id,
      actorId: row.actor_id,
      adminId: row.admin_id ?? row.actor_id,
      actorEmail: row.actor_email,
      action: row.action,
      targetUserId: row.target_user_id,
      clientId: row.client_id ?? row.target_user_id,
      targetEmail: row.target_email,
      details: row.details,
      createdAt: row.created_at,
      timestamp: row.created_at,
    })),
  });
});

/* ------------------------------------------------------------------ */
/* Static app                                                          */
/* ------------------------------------------------------------------ */

app.use('/api', (req, res) => res.status(404).json({ error: 'NOT_FOUND', message: 'API route not found.' }));

app.get('/admin', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'admin.html')));
app.use(express.static(PUBLIC_DIR, { extensions: ['html'], maxAge: config.IS_PROD ? '1h' : 0 }));
app.get('/', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'index.html')));
app.use((req, res) => res.status(404).sendFile(path.join(PUBLIC_DIR, '404.html')));

/* ------------------------------------------------------------------ */
/* Errors                                                              */
/* ------------------------------------------------------------------ */

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err instanceof multer.MulterError) {
    const message = err.code === 'LIMIT_FILE_SIZE' ? 'File is too large.' : err.message;
    return res.status(400).json({ error: 'UPLOAD', message });
  }
  if (err && /Receipt must be|Proof must be|Only \.apk/.test(err.message || '')) {
    return res.status(400).json({ error: 'UPLOAD', message: err.message });
  }
  if (req.path.startsWith('/api/')) {
    console.error('[error]', err);
    return res.status(500).json({ error: 'SERVER_ERROR', message: 'Something went wrong. Try again.' });
  }
  next(err);
});

/* ------------------------------------------------------------------ */
/* Boot                                                                */
/* ------------------------------------------------------------------ */

const server = app.listen(config.PORT, config.HOST, () => {
  console.log(`AUTO PIPS portal listening on http://localhost:${config.PORT}`);
  console.log(`Admin: ${config.ADMIN_EMAIL}`);
  if (config.ADMIN_PASSWORD_GENERATED) {
    console.log('Admin password: see data/admin-credentials.txt (or set ADMIN_PASSWORD in .env).');
  }
});

function shutdown() {
  server.close(() => {
    try {
      db.close();
    } catch {}
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

module.exports = app;
