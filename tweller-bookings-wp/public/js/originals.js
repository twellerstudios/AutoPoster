/**
 * White background originals: the client views the full set of their shoot
 * (low-res, watermarked), picks single photos, sets or everything, and pays.
 * Prices shown here are a preview; the server works out the real amount.
 */
(function () {
    'use strict';
    var cfg = window.twellerOriginals, slot = document.getElementById('tf2-originals-offer');
    if (!cfg || !slot) return;

    var token = '', data = null, picked = {}, box = null, lastFocus = null;
    try { token = sessionStorage.getItem('tf_gallery_token_' + cfg.code) || ''; } catch (e) {}
    var qs = new URLSearchParams(location.search);
    var direct = qs.get('originals') === '1';

    // ── Helpers ──────────────────────────────────────
    function esc(s) { var d = document.createElement('div'); d.textContent = s == null ? '' : String(s); return d.innerHTML.replace(/"/g, '&quot;'); }
    function money(n) { return 'TT$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 }); }
    function photosWord(n) { return n + (n === 1 ? ' photo' : ' photos'); }
    function api(path, opts) {
        opts = opts || {};
        opts.headers = Object.assign({ 'X-WP-Nonce': cfg.nonce }, opts.headers || {});
        opts.cache = 'no-store';
        var u = cfg.api + (path || '');
        if (!opts.method) u += (u.indexOf('?') === -1 ? '?' : '&') + 'token=' + encodeURIComponent(token);
        return fetch(u, opts).then(function (r) {
            return r.json().catch(function () { return {}; }).then(function (d) {
                if (!r.ok) throw Object.assign(new Error(d.message || 'Something went wrong. Please try again.'), { code: d.code });
                return d;
            });
        });
    }
    function load() { return api('').then(function (d) { data = d; return d; }); }

    function priceFor(n) {
        var p = data.prices, rest = Math.min((n % p.set_size) * p.each, p.set_price);
        return Math.min(Math.floor(n / p.set_size) * p.set_price + rest, p.all);
    }
    function owned() { return data.photos.filter(function (p) { return p.owned; }).length; }
    function pickedIds() { return data.photos.filter(function (p) { return picked[p.id] && !p.owned; }).map(function (p) { return p.id; }); }
    function quote(n) {
        var have = owned(), total = data.photos.length, all = n > 0 && priceFor(have + n) >= priceFor(total);
        if (all) n = total - have;
        return { n: n, all: all, amount: n ? Math.max(0, priceFor(have + n) - data.paid) : 0 };
    }

    // ── Keeping previews on the page ─────────────────
    // No menu, drag, copy or print on previews, and they are covered whenever
    // the page loses focus or a screenshot key is pressed. A browser cannot
    // see a phone's own screenshot buttons; low resolution and the logo are
    // the protection there.
    function guard(node) {
        ['contextmenu', 'dragstart', 'copy', 'selectstart'].forEach(function (ev) {
            node.addEventListener(ev, function (e) {
                // Bank details may still be copied.
                var n = e.target.nodeType === 1 ? e.target : e.target.parentNode;
                if (!n.closest('pre, input')) e.preventDefault();
            });
        });
    }
    var coverTimer = null;
    function cover(on, ms) {
        clearTimeout(coverTimer);
        document.documentElement.classList.toggle('tfo-covered', on);
        if (on && ms) coverTimer = setTimeout(function () { cover(document.hidden || !document.hasFocus()); }, ms);
    }
    window.addEventListener('blur', function () { cover(true); });
    window.addEventListener('focus', function () { cover(false); });
    document.addEventListener('visibilitychange', function () { cover(document.hidden); });
    ['keydown', 'keyup'].forEach(function (ev) {
        document.addEventListener(ev, function (e) {
            var shot = e.key === 'PrintScreen' || (e.metaKey && e.shiftKey);
            if (shot) cover(true, 2500);
            if (box && (e.ctrlKey || e.metaKey) && /^[sp]$/i.test(e.key)) e.preventDefault();
        }, true);
    });
    guard(slot);

    // ── Card in the album ────────────────────────────
    function paintOffer() {
        var total = data.photos.length, have = owned(), left = total - have;
        var editing = data.photos.filter(function (p) { return p.owned && !p.delivered; }).length;
        if (!total || (!left && !editing)) { slot.style.display = 'none'; return; }
        var pics = data.photos.filter(function (p) { return !left || !p.owned; }).slice(0, 4);
        var title = left ? (have ? 'Add more of your photos on white' : 'See your full set on white') : 'Your originals are being edited';
        var line = left
            ? photosWord(left) + (have ? ' still to choose from' : ' from your shoot, on the original white background') + '. ' +
              money(data.prices.each) + ' each, any ' + data.prices.set_size + ' for ' + money(data.prices.set_price) + ', or all of them for ' + money(quote(left).amount) + '.'
            : photosWord(editing) + ' on the way. We’ll email you when they’re in your album.';
        if (data.checking) line = 'We’re checking your payment for ' + photosWord(data.checking.count) + '. We’ll email you once it’s confirmed.';
        slot.innerHTML = '<section class="tfo-card"><div class="tfo-card__pics" aria-hidden="true">' +
            pics.map(function (p) { return '<img src="' + esc(p.thumb_url) + '" alt="" loading="lazy">'; }).join('') + '</div>' +
            '<div class="tfo-card__txt"><h2>' + esc(title) + '</h2><p>' + esc(line) + '</p>' +
            (left ? '<button type="button" class="tfo-btn">View the full set</button>' : '') + '</div></section>';
        slot.style.display = '';
        var b = slot.querySelector('button');
        if (b) b.addEventListener('click', function () { open(); });
    }

    // ── The set ──────────────────────────────────────
    function open(note) {
        if (box) return;
        lastFocus = document.activeElement;
        box = document.createElement('div');
        box.className = 'tfo';
        box.setAttribute('role', 'dialog');
        box.setAttribute('aria-modal', 'true');
        box.setAttribute('aria-label', 'Your photos on white');
        guard(box);
        document.body.appendChild(box);
        document.documentElement.classList.add('tfo-lock');
        document.addEventListener('keydown', onKey);
        paintPick(note);
    }
    function close() {
        if (!box) return;
        box.remove();
        box = null;
        document.documentElement.classList.remove('tfo-lock');
        document.removeEventListener('keydown', onKey);
        paintOffer();
        if (lastFocus && lastFocus.focus) lastFocus.focus();
    }
    function onKey(e) {
        var z = box && box.querySelector('.tfo-zoom');
        if (e.key === 'Escape') { if (z) z.remove(); else close(); }
        else if (z && e.key === 'ArrowRight') z._go(1);
        else if (z && e.key === 'ArrowLeft') z._go(-1);
        else if (box && e.key === 'Tab') {
            var f = (z || box).querySelectorAll('button:not([disabled]), a[href], input, textarea');
            if (!f.length) return;
            var first = f[0], last = f[f.length - 1];
            if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
            else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
            else if (!(z || box).contains(document.activeElement)) { e.preventDefault(); first.focus(); }
        }
    }
    function head(title, back) {
        return '<header class="tfo-head">' + (back ? '<button type="button" class="tfo-back">Back</button>' : '<span></span>') +
            '<strong>' + esc(title) + '</strong><button type="button" class="tfo-x" aria-label="Close">&times;</button></header>';
    }
    function noteHtml(note) { return note ? '<div class="tfo-note tfo-note--' + note.kind + '" role="status"><strong>' + esc(note.title) + '</strong> ' + esc(note.text || '') + '</div>' : ''; }

    var TICK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>';
    var ZOOM = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>';

    function paintPick(note) {
        var p = data.prices, total = data.photos.length, left = total - owned(), all = quote(left);
        var busy = !!data.checking;
        box.innerHTML = head('Your photos on white') +
            '<div class="tfo-body">' + noteHtml(note) +
            (busy ? noteHtml({ kind: 'info', title: 'We’re checking your payment.', text: 'You can add more photos as soon as it’s confirmed.' }) : '') +
            '<p class="tfo-lead">Tap the photos you love. We’ll edit each one on its original white background and add it to your album in full quality, with no watermark.</p>' +
            (left && !busy ? '<ul class="tfo-prices"><li><b>' + money(p.each) + '</b>one photo</li><li><b>' + money(p.set_price) + '</b>any ' + p.set_size + '</li>' +
                '<li><button type="button" class="tfo-all"><b>' + money(all.amount) + '</b>' + (owned() ? 'the rest (' : 'all (') + left + ')</button></li></ul>' : '') +
            '<div class="tfo-grid">' + data.photos.map(function (x, i) {
                var r = x.w && x.h ? x.w + '/' + x.h : '2/3';
                return '<div class="tfo-p' + (x.owned ? ' tfo-p--own' : '') + '" data-id="' + x.id + '"><button type="button" class="tfo-p__pick"' + (x.owned || busy ? ' disabled' : ' aria-pressed="false"') + ' aria-label="Photo ' + (i + 1) + (x.owned ? ', yours' : '') + '">' +
                    '<img src="' + esc(x.thumb_url) + '" style="aspect-ratio:' + r + '" loading="lazy" alt="">' +
                    (x.owned ? '<span class="tfo-p__own">Yours</span>' : '<span class="tfo-p__tick">' + TICK + '</span>') + '</button>' +
                    '<button type="button" class="tfo-p__zoom" data-i="' + i + '" aria-label="View photo ' + (i + 1) + ' larger">' + ZOOM + '</button></div>';
            }).join('') + '</div></div>' +
            '<footer class="tfo-bar"><div class="tfo-bar__txt" aria-live="polite"></div><button type="button" class="tfo-btn tfo-next">Continue</button></footer>';
        box.querySelector('.tfo-x').addEventListener('click', close);
        box.querySelector('.tfo-x').focus();
        box.querySelectorAll('.tfo-p__pick:not([disabled])').forEach(function (b) {
            b.addEventListener('click', function () { toggle(+b.parentNode.dataset.id); });
        });
        box.querySelectorAll('.tfo-p__zoom').forEach(function (b) { b.addEventListener('click', function () { zoom(+b.dataset.i); }); });
        var allBtn = box.querySelector('.tfo-all');
        if (allBtn) allBtn.addEventListener('click', function () {
            var every = pickedIds().length === left;
            data.photos.forEach(function (x) { if (!x.owned) picked[x.id] = !every; });
            sync();
        });
        box.querySelector('.tfo-next').addEventListener('click', function () { order(this); });
        sync();
    }
    function toggle(id) { picked[id] = !picked[id]; sync(); }

    function sync() {
        var ids = pickedIds(), q = quote(ids.length), left = data.photos.length - owned();
        box.querySelectorAll('.tfo-p').forEach(function (n) {
            var on = !!picked[n.dataset.id] && !n.classList.contains('tfo-p--own');
            n.classList.toggle('tfo-p--on', on);
            var b = n.querySelector('.tfo-p__pick');
            if (!b.disabled) b.setAttribute('aria-pressed', on ? 'true' : 'false');
        });
        var a = box.querySelector('.tfo-all');
        if (a) a.classList.toggle('tfo-all--on', ids.length === left);
        var bar = box.querySelector('.tfo-bar');
        bar.style.display = ids.length ? '' : 'none';
        if (!ids.length) return;
        var tip = '';
        if (q.all && ids.length < left) tip = 'At this price you get all ' + left + '.';
        else if (!q.all) {
            // Would one more photo cost nothing, or everything only a little more?
            if (quote(ids.length + 1).amount <= q.amount) tip = 'Add one more at no extra cost.';
            else if (quote(left).amount - q.amount <= data.prices.set_price) tip = 'All ' + left + ' for ' + money(quote(left).amount - q.amount) + ' more.';
        }
        box.querySelector('.tfo-bar__txt').innerHTML = '<b>' + money(q.amount) + '</b> <span>' + (q.all ? (owned() ? 'the rest of the set, ' : 'the full set, ') : '') + photosWord(q.n) + '</span>' + (tip ? '<em>' + esc(tip) + '</em>' : '');
    }

    function zoom(i) {
        var z = document.createElement('div');
        z.className = 'tfo-zoom';
        z.innerHTML = '<button type="button" class="tfo-x" aria-label="Close photo">&times;</button><img alt=""><div class="tfo-zoom__bar">' +
            '<button type="button" class="tfo-zoom__nav" aria-label="Previous photo">&#8249;</button><button type="button" class="tfo-btn"></button>' +
            '<button type="button" class="tfo-zoom__nav" aria-label="Next photo">&#8250;</button></div>';
        var img = z.querySelector('img'), btn = z.querySelector('.tfo-btn'), nav = z.querySelectorAll('.tfo-zoom__nav');
        function show() {
            var p = data.photos[i];
            img.src = p.url;
            btn.disabled = p.owned || !!data.checking;
            btn.textContent = p.owned ? 'Yours' : (picked[p.id] ? 'Chosen ✓' : 'Choose this photo');
            btn.classList.toggle('tfo-btn--on', !p.owned && !!picked[p.id]);
        }
        z._go = function (d) { i = (i + d + data.photos.length) % data.photos.length; show(); };
        nav[0].addEventListener('click', function () { z._go(-1); });
        nav[1].addEventListener('click', function () { z._go(1); });
        btn.addEventListener('click', function () { toggle(data.photos[i].id); show(); });
        z.querySelector('.tfo-x').addEventListener('click', function () { z.remove(); });
        var x0 = null;
        z.addEventListener('touchstart', function (e) { x0 = e.touches.length === 1 ? e.touches[0].clientX : null; }, { passive: true });
        z.addEventListener('touchend', function (e) {
            if (x0 === null) return;
            var dx = e.changedTouches[0].clientX - x0;
            if (Math.abs(dx) > 50) z._go(dx < 0 ? 1 : -1);
        });
        box.appendChild(z);
        show();
        btn.focus();
    }

    // ── Paying ───────────────────────────────────────
    function order(btn) {
        btn.disabled = true;
        btn.textContent = 'One moment…';
        api('/order', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: token, ids: pickedIds() }) })
            .then(function (r) {
                if (r.order.status === 'paid') return done('Added to your album order.', 'There was nothing extra to pay.');
                paintPay(r);
            })
            .catch(function (e) { load().catch(function () {}).then(function () { if (box) paintPick({ kind: 'bad', title: e.message }); }); });
    }
    function done(title, text) {
        picked = {};
        return load().then(function () { paintPick({ kind: 'ok', title: title, text: text }); box.querySelector('.tfo-body').scrollTop = 0; });
    }

    function paintPay(r) {
        var o = r.order, bank = (r.banking || '').trim();
        box.innerHTML = head('Payment', true) + '<div class="tfo-body tfo-body--pay"><div class="tfo-sum"><span>' + (o.all ? 'The full set, ' : '') + photosWord(o.count) + ' on white</span><b>' + money(o.amount) + '</b></div>' +
            (r.pay_url ? '<a class="tfo-btn tfo-btn--wide" href="' + esc(r.pay_url) + '">Pay by card</a><p class="tfo-small">Secure checkout by WiPay. A card fee may be added at checkout.</p>' : '') +
            (bank ? '<section class="tfo-bank"><h3>' + (r.pay_url ? 'Or pay by bank transfer' : 'Pay by bank transfer') + '</h3><pre>' + esc(bank) + '</pre>' +
                '<p class="tfo-small">Use <b>' + esc(r.code) + '</b> as the reference, then send us the receipt.</p>' +
                '<label class="tfo-file"><input type="file" accept="image/*,application/pdf"><span>Attach receipt</span></label>' +
                '<button type="button" class="tfo-btn tfo-btn--wide tfo-send" disabled>Send receipt</button><p class="tfo-err" role="alert"></p></section>' : '') +
            (!r.pay_url && !bank ? '<p>Your choices are saved. Please contact us to arrange payment.</p>' : '') + '</div>';
        box.querySelector('.tfo-x').addEventListener('click', close);
        box.querySelector('.tfo-back').addEventListener('click', function () { paintPick(); });
        box.querySelector('.tfo-back').focus();
        var file = box.querySelector('.tfo-file input'), send = box.querySelector('.tfo-send');
        if (!file) return;
        file.addEventListener('change', function () {
            box.querySelector('.tfo-file span').textContent = file.files[0] ? file.files[0].name : 'Attach receipt';
            send.disabled = !file.files[0];
        });
        send.addEventListener('click', function () {
            var fd = new FormData();
            fd.append('receipt', file.files[0]);
            fd.append('ref', o.ref);
            fd.append('token', token);
            send.disabled = true;
            send.textContent = 'Sending…';
            api('/receipt', { method: 'POST', body: fd })
                .then(function () { return done('Thank you, we have your receipt.', 'We’ll check it and email you to confirm.'); })
                .catch(function (e) { send.disabled = false; send.textContent = 'Send receipt'; box.querySelector('.tfo-err').textContent = e.message; });
        });
    }

    // ── Start ────────────────────────────────────────
    function payNote() {
        var st = qs.get('payment');
        if (!st) return null;
        if (st === 'success') return { kind: 'ok', title: 'Payment received, thank you!', text: 'We’ll edit your photos and email you when they’re in your album.' };
        if (st === 'unverified') return { kind: 'info', title: 'We’re confirming your payment.', text: 'We’ll be in touch if we need anything. Please don’t pay again.' };
        return { kind: 'bad', title: 'The payment didn’t go through.', text: (qs.get('pmsg') || '').slice(0, 140) };
    }
    function start(auto) {
        load().then(function () {
            paintOffer();
            if (auto && direct && data.photos.length) {
                direct = false;
                open(payNote());
                // A refresh should not show the payment result again.
                ['originals', 'payment', 'pmsg', 'txn'].forEach(function (k) { qs.delete(k); });
                history.replaceState(null, '', location.pathname + '?' + qs.toString() + location.hash);
            }
        }).catch(function () { /* locked or not on offer: the album works as before */ });
    }
    document.addEventListener('tf2:gallery-open', function (e) {
        token = (e.detail && e.detail.token) || token;
        start(true);
    });
    // Back from paying, or from our email: straight to the set (once unlocked).
    if (direct) start(true);
})();
