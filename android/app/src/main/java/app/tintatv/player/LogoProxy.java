package app.tintatv.player;

import android.content.Context;
import android.webkit.WebResourceResponse;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.math.BigInteger;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.Collections;

/**
 * Logos de canal servidos por http:// dentro de la web publicada (https://). El WebView bloquea esas imágenes por contenido
 * mixto aunque la app lo permita para el resto, y los proveedores no tienen https. La página pide
 * /__tinta_logo?u=<url> a su propio origen; TintaWebViewClient lo intercepta y aquí se descarga y se guarda 30 días.
 *
 * Solo http://, solo respuestas image/*, con tope de tamaño y de número de archivos. No reenvía cookies ni cabeceras.
 * Nunca llama a aparatos de la red de casa (router, cámaras...): una lista maliciosa podría poner su dirección como logo, o
 * una redirección hacia ella. Por eso las redirecciones se siguen a mano, comprobando cada salto.
 */
final class LogoProxy {
    static final String PATH = "/__tinta_logo";
    private static final int MAX_BYTES = 1024 * 1024;
    private static final int MAX_REDIRECTS = 3;
    private static final int MAX_FILES = 3000;
    private static final long MAX_AGE_MS = 30L * 24 * 3600 * 1000;
    private static boolean pruned = false;

    private LogoProxy() {}

    static WebResourceResponse load(Context ctx, String url) {
        try {
            if (url == null || url.length() > 2048 || !url.toLowerCase(java.util.Locale.ROOT).startsWith("http://")) return missing();
            File dir = new File(ctx.getCacheDir(), "logos");
            if (!dir.isDirectory() && !dir.mkdirs()) return missing();
            prune(dir);
            File f = new File(dir, name(url));
            if (f.isFile() && System.currentTimeMillis() - f.lastModified() < MAX_AGE_MS) return image(new FileInputStream(f));
            byte[] data = download(url);
            if (data == null) return f.isFile() ? image(new FileInputStream(f)) : missing();
            File tmp = File.createTempFile("logo", ".tmp", dir);
            try (FileOutputStream out = new FileOutputStream(tmp)) {
                out.write(data);
            }
            if (!tmp.renameTo(f)) tmp.delete();
            return image(new ByteArrayInputStream(data));
        } catch (Exception e) {
            return missing();
        }
    }

    private static byte[] download(String url) {
        HttpURLConnection c = null;
        try {
            URL target = new URL(url);
            int code = 0;
            for (int hop = 0; hop <= MAX_REDIRECTS; hop++) {
                if (!isPublicHttp(target)) return null;
                c = (HttpURLConnection) target.openConnection();
                c.setInstanceFollowRedirects(false);
                c.setConnectTimeout(4000);
                c.setReadTimeout(5000);
                c.setRequestProperty("Accept", "image/*");
                code = c.getResponseCode();
                if (code != 301 && code != 302 && code != 303 && code != 307 && code != 308) break;
                String next = c.getHeaderField("Location");
                c.disconnect();
                if (next == null) return null;
                target = new URL(target, next);
            }
            if (code != 200) return null;
            String type = c.getContentType();
            if (type == null || !type.toLowerCase(java.util.Locale.ROOT).startsWith("image/")) return null;
            try (InputStream in = c.getInputStream()) {
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buf = new byte[8192];
                int n;
                while ((n = in.read(buf)) > 0) {
                    out.write(buf, 0, n);
                    if (out.size() > MAX_BYTES) return null;
                }
                return out.size() > 0 ? out.toByteArray() : null;
            }
        } catch (IOException e) {
            return null;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    /** http o https hacia una dirección de internet; ninguna de las IP del nombre puede ser local o privada. */
    static boolean isPublicHttp(URL u) throws IOException {
        if (!"http".equals(u.getProtocol()) && !"https".equals(u.getProtocol())) return false;
        for (InetAddress a : InetAddress.getAllByName(u.getHost())) {
            if (a.isAnyLocalAddress() || a.isMulticastAddress() || LanServer.isLocalClient(a)) return false;
        }
        return true;
    }

    private static String name(String url) throws Exception {
        byte[] h = MessageDigest.getInstance("SHA-1").digest(url.getBytes("UTF-8"));
        return new BigInteger(1, h).toString(16);
    }

    /** Una vez por arranque: si hay demasiados archivos, borra la mitad más antigua. */
    private static synchronized void prune(File dir) {
        if (pruned) return;
        pruned = true;
        File[] all = dir.listFiles();
        if (all == null || all.length <= MAX_FILES) return;
        Arrays.sort(all, (a, b) -> Long.compare(a.lastModified(), b.lastModified()));
        for (int i = 0; i < all.length / 2; i++) all[i].delete();
    }

    /** El WebView reconoce el formato real (PNG, JPEG, WebP) por el contenido. */
    private static WebResourceResponse image(InputStream in) {
        return new WebResourceResponse("image/png", null, 200, "OK", Collections.singletonMap("Cache-Control", "max-age=604800"), in);
    }

    private static WebResourceResponse missing() {
        return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", Collections.<String, String>emptyMap(), new ByteArrayInputStream(new byte[0]));
    }
}
