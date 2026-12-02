package app.tintatv.player;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Comprobación rápida de que la web publicada de Tinta TV responde (solo se usa si el APK se compiló con TINTA_WEB_URL).
 *
 * Pide https://HOST/RUTA/version.json (lo genera `npm run build`, ver vite.config.ts) y exige: https, HTTP 200 sin
 * redirecciones (una redirección a otro host haría que Capacitor abriera el navegador externo) y un cuerpo breve con
 * "app":"tinta-tv". Así una página de error con 200 de un hosting caído no cuenta como "web viva".
 *
 * Se ejecuta en un hilo aparte con un tope duro: quien llama espera como mucho `timeoutMs` (4 s) aunque la red cuelgue.
 */
final class ShellProbe {
    private static final int MAX_BODY_BYTES = 2048;

    private ShellProbe() {}

    static boolean reachable(final String versionUrl, final int timeoutMs) {
        if (versionUrl == null || !versionUrl.startsWith("https://")) {
            return false;
        }
        final AtomicBoolean ok = new AtomicBoolean(false);
        Thread t = new Thread(new Runnable() {
            @Override
            public void run() {
                ok.set(fetch(versionUrl, timeoutMs));
            }
        }, "tinta-probe");
        t.setDaemon(true);
        t.start();
        try {
            t.join(timeoutMs);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return false;
        }
        // Si el hilo sigue vivo, ok todavía es false: se da por caída y el hilo muere solo al vencer sus tiempos de espera.
        return ok.get();
    }

    /** true si el cuerpo es el version.json de Tinta TV. Visible en el paquete para poder probarla. */
    static boolean isTintaVersion(String body) {
        if (body == null) {
            return false;
        }
        return body.replaceAll("\\s", "").contains("\"app\":\"tinta-tv\"");
    }

    private static boolean fetch(String url, int timeoutMs) {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(url).openConnection();
            c.setInstanceFollowRedirects(false);
            c.setUseCaches(false);
            c.setConnectTimeout(timeoutMs);
            c.setReadTimeout(timeoutMs);
            c.setRequestMethod("GET");
            c.setRequestProperty("Accept", "application/json");
            c.setRequestProperty("Cache-Control", "no-cache");
            if (c.getResponseCode() != 200) {
                return false;
            }
            return isTintaVersion(readLimited(c.getInputStream()));
        } catch (IOException | RuntimeException e) {
            return false;
        } finally {
            if (c != null) {
                c.disconnect();
            }
        }
    }

    private static String readLimited(InputStream in) throws IOException {
        try {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[512];
            int n;
            while (out.size() < MAX_BODY_BYTES && (n = in.read(buf)) != -1) {
                out.write(buf, 0, n);
            }
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        } finally {
            in.close();
        }
    }
}
