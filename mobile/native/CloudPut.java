package com.twellerstudios.bookings;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Timer;
import java.util.TimerTask;

/**
 * Sends a file from the drive straight to the photo storage (Backblaze), to an
 * address the website signed for that one file. Nothing is kept on the phone:
 * what is read from the drive's Wi-Fi goes out over the internet as it arrives.
 */
final class CloudPut {
    /** Says where the trouble was: net (the line), again (the storage, worth another try), refused, or stopped. */
    static final class Trouble extends IOException {
        final String code;
        Trouble(String code, String m) { super(m); this.code = code; }
    }

    private static final int STUCK_MS = 60000;   // no movement for this long: the connection is gone

    private volatile boolean stopped;
    private volatile long moved;
    private volatile HttpURLConnection open;

    void stop() {
        stopped = true;
        HttpURLConnection c = open;
        if (c != null) c.disconnect();
    }

    void send(DriveClient drive, String path, String url, final DriveClient.Progress p) throws IOException {
        final long size = drive.size(path);
        if (size < 1) throw new IOException("This file is empty.");
        final MessageDigest md5;
        try { md5 = MessageDigest.getInstance("MD5"); } catch (java.security.NoSuchAlgorithmException e) { throw new IOException(e); }

        final HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        moved = System.currentTimeMillis();
        // Android has no time limit for sending, so a dead line would wait for a quarter of an hour.
        Timer watch = new Timer(true);
        watch.schedule(new TimerTask() { public void run() { if (System.currentTimeMillis() - moved > STUCK_MS) c.disconnect(); } }, 5000, 5000);
        try {
            open = c;
            if (stopped) throw new Trouble("stopped", "Stopped.");
            c.setRequestMethod("PUT");
            c.setDoOutput(true);
            c.setUseCaches(false);
            c.setConnectTimeout(20000);
            c.setReadTimeout(120000);
            c.setRequestProperty("Content-Type", "application/octet-stream");
            c.setFixedLengthStreamingMode(size);
            final OutputStream out;
            try { out = c.getOutputStream(); } catch (IOException e) { throw net(e); }
            final Trouble[] lineDown = new Trouble[1];
            try {
                drive.send(path, 0, size, new OutputStream() {
                    public void write(int b) { throw new UnsupportedOperationException(); }
                    public void write(byte[] b, int off, int n) throws IOException {
                        try { out.write(b, off, n); } catch (IOException e) { throw lineDown[0] = net(e); }
                        moved = System.currentTimeMillis();
                        md5.update(b, off, n);
                    }
                }, p);
                out.close();
            } catch (IOException e) {
                // It may have been turned away before all of it was sent: then the answer says why.
                if (lineDown[0] != null && !stopped) { int s = status(c); if (s >= 400) throw refused(c, s); }
                if (e instanceof DriveClient.DriveException || e instanceof Trouble) throw e;
                throw lineDown[0] != null ? lineDown[0] : e;
            }
            int s;
            try { s = c.getResponseCode(); } catch (IOException e) { throw net(e); }
            if (s != 200) throw refused(c, s);
            String tag = c.getHeaderField("ETag");
            tag = tag == null ? "" : tag.replace("\"", "").toLowerCase();
            if (tag.matches("[0-9a-f]{32}") && !tag.equals(hex(md5.digest()))) throw new Trouble("again", "The file changed on the way.");
        } finally {
            watch.cancel();
            open = null;
            c.disconnect();
        }
    }

    private Trouble net(IOException e) {
        return stopped ? new Trouble("stopped", "Stopped.") : new Trouble("net", "The internet dropped. " + (e.getMessage() == null ? "" : e.getMessage()));
    }

    private static int status(HttpURLConnection c) {
        try { return c.getResponseCode(); } catch (IOException e) { return 0; }
    }

    private static Trouble refused(HttpURLConnection c, int s) {
        String why = "";
        try (InputStream in = c.getErrorStream()) {
            byte[] b = new byte[2048];
            int n = in == null ? 0 : Math.max(0, in.read(b));
            java.util.regex.Matcher m = java.util.regex.Pattern.compile("<Message>(.*?)</Message>").matcher(new String(b, 0, n, "UTF-8"));
            if (m.find()) why = " " + m.group(1);
        } catch (IOException ignored) { }
        // Busy, or the address ran out: asking again gets a new one.
        return new Trouble(s >= 500 || s == 403 || s == 408 || s == 429 ? "again" : "refused", "Your photo storage answered " + s + "." + why);
    }

    private static String hex(byte[] b) {
        StringBuilder s = new StringBuilder();
        for (byte x : b) s.append(String.format("%02x", x));
        return s.toString();
    }
}
