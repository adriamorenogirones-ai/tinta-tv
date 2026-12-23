package app.tintatv.player;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * Plugin local "TintaVod" (lo usa src/vodPlay.ts): abre VodActivity y devuelve hasta dónde se ha visto cada título.
 *
 * - play({items:[{id,url,title}], index, positionMs}) -> {progress:{id:[pos,dur]}, error}
 * - takeProgress() -> {progress}: lo que quedó guardado si Android cerró la app a media película. Lo borra al leerlo.
 */
@CapacitorPlugin(name = "TintaVod")
public class TintaVodPlugin extends Plugin {

    private static final int MAX_ITEMS = 2000;

    @PluginMethod
    public void play(PluginCall call) {
        JSArray raw = call.getArray("items");
        List<VodActivity.Item> items = new ArrayList<>();
        try {
            for (int i = 0; raw != null && i < raw.length() && i < MAX_ITEMS; i++) {
                JSONObject o = raw.getJSONObject(i);
                String url = o.getString("url");
                if (!url.startsWith("http://") && !url.startsWith("https://")) {
                    call.reject("Dirección no válida.");
                    return;
                }
                items.add(new VodActivity.Item(o.getString("id"), url, o.optString("title", "")));
            }
        } catch (JSONException e) {
            call.reject("Datos no válidos.");
            return;
        }
        if (items.isEmpty() || getActivity() == null) {
            call.reject("No hay nada que reproducir.");
            return;
        }
        prefs().edit().remove(VodActivity.KEY_PROGRESS).apply();
        VodActivity.pending = items;
        VodActivity.pendingIndex = call.getInt("index", 0);
        VodActivity.pendingPosition = call.getData().optLong("positionMs", 0L);
        VodActivity.opened = true;
        startActivityForResult(call, new Intent(getActivity(), VodActivity.class), "onVodClosed");
    }

    @ActivityCallback
    private void onVodClosed(PluginCall call, ActivityResult result) {
        if (call == null) {
            return;
        }
        JSObject r = take();
        r.put("error", VodActivity.lastError);
        call.resolve(r);
    }

    @PluginMethod
    public void takeProgress(PluginCall call) {
        call.resolve(take());
    }

    private JSObject take() {
        String s = prefs().getString(VodActivity.KEY_PROGRESS, null);
        prefs().edit().remove(VodActivity.KEY_PROGRESS).apply();
        JSObject r = new JSObject();
        try {
            r.put("progress", s == null ? new JSONObject() : new JSONObject(s));
        } catch (JSONException e) {
            r.put("progress", new JSONObject());
        }
        return r;
    }

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(VodActivity.PREFS, Context.MODE_PRIVATE);
    }
}
