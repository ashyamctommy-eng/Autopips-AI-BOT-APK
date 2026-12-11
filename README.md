# AUTO PIPS AI BOT — Subscriber, License & APK Portal

A complete full-stack subscriber portal for **AUTO PIPS AI BOT (Scalping Edition)**. It combines a
mobile-first subscriber dashboard, an administrator command center, a cryptographic license engine,
gated `.apk` distribution, and the `POST /api/v1/license/verify` endpoint used by the Android app.

Built with Node.js + Express + SQLite, with no front-end build step.

---

## What is included

- **Subscriber portal** — email/password registration, dynamic payment status banner, plan selection,
  USDT/bank payment instructions, payment-proof upload, one-tap license key copy, self-activation,
  device binding information, device reset requests, and the private APK download.
- **Admin command center** — KPI cards, searchable subscriber table, one-click unlock/lock/mark-pending,
  license generation (single, assigned, and bulk), force activation, HWID reset, license revocation,
  APK upload/version management, download logs and a complete audit trail.
- **License engine** — keys in the `APIPS-XXXX-XXXX-XXXX` format, HMAC lookup, AES-256-GCM encrypted
  display copy, automatic expiry, first-login device binding, and device mismatch protection.
- **Android API** — `POST /api/v1/license/verify` for app launch and the 15-minute trading heartbeat.
- **Private APK storage** — no static APK path; downloads stream only through an authenticated,
  status-gated route and every download is logged.

---

## Run it locally

### Requirements

- Node.js **24** (Node 22.5+ has `node:sqlite`; Node 24 is recommended)
- npm 10+
- Linux, macOS or Windows

### Setup

```bash
git clone https://github.com/ashyamctommy-eng/Autopips-AI-BOT-APK.git
cd Autopips-AI-BOT-APK
npm install
cp .env.example .env
```

Edit `.env` and set at minimum:

```dotenv
APP_SECRET=<64 random characters>
ADMIN_EMAIL=admin@autopips.ai
ADMIN_PASSWORD=<your strong admin password>
WALLET_USDT_TRC20=<your wallet>
WALLET_USDT_ERC20=<your wallet>
```

Generate a secret with:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

Start the server:

```bash
npm start
```

Open:

- Subscriber portal — <http://localhost:3000/>
- Admin command center — <http://localhost:3000/admin>

### Admin credentials

There is **no default administrator password committed to this repository**.

- The admin email is the value of `ADMIN_EMAIL` (default `admin@autopips.ai`).
- The admin password is the value of `ADMIN_PASSWORD` from `.env`.
- If `ADMIN_PASSWORD` is omitted in development, the first run generates a random password and writes
  it to `data/admin-credentials.txt` (mode `0600`, git-ignored). Read it with:

```bash
cat data/admin-credentials.txt
```

In production, `ADMIN_PASSWORD` and `APP_SECRET` are required; the server refuses to start without
them when `NODE_ENV=production`.

### First run

The database and private storage are created automatically. A demo placeholder APK named
`v2.5.0` is seeded so the gated download flow can be tested immediately. **It is not an installable
Android build.** Replace it from **Admin → APK manager** with your real APK.

No subscriber accounts are seeded.

---

## Subscriber flow

1. Register with email and password. The account starts as `PENDING_PAYMENT`; license and APK panels
   are locked and no license key is sent to the browser.
2. Select a plan, send payment to the configured wallet, then submit the transaction hash and a
   receipt screenshot. Status moves to `UNDER_REVIEW`.
3. An administrator reviews the receipt and clicks **Unlock**. The account becomes
   `ACTIVE_UNLOCKED`; a license is issued automatically if the subscriber does not already have one.
4. The subscriber copies the key, clicks **Activate License Now** (optional), and downloads the APK.
   The first Android login can bind the device if the portal activation left it unbound.
5. The Android app calls the verification endpoint at launch and every 15 minutes.

Statuses:

| Status | Portal behavior |
| --- | --- |
| `PENDING_PAYMENT` | Payment form visible; license and APK locked |
| `UNDER_REVIEW` | Review card visible; license and APK locked |
| `ACTIVE_UNLOCKED` | License vault and APK download unlocked |
| `LOCKED_SUSPENDED` | License and APK locked immediately; Android verification fails |

---

## Android verification API

### `POST /api/v1/license/verify`

Public JSON endpoint (rate-limited). No portal session is required; the license key and device HWID
are the credentials.

Request:

```json
{
  "license_key": "APIPS-XXXX-XXXX-XXXX",
  "device_hwid": "android_unique_id"
}
```

Valid response:

```json
{
  "valid": true,
  "status": "ACTIVE",
  "expires_at": "2026-12-31T23:59:59.000Z",
  "activated_at": "2026-09-01T10:00:00.000Z",
  "duration_days": 90,
  "message": "License verified. Scalping engine unlocked."
}
```

`expires_at` is `null` for lifetime licenses; the Android client should treat `null` as no expiry.

Denied response (anything invalid, unpaid, locked, revoked, expired or a device mismatch):

```json
{
  "valid": false,
  "status": "LOCKED",
  "reason": "DEVICE_MISMATCH",
  "message": "Access denied. This license is bound to another device. Request a device reset from the portal."
}
```

`reason` values include `INVALID_KEY`, `ACCOUNT_PENDING_PAYMENT`, `ACCOUNT_UNDER_REVIEW`,
`ACCOUNT_LOCKED_SUSPENDED`, `REVOKED`, `EXPIRED`, and `DEVICE_MISMATCH`. Any `valid: false` response
should trigger the app's lock screen.

### `GET /api/v1/apk/download`

Requires a valid portal session cookie and `status === "ACTIVE_UNLOCKED"`. Streams the active APK from
private storage with `Content-Type: application/vnd.android.package-archive`; writes a download log
row. Anonymous or unpaid requests receive JSON errors and no file.

---

## Admin operations

- **Unlock access** — approves payment and sets `ACTIVE_UNLOCKED`; issues a license automatically if
  none exists.
- **Lock out** — sets `LOCKED_SUSPENDED`. Portal downloads stop and Android verification returns
  `valid: false` immediately, without deleting the license record.
- **Mark pending** — returns the account to `PENDING_PAYMENT`.
- **License vault** — generate for a subscriber or in bulk, force activate, reset device HWID,
  revoke/kill a key, assign a standalone key, and search/filter keys.
- **APK manager** — upload/replace builds, edit version tags and release notes, publish a build as
  active, and inspect download logs.
- **Activity log** — every unlock, lock, payment submission, license generation/activation/revocation,
  device reset, APK upload and download is timestamped.

---

## Security model

- **License keys are never stored in plaintext.** Each key has:
  - an HMAC-SHA256 `key_hash` for constant-time lookup and verification;
  - an AES-256-GCM `key_enc` vault copy, decrypted only server-side for the owning subscriber or an
    administrator;
  - `key_last4` for masked display.
- **Sessions** are random 256-bit tokens. Only a SHA-256 hash is stored in SQLite. Cookies are
  `HttpOnly`, `SameSite=Lax`, and `Secure` when `NODE_ENV=production`.
- **Secrets** come from environment variables. In development, a random `APP_SECRET` is generated once
  into `data/.app-secret`; production refuses to boot without `APP_SECRET` and `ADMIN_PASSWORD`.
- **APK files** live outside the static directory. There is no public URL; the download route checks
  the live session and account status.
- **Payment receipts** are stored privately and served only to administrators.
- **CSRF**: state-changing `/api` requests with a browser `Origin` header must be same-origin.
- **Rate limits**: login, registration and license verification are limited per IP.
- **Headers**: CSP, `X-Frame-Options: DENY`, `nosniff`, no-referrer, and API `Cache-Control: no-store`.
- **Audit log** records status changes with actor, target, details and ISO timestamp. Full keys are
  not written to logs.

`.gitignore` excludes `node_modules/`, `data/`, `storage/apk/*`, `storage/receipts/*`, `.env`,
`*.apk` and logs. Never commit the database, receipts, uploaded builds or `.env`.

---

## Project structure

```text
server.js               Express app, auth, payment, license, APK and admin routes
src/config.js           Env loading, plans, wallets, generated local secrets
src/db.js               SQLite schema, seed, queries and audit logging
src/crypto.js           Key generation, HMAC lookup, AES-GCM vault copy
src/demo-apk.js         Generates the local-only placeholder APK (not committed)
public/                 Mobile-first portal, admin console, design system and JS
scripts/smoke-test.js   End-to-end test (66 assertions)
data/                   Runtime SQLite DB and local credentials (git-ignored)
storage/apk/            Private APK storage (git-ignored)
storage/receipts/       Private payment receipts (git-ignored)
```

---

## Test

```bash
npm test
```

The smoke test boots an isolated server with temporary data/storage and covers registration, payment
submission, admin receipt access, unlock, auto-issued license, portal activation, Android verification,
device mismatch, device reset, APK download, APK upload/edit, account lock, license revocation, expiry
and one-click renewal, bulk key generation and the audit log. It prints `All 66 checks passed.` on success.

---

## Production notes

- Put the app behind HTTPS (Caddy, Nginx or a PaaS) and set `NODE_ENV=production`.
- Set `TRUST_PROXY=1` only when a trusted reverse proxy terminates TLS, so per-IP rate limits see the real client address.
- Set `APP_SECRET`, `ADMIN_PASSWORD`, wallet addresses and support email in the environment.
- Persist `data/` and `storage/` on a durable volume and back them up. Losing `data/.app-secret`
  makes existing encrypted license keys unreadable.
- Replace the demo APK from the admin APK manager.
- The built-in rate limiter is in-memory and per process; use a shared limiter (Redis) if you run
  multiple instances.
- Add email verification/password reset and object-storage-backed uploads if your subscriber volume
  requires them. The current build is a single-server deployment.

---

## API surface (summary)

| Method | Route | Auth | Purpose |
| --- | --- | --- | --- |
| POST | `/api/auth/register` | public | Create subscriber account |
| POST | `/api/auth/login` | public | Session login |
| POST | `/api/auth/logout` | session | Destroy session |
| GET | `/api/me` | session | Current user, license, APK metadata, config |
| POST | `/api/payment/submit` | session | Plan, method, tx hash, receipt upload |
| POST | `/api/license/activate` | session | Portal self-activation |
| POST | `/api/license/device-reset-request` | session | Ask admin to clear HWID |
| GET | `/api/apk/latest` | session | Active build metadata |
| GET | `/api/v1/apk/download` | session | Gated APK stream |
| POST | `/api/v1/license/verify` | key + HWID | Android verification |
| GET | `/api/admin/stats` | admin | KPI counters |
| GET | `/api/admin/users` | admin | Search/filter subscribers |
| POST | `/api/admin/users/:id/status` | admin | Unlock / lock / mark pending |
| GET | `/api/admin/users/:id/receipt` | admin | Private receipt viewer |
| POST | `/api/admin/users/:id/reset-device` | admin | Clear HWID |
| GET | `/api/admin/licenses` | admin | License vault |
| POST | `/api/admin/licenses/generate` | admin | Single/assigned/bulk keys |
| POST | `/api/admin/licenses/:id/activate` | admin | Force activate |
| POST | `/api/admin/licenses/:id/reset-hwid` | admin | Clear HWID |
| POST | `/api/admin/licenses/:id/revoke` | admin | Kill key |
| POST | `/api/admin/licenses/:id/assign` | admin | Assign standalone key |
| GET/POST | `/api/admin/apk` | admin | List/upload builds |
| PATCH | `/api/admin/apk/:id` | admin | Edit version, notes, publish |
| GET | `/api/admin/downloads` | admin | Download log |
| GET | `/api/admin/logs` | admin | Audit trail |

---

AUTO PIPS AI BOT · Scalping Edition · v2.5.0
