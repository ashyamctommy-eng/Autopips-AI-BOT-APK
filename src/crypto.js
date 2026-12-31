'use strict';

const crypto = require('node:crypto');
const config = require('./config');

// License keys are never persisted in plaintext.
//  - key_hash: HMAC-SHA256 over the normalized key, used for O(1) verification/lookup.
//  - key_enc:  AES-256-GCM ciphertext, decrypted only server-side for the owner or an admin.
const HASH_PEPPER = crypto.createHmac('sha256', config.APP_SECRET).update('license-key-hash-v1').digest();
const ENC_KEY = crypto.createHash('sha256').update(`${config.APP_SECRET}:license-key-enc-v1`).digest();
// Broker credentials are encrypted separately from license keys.
const SECRET_ENC_KEY = crypto.createHash('sha256').update(`${config.APP_SECRET}:mt5-credential-enc-v1`).digest();

const KEY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I confusion

function randomSegment(length = 4) {
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += KEY_ALPHABET[crypto.randomInt(0, KEY_ALPHABET.length)];
  }
  return out;
}

function generateLicenseKey() {
  return `APIPS-${randomSegment()}-${randomSegment()}-${randomSegment()}`;
}

function normalizeLicenseKey(value) {
  return String(value || '').trim().toUpperCase().replace(/\s+/g, '');
}

function isValidLicenseKeyFormat(value) {
  return /^APIPS-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(normalizeLicenseKey(value));
}

function hashLicenseKey(value) {
  return crypto.createHmac('sha256', HASH_PEPPER).update(normalizeLicenseKey(value)).digest('hex');
}

function encryptLicenseKey(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', ENC_KEY, iv);
  const ciphertext = Buffer.concat([cipher.update(normalizeLicenseKey(value), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, ciphertext]).toString('base64');
}

function decryptLicenseKey(payload) {
  try {
    const buf = Buffer.from(payload, 'base64');
    const iv = buf.subarray(0, 12);
    const tag = buf.subarray(12, 28);
    const ciphertext = buf.subarray(28);
    const decipher = crypto.createDecipheriv('aes-256-gcm', ENC_KEY, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

function encryptSecret(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', SECRET_ENC_KEY, iv);
  const ciphertext = Buffer.concat([cipher.update(String(value), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, ciphertext]).toString('base64');
}

function decryptSecret(payload) {
  try {
    const buf = Buffer.from(payload, 'base64');
    const iv = buf.subarray(0, 12);
    const tag = buf.subarray(12, 28);
    const ciphertext = buf.subarray(28);
    const decipher = crypto.createDecipheriv('aes-256-gcm', SECRET_ENC_KEY, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

function maskKey(key) {
  if (!key) return null;
  const parts = key.split('-');
  if (parts.length !== 4) return '••••';
  return `${parts[0]}-••••-••••-${parts[3]}`;
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('hex');
}

module.exports = {
  generateLicenseKey,
  normalizeLicenseKey,
  isValidLicenseKeyFormat,
  hashLicenseKey,
  encryptLicenseKey,
  decryptLicenseKey,
  encryptSecret,
  decryptSecret,
  maskKey,
  sha256,
  randomToken,
};
