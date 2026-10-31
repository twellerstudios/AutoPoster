#!/usr/bin/env node
/**
 * Android WebView will not hand a page the camera unless the app itself
 * holds the CAMERA permission — without it getUserMedia fails silently and
 * the delivery scanner shows a black frame.
 *
 * `npx cap add android` generates AndroidManifest.xml from a template, so the
 * permission has to be re-applied after every init/sync. This patches it in
 * place, and is safe to run repeatedly.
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
