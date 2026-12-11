'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const bcrypt = require('bcryptjs');
const config = require('./config');
const { decryptLicenseKey, maskKey } = require('./crypto');
const { ensureDemoApk } = require('./demo-apk');

const db = new DatabaseSync(path.join(config.DATA_DIR, 'portal.db'));

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;

  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
    status TEXT NOT NULL DEFAULT 'PENDING_PAYMENT'
      CHECK (status IN ('PENDING_PAYMENT', 'UNDER_REVIEW', 'ACTIVE_UNLOCKED', 'LOCKED_SUSPENDED')),
    plan TEXT,
    payment_method TEXT,
    payment_ref TEXT,
    receipt_file TEXT,
    receipt_name TEXT,
    payment_submitted_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    last_login_at TEXT
  );

  CREATE TABLE IF NOT EXISTS licenses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    key_hash TEXT NOT NULL UNIQUE,
    key_enc TEXT NOT NULL,
    key_last4 TEXT NOT NULL,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    duration_days INTEGER NOT NULL DEFAULT 30,
    max_devices INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'READY_TO_ACTIVATE'
      CHECK (status IN ('READY_TO_ACTIVATE', 'ACTIVE', 'REVOKED', 'EXPIRED')),
    device_hwid TEXT,
    activated_at TEXT,
    expires_at TEXT,
    created_at TEXT NOT NULL,
    created_by TEXT,
    notes TEXT
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    ip TEXT,
    user_agent TEXT
  );

  CREATE TABLE IF NOT EXISTS action_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actor_email TEXT,
    action TEXT NOT NULL,
    target_email TEXT,
    details TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS apk_versions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    version TEXT NOT NULL,
    filename TEXT NOT NULL,
    original_name TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    release_notes TEXT,
    released_at TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 0,
    uploaded_by TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS downloads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    apk_id INTEGER REFERENCES apk_versions(id) ON DELETE SET NULL,
    version TEXT,
    ip TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS device_reset_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    license_id INTEGER REFERENCES licenses(id) ON DELETE SET NULL,
    status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'DONE', 'DISMISSED')),
    note TEXT,
    created_at TEXT NOT NULL,
    resolved_at TEXT,
    resolved_by TEXT
  );

  CREATE TABLE IF NOT EXISTS paystack_payments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    reference TEXT NOT NULL UNIQUE,
    event TEXT,
    status TEXT NOT NULL DEFAULT 'PENDING',
    email TEXT,
    amount INTEGER,
    currency TEXT,
    plan TEXT,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    reason TEXT,
    payload_json TEXT,
    verified_json TEXT,
    created_at TEXT NOT NULL,
    processed_at TEXT
  );

  CREATE INDEX IF NOT EXISTS idx_licenses_user ON licenses(user_id);
  CREATE INDEX IF NOT EXISTS idx_licenses_status ON licenses(status);
  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
  CREATE INDEX IF NOT EXISTS idx_logs_created ON action_logs(created_at);
  CREATE INDEX IF NOT EXISTS idx_downloads_user ON downloads(user_id);
  CREATE INDEX IF NOT EXISTS idx_reset_requests_status ON device_reset_requests(status);
  CREATE INDEX IF NOT EXISTS idx_paystack_status ON paystack_payments(status);
  CREATE INDEX IF NOT EXISTS idx_paystack_email ON paystack_payments(email);
`);

function nowIso() {
  return new Date().toISOString();
}

function addDaysIso(days, from = new Date()) {
  if (!days || Number(days) <= 0) return null;
  return new Date(from.getTime() + Number(days) * 86400000).toISOString();
}

function logAction({ actorEmail = null, action, targetEmail = null, details = null, createdAt = null }) {
  db.prepare(
    `INSERT INTO action_logs (actor_email, action, target_email, details, created_at)
     VALUES (?, ?, ?, ?, ?)`
  ).run(actorEmail, action, targetEmail, details, createdAt || nowIso());
}

function expireStaleLicenses() {
  const now = nowIso();
  const stale = db
    .prepare(
      `SELECT l.id, l.user_id, l.key_last4, l.expires_at, u.email AS user_email
       FROM licenses l LEFT JOIN users u ON u.id = l.user_id
       WHERE l.status = 'ACTIVE' AND l.expires_at IS NOT NULL AND l.expires_at < ?`
    )
    .all(now);
  if (!stale.length) return 0;
  db.prepare(
    `UPDATE licenses SET status = 'EXPIRED'
     WHERE status = 'ACTIVE' AND expires_at IS NOT NULL AND expires_at < ?`
  ).run(now);
  const affectedUsers = new Set();
  for (const row of stale) {
    if (row.user_id) affectedUsers.add(row.user_id);
    logAction({
      actorEmail: 'system',
      action: 'LICENSE_EXPIRED',
      targetEmail: row.user_email || null,
      details: `License …${row.key_last4} expired at ${row.expires_at}`,
      createdAt: now,
    });
  }
  // An expired plan returns the subscriber to the payment flow so they can renew.
  for (const userId of affectedUsers) {
    const active = db
      .prepare(
        `SELECT 1 FROM licenses
         WHERE user_id = ? AND status IN ('ACTIVE', 'READY_TO_ACTIVATE') LIMIT 1`
      )
      .get(userId);
    if (active) continue;
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    if (user && user.status === 'ACTIVE_UNLOCKED') {
      db.prepare(`UPDATE users SET status = 'PENDING_PAYMENT', updated_at = ? WHERE id = ?`).run(now, userId);
      logAction({
        actorEmail: 'system',
        action: 'ACCESS_MARKED_PENDING',
        targetEmail: user.email,
        details: 'Plan expired; subscriber returned to the renewal payment flow',
        createdAt: now,
      });
    }
  }
  return stale.length;
}

function getLicenseForUser(userId) {
  return db
    .prepare(
      `SELECT * FROM licenses WHERE user_id = ?
       ORDER BY CASE status
         WHEN 'ACTIVE' THEN 0
         WHEN 'READY_TO_ACTIVATE' THEN 1
         WHEN 'EXPIRED' THEN 2
         ELSE 3
       END, id DESC
       LIMIT 1`
    )
    .get(userId);
}

function getPendingResetRequest(userId) {
  return db
    .prepare(
      `SELECT * FROM device_reset_requests
       WHERE user_id = ? AND status = 'PENDING' ORDER BY id DESC LIMIT 1`
    )
    .get(userId);
}

function licenseToPublic(row) {
  if (!row) return null;
  const key = decryptLicenseKey(row.key_enc);
  return {
    id: row.id,
    key,
    keyMasked: key ? maskKey(key) : `APIPS-••••-••••-${row.key_last4}`,
    status: row.status,
    durationDays: row.duration_days,
    durationLabel: row.duration_days === 0 ? 'Lifetime' : `${row.duration_days} days`,
    maxDevices: row.max_devices,
    deviceBound: Boolean(row.device_hwid),
    deviceHwidMasked: row.device_hwid
      ? `${row.device_hwid.slice(0, 6)}…${row.device_hwid.slice(-4)}`
      : null,
    activatedAt: row.activated_at,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
  };
}

function userToPublic(row) {
  if (!row) return null;
  const licenseRow = getLicenseForUser(row.id);
  let license = licenseToPublic(licenseRow);
  // The key itself is only disclosed to the owner once their access is unlocked.
  if (license && row.role !== 'admin' && row.status !== 'ACTIVE_UNLOCKED') {
    license = { ...license, key: null, keyMasked: `APIPS-••••-••••-${licenseRow.key_last4}` };
  }
  const resetRequest = getPendingResetRequest(row.id);
  const plan = row.plan && Object.prototype.hasOwnProperty.call(config.PLANS, row.plan) ? config.PLANS[row.plan] : null;
  return {
    id: row.id,
    email: row.email,
    role: row.role,
    status: row.status,
    plan: row.plan,
    planName: plan ? plan.name : null,
    planPrice: plan ? plan.price : null,
    paymentMethod: row.payment_method,
    paymentRef: row.payment_ref,
    receiptName: row.receipt_name,
    hasReceipt: Boolean(row.receipt_file),
    paymentSubmittedAt: row.payment_submitted_at,
    createdAt: row.created_at,
    lastLoginAt: row.last_login_at,
    license,
    resetRequest: resetRequest
      ? { id: resetRequest.id, status: resetRequest.status, note: resetRequest.note, createdAt: resetRequest.created_at }
      : null,
  };
}

function seed() {
  const admin = db.prepare('SELECT * FROM users WHERE email = ?').get(config.ADMIN_EMAIL);
  const hash = bcrypt.hashSync(config.ADMIN_PASSWORD, 10);
  if (!admin) {
    const ts = nowIso();
    db.prepare(
      `INSERT INTO users (email, password_hash, role, status, plan, created_at, updated_at)
       VALUES (?, ?, 'admin', 'ACTIVE_UNLOCKED', 'lifetime', ?, ?)`
    ).run(config.ADMIN_EMAIL, hash, ts, ts);
    logAction({
      actorEmail: 'system',
      action: 'ADMIN_SEEDED',
      targetEmail: config.ADMIN_EMAIL,
      details: 'Initial administrator account created',
    });
    console.log(`[seed] Admin account created: ${config.ADMIN_EMAIL}`);
  } else if (!bcrypt.compareSync(config.ADMIN_PASSWORD, admin.password_hash)) {
    // Keep the env-configured password authoritative on boot (useful when rotating credentials).
    db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(hash, nowIso(), admin.id);
    console.log('[seed] Admin password updated from ADMIN_PASSWORD');
  }

  const apkCount = db.prepare('SELECT COUNT(*) AS n FROM apk_versions').get().n;
  if (apkCount === 0) {
    const storedName = 'seed-autopips-v2.5.0-demo.apk';
    const dest = path.join(config.APK_DIR, storedName);
    ensureDemoApk(dest);
    const stat = fs.statSync(dest);
    const ts = nowIso();
    db.prepare(
      `INSERT INTO apk_versions
        (version, filename, original_name, size_bytes, release_notes, released_at, is_active, uploaded_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, 'system', ?)`
    ).run(
      'v2.5.0',
      storedName,
      'AUTO-PIPS-AI-BOT-v2.5.0.apk',
      stat.size,
      'Scalping engine v2.5.0. Demo placeholder build seeded for local testing. Upload your production APK from Admin -> APK Manager.',
      ts,
      ts
    );
    console.log('[seed] Demo APK v2.5.0 registered');
  }

  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(nowIso());
}

seed();

module.exports = {
  db,
  nowIso,
  addDaysIso,
  logAction,
  expireStaleLicenses,
  getLicenseForUser,
  getPendingResetRequest,
  licenseToPublic,
  userToPublic,
};
