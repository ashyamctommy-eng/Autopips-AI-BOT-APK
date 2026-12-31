# AUTO PIPS AI BOT

### Subscriber portal · license engine · private APK distribution

[![Node.js](https://img.shields.io/badge/Node.js-24-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Express](https://img.shields.io/badge/Express-4-000000?logo=express&logoColor=white)](https://expressjs.com/)
[![SQLite](https://img.shields.io/badge/SQLite-embedded-003B57?logo=sqlite&logoColor=white)](https://sqlite.org/)
[![Tests](https://img.shields.io/badge/tests-164%20passing-10B981)](#test)
[![License](https://img.shields.io/badge/license-Proprietary-2563EB)](#license)

A complete full-stack portal for **AUTO PIPS AI BOT (Scalping Edition)**: a mobile-first subscriber dashboard, an administrator command center, a cryptographic license activation engine, gated `.apk` distribution, and the `POST /api/v1/license/verify` endpoint used by the Android app on launch and every 15 minutes while trading.

The application is built with **Node.js 24 + Express + SQLite**, ships with no front-end build step, and includes a production Docker image. The deployment path in this repository is **Railway on the $5 trial for month one**, followed by a documented move to a **VPS with Caddy and systemd**.

> **Trial credit is temporary.** Railway's $5 trial credit is not a permanent hosting plan. When it runs out, the service can stop until you add a payment method or move to the VPS. Do not wait until the last day to migrate. Keep the Railway volume intact until the VPS has been running cleanly for a few days.

---

## Contents

- [Overview](#overview)
- [What it costs](#what-it-costs)
- [Screenshots](#screenshots)
- [Architecture](#architecture)
- [Status model](#status-model)
- [Subscriber flow](#subscriber-flow)
- [Admin command center](#admin-command-center)
- [Manual payments](#manual-payments)
- [Android verification API](#android-verification-api)
- [Security model](#security-model)
- [Run it locally](#run-it-locally)
- [Deploy to Railway](#deploy-to-railway)
- [Environment variables](#environment-variables)
- [VPS one-command installer](#vps-one-command-installer)
- [Moving to a VPS after the trial](#moving-to-a-vps-after-the-trial)
- [Test](#test)
- [Project structure](#project-structure)
- [API surface](#api-surface)
- [Troubleshooting](#troubleshooting)
- [License](#license)

---

## Overview

| Capability | What it does |
| --- | --- |
| **Subscriber portal** | Email/password registration, two-tier pricing, manual entry payment, device activation card, license key reveal, self-activation, device binding, reset requests, a staged APK download with a 95% pause, and a license-gated API Setup fee with MT5 connection form |
| **Admin command center** | KPI cards, subscriber stage table, payment and API setup review queues, gate controls, persisted plans manager with per-client assignment, client lock/unlock, message editor, custom status labels, license vault, APK manager, download logs and audit trail |
| **License engine** | `APIPS-XXXX-XXXX-XXXX` keys, HMAC lookup, AES-256-GCM encrypted vault copy, expiry, first-login binding, and device mismatch protection |
| **Android gateway** | Public JSON verification endpoint with account, expiry, revocation, and HWID checks |
| **Private distribution** | APK files live outside the static web root; the download route returns 403 until Stage 2 is cleared, so no APK bytes are served at 95% |
| **Deployment** | Railway-ready Dockerfile, `/data` volume convention, health checks, one-command VPS installer, and a manual Caddy/systemd runbook |

---

## What it costs

The software and installer are free to run. The hosting is not.

| Item | Typical cost | Notes |
| --- | --- | --- |
| Railway trial | **$5 credit, temporary** | Enough for a small service and volume for a short trial, but it is not a permanent free plan. |
| Small VPS | **$4–10 / month** | 1 vCPU, 1 GB RAM, 10 GB SSD is enough for this SQLite-backed portal. |
| Domain | **$10–15 / year** | Optional. `--domain none` uses a free `<public-ip>.sslip.io` hostname with real Let's Encrypt HTTPS. |
| TLS certificate | **Free** | Caddy obtains and renews Let's Encrypt certificates automatically. |
| ntfy | **Free** | Self-hosted on the VPS; optional `--with-ntfy` flag. |
| Payment rails | Your provider's fees | USDT network fees or optional bank fees are separate. |

> **In plain terms:** Railway gets you online for month one with the trial credit. After that, a $5–10/month VPS is the cheaper long-term home. The installer automates the VPS setup; you only need a server, a DNS record if you want a custom domain, and the one command.

Entry and security upgrade prices are business pricing, not hosting costs. Set them in **Admin → Settings**; the subscriber panel always shows both the entry price and the security upgrade price before payment.

---

## Screenshots

These are portal previews from the Scalping Edition build, using test data and a clearly marked demo wallet. The seeded APK is a placeholder and has no in-app UI, so no APK screens are shown.

<p align="center">
  <img src="docs/screenshots/payment-banner-mobile.png" alt="Manual payment status banner above the Device Activation card" width="240">
  <img src="docs/screenshots/activation-card-mobile.png" alt="Device Activation Required card on a 412px mobile viewport" width="240">
  <img src="docs/screenshots/apk-stage2-mobile.png" alt="Stage 2 security upgrade panel opened under the status banner" width="240">
</p>

<p align="center"><em>Subscriber portal at 412px mobile width: manual payment banner, Device Activation card, and the Stage 2 security upgrade panel with the 95% gate.</em></p>

![Admin command center at 1440px desktop width](docs/screenshots/admin-command-center.png)

<p align="center"><em>Admin command center at 1440px desktop width: KPI cards, subscriber stage column, payment tabs and step controls.</em></p>

![Admin settings at 1440px desktop width](docs/screenshots/admin-settings.png)

<p align="center"><em>Admin settings: entry prices, security upgrade price, currency, wallets, subscriber messages and custom status labels.</em></p>

---

## Architecture

```mermaid
flowchart LR
    subgraph Clients
        S[Subscriber browser]
        A[Admin browser]
        X[Android APK]
    end

    subgraph "Railway container / VPS"
        R[Express portal<br/>session auth + license engine]
        DB[(SQLite<br/>DATA_DIR/portal.db)]
        APK[(Private APK storage<br/>STORAGE_DIR/apk)]
        RCPT[(Private receipts<br/>STORAGE_DIR/receipts)]
    end

    S -->|HTTPS session| R
    A -->|HTTPS admin session| R
    X -->|POST /api/v1/license/verify<br/>launch + every 15 minutes| R
    X -.->|GET /api/v1/apk/download<br/>403 until Stage 2 cleared| R

    R --> DB
    R --> APK
    R --> RCPT
```

**Two tiers, one gate.** Stage 1 unlocks the license and the download panel. Stage 2 is the security upgrade. The browser simulates package preparation to 95% and pauses; the server still returns `403 STAGE2_REQUIRED` until an administrator clears Stage 2. No APK bytes are sent before that.

**One volume, one writer.** The database and all private file directories live under the same persistent mount. On Railway that mount is `/data`; on the VPS it is `/var/lib/autopips` (`data/` for SQLite, `storage/` for APKs, receipts and API setup proofs). SQLite is a single-file database, so run **one replica only**. Do not scale this service horizontally or run Railway and the VPS against separate copies of the same database at the same time.

The container entrypoint starts as root only long enough to create `/data/storage/apk`, `/data/storage/receipts`, `/data/storage/api-setup-proofs`, and fix ownership, then drops to the unprivileged `node` user before `server.js` starts.

---

## Status model

The portal has **two independent layers**: the account/Stage 1 status, and the Stage 2 security-upgrade status. Both are shown on the subscriber record.

### Stage 1 — entry payment and license

| Status | Badge | Portal behavior | License / APK |
| --- | --- | --- | --- |
| `PENDING_PAYMENT` | 🟡 Pending | Shows disclosed entry + security upgrade pricing, wallet details and the manual proof-form toggle | No key sent; both locked |
| `UNDER_REVIEW` | 🔵 Review | Manual entry proof under admin review | No key sent; both locked |
| `ACTIVE_UNLOCKED` | 🟢 Active | Entry verified by an administrator; activation card and download panel open, but APK remains gated | Key visible; activation enabled; download starts the 95% simulation |
| `LOCKED_SUSPENDED` | 🔴 Locked | Crimson lock banner with the admin message and a support link | Key hidden; download blocked; live sessions ended |

### Stage 2 — security upgrade

| Stage 2 status | Meaning | APK access |
| --- | --- | --- |
| `WAITING` | Gate is closed or not yet released | 403 `STAGE2_REQUIRED` |
| `AVAILABLE` | Gate is open; the subscriber can submit the upgrade proof | 403 `STAGE2_REQUIRED` |
| `UNDER_REVIEW` | Upgrade proof is in the admin queue | 403 `STAGE2_REQUIRED` |
| `REJECTED` | Proof rejected; resubmission allowed | 403 `STAGE2_REQUIRED` |
| `CLEARED` | Upgrade approved by admin | APK download allowed |

`currentStage` is derived automatically: `stage1` before entry approval, `stage2` after entry approval, `complete` after Stage 2 clearance.

Custom statuses are display labels with a badge colour. They do not change access; the stock account status and Stage 2 status remain the source of truth.

### API setup fee and MT5 gate

| API setup status | Meaning | MT5 connection |
| --- | --- | --- |
| `NOT_SUBMITTED` | No API setup proof submitted yet | Hidden and rejected server-side |
| `PENDING_REVIEW` | Proof uploaded (image or PDF); admin review pending | Hidden and rejected server-side |
| `REJECTED` | Admin rejected the proof, with an optional note | Hidden and rejected server-side |
| `PAID` | Admin verified the API setup fee | Form available; staged connection stops at 90% with `SECURITY_UPDATE_REQUIRED` |

API Setup only appears after the subscriber's licence verification passes (`licensePassed: true`, shown as **✅ Licence verification — Passed**). Locked accounts cannot reach the license, API Setup or MT5 endpoints even with a direct request, and receive a clear locked-account message. All API setup payment proofs require administrator review; nothing is auto-confirmed, and a second upload while a proof is already pending is rejected to prevent duplicates.

All entry and Stage 2 payments are manual. A submitted proof moves the account to `UNDER_REVIEW`; nothing auto-activates on payment, and an administrator must approve every proof. Approving the entry proof opens the Stage 2 gate but never clears Stage 2 or serves the APK.

Default subscriber copy (all editable in **Admin → Settings**):

- **PENDING_PAYMENT:** “Incomplete Payment” — complete the entry payment, then the security upgrade, to finish setup.
- **UNDER_REVIEW:** “Payment Under Verification” — the entry proof is under review; the license and download panel unlock after approval.
- **ACTIVE_UNLOCKED:** “Access Granted — Payment Verified” — entry payment verified; Step 2 of 2 security upgrade required to finish setup.
- **LOCKED_SUSPENDED:** “Access Locked” — complete the required payment or contact support.
- **Step 2 gate:** “Step 2 of 2: security upgrade required to finish setup. The APK is released only after this payment is verified.”
- **Completion:** “Setup complete. Your license and security upgrade are active. The APK download is unlocked.”

> **No device security scan runs.** The 95% pause represents preparing the setup package and the outstanding Stage 2 payment. The default copy never claims that a scan detected a problem.

---

## Subscriber flow

1. **Register** with email and password. The account starts as `PENDING_PAYMENT`; no license key is returned to the browser.
2. **See the full cost before paying.** The payment panel shows the selected entry plan price, the security upgrade price, and the total for full setup.
3. **Pay Stage 1 manually.** Send the entry amount to the configured USDT or optional bank destination, then open the banner action and submit the transaction reference and receipt. The proof enters the Stage 1 review queue.
4. **Entry approved.** The account becomes `ACTIVE_UNLOCKED`, the license key and download panel appear, and the Stage 2 gate opens. No APK is available yet.
5. **Click download.** The progress bar runs smoothly to **95%**, pauses for one second, and reveals the **Step 2 of 2** security upgrade panel with its price and payment instructions. No APK bytes are streamed.
6. **Pay Stage 2** with the configured wallet instructions and submit the reference and receipt. The proof enters the Stage 2 review queue.
7. **Admin clears Stage 2.** The APK route starts serving the file; on an open subscriber page, polling resumes the bar from 95% to 100% and downloads the APK.
8. **API Setup.** Once the licence is active and verified (**✅ Licence verification — Passed**), an **API Setup** card shows the one-time **200 USDT** setup fee (USD 200, admin-editable), the configured USDT (TRC20) wallet address and network with a copy button, any additional payment options, and a Contact Admin link. The subscriber uploads an image or PDF proof plus an optional transaction reference; status becomes **Pending Review** until an admin marks it Paid, Pending or Rejected. The proof form is hidden while review is pending.
9. **MT5 connection.** Only when the admin marks the API setup fee **Paid** does the MT5 form appear (Broker name, Server name, MT5 Login ID, masked password with show/hide). Submitting first saves the broker/credential record (the password is AES-256-GCM encrypted at rest and never logged, echoed or printed in the browser console), then runs the staged progress bar to **90%**, where it stops with `SECURITY_UPDATE_REQUIRED` and the controlled message: “Connection could not be completed at 90%. A security update is required for this account. Your account has not yet been updated with the required security package. Please contact the admin to complete the security fee and update your account, then retry.” Retrying while the requirement remains uncleared follows the same 90% flow.
10. **Heartbeat.** The Android app calls `POST /api/v1/license/verify` at launch and every 15 minutes. The response includes `stage2_cleared` for diagnostics.

---

## Admin command center

- **KPI cards:** total subscribers, active and unlocked, pending payment (including under review), locked out, and active licenses.
- **Subscriber table:** search by email, plan, transaction hash, license key or custom label; see **Stage 1 / Stage 2 / Complete**, entry proof, license state and device count.
- **Access actions:** **Unlock**, **Lock out**, **Mark pending**, **Plan** assignment, **API setup** review, and **Label**. The subscriber table shows each client's current lock status. Locking ends live browser sessions and cuts off license, API Setup, MT5 and APK access server-side; unlocking restores access without deleting plan, proof, payment or license data. Sensitive admin actions record the admin ID, client ID, action and timestamp in the audit trail.
- **Step 2 controls:** open or close the gate, approve the security upgrade, reject a proof, and view the Stage 2 receipt.
- **Payment queues:** separate Stage 1 entry proofs, Stage 2 security upgrade proofs, and an API setup payment queue with private image/PDF proof viewer and Paid / Pending / Rejected decisions (optional note, all logged).
- **Plans manager:** create custom plans, edit name/price/durationDays/description for built-in or custom plans, and assign a plan to an individual client. Plan changes persist and update an unactivated or active license duration.
- **Plans & charges:** edit each entry plan price and description, the security upgrade name/price/description, API setup title/fee/message/extra payment options, contact email, currency and wallet addresses.
- **Subscriber messages:** edit the pending, review, active and locked banner copy, the Step 2 gate copy and the completion copy.
- **Status labels:** stock statuses plus custom labels with a badge colour, assignable from the subscriber table with one click.
- **License vault:** generate and assign keys, bulk-generate, force activate, reset HWID, revoke, and assign standalone keys.
- **APK manager:** upload builds, edit versions and notes, publish an active build, and review downloads.
- **Activity log:** every stage change, gate toggle, stage 2 decision, payment, license, APK and settings event is timestamped.

---

## Manual payments

Unlocking is **manual only**. There is no card processor and no automatic activation on payment. The subscriber picks a plan, sees the disclosed entry price, security upgrade price and wallet details, sends the amount, then submits the transaction reference and receipt. An administrator reviews the proof in **Payments** and approves it. Every proof requires admin approval.

### Entry payment flow

1. A pending subscriber opens the amber payment banner. Its action expands the manual proof form inline under the banner.
2. The form shows the plan selector, entry price, security upgrade price, total for full setup, and the configured wallet instructions.
3. The subscriber sends the amount, enters the transaction ID or hash and uploads the receipt screenshot.
4. The account moves to `UNDER_REVIEW`. The blue banner shows the review message.
5. An administrator approves the proof in **Admin → Payments → Stage 1 queue**. The account becomes `ACTIVE_UNLOCKED`, a license is issued if needed, and the Stage 2 gate opens.

### Stage 2 flow

1. The amber “STEP 2 OF 2” banner shows the admin-configured gate message and the security upgrade amount.
2. Its action opens the Stage 2 payment panel inline under the banner with the same manual wallet instructions.
3. The subscriber submits the Stage 2 reference and receipt; the proof enters **Stage 2 queue**.
4. An administrator approves it. The APK download unlocks and the progress reaches 100%.

### API setup fee flow

1. After the licence verification passes and the license is active, the **API Setup** card appears with the exact message “An API setup fee is required before connecting your MT5 account to your broker.”, the one-time **200 USDT** amount (USD 200), and the configured USDT (TRC20) wallet address and network with a copy button.
2. The subscriber sends the fee, optionally enters a transaction reference, and uploads an image (PNG/JPG/WEBP/GIF) or PDF proof up to 6 MB. Files are validated by MIME type, size and file signature, stored with random names in `storage/api-setup-proofs/`, and served only to the owner or an administrator. Only one proof can be pending at a time; a duplicate submission while pending returns `409 API_SETUP_UNDER_REVIEW`.
3. Submitting sets the status to **Pending Review**; the portal never claims an automatic blockchain or payment confirmation, and the proof form is hidden until the admin rejects it or marks it Paid.
4. An administrator reviews the proof in **Admin → Payments → API setup payment queue** and marks it **Paid**, **Pending** or **Rejected** (optional note), all recorded in `action_logs` with the admin ID, client ID, action and timestamp.
5. Only **Paid** unlocks the MT5 connection form. On submission the broker/credential record is saved first (password encrypted at rest with `APP_SECRET`), then the staged connection progress runs to **90%** and stops with `SECURITY_UPDATE_REQUIRED` and the controlled security-update message. The mock connector in `src/mt5-connector.js` never contacts a broker; the security fee is a separate checkpoint and is not covered by the USD 200 API setup fee.

### Payment settings

Entry prices, the security upgrade price, API setup title/fee/message/extra options, contact email, currency, descriptions and wallet addresses are edited in **Admin → Settings**. The banner and proof form use those values immediately. `BANK_INSTRUCTIONS` is optional: when set, bank transfer appears as a manual method in the proof form; when empty, it is hidden entirely.

---

## Android verification API

### `POST /api/v1/license/verify`

Public JSON endpoint, rate-limited per IP. No portal session is required; the license key and device HWID are the credentials.

**Request**

```http
POST /api/v1/license/verify
Content-Type: application/json
```

```json
{
  "license_key": "APIPS-XXXX-XXXX-XXXX",
  "device_hwid": "android_unique_id"
}
```

**Valid response**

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

`expires_at` is `null` for lifetime licenses. The Android client should treat `null` as no expiry.

**Denied response**

```json
{
  "valid": false,
  "status": "LOCKED",
  "reason": "DEVICE_MISMATCH",
  "message": "Access denied. This license is bound to another device. Request a device reset from the portal."
}
```

`reason` values include `INVALID_KEY`, `ACCOUNT_PENDING_PAYMENT`, `ACCOUNT_UNDER_REVIEW`, `ACCOUNT_LOCKED_SUSPENDED`, `REVOKED`, `EXPIRED`, and `DEVICE_MISMATCH`. Any `valid: false` response should trigger the app's lock screen.

### `GET /api/v1/apk/download`

Requires a valid portal session cookie, `status === "ACTIVE_UNLOCKED"`, and `stage2_status === "CLEARED"`. Before Stage 2 clearance it returns `403`:

```json
{"error":"STAGE2_REQUIRED","message":"Step 2 of 2: security upgrade required to finish setup. The APK is released after stage 2 is verified."}
```

Only after clearance does it stream the active APK from private storage with `Content-Type: application/vnd.android.package-archive` and write a download log row. Anonymous, unpaid, locked, revoked, expired, or Stage-2-pending requests receive JSON errors and no file bytes.

---

## Security model

- **License keys are never stored in plaintext.** Each key has:
  - an HMAC-SHA256 `key_hash` for constant-time lookup and verification;
  - an AES-256-GCM `key_enc` vault copy, decrypted only server-side for the owning subscriber or an administrator;
  - `key_last4` for masked display.
- **Sessions** are random 256-bit tokens. Only a SHA-256 hash is stored in SQLite. Cookies are `HttpOnly`, `SameSite=Lax`, and `Secure` when `NODE_ENV=production`.
- **Secrets** come from environment variables. In development, a random `APP_SECRET` is generated once into `data/.app-secret`; production refuses to boot without `APP_SECRET` and `ADMIN_PASSWORD`. Placeholder values copied from `.env.example` are rejected.
- **APK files** live outside the static directory. There is no public URL; the download route checks the live session, account status, license state, and Stage 2 clearance. It returns `403 STAGE2_REQUIRED` before Stage 2; the 95% progress pause is presentation only and never proxies file bytes.
- **Stage 2 is server-enforced.** Admin approve/reject routes update the stage; the browser cannot clear the gate by calling the download endpoint or editing JavaScript.
- **Payment receipts** are stored privately and served only to administrators.
- **CSRF:** state-changing `/api` requests with a browser `Origin` header must be same-origin.
- **Rate limits:** login, registration, and license verification are limited per IP.
- **Headers:** CSP, `X-Frame-Options: DENY`, `nosniff`, no-referrer, HSTS in production, and API `Cache-Control: no-store`.
- **Audit log** records status changes with actor, target, details, and ISO timestamp. Full keys are not written to logs.
- **Volume permissions:** the Docker entrypoint fixes `/data` ownership and drops to the non-root `node` user. Railway mounts volumes as root; this pattern is intentional.

> **Never commit secrets or runtime data.** `.gitignore` excludes `node_modules/`, `data/`, `storage/apk/*`, `storage/receipts/*`, `.env`, `*.apk`, `*.db`, `.preview/`, `deliverables/`, and logs. The repository never contains a default admin password.

---

## Run it locally

### Requirements

- **Node.js 24** (required; `node:sqlite` is used)
- npm 10+
- Linux, macOS, or Windows
- Docker only if you want to test the production image

### Setup

```bash
git clone https://github.com/ashyamctommy-eng/Autopips-AI-BOT-APK.git
cd Autopips-AI-BOT-APK
npm install
cp .env.example .env
```

Edit `.env` and set at least:

```dotenv
APP_SECRET=<64 random characters>
ADMIN_EMAIL=<admin email>
ADMIN_PASSWORD=<strong admin password>
# Manual fallback wallets (optional)
WALLET_USDT_TRC20=<your TRC20 wallet>
WALLET_USDT_ERC20=<your ERC20 wallet>
```

Generate a secret with:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

Start the portal:

```bash
npm start
```

Open:

- Subscriber portal: <http://localhost:3000/>
- Admin command center: <http://localhost:3000/admin>

On first login, open **Admin → Settings** to review the entry plan prices, security upgrade price, currency, wallets and subscriber copy. The code defaults are the Starter/Pro/Lifetime entries plus a **$49** security upgrade.

### Admin credentials

There is **no default administrator password committed to this repository**.

- The admin email is `ADMIN_EMAIL` (default `admin@autopips.ai`).
- The admin password is `ADMIN_PASSWORD` from `.env`.
- If `ADMIN_PASSWORD` is omitted in development, the first run generates a random password and writes it to `data/admin-credentials.txt` (mode `0600`, git-ignored). Read it with:

```bash
cat data/admin-credentials.txt
```

In production, `APP_SECRET` and `ADMIN_PASSWORD` are required; the server refuses to start without them when `NODE_ENV=production`.

### First run

The database and private storage are created automatically. A **placeholder** APK named `v2.5.0` is seeded so the gated download flow can be tested immediately.

> **The seeded APK is not an installable Android build and has no in-app UI.** It is a small placeholder archive used to exercise the download flow. Replace it from **Admin → APK manager** with the real signed APK before giving the portal to subscribers.

No subscriber accounts are seeded.

---

## Deploy to Railway

> **Month-one plan.** Railway is a good fit for the first month because the $5 trial covers a small Node service and a volume. Treat it as a staging-to-production bridge, not a permanent free host. The trial credit is temporary and can stop the service when exhausted.

### What is in the repository

| File | Purpose |
| --- | --- |
| `Dockerfile` | Multi-stage Node 24 Alpine image, `npm ci`, non-root runtime, health check |
| `docker-entrypoint.sh` | Creates `/data` directories, fixes volume ownership, drops to `node` |
| `.dockerignore` | Keeps `.env`, data, storage, Git history, and test artifacts out of the image |
| `railway.json` | Dockerfile builder, `/api/health` health check, restart policy |

> Railway's config-as-code format is being replaced by Infrastructure as Code; existing `railway.json` files keep working for legacy services until **2027-01-01**. The Dockerfile and dashboard settings remain the durable source of truth. See [Railway config as code](https://docs.railway.com/config-as-code/reference).

### Step 1 — Create the Railway project from GitHub

1. Sign in at <https://railway.com/dashboard>.
2. Click **New Project**.
3. Choose **Deploy from GitHub repo**.
4. Select **`ashyamctommy-eng/Autopips-AI-BOT-APK`**.
5. Select branch **`main`** and confirm the deploy.
6. Railway should detect the `Dockerfile`. If it does not, open **Settings → Build** and set **Builder** to **Dockerfile**.

Wait for the first build. It will fail the first health check if required environment variables are missing; set them in Step 3, then redeploy.

### Step 2 — Add the persistent volume

1. Open the service.
2. Right-click the service or open the **Volumes** tab.
3. Click **Add Volume**.
4. Set the mount path to **`/data`**.
5. Attach it to the portal service and keep it in the same region as the service.

Railway mounts volumes as `root`. The container entrypoint starts as root, creates `/data/storage/apk` and `/data/storage/receipts`, fixes ownership, then runs `server.js` as the non-root `node` user. No `RAILWAY_RUN_UID` override is required for this image.

> **One replica only.** SQLite is a single-writer database. Do not add replicas or run a second copy against the same volume. If you later need horizontal scaling, move the data layer to Postgres and object storage first.

### Step 3 — Set environment variables

Open **Variables → Raw Editor** and paste this template, replacing every `<...>` placeholder:

```dotenv
NODE_ENV=production
APP_SECRET=<64-hex-random-string>
ADMIN_EMAIL=<admin-email>
ADMIN_PASSWORD=<strong-unique-password>
DATA_DIR=/data
STORAGE_DIR=/data/storage
TRUST_PROXY=1
SUPPORT_EMAIL=<support-email>

# Primary payment path

# Manual fallback (optional)
WALLET_USDT_TRC20=<trc20-wallet-address>
WALLET_USDT_ERC20=<erc20-wallet-address>
# BANK_INSTRUCTIONS=   # optional legacy fallback; empty hides the bank panel
# PORT is injected by Railway. Do not set it.
```

Generate `APP_SECRET` locally:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

`TRUST_PROXY=1` is important on Railway because the platform terminates TLS in front of the container. Without it, all requests appear to come from the proxy IP and per-IP rate limits become global.

See the full [environment variable table](#environment-variables) for every supported variable.

### Step 4 — Deploy and check the health endpoint

1. Open **Deployments** and select the latest deployment.
2. Watch the build and runtime logs.
3. Confirm the health check is green. The app exposes:

```bash
curl -fsS https://<your-service>.up.railway.app/api/health
```

Expected:

```json
{"ok":true,"service":"auto-pips-portal","time":"2026-12-11T12:00:00.000Z"}
```

If the deployment crashes, check that `APP_SECRET` and `ADMIN_PASSWORD` are set and that the volume is mounted at `/data`.

### Step 5 — Generate the public domain

1. Open the service.
2. Go to **Settings → Networking → Public Networking**.
3. Click **Generate Domain**.
4. Copy the `https://<service>.up.railway.app` URL.

Open the root URL and `/admin` to confirm the portal and command center load over HTTPS.

### Step 6 — First-boot checks

Run these checks once, before inviting subscribers:

```bash
export DOMAIN="https://<your-service>.up.railway.app"

curl -fsS "$DOMAIN/api/health"
curl -I "$DOMAIN/"
curl -I "$DOMAIN/admin"
```

Check the volume from the Railway shell:

```bash
railway login
railway link
railway ssh -- ls -lh /data /data/storage/apk /data/storage/receipts
```

You should see `portal.db`, the `storage` directory, and the seeded `v2.5.0` placeholder APK. Then:

1. Sign in at `/admin` with `ADMIN_EMAIL` and `ADMIN_PASSWORD`.
2. Confirm the KPI cards show **0 subscribers**, **0 active licenses**, and **0 downloads** on a fresh database.
3. Confirm the APK manager shows the seeded `v2.5.0` placeholder.
4. Register a test subscriber, open the payment banner, submit a manual proof with a transaction reference and receipt, and approve it from **Payments → Stage 1 queue**. Confirm the account unlocks and the activation card appears.
5. Open **Admin → Settings**, confirm the entry prices, security upgrade price, currency, wallets and default messages, then save. The subscriber banner and proof form must show both tier amounts and the total.
6. Click the subscriber download button and confirm the bar pauses at **95%** with the Step 2 gate. Call `/api/v1/apk/download` directly and confirm it returns `403 STAGE2_REQUIRED`.
7. Submit a Stage 2 proof, approve it from **Payments → Stage 2 queue**, and confirm the APK download now succeeds. Verify `POST /api/v1/license/verify` returns `stage2_cleared: true`.

```bash
curl -sS -X POST "$DOMAIN/api/v1/license/verify" \
  -H 'Content-Type: application/json' \
  -d '{"license_key":"APIPS-XXXX-XXXX-XXXX","device_hwid":"android-test-..."}'
```

### Step 7 — Upload the production APK

> The v2.5.0 build seeded in the repository is a **placeholder**, not the production Android app. Replace it before subscribers download anything.

1. Sign in at `/admin`.
2. Open **APK manager**.
3. Choose the signed `.apk` file.
4. Set the version tag (for example `v2.5.1`).
5. Add release notes.
6. Keep **Publish immediately** checked.
7. Click **Upload & publish build**.
8. Confirm the build shows **Active** and `Serving downloads`.
9. Log in as a verified subscriber and download the APK from the portal.

### Step 8 — Verify persistence and backups

Restart the Railway deployment from the dashboard and confirm `/api/health` returns again. Then check that the database, APK files, and receipts are still present:

```bash
railway ssh -- ls -lh /data /data/storage/apk /data/storage/receipts
```

For a manual volume backup:

```bash
railway volume files list /
railway volume files download /apips-backup.tar.gz ./apips-backup.tar.gz
```

> **Trial credit reminder:** Railway's $5 trial is temporary. When the credit is exhausted, the service may stop. Add a payment method if you want to stay, or execute the VPS migration below before the credit runs out. Keep the volume until the VPS migration is verified.

---

## Environment variables

Every runtime setting is optional in development unless marked required for production. **Secrets are marked in the Secret column; never commit real values.**

| Variable | Required | Secret | Railway example | VPS example | Purpose |
| --- | --- | --- | --- | --- | --- |
| `PORT` | No | No | *(injected)* | `3000` | HTTP port. Railway injects this; do not set it there. |
| `HOST` | No | No | `0.0.0.0` | `127.0.0.1` | Bind address. Keep the VPS bound to localhost behind Caddy. |
| `NODE_ENV` | Yes | No | `production` | `production` | Enables secure cookies, strict secret checks, and production headers. |
| `APP_SECRET` | Yes | **Yes** | `<64-hex-random-string>` | `<same-secret-as-railway>` | HMAC pepper and AES key material. Changing it makes existing license keys unreadable. |
| `ADMIN_EMAIL` | Yes | No | `<admin-email>` | `<same-admin-email>` | Administrator login. Changing it creates a second admin, not a rename. |
| `ADMIN_PASSWORD` | Yes | **Yes** | `<strong-unique-password>` | `<strong-unique-password>` | Admin password. The server syncs the hash on boot. |
| `DATA_DIR` | Yes | No | `/data` | `/var/lib/autopips/data` | SQLite database, local secret in dev, and runtime data. |
| `STORAGE_DIR` | Yes | No | `/data/storage` | `/var/lib/autopips/storage` | Parent of private `apk/` and `receipts/` directories. |
| `TRUST_PROXY` | For proxy | No | `1` | `1` | Trust the Railway/Caddy reverse proxy for client IPs. Set `0` only for direct HTTP. |
| `SUPPORT_EMAIL` | No | No | `<support-email>` | `<support-email>` | Address shown in the portal support card. |
| `WALLET_USDT_TRC20` | For manual | No | `<trc20-wallet>` | `<trc20-wallet>` | Public USDT TRC20 address for the manual fallback. |
| `WALLET_USDT_ERC20` | For manual | No | `<erc20-wallet>` | `<erc20-wallet>` | Public USDT ERC20 address for the manual fallback. |
| `BANK_INSTRUCTIONS` | No | No | *(empty)* | *(empty)* | Optional legacy bank fallback. Leave empty to hide the bank panel entirely. |
| `SESSION_DAYS` | No | No | `7` | `7` | Browser session lifetime in days. |

> Entry prices, the security upgrade price, currency, wallet addresses and subscriber messages are stored in the database and edited from **Admin → Settings**, not from environment variables. `BANK_INSTRUCTIONS` in `.env` is only the optional legacy fallback when the Settings wallet is empty.

> `APP_SECRET` is not stored in the volume when `NODE_ENV=production`; it comes from the environment. Copy the exact same value from Railway to the VPS or existing license keys cannot be decrypted. `ADMIN_PASSWORD` can be changed, but `ADMIN_EMAIL` should stay the same unless you intend to create a separate administrator.

---

## VPS one-command installer

Use this on a **fresh Ubuntu 22.04/24.04 or Debian 12 VPS**. It installs Node 24, Caddy, the app, the systemd service, the firewall, automatic security updates, and optional ntfy. It generates the secrets, writes a mode-600 `.env`, starts the service, checks HTTPS, and runs the 80-check core smoke suite against the live instance.

### The short version

```bash
git clone https://github.com/ashyamctommy-eng/Autopips-AI-BOT-APK.git
cd Autopips-AI-BOT-APK
sudo bash scripts/vps-install.sh \
  --domain portal.example.com \
  --acme-email you@example.com \
  --admin-email admin@example.com \
  --wallet-trc20 '<TRC20_WALLET>' \
  --wallet-erc20 '<ERC20_WALLET>' \
  --yes
```

If you do not have a domain yet, use the free sslip.io hostname:

```bash
sudo bash scripts/vps-install.sh --domain none --acme-email you@example.com --yes
```

After the repository is on `main`, the same installer can be downloaded and run without cloning:

```bash
curl -fsSL https://raw.githubusercontent.com/ashyamctommy-eng/Autopips-AI-BOT-APK/main/scripts/vps-install.sh -o /tmp/autopips-install.sh
sudo bash /tmp/autopips-install.sh --domain portal.example.com --acme-email you@example.com --yes
```

> **Point DNS first.** For a custom domain, create the A record pointing to the VPS before running with that domain. If the domain still points to Railway, provision the VPS with `--domain none`, migrate the data, switch DNS, then re-run with the real domain and `--skip-smoke`.

### Flags

| Flag | Default | What it does |
| --- | --- | --- |
| `--domain DOMAIN` | prompt / sslip | Custom HTTPS hostname. Use `none` for `<public-ip>.sslip.io`. |
| `--acme-email EMAIL` | empty | Let's Encrypt account email. Optional, recommended. |
| `--admin-email EMAIL` | `admin@autopips.local` | Admin login; existing `.env` value is preserved on re-run. |
| `--wallet-trc20 ADDRESS` | placeholder | Public USDT TRC20 address for the manual fallback. |
| `--wallet-erc20 ADDRESS` | placeholder | Public USDT ERC20 address for the manual fallback. |
| `--bank-instructions TEXT` | empty | Optional legacy bank fallback. Empty hides the bank panel. |
| `--support-email EMAIL` | admin email | Support address shown in the portal. |
| `--ssh-port PORT` | `22` | SSH port opened in ufw before enabling the firewall. |
| `--with-ntfy` | off | Installs private ntfy on `127.0.0.1:2586` with a private topic and access token. |
| `--skip-smoke` | off | Skips the live core smoke suite. |
| `--source-dir PATH` | script's repo | Installs from a local checkout instead of cloning GitHub. |
| `--test-mode` | off | Writes files and installs packages, but skips systemd, Caddy service, ufw, HTTPS and smoke checks. Intended for CI. |
| `--yes`, `-y` | off | Non-interactive; use defaults for omitted values. |

### What it sets up

| Path or service | Purpose |
| --- | --- |
| `/opt/autopips` | Application code and `node_modules` |
| `/opt/autopips/.env` | Production environment, mode `600`, root-owned |
| `/var/lib/autopips/data` | SQLite database |
| `/var/lib/autopips/storage` | Private `apk/` and `receipts/` directories |
| `/root/autopips-credentials.txt` | Admin URL, email, password and optional ntfy token, mode `600` |
| `autopips.service` | Hardened systemd unit running as the non-root `autopips` user |
| `/etc/caddy/Caddyfile` | Caddy reverse proxy with automatic HTTPS |
| `ufw` | Allows the chosen SSH port, 80, and 443 |
| `unattended-upgrades` | Automatic security updates |

### What happens on first boot

1. The installer verifies the OS and installs Node 24 from NodeSource and Caddy from its official repository.
2. It creates the `autopips` system user, `/opt/autopips`, and `/var/lib/autopips`.
3. It copies or clones the app, runs `npm ci --omit=dev`, and writes the mode-600 `.env`.
4. It generates `APP_SECRET` and a strong `ADMIN_PASSWORD`, preserving them on re-runs.
5. It installs the systemd unit, configures Caddy and ufw, starts the service, and waits for HTTPS.
6. On a fresh database it snapshots `/var/lib/autopips`, runs the 80-check smoke suite against the live service, then restores the snapshot so test subscribers and test APKs do not remain.
7. It prints the admin credentials once and saves them to `/root/autopips-credentials.txt`.

If subscribers already exist, the installer skips the destructive live smoke suite automatically. You can also pass `--skip-smoke`.

### After install

```bash
sudo systemctl status autopips --no-pager
sudo journalctl -u autopips -f
sudo cat /root/autopips-credentials.txt
```

1. Open `https://<your-domain>/admin`.
2. Sign in with the printed admin email and password.
3. Open **Settings** and set the entry plan prices, security upgrade price, currency, wallet addresses and subscriber messages.
4. Replace the placeholder `v2.5.0` APK from **APK manager** with the signed production build.
5. Run the two-stage check from the Railway first-boot list: 95% pause, `403 STAGE2_REQUIRED`, Stage 2 proof, admin clearance, APK download.
6. If you prefer `.env` defaults, wallet placeholders can be set in `/opt/autopips/.env`; the admin Settings screen overrides them without a restart.

### Optional ntfy

`--with-ntfy` installs ntfy with:

- bind address `127.0.0.1:2586` (not public by default)
- private topic `autopips-alerts`
- `auth-default-access: deny-all`
- a generated `tk_...` access token, saved in `/root/autopips-credentials.txt`

Access it through an SSH tunnel:

```bash
ssh -L 2586:127.0.0.1:2586 root@<server>
# then browse http://127.0.0.1:2586
```

Publish a test message:

```bash
curl -H "Authorization: Bearer <NTFY_TOKEN>"   -d "AUTO PIPS test"   http://127.0.0.1:2586/autopips-alerts
```

To expose ntfy publicly later, add a DNS name and a Caddy site block, and set `behind-proxy: true` and the matching `base-url` in `/etc/ntfy/server.yml`.

### Uninstall

```bash
# Remove the app and service, keep subscriber data
sudo bash scripts/vps-uninstall.sh --yes

# Remove the app, service, data and ntfy
sudo bash scripts/vps-uninstall.sh --with-ntfy --purge-data --yes
```

> Node.js and Caddy are left installed because other services may use them. ufw rules are also left in place.

---

## Moving to a VPS after the trial

This runbook assumes a fresh **Ubuntu 24.04 LTS** VPS with a public IPv4 address, a domain or subdomain such as `portal.example.com`, and SSH access. A 1 vCPU / 1 GB RAM / 10 GB SSD instance is enough for this SQLite-backed portal.

> **Use the one-command installer above first.** It performs Steps 1–7 automatically (Node, Caddy, app, data directories, `.env`, systemd, HTTPS, firewall). If you used it, skip directly to **Step 8** to migrate the Railway data. The manual steps remain here for custom setups, troubleshooting, and rollback.

> **Plan a 10–20 minute maintenance window.** Lower the DNS TTL to 300 seconds at least 24 hours before cutover. Announce the window, take a consistent snapshot, stop Railway writes, start the VPS, switch DNS, and keep the Railway volume for rollback.

### Step 1 — Provision the VPS and DNS

1. Create an Ubuntu 24.04 VPS in a region close to your subscribers.
2. Add an **A record** for `portal.example.com` pointing to the VPS IPv4 address. Add **AAAA** only if the VPS has IPv6.
3. Set the DNS TTL to **300** for the migration window.
4. Configure the firewall:

```bash
sudo ufw allow OpenSSH
sudo ufw allow 80,443/tcp
sudo ufw enable
```

### Step 2 — Install Node.js 24 and Caddy

```bash
sudo apt-get update
sudo apt-get install -y curl git ca-certificates

# Node.js 24 (NodeSource)
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt-get install -y nodejs
node --version   # should print v24.x

# Caddy (official stable repository)
sudo apt-get install -y debian-keyring debian-archive-keyring apt-transport-https
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' \
  | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' \
  | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo apt-get update
sudo apt-get install -y caddy
caddy version
```

### Step 3 — Create the service user and directories

```bash
sudo adduser --system --group --home /opt/autopips autopips
sudo mkdir -p /opt/autopips
sudo mkdir -p /var/lib/autopips/data
sudo mkdir -p /var/lib/autopips/storage/apk
sudo mkdir -p /var/lib/autopips/storage/receipts
sudo chown -R autopips:autopips /opt/autopips /var/lib/autopips
```

### Step 4 — Clone and install the application

```bash
sudo -u autopips git clone https://github.com/ashyamctommy-eng/Autopips-AI-BOT-APK.git /opt/autopips
cd /opt/autopips
sudo -u autopips npm ci --omit=dev
```

For later updates:

```bash
cd /opt/autopips
sudo -u autopips git pull --ff-only
sudo -u autopips npm ci --omit=dev
sudo systemctl restart autopips
```

### Step 5 — Write the production environment file

```bash
cd /opt/autopips
sudo -u autopips cp .env.example .env
sudo -u autopips nano .env
sudo chown autopips:autopips .env
sudo chmod 600 .env
```

Use:

```dotenv
NODE_ENV=production
PORT=3000
HOST=127.0.0.1
APP_SECRET=<same-value-as-railway>
ADMIN_EMAIL=<same-admin-email-as-railway>
ADMIN_PASSWORD=<strong-unique-password>
DATA_DIR=/var/lib/autopips/data
STORAGE_DIR=/var/lib/autopips/storage
TRUST_PROXY=1
SUPPORT_EMAIL=<support-email>
WALLET_USDT_TRC20=<trc20-wallet-address>
WALLET_USDT_ERC20=<erc20-wallet-address>
# BANK_INSTRUCTIONS=   # optional legacy fallback; empty hides the bank panel
SESSION_DAYS=7
```

> **Copy `APP_SECRET` exactly.** The encrypted license vault and the HMAC lookup hashes depend on it. If you generate a new secret on the VPS, existing license keys stop working and every subscriber needs a new key.

### Step 6 — Install the systemd unit

```bash
sudo tee /etc/systemd/system/autopips.service >/dev/null <<'UNIT'
[Unit]
Description=AUTO PIPS AI BOT portal
After=network.target

[Service]
Type=simple
User=autopips
Group=autopips
WorkingDirectory=/opt/autopips
EnvironmentFile=/opt/autopips/.env
ExecStart=/usr/bin/node server.js
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=/var/lib/autopips

[Install]
WantedBy=multi-user.target
UNIT
```

Enable and start it:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now autopips
sudo systemctl status autopips --no-pager
curl -fsS http://127.0.0.1:3000/api/health
```

### Step 7 — Put Caddy in front with automatic HTTPS

```bash
sudo tee /etc/caddy/Caddyfile >/dev/null <<'CADDY'
portal.example.com {
    encode zstd gzip
    reverse_proxy 127.0.0.1:3000
}
CADDY
```

Validate and reload:

```bash
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

Caddy obtains and renews the HTTPS certificate automatically once DNS points to the VPS and ports 80/443 are reachable.

### Step 8 — Snapshot and copy data from Railway

Take the snapshot while Railway is still running, then stop writes before the final copy:

```bash
railway login
railway link

railway ssh

# Inside the Railway container shell:
node -e "const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync('/data/portal.db'); db.exec(\"VACUUM INTO '/data/portal-snapshot.db'\"); db.close();"
tar -czf /data/apips-backup.tar.gz -C /data portal-snapshot.db storage
exit
```

Download the archive:

```bash
railway volume files list /
railway volume files download /apips-backup.tar.gz ./apips-backup.tar.gz
```

Stop Railway writes now. The Railway CLI does not have a pause command; `railway down` removes the active deployment while keeping the project and volume:

```bash
railway down
```

> The snapshot is consistent, but writes between the snapshot and `railway down` are not included. Use a low-traffic maintenance window. Keep Railway stopped until the VPS is verified.

Copy the archive to the VPS:

```bash
scp apips-backup.tar.gz <deploy-user>@<VPS_IP>:/tmp/apips-backup.tar.gz
```

On the VPS, stop the app if it is already running, extract the database and storage, and fix ownership:

```bash
sudo systemctl stop autopips 2>/dev/null || true
sudo mv /var/lib/autopips/data/portal.db /var/lib/autopips/data/portal.db.before-migration 2>/dev/null || true
sudo tar -xzf /tmp/apips-backup.tar.gz -C /var/lib/autopips
sudo mv -f /var/lib/autopips/portal-snapshot.db /var/lib/autopips/data/portal.db
sudo chown -R autopips:autopips /var/lib/autopips
sudo systemctl start autopips
sudo systemctl status autopips --no-pager
```

Confirm the app sees the migrated data:

```bash
curl -fsS http://127.0.0.1:3000/api/health
sudo -u autopips ls -lh /var/lib/autopips/storage/apk /var/lib/autopips/storage/receipts
```

### Step 9 — Switch DNS and verify HTTPS

1. Change the `portal.example.com` **A record** from the Railway target to the VPS IPv4 address.
2. Wait for the 300-second TTL to expire.
3. Confirm DNS:

```bash
dig +short portal.example.com
```

4. Confirm Caddy has a certificate and the portal responds:

```bash
curl -I https://portal.example.com
curl -fsS https://portal.example.com/api/health
```

5. Open the admin console and sign in.

> If you provisioned the VPS with `--domain none`, switch Caddy to the real domain after DNS points to the VPS:
>
> ```bash
> cd /opt/autopips
> sudo bash scripts/vps-install.sh --domain portal.example.com --acme-email you@example.com --skip-smoke --yes
> ```

### Step 10 — Post-move checks

Run all of these before declaring the migration complete:

- [ ] `https://portal.example.com/api/health` returns `ok: true`.
- [ ] Admin login works with the Railway `ADMIN_EMAIL` and the VPS `ADMIN_PASSWORD`.
- [ ] Subscriber list, license keys, device bindings, and audit log are present.
- [ ] A known license key still returns `valid: true` for its bound HWID.
- [ ] A verified subscriber can download the active APK.
- [ ] An admin can open a migrated payment receipt.
- [ ] Register a new test subscriber, submit a payment proof, unlock it, and download the APK.
- [ ] `sudo systemctl restart autopips` and repeat the health and license checks (data survives restart).
- [ ] `journalctl -u autopips -n 100 --no-pager` shows no errors.
- [ ] Caddy certificate renewal is active: `sudo systemctl status caddy --no-pager`.

### Step 11 — Rollback plan

Keep the Railway project and volume untouched for at least 48 hours after cutover.

If the VPS has a blocking problem:

1. Stop the VPS service so it cannot write: `sudo systemctl stop autopips`.
2. Repoint DNS back to Railway (restore the previous CNAME/A record).
3. Redeploy Railway if needed (`railway up` from the repository, or **Deploy** in the dashboard).
4. Confirm Railway health, admin login, license verify, and APK download.
5. If subscribers wrote data on the VPS after cutover, copy the VPS `portal.db` and `storage/` back to the Railway volume before restarting Railway, or accept the small data loss.

> **Never run Railway and the VPS as active writers at the same time.** SQLite has a single writer, and split-brain writes can corrupt the subscription state.

---

## Test

```bash
npm test
```

The suite boots an isolated server with temporary data/storage and covers 164 checks:

- registration, session persistence, and payment-proof upload
- admin receipt access, unlock, lock, pending, and audit logging
- automatic license issue, portal activation, and Android verification
- entry approval opening the Stage 2 gate
- direct APK endpoint blocked with `STAGE2_REQUIRED` before Stage 2, then allowed after clearance
- Stage 2 proof review, admin approval, and license `stage2_cleared`
- custom status assignment and edited message copy reaching the subscriber
- device mismatch, device reset, and re-binding
- gated APK download, APK upload, edit, and publish
- license revocation, expiry, and one-click renewal
- bulk key generation
- API Setup and MT5 endpoints rejected without an active/passed license (including unactivated licenses and locked accounts)
- API Setup screen config: 200 USDT fee, configured USDT TRC20 wallet, copy button, extra payment options, Contact Admin, licence verification ✅ Passed
- proof upload validation: image and PDF accepted, bad type, spoofed signature and oversize rejected, pending duplicates blocked, status becomes Pending Review without confirmation claim
- admin API setup queue, private proof access, and Paid/Pending/Rejected decisions gating MT5
- MT5 required-field validation, exact 90% `SECURITY_UPDATE_REQUIRED` result, broker record saved first with encrypted password never stored plaintext/logged/echoed
- audit rows include admin ID, client ID, action and timestamp for sensitive admin actions
- custom plan create/edit/assign persistence and client refresh visibility, including license duration sync
- lock/unlock server-side across refresh and a real server restart, preserving plan, proof, payment and license data
- non-admin 403 checks on all new admin endpoints
- demo flow with no external MT5, broker, USDT or payment-gateway services

It prints `All 164 checks passed.` on success.

### Test the production container

The image is designed to run with a bind-mounted `/data` directory; the suite can be run against the container with the same isolated flow. After a container restart, the SQLite database, uploaded APK, and payment receipt were all still present and the license still verified.

The VPS installer was exercised in a Debian 12 container with `--test-mode`: it installed Node 24 and Caddy, created the `autopips` user and directories, copied the app, ran `npm ci`, generated the mode-600 `.env`, and validated the systemd unit and Caddyfile. The real systemd start, ufw activation, Caddy certificate issuance, ntfy service start, and live check run can only be verified on a real VPS.

```bash
docker build -t auto-pips-portal .

rm -rf /tmp/apips-data && mkdir -p /tmp/apips-data
docker run -d --name apips-test \
  -p 3199:3000 \
  -v /tmp/apips-data:/data \
  -e NODE_ENV=production \
  -e APP_SECRET="$(node -e "console.log(require('crypto').randomBytes(48).toString('hex'))")" \
  -e ADMIN_EMAIL="admin@example.com" \
  -e ADMIN_PASSWORD="<strong-test-password>" \
  -e DATA_DIR=/data \
  -e STORAGE_DIR=/data/storage \
  -e TRUST_PROXY=0 \
  auto-pips-portal

curl -fsS http://127.0.0.1:3199/api/health
```

The container check uses the same test suite.

Run the suite against that container:

```bash
SMOKE_BASE_URL=http://127.0.0.1:3199 \
SMOKE_DATA_DIR=/tmp/apips-data \
SMOKE_ADMIN_EMAIL=admin@example.com \
SMOKE_ADMIN_PASSWORD="<strong-test-password>" \
SMOKE_USER_EMAIL="container-test-$(date +%s)@example.com" \
SMOKE_USER_PASSWORD="<strong-test-user-password>" \
npm test

docker restart apips-test
curl -fsS http://127.0.0.1:3199/api/health
```

---

## Project structure

```text
server.js                 Express app, two-tier gate, license, APK and admin routes
src/config.js             Env loading, plans, wallets, generated local secrets
src/db.js                 SQLite schema, settings, plans, API setup status, MT5 attempts, audit logging
src/crypto.js             Key generation, HMAC lookup, AES-GCM vault copy and broker-credential encryption
src/mt5-connector.js      Mock MT5 connection service (controlled 90% security-update result)
src/demo-apk.js           Generates the local-only placeholder APK (not committed)
public/                   Mobile-first portal, admin console, design system and JS
scripts/smoke-test.js     End-to-end test (164 assertions)
scripts/vps-install.sh    One-command Ubuntu/Debian VPS installer
scripts/vps-uninstall.sh  Reversible VPS uninstaller
docs/screenshots/         README preview images
Dockerfile                Node 24 Alpine production image
docker-entrypoint.sh      Volume ownership fix then non-root drop
.dockerignore             Build-context exclusions
railway.json              Railway builder, health check and restart policy
data/                     Runtime SQLite DB and local credentials (git-ignored)
storage/apk/              Private APK storage (git-ignored)
storage/receipts/         Private payment receipts (git-ignored)
storage/api-setup-proofs/ Private API setup image/PDF proofs (git-ignored)
```

---

## API surface

| Method | Route | Auth | Purpose |
| --- | --- | --- | --- |
| POST | `/api/auth/register` | public | Create subscriber account |
| POST | `/api/auth/login` | public | Session login |
| POST | `/api/auth/logout` | session | Destroy session |
| GET | `/api/me` | session | Current user, license, APK metadata, config |
| POST | `/api/payment/submit` | session | Stage 1 plan, method, tx hash, receipt upload |
| POST | `/api/payment/stage2/submit` | session | Stage 2 security upgrade proof |
| POST | `/api/api-setup/proof` | session + passed license | Upload API setup fee image/PDF proof + optional ref |
| GET | `/api/api-setup/proof` | session + passed license | Owner views their private API setup proof |
| POST | `/api/mt5/connect` | session + passed license + setup Paid | Save broker/credential record, run staged 90% connection, return `SECURITY_UPDATE_REQUIRED` |
| POST | `/api/license/activate` | session | Portal self-activation |
| POST | `/api/license/device-reset-request` | session | Ask admin to clear HWID |
| GET | `/api/apk/latest` | session | Active build metadata |
| GET | `/api/v1/apk/download` | session | Gated APK stream |
| POST | `/api/v1/license/verify` | key + HWID | Android verification |
| GET | `/api/admin/stats` | admin | KPI counters |
| GET | `/api/admin/users` | admin | Search/filter subscribers |
| POST | `/api/admin/users/:id/status` | admin | Unlock / lock / mark pending |
| POST/PUT | `/api/admin/users/:id/plan` | admin | Assign/modify a client's plan |
| GET | `/api/admin/payment-queue` | admin | Stage 1, Stage 2 and API setup review queues |
| GET | `/api/admin/api-setup-queue` | admin | API setup payment proof queue |
| GET | `/api/admin/users/:id/api-setup/proof` | admin | API setup image/PDF proof viewer |
| POST | `/api/admin/users/:id/api-setup/status` | admin | Mark API setup fee Paid / Pending / Rejected |
| GET/POST | `/api/admin/plans` | admin | List / create custom plans |
| PUT | `/api/admin/plans/:id` | admin | Edit plan name, price, duration, description |
| POST | `/api/admin/users/:id/stage2/gate` | admin | Open/close the security upgrade gate |
| POST | `/api/admin/users/:id/stage2/clear` | admin | Approve Stage 2 and unlock APK |
| POST | `/api/admin/users/:id/stage2/reject` | admin | Reject Stage 2 proof |
| GET | `/api/admin/users/:id/stage2/receipt` | admin | Stage 2 receipt viewer |
| POST | `/api/admin/users/:id/custom-status` | admin | Assign a custom label |
| GET/PUT | `/api/admin/settings` | admin | Plans, charges, messages, wallets |
| POST/DELETE | `/api/admin/statuses` | admin | Create/delete custom status labels |
| GET | `/api/admin/users/:id/receipt` | admin | Private entry receipt viewer |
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

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Railway health check fails | Open the deployment logs. Confirm `APP_SECRET` and `ADMIN_PASSWORD` are set, the volume is mounted at `/data`, and the app logs `listening on http://localhost:3000`. |
| `502 Bad Gateway` on Railway | The container is not listening on the injected `PORT`, or the deploy is still starting. The app binds `0.0.0.0` by default. |
| `EACCES` writing `/data` | Check the volume mount and run `railway ssh -- ls -ld /data /data/storage`. The entrypoint should chown the mount before dropping to `node`. |
| Login works locally but not on HTTPS | In production, cookies are `Secure`. Use HTTPS and set `TRUST_PROXY=1` behind Railway or Caddy. |
| License verify suddenly fails after migration | `APP_SECRET` differs. Restore the exact Railway value and restart the service. |
| APK upload fails with 413 | The platform or proxy request-body limit is lower than the APK. Check Railway/Caddy logs, or upload from the VPS path where you control the proxy limit. |
| `SQLITE_BUSY` or lock errors | Multiple replicas or two running copies are writing the same database. Run one instance only. |
| Trial credit exhausted | Railway may stop the service. Add a payment method or complete the VPS migration. The volume remains your data source. |
| Caddy cannot obtain a certificate | DNS must point to the VPS and ports 80/443 must be open. Run `sudo journalctl -u caddy -n 100 --no-pager`. |
| Bank panel is missing | `BANK_INSTRUCTIONS` is empty. That is the intended state; set it only if you want the optional legacy bank fallback. |

---

## License

Proprietary. All rights reserved. This repository does not include an open-source license grant. Replace this section if you intend to publish the code under a different license.

---

**AUTO PIPS AI BOT · Scalping Edition · v2.5.0**
