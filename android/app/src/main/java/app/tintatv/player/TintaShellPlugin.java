package app.tintatv.player;

import android.content.Context;
import android.content.SharedPreferences;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONException;
import org.json.JSONObject;

/**
 * Plugin local "TintaShell" (sin dependencias nuevas). Lo usa src/shell.ts.
 *
 * - getInfo() -> {mode, host}: cómo arrancó la app. "bundled" (todo dentro del APK), "remote" (web publicada) o
 *   "fallback" (hay web configurada pero no respondió: se usa la copia instalada y la web avisa al usuario).
 * - getDevice() / setDevice({value}): copia del registro del identificador de aparato en SharedPreferences privadas.
 *   La web publicada y la copia instalada son orígenes distintos (cada uno con su localStorage/IndexedDB); esta copia
 *   nativa es la misma para ambos, así el código de aparato no cambia según de dónde cargue la app. No es un secreto.
 * - retryRemote(): vuelve a intentar la web publicada (recrea la Activity; MainActivity vuelve a comprobarla).
 *
 * El estado del arranque (modo, host, forceLocal) vive en campos estáticos que escribe MainActivity antes de crear el
 * puente de Capacitor.
 */
@CapacitorPlugin(name = "TintaShell")
public class TintaShellPlugin extends Plugin {

    static final String MODE_BUNDLED = "bundled";
    static final String MODE_REMOTE = "remote";
    static final String MODE_FALLBACK = "fallback";

    private static final String PREFS = "tinta_shell";
    private static final String KEY_DEVICE = "device";
    private static final int MAX_DEVICE_CHARS = 1024;

    /** true tras un fallo de la web publicada: la siguiente creación de MainActivity arranca con la copia instalada. */
    static volatile boolean forceLocal = false;

    private static volatile String mode = MODE_BUNDLED;
    private static volatile String host = "";

    static void setMode(String newMode, String newHost) {
        mode = newMode;
        host = newHost == null ? "" : newHost;
    }

    static String getMode() {
        return mode;
    }

    @PluginMethod
    public void getInfo(PluginCall call) {
        JSObject r = new JSObject();
        r.put("mode", mode);
        r.put("host", host);
        call.resolve(r);
    }

    @PluginMethod
    public void getDevice(PluginCall call) {
        String v = prefs().getString(KEY_DEVICE, null);
        JSObject r = new JSObject();
        if (v != null) {
            r.put("value", v);
        }
        call.resolve(r);
    }

    @PluginMethod
    public void setDevice(PluginCall call) {
        String v = call.getString("value");
        if (v == null || v.length() > MAX_DEVICE_CHARS) {
            call.reject("Valor no válido.");
            return;
        }
        try {
            new JSONObject(v);
        } catch (JSONException e) {
            call.reject("Valor no válido.");
            return;
        }
        prefs().edit().putString(KEY_DEVICE, v).apply();
        call.resolve();
    }

    @PluginMethod
    public void retryRemote(PluginCall call) {
        if (!MODE_FALLBACK.equals(mode) || getActivity() == null) {
            call.resolve();
            return;
        }
        forceLocal = false;
        call.resolve();
        getActivity().runOnUiThread(new Runnable() {
            @Override
            public void run() {
                if (getActivity() != null) {
                    getActivity().recreate();
                }
            }
        });
    }

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }
}
