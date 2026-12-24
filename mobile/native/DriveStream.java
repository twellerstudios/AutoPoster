package com.twellerstudios.bookings;

import java.io.BufferedReader;
import java.io.Closeable;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Lets the app's video player play one file straight from the drive, without
 * copying it first. Listens on the phone itself only, for one file at a time,
 * at an address nobody else can guess, until the player is closed.
 *
 * No Android classes in this file: tests/drive-test.sh runs it on a computer.
 */
final class DriveStream implements Closeable {

    private static final Pattern RANGE = Pattern.compile("(?i)^range:\\s*bytes=(\\d*)-(\\d*).*");

    private final DriveClient drive;
    private final String path, type, key = UUID.randomUUID().toString();
    private final long size;
    private final ServerSocket server;

    DriveStream(DriveClient drive, String path, String type) throws IOException {
        this.drive = drive;
        this.path = path;
        this.type = type;
        size = drive.size(path);
        server = new ServerSocket(0, 8, InetAddress.getByName("127.0.0.1"));
        Thread t = new Thread(new Runnable() { public void run() { listen(); } }, "drive-video");
        t.setDaemon(true);
        t.start();
    }

    String url() { return "http://127.0.0.1:" + server.getLocalPort() + "/" + key; }

    @Override
    public void close() throws IOException { server.close(); }

    private void listen() {
        while (!server.isClosed()) {
            final Socket s;
            try { s = server.accept(); } catch (IOException e) { return; }
            Thread t = new Thread(new Runnable() { public void run() {
                try (Socket c = s) { answer(c); } catch (IOException e) { /* the player skipped ahead or was closed */ }
            } }, "drive-video-part");
            t.setDaemon(true);
            t.start();
        }
    }

    private void answer(Socket s) throws IOException {
        s.setSoTimeout(15000);
        BufferedReader in = new BufferedReader(new InputStreamReader(s.getInputStream(), "US-ASCII"));
        String ask = in.readLine(), line;
        long from = 0, to = size - 1;
        boolean part = false;
        while ((line = in.readLine()) != null && !line.isEmpty()) {
            Matcher m = RANGE.matcher(line);
            if (!m.matches()) continue;
            part = true;
            if (m.group(1).isEmpty()) from = Math.max(0, size - Long.parseLong(m.group(2)));
            else {
                from = Long.parseLong(m.group(1));
                if (!m.group(2).isEmpty()) to = Math.min(to, Long.parseLong(m.group(2)));
            }
        }
        OutputStream out = s.getOutputStream();
        String[] a = ask == null ? new String[0] : ask.split(" ");
        if (a.length < 2 || !a[1].equals("/" + key)) { say(out, "404 Not Found", "Content-Length: 0\r\n"); return; }
        if (from > to) { say(out, "416 Range Not Satisfiable", "Content-Range: bytes */" + size + "\r\nContent-Length: 0\r\n"); return; }
        say(out, part ? "206 Partial Content" : "200 OK", "Content-Type: " + type + "\r\nAccept-Ranges: bytes\r\nContent-Length: " + (to - from + 1) + "\r\n"
            + (part ? "Content-Range: bytes " + from + "-" + to + "/" + size + "\r\n" : ""));
        if (!a[0].equals("HEAD")) drive.send(path, from, to + 1, out, null);
        out.flush();
    }

    private static void say(OutputStream out, String status, String headers) throws IOException {
        out.write(("HTTP/1.1 " + status + "\r\n" + headers + "Connection: close\r\n\r\n").getBytes("US-ASCII"));
    }
}
