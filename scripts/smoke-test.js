'use strict';

/*
 * End-to-end smoke test. Boots an isolated instance with temporary storage,
 * then exercises registration, payment proof, admin approval, license activation,
 * Android verification, device reset, gated APK download, lock/revoke, APK upload
 * and audit logging.
 *
 * Run with: npm test
 */

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const { DatabaseSync } = require('node:sqlite');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const PORT = 3199;
const EXTERNAL_BASE = process.env.SMOKE_BASE_URL || '';
const EXTERNAL = Boolean(EXTERNAL_BASE);
const BASE = EXTERNAL_BASE || `http://127.0.0.1:${PORT}`;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'apips-smoke-'));
const DATA_DIR = process.env.SMOKE_DATA_DIR || path.join(TMP, 'data');
const ADMIN_EMAIL = process.env.SMOKE_ADMIN_EMAIL || 'admin@test.local';
const ADMIN_PASSWORD = process.env.SMOKE_ADMIN_PASSWORD || `Test-${crypto.randomBytes(12).toString('base64url')}`;
const APP_SECRET = process.env.SMOKE_APP_SECRET || crypto.randomBytes(48).toString('hex');
const USER_EMAIL = process.env.SMOKE_USER_EMAIL || `trader-${Date.now()}@example.com`;
const USER_PASSWORD = process.env.SMOKE_USER_PASSWORD || `Trader-${crypto.randomBytes(8).toString('base64url')}`;
const PAYSTACK_SECRET = process.env.SMOKE_PAYSTACK_SECRET_KEY || `sk_test_${crypto.randomBytes(18).toString('hex')}`;
const PAYSTACK_LINK = 'https://paystack.com/buy/smoke-test';
const PAYSTACK_CURRENCY = 'USD';
const PAYSTACK_PRICES = { basic: 4900, pro: 11900, lifetime: 29900 };
const PAYSTACK_TESTS = !process.env.SMOKE_SKIP_PAYSTACK && (!EXTERNAL || Boolean(process.env.SMOKE_PAYSTACK_SECRET_KEY));
const verifyMap = new Map();
let verifyServer = null;

let passed = 0;
let server;

function check(label, condition, extra) {
  if (!condition) {
    console.error(`\n✗ FAILED: ${label}`);
    if (extra !== undefined) console.error(extra);
    throw new Error(label);
  }
  passed += 1;
  console.log(`✓ ${label}`);
}

function makeClient() {
  let cookie = '';
  async function request(urlPath, options = {}) {
    const headers = Object.assign({ Accept: 'application/json' }, options.headers || {});
    if (cookie) headers.Cookie = cookie;
    let body = options.body;
    if (body !== undefined && !(body instanceof FormData)) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(body);
    }
    const res = await fetch(`${BASE}${urlPath}`, { method: options.method || 'GET', headers, body });
    const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    for (const value of setCookies) {
      const pair = value.split(';')[0];
      if (pair.startsWith('apips_session=')) cookie = pair;
    }
    const contentType = res.headers.get('content-type') || '';
    let data = null;
    let buffer = null;
    if (options.raw) {
      buffer = Buffer.from(await res.arrayBuffer());
    } else if (contentType.includes('application/json')) {
      data = await res.json();
    } else {
      buffer = Buffer.from(await res.arrayBuffer());
    }
    return { status: res.status, data, buffer, headers: res.headers };
  }
  return { request, getCookie: () => cookie };
}

async function waitForServer() {
  for (let i = 0; i < 120; i += 1) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Server did not become ready in time.');
}

function startVerifyMock() {
  return new Promise((resolve) => {
    verifyServer = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      const match = url.pathname.match(/^\/transaction\/verify\/(.+)$/);
      if (!match) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: false, message: 'not found' }));
        return;
      }
      const reference = decodeURIComponent(match[1]);
      const data = verifyMap.get(reference);
      if (!data) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: false, message: 'transaction not found' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: true, data: { ...data, reference } }));
    });
    verifyServer.listen(0, '127.0.0.1', () => resolve(verifyServer.address().port));
  });
}

function signPaystack(rawBody) {
  return crypto.createHmac('sha512', PAYSTACK_SECRET).update(rawBody).digest('hex');
}

async function postWebhook(rawBody, signature) {
  const headers = { 'Content-Type': 'application/json', 'x-paystack-signature': signature || signPaystack(rawBody) };
  const res = await fetch(`${BASE}/api/v1/payments/paystack/webhook`, { method: 'POST', headers, body: rawBody });
  const textBody = await res.text();
  let data = null;
  try { data = textBody ? JSON.parse(textBody) : null; } catch {}
  return { status: res.status, data };
}

async function main() {
  console.log(`AUTO PIPS portal — end-to-end smoke test${EXTERNAL ? ` against ${BASE}` : ''}\n`);

  const receiptPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=',
    'base64'
  );
  const testApkPath = path.join(TMP, 'AUTO-PIPS-AI-BOT-v9.9.9.apk');
  fs.writeFileSync(testApkPath, Buffer.concat([Buffer.from('PK\u0003\u0004'), Buffer.alloc(4096, 0x41)]));

  let paystackVerifyBase = process.env.SMOKE_PAYSTACK_VERIFY_URL || '';
  if (!EXTERNAL) {
    const port = await startVerifyMock();
    paystackVerifyBase = `http://127.0.0.1:${port}`;
  }

  if (!EXTERNAL) {
    server = spawn(process.execPath, ['server.js'], {
      cwd: ROOT,
      env: {
        ...process.env,
        PORT: String(PORT),
        HOST: '127.0.0.1',
        NODE_ENV: 'test',
        DATA_DIR,
        STORAGE_DIR: process.env.SMOKE_STORAGE_DIR || path.join(TMP, 'storage'),
        APP_SECRET,
        ADMIN_EMAIL,
        ADMIN_PASSWORD,
        PAYSTACK_SECRET_KEY: PAYSTACK_SECRET,
        PAYSTACK_PAYMENT_LINK: PAYSTACK_LINK,
        PAYSTACK_CURRENCY,
        PAYSTACK_PLAN_PRICES: JSON.stringify(PAYSTACK_PRICES),
        PAYSTACK_VERIFY_BASE_URL: paystackVerifyBase,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let serverLog = '';
    server.stdout.on('data', (chunk) => {
      serverLog += chunk.toString();
    });
    server.stderr.on('data', (chunk) => {
      serverLog += chunk.toString();
    });
    server.on('exit', (code) => {
      if (code !== 0 && code !== null) console.error(`[server exited ${code}]\n${serverLog}`);
    });
  }

  try {
    await waitForServer();
    check('server boots and health endpoint responds', true);

    const publicClient = makeClient();
    const config = await publicClient.request('/api/config');
    check('public config exposes 3 plans and 2 manual payment methods', config.data.plans.length === 3 && config.data.paymentMethods.length === 2);
    check('public config exposes the Paystack checkout link', config.data.paystack.enabled === true && config.data.paystack.link === PAYSTACK_LINK);

    /* ---------------- subscriber registration ---------------- */
    const user = makeClient();
    const registered = await user.request('/api/auth/register', {
      method: 'POST',
      body: { email: USER_EMAIL, password: USER_PASSWORD },
    });
    check('subscriber registers', registered.status === 201 && registered.data.user.email === USER_EMAIL);
    check('new account starts PENDING_PAYMENT', registered.data.user.status === 'PENDING_PAYMENT');
    check('license key is hidden before unlock', registered.data.user.license === null);

    const me1 = await user.request('/api/me');
    check('session persists across requests', me1.status === 200 && me1.data.user.email === USER_EMAIL);

    const lockedDownload = await user.request('/api/v1/apk/download');
    check('APK download is blocked for unpaid account', lockedDownload.status === 403);

    /* ---------------- payment proof ---------------- */
    const payment = new FormData();
    payment.append('plan', 'pro');
    payment.append('payment_method', 'usdt_trc20');
    payment.append('tx_ref', '0xSMOKETEST1234567890');
    payment.append('receipt', new Blob([receiptPng], { type: 'image/png' }), 'receipt.png');
    const submitted = await user.request('/api/payment/submit', { method: 'POST', body: payment });
    check('payment proof submits and enters review', submitted.status === 200 && submitted.data.user.status === 'UNDER_REVIEW');
    check('plan and transaction reference saved', submitted.data.user.plan === 'pro' && submitted.data.user.paymentRef === '0xSMOKETEST1234567890');
    check('license key still hidden under review', submitted.data.user.license === null);

    /* ---------------- admin login ---------------- */
    const admin = makeClient();
    const badLogin = await admin.request('/api/auth/login', {
      method: 'POST',
      body: { email: ADMIN_EMAIL, password: 'wrong-password' },
    });
    check('wrong admin password is rejected', badLogin.status === 401);

    const adminLogin = await admin.request('/api/auth/login', {
      method: 'POST',
      body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
    });
    check('admin signs in', adminLogin.status === 200 && adminLogin.data.user.role === 'admin');

    const forbidden = await user.request('/api/admin/stats');
    check('subscriber cannot read admin endpoints', forbidden.status === 403);

    /* ---------------- admin review ---------------- */
    const userList = await admin.request(`/api/admin/users?q=${encodeURIComponent(USER_EMAIL)}`);
    const found = userList.data.users[0];
    check('admin search finds the subscriber', userList.status === 200 && found && found.email === USER_EMAIL);
    check('payment receipt is on file', found.hasReceipt === true);
    const receipt = await admin.request(`/api/admin/users/${found.id}/receipt`, { raw: true });
    check('admin can open the private receipt', receipt.status === 200 && receipt.buffer.length > 0);

    const unlocked = await admin.request(`/api/admin/users/${found.id}/status`, {
      method: 'POST',
      body: { status: 'ACTIVE_UNLOCKED' },
    });
    check('admin unlocks access', unlocked.status === 200 && unlocked.data.user.status === 'ACTIVE_UNLOCKED');
    check('license auto-issued on unlock', /^APIPS-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(unlocked.data.autoLicense || ''));

    const me2 = await user.request('/api/me');
    check('subscriber now sees the license key', me2.data.user.license && me2.data.user.license.key === unlocked.data.autoLicense);
    check('license starts READY_TO_ACTIVATE', me2.data.user.license.status === 'READY_TO_ACTIVATE');
    check('stage 2 gate opens after entry approval', me2.data.user.stage2.status === 'AVAILABLE' && me2.data.user.stage2.gateOpen === true);
    check('subscriber is on stage 2 of 2', me2.data.user.currentStage === 'stage2');

    /* ---------------- portal activation ---------------- */
    const activated = await user.request('/api/license/activate', { method: 'POST', body: {} });
    check('subscriber self-activates license', activated.status === 200 && activated.data.license.status === 'ACTIVE');
    check('activation sets an expiry date', Boolean(activated.data.license.expiresAt));

    /* ---------------- Android verification ---------------- */
    const verify1 = await user.request('/api/v1/license/verify', {
      method: 'POST',
      body: { license_key: unlocked.data.autoLicense, device_hwid: 'android-smoke-hwid-0001' },
    });
    check('Android API verifies active license', verify1.status === 200 && verify1.data.valid === true && verify1.data.status === 'ACTIVE');
    check('verification binds device on first login', verify1.data.expires_at === activated.data.license.expiresAt);

    const verifySame = await user.request('/api/v1/license/verify', {
      method: 'POST',
      body: { license_key: unlocked.data.autoLicense, device_hwid: 'android-smoke-hwid-0001' },
    });
    check('same device verifies again', verifySame.data.valid === true);

    const verifyOther = await user.request('/api/v1/license/verify', {
      method: 'POST',
      body: { license_key: unlocked.data.autoLicense, device_hwid: 'android-other-hwid-9999' },
    });
    check('a different device is denied', verifyOther.data.valid === false && verifyOther.data.reason === 'DEVICE_MISMATCH');

    const verifyBad = await user.request('/api/v1/license/verify', {
      method: 'POST',
      body: { license_key: 'APIPS-AAAA-BBBB-CCCC', device_hwid: 'android-smoke-hwid-0001' },
    });
    check('unknown key is denied', verifyBad.data.valid === false && verifyBad.data.reason === 'INVALID_KEY');

    /* ---------------- server-enforced stage 2 gate ---------------- */
    const blockedStage2 = await user.request('/api/v1/apk/download');
    check('APK endpoint is blocked until stage 2 is cleared', blockedStage2.status === 403 && blockedStage2.data.error === 'STAGE2_REQUIRED');

    const stage2Payment = new FormData();
    stage2Payment.append('payment_method', 'usdt_trc20');
    stage2Payment.append('tx_ref', '0xSTAGE2SMOKE1234567890');
    stage2Payment.append('receipt', new Blob([receiptPng], { type: 'image/png' }), 'stage2-receipt.png');
    const stage2Submitted = await user.request('/api/payment/stage2/submit', { method: 'POST', body: stage2Payment });
    check('stage 2 proof submits and enters review', stage2Submitted.status === 200 && stage2Submitted.data.user.stage2.status === 'UNDER_REVIEW');

    const stage2Queue = await admin.request('/api/admin/payment-queue');
    check('stage 2 review queue contains the subscriber', stage2Queue.data.stage2.some((entry) => entry.id === found.id));
    const stage2Receipt = await admin.request(`/api/admin/users/${found.id}/stage2/receipt`, { raw: true });
    check('admin can view the stage 2 receipt', stage2Receipt.status === 200 && stage2Receipt.buffer.length > 0);

    const stage2Cleared = await admin.request(`/api/admin/users/${found.id}/stage2/clear`, { method: 'POST', body: {} });
    check('admin clears stage 2', stage2Cleared.status === 200 && stage2Cleared.data.user.stage2Cleared === true);
    check('subscriber is complete after stage 2', stage2Cleared.data.user.currentStage === 'complete');

    const download1 = await user.request('/api/v1/apk/download', { raw: true });
    check('APK downloads after stage 2 clearance', download1.status === 200 && download1.buffer.length > 1024);
    check('download returns Android package type', (download1.headers.get('content-type') || '').includes('android.package-archive'));

    const anon = makeClient();
    const anonDownload = await anon.request('/api/v1/apk/download');
    check('anonymous APK download is refused', anonDownload.status === 401);

    const verifyStage2 = await user.request('/api/v1/license/verify', {
      method: 'POST',
      body: { license_key: unlocked.data.autoLicense, device_hwid: 'android-smoke-hwid-0001' },
    });
    check('license verification reports stage 2 clearance', verifyStage2.data.valid === true && verifyStage2.data.stage2_cleared === true);

    /* ---------------- custom status and editable copy ---------------- */
    const custom = await admin.request('/api/admin/statuses', {
      method: 'POST',
      body: { label: 'VIP smoke', tone: 'emerald' },
    });
    check('admin creates a custom status label', custom.status === 201 && custom.data.status.label === 'VIP smoke');
    const assigned = await admin.request(`/api/admin/users/${found.id}/custom-status`, {
      method: 'POST',
      body: { status_id: custom.data.status.id },
    });
    check('custom status is assigned to the subscriber', assigned.data.user.displayStatus.label === 'VIP smoke');
    const customMe = await user.request('/api/me');
    check('custom label reaches the subscriber record', customMe.data.user.displayStatus.label === 'VIP smoke');

    const editedMessages = await admin.request('/api/admin/settings', {
      method: 'PUT',
      body: { messages: { stage2Gate: 'Edited gate copy: complete the security upgrade to finish setup.' } },
    });
    check('admin can edit the stage 2 gate copy', editedMessages.status === 200);
    const copyMe = await user.request('/api/me');
    check('edited copy reaches the subscriber config', copyMe.data.config.messages.stage2Gate.startsWith('Edited gate copy:'));

    /* ---------------- device reset ---------------- */
    const resetRequest = await user.request('/api/license/device-reset-request', {
      method: 'POST',
      body: { note: 'Switching phones for the smoke test' },
    });
    check('subscriber requests a device reset', resetRequest.status === 201);
    const resetDone = await admin.request(`/api/admin/users/${found.id}/reset-device`, { method: 'POST', body: {} });
    check('admin clears the device binding', resetDone.status === 200 && resetDone.data.license.deviceBound === false);
    const verifyNewDevice = await user.request('/api/v1/license/verify', {
      method: 'POST',
      body: { license_key: unlocked.data.autoLicense, device_hwid: 'android-smoke-hwid-0002' },
    });
    check('new device binds after reset', verifyNewDevice.data.valid === true);

    /* ---------------- APK upload ---------------- */
    const upload = new FormData();
    upload.append('apk', new Blob([fs.readFileSync(testApkPath)], { type: 'application/vnd.android.package-archive' }), 'AUTO-PIPS-AI-BOT-v9.9.9.apk');
    upload.append('version', 'v9.9.9');
    upload.append('release_notes', 'Smoke test build.');
    upload.append('activate', 'true');
    const uploaded = await admin.request('/api/admin/apk', { method: 'POST', body: upload });
    check('admin uploads a new APK build', uploaded.status === 201 && uploaded.data.apk.version === 'v9.9.9' && uploaded.data.isActive === true);

    const download2 = await user.request('/api/v1/apk/download', { raw: true });
    check('new build is served immediately', download2.status === 200 && download2.buffer.length === fs.statSync(testApkPath).size);

    const edited = await admin.request(`/api/admin/apk/${uploaded.data.apk.id}`, {
      method: 'PATCH',
      body: { version: 'v9.9.10', release_notes: 'Edited release notes from the smoke test.' },
    });
    check('admin edits APK version and release notes', edited.status === 200 && edited.data.apk.version === 'v9.9.10');
    check('edited release notes persist', edited.data.apk.releaseNotes === 'Edited release notes from the smoke test.');

    /* ---------------- lock / unlock / revoke ---------------- */
    const locked = await admin.request(`/api/admin/users/${found.id}/status`, {
      method: 'POST',
      body: { status: 'LOCKED_SUSPENDED' },
    });
    check('admin locks the account', locked.status === 200 && locked.data.user.status === 'LOCKED_SUSPENDED');

    const verifyLocked = await user.request('/api/v1/license/verify', {
      method: 'POST',
      body: { license_key: unlocked.data.autoLicense, device_hwid: 'android-smoke-hwid-0002' },
    });
    check('license verification fails while locked', verifyLocked.data.valid === false && verifyLocked.data.reason === 'ACCOUNT_LOCKED_SUSPENDED');

    const downloadLocked = await user.request('/api/v1/apk/download');
    check('APK download blocked while locked', [401, 403].includes(downloadLocked.status));
    const meLocked = await user.request('/api/me');
    check('lock invalidates the live portal session', meLocked.status === 401);

    const reUnlocked = await admin.request(`/api/admin/users/${found.id}/status`, {
      method: 'POST',
      body: { status: 'ACTIVE_UNLOCKED' },
    });
    check('admin restores access', reUnlocked.status === 200 && reUnlocked.data.user.status === 'ACTIVE_UNLOCKED');

    const licenseId = me2.data.user.license.id;
    const revoked = await admin.request(`/api/admin/licenses/${licenseId}/revoke`, { method: 'POST', body: {} });
    check('admin revokes the license', revoked.status === 200 && revoked.data.license.status === 'REVOKED');

    const verifyRevoked = await user.request('/api/v1/license/verify', {
      method: 'POST',
      body: { license_key: unlocked.data.autoLicense, device_hwid: 'android-smoke-hwid-0002' },
    });
    check('revoked license is denied', verifyRevoked.data.valid === false && verifyRevoked.data.reason === 'REVOKED');

    /* ---------------- bulk keys & audit ---------------- */
    const bulk = await admin.request('/api/admin/licenses/generate', {
      method: 'POST',
      body: { count: 3, duration_days: 30, max_devices: 1 },
    });
    check('admin bulk-generates standalone keys', bulk.status === 201 && bulk.data.created.length === 3);
    check(
      'bulk keys use the APIPS format and are unique',
      bulk.data.created.every((item) => /^APIPS-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(item.key)) &&
        new Set(bulk.data.created.map((item) => item.key)).size === 3
    );

    /* ---------------- Paystack webhook ---------------- */
    if (PAYSTACK_TESTS) {
      const paystackUser = makeClient();
      const psEmail = `paystack-${Date.now()}@example.com`;
      await paystackUser.request('/api/auth/register', {
        method: 'POST',
        body: { email: psEmail, password: USER_PASSWORD },
      });
      const psRef = `PSK-${Date.now()}-OK`;
      verifyMap.set(psRef, {
        status: 'success',
        amount: 11900,
        currency: 'USD',
        customer: { email: psEmail.toUpperCase() },
        metadata: { source: 'smoke-test' },
      });
      const rawSuccess = JSON.stringify({
        event: 'charge.success',
        data: { reference: psRef, amount: 11900, currency: 'USD', customer: { email: psEmail }, status: 'success' },
      });
      const successHook = await postWebhook(rawSuccess);
      check('Paystack webhook accepts a valid signature', successHook.status === 200 && successHook.data && successHook.data.activated === true);
      const psMe = await paystackUser.request('/api/me');
      check('Paystack payment unlocks the matched subscriber', psMe.data.user.status === 'ACTIVE_UNLOCKED');
      check('Paystack payment issues a Pro license', psMe.data.user.license && psMe.data.user.license.status === 'READY_TO_ACTIVATE' && psMe.data.user.license.durationDays === 90);
      const psLicenses = await admin.request(`/api/admin/licenses?q=${encodeURIComponent(psEmail)}`);
      check('Paystack payment created exactly one license', psLicenses.data.licenses.length === 1);
      const psPayments = await admin.request('/api/admin/paystack-payments');
      const psRow = psPayments.data.payments.find((p) => p.reference === psRef);
      check('Paystack payment is recorded as activated', psRow && psRow.status === 'ACTIVATED' && psRow.plan === 'pro');

      const replay = await postWebhook(rawSuccess);
      check('replayed Paystack event returns 200', replay.status === 200);
      const psLicensesAfterReplay = await admin.request(`/api/admin/licenses?q=${encodeURIComponent(psEmail)}`);
      check('replayed Paystack event does not double-issue', psLicensesAfterReplay.data.licenses.length === 1);

      const badSigUser = makeClient();
      const badSigEmail = `paystack-badsig-${Date.now()}@example.com`;
      await badSigUser.request('/api/auth/register', { method: 'POST', body: { email: badSigEmail, password: USER_PASSWORD } });
      const badSigRef = `PSK-${Date.now()}-BADSIG`;
      verifyMap.set(badSigRef, { status: 'success', amount: 11900, currency: 'USD', customer: { email: badSigEmail } });
      const badSigRaw = JSON.stringify({ event: 'charge.success', data: { reference: badSigRef } });
      const badSig = await postWebhook(badSigRaw, 'deadbeef');
      check('Paystack webhook rejects a bad signature', badSig.status === 401);
      const badSigMe = await badSigUser.request('/api/me');
      check('bad signature does not unlock the subscriber', badSigMe.data.user.status === 'PENDING_PAYMENT');

      const amountUser = makeClient();
      const amountEmail = `paystack-amount-${Date.now()}@example.com`;
      await amountUser.request('/api/auth/register', { method: 'POST', body: { email: amountEmail, password: USER_PASSWORD } });
      const amountRef = `PSK-${Date.now()}-AMOUNT`;
      verifyMap.set(amountRef, { status: 'success', amount: 10000, currency: 'USD', customer: { email: amountEmail } });
      const amountRaw = JSON.stringify({ event: 'charge.success', data: { reference: amountRef } });
      const amountHook = await postWebhook(amountRaw);
      check('Paystack wrong-amount event is recorded for review', amountHook.status === 200);
      const amountMe = await amountUser.request('/api/me');
      check('wrong amount does not unlock the subscriber', amountMe.data.user.status === 'PENDING_PAYMENT');
      const afterAmount = await admin.request('/api/admin/paystack-payments');
      const amountRow = afterAmount.data.payments.find((p) => p.reference === amountRef);
      check('wrong amount is queued with AMOUNT_MISMATCH', amountRow && amountRow.status === 'REVIEW' && amountRow.reason === 'AMOUNT_MISMATCH');

      const unknownRef = `PSK-${Date.now()}-UNKNOWN`;
      verifyMap.set(unknownRef, { status: 'success', amount: 11900, currency: 'USD', customer: { email: 'nobody@example.com' } });
      const unknownRaw = JSON.stringify({ event: 'charge.success', data: { reference: unknownRef } });
      const unknownHook = await postWebhook(unknownRaw);
      check('Paystack unknown-email event is accepted', unknownHook.status === 200);
      const afterUnknown = await admin.request('/api/admin/paystack-payments');
      const unknownRow = afterUnknown.data.payments.find((p) => p.reference === unknownRef);
      check('unknown email is queued with UNKNOWN_EMAIL', unknownRow && unknownRow.status === 'REVIEW' && unknownRow.reason === 'UNKNOWN_EMAIL');
    }

    /* ---------------- expiry and renewal ---------------- */
    const user2 = makeClient();
    const relogin = await user2.request('/api/auth/login', {
      method: 'POST',
      body: { email: USER_EMAIL, password: USER_PASSWORD },
    });
    check('subscriber can sign back in after a lock', relogin.status === 200);

    await admin.request(`/api/admin/users/${found.id}/status`, {
      method: 'POST',
      body: { status: 'PENDING_PAYMENT' },
    });
    const renewed = await admin.request(`/api/admin/users/${found.id}/status`, {
      method: 'POST',
      body: { status: 'ACTIVE_UNLOCKED' },
    });
    check('unlock issues a replacement for a revoked license', Boolean(renewed.data.autoLicense));
    check('replacement key differs from the revoked key', renewed.data.autoLicense !== unlocked.data.autoLicense);

    const meRenewed = await user2.request('/api/me');
    const renewedLicenseId = meRenewed.data.user.license.id;
    await user2.request('/api/license/activate', { method: 'POST', body: {} });

    // Simulate a plan running out without waiting 30 days.
    const directDb = new DatabaseSync(path.join(DATA_DIR, 'portal.db'));
    directDb.prepare('UPDATE licenses SET expires_at = ? WHERE id = ?').run('2000-01-01T00:00:00.000Z', renewedLicenseId);
    directDb.close();

    const meExpired = await user2.request('/api/me');
    check('expired license is reflected in the portal', meExpired.data.user.license.status === 'EXPIRED');
    check('expired plan returns subscriber to payment flow', meExpired.data.user.status === 'PENDING_PAYMENT');

    const renewedAgain = await admin.request(`/api/admin/users/${found.id}/status`, {
      method: 'POST',
      body: { status: 'ACTIVE_UNLOCKED' },
    });
    check('admin can renew an expired plan in one click', Boolean(renewedAgain.data.autoLicense));
    check('renewal issues a fresh key', renewedAgain.data.autoLicense !== renewed.data.autoLicense);

    const verifyRenewed = await admin.request('/api/v1/license/verify', {
      method: 'POST',
      body: { license_key: renewedAgain.data.autoLicense, device_hwid: 'android-renewal-hwid-0003' },
    });
    check('renewed license verifies for the Android app', verifyRenewed.data.valid === true);

    if (process.env.SMOKE_STATE_FILE) {
      fs.writeFileSync(
        process.env.SMOKE_STATE_FILE,
        JSON.stringify({
          userEmail: USER_EMAIL,
          userId: found.id,
          licenseKey: renewedAgain.data.autoLicense,
          deviceHwid: 'android-renewal-hwid-0003',
          userPassword: USER_PASSWORD,
        }, null, 2)
      );
    }

    const logs = await admin.request('/api/admin/logs?limit=500');
    const actions = new Set(logs.data.logs.map((log) => log.action));
    for (const action of [
      'ACCOUNT_CREATED',
      'PAYMENT_PROOF_SUBMITTED',
      'ACCESS_UNLOCKED',
      'LICENSE_GENERATED',
      'LICENSE_ACTIVATED',
      'APK_DOWNLOADED',
      'DEVICE_RESET_REQUESTED',
      'DEVICE_HWID_RESET',
      'ACCESS_LOCKED',
      'LICENSE_REVOKED',
      'LICENSES_BULK_GENERATED',
      'APK_UPLOADED',
    ]) {
      check(`audit log records ${action}`, actions.has(action));
    }

    console.log(`\nAll ${passed} checks passed.`);
  } finally {
    if (server) {
      server.kill('SIGTERM');
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
    if (verifyServer) {
      await new Promise((resolve) => verifyServer.close(resolve));
    }
    fs.rmSync(TMP, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(`\nSmoke test failed: ${err.message}`);
  process.exitCode = 1;
  if (server) server.kill('SIGTERM');
  setTimeout(() => process.exit(1), 300);
});
