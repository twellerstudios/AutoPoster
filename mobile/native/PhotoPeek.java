package com.twellerstudios.bookings;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

/**
 * Finds the small JPEG pictures a camera stores inside its photos, from the
 * first part of the file, so a folder can be shown without copying whole photos.
 * Reads JPEG, the RAW types built on TIFF (Sony ARW, Canon CR2, Nikon NEF, DNG,
 * Panasonic, Olympus, Pentax) and Fuji RAF.
 *
 * No Android classes in this file: tests/drive-test.sh runs it on a computer.
 */
final class PhotoPeek {

    static final class Inner {
        final long at; final long size;
        Inner(long at, long size) { this.at = at; this.size = size; }
    }

    /** Pictures found, in file order. */
    final List<Inner> pictures = new ArrayList<>();
    /** The camera's orientation mark, 1 to 8. 1 is upright. */
    int turn = 1;
    /** When it was taken, by the camera's clock: 2026:12:20 10:04:05. Empty when not known. */
    String taken = "";

    private final byte[] b;
    private boolean little;
    private int base;
    private final Set<Integer> seen = new LinkedHashSet<>();

    PhotoPeek(byte[] start) {
        b = start;
        try {
            if (u8(0) == 0xFF && u8(1) == 0xD8) jpeg(0);
            else if (b.length > 100 && new String(b, 0, 8, "US-ASCII").equals("FUJIFILM")) {
                little = false;
                long at = u32(84), size = u32(88);
                add(at, size);
                if (at + 12 < b.length) jpeg((int) at);   // its own notes hold the small picture and the orientation
            } else tiff(0);
        } catch (IndexOutOfBoundsException | java.io.UnsupportedEncodingException e) { /* cut short or odd: what was found stands */ }
    }

    Inner smallest() {
        Inner s = null;
        for (Inner p : pictures) if (s == null || p.size < s.size) s = p;
        return s;
    }

    /** The smallest that still looks sharp on a phone: Sony, for one, stores a 1616 x 1080 beside the tiny one. */
    Inner middle() {
        Inner m = null;
        for (Inner p : pictures) if (p.size > 40000 && (m == null || p.size < m.size)) m = p;
        return m;
    }

    Inner largest() {
        Inner l = null;
        for (Inner p : pictures) if (l == null || p.size > l.size) l = p;
        return l;
    }

    private void jpeg(int at) {
        int o = at + 2;
        while (o + 4 < b.length && u8(o) == 0xFF) {
            int mark = u8(o + 1);
            if (mark == 0xFF) { o++; continue; }
            if (mark == 0xDA) return;
            int size = (u8(o + 2) << 8) | u8(o + 3);
            if (mark == 0xE1 && u8(o + 4) == 'E' && u8(o + 5) == 'x' && u8(o + 6) == 'i' && u8(o + 7) == 'f') tiff(o + 10);
            else if (mark == 0xE2 && u8(o + 4) == 'M' && u8(o + 5) == 'P' && u8(o + 6) == 'F' && u8(o + 7) == 0) more(o + 8);
            o += 2 + size;
        }
    }

    /** The list of further pictures some cameras put behind the photo itself. Only previews are of use. */
    private void more(int at) {
        base = at;
        little = u8(at) == 'I';
        int o = (int) (at + u32(at + 4)), count = u16(o);
        for (int i = 0; i < count; i++) {
            int e = o + 2 + i * 12;
            if (u16(e) != 0xB002) continue;
            long n = u32(e + 4) / 16, list = at + u32(e + 8);
            for (int k = 0; k < Math.min(n, 8); k++) {
                int m = (int) (list + k * 16);
                long kind = u32(m) & 0xFFFFFF, size = u32(m + 4), off = u32(m + 8);
                if (off > 0 && (kind == 0x010001 || kind == 0x010002)) add(at + off, size);
            }
        }
    }

    private void tiff(int at) {
        base = at;
        if (u8(at) == 'I' && u8(at + 1) == 'I') little = true;
        else if (u8(at) == 'M' && u8(at + 1) == 'M') little = false;
        else return;
        long dir = u32(at + 4);
        for (int n = 0; dir > 0 && n < 6; n++) dir = dir(dir, n == 0);
    }

    /** One list of notes. Returns where the next one is. */
    private long dir(long where, boolean first) {
        int o = (int) (base + where);
        if (where < 8 || o + 2 > b.length || !seen.add(o)) return 0;
        int count = u16(o);
        long jpegAt = 0, jpegSize = 0, stripAt = 0, stripSize = 0, packed = 0;
        List<Long> inside = new ArrayList<>();
        for (int i = 0; i < count; i++) {
            int e = o + 2 + i * 12;
            if (e + 12 > b.length) return 0;
            int tag = u16(e), type = u16(e + 2);
            long n = u32(e + 4), v = type == 3 && n == 1 ? u16(e + 8) : u32(e + 8);
            if (tag == 0x0201) jpegAt = v;
            else if (tag == 0x0202) jpegSize = v;
            else if (tag == 0x0111 && n == 1) stripAt = v;
            else if (tag == 0x0117 && n == 1) stripSize = v;
            else if (tag == 0x0103) packed = v;
            else if (tag == 0x0112 && first && v >= 1 && v <= 8) turn = (int) v;
            else if (tag == 0x8769) dir(v, false);
            else if (tag == 0x9003 && type == 2 && n >= 19 && base + v + 19 <= b.length) {
                StringBuilder s = new StringBuilder();
                for (int k = 0; k < 19; k++) s.append((char) u8((int) (base + v + k)));
                if (s.toString().matches("[12]\\d{3}:[01]\\d:[0-3]\\d [0-2]\\d:[0-5]\\d:[0-6]\\d")) taken = s.toString();
            }
            else if (tag == 0x014A) {
                if (n == 1) inside.add(v);
                else for (int k = 0; k < Math.min(n, 8) && base + v + k * 4 + 4 <= b.length; k++) inside.add(u32((int) (base + v + k * 4)));
            }
        }
        if (jpegAt > 0) add(base + jpegAt, jpegSize);
        // Canon and DNG keep theirs as an ordinary picture block packed as JPEG. A DNG's photo
        // itself can be packed that way too, but as a kind no phone opens and far larger.
        else if (stripAt > 0 && (packed == 6 || packed == 7) && stripSize < 12000000) add(base + stripAt, stripSize);
        for (long d : inside) dir(d, false);
        int next = o + 2 + count * 12;
        return next + 4 <= b.length ? u32(next) : 0;
    }

    private void add(long at, long size) {
        if (at > 0 && size > 500 && size < 40000000) pictures.add(new Inner(at, size));
    }

    private int u8(int o) { return b[o] & 0xFF; }
    private int u16(int o) { return little ? u8(o) | u8(o + 1) << 8 : u8(o) << 8 | u8(o + 1); }
    private long u32(int o) { return little ? u16(o) | (long) u16(o + 2) << 16 : (long) u16(o) << 16 | u16(o + 2); }
}
