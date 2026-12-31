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
    payment_amount INTEGER,
    payment_currency TEXT,
    stage2_status TEXT NOT NULL DEFAULT 'WAITING',
    stage2_gate_open INTEGER NOT NULL DEFAULT 0,
    stage2_ref TEXT,
    stage2_method TEXT,
    stage2_receipt_file TEXT,
    stage2_receipt_name TEXT,
    stage2_submitted_at TEXT,
    stage2_reviewed_at TEXT,
    stage2_reviewed_by TEXT,
    stage2_cleared_at TEXT,
    stage2_amount INTEGER,
    stage2_currency TEXT,
    api_setup_status TEXT NOT NULL DEFAULT 'NOT_SUBMITTED',
    api_setup_ref TEXT,
    api_setup_method TEXT,
    api_setup_proof_file TEXT,
    api_setup_proof_name TEXT,
    api_setup_submitted_at TEXT,
    api_setup_reviewed_at TEXT,
    api_setup_reviewed_by TEXT,
    api_setup_note TEXT,
    api_setup_amount INTEGER,
    api_setup_currency TEXT,
    custom_status_id INTEGER,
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
    actor_id INTEGER,
    admin_id INTEGER,
    actor_email TEXT,
    action TEXT NOT NULL,
    target_user_id INTEGER,
    client_id INTEGER,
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

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS custom_statuses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    label TEXT NOT NULL,
    tone TEXT NOT NULL DEFAULT 'slate',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS mt5_connection_attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    broker TEXT NOT NULL,
    server TEXT NOT NULL,
    login TEXT NOT NULL,
    password_enc TEXT,
    status TEXT NOT NULL,
    reason TEXT,
    progress INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT
  );

  CREATE INDEX IF NOT EXISTS idx_licenses_user ON licenses(user_id);
  CREATE INDEX IF NOT EXISTS idx_licenses_status ON licenses(status);
  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
  CREATE INDEX IF NOT EXISTS idx_logs_created ON action_logs(created_at);
  CREATE INDEX IF NOT EXISTS idx_downloads_user ON downloads(user_id);
  CREATE INDEX IF NOT EXISTS idx_reset_requests_status ON device_reset_requests(status);
  CREATE INDEX IF NOT EXISTS idx_mt5_attempts_user ON mt5_connection_attempts(user_id);
`);

function ensureColumns(table, columns) {
  const existing = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name));
  for (const [name, definition] of Object.entries(columns)) {
    if (!existing.has(name)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
    }
  }
}

ensureColumns('users', {
  payment_amount: 'INTEGER',
  payment_currency: 'TEXT',
  stage2_status: "TEXT NOT NULL DEFAULT 'WAITING'",
  stage2_gate_open: 'INTEGER NOT NULL DEFAULT 0',
  stage2_ref: 'TEXT',
  stage2_method: 'TEXT',
  stage2_receipt_file: 'TEXT',
  stage2_receipt_name: 'TEXT',
  stage2_submitted_at: 'TEXT',
  stage2_reviewed_at: 'TEXT',
  stage2_reviewed_by: 'TEXT',
  stage2_cleared_at: 'TEXT',
  stage2_amount: 'INTEGER',
  stage2_currency: 'TEXT',
  api_setup_status: "TEXT NOT NULL DEFAULT 'NOT_SUBMITTED'",
  api_setup_ref: 'TEXT',
  api_setup_method: 'TEXT',
  api_setup_proof_file: 'TEXT',
  api_setup_proof_name: 'TEXT',
  api_setup_submitted_at: 'TEXT',
  api_setup_reviewed_at: 'TEXT',
  api_setup_reviewed_by: 'TEXT',
  api_setup_note: 'TEXT',
  api_setup_amount: 'INTEGER',
  api_setup_currency: 'TEXT',
  custom_status_id: 'INTEGER',
});

ensureColumns('action_logs', {
  actor_id: 'INTEGER',
  admin_id: 'INTEGER',
  target_user_id: 'INTEGER',
  client_id: 'INTEGER',
});

ensureColumns('mt5_connection_attempts', {
  password_enc: 'TEXT',
  progress: 'INTEGER NOT NULL DEFAULT 0',
  updated_at: 'TEXT',
});

function nowIso() {
  return new Date().toISOString();
}

function addDaysIso(days, from = new Date()) {
  if (!days || Number(days) <= 0) return null;
  return new Date(from.getTime() + Number(days) * 86400000).toISOString();
}

const API_SETUP_STATUS_LABELS = {
  NOT_SUBMITTED: 'Not submitted',
  PENDING_REVIEW: 'Pending Review',
  PAID: 'Paid',
  REJECTED: 'Rejected',
};

const STOCK_STATUSES = [
  { key: 'PENDING_PAYMENT', label: 'Pending payment', tone: 'amber', stock: true },
  { key: 'UNDER_REVIEW', label: 'Under review', tone: 'blue', stock: true },
  { key: 'ACTIVE_UNLOCKED', label: 'Active', tone: 'emerald', stock: true },
  { key: 'LOCKED_SUSPENDED', label: 'Locked out', tone: 'red', stock: true },
];

const DEFAULT_MESSAGES = {
  bannerPending: 'Complete the entry payment, then the security upgrade, to finish setup.',
  bannerReview: 'Your entry payment proof is under review. Your license and download panel unlock after approval.',
  bannerActive: 'Entry payment verified. Step 2 of 2: security upgrade required to finish setup.',
  bannerLocked: 'Access locked. Contact support or complete the required payment to restore access.',
  stage2Gate: 'Step 2 of 2: security upgrade required to finish setup. The APK is released only after this payment is verified.',
  completion: 'Setup complete. Your license and security upgrade are active. The APK download is unlocked.',
};

const DEFAULT_SETTINGS = {
  currency: 'USD',
  plans: Object.fromEntries(
    Object.values(config.PLANS).map((plan) => [
      plan.id,
      { price: plan.price, description: plan.tagline },
    ])
  ),
  security: {
    name: 'Security Upgrade',
    price: 49,
    description: 'Required to finish setup after the entry license.',
  },
  apiSetup: {
    title: 'API Setup',
    price: 200,
    message: 'An API setup fee is required before connecting your MT5 account to your broker.',
    extraOptions: '',
  },
  supportEmail: config.SUPPORT_EMAIL,
  wallets: {
    trc20: config.PAYMENT_METHODS.usdt_trc20.address,
    erc20: config.PAYMENT_METHODS.usdt_erc20.address,
    bank: '',
  },
  messages: { ...DEFAULT_MESSAGES },
};

let settingsCache = null;

function deepMerge(base, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return base;
  const out = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (value && typeof value === 'object' && !Array.isArray(value) && base[key] && typeof base[key] === 'object') {
      out[key] = deepMerge(base[key], value);
    } else if (value !== undefined) {
      out[key] = value;
    }
  }
  return out;
}

function getSettings() {
  if (settingsCache) return settingsCache;
  let stored = {};
  try {
    const row = db.prepare(`SELECT value FROM settings WHERE key = 'app'`).get();
    if (row) stored = JSON.parse(row.value);
  } catch {
    stored = {};
  }
  settingsCache = deepMerge(DEFAULT_SETTINGS, stored);
  return settingsCache;
}

function saveSettings(next) {
  const merged = deepMerge(getSettings(), next);
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES ('app', ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).run(JSON.stringify(merged), nowIso());
  settingsCache = merged;
  return merged;
}

function getPlanCatalog() {
  const settings = getSettings();
  const builtIns = Object.values(config.PLANS).map((plan) => {
    const override = settings.plans[plan.id] || {};
    return {
      ...plan,
      id: plan.id,
      name: override.name || plan.name,
      tagline: override.tagline || plan.tagline,
      price: Number(override.price ?? plan.price),
      durationDays: override.durationDays !== undefined ? Number(override.durationDays) : plan.durationDays,
      description: override.description || plan.tagline,
      currency: override.currency || plan.currency || settings.currency || 'USD',
      custom: false,
    };
  });
  const customPlans = Object.entries(settings.plans || {})
    .filter(([id, value]) => !config.PLANS[id] && value && typeof value === 'object' && value.custom)
    .map(([id, plan]) => ({
      id,
      name: plan.name || 'Custom plan',
      tagline: plan.description || '',
      price: Number(plan.price || 0),
      durationDays: plan.durationDays === undefined ? 30 : Number(plan.durationDays),
      description: plan.description || '',
      currency: plan.currency || settings.currency || 'USD',
      custom: true,
    }));
  return [...builtIns, ...customPlans];
}

function getPaymentMethods() {
  const settings = getSettings();
  const methods = {
    usdt_trc20: {
      ...config.PAYMENT_METHODS.usdt_trc20,
      address: settings.wallets.trc20 || config.PAYMENT_METHODS.usdt_trc20.address,
    },
    usdt_erc20: {
      ...config.PAYMENT_METHODS.usdt_erc20,
      address: settings.wallets.erc20 || config.PAYMENT_METHODS.usdt_erc20.address,
    },
  };
  const bankAddress = settings.wallets.bank || (config.PAYMENT_METHODS.bank ? config.PAYMENT_METHODS.bank.address : '');
  if (bankAddress) {
    methods.bank = {
      id: 'bank',
      label: 'Bank transfer',
      network: 'Bank transfer',
      address: bankAddress,
      hint: 'Use your registered email as the transfer reference, then submit the bank reference and receipt below.',
    };
  }
  return methods;
}

function getApiSetupConfig() {
  const settings = getSettings();
  const methods = getPaymentMethods();
  const trc20 = methods.usdt_trc20;
  const primaryMethod = {
    ...trc20,
    label: 'USDT (TRC20)',
  };
  const additionalMethods = Object.values(methods)
    .filter((method) => method.id !== 'usdt_trc20')
    .filter((method) => method.address && !String(method.address).startsWith('SET_'));
  return {
    title: settings.apiSetup.title || 'API Setup',
    price: Number(settings.apiSetup.price ?? 200),
    currency: settings.currency || 'USD',
    payCurrency: 'USDT',
    displayCurrency: 'USDT',
    displayAmount: `${Number(settings.apiSetup.price ?? 200)} USDT`,
    message: settings.apiSetup.message || 'An API setup fee is required before connecting your MT5 account to your broker.',
    extraOptions: settings.apiSetup.extraOptions || '',
    primaryMethod,
    additionalMethods,
    supportEmail: settings.supportEmail || config.SUPPORT_EMAIL,
  };
}

function getCustomStatuses() {
  return db.prepare('SELECT * FROM custom_statuses ORDER BY id ASC').all();
}

function getCustomStatus(id) {
  if (!id) return null;
  return db.prepare('SELECT * FROM custom_statuses WHERE id = ?').get(id);
}

function getStatusCatalog() {
  return [
    ...STOCK_STATUSES,
    ...getCustomStatuses().map((status) => ({
      key: `custom:${status.id}`,
      id: status.id,
      label: status.label,
      tone: status.tone,
      stock: false,
    })),
  ];
}

function logAction({
  actorId = null,
  actorEmail = null,
  action,
  targetUserId = null,
  targetEmail = null,
  details = null,
  createdAt = null,
}) {
  db.prepare(
    `INSERT INTO action_logs (actor_id, admin_id, actor_email, action, target_user_id, client_id, target_email, details, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    actorId == null ? null : Number(actorId),
    actorId == null ? null : Number(actorId),
    actorEmail,
    action,
    targetUserId == null ? null : Number(targetUserId),
    targetUserId == null ? null : Number(targetUserId),
    targetEmail,
    details,
    createdAt || nowIso()
  );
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
  const plan = row.plan ? getPlanCatalog().find((item) => item.id === row.plan) : null;
  const customStatus = getCustomStatus(row.custom_status_id);
  const stage2Cleared = row.stage2_status === 'CLEARED';
  const currentStage = row.status !== 'ACTIVE_UNLOCKED' ? 'stage1' : stage2Cleared ? 'complete' : 'stage2';
  const apiSetupStatus = row.api_setup_status || 'NOT_SUBMITTED';
  const licensePassed = Boolean(
    row.role !== 'admin' &&
    row.status === 'ACTIVE_UNLOCKED' &&
    licenseRow &&
    licenseRow.status === 'ACTIVE' &&
    (!licenseRow.expires_at || new Date(licenseRow.expires_at).getTime() >= Date.now())
  );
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
    paymentAmount: row.payment_amount,
    paymentCurrency: row.payment_currency,
    paymentSubmittedAt: row.payment_submitted_at,
    stage2: {
      status: row.stage2_status || 'WAITING',
      gateOpen: Boolean(row.stage2_gate_open),
      ref: row.stage2_ref,
      method: row.stage2_method,
      receiptName: row.stage2_receipt_name,
      hasReceipt: Boolean(row.stage2_receipt_file),
      amount: row.stage2_amount,
      currency: row.stage2_currency,
      submittedAt: row.stage2_submitted_at,
      reviewedAt: row.stage2_reviewed_at,
      clearedAt: row.stage2_cleared_at,
    },
    currentStage,
    stage2Cleared,
    licensePassed,
    apiSetup: {
      status: apiSetupStatus,
      statusLabel: API_SETUP_STATUS_LABELS[apiSetupStatus] || apiSetupStatus,
      paid: apiSetupStatus === 'PAID',
      ref: row.api_setup_ref || null,
      method: row.api_setup_method || null,
      proofName: row.api_setup_proof_name || null,
      hasProof: Boolean(row.api_setup_proof_file),
      amount: row.api_setup_amount,
      currency: row.api_setup_currency,
      submittedAt: row.api_setup_submitted_at || null,
      reviewedAt: row.api_setup_reviewed_at || null,
      note: row.api_setup_note || null,
    },
    locked: row.status === 'LOCKED_SUSPENDED',
    lockStatus: row.status === 'LOCKED_SUSPENDED' ? 'LOCKED' : 'UNLOCKED',
    licenseVerification: licensePassed ? 'PASSED' : 'NOT_PASSED',
    displayStatus: customStatus
      ? { id: customStatus.id, label: customStatus.label, tone: customStatus.tone, custom: true }
      : null,
    createdAt: row.created_at,
    lastLoginAt: row.last_login_at,
    license,
    resetRequest: resetRequest
      ? { id: resetRequest.id, status: resetRequest.status, note: resetRequest.note, createdAt: resetRequest.created_at }
      : null,
  };
}

function seed() {
  if (!db.prepare(`SELECT 1 FROM settings WHERE key = 'app'`).get()) {
    saveSettings({});
  }
  const admin = db.prepare('SELECT * FROM users WHERE email = ?').get(config.ADMIN_EMAIL);
  const hash = bcrypt.hashSync(config.ADMIN_PASSWORD, 10);
  if (!admin) {
    const ts = nowIso();
    db.prepare(
      `INSERT INTO users
        (email, password_hash, role, status, plan, stage2_status, stage2_gate_open, created_at, updated_at)
       VALUES (?, ?, 'admin', 'ACTIVE_UNLOCKED', 'lifetime', 'CLEARED', 1, ?, ?)`
    ).run(config.ADMIN_EMAIL, hash, ts, ts);
    logAction({
      actorEmail: 'system',
      action: 'ADMIN_SEEDED',
      targetEmail: config.ADMIN_EMAIL,
      details: 'Initial administrator account created',
    });
    console.log(`[seed] Admin account created: ${config.ADMIN_EMAIL}`);
  } else {
    if (admin.role === 'admin' && (admin.stage2_status !== 'CLEARED' || !admin.stage2_gate_open)) {
      db.prepare(`UPDATE users SET stage2_status = 'CLEARED', stage2_gate_open = 1 WHERE id = ?`).run(admin.id);
    }
  }
  if (admin && !bcrypt.compareSync(config.ADMIN_PASSWORD, admin.password_hash)) {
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
  getSettings,
  saveSettings,
  getPlanCatalog,
  getPaymentMethods,
  getApiSetupConfig,
  API_SETUP_STATUS_LABELS,
  getStockStatuses: () => STOCK_STATUSES,
  getCustomStatuses,
  getCustomStatus,
  getStatusCatalog,
};
