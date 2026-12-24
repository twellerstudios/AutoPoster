package com.twellerstudios.bookings;

import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.UriPermission;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.ParcelFileDescriptor;
import android.os.storage.StorageManager;
import android.os.storage.StorageVolume;
import android.provider.DocumentsContract;
import android.provider.DocumentsContract.Document;

import java.io.FileInputStream;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * A camera's memory card plugged into the phone itself, in a USB (OTG) reader.
 *
 * Android gives apps no file paths on such a card. The person allows its folder
 * once, in Android's own picker, and the app reads it through that from then on.
 * Each card has to be allowed once; formatting makes it a new card.
 */
final class CardFiles implements DriveClient.Card {

    private static final String FILES = "com.android.externalstorage.documents";

    private static final class Doc {
        final String id; final long size;
        Doc(String id, long size) { this.id = id; this.size = size; }
    }

    private final Context app;
    private final Map<String, Doc> known = new ConcurrentHashMap<>();
    private volatile Uri tree;

    CardFiles(Context app) { this.app = app; }

    private ContentResolver cr() { return app.getContentResolver(); }
    private SharedPreferences kept() { return app.getSharedPreferences("card", Context.MODE_PRIVATE); }

    /** Names of the cards and sticks that are plugged in, the one chosen last first, then USB ones. */
    List<String> plugged() {
        List<String> out = new ArrayList<>();
        if (Build.VERSION.SDK_INT < 24) return out;
        String last = kept().getString("volume", "");
        for (StorageVolume v : ((StorageManager) app.getSystemService(Context.STORAGE_SERVICE)).getStorageVolumes()) {
            String id = v.getUuid(), state = v.getState();
            if (id == null || v.isPrimary() || !v.isRemovable() || !(Environment.MEDIA_MOUNTED.equals(state) || Environment.MEDIA_MOUNTED_READ_ONLY.equals(state))) continue;
            String name = String.valueOf(v.getDescription(app));
            if (id.equals(last)) out.add(0, id);
            else if (name.toUpperCase(java.util.Locale.ROOT).contains("USB")) out.add(!out.isEmpty() && out.get(0).equals(last) ? 1 : 0, id);
            else out.add(id);
        }
        return out;
    }

    /** Opens the card that is in, if it was allowed before. */
    synchronized boolean open() {
        List<String> in = plugged();
        Uri now = tree;
        if (now != null && answers(now)) return true;
        forget();
        for (String id : in) {
            UriPermission best = null;
            for (UriPermission p : cr().getPersistedUriPermissions()) {
                if (p.isReadPermission() && id.equals(volume(p.getUri())) && (best == null || p.getPersistedTime() > best.getPersistedTime()) && answers(p.getUri())) best = p;
            }
            if (best != null) { tree = best.getUri(); return true; }
        }
        return false;
    }

    synchronized void forget() { tree = null; known.clear(); }

    /** Android's folder picker, already at the photos of the card when it is known which one. */
    Intent picker(boolean other) {
        Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION);
        List<String> in = plugged();
        // DCIM, not the card itself: newer Androids don't allow choosing the top of a card
        if (!other && !in.isEmpty() && Build.VERSION.SDK_INT >= 26) i.putExtra(DocumentsContract.EXTRA_INITIAL_URI, DocumentsContract.buildDocumentUri(FILES, in.get(0) + ":DCIM"));
        return i;
    }

    synchronized void chosen(Uri u) {
        // Cameras make a folder for each day. One of those is right for now, but tomorrow's photos
        // would be missing from it, so only the whole card or its DCIM is remembered.
        String id = volume(u).isEmpty() ? "" : DocumentsContract.getTreeDocumentId(u), folder = id.substring(id.indexOf(':') + 1);
        if (!id.isEmpty() && (folder.isEmpty() || folder.equalsIgnoreCase("DCIM"))) {
            try { cr().takePersistableUriPermission(u, Intent.FLAG_GRANT_READ_URI_PERMISSION); } catch (SecurityException e) { /* good until the app closes */ }
        }
        forget();
        tree = u;
        kept().edit().putString("volume", volume(u)).apply();
    }

    /** "1A2B-3C4D" of a folder on that card; empty for anything else. */
    private static String volume(Uri u) {
        if (!FILES.equals(u.getAuthority())) return "";
        try {
            String id = DocumentsContract.getTreeDocumentId(u);
            return id.indexOf(':') > 0 ? id.substring(0, id.indexOf(':')) : "";
        } catch (IllegalArgumentException e) { return ""; }
    }

    private boolean answers(Uri u) {
        try (Cursor c = cr().query(DocumentsContract.buildDocumentUriUsingTree(u, DocumentsContract.getTreeDocumentId(u)), new String[] { Document.COLUMN_DOCUMENT_ID }, null, null, null)) {
            return c != null && c.moveToFirst();
        } catch (Exception e) { return false; }
    }

    private static DriveClient.DriveException gone() { return new DriveClient.DriveException("card", "The memory card is not connected to the phone."); }

    /** What went wrong: the card is out, or it is just this file. */
    private IOException trouble(Exception e) {
        Uri u = tree;
        if (u == null || !answers(u)) return gone();
        return e instanceof IOException ? (IOException) e : new IOException("The card could not be read. " + (e.getMessage() == null ? "" : e.getMessage()));
    }

    private Uri tree() throws IOException {
        Uri u = tree;
        if (u == null && open()) u = tree;
        if (u == null) throw gone();
        return u;
    }

    private Doc find(String path) throws IOException {
        Uri u = tree();
        if (path.isEmpty()) return new Doc(DocumentsContract.getTreeDocumentId(u), 0);
        Doc d = known.get(path);
        if (d != null) return d;
        list(path.substring(0, path.lastIndexOf('/')));
        d = known.get(path);
        if (d == null) throw new FileNotFoundException("This file is not on the card now.");
        return d;
    }

    @Override
    public List<DriveClient.Entry> list(String path) throws IOException {
        String id = find(path).id;
        List<DriveClient.Entry> out = new ArrayList<>();
        try (Cursor c = cr().query(DocumentsContract.buildChildDocumentsUriUsingTree(tree(), id),
                new String[] { Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE, Document.COLUMN_SIZE, Document.COLUMN_LAST_MODIFIED }, null, null, null)) {
            if (c == null) throw gone();
            while (c.moveToNext()) {
                String name = c.getString(1);
                if (name == null || name.startsWith(".") || name.startsWith("$") || name.equals("System Volume Information")) continue;
                boolean dir = Document.MIME_TYPE_DIR.equals(c.getString(2));
                long size = dir ? 0 : c.getLong(3);
                known.put(path + "/" + name, new Doc(c.getString(0), size));
                out.add(new DriveClient.Entry(name, dir, size, c.getLong(4)));
            }
        } catch (DriveClient.DriveException e) {
            throw e;
        } catch (Exception e) { throw trouble(e); }
        return out;
    }

    @Override
    public long size(String path) throws IOException { return find(path).size; }

    /** Up to size bytes from a place in the file; fewer when it ends sooner. */
    @Override
    public byte[] part(String path, long from, int size) throws IOException {
        Doc d = find(path);
        try (ParcelFileDescriptor f = cr().openFileDescriptor(DocumentsContract.buildDocumentUriUsingTree(tree(), d.id), "r"); FileInputStream in = new FileInputStream(f.getFileDescriptor())) {
            in.getChannel().position(from);
            byte[] b = new byte[(int) Math.max(0, Math.min(size, d.size - from))];
            int got = 0, n;
            while (got < b.length && (n = in.read(b, got, b.length - got)) > 0) got += n;
            return got == b.length ? b : java.util.Arrays.copyOf(b, got);
        } catch (Exception e) { throw trouble(e); }
    }

    @Override
    public void send(String path, long from, long upTo, OutputStream out, DriveClient.Progress p) throws IOException {
        Doc d = find(path);
        IOException sink = null;
        long at = from;
        try (ParcelFileDescriptor f = cr().openFileDescriptor(DocumentsContract.buildDocumentUriUsingTree(tree(), d.id), "r"); FileInputStream in = new FileInputStream(f.getFileDescriptor())) {
            in.getChannel().position(from);
            byte[] b = new byte[262144];
            int n;
            while (at < upTo && (n = in.read(b, 0, (int) Math.min(b.length, upTo - at))) > 0) {
                try { out.write(b, 0, n); } catch (IOException e) { sink = e; break; }   // not the card's doing
                at += n;
                if (p != null) p.at(at - from, upTo - from);
            }
        } catch (Exception e) { throw trouble(e); }
        if (sink != null) throw sink;
        if (at < upTo) throw trouble(new IOException("Only " + (at - from) + " of " + (upTo - from) + " bytes arrived."));
    }
}
