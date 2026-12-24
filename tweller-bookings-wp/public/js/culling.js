/**
 * Tweller Bookings — client photo selection (culling portal).
 *
 * The client taps photos to choose them for retouching. The first N are
 * included in the package; extras are priced per photo, and "every photo"
 * is offered whenever it is the better deal. After sending, the client can
 * pay for extras and still add more photos (add-on round).
 *
 * In-studio mode (?studio=1&t=<token>): bigger tiles, a "choose at home"
 * exit and a hand-back message, for the studio screen or tablet.
 */
(function () {
    'use strict';

    var portal = document.querySelector('.tc-portal[data-code]');
    if (!portal || typeof twellerCulling === 'undefined') return;

    var code = portal.getAttribute('data-code');
    var studioMode = portal.getAttribute('data-studio') === '1';
    var apiUrl = twellerCulling.apiUrl;
    var nonce = twellerCulling.nonce;

    // A token in the link (?t=) unlocks a password-protected portal (studio QR).
    var params = new URLSearchParams(window.location.search);
    var token = params.get('t') || sessionStorage.getItem('tc_token_' + code) || '';
    if (params.get('t')) sessionStorage.setItem('tc_token_' + code, token);

    var state = {
        proofs: [],
        selected: [],          // proof ids in the order chosen
        pricing: { included: 10, unlimited: false, extra_prices: { 1: 50, 5: 200, 10: 350, all: 450 } },
        extras: null,
        submitted: false,
        filter: 'all',
        more: [],              // add-on picks after submitting
        payUrl: '',
        bank: '',
        busy: false
    };
    var bd = null;           // backdrops this client booked (TwellerFlow2_Backdrop_Edits::portal_data)
    var bdAssign = {};       // proof id -> backdrop key

    var $ = function (id) { return document.getElementById(id); };
    var el = {
        loading: $('tc-loading'), pw: $('tc-password'), pwForm: $('tc-pw-form'), pwInput: $('tc-pw-input'), pwError: $('tc-pw-error'),
        notReady: $('tc-not-ready'), error: $('tc-error'), errorText: $('tc-error-text'), retry: $('tc-retry'),
        app: $('tc-app'), grid: $('tc-grid'), filter: $('tc-filter'), dock: $('tc-counter'), dockStatus: $('tc-dock-status'),
        submit: $('tc-submit-btn'), later: $('tc-later'), modal: $('tc-confirm-modal'), modalBody: $('tc-confirm-body'),
        modalYes: $('tc-confirm-yes'), modalNo: $('tc-confirm-cancel'), done: $('tc-submitted'), doneLede: $('tc-done-lede'),
        doneStrip: $('tc-done-strip'), pay: $('tc-pay'), more: $('tc-more'), moreLede: $('tc-more-lede'),
        moreActions: $('tc-more-actions'), moreGrid: $('tc-more-grid'), toast: $('tc-toast'), lede: $('tc-lede')
    };

    var ICON = {
        check: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M5 12.5l4.2 4.2L19 7" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
        zoom: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5" fill="none" stroke="currentColor" stroke-width="1.9"/><path d="M15.5 15.5L20 20M10.5 7.8v5.4M7.8 10.5h5.4" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>',
        star: '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M12 3.6l2.5 5.2 5.7.8-4.1 4 1 5.6L12 16.6l-5.1 2.6 1-5.6-4.1-4 5.7-.8z" fill="currentColor"/></svg>',
        prev: '<svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
        next: '<svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true"><path d="M9 5l7 7-7 7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>'
    };

    function esc(t) { return String(t == null ? '' : t).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
    function ttd(n) { n = Number(n) || 0; return 'TT$' + (Math.round(n) === n ? n.toLocaleString('en-TT') : n.toLocaleString('en-TT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })); }
    function plural(n, one, many) { return n + ' ' + (n === 1 ? one : (many || one + 's')); }
    function show(node, on) { if (node) node.hidden = !on; }

    var toastTimer = null;
    function toast(msg, kind) {
        el.toast.textContent = msg;
        el.toast.className = 'tc-toast' + (kind ? ' tc-toast--' + kind : '');
        el.toast.hidden = false;
        clearTimeout(toastTimer);
        toastTimer = setTimeout(function () { el.toast.hidden = true; }, 5200);
    }

    function api(path, body) {
        var opts = { headers: { 'X-WP-Nonce': nonce } };
        if (body) {
            opts.method = 'POST';
            opts.headers['Content-Type'] = 'application/json';
            if (token) body.token = token;
            opts.body = JSON.stringify(body);
        }
        return fetch(apiUrl + code + path, opts).then(function (r) {
            return r.json().catch(function () { return {}; }).then(function (j) {
                if (!r.ok || j.ok === false) {
                    var err = new Error(j.message || 'Something went wrong (HTTP ' + r.status + '). Please try again.');
                    err.status = r.status;
                    throw err;
                }
                return j;
            });
        }, function () {
            throw new Error('No connection. Check your internet and try again.');
        });
    }

    // ── Load ───────────────────────────────────────────

    function load() {
        show(el.loading, true); show(el.error, false);
        api(token ? '?token=' + encodeURIComponent(token) : '').then(function (data) {
            show(el.loading, false);
            if (!data.culling_enabled) return fail('Photo selection is not open for this session yet.', false);
            if (data.has_password && !data.unlocked) { show(el.pw, true); el.pwInput.focus(); return; }
            if (!data.ready && !data.submitted && !(data.preview && (data.proofs || []).length)) { show(el.notReady, true); return; }
            show($('tc-preview'), !!data.preview);

            state.proofs = data.proofs || [];
            state.pricing = data.pricing || state.pricing;
            state.extras = data.extras || null;
            state.selected = (data.selected_ids || []).slice();
            state.submitted = !!data.submitted;
            state.galleryOut = !!data.gallery_out;
            state.payUrl = data.pay_url || '';
            state.bank = data.bank_details || '';
            bd = data.backdrops || null;
            if (bd && bd.assign) Object.keys(bd.assign).forEach(function (k) { bdAssign[k] = bd.assign[k]; });

            if (!state.proofs.length) return fail('Your photos are not uploaded yet. Please check back soon.', false);

            if (!state.submitted && !state.selected.length) {
                // Hearts the client gave on the studio tablet start out chosen.
                state.proofs.forEach(function (p) { if (p.client_heart) state.selected.push(p.id); });
            }
            if (state.submitted) return renderDone();
            renderApp();
        }).catch(function (e) {
            show(el.loading, false);
            fail(e.message, true);
        });
    }

    // Photo links expire after some hours. If one stops loading because the page
    // was left open, fetch new links once and put them in place.
    var renewedAt = 0;
    function renewLinks(e) {
        if (!e.target || e.target.tagName !== 'IMG' || !state.proofs.length || Date.now() - renewedAt < 60000) return;
        renewedAt = Date.now();
        var old = {};
        state.proofs.forEach(function (p) { old[p.thumb_url] = [p, 'thumb_url']; old[p.url] = [p, 'url']; });
        api(token ? '?token=' + encodeURIComponent(token) : '').then(function (data) {
            var now = {};
            (data.proofs || []).forEach(function (p) { now[p.id] = p; });
            state.proofs.forEach(function (p) { if (now[p.id]) { p.thumb_url = now[p.id].thumb_url; p.url = now[p.id].url; } });
            document.querySelectorAll('.tc-portal img, .tc-lb img').forEach(function (im) {
                var was = old[im.getAttribute('src')];
                if (was) im.src = was[0][was[1]];
            });
        }).catch(function () {});
    }
    portal.addEventListener('error', renewLinks, true);

    function fail(msg, canRetry) {
        el.errorText.textContent = msg;
        show(el.retry, !!canRetry);
        show(el.error, true);
    }
    el.retry.addEventListener('click', load);

    // ── Password ───────────────────────────────────────

    el.pwForm.addEventListener('submit', function (e) {
        e.preventDefault();
        var pw = el.pwInput.value.trim();
        if (!pw) return;
        show(el.pwError, false);
        var btn = el.pwForm.querySelector('button');
        btn.disabled = true;
        api('/verify', { password: pw }).then(function (data) {
            token = data.token;
            sessionStorage.setItem('tc_token_' + code, token);
            show(el.pw, false);
            load();
        }).catch(function () {
            show(el.pwError, true);
            el.pwInput.value = '';
            el.pwInput.focus();
        }).then(function () { btn.disabled = false; });
    });

    // ── Pricing ────────────────────────────────────────

    // Extras are sold as one, five, ten or all. The cheapest mix is charged, never more than all.
    function packs() {
        var p = state.pricing.extra_prices || { 1: state.pricing.extra_each };
        return [1, 5, 10].map(function (n) { return { n: n, price: Number(p[n]) || 0 }; }).filter(function (x) { return x.price > 0; });
    }

    function allPrice() { return Number((state.pricing.extra_prices || {}).all) || 0; }
    function sold() { return packs().length || allPrice() > 0; }

    var costs = [0];
    function costOf(extra) {
        var ps = packs(), all = allPrice();
        for (var i = costs.length; i <= extra; i++) {
            var ways = ps.map(function (x) { return costs[Math.max(0, i - x.n)] + x.price; });
            if (all) ways.push(all);
            costs[i] = ways.length ? Math.min.apply(null, ways) : 0;
        }
        return costs[extra];
    }

    /** How many extras the same money pays for: four singles cost as much as a five, so five. */
    function covered(extra) {
        var most = Math.max(0, state.proofs.length - state.pricing.included);
        while (extra && extra < most && costOf(extra + 1) <= costOf(extra)) extra++;
        return extra;
    }

    function packText() {
        return packs().map(function (x) { return x.n + ' for ' + ttd(x.price); }).concat(allPrice() ? 'all for ' + ttd(allPrice()) : []).join(', ');
    }

    /** The next five or ten, or all of them, when it brings the price of each photo down: { more, extra, add }. */
    function nextPack(extra) {
        var most = Math.max(0, state.proofs.length - state.pricing.included), one = costOf(1);
        // Past the last ten: all of them, when that is cheaper than buying the rest
        if (extra >= 10 && extra < most && allPrice() && costOf(most) === allPrice()) return { all: true, add: costOf(most) - costOf(extra) };
        for (var to = extra + 1; to <= Math.min(most, extra + 5); to++) {
            var add = costOf(to) - costOf(extra);
            if (to % 5 === 0 && add < (to - extra) * one) return { more: to - extra, extra: to, add: add };
        }
        return null;
    }

    function priceFor(count, bundle) {
        var p = state.pricing;
        if (p.unlimited) return { extra: 0, amount: 0, tier: 'none' };
        var extra = Math.max(0, (bundle ? state.proofs.length : count) - p.included);
        return { extra: extra, amount: costOf(extra), tier: extra ? (bundle ? 'bundle' : 'per_photo') : 'none' };
    }

    function bundleOffered(count) {
        return !state.pricing.unlimited && count < state.proofs.length && priceFor(count, true).amount > 0;
    }

    function bundleBetter(count) {
        return bundleOffered(count) && priceFor(count, false).amount >= priceFor(count, true).amount;
    }

    // ── Grid ───────────────────────────────────────────

    function renderApp() {
        show(el.app, true);
        show(el.dock, true);
        var favs = state.proofs.filter(function (p) { return p.studio_pick; }).length;
        var favBtn = el.filter.querySelector('[data-filter="fav"]');
        show(favBtn, favs > 0);
        renderBackdropPanel();
        buildGrid();
        updateDock();
    }

    function visibleProofs() {
        if (state.filter === 'fav') return state.proofs.filter(function (p) { return p.studio_pick; });
        if (state.filter === 'chosen') return state.selected.map(byId).filter(Boolean);
        return state.proofs;
    }

    function byId(id) {
        for (var i = 0; i < state.proofs.length; i++) if (state.proofs[i].id === id) return state.proofs[i];
        return null;
    }

    function tile(proof, opts) {
        var item = document.createElement('div');
        item.className = 'tc-tile';
        item.setAttribute('data-id', proof.id);
        item.setAttribute('role', 'button');
        item.setAttribute('tabindex', '0');
        item.innerHTML =
            '<img src="' + esc(proof.thumb_url) + '" alt="Photo ' + esc(proof.frame || proof.filename) + '" loading="lazy" draggable="false">' +
            '<span class="tc-tile__mark" aria-hidden="true">' + ICON.check + '<b class="tc-tile__num"></b></span>' +
            (proof.studio_pick ? '<span class="tc-tile__fav">' + ICON.star + 'Studio favourite</span>' : '') +
            '<button type="button" class="tc-tile__zoom" aria-label="View larger">' + ICON.zoom + '</button>';
        item.querySelector('.tc-tile__zoom').addEventListener('click', function (e) {
            e.stopPropagation();
            openLightbox(proof.id, opts.list());
        });
        var act = function () { opts.toggle(proof.id); };
        item.addEventListener('click', act);
        item.addEventListener('keydown', function (e) {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); act(); }
        });
        return item;
    }

    function buildGrid() {
        el.grid.innerHTML = '';
        var list = visibleProofs();
        if (!list.length) {
            el.grid.innerHTML = '<p class="tc-empty">' + (state.filter === 'chosen' ? 'You haven\'t chosen any photos yet. Tap a photo to choose it.' : 'No photos here.') + '</p>';
        }
        list.forEach(function (proof) {
            var item = tile(proof, { toggle: toggle, list: visibleProofs });
            var pick = backdropPicker(proof.id);
            if (pick) item.appendChild(pick);
            el.grid.appendChild(item);
        });
        paintSelection();
        updateFilterCounts();
    }

    function paintSelection() {
        el.grid.querySelectorAll('.tc-tile').forEach(function (item) {
            var id = parseInt(item.getAttribute('data-id'), 10);
            var idx = state.selected.indexOf(id);
            var on = idx >= 0;
            item.classList.toggle('is-chosen', on);
            item.classList.toggle('is-extra', on && !state.pricing.unlimited && idx >= state.pricing.included);
            item.setAttribute('aria-pressed', on ? 'true' : 'false');
            item.querySelector('.tc-tile__num').textContent = on ? idx + 1 : '';
            var pick = item.querySelector('.tc-bdpick');
            if (pick) pick.hidden = !on;
        });
    }

    function updateFilterCounts() {
        var counts = { all: state.proofs.length, fav: state.proofs.filter(function (p) { return p.studio_pick; }).length, chosen: state.selected.length };
        el.filter.querySelectorAll('[data-count]').forEach(function (s) { s.textContent = counts[s.getAttribute('data-count')]; });
    }

    el.filter.addEventListener('click', function (e) {
        var b = e.target.closest('[data-filter]');
        if (!b) return;
        state.filter = b.getAttribute('data-filter');
        el.filter.querySelectorAll('[data-filter]').forEach(function (x) { x.classList.toggle('is-on', x === b); x.setAttribute('aria-pressed', x === b ? 'true' : 'false'); });
        buildGrid();
    });

    function toggle(id) {
        if (state.submitted) return;
        var i = state.selected.indexOf(id);
        if (i >= 0) state.selected.splice(i, 1); else state.selected.push(id);
        if (state.filter === 'chosen') buildGrid(); else paintSelection();
        updateFilterCounts();
        updateDock();
        renderBackdropPanel();
        refreshLightbox();
    }

    function updateDock() {
        var n = state.selected.length;
        var p = state.pricing;
        var q = priceFor(n, false);
        var html;
        if (p.unlimited) {
            html = '<span><b>' + plural(n, 'photo') + '</b> chosen</span>';
        } else if (n <= p.included) {
            html = '<span><b>' + n + ' of ' + p.included + '</b> included photos chosen</span>';
            if (n === p.included && n < state.proofs.length && sold()) html += '<span class="tc-dock__sub">Want more? ' + packText() + '</span>';
        } else {
            // The range grows with what they are paying for
            var room = covered(q.extra), next = nextPack(q.extra);
            html = '<span><b>' + (room > q.extra ? n + ' of ' + (p.included + room) + ' photos' : plural(n, 'photo')) + '</b> · ' + plural(q.extra, 'extra') + ' <span class="tc-dock__amt">' + ttd(q.amount) + '</span></span>';
            if (room > q.extra) html += '<span class="tc-dock__deal">Choose ' + (room - q.extra) + ' more at no extra cost' + (bundleBetter(n) ? ': that is every photo from your session.' : '.') + '</span>';
            else if (next && next.all) html += '<span class="tc-dock__deal">' + ttd(next.add) + ' more gets you all ' + state.proofs.length + ' photos: extras for ' + ttd(allPrice()) + '.</span>';
            else if (next) html += '<span class="tc-dock__deal">' + next.more + ' more for ' + ttd(next.add) + ' makes ' + next.extra + ' extras for ' + ttd(costOf(next.extra)) + '.</span>';
        }
        var before = el.dockStatus.textContent;
        el.dockStatus.innerHTML = html;
        if (before && before !== el.dockStatus.textContent) {
            var amt = el.dockStatus.querySelector('.tc-dock__amt') || el.dockStatus.querySelector('b');
            if (amt) amt.classList.add('is-bump');
        }
        el.submit.disabled = n === 0;
    }

    // ── Review & submit ────────────────────────────────

    var reviewBundle = false;

    function openReview() {
        var n = state.selected.length;
        var p = state.pricing;
        var own = priceFor(n, false);
        reviewBundle = bundleBetter(n);
        var bdSum = backdropSummary();
        var html = '';
        if (bundleOffered(n)) {
            html += '<fieldset class="tc-choice"><legend class="tc-sr">What would you like?</legend>' +
                choiceRow('mine', !reviewBundle, 'Just the ' + plural(n, 'photo') + ' I chose', own.amount ? ttd(own.amount) + ' for ' + plural(own.extra, 'extra photo') : 'Included in your package') +
                choiceRow('all', reviewBundle, 'Every photo from my session (' + state.proofs.length + ')', ttd(priceFor(n, true).amount) + (reviewBundle ? ' · best value' : '')) +
                '</fieldset>';
        } else {
            html += '<p class="tc-review__line"><b>' + plural(n, 'photo') + '</b> chosen' + (own.amount ? ', including ' + plural(own.extra, 'extra') + ' for <b>' + ttd(own.amount) + '</b>' : '') + '.</p>';
        }
        if (bdSum) html += '<p class="tc-review__bd">Backdrops: ' + esc(bdSum) + '</p>';
        html += '<p class="tc-review__pay" id="tc-review-pay"></p>';
        el.modalBody.innerHTML = html;
        el.modalBody.querySelectorAll('input[name="tc-choice"]').forEach(function (r) {
            r.addEventListener('change', function () { reviewBundle = r.value === 'all'; paintReviewPay(); });
        });
        paintReviewPay();
        el.modal.hidden = false;
        el.modalYes.focus();
    }

    function choiceRow(value, checked, title, sub) {
        return '<label class="tc-choice__row"><input type="radio" name="tc-choice" value="' + value + '"' + (checked ? ' checked' : '') + '>' +
            '<span><b>' + esc(title) + '</b><small>' + esc(sub) + '</small></span></label>';
    }

    function paintReviewPay() {
        var q = priceFor(state.selected.length, reviewBundle);
        var node = $('tc-review-pay');
        if (node) node.textContent = q.amount > 0 ? 'You\'ll pay ' + ttd(q.amount) + ' for the extras after sending, by card, bank transfer or in the studio.' : '';
        el.modalYes.textContent = reviewBundle ? 'Send · every photo' : 'Send my choices';
    }

    function closeReview() { el.modal.hidden = true; el.submit.focus(); }

    el.submit.addEventListener('click', openReview);
    el.modalNo.addEventListener('click', closeReview);
    el.modal.addEventListener('click', function (e) { if (e.target.hasAttribute('data-close')) closeReview(); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !el.modal.hidden) closeReview(); });

    el.modalYes.addEventListener('click', function () {
        if (state.busy) return;
        state.busy = true;
        el.modalYes.disabled = true;
        el.modalYes.textContent = 'Sending…';
        var body = { proof_ids: state.selected.slice(), bundle: reviewBundle ? 1 : 0 };
        if (bd && bdMine().length) {
            body.backdrops = {};
            state.selected.forEach(function (id) { body.backdrops[id] = bdKeyFor(id); });
        }
        api('/select', body).then(function (data) {
            el.modal.hidden = true;
            applyChoice(data);
            renderDone(true);
        }).catch(function (e) {
            toast(e.message, 'error');
            if (e.status === 409) load();
        }).then(function () {
            state.busy = false;
            el.modalYes.disabled = false;
            paintReviewPay();
        });
    });

    if (el.later) {
        el.later.addEventListener('click', function () {
            toast('No problem. Your link is in your email, so you can choose at home.', 'ok');
        });
    }

    function applyChoice(data) {
        state.submitted = true;
        state.selected = data.selected_ids || state.selected;
        state.extras = data.extras || state.extras;
        state.payUrl = data.pay_url || '';
        state.bank = data.bank_details || '';
        state.more = [];
    }

    // ── After submitting ───────────────────────────────

    function renderDone(scroll) {
        show(el.app, false);
        show(el.dock, false);
        show(el.done, true);
        // The thank-you heading leads now; the "choose" header and its prices step aside.
        var head = portal.querySelector('.tc-head');
        if (head) head.hidden = true;
        var n = state.selected.length;
        var ex = state.extras || { amount: 0, due: 0, tier: 'none' };
        el.doneLede.textContent = (ex.tier === 'bundle' ? 'You\'re keeping every photo (' + n + ').' : plural(n, 'photo') + ' chosen.') + ' We\'ll email you when your gallery is ready.';

        el.doneStrip.innerHTML = state.selected.map(byId).filter(Boolean).slice(0, 40).map(function (p) {
            return '<img src="' + esc(p.thumb_url) + '" alt="" loading="lazy">';
        }).join('');

        renderRoom(ex);
        renderPay(ex);
        renderMore(ex);
        if (scroll) el.done.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    /** How many more they can add without paying: what the package has left, or all there are. */
    function freeRoom(ex) {
        var p = state.pricing;
        if (p.unlimited || (ex && ex.tier === 'bundle')) return 0;
        return Math.min(Math.max(0, p.included - state.selected.length), remaining().length);
    }

    function renderRoom(ex) {
        var box = $('tc-room'), free = freeRoom(ex);
        if (state.galleryOut) free = 0;
        show(box, free > 0);
        if (!free) return;
        $('tc-room-n').textContent = 'You can choose ' + plural(free, 'more photo');
        $('tc-room-t').textContent = 'You have chosen ' + state.selected.length + ' of the ' + state.pricing.included + ' photos in your package. ' + (free === 1 ? 'This one is' : 'These are') + ' included, at no extra cost.';
        $('tc-room-go').textContent = 'Choose ' + plural(free, 'more photo');
        $('tc-room-go').onclick = function () { el.more.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
    }

    function renderPay(ex) {
        if (!ex || ex.amount <= 0) { show(el.pay, false); return; }
        var html;
        if (ex.due <= 0) {
            html = '<p class="tc-pay__paid"><b>Extras paid.</b> Thank you!</p>';
        } else {
            html = '<div class="tc-pay__row"><span>Due for your extra photos</span><b class="tc-pay__amt">' + ttd(ex.due) + '</b></div>' +
                '<div class="tc-pay__actions">' +
                (state.payUrl ? '<a class="tc-btn tc-btn--primary" href="' + esc(state.payUrl) + '">Pay ' + ttd(ex.due) + ' by card</a>' : '') +
                (studioMode ? '<span class="tc-pay__studio">Or pay at the desk before you leave.</span>' : '') +
                '</div>' +
                (state.bank ? '<details class="tc-pay__bank"><summary>Pay by bank transfer</summary><pre>' + esc(state.bank) + '</pre><p>Use your shoot code <b>' + esc(code) + '</b> as the reference.</p></details>' : '');
        }
        el.pay.innerHTML = html;
        show(el.pay, true);
        var flag = params.get('payment');
        if (flag === 'success') toast('Payment received. Thank you!', 'ok');
        else if (flag === 'failed' || flag === 'error') toast(params.get('pmsg') || 'The payment did not go through. You were not charged.', 'error');
    }

    function remaining() {
        return state.proofs.filter(function (p) { return state.selected.indexOf(p.id) < 0; });
    }

    function renderMore(ex) {
        var rest = remaining();
        var p = state.pricing;
        if (!rest.length || p.unlimited || (ex && ex.tier === 'bundle') || (!sold() && !freeRoom(ex))) { show(el.more, false); return; }
        var free = freeRoom(ex);
        $('tc-more-title').textContent = free ? 'Choose ' + plural(free, 'more photo') : 'Want more of your photos?';
        var bundleAdd = addonQuote(0, true);
        var lede = rest.length === 1 ? 'Tap your other photo to add it' : 'Tap any of your other ' + rest.length + ' photos to add them';
        if (free) lede += '. ' + (free === 1 ? 'One more is' : free + ' more are') + ' included in your package' + (free < rest.length && sold() ? ', then extras are ' + packText() : '');
        else lede += ': ' + packText();
        lede += '.';
        if (bundleAdd > 0) lede += ' Or keep every photo for ' + ttd(bundleAdd) + ' more.';
        el.moreLede.textContent = lede;
        el.moreGrid.innerHTML = '';
        rest.forEach(function (proof) {
            el.moreGrid.appendChild(tile(proof, { toggle: toggleMore, list: remaining }));
        });
        paintMore();
        show(el.more, true);
    }

    function toggleMore(id) {
        var i = state.more.indexOf(id);
        if (i >= 0) state.more.splice(i, 1); else state.more.push(id);
        paintMore();
        refreshLightbox();
    }

    function addonQuote(count, bundle) {
        var ex = state.extras || { amount: 0 };
        var total = priceFor(state.selected.length + count, bundle);
        return Math.max(0, total.amount - (ex.amount || 0));
    }

    function paintMore() {
        el.moreGrid.querySelectorAll('.tc-tile').forEach(function (item) {
            var id = parseInt(item.getAttribute('data-id'), 10);
            var idx = state.more.indexOf(id);
            item.classList.toggle('is-chosen', idx >= 0);
            item.setAttribute('aria-pressed', idx >= 0 ? 'true' : 'false');
            item.querySelector('.tc-tile__num').textContent = idx >= 0 ? idx + 1 : '';
        });
        var n = state.more.length;
        var free = freeRoom(state.extras);
        var html = free ? '<span class="tc-more__count"><b>' + Math.min(state.selected.length + n, state.pricing.included) + ' of ' + state.pricing.included + '</b> chosen' + (n > free ? ' + ' + plural(n - free, 'extra') : '') + '</span>' : '';
        var cost = addonQuote(n, false);
        if (n) html += '<button type="button" class="tc-btn tc-btn--primary" data-add="some">Add ' + plural(n, 'photo') + ' · ' + (cost ? ttd(cost) : 'included') + '</button>';
        if (addonQuote(0, true) > 0 && !(n && n <= free)) html += '<button type="button" class="tc-btn ' + (n ? 'tc-btn--quiet' : 'tc-btn--primary') + '" data-add="all">Keep every photo · ' + ttd(addonQuote(0, true)) + '</button>';
        el.moreActions.innerHTML = html;
    }

    el.moreActions.addEventListener('click', function (e) {
        var b = e.target.closest('[data-add]');
        if (!b || state.busy) return;
        var all = b.getAttribute('data-add') === 'all';
        var count = all ? remaining().length : state.more.length;
        var cost = addonQuote(all ? 0 : state.more.length, all);
        ask(all ? 'Keep every photo?' : 'Add ' + plural(count, 'photo') + '?',
            (all ? 'All ' + plural(count, 'remaining photo') + ' join your selection' : (count === 1 ? 'It joins' : 'They join') + ' your selection') +
                (cost ? ' for <b>' + ttd(cost) + '</b>. You can pay by card, bank transfer or in the studio.' : ', included in your package.'),
            all ? 'Keep every photo' : 'Add ' + plural(count, 'photo')).then(function (yes) { if (yes) addMore(b, all, count); });
    });

    function addMore(b, all, count) {
        state.busy = true;
        b.disabled = true;
        b.textContent = 'Adding…';
        api('/addon', all ? { bundle: 1 } : { proof_ids: state.more.slice() }).then(function (data) {
            applyChoice(data);
            renderDone(true);
            toast(plural(data.added || count, 'photo') + ' added.', 'ok');
        }).catch(function (e) {
            toast(e.message, 'error');
            paintMore();
        }).then(function () { state.busy = false; });
    }

    // A small confirm dialog in the page's own style (resolves true / false).
    function ask(title, html, yesLabel) {
        return new Promise(function (resolve) {
            var box = document.createElement('div');
            box.className = 'tc-modal';
            box.innerHTML = '<div class="tc-modal__backdrop" data-close></div>' +
                '<div class="tc-modal__content" role="dialog" aria-modal="true" aria-labelledby="tc-ask-title">' +
                '<h3 id="tc-ask-title">' + esc(title) + '</h3><p>' + html + '</p>' +
                '<div class="tc-modal__actions"><button type="button" class="tc-btn tc-btn--quiet" data-no>Not now</button>' +
                '<button type="button" class="tc-btn tc-btn--primary" data-yes>' + esc(yesLabel) + '</button></div></div>';
            var done = function (v) { document.removeEventListener('keydown', onKey); box.remove(); resolve(v); };
            var onKey = function (e) { if (e.key === 'Escape') done(false); };
            box.addEventListener('click', function (e) {
                if (e.target.closest('[data-yes]')) done(true);
                else if (e.target.closest('[data-no]') || e.target.hasAttribute('data-close')) done(false);
            });
            document.addEventListener('keydown', onKey);
            portal.appendChild(box);
            box.querySelector('[data-yes]').focus();
        });
    }

    // ── Lightbox (bigger view, edited preview, select) ──

    var lb = null, lbList = [], lbIndex = -1;

    function openLightbox(id, list) {
        lbList = list;
        lbIndex = list.map(function (p) { return p.id; }).indexOf(id);
        if (lbIndex < 0) return;
        if (!lb) buildLightbox();
        lb.hidden = false;
        document.body.classList.add('tc-noscroll');
        // The phone's own Back closes the photo instead of leaving the page
        history.pushState({ tcPhoto: 1 }, '');
        paintLightbox();
        lb.querySelector('.tc-lb__close').focus();
    }

    function buildLightbox() {
        var hasPreset = !!twellerCulling.presetFilter;
        lb = document.createElement('div');
        lb.className = 'tc-lb';
        lb.setAttribute('role', 'dialog');
        lb.setAttribute('aria-modal', 'true');
        lb.setAttribute('aria-label', 'Photo viewer');
        lb.innerHTML =
            '<div class="tc-lb__top"><button type="button" class="tc-lb__close">' + ICON.prev + 'Back to photos</button><span class="tc-lb__count"></span></div>' +
            '<button type="button" class="tc-lb__nav tc-lb__nav--prev" aria-label="Previous photo">' + ICON.prev + '</button>' +
            '<div class="tc-lb__stage">' +
                '<img class="tc-lb__img" alt="" draggable="false">' +
                (hasPreset ? '<img class="tc-lb__img tc-lb__img--after" alt="" draggable="false" style="filter:' + esc(twellerCulling.presetFilter) + ';">' +
                    '<div class="tc-lb__divider"><span class="tc-lb__handle" aria-hidden="true"></span></div>' +
                    '<span class="tc-lb__label tc-lb__label--before">As shot</span><span class="tc-lb__label tc-lb__label--after">Edited preview</span>' : '') +
            '</div>' +
            '<button type="button" class="tc-lb__nav tc-lb__nav--next" aria-label="Next photo">' + ICON.next + '</button>' +
            '<div class="tc-lb__foot"><button type="button" class="tc-btn tc-lb__select"></button></div>' +
            (hasPreset ? '<p class="tc-lb__hint">Drag across the photo to compare it with our edited look. Final retouching is done by hand.</p>' : '');
        // On the page itself: inside the portal the site's own header could cover the Back button
        document.body.appendChild(lb);
        protect(lb);
        lb.addEventListener('error', renewLinks, true);

        if (hasPreset) {
            var stage = lb.querySelector('.tc-lb__stage');
            var after = lb.querySelector('.tc-lb__img--after');
            var divider = lb.querySelector('.tc-lb__divider');
            var setSplit = function (pct) {
                pct = Math.max(0, Math.min(100, pct));
                after.style.clipPath = 'inset(0 0 0 ' + pct + '%)';
                divider.style.left = pct + '%';
            };
            var dragging = false;
            var pos = function (e) { var r = stage.getBoundingClientRect(); return ((e.clientX - r.left) / r.width) * 100; };
            stage.addEventListener('pointerdown', function (e) { dragging = true; stage.setPointerCapture(e.pointerId); setSplit(pos(e)); });
            stage.addEventListener('pointermove', function (e) { if (dragging) setSplit(pos(e)); });
            stage.addEventListener('pointerup', function () { dragging = false; });
            lb._split = setSplit;
        }
        lb.querySelector('.tc-lb__close').addEventListener('click', closeLightbox);
        lb.querySelector('.tc-lb__nav--prev').addEventListener('click', function () { step(-1); });
        lb.querySelector('.tc-lb__nav--next').addEventListener('click', function () { step(1); });
        lb.querySelector('.tc-lb__select').addEventListener('click', function () {
            var proof = lbList[lbIndex];
            if (!proof) return;
            if (state.submitted) toggleMore(proof.id); else toggle(proof.id);
        });
        lb.addEventListener('click', function (e) { if (e.target === lb || e.target.classList.contains('tc-lb__foot')) closeLightbox(); });
        document.addEventListener('keydown', function (e) {
            if (!lb || lb.hidden) return;
            if (e.key === 'Escape') closeLightbox();
            if (e.key === 'ArrowLeft') step(-1);
            if (e.key === 'ArrowRight') step(1);
        });
        var touchX = null;
        lb.addEventListener('touchstart', function (e) { if (!e.target.closest('.tc-lb__stage')) touchX = e.touches[0].clientX; }, { passive: true });
        lb.addEventListener('touchend', function (e) {
            if (touchX === null) return;
            var dx = e.changedTouches[0].clientX - touchX;
            touchX = null;
            if (Math.abs(dx) > 50) step(dx < 0 ? 1 : -1);
        });
    }

    function step(d) {
        var i = lbIndex + d;
        if (i < 0 || i >= lbList.length) return;
        lbIndex = i;
        paintLightbox();
    }

    function paintLightbox() {
        var proof = lbList[lbIndex];
        if (!lb || !proof) return;
        lb.querySelectorAll('.tc-lb__img').forEach(function (im) { im.src = proof.url || proof.thumb_url; });
        if (lb._split) lb._split(50);
        lb.querySelector('.tc-lb__count').textContent = (lbIndex + 1) + ' of ' + lbList.length;
        lb.querySelector('.tc-lb__nav--prev').style.visibility = lbIndex > 0 ? 'visible' : 'hidden';
        lb.querySelector('.tc-lb__nav--next').style.visibility = lbIndex < lbList.length - 1 ? 'visible' : 'hidden';
        refreshLightbox();
    }

    function refreshLightbox() {
        if (!lb || lb.hidden) return;
        var proof = lbList[lbIndex];
        if (!proof) return;
        var on = state.submitted ? state.more.indexOf(proof.id) >= 0 : state.selected.indexOf(proof.id) >= 0;
        var btn = lb.querySelector('.tc-lb__select');
        btn.className = 'tc-btn tc-lb__select ' + (on ? 'tc-btn--gold' : 'tc-btn--primary');
        btn.textContent = on ? 'Chosen · tap to remove' : (state.submitted ? 'Add this photo' : 'Choose this photo');
    }

    function closeLightbox() {
        if (!lb || lb.hidden) return;
        if (history.state && history.state.tcPhoto) history.back(); else hideLightbox();
    }
    window.addEventListener('popstate', hideLightbox);
    if (history.state && history.state.tcPhoto) history.replaceState(null, '');   // refreshed while a photo was open

    function hideLightbox() {
        if (!lb || lb.hidden) return;
        lb.hidden = true;
        document.body.classList.remove('tc-noscroll');
        var proof = lbList[lbIndex], at = proof && portal.querySelector('.tc-grid .tc-tile[data-id="' + proof.id + '"]');
        if (at && at.offsetParent) { at.scrollIntoView({ block: 'nearest' }); at.focus({ preventScroll: true }); }
    }

    // ── Backdrops: which one goes on which photo ─────────

    function bdMine() { return (bd && bd.mine) ? bd.mine : []; }
    function bdHasChoice() { var n = bdMine().length; return n > 1 || (n === 1 && bd && !bd.primary_digital); }
    function bdDefault() {
        var mine = bdMine();
        if (bd && bd.primary_digital && mine.some(function (m) { return m.key === bd.primary; })) return bd.primary;
        if (mine.length === 1 && bd && bd.primary_digital) return mine[0].key;
        return bd ? bd.keep : '';
    }
    function bdKeyFor(id) {
        var k = bdAssign[id];
        var ok = k === (bd && bd.keep) || bdMine().some(function (m) { return m.key === k; });
        return ok ? k : bdDefault();
    }
    function bdThumb(key) { var m = bdMine().filter(function (x) { return x.key === key; })[0]; return m ? m.thumb : ''; }
    function bdName(key) {
        if (bd && key === bd.keep) return 'Keep as shot';
        var m = bdMine().filter(function (x) { return x.key === key; })[0];
        return m ? m.name : '';
    }

    function backdropPicker(id) {
        // One backdrop for everything: the panel above says so; no label on every tile.
        if (!bd || !bdMine().length || !bdHasChoice()) return null;
        var wrap = document.createElement('div');
        wrap.className = 'tc-bdpick';
        ['click', 'mousedown', 'touchstart', 'pointerdown', 'keydown'].forEach(function (ev) {
            wrap.addEventListener(ev, function (e) { e.stopPropagation(); }, { passive: true });
        });
        paintPicker(wrap, id);
        return wrap;
    }

    function paintPicker(wrap, id) {
        var key = bdKeyFor(id);
        var th = bdThumb(key);
        if (!bdHasChoice()) {
            wrap.innerHTML = (th ? '<img src="' + esc(th) + '" alt="">' : '') + '<span class="tc-bdpick__fixed">' + esc(bdName(key)) + '</span>';
            return;
        }
        var opts = bdMine().map(function (m) { return '<option value="' + esc(m.key) + '"' + (m.key === key ? ' selected' : '') + '>' + esc(m.name) + '</option>'; }).join('') +
            '<option value="' + esc(bd.keep) + '"' + (key === bd.keep ? ' selected' : '') + '>Keep as shot</option>';
        wrap.innerHTML = (th ? '<img src="' + esc(th) + '" alt="">' : '<span class="tc-bdpick__dot" aria-hidden="true"></span>') +
            '<select aria-label="Backdrop for this photo">' + opts + '</select>';
        var sel = wrap.querySelector('select');
        sel.addEventListener('change', function () {
            bdAssign[id] = sel.value;
            paintPicker(wrap, id);
            renderBackdropPanel();
        });
    }

    function repaintPickers() {
        el.grid.querySelectorAll('.tc-tile').forEach(function (item) {
            var id = parseInt(item.getAttribute('data-id'), 10);
            var old = item.querySelector('.tc-bdpick');
            var neu = backdropPicker(id);
            if (old && neu) item.replaceChild(neu, old); else if (neu) item.appendChild(neu); else if (old) old.remove();
        });
        paintSelection();
    }

    function renderBackdropPanel() {
        var box = $('tc-bd');
        if (!box || !bd) return;
        var mine = bdMine();
        if (!mine.length && !bd.free_available) { box.hidden = true; return; }
        if (mine.length === 1 && !bdHasChoice() && !bd.free_available) {
            // One backdrop for everything: a single line, no counts.
            box.className = 'tc-bd tc-bd--line';
            box.innerHTML = (mine[0].thumb ? '<img src="' + esc(mine[0].thumb) + '" alt="">' : '') +
                '<p>Every photo you choose gets the <b>' + esc(mine[0].name) + '</b> backdrop.</p>';
            box.hidden = false;
            return;
        }
        box.className = 'tc-bd';
        var counts = {};
        state.selected.forEach(function (id) { var k = bdKeyFor(id); counts[k] = (counts[k] || 0) + 1; });
        var chips = mine.map(function (m) {
            var c = counts[m.key] || 0;
            return '<li class="tc-bd__chip">' + (m.thumb ? '<img src="' + esc(m.thumb) + '" alt="">' : '') + '<span><b>' + esc(m.name) + '</b><small>' + plural(c, 'photo') + '</small></span></li>';
        }).join('');
        var html = '<div class="tc-bd__head"><h2 class="tc-bd__title">Your backdrops</h2>' +
            (bdHasChoice() ? '<p class="tc-bd__hint">Choose a photo, then pick its backdrop from the menu under it.</p>'
                : (mine.length ? '<p class="tc-bd__hint">Every photo you choose gets this backdrop.</p>' : '')) + '</div>';
        if (mine.length) html += '<ul class="tc-bd__chips">' + chips + (counts[bd.keep] ? '<li class="tc-bd__chip tc-bd__chip--keep"><span><b>Keep as shot</b><small>' + plural(counts[bd.keep], 'photo') + '</small></span></li>' : '') + '</ul>';
        if (bd.free_available && bd.free_options && bd.free_options.length) {
            html += '<div class="tc-bd__free"><p class="tc-bd__freetitle">Your early-bird gift: <b>one extra backdrop, free</b>. Choose it now and use it on any of your photos.</p>' +
                '<div class="tc-bd__freegrid">' + bd.free_options.map(function (o) {
                    return '<button type="button" class="tc-bd__freeopt" data-key="' + esc(o.key) + '">' + (o.thumb ? '<img src="' + esc(o.thumb) + '" alt="">' : '') + '<span>' + esc(o.name) + '</span></button>';
                }).join('') + '</div><p class="tc-bd__freemsg" role="status" aria-live="polite"></p></div>';
        }
        box.innerHTML = html;
        box.hidden = false;
        box.querySelectorAll('.tc-bd__freeopt').forEach(function (b) {
            b.addEventListener('click', function () { redeemFree(b.getAttribute('data-key'), b); });
        });
    }

    function redeemFree(key, btn) {
        var msg = document.querySelector('.tc-bd__freemsg');
        if (msg) msg.textContent = 'Adding your free backdrop…';
        btn.disabled = true;
        api('/redeem-backdrop', { key: key }).then(function (j) {
            bd = j.backdrops;
            renderBackdropPanel();
            repaintPickers();
        }).catch(function (e) {
            if (msg) msg.textContent = e.message;
            btn.disabled = false;
        });
    }

    function backdropSummary() {
        if (!bd || !bdMine().length) return '';
        var counts = {};
        state.selected.forEach(function (id) { var k = bdKeyFor(id); counts[k] = (counts[k] || 0) + 1; });
        return Object.keys(counts).map(function (k) { return counts[k] + ' × ' + bdName(k); }).join(', ');
    }

    // Basic image protection
    function protect(box) {
        ['contextmenu', 'dragstart'].forEach(function (ev) { box.addEventListener(ev, function (e) { if (e.target.tagName === 'IMG') e.preventDefault(); }); });
    }
    protect(portal);

    load();
})();
