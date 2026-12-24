/**
 * Face-aware thumbnails. Finds the faces in a photo on the phone itself (no
 * photo leaves the device) and works out a crop that shows them clearly.
 * Results are remembered per photo, so each photo is only looked at once.
 */
var Faces = (function () {
    'use strict';

    var STORE = 'tb_faces_v1', MAX_STORED = 1500;
    var known = {};
    try { known = JSON.parse(localStorage.getItem(STORE) || '{}') || {}; } catch (e) { known = {}; }

    var saveTimer;
    function save() {
        clearTimeout(saveTimer);
        saveTimer = setTimeout(function () {
            var keys = Object.keys(known);
            keys.slice(0, Math.max(0, keys.length - MAX_STORED)).forEach(function (k) { delete known[k]; });
            try { localStorage.setItem(STORE, JSON.stringify(known)); } catch (e) {}
        }, 400);
    }

    // The detector is 1.3 MB, so it is loaded on first use, not at startup.
    var ready;
    function detector() {
        if (!ready) {
            ready = new Promise(function (resolve, reject) {
                var s = document.createElement('script');
                s.src = 'vendor/face-api/face-api.js';
                s.onload = resolve;
                s.onerror = function () { reject(new Error('face detector missing')); };
                document.head.appendChild(s);
            }).then(async function () {
                try { await faceapi.tf.setBackend('webgl'); } catch (e) {}
                await faceapi.tf.ready();
                await faceapi.nets.tinyFaceDetector.loadFromUri('vendor/face-api');
            });
        }
        return ready;
    }

    // Pixels are only readable from the photo's own site, so the installed app
    // downloads through Capacitor's native HTTP, which has no such limit.
    async function pixels(url) {
        var http = window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform() &&
            window.Capacitor.Plugins && window.Capacitor.Plugins.CapacitorHttp;
        var src, revoke = false;
        if (http) {
            var r = await http.get({ url: url, responseType: 'blob' });
            if (r.status !== 200) throw new Error('HTTP ' + r.status);
            src = 'data:image/jpeg;base64,' + r.data;
        } else {
            var res = await fetch(url);
            if (!res.ok) throw new Error('HTTP ' + res.status);
            src = URL.createObjectURL(await res.blob());
            revoke = true;
        }
        try {
            var img = new Image();
            img.src = src;
            await img.decode();
            return img;
        } finally { if (revoke) URL.revokeObjectURL(src); }
    }

    // One photo at a time, so scrolling stays smooth.
    var chain = Promise.resolve();

    /** { r: width/height, n: faces, b: [x, y, w, h] 0..1 around them, s: clarity } or null. */
    function photo(id, url) {
        if (known[id]) return Promise.resolve(known[id]);
        var job = chain.then(async function () {
            if (known[id]) return known[id];
            await detector();
            var img = await pixels(url);
            var w = img.naturalWidth, h = img.naturalHeight;
            var found = await faceapi.detectAllFaces(img, new faceapi.TinyFaceDetectorOptions({ inputSize: 512, scoreThreshold: 0.45 }));
            var biggest = found.reduce(function (m, f) { return Math.max(m, f.box.height); }, 0);
            // People in the background are not who the album is about.
            found = found.filter(function (f) { return f.box.height > biggest * 0.4; });
            var out = { r: w / h, n: found.length, b: null, s: 0 };
            if (found.length) {
                var x0 = 1, y0 = 1, x1 = 0, y1 = 0, size = 0, sure = 0;
                found.forEach(function (f) {
                    x0 = Math.min(x0, f.box.x / w); y0 = Math.min(y0, f.box.y / h);
                    x1 = Math.max(x1, (f.box.x + f.box.width) / w); y1 = Math.max(y1, (f.box.y + f.box.height) / h);
                    size += f.box.height / Math.max(w, h); sure += f.score;
                });
                x0 = Math.max(0, x0); y0 = Math.max(0, y0); x1 = Math.min(1, x1); y1 = Math.min(1, y1);
                out.b = [x0, y0, x1 - x0, y1 - y0].map(function (v) { return Math.round(v * 1000) / 1000; });
                out.s = Math.min(0.3, size / found.length) * (sure / found.length) * (1 + 0.15 * Math.min(3, found.length - 1));
            }
            known[id] = out;
            save();
            return out;
        });
        chain = job.catch(function () {});
        return job.catch(function () { return null; });
    }

    /** The clearest photo of a few candidates: { photo, info }. */
    async function best(photos) {
        var pick = { photo: photos[0], info: null };
        for (var i = 0; i < photos.length; i++) {
            var info = await photo(photos[i].id, photos[i].thumb);
            if (info && (!pick.info || info.s > pick.info.s)) pick = { photo: photos[i], info: info };
        }
        return pick;
    }

    /** Crop as fractions of the photo: faces about 40% of the frame, never zoomed to mush. */
    function crop(info, frame) {
        var MIN = 0.45;                               // keep at least this much of the photo's width
        var fullW = Math.min(1, frame / info.r);      // widest crop of this shape that fits
        var b = info.b;
        var w = Math.max(b[2] / 0.7, (b[3] / info.r) / 0.4 * frame, MIN);
        w = Math.min(w, fullW);
        var h = w * info.r / frame;
        var x = Math.min(Math.max(0, b[0] + b[2] / 2 - w / 2), 1 - w);
        var y = Math.min(Math.max(0, b[1] + b[3] / 2 - h * 0.42), 1 - h);
        return { x: x, y: y, w: w, h: h };
    }

    /** Position an <img> inside its (overflow:hidden, positioned) frame. */
    function place(img, info, focus) {
        var box = img.parentNode.getBoundingClientRect();
        if (info && info.b && box.width && box.height) {
            var c = crop(info, box.width / box.height);
            img.style.cssText = 'position:absolute;max-width:none;object-fit:fill;width:' + (100 / c.w) + '%;height:' + (100 / c.h) + '%;left:' +
                (-c.x / c.w * 100) + '%;top:' + (-c.y / c.h * 100) + '%;';
        } else {
            // No faces found (or not looked at yet): heads are usually in the upper part.
            img.style.cssText = 'object-position:' + (focus ? focus.x + '% ' + focus.y + '%' : '50% 25%') + ';';
        }
    }

    /**
     * Fill a frame with the best of `photos`, now with a sensible crop and
     * again once the faces are known. Waits until it is near the screen.
     */
    function fill(frame, photos, focus) {
        var img = document.createElement('img');
        img.alt = '';
        img.loading = 'lazy';
        frame.appendChild(img);
        if (!photos || !photos.length) { img.remove(); return; }

        var done = photos.every(function (p) { return known[p.id]; });
        if (!done) { img.src = photos[0].thumb; place(img, null, focus); }

        async function refine() {
            var pick = await best(photos);
            if (!frame.isConnected) return;
            if (img.src !== pick.photo.thumb) img.src = pick.photo.thumb;
            place(img, pick.info, focus);
        }
        var seen = new IntersectionObserver(function (entries) {
            if (entries.some(function (e) { return e.isIntersecting; })) { seen.disconnect(); refine(); }
        }, { rootMargin: '300px' });
        // On the page first: older phones never report what was not there yet
        (function begin(n) {
            if (frame.isConnected) seen.observe(frame);
            else if (n < 600) requestAnimationFrame(function () { begin(n + 1); });
        })(0);
    }

    return { fill: fill };
})();
