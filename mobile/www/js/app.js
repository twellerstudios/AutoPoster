/**
 * Tweller Bookings Mobile — app shell (v0.2).
 *
 * Screens:
 *   Home     — pipeline dashboard: stats, up-next shoots, needs-attention
 *   Clients  — every session, searchable, filterable by stage
 *   Session  — full detail: info, payment, culling, gallery, timeline, notes
 *            → Upload for Culling (watermarked proofs, resized on-device)
 *            → Deliver to Gallery (finished photos, full resolution)
 *   Uploads  — persistent queue with exact data estimates + Wi-Fi guard
 *   Settings — site URL + API key (same as the Lightroom plugin)
 */
(function () {
    'use strict';

    var view = document.getElementById('view');
    var state = {
        settings: {
            siteUrl: localStorage.getItem('tb_site') || 'https://www.twellerstudios.com',
            apiKey: localStorage.getItem('tb_key') || '',
            wifiOnly: localStorage.getItem('tb_wifi_only') !== '0'
        },
        clients: [],          // cached full session list
        clientFilter: { search: '', stage: '_albums', type: '' },
        up: null,             // the upload going on: { at, of, stop }
        backup: null,         // the card being copied to the drive
        tasks: [],            // copying to the phone, going on now
        q: {},                // what is in Uploads, counted by client and kind
        pendingApps: 0        // print-partner applications waiting on a decision
    };

    TwellerApi.configure(state.settings.siteUrl, state.settings.apiKey);

    // ── Stage + payment presentation ─────────────────────────────

    var STAGE_META = {
        booked:    { label: 'Reserved',        pill: 'gray' },
        confirmed: { label: 'Confirmed',       pill: 'blue' },
        imported:  { label: 'Imported',        pill: 'purple' },
        culling:   { label: 'Client choosing', pill: 'gold' },
        culled:    { label: 'Selections in',   pill: 'gold' },
        editing:   { label: 'Editing',         pill: 'purple' },
        edited:    { label: 'Edited',          pill: 'purple' },
        exporting: { label: 'Exporting',       pill: 'blue' },
        exported:  { label: 'Exported',        pill: 'blue' },
        uploading: { label: 'Uploading',       pill: 'blue' },
        uploaded:  { label: 'Gallery ready',   pill: 'blue' },
        delivered: { label: 'Delivered',       pill: 'green' },
        cancelled: { label: 'Cancelled',       pill: 'red' }
    };
    var PAY_META = {
        pending:   { label: 'Unpaid',        pill: 'red' },
        verifying: { label: 'Verify receipt',pill: 'gold' },
        deposit:   { label: 'Deposit paid',  pill: 'blue' },
        paid:      { label: 'Paid in full',  pill: 'green' }
    };
    function stageMeta(key) { return STAGE_META[key] || { label: key || '—', pill: 'gray' }; }
    function payMeta(key)   { return PAY_META[key]   || { label: key || '—', pill: 'gray' }; }

    function stagePill(key) {
        var m = stageMeta(key);
        return '<span class="pill pill--' + m.pill + '"><span class="pill__dot"></span>' + esc(m.label) + '</span>';
    }
    function payPill(key) {
        var m = payMeta(key);
        return '<span class="pill pill--' + m.pill + '">' + esc(m.label) + '</span>';
    }

    // ── Tiny IndexedDB queue (blobs survive app restarts) ────────

    var DB;
    function db() {
        if (DB) return Promise.resolve(DB);
        return new Promise(function (resolve, reject) {
            var req = indexedDB.open('tweller-queue', 1);
            req.onupgradeneeded = function () {
                req.result.createObjectStore('queue', { keyPath: 'id', autoIncrement: true });
            };
            req.onsuccess = function () { DB = req.result; resolve(DB); };
            req.onerror = function () { reject(req.error); };
        });
    }
    function qAll() {
        return db().then(function (d) {
            return new Promise(function (resolve) {
                var out = [];
                d.transaction('queue').objectStore('queue').openCursor().onsuccess = function (e) {
                    var c = e.target.result;
                    if (c) { out.push(c.value); c.continue(); } else resolve(out);
                };
            });
        });
    }
    function qPut(item) {
        return db().then(function (d) {
            return new Promise(function (resolve) {
                var tx = d.transaction('queue', 'readwrite');
                tx.objectStore('queue').put(item).onsuccess = function (e) { resolve(e.target.result); };
            });
        });
    }
    function qDelete(id) {
        return db().then(function (d) {
            d.transaction('queue', 'readwrite').objectStore('queue').delete(id);
        });
    }

    // ── Helpers ──────────────────────────────────────────────────

    function el(html) {
        var t = document.createElement('template');
        t.innerHTML = html.trim();
        return t.content.firstChild;
    }
    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }
    function toast(msg, ms) {
        var t = document.getElementById('toast');
        t.textContent = msg;
        t.style.display = 'block';
        clearTimeout(t._h);
        t._h = setTimeout(function () { t.style.display = 'none'; }, ms || 3200);
    }
    // Copy to the clipboard; falls back to a hidden textarea where the
    // async Clipboard API isn't allowed.
    function copyText(text, okMsg) {
        function fallback() {
            var ta = document.createElement('textarea');
            ta.value = text; ta.setAttribute('readonly', '');
            ta.style.position = 'fixed'; ta.style.opacity = '0';
            document.body.appendChild(ta); ta.select();
            var ok = false;
            try { ok = document.execCommand('copy'); } catch (e) {}
            ta.remove();
            if (ok) toast(okMsg || 'Copied.'); else prompt('Copy this:', text);
        }
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).then(function () { toast(okMsg || 'Copied.'); }, fallback);
        } else {
            fallback();
        }
    }
    function fmtMB(bytes) {
        return (bytes / 1048576).toFixed(1) + ' MB';
    }
    function initials(name) {
        var parts = String(name || '?').trim().split(/\s+/);
        return ((parts[0] || '')[0] || '?').toUpperCase() + ((parts[1] || '')[0] || '').toUpperCase();
    }
    function money(n) {
        n = parseFloat(n || 0);
        if (!n) return '—';
        return 'TT$' + n.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 });
    }
    function fmtDate(ymd) {
        if (!ymd) return 'No date';
        var d = new Date(ymd + 'T12:00:00');
        if (isNaN(d)) return ymd;
        return d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
    }
    function fmtDateShort(ymd) {
        if (!ymd) return 'No date';
        var d = new Date(ymd + 'T12:00:00');
        if (isNaN(d)) return ymd;
        return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
    }
    function fmtClock(hms) {
        if (!hms) return '';
        var d = new Date('2000-01-01T' + hms);
        if (isNaN(d)) return hms;
        return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    }
    function fmtStamp(mysql) {
        if (!mysql) return '';
        var d = new Date(mysql.replace(' ', 'T'));
        if (isNaN(d)) return mysql;
        return d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' · ' +
               d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    }
    function fmtTime(d) {
        return d ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '?';
    }
    function openExternal(url) {
        if (url) window.open(url, '_blank');
    }
    /** How the website is reached: 'wifi' (with internet), 'cellular', 'none' or 'unknown'. */
    async function connectionType() {
        var net = await TwellerWD.network();
        state.deadWifi = !!(net && net.deadWifi);   // on a Wi-Fi without internet, as the drive's
        state.noNet = net ? net.way === 'none' : !navigator.onLine;
        TwellerApi.setOffline(!!net && state.noNet);
        if (net && net.way !== 'unknown') return net.way;
        try {
            if (window.Capacitor && window.Capacitor.Plugins.Network) {
                var s = await window.Capacitor.Plugins.Network.getStatus();
                return s.connectionType; // 'wifi' | 'cellular' | 'none' | 'unknown'
            }
        } catch (e) {}
        if (navigator.connection && navigator.connection.type) return navigator.connection.type;
        return navigator.onLine ? 'unknown' : 'none';
    }

    function refreshHomeBadge(n) {
        var badge = document.getElementById('home-badge');
        badge.style.display = n ? '' : 'none';
        badge.textContent = n;
    }

    async function refreshBadge() {
        var items = await qAll();
        var pending = items.filter(function (i) { return i.status !== 'done'; }).length;
        state.q = {};
        items.forEach(function (i) {
            var c = state.q[keyOf(i)] = state.q[keyOf(i)] || { wait: 0, done: 0, error: 0, client: i.client || i.code };
            c[i.status === 'done' ? 'done' : i.status === 'error' ? 'error' : 'wait']++;
        });
        paintNow();
        var badge = document.getElementById('queue-badge');
        badge.style.display = pending ? '' : 'none';
        badge.textContent = pending;
    }

    var ICONS = {
        chev: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>',
        back: '<svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/></svg>',
        search: '<svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>',
        filter: '<svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/></svg>',
        gallery: '<svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>',
        phone: '<svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z"/></svg>',
        mail: '<svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/><polyline points="22,6 12,13 2,6"/></svg>',
        pin: '<svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>',
        cal: '<svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>',
        users: '<svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/></svg>',
        upload: '<svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>',
        star: '<svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>',
        link: '<svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>',
        folder: '<svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>',
        clock: '<svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>',
        film: '<svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polygon points="10 8 16 12 10 16 10 8"/></svg>',
        scan: '<svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/><path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/><line x1="3" y1="12" x2="21" y2="12"/></svg>'
    };

    // ═════════════════════════════════════════════════════════════
    //  WHAT IS GOING ON NOW: a bar above the tabs on every screen, and the
    //  phone's own notifications. Finished uploads stay in it until opened.
    // ═════════════════════════════════════════════════════════════

    var TYPES = {
        proof:    { name: 'Culling proofs', ready: 'Culling proofs ready' },
        gallery:  { name: 'Gallery · full quality', ready: 'Gallery photos uploaded' },
        preview:  { name: 'White background previews', ready: 'White background previews uploaded' },
        original: { name: 'White background originals', ready: 'White background originals uploaded' },
        raw:      { name: 'RAW files', ready: 'RAW files uploaded' }
    };
    function keyOf(i) { return i.code + '|' + (i.type || 'proof'); }

    /** t: { text, client, of, code?, type? }. Move it on with t.at and t.part (0 to 1), then paintNow(). */
    function startTask(t) {
        t.id = startTask.n = (startTask.n || 0) + 1;
        t.at = 0;
        t.part = 0;
        state.tasks.push(t);
        TwellerWD.askNotify();
        keepAwake();
        paintNow();
        return t;
    }
    function endTask(t) {
        state.tasks = state.tasks.filter(function (x) { return x !== t; });
        keepAwake();
        paintNow();
    }
    function taskFor(code, type) { return state.tasks.filter(function (t) { return t.code === code && t.type === type; })[0]; }
    function keepAwake() { TwellerWD.awake(!!(state.tasks.length || state.up || state.backup)); }

    /** Its photos are going up as they are made ready, so the upload is the one thing to show. */
    function inUpload(t) { return !!(t.feed && state.up && state.up.feed === t.feed); }
    /** The upload that is still getting photos for this client, or null. */
    function feedFor(key) { var f = state.up && state.up.feed; return f && f.key === key ? f : null; }
    function taskText(t) { return t.text + ' ' + Math.min(t.at + 1, t.of) + ' of ' + t.of; }
    function taskPart(t) { return t.of ? Math.min(1, (t.at + (t.part || 0)) / t.of) : 0; }

    function nowRows() {
        var rows = state.tasks.filter(function (t) { return !inUpload(t); }).map(function (t) { return { k: 't' + t.id, title: taskText(t), sub: t.client, part: taskPart(t), pic: t.pic, go: t.go || 'queue' }; });
        var up = state.up, b = state.backup;
        if (up) rows.push({ k: 'up', title: up.stop === 'user' ? 'Stopping...' : 'Uploading ' + Math.min(up.at + 1, up.of) + ' of ' + up.of, sub: up.item ? (up.item.client || up.item.code) + ' · ' + TYPES[up.item.type || 'proof'].name : '', part: (up.at + (up.part || 0)) / up.of, pic: up.pic, go: 'queue' });
        if (b) rows.push({ k: 'b', title: 'Backing up ' + Math.min(b.done + 1, b.of) + ' of ' + b.of, sub: 'SD card to the drive', part: parseInt(b.text(), 10) / 100 || 0, go: 'drive' });
        loadJobs().filter(function (j) { return !j.seen; }).forEach(function (j) {
            rows.push({ k: 'j' + j.id, title: TYPES[j.type].ready, sub: (j.client || j.code) + ' · ' + jobCount(j).replace(' uploaded', ''), ready: true, pic: j.pics[0], go: 'job:' + j.id, job: j });
        });
        if (!up) Object.keys(state.q).forEach(function (k) {
            var q = state.q[k], type = k.split('|')[1];
            if (q.error) rows.push({ k: 'e' + k, title: (type === 'raw' ? count(q.error, 'file') : nPhotos(q.error)) + ' did not upload', sub: q.client + ' · ' + TYPES[type].name, ready: true, bad: true, go: 'queue' });
        });
        return rows;
    }

    var nowBox = document.getElementById('now'), nowNodes = {}, toldAt = 0, toldLater = null;
    function paintNow() {
        var rows = nowRows(), root = !navStack.length && activeTabName();
        tellPhone(rows);
        document.querySelectorAll('[data-live]').forEach(function (n) { if (n._live) n._live(); });
        // Uploads shows all of it on its own cards, and Drive its backup.
        rows = rows.filter(function (r) { return !(root === 'queue' || root === 'drive' && r.k === 'b'); }).slice(0, 3);
        var keep = {};
        rows.forEach(function (r) {
            var n = nowNodes[r.k];
            if (!n) {
                n = nowNodes[r.k] = el('<div class="now__row' + (r.ready ? ' now__row--' + (r.bad ? 'bad' : 'ready') : '') + '"><button class="now__open"><span class="now__pic"></span><span class="now__body"><span class="now__title"></span><span class="now__sub"></span>' +
                    (r.ready ? '' : '<span class="progress"><span class="progress__bar"></span></span>') + '</span><span class="now__end">' + (r.ready ? 'Open' : '') + '</span></button>' + (r.job ? '<button class="now__x" aria-label="Dismiss">✕</button>' : '') + '</div>');
                n.querySelector('.now__open').addEventListener('click', function () { openGo(r.go); });
                if (r.job) n.querySelector('.now__x').addEventListener('click', function () { seenJob(r.job.id); });
            }
            keep[r.k] = true;
            n.querySelector('.now__title').textContent = r.title;
            n.querySelector('.now__sub').textContent = r.sub || '';
            if (!r.ready) {
                n.querySelector('.progress__bar').style.width = Math.round(r.part * 100) + '%';
                n.querySelector('.now__end').textContent = Math.floor(r.part * 100) + '%';
            }
            var pic = n.querySelector('.now__pic');
            if (pic._pic !== (r.pic || '')) { pic._pic = r.pic || ''; pic.innerHTML = r.pic ? '<img src="' + r.pic + '" alt="">' : r.bad ? '!' : r.ready ? '✓' : '<span class="now__spin"></span>'; }
            else if (!pic.innerHTML) pic.innerHTML = r.bad ? '!' : r.ready ? '✓' : '<span class="now__spin"></span>';
            nowBox.appendChild(n);
        });
        Object.keys(nowNodes).forEach(function (k) { if (!keep[k]) { nowNodes[k].remove(); delete nowNodes[k]; } });
        document.documentElement.style.setProperty('--now-h', rows.length ? nowBox.offsetHeight + 'px' : '0px');
    }
    // The same in the phone's notifications, at most once a second.
    function tellPhone(rows) {
        var r = rows.filter(function (x) { return !x.ready; })[0], wait = 1000 - (Date.now() - toldAt);
        clearTimeout(toldLater);
        if (!r) { if (toldAt) { TwellerWD.unnotify(1); toldAt = 0; } return; }
        if (wait > 0) { toldLater = setTimeout(function () { tellPhone(nowRows()); }, wait); return; }
        toldAt = Date.now();
        TwellerWD.notify({ id: 1, title: r.title, text: r.sub || '', done: Math.round(r.part * 100), of: 100, go: r.go });
    }

    /** From the bar or a notification to what it is about. */
    function openGo(go) {
        if (openOverlay) { history.back(); setTimeout(function () { openGo(go); }, 200); return; }
        var id = /^job:(\d+)$/.exec(go), j = id && loadJobs().filter(function (x) { return x.id === +id[1]; })[0];
        if (!j) { goToTab(go === 'drive' ? 'drive' : 'queue'); return; }
        seenJob(j.id);
        openJob(j);
    }
    function openJob(j) {
        var s = knownClients().filter(function (c) { return c.tracking_code === j.code; })[0] || { tracking_code: j.code, client_name: j.client };
        if (j.type === 'raw') push(function () { renderRaws(s); });
        else if (j.type === 'preview' || j.type === 'original') push(function () { renderOriginals({ session: { tracking_code: j.code, client_name: j.client } }); });
        else if (onClient(j.code)) focusSection(j.type === 'gallery' ? 'gallery' : 'culling');
        else openSession(j.code, j.type === 'gallery' ? 'gallery' : 'culling');
    }
    function onClient(code) { var c = view.querySelector('.hero-code'); return !!c && c.textContent === code; }

    // ── What was uploaded: kept on this phone, with a few small pictures ──

    var jobs = null;
    function loadJobs() {
        if (!jobs) try { jobs = JSON.parse(localStorage.getItem('tb_jobs')) || []; } catch (e) { jobs = []; }
        return jobs;
    }
    function saveJobs() {
        jobs = loadJobs().sort(function (a, b) { return b.at - a.at; }).slice(0, 25);
        try { localStorage.setItem('tb_jobs', JSON.stringify(jobs)); } catch (e) {}
    }
    function jobCount(j) {
        var n = j.count || j.done;
        return (j.type === 'raw' ? count(n, 'file') : nPhotos(n)) + ' uploaded' + (j.failed ? ', ' + j.failed + ' failed' : '');
    }
    /** The one these photos belong to: an upload in parts over a day is one job. */
    function jobFor(code, type) { return loadJobs().filter(function (j) { return j.code === code && j.type === type && Date.now() - j.at < 43200000; })[0]; }
    async function noteJob(item) {
        var type = item.type || 'proof', j = jobFor(item.code, type);
        if (!j) loadJobs().push(j = { id: Date.now(), code: item.code, client: item.client, type: type, done: 0, failed: 0, pics: [], seen: true });
        j.done++;
        j.at = Date.now();
        saveJobs();
        if (j.pics.length < 5) {
            var pic = await smallOf(item).catch(function () { return ''; });
            if (/^data:/.test(pic) && j.pics.length < 5) { j.pics.push(pic); saveJobs(); }
        }
    }
    function seenJob(id) {
        loadJobs().forEach(function (j) { if (j.id === id) j.seen = true; });
        saveJobs();
        TwellerWD.unnotify(100 + id % 1000000000);
        paintNow();
    }
    /** When everything of this kind for this client is up: say so, on every screen and in the phone's notifications. */
    async function checkReady(code, type) {
        if (taskFor(code, type)) return;   // more is still being copied
        var mine = (await qAll()).filter(function (i) { return keyOf(i) === code + '|' + type; }), j = jobFor(code, type);
        var bad = mine.filter(function (i) { return i.status === 'error'; }).length;
        if (!j || mine.some(function (i) { return i.status === 'pending'; }) || j.rang === j.done + '/' + bad) return;
        j.rang = j.done + '/' + bad;
        j.failed = bad;
        j.count = type === 'raw' ? j.done : mine.length - bad;
        j.seen = false;
        j.told = false;
        saveJobs();
        paintNow();
        TwellerWD.notify({ id: 100 + j.id % 1000000000, title: TYPES[type].ready, text: (j.client || code) + ' · ' + jobCount(j) + (type === 'proof' ? '. Tap to tell the client.' : ''), go: 'job:' + j.id });
        if (onClient(code)) renderSession(code);
        else if (activeTabName() === 'queue' && !navStack.length) renderQueue();
    }
    /** Opens the selection gallery and emails the client. Says plainly when the email did not go. */
    async function tellClient(code) {
        var res = await TwellerApi.markCullingReady(code), sent = res.emailed !== false;
        for (var i of await qAll()) if (keyOf(i) === code + '|proof' && i.status === 'done') await qDelete(i.id);
        loadJobs().forEach(function (j) { if (j.code === code && j.type === 'proof') { j.told = sent; j.seen = true; TwellerWD.unnotify(100 + j.id % 1000000000); } });
        saveJobs();
        await refreshBadge();
        toast(sent ? 'Client emailed. The selection gallery is live.' : 'The selection gallery is live, but ' + (res.has_email === false ? 'there is no email address on this booking.' : 'the email could not be sent.') + ' Copy the link on their page and send it on WhatsApp.', sent ? 4000 : 9000);
        return sent;
    }

    // ── Small pictures of what is in Uploads ─────────────────────

    var smalls = new Map(), smallLine = Promise.resolve();
    /** A small picture as a data address. One at a time: these can be full-size photos. */
    function smallOf(item) {
        var id = item.id || item.filename;
        if (smalls.has(id)) return smalls.get(id);
        var p;
        if (item.type === 'raw') p = TwellerWD.canRead(item.wdPath) ? TwellerWD.thumb({ path: item.wdPath, size: item.size, name: item.filename }).ready.then(function (t) { return t.url; }) : Promise.reject(new Error('The drive is not connected.'));
        else p = smallLine = smallLine.catch(function () {}).then(function () { return shrink(item.blob); });
        smalls.set(id, p);
        p.catch(function () { smalls.delete(id); });
        if (smalls.size > 600) smalls.delete(smalls.keys().next().value);
        return p;
    }
    async function shrink(blob) {
        var url = URL.createObjectURL(blob), im = new Image();
        try {
            await new Promise(function (yes, no) { im.onload = yes; im.onerror = no; im.src = url; });
            var k = 200 / Math.min(im.naturalWidth, im.naturalHeight), c = document.createElement('canvas');
            c.width = Math.round(im.naturalWidth * k);
            c.height = Math.round(im.naturalHeight * k);
            c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
            return c.toDataURL('image/jpeg', 0.6);
        } finally { im.src = ''; URL.revokeObjectURL(url); }
    }

    // ── Navigation (tab roots + pushed sub-screens) ──────────────

    var navStack = [];

    function setActiveTab(name) {
        document.querySelectorAll('.tab').forEach(function (b) {
            b.classList.toggle('tab--active', b.getAttribute('data-tab') === name);
        });
    }

    function renderRoot(name) {
        navStack = [];
        setActiveTab(name);
        ({ home: renderHome, clients: renderClients, drive: renderDrive, prints: renderPrints, queue: renderQueue, settings: renderSettings })[name]();
        window.scrollTo(0, 0);
        paintNow();
    }

    // While a tab switch is still taking the old screens off, what was tapped next waits for it.
    var leaving = null;
    function left() {
        var next = leaving || [];
        leaving = null;
        next.forEach(push);
    }

    function push(renderFn) {
        if (leaving) { leaving.push(renderFn); return; }
        navStack.push(renderFn);
        history.pushState({ depth: navStack.length }, '');
        renderFn();
        window.scrollTo(0, 0);
        paintNow();
    }

    function currentScreen() {
        return navStack.length ? navStack[navStack.length - 1] : null;
    }

    window.addEventListener('popstate', function () {
        if (leaving) { left(); return; }
        if (openOverlay) { openOverlay(); return; }
        if (navStack.length) {
            navStack.pop();
            var s = currentScreen();
            if (s) s(); else renderRoot(activeTabName());
            window.scrollTo(0, 0);
            paintNow();
        }
    });

    function activeTabName() {
        var t = document.querySelector('.tab--active');
        return t ? t.getAttribute('data-tab') : 'home';
    }

    function back() { history.back(); }

    function goToTab(name) {
        // Collapse any pushed sub-screens without replaying them
        var depth = navStack.length;
        navStack = [];
        if (depth) {
            leaving = [];
            history.go(-depth);
            setTimeout(left, 1500);   // in case the phone never says so
        }
        renderRoot(name);
    }

    document.querySelectorAll('.tab').forEach(function (btn) {
        btn.addEventListener('click', function () { goToTab(btn.getAttribute('data-tab')); });
    });

    function topbar(title) {
        var bar = el(
            '<div class="topbar">' +
                '<button class="topbar__back">' + ICONS.back + '</button>' +
                '<div class="topbar__title">' + esc(title) + '</div>' +
            '</div>'
        );
        bar.querySelector('.topbar__back').addEventListener('click', back);
        return bar;
    }

    // ═════════════════════════════════════════════════════════════
    //  HOME — dashboard
    // ═════════════════════════════════════════════════════════════

    /** The website did not answer: say how old what is shown is, not "refreshing" for ever. */
    async function saySaved(at) {
        var shown = view.firstChild;
        await connectionType();
        if (view.firstChild !== shown) return;
        var sub = view.querySelector('.hdr__sub');
        if (sub) sub.textContent = sub.textContent.replace(' · refreshing…', '') + ' · ' + (state.noNet ? 'no internet' : 'website not reached') + ', saved ' + savedAt(at);
    }
    function savedAt(at) {
        var d = new Date(at || Date.now());
        return d.toDateString() === new Date().toDateString() ? fmtTime(d) : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + ', ' + fmtTime(d);
    }

    async function renderHome() {
        // Cache-first: paint instantly from the last snapshot, refresh behind
        var cache = TwellerApi.cachedOverview();
        if (cache && cache.data) {
            paintHome(cache.data, true);
        } else {
            view.innerHTML =
                '<div class="screen">' +
                    '<header class="hdr"><div class="hdr__kicker">Tweller Studios</div>' +
                    '<div class="hdr__title">Bookings</div>' +
                    '<div class="hdr__sub">' + new Date().toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' }) + '</div></header>' +
                    '<div class="wrap"><div class="skeleton"></div><div class="skeleton"></div></div>' +
                '</div>';
        }

        try {
            var data = await TwellerApi.fetchOverview();
            state.overview = data;
            if (activeTabName() === 'home' && !navStack.length) paintHome(data, false);
        } catch (e) {
            if (activeTabName() !== 'home' || navStack.length) return;
            if (cache) saySaved(cache.at);
            else {
                view.innerHTML = '';
                var screen = el(
                    '<div class="screen"><header class="hdr"><div class="hdr__kicker">Tweller Studios</div>' +
                    '<div class="hdr__title">Bookings</div></header>' +
                    '<div class="wrap"><div class="card"><p class="empty">Couldn\'t reach the studio website.<br>' +
                    'Check <strong>Settings</strong> (site URL + API key) and your connection.</p></div></div></div>'
                );
                view.appendChild(screen);
            }
        }
    }

    function paintHome(data, isStale) {
        state.overview = data;
        var screen = el('<div class="screen"></div>');
        screen.appendChild(el(
            '<header class="hdr"><div class="hdr__kicker">Tweller Studios</div>' +
            '<div class="hdr__title">Bookings</div>' +
            '<div class="hdr__sub">' + new Date().toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' }) +
            (isStale ? ' · refreshing…' : '') + '</div></header>'
        ));
        var wrap = el('<div class="wrap"></div>');
        screen.appendChild(wrap);

        // Quick actions
        var qa = el(
            '<div class="btn-row">' +
                '<button class="btn btn--dark" id="qa-new">＋ New booking</button>' +
                '<button class="btn btn--ghost" id="qa-share">Share a link</button>' +
            '</div>'
        );
        qa.querySelector('#qa-new').addEventListener('click', function () {
            push(function () { renderNewBooking(); });
        });
        qa.querySelector('#qa-share').addEventListener('click', shareBookingLink);
        wrap.appendChild(qa);

        // The app is newer than the website: say so, rather than hide things
        if (!isStale && !data.session_types) {
            wrap.appendChild(el('<div class="card card--warn"><div class="card__title">Update your website plugin</div>' +
                '<p class="hint">Your website has an older Tweller Bookings plugin. Some of this app needs version 3.85.0 or later. In WordPress: Plugins › Add New › Upload.</p></div>'));
        }

        // Waiting for a new date — stays here until one is set
        var waiting = data.reschedules || [];
        var receipts = (data.originals || []).filter(function (o) { return o.verifying; }).length;
        refreshHomeBadge(waiting.length + receipts);
        if (waiting.length) {
            var rs = el('<div class="card card--warn"><div class="card__title"><span>Needs a new date</span><span class="pill pill--red">' + waiting.length + '</span></div></div>');
            waiting.forEach(function (r) {
                var row = el(
                    '<div class="row">' +
                        '<span class="avatar avatar--sm">' + esc(initials(r.client_name)) + '</span>' +
                        '<span class="row__body"><div class="row__name">' + esc(r.client_name) + '</div>' +
                        '<div class="row__shoot">' + esc(shootName(r)) + '</div>' +
                        '<div class="row__meta row__meta--wrap">Was ' + esc(whenText(r.from_date, r.from_time)) + '</div>' +
                        '<div class="row__meta row__meta--wrap">Rescheduled ' + esc(fmtStamp(r.requested_at)) + '</div>' +
                        (r.reason ? '<div class="row__meta row__meta--wrap">“' + esc(r.reason) + '”</div>' : '') + '</span>' +
                        '<button class="btn btn--dark btn--sm">Set date</button>' +
                    '</div>'
                );
                row.addEventListener('click', function () { openSession(r.tracking_code, 'booking'); });
                rs.appendChild(row);
            });
            wrap.appendChild(rs);
        }

        // White background sets: receipts to check, sold photos to edit
        if ((data.originals || []).length) {
            var og = el('<div class="card"><div class="card__title"><span>White background sales</span></div></div>');
            data.originals.forEach(function (o) {
                var row = el(
                    '<div class="row">' +
                        '<span class="avatar avatar--sm">' + esc(initials(o.client_name)) + '</span>' +
                        '<span class="row__body"><div class="row__name">' + esc(o.client_name) + '</div>' +
                        '<div class="row__meta row__meta--wrap">' + esc(originalsLine(o)) + '</div></span>' +
                        (o.verifying ? '<span class="pill pill--red">Check receipt</span>' : '<span class="row__chev">' + ICONS.chev + '</span>') +
                    '</div>'
                );
                row.addEventListener('click', function () { push(function () { renderOriginals({ session: o }); }); });
                og.appendChild(row);
            });
            wrap.appendChild(og);
        }

        // Up next — first, so today's shoots are the first thing on screen
        var up = el('<div class="card"><div class="card__title">Up next</div></div>');
        if ((data.upcoming || []).length) {
            data.upcoming.forEach(function (s) {
                var when = fmtDateShort(s.session_date) + (s.session_time ? ' · ' + fmtClock(s.session_time) : '');
                var row = el(
                    '<div class="row">' +
                        '<span class="avatar avatar--sm">' + esc(initials(s.client_name)) + '</span>' +
                        '<span class="row__body"><div class="row__name">' + esc(s.client_name) + '</div>' +
                        '<div class="row__meta">' + esc(when) + (s.location ? ' · ' + esc(s.location) : '') + '</div>' +
                        '<div class="row__shoot">' + esc(shootName(s)) + '</div>' + backdropLine(s) + '</span>' +
                        '<span class="row__end">' + stagePill(s.current_stage) + '</span>' +
                    '</div>'
                );
                row.addEventListener('click', function () { openSession(s.tracking_code, 'booking'); });
                up.appendChild(row);
            });
        } else {
            up.appendChild(el('<p class="empty">No upcoming shoots on the calendar.</p>'));
        }
        wrap.appendChild(up);

        var counts = data.stage_counts || {};
        function sum(keys) {
            return keys.reduce(function (a, k) { return a + (counts[k] || 0); }, 0);
        }
        var stats = el(
            '<div class="stats">' +
                '<button class="stat stat--accent" data-filter="_active"><div class="stat__num">' + (data.active_count || 0) + '</div><div class="stat__label">Active sessions</div></button>' +
                '<button class="stat" data-filter="culling"><div class="stat__num">' + sum(['culling']) + '</div><div class="stat__label">Clients choosing</div></button>' +
                '<button class="stat" data-filter="_editing"><div class="stat__num">' + sum(['imported', 'culled', 'editing', 'edited', 'exporting', 'exported', 'uploading']) + '</div><div class="stat__label">In editing</div></button>' +
                '<button class="stat" data-filter="delivered"><div class="stat__num">' + (counts.delivered || 0) + '</div><div class="stat__label">Delivered</div></button>' +
            '</div>'
        );
        stats.querySelectorAll('.stat').forEach(function (tile) {
            tile.addEventListener('click', function () {
                state.clientFilter.stage = tile.getAttribute('data-filter');
                state.clientFilter.search = '';
                state.clientFilter.type = '';
                renderRoot('clients');
            });
        });
        wrap.appendChild(stats);

        // Needs attention
        if ((data.attention || []).length) {
            var att = el('<div class="card"><div class="card__title">Needs your attention</div></div>');
            data.attention.slice(0, 6).forEach(function (s) {
                var row = el(
                    '<div class="row">' +
                        '<span class="avatar avatar--sm">' + esc(initials(s.client_name)) + '</span>' +
                        '<span class="row__body"><div class="row__name">' + esc(s.client_name) + '</div>' +
                        '<div class="row__meta">' + esc((s.reasons || []).join(' · ')) + '</div></span>' +
                        '<span class="row__chev">' + ICONS.chev + '</span>' +
                    '</div>'
                );
                var reasons = (s.reasons || []).join(' ');
                var focus = /receipt/i.test(reasons) ? 'pay' : (/selection|choosing/i.test(reasons) ? 'culling' : '');
                row.addEventListener('click', function () { openSession(s.tracking_code, focus); });
                att.appendChild(row);
            });
            wrap.appendChild(att);
        }

        // Sent albums — the latest work, as pictures
        var sent = el('<div class="card card--bleed" style="display:none;"><div class="card__title"><span>Albums</span><button class="link">See all</button></div><div class="album-strip"></div></div>');
        sent.querySelector('.link').addEventListener('click', function () {
            state.clientFilter = { search: '', stage: '_albums', type: '' };
            renderRoot('clients');
        });
        loadAlbums(function (albums) {
            if (!albums.length) return;
            sent.style.display = '';
            var strip = sent.querySelector('.album-strip');
            strip.innerHTML = '';
            albums.slice(0, 10).forEach(function (a) {
                var t = albumTile(a);
                t.addEventListener('click', function () { openSession(a.tracking_code); });
                strip.appendChild(t);
            });
        });
        wrap.appendChild(sent);

        // Ready to post — recent galleries the client lets us share
        if ((data.social_ready || []).length) {
            var rp = el('<div class="card"><div class="card__title"><span>Ready to post</span><button class="link">Social portal</button></div></div>');
            rp.querySelector('button').addEventListener('click', function () { push(renderPortal); });
            rp.classList.add('card--bleed');
            var reel = el('<div class="post-strip"></div>');
            data.social_ready.forEach(function (g) {
                var left = g.remaining === null ? 'Post as many as you like' : g.remaining + ' left to post';
                var row = el(
                    '<button class="post"><span class="post__pics"></span>' +
                        '<strong>' + esc(g.client_name) + '</strong>' +
                        '<span class="post__meta">' + esc(g.session_type || (g.session_date ? fmtDateShort(g.session_date) : 'Session')) + '</span>' +
                        '<span class="pill pill--gold">' + esc(left) + '</span></button>'
                );
                // An older website sends no pictures here; the album list has some.
                var album = (state.albums || TwellerApi.cachedAlbums()).filter(function (a) { return a.tracking_code === g.tracking_code; })[0];
                var pics = (g.photos || (album && album.photos) || []).slice(0, 3), box = row.querySelector('.post__pics');
                box.className += ' post__pics--' + pics.length;
                pics.forEach(function (p) {
                    var c = el('<span></span>');
                    Faces.fill(c, [p]);
                    box.appendChild(c);
                });
                if (!pics.length) box.textContent = initials(g.client_name);
                // Always the client's account first, opened at "Posting" —
                // the photo picker is one tap further, from there.
                row.addEventListener('click', function () { openSession(g.tracking_code, 'post'); });
                reel.appendChild(row);
            });
            rp.appendChild(reel);
            wrap.appendChild(rp);
        }

        // Send a Gift: the public Christmas tree page
        if (data.trees && data.trees.enabled) {
            var tc = data.trees;
            var tr = el('<div class="card"><div class="card__title"><span>Send a Gift</span><button class="link">Manage</button></div>' +
                '<button class="tree-hero" aria-label="Open Send a Gift"><img src="' + esc(tc.image) + '" alt="" loading="lazy"></button>' +
                (tc.reported ? '<p class="tree-alert">' + tc.reported + ' reported tree' + (tc.reported === 1 ? '' : 's') + ' to check</p>' : '') +
                '<p class="tree-count"><strong>' + tc.trees + '</strong> tree' + (tc.trees === 1 ? '' : 's') + ' up, <strong>' + tc.gifts + '</strong> gift' + (tc.gifts === 1 ? '' : 's') + ' wrapped</p>' +
                '<button class="btn btn--dark btn--sm tree-share">Share the link</button></div>');
            tr.querySelector('.link').addEventListener('click', function () { push(renderTrees); });
            tr.querySelector('.tree-hero').addEventListener('click', function () { push(renderTrees); });
            tr.querySelector('.tree-share').addEventListener('click', function () { sendTreeLink(tc.url); });
            wrap.appendChild(tr);
        }

        var all = el('<button class="btn btn--ghost">View all clients</button>');
        all.addEventListener('click', function () {
            state.clientFilter = { search: '', stage: '', type: '' };
            renderRoot('clients');
        });
        wrap.appendChild(all);

        view.innerHTML = '';
        view.appendChild(screen);
    }

    // Pick which link to send: the whole booking page, or one session type
    // (/book-us/grads/) that opens straight on that session's packages.
    function shareBookingLink() {
        var ov = state.overview;
        if (!ov || !ov.booking_url) {
            var cache = TwellerApi.cachedOverview();
            ov = (cache && cache.data) || ov || {};
        }
        var url = ov.booking_url || '';
        var gift = ov.gift_card_url || '';
        if (!url && !gift) { toast('No booking page found on the website yet.', 4500); return; }

        var links = ov.booking_links || [];
        var tree = ov.trees && ov.trees.enabled ? ov.trees.url : '';
        if (!links.length && !gift && !tree) { sendBookingLink(url, ''); return; }

        var buttons = [];
        if (url) buttons.push({ label: 'All sessions (main booking page)', cls: 'btn--primary', fn: function () { sendBookingLink(url, ''); } });
        links.forEach(function (l) {
            buttons.push({ label: esc(l.name), fn: function () { sendBookingLink(l.url, l.name); } });
        });
        if (gift) buttons.push({ label: '\uD83C\uDF81 Gift cards page', fn: function () { sendGiftLink(gift); } });
        if (tree) buttons.push({ label: '\uD83C\uDF84 Send a Gift (free, virtual)', fn: function () { sendTreeLink(tree); } });
        buttons.push({ label: 'Cancel' });
        sheet('Share which link?', buttons);
    }

    function sendBookingLink(url, sessionName) {
        var text = sessionName
            ? 'Book your ' + sessionName + ' session with Tweller Studios here:'
            : 'Book your photo session with Tweller Studios here:';
        shareLink('Book a session with Tweller Studios', text, url, 'Booking link');
    }

    function sendGiftLink(url) {
        shareLink('Tweller Studios gift cards', 'Give a Tweller Studios photo session as a gift:', url, 'Gift card link');
    }

    function sendTreeLink(url) {
        shareLink('Send a Gift', 'It\'s the thought that counts. Put up your own Christmas tree and let family and friends leave you virtual gifts with a note inside. It\'s free:', url, 'Send a Gift link');
    }

    // The phone's own share menu (WhatsApp, Messages, email…). The installed
    // app has it only through the plugin: its web view has no navigator.share.
    function shareLink(title, text, url, what) {
        var Share = isNativeApp() && capPlugin('Share');
        if (Share) {
            Share.share({ title: title, text: text + (url && text.indexOf(url) === -1 ? ' ' + url : ''), dialogTitle: title }).catch(function (e) {
                if (!/cancel/i.test(String(e && e.message))) copyText(url, what + ' copied. Paste it where you like.');
            });
        } else if (navigator.share) {
            navigator.share({ title: title, text: text, url: url }).catch(function () {});
        } else if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(url).then(function () {
                toast(what + ' copied — paste it to your client.');
            });
        } else {
            prompt(what + ' (copy it):', url);
        }
    }

    // ═════════════════════════════════════════════════════════════
    //  CLIENTS — searchable session list
    // ═════════════════════════════════════════════════════════════

    var STAGE_FILTERS = [
        { key: '_albums',   label: 'Albums' },
        { key: '',          label: 'All clients' },
        { key: '_active',   label: 'Active' },
        { key: '_resched',  label: 'Needs new date' },
        { key: 'booked',    label: 'Reserved' },
        { key: 'confirmed', label: 'Confirmed' },
        { key: 'culling',   label: 'Choosing' },
        { key: '_editing',  label: 'Editing' },
        { key: 'uploaded',  label: 'Gallery ready' },
        { key: 'delivered', label: 'Delivered' },
        { key: 'cancelled', label: 'Cancelled' }
    ];
    var EDITING_KEYS = ['imported', 'culled', 'editing', 'edited', 'exporting', 'exported', 'uploading'];

    async function renderClients() {
        // Cache-first: show the last list instantly, refresh behind
        var cache = TwellerApi.cachedSessions(), f = state.clientFilter;
        // Albums are pictures from the website. Without internet the names are
        // more use, unless Albums was asked for.
        var off = await connectionType() === 'none';
        if (activeTabName() !== 'clients' || navStack.length) return;
        if (off && !f.chosen && f.stage === '_albums') { f.stage = ''; f.moved = true; }
        else if (!off && f.moved) { if (f.stage === '') f.stage = '_albums'; f.moved = false; }
        if (cache && (cache.sessions || []).length) {
            state.clients = cache.sessions;
            paintClients(true);
        } else {
            view.innerHTML =
                '<div class="screen">' +
                    '<header class="hdr"><div class="hdr__kicker">Tweller Studios</div><div class="hdr__title">Clients</div></header>' +
                    '<div class="wrap"><div class="skeleton"></div><div class="skeleton"></div></div>' +
                '</div>';
        }

        try {
            state.clients = await TwellerApi.fetchSessions({ range: 'all' });
            var searchFocused = document.activeElement && document.activeElement.type === 'search';
            if (activeTabName() === 'clients' && !navStack.length && !searchFocused) paintClients(false);
        } catch (e) {
            if (activeTabName() !== 'clients' || navStack.length) return;
            if (cache) return saySaved(cache.at);
            state.clients = [];
            paintClients(false);
            view.querySelector('#client-list').innerHTML = '<p class="empty">' + (state.noNet ? 'No internet, and there is no client list on this phone yet. Open the app once with internet and it is kept for next time.' : esc(e.message)) + '</p>';
        }
    }

    function paintClients(isStale) {
        var f = state.clientFilter;

        var screen = el('<div class="screen"></div>');
        screen.appendChild(el(
            '<header class="hdr"><div class="hdr__kicker">Tweller Studios</div><div class="hdr__title">Clients</div>' +
            '<div class="hdr__sub">' + state.clients.length + ' sessions' + (isStale ? ' · refreshing…' : '') + '</div></header>'
        ));
        var wrap = el('<div class="wrap"></div>');
        screen.appendChild(wrap);

        var newBtn = el('<button class="btn btn--dark">＋ New booking</button>');
        newBtn.addEventListener('click', function () {
            push(function () { renderNewBooking(); });
        });
        wrap.appendChild(newBtn);

        var search = el(
            '<div class="search">' + ICONS.search +
            '<input type="search" placeholder="Search name, email or shoot code" value="' + esc(f.search) + '"></div>'
        );
        search.querySelector('input').addEventListener('input', function () {
            f.search = this.value;
            paintList();
        });
        wrap.appendChild(search);

        var chips = el('<div class="chips"></div>');
        STAGE_FILTERS.forEach(function (sf) {
            var c = el('<button class="chip' + (f.stage === sf.key ? ' chip--on' : '') + '">' + esc(sf.label) + '</button>');
            c.addEventListener('click', function () {
                f.stage = sf.key;
                f.chosen = true;
                f.moved = false;
                chips.querySelectorAll('.chip').forEach(function (x) { x.classList.remove('chip--on'); });
                c.classList.add('chip--on');
                paintList();
            });
            chips.appendChild(c);
        });
        wrap.appendChild(chips);

        // Session types, from what has actually been booked, busiest first
        var typeRow = el('<div class="chips chips--types" role="group" aria-label="Session type"></div>');
        var typeKey = null;
        function typeOf(s) { return (s.shoot && s.shoot.type) || '_none'; }
        function paintTypes() {
            var n = {}, seen = {};
            (state.albums || []).concat(state.clients).forEach(function (s) {
                if (seen[s.tracking_code]) return;
                seen[s.tracking_code] = 1;
                n[typeOf(s)] = (n[typeOf(s)] || 0) + 1;
            });
            var types = Object.keys(n).filter(function (t) { return t !== '_none'; })
                .sort(function (a, b) { return n[b] - n[a] || a.localeCompare(b); });
            if (types.length && n._none) types.push('_none');
            if (f.type && types.indexOf(f.type) === -1) f.type = '';
            var key = types.join('|') + '#' + f.type;
            if (key === typeKey) return;
            typeKey = key;
            typeRow.innerHTML = '';
            typeRow.style.display = types.length ? '' : 'none';
            [''].concat(types).forEach(function (t) {
                var c = el('<button class="chip' + (f.type === t ? ' chip--gold' : '') + '" aria-pressed="' + (f.type === t) + '">' +
                    esc(t === '' ? 'All types' : (t === '_none' ? 'No type set' : t)) + '</button>');
                c.addEventListener('click', function () {
                    var x = typeRow.scrollLeft;
                    f.type = t;
                    paintList();
                    typeRow.scrollLeft = x;
                });
                typeRow.appendChild(c);
            });
        }
        wrap.appendChild(typeRow);

        var listCard = el('<div class="card" id="client-list"></div>');
        var albumGrid = el('<div class="album-grid"></div>');
        wrap.appendChild(albumGrid);
        wrap.appendChild(listCard);

        // Finished shoots are shown as pictures rather than rows.
        function isAlbums() { return ['_albums', 'uploaded', 'delivered'].indexOf(f.stage) !== -1; }
        loadAlbums(function () { if (albumGrid._ready && isAlbums()) paintList(); });

        function paintList() {
            paintTypes();
            var q = (f.search || '').trim().toLowerCase();
            var albums = {};
            (state.albums || []).forEach(function (a) { albums[a.tracking_code] = a; });
            function inStage(s) {
                var st = s.current_stage;
                if (f.stage === '_editing') return EDITING_KEYS.indexOf(st) !== -1;
                if (f.stage === '_albums') return !!albums[s.tracking_code] || st === 'uploaded' || st === 'delivered';
                if (f.stage === '_resched') return !!s.needs_date && st !== 'cancelled';
                if (f.stage === '_active') return st !== 'delivered' && st !== 'cancelled';
                return !f.stage || st === f.stage;
            }
            function matches(s) {
                if (f.type && typeOf(s) !== f.type) return false;
                return !q || [s.client_name, s.client_email, s.tracking_code].some(function (v) { return (v || '').toLowerCase().indexOf(q) !== -1; });
            }
            // Searching from Albums looks through every client: whoever has no
            // album yet is listed under the pictures.
            var wide = q && f.stage === '_albums';
            var rows = state.clients.filter(function (s) { return matches(s) && (wide || inStage(s)); });

            listCard.innerHTML = '';
            albumGrid.innerHTML = '';
            albumGrid._ready = true;
            if (isAlbums()) {
                var have = {};
                rows.forEach(function (s) { have[s.tracking_code] = s; });
                // Album order comes from the website: most recently delivered first.
                var tiles = (state.albums || []).filter(function (a) {
                    return have[a.tracking_code] || (matches(a) && inStage(a));
                });
                var rest = rows.filter(function (s) { return !albums[s.tracking_code]; });
                tiles.concat(rest.filter(inStage)).forEach(function (a) {
                    var t = albumTile(a);
                    t.addEventListener('click', function () { openSession(a.tracking_code); });
                    albumGrid.appendChild(t);
                });
                rows = rest.filter(function (s) { return !inStage(s); });
                listCard.style.display = rows.length || !albumGrid.children.length ? '' : 'none';
                if (!rows.length && albumGrid.children.length) return;
            } else listCard.style.display = '';
            if (!rows.length) {
                listCard.appendChild(el('<p class="empty">' + (f.stage === '_resched' ? 'Nobody is waiting for a new date.' : (isAlbums() && !q ? 'No albums here yet.' : 'No sessions match.')) + '</p>'));
                return;
            }
            rows.forEach(function (s) {
                var row = el(
                    '<div class="row">' +
                        '<span class="avatar">' + esc(initials(s.client_name)) + '</span>' +
                        '<span class="row__body"><div class="row__name">' + esc(s.client_name) + '</div>' +
                        '<div class="row__meta">' + esc(fmtDateShort(s.session_date) + (s.session_time ? ' · ' + fmtClock(s.session_time) : '')) + '</div>' +
                        '<div class="row__shoot">' + esc(shootName(s)) + '</div>' + (s.shoot && s.shoot.choice ? '<div class="row__meta">' + esc(s.shoot.choice) + '</div>' : '') + backdropLine(s) + '</span>' +
                        '<span class="row__end">' + (s.needs_date && s.current_stage !== 'cancelled' ? '<span class="pill pill--red">Needs new date</span>' : stagePill(s.current_stage)) + '</span>' +
                        '<span class="row__chev">' + ICONS.chev + '</span>' +
                    '</div>'
                );
                row.addEventListener('click', function () { openSession(s.tracking_code); });
                listCard.appendChild(row);
            });
        }
        paintList();

        view.innerHTML = '';
        view.appendChild(screen);
    }

    // ═════════════════════════════════════════════════════════════
    //  WHAT WAS BOOKED — session type, package, backdrop
    // ═════════════════════════════════════════════════════════════

    /** "Christmas Photos · Mini Session". Older plugins only send the package key. */
    function shootName(s) {
        var sh = s.shoot;
        if (!sh) return s.package_type || 'Session';
        return [sh.type, sh.package].filter(Boolean).join(' · ') || 'Session';
    }

    /** The chosen backdrop as a small picture + name, for list rows. */
    function backdropLine(s) {
        var b = s.shoot && s.shoot.backdrop;
        if (!b) return '';
        return '<div class="bdline">' +
            (b.primary.thumb ? '<img src="' + esc(b.primary.thumb) + '" alt="" loading="lazy">' : '') +
            '<span>' + esc(b.primary.name) + (b.extras.length ? ' <b>+' + b.extras.length + '</b>' : '') + '</span></div>';
    }

    function buildShootCard(d) {
        var s = d.session, sh = d.shoot;
        var card = el('<div class="card shoot" id="sec-shoot"></div>');
        var b = sh.backdrop;
        if (b) {
            var main = el(
                '<div class="shoot__bd' + (b.primary.full ? '' : ' shoot__bd--plain') + '">' +
                    (b.primary.full ? '<img src="' + esc(b.primary.full) + '" alt="">' : '') +
                    '<div class="shoot__cap"><span>Backdrop</span><strong>' + esc(b.primary.name) + '</strong></div>' +
                '</div>'
            );
            if (b.primary.full) main.addEventListener('click', function () {
                openViewer([b.primary].concat(b.extras).filter(function (x) { return x.full; }).map(function (x) {
                    return { url: x.full, thumb_url: x.thumb, label: x.name };
                }), 0);
            });
            card.appendChild(main);
        }
        var facts = [];
        if (sh.minutes) facts.push(sh.minutes % 60 ? sh.minutes + ' min' : (sh.minutes / 60) + (sh.minutes === 60 ? ' hour' : ' hours'));
        if (sh.images) facts.push(sh.images >= 999 ? 'Unlimited photos' : sh.images + ' photos');
        if (s.members_count > 1) facts.push(s.members_count + ' people');
        card.appendChild(el(
            '<div class="shoot__what"><div class="shoot__type">' + esc(sh.type || sh.package) + '</div>' +
            '<div class="shoot__pkg">' + esc([sh.type ? sh.package : ''].concat(facts).filter(Boolean).join(' · ')) + '</div></div>'
        ));
        var types = (state.overview || (TwellerApi.cachedOverview() || {}).data || {}).session_types || [];
        if (types.length) {
            var setType = el('<button class="link shoot__set">' + (sh.type ? 'Change session type' : 'Set session type') + '</button>');
            setType.addEventListener('click', function () {
                sheet('Session type', types.map(function (t) {
                    return { label: esc(t.name), cls: t.name === sh.type ? 'btn--dark' : 'btn--ghost', fn: async function () {
                        try {
                            await TwellerApi.updateSession(s.tracking_code, { session_type: t.key });
                            // Lists already on the phone show it straight away
                            state.clients.concat(state.albums || []).forEach(function (x) {
                                if (x.tracking_code === s.tracking_code && x.shoot) x.shoot.type = t.name;
                            });
                            toast('Session type set to ' + t.name + '.');
                            if (card.isConnected) renderSession(s.tracking_code);
                        } catch (e) { toast('Could not save: ' + e.message, 5000); }
                    } };
                }).concat([{ label: 'Cancel' }]));
            });
            card.appendChild(setType);
        }
        if (b && (b.extras.length || b.free_pending || b.custom)) {
            var more = el('<div class="shoot__more"></div>');
            b.extras.forEach(function (x) {
                more.appendChild(el('<div class="shoot__extra">' + (x.thumb ? '<img src="' + esc(x.thumb) + '" alt="">' : '') +
                    '<span><strong>' + esc(x.name) + '</strong>' + (x.free ? 'Free extra backdrop' : 'Extra backdrop') + '</span></div>'));
            });
            if (b.free_pending) more.appendChild(el('<p class="hint">Still has a free extra backdrop to choose.</p>'));
            if (b.custom) more.appendChild(el('<p class="hint"><strong>Custom backdrop idea:</strong> ' + esc(b.custom) + '</p>'));
            card.appendChild(more);
        }
        return card;
    }

    // ═════════════════════════════════════════════════════════════
    //  WHATSAPP
    // ═════════════════════════════════════════════════════════════

    var WA_DEFAULTS = {
        intro: 'Hey {name},',
        messages: [
            'Just confirming your {shoot} session on {date}. Does that still work for you?',
            'Let\'s find a new date for your {shoot} session. Which days work best for you?',
            'I have you down for the {backdrop} backdrop. Would you like to change or add anything before the shoot?',
            'Your photos are ready to choose from. Pick your favourites here: {choose_link}',
            'Your gallery is ready! You can see and download your photos here: {gallery_link}',
            'Just a reminder that there is a balance of {balance} on your session.',
            'Thank you for choosing Tweller Studios. It was a pleasure photographing you!'
        ]
    };
    var WA_ICON = '<svg viewBox="0 0 24 24" class="wa-ic"><path d="M12.04 2C6.58 2 2.13 6.45 2.13 11.91c0 1.75.46 3.45 1.32 4.95L2 22l5.25-1.38a9.9 9.9 0 0 0 4.79 1.22c5.46 0 9.91-4.45 9.91-9.91A9.86 9.86 0 0 0 12.04 2zm5.8 14.02c-.24.68-1.42 1.31-1.96 1.36-.5.05-.97.23-3.27-.68-2.77-1.09-4.52-3.93-4.66-4.11-.13-.18-1.11-1.48-1.11-2.82s.7-2 .95-2.27c.25-.28.54-.34.72-.34h.52c.17 0 .39-.06.61.47.24.56.8 1.95.87 2.09.07.14.11.3.02.48-.09.18-.14.3-.27.46-.14.16-.29.36-.41.48-.14.14-.28.29-.12.56.16.28.72 1.18 1.54 1.91 1.06.94 1.95 1.23 2.23 1.37.27.14.43.12.59-.07.16-.18.68-.79.86-1.07.18-.27.36-.23.61-.14.25.09 1.59.75 1.86.89.27.14.45.2.52.32.07.11.07.66-.17 1.34z"/></svg>';

    function waSettings() {
        var saved = null;
        try { saved = JSON.parse(localStorage.getItem('tb_wa') || 'null'); } catch (e) {}
        return saved && Array.isArray(saved.messages) ? saved : WA_DEFAULTS;
    }

    /** International digits for wa.me. Local numbers are Trinidad & Tobago (1-868). */
    function waNumber(phone) {
        var raw = String(phone || '').trim();
        var n = raw.replace(/\D/g, '');
        if (raw.charAt(0) === '+') return n;
        if (n.indexOf('00') === 0) return n.slice(2);
        if (n.length === 7) return '1868' + n;
        if (n.length === 10) return '1' + n;
        return n.length > 10 ? n : '';
    }

    /** Fill {placeholders}; null when this client has nothing for one of them. */
    function waFill(text, d) {
        var s = d.session, sh = d.shoot || {}, links = d.links || {};
        var full = String(s.client_name || '').trim();
        var chosen = d.culling && d.culling.submitted;
        var vals = {
            name: full.split(/\s+/)[0],
            full_name: full,
            shoot: sh.type || sh.package || '',
            date: s.session_date ? fmtDate(s.session_date) + (s.session_time ? ' at ' + fmtClock(s.session_time) : '') : '',
            backdrop: sh.backdrop ? sh.backdrop.primary.name : '',
            balance: d.payment && d.payment.balance > 0 ? money(d.payment.balance) : '',
            choose_link: d.culling && d.culling.ready && !chosen ? links.culling : '',
            gallery_link: d.gallery && d.gallery.photo_count > 0 && /^(uploaded|delivered)$/.test(s.current_stage) ? links.tracker : ''
        };
        var missing = false;
        var out = text.replace(/\{(\w+)\}/g, function (all, k) {
            if (!(k in vals)) return all;
            if (!vals[k]) missing = true;
            return vals[k] || '';
        });
        return missing ? null : out;
    }

    function openWhatsApp(phone, text) {
        openExternal('https://wa.me/' + waNumber(phone) + (text ? '?text=' + encodeURIComponent(text) : ''));
    }

    /**
     * WhatsApp with a message but nobody chosen yet: it asks who to send it to.
     * wa.me needs a number to open the app reliably, so use WhatsApp's own
     * address, and the share menu if that did not bring WhatsApp up.
     */
    function whatsAppAnyone(title, text, url, what) {
        if (!isNativeApp()) return openExternal('https://wa.me/?text=' + encodeURIComponent(text));
        var left = false;
        function gone() { left = true; }
        document.addEventListener('visibilitychange', gone, { once: true });
        window.addEventListener('blur', gone, { once: true });
        openExternal('whatsapp://send?text=' + encodeURIComponent(text));
        setTimeout(function () {
            document.removeEventListener('visibilitychange', gone);
            window.removeEventListener('blur', gone);
            if (!left && !document.hidden) shareLink(title, text, url, what);
        }, 1500);
    }

    function buildWhatsApp(d) {
        var s = d.session;
        if (!waNumber(s.client_phone)) {
            return el('<p class="hint wa-none">' + (s.client_phone ? 'The phone number ' + esc(s.client_phone) + ' doesn\'t look complete, so WhatsApp can\'t open it.' : 'No phone number on this booking, so there is no WhatsApp button.') + '</p>');
        }
        var row = el(
            '<div class="btn-row wa-row">' +
                '<button class="btn btn--wa">' + WA_ICON + 'Send message</button>' +
                '<button class="btn btn--wa btn--wa-soft">' + WA_ICON + 'Open chat</button>' +
            '</div>'
        );
        row.children[0].addEventListener('click', function () { composeWhatsApp(d); });
        row.children[1].addEventListener('click', function () { openWhatsApp(s.client_phone, ''); });
        return row;
    }

    function composeWhatsApp(d) {
        var s = d.session, cfg = waSettings();
        var close = overlay(
            '<div class="sheet sheet--tall"><div class="sheet__grip"></div>' +
                '<div class="sheet__title">WhatsApp ' + esc(s.client_name) + '</div>' +
                '<div class="field"><label for="wa-text">Message</label><textarea id="wa-text" class="wa-text"></textarea></div>' +
                '<button class="btn btn--wa wa-send">' + WA_ICON + 'Send on WhatsApp</button>' +
                '<div class="wa-sub">Tap to add</div><div class="wa-list"></div>' +
                '<button class="btn btn--ghost btn--sm wa-edit">Edit my messages</button>' +
            '</div>', true);
        var box = close.node, ta = box.querySelector('.wa-text'), list = box.querySelector('.wa-list');
        ta.value = waFill(cfg.intro, d) || '';

        var items = [];
        function mark() {
            items.forEach(function (it) { it.btn.setAttribute('aria-pressed', ta.value.indexOf(it.text) !== -1 ? 'true' : 'false'); });
        }
        cfg.messages.forEach(function (m) {
            var text = waFill(m, d);
            if (!text) return;   // e.g. a balance reminder for someone who has paid
            var b = el('<button class="wa-item" aria-pressed="false">' + esc(text) + '</button>');
            b.addEventListener('click', function () {
                ta.value = (ta.value.indexOf(text) !== -1
                    ? ta.value.replace(text, '').replace(/\n{3,}/g, '\n\n').trim()
                    : (ta.value.trim() ? ta.value.trim() + '\n\n' : '') + text);
                mark();
            });
            items.push({ btn: b, text: text });
            list.appendChild(b);
        });
        ta.addEventListener('input', mark);
        box.querySelector('.wa-send').addEventListener('click', function () {
            openWhatsApp(s.client_phone, ta.value.trim());
            close();
        });
        box.querySelector('.wa-edit').addEventListener('click', function () {
            close(function () { push(renderWhatsAppSettings); });
        });
    }

    function renderWhatsAppSettings() {
        var cfg = waSettings();
        view.innerHTML = '';
        var screen = el('<div class="screen"></div>');
        screen.appendChild(topbar('WhatsApp messages'));
        var card = el(
            '<div class="card">' +
                '<div class="field"><label for="wa-intro">Intro (starts every message)</label><input type="text" id="wa-intro" value="' + esc(cfg.intro) + '"></div>' +
                '<div class="field" style="margin-bottom:0;"><label>Suggestions</label></div><div class="wa-rows"></div>' +
                '<button class="btn btn--ghost btn--sm wa-add">＋ Add a message</button>' +
                '<p class="hint" style="margin-top:14px;">These fill in by themselves: <strong>{name}</strong> first name, <strong>{full_name}</strong>, <strong>{shoot}</strong>, <strong>{date}</strong>, <strong>{backdrop}</strong>, <strong>{balance}</strong>, <strong>{choose_link}</strong> photo selection, <strong>{gallery_link}</strong>. A suggestion is hidden when the client has nothing for it, like {balance} once they have paid.</p>' +
                '<button class="btn wa-save">Save</button>' +
                '<button class="btn btn--ghost wa-reset">Restore the original messages</button>' +
            '</div>'
        );
        var rows = card.querySelector('.wa-rows');
        function addRow(text) {
            var r = el('<div class="field wa-row-edit"><textarea aria-label="Message">' + esc(text) + '</textarea><button class="btn btn--danger btn--sm">Remove</button></div>');
            r.querySelector('button').addEventListener('click', function () { r.remove(); });
            rows.appendChild(r);
            return r;
        }
        cfg.messages.forEach(addRow);
        card.querySelector('.wa-add').addEventListener('click', function () { addRow('').querySelector('textarea').focus(); });
        card.querySelector('.wa-save').addEventListener('click', function () {
            var messages = Array.prototype.map.call(rows.querySelectorAll('textarea'), function (t) { return t.value.trim(); }).filter(Boolean);
            localStorage.setItem('tb_wa', JSON.stringify({ intro: card.querySelector('#wa-intro').value.trim(), messages: messages }));
            toast('Messages saved.');
            back();
        });
        card.querySelector('.wa-reset').addEventListener('click', function () {
            if (!confirm('Replace your messages with the original ones?')) return;
            localStorage.removeItem('tb_wa');
            renderWhatsAppSettings();
        });
        var wrap = el('<div class="wrap"></div>');
        wrap.appendChild(card);
        screen.appendChild(wrap);
        view.appendChild(screen);
    }

    // ═════════════════════════════════════════════════════════════
    //  ALBUMS — visual covers, the client gallery and photo viewer
    // ═════════════════════════════════════════════════════════════

    function albumTile(a) {
        var on = a.album_date ? fmtDateShort(String(a.album_date).slice(0, 10)) : '';
        var stage = a.current_stage === 'uploaded' ? 'Uploaded, not sent' : stageMeta(a.current_stage).label;
        var t = el(
            '<button class="album">' +
                '<span class="album__frame"><span class="album__pic"></span>' +
                '<span class="album__cap"><strong>' + esc(a.client_name) + '</strong>' +
                '<span>' + esc([a.shoot && (a.shoot.type || a.shoot.package), a.session_date ? fmtDateShort(a.session_date) : ''].filter(Boolean).join(' · ')) + '</span></span>' +
                (a.photo_count ? '<span class="album__n">' + a.photo_count + '</span>' : '') + '</span>' +
                '<span class="album__tag"><span class="pill pill--' + (a.current_stage === 'uploaded' ? 'gold' : stageMeta(a.current_stage).pill) + '">' + esc(stage) + '</span>' +
                (on && a.current_stage === 'delivered' ? '<span>' + esc(on) + '</span>' : '') + '</span>' +
            '</button>'
        );
        if ((a.photos || []).length) Faces.fill(t.querySelector('.album__pic'), a.photos, a.focus);
        else t.querySelector('.album__pic').textContent = initials(a.client_name);
        return t;
    }

    /** Covers by shoot code: the cached list now, the fresh one when it lands. */
    function loadAlbums(paint) {
        state.albums = state.albums || TwellerApi.cachedAlbums();
        paint(state.albums);
        TwellerApi.fetchAlbums().then(function (fresh) {
            var changed = JSON.stringify(fresh) !== JSON.stringify(state.albums);
            state.albums = fresh;
            if (changed) paint(fresh);
        }).catch(function () {});
    }

    /** The client's photos at the top of their screen: a mosaic that opens the gallery. */
    function buildGalleryPeek(d, code) {
        var g = d.gallery, s = d.session;
        var pics = g.preview || [];
        var peek = el('<button class="peek" aria-label="Open the gallery, ' + g.photo_count + ' photos"><span class="peek__big"></span></button>');
        var album = (state.albums || TwellerApi.cachedAlbums()).filter(function (a) { return a.tracking_code === code; })[0];
        Faces.fill(peek.querySelector('.peek__big'), pics.slice(0, 1), album && album.focus);
        if (pics.length > 1) {
            var strip = el('<span class="peek__strip"></span>');
            pics.slice(1).forEach(function (p) {
                var c = el('<span class="peek__sm"></span>');
                Faces.fill(c, [p]);
                strip.appendChild(c);
            });
            peek.appendChild(strip);
        }
        peek.querySelector('.peek__big').appendChild(el('<span class="peek__all">See all ' + g.photo_count + ' photos</span>'));
        peek.addEventListener('click', function () { push(function () { renderGallery(code, s.client_name); }); });
        return peek;
    }

    async function renderGallery(code, clientName) {
        var myScreen = currentScreen();
        function shell() {
            view.innerHTML = '';
            var sc = el('<div class="screen"></div>');
            sc.appendChild(topbar(clientName));
            view.appendChild(sc);
            return sc;
        }
        var cached = state.gallery && state.gallery.code === code ? state.gallery.data : null;
        if (cached) paint(cached);
        else shell().appendChild(el('<div class="wrap"><div class="skeleton" style="height:260px;"></div><div class="skeleton" style="height:180px;"></div></div>'));
        try {
            var g = await TwellerApi.fetchGallery(code);
            var same = cached && JSON.stringify(cached.photos) === JSON.stringify(g.photos);
            state.gallery = { code: code, data: g };
            if (currentScreen() === myScreen && !same) paint(g);
        } catch (e) {
            if (currentScreen() === myScreen && !cached) shell().appendChild(el('<div class="wrap"><div class="card"><p class="empty">Could not load the gallery.<br>' + esc(e.message) + '</p></div></div>'));
        }

        function paint(g) {
            var sc = shell(), photos = g.photos || [];
            var bar = el('<div class="wrap"><div class="btn-row"><button class="btn btn--dark btn--sm">Post or save</button><button class="btn btn--ghost btn--sm">Cover &amp; delete</button></div>' +
                '<p class="hint">' + photos.length + (photos.length === 1 ? ' photo' : ' photos') + '</p></div>');
            var btns = bar.querySelectorAll('button');
            btns[0].addEventListener('click', function () { push(function () { renderSocialPicks(code, clientName); }); });
            btns[1].addEventListener('click', function () { push(function () { renderGalleryManage(code, clientName); }); });
            sc.appendChild(bar);
            if (!photos.length) { sc.appendChild(el('<p class="empty">No photos in this gallery yet.</p>')); return; }
            var wall = el('<div class="wall"><div></div><div></div></div>');
            photos.forEach(function (p, i) {
                var b = el('<button class="wall__p" aria-label="Photo ' + (i + 1) + '"><img src="' + esc(p.thumb_url) + '" loading="lazy" alt=""></button>');
                b.querySelector('img').addEventListener('load', function () { b.style.aspectRatio = 'auto'; });
                b.addEventListener('click', function () { openViewer(photos, i); });
                wall.children[i % 2].appendChild(b);
            });
            sc.appendChild(wall);
        }
    }

    /** Full-screen photos, swipe left and right. Items: { url, thumb_url, label? }, { blob, label } on this phone, or { file, label } from the drive. */
    function openViewer(items, start, fromDrive) {
        var close = overlay(
            '<div class="viewer" role="dialog" aria-label="Photos"><div class="viewer__bar"><span class="viewer__n"></span><button class="viewer__x" aria-label="Close">✕</button></div>' +
            '<div class="viewer__track"></div>' + (fromDrive ? '<div class="viewer__foot"><button class="btn btn--sm">Save to phone</button></div>' : '') + '</div>', false);
        var box = close.node, track = box.querySelector('.viewer__track'), n = box.querySelector('.viewer__n');
        var slides = items.map(function (p) {
            var sl = el('<div class="viewer__s"><img alt=""></div>');
            track.appendChild(sl);
            return sl.firstChild;
        });
        function show(i) {
            n.textContent = (items[i].label ? items[i].label + ' · ' : '') + (i + 1) + ' of ' + items.length;
            if (fromDrive) return showDrive(i);
            // This photo and its neighbours: the thumbnail at once, full quality over it.
            slides.forEach(function (img, k) { if (img._blob && Math.abs(k - i) > 2) { URL.revokeObjectURL(img._blob); img._blob = null; img._on = false; img.removeAttribute('src'); } });
            [i, i + 1, i - 1].forEach(function (k) {
                if (!slides[k] || slides[k]._on) return;
                slides[k]._on = true;
                if (items[k].blob) { slides[k].src = slides[k]._blob = URL.createObjectURL(items[k].blob); return; }
                slides[k].src = items[k].thumb_url || items[k].url;
                var full = new Image();
                full.onload = function () { slides[k].src = full.src; };
                full.src = items[k].url;
            });
        }
        // From the drive: the small picture at once, then this photo, then the ones beside it.
        // Photos further away are let go, so a long look through a card doesn't fill the phone.
        async function showDrive(i) {
            var want = [i, i + 1, i - 1].filter(function (k) { return items[k]; });
            slides.forEach(function (img, k) { if (img._done && Math.abs(k - i) > 2) { img._done(); img._done = null; img._on = false; img.removeAttribute('src'); } });
            for (var k of want) {
                var img = slides[k], f = items[k].file;
                if (img._on) continue;
                img._on = true;
                small(img, f);
                try {
                    var v = await TwellerWD.view(f);
                    if (!box.isConnected) { v.done(); return; }
                    img._done = v.done;
                    img._full = true;
                    img.src = v.url;
                } catch (e) {
                    img._on = false;
                    if (k === cur) toast(e.message, 4000);
                }
                if (cur !== i) return;   // swiped on: that photo comes first
            }
        }
        function small(img, f) { img._full = false; TwellerWD.thumb(f).ready.then(function (p) { if (!img._full) img.src = p.url; }, function () {}); }
        close.gone = function () { slides.forEach(function (img) { if (img._blob) URL.revokeObjectURL(img._blob); }); };
        if (fromDrive) {
            close.gone = function () { slides.forEach(function (img) { if (img._done) img._done(); }); };
            var keep = box.querySelector('.viewer__foot button');
            keep.addEventListener('click', function () {
                var f = items[cur].file;
                saveFromDrive(f.raw ? [f, f.raw] : [f], keep);
            });
        }
        var cur = -1;
        function sync() {
            var i = Math.max(0, Math.min(items.length - 1, Math.round(track.scrollLeft / (track.clientWidth || 1))));
            if (i !== cur) { cur = i; show(i); }
        }
        track.addEventListener('scroll', sync, { passive: true });
        track.scrollLeft = start * track.clientWidth;
        cur = start;
        show(start);
        box.querySelector('.viewer__x').addEventListener('click', function () { close(); });
    }

    // Overlays (viewer, message composer) close with the phone's back button.
    var openOverlay = null;
    function overlay(html, veil) {
        var node = el(html), v = veil ? el('<div class="sheet-veil"></div>') : null, after = null;
        if (v) { document.body.appendChild(v); v.addEventListener('click', function () { close(); }); }
        document.body.appendChild(node);
        history.pushState({ overlay: 1 }, '');
        openOverlay = function () {
            openOverlay = null;
            node.remove();
            if (v) v.remove();
            if (close.gone) close.gone();
            if (after) after();
        };
        function close(then) {
            if (!openOverlay) return;
            after = typeof then === 'function' ? then : null;
            history.back();
        }
        close.node = node;
        return close;
    }

    // ═════════════════════════════════════════════════════════════
    //  SESSION DETAIL
    // ═════════════════════════════════════════════════════════════

    // focus: which section of the account to scroll to — 'booking', 'post',
    // 'pay', 'culling', 'gallery' — so every way into a client lands on
    // their account, at the part you came for.
    function openSession(code, focus) {
        push(function () { renderSession(code, focus); });
    }

    function focusSection(focus) {
        if (!focus) return;
        // After push() has reset the scroll position.
        setTimeout(function () {
            var sec = document.getElementById('sec-' + focus);
            if (!sec) return;
            sec.scrollIntoView({ block: 'start' });
            sec.classList.remove('card--flash');
            void sec.offsetWidth;
            sec.classList.add('card--flash');
        }, 30);
    }

    async function renderSession(code, focus) {
        var myScreen = currentScreen();

        // Cache-first: show the last snapshot instantly, refresh behind
        var cached = TwellerApi.cachedSessionDetail(code);
        if (!cached || !cached.data) {
            // Never opened on this phone: the booking itself is in the client list.
            var row = knownClients().filter(function (s) { return s.tracking_code === code; })[0];
            var known = TwellerApi.cachedSessions();
            cached = row ? { at: known && known.at, data: { session: row, shoot: row.shoot, partial: true } } : null;
        }
        if (cached && cached.data) {
            paintSession(cached.data, code);
            focusSection(focus);
        } else {
            view.innerHTML = '';
            view.appendChild(topbar('Session'));
            view.appendChild(el('<div class="wrap"><div class="skeleton" style="height:130px;"></div><div class="skeleton"></div></div>'));
        }

        try {
            var d = await TwellerApi.fetchSessionDetail(code);
            // Only repaint if this screen is still the one on top
            if (currentScreen() === myScreen) {
                var y = window.scrollY;
                paintSession(d, code);
                // Keep the reader where they are on a background refresh;
                // only jump when nothing was painted before.
                if (cached && cached.data && !(cached.data.partial && focus)) window.scrollTo(0, y); else focusSection(focus);
            }
        } catch (e) {
            var top = currentScreen() === myScreen && cached && view.querySelector('.wrap');
            if (top) {
                var part = cached.data.partial, note = el('<p class="refresh-hint">' + (state.noNet ? 'No internet' : 'The website did not answer') + ' · saved ' + savedAt(cached.at) + '</p>');
                top.insertBefore(note, top.firstChild);
                if (part) view.querySelector('.part-note').textContent = 'Payment, albums and messages load when there is internet.';
            }
            if (!cached && currentScreen() === myScreen) {
                view.innerHTML = '';
                view.appendChild(topbar('Session'));
                view.appendChild(el('<div class="wrap"><div class="card"><p class="empty">Could not load this session.<br>' + esc(e.message) + '</p></div></div>'));
            }
        }
    }

    /** What this phone is doing for a client right now: { text, part }, or null. */
    function doingFor(code, type) {
        var task = taskFor(code, type), up = state.up, q = state.q[code + '|' + type];
        var feed = feedFor(code + '|' + type);
        if (feed) return { text: 'Uploading ' + Math.min(up.at + 1, up.of) + ' of ' + up.of, part: up.of ? Math.min(1, (up.at + (up.part || 0)) / up.of) : 0 };
        if (task) return { text: taskText(task), part: taskPart(task) };
        if (!q || !q.wait && !q.error) return null;
        var all = q.wait + q.done + q.error;
        if (up && up.item && keyOf(up.item) === code + '|' + type) return { text: 'Uploading ' + Math.min(q.done + 1, all) + ' of ' + all, part: (q.done + (up.part || 0)) / all };
        return { text: q.error && !q.wait ? q.error + ' did not upload' : (q.wait + q.error) + ' waiting to upload', part: q.done / all };
    }
    /** Keeps a box on the client's page showing it as it goes on. */
    function live(box, code, type, otherwise) {
        box.setAttribute('data-live', '');
        box._live = function () {
            var now = doingFor(code, type);
            box.classList.toggle('action--live', !!now);
            box.querySelector('.action__sub').textContent = now ? now.text : otherwise;
            box.querySelector('.progress').hidden = !now;
            if (now) box.querySelector('.progress__bar').style.width = Math.round(now.part * 100) + '%';
        };
        box._live();
    }
    function cullingLine(c, can) {
        if (!c || !c.proof_count) return 'Watermarked proofs for selection';
        return c.submitted ? c.selection_count + (can && !can.unlimited ? ' of ' + can.included : '') + ' chosen · ' + c.proof_count + ' uploaded' : c.proof_count + ' uploaded · ' + (c.ready ? 'client choosing' : 'client not told yet');
    }

    /** How many photos they can choose: more when they paid for more on the day. */
    function buildChoose(d, code) {
        var c = d.choose, now = c.included;
        if (c.unlimited) return el('<p class="hint">They can choose every photo.</p>');
        var box = el('<div class="choose"><div class="choose__text"><strong>Photos they can choose</strong><span></span></div>' +
            '<div class="choose__set"><button type="button" aria-label="One less">−</button><input type="number" min="1" max="998" inputmode="numeric" aria-label="Photos they can choose" value="' + now + '"><button type="button" aria-label="One more">+</button></div>' +
            '<button type="button" class="btn btn--sm choose__save" hidden>Save</button></div>');
        var input = box.querySelector('input'), save = box.querySelector('.choose__save'), b = box.querySelectorAll('.choose__set button');
        function words() { box.querySelector('span').textContent = c.changed ? 'The package has ' + c.package + '. More than ' + c.included + ' is charged as extra.' : 'From the package. Change it if they paid for more.'; }
        function seen() { save.hidden = !(+input.value >= 1) || +input.value === now; save.textContent = 'Save ' + input.value + ' photos'; }
        function step(by) { input.value = Math.min(998, Math.max(1, (parseInt(input.value, 10) || 0) + by)); seen(); }
        b[0].addEventListener('click', function () { step(-1); });
        b[1].addEventListener('click', function () { step(1); });
        input.addEventListener('input', seen);
        input.addEventListener('focus', function () { input.select(); });
        save.addEventListener('click', async function () {
            save.disabled = true;
            try {
                c = d.choose = (await TwellerApi.setIncluded(code, input.value)).photos;
                now = c.included;
                input.value = now;
                words();
                seen();
                toast('Saved. They can choose ' + now + (now === 1 ? ' photo.' : ' photos.'));
            } catch (e) { toast('Not saved: ' + e.message, 5000); }
            save.disabled = false;
        });
        words();
        return box;
    }

    /** The culling job: how far it is, the photos, and what to do next. */
    function buildCulling(d, code) {
        var c = d.culling, s = d.session, picks = d.selections || [];
        var card = el('<div class="card" id="sec-culling"><div class="card__title">Photo selection (culling)</div></div>');
        if (!c || !c.proof_count) {
            card.appendChild(el('<p class="empty" style="padding:10px 0;">No proofs yet.<br>Use <strong>Upload for Culling</strong> above to start.</p>'));
            if (d.choose) card.appendChild(buildChoose(d, code));
            return card;
        }
        function at(v) { return /^\d{4}-/.test(String(v || '')) ? fmtStamp(String(v)) : ''; }
        var far = c.submitted ? 4 : c.ready ? 2 : 1;
        var steps = [['Uploaded', c.proof_count + ' photos'], ['Client told', c.ready ? at(c.ready) : ''], ['Choosing', far === 2 ? 'Now' : ''], ['Picks in', c.submitted ? picks.length + (d.choose && !d.choose.unlimited ? ' of ' + d.choose.included : ' photos') : '']];
        card.appendChild(el('<ol class="steps">' + steps.map(function (x, i) { return '<li class="' + (i < far ? 'is-done' : i === far ? 'is-now' : '') + '"><strong>' + x[0] + '</strong><span>' + esc(x[1]) + '</span></li>'; }).join('') + '</ol>'));
        if ((c.preview || []).length) {
            var rest = c.proof_count - c.preview.length;
            var row = el('<button class="job__pics" aria-label="See all culling photos">' + c.preview.map(function (p, i) {
                return '<span class="job__p"><span class="job__img"><img src="' + esc(p.thumb) + '" loading="lazy" alt=""></span>' + (rest > 0 && i === c.preview.length - 1 ? '<span class="job__rest">+' + rest + '</span>' : '') + '</span>';
            }).join('') + '</button>');
            row.addEventListener('click', function () { push(function () { renderProofs(code, s.client_name); }); });
            card.appendChild(row);
        }
        if (d.choose) card.appendChild(buildChoose(d, code));
        function button(label, cls, fn) {
            var b = el('<button class="btn btn--sm ' + cls + '" style="margin:12px 8px 0 0;">' + label + '</button>');
            b.addEventListener('click', function () { fn(b); });
            card.appendChild(b);
        }
        if (c.submitted) {
            card.appendChild(el('<p class="hint" style="margin-bottom:0;">Sent their picks ' + esc(at(c.submitted)) + '.</p>'));
            if (picks.length && (!d.raws || d.raws.ready < d.raws.picked)) button('Upload the RAWs of the picks', '', function () { push(function () { renderRaws(s); }); });
        } else if (!c.ready) {
            button(ICONS.mail + ' Tell the client they can choose', 'btn--dark', async function (b) {
                b.disabled = true;
                try { await tellClient(code); renderSession(code); }
                catch (e) { b.disabled = false; toast('Could not do that: ' + e.message, 5000); }
            });
        }
        if (d.links && d.links.culling) {
            button('Copy the client’s link', 'btn--ghost', function () { copyText(d.links.culling, 'Link copied. Paste it in WhatsApp or an email.'); });
            button('Open selection portal ' + ICONS.link, 'btn--ghost', function () { openExternal(d.links.culling); });
        }
        return card;
    }

    /** Every culling photo of a client that is online, with their picks marked. */
    async function renderProofs(code, who) {
        var mine = currentScreen(), only = false;
        view.innerHTML = '';
        var screen = el('<div class="screen"></div>'), wrap = el('<div class="wrap"><div class="skeleton" style="height:220px;"></div></div>');
        screen.appendChild(topbar('Culling photos — ' + who));
        screen.appendChild(wrap);
        view.appendChild(screen);
        var list;
        try { list = (await TwellerApi.fetchProofs(code)).proofs; } catch (e) {
            if (currentScreen() === mine) wrap.innerHTML = '<div class="card"><p class="empty">' + (/HTTP 404|No route/i.test(e.message) ? 'Your website needs the Tweller Bookings plugin 3.96.0 or later.' : 'Could not load the photos.<br>' + esc(e.message)) + '</p></div>';
            return;
        }
        if (currentScreen() !== mine) return;
        var picked = list.filter(function (p) { return p.selected; });
        (function draw() {
            var show = only ? picked : list;
            wrap.innerHTML = '';
            if (picked.length) {
                var seg = el('<div class="seg"><button class="seg__opt' + (only ? '' : ' seg__opt--on') + '">All · ' + list.length + '</button><button class="seg__opt' + (only ? ' seg__opt--on' : '') + '">Picked · ' + picked.length + '</button></div>');
                [].forEach.call(seg.children, function (b, i) { b.addEventListener('click', function () { only = !!i; draw(); }); });
                wrap.appendChild(seg);
            } else wrap.appendChild(el('<p class="hint">' + nPhotos(list.length) + ' online. Nothing picked yet.</p>'));
            var grid = el('<div class="job__pics job__pics--big"></div>');
            show.forEach(function (p, i) {
                var t = el('<button class="job__p' + (p.selected ? ' job__p--picked' : '') + '" aria-label="' + esc(p.filename) + '"><span class="job__img"><img src="' + esc(p.thumb_url) + '" loading="lazy" alt=""></span><span class="job__st">' + (p.selected ? '★' : '') + '</span></button>');
                t.addEventListener('click', function () { openViewer(show.map(function (x) { return { url: x.url, thumb_url: x.thumb_url, label: x.filename }; }), i); });
                grid.appendChild(t);
            });
            wrap.appendChild(grid);
        })();
    }

    function paintSession(d, code) {
        var s = d.session;
        var screen = el('<div class="screen"></div>');
        screen.appendChild(topbar(s.client_name));
        var wrap = el('<div class="wrap"></div>');
        screen.appendChild(wrap);

        // Hero
        var when = whenText(s.session_date, s.session_time);
        var resched = d.reschedule || { pending: null, history: [] };
        wrap.appendChild(el(
            '<div class="hero">' +
                '<div class="hero__top">' +
                    '<span class="avatar">' + esc(initials(s.client_name)) + '</span>' +
                    '<div><div class="hero__name">' + esc(s.client_name) + '</div>' +
                    '<div class="hero__when">' + esc(resched.pending ? 'Needs a new date' : when) + '</div>' +
                    '<div class="hero__meta">' + esc(shootName({ shoot: d.shoot, package_type: s.package_type })) + '</div></div>' +
                '</div>' +
                '<div class="hero__pills">' +
                    '<span class="pill pill--stage"><span class="pill__dot"></span>' + esc(stageMeta(s.current_stage).label) + '</span>' +
                    '<span class="pill pill--onblack">' + esc(payMeta(s.payment_status).label) + '</span>' +
                    '<span class="pill pill--onblack hero-code">' + esc(s.tracking_code) + '</span>' +
                    (d.social ? '<span class="pill pill--onblack hero-post">' + esc(postShort(d.social)) + '</span>' : '') +
                '</div>' +
            '</div>'
        ));
        wrap.querySelector('.hero-code').addEventListener('click', function () {
            copyText(s.tracking_code, 'Shoot code copied.');
        });
        var heroPost = wrap.querySelector('.hero-post');
        if (heroPost) heroPost.addEventListener('click', function () { focusSection('post'); });

        wrap.appendChild(buildWhatsApp(d));
        if (resched.pending) wrap.appendChild(buildScheduleCard(s, code, resched));

        // Their photos first, with the uploads right under them
        if (d.gallery && d.gallery.photo_count > 0) {
            if ((d.gallery.preview || []).length) {
                wrap.appendChild(buildGalleryPeek(d, code));
            } else {
                // A website on an older plugin sends no pictures with the client,
                // so take them from the gallery itself.
                var spot = el('<div><div class="skeleton" style="height:260px;"></div></div>');
                wrap.appendChild(spot);
                TwellerApi.fetchGallery(code).catch(function () { return { photos: [] }; }).then(function (g) {
                    d.gallery.preview = (g.photos || []).slice(0, 5).map(function (p) { return { id: p.id, thumb: p.thumb_url || p.url }; });
                    spot.replaceWith(buildGalleryPeek(d, code));
                });
            }
        }

        // Primary actions
        var actions = el(
            '<div class="actions">' +
                '<button class="action" id="act-cull">' +
                    '<span class="action__icon action__icon--gold">' + ICONS.filter + '</span>' +
                    '<div class="action__name">Upload for Culling</div>' +
                    '<div class="action__sub"></div><div class="progress" hidden><div class="progress__bar"></div></div>' +
                '</button>' +
                '<button class="action" id="act-deliver">' +
                    '<span class="action__icon action__icon--dark">' + ICONS.gallery + '</span>' +
                    '<div class="action__name">Upload to Gallery</div>' +
                    '<div class="action__sub"></div><div class="progress" hidden><div class="progress__bar"></div></div>' +
                '</button>' +
                '<button class="action action--wide" id="act-originals">' +
                    '<span class="action__icon action__icon--white">' + ICONS.gallery + '</span>' +
                    '<span><div class="action__name">White background set</div>' +
                    '<div class="action__sub">' + esc(originalsLine(d.originals)) + '</div></span>' +
                    '<span class="row__chev">' + ICONS.chev + '</span>' +
                '</button>' +
                '<button class="action action--wide" id="act-raws">' +
                    '<span class="action__icon action__icon--dark">' + ICONS.upload + '</span>' +
                    '<span><div class="action__name">RAW files</div>' +
                    '<div class="action__sub">' + esc(rawsLine(d.raws)) + '</div></span>' +
                    '<span class="row__chev">' + ICONS.chev + '</span>' +
                '</button>' +
            '</div>'
        );
        actions.querySelector('#act-cull').addEventListener('click', function () {
            push(function () { renderCullingUpload(d); });
        });
        actions.querySelector('#act-deliver').addEventListener('click', function () {
            push(function () { renderGalleryUpload(d); });
        });
        actions.querySelector('#act-raws').addEventListener('click', function () { push(function () { renderRaws(s); }); });
        if (d.partial) actions.querySelector('#act-originals').remove();
        else actions.querySelector('#act-originals').addEventListener('click', function () {
            push(function () { renderOriginals(d); });
        });
        live(actions.querySelector('#act-cull'), code, 'proof', cullingLine(d.culling, d.choose));
        live(actions.querySelector('#act-deliver'), code, 'gallery', d.gallery && d.gallery.photo_count ? nPhotos(d.gallery.photo_count) + ' · ' + (s.current_stage === 'delivered' ? 'delivered' : 'not sent yet') : 'Finished photos · full quality');
        wrap.appendChild(actions);
        var uploads = actions;
        var cul = buildCulling(d, code), hasProofs = d.culling && d.culling.proof_count > 0;
        if (hasProofs) wrap.appendChild(cul);

        if (d.shoot) wrap.appendChild(buildShootCard(d));

        // Contact & logistics
        var contact = el('<div class="card"><div class="card__title">Contact &amp; shoot</div></div>');
        function infoRow(icon, label, value, href) {
            if (!value) return null;
            var tag = href ? 'a' : 'div';
            var r = el(
                '<' + tag + ' class="info"' + (href ? ' href="' + esc(href) + '"' : '') + '>' +
                    '<span class="info__icon">' + icon + '</span>' +
                    '<span><div class="info__label">' + esc(label) + '</div>' +
                    '<div class="info__value">' + esc(value) + '</div></span>' +
                '</' + tag + '>'
            );
            return r;
        }
        var codeRow = el(
            '<div class="info">' +
                '<span class="info__icon">' + ICONS.link + '</span>' +
                '<span style="flex:1; min-width:0;"><div class="info__label">Shoot code</div>' +
                '<div class="info__value" style="word-break:break-all;">' + esc(s.tracking_code) + '</div></span>' +
                '<button class="btn btn--ghost btn--sm" style="flex-shrink:0;">Copy</button>' +
            '</div>'
        );
        codeRow.querySelector('button').addEventListener('click', function () {
            copyText(s.tracking_code, 'Shoot code copied.');
        });
        contact.appendChild(codeRow);
        [
            infoRow(ICONS.cal, 'Date & time', when),
            infoRow(ICONS.pin, 'Location', s.location),
            infoRow(ICONS.phone, 'Phone', s.client_phone, s.client_phone ? 'tel:' + s.client_phone : null),
            infoRow(ICONS.mail, 'Email', s.client_email, s.client_email ? 'mailto:' + s.client_email : null),
            infoRow(ICONS.users, 'People', s.members_count > 1 ? s.members_count + ' people' : null)
        ].forEach(function (r) { if (r) contact.appendChild(r); });
        wrap.appendChild(contact);
        if (d.partial) {
            wrap.appendChild(el('<div class="card"><p class="empty part-note">Loading the rest...</p></div>'));
            view.innerHTML = '';
            view.appendChild(screen);
            return;
        }

        if (!resched.pending) wrap.appendChild(buildScheduleCard(s, code, resched));
        wrap.appendChild(buildPostingCard(d, code));

        // Payment — figures come from the server so the app never recomputes.
        var payInfo = d.payment || {
            total: s.total_amount || 0,
            deposit: s.deposit_amount || 0,
            balance: Math.max(0, (s.total_amount || 0) - (s.deposit_amount || 0))
        };
        var pay = el(
            '<div class="card" id="sec-pay"><div class="card__title">Payment</div>' +
                '<div class="kv"><span class="kv__k">Package total</span><span class="kv__v kv__v--big">' + esc(money(payInfo.total)) + '</span></div>' +
                '<div class="kv"><span class="kv__k">Received</span><span class="kv__v">' + esc(money(payInfo.deposit)) + '</span></div>' +
                '<div class="kv"><span class="kv__k">Balance due</span><span class="kv__v">' + (payInfo.balance > 0 ? esc(money(payInfo.balance)) : 'Paid in full') + '</span></div>' +
                '<div class="kv"><span class="kv__k">Status</span><span class="kv__v">' + payPill(s.payment_status) + '</span></div>' +
            '</div>'
        );

        var receipt = d.receipt;
        var receiptStatus = receipt && receipt.status ? receipt.status : 'pending';

        // The receipt itself, shown inline — no more hunting a bare link.
        if (receipt && receipt.url) {
            var rc = el('<div style="margin-top:12px;"></div>');
            rc.appendChild(el(
                '<div class="kv"><span class="kv__k">Bank transfer receipt' +
                (receiptStatus !== 'pending' ? ' · ' + esc(receiptStatus) : '') +
                '</span><span class="kv__v"><a href="' + esc(receipt.url) + '" target="_blank">Open ↗</a></span></div>'
            ));
            rc.appendChild(el(
                '<a href="' + esc(receipt.url) + '" target="_blank">' +
                '<img src="' + esc(receipt.url) + '" alt="Receipt" style="width:100%; border-radius:10px; margin-top:8px; border:1px solid var(--line);"></a>'
            ));
            pay.appendChild(rc);
        }

        // Awaiting verification → the real approve/reject flow, in-app.
        if (s.payment_status === 'verifying' || (receipt && receipt.url && receiptStatus === 'pending')) {
            var approve = el('<div class="card card--warn" style="margin-top:12px;"><div class="card__title">Verify this payment</div></div>');
            approve.appendChild(el('<p class="hint" style="margin-top:0;">' +
                (receipt && receipt.ocr
                    ? 'Detected on the receipt: <strong>' + esc(receipt.ocr) + '</strong>. '
                    : '') +
                'Enter the amount actually received.</p>'));

            var amtVal = payInfo.total ? parseFloat(payInfo.total).toFixed(2) : '';
            approve.appendChild(el('<div class="field"><label>Amount received (TT$)</label>' +
                '<input type="number" id="verify-amt" min="0" step="0.01" inputmode="decimal" value="' + amtVal + '"></div>'));
            approve.appendChild(el('<p class="hint" style="margin-top:0;">The full ' + esc(money(payInfo.total)) +
                ' marks the booking paid; anything less is a deposit, and the client is emailed their balance.</p>'));

            var actions = el('<div style="display:flex; gap:10px; margin-top:4px;"></div>');
            var approveBtn = el('<button class="btn btn--dark" style="flex:1;">Approve &amp; confirm</button>');
            var rejectBtn = el('<button class="btn btn--danger" style="flex:1;">Reject</button>');
            actions.appendChild(approveBtn);
            actions.appendChild(rejectBtn);
            approve.appendChild(actions);

            approveBtn.addEventListener('click', async function () {
                var amt = parseFloat((document.getElementById('verify-amt') || {}).value);
                if (isNaN(amt) || amt <= 0) { toast('Enter the amount received.'); return; }
                approveBtn.disabled = true; rejectBtn.disabled = true;
                try {
                    var r = await TwellerApi.verifyReceipt(code, 'approve', amt);
                    toast(r && r.status === 'paid'
                        ? 'Confirmed — marked paid in full.'
                        : 'Confirmed — deposit recorded, balance emailed to the client.');
                    renderSession(code);
                } catch (e) {
                    approveBtn.disabled = false; rejectBtn.disabled = false;
                    toast('Could not approve: ' + e.message, 5000);
                }
            });
            rejectBtn.addEventListener('click', async function () {
                if (!confirm('Reject this receipt? The client will be asked to re-upload.')) return;
                approveBtn.disabled = true; rejectBtn.disabled = true;
                try {
                    await TwellerApi.verifyReceipt(code, 'reject', 0);
                    toast('Receipt rejected — client asked to re-upload.');
                    renderSession(code);
                } catch (e) {
                    approveBtn.disabled = false; rejectBtn.disabled = false;
                    toast('Could not reject: ' + e.message, 5000);
                }
            });
            pay.appendChild(approve);
        } else if (s.payment_status !== 'paid') {
            // Nothing to verify — keep a simple manual "mark paid".
            var markPaid = el('<button class="btn btn--sm btn--ghost" style="margin-top:12px;">Mark as fully paid</button>');
            markPaid.addEventListener('click', async function () {
                if (!confirm('Mark ' + s.client_name + ' as fully paid?')) return;
                markPaid.disabled = true;
                try {
                    await TwellerApi.updateSession(code, { payment_status: 'paid' });
                    toast('Payment marked as paid.');
                    renderSession(code);
                } catch (e) {
                    markPaid.disabled = false;
                    toast('Could not update: ' + e.message, 5000);
                }
            });
            pay.appendChild(markPaid);
        }
        wrap.appendChild(pay);

        // Culling status
        if (!hasProofs) wrap.appendChild(cul);

        // Gallery status
        var gal = el('<div class="card" id="sec-gallery"><div class="card__title">Delivery gallery</div></div>');
        if (d.gallery && d.gallery.photo_count > 0) {
            gal.appendChild(el(
                '<div class="kv"><span class="kv__k">Photos</span><span class="kv__v">' + d.gallery.photo_count + '</span></div>' +
                ''
            ));
            gal.appendChild(el(
                '<div class="kv"><span class="kv__k">Size on site</span><span class="kv__v">' + esc(String(d.gallery.total_size_mb)) + ' MB</span></div>'
            ));
            var manageBtn = el('<button class="btn btn--sm" style="margin-top:12px;">' + ICONS.gallery + ' Manage gallery — view, cover, delete</button>');
            manageBtn.addEventListener('click', function () {
                push(function () { renderGalleryManage(code, s.client_name); });
            });
            gal.appendChild(manageBtn);


            var labBtn = el('<button class="btn btn--ghost btn--sm" style="margin-top:8px;">🖨 Send album to print lab</button>');
            labBtn.addEventListener('click', function () {
                push(function () { renderSendToLab(d); });
            });
            gal.appendChild(labBtn);

            if (s.current_stage !== 'delivered') {
                var deliverBtn = el('<button class="btn btn--dark btn--sm" style="margin-top:12px;">✉ Mark delivered &amp; send gallery email</button>');
                deliverBtn.addEventListener('click', async function () {
                    if (!confirm('Send ' + s.client_name + ' the delivery email with their gallery link?')) return;
                    deliverBtn.disabled = true;
                    try {
                        await TwellerApi.advanceStage(code, 'delivered', 'Delivered from mobile app');
                        toast('Delivered — client has the gallery email.');
                        renderSession(code);
                    } catch (e) {
                        deliverBtn.disabled = false;
                        toast('Could not mark delivered: ' + e.message, 5000);
                    }
                });
                gal.appendChild(deliverBtn);
            }
            if (d.links && d.links.tracker) {
                var openGal = el('<button class="btn btn--sm btn--ghost" style="margin-top:8px;">Open client gallery ' + ICONS.link + '</button>');
                openGal.addEventListener('click', function () { openExternal(d.links.tracker); });
                gal.appendChild(openGal);
            }
        } else {
            gal.appendChild(el('<p class="empty" style="padding:10px 0;">Nothing delivered yet.<br>Use <strong>Deliver to Gallery</strong> when the edit is done.</p>'));
        }
        // With photos in it, the gallery belongs up by the uploads.
        if (d.gallery && d.gallery.photo_count > 0) wrap.insertBefore(gal, uploads.nextSibling);
        else wrap.appendChild(gal);

        // Timeline
        wrap.appendChild(buildTimeline(d));

        // Pipeline control
        var stageCard = el('<div class="card"><div class="card__title">Move stage</div><p class="hint" style="margin-top:0;">Stages marked ✉ email the client automatically.</p></div>');
        var sel = el('<select id="stage-select"></select>');
        (d.stages || []).forEach(function (st) {
            var opt = document.createElement('option');
            opt.value = st.key;
            opt.textContent = st.label + (st.notify ? '  ✉' : '');
            if (st.key === s.current_stage) opt.selected = true;
            sel.appendChild(opt);
        });
        var selWrap = el('<div class="field"></div>');
        selWrap.appendChild(sel);
        stageCard.appendChild(selWrap);
        var moveBtn = el('<button class="btn btn--ghost btn--sm">Set stage</button>');
        moveBtn.addEventListener('click', async function () {
            var target = sel.value;
            if (target === s.current_stage) { toast('Already at that stage.'); return; }
            var st = (d.stages || []).filter(function (x) { return x.key === target; })[0];
            if (st && st.notify && !confirm('"' + st.label + '" sends the client an email. Continue?')) return;
            moveBtn.disabled = true;
            try {
                await TwellerApi.advanceStage(code, target, 'Set from mobile app');
                toast('Stage updated.');
                renderSession(code);
            } catch (e) {
                moveBtn.disabled = false;
                toast('Could not move stage: ' + e.message, 5000);
            }
        });
        stageCard.appendChild(moveBtn);
        wrap.appendChild(stageCard);

        // Notes
        var notes = el(
            '<div class="card"><div class="card__title">Notes</div>' +
                '<div class="field"><textarea id="notes-input" placeholder="Shoot notes, requests, reminders...">' + esc(s.notes || '') + '</textarea></div>' +
                '<button class="btn btn--ghost btn--sm" id="notes-save">Save notes</button>' +
            '</div>'
        );
        notes.querySelector('#notes-save').addEventListener('click', async function () {
            var btn = this;
            btn.disabled = true;
            try {
                await TwellerApi.updateSession(code, { notes: notes.querySelector('#notes-input').value });
                toast('Notes saved.');
            } catch (e) {
                toast('Could not save: ' + e.message, 5000);
            }
            btn.disabled = false;
        });
        wrap.appendChild(notes);

        // Danger zone
        var danger = el('<button class="btn btn--danger">Delete this session…</button>');
        danger.addEventListener('click', async function () {
            if (!confirm('Delete ' + s.client_name + '\'s session (' + code + ')?\n\nThis removes the session, its proofs AND its delivery gallery from the website. This cannot be undone.')) return;
            if (!confirm('Really delete EVERYTHING for ' + s.client_name + '? Last chance.')) return;
            danger.disabled = true;
            danger.textContent = 'Deleting…';
            try {
                await TwellerApi.deleteSession(code);
                toast(s.client_name + '\'s session deleted.');
                renderRoot('clients');
            } catch (e) {
                danger.disabled = false;
                danger.textContent = 'Delete this session…';
                toast('Could not delete: ' + e.message, 5000);
            }
        });
        wrap.appendChild(danger);

        view.innerHTML = '';
        view.appendChild(screen);
    }

    // ── Posting permission ───────────────────────────────────────
    // What the client agreed to at booking, shown on every account, with
    // the photo picker (share to social / save to phone) one tap away.
    function postShort(social) {
        if (!social) return '';
        if (social.limit === 0) return 'Do not post';
        if (social.limit === null) return 'OK to post';
        return 'OK to post · ' + social.remaining + ' of ' + social.limit + ' left';
    }

    function buildPostingCard(d, code) {
        var s = d.session;
        var social = d.social;
        var card = el('<div class="card" id="sec-post"><div class="card__title">Posting permission</div></div>');
        if (!social) {
            card.appendChild(el('<p class="hint" style="margin-top:0;">The website didn\'t send this client\'s posting choice — update the Tweller Bookings plugin.</p>'));
            return card;
        }
        var tone = social.limit === 0 ? 'pill--red' : (social.limit === null ? 'pill--green' : 'pill--gold');
        card.appendChild(el('<div><span class="pill ' + tone + '"><span class="pill__dot"></span>' + esc(social.label || postShort(social)) + '</span></div>'));

        var posted = (social.posted || []).length;
        var detail;
        if (social.limit === 0) {
            detail = 'Don\'t share these photos anywhere. You can still save them to the phone.';
        } else if (social.limit === null) {
            detail = posted ? posted + ' photo' + (posted === 1 ? '' : 's') + ' posted so far.' : 'Nothing posted yet.';
        } else {
            detail = posted + ' of ' + social.limit + ' posted · <strong>' + social.remaining + ' left</strong>.';
        }
        card.appendChild(el('<p class="hint">' + detail + '</p>'));

        var count = d.gallery && d.gallery.photo_count ? d.gallery.photo_count : 0;
        if (count > 0) {
            var label = social.limit === 0 ? 'Choose photos to save to phone' : 'Choose photos to post or save';
            var btn = el('<button class="btn btn--dark btn--sm">' + ICONS.gallery + ' ' + label + ' (' + count + ')</button>');
            btn.addEventListener('click', function () {
                push(function () { renderSocialPicks(code, s.client_name); });
            });
            card.appendChild(btn);
        } else {
            card.appendChild(el('<p class="hint" style="margin-bottom:0;">You can pick photos once the gallery is uploaded.</p>'));
        }
        return card;
    }

    // ── Reschedule / cancel ──────────────────────────────────────
    // The server moves (or removes) the Google Calendar event itself; the
    // reply says whether that worked, and that is what the toast reports.
    function refreshOverviewQuietly() {
        TwellerApi.fetchOverview().then(function (d) {
            state.overview = d;
            refreshHomeBadge((d.reschedules || []).length);
        }).catch(function () {});
    }

    function laterError(e) {
        return /HTTP 404|No route/i.test(e.message)
            ? 'The website needs Tweller Bookings plugin 3.83.0 for this. Update it, then try again.'
            : 'Could not reschedule: ' + e.message;
    }

    function calendarNote(r) {
        return (r && r.calendar && r.calendar.message) ? ' ' + r.calendar.message : '';
    }

    function whenText(date, time) {
        return fmtDate(date) + (time ? ' · ' + fmtClock(time) : '');
    }

    /** Every date change on this booking, newest first. */
    function buildDateHistory(history) {
        if (!history || !history.length) return null;
        var box = el('<div class="dlog"><div class="dlog__t">Date changes</div></div>');
        history.forEach(function (h) {
            var from = whenText(h.from_date, h.from_time);
            var line = h.type === 'held' ? 'Taken off ' + from + ', new date to be decided'
                : h.type === 'restored' ? 'Kept the original date, ' + from
                : 'Moved from ' + from + ' to ' + whenText(h.to_date, h.to_time);
            box.appendChild(el('<div class="dlog__i"><strong>' + esc(line) + '</strong><span>' + esc(fmtStamp(h.at)) + (h.reason ? ' · “' + esc(h.reason) + '”' : '') + '</span></div>'));
        });
        return box;
    }

    function buildScheduleCard(s, code, resched) {
        var pending = resched.pending;
        var hasEmail = !!s.client_email;
        var card = el('<div class="card' + (pending && s.current_stage !== 'cancelled' ? ' card--warn' : '') + '" id="sec-booking"><div class="card__title">' + (pending && s.current_stage !== 'cancelled' ? 'Needs a new date' : 'Booking') + '</div></div>');
        var log = buildDateHistory(resched.history);

        if (s.current_stage === 'cancelled') {
            card.appendChild(el('<p class="hint" style="margin-top:0;">This session is cancelled. Its time slot is open again and it is off your Google Calendar.</p>'));
            var back = el('<button class="btn btn--ghost btn--sm">Reinstate session</button>');
            back.addEventListener('click', async function () {
                if (!confirm('Reinstate ' + s.client_name + '\'s session on ' + fmtDate(s.session_date) + '? It goes back on your Google Calendar.')) return;
                back.disabled = true;
                try {
                    var r = await TwellerApi.reinstateSession(code);
                    toast('Session reinstated.' + calendarNote(r), 5000);
                    renderSession(code);
                } catch (e) { back.disabled = false; toast('Could not reinstate: ' + e.message, 5000); }
            });
            card.appendChild(back);
            if (log) card.appendChild(log);
            return card;
        }

        if (pending) {
            card.appendChild(el(
                '<div class="kv"><span class="kv__k">Original date</span><span class="kv__v">' + esc(whenText(pending.from_date, pending.from_time)) + '</span></div>'));
            card.appendChild(el(
                '<div class="kv"><span class="kv__k">Rescheduled on</span><span class="kv__v">' + esc(fmtStamp(pending.requested_at)) + '</span></div>'));
            if (pending.reason) card.appendChild(el('<div class="kv"><span class="kv__k">Reason</span><span class="kv__v">' + esc(pending.reason) + '</span></div>'));
        }

        // Rescheduled, new date still to be decided
        var later = el(
            '<div style="display:none;">' +
                '<p class="hint" style="margin-top:0;">Takes ' + esc(s.client_name) + ' off ' + esc(whenText(s.session_date, s.session_time)) + ', opens that time for other bookings and removes it from your calendar. You\'ll see a reminder on Home until you set the new date.</p>' +
                '<div class="field"><label>Reason (optional)</label><textarea class="rl-reason" placeholder="e.g. Baby is sick, will message in January"></textarea></div>' +
                '<div class="btn-row"><button class="btn btn--ghost btn--sm">Back</button><button class="btn btn--dark btn--sm">Reschedule</button></div>' +
            '</div>'
        );
        var laterBtns = later.querySelectorAll('button');
        laterBtns[0].addEventListener('click', function () { later.style.display = 'none'; btns.style.display = ''; });
        laterBtns[1].addEventListener('click', async function () {
            var btn = this;
            btn.disabled = true;
            try {
                var r = await TwellerApi.rescheduleLater(code, later.querySelector('.rl-reason').value.trim(), false);
                toast('Saved. ' + s.client_name + ' is on your "Needs a new date" list.' + calendarNote(r), 6000);
                renderSession(code);
                refreshOverviewQuietly();
            } catch (e) { btn.disabled = false; toast(laterError(e), 6000); }
        });

        var form = el(
            '<div style="display:none;">' +
                '<div class="field"><label>New date</label><input type="date" class="rs-date" value="' + esc(s.session_date || '') + '"></div>' +
                '<div class="field"><label>New time (leave empty for all day)</label><input type="time" class="rs-time" value="' + esc((s.session_time || '').slice(0, 5)) + '"></div>' +
                (hasEmail ? '<label class="toggle"><input type="checkbox" class="rs-notify" checked><span>Email the client the new date &amp; time</span></label>' : '') +
                '<div class="btn-row"><button class="btn btn--ghost btn--sm rs-cancel">Back</button><button class="btn btn--dark btn--sm rs-save">Save new date</button></div>' +
            '</div>'
        );
        var btns = el('<div class="btn-row"><button class="btn btn--ghost btn--sm">Reschedule…</button><button class="btn btn--danger btn--sm">Cancel session…</button></div>');
        var rsBtn = btns.children[0], cxBtn = btns.children[1];
        if (pending) {
            rsBtn.textContent = 'Set new date';
            rsBtn.className = 'btn btn--dark btn--sm';
        }

        function openForm() { btns.style.display = 'none'; form.style.display = ''; }
        rsBtn.addEventListener('click', function () {
            if (pending) { openForm(); return; }
            sheet('Reschedule ' + s.client_name, [
                { label: 'Decide the date later', cls: 'btn--primary', fn: function () { btns.style.display = 'none'; later.style.display = ''; } },
                { label: 'I have the new date', cls: 'btn--dark', fn: openForm },
                { label: 'Back' }
            ]);
        });
        form.querySelector('.rs-cancel').addEventListener('click', function () { form.style.display = 'none'; btns.style.display = ''; });
        form.querySelector('.rs-save').addEventListener('click', async function () {
            var btn = this;
            var date = form.querySelector('.rs-date').value;
            var time = form.querySelector('.rs-time').value;
            var notifyEl = form.querySelector('.rs-notify');
            var notify = notifyEl ? notifyEl.checked : false;
            if (!date) { toast('Pick a date.'); return; }
            if (date === s.session_date && time === (s.session_time || '').slice(0, 5)) { toast('That is the current date and time.'); return; }
            btn.disabled = true;
            btn.textContent = 'Saving…';
            try {
                var r = await TwellerApi.rescheduleSession(code, date, time, notify);
                toast('Moved to ' + fmtDate(date) + (time ? ' · ' + fmtClock(time) : '') + '.' +
                    calendarNote(r) + (r.emailed ? ' Client emailed.' : ''), 6000);
                renderSession(code);
                refreshOverviewQuietly();
            } catch (e) {
                btn.disabled = false;
                btn.textContent = 'Save new date';
                toast('Could not reschedule: ' + e.message, 5000);
            }
        });

        async function doCancel(notify) {
            var reason = '';
            if (notify) {
                reason = prompt('Optional note to include in the email to ' + s.client_name + ':', '');
                if (reason === null) return;
            }
            cxBtn.disabled = true;
            try {
                var r = await TwellerApi.cancelSession(code, reason, notify);
                toast(s.client_name + '\'s session cancelled.' + calendarNote(r) + (r.emailed ? ' Client emailed.' : ''), 6000);
                renderSession(code);
            } catch (e) { cxBtn.disabled = false; toast('Could not cancel: ' + e.message, 5000); }
        }
        if (pending && pending.from_date) {
            var keep = el('<button class="btn btn--ghost btn--sm">Keep the original date</button>');
            keep.addEventListener('click', async function () {
                if (!confirm('Put ' + s.client_name + ' back on ' + whenText(pending.from_date, pending.from_time) + '? Check that nobody else has booked that time since.')) return;
                keep.disabled = true;
                try {
                    var r = await TwellerApi.rescheduleLater(code, '', true);
                    toast('Back on the original date.' + calendarNote(r), 5000);
                    renderSession(code);
                    refreshOverviewQuietly();
                } catch (e) { keep.disabled = false; toast('Could not restore: ' + e.message, 5000); }
            });
            btns.classList.add('btn-row--wrap');
            btns.insertBefore(keep, cxBtn);
        }

        cxBtn.addEventListener('click', function () {
            var opts = [];
            if (hasEmail) opts.push({ label: 'Cancel and email the client', cls: 'btn--danger', fn: function () { doCancel(true); } });
            opts.push({ label: 'Cancel without emailing', cls: hasEmail ? 'btn--ghost' : 'btn--danger', fn: function () { doCancel(false); } });
            opts.push({ label: 'Keep the session', cls: 'btn--ghost' });
            sheet('Cancel ' + s.client_name + '\'s session' + (s.session_date ? ' on ' + fmtDate(s.session_date) : '') + '? It comes off your Google Calendar and the slot opens up. Payments are not refunded automatically.', opts);
        });

        card.appendChild(btns);
        card.appendChild(later);
        card.appendChild(form);
        if (log) card.appendChild(log);
        return card;
    }

    function buildTimeline(d) {
        var s = d.session;
        var card = el('<div class="card"><div class="card__title">Timeline</div></div>');
        var tl = el('<div class="tl"></div>');

        // Latest history entry per stage (for timestamps + notes)
        var hist = {};
        (d.timeline || []).forEach(function (h) {
            hist[h.stage] = h;
        });

        var currentIdx = parseInt(s.current_stage_index, 10) || 0;
        (d.stages || []).forEach(function (st, idx) {
            var h = hist[st.key];
            var cls = idx < currentIdx ? 'tl__item--done' : (idx === currentIdx ? 'tl__item--current' : 'tl__item--future');
            var note = h && h.notes && idx >= currentIdx - 1 ? h.notes : '';
            tl.appendChild(el(
                '<div class="tl__item ' + cls + '">' +
                    '<div class="tl__rail"><div class="tl__dot"></div><div class="tl__line"></div></div>' +
                    '<div class="tl__body">' +
                        '<div class="tl__stage">' + esc(st.label) + '</div>' +
                        (h ? '<div class="tl__time">' + esc(fmtStamp(h.timestamp)) + '</div>' : '') +
                        (note ? '<div class="tl__note">' + esc(note) + '</div>' : '') +
                    '</div>' +
                '</div>'
            ));
        });
        card.appendChild(tl);
        return card;
    }

    // ═════════════════════════════════════════════════════════════
    //  UPLOAD FOR CULLING (proofs — resized, watermarked server-side)
    // ═════════════════════════════════════════════════════════════

    /** What this client has for culling already: online, on its way, or waiting and why. Keeps itself up to date. */
    var onlineProofs = {};
    function uploadedCard(d) {
        var s = d.session, code = s.tracking_code, key = code + '|proof', c = d.culling || {}, online = onlineProofs[code] || null, sig = '', busy = false, again = false, loaded = false;
        var box = el('<div class="card upd" data-live hidden><div class="upd__top"><div><div class="upd__num"></div><div class="upd__sub"></div></div><button class="link">See all</button></div><div class="progress" hidden><div class="progress__bar"></div></div><div class="upd__wait" hidden><p class="hint"></p><button class="btn btn--sm"></button></div><div class="job__pics"></div></div>');
        var q = function (x) { return box.querySelector(x); };
        q('.link').addEventListener('click', function () { push(function () { renderProofs(code, s.client_name); }); });
        var go = q('.upd__wait .btn');
        go.addEventListener('click', async function () {
            go.disabled = true;
            var wait = (await qAll()).filter(function (i) { return keyOf(i) === key && i.status !== 'done'; });
            await startUpload(wait, await connectionType(), wait.reduce(function (a, i) { return a + (i.size || 0); }, 0));
            go.disabled = false;
            box._live();
        });

        async function load() {
            try { online = onlineProofs[code] = (await TwellerApi.fetchProofs(code)).proofs; loaded = true; } catch (e) { /* what is known stays */ }
            paint();
        }
        async function paint() {
            if (busy) { again = true; return; }
            busy = true;
            var mine = (await qAll()).filter(function (i) { return keyOf(i) === key; }), way = await connectionType();
            var names = {};
            (online || []).forEach(function (p) { names[rawStem(p.filename)] = true; });
            var fresh = mine.filter(function (i) { return i.status === 'done' && !names[rawStem(i.filename)]; });
            var wait = mine.filter(function (i) { return i.status !== 'done' && !names[rawStem(i.filename)]; }), bad = wait.filter(function (i) { return i.status === 'error'; });
            // Until the list is here: what the client's page said
            var n = online ? online.length + (loaded ? fresh.length : 0) : Math.max(c.proof_count || 0, fresh.length), going = state.up && (feedFor(key) || state.up.item && keyOf(state.up.item) === key);
            box.hidden = !n && !wait.length && !going;
            q('.upd__num').textContent = nPhotos(n) + ' uploaded';
            q('.upd__sub').textContent = c.submitted ? 'They have sent their choices.' : c.ready ? 'The client is choosing.' : n ? 'The client has not been told yet.' : '';
            q('.link').hidden = !n;
            q('.upd__wait').hidden = !wait.length || !!going;
            q('.upd__wait .hint').textContent = nPhotos(wait.length) + (bad.length === wait.length ? ' did not upload. ' + (bad[0] && bad[0].error || '') : wait.length === 1 ? ' is waiting on this phone. ' : ' are waiting on this phone. ') +
                (bad.length === wait.length ? '' : way === 'none' ? 'There is no internet right now.' : way === 'cellular' ? 'You are on mobile data, so they wait for Wi-Fi unless you send them now.' : state.up ? 'They go after what is uploading now.' : '');
            go.hidden = way === 'none' || !!state.up;
            go.textContent = bad.length === wait.length ? 'Try again' : 'Upload ' + (wait.length === 1 ? 'it' : 'them') + ' now';

            var tiles = wait.concat(fresh).map(function (i) { return { item: i, st: i.status }; }).concat((online || []).slice().reverse().map(function (p) { return { p: p }; }));
            if (!online) (c.preview || []).forEach(function (p) { tiles.push({ p: { thumb_url: p.thumb } }); });
            var show = tiles.slice(0, 15), grid = q('.job__pics'), more = Math.max(n + wait.length, tiles.length) - show.length;
            var now = show.map(function (t) { return t.item ? t.item.id + t.st : t.p.thumb_url; }).join() + more;
            if (now !== grid._was) {
                grid._was = now;
                grid.innerHTML = '';
                show.forEach(function (t, k) {
                    var st = t.item && t.st !== 'done' ? (t.st === 'error' ? 'error' : 'pending') : 'done';
                    var b = el('<button class="job__p job__p--' + st + '" aria-label="' + esc((t.item || t.p).filename || 'Photo') + '"><span class="job__img">' + (t.p ? '<img src="' + esc(t.p.thumb_url) + '" loading="lazy" alt="">' : ICONS.gallery) + '</span>' +
                        (more > 0 && k === show.length - 1 ? '<span class="job__rest">+' + more + '</span>' : '<span class="job__st">' + (st === 'done' ? '✓' : st === 'error' ? '!' : '') + '</span>') + '</button>');
                    if (t.item) smallOf(t.item).then(function (u) { img(b.querySelector('.job__img'), u); }, function () {});
                    b.addEventListener('click', function () { if (n) q('.link').click(); });
                    grid.appendChild(b);
                });
            }
            busy = false;
            if (again) { again = false; paint(); }
        }
        box._live = function () {
            var now = doingFor(code, 'proof'), p = state.q[key] || {}, is = [p.wait, p.done, p.error, !!state.up].join();
            var running = !!now && (!!state.up || !!taskFor(code, 'proof'));
            q('.progress').hidden = !running;
            if (running) { q('.progress__bar').style.width = Math.round(now.part * 100) + '%'; q('.upd__sub').textContent = now.text; }
            if (is === sig) return;
            var ended = sig && !state.up && !p.wait;
            sig = is;
            if (ended) load(); else paint();
        };
        box._live();
        load();
        return box;
    }

    /** Which photos this client has already, online or in Uploads, by name. Null when that can't be known now. */
    async function alreadyUp(session) {
        var code = session.tracking_code, names = {};
        try {
            var list = await Promise.race([TwellerApi.proofFilenames(code), new Promise(function (_, no) { setTimeout(function () { no(new Error('slow')); }, 6000); })]);
            list.concat((await qAll()).filter(function (i) { return keyOf(i) === code + '|proof'; }).map(function (i) { return i.filename; })).forEach(function (n) { names[rawStem(n)] = true; });
            return drive.up = { code: code, names: names };
        } catch (e) { return null; }
    }

    function renderCullingUpload(d) {
        var s = d.session;
        view.innerHTML = '';
        var screen = el('<div class="screen"></div>');
        screen.appendChild(topbar('Upload for Culling — ' + s.client_name));
        var wrap = el('<div class="wrap"></div>');
        screen.appendChild(wrap);

        wrap.appendChild(uploadedCard(d));
        var top = el('<div></div>');
        wrap.appendChild(top);
        if (TwellerWD.available()) phoneCard(top, s);
        var card = el(
            '<div class="card"><div class="card__title">From somewhere else</div>' +
                '<p class="hint" style="margin-top:0;">JPG and RAW both work. Photos are made small on the way up and the website adds the Tweller watermark.</p>' +
                '<button class="btn btn--ghost" id="btn-phone">' + ICONS.gallery + ' Pick from this phone</button>' +
                '<button class="btn btn--ghost" id="btn-wd">Open My Passport drive</button>' +
                '<input type="file" id="file-input" accept="image/*" multiple style="display:none;">' +
            '</div>'
        );
        wrap.appendChild(card);
        var host = el('<div></div>');
        wrap.appendChild(host);

        card.querySelector('#btn-phone').addEventListener('click', function () {
            card.querySelector('#file-input').click();
        });
        card.querySelector('#file-input').addEventListener('change', async function () {
            var all = Array.from(this.files || []), files = all.filter(function (f) { return TwellerWD.isJpeg(f.name) || f.type === 'image/jpeg' || TwellerExif.isRaw(f.name); });
            this.value = '';
            if (files.length < all.length) toast(nPhotos(all.length - files.length) + ' left out: only JPG and RAW can be used.', 5000);
            if (!files.length) return;
            var look = lookCard('Reading your photos'), items = [], next = 0;
            host.innerHTML = '';
            host.appendChild(look);
            look.scrollIntoView({ block: 'center' });
            async function reader() {
                while (next < files.length) {
                    var f = files[next++], date = null;
                    try { date = await TwellerExif.fromFile(f); } catch (e) { /* said when it is opened */ }
                    items.push({ name: f.name, date: date, file: f, raw: TwellerExif.isRaw(f.name) });
                    look.step(items.length, files.length);
                }
            }
            await Promise.all([reader(), reader(), reader(), reader()]);
            if (host.isConnected) renderGroups(host, TwellerExif.groupByGap(items, 120), s);
        });

        card.querySelector('#btn-wd').addEventListener('click', function () {
            push(function () { renderDriveHome(s); });
        });

        view.appendChild(screen);
    }

    // ═════════════════════════════════════════════════════════════
    //  DRIVE — what is on the My Passport, and into culling from there
    // ═════════════════════════════════════════════════════════════
    //
    // The same screens serve the Drive tab and a client's Upload for Culling.
    // Opened from a client, `session` is that client; from the tab it is null
    // and the client is chosen after the photos.

    var drive = { lists: {}, scroll: {}, cards: [], covers: {} };
    var BACKUP = '/Public/Camera Backup';

    /** Something is being read: what, how far, and a bar that always moves. step(n) counts; step(n, of) fills the bar. */
    function lookCard(title, hint) {
        var c = el('<div class="card look" role="status"><div class="look__row"><strong>' + esc(title) + '</strong><span></span></div><div class="progress is-moving"><div class="progress__bar"></div></div><p class="hint">' + esc(hint || '') + '</p></div>');
        var num = c.querySelector('span'), box = c.querySelector('.progress'), bar = c.querySelector('.progress__bar'), began = Date.now();
        c.step = function (n, of) {
            num.textContent = of ? n + ' of ' + of : n ? count(n, 'photo') : '';
            box.classList.toggle('is-moving', !of);
            if (!of) return;
            bar.style.width = Math.round(100 * n / of) + '%';
            var gone = (Date.now() - began) / 1000, left = Math.round(gone / n * (of - n));
            if (gone > 3) c.querySelector('p').textContent = left > 90 ? 'About ' + Math.round(left / 60) + ' minutes left' : left > 5 ? 'About ' + Math.ceil(left / 5) * 5 + ' seconds left' : 'Almost done';
        };
        return c;
    }

    // ── The camera's card, plugged into the phone ────────────────

    var phoneCards = [];
    /** Shows the card in `host`, and again when one goes in or comes out. */
    function phoneCard(host, session) {
        async function look(state) {
            state = state || await TwellerWD.phoneCard();
            drive.phone = state;
            if (!host.isConnected) return;
            host.innerHTML = '';
            if (state.open) { host.appendChild(cardHero({ path: TwellerWD.PHONE, phone: true, other: function () { ask(true); } }, session)); return; }
            var box = el(state.plugged
                ? '<div class="sdcard"><div class="sdcard__body"><div class="sdcard__title">Memory card found</div><div class="sdcard__meta">Your phone asks once for each card: tap <strong>Use this folder</strong>, then <strong>Allow</strong>.</div><button class="btn btn--sm">Open the card</button></div></div>'
                : '<div class="card"><div class="card__title">Camera’s memory card</div><p class="hint" style="margin-top:0;">Plug the card reader into this phone. It shows here when the phone has found it.</p><button class="btn btn--ghost btn--sm">Look for the card</button></div>');
            box.querySelector('button').addEventListener('click', function () { ask(false); });
            host.appendChild(box);
        }
        async function ask(other) {
            try {
                var r = await TwellerWD.openPhoneCard(other);
                if (r.chosen) forgetPhoneCard();
                look(r);
            } catch (e) { toast('Could not open the card. ' + e.message, 5000); }
        }
        host._look = look;
        phoneCards = phoneCards.filter(function (h) { return h.isConnected; }).concat(host);
        look();
    }
    function forgetPhoneCard() {
        Object.keys(drive.lists).forEach(function (k) { if (TwellerWD.onPhone(k)) delete drive.lists[k]; });
        Object.keys(drive.scroll).forEach(function (k) { if (TwellerWD.onPhone(k)) delete drive.scroll[k]; });
    }

    function renderDrive() { renderDriveHome(null); }

    function renderDriveHome(session) {
        view.innerHTML = '';
        var screen = el('<div class="screen"></div>');
        screen.appendChild(session ? topbar('Drive — ' + session.client_name) : el(
            '<header class="hdr"><div class="hdr__kicker">My Passport Wireless</div><div class="hdr__title">Drive</div>' +
            '<div class="hdr__sub" id="drive-sub"></div></header>'
        ));
        var wrap = el('<div class="wrap"></div>'), host = el('<div></div>');
        screen.appendChild(wrap);
        wrap.appendChild(host);
        view.appendChild(screen);
        if (!TwellerWD.available()) {
            host.appendChild(el('<div class="card"><p class="empty">Only the installed app can open the drive.</p></div>'));
            return;
        }
        var top = el('<div></div>');
        wrap.insertBefore(top, host);
        phoneCard(top, session);
        var log = el('<div></div>');
        wrap.appendChild(driveSettings(function () { openDrive(host, session); }, log));
        wrap.appendChild(log);
        openDrive(host, session);
    }

    async function openDrive(host, session) {
        function sub(t) { var s = document.getElementById('drive-sub'); if (s) s.textContent = t; }
        // Open before: as it was, then checked again behind.
        var had = TwellerWD.isOpen() && drive.home;
        sub(had ? 'Connected' : 'Looking for the drive...');
        if (had) paintDriveHome(host, had, session);
        else host.innerHTML = '<div class="card"><div class="spin"></div></div>';
        try {
            await TwellerWD.open();
            var root = await TwellerWD.list('/'), home = { cards: await TwellerWD.cards(root), folders: [] };
            for (var s of root.dirs) {
                if (home.cards.some(function (c) { return c.path === '/' + s.name; })) continue;
                var l = null;
                try { l = await TwellerWD.list('/' + s.name); } catch (e) { if (TwellerWD.gone(e)) throw e; }   // a slot with no card in it can refuse to be read
                if (!l) continue;
                drive.lists['/' + s.name] = l;
                l.dirs.forEach(function (d) {
                    var path = '/' + s.name + '/' + d.name;
                    if (!home.cards.some(function (c) { return c.path === path; })) home.folders.push({ path: path, name: d.name, modified: d.modified });
                });
                // The folder itself when it holds files of its own, or nothing at all
                if (l.files.length || (!l.dirs.length && !/^(sd|usb)/i.test(s.name))) home.folders.push({ path: '/' + s.name, name: s.name, modified: 0 });
            }
            drive.home = home;
            drive.cards = home.cards;
            if (!host.isConnected) return;
            sub('Connected');
            if (!had || JSON.stringify(had) !== JSON.stringify(home)) paintDriveHome(host, home, session);
            autoSend();   // RAWs waiting for the drive
        } catch (e) {
            drive.home = null;
            if (!host.isConnected) return;
            var card = drive.phone && drive.phone.plugged;
            sub(card ? 'Memory card in this phone' : 'Not connected');
            host.innerHTML = '';
            if (card) {   // working from the card: the drive being off is no trouble
                var none = el('<p class="hint dnone">My Passport is not connected. <button class="link">Look again</button></p>');
                none.querySelector('button').addEventListener('click', function () { openDrive(host, session); });
                host.appendChild(none);
                return;
            }
            host.appendChild(driveProblem(e, function () { openDrive(host, session); }));
            host.appendChild(driveLog());
        }
    }

    function paintDriveHome(host, home, session) {
        host.innerHTML = '';
        home.cards.forEach(function (c) { host.appendChild(cardHero(c, session)); });
        var ov = state.overview || (TwellerApi.cachedOverview() || {}).data || {};
        if (!session && (ov.raws_wanted || []).length) {
            var want = el('<div class="card"><div class="card__title">Picked by clients</div></div>');
            ov.raws_wanted.slice(0, 6).forEach(function (w) {
                var row = el('<button class="row wd-row"><span class="avatar">' + esc(initials(w.client_name)) + '</span><span class="row__body"><span class="row__name">' + esc(w.client_name) + '</span><span class="row__meta">' + count(w.missing, 'RAW') + ' to upload</span></span><span class="row__chev">' + ICONS.chev + '</span></button>');
                row.addEventListener('click', function () { push(function () { renderRaws(w); }); });
                want.appendChild(row);
            });
            host.appendChild(want);
        }
        var last = localStorage.getItem('tb_wd_last');
        if (last && !TwellerWD.onPhone(last) && !home.cards.some(function (c) { return last === c.path; })) {
            var box = el('<div class="card"></div>');
            box.appendChild(driveRow(ICONS.clock, 'Last folder you used', last.split('/').filter(Boolean).join(' / '), last, session));
            host.appendChild(box);
        }
        if (home.folders.length) {
            host.appendChild(el('<h2 class="dhead">On the drive</h2>'));
            host.appendChild(folderTiles(home.folders, session));
        }
        if (!home.cards.length) {
            var none = el('<p class="hint dnone">No SD card in the drive. Put your camera’s card in the drive’s slot, then <button class="link">look again</button>.</p>');
            none.querySelector('button').addEventListener('click', function () { drive.home = null; openDrive(host, session); });
            host.appendChild(none);
        }
    }

    function driveRow(icon, name, meta, path, session) {
        var r = el('<button class="row wd-row"><span class="wd-row__ic">' + icon + '</span><span class="row__body"><span class="row__name">' + esc(name) + '</span>' +
            (meta ? '<span class="row__meta">' + esc(meta) + '</span>' : '') + '</span><span class="row__chev">' + ICONS.chev + '</span></button>');
        r.addEventListener('click', function () { openFolder(path, session); });
        return r;
    }

    function openFolder(path, session, day) {
        drive.scroll[drive.at] = window.scrollY;
        push(function () { renderDriveFolder(path, session, day); });
    }

    function count(n, one) { return n ? n.toLocaleString('en-US') + ' ' + one + (n === 1 ? '' : 's') : ''; }
    function tally(files) {
        var v = files.filter(function (f) { return f.kind === 'video'; }).length;
        return [count(files.length - v, 'photo'), count(v, 'video')].filter(Boolean).join(' · ');
    }
    function img(box, url) { box.innerHTML = '<img src="' + url + '" alt="">'; }

    // ── Folders, with their newest photo as the cover ────────────

    function folderTiles(folders, session) {
        var grid = el('<div class="dfolders"></div>');
        folders.forEach(function (d) {
            var t = el('<button class="dfolder"><span class="dfolder__pic">' + ICONS.folder + '</span><span class="dfolder__name">' + esc(d.name) + '</span><span class="dfolder__meta">' + esc(d.modified ? dayLabel(new Date(d.modified), true) : '') + '</span></button>');
            t.addEventListener('click', function () { openFolder(d.path, session); });
            grid.appendChild(t);
            whenSeen(t, async function () {
                var c = await cover(d.path);
                if (!c) return;
                t.querySelector('.dfolder__meta').textContent = dayLabel(new Date(c.at), true);
                img(t.querySelector('.dfolder__pic'), c.url);
            });
        });
        return grid;
    }

    async function cover(path) {
        if (drive.covers[path]) return drive.covers[path];
        for (var at = path, n = 0; n < 5; n++) {
            var l = drive.lists[at] || (drive.lists[at] = await TwellerWD.list(at));
            var pics = l.files.filter(function (f) { return TwellerWD.isPhoto(f.name); }).sort(function (a, b) { return b.modified - a.modified; });
            if (pics.length) {
                var small = await TwellerWD.thumb(pics[0]).ready, sharp = small;
                if (small.tiny) try { sharp = await TwellerWD.thumb(pics[0], true).ready; } catch (e) {}
                return drive.covers[path] = { url: sharp.url, at: (small.taken || new Date(pics[0].modified)).getTime() };
            }
            if (!l.dirs.length) return null;
            // Newest first, by the date in the name where there is one
            var dated = l.dirs.filter(function (d) { return /^\d{4}-\d\d-\d\d/.test(d.name); }).sort(function (a, b) { return b.name.localeCompare(a.name); });
            at = TwellerWD.join(at, (dated[0] || l.dirs[0]).name);
        }
        return null;
    }

    // ── The camera's card ────────────────────────────────────────

    function onCard(path) { return drive.cards.some(function (c) { return path === c.path || path.indexOf(c.path + '/') === 0; }); }

    function cardHero(card, session) {
        var box = el(
            '<div class="sdcard"><button class="sdcard__pics" aria-label="View the SD card"><div><span></span><span></span><span></span></div></button>' +
            '<div class="sdcard__body"><div class="sdcard__title">SD card</div><div class="sdcard__meta">Looking at what is on it...</div>' +
            '<div class="btn-row"><button class="btn btn--sm sdcard__open">View photos</button><button class="btn btn--sm btn--line sdcard__save" disabled>Back up</button></div></div></div>'
        );
        if (card.phone) {
            box.querySelector('.sdcard__title').textContent = 'Memory card in this phone';
            box.querySelector('.sdcard__meta').insertAdjacentHTML('afterend', '<div class="progress is-moving"><div class="progress__bar"></div></div>');
            box.querySelector('.sdcard__save').textContent = 'Other folder';
            box.querySelector('.sdcard__save').disabled = false;
            box.querySelector('.sdcard__save').onclick = card.other;
        }
        function looked() { var p = box.querySelector('.progress'); if (p) p.remove(); }
        var meta = box.querySelector('.sdcard__meta'), save = box.querySelector('.sdcard__save');
        function open() { openFolder(card.path, session); }
        box.querySelector('.sdcard__pics').addEventListener('click', open);
        box.querySelector('.sdcard__open').addEventListener('click', open);
        function show(l) {
            looked();
            var pics = driveFiles(l).pics;
            box.querySelector('.sdcard__open').disabled = !pics.length;
            if (!pics.length && card.phone) { meta.textContent = 'No photos in this folder. Tap Other folder and choose DCIM on the card.'; return; }
            if (!pics.length) { meta.textContent = 'No photos on it.'; save.disabled = true; save._state = null; return; }
            var first = whenOf(pics[pics.length - 1], l), last = whenOf(pics[0], l), days = dayLabel(first, true) === dayLabel(last, true) ? dayLabel(last, true) : dayLabel(first, true) + ' to ' + dayLabel(last, true);
            var line = tally(pics) + ' · ' + days;
            meta.textContent = line;
            var spots = box.querySelectorAll('.sdcard__pics span');
            pics.slice(0, 3).forEach(function (f, i) { picture(f, function (u) { img(spots[i], u); }).catch(function () {}); });
            if (card.phone) return;
            var all = everyFile(pics);
            save._state = function () {
                var up = state.backup;
                save.disabled = false;
                if (up) { save.textContent = up.stop ? 'Stopping...' : up.text() + ' · Stop'; return; }
                save.textContent = 'Back up';
                save.disabled = true;
                notBackedUp(all, l).then(function (left) {
                    if (state.backup) return;
                    save.disabled = !left.length;
                    save.textContent = !left.length ? 'Backed up ✓' : left.length === all.length ? 'Back up' : 'Back up ' + left.length + ' new';
                    meta.textContent = line + (left.length ? '' : ' · all backed up to the drive');
                }, function () { save.disabled = false; });
            };
            save.onclick = function () { if (state.backup) { state.backup.stop = true; save._state(); } else startBackup(all, l); };
            save._state();
        }
        (async function () {
            var had = drive.lists[card.path], was = had && had.shift !== undefined ? JSON.stringify(had) : '';
            if (was) show(had);
            var l = await loadGallery(card.path, function (n) { if (!was) meta.textContent = 'Looking at what is on it: ' + n; });
            if (JSON.stringify(l) !== was) show(l);
        })().catch(function (e) { looked(); meta.textContent = e.message; });
        return box;
    }

    /** The picture for a file: the tiny one at once, then a sharp one if there is one. */
    async function picture(f, show) {
        var p = await TwellerWD.thumb(f.poster || f).ready;
        show(p.url);
        if (p.tiny) show((await TwellerWD.thumb(f.poster || f, true).ready).url);
    }

    // Photos and videos, with the RAW beside a JPEG counted as its own file.
    function everyFile(pics) {
        return pics.reduce(function (a, f) { return a.concat(f.raw ? [f, f.raw] : [f]); }, []);
    }

    function backupFolder(f, l) { return BACKUP + '/' + dayOf(whenOf(f, l)); }

    /** Files from a card that the drive does not have yet. Sets f.to, where each one goes. */
    async function notBackedUp(files, l) {
        var days = {}, left = [], imports = await cardImports();
        for (var f of files) {
            var dir = backupFolder(f, l);
            if (!days[dir]) {
                days[dir] = {};
                try { (await TwellerWD.list(dir)).files.forEach(function (x) { days[dir][x.name.toLowerCase()] = x; }); }
                catch (e) { if (TwellerWD.gone(e)) throw e; }   // no such folder yet
            }
            if (imports[[f.name.toLowerCase(), f.size, Math.round(f.modified / 2000)].join('|')]) continue;
            // Two cameras can both have a DSC0001 on the same day: then the second is kept as DSC0001 (2).
            for (var n = 1; ; n++) {
                var name = n === 1 ? f.name : f.name.replace(/(\.[^.]+)?$/, ' (' + n + ')$1'), there = days[dir][name.toLowerCase()];
                if (!there) { f.to = TwellerWD.join(dir, name); days[dir][name.toLowerCase()] = f; left.push(f); break; }
                if (there.size === f.size && (Math.abs(there.modified - f.modified) < 3000 || await sameStart(there, f))) break;
            }
        }
        return left;
    }

    async function sameStart(a, b) {
        var x = new Uint8Array(await TwellerWD.fetchHead(a.path, 65536)), y = new Uint8Array(await TwellerWD.fetchHead(b.path, 65536));
        return x.length === y.length && x.every(function (v, i) { return v === y[i]; });
    }

    /** What the drive copied from cards by itself (its own button), so it isn't copied twice. */
    async function cardImports() {
        if (drive.imports) return drive.imports;
        var out = {};
        try {
            if ((drive.lists['/Public'] || { dirs: [] }).dirs.some(function (d) { return d.name === 'SD Card Imports'; })) {
                (await TwellerWD.collect('/Public/SD Card Imports')).forEach(function (f) { out[[f.name.toLowerCase(), f.size, Math.round(f.modified / 2000)].join('|')] = true; });
            }
        } catch (e) { if (TwellerWD.gone(e)) throw e; }
        return drive.imports = out;
    }

    /** Copies to the drive, two at a time, wherever the person is in the app. What is there already is skipped. */
    async function startBackup(files, l) {
        if (state.backup) return;
        var up = state.backup = { done: 0, of: files.length, bytes: 0, total: 0, now: {}, stop: false, text: function () {
            var b = up.bytes;
            Object.keys(up.now).forEach(function (k) { b += up.now[k]; });
            return up.total ? Math.floor(100 * b / up.total) + '%' : '...';
        } };
        var problem = null, last = 0, ok = 0;
        function paint() {
            if (Date.now() - last < 250) return;
            last = Date.now();
            paintNow();
            document.querySelectorAll('.sdcard__save').forEach(function (b) { if (b._state) b._state(); });
            document.querySelectorAll('.dprog').forEach(function (p) {
                p.hidden = false;
                p.querySelector('.progress__bar').style.width = up.text();
                p.querySelector('span').textContent = 'Backing up to the drive: ' + up.done + ' of ' + up.of + '. Keep the app open.';
            });
        }
        paint();
        keepAwake();
        try {
            var left = await notBackedUp(files, l);
            up.of = left.length;
            up.total = left.reduce(function (a, f) { return a + f.size; }, 0);
            var room = left.length ? await TwellerWD.free('/Public') : 0;
            if (left.length && room < up.total + 50000000) throw new Error('The drive has ' + fmtGB(room) + ' free and this needs ' + fmtGB(up.total) + '.');
            var next = 0, worker = async function () {
                while (next < left.length && !up.stop && !problem) {
                    var f = left[next++];
                    try {
                        await TwellerWD.backup(f, f.to, function (b) { up.now[f.path] = b; paint(); });
                        up.bytes += f.size;
                        up.done++;
                        ok++;
                    } catch (e) { problem = e; }
                    delete up.now[f.path];
                    paint();
                }
            };
            await Promise.all([worker(), worker()]);
        } catch (e) { problem = e; }
        state.backup = null;
        keepAwake();
        paintNow();
        var rest = up.of - ok;
        toast(problem ? (ok ? count(ok, 'file') + ' backed up, then it stopped. ' : 'The backup did not start. ') + (problem.code === 'lost' ? 'Lost the drive. ' : problem.message + ' ') + (ok ? 'Tap Back up to carry on.' : '')
            : up.stop && rest ? count(ok, 'file') + ' backed up, ' + rest + ' left.'
            : ok ? count(ok, 'file') + ' backed up, in Camera Backup on the drive.' : 'It is all backed up already.', 7000);
        document.querySelectorAll('.dprog').forEach(function (p) { p.hidden = true; });
        document.querySelectorAll('.sdcard__save').forEach(function (b) { if (b._state) b._state(); });
        // New files there: look again next time
        Object.keys(drive.lists).forEach(function (k) { if (k === '/Public' || k.indexOf(BACKUP) === 0) delete drive.lists[k]; });
        delete drive.covers[BACKUP];
    }
    function fmtGB(b) { return b >= 1073741824 ? (b / 1073741824).toFixed(1) + ' GB' : Math.max(0, Math.round(b / 1048576)) + ' MB'; }

    // What went wrong in plain words and what to do.
    function driveProblem(e, again) {
        var help = {
            not_found: ['The drive did not answer', 'Turn the drive on, then join its Wi-Fi in your phone’s settings. If the phone says that Wi-Fi has no internet, choose to stay connected. If the drive joined your home Wi-Fi instead, put its address in Drive settings.'],
            sharing_off: ['The drive is on, but not sharing its files', 'Restart the drive and try again. If it still says this, copy the log below and send it over.'],
            refused: ['The drive wants a password', 'Put the name and password you set on the drive in Drive settings, then try again.'],
            card: ['The memory card is not connected', 'Push the card reader in firmly, wait a few seconds, then try again.'],
            lost: ['Lost the drive', 'Check the phone is still on the drive’s Wi-Fi, then try again.']
        }[e.code] || ['Could not open the drive', e.message];
        var card = el('<div class="card"><div class="card__title">' + esc(help[0]) + '</div><p class="hint" style="margin-top:0;">' + esc(help[1]) + '</p><button class="btn btn--dark">Try again</button></div>');
        card.querySelector('button').addEventListener('click', again);
        return card;
    }

    // Runs the full check and shows the log with one button to copy all of it.
    function driveLog() {
        var card = el('<div class="card"><div class="card__title">Drive log</div><button class="btn" disabled>Getting the log...</button><pre class="wd-log" hidden></pre></div>');
        var btn = card.querySelector('button'), pre = card.querySelector('pre');
        btn.addEventListener('click', function () { copyText(pre.textContent, 'Log copied. Paste it in a message.'); });
        card._ready = TwellerWD.diagnose().then(function (r) {
            pre.textContent = r.text;
            card.querySelector('.card__title').textContent = r.connected ? 'Drive log: connected' : 'Drive log';
        }, function (e) {
            pre.textContent = 'The check itself failed: ' + e.message + '\n' + (e.data && e.data.log || '');
        }).then(function () {
            pre.hidden = false;
            btn.disabled = false;
            btn.textContent = 'Copy the whole log';
        });
        return card;
    }

    function driveSettings(reopen, logHost) {
        var box = el(
            '<div><button class="wd-more" id="wd-more" aria-expanded="false">Drive settings and check</button>' +
            '<div class="card" id="wd-settings" hidden>' +
                '<div class="field"><label>Drive address</label><input type="text" id="wd-host" inputmode="url" autocapitalize="off" autocomplete="off" placeholder="Leave empty to find it (192.168.60.1)"></div>' +
                '<div class="field"><label>Name</label><input type="text" id="wd-user" autocapitalize="off" autocomplete="off" placeholder="Only if you set a password on the drive"></div>' +
                '<div class="field"><label>Password</label><input type="password" id="wd-pass" autocomplete="off"></div>' +
                '<button class="btn btn--dark" id="wd-save">Save and open the drive</button>' +
                '<button class="btn btn--ghost" id="btn-wd-diag">Check the drive and get a log</button>' +
            '</div></div>'
        );
        var keys = ['host', 'user', 'pass'];
        function fill() { var s = TwellerWD.settings(); keys.forEach(function (k) { box.querySelector('#wd-' + k).value = s[k]; }); }
        function keep() {
            var s = TwellerWD.settings(), now = {};
            keys.forEach(function (k) { now[k] = box.querySelector('#wd-' + k).value; });
            if (keys.some(function (k) { return now[k] !== s[k]; })) TwellerWD.saveSettings(now);
            fill();
        }
        fill();
        box.querySelector('#wd-more').addEventListener('click', function () {
            var c = box.querySelector('#wd-settings');
            c.hidden = !c.hidden;
            this.setAttribute('aria-expanded', String(!c.hidden));
        });
        box.querySelector('#wd-save').addEventListener('click', function () { keep(); window.scrollTo(0, 0); reopen(); });
        box.querySelector('#btn-wd-diag').addEventListener('click', async function () {
            var btn = this;
            keep();
            btn.disabled = true;
            btn.textContent = 'Checking, up to a minute...';
            logHost.innerHTML = '';
            logHost.appendChild(driveLog());
            logHost.scrollIntoView({ behavior: 'smooth', block: 'start' });
            await logHost.firstChild._ready;
            btn.disabled = false;
            btn.textContent = 'Check the drive and get a log';
        });
        return box;
    }

    /** A card and its backups open as one gallery, whatever folders the camera used. */
    function isGallery(path) { return path === BACKUP || path === TwellerWD.PHONE || drive.cards.some(function (c) { return c.path === path; }); }

    /** What to show for a folder: what is in it, or everything in a gallery at once. */
    async function loadGallery(path, step) {
        return drive.lists[path] = await setClock(isGallery(path) ? { dirs: [], files: await TwellerWD.collect(path, step) } : await TwellerWD.list(path));
    }

    async function setClock(l) {
        // Drives and cameras disagree on time zones, so the dates in the list can be off by whole
        // hours. The newest photo says by how much.
        var one = l.files.filter(function (f) { return TwellerWD.isPhoto(f.name); }).sort(function (a, b) { return b.modified - a.modified; })[0];
        l.shift = 0;
        if (one) try {
            var t = (await TwellerWD.thumb(one).ready).taken, off = t ? t.getTime() - one.modified : 0, step15 = Math.round(off / 900000) * 900000;
            if (Math.abs(off - step15) < 120000 && Math.abs(step15) <= 26 * 3600000) l.shift = step15;
        } catch (e) { if (TwellerWD.gone(e)) throw e; }
        return l;
    }
    function whenOf(f, l) { return new Date(f.modified + (l.shift || 0)); }

    // day: only the photos of that day, as opened from the folder view.
    async function renderDriveFolder(path, session, day) {
        var mine = currentScreen(), parts = path.split('/').filter(Boolean);
        drive.at = path + (day || '');
        view.innerHTML = '';
        var screen = el('<div class="screen dark"></div>');
        screen.appendChild(topbar(day ? dayLabel(new Date(day + 'T12:00')) : path === TwellerWD.PHONE ? 'Memory card' : drive.cards.some(function (c) { return c.path === path; }) ? 'SD card' : parts[parts.length - 1]));
        var host = el('<div></div>');
        screen.appendChild(host);
        view.appendChild(screen);

        // Seen before: as it was, then checked again behind.
        var had = drive.lists[path];
        if (had && had.shift === undefined) had = null;
        if (had) {
            paintDriveFolder(host, path, had, session, day);
            setTimeout(function () { window.scrollTo(0, drive.scroll[path + (day || '')] || 0); }, 0);
        } else {
            var look = lookCard(TwellerWD.onPhone(path) ? 'Looking at the card' : 'Opening the folder', 'A full card can take a minute.'), lw = el('<div class="wrap"></div>');
            lw.appendChild(look);
            host.appendChild(lw);
        }

        var known = session ? alreadyUp(session) : null, before = JSON.stringify(drive.up);
        try {
            var now = await loadGallery(path, function (n) { if (look) look.step(n); });
            if (known) await known;
            var same = had && JSON.stringify(now) === JSON.stringify(had) && before === JSON.stringify(drive.up);
            // Not under someone's finger while they are choosing
            if (currentScreen() === mine && !same && !host.querySelector('.dgrid--pick')) paintDriveFolder(host, path, now, session, day);
        } catch (e) {
            if (currentScreen() !== mine) return;
            delete drive.lists[path];
            var wrap = el('<div class="wrap"></div>');
            host.innerHTML = '';
            host.appendChild(wrap);
            async function again() {
                wrap.innerHTML = '<div class="card"><div class="spin"></div></div>';
                try { await TwellerWD.reopen(path); } catch (x) {
                    if (currentScreen() === mine) { wrap.innerHTML = ''; wrap.appendChild(driveProblem(x, again)); if (x.code !== 'card') wrap.appendChild(driveLog()); }
                    return;
                }
                if (currentScreen() === mine) renderDriveFolder(path, session, day);
            }
            if (TwellerWD.gone(e)) wrap.appendChild(driveProblem(e, again));
            else wrap.appendChild(el('<div class="card"><div class="card__title">Could not open this folder</div><p class="hint" style="margin:0;">' + esc(parts.join(' / ')) + '<br>' + esc(e.message) + '</p></div>'));
        }
    }

    // A photo kept as RAW and JPEG is one photo: the JPEG is shown, marked RAW.
    // In date order, newest first unless the other way round was chosen.
    function driveFiles(l, oldest) {
        var raws = {}, out = { pics: [], other: [] };
        function stem(p) { return p.replace(/\.[^.\/]+$/, '').toLowerCase(); }
        // Copies: what is learned about a file here stays out of the kept listing.
        var files = l.files.map(function (f) { return Object.assign({}, f); });
        files.forEach(function (f) { if (TwellerWD.isRaw(f.name)) raws[stem(f.path)] = f; });
        files.forEach(function (f) {
            if (TwellerWD.isJpeg(f.name) && raws[stem(f.path)]) { f.raw = raws[stem(f.path)]; f.raw.paired = true; }
            f.kind = TwellerWD.isVideo(f.name) ? 'video' : TwellerWD.isRaw(f.name) ? 'raw' : TwellerWD.isPhoto(f.name) ? 'photo' : '';
            (f.kind ? out.pics : out.other).push(f);
        });
        var way = oldest ? 1 : -1;
        out.pics = out.pics.filter(function (f) { return !f.paired; })
            .sort(function (a, b) { return way * (a.modified - b.modified || a.name.localeCompare(b.name, undefined, { numeric: true })); });
        return out;
    }

    /** Runs fn the first time something is on the screen. */
    function whenSeen(node, fn) {
        var w = new IntersectionObserver(function (en) {
            if (!en.some(function (e) { return e.isIntersecting; })) return;
            w.disconnect();
            fn().catch(function () {});
        }, { rootMargin: '200px 0px' });
        // Older phones never report a node that was not on the page yet when this began
        (function begin(n) {
            if (node.isConnected) w.observe(node);
            else if (n < 600) requestAnimationFrame(function () { begin(n + 1); });
        })(0);
    }

    /** The months with photos, each such day showing one, as the camera's calendar does. */
    function openCalendar(days, go) {
        var close = overlay('<div class="sheet sheet--tall dark" role="dialog" aria-label="Calendar"><div class="sheet__grip"></div></div>', true), sheet = close.node, by = {}, months = [];
        days.forEach(function (d) {
            by[d.key] = d;
            if (months.indexOf(d.key.slice(0, 7)) === -1) months.push(d.key.slice(0, 7));
        });
        months.sort().reverse().forEach(function (m) {
            var first = new Date(m + '-01T12:00'), grid = el('<div class="cal"></div>');
            sheet.appendChild(el('<div class="sheet__title">' + first.toLocaleDateString('en-US', { month: 'long', year: 'numeric' }) + '</div>'));
            sheet.appendChild(grid);
            'SMTWTFS'.split('').forEach(function (w) { grid.appendChild(el('<span class="cal__w">' + w + '</span>')); });
            for (var i = 0; i < first.getDay(); i++) grid.appendChild(el('<span></span>'));
            for (var n = 1, last = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate(); n <= last; n++) (function (n) {
                var d = by[m + '-' + String(n).padStart(2, '0')];
                if (!d) { grid.appendChild(el('<span class="cal__d"><b>' + n + '</b></span>')); return; }
                var b = el('<button class="cal__d cal__d--on" aria-label="' + esc(dayLabel(d.at) + ', ' + tally(d.files)) + '"><i></i><b>' + n + '</b></button>');
                // A moment later: closing puts the page back where it was first
                b.addEventListener('click', function () { close(function () { setTimeout(function () { go(d); }, 80); }); });
                whenSeen(b, function () { return picture(d.files[0], function (u) { img(b.querySelector('i'), u); }); });
                grid.appendChild(b);
            })(n);
        });
    }

    function dayLabel(d, short) {
        var now = new Date(), y = d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' };
        if (short) return d.toLocaleDateString('en-US', Object.assign({ month: 'short', day: 'numeric' }, y));
        var gone = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()) - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 86400000);
        return (gone === 0 ? 'Today, ' : gone === 1 ? 'Yesterday, ' : '') + d.toLocaleDateString('en-US', Object.assign(gone === 0 || gone === 1 ? {} : { weekday: 'long' }, { month: 'long', day: 'numeric' }, y));
    }

    function paintDriveFolder(host, path, listing, session, day) {
        var oldest = localStorage.getItem('tb_wd_oldest') === '1', gallery = isGallery(path) && !day;
        var folders = gallery && localStorage.getItem('tb_wd_view') === 'folders';
        var parts = path.split('/').filter(Boolean), set = driveFiles(listing, oldest), pics = set.pics;
        var picked = new Map(), picking = false;
        pics.forEach(function (f) { f.at = whenOf(f, listing); f.day = dayOf(f.at); });
        if (day) pics = pics.filter(function (f) { return f.day === day; });
        // RAW photos on their own go as the large picture the camera stored in them.
        function culls(files) { return files.filter(function (f) { return TwellerWD.isJpeg(f.name) || f.kind === 'raw'; }); }
        var up = session && drive.up && drive.up.code === session.tracking_code ? drive.up.names : {};
        pics.forEach(function (f) { f.up = !!up[rawStem(f.name)]; });
        function left(files) { return culls(files).filter(function (f) { return !f.up; }); }
        var usable = left(pics), upN = culls(pics).length - usable.length;
        host.innerHTML = '';
        var wrap = el('<div class="wrap"></div>');
        host.appendChild(wrap);
        function again() { paintDriveFolder(host, path, listing, session, day); window.scrollTo(0, 0); }

        var days = [];
        pics.forEach(function (f) {
            if (!days.length || days[days.length - 1].key !== f.day) days.push({ key: f.day, at: f.at, files: [] });
            days[days.length - 1].files.push(f);
        });

        var line = [tally(pics), count(listing.dirs.length, 'folder'), count(set.other.length, 'other file')].filter(Boolean).join(' · ');
        var head = el('<div class="dtop"><p class="hint wd-path">' + (parts.length > 1 && !isGallery(path) ? esc(parts.join(' / ')) + '<br>' : '') + (line || 'This folder is empty.') + '</p></div>');
        if (pics.length > 1) {
            var turn = el('<button class="link">' + (oldest ? 'Oldest first' : 'Newest first') + ' ⇅</button>');
            turn.addEventListener('click', function () { localStorage.setItem('tb_wd_oldest', oldest ? '0' : '1'); again(); });
            head.appendChild(turn);
        }
        wrap.appendChild(head);

        // By date, as on the camera, or a folder for each day; and the calendar
        if (gallery && pics.length) {
            var bar1 = el('<div class="dviews"><div class="dseg" role="group" aria-label="View"><button aria-pressed="' + !folders + '">Date view</button><button aria-pressed="' + folders + '">Folder view</button></div><button class="dcal" aria-label="Calendar">' + ICONS.cal + '</button></div>');
            [].forEach.call(bar1.querySelectorAll('.dseg button'), function (b, i) {
                b.addEventListener('click', function () { localStorage.setItem('tb_wd_view', i ? 'folders' : 'date'); again(); });
            });
            bar1.querySelector('.dcal').addEventListener('click', function () {
                openCalendar(days, function (d) {
                    if (folders) return openFolder(path, session, d.key);
                    window.scrollTo(0, d._el.getBoundingClientRect().top + window.scrollY - document.querySelector('.topbar').offsetHeight);
                });
            });
            wrap.appendChild(bar1);
        }
        wrap.appendChild(el('<div class="dprog"' + (state.backup ? '' : ' hidden') + '><span>Backing up to the drive</span><div class="progress"><div class="progress__bar"></div></div></div>'));

        if (folders) {
            var tiles = el('<div class="dfolders"></div>');
            days.forEach(function (d) {
                var t = el('<button class="dfolder"><span class="dfolder__pic">' + ICONS.folder + '</span><span class="dfolder__name">' + esc(dayLabel(d.at)) + '</span><span class="dfolder__meta">' + tally(d.files) + '</span></button>');
                t.addEventListener('click', function () { openFolder(path, session, d.key); });
                tiles.appendChild(t);
                whenSeen(t, function () { return picture(d.files[0], function (u) { img(t.querySelector('.dfolder__pic'), u); }); });
            });
            wrap.appendChild(tiles);
            return;
        }

        if (pics.length) {
            var top = el('<div class="btn-row"></div>');
            if (usable.length) {
                var all = el('<button class="btn btn--sm">Use ' + (usable.length === 1 ? 'the photo' : (upN ? 'the ' : 'all ') + usable.length + (upN ? ' left' : '')) + ' for culling</button>');
                all.addEventListener('click', function () { sendFromDrive(path, usable, session); });
                top.appendChild(all);
            }
            // A card often holds other days too: the client's own day first, or else the newest one
            var one = path === TwellerWD.PHONE && !day && days.length > 1 && (session && days.filter(function (d) { return d.key === session.session_date; })[0] || (session ? null : days[oldest ? days.length - 1 : 0]));
            var mine = one ? left(one.files) : [];
            if (upN) wrap.appendChild(el('<p class="dup">✓ ' + (usable.length ? upN + ' of these photos ' + (upN === 1 ? 'is' : 'are') + ' already uploaded for ' + esc(session.client_name) + '.' : 'All of these are uploaded for ' + esc(session.client_name) + '.') + '</p>'));
            if (mine.length && mine.length < usable.length) {
                var only = el('<button class="btn dday1">Use the ' + nPhotos(mine.length) + (one.files.some(function (f) { return f.up; }) ? ' left' : '') + ' of ' + esc(dayLabel(one.at, true)) + '</button>');
                only.addEventListener('click', function () { sendFromDrive(path, mine, session); });
                wrap.appendChild(only);
                all.classList.add('btn--ghost');
            }
            var pick = el('<button class="btn btn--ghost btn--sm">Select</button>');
            pick.addEventListener('click', function () { setPicking(!picking); });
            top.appendChild(pick);
            wrap.appendChild(top);
        }

        if (listing.dirs.length) wrap.appendChild(folderTiles(listing.dirs.map(function (d) { return { path: TwellerWD.join(path, d.name), name: d.name, modified: d.modified }; }), session));

        // ── Day by day ──
        var body = el('<div class="dgrid"></div>'), shown = pics.filter(function (f) { return f.kind !== 'video'; });
        days.forEach(function (d) {
            var sec = d._el = el('<section><div class="dday"><div><h2>' + esc(dayLabel(d.at)) + '</h2><span>' + tally(d.files) + '</span></div><button class="link">Select</button></div><div class="gal-grid' + (d.files.length > 5 ? ' dlead' : '') + '"></div></section>');
            if (day) sec.querySelector('.dday').hidden = true;   // its name is the title already
            var grid = sec.querySelector('.gal-grid');
            sec.querySelector('.link').addEventListener('click', function () {
                var on = picking && d.files.every(function (f) { return picked.has(f.path); });
                if (!picking) setPicking(true);
                d.files.forEach(function (f) { if (on) picked.delete(f.path); else picked.set(f.path, f); });
                sync();
            });
            d.files.forEach(function (f) {
                var t = f._el = el(
                    '<button class="gal-thumb dtile" aria-label="' + esc(f.name + ', ' + fmtTime(f.at)) + '"><span class="dtile__pic">' + (f.kind === 'video' ? '' : ICONS.gallery) + '</span>' +
                        (f.kind === 'video' ? '<span class="dtile__play">' + ICONS.film + '</span>' : '') +
                        (f.kind === 'raw' || f.raw ? '<span class="dtile__tag">' + (f.raw ? '+ RAW' : 'RAW') + '</span>' : '') +
                        (f.up ? '<span class="dtile__tag dtile__tag--up dtile__tag--low">Uploaded</span>' : '') +
                        '<span class="gal-thumb__check">✓</span></button>'
                );
                t._file = f;
                t.addEventListener('click', function () {
                    if (picking) return toggle(f);
                    if (f.kind === 'video') playDriveVideo(f);
                    else openViewer(shown.map(function (p) { return { label: p.name + ' · ' + dayLabel(p.at, true) + ', ' + fmtTime(p.at), file: p }; }), shown.indexOf(f), true);
                });
                t.addEventListener('contextmenu', function (e) { e.preventDefault(); if (!picking) setPicking(true); if (!picked.has(f.path)) toggle(f); });
                grid.appendChild(t);
            });
            body.appendChild(sec);
        });
        if (pics.length) { wrap.appendChild(body); fillThumbs(body, wrap); }

        if (set.other.length) {
            var rest = el('<div class="card"><div class="card__title">Other files</div></div>');
            set.other.forEach(function (f) {
                var r = el('<button class="row wd-row"><span class="row__body"><span class="row__name">' + esc(f.name) + '</span><span class="row__meta">' + (f.size < 1048576 ? Math.max(1, Math.round(f.size / 1024)) + ' KB' : fmtMB(f.size)) + '</span></span><span class="link">Save</span></button>');
                r.addEventListener('click', function () { saveFromDrive([f], r.querySelector('.link')); });
                rest.appendChild(r);
            });
            wrap.appendChild(rest);
        }

        // ── Choosing some ──
        var bar = el(
            '<div class="sp-bar" hidden><div class="sp-bar__note" style="display:flex; justify-content:space-between;"><span></span><button class="link">Select all</button></div>' +
            '<button class="btn btn--sm dsend">Send for culling</button>' +
            '<div class="btn-row"><button class="btn btn--ghost btn--sm dkeep">Save to phone</button>' + (onCard(path) ? '<button class="btn btn--ghost btn--sm dback">Back up to drive</button>' : '') + '</div></div>'
        );
        var note = bar.querySelector('span'), send = bar.querySelector('.dsend'), keep = bar.querySelector('.dkeep'), back = bar.querySelector('.dback'), every = bar.querySelector('.link');
        host.appendChild(bar);
        function setPicking(on) {
            picking = on;
            if (!on) picked.clear();
            body.classList.toggle('dgrid--pick', on);
            pick.textContent = on ? 'Cancel' : 'Select';
            bar.hidden = !on;
            sync();
        }
        function toggle(f) { if (picked.has(f.path)) picked.delete(f.path); else picked.set(f.path, f); sync(); }
        function sync() {
            pics.forEach(function (f) {
                f._el.classList.toggle('gal-thumb--selected', picked.has(f.path));
                if (picking) f._el.setAttribute('aria-pressed', String(picked.has(f.path))); else f._el.removeAttribute('aria-pressed');
            });
            days.forEach(function (d) { d._el.querySelector('.link').textContent = picking && d.files.every(function (f) { return picked.has(f.path); }) ? 'Clear' : picking ? 'Select day' : 'Select'; });
            var n = picked.size, use = culls(chosen()).length;
            note.textContent = n ? n + ' selected' + (use < n ? ' · ' + (use ? use + ' can go for culling' : 'videos can’t go for culling') : '') : 'Tap the ones you want.';
            every.textContent = n === pics.length ? 'Clear' : 'Select all';
            send.disabled = !use;
            keep.disabled = !n;
            if (back) back.disabled = !n || !!state.backup;
        }
        function chosen() { return pics.filter(function (f) { return picked.has(f.path); }); }
        every.addEventListener('click', function () {
            if (picked.size === pics.length) picked.clear(); else pics.forEach(function (f) { picked.set(f.path, f); });
            sync();
        });
        send.addEventListener('click', function () { sendFromDrive(path, culls(chosen()), session); });
        keep.addEventListener('click', async function () { if (await saveFromDrive(chosen(), keep)) setPicking(false); else sync(); });
        if (back) back.addEventListener('click', function () { startBackup(everyFile(chosen()), listing); setPicking(false); window.scrollTo(0, 0); });
    }

    /** Pictures for the tiles on the screen, and just around it: tiny ones first, then sharp. */
    function fillThumbs(grid, wrap) {
        var told = false;
        function trouble(e) {
            if (told || !wrap.isConnected) return;
            told = true;
            var c = driveProblem(e, async function () {
                try { await TwellerWD.reopen(e.code === 'card' ? TwellerWD.PHONE : ''); } catch (x) { toast(e.code === 'card' ? 'The card is still not there.' : 'The drive still does not answer.'); return; }
                c.remove();
                fillThumbs(grid, wrap);
            });
            watch.disconnect();
            wrap.insertBefore(c, wrap.firstChild);
        }
        function want(t) {
            var job = t._job = TwellerWD.thumb(t._file.poster || t._file, t._tiny);
            job.ready.then(function (p) {
                img(t.querySelector('.dtile__pic'), p.url);
                if (!p.tiny) { t._job = null; t._full = true; watch.unobserve(t); return; }
                t._tiny = true;
                t._job = null;
                if (t._seen) want(t);
            }, function (e) {
                if (TwellerWD.gone(e)) { t._job = null; trouble(e); }
                else watch.unobserve(t);
            });
        }
        var watch = new IntersectionObserver(function (entries) {
            entries.forEach(function (en) {
                var t = en.target;
                t._seen = en.isIntersecting;
                if (!t._seen) { if (t._job && t._job.cancel()) t._job = null; }
                else if (!t._job && !t._full) want(t);
            });
        }, { rootMargin: '300px 0px' });
        grid.querySelectorAll('.dtile').forEach(function (t) { if (!t._full) { t._job = null; watch.observe(t); } });
    }

    async function playDriveVideo(f) {
        var close = overlay(
            '<div class="viewer" role="dialog" aria-label="Video"><div class="viewer__bar"><span class="viewer__n">' + esc(f.name) + ' · ' + fmtMB(f.size) + '</span><button class="viewer__x" aria-label="Close">✕</button></div>' +
            '<div class="viewer__video"><div class="spin"></div></div><div class="viewer__foot"><button class="btn btn--sm">Save to phone</button></div></div>', false);
        var box = close.node, stage = box.querySelector('.viewer__video'), save = box.querySelector('.viewer__foot button');
        close.gone = function () { TwellerWD.stopPlaying(); };
        box.querySelector('.viewer__x').addEventListener('click', function () { close(); });
        save.addEventListener('click', function () { saveFromDrive([f], save); });
        function cannot(why) { stage.innerHTML = '<p>' + esc(why) + '</p>'; }
        try {
            var url = await TwellerWD.play(f);
            if (!box.isConnected) return TwellerWD.stopPlaying();
            var v = document.createElement('video');
            v.controls = true; v.autoplay = true; v.setAttribute('playsinline', '');
            v.onerror = function () { cannot('This phone can’t play this kind of video here. Save it to the phone and open it in another app.'); };
            v.src = url;
            stage.innerHTML = '';
            stage.appendChild(v);
        } catch (e) { cannot(e.message); }
    }

    /** Copies files to the phone as they are. The button shows how far it is. */
    async function saveFromDrive(files, btn) {
        var label = btn.textContent, where = '', done = 0;
        if (btn._busy) return false;
        btn._busy = true;
        btn.disabled = true;
        if (capPlugin('Filesystem')) try { await capPlugin('Filesystem').requestPermissions(); } catch (e) {}
        var task = startTask({ text: 'Saving to this phone', client: files.length > 1 ? 'From the drive' : files[0].name, of: files.length, go: 'drive' });
        try {
            for (; done < files.length; done++) {
                task.at = done;
                task.part = 0;
                paintNow();
                var n = files.length > 1 ? (done + 1) + ' of ' + files.length : '';
                btn.textContent = 'Saving ' + (n || '...');
                where = await TwellerWD.save(files[done], function (p) { btn.textContent = 'Saving ' + (n ? n + ' · ' : '') + Math.round(p * 100) + '%'; task.part = p; paintNow(); });
            }
            toast((done === 1 ? files[0].name + ' is' : done + ' files are') + ' on your phone, in ' + where + '.', 5000);
        } catch (e) {
            toast((done ? done + ' saved, then it stopped. ' : 'Could not save. ') + (/ENOSPC|No space/i.test(e.message) ? 'Your phone is out of space.' : e.message), 6000);
        }
        endTask(task);
        btn._busy = false;
        btn.disabled = false;
        btn.textContent = label;
        return done === files.length;
    }

    /** From the drive to Uploads: capture times first, then which shoot is whose. */
    function sendFromDrive(path, files, session) {
        drive.scroll[path] = window.scrollY;
        if (!TwellerWD.onPhone(path)) localStorage.setItem('tb_wd_last', path);
        var groups = null;
        push(async function render() {
            var mine = currentScreen();
            view.innerHTML = '';
            var screen = el('<div class="screen"></div>');
            screen.appendChild(topbar(session ? 'Culling — ' + session.client_name : 'Send for culling'));
            var host = el('<div class="wrap"></div>');
            screen.appendChild(host);
            view.appendChild(screen);
            if (groups) return renderGroups(host, groups, session);
            var card = lookCard('Sorting the photos into shoots');
            card.step(0, files.length);
            host.appendChild(card);
            try {
                var items = await captureTimes(files, function (n) { card.step(n, files.length); }, function () { return currentScreen() === mine; });
                if (currentScreen() !== mine) return;
                groups = TwellerExif.groupByGap(items, 120);
                renderGroups(host, groups, session);
            } catch (e) {
                if (currentScreen() !== mine) return;
                host.innerHTML = '';
                host.appendChild(driveProblem(e, async function () {
                    try { await TwellerWD.reopen(path); } catch (x) { toast(e.code === 'card' ? 'The card is still not there.' : 'The drive still does not answer.'); return; }
                    if (currentScreen() === mine) render();
                }));
            }
        });
    }

    async function captureTimes(files, step, wanted) {
        var items = [], next = 0, lost = null;
        async function reader() {
            while (next < files.length && !lost && wanted()) {
                var f = files[next++], dt = null;
                try { dt = (await TwellerWD.thumb(f).ready).taken; }
                catch (e) { if (TwellerWD.gone(e)) { lost = e; return; } }
                items.push({ name: f.name, date: dt || (f.modified ? new Date(f.modified) : null), wdPath: f.path, file_: f, raw: f.kind === 'raw', rawFile: f.kind === 'raw' ? f : f.raw || null });
                step(items.length);
            }
        }
        await Promise.all([reader(), reader(), reader(), reader()]);
        if (lost) throw lost;
        return items;
    }

    // ── Which client a shoot belongs to ──────────────────────────

    /** Every client the phone knows, with or without internet. */
    function knownClients() {
        return state.clients.length ? state.clients : (TwellerApi.cachedSessions() || {}).sessions || [];
    }

    function dayOf(d) {
        return d ? d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') : '';
    }

    /** The booking on the day the photos were taken, nearest in time if there are several. */
    function clientFor(group) {
        if (!group.start) return null;
        var at = group.start.getHours() * 60 + group.start.getMinutes();
        function off(s) { var t = /^(\d+):(\d+)/.exec(s.session_time || ''); return t ? Math.abs(t[1] * 60 + +t[2] - at) : 999; }
        return knownClients().filter(function (s) { return s.session_date === dayOf(group.start) && s.current_stage !== 'cancelled'; })
            .sort(function (a, b) { return off(a) - off(b); })[0] || null;
    }

    function chooseClient(day, use) {
        var close = overlay('<div class="sheet sheet--tall" role="dialog" aria-label="Choose the client"><div class="sheet__grip"></div><div class="sheet__title">Whose photos are these?</div>' +
            '<div class="search">' + ICONS.search + '<input type="search" placeholder="Search name or shoot code"></div><div class="pick-list"></div></div>', true);
        var list = close.node.querySelector('.pick-list'), box = close.node.querySelector('input'), from = day ? new Date(day + 'T12:00').getTime() : Date.now();
        function far(s) { var t = new Date((s.session_date || '1970-01-01') + 'T12:00').getTime(); return Math.abs(t - from); }
        var known = knownClients().filter(function (s) { return s.current_stage !== 'cancelled'; }).sort(function (a, b) { return far(a) - far(b); });
        function paint() {
            var q = box.value.trim().toLowerCase();
            var rows = known.filter(function (s) { return !q || [s.client_name, s.tracking_code].some(function (v) { return (v || '').toLowerCase().indexOf(q) !== -1; }); }).slice(0, 60);
            list.innerHTML = rows.length ? '' : '<p class="empty">' + (known.length ? 'No client matches.' : 'There is no client list on this phone yet. Open the app once on your normal internet and it is kept for next time.') + '</p>';
            rows.forEach(function (s) {
                var r = el('<button class="row wd-row"><span class="avatar">' + esc(initials(s.client_name)) + '</span><span class="row__body"><span class="row__name">' + esc(s.client_name) + '</span><span class="row__meta">' +
                    esc(fmtDateShort(s.session_date) + (s.session_time ? ' · ' + fmtClock(s.session_time) : '') + ' · ' + shootName(s)) + '</span></span></button>');
                r.addEventListener('click', function () { close(function () { use(s); }); });
                list.appendChild(r);
            });
        }
        box.addEventListener('input', paint);
        paint();
    }

    function matchLabel(group, session) {
        if (!session || !group.start) return '';
        var dateStr = dayOf(group.start);
        if (session.session_date === dateStr) {
            return '<div class="grp__match">✓ Matches <strong>' + esc(session.client_name) + '</strong> (' + esc(session.session_date) + ')</div>';
        }
        return '<div class="grp__match">⚠ Taken ' + esc(dateStr) + ' but this shoot is ' + esc(session.session_date || '?') + ' — double-check before queueing.</div>';
    }

    /** On this phone, or on a card plugged into it: nothing to copy first. */
    function isHere(i) { return !!i.file || TwellerWD.onPhone(i.wdPath); }

    // Each shoot found in the photos. `fixed` is the client when it is already known.
    function renderGroups(host, groups, fixed) {
        host.innerHTML = '';
        if (groups.length > 1) host.appendChild(el('<p class="hint">' + groups.length + ' shoots found: there is a gap of more than 2 hours between them.</p>'));

        groups.forEach(function (g) {
            var n = g.items.length;
            var card = el('<div class="card grp-card"><div class="grp__head"><span class="grp__title">' + nPhotos(n) + '</span><span class="grp__time">' +
                esc((g.start ? fmtDateShort(dayOf(g.start)) + ' · ' : '') + fmtTime(g.start) + (fmtTime(g.end) !== fmtTime(g.start) ? '–' + fmtTime(g.end) : '')) + '</span></div>' +
                '<div class="grp__pics"></div><div class="grp__who"></div><button class="btn">' + (g.items.every(isHere) ? 'Upload ' + nPhotos(n) : 'Add to Uploads') + '</button><div class="grp__next"></div></div>');
            g.raws = g.items.map(function (i) { return i.rawFile; }).filter(Boolean);
            if (g.raws.length) {
                var too = el('<label class="grp__raws"><input type="checkbox"><span><strong>Upload the RAWs too</strong><br>' + count(g.raws.length, 'file') + ', ' + fmtGB(g.raws.reduce(function (a, f) { return a + f.size; }, 0)) + '. Or only the client’s picks, later.</span></label>');
                too.firstChild.checked = g.withRaws = localStorage.getItem('tb_raws_too') === '1';
                too.firstChild.addEventListener('change', function () { g.withRaws = this.checked; localStorage.setItem('tb_raws_too', this.checked ? '1' : '0'); });
                card.insertBefore(too, card.querySelector('.btn'));
            }
            var pics = card.querySelector('.grp__pics'), who = card.querySelector('.grp__who'), btn = card.querySelector('.btn');
            g.client = fixed || g.client || clientFor(g);

            // First, last and three between, so it is clear which shoot this is
            [0, 0.25, 0.5, 0.75, 1].map(function (p) { return Math.round(p * (n - 1)); }).filter(function (i, k, a) { return a.indexOf(i) === k; }).forEach(function (i) {
                var it = g.items[i], c = el('<span></span>');
                pics.appendChild(c);
                if (it.file_) picture(it.file_, function (u) { img(c, u); }).catch(function () {});
                else if (it.raw) TwellerExif.jpegOfRaw(it.file, true).then(function (b) { img(c, URL.createObjectURL(b)); }, function () {});
                else if (it.file) { var u = URL.createObjectURL(it.file); c.innerHTML = '<img src="' + u + '" alt="">'; c.firstChild.onload = function () { URL.revokeObjectURL(u); }; }
            });

            function paintWho() {
                who.innerHTML = '';
                btn.disabled = !g.client;
                if (fixed) { who.innerHTML = matchLabel(g, fixed); return; }
                var s = g.client;
                var r = el(s ? '<button class="row wd-row"><span class="avatar">' + esc(initials(s.client_name)) + '</span><span class="row__body"><span class="row__name">' + esc(s.client_name) + '</span><span class="row__meta">' +
                        esc((s.session_date === dayOf(g.start) ? 'Booked that day' : 'Shoot is ' + fmtDateShort(s.session_date) + ', not the day of these photos') + (s.session_time ? ' · ' + fmtClock(s.session_time) : '')) + '</span></span><span class="link">Change</span></button>'
                    : '<button class="btn btn--dark btn--sm">Choose the client</button>');
                r.addEventListener('click', function () { chooseClient(dayOf(g.start), function (c) { g.client = c; paintWho(); }); });
                who.appendChild(r);
            }
            paintWho();
            btn.addEventListener('click', async function () {
                var change = who.querySelector('button');
                if (change) change.disabled = true;   // the photos are going to this client now
                if (too) too.firstChild.disabled = true;
                var next = card.querySelector('.grp__next'), rawsIn = 0;
                if (g.withRaws) {
                    btn.disabled = true;
                    try { rawsIn = await queueRaws(g.client, g.raws, function (n) { btn.textContent = 'Adding RAW ' + n + ' of ' + g.raws.length; }); }
                    catch (e) { toast('The RAWs were not added. ' + e.message, 6000); }
                }
                await queueProofGroup(g, btn, g.client, next);
                if (rawsIn) next.appendChild(el('<p class="hint">' + count(rawsIn, 'RAW') + ' added to Uploads. ' + (TwellerWD.onPhone(g.raws[0].path) ? 'They go straight from the card, so leave it in until they are uploaded.' : 'They go straight from the drive, so upload them while the phone has both the drive and the internet.') + '</p>'));
            });
            host.appendChild(card);
        });
    }

    async function queueProofGroup(group, btn, session, next) {
        var code = session.tracking_code;
        if (taskFor(code, 'proof')) { toast('Photos of ' + session.client_name + ' are being added already. Wait for those first.', 5000); return; }
        // Photos that are on this phone already are not copied: each one is made small and goes straight up.
        var onPhone = group.items.every(isHere), onCard1 = group.items.some(function (i) { return TwellerWD.onPhone(i.wdPath); }), feed = null, sending = null;
        btn.disabled = true;
        next.innerHTML = '';
        if (onPhone && !state.up) {
            var road = await connectionType();
            if (road !== 'none' && (road !== 'cellular' || confirm('You are on mobile data.' + (state.settings.wifiOnly ? ' "Upload on Wi-Fi only" is on.' : '') +
                '\n\nThis upload is up to about ' + Math.max(1, Math.ceil(group.items.length / 2)) + ' MB. Upload now?\n\nCancel keeps them in Uploads until there is Wi-Fi.'))) feed = startFeed(code + '|proof', group.items.length);
        }
        var task = startTask({ text: onPhone ? 'Getting ready' : 'Copying to this phone', pill: onPhone ? 'Getting ready' : 'Copying', client: session.client_name, of: group.items.length, code: code, type: 'proof', feed: feed });
        if (feed) {
            // sendAll sets state.up at once, so the bar goes straight to "Uploading 1 of ..."
            sending = sendAll(feed.items, road === 'cellular', true, feed);
            btn.textContent = 'Uploading';
        }
        function step(i, part) {
            task.at = i;
            task.part = part;
            if (!inUpload(task)) btn.textContent = taskText(task) + (part ? ' · ' + Math.floor(part * 100) + '%' : '');
            paintNow();
        }

        // The drive's Wi-Fi has no internet, so the website may be out of reach.
        // Then the check for photos it already has is made when they upload.
        var existing = [], unchecked = false, fromDrive = group.items.some(function (i) { return !isHere(i); });
        if (await connectionType() === 'none') unchecked = true;
        else try { existing = await TwellerApi.proofFilenames(code); } catch (e) { unchecked = true; }
        var queued = (await qAll()).filter(function (i) { return i.code === code && (i.type || 'proof') === 'proof'; }).map(function (i) { return i.filename; });

        // From the card, the next two are read while this one is made ready
        function nameOf(it) { return it.raw ? it.name.replace(/\.[^.]+$/, '.JPG') : it.name; }
        var ahead = {};
        function read(n) {
            var it = group.items[n];
            if (!it || ahead[n] || !TwellerWD.onPhone(it.wdPath) || existing.indexOf(nameOf(it)) !== -1 || queued.indexOf(nameOf(it)) !== -1) return ahead[n];
            ahead[n] = TwellerWD.fetchProof(it.wdPath, it.raw);
            ahead[n].catch(function () {});
            return ahead[n];
        }

        var added = 0, skipped = 0, failed = 0, problem = null;
        for (var i = 0; i < group.items.length; i++) {
            var item = group.items[i];
            step(i, 0);

            // A RAW on its own: the camera's large picture inside it, under the same name
            var name = nameOf(item);
            if (existing.indexOf(name) !== -1 || queued.indexOf(name) !== -1) { skipped++; if (feed) feed.set(feed.of - 1); continue; }

            var source;
            try {
                if (onCard1) { read(i); read(i + 1); read(i + 2); }
                source = item.file ? (item.raw ? await TwellerExif.jpegOfRaw(item.file) : item.file) : ahead[i] ? await ahead[i] : await (item.raw ? TwellerWD.fetchRaw : TwellerWD.fetchFile)(item.wdPath, step.bind(null, i));
            } catch (e) {
                delete ahead[i];
                failed++;
                problem = e;
                if (feed) feed.set(feed.of - 1);
                if (TwellerWD.gone(e)) { failed += group.items.length - i - 1; break; }
                continue;
            }

            delete ahead[i];
            var proof;
            try { proof = await TwellerApi.resizeForProof(source); }
            catch (e) { failed++; problem = new Error(item.name + ' could not be opened.'); if (feed) feed.set(feed.of - 1); continue; }
            var fresh = {
                type: 'proof',
                code: code,
                client: session.client_name,
                filename: name,
                original: item.name,
                blob: proof,
                size: proof.size,
                status: 'pending',
                unchecked: unchecked,
                auto: fromDrive || unchecked || onPhone,
                addedAt: Date.now()
            };
            try { fresh.id = await qPut(fresh); }
            catch (e) {   // no use trying the rest
                failed += group.items.length - i;
                problem = new Error('This phone could not keep more photos. It may be out of space.');
                break;
            }
            added++;
            await refreshBadge();
            intoCard(fresh);
            smallOf(fresh).then(function (u) { task.pic = u; }, function () {});
            if (feed) feed.put(fresh);
        }

        if (feed) feed.set(feed.items.length);
        endTask(task);
        if (feed) feed.end();
        await refreshBadge();
        if (atQueue()) renderQueue();
        checkReady(code, 'proof');
        if (!btn.isConnected) toast((added ? nPhotos(added) + ' from ' + session.client_name + ' added to Uploads.' : '') + (failed ? ' ' + failed + (onPhone ? ' could not be added. ' : ' could not be copied. ') + problem.message : ''), 5000);
        if (failed) {
            btn.disabled = false;
            btn.textContent = (onPhone ? 'Try the other ' : 'Get the other ') + failed;
            next.appendChild(el('<p class="hint">' + added + (onPhone ? ' added. ' + failed + ' could not be added. ' : ' are on this phone. ' + failed + ' could not be copied. ') + esc(problem.message) + '</p>'));
            autoSend();
            return;
        }
        btn.textContent = added ? added + ' added to Uploads' : 'Already in Uploads or on the website';
        if (!added) return;

        if (feed && state.up && state.up.feed === feed) {
            btn.textContent = 'Uploading ' + nPhotos(added);
            next.appendChild(el('<p class="hint">' + (onCard1 && !group.withRaws ? 'You can take the card out now. ' : '') + 'You can leave this screen. The bar below shows how far it is.' + (skipped ? ' ' + skipped + ' were already there.' : '') + '</p>'));
            await sending;
            var mine = (await qAll()).filter(function (i) { return keyOf(i) === code + '|proof'; });
            btn.textContent = mine.some(function (i) { return i.status !== 'done'; }) ? 'Added to Uploads' : nPhotos(added) + ' uploaded';
            next.innerHTML = '';
            return;
        }

        // What happens now, for the connection the phone is on
        var way = await connectionType();
        if (way === 'none') {
            next.appendChild(el('<p class="hint">' + (added === 1 ? 'It is' : 'They are') + (onPhone ? ' in Uploads' + (onCard1 ? ', so you can take the card out' : '') + '. With no internet here, ' : ' saved on this phone, so you can leave the drive. With no internet here, ') + (added === 1 ? 'it uploads' : 'they upload') + ' when you are back on your normal Wi-Fi and open the app.' + (skipped ? ' ' + skipped + ' were already there.' : '') + '</p>'));
        } else if (way === 'wifi' && (fromDrive || unchecked || onPhone)) {
            next.appendChild(el('<p class="hint">Uploading now. The bar below shows how far it is, on every screen.</p>'));
            autoSend();
        } else {
            var go = el('<button class="btn btn--dark btn--sm">' + (way === 'cellular' ? 'Upload now on mobile data' : 'Open Uploads') + '</button>');
            go.addEventListener('click', async function () {
                if (way !== 'cellular') return goToTab('queue');
                var wait = (await qAll()).filter(function (i) { return i.status !== 'done' && i.type !== 'raw'; });
                await startUpload(wait, await connectionType(), wait.reduce(function (a, i) { return a + (i.size || 0); }, 0));
                if (state.up) goToTab('queue');
            });
            next.appendChild(go);
            if (way === 'cellular') next.appendChild(el('<p class="hint">Or leave them: they upload by themselves on Wi-Fi with internet, when the app is open.</p>'));
        }
    }

    // ═════════════════════════════════════════════════════════════
    //  RAW FILES (from the drive straight to the photo storage)
    // ═════════════════════════════════════════════════════════════

    // They are far too big to keep on the phone, so Uploads only remembers where
    // they are on the drive. Sending needs the drive and the internet together.

    function rawStem(name) { return name.replace(/^.*\//, '').replace(/\.[^.]+$/, '').replace(/ \(\d+\)$/, '').toLowerCase(); }
    function rawTime(d) { return d ? dayOf(d) + ' ' + [d.getHours(), d.getMinutes(), d.getSeconds()].map(function (n) { return String(n).padStart(2, '0'); }).join(':') : ''; }
    function rawsLine(r) {
        if (!r) return 'Full-size files for editing';
        return r.picked ? r.ready + ' of the ' + r.picked + ' picked are uploaded' : r.count ? count(r.count, 'file') + ' uploaded' : 'Upload the client’s picks or the whole shoot';
    }

    /** The RAWs on the card, in its backups, in what the drive copied by itself and in the folder used last. One of each. */
    async function rawsOnDrive(day) {
        var noon = new Date(day + 'T12:00').getTime(), found = [], have = {};
        if ((await TwellerWD.phoneCard()).open) {
            await add(TwellerWD.PHONE);
            if (found.some(function (f) { return Math.abs(f.at.getTime() - noon) < 1.5 * 86400000; })) return sorted();
        }
        function sorted() { return found.sort(function (a, b) { return a.at - b.at || a.name.localeCompare(b.name); }); }
        try { await TwellerWD.open(); } catch (e) { if (found.length) return sorted(); throw e; }
        if (!drive.home) drive.cards = await TwellerWD.cards(await TwellerWD.list('/'));
        async function add(path, deep) {
            try {
                var l = drive.lists[path];
                if (!l || l.shift === undefined || deep) l = deep ? await setClock({ dirs: [], files: await TwellerWD.collect(path) }) : await loadGallery(path);
                l.files.forEach(function (f) {
                    if (!TwellerWD.isRaw(f.name)) return;
                    var at = whenOf(f, l), key = [rawStem(f.name), f.size, Math.round(at.getTime() / 4000)].join('|');
                    if (!have[key]) { have[key] = true; found.push(Object.assign({}, f, { at: at, kind: 'raw' })); }
                });
            } catch (e) { if (TwellerWD.gone(e)) throw e; }   // no such folder
        }
        for (var c of drive.cards) await add(c.path);
        for (var n = -1; n <= 1; n++) await add(BACKUP + '/' + dayOf(new Date(noon + n * 86400000)));
        await add('/Public/SD Card Imports', true);
        var last = localStorage.getItem('tb_wd_last');
        if (last && !onCard(last) && last.indexOf(BACKUP) !== 0) await add(last);
        return sorted();
    }

    /** names: which photos. Cameras use names again, so the day counts too, give or take one. */
    function rawsNamed(all, names, day) {
        var want = {}, noon = new Date(day + 'T12:00').getTime();
        names.forEach(function (n) { want[rawStem(n)] = n; });
        var named = all.filter(function (f) { return want[rawStem(f.name)]; });
        var near = named.filter(function (f) { return Math.abs(f.at.getTime() - noon) < 1.5 * 86400000; });
        var files = near.length ? near : named, got = {};
        files.forEach(function (f) { got[rawStem(f.name)] = true; });
        return { files: files, otherDay: !near.length && named.length > 0, missing: Object.keys(want).filter(function (k) { return !got[k]; }).map(function (k) { return want[k]; }) };
    }

    /** The whole shoot: from the first to the last of its culling photos. Without any, all of that day. */
    function rawsOfShoot(all, proofs, day) {
        var some = rawsNamed(all, proofs, day).files, noon = new Date(day + 'T12:00').getTime();
        if (!some.length) return { files: all.filter(function (f) { return dayOf(f.at) === day; }), wholeDay: true };
        return { files: all.filter(function (f) { return f.at >= some[0].at && f.at <= some[some.length - 1].at || some.indexOf(f) !== -1; }) };
    }

    /** Into Uploads. Returns how many were added. */
    async function queueRaws(session, files, step) {
        var waiting = (await qAll()).filter(function (i) { return i.type === 'raw' && i.code === session.tracking_code && i.status !== 'done'; }).map(function (i) { return i.filename + i.size + i.taken; });
        var added = 0, task = startTask({ text: 'Adding RAW', client: session.client_name, of: files.length, code: session.tracking_code, type: 'raw' });
        try { for (var i = 0; i < files.length; i++) {
            var f = files[i];
            task.at = i;
            paintNow();
            if (step) step(i + 1);
            var t = rawTime((await TwellerWD.thumb(f).ready.catch(function (e) { if (TwellerWD.gone(e)) throw e; return {}; })).taken);
            if (waiting.indexOf(f.name + f.size + t) !== -1) continue;
            await qPut({ type: 'raw', code: session.tracking_code, client: session.client_name, day: session.session_date, filename: f.name, wdPath: f.path, size: f.size, taken: t, status: 'pending', auto: true, addedAt: Date.now() });
            added++;
        } } finally { endTask(task); }
        refreshBadge();
        return added;
    }

    /** One RAW, drive to storage. What went wrong is marked: e.network, or e.drive when the drive is the trouble. */
    async function sendRaw(item, up) {
        try {
            if (TwellerWD.onPhone(item.wdPath)) await TwellerWD.phoneCard();
            else if (!up.drive) { await TwellerWD.open(); up.drive = true; }
            // The card may have been changed since: then this name can be another photo.
            var here = await TwellerWD.taken(item.wdPath).catch(function (e) { if (TwellerWD.gone(e)) throw e; return null; });
            if (!here || here.size !== item.size || rawTime(here.at) !== item.taken) {
                var other = null;
                for (var f of rawsNamed(up.raws || (up.raws = await rawsOnDrive(item.day)), [item.filename], item.day).files) {
                    if (f.size === item.size && rawTime((await TwellerWD.taken(f.path)).at) === item.taken) { other = f; break; }
                }
                if (!other) throw new Error('This RAW is not there now. Put the card back in, then try again.');
                item.wdPath = other.path;
            }
        } catch (e) { if (e.code && e.code !== 'error') e.drive = true; throw e; }

        var r = await TwellerApi.startRaw(item.code, item.filename, item.size, item.taken);
        if (r.already) return { already: true };
        up.part = 0;
        try {
            await TwellerWD.upload(item.wdPath, r.url, function (done) { up.part = done / item.size; paintUp(); });
        } catch (e) {
            if (e.code === 'net' || e.code === 'again') e.network = true;
            else if (e.code === 'stopped') { up.stop = up.stop || 'user'; e.network = true; }
            else if (TwellerWD.gone(e)) e.drive = true;
            throw e;
        } finally { up.part = 0; }
        await TwellerApi.rawDone(item.code, r.id);
        return {};
    }

    function renderRaws(session) {
        var code = session.tracking_code, mine = currentScreen(), day = session.session_date;
        view.innerHTML = '';
        var screen = el('<div class="screen dark"></div>');
        screen.appendChild(topbar('RAW files — ' + session.client_name));
        var wrap = el('<div class="wrap"></div>'), top = el('<div class="rawtop"><div class="spin"></div></div>'), body = el('<div></div>'), bar = el('<div class="sp-bar" hidden><div class="sp-bar__note" style="display:flex; justify-content:space-between;"><span></span><button class="link">Select all</button></div><button class="btn"></button></div>');
        wrap.appendChild(top);
        wrap.appendChild(body);
        screen.appendChild(wrap);
        screen.appendChild(bar);
        view.appendChild(screen);
        var info = null, all = null, picksOnly = null;

        (async function load() {
            try { info = await TwellerApi.fetchRaws(code); }
            catch (e) {
                // No internet: what the phone kept about this client still says what was picked.
                var kept = (TwellerApi.cachedSessionDetail(code) || {}).data;
                if (!e.network || !kept) {
                    if (currentScreen() === mine) top.innerHTML = '<p class="empty">' + (/HTTP 404|No route/i.test(e.message) ? 'Your website needs the Tweller Bookings plugin 3.94.0 or later.' : 'Could not load this.<br>' + esc(e.message)) + '</p>';
                    return;
                }
                info = { summary: Object.assign({ on: true, count: 0, bytes: 0, picked: 0, ready: 0 }, kept.raws), files: [], picks: (kept.selections || []).map(function (s) { return s.filename; }), proofs: [], offline: true };
            }
            if (currentScreen() !== mine) return;
            paintTop();
            if (info.summary.on) look();
        })();

        function paintTop() {
            var s = info.summary, pct = s.picked ? Math.round(100 * s.ready / s.picked) : s.count ? 100 : 0;
            top.innerHTML = '<div class="rawtop__num">' + (s.picked ? s.ready + '<small> of ' + s.picked + '</small>' : s.count) + '</div>' +
                '<div class="rawtop__txt">' + (s.picked ? 'picked photos have their RAW uploaded' : s.count === 1 ? 'RAW uploaded' : 'RAWs uploaded') + '</div>' +
                '<div class="progress"><div class="progress__bar" style="width:' + pct + '%"></div></div>' +
                (s.count ? '<p class="hint">' + count(s.count, 'file') + ', ' + fmtGB(s.bytes) + ' in your photo storage. In Lightroom: Library, Plug-in Extras, Get RAW Files. <button class="link">Remove them</button></p>' : '') +
                (!s.on ? '<p class="hint">RAW files need your photo storage. Switch it on in your website under Tweller Bookings, Photo Storage.</p>' : '');
            var rm = top.querySelector('.link');
            if (rm) rm.addEventListener('click', async function () {
                if (!confirm('Remove ' + count(s.count, 'RAW file') + ' of ' + session.client_name + ' from your photo storage? Do this when they are safely on your computer.')) return;
                rm.disabled = true;
                try { await TwellerApi.removeRaws(code); toast('Removed.'); renderRaws(session); } catch (e) { rm.disabled = false; toast(e.message, 5000); }
            });
        }

        async function look() {
            bar.hidden = true;
            if (!TwellerWD.available()) { body.innerHTML = '<p class="empty">Only the installed app can open the drive.</p>'; return; }
            body.innerHTML = '<div class="spin"></div><p class="empty">Looking for the RAWs</p>';
            try { all = await rawsOnDrive(day); }
            catch (e) {
                if (currentScreen() !== mine) return;
                body.innerHTML = '';
                body.appendChild(driveProblem(e, look));
                return;
            }
            if (currentScreen() === mine) paint();
        }

        function paint() {
            if (picksOnly === null) picksOnly = info.picks.length > 0;
            var up = {}, picked = new Map();
            info.files.forEach(function (f) { up[rawStem(f.name) + '|' + f.size + '|' + (f.taken || '')] = true; });
            var set = picksOnly ? rawsNamed(all, info.picks, day) : rawsOfShoot(all, info.proofs, day);
            body.innerHTML = '';
            bar.hidden = true;
            var seg = el('<div class="dviews"><div class="dseg" role="group" aria-label="Which RAWs"><button aria-pressed="' + picksOnly + '">Client’s picks' + (info.picks.length ? ' · ' + info.picks.length : '') + '</button><button aria-pressed="' + !picksOnly + '">Whole shoot</button></div></div>');
            [].forEach.call(seg.querySelectorAll('button'), function (b, i) { b.addEventListener('click', function () { picksOnly = !i; paint(); }); });
            body.appendChild(seg);

            var say = picksOnly && !info.picks.length ? esc(session.client_name) + ' has not chosen yet. Their picks show here once they have.'
                : !set.files.length ? 'None of ' + (picksOnly ? 'the picked photos’' : 'this shoot’s') + ' RAWs were found. Put the camera’s card in the drive or plug it into this phone, or open the folder they are in under Drive, then come back.'
                : set.otherDay ? 'These were taken on ' + esc(dayLabel(set.files[0].at)) + ', not on the day of the booking. Check that they are the right photos.'
                : set.wholeDay ? 'All RAWs of ' + esc(dayLabel(new Date(day + 'T12:00'))) + '. Tap the ones that belong to someone else to leave them out.' : '';
            if (say) body.appendChild(el('<p class="hint">' + say + '</p>'));
            if (picksOnly && set.files.length && set.missing.length) body.appendChild(el('<p class="hint">Not found: ' + esc(set.missing.slice(0, 12).join(', ')) + (set.missing.length > 12 ? ' and ' + (set.missing.length - 12) + ' more' : '') + '</p>'));
            if (!set.files.length) return;

            var grid = el('<div class="dgrid dgrid--pick"><div class="gal-grid"></div></div>');
            set.files.forEach(function (f) {
                var t = f._el = el('<button class="gal-thumb dtile" aria-label="' + esc(f.name + ', ' + fmtTime(f.at)) + '"><span class="dtile__pic">' + ICONS.gallery + '</span><span class="gal-thumb__check">✓</span></button>');
                t._file = f;
                f.isUp = function (taken) { return up[rawStem(f.name) + '|' + f.size + '|' + rawTime(taken)] || up[rawStem(f.name) + '|' + f.size + '|']; };
                picked.set(f.path, f);
                t.addEventListener('click', function () { if (f.done) return; if (picked.has(f.path)) picked.delete(f.path); else picked.set(f.path, f); sync(); });
                grid.firstChild.appendChild(t);
                // Up already: marked, and not sent again
                if (info.files.length) TwellerWD.thumb(f).ready.then(function (p) {
                    if (!f.isUp(p.taken)) return;
                    f.done = true;
                    picked.delete(f.path);
                    t.appendChild(el('<span class="dtile__tag dtile__tag--up">Uploaded</span>'));
                    t.querySelector('.gal-thumb__check').remove();
                    sync();
                }, function () {});
            });
            body.appendChild(grid);
            fillThumbs(grid, body);
            var note = bar.querySelector('span'), every = bar.querySelector('.link'), go = bar.querySelector('.btn').cloneNode(false);
            bar.querySelector('.btn').replaceWith(go);   // without the last set's click
            every.onclick = function () {
                var open = set.files.filter(function (f) { return !f.done; });
                if (picked.size === open.length) picked.clear(); else open.forEach(function (f) { picked.set(f.path, f); });
                sync();
            };
            go.addEventListener('click', async function () {
                var files = set.files.filter(function (f) { return picked.has(f.path); });
                go.disabled = true;
                try { await queueRaws(session, files, function (n) { go.textContent = 'Adding ' + n + ' of ' + files.length; }); }
                catch (e) { toast(e.message, 5000); sync(); return; }
                sync();
                await startRaws(code);
            });
            function sync() {
                var bytes = 0, open = set.files.filter(function (f) { return !f.done; });
                set.files.forEach(function (f) { var on = picked.has(f.path); if (on) bytes += f.size; f._el.classList.toggle('gal-thumb--selected', on); f._el.setAttribute('aria-pressed', String(on)); });
                bar.hidden = !open.length;
                note.textContent = picked.size ? count(picked.size, 'RAW') + ' · ' + fmtGB(bytes) : 'Tap the ones you want.';
                every.textContent = picked.size === open.length ? 'Clear' : 'Select all';
                go.textContent = 'Upload ' + count(picked.size, 'RAW');
                go.disabled = !picked.size;
            }
            sync();
        }
    }

    /** Start on the RAWs that wait for this client, or say what is needed. */
    async function startRaws(code) {
        var wait = (await qAll()).filter(function (i) { return i.type === 'raw' && i.status !== 'done' && (!code || i.code === code); }), way = await connectionType();
        if (!wait.length) { toast('These are in your photo storage already.'); return; }
        if (state.up) { toast('Added to Uploads. They go after what is uploading now.', 5000); return; }
        if (way === 'none') { toast('Saved in Uploads. RAWs need the drive (or the card) and the internet at the same time: turn on mobile data, or connect the drive to your home Wi-Fi.', 8000); return; }
        await startUpload(wait, way, wait.reduce(function (a, i) { return a + i.size; }, 0));
        if (state.up) goToTab('queue');
    }

    // ═════════════════════════════════════════════════════════════
    //  DELIVER TO GALLERY (finished photos — untouched bytes)
    // ═════════════════════════════════════════════════════════════

    function renderGalleryUpload(d) {
        var s = d.session;
        view.innerHTML = '';
        var screen = el('<div class="screen"></div>');
        screen.appendChild(topbar('Upload to Gallery — ' + s.client_name));
        var wrap = el('<div class="wrap"></div>');
        screen.appendChild(wrap);

        var card = el(
            '<div class="card"><div class="card__title">Finished photos</div>' +
                '<p class="hint" style="margin-top:0;">For the final delivery gallery. Files upload <strong>exactly as exported — no compression</strong>, so export from Lightroom Mobile at full quality first. In the album they are named after the shoot code. Photos are saved to the queue the moment you pick them — nothing is lost if you leave this screen.</p>' +
                '<button class="btn btn--dark" id="btn-pick">' + ICONS.gallery + ' Pick finished photos</button>' +
                '<input type="file" id="gal-input" accept="image/jpeg,image/jpg,image/png,image/webp" multiple style="display:none;">' +
            '</div>'
        );
        wrap.appendChild(card);
        var host = el('<div></div>');
        wrap.appendChild(host);

        card.querySelector('#btn-pick').addEventListener('click', function () {
            card.querySelector('#gal-input').click();
        });
        card.querySelector('#gal-input').addEventListener('change', async function () {
            var files = Array.from(this.files || []);
            if (!files.length) return;

            var pickBtn = card.querySelector('#btn-pick');
            pickBtn.disabled = true;

            var existing = [];
            try { existing = await TwellerApi.galleryFilenames(s.tracking_code); } catch (e) {}

            var fresh = files.filter(function (f) { return existing.indexOf(f.name) === -1; });
            var skipped = files.length - fresh.length;
            var totalBytes = fresh.reduce(function (a, f) { return a + f.size; }, 0);

            // Queue immediately — the photos survive app restarts and navigation
            var task = fresh.length && startTask({ text: 'Adding to Uploads', client: s.client_name, of: fresh.length, code: s.tracking_code, type: 'gallery' });
            try { for (var i = 0; i < fresh.length; i++) {
                pickBtn.textContent = 'Saving to queue ' + (i + 1) + '/' + fresh.length + '…';
                task.at = i;
                paintNow();
                await qPut({
                    type: 'gallery',
                    code: s.tracking_code,
                    client: s.client_name,
                    filename: fresh[i].name,
                    blob: fresh[i],
                    size: fresh[i].size,
                    status: 'pending',
                    addedAt: Date.now()
                });
            } } catch (e) {
                toast('Only ' + i + ' of ' + fresh.length + ' were added. This phone may be out of space.', 7000);
                fresh = fresh.slice(0, i);
                totalBytes = fresh.reduce(function (a, f) { return a + f.size; }, 0);
            }
            if (task) endTask(task);
            pickBtn.disabled = false;
            pickBtn.innerHTML = ICONS.gallery + ' Pick more photos';
            refreshBadge();

            host.innerHTML = '';
            var sum = el(
                '<div class="card"><div class="card__title">Queued ✓</div>' +
                    '<div class="kv"><span class="kv__k">Photos queued</span><span class="kv__v">' + fresh.length +
                        (skipped ? ' <span style="color:var(--ink-3); font-weight:600;">(' + skipped + ' already delivered)</span>' : '') + '</span></div>' +
                    '<div class="kv"><span class="kv__k">Exact upload size</span><span class="kv__v kv__v--big">' + fmtMB(totalBytes) + '</span></div>' +
                '</div>'
            );
            if (fresh.length) {
                var goBtn = el('<button class="btn">Go to Uploads — send ' + fresh.length + ' now</button>');
                goBtn.addEventListener('click', function () { renderRoot('queue'); });
                sum.appendChild(goBtn);
            } else if (skipped) {
                sum.appendChild(el('<p class="hint" style="margin-bottom:0;">All the photos you picked are already in the gallery.</p>'));
            }
            host.appendChild(sum);
        });

        view.appendChild(screen);
    }

    // ═════════════════════════════════════════════════════════════
    //  WHITE BACKGROUND SET (sell the whole shoot, deliver what's bought)
    // ═════════════════════════════════════════════════════════════

    function nPhotos(n) { return n + (n === 1 ? ' photo' : ' photos'); }

    function originalsLine(o) {
        if (!o || !o.previews) return 'Offer the full shoot for sale';
        if (o.verifying) return 'A bank receipt is waiting to be checked';
        if (o.waiting) return nPhotos(o.waiting) + ' sold, to edit and deliver';
        if (o.bought) return nPhotos(o.bought) + ' sold and in their album';
        return nPhotos(o.previews) + ' on offer, none sold yet';
    }

    /** Pick photos into the upload queue. type: 'preview' | 'original'. */
    function pickToQueue(btn, type, s) {
        var input = el('<input type="file" accept="image/jpeg,image/png,image/webp" multiple style="display:none;">');
        btn.after(input); // some phones ignore a picker that is not on the page
        input.addEventListener('change', async function () {
            var files = Array.from(input.files || []), label = btn.innerHTML, i = 0;
            if (!files.length) return;
            btn.disabled = true;
            try {
                for (; i < files.length; i++) {
                    btn.textContent = 'Preparing ' + (i + 1) + ' of ' + files.length + '…';
                    var blob = type === 'preview' ? await TwellerApi.resizeForProof(files[i]) : files[i];
                    await qPut({ type: type, code: s.tracking_code, client: s.client_name, filename: files[i].name, blob: blob, size: blob.size, status: 'pending', addedAt: Date.now() });
                }
                refreshBadge();
                renderRoot('queue');
            } catch (e) {
                btn.disabled = false;
                btn.innerHTML = label;
                refreshBadge();
                toast('Stopped after ' + nPhotos(i) + ': ' + e.message, 6000);
            }
        });
        input.click();
    }

    async function renderOriginals(d) {
        var s = d.session, code = s.tracking_code;
        view.innerHTML = '';
        var screen = el('<div class="screen"></div>');
        screen.appendChild(topbar('White background set'));
        var wrap = el('<div class="wrap"><div class="skeleton"></div></div>');
        screen.appendChild(wrap);
        view.appendChild(screen);

        var o;
        try { o = await TwellerApi.fetchOriginals(code); } catch (e) {
            if (!screen.isConnected) return;
            wrap.innerHTML = '';
            wrap.appendChild(el('<div class="card"><p class="empty">Could not load this set.<br>' + esc(/No route|HTTP 404/i.test(e.message) ? 'Your website needs the Tweller Bookings plugin 3.84.0 or later.' : e.message) + '</p></div>'));
            var again = el('<button class="btn btn--ghost">Try again</button>');
            again.addEventListener('click', function () { renderOriginals(d); });
            wrap.appendChild(again);
            return;
        }
        if (!screen.isConnected) return;
        var sum = o.summary;
        wrap.innerHTML = '';
        function reload() { if (screen.isConnected) renderOriginals(d); }
        // One request behind a button, with its own failure message.
        function act(btn, busy, fn, done) {
            btn.addEventListener('click', async function () {
                var label = btn.innerHTML, go = await fn();
                if (!go) return;
                btn.disabled = true;
                btn.textContent = busy;
                try { await go(); toast(done); reload(); }
                catch (e) { btn.disabled = false; btn.innerHTML = label; toast(e.message, 6000); }
            });
        }

        wrap.appendChild(el('<div class="og-head"><h2>' + esc(s.client_name) + '</h2><p>' + esc(originalsLine(sum)) + (sum.paid ? ' · ' + esc(money(sum.paid)) + ' received' : '') + '</p></div>'));

        // Orders: receipts to check first
        o.orders.forEach(function (x) {
            if (x.status === 'paid') return;
            var checking = x.status === 'verifying';
            var c = el(
                '<div class="card' + (checking ? ' card--warn' : '') + '"><div class="card__title">' + (checking ? 'Receipt to check' : 'Chosen, not paid yet') + '</div>' +
                    '<div class="kv"><span class="kv__k">' + esc((x.all ? 'Full set, ' : '') + nPhotos(x.count)) + '</span><span class="kv__v kv__v--big">' + esc(money(x.amount)) + '</span></div>' +
                    (x.receipt_url ? '<div class="kv"><span class="kv__k">Bank receipt</span><span class="kv__v"><a href="' + esc(x.receipt_url) + '" target="_blank">Open ↗</a></span></div>' : '') +
                    '<div class="btn-row"><button class="btn btn--dark">' + (checking ? 'Approve' : 'Mark paid') + '</button><button class="btn btn--ghost">' + (checking ? 'Turn down' : 'Cancel') + '</button></div>' +
                '</div>'
            );
            var b = c.querySelectorAll('.btn');
            act(b[0], 'Saving…', async function () {
                return confirm('Confirm you have received ' + money(x.amount) + '? The client is emailed a thank you.') && function () { return TwellerApi.setOriginalsOrder(code, x.ref, 'paid'); };
            }, 'Paid. Pull the photos into Lightroom to edit.');
            act(b[1], 'Saving…', async function () {
                return confirm(checking ? 'Turn this receipt down? The client is emailed to check it.' : 'Cancel this order?') && function () { return TwellerApi.setOriginalsOrder(code, x.ref, 'reject'); };
            }, checking ? 'Turned down.' : 'Cancelled.');
            wrap.appendChild(c);
        });

        // Bought: edit and deliver
        if (sum.bought) {
            var deliver = el(
                '<div class="card"><div class="card__title">Sold</div>' +
                    '<div class="kv"><span class="kv__k">Bought</span><span class="kv__v">' + sum.bought + '</span></div>' +
                    '<div class="kv"><span class="kv__k">In their album</span><span class="kv__v">' + sum.delivered + '</span></div>' +
                    (sum.waiting ? '<p class="hint">In Lightroom: Library › Plug-in Extras › Get Purchased Originals. Export from there, or upload the finished photos here.</p>' : '') +
                '</div>'
            );
            if (sum.waiting) {
                var up = el('<button class="btn btn--dark">Upload finished originals</button>');
                up.addEventListener('click', function () { pickToQueue(up, 'original', s); });
                deliver.appendChild(up);
            }
            if (sum.delivered) {
                var rd = el('<button class="btn btn--ghost">Email client: originals are ready</button>');
                act(rd, 'Sending…', async function () {
                    return confirm('Email ' + s.client_name + ' that ' + nPhotos(sum.delivered) + (sum.delivered === 1 ? ' is' : ' are') + ' in their album?') && function () { return TwellerApi.sendOriginalsReady(code); };
                }, 'Client emailed.');
                deliver.appendChild(rd);
            }
            wrap.appendChild(deliver);
        }

        // Offer it
        if (sum.previews > sum.bought) {
            var offer = el('<div class="card"><div class="card__title">Offer it to the client</div>' +
                (o.live ? '<p class="hint">' + (o.offer_sent ? 'Emailed ' + esc(fmtStamp(o.offer_sent)) + '.' : 'It already shows in their album. Send a message to point them to it.') + '</p>'
                        : '<p class="hint">Their album is not live yet. The set appears inside it once you deliver the album.</p>') + '</div>');
            if (o.live) {
                var row = el('<div class="btn-row"><button class="btn btn--dark">Email the offer</button><button class="btn btn--wa">' + WA_ICON + 'WhatsApp</button></div>');
                var ob = row.querySelectorAll('.btn');
                act(ob[0], 'Sending…', async function () {
                    return confirm('Email ' + s.client_name + ' the offer' + (o.offer_sent ? ' again' : '') + '?') && function () { return TwellerApi.sendOriginalsOffer(code); };
                }, 'Offer emailed.');
                ob[1].addEventListener('click', function () {
                    var phone = o.phone;
                    if (!waNumber(phone)) { toast('No complete phone number on this booking.', 5000); return; }
                    var p = o.prices;
                    openWhatsApp(phone, 'Hey ' + String(s.client_name).split(' ')[0] + '! Your full set on white is ready to view. Pick any you love: ' +
                        money(p.each) + ' each, any ' + p.set_size + ' for ' + money(p.set_price) + ', or all of them for ' + money(p.all) + '.\n\n' + o.link);
                });
                offer.appendChild(row);
            }
            wrap.appendChild(offer);
        }

        // The previews
        var set = el('<div class="card"><div class="card__title"><span>Previews</span>' + (sum.previews ? '<span>' + sum.previews + '</span>' : '') + '</div>' +
            (sum.previews ? '' : '<p class="hint">Pick every photo from the shoot on its white background. They are made small on this phone, and the website adds the watermark along the bottom.</p>') + '</div>');
        var add = el('<button class="btn ' + (sum.previews ? 'btn--ghost' : 'btn--dark') + '">' + (sum.previews ? 'Add more previews' : 'Pick photos to offer') + '</button>');
        add.addEventListener('click', function () { pickToQueue(add, 'preview', s); });
        if (sum.previews) {
            var grid = el('<div class="og-grid"></div>');
            o.photos.forEach(function (p, i) {
                p.label = p.delivered ? 'In album' : (p.owned ? 'Sold' : '');
                var t = el('<button class="og-p" aria-label="Photo ' + (i + 1) + (p.label ? ', ' + p.label : '') + '"><img src="' + esc(p.thumb_url) + '" loading="lazy" alt="">' + (p.label ? '<span>' + p.label + '</span>' : '') + '</button>');
                t.addEventListener('click', function () { openViewer(o.photos, i); });
                grid.appendChild(t);
            });
            set.appendChild(grid);
        }
        set.appendChild(add);
        if (sum.previews > sum.bought) {
            var rm = el('<button class="btn btn--danger">Remove unsold previews</button>');
            act(rm, 'Removing…', async function () {
                return confirm('Remove the previews nobody has bought? The client will no longer see them.') && function () { return TwellerApi.removeOriginals(code, 'all'); };
            }, 'Removed.');
            set.appendChild(rm);
        }
        wrap.appendChild(set);
    }

    // ═════════════════════════════════════════════════════════════
    //  GALLERY MANAGER — view, cover, delete (before the client sees it)
    // ═════════════════════════════════════════════════════════════

    function sheet(title, buttons) {
        var veil = el('<div class="sheet-veil"></div>');
        var sh = el('<div class="sheet"><div class="sheet__grip"></div>' +
            (title ? '<div class="sheet__title">' + esc(title) + '</div>' : '') + '</div>');
        function close() { veil.remove(); sh.remove(); }
        veil.addEventListener('click', close);
        buttons.forEach(function (b) {
            var btn = el('<button class="btn ' + (b.cls || 'btn--ghost') + '">' + b.label + '</button>');
            btn.addEventListener('click', function () { if (!b.keep) close(); if (b.fn) b.fn(); });
            sh.appendChild(btn);
        });
        document.body.appendChild(veil);
        document.body.appendChild(sh);
    }

    // ═════════════════════════════════════════════════════════════
    //  POST OR SAVE — pick gallery photos, share to social or save
    // ═════════════════════════════════════════════════════════════
    //
    // Every client chose at booking how their photos may be shared: none,
    // up to 5, or as many as we like. The server owns that rule and keeps
    // count of what was posted, so "up to 5" holds across every visit here.

    function capPlugin(name) {
        return window.Capacitor && window.Capacitor.Plugins ? window.Capacitor.Plugins[name] : null;
    }

    function isNativeApp() {
        return !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
    }

    function safeName(s) {
        return String(s || 'Client').replace(/[^A-Za-z0-9 _-]/g, '').trim() || 'Client';
    }

    async function renderSocialPicks(code, clientName) {
        var myScreen = currentScreen();
        view.innerHTML = '';
        view.appendChild(topbar('Post or save — ' + clientName));
        view.appendChild(el('<div class="wrap"><div class="skeleton" style="height:240px;"></div></div>'));

        var g;
        try {
            g = await TwellerApi.fetchGallery(code);
        } catch (e) {
            if (currentScreen() !== myScreen) return;
            view.innerHTML = '';
            view.appendChild(topbar('Post or save — ' + clientName));
            view.appendChild(el('<div class="wrap"><div class="card"><p class="empty">Could not load the gallery.<br>' + esc(e.message) + '</p></div></div>'));
            return;
        }
        if (currentScreen() !== myScreen) return;
        paintSocialPicks(code, clientName, g);
    }

    function paintSocialPicks(code, clientName, g) {
        var photos = g.photos || [];
        var social = g.social || { limit: null, remaining: null, posted: [], label: '' };
        var postedSet = {};
        (social.posted || []).forEach(function (id) { postedSet[id] = true; });
        var selected = {};   // id -> photo, in tap order
        var order = [];

        var screen = el('<div class="screen"></div>');
        screen.appendChild(topbar('Post or save — ' + clientName));
        var wrap = el('<div class="wrap"></div>');
        screen.appendChild(wrap);

        // ── The client's sharing choice, up front ──
        var tone = social.limit === 0 ? 'pill--red' : (social.limit === null ? 'pill--green' : 'pill--gold');
        var rule = el('<div class="card"></div>');
        rule.appendChild(el('<span class="pill ' + tone + '"><span class="pill__dot"></span>' + esc(social.label || 'Sharing choice not recorded') + '</span>'));
        if (social.limit === 0) {
            rule.appendChild(el('<p class="hint">This client asked for privacy — sharing to social is off. You can still save photos to the phone.</p>'));
        } else if (social.limit !== null) {
            rule.appendChild(el('<p class="hint">' + (social.posted || []).length + ' of ' + social.limit + ' already posted · <strong>' + social.remaining + ' left</strong>. Re-sharing a photo you already posted doesn\'t count again.</p>'));
        } else if ((social.posted || []).length) {
            rule.appendChild(el('<p class="hint">' + social.posted.length + ' posted so far.</p>'));
        }
        if (g.session_type) rule.appendChild(el('<p class="hint" style="margin-bottom:0;">' + esc(g.session_type) + '</p>'));
        wrap.appendChild(rule);

        // ── Grid ──
        var gridCard = el(
            '<div class="card"><div class="card__title"><span>Tap to pick (' + photos.length + ')</span>' +
            '<button class="link" id="sp-clear">Clear</button></div><div class="gal-grid gal-grid--select"></div></div>'
        );
        var grid = gridCard.querySelector('.gal-grid');
        photos.forEach(function (p) {
            var t = el(
                '<div class="gal-thumb' + (postedSet[p.id] ? ' gal-thumb--posted' : '') + '">' +
                    '<img src="' + esc(p.thumb_url) + '" loading="lazy" alt="">' +
                    '<span class="gal-thumb__check">✓</span>' +
                '</div>'
            );
            t.addEventListener('click', function () {
                if (selected[p.id]) {
                    delete selected[p.id];
                    order = order.filter(function (x) { return x !== p.id; });
                    t.classList.remove('gal-thumb--selected');
                } else {
                    selected[p.id] = p;
                    order.push(p.id);
                    t.classList.add('gal-thumb--selected');
                }
                refresh();
            });
            p._el = t;
            grid.appendChild(t);
        });
        if (!photos.length) gridCard.appendChild(el('<p class="empty">Nothing in the gallery yet.</p>'));
        gridCard.querySelector('#sp-clear').addEventListener('click', function () {
            selected = {}; order = [];
            photos.forEach(function (p) { p._el.classList.remove('gal-thumb--selected'); });
            refresh();
        });
        wrap.appendChild(gridCard);

        // ── Action bar ──
        var bar = el(
            '<div class="sp-bar">' +
                '<div class="sp-bar__note" id="sp-note">Pick photos to share or save.</div>' +
                '<div class="btn-row">' +
                    '<button class="btn btn--dark" id="sp-share">Share</button>' +
                    '<button class="btn btn--ghost" id="sp-save">Save to phone</button>' +
                '</div>' +
            '</div>'
        );
        var shareBtn = bar.querySelector('#sp-share');
        var saveBtn = bar.querySelector('#sp-save');
        var note = bar.querySelector('#sp-note');
        screen.appendChild(bar);

        function picks() { return order.map(function (id) { return selected[id]; }); }
        function newOnes() { return order.filter(function (id) { return !postedSet[id]; }); }

        function refresh() {
            var n = order.length;
            var fresh = newOnes().length;
            saveBtn.disabled = !n;
            saveBtn.textContent = n ? 'Save ' + n + ' to phone' : 'Save to phone';

            var blocked = '';
            if (social.limit === 0) blocked = 'Client asked not to be posted.';
            else if (social.limit !== null && fresh > social.remaining) {
                blocked = 'Only ' + social.remaining + ' more can be posted for this client — unpick ' + (fresh - social.remaining) + '.';
            }
            shareBtn.disabled = !n || !!blocked;
            shareBtn.textContent = n ? 'Share ' + n : 'Share';
            note.textContent = blocked || (n ? n + ' picked' + (n > 10 ? ' · Instagram takes up to 10 per post' : '') : 'Pick photos to share or save.');
            note.classList.toggle('sp-bar__note--warn', !!blocked);
        }
        refresh();

        shareBtn.addEventListener('click', async function () {
            var list = picks();
            if (!list.length) return;
            shareBtn.disabled = true;
            try {
                var shared = await shareGalleryPhotos(list, clientName, function (i, total) {
                    note.textContent = 'Preparing ' + i + ' of ' + total + '…';
                });
                if (!shared) { refresh(); return; }   // closed the share sheet
                var fresh = newOnes();
                if (fresh.length) {
                    var res = await TwellerApi.markPosted(code, fresh);
                    social = res.social || social;
                    (social.posted || []).forEach(function (id) { postedSet[id] = true; });
                }
                toast('Shared ✓');
                renderSocialPicks(code, clientName);
            } catch (e) {
                toast('Could not share: ' + e.message, 5000);
                refresh();
            }
        });

        saveBtn.addEventListener('click', async function () {
            var list = picks();
            if (!list.length) return;
            saveBtn.disabled = true;
            try {
                var where = await saveGalleryPhotos(list, clientName, function (i, total) {
                    note.textContent = 'Saving ' + i + ' of ' + total + '…';
                });
                toast('Saved ' + list.length + ' photo' + (list.length === 1 ? '' : 's') + (where ? ' to ' + where : '') + ' ✓', 4500);
            } catch (e) {
                toast('Could not save: ' + e.message, 5000);
            }
            refresh();
        });

        view.innerHTML = '';
        view.appendChild(screen);
    }

    // Android's downloadFile ignores `recursive` and fails when the folder is
    // missing, so make it first. mkdir rejects when it is already there.
    async function makeFolder(FS, path, directory) {
        try { await FS.mkdir({ path: path, directory: directory, recursive: true }); } catch (e) {}
    }

    /**
     * Hand full-quality photos to the phone's share sheet (Instagram,
     * Facebook, WhatsApp…). Resolves true when shared, false when the sheet
     * was dismissed — only a real share counts against the client's limit.
     */
    async function shareGalleryPhotos(list, clientName, onProgress) {
        var FS = capPlugin('Filesystem'), Share = capPlugin('Share');
        if (isNativeApp() && FS && Share) {
            var uris = [];
            await makeFolder(FS, 'share', 'CACHE');
            for (var i = 0; i < list.length; i++) {
                onProgress(i + 1, list.length);
                var path = 'share/' + list[i].filename;
                await FS.downloadFile({ url: list[i].url, path: path, directory: 'CACHE' });
                uris.push((await FS.getUri({ path: path, directory: 'CACHE' })).uri);
            }
            try {
                await Share.share({ files: uris, dialogTitle: 'Post ' + clientName + '\'s photos' });
                return true;
            } catch (e) {
                if (/cancel/i.test(String(e && e.message))) return false;
                throw e;
            }
        }

        // Browser build: Web Share with files where the browser has it.
        if (navigator.canShare && window.File) {
            var files = [];
            for (var j = 0; j < list.length; j++) {
                onProgress(j + 1, list.length);
                var blob = await (await fetch(list[j].url)).blob();
                files.push(new File([blob], list[j].filename, { type: blob.type || 'image/jpeg' }));
            }
            if (navigator.canShare({ files: files })) {
                try { await navigator.share({ files: files }); return true; }
                catch (e) { if (e && e.name === 'AbortError') return false; throw e; }
            }
        }
        throw new Error('sharing photos needs the installed app');
    }

    /**
     * Save full-quality photos to the phone: Pictures/Tweller Studios/<client>
     * so they show in the Gallery / Google Photos. Falls back to Documents if
     * this Android version won't let the app write to Pictures.
     */
    async function saveGalleryPhotos(list, clientName, onProgress) {
        var FS = capPlugin('Filesystem');
        if (isNativeApp() && FS) {
            try { await FS.requestPermissions(); } catch (e) {}
            var folder = 'Tweller Studios/' + safeName(clientName);
            var targets = [
                { directory: 'EXTERNAL_STORAGE', prefix: 'Pictures/' + folder, label: 'Pictures/' + folder },
                { directory: 'DOCUMENTS', prefix: folder, label: 'Documents/' + folder }
            ];
            // The phone refused the file, as opposed to the internet dropping.
            var refused = function (e) { return /ENOENT|EACCES|EPERM|EEXIST|permission|denied/i.test(String(e && e.message)); };
            for (var t = 0; t < targets.length; t++) {
                var to = targets[t];
                var put = function (photo, name) {
                    return FS.downloadFile({ url: photo.url, path: to.prefix + '/' + name, directory: to.directory });
                };
                try {
                    await makeFolder(FS, to.prefix, to.directory);
                    for (var i = 0; i < list.length; i++) {
                        onProgress(i + 1, list.length);
                        try { await put(list[i], list[i].filename); }
                        catch (e) {
                            // A copy left by an earlier install can't be replaced: save beside it.
                            if (!refused(e)) throw e;
                            await put(list[i], list[i].filename.replace(/(\.\w+)?$/, '-' + Date.now() + '$1'));
                        }
                    }
                    return to.label;
                } catch (e) {
                    if (/ENOSPC/.test(String(e && e.message))) throw new Error('your phone is out of space.');
                    if (!refused(e)) throw new Error('the download was interrupted. Check your internet and try again.');
                    if (t === targets.length - 1) throw new Error('your phone would not let the app save photos. Try Share instead.');
                }
            }
        }

        // Browser build: one download per photo.
        for (var k = 0; k < list.length; k++) {
            onProgress(k + 1, list.length);
            var a = document.createElement('a');
            a.href = list[k].url;
            a.download = list[k].filename;
            a.target = '_blank';
            document.body.appendChild(a);
            a.click();
            a.remove();
            await new Promise(function (r) { setTimeout(r, 350); });
        }
        return '';
    }

    async function renderGalleryManage(code, clientName) {
        var myScreen = currentScreen();
        view.innerHTML = '';
        view.appendChild(topbar('Gallery — ' + clientName));
        view.appendChild(el('<div class="wrap"><div class="skeleton" style="height:180px;"></div><div class="skeleton"></div></div>'));

        var g;
        try {
            g = await TwellerApi.fetchGallery(code);
        } catch (e) {
            if (currentScreen() !== myScreen) return;
            view.innerHTML = '';
            view.appendChild(topbar('Gallery — ' + clientName));
            view.appendChild(el('<div class="wrap"><div class="card"><p class="empty">Could not load the gallery.<br>' + esc(e.message) + '</p></div></div>'));
            return;
        }
        if (currentScreen() !== myScreen) return;
        paintGalleryManage(code, clientName, g);
    }

    function paintGalleryManage(code, clientName, g) {
        var photos = g.photos || [];
        var screen = el('<div class="screen"></div>');
        screen.appendChild(topbar('Gallery — ' + clientName));
        var wrap = el('<div class="wrap"></div>');
        screen.appendChild(wrap);

        // ── Cover editor ──
        var coverCard = el('<div class="card"><div class="card__title">Cover photo</div></div>');
        if (g.cover && g.cover.url) {
            coverCard.appendChild(el('<p class="hint" style="margin-top:0;">Tap the photo where the focus should sit — that point stays visible however the cover is cropped.</p>'));
            var ed = el(
                '<div class="cover-editor">' +
                    '<img src="' + esc(g.cover.url) + '" alt="">' +
                    '<div class="cover-editor__dot" style="left:' + (g.cover.pos_x || 50) + '%; top:' + (g.cover.pos_y || 50) + '%;"></div>' +
                '</div>'
            );
            var pos = { x: g.cover.pos_x || 50, y: g.cover.pos_y || 50 };
            var saveBtn = el('<button class="btn btn--sm" style="margin-top:10px; display:none;">Save focus point</button>');
            ed.addEventListener('click', function (e) {
                var r = ed.getBoundingClientRect();
                pos.x = Math.round(((e.clientX - r.left) / r.width) * 1000) / 10;
                pos.y = Math.round(((e.clientY - r.top) / r.height) * 1000) / 10;
                var dot = ed.querySelector('.cover-editor__dot');
                dot.style.left = pos.x + '%';
                dot.style.top = pos.y + '%';
                saveBtn.style.display = '';
            });
            saveBtn.addEventListener('click', async function () {
                saveBtn.disabled = true;
                saveBtn.textContent = 'Saving…';
                try {
                    await TwellerApi.setGalleryCover(code, g.cover.photo_id, pos.x, pos.y);
                    saveBtn.textContent = '✓ Saved';
                    setTimeout(function () { saveBtn.style.display = 'none'; saveBtn.disabled = false; saveBtn.textContent = 'Save focus point'; }, 1200);
                } catch (e) {
                    saveBtn.disabled = false;
                    saveBtn.textContent = 'Save focus point';
                    toast('Could not save: ' + e.message, 5000);
                }
            });
            coverCard.appendChild(ed);
            coverCard.appendChild(saveBtn);
        } else {
            coverCard.appendChild(el('<p class="empty" style="padding:10px 0;">No photos yet — the first upload becomes the cover.</p>'));
        }
        wrap.appendChild(coverCard);

        // ── Photo grid ──
        var selMode = false;
        var selected = {};
        var gridCard = el(
            '<div class="card"><div class="card__title"><span>Photos (' + photos.length + ')</span>' +
            '<button class="link" id="sel-toggle">Select</button></div><div class="gal-grid"></div></div>'
        );
        var grid = gridCard.querySelector('.gal-grid');
        var delBar = el('<button class="btn btn--danger" style="display:none;">Delete selected</button>');

        function refreshDelBar() {
            var n = Object.keys(selected).length;
            delBar.style.display = (selMode && n) ? '' : 'none';
            delBar.textContent = 'Delete ' + n + ' selected photo' + (n === 1 ? '' : 's');
        }

        photos.forEach(function (p) {
            var isCover = g.cover && g.cover.photo_id === p.id;
            var t = el(
                '<div class="gal-thumb' + (isCover ? ' gal-thumb--cover' : '') + '">' +
                    '<img src="' + esc(p.thumb_url) + '" loading="lazy" alt="">' +
                    '<span class="gal-thumb__check">✓</span>' +
                '</div>'
            );
            t.addEventListener('click', function () {
                if (selMode) {
                    if (selected[p.id]) { delete selected[p.id]; t.classList.remove('gal-thumb--selected'); }
                    else { selected[p.id] = p; t.classList.add('gal-thumb--selected'); }
                    refreshDelBar();
                    return;
                }
                sheet(p.filename, [
                    { label: 'Set as cover photo', cls: '', fn: async function () {
                        try {
                            await TwellerApi.setGalleryCover(code, p.id);
                            toast('Cover updated.');
                            renderGalleryManage(code, clientName);
                        } catch (e) { toast('Could not set cover: ' + e.message, 5000); }
                    } },
                    { label: 'Delete this photo', cls: 'btn--danger', fn: async function () {
                        if (!confirm('Delete ' + p.filename + ' from the gallery?')) return;
                        try {
                            await TwellerApi.deleteGalleryPhotos(code, [p.id]);
                            toast('Photo deleted.');
                            renderGalleryManage(code, clientName);
                        } catch (e) { toast('Could not delete: ' + e.message, 5000); }
                    } },
                    { label: 'Cancel', cls: 'btn--ghost', fn: null }
                ]);
            });
            grid.appendChild(t);
        });

        gridCard.querySelector('#sel-toggle').addEventListener('click', function () {
            selMode = !selMode;
            selected = {};
            this.textContent = selMode ? 'Done' : 'Select';
            grid.querySelectorAll('.gal-thumb').forEach(function (x) { x.classList.remove('gal-thumb--selected'); });
            grid.classList.toggle('gal-grid--select', selMode);
            refreshDelBar();
        });

        delBar.addEventListener('click', async function () {
            var ids = Object.keys(selected);
            if (!ids.length) return;
            if (!confirm('Delete ' + ids.length + ' photo' + (ids.length === 1 ? '' : 's') + ' from the gallery? This cannot be undone.')) return;
            delBar.disabled = true;
            delBar.textContent = 'Deleting…';
            try {
                await TwellerApi.deleteGalleryPhotos(code, ids);
                toast(ids.length + ' deleted.');
                renderGalleryManage(code, clientName);
            } catch (e) {
                delBar.disabled = false;
                toast('Could not delete: ' + e.message, 5000);
            }
        });

        if (!photos.length) {
            gridCard.appendChild(el('<p class="empty">Nothing in the gallery yet.</p>'));
        }
        wrap.appendChild(gridCard);
        wrap.appendChild(delBar);

        view.innerHTML = '';
        view.appendChild(screen);
    }

    // ═════════════════════════════════════════════════════════════
    //  SEND ALBUM TO PRINT LAB
    // ═════════════════════════════════════════════════════════════

    async function renderSendToLab(d) {
        var s = d.session;
        var myScreen = currentScreen();

        view.innerHTML = '';
        view.appendChild(topbar('Send to print lab'));
        view.appendChild(el('<div class="wrap"><div class="skeleton"></div><div class="skeleton"></div></div>'));

        var opts;
        try {
            opts = await TwellerApi.fetchStudioPrintOptions();
        } catch (e) {
            if (currentScreen() !== myScreen) return;
            view.innerHTML = '';
            view.appendChild(topbar('Send to print lab'));
            view.appendChild(el('<div class="wrap"><div class="card"><p class="empty">Could not load print options.<br>' + esc(e.message) + '</p></div></div>'));
            return;
        }
        if (currentScreen() !== myScreen) return;

        var photoCount = (d.gallery && d.gallery.photo_count) || 0;
        var screen = el('<div class="screen"></div>');
        screen.appendChild(topbar('Send to print lab'));
        var wrap = el('<div class="wrap"></div>');
        screen.appendChild(wrap);

        var prodOptions = (opts.products || []).map(function (p) {
            return '<option value="' + esc(p.id) + '" data-price="' + (p.price || 0) + '">' +
                esc(p.name) + ' — ' + money(p.price || 0) + '</option>';
        }).join('');
        if (!prodOptions) prodOptions = '<option value="">No active products</option>';

        var provOptions = '<option value="">Don\u2019t send yet — just create the order</option>' +
            (opts.providers || []).map(function (pv) {
                return '<option value="' + esc(pv.id) + '"' + (pv.default ? ' selected' : '') + '>' + esc(pv.name) + '</option>';
            }).join('');

        var meetOptions = (opts.meetup_points || []).map(function (m) {
            return '<option value="' + esc(m) + '">' + esc(m) + '</option>';
        }).join('');

        var card = el(
            '<div class="card">' +
                '<div class="card__title">' + esc(s.client_name) + ' · ' + photoCount + ' photo' + (photoCount === 1 ? '' : 's') + '</div>' +
                '<p class="hint" style="margin-top:0;">Creates a real print order for this album, priced from your catalog and linked to the client\u2019s portal.</p>' +
                '<div class="field"><label>Size / product</label><select id="lab-product">' + prodOptions + '</select></div>' +
                '<div class="field"><label>Copies of each photo</label><input type="number" id="lab-qty" min="1" max="50" value="1"></div>' +
                '<div class="field"><label>How it reaches the client</label><select id="lab-fulfil">' +
                    '<option value="meetup">Meet-up (free)</option>' +
                    '<option value="delivery">Delivery — ' + money(opts.delivery_fee || 0) + '</option>' +
                '</select></div>' +
                '<div class="field" id="lab-meet-wrap"><label>Meet-up point</label><select id="lab-meet">' + meetOptions + '</select></div>' +
                '<div class="field"><label>Print lab</label><select id="lab-provider">' + provOptions + '</select></div>' +
                '<div class="field"><label>Note for the lab (optional)</label><textarea id="lab-notes" rows="2"></textarea></div>' +
                '<label class="toggle"><input type="checkbox" id="lab-notify"><span>Email the client their order confirmation</span></label>' +
                '<div class="kv" style="margin-top:10px;"><span class="kv__k">Estimated total</span><span class="kv__v kv__v--big" id="lab-total">—</span></div>' +
                '<button class="btn" id="lab-send">Create print order</button>' +
            '</div>'
        );
        wrap.appendChild(card);

        var prodEl = card.querySelector('#lab-product');
        var qtyEl = card.querySelector('#lab-qty');
        var fulfilEl = card.querySelector('#lab-fulfil');
        var meetWrap = card.querySelector('#lab-meet-wrap');
        var totalEl = card.querySelector('#lab-total');

        // Mirrors the server's arithmetic so the number shown here is the
        // number the order is actually created with.
        function recalc() {
            var opt = prodEl.options[prodEl.selectedIndex];
            var unit = opt ? parseFloat(opt.getAttribute('data-price') || 0) : 0;
            var qty = Math.max(1, Math.min(50, parseInt(qtyEl.value, 10) || 1));
            var total = unit * qty * photoCount;
            if (fulfilEl.value === 'delivery') total += parseFloat(opts.delivery_fee || 0);
            totalEl.textContent = money(total);
            meetWrap.style.display = fulfilEl.value === 'delivery' ? 'none' : '';
        }
        prodEl.addEventListener('change', recalc);
        qtyEl.addEventListener('input', recalc);
        fulfilEl.addEventListener('change', recalc);
        recalc();

        card.querySelector('#lab-send').addEventListener('click', async function () {
            var btn = this;
            if (!photoCount) { toast('This album has no photos yet.'); return; }
            if (!prodEl.value) { toast('Pick a product first.'); return; }
            if (!confirm('Create a print order for ' + photoCount + ' photo' + (photoCount === 1 ? '' : 's') +
                         ' at ' + totalEl.textContent + '?')) return;

            btn.disabled = true;
            btn.textContent = 'Creating\u2026';
            try {
                var res = await TwellerApi.sendSessionToPrintLab({
                    session_code: s.tracking_code,
                    product_id: prodEl.value,
                    qty: qtyEl.value || 1,
                    fulfilment: fulfilEl.value,
                    meetup_location: fulfilEl.value === 'meetup' ? card.querySelector('#lab-meet').value : '',
                    provider_id: card.querySelector('#lab-provider').value,
                    notes: card.querySelector('#lab-notes').value,
                    notify_customer: card.querySelector('#lab-notify').checked ? '1' : ''
                });
                // The order being created is only half the story. The server
                // reports what actually happened with the lab — assignment is
                // instant, but the files may still be building, the package
                // email may have failed, or no lab was picked at all. A bare
                // "created" here is what hid a 116-photo hand-off that never
                // reached a provider.
                var ref = res.order_ref || '';
                var state = res.provider_state || '';
                var lab = res.provider_name || '';
                var note = res.provider_note || '';

                if (state === 'sent') {
                    toast('Print order ' + ref + ' created and sent to ' + lab + '.', 5000);
                    refreshPrintsBadge();
                    renderRoot('prints');
                    return;
                }

                // Anything other than a clean send stays on screen until the
                // studio has actually read it.
                btn.disabled = false;
                btn.textContent = 'Create print order';

                var tone = (state === 'assigned_building' || state === 'unassigned') ? 'gold' : 'red';
                var headline;
                if (state === 'assigned_building') {
                    headline = 'Order ' + ref + ' created and assigned to ' + lab + ' — files still building';
                } else if (state === 'unassigned') {
                    headline = 'Order ' + ref + ' created — no print lab chosen';
                } else if (state === 'assigned_build_failed') {
                    headline = 'Order ' + ref + ' assigned to ' + lab + ', but the print files failed';
                } else if (state === 'assigned_send_failed') {
                    headline = 'Order ' + ref + ' assigned to ' + lab + ', but the email to them failed';
                } else {
                    headline = 'Order ' + ref + ' created — the hand-off did not complete';
                }

                var old = card.querySelector('.lab-result');
                if (old && old.parentNode) old.parentNode.removeChild(old);

                var msg = el(
                    '<div class="lab-result" style="margin-top:14px; padding:12px 14px; border-radius:12px; ' +
                    (tone === 'gold'
                        ? 'background:var(--gold-soft); color:var(--gold-deep);'
                        : 'background:var(--red-soft); color:var(--red);') + '">' +
                    '<div style="font-weight:700; margin-bottom:4px;">' + esc(headline) + '</div>' +
                    '<div style="font-size:13px; line-height:1.6;">' + esc(note) + '</div>' +
                    '</div>'
                );
                var openBtn = el('<button class="btn btn--ghost btn--sm" style="margin-top:10px;">Open the Print Store</button>');
                openBtn.addEventListener('click', function () {
                    refreshPrintsBadge();
                    renderRoot('prints');
                });
                msg.appendChild(openBtn);
                card.appendChild(msg);

                refreshPrintsBadge();
            } catch (e) {
                btn.disabled = false;
                btn.textContent = 'Create print order';
                toast('Could not create: ' + e.message, 6000);
            }
        });

        view.innerHTML = '';
        view.appendChild(screen);
    }

    // ═════════════════════════════════════════════════════════════
    //  NEW BOOKING
    // ═════════════════════════════════════════════════════════════

    function renderNewBooking() {
        var ov = state.overview || (TwellerApi.cachedOverview() || {}).data || {};
        var packages = ov.packages || [], types = ov.session_types || [];

        view.innerHTML = '';
        var screen = el('<div class="screen"></div>');
        screen.appendChild(topbar('New booking'));
        var wrap = el('<div class="wrap"></div>');
        screen.appendChild(wrap);

        var pkgOptions = packages.length
            ? packages.map(function (p) {
                return '<option value="' + esc(p.key) + '" data-price="' + (p.price || 0) + '">' +
                    esc(p.name) + (p.price ? ' — TT$' + p.price : '') + '</option>';
              }).join('')
            : '<option value="mini">Mini</option><option value="family">Family</option><option value="portrait">Portrait</option>';

        var form = el(
            '<div class="card">' +
                '<div class="field"><label>Client name *</label><input type="text" id="nb-name" autocomplete="name"></div>' +
                '<div class="field"><label>Email</label><input type="email" id="nb-email" autocomplete="email"></div>' +
                '<div class="field"><label>Phone</label><input type="tel" id="nb-phone" autocomplete="tel"></div>' +
                (types.length ? '<div class="field"><label for="nb-type">Session type</label><select id="nb-type"><option value="">Choose…</option>' + types.map(function (t) {
                    return '<option value="' + esc(t.key) + '">' + esc(t.name) + '</option>';
                }).join('') + '</select></div>' : '') +
                '<div class="field"><label>Package</label><select id="nb-pkg">' + pkgOptions + '</select></div>' +
                '<div class="field"><label>Date *</label><input type="date" id="nb-date" value="' + new Date().toISOString().slice(0, 10) + '"></div>' +
                '<div class="field"><label>Time</label><input type="time" id="nb-time"></div>' +
                '<div class="field"><label>Location</label><input type="text" id="nb-loc"></div>' +
                '<div class="field"><label>People</label><input type="number" id="nb-members" min="1" value="1"></div>' +
                '<div class="field"><label>Total (TT$)</label><input type="number" id="nb-total" min="0" step="0.01" value="0"></div>' +
                '<div class="field"><label>Deposit received (TT$)</label><input type="number" id="nb-deposit" min="0" step="0.01" value="0"></div>' +
                '<div class="field"><label>Payment status</label><select id="nb-pay">' +
                    '<option value="pending">Unpaid</option><option value="deposit">Deposit paid</option><option value="paid">Paid in full</option>' +
                '</select></div>' +
                '<div class="field"><label>Notes</label><textarea id="nb-notes" placeholder="Anything worth remembering"></textarea></div>' +
                '<label class="toggle"><input type="checkbox" id="nb-email-toggle" checked><span>Send the client the welcome email (with payment details + calendar hold)</span></label>' +
                '<button class="btn" id="nb-save">Create booking</button>' +
            '</div>'
        );

        // Auto-fill total from the chosen package
        form.querySelector('#nb-pkg').addEventListener('change', function () {
            var opt = this.options[this.selectedIndex];
            var price = parseFloat(opt.getAttribute('data-price') || 0);
            if (price > 0) form.querySelector('#nb-total').value = price;
        });
        var firstOpt = form.querySelector('#nb-pkg').options[0];
        if (firstOpt && parseFloat(firstOpt.getAttribute('data-price') || 0) > 0) {
            form.querySelector('#nb-total').value = parseFloat(firstOpt.getAttribute('data-price'));
        }

        form.querySelector('#nb-save').addEventListener('click', async function () {
            var btn = this;
            var name = form.querySelector('#nb-name').value.trim();
            if (!name) { toast('Client name is required.'); return; }

            btn.disabled = true;
            btn.textContent = 'Creating…';
            try {
                var res = await TwellerApi.createSession({
                    client_name: name,
                    client_email: form.querySelector('#nb-email').value.trim(),
                    client_phone: form.querySelector('#nb-phone').value.trim(),
                    session_type: types.length ? form.querySelector('#nb-type').value : '',
                    package_type: form.querySelector('#nb-pkg').value,
                    session_date: form.querySelector('#nb-date').value,
                    session_time: form.querySelector('#nb-time').value,
                    location: form.querySelector('#nb-loc').value.trim(),
                    members_count: form.querySelector('#nb-members').value || 1,
                    total_amount: form.querySelector('#nb-total').value || 0,
                    deposit_amount: form.querySelector('#nb-deposit').value || 0,
                    payment_status: form.querySelector('#nb-pay').value,
                    notes: form.querySelector('#nb-notes').value.trim(),
                    send_email: form.querySelector('#nb-email-toggle').checked ? '1' : ''
                });
                toast(res.existing ? 'That client already has a session on that date — opening it.' : 'Booking created for ' + name + '.');
                TwellerApi.fetchSessions({ range: 'all' }).catch(function () {});
                TwellerApi.fetchOverview().catch(function () {});
                openSession(res.tracking_code);
            } catch (e) {
                btn.disabled = false;
                btn.textContent = 'Create booking';
                toast('Could not create: ' + e.message, 5000);
            }
        });

        wrap.appendChild(form);
        view.appendChild(screen);
    }

    // ═════════════════════════════════════════════════════════════
    //  PRINT ORDERS
    // ═════════════════════════════════════════════════════════════

    // The order's life in the order it actually happens.
    var ORDER_LADDER = ['new', 'confirmed', 'printing', 'ready', 'completed'];
    var ORDER_STATUSES = ORDER_LADDER.concat(['cancelled']);
    var ORDER_META = {
        new:       { label: 'Order received',    pill: 'gold',   action: 'Confirm payment' },
        confirmed: { label: 'Payment confirmed', pill: 'blue',   action: 'Start printing' },
        printing:  { label: 'In printing',       pill: 'purple', action: 'Printing complete' },
        ready:     { label: 'Printing complete', pill: 'green',  action: 'Mark delivered' },
        completed: { label: 'Delivered',         pill: 'gray',   action: '' },
        cancelled: { label: 'Cancelled',         pill: 'red',    action: '' }
    };
    function orderMeta(st) { return ORDER_META[st] || { label: st || '—', pill: 'gray', action: '' }; }
    function ladderIndex(st) { return ORDER_LADDER.indexOf(st); }

    function orderPill(status) {
        var m = orderMeta(status);
        return '<span class="pill pill--' + m.pill + '">' + esc(m.label) + '</span>';
    }

    /**
     * Who a print job was sent to. The server puts the assigned lab on every
     * order in the list payload, so this never costs an extra call — and an
     * unassigned order says so plainly rather than looking finished.
     */
    function labName(o) {
        if (!o) return '';
        if (o.provider_name) return String(o.provider_name);
        if (o.fulfillment_stage && o.fulfillment_stage.provider_name) {
            return String(o.fulfillment_stage.provider_name);
        }
        return '';
    }

    /** Short "who has it" line for an order card. */
    function labLine(o) {
        var name = labName(o);
        var st = o && o.fulfillment_stage;
        if (!name) {
            if (st && st.key === 'delivered') return '';
            return '<div class="row__meta" style="color:var(--ink-3);">Not sent to a lab yet</div>';
        }
        var extra = '';
        if (st && st.build_error) extra = ' · files failed to build';
        else if (st && st.send_pending) extra = ' · files still building';
        return '<div class="row__meta" style="color:var(--gold-deep);">Sent to ' + esc(name) + esc(extra) + '</div>';
    }

    function orderItems(order) {
        var items = order.items;
        if (typeof items === 'string') {
            try { items = JSON.parse(items); } catch (e) { items = []; }
        }
        return Array.isArray(items) ? items : [];
    }

    async function refreshPrintsBadge(data) {
        if (!data) {
            var cache = TwellerApi.cachedPrintOrders();
            data = cache && cache.data;
            // Also refresh from the network quietly
            TwellerApi.fetchPrintOrders().then(function (fresh) {
                paintPrintsBadge(fresh);
            }).catch(function () {});
        }
        paintPrintsBadge(data);
        refreshApplicationsCount();
    }

    /**
     * Pending print-partner applications ride on the same tab badge as
     * orders awaiting payment, so a lab that applied overnight is visible
     * without opening anything.
     */
    function refreshApplicationsCount() {
        var cached = TwellerApi.cachedProviderRequests();
        if (cached && cached.data && cached.data.counts) {
            state.pendingApps = parseInt(cached.data.counts['new'], 10) || 0;
            paintPrintsBadge();
        }
        TwellerApi.fetchProviderRequests().then(function (fresh) {
            state.pendingApps = (fresh.counts && parseInt(fresh.counts['new'], 10)) || 0;
            paintPrintsBadge();
        }).catch(function () {});
    }

    function paintPrintsBadge(data) {
        var badge = document.getElementById('prints-badge');
        if (data) state.printsData = data;
        data = data || state.printsData;
        if (!badge) return;
        var n = 0;
        if (data) {
            if (data.counts && data.counts.new !== undefined) n = parseInt(data.counts.new, 10) || 0;
            else n = (data.orders || []).filter(function (o) { return o.status === 'new'; }).length;
        }
        n += state.pendingApps || 0;
        badge.style.display = n ? '' : 'none';
        badge.textContent = n;
    }

    async function renderPrints() {
        // Cache-first: show the last orders instantly, refresh behind
        var cache = TwellerApi.cachedPrintOrders();
        if (cache && cache.data) {
            paintPrints(cache.data, true);
        } else {
            view.innerHTML =
                '<div class="screen">' +
                    '<header class="hdr"><div class="hdr__kicker">Tweller Studios</div><div class="hdr__title">Print Store</div></header>' +
                    '<div class="wrap"><div class="skeleton"></div><div class="skeleton"></div></div>' +
                '</div>';
        }

        try {
            var data = await TwellerApi.fetchPrintOrders();
            paintPrintsBadge(data);
            if (activeTabName() === 'prints' && !navStack.length) paintPrints(data, false);
        } catch (e) {
            if (cache && activeTabName() === 'prints' && !navStack.length) saySaved(cache.at);
            if (!cache && activeTabName() === 'prints' && !navStack.length) {
                view.innerHTML = '';
                view.appendChild(el(
                    '<div class="screen"><header class="hdr"><div class="hdr__kicker">Tweller Studios</div><div class="hdr__title">Print Store</div></header>' +
                    '<div class="wrap"><div class="card"><p class="empty">Could not load print orders.<br>' + esc(e.message) +
                    '<br><br>Make sure the website plugin is up to date.</p></div></div></div>'
                ));
            }
        }
    }

    function paintPrints(data, isStale) {
        var orders = data.orders || (Array.isArray(data) ? data : []);
        var pendingNew = data.counts && data.counts.new !== undefined
            ? parseInt(data.counts.new, 10) || 0
            : orders.filter(function (o) { return o.status === 'new'; }).length;

        var screen = el('<div class="screen"></div>');
        screen.appendChild(el(
            '<header class="hdr"><div class="hdr__kicker">Tweller Studios</div><div class="hdr__title">Print Store</div>' +
            '<div class="hdr__sub">' + orders.length + ' orders' +
            (pendingNew ? ' · <strong style="color:var(--gold-deep);">' + pendingNew + ' awaiting payment</strong>' : '') +
            (isStale ? ' · refreshing…' : '') + '</div></header>'
        ));
        var wrap = el('<div class="wrap"></div>');
        screen.appendChild(wrap);

        var scanBtn = el('<button class="btn btn--dark" style="margin-bottom:18px;">' + ICONS.scan + ' Scan delivery</button>');
        scanBtn.addEventListener('click', function () {
            push(function () { renderScanner(); });
        });
        wrap.appendChild(scanBtn);

        wrap.appendChild(buildStudioNav());

        var filter = '';
        var chips = el('<div class="chips"></div>');
        [''].concat(ORDER_STATUSES).forEach(function (st) {
            var c = el('<button class="chip' + (st === '' ? ' chip--on' : '') + '">' + esc(st ? orderMeta(st).label : 'All') + '</button>');
            c.addEventListener('click', function () {
                filter = st;
                chips.querySelectorAll('.chip').forEach(function (x) { x.classList.remove('chip--on'); });
                c.classList.add('chip--on');
                paintList();
            });
            chips.appendChild(c);
        });
        wrap.appendChild(chips);

        var listCard = el('<div class="card"></div>');
        wrap.appendChild(listCard);

        function paintList() {
            var rows = orders.filter(function (o) { return !filter || o.status === filter; });
            listCard.innerHTML = '';
            if (!rows.length) {
                listCard.appendChild(el('<p class="empty">No print orders here yet.<br>Orders from client galleries and the public print page land in this tab.</p>'));
                return;
            }
            rows.forEach(function (o) {
                var items = orderItems(o);
                var hasReceipt = !!o.receipt_url;
                var row = el(
                    '<div class="row">' +
                        '<span class="avatar avatar--sm">' + esc(initials(o.customer_name)) + '</span>' +
                        '<span class="row__body"><div class="row__name">' + esc(o.customer_name || o.order_ref) +
                        (hasReceipt && o.status === 'new' ? ' <span class="pill pill--red" style="font-size:10px;">Receipt in — verify</span>' : '') + '</div>' +
                        '<div class="row__meta">' + esc(o.order_ref) + ' · ' + items.length + ' item' + (items.length === 1 ? '' : 's') +
                        ' · ' + esc(money(o.subtotal)) + '</div>' +
                        labLine(o) + '</span>' +
                        '<span class="row__end">' + orderPill(o.status) + '</span>' +
                    '</div>'
                );
                row.addEventListener('click', function () {
                    push(function () { renderPrintOrderDetail(o); });
                });
                listCard.appendChild(row);
            });
        }
        paintList();

        view.innerHTML = '';
        view.appendChild(screen);
    }

    function renderPrintOrderDetail(o) {
        var items = orderItems(o);
        view.innerHTML = '';
        var screen = el('<div class="screen"></div>');
        screen.appendChild(topbar(o.order_ref));
        var wrap = el('<div class="wrap"></div>');
        screen.appendChild(wrap);

        // Customer
        var cust = el(
            '<div class="card"><div class="card__title">Customer</div>' +
                '<div class="kv"><span class="kv__k">Name</span><span class="kv__v">' + esc(o.customer_name || '—') + '</span></div>' +
                (o.customer_phone ? '<div class="kv"><span class="kv__k">Phone</span><span class="kv__v"><a href="tel:' + esc(o.customer_phone) + '">' + esc(o.customer_phone) + '</a></span></div>' : '') +
                (o.customer_email ? '<div class="kv"><span class="kv__k">Email</span><span class="kv__v"><a href="mailto:' + esc(o.customer_email) + '">' + esc(o.customer_email) + '</a></span></div>' : '') +
                '<div class="kv"><span class="kv__k">Source</span><span class="kv__v">' + esc(o.source === 'public' ? 'Public print page' : 'Client gallery' + (o.session_code ? ' · ' + o.session_code : '')) + '</span></div>' +
                '<div class="kv"><span class="kv__k">Placed</span><span class="kv__v">' + esc(fmtStamp(o.created_at)) + '</span></div>' +
            '</div>'
        );
        wrap.appendChild(cust);

        // Print lab — the same answer the orders list gives, spelled out.
        wrap.appendChild(buildLabCard(o));

        // Items — the grouped summary the server already sends, with the
        // full per-photo list collapsed behind a toggle. A 116-photo order
        // used to render 116 rows here.
        var summary = o.summary && o.summary.groups ? o.summary : null;
        var itemsCard = el('<div class="card"><div class="card__title">Order summary</div></div>');

        if (summary) {
            // Product rows, then service rows (delivery / cropping). The
            // service lines already live in summary.groups, so the
            // fulfilment block only adds the meet-up location — rendering
            // it as its own money row showed delivery charged twice.
            summary.groups.forEach(function (g) {
                var label = g.label + (g.size && g.label.indexOf(g.size.replace(/"$/, '')) < 0 ? ' · ' + g.size : '');
                if (g.service && o.fulfilment && o.fulfilment.mode === 'meetup' && o.fulfilment.location) {
                    label += ' · ' + o.fulfilment.location;
                }
                var qtyNote = g.service ? '' : ' <span style="color:var(--ink-3);">×' + (g.qty || 0) + ' @ ' + esc(money(g.unit || 0)) + '</span>';
                itemsCard.appendChild(el(
                    '<div class="kv"><span class="kv__k">' + esc(label) + qtyNote + '</span>' +
                    '<span class="kv__v">' + esc((g.line || 0) > 0 ? money(g.line) : 'Free') + '</span></div>'
                ));
            });
        }

        itemsCard.appendChild(el(
            '<div class="kv" style="margin-top:8px;"><span class="kv__k">Total' +
            (summary ? ' · ' + summary.pieces + ' print' + (summary.pieces === 1 ? '' : 's') +
                       ' from ' + summary.photos + ' photo' + (summary.photos === 1 ? '' : 's') : '') +
            '</span><span class="kv__v kv__v--big">' + esc(money(o.subtotal)) + '</span></div>'
        ));

        // Expandable full list — hidden by default.
        if (items.length) {
            var listHost = el('<div class="order-items" style="display:none;"></div>');
            var built = false;
            var toggle = el('<button class="btn btn--ghost btn--sm" style="margin-top:12px;">Show all ' + items.length + ' item' + (items.length === 1 ? '' : 's') + '</button>');
            toggle.addEventListener('click', function () {
                var open = listHost.style.display !== 'none';
                if (!open && !built) {
                    // Built lazily — a long order should not cost anything
                    // to render until it is actually asked for.
                    items.forEach(function (it) {
                        listHost.appendChild(el(
                            '<div class="order-item">' +
                                (it.thumb_url || it.photo_url ? '<img src="' + esc(it.thumb_url || it.photo_url) + '" loading="lazy" alt="">' : '') +
                                '<span class="order-item__body">' +
                                    '<div class="order-item__name">' + esc(it.product_name || '') + '</div>' +
                                    '<div class="order-item__meta">' + esc(it.filename || '') + ' · ×' + (it.qty || 1) + '</div>' +
                                '</span>' +
                                '<span class="order-item__price">' + esc(money((it.price || 0) * (it.qty || 1))) + '</span>' +
                            '</div>'
                        ));
                    });
                    built = true;
                }
                listHost.style.display = open ? 'none' : '';
                toggle.textContent = open
                    ? 'Show all ' + items.length + ' item' + (items.length === 1 ? '' : 's')
                    : 'Hide items';
            });
            itemsCard.appendChild(toggle);
            itemsCard.appendChild(listHost);
        }

        // Copy the print list (for sending to the lab)
        var copyBtn = el('<button class="btn btn--ghost btn--sm" style="margin-top:10px;">Copy print list</button>');
        copyBtn.addEventListener('click', function () {
            var text = 'Print order ' + o.order_ref + ' — ' + (o.customer_name || '') + '\n' +
                items.map(function (it) {
                    return (it.qty || 1) + '× ' + (it.product_name || '') + ' — ' + (it.filename || '');
                }).join('\n');
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(text).then(function () { toast('Print list copied.'); });
            } else {
                prompt('Copy the print list:', text);
            }
        });
        itemsCard.appendChild(copyBtn);
        wrap.appendChild(itemsCard);

        // Payment
        var payCard = el('<div class="card"><div class="card__title">Payment</div></div>');
        var txnId = o.transaction_id || (o.payment && o.payment.transaction_id) || '';
        if (txnId) {
            payCard.appendChild(el(
                '<div class="kv"><span class="kv__k">Paid by card (WiPay)</span><span class="kv__v" style="font-size:12px;">' + esc(txnId) + '</span></div>'
            ));
        }
        if (o.receipt_url) {
            payCard.appendChild(el(
                '<div class="kv"><span class="kv__k">Bank transfer receipt</span><span class="kv__v"><a href="' + esc(o.receipt_url) + '" target="_blank">View ↗</a></span></div>'
            ));
            if (o.receipt_confirmed_amount || o.receipt_ocr) {
                var claimed = parseFloat(o.receipt_confirmed_amount || 0) || 0;
                var mismatch = claimed && Math.abs(claimed - parseFloat(o.subtotal || 0)) > 0.5;
                payCard.appendChild(el(
                    '<div class="kv"><span class="kv__k">Amount on receipt</span><span class="kv__v"' +
                    (mismatch ? ' style="color:var(--red);"' : '') + '>' +
                    esc(claimed ? money(claimed) : o.receipt_ocr || '') + (mismatch ? ' ≠ ' + esc(money(o.subtotal)) : '') + '</span></div>'
                ));
            }
        }
        if (!txnId && !o.receipt_url) {
            payCard.appendChild(el('<p class="hint" style="margin:0;">Nothing received yet — the customer can pay by card or upload a transfer receipt from their order page.</p>'));
        }
        if (o.status === 'new') {
            var confirmBtn = el('<button class="btn" style="margin-top:12px;">✓ Confirm payment</button>');
            confirmBtn.addEventListener('click', async function () {
                if (!confirm('Confirm you received ' + money(o.subtotal) + ' for ' + o.order_ref + '? The customer is emailed that printing starts.')) return;
                confirmBtn.disabled = true;
                try {
                    await TwellerApi.setPrintOrderStatus(o.id, 'confirmed', true);
                    o.status = 'confirmed';
                    toast('Payment confirmed.');
                    refreshPrintsBadge();
                    renderPrintOrderDetail(o);
                } catch (e) {
                    confirmBtn.disabled = false;
                    toast('Could not update: ' + e.message, 5000);
                }
            });
            payCard.appendChild(confirmBtn);
        }
        if (o.status === 'ready' || o.status === 'printing') {
            var scanThis = el('<button class="btn btn--dark btn--sm" style="margin-top:8px;">' + ICONS.scan + ' Scan / mark this delivered</button>');
            scanThis.addEventListener('click', function () {
                push(function () { renderScanner(o.order_ref); });
            });
            payCard.appendChild(scanThis);
        }

        if (o.portal_url) {
            var portalBtn = el('<button class="btn btn--ghost btn--sm" style="margin-top:8px;">Open customer order page ' + ICONS.link + '</button>');
            portalBtn.addEventListener('click', function () { openExternal(o.portal_url); });
            payCard.appendChild(portalBtn);
        }
        wrap.appendChild(payCard);

        // Progress — the order's life, in order
        wrap.appendChild(buildOrderStepper(o));

        view.innerHTML = '';
        view.appendChild(screen);
    }

    /**
     * "Who is this with?" on the order detail screen. Reads the stage the
     * server derived — never a second opinion computed on the phone.
     */
    function buildLabCard(o) {
        var card = el('<div class="card"><div class="card__title">Print lab</div></div>');
        var name = labName(o);
        var st = (o && o.fulfillment_stage) || null;

        if (!name) {
            card.appendChild(el('<p class="hint" style="margin:0;">This order has not been sent to a print lab yet.</p>'));
            return card;
        }

        card.appendChild(el(
            '<div class="kv"><span class="kv__k">Sent to</span><span class="kv__v">' + esc(name) + '</span></div>'
        ));
        if (o.assigned_at) {
            card.appendChild(el(
                '<div class="kv"><span class="kv__k">Since</span><span class="kv__v">' + esc(fmtStamp(o.assigned_at)) + '</span></div>'
            ));
        }
        if (st && st.short) {
            card.appendChild(el(
                '<div class="kv"><span class="kv__k">Status</span><span class="kv__v">' + esc(st.short) + '</span></div>'
            ));
        }
        if (st && st.build_error) {
            card.appendChild(el(
                '<p class="hint" style="margin:8px 0 0; color:var(--red);">Print files failed to build, so ' +
                esc(name) + ' has not received the package yet. ' + esc(st.build_error) + '</p>'
            ));
        } else if (st && st.send_pending) {
            card.appendChild(el(
                '<p class="hint" style="margin:8px 0 0;">The print files are still being prepared — they are emailed to ' +
                esc(name) + ' automatically as soon as they finish.</p>'
            ));
        }
        return card;
    }

    /**
     * The order ladder as a stepper: past steps ticked, the current step
     * highlighted, and one primary button that advances exactly one step.
     */
    function buildOrderStepper(o) {
        var card = el('<div class="card"><div class="card__title">Progress</div></div>');

        if (o.status === 'cancelled') {
            card.appendChild(el('<p class="empty" style="padding:10px 0;">This order was cancelled.</p>'));
            return card;
        }

        var current = ladderIndex(o.status);
        var tl = el('<div class="tl"></div>');
        ORDER_LADDER.forEach(function (st, idx) {
            var cls = idx < current ? 'tl__item--done' : (idx === current ? 'tl__item--current' : 'tl__item--future');
            tl.appendChild(el(
                '<div class="tl__item ' + cls + '">' +
                    '<div class="tl__rail"><div class="tl__dot"></div><div class="tl__line"></div></div>' +
                    '<div class="tl__body"><div class="tl__stage">' + esc(orderMeta(st).label) + '</div></div>' +
                '</div>'
            ));
        });
        card.appendChild(tl);

        var notifyToggle = el('<label class="toggle"><input type="checkbox" checked><span>Email the customer about this update</span></label>');
        card.appendChild(notifyToggle);

        function advanceTo(target, label) {
            return async function () {
                var btn = this;
                btn.disabled = true;
                btn.textContent = 'Updating…';
                try {
                    await TwellerApi.setPrintOrderStatus(o.id, target, notifyToggle.querySelector('input').checked);
                    o.status = target;
                    toast('Order updated: ' + label + '.');
                    refreshPrintsBadge();
                    renderPrintOrderDetail(o);
                } catch (e) {
                    btn.disabled = false;
                    btn.textContent = label;
                    toast('Could not update: ' + e.message, 5000);
                }
            };
        }

        // One forward step at a time — no jumping the queue.
        var next = ORDER_LADDER[current + 1];
        if (current >= 0 && next) {
            var actionLabel = orderMeta(o.status).action || ('Mark ' + orderMeta(next).label.toLowerCase());
            var nextBtn = el('<button class="btn">' + esc(actionLabel) + '</button>');
            nextBtn.addEventListener('click', advanceTo(next, orderMeta(next).label));
            card.appendChild(nextBtn);
        }

        // Step back one, for mistakes
        var prev = current > 0 ? ORDER_LADDER[current - 1] : null;
        if (prev) {
            var backBtn = el('<button class="btn btn--ghost btn--sm" style="margin-right:8px;">← Back to ' + esc(orderMeta(prev).label.toLowerCase()) + '</button>');
            backBtn.addEventListener('click', advanceTo(prev, orderMeta(prev).label));
            card.appendChild(backBtn);
        }

        if (o.status !== 'completed') {
            var cancelBtn = el('<button class="btn btn--danger btn--sm">Cancel order</button>');
            cancelBtn.addEventListener('click', function () {
                if (!confirm('Cancel ' + o.order_ref + '?')) return;
                advanceTo('cancelled', 'Cancelled').call(this);
            });
            card.appendChild(cancelBtn);
        }

        return card;
    }

    // ═════════════════════════════════════════════════════════════
    //  PRINT OPERATION — labs, applications, economics
    //  (studio-only screens: cost, payout and margin live here)
    // ═════════════════════════════════════════════════════════════

    /** The three studio screens, reached from the Prints tab root. */
    function buildStudioNav() {
        var card = el('<div class="card"><div class="card__title">Your print operation</div></div>');

        var provCache = TwellerApi.cachedProviders();
        var providers = (provCache && provCache.data && provCache.data.providers) || [];
        var withLogin = providers.filter(function (p) { return p.account && p.account.linked; }).length;
        var labMeta = providers.length
            ? providers.length + ' lab' + (providers.length === 1 ? '' : 's') + ' · ' + withLogin + ' with a portal login'
            : 'Add the labs you print with, and what they charge you';

        var ecoCache = TwellerApi.cachedProviderSummary();
        var eco = ecoCache && ecoCache.data && ecoCache.data.economics;
        var ecoMeta = (eco && eco.month)
            ? eco.month.orders + ' job' + (eco.month.orders === 1 ? '' : 's') + ' this month · ' + money(eco.month.margin) + ' margin'
            : 'Revenue, lab payouts and margin';

        var pending = state.pendingApps || 0;
        var appMeta = pending
            ? pending + ' waiting on your decision'
            : 'Print labs applying to work with you';

        function navRow(name, meta, badgeHtml, fn) {
            var row = el(
                '<div class="row">' +
                    '<span class="row__body"><div class="row__name">' + esc(name) + (badgeHtml || '') + '</div>' +
                    '<div class="row__meta">' + esc(meta) + '</div></span>' +
                    '<span class="row__chev">' + ICONS.chev + '</span>' +
                '</div>'
            );
            row.addEventListener('click', fn);
            return row;
        }

        card.appendChild(navRow('Print labs', labMeta, '', function () {
            push(function () { renderProviders(); });
        }));
        card.appendChild(navRow('Applications', appMeta,
            pending ? ' <span class="pill pill--red" style="font-size:10px;">' + pending + ' new</span>' : '',
            function () { push(function () { renderRequests(); }); }));
        card.appendChild(navRow('Economics', ecoMeta, '', function () {
            push(function () { renderEconomics(); });
        }));

        return card;
    }

    /** One-time credentials, shown once and never stored. */
    function credentialsCard(creds) {
        var card = el(
            '<div class="card">' +
                '<div class="card__title">Portal login created</div>' +
                '<p class="hint" style="margin-top:0;">WordPress has emailed ' + esc(creds.email || 'the lab') +
                ' a set-password link. <strong>These details are shown once</strong> — copy them now if you want to pass them on yourself.</p>' +
                '<div class="creds">' +
                    '<div class="creds__line"><span>Username</span><strong>' + esc(creds.login) + '</strong></div>' +
                    '<div class="creds__line"><span>Password</span><strong>' + esc(creds.pass) + '</strong></div>' +
                '</div>' +
            '</div>'
        );
        var copy = el('<button class="btn btn--sm" style="margin-top:12px;">Copy username &amp; password</button>');
        copy.addEventListener('click', function () {
            var text = 'Username: ' + creds.login + '\nPassword: ' + creds.pass;
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(text).then(function () { toast('Login copied.'); });
            } else {
                prompt('Copy this login:', text);
            }
        });
        card.appendChild(copy);
        card.appendChild(el('<p class="hint" style="margin-bottom:0;">Ask them to change it after their first sign-in.</p>'));
        return card;
    }

    // ── Print labs ───────────────────────────────────────────────

    async function renderProviders() {
        var myScreen = currentScreen();

        var cache = TwellerApi.cachedProviders();
        if (cache && cache.data) {
            paintProviders(cache.data, true);
        } else {
            view.innerHTML = '';
            view.appendChild(topbar('Print labs'));
            view.appendChild(el('<div class="wrap"><div class="skeleton"></div><div class="skeleton"></div></div>'));
        }

        try {
            var data = await TwellerApi.fetchProviders();
            if (currentScreen() === myScreen) paintProviders(data, false);
        } catch (e) {
            if (!cache && currentScreen() === myScreen) {
                view.innerHTML = '';
                view.appendChild(topbar('Print labs'));
                view.appendChild(el('<div class="wrap"><div class="card"><p class="empty">Could not load your print labs.<br>' +
                    esc(e.message) + '</p></div></div>'));
            }
        }
    }

    function paintProviders(data, isStale) {
        var providers = data.providers || [];
        var products = data.products || [];

        var screen = el('<div class="screen"></div>');
        screen.appendChild(topbar('Print labs'));
        var wrap = el('<div class="wrap"></div>');
        screen.appendChild(wrap);

        wrap.appendChild(el(
            '<p class="hint">Every lab you send work to, what they charge you per product, and whether they can sign in to their own job list.' +
            (isStale ? ' <span style="color:var(--ink-3);">Refreshing…</span>' : '') + '</p>'
        ));

        var addBtn = el('<button class="btn btn--dark">＋ Add a print lab</button>');
        addBtn.addEventListener('click', function () {
            push(function () { renderProviderDetail(null, products); });
        });
        wrap.appendChild(addBtn);

        var listCard = el('<div class="card"></div>');
        if (!providers.length) {
            listCard.appendChild(el('<p class="empty">No print labs yet.<br>Add one above, or approve an application.</p>'));
        }
        providers.forEach(function (p) {
            var stats = p.stats || {};
            var pills = p.active
                ? '<span class="pill pill--green">Active</span>'
                : '<span class="pill pill--gray">Paused</span>';
            if (p.account && p.account.linked) pills += ' <span class="pill pill--gold">Portal login</span>';
            if (p.default) pills += ' <span class="pill pill--blue">Default</span>';

            var meta = p.contact_name || p.email || 'No contact yet';
            var jobs = (stats.completed_month || 0) + ' job' + ((stats.completed_month || 0) === 1 ? '' : 's') +
                ' this month · ' + money(stats.earned_month || 0) + ' payout';

            var row = el(
                '<div class="row">' +
                    '<span class="avatar avatar--sm">' + esc(initials(p.name)) + '</span>' +
                    '<span class="row__body"><div class="row__name">' + esc(p.name) + '</div>' +
                    '<div class="row__meta">' + esc(meta) + '</div>' +
                    '<div class="row__meta">' + esc(jobs) + '</div>' +
                    '<div style="margin-top:5px;">' + pills + '</div></span>' +
                    '<span class="row__chev">' + ICONS.chev + '</span>' +
                '</div>'
            );
            row.addEventListener('click', function () {
                push(function () { renderProviderDetail(p, products); });
            });
            listCard.appendChild(row);
        });
        wrap.appendChild(listCard);

        view.innerHTML = '';
        view.appendChild(screen);
    }

    /**
     * One lab: details, delivery + active switches, the cost price list, the
     * portal login, and delete behind a double confirm.
     *
     * @param {object|null} provider null creates a new lab.
     * @param {array} products Active catalog, one cost row each.
     * @param {object} [creds] One-time credentials to surface at the top.
     */
    /**
     * One lab's dashboard, studio side: where every job they hold is, what
     * they have earned and what we kept.
     *
     * Every figure is painted straight from the server's provider_dashboard
     * payload — the phone does no arithmetic of its own, so this screen and
     * wp-admin cannot disagree about a number.
     */
    async function renderProviderDashboard(provider) {
        var myScreen = currentScreen();
        var pid = provider.id;

        var cache = TwellerApi.cachedProviderDashboard(pid);
        if (cache && cache.data) {
            paintProviderDashboard(cache.data, true);
        } else {
            view.innerHTML = '';
            view.appendChild(topbar(provider.name));
            view.appendChild(el('<div class="wrap"><div class="skeleton"></div><div class="skeleton"></div></div>'));
        }

        try {
            var data = await TwellerApi.fetchProviderDashboard(pid);
            if (currentScreen() === myScreen) paintProviderDashboard(data, false);
        } catch (e) {
            if (!(cache && cache.data) && currentScreen() === myScreen) {
                view.innerHTML = '';
                view.appendChild(topbar(provider.name));
                view.appendChild(el('<div class="wrap"><div class="card"><p class="empty">Could not load this lab\'s dashboard.<br>' +
                    esc(e.message) + '</p></div></div>'));
            }
        }
    }

    function paintProviderDashboard(data, isStale) {
        var p = data.provider || {};
        var s = data.stats || {};
        var t = data.totals || {};
        var orders = data.orders || [];

        var screen = el('<div class="screen"></div>');
        screen.appendChild(topbar(p.name || 'Print lab'));
        var wrap = el('<div class="wrap"></div>');
        screen.appendChild(wrap);

        if (isStale) wrap.appendChild(el('<p class="hint" style="color:var(--ink-3);">Refreshing…</p>'));

        // Payout totals are only true once every product has a cost price
        // for this lab. Say so rather than showing a number that quietly
        // understates what we owe them.
        if (data.unpriced_products && data.unpriced_products.length) {
            wrap.appendChild(el(
                '<div class="card card--warn"><p class="hint" style="margin:0;">' +
                    '<strong>' + data.unpriced_products.length + ' product' +
                    (data.unpriced_products.length === 1 ? ' has' : 's have') +
                    ' no cost price for this lab</strong> (' + esc(data.unpriced_products.slice(0, 4).join(', ')) +
                    (data.unpriced_products.length > 4 ? '…' : '') +
                    '). Their earnings below leave those lines out. Set pricing on the lab screen.' +
                '</p></div>'
            ));
        }

        wrap.appendChild(el(
            '<div class="stats">' +
                '<div class="stat"><div class="stat__num">' + (t.open_jobs || 0) + '</div><div class="stat__label">Open jobs</div></div>' +
                '<div class="stat"><div class="stat__num">' + (s.completed_month || 0) + '</div><div class="stat__label">Done ' + esc(data.month || 'this month') + '</div></div>' +
                '<div class="stat"><div class="stat__num">' + esc(money(s.earned_month || 0)) + '</div><div class="stat__label">They earned this month</div></div>' +
                '<div class="stat"><div class="stat__num">' + esc(money(s.earned_all_time || 0)) + '</div><div class="stat__label">They earned all time</div></div>' +
                '<div class="stat"><div class="stat__num">' + esc(money(s.avg_per_job || 0)) + '</div><div class="stat__label">Average per job</div></div>' +
                '<div class="stat stat--accent"><div class="stat__num">' + esc(money(t.margin || 0)) + '</div><div class="stat__label">Our margin</div></div>' +
            '</div>'
        ));

        var card = el('<div class="card"><div class="card__title">Their jobs</div></div>');
        if (!orders.length) {
            card.appendChild(el('<p class="empty">No jobs have been sent to ' + esc(p.name || 'this lab') + ' yet.</p>'));
        }
        orders.forEach(function (o) {
            var toneClass = o.tone === 'done' ? 'pill--green' : (o.tone === 'active' ? 'pill--gold' : 'pill--gray');
            var flag = o.unpriced_items > 0
                ? '<div class="row__meta" style="color:var(--red);">' + o.unpriced_items +
                  ' line' + (o.unpriced_items === 1 ? '' : 's') + ' not priced</div>'
                : '';
            card.appendChild(el(
                '<div class="row">' +
                    '<span class="row__body">' +
                        '<div class="row__name">' + esc(o.order_ref) + '</div>' +
                        '<div class="row__meta"><span class="pill ' + toneClass + '">' + esc(o.stage) + '</span></div>' +
                        '<div class="row__meta">' + esc(o.created_label) + ' · ' + (o.pieces || 0) + ' print' +
                            ((o.pieces || 0) === 1 ? '' : 's') + '</div>' +
                        flag +
                    '</span>' +
                    '<span class="row__end">' +
                        '<span class="kv__v">' + esc(money(o.provider_cost || 0)) + '</span>' +
                        '<div class="row__meta">they earn</div>' +
                    '</span>' +
                '</div>'
            ));
        });
        wrap.appendChild(card);

        if (orders.length) {
            wrap.appendChild(el(
                '<div class="card"><div class="card__title">Totals — cancelled jobs excluded</div>' +
                    '<div class="kv"><span class="kv__k">Customers paid</span><span class="kv__v">' + esc(money(t.value || 0)) + '</span></div>' +
                    '<div class="kv"><span class="kv__k">They earn</span><span class="kv__v">' + esc(money(t.provider_cost || 0)) + '</span></div>' +
                    '<div class="kv"><span class="kv__k">We keep</span><span class="kv__v">' + esc(money(t.margin || 0)) + '</span></div>' +
                '</div>'
            ));
        }

        view.innerHTML = '';
        view.appendChild(screen);
    }

    function renderProviderDetail(provider, products, creds) {
        var rec = provider || {
            id: '', name: '', contact_name: '', email: '', phone: '', address: '', notes: '',
            active: 1, does_delivery: 0, prices: {}, account: { linked: 0 }, stats: {}
        };
        var prices = rec.prices || {};
        var isNew = !rec.id;

        view.innerHTML = '';
        var screen = el('<div class="screen"></div>');
        screen.appendChild(topbar(isNew ? 'Add a print lab' : rec.name));
        var wrap = el('<div class="wrap"></div>');
        screen.appendChild(wrap);

        if (creds) wrap.appendChild(credentialsCard(creds));

        // Their dashboard sits above the edit form: "how is this lab
        // doing" is the question you open a lab to ask far more often
        // than "what is their phone number".
        if (!isNew) {
            var dashBtn = el('<button class="btn btn--dark">View their dashboard</button>');
            dashBtn.addEventListener('click', function () {
                push(function () { renderProviderDashboard(rec); });
            });
            wrap.appendChild(dashBtn);
        }

        // ── Details ──
        var form = el(
            '<div class="card"><div class="card__title">Lab details</div>' +
                '<div class="field"><label>Lab name *</label><input type="text" id="pv-name" value="' + esc(rec.name) + '"></div>' +
                '<div class="field"><label>Contact person</label><input type="text" id="pv-contact" value="' + esc(rec.contact_name) + '"></div>' +
                '<div class="field"><label>Email</label><input type="email" id="pv-email" value="' + esc(rec.email) + '"></div>' +
                '<div class="field"><label>Phone</label><input type="tel" id="pv-phone" value="' + esc(rec.phone) + '"></div>' +
                '<div class="field"><label>Address</label><textarea id="pv-address">' + esc(rec.address) + '</textarea></div>' +
                '<div class="field"><label>Notes</label><textarea id="pv-notes">' + esc(rec.notes) + '</textarea></div>' +
                '<label class="toggle"><input type="checkbox" id="pv-delivery"' + (rec.does_delivery ? ' checked' : '') +
                    '><span>This lab delivers finished orders to the client</span></label>' +
                '<label class="toggle"><input type="checkbox" id="pv-active"' + (rec.active ? ' checked' : '') +
                    '><span>Active — available for new jobs</span></label>' +
            '</div>'
        );
        wrap.appendChild(form);

        // ── Cost pricing ──
        var priceCard = el(
            '<div class="card"><div class="card__title">What they charge you</div>' +
                '<p class="hint" style="margin-top:0;">Your cost per item from this lab, in TTD — separate from what customers pay. ' +
                'Leave a row blank when they do not print that product; it shows as <strong>not priced</strong>, never a false TT$0.</p>' +
            '</div>'
        );
        if (!products.length) {
            priceCard.appendChild(el('<p class="empty">No active products in the catalog yet.</p>'));
        }
        products.forEach(function (prod) {
            var val = (prices[prod.id] === undefined || prices[prod.id] === null) ? '' : parseFloat(prices[prod.id]).toFixed(2);
            priceCard.appendChild(el(
                '<div class="price-row">' +
                    '<span class="price-row__name">' + esc(prod.name) +
                        '<span class="price-row__sell">sells at ' + esc(money(prod.price)) + '</span></span>' +
                    '<input class="price-row__in" type="number" step="0.01" min="0" inputmode="decimal" placeholder="Not priced" ' +
                        'data-product="' + esc(prod.id) + '" value="' + esc(val) + '">' +
                '</div>'
            ));
        });
        wrap.appendChild(priceCard);

        var saveBtn = el('<button class="btn" id="pv-save">' + (isNew ? 'Add this lab' : 'Save changes') + '</button>');
        saveBtn.addEventListener('click', async function () {
            var name = form.querySelector('#pv-name').value.trim();
            if (!name) { toast('The lab needs a name.'); return; }

            var priceMap = {};
            priceCard.querySelectorAll('.price-row__in').forEach(function (input) {
                priceMap[input.getAttribute('data-product')] = input.value.trim();
            });

            saveBtn.disabled = true;
            saveBtn.textContent = 'Saving…';
            try {
                var res = await TwellerApi.saveProvider({
                    id: rec.id || '',
                    name: name,
                    contact_name: form.querySelector('#pv-contact').value.trim(),
                    email: form.querySelector('#pv-email').value.trim(),
                    phone: form.querySelector('#pv-phone').value.trim(),
                    address: form.querySelector('#pv-address').value,
                    notes: form.querySelector('#pv-notes').value,
                    active: form.querySelector('#pv-active').checked ? 1 : 0,
                    does_delivery: form.querySelector('#pv-delivery').checked ? 1 : 0,
                    prices: priceMap
                });
                toast(name + ' saved.');
                TwellerApi.fetchProviders().catch(function () {});
                renderProviderDetail(res.provider || rec, products);
            } catch (e) {
                saveBtn.disabled = false;
                saveBtn.textContent = isNew ? 'Add this lab' : 'Save changes';
                toast('Could not save: ' + e.message, 5000);
            }
        });
        wrap.appendChild(saveBtn);

        if (isNew) {
            wrap.appendChild(el('<p class="hint">Save the lab first — the portal login comes after.</p>'));
            view.appendChild(screen);
            return;
        }

        // ── Portal account ──
        var acct = rec.account || { linked: 0 };
        var acctCard = el('<div class="card"><div class="card__title">Portal login</div></div>');
        if (acct.linked) {
            acctCard.appendChild(el(
                '<div class="kv"><span class="kv__k">Username</span><span class="kv__v">' + esc(acct.login) + '</span></div>'
            ));
            acctCard.appendChild(el(
                '<div class="kv"><span class="kv__k">Signs in with</span><span class="kv__v">' + esc(acct.email) + '</span></div>'
            ));
            acctCard.appendChild(el('<p class="hint" style="margin-bottom:0;">They see only the jobs you send them — never a customer name, email or price.</p>'));
        } else {
            acctCard.appendChild(el('<p class="hint" style="margin-top:0;">No login yet — this lab cannot open its own job list.</p>'));
            var makeBtn = el('<button class="btn btn--dark btn--sm">Create portal login</button>');
            makeBtn.addEventListener('click', async function () {
                if (!rec.email) { toast('Add an email for this lab first — the login is created against it.', 5000); return; }
                if (!confirm('Create a dashboard login for ' + rec.name + '? They are emailed a set-password link.')) return;
                makeBtn.disabled = true;
                makeBtn.textContent = 'Creating…';
                try {
                    var res = await TwellerApi.createProviderAccount(rec.id, { mode: 'create' });
                    toast('Login created for ' + rec.name + '.');
                    TwellerApi.fetchProviders().catch(function () {});
                    renderProviderDetail(res.provider || rec, products, res.credentials);
                } catch (e) {
                    makeBtn.disabled = false;
                    makeBtn.textContent = 'Create portal login';
                    toast('Could not create the login: ' + e.message, 6000);
                }
            });
            acctCard.appendChild(makeBtn);
        }
        wrap.appendChild(acctCard);

        // ── This month ──
        var st = rec.stats || {};
        wrap.appendChild(el(
            '<div class="card"><div class="card__title">This month</div>' +
                '<div class="kv"><span class="kv__k">Jobs completed</span><span class="kv__v">' + (st.completed_month || 0) + '</span></div>' +
                '<div class="kv"><span class="kv__k">Owed to this lab</span><span class="kv__v kv__v--big">' + esc(money(st.earned_month || 0)) + '</span></div>' +
                '<div class="kv"><span class="kv__k">Open jobs</span><span class="kv__v">' +
                    ((st.awaiting || 0) + (st.in_production || 0) + (st.ready || 0)) + '</span></div>' +
            '</div>'
        ));

        // ── Danger zone ──
        var del = el('<button class="btn btn--danger">Delete this lab…</button>');
        del.addEventListener('click', async function () {
            if (!confirm('Delete ' + rec.name + '? Jobs already sent to them keep their history.')) return;
            if (!confirm('Really delete ' + rec.name + '? Last chance.')) return;
            del.disabled = true;
            del.textContent = 'Deleting…';
            try {
                await TwellerApi.deleteProvider(rec.id);
                toast(rec.name + ' deleted.');
                TwellerApi.fetchProviders().catch(function () {});
                back();
            } catch (e) {
                del.disabled = false;
                del.textContent = 'Delete this lab…';
                toast('Could not delete: ' + e.message, 5000);
            }
        });
        wrap.appendChild(del);

        view.appendChild(screen);
    }

    // ── Applications ─────────────────────────────────────────────

    var REQUEST_FILTERS = [
        { key: 'new',      label: 'New' },
        { key: 'approved', label: 'Approved' },
        { key: 'rejected', label: 'Declined' }
    ];

    async function renderRequests() {
        var myScreen = currentScreen();

        var cache = TwellerApi.cachedProviderRequests();
        if (cache && cache.data) {
            paintRequests(cache.data, true);
        } else {
            view.innerHTML = '';
            view.appendChild(topbar('Applications'));
            view.appendChild(el('<div class="wrap"><div class="skeleton"></div><div class="skeleton"></div></div>'));
        }

        try {
            var data = await TwellerApi.fetchProviderRequests();
            state.pendingApps = (data.counts && parseInt(data.counts['new'], 10)) || 0;
            paintPrintsBadge();
            if (currentScreen() === myScreen) paintRequests(data, false);
        } catch (e) {
            if (!cache && currentScreen() === myScreen) {
                view.innerHTML = '';
                view.appendChild(topbar('Applications'));
                view.appendChild(el('<div class="wrap"><div class="card"><p class="empty">Could not load applications.<br>' +
                    esc(e.message) + '</p></div></div>'));
            }
        }
    }

    function paintRequests(data, isStale) {
        var rows = data.requests || [];
        var counts = data.counts || {};

        var screen = el('<div class="screen"></div>');
        screen.appendChild(topbar('Applications'));
        var wrap = el('<div class="wrap"></div>');
        screen.appendChild(wrap);

        wrap.appendChild(el(
            '<p class="hint">Print labs who applied to work with Tweller Studios.' +
            (isStale ? ' <span style="color:var(--ink-3);">Refreshing…</span>' : '') + '</p>'
        ));

        var filter = 'new';
        var chips = el('<div class="chips"></div>');
        REQUEST_FILTERS.forEach(function (rf) {
            var n = parseInt(counts[rf.key], 10) || 0;
            var c = el('<button class="chip' + (rf.key === filter ? ' chip--on' : '') + '" data-status="' + esc(rf.key) + '">' +
                esc(rf.label) + ' (' + n + ')</button>');
            c.addEventListener('click', function () {
                filter = rf.key;
                chips.querySelectorAll('.chip').forEach(function (x) { x.classList.remove('chip--on'); });
                c.classList.add('chip--on');
                paintList();
            });
            chips.appendChild(c);
        });
        wrap.appendChild(chips);

        var listCard = el('<div class="card" id="request-list"></div>');
        wrap.appendChild(listCard);

        function paintList() {
            var shown = rows.filter(function (r) { return r.status === filter; });
            listCard.innerHTML = '';
            if (!shown.length) {
                listCard.appendChild(el('<p class="empty">Nothing here right now.</p>'));
                return;
            }
            shown.forEach(function (r) {
                var row = el(
                    '<div class="row">' +
                        '<span class="avatar avatar--sm">' + esc(initials(r.business_name)) + '</span>' +
                        '<span class="row__body"><div class="row__name">' + esc(r.business_name) + '</div>' +
                        '<div class="row__meta">' + esc((r.contact_name || r.email || '—')) + '</div>' +
                        '<div class="row__meta">Applied ' + esc(r.created_label) +
                            (r.does_delivery ? ' · delivers' : '') + '</div></span>' +
                        '<span class="row__chev">' + ICONS.chev + '</span>' +
                    '</div>'
                );
                row.addEventListener('click', function () {
                    push(function () { renderRequestDetail(r.id); });
                });
                listCard.appendChild(row);
            });
        }
        paintList();

        view.innerHTML = '';
        view.appendChild(screen);
    }

    async function renderRequestDetail(id, creds) {
        var myScreen = currentScreen();

        view.innerHTML = '';
        view.appendChild(topbar('Application'));
        view.appendChild(el('<div class="wrap"><div class="skeleton" style="height:140px;"></div><div class="skeleton"></div></div>'));

        var data;
        try {
            data = await TwellerApi.fetchProviderRequest(id);
        } catch (e) {
            if (currentScreen() !== myScreen) return;
            view.innerHTML = '';
            view.appendChild(topbar('Application'));
            view.appendChild(el('<div class="wrap"><div class="card"><p class="empty">Could not load this application.<br>' +
                esc(e.message) + '</p></div></div>'));
            return;
        }
        if (currentScreen() !== myScreen) return;
        paintRequestDetail(data.request || {}, creds);
    }

    function paintRequestDetail(r, creds) {
        var screen = el('<div class="screen"></div>');
        screen.appendChild(topbar(r.business_name || 'Application'));
        var wrap = el('<div class="wrap"></div>');
        screen.appendChild(wrap);

        if (creds) wrap.appendChild(credentialsCard(creds));

        var statusPill = r.status === 'approved'
            ? '<span class="pill pill--green">Approved</span>'
            : (r.status === 'rejected' ? '<span class="pill pill--red">Declined</span>' : '<span class="pill pill--gold">Pending</span>');

        wrap.appendChild(el(
            '<div class="hero">' +
                '<div class="hero__top">' +
                    '<span class="avatar">' + esc(initials(r.business_name)) + '</span>' +
                    '<div><div class="hero__name">' + esc(r.business_name || '—') + '</div>' +
                    '<div class="hero__meta">Application #' + (r.id || 0) + ' · ' + esc(r.created_label || '') + '</div></div>' +
                '</div>' +
                '<div class="hero__pills">' + statusPill +
                    (r.does_delivery ? '<span class="pill pill--onblack">Delivers to customers</span>' : '') +
                    (r.color_managed ? '<span class="pill pill--onblack">Colour managed</span>' : '') +
                '</div>' +
            '</div>'
        ));

        // Contact — tappable links
        var contact = el('<div class="card"><div class="card__title">Contact</div></div>');
        function linkRow(label, value, href) {
            if (!value) return;
            contact.appendChild(el(
                '<div class="kv"><span class="kv__k">' + esc(label) + '</span><span class="kv__v">' +
                (href ? '<a href="' + esc(href) + '" target="_blank" rel="noopener">' + esc(value) + '</a>' : esc(value)) +
                '</span></div>'
            ));
        }
        linkRow('Contact person', r.contact_name);
        linkRow('Email', r.email, r.email ? 'mailto:' + r.email : '');
        linkRow('Phone', r.phone, r.phone ? 'tel:' + String(r.phone).replace(/[^0-9+]/g, '') : '');
        linkRow('Website', r.website, r.website);
        linkRow('Instagram', r.instagram ? '@' + r.instagram : '', r.instagram ? 'https://instagram.com/' + encodeURIComponent(r.instagram) : '');
        linkRow('Facebook', r.facebook, r.facebook ? 'https://facebook.com/' + encodeURIComponent(r.facebook) : '');
        linkRow('Other social', r.social_other);
        linkRow('Address', r.address);
        linkRow('Country / region', r.country);
        wrap.appendChild(contact);

        // The shop
        var shop = el('<div class="card"><div class="card__title">The shop</div></div>');
        function kvRow(label, value) {
            if (!value) return;
            shop.appendChild(el(
                '<div class="kv"><span class="kv__k">' + esc(label) + '</span><span class="kv__v">' + esc(value) + '</span></div>'
            ));
        }
        kvRow('Services offered', r.services_label);
        kvRow('Years in business', r.years_in_business ? String(r.years_in_business) : '');
        kvRow('Business registration', r.business_reg);
        kvRow('Turnaround', r.turnaround);
        kvRow('Capacity', r.capacity);
        kvRow('Papers & finishes', r.papers);
        kvRow('Colour managed', r.color_managed ? 'Yes' : 'Not stated');
        kvRow('Delivers to customers', r.does_delivery ? 'Yes' : 'No — studio delivers');
        kvRow('Heard about us via', r.referral);
        kvRow('Submitted from', r.ip);
        if (r.sample_url) {
            shop.appendChild(el(
                '<div class="kv"><span class="kv__k">Sample work</span><span class="kv__v">' +
                '<a href="' + esc(r.sample_url) + '" target="_blank" rel="noopener">Open ↗</a></span></div>'
            ));
        }
        if (r.equipment) {
            shop.appendChild(el('<p class="hint" style="margin-bottom:0;"><strong>Equipment / lab notes</strong><br>' + esc(r.equipment) + '</p>'));
        }
        if (r.message) {
            shop.appendChild(el('<p class="hint" style="margin-bottom:0;"><strong>What they told us</strong><br>' + esc(r.message) + '</p>'));
        }
        wrap.appendChild(shop);

        if (r.status !== 'new') {
            var done = el(
                '<div class="card"><div class="card__title">Decision</div>' +
                    '<div class="kv"><span class="kv__k">Outcome</span><span class="kv__v">' +
                        esc(r.status === 'approved' ? 'Approved' : 'Declined') + '</span></div>' +
                    (r.reviewed_at ? '<div class="kv"><span class="kv__k">Reviewed</span><span class="kv__v">' +
                        esc(fmtStamp(r.reviewed_at)) + '</span></div>' : '') +
                '</div>'
            );
            if (r.review_notes) done.appendChild(el('<p class="hint" style="margin-bottom:0;">' + esc(r.review_notes) + '</p>'));
            wrap.appendChild(done);
            view.innerHTML = '';
            view.appendChild(screen);
            return;
        }

        // ── Decision ──
        var linkMode = r.approve_mode === 'link';
        var decide = el(
            '<div class="card"><div class="card__title">Decision</div>' +
                (linkMode && r.existing_user
                    ? '<p class="hint" style="margin-top:0;"><strong>' + esc(r.email) + '</strong> already belongs to the WordPress user <strong>' +
                      esc(r.existing_user.login) + '</strong>. Approving links that account instead of creating a second login.</p>'
                    : '<p class="hint" style="margin-top:0;">Approving creates the lab record <em>and</em> its dashboard login in one step.</p>') +
                '<div class="field"><label>Note (optional — kept on the application)</label><textarea id="rq-notes" rows="2"></textarea></div>' +
            '</div>'
        );

        var approve = el('<button class="btn">' + (linkMode ? 'Approve &amp; link existing login' : 'Approve &amp; create login') + '</button>');
        approve.addEventListener('click', async function () {
            if (!confirm(linkMode
                ? 'Approve ' + r.business_name + ' and link their existing WordPress account?'
                : 'Approve ' + r.business_name + '? A lab record and a new dashboard login are created and emailed.')) return;
            approve.disabled = true;
            approve.textContent = 'Approving…';
            try {
                var res = await TwellerApi.approveProviderRequest(r.id, decide.querySelector('#rq-notes').value, linkMode ? 'link' : 'create');
                toast(r.business_name + ' approved.');
                TwellerApi.fetchProviders().catch(function () {});
                refreshApplicationsCount();
                paintRequestDetail(res.request || r, res.credentials);
            } catch (e) {
                approve.disabled = false;
                approve.innerHTML = linkMode ? 'Approve &amp; link existing login' : 'Approve &amp; create login';
                toast('Could not approve: ' + e.message, 6000);
            }
        });
        decide.appendChild(approve);

        var decline = el('<button class="btn btn--danger btn--sm" style="margin-top:10px;">Decline application</button>');
        decline.addEventListener('click', async function () {
            if (!confirm('Decline ' + r.business_name + ' and email them?')) return;
            decline.disabled = true;
            decline.textContent = 'Declining…';
            try {
                var res = await TwellerApi.declineProviderRequest(r.id, decide.querySelector('#rq-notes').value);
                toast(r.business_name + ' declined.');
                refreshApplicationsCount();
                paintRequestDetail(res.request || r);
            } catch (e) {
                decline.disabled = false;
                decline.textContent = 'Decline application';
                toast('Could not decline: ' + e.message, 6000);
            }
        });
        decide.appendChild(decline);
        wrap.appendChild(decide);

        view.innerHTML = '';
        view.appendChild(screen);
    }

    // ── Economics ────────────────────────────────────────────────

    async function renderEconomics() {
        var myScreen = currentScreen();

        var cache = TwellerApi.cachedProviderSummary();
        if (cache && cache.data) {
            paintEconomics(cache.data, true);
        } else {
            view.innerHTML = '';
            view.appendChild(topbar('Economics'));
            view.appendChild(el('<div class="wrap"><div class="skeleton" style="height:120px;"></div><div class="skeleton"></div></div>'));
        }

        try {
            var data = await TwellerApi.fetchProviderSummary();
            if (currentScreen() === myScreen) paintEconomics(data, false);
        } catch (e) {
            if (!cache && currentScreen() === myScreen) {
                view.innerHTML = '';
                view.appendChild(topbar('Economics'));
                view.appendChild(el('<div class="wrap"><div class="card"><p class="empty">Could not load your print economics.<br>' +
                    esc(e.message) + '</p></div></div>'));
            }
        }
    }

    function paintEconomics(data, isStale) {
        var eco = data.economics || {};
        var period = 'month';

        var screen = el('<div class="screen"></div>');
        screen.appendChild(topbar('Economics'));
        var wrap = el('<div class="wrap"></div>');
        screen.appendChild(wrap);

        wrap.appendChild(el(
            '<p class="hint">What customers paid, what the labs are owed, and what stays with the studio. ' +
            'Every figure comes straight from the website.' + (isStale ? ' <span style="color:var(--ink-3);">Refreshing…</span>' : '') + '</p>'
        ));

        var seg = el(
            '<div class="seg">' +
                '<button class="seg__opt seg__opt--on" data-period="month">' + esc(data.month || 'This month') + '</button>' +
                '<button class="seg__opt" data-period="all_time">All time</button>' +
            '</div>'
        );
        wrap.appendChild(seg);

        var tiles = el('<div class="stats" id="eco-tiles"></div>');
        wrap.appendChild(tiles);

        var breakdown = el('<div class="card" id="eco-breakdown"><div class="card__title">By print lab</div></div>');
        wrap.appendChild(breakdown);

        function paint() {
            // Straight from the server — nothing is recomputed on the phone.
            var t = (period === 'month' ? eco.month : eco.all_time) || {};
            tiles.innerHTML =
                '<div class="stat"><div class="stat__num">' + (t.orders || 0) + '</div><div class="stat__label">Orders</div></div>' +
                '<div class="stat"><div class="stat__num" id="eco-value">' + esc(money(t.value || 0)) + '</div><div class="stat__label">Customer revenue</div></div>' +
                '<div class="stat"><div class="stat__num" id="eco-cost">' + esc(money(t.provider_cost || 0)) + '</div><div class="stat__label">Lab payouts</div></div>' +
                '<div class="stat stat--accent"><div class="stat__num" id="eco-margin">' + esc(money(t.margin || 0)) + '</div><div class="stat__label">Studio margin</div></div>';

            breakdown.innerHTML = '<div class="card__title">By print lab</div>';
            var rows = (eco.providers || []).slice().sort(function (a, b) {
                var pa = period === 'month' ? (a.month_payout || 0) : (a.all_payout || 0);
                var pb = period === 'month' ? (b.month_payout || 0) : (b.all_payout || 0);
                return pb - pa;
            });
            if (!rows.length) {
                breakdown.appendChild(el('<p class="empty">No jobs have been sent to a lab yet.</p>'));
                return;
            }
            rows.forEach(function (p) {
                var jobs = period === 'month' ? (p.month_jobs || 0) : (p.all_jobs || 0);
                var payout = period === 'month' ? (p.month_payout || 0) : (p.all_payout || 0);
                breakdown.appendChild(el(
                    '<div class="row">' +
                        '<span class="avatar avatar--sm">' + esc(initials(p.name)) + '</span>' +
                        '<span class="row__body"><div class="row__name">' + esc(p.name) + '</div>' +
                        '<div class="row__meta">' + jobs + ' job' + (jobs === 1 ? '' : 's') + '</div></span>' +
                        '<span class="row__end"><span class="kv__v">' + esc(money(payout)) + '</span></span>' +
                    '</div>'
                ));
            });
        }

        seg.querySelectorAll('.seg__opt').forEach(function (opt) {
            opt.addEventListener('click', function () {
                period = opt.getAttribute('data-period');
                seg.querySelectorAll('.seg__opt').forEach(function (x) { x.classList.remove('seg__opt--on'); });
                opt.classList.add('seg__opt--on');
                paint();
            });
        });
        paint();

        view.innerHTML = '';
        view.appendChild(screen);
    }

    // ═════════════════════════════════════════════════════════════
    //  DELIVERY SCANNER — scan a shipping label to close an order
    // ═════════════════════════════════════════════════════════════

    function renderScanner(prefillRef) {
        view.innerHTML = '';
        var screen = el('<div class="screen"></div>');
        screen.appendChild(topbar('Scan delivery'));
        var wrap = el('<div class="wrap"></div>');
        screen.appendChild(wrap);

        var card = el(
            '<div class="card"><div class="card__title">Point at the QR code</div>' +
                '<p class="hint" style="margin-top:0;">It scans on its own and marks the order delivered. If the live view struggles, tap <strong>Capture &amp; scan</strong> — a still photo reads far more reliably.</p>' +
                '<div class="scanbox"><video id="scan-video" playsinline muted></video><div class="scanbox__frame"></div></div>' +
                '<div id="scan-state" class="hint" style="text-align:center; margin:10px 0 0;">Starting camera…</div>' +
                '<button class="btn btn--dark" id="scan-shot" style="margin-top:12px;">Capture &amp; scan</button>' +
                '<button class="btn btn--ghost" id="scan-photo-btn" style="margin-top:8px;">Use a photo instead</button>' +
                '<input type="file" id="scan-photo" accept="image/*" capture="environment" style="display:none;">' +
            '</div>'
        );
        wrap.appendChild(card);

        var manual = el(
            '<div class="card"><div class="card__title">Or type the code</div>' +
                '<p class="hint" style="margin-top:0;">Type the order reference (or the full code printed under the barcode).</p>' +
                '<div class="field" style="margin-bottom:8px;"><input type="text" id="scan-manual" placeholder="TS-PRINT-XXXXXX" autocapitalize="characters"></div>' +
                '<button class="btn btn--ghost" id="scan-submit">Mark delivered</button>' +
            '</div>'
        );
        wrap.appendChild(manual);

        var stateEl = card.querySelector('#scan-state');
        var video = card.querySelector('#scan-video');
        var stream = null;
        var stopped = false;
        var busy = false;
        var sharedDetector = null;

        /**
         * Detect from a still image. Android WebViews often fail to read a
         * live <video> frame yet decode a captured bitmap fine, so this is
         * the reliable path — used by Capture & scan and by photo upload.
         */
        async function detectFromSource(src) {
            if (!window.BarcodeDetector) return null;
            if (!sharedDetector) {
                try {
                    var fmts = await window.BarcodeDetector.getSupportedFormats();
                    var want = ['qr_code', 'code_128'].filter(function (f) { return fmts.indexOf(f) !== -1; });
                    if (!want.length) return null;
                    sharedDetector = new window.BarcodeDetector({ formats: want });
                } catch (e) { return null; }
            }
            try {
                var codes = await sharedDetector.detect(src);
                if (codes && codes.length && codes[0].rawValue) return codes[0].rawValue;
            } catch (e) {}
            return null;
        }

        /** Grab the current video frame at full resolution and read it. */
        async function captureAndScan() {
            if (!stream || !video.videoWidth) {
                stateEl.textContent = 'Camera isn’t ready yet — give it a moment.';
                return;
            }
            stateEl.textContent = 'Reading the captured frame…';
            var canvas = document.createElement('canvas');
            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;
            canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);

            var found = await detectFromSource(canvas);
            if (!found) {
                try {
                    var bmp = await createImageBitmap(canvas);
                    found = await detectFromSource(bmp);
                    bmp.close && bmp.close();
                } catch (e) {}
            }
            if (found) { submitCode(found); return; }
            stateEl.textContent = 'No code found in that shot — fill the frame with the QR and try again.';
        }

        card.querySelector('#scan-shot').addEventListener('click', captureAndScan);

        card.querySelector('#scan-photo-btn').addEventListener('click', function () {
            card.querySelector('#scan-photo').click();
        });
        card.querySelector('#scan-photo').addEventListener('change', async function () {
            var file = this.files && this.files[0];
            if (!file) return;
            stateEl.textContent = 'Reading the photo…';
            var found = null;
            try {
                var bmp = await createImageBitmap(file);
                found = await detectFromSource(bmp);
                bmp.close && bmp.close();
            } catch (e) {}
            if (found) { submitCode(found); return; }
            stateEl.textContent = 'No code found in that photo — make sure the QR is sharp and fills the frame.';
        });

        function stop() {
            stopped = true;
            if (stream) {
                stream.getTracks().forEach(function (t) { t.stop(); });
                stream = null;
            }
        }

        // Leaving the screen must always release the camera.
        window.addEventListener('popstate', stop, { once: true });
        document.querySelectorAll('.tab').forEach(function (b) {
            b.addEventListener('click', stop, { once: true });
        });

        async function submitCode(code) {
            if (busy) return;
            code = String(code || '').trim();
            if (!code) return;
            busy = true;
            stateEl.textContent = 'Checking ' + code.split('|')[0] + '…';
            try {
                var res = await TwellerApi.scanPrintDelivery(code);
                stop();
                var ref = res.order_ref || code.split('|')[0];
                if (res.already_delivered) {
                    toast(ref + ' was already marked delivered.', 4500);
                } else {
                    toast('✓ ' + ref + ' delivered — customer emailed.', 4500);
                }
                refreshPrintsBadge();
                stateEl.innerHTML = '<strong style="color:var(--green);">✓ ' + esc(ref) + ' — delivered</strong>';
                busy = false;
            } catch (e) {
                busy = false;
                stateEl.innerHTML = '<span style="color:var(--red);">' + esc(e.message) + '</span>';
                toast('Could not mark delivered: ' + e.message, 5000);
            }
        }

        if (prefillRef) {
            manual.querySelector('#scan-manual').value = prefillRef;
        }
        manual.querySelector('#scan-submit').addEventListener('click', function () {
            submitCode(manual.querySelector('#scan-manual').value);
        });

        // Camera + barcode detection (Chrome/Android WebView ships BarcodeDetector)
        (async function startCamera() {
            if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
                stateEl.textContent = 'No camera available — type the code below.';
                return;
            }
            var detector = null;
            if (window.BarcodeDetector) {
                try {
                    var formats = await window.BarcodeDetector.getSupportedFormats();
                    // QR first: phone cameras lock onto it far more
                    // reliably than a thin 1-D barcode.
                    var want = ['qr_code', 'code_128'].filter(function (f) { return formats.indexOf(f) !== -1; });
                    if (want.length) detector = new window.BarcodeDetector({ formats: want });
                } catch (e) {}
            }
            if (!detector) {
                stateEl.textContent = 'This device can’t scan codes automatically — capture a photo or type the code below.';
                return;
            }

            try {
                stream = await navigator.mediaDevices.getUserMedia({
                    video: { facingMode: 'environment' }, audio: false
                });
            } catch (e) {
                // Name the actual cause — "blocked" sent people hunting in
                // browser settings when the app itself lacked the permission.
                var why = (e && e.name) || '';
                if (why === 'NotAllowedError') {
                    stateEl.textContent = 'Camera permission denied. Allow camera for Tweller Bookings in Android Settings → Apps → Permissions, then reopen this screen.';
                } else if (why === 'NotFoundError' || why === 'OverconstrainedError') {
                    stateEl.textContent = 'No back camera found — type the code below.';
                } else if (why === 'NotReadableError') {
                    stateEl.textContent = 'The camera is in use by another app. Close it and try again.';
                } else {
                    stateEl.textContent = 'Camera unavailable (' + (why || 'unknown') + ') — type the code below.';
                }
                return;
            }
            if (stopped) { stop(); return; }

            video.srcObject = stream;
            await video.play().catch(function () {});
            stateEl.textContent = 'Looking for a QR code…';

            (function tick() {
                if (stopped || busy) {
                    if (!stopped) setTimeout(tick, 400);
                    return;
                }
                detector.detect(video).then(function (codes) {
                    if (codes && codes.length && codes[0].rawValue) {
                        submitCode(codes[0].rawValue);
                    }
                }).catch(function () {}).then(function () {
                    if (!stopped) setTimeout(tick, 350);
                });
            })();
        })();

        view.appendChild(screen);
    }

    // ═════════════════════════════════════════════════════════════
    //  UPLOADS — persistent queue
    // ═════════════════════════════════════════════════════════════

    var cards = {}, drawing = 0;
    function atQueue() { return activeTabName() === 'queue' && !navStack.length; }

    async function renderQueue() {
        var mine = ++drawing, again = view.querySelector('.qscreen');
        if (!again) view.innerHTML =
            '<div class="screen">' +
                '<header class="hdr"><div class="hdr__kicker">Tweller Studios</div><div class="hdr__title">Uploads</div></header>' +
                '<div class="wrap"><div class="skeleton"></div></div>' +
            '</div>';

        var items = await qAll();
        var pending = items.filter(function (i) { return i.status !== 'done'; });
        function isFullSize(i) { return i.type === 'gallery' || i.type === 'original'; }
        function bytes(a) { return a.reduce(function (n, i) { return n + (i.size || 0); }, 0); }
        // RAWs are apart: they are big, and only go while the drive is there too
        var raws = pending.filter(function (i) { return i.type === 'raw'; });
        pending = pending.filter(function (i) { return i.type !== 'raw'; });
        var proofBytes = pending.filter(function (i) { return !isFullSize(i); }).reduce(function (a, i) { return a + (i.size || 0); }, 0);
        var galleryBytes = pending.filter(isFullSize).reduce(function (a, i) { return a + (i.size || 0); }, 0);
        var conn = await connectionType();
        if (mine !== drawing || !atQueue()) return;

        var screen = el('<div class="screen qscreen"></div>');
        screen.appendChild(el(
            '<header class="hdr"><div class="hdr__kicker">Tweller Studios</div><div class="hdr__title">Uploads</div></header>'
        ));
        var wrap = el('<div class="wrap"></div>');
        screen.appendChild(wrap);

        // Group items by session + type
        var groups = {};
        items.forEach(function (i) { (groups[keyOf(i)] = groups[keyOf(i)] || []).push(i); });
        state.tasks.forEach(function (t) { if (t.code && !groups[t.code + '|' + t.type]) groups[t.code + '|' + t.type] = []; });
        var before = loadJobs().filter(function (j) { return !groups[j.code + '|' + j.type]; });
        cards = {};

        if (!Object.keys(groups).length && !before.length) {
            wrap.appendChild(el(
                '<div class="card"><p class="empty">Nothing queued.<br>Choose photos in <strong>Drive</strong>, or open a client and use <strong>Upload for Culling</strong> or <strong>Upload to Gallery</strong>.</p></div>'
            ));
            view.innerHTML = '';
            view.appendChild(screen);
            return;
        }

        var connLabel = conn === 'wifi' ? 'Wi-Fi'
            : conn === 'cellular' ? 'mobile data' + (state.deadWifi ? ', because this Wi-Fi has no internet' : '')
            : conn === 'none' ? (state.deadWifi ? 'this Wi-Fi has no internet and mobile data is off' : 'no internet') : 'unknown';
        var waits = pending.filter(function (i) { return i.auto; }).length;
        if (pending.length || raws.length) wrap.appendChild(el(
            '<div class="q-summary">' +
                (pending.length || !raws.length ? '<strong>' + pending.length + '</strong> files waiting · exactly <strong>' + fmtMB(proofBytes + galleryBytes) + '</strong>' : '') +
                (proofBytes && galleryBytes ? '<br>' + fmtMB(proofBytes) + ' proofs and previews · ' + fmtMB(galleryBytes) + ' full quality' : '') +
                (raws.length ? (pending.length ? '<br>' : '') + '<strong>' + raws.length + '</strong> RAWs waiting · <strong>' + fmtGB(bytes(raws)) + '</strong>. They need the drive and the internet together.' : '') +
                '<br>Connection: <strong>' + connLabel + '</strong>' +
                (state.settings.wifiOnly ? ' · Wi-Fi-only is ON' : '') +
                (waits && conn !== 'wifi' ? '<br>' + (waits === pending.length ? 'They upload' : waits + ' of them upload') + ' by themselves when this phone is on Wi-Fi with internet and the app is open.' : '') +
            '</div>'
        ));

        if (pending.length) {
            var startBtn = el('<button class="btn" id="q-start">Upload ' + pending.length + ' files now</button>');
            startBtn.addEventListener('click', async function () {
                if (state.up) stopUp();
                else {
                    // More may have been copied since this was drawn
                    var wait = (await qAll()).filter(function (i) { return i.status !== 'done' && i.type !== 'raw'; });
                    startUpload(wait, await connectionType(), bytes(wait));
                }
            });
            wrap.appendChild(startBtn);
        }
        if (raws.length) {
            var rawBtn = el('<button class="btn' + (pending.length ? ' btn--dark' : '') + '" id="' + (pending.length ? 'q-raws' : 'q-start') + '">Upload ' + count(raws.length, 'RAW') + ' · ' + fmtGB(bytes(raws)) + '</button>');
            rawBtn.addEventListener('click', async function () {
                if (state.up) { stopUp(); return; }
                startUpload(raws, await connectionType(), bytes(raws));
            });
            if (!state.up || !pending.length) wrap.appendChild(rawBtn);
        }

        // One card for each client's upload: what is going on first, then what waits, then what is done.
        function rank(key) {
            var code = key.split('|')[0], type = key.split('|')[1];
            if (state.up && state.up.item && keyOf(state.up.item) === key) return 0;
            if (taskFor(code, type)) return 1;
            return groups[key].some(function (i) { return i.status !== 'done'; }) ? 2 : 3;
        }
        Object.keys(groups).sort(function (a, b) { return rank(a) - rank(b); }).forEach(function (key) {
            cards[key] = jobCard(key, groups[key]);
            wrap.appendChild(cards[key]);
        });

        // What comes next, for each client whose photos are all up
        function finished(type, make) {
            Object.keys(groups).forEach(function (key) {
                var arr = groups[key], code = key.split('|')[0];
                if (key.split('|')[1] === type && arr.length && !taskFor(code, type) && arr.every(function (i) { return i.status === 'done'; })) make(arr, code, arr[0].client || 'client', cards[key]);
            });
        }
        async function clear(arr) {
            for (var i of arr) await qDelete(i.id);
            await refreshBadge();
        }

        finished('proof', function (arr, code, who, card) {
            var readyBtn = el('<button class="btn btn--dark">✉ Email ' + esc(who) + ': proofs ready to choose</button>');
            readyBtn.addEventListener('click', async function () {
                readyBtn.disabled = true;
                readyBtn.textContent = 'Sending...';
                try {
                    await tellClient(code);
                    if (atQueue()) renderQueue();
                } catch (e) {
                    readyBtn.disabled = false;
                    readyBtn.textContent = 'Retry: notify ' + who;
                    toast('Could not mark ready: ' + e.message, 5000);
                }
            });
            card.appendChild(readyBtn);
        });

        finished('gallery', function (arr, code, who, card) {
            var viewBtn = el('<button class="btn btn--ghost">' + ICONS.gallery + ' View ' + esc(who) + '’s gallery before sending</button>');
            viewBtn.addEventListener('click', function () {
                push(function () { renderGalleryManage(code, arr[0].client || 'Gallery'); });
            });
            card.appendChild(viewBtn);

            var delivBtn = el('<button class="btn btn--dark">✉ Mark delivered — send ' + esc(who) + ' the gallery</button>');
            delivBtn.addEventListener('click', async function () {
                if (!confirm('Send ' + who + ' the delivery email with the gallery link?')) return;
                delivBtn.disabled = true;
                delivBtn.textContent = 'Sending...';
                try {
                    await TwellerApi.advanceStage(code, 'delivered', 'Delivered from mobile app');
                    loadJobs().forEach(function (j) { if (j.code === code && j.type === 'gallery') { j.told = j.seen = true; } });
                    saveJobs();
                    await clear(arr);
                    toast('Delivered. ' + who + ' has the gallery.');
                    if (atQueue()) renderQueue();
                } catch (e) {
                    delivBtn.disabled = false;
                    delivBtn.textContent = 'Retry: mark delivered';
                    toast('Could not mark delivered: ' + e.message, 5000);
                }
            });
            card.appendChild(delivBtn);
        });

        // White background sets: back to each client's set once their photos are up
        var sets = {};
        items.forEach(function (i) {
            if (i.type === 'preview' || i.type === 'original') (sets[i.code] = sets[i.code] || []).push(i);
        });
        Object.keys(sets).forEach(function (code) {
            if (taskFor(code, 'preview') || taskFor(code, 'original') || sets[code].some(function (i) { return i.status !== 'done'; })) return;
            var b = el('<button class="btn btn--dark">Open ' + esc(sets[code][0].client || 'client') + '’s white background set</button>');
            b.addEventListener('click', async function () {
                for (var i = 0; i < sets[code].length; i++) await qDelete(sets[code][i].id);
                refreshBadge();
                push(function () { renderOriginals({ session: { tracking_code: code, client_name: sets[code][0].client } }); });
            });
            cards[keyOf(sets[code][0])].appendChild(b);
        });

        if (before.length) {
            wrap.appendChild(el('<div class="card__title job-label">Uploaded before</div>'));
            before.forEach(function (j) { wrap.appendChild(pastCard(j)); });
        }
        var clearBtn = el('<button class="btn btn--danger">Clear queue</button>');
        clearBtn.addEventListener('click', async function () {
            if (!confirm('Remove everything from the queue? Files already uploaded stay on the website.')) return;
            for (var i = 0; i < items.length; i++) await qDelete(items[i].id);
            refreshBadge();
            renderQueue();
        });
        if (!state.up && !state.tasks.length && items.length) wrap.appendChild(clearBtn);

        var y = window.scrollY;
        view.innerHTML = '';
        view.appendChild(screen);
        if (again) window.scrollTo(0, y);
        Object.keys(cards).forEach(function (k) { cards[k]._look(); });
        if (state.up) paintUp();
    }

    /** One client's upload, with its photos. Tap one to open it. */
    function jobCard(key, items) {
        var code = key.split('|')[0], type = key.split('|')[1], raw = type === 'raw', all = false, FEW = 9;
        var who = (items[0] || taskFor(code, type) || {}).client || code;
        var card = el('<div class="card job"><div class="job__head"><span class="avatar">' + esc(initials(who)) + '</span><span class="job__who"><span class="row__name">' + esc(who) + '</span><span class="row__meta">' + esc(TYPES[type].name) + '</span></span><span class="pill"></span></div>' +
            '<div class="progress"><div class="progress__bar"></div></div><p class="job__line"></p><div class="job__pics"></div><p class="q-item__err" hidden></p></div>');
        var grid = card.querySelector('.job__pics'), more = el('<button class="job__p job__more"></button>'), byId = {};
        var eye = new IntersectionObserver(function (es) { es.forEach(function (e) { if (e.isIntersecting) { eye.unobserve(e.target); fill(e.target); } }); }, { rootMargin: '200px 0px' });
        function fill(t) { smallOf(t._item).then(function (u) { t.querySelector('.job__img').innerHTML = '<img src="' + u + '" alt="">'; }, function () {}); }
        function tile(i) {
            var t = byId[i.id] = el('<button class="job__p" aria-label="' + esc(i.filename) + '"><span class="job__img">' + ICONS.gallery + '</span><span class="job__st"></span></button>');
            t._item = i;
            t.addEventListener('click', function () { openQueued(items, items.indexOf(t._item)); });
            grid.insertBefore(t, more.parentNode === grid ? more : null);
            mark(t);
            if (card.isConnected) eye.observe(t);
        }
        function mark(t) {
            var i = t._item, now = state.up && state.up.item && state.up.item.id === i.id && i.status === 'pending';
            t.className = 'job__p job__p--' + (now ? 'now' : i.status);
            t.querySelector('.job__st').textContent = now ? '' : i.status === 'done' ? '✓' : i.status === 'error' ? '!' : '';
        }
        function lay() {
            items.forEach(function (i, n) { if (!byId[i.id] && (all || n < FEW)) tile(i); });
            var rest = items.length - Object.keys(byId).length;
            if (rest > 0) { more.innerHTML = '<span>+' + rest + '</span>'; more.setAttribute('aria-label', 'Show all ' + items.length); grid.appendChild(more); } else more.remove();
        }
        more.addEventListener('click', function () { all = true; more.remove(); lay(); });
        lay();
        card._look = function () { Object.keys(byId).forEach(function (k) { eye.observe(byId[k]); }); };
        card._put = function (i) {
            var at = items.findIndex(function (x) { return x.id === i.id; });
            if (at === -1) items.push(i); else items[at] = i;
            if (byId[i.id]) byId[i.id]._item = i;
            lay();
            card._paint();
        };
        card._paint = function () {
            var feed = feedFor(key), task = feed ? null : taskFor(code, type), up = feed || state.up && state.up.item && keyOf(state.up.item) === key ? state.up : null;
            var all = items.length + (feed ? feed.of - feed.items.length : 0);
            var done = items.filter(function (i) { return i.status === 'done'; }).length, bad = items.filter(function (i) { return i.status === 'error'; });
            var left = items.reduce(function (n, i) { return n + (i.status === 'done' ? 0 : i.size || 0); }, 0), noun = raw ? 'RAWs' : 'photos';
            var is = task ? [task.pill || 'Copying', 'gold'] : up ? ['Uploading', 'blue'] : done === items.length ? ['Uploaded', 'green'] : bad.length && bad.length + done === items.length ? [bad.length + ' failed', 'red'] : ['Waiting', 'gray'];
            var pill = card.querySelector('.pill');
            pill.className = 'pill pill--' + is[1];
            pill.textContent = is[0];
            card.querySelector('.progress__bar').style.width = Math.round(100 * (task ? taskPart(task) : all ? (done + (up && up.part || 0)) / all : 0)) + '%';
            card.querySelector('.progress').hidden = !task && done === all;
            card.querySelector('.job__line').textContent = (task ? taskText(task) + (task.part ? ' · ' + Math.floor(task.part * 100) + '%' : '') + (done ? '. ' : '') : '') +
                (task && !done ? '' : done === all ? done + ' ' + noun + ' uploaded' : done + ' of ' + all + ' uploaded' + (feed ? '' : ' · ' + (raw ? fmtGB(left) : fmtMB(left)) + ' to go'));
            var err = card.querySelector('.q-item__err');
            err.hidden = !bad.length;
            if (bad.length) err.textContent = bad[0].filename + ': ' + bad[0].error + (bad.length > 1 ? ' (and ' + (bad.length - 1) + ' more)' : '');
            Object.keys(byId).forEach(function (k) { mark(byId[k]); });
        };
        card.setAttribute('data-live', '');
        card._live = card._paint;
        card._paint();
        return card;
    }
    /** A photo that was just copied, or has changed, on its card. */
    function intoCard(item) {
        if (!atQueue()) return;
        var c = cards[keyOf(item)];
        if (item.type === 'raw' && item.status === 'done') return;   // out of the queue already
        if (c && c.isConnected) c._put(item);
        else renderQueue();
    }
    function openQueued(items, at) {
        if (items[at].type !== 'raw') return openViewer(items.map(function (i) { return { blob: i.blob, label: i.filename }; }), at);
        if (!TwellerWD.canRead(items[at].wdPath)) { toast('RAWs stay on the drive or card. Connect it to look at this one.', 5000); return; }
        openViewer(items.map(function (i) { return { file: { path: i.wdPath, name: i.filename, size: i.size }, label: i.filename }; }), at, true);
    }

    /** An upload that is finished and out of the queue. */
    function pastCard(j) {
        var d = new Date(j.at);
        var c = el('<button class="card job job--past"><span class="job__head"><span class="avatar">' + esc(initials(j.client)) + '</span><span class="job__who"><span class="row__name">' + esc(j.client || j.code) + '</span><span class="row__meta">' + esc(TYPES[j.type].name) + '</span></span><span class="pill pill--green">' + (j.told ? 'Client emailed' : 'Uploaded') + '</span></span>' +
            (j.pics.length ? '<span class="job__pics">' + j.pics.map(function (p) { return '<span class="job__p"><span class="job__img"><img src="' + p + '" alt=""></span></span>'; }).join('') + '</span>' : '') +
            '<span class="job__line">' + esc(jobCount(j) + ' · ' + d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + ', ' + fmtTime(d)) + '</span></button>');
        c.addEventListener('click', function () { seenJob(j.id); openJob(j); });
        return c;
    }

    async function startUpload(pending, conn, totalBytes) {
        if (state.up) return;
        if (conn === 'none') { toast(state.deadWifi ? 'This Wi-Fi has no internet. Turn on mobile data, or go back to your normal Wi-Fi.' : 'No internet. Connect to Wi-Fi or mobile data first.', 5000); return; }
        if (conn === 'cellular' && !confirm((state.deadWifi ? 'This Wi-Fi has no internet, so this uses your mobile data.' : 'You are on mobile data.') +
            (state.settings.wifiOnly ? ' "Upload on Wi-Fi only" is on.' : '') + '\n\nThe upload is exactly ' + fmtMB(totalBytes) + '. Upload now?')) return;
        sendAll(pending, conn === 'cellular', false);
    }

    function stopUp() {
        state.up.stop = 'user';
        if (state.up.part !== undefined) TwellerWD.stopUpload();
        if (state.up.feed) state.up.feed.wake();
        paintUp();
    }

    /** What came from the drive or was added without internet goes by itself on Wi-Fi with internet. Never on mobile data. */
    async function autoSend() {
        if (state.up || await connectionType() !== 'wifi') return;
        var items = (await qAll()).filter(function (i) { return i.auto && i.status === 'pending' && (i.type !== 'raw' || TwellerWD.canRead(i.wdPath)); });
        if (items.length && !state.up) sendAll(items, false, true);
    }

    function sendOne(item, up) {
        if (item.type === 'raw') return sendRaw(item, up);
        if (item.type === 'gallery') return TwellerApi.uploadGalleryPhoto(item.code, item.blob, item.filename);
        if (item.type === 'preview') return TwellerApi.uploadOriginalPreview(item.code, item.blob, item.filename);
        if (item.type === 'original') return TwellerApi.uploadOriginal(item.code, item.blob, item.filename);
        return TwellerApi.uploadProof(item.code, item.blob, item.filename, item.original || item.filename);
    }

    /** Photos that go up while the rest are still being made ready: put() each one, then end(). `of` is how many there will be. */
    function startFeed(key, of) {
        var f = { key: key, of: of, items: [], open: true, wake: function () {} };
        f.set = function (n) { f.of = n; if (state.up && state.up.feed === f) { state.up.of = n; paintNow(); } };
        f.put = function (i) { f.items.push(i); f.wake(); };
        f.end = function () { f.open = false; f.wake(); };
        return f;
    }

    /** One after another, wherever the person is in the app. Stops, with the rest still waiting, when the internet goes. */
    async function sendAll(items, mobileOk, quiet, feed) {
        var up = state.up = { at: 0, of: feed ? feed.of : items.length, stop: '', feed: feed }, ok = 0, failed = 0, onServer = 0, already = 0, onSite = {};
        async function allowed() {
            var way = await connectionType();
            if (way === 'none') up.stop = 'net';
            else if (way === 'cellular' && !mobileOk) up.stop = 'mobile';
            return !up.stop;
        }
        // What clients are waiting for goes before the RAWs
        if (!feed) items = items.filter(function (i) { return i.type !== 'raw'; }).concat(items.filter(function (i) { return i.type === 'raw'; }));
        items.forEach(function (i) { i.status = 'pending'; delete i.error; });
        TwellerWD.askNotify();
        keepAwake();
        paintUp();
        for (;; up.at++) {
            while (feed && feed.open && up.at >= items.length && !up.stop) await new Promise(function (r) { feed.wake = r; });
            if (up.at >= items.length || !await allowed()) break;
            var item = up.item = items[up.at], sent = null;
            smallOf(item).then(function (it, u) { if (up.item === it) { up.pic = u; paintNow(); } }.bind(null, item), function () {});
            paintUp();
            for (var go = 1; go <= 3; go++) {
                try {
                    // Added while the website was out of reach, or its last answer never arrived: see if it has it.
                    if ((item.type || 'proof') === 'proof' && (item.unchecked || go > 1)) {
                        if (!onSite[item.code] || go > 1) onSite[item.code] = await TwellerApi.proofFilenames(item.code).catch(function (e) { if (e.network) throw e; return []; });
                        if (onSite[item.code].indexOf(item.filename) !== -1) { item.status = 'done'; if (go === 1) already++; else ok++; break; }
                    }
                    sent = await sendOne(item, up);
                    item.status = 'done';
                    if (sent && sent.already) already++; else ok++;
                    if (sent && sent.stored === 'server') onServer++;
                    break;
                } catch (e) {
                    if (e.drive) { up.stop = up.stop || 'drive'; break; }
                    if (!e.network || (go === 3 && e.code === 'again')) { item.status = 'error'; item.error = e.message; failed++; break; }
                    if (up.stop) break;
                    if (go < 3) await new Promise(function (r) { setTimeout(r, 2500 * go); });
                    else up.stop = up.stop || 'net';
                    if (go < 3 && !await allowed()) break;
                }
            }
            if (item.type === 'raw' && item.status === 'done') await qDelete(item.id);   // nothing more to do for these
            else if (item.status !== 'pending') await qPut(item);
            if (item.status === 'done') await noteJob(item);
            await refreshBadge();
            paintUp(item);
            if (item.status !== 'pending' && !(feed && feed.open) && !items.some(function (i) { return i.status === 'pending' && keyOf(i) === keyOf(item); })) await checkReady(item.code, item.type || 'proof');
            if (up.stop) break;
        }
        state.up = null;
        keepAwake();
        refreshBadge();
        var left = items.filter(function (i) { return i.status === 'pending'; }).length + (feed ? Math.max(0, feed.of - items.length) : 0), who = (items[0] || {}).client;
        var one = who && items.every(function (i) { return i.client === who; });
        if (ok || already || failed || !quiet) {
            var raw = items.every(function (i) { return i.type === 'raw'; });
            toast((ok ? (raw ? count(ok, 'RAW') : nPhotos(ok)) + ' uploaded' + (one ? ' for ' + who : '') + '. ' : '') + (already ? already + (raw ? ' already in your photo storage. ' : ' already on the website. ') : '') +
                (failed ? failed + ' failed. Open Uploads to try again. ' : '') +
                (left ? left + (up.stop === 'user' ? ' left in Uploads.' : up.stop === 'mobile' ? ' waiting for Wi-Fi.' : up.stop === 'drive' ? ' waiting for the drive or card.' : ' waiting: no internet.') : ''), 5000);
        }
        if (onServer) warnOnServer(onServer);
        if (activeTabName() === 'queue' && !navStack.length) renderQueue();
        // Added while these were going
        if (!left && !failed && !(feed && feed.open)) autoSend();
    }

    /** The Uploads screen and the bar follow along. */
    function paintUp(item) {
        var up = state.up, btn = document.getElementById('q-start');
        paintNow();
        if (item) intoCard(item);
        var card = up.item && cards[keyOf(up.item)];
        if (card && card.isConnected) card._paint();
        if (btn) btn.textContent = up.stop === 'user' ? 'Stopping...' : 'Uploading ' + Math.min(up.at + 1, up.of) + ' of ' + up.of + (up.part ? ' · ' + Math.floor(up.part * 100) + '%' : '') + ' · Stop';
    }

    // Uploads that reached the website but not the bucket. Only worth saying
    // when a bucket is in use.
    async function warnOnServer(n) {
        try { if (!(await TwellerApi.fetchStorage()).active) return; } catch (e) { return; }
        toast((n === 1 ? '1 photo is' : n + ' photos are') + ' on the website for now. Your photo storage could not be reached, so ' + (n === 1 ? 'it' : 'they') + ' will move there later.', 7000);
    }

    // Where the photo files are: the website's Photo Storage page, in the app.
    async function renderStorage() {
        var mine = currentScreen(), title = 'Photo storage';
        view.innerHTML = '';
        view.appendChild(topbar(title));
        view.appendChild(el('<div class="wrap"><div class="skeleton" style="height:220px;"></div></div>'));
        var d;
        try { d = await TwellerApi.fetchStorage(); } catch (e) {
            if (currentScreen() !== mine) return;
            view.innerHTML = '';
            view.appendChild(topbar(title));
            view.appendChild(el('<div class="wrap"><div class="card"><p class="empty">' + (/HTTP 404|No route/i.test(e.message) ? 'Your website needs the Tweller Bookings plugin 3.93.0 or later.' : 'Could not load this.<br>' + esc(e.message)) + '</p></div></div>'));
            return;
        }
        if (currentScreen() !== mine) return;
        view.innerHTML = '';
        var screen = el('<div class="screen"></div>'), wrap = el('<div class="wrap"></div>');
        screen.appendChild(topbar(title));
        screen.appendChild(wrap);
        view.appendChild(screen);
        var card = el('<div class="card"></div>'), running = false, moved = 0;
        wrap.appendChild(card);
        var num = function (n) { return Number(n).toLocaleString('en-US'); };
        var gb = function (b) { return b >= 1073741824 ? (b / 1073741824).toFixed(1) + ' GB' : Math.round(b / 1048576) + ' MB'; };

        function draw(note) {
            var c = d.counts, cu = c.culling, all = c.s3 + c.local, pct = all ? Math.floor(100 * c.s3 / all) : 0;
            var line = function (name, there, here) { return '<div class="kv"><span class="kv__k">' + name + '</span><span class="kv__v">' + num(there) + ' in storage' + (here ? '<br>' + num(here) + ' on the website' : '') + '</span></div>'; };
            card.innerHTML = '<div class="card__title">' + esc(d.active ? d.provider + ' · ' + d.bucket : 'Not switched on') + '</div>' +
                '<div class="tree-stats"><span><strong>' + num(c.s3) + '</strong>in storage</span><span><strong>' + num(c.local) + '</strong>on the website</span><span><strong>' + (d.free === null ? '—' : gb(d.free)) + '</strong>free on the website</span></div>' +
                '<div class="progress"><div class="progress__bar" style="width:' + pct + '%"></div></div>' +
                line('Culling photos', cu.s3, cu.local) + line('Gallery photos', c.s3 - cu.s3, c.local - cu.local) +
                (c.raws && c.raws.count ? '<div class="kv"><span class="kv__k">RAW files</span><span class="kv__v">' + num(c.raws.count) + ' in storage<br>' + gb(c.raws.bytes) + '</span></div>' : '') +
                (c.s3_bytes ? '<div class="kv"><span class="kv__k">Space used by photos</span><span class="kv__v">' + gb(c.s3_bytes) + '</span></div>' : '') +
                '<p class="hint st-note"></p>';
            card.querySelector('.st-note').textContent = note || (!d.active ? 'New photos are kept on the website. Switch storage on in your website under Tweller Bookings > Photo Storage.'
                : running ? 'Moving now. ' + num(moved) + ' moved so far. Keep this screen open.'
                : d.paused ? 'Paused. Older photos stay where they are. New uploads still go to storage.'
                : c.local && c.local <= c.recent ? 'Only photos uploaded in the last 10 minutes are left. They can move after that.'
                : c.local ? (d.auto_move ? 'Older photos move by themselves, a batch every few minutes.' : 'Older photos stay on the website until you move them.')
                : 'Every photo is in storage. New uploads go straight there.');
            if (d.last_error && c.local) card.appendChild(el('<p class="q-item__err">Last problem: ' + esc(d.last_error) + '</p>'));
            if (!d.active) return;
            var button = function (label, cls, fn) { var b = el('<button class="btn ' + cls + '">' + label + '</button>'); b.addEventListener('click', function () { b.disabled = true; fn(); }); card.appendChild(b); };
            if (running) return button('Stop', 'btn--ghost', function () { running = false; });
            if (d.paused) return button('Resume moving', 'btn--dark', function () { act('resume'); });
            if (c.stuck) button('Try the ' + c.stuck + ' stuck again', 'btn--ghost', function () { act('retry', move); });
            if (c.local > c.recent) button('Move them now', 'btn--dark', move);
            if (c.local && d.auto_move) button('Pause moving', 'btn--ghost', function () { act('pause'); });
        }
        async function act(what, then) {
            try { d = await TwellerApi.storageDo(what); } catch (e) { return draw('That did not work: ' + e.message); }
            if (then) then(); else draw();
        }
        async function move() {
            running = true; moved = 0; draw();
            while (running && currentScreen() === mine) {
                try { d = await TwellerApi.storageDo('move'); } catch (e) { running = false; return draw('Stopped: ' + e.message); }
                moved += d.run.moved;
                if (d.run.errors.length && !d.run.moved) { running = false; return draw('Stopped.'); }
                if (d.paused || d.counts.local <= d.counts.recent || (!d.run.moved && !d.run.busy)) break;
                draw();
                if (d.run.busy) await new Promise(function (r) { setTimeout(r, 4000); });
            }
            running = false;
            draw();
            if (moved) toast(num(moved) + (moved === 1 ? ' photo' : ' photos') + ' moved to storage.');
        }
        draw();
    }

    // ═════════════════════════════════════════════════════════════
    //  SETTINGS
    // ═════════════════════════════════════════════════════════════

    // Who uses Send a Gift and how much: totals, 30 days, and every person.
    function treeInsights(wrap, x) {
        var t = x.totals, day = function (d) { return new Date(d + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' }); };
        var plural = function (n, one) { return n + ' ' + one + (n === 1 ? '' : 's'); };
        function chart(title, k) {
            var max = 1, sum = 0;
            x.days.forEach(function (d) { max = Math.max(max, d[k]); sum += d[k]; });
            return '<div class="tree-chart"><p><strong>' + title + '</strong><span class="tree-tip">' + sum + ' in 30 days</span></p><div class="tree-plot" data-sum="' + sum + ' in 30 days">' +
                x.days.map(function (d) { return '<button aria-label="' + esc(day(d.day) + ': ' + d[k]) + '"><i style="height:' + (100 * d[k] / max).toFixed(1) + '%"></i></button>'; }).join('') +
                '</div><div class="tree-axis"><span>' + esc(day(x.days[0].day)) + '</span><span>' + esc(day(x.days[x.days.length - 1].day)) + '</span></div></div>';
        }
        var card = el('<div class="card"><div class="card__title">How it\'s going</div><div class="tree-stats">' +
            [[t.people, 'people'], [t.by_hand, 'wrapped by hand'], [t.custom, 'own ideas'], [t.photos, 'with a picture'], [t.right_away, 'open right away'], [x.days.reduce(function (a, d) { return a + d.visits; }, 0), 'visits, 30 days']].map(function (s) { return '<span><strong>' + s[0] + '</strong>' + s[1] + '</span>'; }).join('') +
            '</div>' + chart('Gifts sent', 'gifts') + chart('Trees made', 'trees') +
            (x.items.length ? '<p class="tree-top">Most given: ' + esc(x.items.slice(0, 3).map(function (i) { return i.name + ' (' + i.n + ')'; }).join(', ')) + '</p>' : '') + '</div>');
        card.addEventListener('click', function (e) {
            var b = e.target.closest('.tree-plot button');
            if (!b) return;
            var on = b.classList.contains('on'), plot = b.parentNode;
            plot.querySelectorAll('.on').forEach(function (o) { o.classList.remove('on'); });
            if (!on) b.classList.add('on');
            plot.parentNode.querySelector('.tree-tip').textContent = on ? plot.dataset.sum : b.getAttribute('aria-label');
        });
        wrap.appendChild(card);

        var people = el('<div class="card"><div class="card__title">People (' + t.people + ')</div>' + (x.people.length > 8 ? '<input class="input" type="search" placeholder="Find a name or email" aria-label="Find a name or email">' : '') + '<div class="tree-people"></div></div>');
        var box = people.querySelector('.tree-people'), all = false;
        function draw(q) {
            box.innerHTML = '';
            var hits = x.people.filter(function (p) { return !q || (p.name + ' ' + p.email).toLowerCase().indexOf(q) >= 0; });
            (all || q ? hits : hits.slice(0, 8)).forEach(function (p) {
                var did = [];
                if (p.sent) did.push('sent ' + plural(p.sent, 'gift'));
                if (p.trees) did.push(plural(p.trees, 'tree'));
                if (p.trees) did.push('got ' + plural(p.got, 'gift'));
                var row = el('<button class="row portal-row"><span class="row__body"><span class="row__name">' + esc(p.name) + '</span><span class="row__meta">' + esc(did.join(' · ')) + '</span></span><span class="row__chev">' + ICONS.chev + '</span></button>');
                row.addEventListener('click', function () {
                    var info = [p.email || 'No email given', 'Trees made: ' + p.trees, 'Gifts sent: ' + p.sent + (p.to.length ? ' (to ' + p.to.join(', ') + ')' : ''), 'Wrapped by hand: ' + p.by_hand, 'Gifts received: ' + p.got + ', opened: ' + p.opened, 'First seen: ' + fmtStamp(p.first), 'Last active: ' + fmtStamp(p.last)];
                    var b = [];
                    if (p.email) b.push({ label: 'Send an email', cls: 'btn--dark', fn: function () { openExternal('mailto:' + p.email); } });
                    b.push({ label: 'Close' });
                    sheet(p.name, b);
                    var h = document.querySelector('.sheet__title');
                    if (h) h.insertAdjacentHTML('afterend', '<div class="tree-info">' + info.map(function (l) { return '<p>' + esc(l) + '</p>'; }).join('') + '</div>');
                });
                box.appendChild(row);
            });
            if (!hits.length) box.appendChild(el('<p class="empty">' + (q ? 'Nobody by that name.' : 'Nobody yet.') + '</p>'));
            if (!all && !q && hits.length > 8) {
                var more = el('<button class="btn btn--ghost" style="margin-top:10px;">Show everyone</button>');
                more.addEventListener('click', function () { all = true; draw(''); });
                box.appendChild(more);
            }
        }
        var find = people.querySelector('input');
        if (find) find.addEventListener('input', function () { draw(find.value.trim().toLowerCase()); });
        draw('');
        wrap.appendChild(people);
    }

    // The public Christmas tree page: numbers, switches and the trees people made.
    async function renderTrees() {
        var mine = currentScreen(), title = 'Send a Gift';
        view.innerHTML = '';
        view.appendChild(topbar(title));
        view.appendChild(el('<div class="wrap"><div class="skeleton" style="height:240px;"></div></div>'));
        var d;
        try { d = await TwellerApi.fetchTrees(); } catch (e) {
            if (currentScreen() !== mine) return;
            view.innerHTML = '';
            view.appendChild(topbar(title));
            view.appendChild(el('<div class="wrap"><div class="card"><p class="empty">' + (/HTTP 404/.test(e.message) ? 'Your website needs the Tweller Bookings plugin 3.90.0 or later.' : 'Could not load the trees.<br>' + esc(e.message)) + '</p></div></div>'));
            return;
        }
        if (currentScreen() !== mine) return;
        view.innerHTML = '';
        var screen = el('<div class="screen"></div>'), wrap = el('<div class="wrap"></div>'), n = d.summary;
        screen.appendChild(topbar(title));
        screen.appendChild(wrap);
        view.appendChild(screen);
        function again() { if (currentScreen() === mine) renderTrees(); }
        function failed(e) { toast(e.message, 5000); }

        var top = el('<div class="card"><div class="tree-hero"><img src="' + esc(n.image) + '" alt=""></div>' +
            '<div class="tree-stats"><span><strong>' + n.trees + '</strong>trees</span><span><strong>' + n.gifts + '</strong>gifts</span><span><strong>' + n.opened + '</strong>opened</span></div>' +
            '<p class="tree-link">' + esc(n.url.replace(/^https?:\/\//, '')) + '</p>' +
            '<div class="btn-row"><button class="btn btn--dark">Share the link</button><button class="btn btn--ghost">Open the page</button></div></div>');
        top.querySelector('.btn--dark').addEventListener('click', function () { sendTreeLink(n.url); });
        top.querySelector('.btn--ghost').addEventListener('click', function () { openExternal(n.url); });
        wrap.appendChild(top);

        if (d.insights) treeInsights(wrap, d.insights);

        var list = el('<div class="card"><div class="card__title">Trees people made</div><p class="hint" style="margin-top:0;">What\'s inside each gift is private to the tree\'s owner, so it isn\'t shown here.</p></div>');
        d.trees.forEach(function (t) {
            var row = el('<button class="row portal-row"><span class="tree-ico" aria-hidden="true">\uD83C\uDF84</span><span class="row__body"><span class="row__name">' + esc(t.name) + '</span>' +
                '<span class="row__meta">' + t.gifts + ' gift' + (t.gifts === 1 ? '' : 's') + ' · ' + esc(fmtStamp(t.made)) + '</span>' +
                (t.reports && t.live ? '<span class="pill pill--red">Reported ' + (t.reports === 1 ? 'once' : t.reports + ' times') + '</span>' : '') +
                (t.live ? '' : '<span class="pill pill--gray">Hidden</span>') + '</span><span class="row__chev">' + ICONS.chev + '</span></button>');
            function act(what, done) { TwellerApi.treePost(t.id, { do: what }).then(function () { toast(done); again(); }).catch(failed); }
            row.addEventListener('click', function () {
                var b = [];
                if (t.live) b.push({ label: 'Open this tree', cls: 'btn--dark', fn: function () { openExternal(t.url); } });
                if (t.live && t.reports) b.push({ label: 'It\'s fine, clear the reports', fn: function () { act('clear', 'Reports cleared.'); } });
                b.push(t.live ? { label: 'Hide it', fn: function () { act('hide', 'Hidden. Nobody can open it now.'); } } : { label: 'Show it again', cls: 'btn--dark', fn: function () { act('show', 'It\'s back up.'); } });
                b.push({ label: 'Delete', cls: 'btn--danger', fn: function () { if (confirm('Delete "' + t.name + '" and all its gifts for good?')) act('erase', 'Deleted.'); } });
                b.push({ label: 'Cancel' });
                sheet(t.name, b);
            });
            list.appendChild(row);
        });
        if (!d.trees.length) list.appendChild(el('<p class="empty">No trees yet. Share the link to get the first one up.</p>'));
        wrap.appendChild(list);

        var set = el('<div class="card"><div class="card__title">Settings</div>' +
            '<label class="tree-switch"><span>Open to the public</span><input type="checkbox" role="switch" name="enabled"' + (n.enabled ? ' checked' : '') + '></label>' +
            '<label class="tree-switch"><span>Email people when gifts arrive</span><input type="checkbox" role="switch" name="emails"' + (d.emails ? ' checked' : '') + '></label></div>');
        set.addEventListener('change', function (e) {
            var box = e.target, f = {};
            if (box.name === 'enabled' && !box.checked && !confirm('Close the page? Nobody can open their tree or gifts until you switch it back on.')) { box.checked = true; return; }
            f[box.name] = box.checked ? 1 : 0;
            TwellerApi.treePost('settings', f).then(function () { toast('Saved.'); refreshOverviewQuietly(); }).catch(function (err) { box.checked = !box.checked; failed(err); });
        });
        wrap.appendChild(set);
    }

    // Who can sign in to the social media portal, which albums they see, and
    // what they have downloaded.
    async function renderPortal() {
        var mine = currentScreen(), title = 'Social media portal';
        view.innerHTML = '';
        view.appendChild(topbar(title));
        view.appendChild(el('<div class="wrap"><div class="skeleton" style="height:240px;"></div></div>'));
        var d;
        try { d = await TwellerApi.fetchPortal(); } catch (e) {
            if (currentScreen() !== mine) return;
            view.innerHTML = '';
            view.appendChild(topbar(title));
            view.appendChild(el('<div class="wrap"><div class="card"><p class="empty">' + (/HTTP 404/.test(e.message) ? 'Your website needs the Tweller Bookings plugin 3.86.0 or later.' : 'Could not load the portal.<br>' + esc(e.message)) + '</p></div></div>'));
            return;
        }
        if (currentScreen() !== mine) return;
        view.innerHTML = '';
        var screen = el('<div class="screen"></div>'), wrap = el('<div class="wrap"></div>');
        screen.appendChild(topbar(title));
        screen.appendChild(wrap);
        view.appendChild(screen);
        function again() { if (currentScreen() === mine) renderPortal(); }
        function failed(e) { toast(e.message, 5000); }

        function linkSheet(r) {
            var text = 'Hi ' + r.name + ', here is your link to the Tweller Studios social media portal. Choose your password and you can start picking photos: ' + r.link;
            var title = 'Portal link for ' + r.name;
            // Stays open, so the link is still here if one way of sending fails.
            sheet((r.emailed ? 'Link emailed to ' : 'Email failed. Send the link to ') + r.name, [
                { label: WA_ICON + 'Send on WhatsApp', cls: 'btn--wa', keep: true, fn: function () { whatsAppAnyone(title, text, r.link, 'Link'); } },
                { label: 'Share another way', cls: 'btn--dark', keep: true, fn: function () { shareLink(title, text, r.link, 'Link'); } },
                { label: 'Copy link', keep: true, fn: function () { copyText(r.link, 'Link copied. It works for 7 days.'); } },
                { label: 'Done' }
            ]);
        }

        // People
        var pc = el('<div class="card"><div class="card__title">Who can sign in</div></div>');
        d.people.forEach(function (p) {
            var row = el('<button class="row portal-row"><span class="avatar avatar--sm">' + esc(initials(p.name)) + '</span><span class="row__body"><span class="row__name">' + esc(p.name) + '</span>' +
                '<span class="row__meta">' + esc(p.email) + '<br>' + (p.seen ? 'Last visit ' + esc(fmtStamp(p.seen)) : (p.joined ? 'Joined' : 'Has not signed in yet')) + '</span></span><span class="row__chev">' + ICONS.chev + '</span></button>');
            row.addEventListener('click', function () {
                sheet(p.name, [
                    { label: p.joined ? 'Send a new password link' : 'Share their sign-in link', cls: 'btn--dark', fn: function () {
                        TwellerApi.portalPost('/people/' + p.id + '/invite').then(linkSheet).catch(failed);
                    } },
                    { label: 'Remove from the portal', cls: 'btn--danger', fn: function () {
                        if (!confirm('Remove ' + p.name + ' from the portal? They are signed out straight away.')) return;
                        TwellerApi.portalPost('/people/' + p.id + '/remove').then(function () { toast(p.name + ' removed.'); again(); }).catch(failed);
                    } },
                    { label: 'Cancel' }
                ]);
            });
            pc.appendChild(row);
        });
        var add = el('<form class="portal-add"><div class="field"><label for="pp-name">Name</label><input type="text" id="pp-name" required></div>' +
            '<div class="field"><label for="pp-email">Email</label><input type="email" id="pp-email" required></div>' +
            '<button class="btn">Add and send their link</button><p class="hint">They get an email to choose their own password. You can also send the link on WhatsApp. If you need it later, tap their name.</p></form>');
        add.addEventListener('submit', async function (e) {
            e.preventDefault();
            var b = add.querySelector('button');
            b.disabled = true;
            try {
                var r = await TwellerApi.portalPost('/people', { name: add.querySelector('#pp-name').value.trim(), email: add.querySelector('#pp-email').value.trim() });
                again();
                linkSheet(r);
            } catch (err) { failed(err); b.disabled = false; }
        });
        if (d.people.length) {
            var more = el('<button class="btn btn--ghost btn--sm portal-more">＋ Add someone</button>');
            more.addEventListener('click', function () { more.replaceWith(add); add.querySelector('input').focus(); });
            pc.appendChild(more);
        } else pc.appendChild(add);
        wrap.appendChild(pc);

        // Albums
        var ac = el('<div class="card"><div class="card__title">Albums they can see</div><p class="hint" style="margin-top:0;">Delivered albums that are OK to post show automatically. Clients who asked for privacy are never listed.</p></div>');
        var hidden = d.albums.filter(function (a) { return !a.asked && !a.shown; }).length;
        if (hidden) {
            var old = el('<div class="portal-old"><p>' + hidden + ' older album' + (hidden === 1 ? ' is' : 's are') + ' hidden because the client was never asked about posting. Switch on the ones you know are fine.</p><button class="btn btn--ghost btn--sm">Show all of them</button></div>');
            old.querySelector('button').addEventListener('click', function () {
                if (!confirm('Show every older album, including clients who were never asked?')) return;
                TwellerApi.portalPost('/albums', { not_asked: 1, shown: 1 }).then(again).catch(failed);
            });
            ac.appendChild(old);
        }
        d.albums.forEach(function (a) {
            var row = el('<label class="portal-album"><span class="portal-album__pic"></span><span class="row__body"><span class="row__name">' + esc(a.client_name) + '</span><span class="row__meta">' +
                esc([a.type, a.session_date ? fmtDateShort(a.session_date) : ''].filter(Boolean).join(' · ')) + '<br>' + esc((a.asked ? '' : 'Never asked · ') + (a.remaining === null ? 'Post as many as they like' : a.remaining + ' left to post')) +
                '</span></span><input type="checkbox" role="switch"' + (a.shown ? ' checked' : '') + '></label>');
            Faces.fill(row.querySelector('.portal-album__pic'), a.photos, a.focus);
            row.querySelector('input').addEventListener('change', function () {
                var box = this;
                TwellerApi.portalPost('/albums', { id: a.id, shown: box.checked ? 1 : 0 }).catch(function (e) { box.checked = !box.checked; failed(e); });
            });
            ac.appendChild(row);
        });
        if (!d.albums.length) ac.appendChild(el('<p class="empty">No delivered albums yet.</p>'));
        wrap.appendChild(ac);

        // Downloads
        var lc = el('<div class="card"><div class="card__title">Downloads</div></div>');
        d.log.forEach(function (l) {
            lc.appendChild(el('<p class="portal-log"><strong>' + esc(l.who) + '</strong> took ' + l.count + ' photo' + (l.count === 1 ? '' : 's') + ' from ' + esc(l.client_name) + '<br><span class="hint">' + esc(fmtStamp(l.at)) + '</span></p>'));
        });
        if (!d.log.length) lc.appendChild(el('<p class="empty">Nothing downloaded yet.</p>'));
        wrap.appendChild(lc);

        var open = el('<button class="btn btn--ghost">See the portal\'s sign-in page</button>');
        open.addEventListener('click', function () { openExternal(d.url); });
        wrap.appendChild(open);
    }

    function renderSettings() {
        view.innerHTML = '';
        var screen = el(
            '<div class="screen">' +
                '<header class="hdr"><div class="hdr__kicker">Tweller Studios</div><div class="hdr__title">Settings</div></header>' +
            '</div>'
        );
        var wrap = el('<div class="wrap"></div>');
        screen.appendChild(wrap);

        var card = el(
            '<div class="card"><div class="card__title">Connection</div>' +
                '<div class="field"><label>Website URL</label><input type="url" id="set-site" value="' + esc(state.settings.siteUrl) + '"></div>' +
                '<div class="field"><label>API Key (same as the Lightroom plugin)</label><input type="password" id="set-key" value="' + esc(state.settings.apiKey) + '"></div>' +
                '<label class="toggle"><input type="checkbox" id="set-wifi" ' + (state.settings.wifiOnly ? 'checked' : '') + '><span>Upload on Wi-Fi only (ask before using mobile data)</span></label>' +
                '<button class="btn" id="set-save">Save</button>' +
            '</div>'
        );
        card.querySelector('#set-save').addEventListener('click', function () {
            state.settings.siteUrl = card.querySelector('#set-site').value.trim();
            state.settings.apiKey = card.querySelector('#set-key').value.trim();
            state.settings.wifiOnly = card.querySelector('#set-wifi').checked;
            localStorage.setItem('tb_site', state.settings.siteUrl);
            localStorage.setItem('tb_key', state.settings.apiKey);
            localStorage.setItem('tb_wifi_only', state.settings.wifiOnly ? '1' : '0');
            TwellerApi.configure(state.settings.siteUrl, state.settings.apiKey);
            toast('Saved.');
        });
        wrap.appendChild(card);

        var wa = el('<div class="card"><div class="card__title">WhatsApp</div><p class="hint" style="margin-top:0;">Your intro and the messages you can tap to send from a client\'s screen.</p><button class="btn btn--wa">' + WA_ICON + 'Edit my messages</button></div>');
        wa.querySelector('button').addEventListener('click', function () { push(renderWhatsAppSettings); });
        wrap.appendChild(wa);

        var sp = el('<div class="card"><div class="card__title">Social media portal</div><p class="hint" style="margin-top:0;">A private sign-in where your social media person sees the albums that are OK to post and downloads photos.</p><button class="btn btn--dark">Open</button></div>');
        sp.querySelector('button').addEventListener('click', function () { push(renderPortal); });
        wrap.appendChild(sp);

        var st = el('<div class="card"><div class="card__title">Photo storage</div><p class="hint" style="margin-top:0;">See how many gallery and culling photos are in your storage and how many are still on the website, and move them over.</p><button class="btn btn--ghost">Open photo storage</button></div>');
        st.querySelector('button').addEventListener('click', function () { push(renderStorage); });
        wrap.appendChild(st);

        var tg = el('<div class="card"><div class="card__title">Send a Gift</div><p class="hint" style="margin-top:0;">The free Christmas tree page: share it, see the trees people made, or switch it off.</p><button class="btn btn--dark">Open</button></div>');
        tg.querySelector('button').addEventListener('click', function () { push(renderTrees); });
        wrap.appendChild(tg);

        wrap.appendChild(el(
            '<div class="card"><div class="card__title">The flow</div><p class="hint" style="margin:0;">' +
            '<strong>Home</strong> shows what needs you. Open a client to see everything about the shoot.<br><br>' +
            '<strong>Drive</strong> shows your camera’s SD card and what is on your My Passport, by date. Back the card up to the drive, send photos for culling, or save them to the phone.<br><br>' +
            '<strong>Upload for Culling</strong> — after the shoot: watermarked proofs the client picks from.<br><br>' +
            '<strong>RAW files</strong> — on the client’s screen: once they have picked, upload the RAWs of their picks, or the whole shoot, from the drive to your photo storage. In Lightroom, <strong>Get RAW Files</strong> brings them in.<br><br>' +
            '<strong>Deliver to Gallery</strong> — after editing: finished photos at full quality (export from Lightroom Mobile first).<br><br>' +
            'Every upload sits in <strong>Uploads</strong> with an exact MB count. Without internet they wait on this phone. Photos from the drive go by themselves on Wi-Fi with internet, and never on mobile data unless you say so.</p></div>'
        ));

        view.innerHTML = '';
        view.appendChild(screen);
    }

    // ── Ready for no internet ────────────────────────────────────

    var keptAt = 0, keeping = false;

    /** Keep the client list and the shoots around now on the phone, for when there is no internet. */
    async function keepClients() {
        if (keeping || !state.settings.apiKey || Date.now() - keptAt < 600000 || await connectionType() === 'none') return;
        keeping = true;
        try {
            var all = await TwellerApi.fetchSessions({ range: 'all' }), day = 86400000, now = Date.now();
            state.clients = all;
            keptAt = now;
            function away(s) { return s.session_date ? new Date(s.session_date + 'T12:00').getTime() - now : NaN; }
            var near = all.filter(function (s) { var t = away(s); return s.current_stage !== 'cancelled' && t > -14 * day && t < 30 * day; })
                .sort(function (a, b) { return Math.abs(away(a)) - Math.abs(away(b)); }).slice(0, 20);
            for (var s of near) {
                var had = TwellerApi.cachedSessionDetail(s.tracking_code);
                if (!had || now - had.at > day / 2) await TwellerApi.fetchSessionDetail(s.tracking_code);
            }
        } catch (e) { /* no internet after all: next time */ }
        keeping = false;
    }

    // Internet came back, or the app was opened again
    async function wake() {
        await connectionType();
        keepClients();
        autoSend();
    }
    TwellerWD.unnotify(1);
    TwellerWD.onOpened(openGo);
    TwellerWD.onPhoneCard(function (r) {
        forgetPhoneCard();
        phoneCards.forEach(function (h) { if (h.isConnected) h._look(r); });
        if (r.open) autoSend();   // RAWs waiting for the card
    });
    TwellerWD.onNetwork(function () {
        wake();
        if (activeTabName() === 'queue' && !navStack.length && !state.up) renderQueue();
    });
    window.addEventListener('online', wake);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) wake(); });
    // A photo that can't load leaves its place empty instead of a broken picture.
    document.addEventListener('error', function (e) { if (e.target.tagName === 'IMG') e.target.style.visibility = 'hidden'; }, true);
    document.addEventListener('load', function (e) { if (e.target.tagName === 'IMG') e.target.style.visibility = ''; }, true);

    // ── Boot ─────────────────────────────────────────────────────

    renderRoot('home');
    refreshBadge();
    refreshPrintsBadge();
    setTimeout(wake, 1500);   // after the first screen
})();
