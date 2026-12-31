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
let passed = 0;
let server;
let serverEnv = null;
const MT5_SECURITY_MESSAGE =
  'Connection could not be completed at 90%. A security update is required for this account. Your account has not yet been updated with the required security package. Please contact the admin to complete the security fee and update your account, then retry.';

function bootServer() {
  server = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: serverEnv,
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

async function restartServer() {
  if (EXTERNAL) return;
  server.kill('SIGTERM');
  await new Promise((resolve) => setTimeout(resolve, 500));
  bootServer();
  await waitForServer();
}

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

async function main() {
  console.log(`AUTO PIPS portal — end-to-end smoke test${EXTERNAL ? ` against ${BASE}` : ''}\n`);

  const receiptPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=',
    'base64'
  );
  const testApkPath = path.join(TMP, 'AUTO-PIPS-AI-BOT-v9.9.9.apk');
  fs.writeFileSync(testApkPath, Buffer.concat([Buffer.from('PK\u0003\u0004'), Buffer.alloc(4096, 0x41)]));

  serverEnv = {
    ...process.env,
    PORT: String(PORT),
    HOST: '127.0.0.1',
    NODE_ENV: 'test',
    DATA_DIR,
    STORAGE_DIR: process.env.SMOKE_STORAGE_DIR || path.join(TMP, 'storage'),
    APP_SECRET,
    ADMIN_EMAIL,
    ADMIN_PASSWORD,
  };
  if (!EXTERNAL) bootServer();

  try {
    await waitForServer();
    check('server boots and health endpoint responds', true);

    const publicClient = makeClient();
    const config = await publicClient.request('/api/config');
    check('public config exposes 3 plans and 2 manual payment methods', config.data.plans.length === 3 && config.data.paymentMethods.length === 2);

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
    const adminId = adminLogin.data.user.id;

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
    check('admin sees lock status on the client record', locked.data.user.locked === true && locked.data.user.lockStatus === 'LOCKED');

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
    check('admin sees unlocked status on the client record', reUnlocked.data.user.locked === false && reUnlocked.data.user.lockStatus === 'UNLOCKED');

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

    /* ---------------- API setup fee access gate ---------------- */
    const gateEmail = `gate-${Date.now()}@example.com`;
    const gatePassword = `Gate-${crypto.randomBytes(8).toString('base64url')}`;
    const gateUser = makeClient();
    const gateRegistered = await gateUser.request('/api/auth/register', {
      method: 'POST',
      body: { email: gateEmail, password: gatePassword },
    });
    check('gate test subscriber registers', gateRegistered.status === 201);
    const gateProbe = new FormData();
    gateProbe.append('proof', new Blob([receiptPng], { type: 'image/png' }), 'proof.png');
    const gateProofBlocked = await gateUser.request('/api/api-setup/proof', { method: 'POST', body: gateProbe });
    check('unpaid subscriber cannot submit API setup proof', gateProofBlocked.status === 403);
    const gateMt5Blocked = await gateUser.request('/api/mt5/connect', {
      method: 'POST',
      body: { broker: 'X', server: 'Y', login: '1', password: 'secret' },
    });
    check('unpaid subscriber cannot call MT5 connect', gateMt5Blocked.status === 403);
    const gateMeBefore = await gateUser.request('/api/me');
    check('unverified subscriber has no passed license flag', gateMeBefore.data.user.licensePassed === false);

    const gateFound = (await admin.request(`/api/admin/users?q=${encodeURIComponent(gateEmail)}`)).data.users[0];
    const gateUnlocked = await admin.request(`/api/admin/users/${gateFound.id}/status`, {
      method: 'POST',
      body: { status: 'ACTIVE_UNLOCKED' },
    });
    check('gate subscriber is unlocked with an unactivated license', gateUnlocked.status === 200 && Boolean(gateUnlocked.data.autoLicense));
    const gateUnactivatedProof = new FormData();
    gateUnactivatedProof.append('proof', new Blob([receiptPng], { type: 'image/png' }), 'proof.png');
    const gateSetupBeforeActivate = await gateUser.request('/api/api-setup/proof', {
      method: 'POST',
      body: gateUnactivatedProof,
    });
    check('unactivated license is rejected by API setup endpoint', gateSetupBeforeActivate.status === 403 && gateSetupBeforeActivate.data.error === 'LICENSE_REQUIRED');
    const gateMt5BeforeActivate = await gateUser.request('/api/mt5/connect', {
      method: 'POST',
      body: { broker: 'X', server: 'Y', login: '1', password: 'secret' },
    });
    check('unactivated license is rejected by MT5 endpoint', gateMt5BeforeActivate.status === 403 && gateMt5BeforeActivate.data.error === 'LICENSE_REQUIRED');

    /* ---------------- API setup screen configuration ---------------- */
    const trc20Wallet = 'TSmokeTrc20WalletAddress1234567890';
    const apiSetupSettings = await admin.request('/api/admin/settings', {
      method: 'PUT',
      body: {
        wallets: { trc20: trc20Wallet, erc20: '', bank: '' },
        apiSetup: {
          title: 'API Setup',
          price: 200,
          message: 'An API setup fee is required before connecting your MT5 account to your broker.',
          extraOptions: 'Bank transfer: Acme Bank / account 12345',
        },
        supportEmail: 'support-smoke@example.com',
      },
    });
    check('admin configures API setup fee, wallet and contact', apiSetupSettings.status === 200);
    const meSetup = await user2.request('/api/me');
    const apiSetupCfg = meSetup.data.config.apiSetup;
    check('API setup config exposes 200 USD default', apiSetupCfg.price === 200 && apiSetupCfg.currency === 'USD');
    check('API setup config exposes configured USDT TRC20 wallet', apiSetupCfg.primaryMethod.address === trc20Wallet && /USDT/.test(apiSetupCfg.primaryMethod.label) && /TRC20/.test(apiSetupCfg.primaryMethod.label));
    check('API setup config exposes extra payment options', apiSetupCfg.extraOptions.includes('Bank transfer: Acme Bank'));
    check('API setup config exposes Contact Admin email', apiSetupCfg.supportEmail === 'support-smoke@example.com');
    check('subscriber with verified active license sees passed state', meSetup.data.user.licensePassed === true);
    check('subscriber API setup starts not submitted', meSetup.data.user.apiSetup.status === 'NOT_SUBMITTED');

    const indexHtml = (await publicClient.request('/', { raw: true })).buffer.toString('utf8');
    const appJs = (await publicClient.request('/js/app.js', { raw: true })).buffer.toString('utf8');
    const adminHtml = (await publicClient.request('/admin', { raw: true })).buffer.toString('utf8');
    check(
      'portal markup has API setup and MT5 containers',
      indexHtml.includes('id="apiSetupSection"') && indexHtml.includes('id="mt5Section"')
    );
    check(
      'setup screen UI includes title, required message, wallet copy and Contact Admin',
      appJs.includes('API Setup') &&
        appJs.includes('An API setup fee is required before connecting your MT5 account to your broker.') &&
        appJs.includes('USDT (TRC20)') &&
        appJs.includes('data-copy=') &&
        appJs.includes('Copy USDT TRC20 wallet address') &&
        appJs.includes('Contact Admin') &&
        appJs.includes('Additional payment options') &&
        appJs.includes('✅ Passed')
    );
    check(
      'setup screen clearly shows 200 USDT and licence verification passed state',
      appJs.includes("formatApiAmount(cfg.price, 'USDT')") &&
        appJs.includes('✅ Licence verification — Passed')
    );
    check(
      'MT5 UI includes masked password toggle, 90% staged progress and exact controlled message',
      appJs.includes('data-toggle-mt5-password') &&
        appJs.includes("type=\"password\"") &&
        appJs.includes('MT5_MAX_PROGRESS = 90') &&
        appJs.includes('Connecting…') &&
        appJs.includes('SECURITY_UPDATE_REQUIRED') &&
        appJs.includes(MT5_SECURITY_MESSAGE)
    );
    check(
      'admin console includes API setup queue and plans manager',
      adminHtml.includes('apiSetupQueueRows') &&
        adminHtml.includes('tab-plans') &&
        adminHtml.includes('planCreateForm') &&
        adminHtml.includes('planManagerList')
    );

    /* ---------------- API setup proof upload ---------------- */
    const badProof = new FormData();
    badProof.append('proof', new Blob([Buffer.from('not a proof')], { type: 'text/plain' }), 'proof.txt');
    const badProofRes = await user2.request('/api/api-setup/proof', { method: 'POST', body: badProof });
    check('proof upload rejects unsupported file type', badProofRes.status === 400);

    const fakeImage = new FormData();
    fakeImage.append('proof', new Blob([Buffer.from('not a real png')], { type: 'image/png' }), 'fake.png');
    const fakeImageRes = await user2.request('/api/api-setup/proof', { method: 'POST', body: fakeImage });
    check('proof upload rejects spoofed file signature', fakeImageRes.status === 400);

    const oversizeBytes = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(6 * 1024 * 1024 + 64, 0x41),
    ]);
    const oversizeProof = new FormData();
    oversizeProof.append('proof', new Blob([oversizeBytes], { type: 'image/png' }), 'huge.png');
    const oversizeRes = await user2.request('/api/api-setup/proof', { method: 'POST', body: oversizeProof });
    check('proof upload rejects oversized file', oversizeRes.status === 400);

    const imageProof = new FormData();
    imageProof.append('proof', new Blob([receiptPng], { type: 'image/png' }), 'setup-proof.png');
    const imageSubmitted = await user2.request('/api/api-setup/proof', { method: 'POST', body: imageProof });
    check(
      'image payment proof submits without transaction reference',
      imageSubmitted.status === 200 && imageSubmitted.data.user.apiSetup.status === 'PENDING_REVIEW'
    );
    check(
      'proof submission reports Pending Review without automatic confirmation',
      /Pending Review/.test(imageSubmitted.data.message || '') && !/confirm|automatic/i.test(imageSubmitted.data.message || '')
    );
    const duplicateProof = new FormData();
    duplicateProof.append('proof', new Blob([receiptPng], { type: 'image/png' }), 'duplicate-proof.png');
    const duplicateProofRes = await user2.request('/api/api-setup/proof', { method: 'POST', body: duplicateProof });
    check(
      'duplicate API setup proof submission while pending is rejected',
      duplicateProofRes.status === 409 && duplicateProofRes.data.error === 'API_SETUP_UNDER_REVIEW'
    );
    const ownImageProof = await user2.request('/api/api-setup/proof', { raw: true });
    check(
      'owner can view private image proof',
      ownImageProof.status === 200 &&
        (ownImageProof.headers.get('content-type') || '').includes('image/png') &&
        ownImageProof.buffer.equals(receiptPng)
    );

    const pdfBytes = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<<>>\n%%EOF\n');

    /* ---------------- non-admin denied on new admin endpoints ---------------- */
    const nonAdminQueue = await user2.request('/api/admin/api-setup-queue');
    check('non-admin cannot read API setup queue', nonAdminQueue.status === 403);
    const nonAdminProof = await user2.request(`/api/admin/users/${found.id}/api-setup/proof`);
    check('non-admin cannot open admin proof route', nonAdminProof.status === 403);
    const nonAdminMark = await user2.request(`/api/admin/users/${found.id}/api-setup/status`, {
      method: 'POST',
      body: { status: 'PAID' },
    });
    check('non-admin cannot change API setup status', nonAdminMark.status === 403);
    const nonAdminPlanCreate = await user2.request('/api/admin/plans', {
      method: 'POST',
      body: { name: 'Hack plan', price: 1, durationDays: 1, description: 'x' },
    });
    check('non-admin cannot create plans', nonAdminPlanCreate.status === 403);
    const nonAdminPlanAssign = await user2.request(`/api/admin/users/${found.id}/plan`, {
      method: 'POST',
      body: { plan: 'basic' },
    });
    check('non-admin cannot assign plans', nonAdminPlanAssign.status === 403);

    const apiQueue = await admin.request('/api/admin/api-setup-queue');
    check(
      'admin queue contains the API setup proof',
      apiQueue.status === 200 && apiQueue.data.queue.some((entry) => entry.id === found.id && entry.apiSetup.status === 'PENDING_REVIEW')
    );
    const adminProof = await admin.request(`/api/admin/users/${found.id}/api-setup/proof`, { raw: true });
    check(
      'admin can view the private image proof',
      adminProof.status === 200 &&
        (adminProof.headers.get('content-type') || '').includes('image/png') &&
        adminProof.buffer.equals(receiptPng)
    );

    /* ---------------- API setup review decisions gate MT5 ---------------- */
    const trialMt5Body = { broker: 'Exness', server: 'Exness-Demo', login: '100200300', password: 'Gate-Secret-123' };
    const pendingDecision = await admin.request(`/api/admin/users/${found.id}/api-setup/status`, {
      method: 'POST',
      body: { status: 'PENDING', note: 'Waiting for wallet confirmation' },
    });
    check('admin can mark API setup Pending', pendingDecision.status === 200 && pendingDecision.data.user.apiSetup.status === 'PENDING_REVIEW');
    const mt5WhilePending = await user2.request('/api/mt5/connect', { method: 'POST', body: trialMt5Body });
    check('MT5 endpoint stays locked while setup is Pending', mt5WhilePending.status === 403 && mt5WhilePending.data.error === 'API_SETUP_REQUIRED');
    const rejectedDecision = await admin.request(`/api/admin/users/${found.id}/api-setup/status`, {
      method: 'POST',
      body: { status: 'REJECTED', note: 'Reference did not match' },
    });
    check('admin can mark API setup Rejected with note', rejectedDecision.status === 200 && rejectedDecision.data.user.apiSetup.status === 'REJECTED' && rejectedDecision.data.user.apiSetup.note === 'Reference did not match');
    const mt5WhileRejected = await user2.request('/api/mt5/connect', { method: 'POST', body: trialMt5Body });
    check('MT5 endpoint stays locked while setup is Rejected', mt5WhileRejected.status === 403 && mt5WhileRejected.data.error === 'API_SETUP_REQUIRED');

    const pdfProof = new FormData();
    pdfProof.append('proof', new Blob([pdfBytes], { type: 'application/pdf' }), 'setup-proof.pdf');
    pdfProof.append('tx_ref', 'TRX-API-SETUP-PDF-001');
    const pdfSubmitted = await user2.request('/api/api-setup/proof', { method: 'POST', body: pdfProof });
    check(
      'rejected subscriber can resubmit PDF proof and store optional reference',
      pdfSubmitted.status === 200 &&
        pdfSubmitted.data.user.apiSetup.status === 'PENDING_REVIEW' &&
        pdfSubmitted.data.user.apiSetup.ref === 'TRX-API-SETUP-PDF-001' &&
        pdfSubmitted.data.user.apiSetup.proofName === 'setup-proof.pdf'
    );
    const ownPdfProof = await user2.request('/api/api-setup/proof', { raw: true });
    check(
      'owner can view private PDF proof',
      ownPdfProof.status === 200 &&
        (ownPdfProof.headers.get('content-type') || '').includes('application/pdf') &&
        ownPdfProof.buffer.subarray(0, 5).toString('ascii') === '%PDF-'
    );

    const paidDecision = await admin.request(`/api/admin/users/${found.id}/api-setup/status`, {
      method: 'POST',
      body: { status: 'PAID', note: 'Verified demo payment' },
    });
    check('admin can mark API setup Paid', paidDecision.status === 200 && paidDecision.data.user.apiSetup.status === 'PAID');
    const mePaid = await user2.request('/api/me');
    check('subscriber refresh sees API setup Paid', mePaid.data.user.apiSetup.status === 'PAID' && mePaid.data.user.apiSetup.paid === true);
    const resubmitPaid = new FormData();
    resubmitPaid.append('proof', new Blob([receiptPng], { type: 'image/png' }), 'again.png');
    const paidProofResubmit = await user2.request('/api/api-setup/proof', { method: 'POST', body: resubmitPaid });
    check('proof re-upload is blocked once setup is Paid', paidProofResubmit.status === 409);

    /* ---------------- MT5 mock connection ---------------- */
    const mt5Empty = await user2.request('/api/mt5/connect', { method: 'POST', body: {} });
    check(
      'MT5 endpoint validates required fields inline',
      mt5Empty.status === 400 &&
        mt5Empty.data.fields &&
        mt5Empty.data.fields.broker &&
        mt5Empty.data.fields.server &&
        mt5Empty.data.fields.login &&
        mt5Empty.data.fields.password
    );
    const mt5Password = `SuperSecret-MT5-${crypto.randomBytes(6).toString('hex')}`;
    const mt5Result = await user2.request('/api/mt5/connect', {
      method: 'POST',
      body: {
        broker: 'Exness Smoke',
        server: 'Exness-Server-Smoke',
        login: '12345678',
        password: mt5Password,
      },
    });
    check(
      'valid MT5 submission returns controlled 90% security-update result',
      mt5Result.status === 200 &&
        mt5Result.data.connected === false &&
        mt5Result.data.status === 'SECURITY_UPDATE_REQUIRED' &&
        mt5Result.data.code === 'SECURITY_UPDATE_REQUIRED' &&
        mt5Result.data.progress === 90 &&
        mt5Result.data.saved === true
    );
    check('MT5 result message is exact', mt5Result.data.message === MT5_SECURITY_MESSAGE);
    check('MT5 response does not expose password', !JSON.stringify(mt5Result.data).includes(mt5Password));
    const logsAfterMt5 = await admin.request('/api/admin/logs?limit=500');
    check('MT5 password is not written to action logs', !JSON.stringify(logsAfterMt5.data).includes(mt5Password));

    const directDbCheck = new DatabaseSync(path.join(DATA_DIR, 'portal.db'));
    const attemptRow = directDbCheck
      .prepare('SELECT * FROM mt5_connection_attempts WHERE user_id = ? ORDER BY id DESC LIMIT 1')
      .get(found.id);
    check(
      'MT5 broker/credential record is persisted with encrypted password and 90% status',
      Boolean(attemptRow) &&
        attemptRow.broker === 'Exness Smoke' &&
        attemptRow.server === 'Exness-Server-Smoke' &&
        attemptRow.login === '12345678' &&
        attemptRow.status === 'SECURITY_UPDATE_REQUIRED' &&
        attemptRow.reason === 'SECURITY_UPDATE_REQUIRED' &&
        attemptRow.progress === 90 &&
        typeof attemptRow.password_enc === 'string' &&
        attemptRow.password_enc.length > 20 &&
        !attemptRow.password_enc.includes(mt5Password) &&
        !JSON.stringify(attemptRow).includes(mt5Password)
    );
    const attemptColumns = directDbCheck.prepare('PRAGMA table_info(mt5_connection_attempts)').all().map((col) => col.name);
    check(
      'MT5 attempts table stores only encrypted credential field, never a plaintext password column',
      attemptColumns.includes('password_enc') &&
        !attemptColumns.some((name) => /^pass(word)?$/i.test(name)) &&
        attemptColumns.includes('progress') &&
        attemptColumns.includes('updated_at')
    );
    const leakedRows = directDbCheck
      .prepare('SELECT COUNT(*) AS n FROM action_logs WHERE details LIKE ? OR actor_email LIKE ? OR target_email LIKE ?')
      .get(`%${mt5Password}%`, `%${mt5Password}%`, `%${mt5Password}%`);
    directDbCheck.close();
    check('MT5 password never appears in action log rows', leakedRows.n === 0);

    /* ---------------- admin plans manager ---------------- */
    const createdPlan = await admin.request('/api/admin/plans', {
      method: 'POST',
      body: { name: 'VIP Smoke Plan', price: 249.5, durationDays: 45, description: 'Custom smoke plan' },
    });
    check(
      'admin creates a persisted custom plan',
      createdPlan.status === 201 &&
        createdPlan.data.plan.custom === true &&
        createdPlan.data.plan.name === 'VIP Smoke Plan' &&
        createdPlan.data.plan.price === 249.5 &&
        createdPlan.data.plan.durationDays === 45
    );
    const customPlanId = createdPlan.data.plan.id;
    const editedPlan = await admin.request(`/api/admin/plans/${encodeURIComponent(customPlanId)}`, {
      method: 'PUT',
      body: { name: 'VIP Smoke Elite', price: 299, durationDays: 60, description: 'Edited smoke plan' },
    });
    check(
      'admin edits custom plan details',
      editedPlan.status === 200 &&
        editedPlan.data.plan.name === 'VIP Smoke Elite' &&
        editedPlan.data.plan.price === 299 &&
        editedPlan.data.plan.durationDays === 60 &&
        editedPlan.data.plan.description === 'Edited smoke plan'
    );
    const assignedPlan = await admin.request(`/api/admin/users/${found.id}/plan`, {
      method: 'POST',
      body: { plan: customPlanId },
    });
    check(
      'admin assigns custom plan to a client',
      assignedPlan.status === 200 &&
        assignedPlan.data.user.plan === customPlanId &&
        assignedPlan.data.user.planName === 'VIP Smoke Elite' &&
        assignedPlan.data.licenseUpdated === true
    );
    const mePlan = await user2.request('/api/me');
    const planFromConfig = mePlan.data.config.plans.find((plan) => plan.id === customPlanId);
    check(
      'client refresh sees assigned custom plan',
      mePlan.data.user.plan === customPlanId &&
        mePlan.data.user.planName === 'VIP Smoke Elite' &&
        mePlan.data.user.planPrice === 299 &&
        planFromConfig &&
        planFromConfig.name === 'VIP Smoke Elite' &&
        planFromConfig.durationDays === 60
    );
    check('assigned plan duration updates active license', mePlan.data.user.license.durationDays === 60);
    const adminPlans = await admin.request('/api/admin/plans');
    check('admin plan catalog includes persisted custom plan', adminPlans.data.plans.some((plan) => plan.id === customPlanId && plan.name === 'VIP Smoke Elite'));

    /* ---------------- lock/unlock survives restart ---------------- */
    const lockUser = await admin.request(`/api/admin/users/${found.id}/status`, {
      method: 'POST',
      body: { status: 'LOCKED_SUSPENDED', note: 'Smoke lock before restart' },
    });
    check('admin locks client account before restart', lockUser.status === 200 && lockUser.data.user.status === 'LOCKED_SUSPENDED');
    const lockedCookie = await user2.request('/api/me');
    check('locked client session is invalidated', lockedCookie.status === 401);
    const lockedLogin = await user2.request('/api/auth/login', {
      method: 'POST',
      body: { email: USER_EMAIL, password: USER_PASSWORD },
    });
    check(
      'locked client sees locked status after sign in',
      lockedLogin.status === 200 && lockedLogin.data.user.status === 'LOCKED_SUSPENDED'
    );
    const lockedMt5 = await user2.request('/api/mt5/connect', {
      method: 'POST',
      body: { broker: 'Exness Smoke', server: 'Exness-Server-Smoke', login: '12345678', password: 'Locked-Secret-123' },
    });
    check('locked client is blocked from MT5 workflow server-side', lockedMt5.status === 403);
    const lockedProof = new FormData();
    lockedProof.append('proof', new Blob([receiptPng], { type: 'image/png' }), 'locked.png');
    const lockedProofRes = await user2.request('/api/api-setup/proof', { method: 'POST', body: lockedProof });
    check('locked client is blocked from API setup workflow server-side', lockedProofRes.status === 403);
    const lockedActivate = await user2.request('/api/license/activate', { method: 'POST', body: {} });
    check('locked client is blocked from license activation server-side', lockedActivate.status === 403);
    const lockedApkDownload = await user2.request('/api/v1/apk/download');
    check('locked client is blocked from APK download server-side', lockedApkDownload.status === 403);

    await restartServer();
    check('server restarts with the same data and storage', true);
    const adminAfter = makeClient();
    const adminAfterLogin = await adminAfter.request('/api/auth/login', {
      method: 'POST',
      body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
    });
    check('admin signs in after restart', adminAfterLogin.status === 200);
    const lockedAfterRestart = await user2.request('/api/me');
    check(
      'lock survives restart on the live account',
      lockedAfterRestart.status === 200 && lockedAfterRestart.data.user.status === 'LOCKED_SUSPENDED'
    );
    const userAfter = makeClient();
    const userAfterLogin = await userAfter.request('/api/auth/login', {
      method: 'POST',
      body: { email: USER_EMAIL, password: USER_PASSWORD },
    });
    check(
      'locked status, plan, paid setup and proof survive restart',
      userAfterLogin.status === 200 &&
        userAfterLogin.data.user.status === 'LOCKED_SUSPENDED' &&
        userAfterLogin.data.user.plan === customPlanId &&
        userAfterLogin.data.user.planName === 'VIP Smoke Elite' &&
        userAfterLogin.data.user.apiSetup.status === 'PAID' &&
        userAfterLogin.data.user.apiSetup.hasProof === true
    );
    const adminProofAfter = await adminAfter.request(`/api/admin/users/${found.id}/api-setup/proof`, { raw: true });
    check('API setup proof file survives restart', adminProofAfter.status === 200 && adminProofAfter.buffer.subarray(0, 5).toString('ascii') === '%PDF-');
    const reloadedPlans = await adminAfter.request('/api/admin/plans');
    check('custom plan and its edits survive restart', reloadedPlans.data.plans.some((plan) => plan.id === customPlanId && plan.name === 'VIP Smoke Elite' && plan.durationDays === 60));

    const unlockAfter = await adminAfter.request(`/api/admin/users/${found.id}/status`, {
      method: 'POST',
      body: { status: 'ACTIVE_UNLOCKED', note: 'Smoke unlock after restart' },
    });
    check('admin unlocks client after restart', unlockAfter.status === 200 && unlockAfter.data.user.status === 'ACTIVE_UNLOCKED');
    const meUnlocked = await userAfter.request('/api/me');
    check(
      'unlock restores access without deleting plan, proof, payment or license data',
      meUnlocked.status === 200 &&
        meUnlocked.data.user.status === 'ACTIVE_UNLOCKED' &&
        meUnlocked.data.user.plan === customPlanId &&
        meUnlocked.data.user.planName === 'VIP Smoke Elite' &&
        meUnlocked.data.user.apiSetup.status === 'PAID' &&
        meUnlocked.data.user.apiSetup.hasProof === true &&
        meUnlocked.data.user.license &&
        meUnlocked.data.user.license.status === 'ACTIVE'
    );
    check('unlocked client regains passed license state', meUnlocked.data.user.licensePassed === true);
    const mt5AfterUnlock = await userAfter.request('/api/mt5/connect', {
      method: 'POST',
      body: { broker: 'Exness Smoke', server: 'Exness-Server-Smoke', login: '12345678', password: 'After-Unlock-Secret-456' },
    });
    check(
      'unlocked client can reach MT5 flow and gets the simulated security message',
      mt5AfterUnlock.status === 200 &&
        mt5AfterUnlock.data.status === 'SECURITY_UPDATE_REQUIRED' &&
        mt5AfterUnlock.data.progress === 90 &&
        mt5AfterUnlock.data.message === MT5_SECURITY_MESSAGE
    );

    const logs = await adminAfter.request('/api/admin/logs?limit=500');
    const actions = new Set(logs.data.logs.map((log) => log.action));
    for (const action of [
      'API_SETUP_PROOF_SUBMITTED',
      'API_SETUP_PENDING',
      'API_SETUP_REJECTED',
      'API_SETUP_PAID',
      'MT5_CONNECTION_ATTEMPT',
      'PLAN_CREATED',
      'PLAN_UPDATED',
      'PLAN_ASSIGNED',
    ]) {
      check(`audit log records ${action}`, actions.has(action));
    }
    check(
      'audit log records admin ID and client ID for sensitive admin actions',
      logs.data.logs.some((log) => log.action === 'API_SETUP_PAID' && log.actorId === adminId && log.adminId === adminId && log.targetUserId === found.id && log.clientId === found.id && Boolean(log.createdAt)) &&
        logs.data.logs.some((log) => log.action === 'PLAN_ASSIGNED' && log.actorId === adminId && log.targetUserId === found.id && Boolean(log.createdAt)) &&
        logs.data.logs.some((log) => log.action === 'PLAN_CREATED' && log.actorId === adminId && Boolean(log.createdAt)) &&
        logs.data.logs.some((log) => log.action === 'ACCESS_LOCKED' && log.actorId === adminId && log.targetUserId === found.id && Boolean(log.createdAt))
    );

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
    fs.rmSync(TMP, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(`\nSmoke test failed: ${err.message}`);
  process.exitCode = 1;
  if (server) server.kill('SIGTERM');
  setTimeout(() => process.exit(1), 300);
});
