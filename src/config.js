'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..');

// Minimal .env loader: does not override variables already set in the environment.
function loadEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const rawLine of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

loadEnv(path.join(ROOT, '.env'));

const NODE_ENV = String(process.env.NODE_ENV || 'development').toLowerCase();
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));
const STORAGE_DIR = path.resolve(process.env.STORAGE_DIR || path.join(ROOT, 'storage'));
const APK_DIR = path.join(STORAGE_DIR, 'apk');
const RECEIPT_DIR = path.join(STORAGE_DIR, 'receipts');

for (const dir of [DATA_DIR, STORAGE_DIR, APK_DIR, RECEIPT_DIR]) {
  fs.mkdirSync(dir, { recursive: true });
}

// Secrets are never committed. In production they must come from the environment.
// In local development a random secret is generated once and kept in the data directory.
const PLACEHOLDER_PATTERN = /^(replace|change|set[_-]?|your[_-]|example|placeholder|dev[-_]?only)/i;
function isPlaceholder(value) {
  return !value || PLACEHOLDER_PATTERN.test(String(value).trim());
}

function resolveAppSecret() {
  const fromEnv = process.env.APP_SECRET && process.env.APP_SECRET.trim();
  if (fromEnv) {
    if (isPlaceholder(fromEnv) || fromEnv.length < 32) {
      throw new Error('APP_SECRET must be a real random value of at least 32 characters (placeholders are rejected).');
    }
    return fromEnv;
  }
  if (NODE_ENV === 'production') {
    throw new Error('APP_SECRET must be set to a strong random value in production.');
  }
  const secretFile = path.join(DATA_DIR, '.app-secret');
  if (fs.existsSync(secretFile)) {
    const existing = fs.readFileSync(secretFile, 'utf8').trim();
    if (existing.length >= 32) return existing;
  }
  const generated = crypto.randomBytes(48).toString('hex');
  fs.writeFileSync(secretFile, generated, { mode: 0o600 });
  console.log('[config] Generated a local APP_SECRET in data/.app-secret (never commit this file).');
  return generated;
}

function resolveAdminPassword() {
  const fromEnv = process.env.ADMIN_PASSWORD;
  if (fromEnv) {
    if (isPlaceholder(fromEnv) || fromEnv.length < 8) {
      throw new Error('ADMIN_PASSWORD must be a real password of at least 8 characters (placeholders are rejected).');
    }
    return { password: fromEnv, generated: false };
  }
  if (NODE_ENV === 'production') {
    throw new Error('ADMIN_PASSWORD must be set in production.');
  }
  const credFile = path.join(DATA_DIR, 'admin-credentials.txt');
  if (fs.existsSync(credFile)) {
    const match = fs.readFileSync(credFile, 'utf8').match(/^Password:\s*(.+)$/m);
    if (match) return { password: match[1].trim(), generated: true };
  }
  const generated = `Apips-${crypto.randomBytes(9).toString('base64url')}`;
  const email = (process.env.ADMIN_EMAIL || 'admin@autopips.ai').toLowerCase();
  fs.writeFileSync(
    credFile,
    `AUTO PIPS local administrator credentials\nEmail: ${email}\nPassword: ${generated}\nGenerated: ${new Date().toISOString()}\nChange this by setting ADMIN_PASSWORD in .env.\n`,
    { mode: 0o600 }
  );
  console.log(`[config] Generated a local admin password and wrote it to data/admin-credentials.txt`);
  return { password: generated, generated: true };
}

const appSecret = resolveAppSecret();
const adminPassword = resolveAdminPassword();

const PLANS = {
  basic: {
    id: 'basic',
    name: 'Starter',
    tagline: '30 days of scalping access',
    price: 49,
    currency: 'USD',
    durationDays: 30,
  },
  pro: {
    id: 'pro',
    name: 'Pro Trader',
    tagline: '90 days, priority licensing',
    price: 119,
    currency: 'USD',
    durationDays: 90,
  },
  lifetime: {
    id: 'lifetime',
    name: 'Lifetime',
    tagline: 'One payment, lifetime access',
    price: 299,
    currency: 'USD',
    durationDays: 0,
  },
};

const PAYMENT_METHODS = {
  usdt_trc20: {
    id: 'usdt_trc20',
    label: 'USDT — TRC20',
    network: 'Tron (TRC20)',
    address: process.env.WALLET_USDT_TRC20 || 'SET_WALLET_USDT_TRC20_IN_ENV',
    hint: 'Send the exact plan amount in USDT. Copy the address and network carefully.',
  },
  usdt_erc20: {
    id: 'usdt_erc20',
    label: 'USDT — ERC20',
    network: 'Ethereum (ERC20)',
    address: process.env.WALLET_USDT_ERC20 || 'SET_WALLET_USDT_ERC20_IN_ENV',
    hint: 'ERC20 transfers require ETH for gas. Confirm the network before sending.',
  },
};

// Optional legacy fallback. Empty means the bank panel is hidden entirely.
const bankInstructions = String(process.env.BANK_INSTRUCTIONS || '').trim();
if (bankInstructions) {
  PAYMENT_METHODS.bank = {
    id: 'bank',
    label: 'Bank transfer',
    network: 'Bank transfer',
    address: bankInstructions,
    hint: 'Use your registered email as the transfer reference, then submit the bank reference and receipt below.',
  };
}

const DEFAULT_PAYSTACK_LINK = 'https://paystack.com/buy/autopips-scalper-v25-yepbam';

function parsePaystackPlanPrices() {
  const defaults = Object.fromEntries(
    Object.values(PLANS).map((plan) => [plan.id, Math.round(plan.price * 100)])
  );
  const raw = process.env.PAYSTACK_PLAN_PRICES;
  if (!raw) return defaults;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('PAYSTACK_PLAN_PRICES must be valid JSON, for example {"basic":4900,"pro":11900,"lifetime":29900}.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('PAYSTACK_PLAN_PRICES must be a JSON object keyed by plan id.');
  }
  const unknown = Object.keys(parsed).filter((key) => !Object.prototype.hasOwnProperty.call(PLANS, key));
  if (unknown.length) {
    throw new Error(`PAYSTACK_PLAN_PRICES contains unknown plan id(s): ${unknown.join(', ')}`);
  }
  for (const plan of Object.values(PLANS)) {
    const amount = parsed[plan.id];
    if (!Number.isInteger(amount) || amount <= 0) {
      throw new Error(`PAYSTACK_PLAN_PRICES.${plan.id} must be a positive integer in the currency's smallest unit.`);
    }
  }
  return parsed;
}

function paystackLink() {
  const link = String(process.env.PAYSTACK_PAYMENT_LINK || DEFAULT_PAYSTACK_LINK).trim();
  if (!link) return '';
  try {
    const url = new URL(link);
    if (url.protocol !== 'https:') {
      console.warn('[config] PAYSTACK_PAYMENT_LINK must use https; Paystack checkout is disabled.');
      return '';
    }
    return url.toString();
  } catch {
    console.warn('[config] PAYSTACK_PAYMENT_LINK is not a valid URL; Paystack checkout is disabled.');
    return '';
  }
}

const paystackSecretKey = String(process.env.PAYSTACK_SECRET_KEY || '').trim();
const paystackCurrency = String(process.env.PAYSTACK_CURRENCY || 'USD').trim().toUpperCase();
if (!/^[A-Z]{3}$/.test(paystackCurrency)) {
  throw new Error('PAYSTACK_CURRENCY must be a three-letter ISO currency code such as USD.');
}
const PAYSTACK = {
  SECRET_KEY: paystackSecretKey,
  PAYMENT_LINK: paystackLink(),
  CURRENCY: paystackCurrency,
  PLAN_PRICES: parsePaystackPlanPrices(),
  VERIFY_BASE_URL: String(process.env.PAYSTACK_VERIFY_BASE_URL || 'https://api.paystack.co').replace(/\/$/, ''),
  ENABLED: Boolean(paystackSecretKey && paystackLink()),
};

const config = {
  ROOT,
  DATA_DIR,
  STORAGE_DIR,
  APK_DIR,
  RECEIPT_DIR,
  PORT: Number(process.env.PORT || 3000),
  HOST: process.env.HOST || '0.0.0.0',
  NODE_ENV,
  SESSION_COOKIE: 'apips_session',
  SESSION_DAYS: Number(process.env.SESSION_DAYS || 7),
  ADMIN_EMAIL: (process.env.ADMIN_EMAIL || 'admin@autopips.ai').toLowerCase(),
  ADMIN_PASSWORD: adminPassword.password,
  ADMIN_PASSWORD_GENERATED: adminPassword.generated,
  APP_SECRET: appSecret,
  PLANS,
  PAYMENT_METHODS,
  PAYSTACK,
  SUPPORT_EMAIL: process.env.SUPPORT_EMAIL || 'support@autopips.ai',
  BRAND: {
    name: 'AUTO PIPS AI BOT',
    edition: 'Scalping Edition',
    version: 'v2.5.0',
  },
  IS_PROD: NODE_ENV === 'production',
  TRUST_PROXY: process.env.TRUST_PROXY === '1' || process.env.TRUST_PROXY === 'true',
  WALLETS_CONFIGURED:
    !String(process.env.WALLET_USDT_TRC20 || 'SET_WALLET_USDT_TRC20_IN_ENV').startsWith('SET_') &&
    !String(process.env.WALLET_USDT_ERC20 || 'SET_WALLET_USDT_ERC20_IN_ENV').startsWith('SET_'),
};

if (!config.IS_PROD && !process.env.NODE_ENV) {
  console.warn('[config] NODE_ENV is not set; running in development mode. Set NODE_ENV=production when deploying.');
}
if (!config.WALLETS_CONFIGURED) {
  console.warn('[config] Payment wallet addresses are not configured. Set WALLET_USDT_TRC20 / WALLET_USDT_ERC20 in .env.');
}
if (!config.PAYSTACK.SECRET_KEY) {
  console.warn('[config] PAYSTACK_SECRET_KEY is not set. Paystack checkout and webhook verification are disabled.');
} else if (!/^sk_(test|live)_/.test(config.PAYSTACK.SECRET_KEY)) {
  console.warn('[config] PAYSTACK_SECRET_KEY does not look like a Paystack secret key (expected sk_test_... or sk_live_...).');
}
if (!config.PAYSTACK.PAYMENT_LINK) {
  console.warn('[config] PAYSTACK_PAYMENT_LINK is not configured. The Paystack button is hidden.');
}

module.exports = config;
