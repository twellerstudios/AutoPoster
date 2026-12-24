/**
 * WD My Passport Wireless Pro.
 *
 * The drive's web address refuses its file list ("User not authorized"), so
 * the app reads it the way a computer does, over file sharing. That needs the
 * installed app: native/DrivePlugin.java does the talking.
 */
var TwellerWD = (function () {
    'use strict';

    var KEYS = { host: 'tb_wd_host', user: 'tb_wd_user', pass: 'tb_wd_pass' };

    function plugin() {
        var c = window.Capacitor;
        return c && c.isNativePlatform && c.isNativePlatform() && c.Plugins && c.Plugins.Drive || null;
    }

    function settings() {
        return { host: localStorage.getItem(KEYS.host) || '', user: localStorage.getItem(KEYS.user) || '', pass: localStorage.getItem(KEYS.pass) || '' };
    }
    function saveSettings(s) {
        // People paste the address from a browser: keep just the host.
        var host = String(s.host || '').trim().replace(/^[a-z]+:\/\//i, '').replace(/^\\+/, '').replace(/[\/\\:].*$/, '');
        localStorage.setItem(KEYS.host, host);
        localStorage.setItem(KEYS.user, String(s.user || '').trim());
        localStorage.setItem(KEYS.pass, s.pass || '');
    }

    /** Find the drive and sign in. Errors carry a code: not_found, sharing_off, refused. */
    function open() { return plugin().connect(settings()); }

    /** { dirs: [{name, modified}], files: [{name, path, size, modified}] }, newest folder first. */
    async function list(path) {
        var entries = (await plugin().list({ path: path || '/' })).entries;
        var out = { dirs: [], files: [] };
        entries.forEach(function (e) {
            if (e.dir) out.dirs.push(e);
            else out.files.push({ name: e.name, path: join(path, e.name), size: e.size, modified: e.modified });
        });
        out.dirs.sort(function (a, b) { return b.modified - a.modified || a.name.localeCompare(b.name); });
        out.files.sort(function (a, b) { return a.name.localeCompare(b.name); });
        return out;
    }

    function join(dir, name) { return (dir || '').replace(/\/+$/, '') + '/' + name; }

    /** The first bytes of a file (enough for the capture time). */
    async function fetchHead(path, bytes) {
        var raw = atob((await plugin().head({ path: path, bytes: bytes || 131072 })).data);
        var arr = new Uint8Array(raw.length);
        for (var i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
        return arr.buffer;
    }

    /** A whole photo as a Blob, by way of a temporary file on the phone. */
    async function fetchFile(path) {
        var file = (await plugin().fetch({ path: path })).file;
        try {
            var res = await fetch(window.Capacitor.convertFileSrc(file));
            if (!res.ok) throw new Error('Could not read the copied photo.');
            return new Blob([await res.arrayBuffer()], { type: 'image/jpeg' });
        } finally {
            plugin().release({ file: file });
        }
    }

    /** { text, connected }: everything the drive answered, ready to copy. No passwords. */
    function diagnose() { return plugin().diagnose(settings()); }

    return {
        available: function () { return !!plugin(); },
        settings: settings, saveSettings: saveSettings, open: open, list: list, join: join,
        fetchHead: fetchHead, fetchFile: fetchFile, diagnose: diagnose,
        isJpeg: function (name) { return /\.jpe?g$/i.test(name); },
        isRaw: function (name) { return /\.(arw|cr2|cr3|nef|nrw|raf|orf|rw2|dng|pef|srw|raw)$/i.test(name); }
    };
})();
