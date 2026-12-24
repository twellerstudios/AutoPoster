/**
 * Minimal EXIF reader — extracts DateTimeOriginal from a JPEG.
 * Only the first ~128KB of a file is needed (EXIF lives in the APP1
 * segment at the very front), which keeps WD Wi-Fi reads cheap.
 */
var TwellerExif = (function () {
    'use strict';

    /** Parse "YYYY:MM:DD HH:MM:SS" into a Date (local time). */
    function parseExifDate(str) {
        var m = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(str || '');
        if (!m) return null;
        return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
    }

    /**
     * Extract DateTimeOriginal from a JPEG ArrayBuffer.
     * Returns a Date or null.
     */
    function dateTimeOriginal(buffer) {
        var view = new DataView(buffer);
        if (view.byteLength < 12 || view.getUint16(0) !== 0xFFD8) return null; // not a JPEG

        // Walk JPEG segments looking for APP1/Exif
        var offset = 2;
        while (offset + 4 < view.byteLength) {
            if (view.getUint8(offset) !== 0xFF) break;
            var marker = view.getUint8(offset + 1);
            var size = view.getUint16(offset + 2);

            if (marker === 0xE1) { // APP1
                var start = offset + 4;
                // "Exif\0\0"
                if (view.getUint32(start) === 0x45786966 && view.getUint16(start + 4) === 0) {
                    return readTiff(view, start + 6);
                }
            }
            if (marker === 0xDA) break; // start of scan — no EXIF past here
            offset += 2 + size;
        }
        return null;
    }

    function readTiff(view, tiffStart) {
        var little;
        var byteOrder = view.getUint16(tiffStart);
        if (byteOrder === 0x4949) little = true;
        else if (byteOrder === 0x4D4D) little = false;
        else return null;

        function u16(o) { return view.getUint16(o, little); }
        function u32(o) { return view.getUint32(o, little); }

        if (u16(tiffStart + 2) !== 0x002A) return null;
        var ifd0 = tiffStart + u32(tiffStart + 4);
        if (ifd0 + 2 > view.byteLength) return null;

        // Find the Exif sub-IFD pointer (tag 0x8769) in IFD0
        var exifIfdOffset = null;
        var count = u16(ifd0);
        for (var i = 0; i < count; i++) {
            var entry = ifd0 + 2 + i * 12;
            if (entry + 12 > view.byteLength) return null;
            if (u16(entry) === 0x8769) {
                exifIfdOffset = tiffStart + u32(entry + 8);
                break;
            }
        }
        if (!exifIfdOffset || exifIfdOffset + 2 > view.byteLength) return null;

        // Find DateTimeOriginal (0x9003) in the Exif IFD
        var n = u16(exifIfdOffset);
        for (var j = 0; j < n; j++) {
            var e = exifIfdOffset + 2 + j * 12;
            if (e + 12 > view.byteLength) return null;
            if (u16(e) === 0x9003) {
                var len = u32(e + 4);
                var strOff = len > 4 ? tiffStart + u32(e + 8) : e + 8;
                if (strOff + len > view.byteLength) return null;
                var chars = '';
                for (var k = 0; k < Math.min(len, 25); k++) {
                    var c = view.getUint8(strOff + k);
                    if (c === 0) break;
                    chars += String.fromCharCode(c);
                }
                return parseExifDate(chars);
            }
        }
        return null;
    }

    /** Read DateTimeOriginal from a File/Blob (first 128KB only). */
    async function fromFile(file) {
        var raw = isRaw(file.name), head = await file.slice(0, raw ? 262144 : 131072).arrayBuffer();
        var dt = raw ? readRaw(head).date : dateTimeOriginal(head);
        // Fall back to file modified time when EXIF is missing (PNG etc.)
        return dt || (file.lastModified ? new Date(file.lastModified) : null);
    }

    // ── RAW files ────────────────────────────────────────────────

    function isRaw(name) { return /\.(arw|cr2|cr3|nef|nrw|raf|rw2|orf|dng|pef|srw)$/i.test(name || ''); }

    /** When a RAW was taken, which way up, and where the JPGs inside it are. */
    function readRaw(buf) {
        var v = new DataView(buf), out = { date: null, turn: 0, pics: [] }, seen = {}, le = true;
        var u16 = function (o) { return v.getUint16(o, le); }, u32 = function (o) { return v.getUint32(o, le); };
        var add = function (at, size) { if (at > 0 && size > 500 && size < 6e7) out.pics.push({ at: at, size: size }); };
        try {
            if (v.getUint32(0) === 0x46554A49) {   // FUJI
                le = false;
                add(u32(84), u32(88));
                if (u32(84) < buf.byteLength) out.date = dateTimeOriginal(buf.slice(u32(84)));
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

    /** The long side of a JPG in pixels; 0 when it is no picture a browser can show. */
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

    /** The JPG inside a RAW: the smallest one that is big enough to choose from, or else the biggest. */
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
        if (!best || best.side < 800) throw new Error('There is no large enough picture inside this RAW.');
        return new Blob([best.bytes], { type: 'image/jpeg' });
    }

    /** The picture in a RAW, the right way up. small = the camera's tiny one will do. */
    async function jpegOfRaw(file, small) {
        var r = readRaw(await file.slice(0, 262144).arrayBuffer()), tiny = small && r.pics.find(function (p) { return p.size > 3000 && p.size < 2e6; });
        var blob = tiny ? new Blob([await file.slice(tiny.at, tiny.at + tiny.size).arrayBuffer()], { type: 'image/jpeg' }) : await inside(file, r.pics);
        if (!r.turn) return blob;
        var b = await createImageBitmap(blob), c = document.createElement('canvas'), side = r.turn !== 180;
        c.width = side ? b.height : b.width;
        c.height = side ? b.width : b.height;
        var x = c.getContext('2d');
        x.translate(c.width / 2, c.height / 2);
        x.rotate(r.turn * Math.PI / 180);
        x.drawImage(b, -b.width / 2, -b.height / 2);
        return new Promise(function (yes) { c.toBlob(function (o) { yes(o || blob); }, 'image/jpeg', 0.92); });
    }

    /**
     * Group photos into shoots by capture-time gaps (same logic as the
     * desktop exifService: a gap larger than gapMinutes starts a new group).
     * items: [{ name, date, ... }] — returns array of groups sorted by time.
     */
    function groupByGap(items, gapMinutes) {
        var gapMs = (gapMinutes || 120) * 60 * 1000;
        var sorted = items.slice().sort(function (a, b) {
            return (a.date ? a.date.getTime() : 0) - (b.date ? b.date.getTime() : 0);
        });

        var groups = [];
        var current = null;
        var lastTime = null;

        sorted.forEach(function (item) {
            var t = item.date ? item.date.getTime() : null;
            if (!current || (t !== null && lastTime !== null && t - lastTime > gapMs)) {
                current = { items: [], start: item.date, end: item.date };
                groups.push(current);
            }
            current.items.push(item);
            if (item.date) {
                if (!current.start || item.date < current.start) current.start = item.date;
                if (!current.end || item.date > current.end) current.end = item.date;
                lastTime = t;
            }
        });

        return groups;
    }

    return { fromFile: fromFile, isRaw: isRaw, jpegOfRaw: jpegOfRaw, groupByGap: groupByGap, dateTimeOriginal: dateTimeOriginal };
})();
