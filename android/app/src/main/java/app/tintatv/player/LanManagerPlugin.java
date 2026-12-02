package app.tintatv.player;

import android.webkit.WebView;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.WebViewListener;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

import java.io.IOException;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Plugin Capacitor local (sin dependencias nuevas) que enciende y apaga el servidor de gestión de listas en la red
 * local (LanServer). La parte web lo maneja desde src/lanManager.ts.
 *
 * Métodos:  start() -> {session, ip, port, url, pin, ttlMs} · stop() · respond({id, status, body}) -> {ok}
 * Eventos:  "request" {id, action, ip, payload}  (petición validada del móvil; hay que contestar con respond)
 *           "pin" {session, pin, lockSeconds}    (nuevo PIN tras 5 intentos fallidos)
 *           "stopped" {session, reason}          (se apagó solo: timeout, error, background o reload)
 *
 * El servidor nunca arranca solo: solo start(). Se apaga con stop(), a los 10 minutos, al recargar la página web,
 * al pasar la app a segundo plano y al destruirse la actividad.
 */
@CapacitorPlugin(name = "LanManager")
public class LanManagerPlugin extends Plugin implements LanServer.Listener {

    private static final AtomicInteger SESSIONS = new AtomicInteger(0);

    private final Object guard = new Object();
    private LanServer server;
    private int session = 0;

    @Override
    public void load() {
        // Si la página web se recarga, quien llevaba la interfaz ya no existe: se apaga el servidor.
        getBridge().addWebViewListener(new WebViewListener() {
            @Override
            public void onPageStarted(WebView webView) {
                stopAsync("reload");
            }
        });
    }

    @PluginMethod
    public void start(PluginCall call) {
        LanServer old;
        synchronized (guard) {
            old = server;
            server = null;
        }
        if (old != null) old.stop("restart", false);
        LanServer s = new LanServer(getContext().getAssets(), this);
        LanServer.Info info;
        try {
            info = s.start();
        } catch (IOException e) {
            String m = e.getMessage();
            if ("no-network".equals(m)) {
                call.reject("No hay una red local (wifi o Ethernet) a la que conectar el móvil.", "no-network");
            } else if ("no-port".equals(m)) {
                call.reject("Los puertos 8090 a 8099 están ocupados.", "no-port");
            } else {
                call.reject("No se pudo iniciar el servidor.", "failed");
            }
            return;
        }
        int mine;
        synchronized (guard) {
            server = s;
            mine = SESSIONS.incrementAndGet();
            session = mine;
        }
        JSObject r = new JSObject();
        r.put("session", mine);
        r.put("ip", info.ip);
        r.put("port", info.port);
        r.put("url", info.url);
        r.put("pin", info.pin);
        r.put("ttlMs", info.ttlMs);
        call.resolve(r);
    }

    @PluginMethod
    public void stop(PluginCall call) {
        LanServer s;
        synchronized (guard) {
            s = server;
            server = null;
        }
        if (s != null) s.stop("user", false);
        call.resolve();
    }

    @PluginMethod
    public void respond(PluginCall call) {
        String id = call.getString("id");
        Integer status = call.getInt("status", 500);
        String body = call.getString("body");
        LanServer s;
        synchronized (guard) {
            s = server;
        }
        boolean ok = s != null && id != null && body != null && s.respond(id, status == null ? 500 : status.intValue(), body);
        JSObject r = new JSObject();
        r.put("ok", ok);
        call.resolve(r);
    }

    /* ───────────────────────── LanServer.Listener (hilos de conexión) ───────────────────────── */

    @Override
    public void onRequest(String id, String action, String ip, JSONObject payload) {
        final JSObject data = new JSObject();
        data.put("id", id);
        data.put("action", action);
        data.put("ip", ip);
        data.put("payload", payload);
        emit("request", data);
    }

    @Override
    public void onPin(String pin, int lockSeconds) {
        final JSObject data = new JSObject();
        data.put("session", currentSession());
        data.put("pin", pin);
        data.put("lockSeconds", lockSeconds);
        emit("pin", data);
    }

    @Override
    public void onStopped(String reason) {
        final JSObject data = new JSObject();
        data.put("session", currentSession());
        data.put("reason", reason);
        emit("stopped", data);
    }

    private int currentSession() {
        synchronized (guard) {
            return session;
        }
    }

    private void emit(final String event, final JSObject data) {
        if (getBridge() == null) return;
        getBridge().executeOnMainThread(new Runnable() {
            @Override
            public void run() {
                notifyListeners(event, data);
            }
        });
    }

    /** Apaga en un hilo aparte: se invoca desde el hilo principal y cerrar sockets no debe hacerse ahí. */
    private void stopAsync(final String reason) {
        final LanServer s;
        synchronized (guard) {
            s = server;
            server = null;
        }
        if (s == null) return;
        Thread t = new Thread(new Runnable() {
            @Override
            public void run() {
                s.stop(reason, true);
            }
        }, "canal-lan-stop");
        t.setDaemon(true);
        t.start();
    }

    @Override
    protected void handleOnStop() {
        stopAsync("background");
    }

    @Override
    protected void handleOnDestroy() {
        stopAsync("destroy");
    }
}
