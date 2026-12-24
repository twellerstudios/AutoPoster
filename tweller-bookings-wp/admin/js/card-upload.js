/**
 * Upload from Card. Reads the photos on a memory card, groups them into shoots,
 * suggests the client booked at that time and sends them up for culling.
 *
 * A photo shot in RAW only is sent as the JPG its camera stored inside the RAW.
 *
 * Each photo is made small and kept in the browser (IndexedDB) first, so the
 * card can come out early and the rest goes up by itself: after a lost
 * connection, a closed tab or a restart too. Nothing is emailed until the
 * button is pressed.
 */
(function () {
    'use strict';
    var root = document.getElementById('tw-card');
    if (!root) return;
    var CFG = window.twellerFlow2 || {}, API = CFG.restUrl, nonce = CFG.restNonce;
    var EDGE = 1600, QUALITY = 0.88, PREPARE = 3, SEND = 3, GAP = 20, FAR = 120;
    var RAW = /\.(arw|cr2|cr3|nef|nrw|raf|rw2|orf|dng|pef|srw)$/i, JPG = /\.jpe?g$/i;
    // Cameras keep small pictures of their videos here
    var SKIP = /^(\.|PRIVATE$|AVF_INFO$|MISC$|THMBNL$|M4ROOT$|System Volume Information$|\$RECYCLE)/i;

    var $ = function (id) { return document.getElementById(id); };
    var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); };
    var many = function (n, w) { return n + ' ' + w + (n === 1 ? '' : 's'); };
    var wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
    var pad = function (n) { return (n < 10 ? '0' : '') + n; };
    var ymd = function (d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
    var clock = function (d) { return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); };
    var first = function (name) { return String(name || '').trim().split(/\s+/)[0] || 'the client'; };

    var sessions = [];   // bookings
    var groups = [];     // shoots found on the card
    var has = {};        // shoot code → what the website already has
    var older = false;   // earlier days shown
    var only = root.dataset.code || '';

    // ── The website ──────────────────────────────────────────────

    function Refused(message, status) { this.message = message; this.status = status; }

    async function api(path, opts) {
        opts = opts || {};
        for (var turn = 0; ; turn++) {
            var stop = new AbortController(), timer = setTimeout(function () { stop.abort(); }, opts.body ? 150000 : 30000), r, data = null;
            try {
                r = await fetch(API + path, { method: opts.method || 'GET', body: opts.body, headers: { 'X-WP-Nonce': nonce }, credentials: 'same-origin', cache: 'no-store', signal: stop.signal });
                data = await r.json().catch(function () { return null; });
            } finally { clearTimeout(timer); }
            // The page has been open for hours: ask for a new pass, once
            if ((r.status === 401 || r.status === 403) && turn === 0 && await renew()) continue;
            if (r.ok && data && data.ok) return data;
            throw new Refused((data && data.message) || 'The website answered with an error (' + r.status + ')', r.ok ? 500 : r.status);
        }
    }

    async function renew() {
        var r = await fetch(root.dataset.ajax + '?action=rest-nonce', { credentials: 'same-origin', cache: 'no-store' });
        var t = (await r.text()).trim();
        if (!r.ok || !/^[a-z0-9]{8,}$/i.test(t)) return false;
        nonce = t;
        return true;
    }

    // ── Kept in the browser until sent ───────────────────────────

    var db = null;
    function openDb() {
        return new Promise(function (yes) {
            var q;
            try { q = indexedDB.open('tweller-card', 1); } catch (e) { return yes(null); }
            q.onupgradeneeded = function () {
                q.result.createObjectStore('shoots', { keyPath: 'code' });
                q.result.createObjectStore('photos', { keyPath: 'id' }).createIndex('code', 'code');
            };
            q.onsuccess = function () { yes(q.result); };
            q.onerror = q.onblocked = function () { yes(null); };
        });
    }
    function store(name, how, value) {
        return new Promise(function (yes, no) {
            var t = db.transaction(name, how === 'get' || how === 'getAll' ? 'readonly' : 'readwrite');
            var q = value === undefined ? t.objectStore(name)[how]() : t.objectStore(name)[how](value);
            t.oncomplete = function () { yes(q.result); };
            t.onerror = t.onabort = function () { no(t.error || q.error || new Error('The browser could not keep the photo')); };
        });
    }

    // ── Reading the card ─────────────────────────────────────────

    /** When it was taken, which way up, and the camera's own small picture: all in the first 64 KB. */
    function readExif(buf) {
        var v = new DataView(buf), out = { date: null, turn: 0, thumb: null }, at = 2;
        if (v.byteLength < 12 || v.getUint16(0) !== 0xFFD8) return null;
        while (at + 10 < v.byteLength && v.getUint8(at) === 0xFF && v.getUint8(at + 1) !== 0xDA) {
            var size = v.getUint16(at + 2);
            if (v.getUint8(at + 1) === 0xE1 && v.getUint32(at + 4) === 0x45786966) {
                try { tiff(at + 10); } catch (e) { /* cut short: keep what was found */ }
                break;
            }
            at += 2 + size;
        }
        return out;

        function tiff(t) {
            var le = v.getUint16(t) === 0x4949;
            var u16 = function (o) { return v.getUint16(o, le); }, u32 = function (o) { return v.getUint32(o, le); };
            var tags = function (ifd) {
                var n = u16(ifd), all = { next: 0 };
                for (var i = 0; i < n; i++) all[u16(ifd + 2 + i * 12)] = ifd + 2 + i * 12;
                try { all.next = u32(ifd + 2 + n * 12); } catch (e) { /* none */ }
                return all;
            };
            var main = tags(t + u32(t + 4));
            if (main[0x0112]) out.turn = { 3: 180, 6: 90, 8: 270 }[u16(main[0x0112] + 8)] || 0;
            if (main[0x8769]) {
                var e = tags(t + u32(main[0x8769] + 8))[0x9003];
                if (e) {
                    var s = '', from = t + u32(e + 8);
                    for (var i = 0; i < 19; i++) s += String.fromCharCode(v.getUint8(from + i));
                    var m = /^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)$/.exec(s);
                    if (m && +m[1] > 1990) out.date = new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
                }
            }
            if (main.next) {
                var small = tags(t + main.next);
                if (small[0x0201] && small[0x0202]) {
                    var a = t + u32(small[0x0201] + 8), len = u32(small[0x0202] + 8);
                    if (len > 100 && a + len <= v.byteLength) out.thumb = new Blob([buf.slice(a, a + len)], { type: 'image/jpeg' });
                }
            }
        }
    }

    /**
     * The same for a RAW, and where the JPGs inside it are. Sony ARW, Nikon NEF,
     * Canon CR2, DNG, Pentax, Samsung and Panasonic are all built like a TIFF; Fuji
     * RAF starts with an address. For anything else largest() looks through the file.
     */
    function readRaw(buf) {
        var v = new DataView(buf), out = { date: null, turn: 0, pics: [] }, seen = {}, le = true;
        var u16 = function (o) { return v.getUint16(o, le); }, u32 = function (o) { return v.getUint32(o, le); };
        var add = function (at, size) { if (at > 0 && size > 500 && size < 6e7) out.pics.push({ at: at, size: size }); };
        try {
            if (v.getUint32(0) === 0x46554A49) {   // FUJI
                le = false;
                add(u32(84), u32(88));
                var own = u32(84) < buf.byteLength ? readExif(buf.slice(u32(84))) : null;
                if (own) out.date = own.date;
            } else if (v.getUint16(0) === 0x4949 || v.getUint16(0) === 0x4D4D) {
                le = v.getUint16(0) === 0x4949;
                for (var next = u32(4), n = 0; next && n < 6; n++) next = list(next, n === 0);
            }
        } catch (e) { /* cut short or odd: what was found stands */ }
        out.pics.sort(function (a, b) { return a.size - b.size; });
        return out;

        function list(o, main) {
            if (o < 8 || o + 2 > buf.byteLength || seen[o]) return 0;
            seen[o] = true;
            var count = u16(o), jpg = [0, 0], strip = [0, 0], packed = 0, inside = [];
            for (var i = 0; i < count; i++) {
                var e = o + 2 + i * 12, tag = u16(e), type = u16(e + 2), n = u32(e + 4), val = type === 3 && n === 1 ? u16(e + 8) : u32(e + 8);
                if (tag === 0x0201) jpg[0] = val;
                else if (tag === 0x0202) jpg[1] = val;
                else if (tag === 0x0111 && n === 1) strip[0] = val;
                else if (tag === 0x0117 && n === 1) strip[1] = val;
                else if (tag === 0x0103) packed = val;
                else if (tag === 0x002E && main && n > 500) add(val, n);   // Panasonic
                else if (tag === 0x0112 && main) out.turn = { 3: 180, 6: 90, 8: 270 }[val] || 0;
                else if (tag === 0x8769) inside.push(val);
                else if (tag === 0x014A) for (var k = 0; k < Math.min(n, 8); k++) inside.push(n === 1 ? val : u32(val + k * 4));
                else if (tag === 0x9003 && val + 19 <= buf.byteLength) {
                    var s = '';
                    for (var c = 0; c < 19; c++) s += String.fromCharCode(v.getUint8(val + c));
                    var m = /^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)$/.exec(s);
                    if (m && +m[1] > 1990) out.date = new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
                }
            }
            if (jpg[0]) add(jpg[0], jpg[1]);
            else if (strip[0] && (packed === 6 || packed === 7)) add(strip[0], strip[1]);
            inside.forEach(function (at) { try { list(at, false); } catch (e) { /* the rest still counts */ } });
            return u32(o + 2 + count * 12);
        }
    }

    /** The long side of a JPG in pixels; 0 when it is no picture a browser can show (a RAW's own data can look like one). */
    function sideOf(buf, from) {
        var v = new DataView(buf), at = from + 2;
        if (at + 10 > v.byteLength || v.getUint16(from) !== 0xFFD8) return 0;
        while (at + 10 < v.byteLength && v.getUint8(at) === 0xFF) {
            var mark = v.getUint8(at + 1);
            if (mark === 0xFF) { at++; continue; }
            if (mark === 0xC0 || mark === 0xC1 || mark === 0xC2) return v.getUint8(at + 4) === 8 ? Math.max(v.getUint16(at + 5), v.getUint16(at + 7)) : 0;
            if (mark === 0xDA || mark === 0xD9 || mark >= 0xC3 && mark <= 0xCF && mark !== 0xC4 && mark !== 0xC8 && mark !== 0xCC) return 0;
            at += 2 + v.getUint16(at + 2);
        }
        return 0;
    }

    /** The JPG inside a RAW: the smallest one that is big enough for the client's page, or else the biggest. */
    async function inside(file, pics) {
        var best = null, bytes, side;
        for (var i = 0; i < pics.length; i++) {
            bytes = await file.slice(pics[i].at, pics[i].at + pics[i].size).arrayBuffer();
            side = sideOf(bytes, 0);
            if (side && (!best || side > best.side)) best = { side: side, bytes: bytes };
            if (side >= 1500) break;
        }
        if (!best || best.side < 1500) {   // not where it was expected: go through the whole file
            var all = await file.arrayBuffer(), u = new Uint8Array(all);
            for (var at = u.indexOf(0xFF); at >= 0 && at + 10 < u.length; at = u.indexOf(0xFF, at + 1)) {
                if (u[at + 1] !== 0xD8 || u[at + 2] !== 0xFF) continue;
                side = sideOf(all, at);
                if (side && (!best || side > best.side)) best = { side: side, bytes: all.slice(at) };
                if (side >= 1500) break;
            }
        }
        if (!best || best.side < 800) throw new Refused('there is no large enough picture inside this RAW', 400);
        return best.bytes;
    }

    /** Runs fn over a list, a few at a time. */
    async function each(list, atOnce, fn) {
        var i = 0;
        async function one() { while (i < list.length) { var n = i++; await fn(list[n], n); } }
        var all = [];
        for (var k = 0; k < Math.min(atOnce, list.length); k++) all.push(one());
        await Promise.all(all);
    }

    var stem = function (name) { return name.replace(/\.[^.]*$/, '').toUpperCase(); };
    /** RAWs whose JPG lies beside them are left alone. */
    function pair(found) {
        var beside = {};
        found.jpgs.forEach(function (x) { beside[x.dir + '/' + stem(x.h.name)] = true; });
        found.only = found.raws.filter(function (x) { return !beside[x.dir + '/' + stem(x.h.name)]; });
        return found;
    }

    async function walk(dir, found, path, seen) {
        seen = seen || { n: 0 };
        path = (path || '') + '/' + dir.name;
        var subs = [], files = [];
        for await (var h of dir.values()) {
            (h.kind === 'directory' ? subs : files).push(h);
            if (h.kind !== 'directory' && ++seen.n % 10 === 0) looking('Finding the photos', seen.n);
        }
        var dcim = subs.filter(function (h) { return h.name.toUpperCase() === 'DCIM'; });
        if (dcim.length) { subs = dcim; files = []; }
        files.forEach(function (h) {
            if (h.name[0] === '.') return;
            if (JPG.test(h.name)) found.jpgs.push({ h: h, dir: path });
            else if (RAW.test(h.name)) found.raws.push({ h: h, dir: path });
        });
        for (var i = 0; i < subs.length; i++) if (!SKIP.test(subs[i].name)) await walk(subs[i], found, path, seen);
        return found;
    }

    /** The same rules for a plain list of files. */
    function sift(files) {
        var found = { jpgs: [], raws: [] };
        var parts = function (f) { return (f.webkitRelativePath || f.name).split('/'); };
        var dcim = files.some(function (f) { return parts(f).slice(0, -1).some(function (p) { return p.toUpperCase() === 'DCIM'; }); });
        files.forEach(function (f) {
            var dirs = parts(f).slice(0, -1);
            if (f.name[0] === '.' || dirs.slice(1).some(function (d) { return SKIP.test(d); })) return;
            if (dcim && !dirs.some(function (d) { return d.toUpperCase() === 'DCIM'; })) return;
            if (JPG.test(f.name)) found.jpgs.push({ h: f, dir: dirs.join('/') });
            else if (RAW.test(f.name)) found.raws.push({ h: f, dir: dirs.join('/') });
        });
        return found;
    }

    /** What is happening with the card. Without `of` the bar only moves; with it, it fills. No words: done. */
    var lookFrom = 0;
    function looking(what, n, of, left) {
        $('tw-look').hidden = !what;
        $('tw-pick').classList.toggle('is-looking', !!what);
        if (!what) { $('tw-look-pics').innerHTML = ''; return; }
        if ($('tw-look-what').textContent !== what) { $('tw-look-what').textContent = what; lookFrom = Date.now(); }
        $('tw-look-n').textContent = of ? n + ' of ' + of : n ? n + ' so far' : '';
        $('tw-look-bar').classList.toggle('is-moving', !of);
        $('tw-look-bar').firstElementChild.style.width = of ? Math.round(100 * n / of) + '%' : '';
        if (of) {
            var gone = (Date.now() - lookFrom) / 1000, rest = n ? Math.round(gone / n * (of - n)) : 0;
            left = gone < 3 ? 'Keep the card in for now.' : rest > 90 ? 'About ' + Math.round(rest / 60) + ' minutes left' : rest > 5 ? 'About ' + Math.ceil(rest / 5) * 5 + ' seconds left' : 'Almost done';
        }
        $('tw-look-left').textContent = left || 'Keep the card in. A full card can take a minute.';
    }

    var reading = false;
    async function load(getFound) {
        if (reading) return;
        reading = true;
        $('tw-choose').disabled = true;
        looking('Finding the photos', 0);
        try {
            var found = pair(await getFound()), photos = [], bad = 0, seen = {}, done = 0, list = found.jpgs.concat(found.only), drawn = 0;
            if (list.length) looking('Reading the photos', 0, list.length);
            await each(list, 6, async function (x0) {
                try {
                    var h = x0.h, file = h.getFile ? await h.getFile() : h, raw = RAW.test(h.name), x;
                    if (raw) {
                        var start = await file.slice(0, 262144).arrayBuffer();
                        x = readRaw(start);
                        if (x.pics.length && x.pics[0].size < 2e6) {
                            var p0 = x.pics[0], end = p0.at + p0.size;   // most often it came with the start of the file
                            x.thumb = new Blob([end <= start.byteLength ? start.slice(p0.at, end) : await file.slice(p0.at, end).arrayBuffer()], { type: 'image/jpeg' });
                        }
                    } else x = readExif(await file.slice(0, 131072).arrayBuffer());
                    if (!x) throw new Error('not a JPG');
                    var date = x.date || new Date(file.lastModified);
                    var name = file.name.replace(/[|\/\\<>"']/g, '_').slice(-120);
                    var key = ymd(date) + 'T' + pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds()) + '|' + name + '|' + file.size;
                    if (!seen[key]) {
                        seen[key] = true;
                        photos.push({ file: file, name: raw ? name.replace(/\.[^.]*$/, '.JPG') : name, shown: name, pics: raw ? x.pics : null, date: date, key: key, turn: x.turn, thumb: x.thumb ? URL.createObjectURL(x.thumb) : '', on: true });
                    }
                } catch (e) { bad++; }
                done++;
                if (Date.now() - drawn < 150 && done < list.length) return;
                drawn = Date.now();
                looking('Reading the photos', done, list.length);
                var pic = photos[photos.length - 1], row = $('tw-look-pics');
                if (pic && pic.thumb && row.dataset.at !== pic.key) {
                    row.dataset.at = pic.key;
                    row.insertAdjacentHTML('afterbegin', '<img alt="" src="' + pic.thumb + '">');
                    if (row.children.length > 7) row.lastElementChild.remove();
                }
            });
            if (!photos.length) {
                if (bad) pickText('The photos could not be read', 'Take the card out, put it back and choose it again.');
                else pickText('No photos found', 'Choose the card itself, or the folder the photos are in.');
                return;
            }
            groups.forEach(function (g) { g.items.forEach(function (p) { if (p.thumb) URL.revokeObjectURL(p.thumb); }); });
            photos.sort(function (a, b) { return a.key < b.key ? -1 : 1; });
            looking('Matching them with your bookings', 0, 0, 'Almost done');
            await getSessions();
            has = {};
            groups = split(photos);
            // Opened from a client's page: the newest photos with no booking are most likely theirs
            var newest = groups[groups.length - 1];
            if (only && session(only) && !newest.code) newest.code = only;
            older = false;
            await Promise.all(groups.filter(function (g) { return g.code; }).map(function (g) { return check(g); }));
            looking('');
            pickText('Another card?', summary(found) + (bad ? ' ' + many(bad, 'file') + ' could not be read.' : ''), true);
            drawShoots();
            $('tw-shoots').scrollIntoView({ block: 'start', behavior: 'smooth' });
        } catch (e) {
            pickText('The card could not be read', 'Take it out, put it back and choose it again.');
        } finally {
            reading = false;
            looking('');
            $('tw-choose').disabled = false;
        }
    }

    function summary(found) {
        var out = [], beside = found.raws.length - found.only.length;
        if (found.jpgs.length) out.push(many(found.jpgs.length, 'JPG') + ' found' + (beside ? '. The RAWs beside them are left alone.' : '.'));
        if (found.only.length) out.push(many(found.only.length, 'photo') + (found.only.length === 1 ? ' in RAW only: the JPG inside it is sent.' : ' in RAW only: the JPG inside each one is sent.'));
        return out.join(' ');
    }

    function pickText(title, text, small) {
        $('tw-pick-title').textContent = title;
        $('tw-pick-text').textContent = text;
        $('tw-pick').classList.toggle('is-small', !!small);
        $('tw-choose').textContent = small ? 'Choose another card' : 'Choose the card';
    }

    // ── Which shoot is whose ─────────────────────────────────────

    async function getSessions() {
        try { sessions = (await api('card/sessions')).sessions; } catch (e) { /* the last list stays */ }
    }
    var session = function (code) { return sessions.find(function (s) { return s.code === code; }) || null; };
    function minutes(s) { var m = /^(\d\d):(\d\d)$/.exec(s.time || ''); return m ? m[1] * 60 + +m[2] : null; }
    function bookedOn(day) { return sessions.filter(function (s) { return s.date === day; }).sort(function (a, b) { return (minutes(a) || 0) - (minutes(b) || 0); }); }

    /** The booking that had started by then (up to 20 minutes early counts). */
    function suggest(date) {
        var list = bookedOn(ymd(date)), at = date.getHours() * 60 + date.getMinutes();
        if (list.length < 2) return list.length ? list[0].code : '';
        if (list.some(function (s) { return minutes(s) === null; })) return list.some(function (s) { return s.code === only; }) ? only : '';   // can't tell them apart
        var started = list.filter(function (s) { return minutes(s) <= at + 20; });
        return (started.pop() || list[0]).code;
    }

    /** A pause starts a new group; groups for the same client go back together. */
    function split(photos) {
        var out = [], last = null;
        photos.forEach(function (p) {
            var g = out[out.length - 1];
            if (!g || p.date - last > GAP * 60000 || ymd(p.date) !== ymd(last)) out.push(g = { items: [], code: suggest(p.date) });
            g.items.push(p);
            last = p.date;
        });
        return out.reduce(function (all, g) {
            var before = all[all.length - 1], end = before && before.items[before.items.length - 1].date, start = g.items[0].date;
            var booked = bookedOn(ymd(start)).length;
            if (before && ymd(end) === ymd(start) && before.code === g.code && (g.code || !booked) && start - end <= FAR * 60000) before.items = before.items.concat(g.items);
            else all.push(g);
            return all;
        }, []);
    }

    /** What the client already has: those are ticked off and not sent again. */
    async function check(g) {
        if (!g.code) return;
        try { has[g.code] = await api('card/' + encodeURIComponent(g.code)); } catch (e) { return; }
        // By moment and name, so a RAW and its JPG count as one photo
        var same = function (key) { var k = key.split('|'); return k[0] + '|' + stem(k[1]); };
        var keys = new Set(has[g.code].keys.map(same)), names = new Set(has[g.code].names.map(stem));
        g.items.forEach(function (p) {
            var was = p.there;
            p.there = keys.has(same(p.key)) || names.has(stem(p.name));
            if (p.there) p.on = false; else if (was) p.on = true;
        });
    }

    function tile(p, i) {
        var state = p.there && !p.on ? 'Already sent or on the way' : p.on ? 'Will be sent' : 'Left out';
        return '<div class="tw-tile' + (p.on ? ' is-on' : '') + (p.there && !p.on ? ' is-there' : '') + '" data-i="' + i + '">' +
            '<button type="button" class="tw-tile__main" data-do="tick" aria-pressed="' + !!p.on + '" aria-label="' + esc(p.shown) + '. ' + state + '" title="' + state + '">' +
            (p.thumb ? '<img loading="lazy" alt="" src="' + p.thumb + '" style="--rot:' + p.turn + 'deg">' : '') + '</button>' +
            '<span class="tw-tile__mark" aria-hidden="true">✓</span><span class="tw-tile__name">' + esc(p.shown) + '</span>' +
            (i ? '<button type="button" class="tw-tile__split" data-do="split">New shoot from here</button>' : '') + '</div>';
    }

    function shootHtml(g, n) {
        var s = session(g.code), a = g.items[0].date, b = g.items[g.items.length - 1].date, h = has[g.code];
        var on = g.items.filter(function (p) { return p.on; }).length, there = g.items.filter(function (p) { return p.there; }).length;
        var others = bookedOn(ymd(a)).filter(function (x) {
            var m = minutes(x);
            return x.code !== g.code && m !== null && m > a.getHours() * 60 + a.getMinutes() + 10 && m < b.getHours() * 60 + b.getMinutes();
        });
        var hint = [];
        if (others.length) hint.push(esc(others.map(function (x) { return x.name; }).join(', ')) + ' was booked during this time too. If some photos are theirs, point at their first photo and press <strong>New shoot from here</strong>.');
        if (h && h.submitted) hint.push(esc(s ? first(s.name) : 'This client') + ' has already sent their choices. New photos will show on their page as ones they can add.');
        return '<section class="tw-shoot" data-g="' + n + '"><div class="tw-shoot__head">' +
            '<div class="tw-shoot__when"><strong>' + clock(a) + (clock(a) === clock(b) ? '' : ' to ' + clock(b)) + '</strong><span>' + many(g.items.length, 'photo') + (there ? ', ' + there + ' already sent or on the way' : '') + '</span></div>' +
            '<button type="button" class="tw-who' + (s ? '' : ' is-empty') + '" data-do="who">' + (s ? '<strong>' + esc(s.name) + '</strong><span>' + esc(when(s)) + ' · Change</span>' : '<strong>Choose the client</strong><span>No booking found at this time</span>') + '</button></div>' +
            hint.map(function (t) { return '<p class="tw-hint">' + t + '</p>'; }).join('') +
            '<div class="tw-tools"><button type="button" class="tw-link" data-do="all">Select all</button><button type="button" class="tw-link" data-do="none">Select none</button>' +
            (n && ymd(groups[n - 1].items[0].date) === ymd(a) ? '<button type="button" class="tw-link" data-do="join">Join to the shoot before it</button>' : '') + '</div>' +
            '<div class="tw-grid">' + g.items.map(tile).join('') + '</div>' +
            '<div class="tw-go">' + goHtml(g, on) + '</div></section>';
    }

    function goHtml(g, on) {
        var s = session(g.code);
        if (!s) return '<button type="button" class="tf2-btn tf2-btn--primary tf2-btn--lg" data-do="who">Choose the client</button><span class="tw-muted">Then upload.</span>';
        return '<button type="button" class="tf2-btn tf2-btn--primary tf2-btn--lg" data-do="go"' + (on ? '' : ' disabled') + '>' +
            (on ? 'Upload ' + many(on, 'photo') + ' for ' + esc(s.name) : 'Nothing selected') + '</button>' +
            '<span class="tw-muted">For culling. ' + esc(first(s.name)) + ' is not emailed until you say so.</span>';
    }

    function when(s) {
        var d = /^(\d{4})-(\d\d)-(\d\d)$/.exec(s.date || ''), t = minutes(s), out = [];
        if (d && +d[1]) out.push(new Date(+d[1], d[2] - 1, +d[3]).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' }));
        if (t !== null) out.push(clock(new Date(2000, 0, 1, Math.floor(t / 60), t % 60)));
        if (s.type) out.push(s.type);
        return out.join(' · ');
    }

    /** Newest day first; earlier days wait behind a button. */
    function drawShoots() {
        var days = [], html = '';
        groups.forEach(function (g, n) {
            var d = ymd(g.items[0].date), day = days.find(function (x) { return x.d === d; });
            if (!day) days.unshift(day = { d: d, date: g.items[0].date, list: [] });
            day.list.push(n);
        });
        days.sort(function (a, b) { return a.d < b.d ? 1 : -1; });
        days.slice(0, older ? days.length : 1).forEach(function (day) {
            html += '<h2 class="tw-day">' + (day.d === ymd(new Date()) ? 'Today, ' : '') + esc(day.date.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })) + '</h2>';
            day.list.forEach(function (n) { html += shootHtml(groups[n], n); });
        });
        var rest = days.length - 1;
        if (rest > 0 && !older) html += '<button type="button" class="tf2-btn tf2-btn--secondary tf2-btn--lg tw-older" data-do="older">Show ' + many(rest, 'earlier day') + ' on this card</button>';
        var keep = [].map.call(document.querySelectorAll('.tw-grid'), function (x) { return x.scrollTop; });
        $('tw-shoots').innerHTML = html;
        [].forEach.call(document.querySelectorAll('.tw-grid'), function (x, i) { x.scrollTop = keep[i] || 0; });
    }

    $('tw-shoots').addEventListener('click', async function (e) {
        var b = e.target.closest('[data-do]');
        if (!b) return;
        var act = b.dataset.do, box = b.closest('.tw-shoot'), n = box ? +box.dataset.g : -1, g = groups[n];
        if (act === 'older') { older = true; return drawShoots(); }
        var i = b.closest('.tw-tile') ? +b.closest('.tw-tile').dataset.i : -1;
        if (act === 'tick') {
            g.items[i].on = !g.items[i].on;
            b.closest('.tw-tile').outerHTML = tile(g.items[i], i);
            box.querySelector('[data-i="' + i + '"] .tw-tile__main').focus();
            box.querySelector('.tw-go').innerHTML = goHtml(g, g.items.filter(function (p) { return p.on; }).length);
        } else if (act === 'all' || act === 'none') {
            g.items.forEach(function (p) { p.on = act === 'all' && !p.there; });
            drawShoots();
        } else if (act === 'split') {
            var tail = g.items.splice(i);
            var next = { items: tail, code: '' }, code = suggest(tail[0].date);
            if (code !== g.code) next.code = code;
            tail.forEach(function (p) { p.there = false; p.on = true; });
            groups.splice(n + 1, 0, next);
            await check(next);
            drawShoots();
        } else if (act === 'join') {
            var before = groups[n - 1];
            before.items = before.items.concat(g.items);
            groups.splice(n, 1);
            g.items.forEach(function (p) { if (p.there) { p.there = false; p.on = true; } });
            await check(before);
            drawShoots();
        } else if (act === 'who') chooseClient(g);
        else if (act === 'go') { b.disabled = true; await start(g); drawShoots(); }
    });

    // ── Choosing the client ──────────────────────────────────────

    var choosing = null;
    async function chooseClient(g) {
        choosing = g;
        $('tw-search').value = '';
        drawClients();
        $('tw-clients').showModal();
        $('tw-search').focus();
        await getSessions();   // one made a minute ago in another tab shows up
        if (choosing) drawClients();
    }
    function drawClients() {
        var q = $('tw-search').value.trim().toLowerCase(), day = ymd(choosing.items[0].date), at = choosing.items[0].date.getTime();
        var row = function (s) { return '<button type="button" class="tw-client" data-code="' + esc(s.code) + '"><strong>' + esc(s.name) + '</strong><span>' + esc(when(s)) + '</span></button>'; };
        var hit = sessions.filter(function (s) { return !q || (s.name + ' ' + s.code).toLowerCase().indexOf(q) >= 0; });
        var same = hit.filter(function (s) { return s.date === day; });
        var far = function (s) { var t = Date.parse(s.date + 'T12:00:00'); return isNaN(t) ? Infinity : Math.abs(t - at); };
        var rest = hit.filter(function (s) { return s.date !== day; }).sort(function (a, b) { return far(a) < far(b) ? -1 : far(a) > far(b) ? 1 : 0; }).slice(0, 60);
        $('tw-client-list').innerHTML = (same.length ? '<h3>Booked that day</h3>' + same.map(row).join('') : '') +
            (rest.length ? '<h3>' + (same.length ? 'Other days' : 'Closest to that day first') + '</h3>' + rest.map(row).join('') : '') +
            (hit.length ? '' : '<p class="tw-muted" style="padding:12px">No client by that name.</p>') +
            '<p style="padding:4px 12px"><a href="' + esc(root.dataset.new) + '" target="_blank" rel="noopener">Not booked? Add them as a new session</a></p>';
    }
    $('tw-search').addEventListener('input', drawClients);
    $('tw-clients-close').addEventListener('click', function () { $('tw-clients').close(); });
    $('tw-clients').addEventListener('close', function () { choosing = null; });
    $('tw-client-list').addEventListener('click', async function (e) {
        var b = e.target.closest('[data-code]'), g = choosing;
        if (!b || !g) return;
        g.code = b.dataset.code;
        g.items.forEach(function (p) { if (p.there) { p.there = false; p.on = true; } });
        $('tw-clients').close();
        await check(g);
        drawShoots();
    });

    // ── Sending ──────────────────────────────────────────────────

    // A shoot being sent: { code, name, total, done, sent, emailed, strip }
    // A photo: { id, code, key, name, state: 'read' | 'ready' | 'bad', why, blob }
    var sends = [], photos = [], trouble = '', elsewhere = false, kept = true;
    var of = function (code, state) { return photos.filter(function (p) { return p.code === code && (!state || p.state === state); }); };

    async function start(g) {
        var s = session(g.code), list = g.items.filter(function (p) { return p.on; });
        var send = sends.find(function (x) { return x.code === g.code; });
        if (!send) sends.unshift(send = { code: s.code, name: s.name, total: 0, done: 0, lost: 0, strip: [] });
        send.info = has[g.code] || send.info || null;
        send.emailed = false;
        send.finished = false;
        var added = [];
        list.forEach(function (p) {
            p.on = false;
            p.there = true;
            var id = s.code + '|' + p.key, old = photos.find(function (x) { return x.id === id; });
            if (old && old.state !== 'bad') return;
            if (old) photos.splice(photos.indexOf(old), 1); else send.total++;
            added.push({ id: id, code: s.code, key: p.key, name: p.name, state: 'read', from: p });
        });
        photos = photos.concat(added);
        await saveSend(send);
        drawSends();
        awake();
        $('tw-sending').scrollIntoView({ block: 'start', behavior: 'smooth' });
        prepare();
    }

    async function saveSend(s) {
        if (!db) return;
        try { await store('shoots', 'put', { code: s.code, name: s.name, total: s.total, done: s.done, emailed: !!s.emailed, info: s.info || null }); } catch (e) { kept = false; }
    }

    /** Full size on the card, 1600 px here. Upright, whatever way the camera was held. */
    async function shrink(file, turn) {
        var bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
        var k = Math.min(1, EDGE / Math.max(bmp.width, bmp.height)), w = Math.round(bmp.width * k), h = Math.round(bmp.height * k);
        try {
            var c = document.createElement('canvas'), x = c.getContext('2d'), side = turn === 90 || turn === 270;
            c.width = side ? h : w;
            c.height = side ? w : h;
            x.imageSmoothingQuality = 'high';
            x.translate(c.width / 2, c.height / 2);
            x.rotate((turn || 0) * Math.PI / 180);
            x.drawImage(bmp, -w / 2, -h / 2, w, h);
            var blob = await new Promise(function (yes) { c.toBlob(yes, 'image/jpeg', QUALITY); });
            if (!blob) throw new Error('The photo could not be made smaller');
            return blob;
        } finally { bmp.close(); }
    }

    var preparing = 0;
    function prepare() {
        while (preparing < PREPARE) {
            var p = photos.find(function (x) { return x.state === 'read' && !x.busy; });
            if (!p) break;
            preparing++;
            p.busy = true;
            readOne(p).finally(function () { preparing--; prepare(); drawSends(); });
        }
    }
    async function readOne(p) {
        try {
            var file = p.from.file, blob, turn = 0;
            var bytes = p.from.pics ? await inside(file, p.from.pics) : await file.arrayBuffer();   // the card is only needed for this line
            if (p.from.pics && !(readExif(bytes) || {}).turn) turn = p.from.turn;   // the RAW knows which way up, unless the JPG says so itself
            blob = await shrink(new Blob([bytes], { type: 'image/jpeg' }), turn);
            if (photos.indexOf(p) < 0) return;   // stopped meanwhile
            if (db) {
                try { await store('photos', 'put', { id: p.id, code: p.code, key: p.key, name: p.name, blob: blob }); }
                catch (e) { kept = false; p.blob = blob; }   // disk full: held in memory, still sent
            } else p.blob = blob;
            var s = sends.find(function (x) { return x.code === p.code; });
            if (s && s.strip.length < 14) s.strip.push(URL.createObjectURL(blob));
            p.state = 'ready';
        } catch (e) {
            p.state = 'bad';
            p.unread = true;
            p.why = e && (e.name === 'NotFoundError' || e.name === 'NotReadableError') ? 'the card was taken out too early' : e instanceof Refused ? e.message : 'this photo could not be read';
        }
        p.from = null;
        p.busy = false;
        send();
    }

    var sending = 0, resume = null;
    function send() {
        while (sending < SEND && !trouble && !elsewhere) {
            var p = photos.find(function (x) { return x.state === 'ready' && !x.busy; });
            if (!p) break;
            sending++;
            p.busy = true;
            sendOne(p).finally(function () { sending--; send(); drawSends(); });
        }
    }
    async function sendOne(p) {
        try {
            var blob = p.blob || ((await store('photos', 'get', p.id)) || {}).blob;
            if (!blob) throw new Refused('it is no longer in this browser', 400);
            var fd = new FormData();
            fd.append('photo', blob, p.name);
            fd.append('source_key', p.key);
            await api('culling/' + encodeURIComponent(p.code) + '/upload-admin', { method: 'POST', body: fd });
            if (db) { try { await store('photos', 'delete', p.id); } catch (e) { /* sent again later and recognised */ } }
            var at = photos.indexOf(p);
            if (at < 0) return;
            photos.splice(at, 1);
            var s = sends.find(function (x) { return x.code === p.code; });
            s.done++;
            await saveSend(s);
            if (!of(p.code).some(function (x) { return x.state !== 'bad'; })) await finish(s);
        } catch (e) {
            p.busy = false;
            var st = e instanceof Refused ? e.status : 0;
            if (!st) pause('net');
            else if (st === 401 || st === 403) pause('login');
            else if (st === 507 || st < 500 && st !== 429 && st !== 408) { p.state = 'bad'; p.why = e.message; }
            else {
                p.tries = (p.tries || 0) + 1;
                if (p.tries >= 6) { p.state = 'bad'; p.why = e.message; p.tries = 0; }
                else pause('site');
            }
        }
    }

    /** Stops for a moment, then carries on by itself. */
    function pause(why) {
        if (trouble) return;
        trouble = why;
        resume = async function () {
            if (!resume) return;
            resume = null;
            if (trouble === 'login') { try { await renew(); } catch (e) { /* asked again next time */ } }
            trouble = '';
            send();
            drawSends();
        };
        setTimeout(function (r) { if (resume === r) r(); }, why === 'net' ? 6000 : 12000, resume);
        drawSends();
    }
    window.addEventListener('online', function () { if (resume) resume(); });
    window.addEventListener('focus', function () { if (resume) resume(); });

    /** All there: put in the order they were taken, and offer the email. */
    async function finish(s) {
        try {
            await api('card/' + encodeURIComponent(s.code) + '/arrange', { method: 'POST', body: new FormData() });
            s.info = await api('card/' + encodeURIComponent(s.code));
        } catch (e) { /* done again before the email */ }
        s.finished = true;
        await saveSend(s);
        awake();
    }

    var frame = 0, TITLE = document.title;
    function drawSends() {
        if (frame) return;
        frame = setTimeout(function () { frame = 0; paint(); }, 120);   // not requestAnimationFrame: that stops when the window is hidden
    }
    function paint() {
        var html = sends.map(function (s, n) {
            var bad = of(s.code, 'bad'), left = of(s.code).length - bad.length, all = s.total, done = !left, f = esc(first(s.name)), i = s.info || {};
            var out = '<section class="tw-send' + (done && !bad.length ? ' is-done' : '') + '" data-s="' + n + '"><div class="tw-send__top"><strong>' + esc(s.name) + '</strong><b>' + s.done + ' of ' + all + '</b></div>' +
                '<div class="tw-bar" role="progressbar" aria-valuemin="0" aria-valuemax="' + all + '" aria-valuenow="' + s.done + '" aria-label="Photos uploaded for ' + esc(s.name) + '"><i style="width:' + (all ? Math.floor(100 * s.done / all) : 0) + '%"></i></div>';
            if (left) out += '<div class="tw-go"><span class="tw-muted">' + (trouble ? 'Waiting' : 'Uploading') + '. ' + f + ' has not been emailed.</span><button type="button" class="tw-link" data-do="stop">Stop</button></div>';
            if (done && s.done) out += '<div class="tw-done' + (bad.length ? ' is-part' : '') + '"><span aria-hidden="true">' + (bad.length ? '!' : '✓') + '</span><div><strong>' + (bad.length ? 'Upload finished, ' + many(bad.length, 'photo') + ' missing' : 'Upload complete') + '</strong>' +
                (bad.length ? s.done + ' of ' + all + ' photos are' : all === 1 ? 'The photo is' : 'All ' + all + ' photos are') + ' on the website for ' + esc(s.name) + '.' +
                (s.emailed || i.submitted || i.has_email === false ? '' : ' Next: check their page, then email ' + f + '.') + '</div></div>';
            if (done && s.emailed) out += '<div class="tw-done" id="tw-mailed-' + n + '"><span aria-hidden="true">✉</span><div><strong>Email sent to ' + f + '</strong>' +
                (i.mail && i.mail.ok ? 'To ' + esc(i.mail.to) + ' at ' + esc(i.mail.at) + '. ' : '') + 'Their page is open for choosing.</div></div>';
            else if (done && s.mailError) out += '<div class="tw-done is-bad" role="alert"><span aria-hidden="true">!</span><div><strong>Email not sent</strong>' + esc(s.mailError) + '</div></div>';
            if (i.photos) out += '<p class="tw-inc">' + f + ' can choose <strong>' + (i.photos.unlimited ? 'every photo' : many(i.photos.included, 'photo')) + '</strong>' + (i.photos.changed ? '<span class="tw-muted">Package: ' + i.photos.package + '</span>' : '') + (i.photos.unlimited ? '' : '<button type="button" class="tw-link" data-do="inc">Change</button>') + '</p>';
            if (bad.length) out += '<p class="tw-bad">' + many(bad.length, 'photo') + ' not sent: ' + esc(bad[0].why) + '. ' + esc(bad.slice(0, 6).map(function (p) { return p.name; }).join(', ')) + (bad.length > 6 ? ' and ' + (bad.length - 6) + ' more' : '') + '. ' +
                (bad.some(function (p) { return !p.unread; }) ? '<button type="button" class="tw-link" data-do="retry">Try again</button>' : 'Choose the card again to send ' + (bad.length === 1 ? 'it.' : 'them.')) + '</p>';
            if (done && s.done) {
                out += '<div class="tw-go">';
                if (s.emailed) out += '<button type="button" class="tf2-btn tf2-btn--secondary tf2-btn--lg" data-do="email"' + (s.mailing ? ' disabled' : '') + '>' + (s.mailing ? 'Sending the email' : 'Send it again') + '</button>';
                else if (i.submitted) out += '<span class="tw-muted">' + f + ' has already sent their choices, so there is no email to send. They can still add these photos on their page.</span>';
                else if (i.has_email === false) out += '<span class="tw-muted">There is no email address for ' + f + '. Open their page and send them the link.</span>';
                else out += '<button type="button" class="tf2-btn tf2-btn--success tf2-btn--lg" data-do="email"' + (s.mailing ? ' disabled' : '') + '>' + (s.mailing ? 'Sending the email' : (i.emailed ? 'Email ' + f + ' again: photos ready to choose' : 'Email ' + f + ': photos ready to choose')) + '</button>';
                if (i.page) out += '<a class="tf2-btn tf2-btn--secondary tf2-btn--lg" href="' + esc(i.page) + '" target="_blank" rel="noopener">See their page</a>';
                if (!s.emailed && !s.mailError && i.mail) out += '<span class="tw-muted">' + (i.mail.ok ? 'Last email sent to ' + esc(i.mail.to) + ' at ' + esc(i.mail.at) : 'The last email could not be sent') + '.</span>';
                if (!s.emailed && !i.emailed && !i.submitted) out += '<span class="tw-muted">Only you can open it until you email them.</span>';
                out += '<button type="button" class="tw-link" data-do="close">' + (s.emailed || i.submitted ? 'Done' : 'Close, no email') + '</button></div>';
            } else if (done && !left) out += '<div class="tw-go"><button type="button" class="tw-link" data-do="close">Close</button></div>';
            if (s.note) out += '<p class="tw-bad">' + esc(s.note) + '</p>';
            if (s.strip.length) out += '<div class="tw-strip">' + s.strip.map(function (u) { return '<img alt="" src="' + u + '">'; }).join('') + '</div>';
            return out + '</section>';
        }).join('');
        if (html !== paint.last) {
            var at = document.activeElement, box = at && at.closest && at.closest('.tw-send'), back = box && at.dataset.do ? '[data-s="' + box.dataset.s + '"] [data-do="' + at.dataset.do + '"]' : '';
            $('tw-sending').innerHTML = paint.last = html;
            if (back && document.querySelector(back)) document.querySelector(back).focus();
        }
        notice();
        // Seen from another tab, or across the room
        var busy = photos.filter(function (p) { return p.state !== 'bad'; }).length, up = sends.reduce(function (n, s) { return n + s.done; }, 0), sum = sends.reduce(function (n, s) { return n + s.total; }, 0);
        document.title = busy ? up + ' of ' + sum + ' uploaded' : sends.some(function (s) { return s.done && !s.emailed; }) ? '✓ Upload complete' : TITLE;
    }

    function notice() {
        var toRead = photos.filter(function (p) { return p.state === 'read'; }).length, left = photos.filter(function (p) { return p.state !== 'bad'; }).length;
        var text = '', cls = '';
        if (elsewhere) text = 'This page is open in another tab, and that one is uploading. Use that tab.';
        else if (toRead) { text = 'Keep the card in: ' + many(toRead, 'photo') + ' left to read.'; cls = 'is-busy'; }
        else if (left) { text = 'You can take the card out. The upload carries on; keep the laptop open' + (kept && db ? '.' : ' and do not close this page.'); cls = 'is-good'; }
        if (trouble && left && !elsewhere) {
            var more = trouble === 'net' ? 'No internet right now. It carries on by itself when it is back.' : trouble === 'site' ? 'The website is not answering. Trying again by itself.' : '';
            if (more) text += ' ' + more;
        }
        var el = $('tw-notice');
        el.className = 'tw-notice ' + cls;
        if (el.textContent !== text) el.textContent = text;
        if (trouble === 'login' && left) el.innerHTML = esc(text) + ' You were logged out. <a href="' + esc(root.dataset.login) + '" target="_blank" rel="noopener">Log in again</a>, then come back to this tab.';
        el.hidden = !text;
    }

    $('tw-sending').addEventListener('click', async function (e) {
        var b = e.target.closest('[data-do]');
        if (!b) return;
        var s = sends[+b.closest('.tw-send').dataset.s], act = b.dataset.do;
        if (act === 'stop') {
            var left = of(s.code).length;
            if (!confirm('Stop sending the other ' + many(left, 'photo') + ' for ' + s.name + '?\n\nThe ' + s.done + ' already on the website stay there.')) return;
            await drop(s.code);
            s.total = s.done;
            groups.forEach(function (g) { if (g.code === s.code) check(g).then(drawShoots); });
            if (s.done) await finish(s); else await forget(s);
        } else if (act === 'retry') {
            of(s.code, 'bad').forEach(function (p) { if (!p.unread) { p.state = 'ready'; p.why = ''; } });
            send();
        } else if (act === 'inc') { return askPhotos(s);
        } else if (act === 'close') {
            await drop(s.code);
            await forget(s);
        } else if (act === 'email' && !s.mailing) {
            if (s.emailed && !confirm('Send the email to ' + s.name + ' again?')) return;
            s.mailing = true;
            s.mailError = '';
            paint();
            try {
                await api('card/' + encodeURIComponent(s.code) + '/arrange', { method: 'POST', body: new FormData() });
                var r = await api('culling/' + encodeURIComponent(s.code) + '/admin-ready', { method: 'POST', body: new FormData() });
                s.emailed = !!r.emailed;
                if (!r.emailed && r.has_email) s.mailError = 'Your website\'s email service refused it. Check your email plugin, then press the button again.';
                if (!r.has_email) s.info = Object.assign({}, s.info, { has_email: false });
                try { s.info = await api('card/' + encodeURIComponent(s.code)); } catch (e) { /* the address and time are only left out */ }
            } catch (err) { s.mailError = err instanceof Refused ? err.message + '. Try again.' : 'The internet dropped, so it may not have gone. Try again when it is back.'; }
            s.mailing = false;
            await saveSend(s);
        }
        drawSends();
        awake();
    });

    // How many photos this client can choose: more when they paid for more on the day
    var counting = null;
    function askPhotos(s) {
        counting = s;
        $('tw-inc-title').textContent = 'How many photos can ' + first(s.name) + ' choose?';
        $('tw-inc-text').textContent = 'Without paying extra. Their package includes ' + s.info.photos.package + '.';
        $('tw-inc-n').value = s.info.photos.included;
        $('tw-inc-bad').hidden = true;
        $('tw-inc').showModal();
        $('tw-inc-n').select();
    }
    $('tw-inc-close').addEventListener('click', function () { $('tw-inc').close(); });
    $('tw-inc').addEventListener('click', function (e) {
        var add = e.target.dataset.add;
        if (add) $('tw-inc-n').value = Math.min(998, Math.max(1, (parseInt($('tw-inc-n').value, 10) || 0) + +add));
    });
    $('tw-inc-form').addEventListener('submit', async function (e) {
        e.preventDefault();
        var s = counting, fd = new FormData(), save = $('tw-inc-save');
        fd.append('included', $('tw-inc-n').value);
        save.disabled = true;
        try {
            var r = await api('card/' + encodeURIComponent(s.code) + '/included', { method: 'POST', body: fd });
            s.info = Object.assign({}, s.info, { photos: r.photos });
            await saveSend(s);
            $('tw-inc').close();
        } catch (err) {
            $('tw-inc-bad').textContent = err instanceof Refused ? err.message : 'No internet, so it was not saved. Try again.';
            $('tw-inc-bad').hidden = false;
        }
        save.disabled = false;
        drawSends();
    });

    async function drop(code) {
        var gone = of(code);
        photos = photos.filter(function (p) { return p.code !== code; });
        if (db) for (var i = 0; i < gone.length; i++) { try { await store('photos', 'delete', gone[i].id); } catch (e) { /* next time */ } }
    }
    async function forget(s) {
        sends = sends.filter(function (x) { return x !== s; });
        if (db) { try { await store('shoots', 'delete', s.code); } catch (e) { /* next time */ } }
    }

    // ── While it works ───────────────────────────────────────────

    var working = function () { return !elsewhere && photos.some(function (p) { return p.state !== 'bad'; }); };
    var lamp = null;
    /** Keeps the laptop from going to sleep while photos are going up. */
    async function awake() {
        if (!navigator.wakeLock) return;
        try {
            if (working() && !lamp && document.visibilityState === 'visible') {
                lamp = await navigator.wakeLock.request('screen');
                lamp.addEventListener('release', function () { lamp = null; });
            } else if (!working() && lamp) await lamp.release();
        } catch (e) { lamp = null; }
    }
    document.addEventListener('visibilitychange', awake);
    window.addEventListener('beforeunload', function (e) { if (working()) { e.preventDefault(); e.returnValue = ''; } });

    // ── Choosing the card ────────────────────────────────────────

    // This way the browser itself goes through the card first, and says nothing until it is done
    function byList() {
        $('tw-folder').click();
        looking('Waiting for the card', 0, 0, 'Your browser is going through the card. A full card can take a minute.');
        $('tw-look').scrollIntoView({ block: 'nearest' });
    }
    $('tw-folder').addEventListener('cancel', function () { if (!reading) looking(''); });

    $('tw-choose').addEventListener('click', async function () {
        if (!window.showDirectoryPicker) return byList();
        var dir;
        try { dir = await window.showDirectoryPicker({ id: 'tweller-card', mode: 'read' }); }
        catch (e) { if (e.name !== 'AbortError') byList(); return; }
        load(function () { return walk(dir, { jpgs: [], raws: [] }); });
    });
    $('tw-choose-other').addEventListener('click', byList);
    $('tw-folder').addEventListener('change', function () {
        var files = [].slice.call(this.files);
        this.value = '';
        if (files.length) load(async function () { return sift(files); });
        else if (!reading) looking('');
    });
    var pick = $('tw-pick');
    ['dragover', 'dragleave', 'drop'].forEach(function (t) { pick.addEventListener(t, function (e) { e.preventDefault(); pick.classList.toggle('is-over', t === 'dragover'); }); });
    pick.addEventListener('drop', function (e) {
        var items = [].slice.call(e.dataTransfer.items || []), files = [].slice.call(e.dataTransfer.files);
        var hs = items[0] && items[0].getAsFileSystemHandle ? items.map(function (i) { return i.getAsFileSystemHandle(); }) : null;
        load(async function () {
            if (!hs) return sift(files);
            var found = { jpgs: [], raws: [] };
            for (var h of await Promise.all(hs)) {
                if (!h) continue;
                if (h.kind === 'directory') await walk(h, found);
                else if (JPG.test(h.name)) found.jpgs.push({ h: h, dir: '' });
                else if (RAW.test(h.name)) found.raws.push({ h: h, dir: '' });
            }
            return found;
        });
    });

    // ── Start: carry on with what was left ───────────────────────

    async function boot() {
        if (navigator.locks) {
            var mine = await new Promise(function (yes) {
                navigator.locks.request('tweller-card', { ifAvailable: true }, function (lock) {
                    yes(!!lock);
                    return lock ? new Promise(function () {}) : null;   // held as long as this tab is open
                }).catch(function () { yes(true); });
            });
            if (!mine) { elsewhere = true; pick.hidden = true; return notice(); }
        }
        db = await openDb();
        if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {});
        if (db) {
            try {
                var was = await store('shoots', 'getAll'), left = await store('photos', 'getAll');
                sends = was.map(function (s) {
                    var mine = left.filter(function (p) { return p.code === s.code; });
                    s.strip = mine.slice(0, 14).map(function (p) { return URL.createObjectURL(p.blob); });
                    if (s.done + mine.length < s.total) {   // closed before the card was read to the end
                        s.note = many(s.total - s.done - mine.length, 'photo') + ' had not been read from the card yet. Choose the card again to send the rest.';
                        s.total = s.done + mine.length;
                    }
                    return s;
                });
                photos = left.map(function (p) { return { id: p.id, code: p.code, key: p.key, name: p.name, state: 'ready' }; })
                    .filter(function (p) { return sends.some(function (s) { return s.code === p.code; }); });
                sends = sends.filter(function (s) { return s.total || s.note; });
            } catch (e) { db = null; }
        }
        paint();
        send();
        awake();
        sends.forEach(function (s) { if (!of(s.code).length && s.done) finish(s).then(drawSends); });
    }
    boot();
})();
