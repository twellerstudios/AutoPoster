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
        fresh = false;
    }

    /** Find the drive and sign in, or keep the connection that is open. Errors carry a code: not_found, sharing_off, refused. */
    var fresh = false;
    async function open() {
        var keep = fresh;
        fresh = false;
        var r = await plugin().connect(Object.assign({ keep: keep }, settings()));
        fresh = true;
        return r;
    }

    /** The drive (or the card) itself is out of reach, not just this file or folder. */
    function gone(e) { return e.code === 'lost' || e.code === 'not_found' || e.code === 'card'; }

    // ── A memory card plugged into the phone ─────────────────────

    // Its files have addresses under PHONE and are read with the same calls as the drive's.
    var PHONE = '/@card', cardOpen = false;
    function onPhone(path) { return path === PHONE || String(path || '').indexOf(PHONE + '/') === 0; }
    function heard(r) { cardOpen = !!r.open; return r; }
    /** { plugged, open } */
    async function phoneCard() {
        try { return heard(await plugin().card()); } catch (e) { return heard({ plugged: false, open: false }); }
    }
    /** Opens it. The first time, Android asks which folder; other = ask again. */
    async function openPhoneCard(other) { return heard(await plugin().openCard({ other: !!other })); }
    function onPhoneCard(fn) { if (plugin() && plugin().addListener) plugin().addListener('card', function (r) { fn(heard(r)); }); }
    /** Back to where this address is: the card, or the drive. */
    async function reopen(path) {
        if (!onPhone(path)) return open();
        if (!(await phoneCard()).open) throw Object.assign(new Error('The memory card is not connected to the phone.'), { code: 'card' });
    }
    function canRead(path) { return onPhone(path) ? cardOpen : fresh; }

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
    async function fetchFile(path, onPart) {
        var ear = onPart && plugin().addListener && await plugin().addListener('fetching', function (p) { if (p.path === path) onPart(p.of ? p.done / p.of : 0); });
        try { return await blobOf((await plugin().fetch({ path: path })).file); } finally { if (ear) ear.remove(); }
    }
    /** The large picture a camera stores inside a RAW. */
    async function fetchRaw(path) { return blobOf((await plugin().view({ path: path, raw: true })).file); }
    /** A photo from the card as it is needed for culling: large enough to choose from, and quick. */
    async function fetchProof(path, raw) { return blobOf((await plugin().view({ path: path, raw: !!raw, proof: true })).file); }
    async function blobOf(file) {
        try {
            var res = await fetch(window.Capacitor.convertFileSrc(file));
            if (!res.ok) throw new Error('Could not read the copied photo.');
            return new Blob([await res.arrayBuffer()], { type: 'image/jpeg' });
        } finally {
            plugin().release({ file: file }).catch(function () {});
        }
    }

    // ── Looking at files ─────────────────────────────────────────

    /**
     * Pictures for the gallery, a few at a time, in the order asked for: { url, taken, tiny }.
     * The camera's tiny ones come first; sharp ones wait until those are all there.
     */
    var seen = new Map(), line = [], busy = 0;
    function thumb(file, sharp) {
        var key = [file.path, file.size, file.modified].join('|'), id = key + (sharp ? '|sharp' : '');
        if (seen.has(id)) return { ready: Promise.resolve(seen.get(id)), cancel: function () {} };
        var job = { ask: { path: file.path, key: key, sharp: !!sharp, video: isVideo(file.name) }, id: id };
        job.promise = new Promise(function (yes, no) { job.yes = yes; job.no = no; });
        line.push(job);
        pump();
        // Scrolled past before its turn: give the place to one that can be seen.
        return { ready: job.promise, cancel: function () { var i = line.indexOf(job); if (i !== -1) line.splice(i, 1); return i !== -1; } };
    }
    function pump() {
        while (busy < 4 && line.length) {
            var i = line.findIndex(function (j) { return !j.ask.sharp && !j.ask.video; });
            take(line.splice(Math.max(i, 0), 1)[0]);
        }
    }
    async function take(job) {
        busy++;
        try {
            var r = await plugin().thumb(job.ask);
            r = { url: 'data:image/jpeg;base64,' + r.data, taken: cameraTime(r.taken), tiny: r.tiny };
            if (seen.size > 1200) seen.delete(seen.keys().next().value);
            seen.set(job.id, r);
            job.yes(r);
        } catch (e) { job.no(e); }
        busy--;
        pump();
    }

    /** "2026:12:20 10:04:05" by the camera's clock, or null. */
    function cameraTime(s) {
        var m = /^(\d+):(\d+):(\d+) (\d+):(\d+):(\d+)$/.exec(s || '');
        return m ? new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : null;
    }

    // ── The camera's card ────────────────────────────────────────

    /** Every photo and video under a folder, however deep. Camera housekeeping is left out. */
    async function collect(path, step) {
        var out = [], posters = {}, todo = [{ path: path, depth: 0 }];
        while (todo.length) {
            var at = todo.shift(), l = await list(at.path);
            l.files.forEach(function (f) {
                if (/\/THMBNL\//i.test(f.path)) posters[f.name.replace(/T\d+\.JPG$/i, '').toLowerCase()] = f;
                else if (isPhoto(f.name) || isVideo(f.name)) out.push(f);
            });
            if (at.depth < 6) l.dirs.forEach(function (d) { todo.push({ path: join(at.path, d.name), depth: at.depth + 1 }); });
            if (step) step(out.length);
        }
        out.forEach(function (f) { if (isVideo(f.name)) f.poster = posters[f.name.replace(/\.[^.]+$/, '').toLowerCase()]; });
        return out;
    }

    /** The camera cards in the drive's slot: shares, or folders in them, laid out as cameras do. */
    async function cards(root) {
        var found = [];
        async function look(path, name) {
            try {
                var l = await list(path);
                if (l.dirs.some(function (d) { return /^DCIM$/i.test(d.name); })) { found.push({ path: path, name: name }); return true; }
                return l;
            } catch (e) { if (gone(e)) throw e; return null; }   // a slot with no card in it can refuse to be read
        }
        for (var s of root.dirs) {
            var isPublic = /^public$/i.test(s.name), l = isPublic ? await list('/' + s.name) : await look('/' + s.name, s.name);
            if (!l || l === true) continue;
            for (var d of l.dirs) if (/^(sd ?-?card|usb|storage)\w*$/i.test(d.name)) await look('/' + s.name + '/' + d.name, d.name);
        }
        return found;
    }

    async function free(path) { return (await plugin().free({ path: path })).bytes; }
    function awake(on) { if (plugin() && plugin().awake) plugin().awake({ on: on }).catch(function () {}); }

    /** Copies one file to a folder on the drive. onPart gets the bytes done. */
    async function backup(file, to, onPart) {
        var ear = plugin().addListener && await plugin().addListener('backing', function (p) { if (p.path === file.path) onPart(p.done); });
        try { await plugin().backup({ path: file.path, to: to }); }
        finally { if (ear) ear.remove(); }
    }

    /** A file from the drive to an address in the photo storage. Codes: net, again, refused, stopped, or the drive's own. */
    async function upload(path, url, onPart) {
        var ear = plugin().addListener && await plugin().addListener('sending', function (p) { if (p.path === path) onPart(p.done); });
        try { await plugin().upload({ path: path, url: url }); } finally { if (ear) ear.remove(); }
    }
    function stopUpload() { plugin().stopUpload().catch(function () {}); }
    /** When the photo at this address was taken, and its size, as the drive has it right now. */
    async function taken(path) {
        var r = await plugin().taken({ path: path });
        return { at: cameraTime(r.taken), size: r.size };
    }

    /** A photo at screen size: { url, done } — call done when it is off the screen. */
    async function view(file) {
        var f = (await plugin().view({ path: file.path, raw: isRaw(file.name) })).file;
        return { url: window.Capacitor.convertFileSrc(f), done: function () { plugin().release({ file: f }).catch(function () {}); } };
    }

    async function play(file) { return (await plugin().play({ path: file.path })).url; }
    function stopPlaying() { plugin().stopPlaying().catch(function () {}); }

    /** Copy a file to the phone as it is. Returns the folder it went to. */
    async function save(file, onPart) {
        var ear = plugin().addListener && await plugin().addListener('saving', function (p) { if (p.path === file.path && onPart) onPart(p.of ? p.done / p.of : 1); });
        try { return (await plugin().save({ path: file.path })).where; }
        finally { if (ear) ear.remove(); }
    }

    // ── Notifications ────────────────────────────────────────────

    function askNotify() { return plugin() && plugin().askNotify ? plugin().askNotify().catch(function () {}) : Promise.resolve(); }
    /** { id, title, text, done, of, go }: with "of" a quiet one with a bar. */
    function notify(o) { if (plugin() && plugin().notify) plugin().notify(o).catch(function () {}); }
    function unnotify(id) { if (plugin() && plugin().unnotify) plugin().unnotify({ id: id }).catch(function () {}); }
    function onOpened(fn) { if (plugin() && plugin().addListener) plugin().addListener('opened', function (o) { fn(o.go); }); }

    // ── The phone's connections ──────────────────────────────────

    /** { way: wifi | cellular | none | unknown, deadWifi }, or null in a browser. */
    async function network() {
        try { return plugin() && plugin().network ? await plugin().network() : null; } catch (e) { return null; }
    }
    function onNetwork(fn) { if (plugin() && plugin().addListener) plugin().addListener('network', fn); }

    function isJpeg(name) { return /\.jpe?g$/i.test(name); }
    function isRaw(name) { return /\.(arw|cr2|cr3|nef|nrw|raf|orf|rw2|dng|pef|srw|raw)$/i.test(name); }
    function isVideo(name) { return /\.(mp4|mov|m4v|3gp|webm|mkv|mts|m2ts|avi)$/i.test(name); }
    function isPhoto(name) { return isJpeg(name) || isRaw(name) || /\.(png|webp|hei[cf])$/i.test(name); }

    /** { text, connected }: everything the drive answered, ready to copy. No passwords. */
    function diagnose() { return plugin().diagnose(settings()); }

    return {
        available: function () { return !!plugin(); },
        gone: gone,
        PHONE: PHONE, onPhone: onPhone, phoneCard: phoneCard, openPhoneCard: openPhoneCard, onPhoneCard: onPhoneCard, reopen: reopen, canRead: canRead, fetchProof: fetchProof,
        isOpen: function () { return fresh; },
        settings: settings, saveSettings: saveSettings, open: open, list: list, join: join,
        fetchHead: fetchHead, fetchFile: fetchFile, fetchRaw: fetchRaw, diagnose: diagnose,
        collect: collect, cards: cards, free: free, backup: backup, awake: awake,
        upload: upload, stopUpload: stopUpload, taken: taken,
        thumb: thumb, view: view, play: play, stopPlaying: stopPlaying, save: save,
        askNotify: askNotify, notify: notify, unnotify: unnotify, onOpened: onOpened,
        network: network, onNetwork: onNetwork,
        isJpeg: isJpeg, isRaw: isRaw, isVideo: isVideo, isPhoto: isPhoto
    };
})();
