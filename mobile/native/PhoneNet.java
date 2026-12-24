package com.twellerstudios.bookings;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.net.RouteInfo;
import android.os.Build;

import java.io.IOException;
import java.net.HttpURLConnection;
import java.net.Socket;
import java.net.URL;
import java.util.ArrayList;
import java.util.List;

/**
 * Which way the app's traffic goes. The drive's Wi-Fi has no internet, and a
 * phone told to stay on it sends everything there, so the website can't be
 * reached. While that is so and mobile data is on, the website goes over mobile
 * data and only the drive's own connections use the Wi-Fi.
 */
final class PhoneNet implements DriveClient.Net {

    interface Watcher { void changed(); }

    private static final boolean CAN = Build.VERSION.SDK_INT >= 23;

    private final ConnectivityManager cm;
    private final Watcher watcher;
    private Network mobile;      // set while mobile data has been asked for and is up
    private boolean asked;
    private int held;
    private String told = "";

    PhoneNet(Context c, Watcher w) {
        cm = (ConnectivityManager) c.getSystemService(Context.CONNECTIVITY_SERVICE);
        watcher = w;
    }

    private final ConnectivityManager.NetworkCallback onAny = new ConnectivityManager.NetworkCallback() {
        @Override public void onAvailable(Network n) { settle(); }
        @Override public void onLost(Network n) { settle(); }
        @Override public void onCapabilitiesChanged(Network n, NetworkCapabilities c) { settle(); }
    };
    private final ConnectivityManager.NetworkCallback onMobile = new ConnectivityManager.NetworkCallback() {
        @Override public void onAvailable(Network n) { synchronized (PhoneNet.this) { mobile = n; } settle(); }
        @Override public void onLost(Network n) { synchronized (PhoneNet.this) { if (n.equals(mobile)) mobile = null; } settle(); }
    };

    void start() {
        if (!CAN) return;
        try {
            cm.registerNetworkCallback(new NetworkRequest.Builder().addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET).build(), onAny);
        } catch (RuntimeException e) { /* too many watchers: the state is read when asked instead */ }
        settle();
    }

    void stop() {
        if (!CAN) return;
        try { cm.unregisterNetworkCallback(onAny); } catch (RuntimeException e) { /* never registered */ }
        synchronized (this) {
            if (asked) try { cm.unregisterNetworkCallback(onMobile); } catch (RuntimeException e) { /* gone */ }
            asked = false;
            mobile = null;
        }
        cm.bindProcessToNetwork(null);
    }

    private void settle() {
        boolean news;
        synchronized (this) {
            boolean dead = deadWifi();
            if (dead && !asked) {
                try {
                    cm.requestNetwork(new NetworkRequest.Builder().addTransportType(NetworkCapabilities.TRANSPORT_CELLULAR)
                        .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET).build(), onMobile);
                    asked = true;
                } catch (RuntimeException e) { /* not allowed on this phone: the phone's own choice stands */ }
            } else if (!dead && asked) {
                try { cm.unregisterNetworkCallback(onMobile); } catch (RuntimeException e) { /* gone */ }
                asked = false;
                mobile = null;
            }
            if (held == 0) cm.bindProcessToNetwork(mobile);
            String now = way() + dead;
            news = !now.equals(told);
            told = now;
        }
        if (news) watcher.changed();
    }

    /** On a Wi-Fi that has no internet, as the drive's. */
    synchronized boolean deadWifi() {
        if (!CAN) return false;
        Network n = wifi();
        NetworkCapabilities c = n == null ? null : cm.getNetworkCapabilities(n);
        Network a = cm.getActiveNetwork();
        NetworkCapabilities ac = a == null ? null : cm.getNetworkCapabilities(a);
        if (ac != null && ac.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) return false;   // a VPN sorts out its own way
        return c != null && !c.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED);
    }

    /** How the website is reached: wifi, cellular, none or unknown. */
    synchronized String way() {
        if (!CAN) return "unknown";
        Network n = mobile != null ? mobile : cm.getActiveNetwork();
        NetworkCapabilities c = n == null ? null : cm.getNetworkCapabilities(n);
        if (c == null) return "none";
        if (c.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) return "cellular";
        if (!c.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)) return "none";
        return "wifi";
    }

    @SuppressWarnings("deprecation")
    private Network wifi() {
        Network found = null;
        for (Network n : cm.getAllNetworks()) {
            NetworkCapabilities c = cm.getNetworkCapabilities(n);
            if (c != null && c.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) && !c.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) found = n;
        }
        return found;
    }

    // ── For the drive ────────────────────────────────────────────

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

    // Only the moment of connecting is held on the Wi-Fi: a connection stays
    // where it was made, and the website goes back to its own way after.
    @Override
    public synchronized void hold() {
        if (held++ > 0 || !CAN) return;
        Network n = wifi();
        if (n != null) cm.bindProcessToNetwork(n);
    }

    @Override
    public synchronized void letGo() {
        if (--held > 0 || !CAN) return;
        cm.bindProcessToNetwork(mobile);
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

    /** For the log. */
    @SuppressWarnings("deprecation")
    String describe() {
        StringBuilder b = new StringBuilder();
        Network active = CAN ? cm.getActiveNetwork() : null;
        for (Network n : cm.getAllNetworks()) {
            NetworkCapabilities c = cm.getNetworkCapabilities(n);
            LinkProperties lp = cm.getLinkProperties(n);
            if (c == null || lp == null) continue;
            boolean w = c.hasTransport(NetworkCapabilities.TRANSPORT_WIFI);
            b.append(c.hasTransport(NetworkCapabilities.TRANSPORT_VPN) ? "VPN" : w ? "Wi-Fi" : c.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) ? "Mobile data" : "Other");
            if (n.equals(active)) b.append(" (in use)");
            if (CAN) b.append(c.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) ? ", has internet" : ", no internet");
            if (w) for (LinkAddress a : lp.getLinkAddresses()) if (a.getAddress() instanceof java.net.Inet4Address) b.append(", phone is ").append(a.getAddress().getHostAddress());
            if (w) b.append(", Wi-Fi's address ").append(gateways());
            b.append('\n');
        }
        if (b.length() == 0) b.append("none\n");
        return b.append("Website goes over: ").append(way()).append('\n').toString();
    }
}
