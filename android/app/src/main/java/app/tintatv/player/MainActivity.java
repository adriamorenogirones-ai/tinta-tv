package app.tintatv.player;

import android.app.UiModeManager;
import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.Toast;

import androidx.activity.OnBackPressedCallback;

import com.getcapacitor.BridgeActivity;
import com.getcapacitor.CapConfig;
import com.getcapacitor.PluginConfig;

import java.io.IOException;
import java.io.InputStream;
import java.util.HashMap;
import java.util.Map;

/**
 * Actividad principal. Hace tres cosas además de lo normal de Capacitor:
 *
 * 1) Botón Atrás (también el del mando de Fire TV): Capacitor 6 no trae el plugin App, así que se evalúa
 *    window.canalBack() en la página (src/nativeBack.ts, que llama a handleSystemBack()). Si devuelve true, la app lo ha
 *    consumido; si devuelve false, o la página no responde, se cierra la Activity. Funciona igual con la web publicada:
 *    evaluateJavascript no depende del origen de la página.
 *
 * 2) Web publicada con respaldo (solo si el APK se compiló con TINTA_WEB_URL; ver scripts/cap-config.mjs):
 *    - capacitor.config.json lleva server.url. Con server.url Capacitor NO sirve la copia empaquetada (WebViewLocalServer:
 *      isMainUrl exige server.url == null), así que el respaldo no se puede hacer desde la propia página: hay que decidir
 *      ANTES de crear el puente. chooseShell() consulta version.json con tope de 4 s (ShellProbe). Si responde, se
 *      arranca con la configuración normal (web publicada, con el puente inyectado en ese origen por Capacitor). Si no,
 *      se arranca con assets/local/capacitor.config.json (sin server.url): la copia instalada, como antes de esta función.
 *    - Si la web responde a la comprobación pero luego falla la carga de la página, TintaWebViewClient llama a
 *      fallbackToBundled(): se marca forceLocal y se recrea la Activity (una sola vez, sin bucles).
 *    - En respaldo, al volver a la app tras más de 60 s se reintenta la web; con la web publicada, tras más de 30 min en
 *      segundo plano se recarga la página sin caché (así las mejoras llegan aunque Fire TV no cierre la app).
 *
 * 3) Registro de los plugins locales (LanManager, TintaShell, TintaVod) ANTES de super.onCreate.
 *
 * Seguridad (ver SECURITY.md): el JavaScript que se evalúa es una constante, nunca se concatena nada externo.
 * El WebView no necesita leer file:// ni content:// (Capacitor sirve los recursos por interceptación de peticiones),
 * así que ese acceso se desactiva. La depuración remota del WebView solo se activa si la app es depurable (lo decide
 * Capacitor según FLAG_DEBUGGABLE); en una compilación release se fuerza a desactivada.
 * Con la web publicada, solo ese origen (server.url) recibe el puente: Bridge.launchIntent abre en el navegador externo
 * cualquier otro host, y no se usa server.allowNavigation.
 */
public class MainActivity extends BridgeActivity {

    private static final int PROBE_TIMEOUT_MS = 4000;
    private static final long FALLBACK_RETRY_AFTER_MS = 60L * 1000L;
    private static final long REMOTE_REFRESH_AFTER_MS = 30L * 60L * 1000L;
    private static final String LOCAL_CONFIG_DIR = "local";

    private String remoteOrigin = "";
    private String remoteStart = "/";
    private long stoppedAt = 0L;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        if (!isTv()) {
            // Este APK es solo para teles: load() no crea el puente y, al terminar aquí, la ventana no llega a mostrarse.
            super.onCreate(savedInstanceState);
            Toast.makeText(this, "Tinta TV solo funciona en Fire TV y Android TV", Toast.LENGTH_LONG).show();
            finish();
            return;
        }
        // Plugins locales: deben registrarse ANTES de super.onCreate (LanManager = gestión de listas desde el móvil,
        // TintaShell = modo de arranque e identificador de aparato compartido entre web publicada y copia instalada).
        registerPlugin(LanManagerPlugin.class);
        registerPlugin(TintaShellPlugin.class);
        registerPlugin(TintaVodPlugin.class);
        if (savedInstanceState == null) {
            // Arranque nuevo (no la recreación que provoca fallbackToBundled/retryRemote, que sí lleva estado guardado).
            TintaShellPlugin.forceLocal = false;
        }
        chooseShell();
        super.onCreate(savedInstanceState);
        hardenWebView();
        installRemoteClient();
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                final WebView webView = getBridge() != null ? getBridge().getWebView() : null;
                if (webView == null) {
                    finish();
                    return;
                }
                webView.evaluateJavascript(
                    "(function(){try{return !!(window.canalBack&&window.canalBack());}catch(e){return false;}})()",
                    value -> {
                        if (!"true".equals(value)) {
                            finish();
                        }
                    }
                );
            }
        });
    }

    @Override
    protected void load() {
        if (isTv()) {
            super.load();
        }
    }

    /** Fire TV, Android TV o Google TV. */
    private boolean isTv() {
        UiModeManager ui = (UiModeManager) getSystemService(Context.UI_MODE_SERVICE);
        if (ui != null && ui.getCurrentModeType() == Configuration.UI_MODE_TYPE_TELEVISION) {
            return true;
        }
        PackageManager pm = getPackageManager();
        return pm.hasSystemFeature("android.software.leanback")
            || pm.hasSystemFeature("android.hardware.type.television")
            || pm.hasSystemFeature("amazon.hardware.fire_tv");
    }

    /**
     * Decide ANTES de crear el puente si la app arranca con la web publicada o con la copia instalada, y fija `config`
     * (campo de BridgeActivity que usa load()). Sin server.url en la configuración: todo dentro del APK, nada cambia.
     */
    private void chooseShell() {
        CapConfig base = CapConfig.loadDefault(this);
        String origin = base.getServerUrl();
        if (origin == null || origin.trim().isEmpty()) {
            TintaShellPlugin.setMode(TintaShellPlugin.MODE_BUNDLED, "");
            config = base;
            return;
        }
        PluginConfig shellConfig = base.getPluginConfiguration("TintaShell");
        String start = shellConfig.getString("startPath", "/");
        if (start == null || !start.startsWith("/")) {
            start = "/";
        }
        if (!start.endsWith("/")) {
            start = start + "/";
        }
        remoteOrigin = origin;
        remoteStart = start;
        String host = Uri.parse(origin).getHost();

        boolean haveLocal = hasLocalConfig();
        boolean useRemote;
        if (!haveLocal) {
            // Sin assets/local no hay respaldo posible: se intenta la web igualmente.
            useRemote = true;
        } else if (TintaShellPlugin.forceLocal) {
            useRemote = false;
        } else {
            useRemote = ShellProbe.reachable(origin + start + "version.json", PROBE_TIMEOUT_MS);
        }
        if (useRemote) {
            TintaShellPlugin.setMode(TintaShellPlugin.MODE_REMOTE, host);
            config = base;
        } else {
            TintaShellPlugin.setMode(TintaShellPlugin.MODE_FALLBACK, host);
            config = CapConfig.loadFromAssets(this, LOCAL_CONFIG_DIR);
        }
    }

    private boolean hasLocalConfig() {
        try (InputStream in = getAssets().open(LOCAL_CONFIG_DIR + "/capacitor.config.json")) {
            return in != null;
        } catch (IOException e) {
            return false;
        }
    }

    /** Con la web publicada: cliente con vuelta a la copia instalada (si existe) y carga de la página sin caché. */
    private void installRemoteClient() {
        if (!TintaShellPlugin.MODE_REMOTE.equals(TintaShellPlugin.getMode()) || getBridge() == null) {
            return;
        }
        if (hasLocalConfig()) {
            getBridge().setWebViewClient(
                new TintaWebViewClient(getBridge(), this, Uri.parse(remoteOrigin).getHost(), remoteOrigin + remoteStart)
            );
        }
        // Capacitor ya ha pedido server.url (el origen, sin ruta). Se carga la ruta real y se obliga a revalidar la página
        // principal: los .js/.css llevan hash en el nombre, así que basta con que index.html sea siempre el último.
        loadRemote();
    }

    private void loadRemote() {
        if (getBridge() == null || getBridge().getWebView() == null) {
            return;
        }
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-cache");
        getBridge().getWebView().loadUrl(remoteOrigin + remoteStart, headers);
    }

    /** La llama TintaWebViewClient cuando la web publicada falla tras arrancar. Actúa una sola vez. */
    void fallbackToBundled() {
        if (TintaShellPlugin.forceLocal || isFinishing() || isDestroyed()) {
            return;
        }
        TintaShellPlugin.forceLocal = true;
        new Handler(Looper.getMainLooper()).post(new Runnable() {
            @Override
            public void run() {
                if (!isFinishing() && !isDestroyed()) {
                    recreate();
                }
            }
        });
    }

    @Override
    public void onStop() {
        super.onStop();
        stoppedAt = SystemClock.elapsedRealtime();
    }

    @Override
    public void onRestart() {
        super.onRestart();
        if (VodActivity.opened) {
            // Se vuelve de ver una película: la página sigue donde estaba, no se recarga.
            VodActivity.opened = false;
            return;
        }
        long away = SystemClock.elapsedRealtime() - stoppedAt;
        String mode = TintaShellPlugin.getMode();
        if (TintaShellPlugin.MODE_FALLBACK.equals(mode) && away > FALLBACK_RETRY_AFTER_MS) {
            TintaShellPlugin.forceLocal = false;
            new Handler(Looper.getMainLooper()).post(new Runnable() {
                @Override
                public void run() {
                    if (!isFinishing() && !isDestroyed()) {
                        recreate();
                    }
                }
            });
        } else if (TintaShellPlugin.MODE_REMOTE.equals(mode) && away > REMOTE_REFRESH_AFTER_MS) {
            loadRemote();
        }
    }

    private void hardenWebView() {
        final boolean debuggable = (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        if (!debuggable) {
            WebView.setWebContentsDebuggingEnabled(false);
        }
        final WebView webView = getBridge() != null ? getBridge().getWebView() : null;
        if (webView == null) {
            return;
        }
        final WebSettings settings = webView.getSettings();
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
        settings.setSaveFormData(false);
    }
}
