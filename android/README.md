# AUTO PIPS AI — Android licensing app

A small, single-module Kotlin app that gates itself on a license key. This is the
first installable build: **it verifies licenses and nothing else.** The trading
engine is a reserved slot on the unlocked screen and is not wired up yet.

- Package: `ai.autopips.bot`
- Version: `2.5.1` (versionCode 2)
- minSdk 24 (Android 7.0), targetSdk 35, compileSdk 35
- Signed with the standard Android **debug** key for this build, so it installs
  on a phone without any keystore setup

## What it does

1. First launch shows a license key screen and displays this phone's
   `Settings.Secure.ANDROID_ID`.
2. `POST https://autopipsai.loc.cc/api/v1/license/verify`
   with `{"license_key":"…","device_hwid":"…"}`. The endpoint is HTTPS-only;
   cleartext traffic is disabled in the manifest.
3. `valid:true` opens the unlocked screen with the expiry date, the bound device
   and a placeholder card for the trading engine.
4. `valid:false` on a stored license opens a hard lock screen with the server's
   message. There is no way into the app from that screen.
5. The key is stored in `EncryptedSharedPreferences` (AES-256-GCM master key,
   AES-SIV key names), re-verified on every resume, by a foreground timer every
   15 minutes, and by a WorkManager periodic job every 15 minutes.
6. A network failure never unlocks the app. It shows a retry screen instead.

The first key entry is the one exception to the hard lock: a typo made before any
key has ever verified returns to the entry screen with the server message, so a
new user is not permanently stranded. Once a key has verified, any later
`valid:false` is a hard lock.

## Why the APK on the portal does not install

The seeded `v2.5.0` file in the portal is **not a real APK**. It is a 2.4 MB ZIP
with an `.apk` extension containing a placeholder `AndroidManifest.xml`,
`classes.dex` and a README. Android's package installer rejects it while parsing
the manifest, which shows up as *"There was a problem parsing the package"* or
*"App not installed"*.

Fix: download the real APK produced by this workflow and upload it in
**Admin → APK Manager**, replacing the `v2.5.0` placeholder. Then download it
again from the portal and install that file.

## Install on the phone

1. Download `AUTO-PIPS-AI-BOT-v2.5.0-debug.apk`.
2. Open it. When Android asks, allow **Install unknown apps** for the browser or
   file manager you used.
3. If an older build is already installed and Android says *"App not installed"*,
   uninstall the old copy first. Builds from this workflow share a cached debug
   key, so they normally upgrade each other; a build from a different machine
   (or after the CI cache is evicted) uses a different key and needs a fresh
   install.
4. Open the app, paste the license key from the portal dashboard, and tap
   **Verify & unlock**.

Android 7.0 or newer is required. There is no tablet/desktop layout requirement:
the app is portrait and phone-first, but it runs on any Android 7+ device.

## Build locally

```bash
cd android
./gradlew :app:assembleDebug
# output: app/build/outputs/apk/debug/app-debug.apk
```

You need JDK 17 and an Android SDK with platform 35 and build-tools 35 installed.
Point Gradle at it with `ANDROID_HOME` or a local (git-ignored) `local.properties`:

```properties
sdk.dir=/path/to/Android/Sdk
```

## GitHub Actions

`.github/workflows/android-debug-apk.yml` runs on every push. It builds the
debug APK, checks the signature with `apksigner`, prints the SHA-256, uploads the
APK plus checksum as the artifact `autopips-license-apk-v2.5.0-debug`
(retained 90 days), and publishes them to the GitHub release
`v2.5.0-license`. That release keeps one stable, public download link:

<https://github.com/ashyamctommy-eng/Autopips-AI-BOT-APK/releases/tag/v2.5.0-license>

The release asset keeps its original `AUTO-PIPS-AI-BOT-v2.5.0-debug.apk` name
so that direct download URL does not change; the app inside reports version
2.5.1 (versionCode 2).

The workflow file must stay at the repository root under `.github/workflows/`;
GitHub does not read workflows from subdirectories. The workflow caches
`~/.android/debug.keystore` under a fixed key so successive builds share a
signature and can install over each other. GitHub may evict an unused cache;
if that happens a new debug key is generated and users must uninstall once.

## Switching to a release keystore

Debug builds are fine for the first install, but the key is not one you control
and a fresh runner (or an evicted CI cache) can generate a different one, which
breaks in-place upgrades. Do this before you ship updates to real subscribers.

1. Create a keystore once, somewhere safe (never commit it):

   ```bash
   keytool -genkeypair -v \
     -keystore autopips-release.jks \
     -alias autopips \
     -keyalg RSA -keysize 4096 -validity 10000 \
     -storepass 'YOUR_STORE_PASSWORD' \
     -keypass 'YOUR_KEY_PASSWORD' \
     -dname "CN=AUTO PIPS AI, O=AUTO PIPS, C=KE"
   ```

2. Base64-encode it for GitHub:

   ```bash
   base64 -w0 autopips-release.jks > autopips-release.jks.b64
   ```

3. Add four repository secrets under **Settings → Secrets and variables →
   Actions**: `KEYSTORE_BASE64`, `KEYSTORE_PASSWORD`, `KEY_ALIAS`,
   `KEY_PASSWORD`.

4. Add a release signing config to `android/app/build.gradle.kts`:

   ```kotlin
   android {
       signingConfigs {
           create("release") {
               val storePath = System.getenv("KEYSTORE_FILE")
               if (storePath != null) {
                   storeFile = file(storePath)
                   storePassword = System.getenv("KEYSTORE_PASSWORD")
                   keyAlias = System.getenv("KEY_ALIAS")
                   keyPassword = System.getenv("KEY_PASSWORD")
               }
           }
       }
       buildTypes {
           release {
               signingConfig = signingConfigs.getByName("release")
               isMinifyEnabled = true
               isShrinkResources = true
           }
       }
   }
   ```

5. In the workflow, decode the secret before the build and build
   `:app:assembleRelease` instead of `:app:assembleDebug`:

   ```yaml
   - name: Decode release keystore
     run: echo "${{ secrets.KEYSTORE_BASE64 }}" | base64 -d > "$RUNNER_TEMP/autopips-release.jks"

   - name: Build release APK
     working-directory: android
     env:
       KEYSTORE_FILE: ${{ runner.temp }}/autopips-release.jks
       KEYSTORE_PASSWORD: ${{ secrets.KEYSTORE_PASSWORD }}
       KEY_ALIAS: ${{ secrets.KEY_ALIAS }}
       KEY_PASSWORD: ${{ secrets.KEY_PASSWORD }}
     run: ./gradlew :app:assembleRelease --no-daemon
   ```

6. Keep the keystore and passwords backed up. Losing them means you can never
   update an installed app in place, and a leaked keystore means someone else can
   sign an update for your package name.

7. The debug APK and the release APK have different signatures. Users must
   uninstall the debug build once before installing the first release build.

## API contract used

Request:

```json
{ "license_key": "APIPS-XXXX-XXXX-XXXX", "device_hwid": "0123456789abcdef" }
```

Valid response:

```json
{
  "valid": true,
  "status": "ACTIVE",
  "expires_at": "2026-12-31T23:59:59.000Z",
  "message": "License verified. Scalping engine unlocked."
}
```

Denied response:

```json
{
  "valid": false,
  "status": "LOCKED",
  "reason": "DEVICE_MISMATCH",
  "message": "Access denied. This license is bound to another device…"
}
```

The app shows `message` verbatim on the lock screen and uses `reason` only as a
small diagnostic chip. HTTP errors and timeouts are treated as "cannot verify",
never as a valid license.

## Project layout

```
android/
├── app/
│   ├── build.gradle.kts
│   └── src/main/
│       ├── AndroidManifest.xml
│       ├── java/ai/autopips/bot/
│       │   ├── MainActivity.kt          # entry, unlocked, locked and error screens
│       │   ├── LicenseApi.kt            # POST /api/v1/license/verify
│       │   ├── LicenseStore.kt          # EncryptedSharedPreferences
│       │   ├── LicenseCheckWorker.kt    # 15-minute WorkManager check
│       │   ├── VerificationScheduler.kt
│       │   ├── DeviceIdentity.kt        # Settings.Secure.ANDROID_ID
│       │   └── Dates.kt
│       └── res/                         # dark institutional theme, layouts, icons
├── build.gradle.kts
├── settings.gradle.kts
├── gradle.properties
└── gradlew / gradle/wrapper/
```

## Security notes

- No API secret ships in the APK. The license key plus the device ID are the
  credentials, and the server decides.
- `android:allowBackup="false"` so an encrypted preference file cannot be
  restored onto another device.
- Cleartext HTTP is disabled; the endpoint is HTTPS only.
- The app binds to `ANDROID_ID`. On Android 8+ that value is scoped to the app
  signing key, so a debug-signed build and a release-signed build see different
  IDs. Expect a device-reset request from the portal when you switch signing keys.
- This build only checks the license. A determined user can still patch a local
  APK; real protection of the trading engine belongs in the engine and server,
  not in the shell.
