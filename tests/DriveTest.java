package com.twellerstudios.bookings;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.InetSocketAddress;
import java.net.Proxy;
import java.net.Socket;
import java.net.URL;
import java.net.URLDecoder;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.List;

/**
 * Runs mobile/native/DriveClient.java against a real Samba server standing in
 * for the drive. See tests/drive-test.sh.
 *   DriveTest check HOST FOLDER   FOLDER is the server's Public share on this computer
 *   DriveTest peek                the finder of small pictures inside photos; needs no server
 *   DriveTest open HOST [USER PASS]   just tries to open it and prints what happened
 *   DriveTest drop HOST   opens, waits for the server to be restarted, reads again
 *   DriveTest serve PORT          the plugin's calls over HTTP, to try the app's pages in a browser
 */
public class DriveTest implements DriveClient.Net {
    static int fails = 0;
    int held = 0, holds = 0;
    public Socket socket() { return new Socket(); }
    public HttpURLConnection open(URL u) throws IOException { return (HttpURLConnection) u.openConnection(Proxy.NO_PROXY); }
    public synchronized void hold() { held++; holds++; }
    public synchronized void letGo() { held--; }
    public List<String> gateways() { String g = System.getenv("GATEWAY"); return g == null ? new ArrayList<String>() : Arrays.asList(g); }

    static void ok(boolean c, String m) { System.out.println((c ? "PASS " : "FAIL ") + m); if (!c) fails++; }

    static boolean same(DriveClient d, String path, File real) throws IOException {
        File t = File.createTempFile("drive", ".jpg");
        try { d.copy(path, t); return Arrays.equals(Files.readAllBytes(t.toPath()), Files.readAllBytes(real.toPath())); } finally { t.delete(); }
    }

    static int walk(DriveClient d, String path, File real, int[] bad) throws IOException {
        int n = 0;
        for (DriveClient.Entry e : d.list(path)) {
            String p = path + "/" + e.name; File f = new File(real, e.name);
            if (e.dir != f.isDirectory()) { bad[0]++; System.out.println("  wrong kind: " + p); continue; }
            if (e.dir) { n += walk(d, p, f, bad); continue; }
            n++;
            if (e.size != f.length() || !same(d, p, f)) { bad[0]++; System.out.println("  differs: " + p); }
        }
        return n;
    }

    static void check(String host, File pub) throws Exception {
        DriveTest net = new DriveTest();
        final DriveClient d = new DriveClient(net);
        d.connect(host, "", "");
        System.out.print(d.log());
        ok(d.connected() && d.shares().contains("Public"), "opens with no name or password: " + d.shares());
        ok(!d.shares().contains("IPC$"), "system shares are hidden");
        int[] bad = { 0 };
        int n = walk(d, "/Public", pub, bad);
        ok(n > 0 && bad[0] == 0, "every photo arrives exactly as it is on the drive (" + n + ")");
        ok(net.held == 0 && net.holds > 0, "connections are held on the Wi-Fi only while opening");
        String first = null;
        for (DriveClient.Entry e : d.list("/Public/DCIM/100MSDCF")) if (!e.dir && first == null) first = e.name;
        byte[] head = d.head("/Public/DCIM/100MSDCF/" + first, 131072);
        byte[] real = Files.readAllBytes(new File(pub, "DCIM/100MSDCF/" + first).toPath());
        ok(head.length == Math.min(131072, real.length) && Arrays.equals(head, Arrays.copyOf(real, head.length)), "reads just the start of a photo");
        try { d.list("/Public/NOPE"); ok(false, "a missing folder is an error"); } catch (IOException e) { ok(true, "a missing folder is an error: " + e.getMessage()); }
        try { d.list("/Public/../x"); ok(false, "no climbing out"); } catch (IOException e) { ok(true, "paths can't climb out"); }
        final String f1 = first; final int[] good = { 0 }; List<Thread> ts = new ArrayList<>();
        for (int i = 0; i < 4; i++) { Thread t = new Thread(new Runnable() { public void run() { try { for (int k = 0; k < 10; k++) if (d.head("/Public/DCIM/100MSDCF/" + f1, 65536).length > 0) synchronized (good) { good[0]++; } } catch (Exception e) { System.out.println(e); } } }); ts.add(t); t.start(); }
        for (Thread t : ts) t.join();
        ok(good[0] == 40, "four photos at a time");
        stream(d, "/Public/DCIM/100MSDCF/" + first, new File(pub, "DCIM/100MSDCF/" + first));
        backup(d, pub);
        d.connect(host, "someone", "S3cret&pw");
        ok(d.connected(), "opens with any name and password");
        String log = d.diagnose(host, "someone", "S3cret&pw");
        System.out.println("----\n" + log + "----");
        ok(log.contains("RESULT: connected to " + host) && !log.contains("S3cret"), "the log says what happened and leaves the password out");
        d.close();
    }

    // ── Pictures inside photos ───────────────────────────────────

    static byte[] fake(int size, int mark) { byte[] b = new byte[size]; Arrays.fill(b, (byte) mark); b[0] = (byte) 0xFF; b[1] = (byte) 0xD8; return b; }

    /** A photo file laid out as cameras do: lists of notes, then the pictures they point to. {tag, type, count, value} */
    static byte[] tiff(boolean little, int total, int[][][] dirs, int[] at, int[] next, Object... pics) {
        ByteBuffer b = ByteBuffer.allocate(total).order(little ? ByteOrder.LITTLE_ENDIAN : ByteOrder.BIG_ENDIAN);
        b.put((byte) (little ? 'I' : 'M')).put((byte) (little ? 'I' : 'M')).putShort((short) 42).putInt(at[0]);
        for (int d = 0; d < dirs.length; d++) {
            b.position(at[d]); b.putShort((short) dirs[d].length);
            for (int[] e : dirs[d]) { b.putShort((short) e[0]).putShort((short) e[1]).putInt(e[2]); if (e[1] == 3) b.putShort((short) e[3]).putShort((short) 0); else b.putInt(e[3]); }
            b.putInt(next[d]);
        }
        for (int i = 0; i < pics.length; i += 2) { b.position((Integer) pics[i]); b.put((byte[]) pics[i + 1]); }
        return b.array();
    }

    static String found(byte[] file) {
        PhotoPeek p = new PhotoPeek(file); StringBuilder b = new StringBuilder("turn " + p.turn);
        for (PhotoPeek.Inner i : p.pictures) b.append(" ").append(i.at).append("+").append(i.size);
        return b.append(p.pictures.isEmpty() ? "" : " small " + p.smallest().size + " large " + p.largest().size).toString();
    }

    static void same(String want, byte[] file, String what) { String got = found(file); ok(want.equals(got), what + (want.equals(got) ? "" : ": wanted " + want + ", got " + got)); }

    static void peek() throws Exception {
        int S = 4, H = 3;
        byte[] sony = tiff(true, 300000, new int[][][] { { { 0x103, H, 1, 6 }, { 0x112, H, 1, 8 }, { 0x201, S, 1, 60000 }, { 0x202, S, 1, 200000 }, { 0x14A, S, 1, 400 } }, { { 0x201, S, 1, 1000 }, { 0x202, S, 1, 9000 }, { 0x112, H, 1, 1 } }, { { 0x103, H, 1, 7 }, { 0x111, S, 1, 280000 }, { 0x117, S, 1, 20000000 } } }, new int[] { 8, 200, 400 }, new int[] { 200, 0, 0 });
        same("turn 8 60000+200000 1000+9000 small 9000 large 200000", sony, "Sony RAW: both pictures, upright from the photo's own note, not the raw picture");
        byte[] canon = tiff(true, 90000, new int[][][] { { { 0x103, H, 1, 6 }, { 0x111, S, 1, 70000 }, { 0x112, H, 1, 6 }, { 0x117, S, 1, 2000000 } }, { { 0x201, S, 1, 3000 }, { 0x202, S, 1, 12000 } } }, new int[] { 16, 200 }, new int[] { 200, 0 });
        same("turn 6 70000+2000000 3000+12000 small 12000 large 2000000", canon, "Canon RAW, with the large picture beyond the part read");
        ByteBuffer subs = ByteBuffer.allocate(8).putInt(300).putInt(400);
        byte[] nikon = tiff(false, 60000, new int[][][] { { { 0x103, H, 1, 1 }, { 0x111, S, 1, 5000 }, { 0x117, S, 1, 57600 }, { 0x14A, S, 2, 250 } }, { { 0x201, S, 1, 40000 }, { 0x202, S, 1, 900000 } }, { { 0x103, H, 1, 34713 }, { 0x111, S, 1, 50000 }, { 0x117, S, 1, 30000000 } } }, new int[] { 8, 300, 400 }, new int[] { 0, 0, 0 }, 250, subs.array());
        same("turn 1 40000+900000 small 900000 large 900000", nikon, "Nikon RAW");
        byte[] note = tiff(false, 12000, new int[][][] { { { 0x112, H, 1, 3 } }, { { 0x201, S, 1, 900 }, { 0x202, S, 1, 8000 } } }, new int[] { 8, 100 }, new int[] { 100, 0 });
        ByteBuffer j = ByteBuffer.allocate(20000); j.putShort((short) 0xFFD8).putShort((short) 0xFFE0).putShort((short) 16).put(new byte[14]).putShort((short) 0xFFE1).putShort((short) (note.length + 8)).put("Exif\0\0".getBytes()).put(note);
        same("turn 3 930+8000 small 8000 large 8000", j.array(), "JPEG: the small picture in its notes");
        ByteBuffer fuji = ByteBuffer.allocate(40000); fuji.put("FUJIFILMCCD-RAW ".getBytes()); fuji.putInt(84, 160); fuji.putInt(88, 1500000); fuji.position(160); fuji.put(j.array());
        same("turn 3 160+1500000 1090+8000 small 8000 large 1500000", fuji.array(), "Fuji RAW");
        // A photo, then a list of further pictures: the photo itself, a preview behind it, and a depth map
        ByteBuffer z = ByteBuffer.allocate(900).order(ByteOrder.LITTLE_ENDIAN); z.put("MPF\0II*\0".getBytes()).putInt(8).putShort((short) 1).putShort((short) 0xB002).putShort((short) 7).putInt(48).putInt(26).putInt(0)
            .putInt(0x030000).putInt(7000000).putInt(0).putInt(0).putInt(0x010002).putInt(500000).putInt(6990000).putInt(0).putInt(0x020003).putInt(90000).putInt(7490000).putInt(0);
        byte[] more = Arrays.copyOf(z.array(), 4 + 26 + 48); ByteBuffer jm = ByteBuffer.allocate(20000); jm.put(j.array(), 0, 20 + 10 + note.length).putShort((short) 0xFFE2).putShort((short) (more.length + 2)).put(more);
        int mpf = 20 + 10 + note.length + 8;
        same("turn 3 930+8000 " + (mpf + 6990000) + "+500000 small 8000 large 500000", jm.array(), "JPEG from a Sony: the sharp preview behind the photo");
        ok(new PhotoPeek(jm.array()).middle().size == 500000 && new PhotoPeek(j.array()).middle() == null, "picks the sharp one for the gallery, when there is one");
        byte[] dated = tiff(true, 600, new int[][][] { { { 0x112, H, 1, 1 }, { 0x8769, S, 1, 100 } }, { { 0x9003, 2, 20, 200 } } }, new int[] { 8, 100 }, new int[] { 0, 0 }, 200, "2026:12:20 10:04:05\0".getBytes());
        ok(new PhotoPeek(dated).taken.equals("2026:12:20 10:04:05") && new PhotoPeek(canon).taken.isEmpty(), "when it was taken");
        byte[] loop = tiff(true, 4000, new int[][][] { { { 0x14A, S, 1, 8 } } }, new int[] { 8 }, new int[] { 8 });
        same("turn 1", loop, "notes that point to themselves");
        java.util.Random x = new java.util.Random(4); int bad = 0;
        for (int i = 0; i < 20000; i++) { byte[] m = (i % 2 == 0 ? sony : j.array()).clone(); for (int k = 0; k < 12; k++) m[x.nextInt(700)] = (byte) x.nextInt(256); try { new PhotoPeek(i % 3 == 0 ? Arrays.copyOf(m, x.nextInt(1500)) : m); } catch (Throwable e) { bad++; } }
        ok(bad == 0, "20,000 damaged files: no crash" + (bad == 0 ? "" : " (" + bad + ")"));
        ok(found(new byte[0]).equals("turn 1") && found("plain text, not a photo at all".getBytes()).equals("turn 1"), "files that are not photos");
    }

    /** What the video player asks for: the whole file, a middle part, the end, a wrong address. */
    static void stream(DriveClient d, String path, File real) throws Exception {
        byte[] all = Files.readAllBytes(real.toPath()); int n = all.length;
        DriveStream s = new DriveStream(d, path, "video/mp4");
        String[][] asks = { { null, "200", "0", "" + n }, { "bytes=1000-", "206", "1000", "" + n }, { "bytes=5000-5999", "206", "5000", "6000" }, { "bytes=-700", "206", "" + (n - 700), "" + n } };
        boolean good = true;
        for (String[] a : asks) {
            java.net.HttpURLConnection c = (java.net.HttpURLConnection) new URL(s.url()).openConnection(java.net.Proxy.NO_PROXY);
            if (a[0] != null) c.setRequestProperty("Range", a[0]);
            byte[] got = c.getInputStream().readAllBytes();
            good &= c.getResponseCode() == Integer.parseInt(a[1]) && Arrays.equals(got, Arrays.copyOfRange(all, Integer.parseInt(a[2]), Integer.parseInt(a[3])));
        }
        ok(good, "a video can be played and skipped through without copying it");
        ok(((java.net.HttpURLConnection) new URL(s.url() + "x").openConnection(java.net.Proxy.NO_PROXY)).getResponseCode() == 404, "only at its own address");
        s.close();
        try { new URL(s.url()).openConnection(java.net.Proxy.NO_PROXY).getInputStream(); ok(false, "closed afterwards"); } catch (IOException e) { ok(true, "closed afterwards"); }
    }

    static String json(String s) { return "\"" + s.replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", "\\n").replace("\r", "").replace("\t", " ") + "\""; }

    static DriveStream playing;
    static volatile CloudPut sending;

    static String trouble(DriveClient d, CloudPut c, String path, String url, DriveClient.Progress p) {
        try { c.send(d, path, url, p); return "sent"; }
        catch (CloudPut.Trouble e) { return e.code; }
        catch (DriveClient.DriveException e) { return "drive " + e.code; }
        catch (IOException e) { return "error " + e.getMessage(); }
    }

    /** Straight from the drive to the storage. */
    static void cloud(DriveClient d, String host, String url) throws Exception {
        d.connect(host, "", "");
        String raw = null; long size = 0;
        for (DriveClient.Entry e : d.list("/SDcard/DCIM/101MSDCF")) if (e.name.endsWith(".ARW") && e.size > size) { raw = "/SDcard/DCIM/101MSDCF/" + e.name; size = e.size; }
        String to = url + "/b/raws/x/A%20(2).ARW?X-Amz-Signature=x";
        final long[] far = new long[1];
        ok(trouble(d, new CloudPut(), raw, to, new DriveClient.Progress() { public void at(long done, long of) { far[0] = done; } }).equals("sent") && far[0] == size, "a RAW goes from the drive to the storage (" + size + ")");
        File back = File.createTempFile("back", ".arw"), was = File.createTempFile("was", ".arw");
        try (InputStream in = new java.net.URL(to).openStream()) { Files.copy(in, back.toPath(), java.nio.file.StandardCopyOption.REPLACE_EXISTING); }
        d.copy(raw, was);
        ok(Arrays.equals(Files.readAllBytes(back.toPath()), Files.readAllBytes(was.toPath())), "and is the same there, byte for byte");
        ok(trouble(d, new CloudPut(), raw, url + "/b/raws/x/A.ARW", null).equals("again"), "an address that ran out: ask for a new one");
        ok(trouble(d, new CloudPut(), raw, "http://127.0.0.1:9/x", null).equals("net"), "no way to the storage: the internet's doing");
        ok(trouble(d, new CloudPut(), "/SDcard/DCIM/101MSDCF/NOPE.ARW", to, null).startsWith("error "), "a RAW that is gone is not the internet's doing");
        final CloudPut c = new CloudPut();
        ok(trouble(d, c, raw, to, new DriveClient.Progress() { public void at(long done, long of) { if (done > of / 3) c.stop(); } }).equals("stopped"), "Stop stops it midway");
        // A storage that takes the start, then hangs up
        final java.net.ServerSocket half = new java.net.ServerSocket(0);
        new Thread(new Runnable() { public void run() { try { java.net.Socket s = half.accept(); byte[] b = new byte[65536]; for (int n = 0; n < 500000; ) n += s.getInputStream().read(b); s.close(); } catch (IOException ignored) { } } }).start();
        ok(trouble(d, new CloudPut(), raw, "http://127.0.0.1:" + half.getLocalPort() + "/x", null).equals("net"), "the line drops midway: said as such, to try again");
        ok(d.list("/SDcard/DCIM").size() == 2, "the drive's own connection is still fine");
    }

    // The phone turns pictures itself; here Java does, to see the pages as they will look.
    static byte[] upright(byte[] jpeg, int turn) throws IOException {
        java.awt.image.BufferedImage a = javax.imageio.ImageIO.read(new java.io.ByteArrayInputStream(jpeg));
        if (a.getWidth() == 160 && a.getHeight() == 120) a = a.getSubimage(0, 7, 160, 106);
        if (turn == 6 || turn == 8) {
            java.awt.image.BufferedImage o = new java.awt.image.BufferedImage(a.getHeight(), a.getWidth(), java.awt.image.BufferedImage.TYPE_INT_RGB);
            for (int y = 0; y < o.getHeight(); y++) for (int x = 0; x < o.getWidth(); x++) o.setRGB(x, y, turn == 8 ? a.getRGB(a.getWidth() - 1 - y, x) : a.getRGB(y, a.getHeight() - 1 - x));
            a = o;
        }
        java.io.ByteArrayOutputStream b = new java.io.ByteArrayOutputStream();
        javax.imageio.ImageIO.write(a, "jpg", b);
        return b.toByteArray();
    }

    static String thumb(DriveClient d, String path, boolean sharp) throws IOException {
        if (path.endsWith(".MP4")) throw new IOException("No picture in this video.");
        DriveClient.Peek k = d.peek(path, sharp ? DriveClient.SHARP : DriveClient.SMALL);
        byte[] t = k.jpeg;
        if (t == null && sharp) throw new IOException("No picture in this file.");
        if (t == null) { File f = File.createTempFile("drive", ".jpg"); d.copy(path, f); t = Files.readAllBytes(f.toPath()); f.delete(); if ((t[0] & 255) != 0xFF) throw new IOException("No picture in this file."); }
        else t = upright(t, k.turn);
        return "{\"data\":" + json(Base64.getEncoder().encodeToString(t)) + ",\"taken\":" + json(k.taken) + ",\"tiny\":" + (!sharp && k.jpeg != null && k.jpeg.length < 30000) + "}";
    }

    /** From the card to the drive: the same bytes, the same date, and never over something that is there. */
    static void backup(DriveClient d, File pub) throws Exception {
        String to = "/Public/Camera Backup/2001-02-03/Café #1 & 50%.bin", from = null; File local = new File(pub, to.substring(8)), src = null; long when = 0;
        for (File f : new File(pub, "DCIM/100MSDCF").listFiles()) if (src == null || f.length() > src.length()) src = f;
        from = "/Public/DCIM/100MSDCF/" + src.getName();
        for (DriveClient.Entry e : d.list("/Public/DCIM/100MSDCF")) if (e.name.equals(src.getName())) when = e.modified;
        final long[] seen = new long[2];
        d.backup(from, to, new DriveClient.Progress() { public void at(long done, long of) { seen[0] = done; seen[1] = of; } });
        DriveClient.Entry copy = d.list("/Public/Camera Backup/2001-02-03").get(0);
        ok(Arrays.equals(Files.readAllBytes(local.toPath()), Files.readAllBytes(src.toPath())) && seen[0] == src.length() && seen[1] == src.length(), "a backup is the same file, byte for byte (" + src.length() + ")");
        ok(Math.abs(copy.modified - when) < 2000, "and keeps its date");
        try { d.backup("/Public/DCIM/100MSDCF/" + new File(pub, "DCIM/100MSDCF").list()[0], to, null); ok(false, "never writes over a file"); }
        catch (IOException e) { ok(local.length() == src.length(), "never writes over a file: " + e.getMessage()); }
        try { d.backup("/Public/NOPE.JPG", "/Public/Camera Backup/2001-02-03/x.jpg", null); ok(false, "a missing photo is an error"); } catch (IOException e) { ok(d.list("/Public/Camera Backup/2001-02-03").size() == 1, "a failed backup leaves nothing behind"); }
        ok(d.free("/Public") > 1000000, "knows the room left: " + d.free("/Public") / 1048576 + " MB");
        local.delete(); local.getParentFile().delete();
    }

    static void serve(int port) throws Exception {
        final DriveClient d = new DriveClient(new DriveTest());
        HttpServer s = HttpServer.create(new InetSocketAddress("127.0.0.1", port), 0);
        s.setExecutor(java.util.concurrent.Executors.newFixedThreadPool(6));
        s.createContext("/", new com.sun.net.httpserver.HttpHandler() { public void handle(HttpExchange x) throws IOException {
            java.util.Map<String, String> q = new java.util.HashMap<>();
            if (x.getRequestURI().getRawQuery() != null) for (String p : x.getRequestURI().getRawQuery().split("&")) { String[] k = p.split("=", 2); q.put(k[0], URLDecoder.decode(k[1], "UTF-8")); }
            byte[] out; int code = 200; String type = "application/json";
            try {
                String m = x.getRequestURI().getPath(), r;
                if (m.equals("/file")) { out = Files.readAllBytes(new File(q.get("p")).toPath()); type = "image/jpeg"; }
                else {
                    if (m.equals("/connect")) { if (!"true".equals(q.get("keep")) || !d.stillThere()) d.connect(q.get("host"), q.get("user"), q.get("pass")); StringBuilder b = new StringBuilder(); for (String n : d.shares()) b.append(b.length() > 0 ? "," : "").append(json(n)); r = "{\"host\":" + json(d.host()) + ",\"shares\":[" + b + "]}"; }
                    else if (m.equals("/list")) { StringBuilder b = new StringBuilder(); for (DriveClient.Entry e : d.list(q.get("path"))) b.append(b.length() > 0 ? "," : "").append("{\"name\":" + json(e.name) + ",\"dir\":" + e.dir + ",\"size\":" + e.size + ",\"modified\":" + e.modified + "}"); r = "{\"entries\":[" + b + "]}"; }
                    else if (m.equals("/head")) r = "{\"data\":" + json(Base64.getEncoder().encodeToString(d.head(q.get("path"), Integer.parseInt(q.get("bytes"))))) + "}";
                    else if (m.equals("/fetch")) { File f = File.createTempFile("drive", ".jpg"); d.copy(q.get("path"), f); r = "{\"file\":" + json(f.getPath()) + "}"; }
                    else if (m.equals("/thumb")) r = thumb(d, q.get("path"), "true".equals(q.get("sharp")));
                    else if (m.equals("/view")) { File f = File.createTempFile("drive", ".jpg"); if ("true".equals(q.get("raw"))) { DriveClient.Peek k = d.peek(q.get("path"), DriveClient.LARGE); if (k.jpeg == null) throw new IOException("This phone can't show this file."); Files.write(f.toPath(), upright(k.jpeg, k.turn)); } else d.copy(q.get("path"), f); r = "{\"file\":" + json(f.getPath()) + "}"; }
                    else if (m.equals("/upload")) { CloudPut up = sending = new CloudPut(); up.send(d, q.get("path"), q.get("url"), null); r = "{}"; }
                    else if (m.equals("/stopUpload")) { if (sending != null) sending.stop(); r = "{}"; }
                    else if (m.equals("/taken")) r = "{\"taken\":" + json(d.peek(q.get("path"), DriveClient.SMALL).taken) + ",\"size\":" + d.size(q.get("path")) + "}";
                    else if (m.equals("/free")) r = "{\"bytes\":" + d.free(q.get("path")) + "}";
                    else if (m.equals("/backup")) { d.backup(q.get("path"), q.get("to"), null); r = "{}"; }
                    else if (m.equals("/play")) { if (playing != null) playing.close(); playing = new DriveStream(d, q.get("path"), "video/mp4"); r = "{\"url\":" + json(playing.url()) + "}"; }
                    else if (m.equals("/stopPlaying")) { if (playing != null) playing.close(); playing = null; r = "{}"; }
                    else if (m.equals("/save")) { File f = File.createTempFile("saved", ""); d.copy(q.get("path"), f); f.delete(); r = "{\"where\":\"Pictures/Tweller Studios\"}"; }
                    else if (m.equals("/release")) { new File(q.get("file")).delete(); r = "{}"; }
                    else { DriveClient own = new DriveClient(new DriveTest()); r = "{\"text\":" + json(own.diagnose(q.get("host"), q.get("user"), q.get("pass"))) + ",\"connected\":" + own.connected() + "}"; own.close(); }
                    out = r.getBytes("UTF-8");
                }
            } catch (Exception e) {
                code = 500;
                out = ("{\"message\":" + json(DriveClient.why(e)) + ",\"code\":" + json(e instanceof DriveClient.DriveException ? ((DriveClient.DriveException) e).code : "error") + ",\"data\":{\"log\":" + json(d.log()) + "}}").getBytes("UTF-8");
            }
            x.getResponseHeaders().add("Access-Control-Allow-Origin", "*"); x.getResponseHeaders().add("Content-Type", type);
            x.sendResponseHeaders(code, out.length); x.getResponseBody().write(out); x.close();
        } });
        s.start();
        System.out.println("serving");
    }

    public static void main(String[] a) throws Exception {
        if (a[0].equals("cloud")) { cloud(new DriveClient(new DriveTest()), a[1], a[2]); System.out.println(fails == 0 ? "ALL PASS" : fails + " FAILED"); System.exit(fails); }
        if (a[0].equals("peek")) { peek(); System.out.println(fails == 0 ? "ALL PASS" : fails + " FAILED"); System.exit(fails); }
        if (a[0].equals("serve")) { serve(Integer.parseInt(a[1])); return; }
        if (a[0].equals("open")) {
            DriveClient d = new DriveClient(new DriveTest());
            try { d.connect(a[1], a.length > 2 ? a[2] : "", a.length > 3 ? a[3] : ""); System.out.println("OPEN " + d.host() + " " + d.shares()); }
            catch (DriveClient.DriveException e) { System.out.println("CLOSED " + e.code + ": " + e.getMessage()); }
            System.out.print(d.log());
            System.exit(0);
        }
        if (a[0].equals("drop")) {
            DriveClient d = new DriveClient(new DriveTest());
            d.connect(a[1], "", "");
            System.out.println("READY " + d.list("/Public/DCIM/100MSDCF").size());
            System.in.read();
            try { System.out.println("AGAIN " + d.list("/Public/DCIM/100MSDCF").size()); } catch (DriveClient.DriveException e) { System.out.println("LOST " + e.code + ": " + e.getMessage()); }
            System.in.read();
            System.out.println("AGAIN " + d.list("/Public/DCIM/100MSDCF").size());
            System.exit(0);
        }
        check(a[1], new File(a[2]));
        System.out.println(fails == 0 ? "ALL PASS" : fails + " FAILED");
        System.exit(fails == 0 ? 0 : 1);
    }
}
