// Gift cards — purchase form and the buyer's order page ([tweller_gift_cards]).
(function () {
    'use strict';

    var cfg = window.tweller_gc || {};
    var $ = function (id) { return document.getElementById(id); };

    function money(n) {
        n = Number(n) || 0;
        return 'TT$' + n.toLocaleString(undefined, { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 });
    }

    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }

    // ═════════════════════ Purchase form ═════════════════════

    function initPurchase() {
        var form = $('tgc-form');
        if (!form) return;

        var state = {
            kind: (cfg.packages && cfg.packages.length) ? 'package' : 'amount',
            pkg: null,
            amount: 0
        };

        // Kind tabs
        form.querySelectorAll('.tgc-tab').forEach(function (tab) {
            tab.addEventListener('click', function () {
                state.kind = tab.getAttribute('data-kind');
                form.querySelectorAll('.tgc-tab').forEach(function (t) {
                    var on = t === tab;
                    t.classList.toggle('is-on', on);
                    t.setAttribute('aria-selected', on ? 'true' : 'false');
                });
                form.querySelectorAll('.tgc-kind').forEach(function (k) {
                    k.hidden = k.getAttribute('data-kind') !== state.kind;
                });
                update();
            });
        });

        // Package cards
        var pkgHost = $('tgc-pkgs');
        var typeWrap = $('tgc-type-wrap');
        var typeSel = $('tgc-type');
        (cfg.packages || []).forEach(function (p) {
            var b = document.createElement('button');
            b.type = 'button';
            b.className = 'tgc-pkg';
            b.innerHTML = '<span class="tgc-pkg__name">' + esc(p.name) + '</span>' +
                '<span class="tgc-pkg__price">' + money(p.price) + '</span>' +
                (p.features && p.features.length ? '<span class="tgc-pkg__feat">' + p.features.map(esc).join(' · ') + '</span>' : '');
            b.addEventListener('click', function () {
                state.pkg = p;
                pkgHost.querySelectorAll('.tgc-pkg').forEach(function (x) { x.classList.toggle('is-on', x === b); });
                // Which kinds of shoot this package can be used for.
                typeSel.innerHTML = '<option value="">Let them choose</option>';
                Object.keys(p.types || {}).forEach(function (k) {
                    var o = document.createElement('option');
                    o.value = k; o.textContent = p.types[k];
                    typeSel.appendChild(o);
                });
                typeWrap.hidden = !Object.keys(p.types || {}).length;
                update();
            });
            pkgHost.appendChild(b);
        });
        if (typeSel) typeSel.addEventListener('change', update);

        // Amount chips + custom
        var chips = $('tgc-chips');
        var custom = $('tgc-custom');
        (cfg.presets || []).forEach(function (v) {
            var c = document.createElement('button');
            c.type = 'button';
            c.className = 'tgc-chip';
            c.textContent = money(v);
            c.addEventListener('click', function () {
                state.amount = v;
                custom.value = '';
                chips.querySelectorAll('.tgc-chip').forEach(function (x) { x.classList.toggle('is-on', x === c); });
                update();
            });
            chips.appendChild(c);
        });
        if (custom) custom.addEventListener('input', function () {
            state.amount = parseFloat(custom.value) || 0;
            chips.querySelectorAll('.tgc-chip').forEach(function (x) { x.classList.remove('is-on'); });
            update();
        });

        ['tgc-rname', 'tgc-message', 'tgc-pname'].forEach(function (id) {
            var el = $(id);
            if (el) el.addEventListener('input', update);
        });

        // Delivery date only matters when emailing them
        var dateEl = $('tgc-date');
        form.querySelectorAll('input[name="tgc-sendto"]').forEach(function (r) {
            r.addEventListener('change', function () {
                var toThem = form.querySelector('input[name="tgc-sendto"]:checked').value === 'recipient';
                dateEl.disabled = !toThem;
                $('tgc-remail').required = toThem;
            });
        });
        $('tgc-remail').required = true;

        function total() {
            if (state.kind === 'package') return state.pkg ? state.pkg.price : 0;
            return state.amount;
        }

        function update() {
            var t = total();
            $('tgc-total').textContent = t ? money(t) : '—';
            var what = 'Choose a gift';
            if (state.kind === 'package' && state.pkg) {
                var tn = typeSel && typeSel.value ? typeSel.options[typeSel.selectedIndex].text + ' — ' : '';
                what = tn + state.pkg.name;
            } else if (state.kind === 'amount' && state.amount) {
                what = money(state.amount) + ' gift card';
            }
            $('tgc-pv-what').textContent = what;
            var to = $('tgc-rname').value.trim(), from = $('tgc-pname').value.trim();
            $('tgc-pv-to').textContent = [to ? 'For ' + to : '', from ? 'From ' + from : ''].filter(Boolean).join(' · ');
            var msg = $('tgc-message').value.trim();
            $('tgc-pv-msg').textContent = msg ? '“' + msg + '”' : '';
        }
        update();

        // Coming from a "gift this" link: ?package=full
        var want = new URLSearchParams(location.search).get('package');
        if (want) {
            var idx = (cfg.packages || []).findIndex(function (p) { return p.key === want; });
            if (idx >= 0) pkgHost.querySelectorAll('.tgc-pkg')[idx].click();
        }

        form.addEventListener('submit', async function (e) {
            e.preventDefault();
            var err = $('tgc-error');
            err.hidden = true;

            var amount = total();
            if (!amount) return fail('Please choose a session or an amount.');
            if (state.kind === 'amount' && (amount < cfg.min || amount > cfg.max)) {
                return fail('Please choose an amount between ' + money(cfg.min) + ' and ' + money(cfg.max) + '.');
            }
            if (!form.reportValidity()) return;

            var payEl = form.querySelector('input[name="tgc-pay"]:checked') || form.querySelector('input[name="tgc-pay"]');
            var sendTo = form.querySelector('input[name="tgc-sendto"]:checked').value;
            var btn = $('tgc-buy');
            btn.disabled = true;
            btn.textContent = 'One moment…';

            try {
                var res = await fetch(cfg.rest + 'order', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        kind: state.kind,
                        package: state.pkg ? state.pkg.key : '',
                        session_type: typeSel ? typeSel.value : '',
                        amount: state.kind === 'amount' ? amount : 0,
                        recipient_name: $('tgc-rname').value.trim(),
                        recipient_email: $('tgc-remail').value.trim(),
                        message: $('tgc-message').value.trim(),
                        send_to: sendTo,
                        deliver_on: sendTo === 'recipient' ? dateEl.value : '',
                        purchaser_name: $('tgc-pname').value.trim(),
                        purchaser_email: $('tgc-pemail').value.trim(),
                        purchaser_phone: $('tgc-pphone').value.trim(),
                        pay: payEl ? payEl.value : 'bank'
                    })
                });
                var data = await res.json();
                if (!res.ok || !data.ok) throw new Error(data.message || 'Something went wrong — please try again.');
                try { if (typeof window.fbq === 'function') window.fbq('track', 'InitiateCheckout', { content_name: 'Gift card' }); } catch (x) {}
                window.location.href = data.pay_url || data.view_url;
            } catch (ex) {
                btn.disabled = false;
                btn.textContent = 'Buy gift card';
                fail(ex.message);
            }

            function fail(msg) {
                err.textContent = msg;
                err.hidden = false;
            }
        });
    }

    // ═════════════════════ Receipt upload (bank transfer) ═════════════════════
    // Same two-step flow as the booking tracker: read the receipt in the
    // browser (free OCR), let the buyer confirm or correct the amount, then
    // upload — so the studio sees the amount next to the receipt.

    function readAmount(text) {
        var labeled = text.match(/(?:transfer\s+amount|amount)[\s:]*(?:TTD|\$)?\s?(\d{1,3}(?:,\d{3})*(?:\.\d{2})?)/i);
        if (labeled && labeled[1]) return parseFloat(labeled[1].replace(/[^\d.]/g, ''));
        var cur = text.match(/(?:TTD|\$)\s?(\d{1,3}(?:,\d{3})*(?:\.\d{2})?)/gi);
        var plain = text.match(/\b\d{1,3}(?:,\d{3})*\.\d{2}\b/g);
        var list = (cur || plain || []).map(function (m) { return parseFloat(m.replace(/[^\d.]/g, '')); })
            .filter(function (a) { return !isNaN(a) && a > 0; });
        return list.length ? Math.max.apply(null, list) : null;
    }

    function readRef(text) {
        var m = text.match(/(?:ref(?:erence)?\s*(?:no\.?|#|number)?|transaction\s*(?:id|no\.?|#)?|trx\s*(?:id|no\.?|#)?)\s*[:\-#]?\s*([a-z0-9]{6,15})/i);
        return m && m[1] ? m[1].toUpperCase() : '';
    }

    function initReceipt() {
        var form = $('tgc-receipt');
        if (!form) return;

        var bank = $('tgc-receipt-bank'), other = $('tgc-receipt-bank-other');
        bank.addEventListener('change', function () {
            other.hidden = bank.value !== 'Other';
            other.required = bank.value === 'Other';
        });

        var stage = 'scan', pendingRef = '';
        var fileEl = $('tgc-receipt-file'), btn = $('tgc-receipt-btn');
        var confirmBox = $('tgc-receipt-confirm'), amountEl = $('tgc-receipt-amount');
        var status = $('tgc-receipt-status'), err = $('tgc-receipt-error');
        var expected = parseFloat(form.getAttribute('data-expected')) || 0;

        fileEl.addEventListener('change', function () {
            stage = 'scan';
            confirmBox.hidden = true;
            btn.textContent = 'Verify receipt upload';
        });

        form.addEventListener('submit', async function (e) {
            e.preventDefault();
            err.hidden = true;
            if (!form.reportValidity() || !fileEl.files.length) return;
            var file = fileEl.files[0];

            if (stage === 'confirm') return upload(file);

            btn.disabled = true;
            btn.textContent = 'Reading receipt…';
            status.hidden = false;
            status.textContent = 'Reading your receipt…';

            var amount = null;
            pendingRef = '';
            if (window.Tesseract) {
                try {
                    var worker = await Tesseract.createWorker('eng');
                    var ret = await worker.recognize(file);
                    await worker.terminate();
                    amount = readAmount(ret.data.text || '');
                    pendingRef = readRef(ret.data.text || '');
                } catch (x) { console.error('OCR failed', x); }
            }

            stage = 'confirm';
            status.hidden = true;
            amountEl.value = amount ? amount.toFixed(2) : '';
            var note = $('tgc-receipt-note');
            if (amount && Math.abs(amount - expected) < 0.01) {
                note.textContent = 'We read ' + money(amount) + ' from your receipt — that matches your gift card. Submit to finish.';
            } else if (amount) {
                note.textContent = 'We read ' + money(amount) + ' from your receipt, but the gift card is ' + money(expected) + '. Please check it, correct it if needed, then submit.';
            } else {
                note.textContent = "We couldn't read the amount automatically. Please type the amount you transferred, then submit.";
            }
            confirmBox.hidden = false;
            btn.disabled = false;
            btn.textContent = 'Confirm & submit receipt';
            amountEl.focus();
        });

        async function upload(file) {
            btn.disabled = true;
            btn.textContent = 'Uploading…';
            var fd = new FormData();
            fd.append('receipt', file);
            fd.append('ref', cfg.ref);
            fd.append('token', cfg.token);
            var amt = parseFloat(amountEl.value);
            if (amt > 0) fd.append('ocr_amounts', 'TTD ' + amt.toFixed(2));
            fd.append('amount_confirmed', '1');
            if (pendingRef) fd.append('ocr_reference', pendingRef);
            fd.append('bank_name', bank.value === 'Other' ? other.value : bank.value);
            try {
                var res = await fetch(cfg.rest + 'receipt', { method: 'POST', body: fd });
                var data = await res.json();
                if (!res.ok || !data.ok) throw new Error(data.message || 'Upload failed — please try again.');
                status.hidden = false;
                status.textContent = 'Uploaded — thank you! Refreshing…';
                setTimeout(function () { window.location.reload(); }, 1200);
            } catch (x) {
                btn.disabled = false;
                btn.textContent = 'Confirm & submit receipt';
                err.textContent = x.message;
                err.hidden = false;
            }
        }
    }

    function boot() { initPurchase(); initReceipt(); }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();
})();
