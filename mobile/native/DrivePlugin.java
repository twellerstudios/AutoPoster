package com.twellerstudios.bookings;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.RouteInfo;
import android.os.Build;
import android.util.Base64;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.IOException;
import java.net.HttpURLConnection;
import java.net.Socket;
import java.net.URL;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** The My Passport drive for the app's pages (window.Capacitor.Plugins.Drive). */
@CapacitorPlugin(name = "Drive")
public class DrivePlugin extends Plugin implements DriveClient.Net {

    private final ExecutorService work = Executors.newFixedThreadPool(4);
    private DriveClient drive;
    private ConnectivityManager cm;
    private int held = 0;

    @Override
    public void load() {
        cm = (ConnectivityManager) getContext().getSystemService(Context.CONNECTIVITY_SERVICE);
        drive = new DriveClient(this);
        File[] old = folder().listFiles();
        if (old != null) for (File f : old) f.delete();   // left over from an import that was cut short
    }

    @Override
    protected void handleOnDestroy() {
        work.shutdown();
        new Thread(new Runnable() { public void run() { drive.close(); } }).start();
    }

    private interface Job { JSObject run() throws Exception; }

    private void run(final PluginCall call, final Job job) {
        work.execute(new Runnable() { public void run() {
            try {
                JSObject r = job.run();
                call.resolve(r == null ? new JSObject() : r);
            } catch (Throwable e) {
                JSObject d = new JSObject();
                d.put("log", drive.log());
                String code = e instanceof DriveClient.DriveException ? ((DriveClient.DriveException) e).code : "error";
                String msg = e instanceof Exception ? DriveClient.why((Exception) e) : e.toString();
                call.reject(msg, code, e instanceof Exception ? (Exception) e : new RuntimeException(e), d);
            }
        } });
    }

    @PluginMethod
    public void connect(final PluginCall call) {
        run(call, new Job() { public JSObject run() throws Exception {
            drive.connect(call.getString("host", ""), call.getString("user", ""), call.getString("pass", ""));
            JSObject r = new JSObject();
            r.put("host", drive.host());
            JSArray a = new JSArray();
            for (String s : drive.shares()) a.put(s);
            r.put("shares", a);
            return r;
        } });
    }

    @PluginMethod
    public void list(final PluginCall call) {
        run(call, new Job() { public JSObject run() throws Exception {
            JSArray a = new JSArray();
            for (DriveClient.Entry e : drive.list(call.getString("path", "/"))) {
                JSObject o = new JSObject();
                o.put("name", e.name); o.put("dir", e.dir); o.put("size", e.size); o.put("modified", e.modified);
                a.put(o);
            }
            JSObject r = new JSObject();
            r.put("entries", a);
            return r;
        } });
    }

    @PluginMethod
    public void head(final PluginCall call) {
        run(call, new Job() { public JSObject run() throws Exception {
            JSObject r = new JSObject();
            r.put("data", Base64.encodeToString(drive.head(call.getString("path", ""), call.getInt("bytes", 131072)), Base64.NO_WRAP));
            return r;
        } });
    }

    /** Copies a photo to a temporary file the page can read. The page calls release when done. */
    @PluginMethod
    public void fetch(final PluginCall call) {
        run(call, new Job() { public JSObject run() throws Exception {
            File f = File.createTempFile("drive", ".jpg", folder());
            try {
                drive.copy(call.getString("path", ""), f);
            } catch (Exception e) {
                f.delete();
                throw e;
            }
            JSObject r = new JSObject();
            r.put("file", f.getAbsolutePath());
            return r;
        } });
    }

    @PluginMethod
    public void release(PluginCall call) {
        File f = new File(folder(), new File(call.getString("file", "x")).getName());
        if (f.isFile()) f.delete();
        call.resolve();
    }

    @PluginMethod
    public void diagnose(final PluginCall call) {
        run(call, new Job() { public JSObject run() throws Exception {
            DriveClient check = new DriveClient(DrivePlugin.this);   // apart from the one in use, so neither waits for the other
            String app = "?";
            try { app = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0).versionName; } catch (Exception e) { /* unknown */ }
            String text = "App " + app + ", Android " + Build.VERSION.RELEASE + ", " + Build.MANUFACTURER + " " + Build.MODEL + "\n\n== Phone's connections\n" + connections()
                + "\n" + check.diagnose(call.getString("host", ""), call.getString("user", ""), call.getString("pass", ""));
            JSObject r = new JSObject();
            r.put("text", text);
            r.put("connected", check.connected());
            check.close();
            return r;
        } });
    }

    private File folder() {
        File d = new File(getContext().getCacheDir(), "drive");
        d.mkdirs();
        return d;
    }

    // ── The phone's Wi-Fi ────────────────────────────────────────

    @SuppressWarnings("deprecation")
    private Network wifi() {
        Network found = null;
        for (Network n : cm.getAllNetworks()) {
            NetworkCapabilities c = cm.getNetworkCapabilities(n);
            if (c != null && c.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) && !c.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) found = n;
        }
        return found;
    }

    @Override
    public Socket socket() throws IOException {
        Network n = wifi();
        return n == null ? new Socket() : n.getSocketFactory().createSocket();
    }

    @Override
    public HttpURLConnection open(URL url) throws IOException {
        Network n = wifi();
        return (HttpURLConnection) (n == null ? url.openConnection() : n.openConnection(url));
    }

    // With mobile data on, Android sends everything over it when the Wi-Fi has no
    // internet, and the drive's Wi-Fi has none. Only the moment of connecting is
    // held on the Wi-Fi: a connection stays where it was made, and uploads to the
    // website keep using mobile data.
    @Override
    public synchronized void hold() {
        if (held++ > 0 || Build.VERSION.SDK_INT < 23) return;
        Network n = wifi();
        if (n != null && !n.equals(cm.getActiveNetwork())) cm.bindProcessToNetwork(n);
    }

    @Override
    public synchronized void letGo() {
        if (--held > 0 || Build.VERSION.SDK_INT < 23) return;
        cm.bindProcessToNetwork(null);
    }

    @Override
    public List<String> gateways() {
        List<String> out = new ArrayList<>();
        Network n = wifi();
        LinkProperties lp = n == null ? null : cm.getLinkProperties(n);
        if (lp != null) for (RouteInfo r : lp.getRoutes()) {
            if (r.isDefaultRoute() && r.getGateway() instanceof java.net.Inet4Address && !r.getGateway().isAnyLocalAddress()) out.add(r.getGateway().getHostAddress());
        }
        return out;
    }

    @SuppressWarnings("deprecation")
    private String connections() {
        StringBuilder b = new StringBuilder();
        Network active = Build.VERSION.SDK_INT >= 23 ? cm.getActiveNetwork() : null;
        for (Network n : cm.getAllNetworks()) {
            NetworkCapabilities c = cm.getNetworkCapabilities(n);
            LinkProperties lp = cm.getLinkProperties(n);
            if (c == null || lp == null) continue;
            boolean w = c.hasTransport(NetworkCapabilities.TRANSPORT_WIFI);
            b.append(c.hasTransport(NetworkCapabilities.TRANSPORT_VPN) ? "VPN" : w ? "Wi-Fi" : c.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) ? "Mobile data" : "Other");
            if (n.equals(active)) b.append(" (in use)");
            if (Build.VERSION.SDK_INT >= 23) b.append(c.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) ? ", has internet" : ", no internet");
            if (w) for (LinkAddress a : lp.getLinkAddresses()) if (a.getAddress() instanceof java.net.Inet4Address) b.append(", phone is ").append(a.getAddress().getHostAddress());
            if (w) b.append(", Wi-Fi's address ").append(gateways());
            b.append('\n');
        }
        return b.length() == 0 ? "none\n" : b.toString();
    }
}
