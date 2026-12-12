#!/usr/bin/env node
/**
 * Android WebView will not hand a page the camera unless the app itself
 * holds the CAMERA permission — without it getUserMedia fails silently and
 * the delivery scanner shows a black frame.
 *
 * `npx cap add android` generates AndroidManifest.xml from a template, so the
 * permission has to be re-applied after every init/sync. This patches it in
 * place, and is safe to run repeatedly. It also stamps versionName/versionCode
 * (from package.json) into android/app/build.gradle on every run.
 */
const fs = require('fs');
const path = require('path');

const MANIFEST = path.join(__dirname, '..', 'android', 'app', 'src', 'main', 'AndroidManifest.xml');

const PERMISSIONS = [
    'android.permission.CAMERA',
    'android.permission.INTERNET',
    'android.permission.ACCESS_NETWORK_STATE',
];
const FEATURES = [
    { name: 'android.hardware.camera', required: 'false' },
];

// ── Version: package.json -> android/app/build.gradle ────────────────
// `cap add android` writes versionCode 1 / versionName "1.0" into a template
// build.gradle, which is why an unpatched APK shows "1.0" on the phone.
// versionName is package.json's version. versionCode must strictly increase
// for Android to accept an update, so it is minutes since 2024-01-01 UTC
// (fits an int until the year 6000+), unless VERSION_CODE is set.
const GRADLE = path.join(__dirname, '..', 'android', 'app', 'build.gradle');
function patchVersion() {
    if (!fs.existsSync(GRADLE)) return;
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
    const versionName = String(pkg.version || '').trim();
    if (!versionName) { console.error('[patch-android] package.json has no version.'); process.exit(1); }
    const versionCode = process.env.VERSION_CODE
        ? parseInt(process.env.VERSION_CODE, 10)
        : Math.floor((Date.now() - Date.UTC(2024, 0, 1)) / 60000);
    if (!(versionCode > 0 && versionCode < 2100000000)) {
        console.error('[patch-android] invalid versionCode: ' + versionCode); process.exit(1);
    }
    let g = fs.readFileSync(GRADLE, 'utf8');
    const out = g
        .replace(/versionCode\s+\d+/, 'versionCode ' + versionCode)
        .replace(/versionName\s+"[^"]*"/, 'versionName "' + versionName + '"');
    if (!/versionCode \d+/.test(out) || !out.includes('versionName "' + versionName + '"')) {
        console.error('[patch-android] could not find versionCode/versionName in build.gradle.'); process.exit(1);
    }
    let signed = out;
    if (!signed.includes('tweller-bookings.keystore')) {
        // Fixed signing key (mobile/signing/) so every build, from any machine,
        // installs as an update over the previous one. Applied to debug + release.
        signed = signed.replace(/\n\s*buildTypes \{/, `
    signingConfigs {
        tweller {
            storeFile file('../../signing/tweller-bookings.keystore')
            storePassword 'tweller-bookings'
            keyAlias 'tweller'
            keyPassword 'tweller-bookings'
        }
    }
    buildTypes {
        debug { signingConfig signingConfigs.tweller }`);
        signed = signed.replace(/(release \{\s*)/, '$1signingConfig signingConfigs.tweller\n            ');
        if (!signed.includes('signingConfigs.tweller')) { console.error('[patch-android] could not add signing config.'); process.exit(1); }
        console.log('[patch-android] build.gradle -> fixed signing key (signing/tweller-bookings.keystore)');
    }
    fs.writeFileSync(GRADLE, signed, 'utf8');
    console.log('[patch-android] build.gradle -> versionName ' + versionName + ', versionCode ' + versionCode);
}
patchVersion();

if (!fs.existsSync(MANIFEST)) {
    console.log('[patch-android] No AndroidManifest.xml yet — run "npm run android:init" first.');
    process.exit(0);
}

let xml = fs.readFileSync(MANIFEST, 'utf8');
const before = xml;
const added = [];

for (const perm of PERMISSIONS) {
    if (xml.indexOf('android:name="' + perm + '"') !== -1) continue;
    xml = xml.replace(
        /<application/,
        '    <uses-permission android:name="' + perm + '" />\n\n    <application'
    );
    added.push(perm);
}

// "Save to phone" writes into Pictures/. Android 10 and older need the
// storage permission (newer versions don't, and ignore it); Android 10 also
// needs legacy storage to write outside the app's own folder.
const STORAGE_PERM = 'android.permission.WRITE_EXTERNAL_STORAGE';
if (xml.indexOf('android:name="' + STORAGE_PERM + '"') === -1) {
    xml = xml.replace(
        /<application/,
        '    <uses-permission android:name="' + STORAGE_PERM + '" android:maxSdkVersion="29" />\n\n    <application'
    );
    added.push(STORAGE_PERM + ' (Android 10 and older)');
}
if (xml.indexOf('requestLegacyExternalStorage') === -1) {
    xml = xml.replace(/<application(\s)/, '<application android:requestLegacyExternalStorage="true"$1');
    added.push('requestLegacyExternalStorage');
}

for (const f of FEATURES) {
    if (xml.indexOf('android:name="' + f.name + '"') !== -1) continue;
    xml = xml.replace(
        /<application/,
        '    <uses-feature android:name="' + f.name + '" android:required="' + f.required + '" />\n\n    <application'
    );
    added.push(f.name + ' (feature)');
}

if (xml === before) {
    console.log('[patch-android] AndroidManifest.xml is already patched — nothing to do.');
    process.exit(0);
}

fs.writeFileSync(MANIFEST, xml, 'utf8');
console.log('[patch-android] Added to AndroidManifest.xml:');
added.forEach(a => console.log('  + ' + a));
console.log('[patch-android] Rebuild the app for these to take effect.');
