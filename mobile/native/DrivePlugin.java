package com.twellerstudios.bookings;

import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ActivityNotFoundException;
import android.content.BroadcastReceiver;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.ContentValues;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Matrix;
import android.media.ExifInterface;
import android.media.MediaMetadataRetriever;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.view.WindowManager;
import android.webkit.MimeTypeMap;

import androidx.activity.result.ActivityResult;
import androidx.core.content.ContextCompat;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.util.Arrays;
import java.util.Comparator;
import java.util.HashMap;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** The My Passport drive for the app's pages (window.Capacitor.Plugins.Drive). */
@CapacitorPlugin(name = "Drive", permissions = @Permission(alias = "notifications", strings = { "android.permission.POST_NOTIFICATIONS" }))
public class DrivePlugin extends Plugin implements PhoneNet.Watcher {

    private final ExecutorService work = Executors.newFixedThreadPool(4);
    private final ExecutorService backups = Executors.newFixedThreadPool(2);
    private final ExecutorService uploads = Executors.newSingleThreadExecutor();
    private volatile CloudPut sending;
    private final ExecutorService pictures = Executors.newFixedThreadPool(4);   // apart, so a folder full of pictures never holds up a tap
    private PhoneNet net;
    private DriveClient drive;
    private DriveStream playing;
    private CardFiles card;
    private BroadcastReceiver cardIn;

    @Override
    public void load() {
        net = new PhoneNet(getContext(), this);
        net.start();
        work.execute(new Runnable() { public void run() { tidyThumbs(); } });
        drive = new DriveClient(net);
        drive.card = card = new CardFiles(getContext().getApplicationContext());
        listenForCards();
        File[] old = folder().listFiles();
        if (old != null) for (File f : old) f.delete();   // left over from an import that was cut short
        opened(getActivity().getIntent());
    }

    // ── A memory card plugged into the phone ─────────────────────

    /** { plugged, open }: a card is in, and it may be read. */
    @PluginMethod
    public void card(final PluginCall call) {
        run(call, new Job() { public JSObject run() throws Exception { return cardState(); } });
    }

    private JSObject cardState() {
        JSObject r = new JSObject();
        boolean open = card.open();
        r.put("open", open);
        r.put("plugged", open || !card.plugged().isEmpty());
        return r;
    }

    /** Opens the card. The first time, Android asks the person for it. "other" always asks. */
    @PluginMethod
    public void openCard(final PluginCall call) {
        final boolean other = call.getBoolean("other", false);
        work.execute(new Runnable() { public void run() {
            if (!other && card.open()) { call.resolve(cardState()); return; }
            final Intent ask = card.picker(other);
            getActivity().runOnUiThread(new Runnable() { public void run() {
                try { startActivityForResult(call, ask, "cardChosen"); }
                catch (ActivityNotFoundException e) { call.reject("This phone has no way to choose a card.", "error"); }
            } });
        } });
    }

    @ActivityCallback
    private void cardChosen(final PluginCall call, ActivityResult result) {
        if (call == null) return;
        final Uri u = result.getResultCode() == Activity.RESULT_OK && result.getData() != null ? result.getData().getData() : null;
        run(call, new Job() { public JSObject run() throws Exception {
            if (u != null) card.chosen(u);
            JSObject r = cardState();
            r.put("chosen", u != null);
            return r;
        } });
    }

    /** Tells the pages when a card goes in or comes out. */
    private void listenForCards() {
        cardIn = new BroadcastReceiver() {
            @Override
            public void onReceive(Context c, Intent i) {
                final boolean in = Intent.ACTION_MEDIA_MOUNTED.equals(i.getAction());
                work.execute(new Runnable() { public void run() {
                    if (in) card.forget();   // the new one goes before a folder that was open
                    notifyListeners("card", cardState());
                } });
            }
        };
        IntentFilter f = new IntentFilter();
        for (String a : new String[] { Intent.ACTION_MEDIA_MOUNTED, Intent.ACTION_MEDIA_UNMOUNTED, Intent.ACTION_MEDIA_EJECT, Intent.ACTION_MEDIA_REMOVED, Intent.ACTION_MEDIA_BAD_REMOVAL }) f.addAction(a);
        f.addDataScheme("file");
        ContextCompat.registerReceiver(getContext(), cardIn, f, ContextCompat.RECEIVER_NOT_EXPORTED);
    }

    // ── Notifications ────────────────────────────────────────────

    private static final String GO = "tweller_go";

    private NotificationManager notes() { return (NotificationManager) getContext().getSystemService(Context.NOTIFICATION_SERVICE); }

    /** Asks once, on Android 13 and newer. Older phones allow it from the start. */
    @PluginMethod
    public void askNotify(PluginCall call) {
        if (Build.VERSION.SDK_INT < 33 || getPermissionState("notifications") == PermissionState.GRANTED) call.resolve();
        else requestPermissionForAlias("notifications", call, "asked");
    }

    @PermissionCallback
    private void asked(PluginCall call) { call.resolve(); }

    /** { id, title, text, done, of, go }. With "of" it shows a bar and stays quiet; without, it makes itself heard. */
    @PluginMethod
    public void notify(PluginCall call) {
        int id = call.getInt("id", 1), of = call.getInt("of", 0);
        boolean busy = of > 0;
        String channel = busy ? "working" : "ready";
        Notification.Builder b;
        if (Build.VERSION.SDK_INT >= 26) {
            notes().createNotificationChannel(new NotificationChannel(channel, busy ? "Copying and uploading" : "Photos ready", busy ? NotificationManager.IMPORTANCE_LOW : NotificationManager.IMPORTANCE_DEFAULT));
            b = new Notification.Builder(getContext(), channel);
            if (busy) b.setTimeoutAfter(120000);   // if the phone puts the app to sleep, an old bar does not stay behind
        } else b = new Notification.Builder(getContext());
        Intent open = new Intent(getContext(), getActivity().getClass()).setAction(Intent.ACTION_MAIN)
            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP).putExtra(GO, call.getString("go", ""));
        b.setSmallIcon(busy ? android.R.drawable.stat_sys_upload : android.R.drawable.stat_sys_upload_done)
            .setColor(0xFFC9A227)
            .setContentTitle(call.getString("title", "")).setContentText(call.getString("text", ""))
            .setContentIntent(PendingIntent.getActivity(getContext(), id, open, PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0)))
            .setOnlyAlertOnce(busy).setAutoCancel(!busy).setOngoing(busy);
        if (busy) b.setProgress(of, call.getInt("done", 0), false);
        notes().notify(id, b.build());
        call.resolve();
    }

    @PluginMethod
    public void unnotify(PluginCall call) {
        notes().cancel(call.getInt("id", 1));
        call.resolve();
    }

    @Override
    protected void handleOnNewIntent(Intent intent) { opened(intent); }

    /** A notification was tapped: the pages hear where to go, also when the app was closed. */
    private void opened(Intent intent) {
        String go = intent == null ? null : intent.getStringExtra(GO);
        if (go == null || go.isEmpty()) return;
        intent.removeExtra(GO);
        JSObject o = new JSObject();
        o.put("go", go);
        notifyListeners("opened", o, true);
    }

    @Override
    protected void handleOnDestroy() {
        try { getContext().unregisterReceiver(cardIn); } catch (IllegalArgumentException e) { /* not there */ }
        net.stop();
        notes().cancel(1);
        work.shutdownNow();
        pictures.shutdownNow();
        backups.shutdownNow();
        CloudPut now = sending;
        if (now != null) now.stop();
        uploads.shutdownNow();
        stopPlaying();
        new Thread(new Runnable() { public void run() { drive.close(); } }).start();
    }

    private interface Job { JSObject run() throws Exception; }

    private void run(PluginCall call, Job job) { run(work, call, job); }

    private void run(ExecutorService on, final PluginCall call, final Job job) {
        on.execute(new Runnable() { public void run() {
            try {
                JSObject r = job.run();
                call.resolve(r == null ? new JSObject() : r);
            } catch (Throwable e) {
                JSObject d = new JSObject();
                d.put("log", drive.log());
                String code = e instanceof DriveClient.DriveException ? ((DriveClient.DriveException) e).code : e instanceof CloudPut.Trouble ? ((CloudPut.Trouble) e).code : "error";
                String msg = e instanceof Exception ? DriveClient.why((Exception) e) : e.toString();
                call.reject(msg, code, e instanceof Exception ? (Exception) e : new RuntimeException(e), d);
            }
        } });
    }

    @PluginMethod
    public void connect(final PluginCall call) {
        run(call, new Job() { public JSObject run() throws Exception {
            // An import may be reading from the open connection: leave it alone while it works.
            if (!call.getBoolean("keep", false) || !drive.stillThere()) drive.connect(call.getString("host", ""), call.getString("user", ""), call.getString("pass", ""));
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
                drive.copy(call.getString("path", ""), f, tell("fetching", call.getString("path", "")));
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
            DriveClient check = new DriveClient(net);   // apart from the one in use, so neither waits for the other
            String app = "?";
            try { app = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0).versionName; } catch (Exception e) { /* unknown */ }
            String text = "App " + app + ", Android " + Build.VERSION.RELEASE + ", " + Build.MANUFACTURER + " " + Build.MODEL + "\n\n== Phone's connections\n" + net.describe()
                + "\n" + check.diagnose(call.getString("host", ""), call.getString("user", ""), call.getString("pass", ""));
            JSObject r = new JSObject();
            r.put("text", text);
            r.put("connected", check.connected());
            check.close();
            return r;
        } });
    }

    // ── The phone's connections ──────────────────────────────────

    /** { way: wifi | cellular | none | unknown, deadWifi }: how the website is reached right now. */
    @PluginMethod
    public void network(PluginCall call) { call.resolve(network()); }

    private JSObject network() {
        JSObject r = new JSObject();
        r.put("way", net.way());
        r.put("deadWifi", net.deadWifi());
        return r;
    }

    @Override
    public void changed() { notifyListeners("network", network()); }

    // ── Looking at files ─────────────────────────────────────────

    /**
     * An upright picture for the gallery: { data: base64 JPEG, taken, tiny }. "tiny"
     * means a sharper one may be had by asking again with sharp. Kept on the phone
     * under "key", so a folder seen before shows at once.
     */
    @PluginMethod
    public void thumb(final PluginCall call) {
        run(pictures, call, new Job() { public JSObject run() throws Exception {
            String path = call.getString("path", ""), key = call.getString("key", "");
            boolean sharp = call.getBoolean("sharp", false);
            File kept = key.isEmpty() ? null : new File(thumbs(), UUID.nameUUIDFromBytes((key + sharp).getBytes("UTF-8")).toString());
            if (kept != null && kept.length() > 20) return shown(read(kept));

            Bitmap b;
            String taken = "";
            boolean tiny = false;
            if (call.getBoolean("video", false)) b = frame(path);
            else {
                DriveClient.Peek p = drive.peek(path, sharp ? DriveClient.SHARP : DriveClient.SMALL);
                taken = p.taken;
                b = p.jpeg == null ? null : upright(BitmapFactory.decodeByteArray(p.jpeg, 0, p.jpeg.length, sized(p.jpeg, sharp ? 560 : 360)), p.turn, true);
                tiny = b != null && !sharp && Math.max(b.getWidth(), b.getHeight()) < 300;
                if (b == null && !sharp) b = whole(path, 560);
            }
            if (b == null) throw new IOException("No picture in this file.");
            int edge = Math.max(b.getWidth(), b.getHeight());
            if (edge > 640) b = Bitmap.createScaledBitmap(b, b.getWidth() * 640 / edge, b.getHeight() * 640 / edge, true);

            // First whether there is a sharper one and when it was taken, then the picture
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            out.write(tiny ? 1 : 0);
            out.write(String.format("%-19s", taken).getBytes("US-ASCII"), 0, 19);
            b.compress(Bitmap.CompressFormat.JPEG, 82, out);
            b.recycle();
            if (kept != null) {
                File half = File.createTempFile("half", null, thumbs());
                try (FileOutputStream f = new FileOutputStream(half)) { out.writeTo(f); }
                if (!half.renameTo(kept)) half.delete();
            }
            return shown(out.toByteArray());
        } });
    }

    private static JSObject shown(byte[] b) throws IOException {
        JSObject r = new JSObject();
        r.put("tiny", b[0] == 1);
        r.put("taken", new String(b, 1, 19, "US-ASCII").trim());
        r.put("data", Base64.encodeToString(b, 20, b.length - 20, Base64.NO_WRAP));
        return r;
    }

    private static byte[] read(File f) throws IOException {
        try (RandomAccessFile in = new RandomAccessFile(f, "r")) {
            byte[] b = new byte[(int) in.length()];
            in.readFully(b);
            return b;
        }
    }

    private File thumbs() {
        File d = new File(getContext().getCacheDir(), "thumbs");
        d.mkdirs();
        return d;
    }

    /** Keeps the newest few thousand pictures. */
    private void tidyThumbs() {
        File[] all = thumbs().listFiles();
        if (all == null || all.length < 5000) return;
        final java.util.Map<File, Long> age = new java.util.HashMap<>();
        for (File f : all) age.put(f, f.lastModified());
        Arrays.sort(all, new Comparator<File>() { public int compare(File a, File b) { return age.get(a).compareTo(age.get(b)); } });
        for (int i = 0; i < all.length - 3500; i++) all[i].delete();
    }

    /** One picture out of a video, read through the player's own way in. */
    private Bitmap frame(String path) throws IOException {
        MediaMetadataRetriever m = new MediaMetadataRetriever();
        try (DriveStream s = new DriveStream(drive, path, mime(path))) {
            m.setDataSource(s.url(), new HashMap<String, String>());
            return m.getFrameAtTime(1000000, MediaMetadataRetriever.OPTION_CLOSEST_SYNC);
        } catch (RuntimeException e) {
            throw new IOException("No picture in this video.");
        } finally {
            try { m.release(); } catch (Exception e) { /* done with it */ }
        }
    }

    /** A photo big enough to fill the screen, in a temporary file. RAW files show the camera's own picture. */
    @PluginMethod
    public void view(final PluginCall call) {
        run(call, new Job() { public JSObject run() throws Exception {
            String path = call.getString("path", "");
            Bitmap b = null;
            boolean proof = call.getBoolean("proof", false);   // for culling: large enough, and quick
            if (proof) b = call.getBoolean("raw", false) ? insideRaw(path) : whole(path, 1600);
            else if (call.getBoolean("raw", false)) {
                DriveClient.Peek p = drive.peek(path, DriveClient.LARGE);
                if (p.jpeg != null) b = upright(BitmapFactory.decodeByteArray(p.jpeg, 0, p.jpeg.length, sized(p.jpeg, 2048)), p.turn, false);
            } else b = whole(path, 2048);
            if (b == null) throw new IOException("This phone can't show this file.");
            File f = File.createTempFile("view", ".jpg", folder());
            try (FileOutputStream out = new FileOutputStream(f)) { b.compress(Bitmap.CompressFormat.JPEG, 90, out); }
            b.recycle();
            JSObject r = new JSObject();
            r.put("file", f.getAbsolutePath());
            return r;
        } });
    }

    /** The smallest picture in a RAW that is large enough to choose from, or else its largest. */
    private Bitmap insideRaw(String path) throws IOException {
        int[] turn = { 1 };
        byte[] best = null;
        int side = 0;
        for (PhotoPeek.Inner in : drive.inside(path, turn)) {
            byte[] b = drive.part(path, in.at, (int) in.size);
            BitmapFactory.Options o = new BitmapFactory.Options();
            o.inJustDecodeBounds = true;
            BitmapFactory.decodeByteArray(b, 0, b.length, o);
            int s = Math.max(o.outWidth, o.outHeight);
            if (s > side) { side = s; best = b; }
            if (side >= 1500) break;
        }
        if (side < 800) throw new IOException("There is no large enough picture inside this RAW.");
        return upright(BitmapFactory.decodeByteArray(best, 0, best.length, sized(best, 1600)), turn[0], false);
    }

    /** The whole file, opened no larger than needed. */
    private Bitmap whole(String path, int edge) throws IOException {
        File f = File.createTempFile("whole", ".tmp", folder());
        try {
            drive.copy(path, f);
            BitmapFactory.Options o = new BitmapFactory.Options();
            o.inJustDecodeBounds = true;
            BitmapFactory.decodeFile(f.getPath(), o);
            shrink(o, edge);
            Bitmap b = BitmapFactory.decodeFile(f.getPath(), o);
            int turn = 1;
            // The phone turns HEIC photos itself.
            if (!path.toLowerCase(Locale.ROOT).matches(".*\\.hei[cf]")) try { turn = new ExifInterface(f.getPath()).getAttributeInt(ExifInterface.TAG_ORIENTATION, 1); } catch (IOException e) { /* no notes in it */ }
            return upright(b, turn, false);
        } finally {
            f.delete();
        }
    }

    private static BitmapFactory.Options sized(byte[] jpeg, int edge) {
        BitmapFactory.Options o = new BitmapFactory.Options();
        o.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(jpeg, 0, jpeg.length, o);
        shrink(o, edge);
        return o;
    }

    private static void shrink(BitmapFactory.Options o, int edge) {
        int s = 1;
        while (Math.max(o.outWidth, o.outHeight) / (s * 2) >= edge) s *= 2;
        o.inJustDecodeBounds = false;
        o.inSampleSize = s;
    }

    /** Turned the right way up. Cameras fit a 3:2 photo into a 4:3 small picture with black bars, which go too. */
    private static Bitmap upright(Bitmap b, int turn, boolean small) {
        if (b == null) return null;
        int w = b.getWidth(), h = b.getHeight(), cut = 0;
        if (small && w == 160 && h == 120) {
            int dark = 0;
            for (int x = 8; x < w; x += 16) for (int y : new int[] { 1, 3, h - 2, h - 4 }) {
                int c = b.getPixel(x, y);
                if (((c >> 16) & 255) + ((c >> 8) & 255) + (c & 255) < 60) dark++;
            }
            if (dark >= 38) cut = 7;   // of 40 places looked at
        }
        Matrix m = new Matrix();
        if (turn == 2 || turn == 5 || turn == 7) m.postScale(-1, 1);
        if (turn == 4) m.postScale(1, -1);
        if (turn == 3) m.postRotate(180);
        if (turn == 6 || turn == 7) m.postRotate(90);
        if (turn == 8 || turn == 5) m.postRotate(270);
        if (cut == 0 && m.isIdentity()) return b;
        Bitmap out = Bitmap.createBitmap(b, 0, cut, w, h - 2 * cut, m, true);
        if (out != b) b.recycle();
        return out;
    }

    /** An address the video player can play the file from until stopPlaying is called. */
    @PluginMethod
    public void play(final PluginCall call) {
        run(call, new Job() { public JSObject run() throws Exception {
            String path = call.getString("path", "");
            stopPlaying();
            DriveStream s = new DriveStream(drive, path, mime(path));
            synchronized (DrivePlugin.this) { playing = s; }
            JSObject r = new JSObject();
            r.put("url", s.url());
            return r;
        } });
    }

    @PluginMethod
    public void stopPlaying(PluginCall call) { stopPlaying(); call.resolve(); }

    private synchronized void stopPlaying() {
        if (playing != null) try { playing.close(); } catch (IOException e) { /* already closed */ }
        playing = null;
    }

    private static String mime(String path) {
        String ext = path.substring(path.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT);
        String m = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
        return m != null ? m : "application/octet-stream";
    }

    // ── Saving to the phone ──────────────────────────────────────

    /** Copies a file, untouched, to where the phone's Gallery or Files app shows it. Says how far it is with "saving". */
    @PluginMethod
    public void save(final PluginCall call) {
        run(call, new Job() { public JSObject run() throws Exception {
            final String path = call.getString("path", ""), name = path.substring(path.lastIndexOf('/') + 1), type = mime(path);
            boolean image = type.startsWith("image/"), video = type.startsWith("video/");
            String top = image ? Environment.DIRECTORY_PICTURES : video ? Environment.DIRECTORY_MOVIES : Environment.DIRECTORY_DOWNLOADS;
            String where = top + "/Tweller Studios";
            DriveClient.Progress p = tell("saving", path);
            if (Build.VERSION.SDK_INT >= 29) {
                ContentResolver cr = getContext().getContentResolver();
                ContentValues v = new ContentValues();
                v.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
                v.put(MediaStore.MediaColumns.MIME_TYPE, type);
                v.put(MediaStore.MediaColumns.RELATIVE_PATH, where);
                v.put(MediaStore.MediaColumns.IS_PENDING, 1);
                Uri into = cr.insert(image ? MediaStore.Images.Media.EXTERNAL_CONTENT_URI : video ? MediaStore.Video.Media.EXTERNAL_CONTENT_URI : MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
                if (into == null) throw new IOException("The phone would not make the file.");
                try (OutputStream out = cr.openOutputStream(into)) {
                    drive.send(path, 0, drive.size(path), out, p);
                } catch (Exception e) {
                    cr.delete(into, null, null);
                    throw e;
                }
                v.clear();
                v.put(MediaStore.MediaColumns.IS_PENDING, 0);
                cr.update(into, v, null, null);
            } else {
                File dir = new File(Environment.getExternalStoragePublicDirectory(top), "Tweller Studios");
                dir.mkdirs();
                File f = new File(dir, name);
                int dot = name.lastIndexOf('.');
                for (int i = 1; f.exists(); i++) f = new File(dir, dot < 1 ? name + "-" + i : name.substring(0, dot) + "-" + i + name.substring(dot));
                try { drive.copy(path, f, p); } catch (Exception e) { f.delete(); throw e; }
                MediaScannerConnection.scanFile(getContext(), new String[] { f.getPath() }, null, null);
            }
            JSObject r = new JSObject();
            r.put("where", where);
            return r;
        } });
    }

    // ── From the camera's card to the drive ──────────────────────

    /** Room left on the drive, in bytes. */
    @PluginMethod
    public void free(final PluginCall call) {
        run(call, new Job() { public JSObject run() throws Exception {
            JSObject r = new JSObject();
            r.put("bytes", drive.free(call.getString("path", "")));
            return r;
        } });
    }

    /** Copies a file from the card to a folder on the drive. Says how far it is with "backing". */
    @PluginMethod
    public void backup(final PluginCall call) {
        run(backups, call, new Job() { public JSObject run() throws Exception {
            final String path = call.getString("path", "");
            drive.backup(path, call.getString("to", ""), tell("backing", path));
            return new JSObject();
        } });
    }

    private DriveClient.Progress tell(final String event, final String path) {
        return new DriveClient.Progress() {
            long last = 0;
            public void at(long done, long of) {
                long now = System.currentTimeMillis();
                if (now - last < 400 && done < of) return;
                last = now;
                JSObject o = new JSObject();
                o.put("path", path); o.put("done", done); o.put("of", of);
                notifyListeners(event, o);
            }
        };
    }

    /** Sends a RAW from the drive straight to the photo storage. Says how far it is with "sending". */
    @PluginMethod
    public void upload(final PluginCall call) {
        run(uploads, call, new Job() { public JSObject run() throws Exception {
            String path = call.getString("path", "");
            CloudPut put = sending = new CloudPut();
            try { put.send(drive, path, call.getString("url", ""), tell("sending", path)); } finally { sending = null; }
            return new JSObject();
        } });
    }

    @PluginMethod
    public void stopUpload(PluginCall call) {
        CloudPut now = sending;
        if (now != null) now.stop();
        call.resolve();
    }

    /** When a photo was taken, read from the drive now: another card in the slot can hold other photos under the same names. */
    @PluginMethod
    public void taken(final PluginCall call) {
        run(call, new Job() { public JSObject run() throws Exception {
            JSObject r = new JSObject();
            r.put("taken", drive.peek(call.getString("path", ""), DriveClient.SMALL).taken);
            r.put("size", drive.size(call.getString("path", "")));
            return r;
        } });
    }

    /** Keeps the screen on while photos are on their way: a sleeping phone lets go of the drive's Wi-Fi. */
    @PluginMethod
    public void awake(final PluginCall call) {
        final boolean on = call.getBoolean("on", false);
        getActivity().runOnUiThread(new Runnable() { public void run() {
            if (on) getActivity().getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            else getActivity().getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            call.resolve();
        } });
    }

    private File folder() {
        File d = new File(getContext().getCacheDir(), "drive");
        d.mkdirs();
        return d;
    }
}
