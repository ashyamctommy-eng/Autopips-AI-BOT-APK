'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Builds a small, non-installable ZIP with an .apk extension.
// It exists purely so local installs have a downloadable artifact to exercise the
// gated APK flow. The production build is uploaded from Admin -> APK Manager.
// Generated files live in private storage and are git-ignored.

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(date) {
  const time =
    (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  const day =
    ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  return { time, day };
}

function zipStore(entries) {
  const now = new Date();
  const { time, day } = dosDateTime(now);
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    const crc = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(day, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);

    localParts.push(local, name, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(day, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);

    offset += local.length + name.length + data.length;
  }

  const centralBuffer = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuffer.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuffer, end]);
}

function ensureDemoApk(destPath, targetBytes = 2_400_000) {
  if (fs.existsSync(destPath) && fs.statSync(destPath).size > 1024) return destPath;
  fs.mkdirSync(path.dirname(destPath), { recursive: true });

  const manifest = `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="ai.autopips.bot">
  <application android:label="AUTO PIPS AI BOT" android:versionName="2.5.0" />
</manifest>`;
  const readme = `AUTO PIPS AI BOT demo placeholder build.
This archive is not an installable APK. Upload the production APK from
Admin -> APK Manager to replace it.`;
  const header = Buffer.from('dex\n035\0', 'binary');
  const filler = Buffer.from(
    'AUTO-PIPS-DEMO-PLACEHOLDER-BUILD-REPLACE-WITH-PRODUCTION-APK\n'.repeat(400),
    'utf8'
  );
  const padLength = Math.max(0, targetBytes - filler.length - 2048);
  const padding = Buffer.alloc(padLength, 0x20);

  const buffer = zipStore([
    { name: 'AndroidManifest.xml', data: manifest },
    { name: 'classes.dex', data: Buffer.concat([header, filler, padding]) },
    { name: 'assets/README.txt', data: readme },
    { name: 'META-INF/MANIFEST.MF', data: 'Manifest-Version: 1.0\nCreated-By: AUTO PIPS demo seeder\n' },
  ]);
  fs.writeFileSync(destPath, buffer);
  return destPath;
}

module.exports = { ensureDemoApk, zipStore, crc32 };
