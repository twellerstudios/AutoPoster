package com.twellerstudios.bookings;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.File;
import java.io.IOException;
import java.net.HttpURLConnection;
import java.net.InetSocketAddress;
import java.net.Proxy;
import java.net.Socket;
import java.net.URL;
import java.net.URLDecoder;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.List;

/**
 * Runs mobile/native/DriveClient.java against a real Samba server standing in
 * for the drive. See tests/drive-test.sh.
 *   DriveTest check HOST FOLDER   FOLDER is the server's Public share on this computer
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
        d.connect(host, "someone", "S3cret&pw");
        ok(d.connected(), "opens with any name and password");
        String log = d.diagnose(host, "someone", "S3cret&pw");
        System.out.println("----\n" + log + "----");
        ok(log.contains("RESULT: connected to " + host) && !log.contains("S3cret"), "the log says what happened and leaves the password out");
        d.close();
    }

    static String json(String s) { return "\"" + s.replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", "\\n").replace("\r", "").replace("\t", " ") + "\""; }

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
                    if (m.equals("/connect")) { d.connect(q.get("host"), q.get("user"), q.get("pass")); StringBuilder b = new StringBuilder(); for (String n : d.shares()) b.append(b.length() > 0 ? "," : "").append(json(n)); r = "{\"host\":" + json(d.host()) + ",\"shares\":[" + b + "]}"; }
                    else if (m.equals("/list")) { StringBuilder b = new StringBuilder(); for (DriveClient.Entry e : d.list(q.get("path"))) b.append(b.length() > 0 ? "," : "").append("{\"name\":" + json(e.name) + ",\"dir\":" + e.dir + ",\"size\":" + e.size + ",\"modified\":" + e.modified + "}"); r = "{\"entries\":[" + b + "]}"; }
                    else if (m.equals("/head")) r = "{\"data\":" + json(Base64.getEncoder().encodeToString(d.head(q.get("path"), Integer.parseInt(q.get("bytes"))))) + "}";
                    else if (m.equals("/fetch")) { File f = File.createTempFile("drive", ".jpg"); d.copy(q.get("path"), f); r = "{\"file\":" + json(f.getPath()) + "}"; }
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
