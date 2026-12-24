package com.twellerstudios.bookings;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.URL;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Properties;
import java.util.TreeSet;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import jcifs.CIFSContext;
import jcifs.config.PropertyConfiguration;
import jcifs.context.BaseContext;
import jcifs.smb.NtStatus;
import jcifs.smb.NtlmPasswordAuthenticator;
import jcifs.smb.SmbAuthException;
import jcifs.smb.SmbException;
import jcifs.smb.SmbFile;
import jcifs.smb.SmbRandomAccessFile;

/**
 * Reads a WD My Passport Wireless Pro over Windows-style file sharing (SMB).
 *
 * The drive's web address refuses its file list without a sign-in ("User not
 * authorized"). File sharing is what WD supports for computers and lets anyone
 * on the drive's Wi-Fi in. The drive runs Samba 3.6, which only offers the
 * oldest version of the protocol unless its settings were changed, so both old
 * and new versions are supported here.
 *
 * No Android classes in this file: tests/drive-test.sh runs it on a computer.
 */
final class DriveClient {

    /** The parts that differ between a phone and a test. */
    interface Net {
        /** An unconnected socket that uses the Wi-Fi. */
        Socket socket() throws IOException;
        HttpURLConnection open(URL url) throws IOException;
        /** New connections made between these two go over the Wi-Fi. */
        void hold();
        void letGo();
        /** Addresses that hand out the Wi-Fi the phone is on. */
        List<String> gateways();
    }

    /** A memory card plugged into the phone itself. Its files have addresses under CARD and are read here like the drive's. */
    interface Card {
        List<Entry> list(String path) throws IOException;
        long size(String path) throws IOException;
        byte[] part(String path, long from, int size) throws IOException;
        void send(String path, long from, long upTo, OutputStream out, Progress p) throws IOException;
    }
    static final String CARD = "/@card";
    Card card;
    private boolean onCard(String path) { return card != null && (path.equals(CARD) || path.startsWith(CARD + "/")); }
    private static String inCard(String path) { return path.substring(CARD.length()); }

    static final class Entry {
        final String name; final boolean dir; final long size; final long modified;
        Entry(String name, boolean dir, long size, long modified) { this.name = name; this.dir = dir; this.size = size; this.modified = modified; }
    }

    static final class DriveException extends IOException {
        final String code;
        DriveException(String code, String message) { super(message); this.code = code; }
    }

    static final String DEFAULT_HOST = "192.168.60.1";
    private static final String[] USUAL_SHARES = { "Public", "Storage", "SDcard", "SD_Card", "USB" };
    private static final long STALE_MS = 15000;   // idle connections are checked again after this

    private final Net net;
    private final List<String> log = new ArrayList<>();
    private CIFSContext ctx;
    private String host = "";
    private List<String> shares = new ArrayList<>();
    private volatile long lastUse, lastWake;

    DriveClient(Net net) { this.net = net; }

    String host() { return host; }
    List<String> shares() { return shares; }
    boolean connected() { return ctx != null; }

    synchronized String log() {
        StringBuilder b = new StringBuilder();
        for (String l : log) b.append(l).append('\n');
        return b.toString();
    }
    private synchronized void say(String line) { log.add(line); }

    // ── Finding and opening the drive ────────────────────────────

    synchronized void connect(String wantedHost, String user, String pass) throws IOException {
        log.clear();
        close();
        LinkedHashSet<String> hosts = new LinkedHashSet<>();
        if (!blank(wantedHost)) hosts.add(wantedHost.trim());
        hosts.add(DEFAULT_HOST);
        hosts.addAll(net.gateways());

        boolean web = false;
        String refused = null;
        for (String h : hosts) {
            List<Integer> up = openPorts(h, 445, 80);
            boolean files = up.contains(445), page = up.contains(80);
            say(h + ": file sharing (445) " + (files ? "open" : "closed") + ", web page (80) " + (page ? "open" : "closed"));
            if (!files && !page) continue;
            // The Wi-Fi's own address may be an ordinary router. Only the drive's page says MyPassport.
            boolean asked = h.equals(DEFAULT_HOST) || (!blank(wantedHost) && h.equals(wantedHost.trim()));
            if (!asked) {
                String title = page ? title(h) : "";
                say(h + ": page title \"" + title + "\"");
                if (!title.toLowerCase().contains("passport")) continue;
            }
            web = true;
            if (!files) continue;
            refused = signIn(h, user, pass);
            if (refused == null) return;
        }
        if (refused != null) throw new DriveException("refused", refused);
        if (web) throw new DriveException("sharing_off", "The drive answered, but its file sharing did not.");
        throw new DriveException("not_found", "No My Passport drive answered.");
    }

    /** True when the connection already open still answers. */
    boolean stillThere() {
        if (ctx == null || shares.isEmpty()) return false;
        try {
            return withDrive(new Op<Boolean>() { public Boolean run() throws IOException {
                try (SmbFile s = new SmbFile("smb://" + host + "/" + shares.get(0) + "/", ctx)) { s.listFiles(); return true; }
            } });
        } catch (IOException | RuntimeException e) {
            return false;
        }
    }

    /** Null when signed in, otherwise what went wrong. */
    private String signIn(String h, String user, String pass) {
        List<NtlmPasswordAuthenticator> tries = new ArrayList<>();
        List<String> names = new ArrayList<>();
        if (!blank(user) || !blank(pass)) {
            tries.add(new NtlmPasswordAuthenticator("", blank(user) ? "admin" : user.trim(), pass == null ? "" : pass)); names.add("your sign-in");
        }
        // WD: the drive accepts any name and password.
        tries.add(new NtlmPasswordAuthenticator("", "guest", "")); names.add("guest");
        tries.add(new NtlmPasswordAuthenticator("", "tweller", "tweller")); names.add("any name and password");
        tries.add(new NtlmPasswordAuthenticator("", "admin", "")); names.add("admin, no password");
        tries.add(new NtlmPasswordAuthenticator()); names.add("no name");

        String last = null;
        for (int i = 0; i < tries.size(); i++) {
            CIFSContext c = null;
            net.hold();
            try {
                c = context().withCredentials(tries.get(i));
                List<String> found = findShares(c, h, names.get(i));
                if (!found.isEmpty() && opensOne(c, h, found)) {
                    ctx = c; host = h; shares = found; lastUse = System.currentTimeMillis();
                    say(h + ": signed in as " + names.get(i) + ", folders: " + found);
                    return null;
                }
                last = found.isEmpty() ? "The drive let the app in but showed no folders." : "The drive needs a name and password.";
                say(h + ": as " + names.get(i) + ": " + last);
            } catch (Exception e) {
                last = why(e);
                say(h + ": sign-in as " + names.get(i) + " failed: " + detail(e));
            } finally {
                net.letGo();
            }
            if (c != null) try { c.close(); } catch (Exception e) { /* already gone */ }
        }
        return last == null ? "The drive refused the sign-in." : last;
    }

    private List<String> findShares(CIFSContext c, String h, String as) throws IOException {
        List<String> found = new ArrayList<>();
        IOException listError = null;
        try (SmbFile root = new SmbFile("smb://" + h + "/", c)) {
            SmbFile[] all = root.listFiles();
            for (SmbFile s : all) {
                String n = trimSlash(s.getName());
                if (!n.endsWith("$")) found.add(n);
                s.close();
            }
        } catch (IOException e) {
            listError = e;
            if (e instanceof SmbAuthException && ((SmbAuthException) e).getNtStatus() != NtStatus.NT_STATUS_ACCESS_DENIED) throw e;
            say(h + ": list of shares as " + as + " failed: " + detail(e));
        }
        if (!found.isEmpty()) return found;
        // Some drives hide the list but open a share when asked by name.
        for (String n : USUAL_SHARES) {
            try (SmbFile s = new SmbFile("smb://" + h + "/" + n + "/", c)) {
                s.listFiles();
                found.add(n);
            } catch (IOException e) {
                say(h + ": share " + n + ": " + detail(e));
            }
        }
        if (found.isEmpty() && listError != null) throw listError;
        return found;
    }

    /** A drive with a password shows its folders to anyone, but doesn't open them. */
    private boolean opensOne(CIFSContext c, String h, List<String> names) {
        for (String n : names) {
            try (SmbFile s = new SmbFile("smb://" + h + "/" + n + "/", c)) {
                s.listFiles();
                return true;
            } catch (IOException e) {
                say(h + ": opening " + n + ": " + detail(e));
            }
        }
        return false;
    }

    private static CIFSContext context() throws IOException {
        Properties p = new Properties();
        p.setProperty("jcifs.smb.client.minVersion", "SMB1");
        p.setProperty("jcifs.smb.client.maxVersion", "SMB311");
        p.setProperty("jcifs.smb.client.useSMB2Negotiation", "false");
        p.setProperty("jcifs.smb.client.allowGuestFallback", "true");        // how the drive lets everyone in
        p.setProperty("jcifs.smb.client.ipcSigningEnforced", "false");       // guests can't sign
        p.setProperty("jcifs.smb.client.requireSecureNegotiate", "false");   // not in old Samba
        p.setProperty("jcifs.smb.client.dfs.disabled", "true");
        p.setProperty("jcifs.resolveOrder", "DNS");
        p.setProperty("jcifs.netbios.hostname", "TWELLERAPP");
        p.setProperty("jcifs.smb.client.connTimeout", "5000");
        p.setProperty("jcifs.smb.client.responseTimeout", "20000");
        p.setProperty("jcifs.smb.client.soTimeout", "60000");
        return new BaseContext(new PropertyConfiguration(p));
    }

    synchronized void close() {
        if (ctx != null) try { ctx.close(); } catch (Exception e) { /* already gone */ }
        ctx = null;
        shares = new ArrayList<>();
    }

    // ── Folders and files ────────────────────────────────────────

    private interface Op<T> { T run() throws IOException; }

    /** Runs with a live connection. One that went quiet is reopened over the Wi-Fi first. */
    private <T> T withDrive(Op<T> op) throws IOException {
        if (ctx == null) throw new DriveException("not_found", "The drive is not connected.");
        long began = System.currentTimeMillis();
        if (began - lastUse > STALE_MS) wake(began);
        try {
            return done(op.run());
        } catch (IOException e) {
            if (isAnswer(e)) throw e;   // the drive replied (no such folder, not allowed): asking again won't help
        }
        wake(began);
        try {
            return done(op.run());
        } catch (IOException e) {
            throw isAnswer(e) ? e : lost();
        }
    }

    private <T> T done(T r) { lastUse = System.currentTimeMillis(); return r; }
    private static DriveException lost() { return new DriveException("lost", "Lost the drive. Check the phone is still on its Wi-Fi."); }

    /** Reopens the connection, unless another reader has since the time given. */
    private synchronized void wake(long since) throws IOException {
        if (lastWake > since) return;
        net.hold();
        try (SmbFile s = new SmbFile("smb://" + host + "/" + shares.get(0) + "/", ctx)) {
            s.exists();
        } catch (IOException e) {
            if (!isAnswer(e)) throw lost();
        } finally {
            net.letGo();
        }
        lastWake = System.currentTimeMillis();
    }

    /** What is in a folder. "/" lists the drive's shares. */
    List<Entry> list(final String path) throws IOException {
        if (onCard(path)) return card.list(inCard(path));
        final List<Entry> out = new ArrayList<>();
        final String p = clean(path);
        if (p.isEmpty()) {
            if (ctx == null) throw new DriveException("not_found", "The drive is not connected.");
            for (String s : shares) out.add(new Entry(s, true, 0, 0));
            return out;
        }
        return withDrive(new Op<List<Entry>>() { public List<Entry> run() throws IOException {
            out.clear();
            try (SmbFile dir = at(p, true)) {
                for (SmbFile f : dir.listFiles()) {
                    String n = trimSlash(f.getName());
                    if (!n.startsWith(".") && !n.startsWith("$") && !n.equals("System Volume Information")) {
                        boolean d = f.isDirectory();
                        out.add(new Entry(n, d, d ? 0 : f.length(), f.lastModified()));
                    }
                    f.close();
                }
            }
            return out;
        } });
    }

    /** The first bytes of a file: enough for the capture time. */
    byte[] head(final String path, final int max) throws IOException {
        if (onCard(path)) return card.part(inCard(path), 0, max);
        return withDrive(new Op<byte[]>() { public byte[] run() throws IOException {
            try (SmbFile f = at(clean(path), false); InputStream in = f.getInputStream()) {
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buf = new byte[32768];
                int n;
                while (out.size() < max && (n = in.read(buf, 0, Math.min(buf.length, max - out.size()))) > 0) out.write(buf, 0, n);
                return out.toByteArray();
            }
        } });
    }

    /** Part of a file, from a place inside it. */
    byte[] part(final String path, final long from, final int size) throws IOException {
        if (onCard(path)) {
            byte[] b = card.part(inCard(path), from, size);
            if (b.length != size) throw new IOException("Only " + b.length + " of " + size + " bytes arrived.");
            return b;
        }
        return withDrive(new Op<byte[]>() { public byte[] run() throws IOException {
            try (SmbFile f = at(clean(path), false); InputStream in = f.getInputStream()) {
                skip(in, from);
                byte[] out = new byte[size];
                int got = 0, n;
                while (got < size && (n = in.read(out, got, Math.min(65536, size - got))) > 0) got += n;
                if (got != size) throw new IOException("Only " + got + " of " + size + " bytes arrived.");
                return out;
            }
        } });
    }

    long size(final String path) throws IOException {
        if (onCard(path)) return card.size(inCard(path));
        return withDrive(new Op<Long>() { public Long run() throws IOException {
            try (SmbFile f = at(clean(path), false)) { return f.length(); }
        } });
    }

    /** A picture the camera stored inside a photo: the smallest, or the largest. */
    static final class Peek {
        final byte[] jpeg; final int turn; final String taken;
        Peek(byte[] jpeg, int turn, String taken) { this.jpeg = jpeg; this.turn = turn; this.taken = taken; }
    }

    static final int SMALL = 0, SHARP = 1, LARGE = 2;

    /** The jpeg is null when the file has none, as with photos saved by some editors. */
    Peek peek(String path, int which) throws IOException {
        byte[] start = head(path, 131072);
        PhotoPeek p = new PhotoPeek(start);
        PhotoPeek.Inner in = which == LARGE ? p.largest() : which == SHARP ? p.middle() : p.smallest();
        if (in == null) return new Peek(null, p.turn, p.taken);
        byte[] jpeg = in.at + in.size <= start.length
            ? java.util.Arrays.copyOfRange(start, (int) in.at, (int) (in.at + in.size))
            : part(path, in.at, (int) in.size);
        boolean real = jpeg.length > 3 && (jpeg[0] & 0xFF) == 0xFF && (jpeg[1] & 0xFF) == 0xD8;
        return new Peek(real ? jpeg : null, p.turn, p.taken);
    }

    /** The pictures inside a photo, smallest first. */
    List<PhotoPeek.Inner> inside(String path, int[] turn) throws IOException {
        PhotoPeek p = new PhotoPeek(head(path, 262144));
        turn[0] = p.turn;
        List<PhotoPeek.Inner> all = new ArrayList<>(p.pictures);
        java.util.Collections.sort(all, new java.util.Comparator<PhotoPeek.Inner>() { public int compare(PhotoPeek.Inner a, PhotoPeek.Inner b) { return Long.compare(a.size, b.size); } });
        return all;
    }

    interface Progress { void at(long done, long of); }

    /** Copies a whole file to the phone. A cut-off copy is an error, never a half photo. */
    void copy(String path, final File to) throws IOException {
        copy(path, to, null);
    }

    void copy(String path, File to, Progress p) throws IOException {
        try (FileOutputStream out = new FileOutputStream(to)) {
            long want = size(path);
            send(path, 0, want, out, p);
        }
    }

    /**
     * Writes part of a file to a stream. If the connection drops it is reopened
     * and carries on from the same byte, so nothing is written twice.
     */
    void send(final String path, final long from, final long upTo, final OutputStream out, final Progress p) throws IOException {
        if (onCard(path)) { card.send(inCard(path), from, upTo, out, p); return; }
        final long[] pos = { from };
        final IOException[] sink = new IOException[1];
        int tries = 0;
        while (pos[0] < upTo) {
            final long began = pos[0];
            withDrive(new Op<Void>() { public Void run() throws IOException {
                try (SmbFile f = at(clean(path), false); InputStream in = f.getInputStream()) {
                    skip(in, pos[0]);
                    byte[] buf = new byte[65536];
                    int n;
                    while (pos[0] < upTo && (n = in.read(buf, 0, (int) Math.min(buf.length, upTo - pos[0]))) > 0) {
                        // Trouble writing (phone full, viewer closed) is not the drive's doing: don't reconnect for it.
                        try { out.write(buf, 0, n); } catch (IOException e) { sink[0] = e; return null; }
                        pos[0] += n;
                        lastUse = System.currentTimeMillis();
                        if (p != null) p.at(pos[0] - from, upTo - from);
                    }
                }
                return null;
            } });
            if (sink[0] != null) throw sink[0];
            if (pos[0] == began && ++tries > 1) throw new IOException("Only " + (pos[0] - from) + " of " + (upTo - from) + " bytes arrived.");
        }
    }

    // ── From the camera's card to the drive ──────────────────────

    /** Room left where this folder is, in bytes. */
    long free(final String path) throws IOException {
        return withDrive(new Op<Long>() { public Long run() throws IOException {
            try (SmbFile f = at(clean(path), true)) { return f.getDiskFreeSpace(); }
        } });
    }

    /**
     * Copies a file from one place on the drive to another, with its date. It has
     * another name until all of it has arrived, so half a photo never looks like
     * a whole one. Never writes over a file that is there.
     */
    void backup(final String from, String to, final Progress p) throws IOException {
        final String src = clean(from), dst = clean(to), dir = dst.substring(0, dst.lastIndexOf('/')), part = dst + ".part";
        final long[] pos = { 0 }, info = new long[2];
        withDrive(new Op<Void>() { public Void run() throws IOException {
            try (SmbFile f = at(src, false)) { info[0] = f.length(); info[1] = f.lastModified(); }
            try (SmbFile d = at(dir, true)) { if (!d.exists()) d.mkdirs(); }
            try (SmbFile f = at(dst, false)) { if (f.exists()) throw new DriveException("exists", "There is a file with that name already."); }
            return null;
        } });
        final long size = info[0];
        try {
            int tries = 0;
            do {
                final long began = pos[0];
                withDrive(new Op<Void>() { public Void run() throws IOException {
                    try (SmbFile f = at(src, false); InputStream in = f.getInputStream(); SmbFile t = at(part, false); SmbRandomAccessFile out = new SmbRandomAccessFile(t, "rw")) {
                        if (pos[0] == 0) out.setLength(0);
                        skip(in, pos[0]);
                        out.seek(pos[0]);
                        byte[] buf = new byte[262144];
                        int n;
                        while (pos[0] < size && (n = in.read(buf, 0, (int) Math.min(buf.length, size - pos[0]))) > 0) {
                            out.write(buf, 0, n);
                            pos[0] += n;
                            lastUse = System.currentTimeMillis();
                            if (p != null) p.at(pos[0], size);
                        }
                    }
                    return null;
                } });
                if (pos[0] == began && pos[0] < size && ++tries > 1) throw new IOException("Only " + pos[0] + " of " + size + " bytes arrived.");
            } while (pos[0] < size);
            withDrive(new Op<Void>() { public Void run() throws IOException {
                try (SmbFile t = at(part, false); SmbFile f = at(dst, false)) {
                    if (!t.exists() && f.exists() && f.length() == size) return null;   // renamed already, but the answer was lost
                    if (t.length() != size) throw new IOException("The copy on the drive is not complete.");
                    try { t.setLastModified(info[1]); } catch (SmbException e) { /* the drive keeps its own date then */ }
                    t.renameTo(f);
                }
                return null;
            } });
        } catch (IOException e) {
            try { withDrive(new Op<Void>() { public Void run() throws IOException { try (SmbFile t = at(part, false)) { if (t.exists()) t.delete(); } return null; } }); } catch (IOException x) { /* the drive is gone: the next backup starts it over */ }
            throw e;
        }
    }

    private static void skip(InputStream in, long n) throws IOException {
        while (n > 0) {
            long s = in.skip(n);
            if (s <= 0) throw new IOException("Could not go to that part of the file.");
            n -= s;
        }
    }

    private SmbFile at(String clean, boolean dir) throws IOException {
        // Piece by piece, so names with # ? or % are taken as they are.
        SmbFile f = new SmbFile("smb://" + host + "/", ctx);
        String[] parts = clean.split("/");
        for (int i = 0; i < parts.length; i++) {
            SmbFile next = new SmbFile(f, parts[i] + (dir || i < parts.length - 1 ? "/" : ""));
            f.close();
            f = next;
        }
        return f;
    }

    private static String clean(String path) throws IOException {
        StringBuilder b = new StringBuilder();
        for (String s : (path == null ? "" : path).split("/")) {
            if (s.isEmpty() || s.equals(".")) continue;
            if (s.equals("..")) throw new DriveException("bad_path", "That folder path is not valid.");
            b.append(b.length() > 0 ? "/" : "").append(s);
        }
        return b.toString();
    }

    // ── The log to send over ─────────────────────────────────────

    /**
     * Tries everything and writes down what the drive says. Passwords are never
     * included. Use a DriveClient of its own: this opens and closes connections.
     */
    synchronized String diagnose(String wantedHost, String user, String pass) {
        StringBuilder b = new StringBuilder();
        LinkedHashSet<String> hosts = new LinkedHashSet<>();
        if (!blank(wantedHost)) hosts.add(wantedHost.trim());
        hosts.add(DEFAULT_HOST);
        hosts.addAll(net.gateways());

        b.append("== Opening the drive\n");
        String target = null;
        try {
            connect(wantedHost, user, pass);
            target = host;
            b.append(log());
            b.append("RESULT: connected to ").append(host).append('\n');
            for (String s : shares) {
                try {
                    int d = 0, f = 0;
                    StringBuilder names = new StringBuilder();   // where the camera's card is depends on the drive
                    for (Entry e : list("/" + s)) { if (!e.dir) f++; else if (d++ < 12) names.append(d > 1 ? ", " : " (").append(e.name); }
                    b.append(s).append(": ").append(d).append(" folders").append(names).append(d > 0 ? ")" : "").append(", ").append(f).append(" files\n");
                } catch (IOException e) {
                    b.append(s).append(": ").append(detail(e)).append('\n');
                }
            }
        } catch (IOException e) {
            b.append(log());
            b.append("RESULT: ").append(detail(e)).append('\n');
        }

        b.append("\n== Ports\n");
        for (String h : hosts) {
            List<Integer> up = openPorts(h, 21, 22, 80, 139, 443, 445, 5000, 8080, 9000);
            boolean any = !up.isEmpty();
            b.append(h).append(": ").append(any ? up + " open" : "nothing open").append('\n');
            if (any && target == null) target = h;
        }

        if (target != null) {
            b.append("\n== Web answers from ").append(target).append('\n');
            String name = blank(user) ? "admin" : user.trim(), word = pass == null ? "" : pass;
            String cookie = null;
            String login = "/api/2.1/rest/local_login?format=json&username=" + enc(name) + "&password=";
            for (String path : new String[] { "/", "/api/2.1/rest/version?format=json", "/api/2.1/rest/shares?format=json", login, "/api/2.1/rest/shares?format=json",
                    "/api/2.1/rest/dir?format=json", "/api/2.1/rest/dir/Public?format=json", "/api/2.1/rest/dir/Storage?format=json", "/api/2.1/rest/file_contents/Public?format=json" }) {
                boolean signing = path.equals(login);
                try {
                    HttpURLConnection c = net.open(new URL("http://" + target + path + (signing ? enc(word) : "")));
                    c.setConnectTimeout(4000); c.setReadTimeout(6000);
                    if (cookie != null) c.setRequestProperty("Cookie", cookie);
                    int code = c.getResponseCode();
                    InputStream in = code >= 400 ? c.getErrorStream() : c.getInputStream();
                    String body = in == null ? "" : text(in, 500);
                    b.append(code).append(' ').append(path).append(signing ? "[hidden]" : "").append(cookie != null ? " (signed in)" : "").append('\n');
                    if (c.getHeaderField("Server") != null && path.equals("/")) b.append("   server: ").append(c.getHeaderField("Server")).append('\n');
                    b.append("   ").append(body.replaceAll("\\s+", " ").trim()).append('\n');
                    if (signing) {
                        StringBuilder ck = new StringBuilder();
                        for (java.util.Map.Entry<String, List<String>> h : c.getHeaderFields().entrySet()) {
                            if (h.getKey() != null && h.getKey().equalsIgnoreCase("Set-Cookie")) for (String v : h.getValue()) ck.append(ck.length() > 0 ? "; " : "").append(v.split(";")[0]);
                        }
                        if (ck.length() > 0) cookie = ck.toString();
                    }
                    c.disconnect();
                } catch (Exception e) {
                    b.append("ERR ").append(path).append(signing ? "[hidden]" : "").append(" : ").append(e).append('\n');
                }
            }
        }
        String out = b.toString();
        return blank(pass) ? out : out.replace(pass, "[hidden]").replace(enc(pass), "[hidden]");
    }

    // ── Bits ─────────────────────────────────────────────────────

    /** Which of these ports answer. All at once: a missing drive takes one wait, not one each. */
    private List<Integer> openPorts(final String h, int... ports) {
        final TreeSet<Integer> up = new TreeSet<>();
        List<Thread> all = new ArrayList<>();
        for (final int port : ports) {
            Thread t = new Thread(new Runnable() { public void run() {
                try (Socket s = net.socket()) {
                    s.connect(new InetSocketAddress(h, port), 3000);
                    synchronized (up) { up.add(port); }
                } catch (Exception e) { /* closed */ }
            } });
            all.add(t);
            t.start();
        }
        for (Thread t : all) try { t.join(8000); } catch (InterruptedException e) { Thread.currentThread().interrupt(); }
        synchronized (up) { return new ArrayList<>(up); }
    }

    private String title(String h) {
        try {
            HttpURLConnection c = net.open(new URL("http://" + h + "/"));
            c.setConnectTimeout(3000); c.setReadTimeout(5000);
            Matcher m = Pattern.compile("<title>([^<]*)", Pattern.CASE_INSENSITIVE).matcher(text(c.getInputStream(), 8000));
            c.disconnect();
            return m.find() ? m.group(1).trim() : "";
        } catch (Exception e) {
            return "";
        }
    }

    private static String text(InputStream in, int max) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[4096];
        int n;
        while (out.size() < max && (n = in.read(buf, 0, Math.min(buf.length, max - out.size()))) > 0) out.write(buf, 0, n);
        in.close();
        return out.toString("UTF-8");
    }

    /** Did the drive itself answer with this, rather than the connection failing? */
    private static boolean isAnswer(IOException e) {
        if (e instanceof DriveException || e instanceof SmbAuthException) return true;
        if (!(e instanceof SmbException) || e.getCause() instanceof IOException) return false;
        int s = ((SmbException) e).getNtStatus();
        return s != 0 && s != NtStatus.NT_STATUS_UNSUCCESSFUL;
    }

    static String why(Exception e) {
        if (e instanceof SmbAuthException) return "The drive refused the sign-in.";
        String m = e.getMessage();
        return blank(m) ? e.getClass().getSimpleName() : m;
    }

    private static String detail(Throwable e) {
        StringBuilder b = new StringBuilder();
        for (int i = 0; e != null && i < 4; e = e.getCause(), i++) {
            b.append(i > 0 ? " <- " : "").append(e.getClass().getSimpleName()).append(": ").append(e.getMessage());
            if (e instanceof SmbException) b.append(String.format(" [0x%08X]", ((SmbException) e).getNtStatus()));
        }
        return b.toString();
    }

    private static String enc(String s) {
        try { return java.net.URLEncoder.encode(s, "UTF-8"); } catch (Exception e) { return ""; }
    }
    private static boolean blank(String s) { return s == null || s.trim().isEmpty(); }
    private static String trimSlash(String s) { return s.endsWith("/") ? s.substring(0, s.length() - 1) : s; }
}
