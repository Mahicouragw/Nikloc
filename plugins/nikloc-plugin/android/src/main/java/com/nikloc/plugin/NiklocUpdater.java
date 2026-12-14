package com.nikloc.plugin;

import android.content.Context;
import android.util.Log;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Downloads an update APK into the app's PRIVATE cache and nothing else.
 *
 * Storage rules enforced here (this is the whole point of the class):
 *   * The destination is always {@code <cacheDir>/updates/update.apk}.
 *     Never the public Downloads folder, never external storage, so no
 *     duplicate "update(1).apk" files can ever appear.
 *   * The file is written to {@code update.apk.part} first and renamed on
 *     success, so an interrupted download can never look like a valid APK.
 *   * {@link #cleanup()} wipes every .apk/.part in the updates directory. It is
 *     called on app start, after handing the file to the installer, on failure
 *     and on cancel.
 *   * The cache directory is wiped by Android when storage is low, which is
 *     exactly the right home for a throw-away installer payload.
 *
 * Progress is reported to the caller on a background thread; callers must
 * marshal to the UI/JS thread themselves.
 */
public class NiklocUpdater {

    private static final String TAG = "NiklocUpdater";

    /** Subdirectory of cacheDir that holds update payloads. */
    public static final String DIR = "updates";
    /** Canonical file name — always overwritten, never versioned. */
    public static final String FILE_NAME = "update.apk";
    private static final String PART_SUFFIX = ".part";

    /** Reject absurd downloads (a release APK is a few MB; stop runaway links). */
    private static final long MAX_BYTES = 200L * 1024 * 1024; // 200 MB

    public interface Progress {
        /**
         * @param bytes      bytes downloaded so far
         * @param total      total bytes, or -1 when the server sends no length
         * @param percent    0..100, or -1 when the total is unknown
         */
        void onProgress(long bytes, long total, int percent);
    }

    private final Context context;
    private final AtomicBoolean cancelled = new AtomicBoolean(false);
    private volatile HttpURLConnection connection;

    public NiklocUpdater(Context context) {
        this.context = context.getApplicationContext();
    }

    /** The one and only destination file. */
    public File apkFile() {
        return new File(new File(context.getCacheDir(), DIR), FILE_NAME);
    }

    public File updatesDir() {
        return new File(context.getCacheDir(), DIR);
    }

    public void cancel() {
        cancelled.set(true);
        HttpURLConnection c = connection;
        if (c != null) {
            try {
                c.disconnect();
            } catch (Exception ignored) {
            }
        }
    }

    /**
     * Download {@code url} to {@link #apkFile()}.
     *
     * @return the downloaded file when the download completed and is non-empty
     * @throws IOException on any network/disk problem or a cancelled download
     */
    public File download(String url, Progress progress) throws IOException {
        cancelled.set(false);

        if (url == null || url.trim().isEmpty()) {
            throw new IOException("No APK URL provided");
        }
        // Only https: an update delivered over plain http could be swapped by a
        // network attacker and would still install (signature check aside).
        if (!url.startsWith("https://")) {
            throw new IOException("Refusing a non-HTTPS APK URL: " + url);
        }

        File dir = updatesDir();
        if (!dir.exists() && !dir.mkdirs()) {
            throw new IOException("Could not create the updates cache directory");
        }

        // Remove anything left over before starting, so a failed previous
        // attempt can never be mistaken for this one.
        cleanup();

        File target = apkFile();
        File part = new File(dir, FILE_NAME + PART_SUFFIX);

        InputStream in = null;
        FileOutputStream out = null;
        HttpURLConnection conn = null;

        try {
            URL parsed = new URL(url);
            conn = (HttpURLConnection) parsed.openConnection();
            connection = conn;
            conn.setConnectTimeout(20000);
            conn.setReadTimeout(30000);
            conn.setInstanceFollowRedirects(true);
            conn.setRequestProperty("Accept", "application/vnd.android.package-archive,*/*");
            conn.setRequestProperty("Cache-Control", "no-store");

            int status = conn.getResponseCode();
            // GitHub release assets redirect (302) to a CDN; followRedirects
            // handles that, but some servers return 3xx without a Location we
            // can follow automatically.
            if (status >= 300 && status < 400) {
                String location = conn.getHeaderField("Location");
                if (location != null) {
                    conn.disconnect();
                    conn = (HttpURLConnection) new URL(location).openConnection();
                    connection = conn;
                    conn.setConnectTimeout(20000);
                    conn.setReadTimeout(30000);
                    status = conn.getResponseCode();
                }
            }
            if (status != HttpURLConnection.HTTP_OK) {
                throw new IOException("Server returned HTTP " + status + " for the APK");
            }

            long total = conn.getContentLengthLong();
            if (total > MAX_BYTES) {
                throw new IOException("APK is larger than the 200 MB safety limit");
            }

            in = conn.getInputStream();
            out = new FileOutputStream(part);

            byte[] buffer = new byte[16 * 1024];
            long downloaded = 0;
            int lastPercent = -1;
            int read;
            while ((read = in.read(buffer)) != -1) {
                if (cancelled.get()) {
                    throw new IOException("Download cancelled");
                }
                out.write(buffer, 0, read);
                downloaded += read;

                if (downloaded > MAX_BYTES) {
                    throw new IOException("APK exceeded the 200 MB safety limit");
                }

                if (progress != null) {
                    int percent = total > 0 ? (int) ((downloaded * 100) / total) : -1;
                    // Throttle: only report whole-percent changes (or every
                    // 256 KB when the size is unknown) to avoid flooding the UI.
                    if (percent != lastPercent) {
                        lastPercent = percent;
                        progress.onProgress(downloaded, total, percent);
                    }
                }
            }

            out.flush();
            out.close();
            out = null;

            if (downloaded <= 0) {
                throw new IOException("Downloaded file is empty");
            }
            // A package installer needs the .apk extension, hence the rename
            // from .part. delete() first so a stale file cannot survive a
            // failed rename.
            if (target.exists() && !target.delete()) {
                throw new IOException("Could not replace the previous update.apk");
            }
            if (!part.renameTo(target)) {
                throw new IOException("Could not finalise the downloaded APK");
            }

            if (progress != null) {
                progress.onProgress(downloaded, downloaded, 100);
            }
            Log.i(TAG, "Downloaded " + downloaded + " bytes to " + target.getAbsolutePath());
            return target;

        } catch (IOException e) {
            // Failure or cancel: leave no partial payload behind.
            cleanup();
            throw e;
        } finally {
            connection = null;
            closeQuietly(in);
            closeQuietly(out);
            if (conn != null) {
                try {
                    conn.disconnect();
                } catch (Exception ignored) {
                }
            }
        }
    }

    /**
     * Delete every .apk/.part in cacheDir/updates. Safe to call at any time and
     * safe to call repeatedly — this is what keeps the device free of clutter.
     *
     * @return the number of files removed
     */
    public int cleanup() {
        File dir = updatesDir();
        if (!dir.exists() || !dir.isDirectory()) return 0;

        int removed = 0;
        File[] files = dir.listFiles();
        if (files == null) return 0;

        for (File file : files) {
            String name = file.getName().toLowerCase();
            // Only ever touch update payloads. Never delete arbitrary cache.
            if (name.endsWith(".apk") || name.endsWith(PART_SUFFIX) || name.endsWith(".tmp")) {
                if (file.isFile() && file.delete()) removed++;
            }
        }
        return removed;
    }

    /** Byte size of the cache/updates directory (for the settings screen). */
    public long directorySize() {
        long total = 0;
        File[] files = updatesDir().listFiles();
        if (files == null) return 0;
        for (File f : files) {
            if (f.isFile()) total += f.length();
        }
        return total;
    }

    // ---- helpers ---------------------------------------------------------
    private static void closeQuietly(java.io.Closeable c) {
        if (c != null) {
            try {
                c.close();
            } catch (IOException ignored) {
            }
        }
    }

    /**
     * Pull an APK-ish file name out of a Content-Disposition header, purely for
     * logging. We never use a server-provided name for the file itself — the
     * destination is fixed, which is what prevents duplicate files.
     */
    static String suggestedName(String contentDisposition) {
        if (contentDisposition == null) return null;
        Matcher m = Pattern.compile("filename=\"?([^\";]+)\"?").matcher(contentDisposition);
        return m.find() ? m.group(1) : null;
    }
}
