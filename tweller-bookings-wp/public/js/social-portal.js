/* Picking and downloading photos in the social media portal. */
(function () {
    'use strict';
    var tiles = Array.prototype.slice.call(document.querySelectorAll('.ph'));
    var get = document.getElementById('get'), count = document.getElementById('count');
    var viewer = document.getElementById('viewer'), ask = document.getElementById('ask');
    var at = 0;
    var phone = window.matchMedia('(pointer: coarse)').matches && !!navigator.canShare;

    function picked() { return tiles.filter(function (t) { return t.classList.contains('ph--on'); }); }
    function fresh(list) { return list.filter(function (t) { return !t.classList.contains('ph--done'); }); }
    function s(n) { return n + ' photo' + (n === 1 ? '' : 's'); }

    function paint() {
        var p = picked(), n = fresh(p).length;
        count.textContent = !p.length ? 'Nothing picked yet'
            : s(p.length) + ' picked' + (SP.remaining === null ? '' : ', ' + (SP.remaining - n) + ' left after this');
        get.disabled = !p.length;
        document.getElementById('viewer-pick').textContent = tiles[at] && tiles[at].classList.contains('ph--on') ? 'Unpick this photo' : 'Pick this photo';
    }

    function toggle(t) {
        var on = !t.classList.contains('ph--on');
        if (on && SP.remaining !== null && !t.classList.contains('ph--done') && fresh(picked()).length >= SP.remaining) {
            say(SP.remaining ? 'That’s all ' + SP.remaining : 'No photos left',
                SP.remaining ? 'This client allows ' + SP.limit + ' posted photos in total. Unpick one to choose another.' : 'All ' + SP.limit + ' photos this client allows have been used. You can still download the ones marked “Used”.',
                [['OK']]);
            return;
        }
        t.classList.toggle('ph--on', on);
        t.querySelector('.ph__pick').setAttribute('aria-pressed', on);
        paint();
    }

    function say(title, text, buttons) {
        ask.querySelector('h2').textContent = title;
        ask.querySelector('p').textContent = text;
        var box = ask.querySelector('.ask__btns');
        box.innerHTML = '';
        buttons.forEach(function (b, i) {
            var x = document.createElement('button');
            x.className = 'btn' + (i ? ' btn--plain' : '');
            x.textContent = b[0];
            x.onclick = function () { if (!b[2]) ask.close(); if (b[1]) b[1](); };
            box.appendChild(x);
        });
        if (!ask.open) ask.showModal();
    }

    // Large view. The open photo is kept in the address (#photo-12), so a
    // refresh stays on it and the phone's back button closes it.
    var behind = [].slice.call(document.querySelectorAll('.top, main > :not(#viewer):not(#ask):not(#grid):not(script), .ph'));
    function shown() { return tiles.findIndex(function (t) { return location.hash === '#photo-' + t.dataset.id; }); }
    function draw() {
        var i = shown(), was = tiles.findIndex(function (t) { return t.classList.contains('ph--view'); });
        if (i === was) return;
        if (was >= 0) tiles[was].classList.remove('ph--view');
        behind.forEach(function (e) { e.inert = i >= 0; });
        document.documentElement.classList.toggle('sp-viewing', i >= 0);
        viewer.hidden = i < 0;
        if (i < 0) {
            tiles[was].scrollIntoView({ block: 'nearest' });
            tiles[was].querySelector('.ph__big').focus({ preventScroll: true });
            return;
        }
        at = i;
        tiles[i].classList.add('ph--view');
        paint();
        if (was < 0) document.getElementById('viewer-pick').focus({ preventScroll: true });
    }
    function show(i) {
        var url = '#photo-' + tiles[(i + tiles.length) % tiles.length].dataset.id;
        if (shown() < 0) history.pushState({ inside: true }, '', url);
        else history.replaceState(history.state, '', url);
        draw();
    }
    function hide() {
        if (history.state && history.state.inside) return history.back();
        history.replaceState(null, '', location.pathname + location.search);
        draw();
    }
    window.addEventListener('popstate', draw);
    window.addEventListener('hashchange', draw);
    tiles.forEach(function (t, i) {
        t.querySelector('.ph__pick').onclick = function () { toggle(t); };
        t.querySelector('.ph__big').onclick = function () { show(i); };
    });
    viewer.querySelectorAll('[data-go]').forEach(function (b) { b.onclick = function () { show(at + Number(b.dataset.go)); }; });
    viewer.querySelector('.viewer__x').onclick = hide;
    document.getElementById('viewer-pick').onclick = function () { toggle(tiles[at]); };
    document.addEventListener('keydown', function (e) {
        if (viewer.hidden || ask.open) return;
        if (e.key === 'ArrowLeft') show(at - 1);
        if (e.key === 'ArrowRight') show(at + 1);
        if (e.key === 'Escape') hide();
    });
    draw();

    // Download
    get.onclick = function () {
        var p = picked(), n = fresh(p).length;
        if (SP.limit === null || !n) return claim(p);
        say('Download ' + s(p.length) + '?', s(n) + ' will count towards the ' + SP.limit + ' this client allows, leaving ' + (SP.remaining - n) + '. This can’t be undone here.',
            [['Download', function () { claim(p); }], ['Not yet']]);
    };

    async function claim(p) {
        get.disabled = true;
        try {
            var body = new URLSearchParams({ do: 'claim', _wpnonce: SP.nonce, album: SP.album, ids: p.map(function (t) { return t.dataset.id; }).join(',') });
            var res = await fetch(SP.url, { method: 'POST', body: body, credentials: 'same-origin' });
            var data = await res.json().catch(function () { return {}; });
            if (!res.ok) throw new Error(data.message || 'The website could not do that. Try again.');
            if (SP.remaining !== null) SP.remaining -= fresh(p).length;
            p.forEach(function (t) {
                if (!t.classList.contains('ph--done')) {
                    t.classList.add('ph--done');
                    t.querySelector('.ph__pick').insertAdjacentHTML('beforeend', '<span class="ph__done">Used</span>');
                }
                t.classList.remove('ph--on');
                t.querySelector('.ph__pick').setAttribute('aria-pressed', false);
            });
            var tag = document.querySelector('.lead .tag');
            if (SP.remaining !== null) tag.textContent = SP.remaining ? SP.remaining + ' left to post' : 'All ' + SP.limit + ' used';
            paint();
            if (phone && data.files.length <= 20) await toPhone(data);
            else save(data);
        } catch (e) { say('That didn’t work', e.message, [['OK']]); }
        paint();
    }

    function save(data) {
        var a = document.createElement('a');
        a.href = data.files.length === 1 ? data.files[0].url : data.zip;
        a.download = '';
        document.body.appendChild(a);
        a.click();
        a.remove();
    }

    // On a phone the share sheet saves straight to Photos, or opens Instagram.
    // It only opens from a tap, so fetch the files first and then ask for one.
    async function toPhone(data) {
        var files = [];
        try {
            for (var i = 0; i < data.files.length; i++) {
                say('Getting your photos', (i + 1) + ' of ' + data.files.length + '…', []);
                var r = await fetch(data.files[i].url, { credentials: 'same-origin' });
                if (!r.ok) throw new Error('fetch');
                var blob = await r.blob();
                files.push(new File([blob], data.files[i].name, { type: blob.type || 'image/jpeg' }));
            }
        } catch (e) {
            return say('The download was interrupted', 'These photos are marked “Used”, so trying again is free.', [['Try again', function () { toPhone(data); }, true], ['Close']]);
        }
        var plain = ['Download as a file', function () { save(data); }];
        if (!navigator.canShare({ files: files })) return say('Your photos are ready', s(files.length), [plain, ['Close']]);
        say('Your photos are ready', 'Save them to your phone, or send them straight to Instagram, Facebook or WhatsApp.', [
            ['Save or share ' + s(files.length), function () {
                navigator.share({ files: files }).then(function () { ask.close(); }, function (e) {
                    if (e.name !== 'AbortError') save(data);
                });
            }, true], plain, ['Close']
        ]);
    }
    paint();
})();
