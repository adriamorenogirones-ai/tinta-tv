package app.tintatv.player;

import android.app.Activity;
import android.content.Context;
import android.graphics.Typeface;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.AttributeSet;
import android.view.KeyEvent;
import android.view.LayoutInflater;
import android.view.View;
import android.view.WindowManager;
import android.widget.ImageButton;
import android.widget.TextView;
import android.widget.Toast;

import androidx.annotation.NonNull;
import androidx.annotation.OptIn;
import androidx.core.content.res.ResourcesCompat;
import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MediaMetadata;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.exoplayer.DefaultLoadControl;
import androidx.media3.exoplayer.DefaultRenderersFactory;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.ui.PlayerView;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * Reproductor de películas y series. El WebView de Fire TV no abre MKV ni sonido Dolby (AC3/E-AC3), que es lo habitual en
 * estos archivos; ExoPlayer usa los decodificadores del aparato. Lo abre TintaVodPlugin.
 *
 * - La lista llega por el campo estático `pending`: las direcciones llevan credenciales y no deben viajar en un Intent.
 * - El avance se guarda cada 10 s en SharedPreferences, por si Android cierra la app a media película.
 * - Al salir de la pantalla (Inicio del mando) se cierra: la cuenta suele permitir una sola conexión.
 */
@OptIn(markerClass = UnstableApi.class)
public class VodActivity extends Activity {

    static final class Item {
        final String id;
        final String url;
        final String title;

        Item(String id, String url, String title) {
            this.id = id;
            this.url = url;
            this.title = title;
        }
    }

    static volatile List<Item> pending = null;
    static volatile int pendingIndex = 0;
    static volatile long pendingPosition = 0L;
    /** true mientras se ve una película: al volver, MainActivity no debe recargar la página. */
    static volatile boolean opened = false;
    /** Mensaje del último fallo ('' = ninguno). */
    static volatile String lastError = "";

    static final String PREFS = "tinta_vod";
    static final String KEY_PROGRESS = "progress";
    private static final long SAVE_MS = 10000L;
    private static final int MAX_RETRIES = 4;
    private static final int BUFFER_BYTES = 48 * 1024 * 1024;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final JSONObject progress = new JSONObject();
    private List<Item> items = new ArrayList<>();
    private ExoPlayer player;
    private PlayerView view;
    private TextView title;
    private int retries = 0;

    private final Runnable saver = new Runnable() {
        @Override
        public void run() {
            save();
            handler.postDelayed(this, SAVE_MS);
        }
    };

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        List<Item> list = pending;
        pending = null;
        if (list == null || list.isEmpty()) {
            finish();
            return;
        }
        items = list;
        lastError = "";
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        getWindow().getDecorView().setSystemUiVisibility(
            View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
        );
        buildView();
        buildPlayer();
    }

    private void buildView() {
        // Android 7 no entiende una letra propia en el XML: se pone al crear cada texto, también en los menús.
        Typeface font = ResourcesCompat.getFont(this, R.font.figtree_medium);
        getLayoutInflater().setFactory2(new LayoutInflater.Factory2() {
            @Override
            public View onCreateView(View parent, @NonNull String name, @NonNull Context ctx, @NonNull AttributeSet attrs) {
                return onCreateView(name, ctx, attrs);
            }

            @Override
            public View onCreateView(@NonNull String name, @NonNull Context ctx, @NonNull AttributeSet attrs) {
                if (!"TextView".equals(name)) {
                    return null;
                }
                TextView t = new TextView(ctx, attrs);
                t.setTypeface(font);
                return t;
            }
        });
        setContentView(R.layout.vod_player);
        view = findViewById(R.id.vod_view);
        view.setShowBuffering(PlayerView.SHOW_BUFFERING_WHEN_PLAYING);
        view.setShowSubtitleButton(true);
        view.setShowPreviousButton(items.size() > 1);
        view.setShowNextButton(items.size() > 1);
        view.setControllerAnimationEnabled(false);
        view.setControllerShowTimeoutMs(4000);
        view.setControllerAutoShow(true);
        title = view.findViewById(R.id.vod_title);
        view.findViewById(R.id.vod_back).setOnClickListener(v -> player.seekBack());
        view.findViewById(R.id.vod_fwd).setOnClickListener(v -> player.seekForward());
        Typeface bold = ResourcesCompat.getFont(this, R.font.figtree_semibold);
        TextView tip = view.findViewById(R.id.vod_tip);
        for (TextView t : new TextView[] {title, tip, view.findViewById(R.id.vod_clock)}) {
            t.setTypeface(bold);
        }
        view.getViewTreeObserver().addOnGlobalFocusChangeListener((old, now) -> paintTip(tip, now));
    }

    /** Nombre del botón enfocado, centrado encima de él. Pausa no lo necesita. */
    private void paintTip(TextView tip, View on) {
        boolean show = on instanceof ImageButton && on.getId() != androidx.media3.ui.R.id.exo_play_pause && on.getContentDescription() != null;
        tip.setVisibility(show ? View.VISIBLE : View.INVISIBLE);
        if (show) {
            tip.setText(on.getContentDescription());
            tip.measure(View.MeasureSpec.UNSPECIFIED, View.MeasureSpec.UNSPECIFIED);
            int[] at = new int[2];
            on.getLocationInWindow(at);
            tip.setTranslationX(at[0] + (on.getWidth() - tip.getMeasuredWidth()) / 2f);
        }
    }

    private void buildPlayer() {
        DefaultHttpDataSource.Factory http = new DefaultHttpDataSource.Factory()
            .setAllowCrossProtocolRedirects(true)
            .setConnectTimeoutMs(15000)
            .setReadTimeoutMs(20000);
        DefaultLoadControl load = new DefaultLoadControl.Builder()
            .setBufferDurationsMs(20000, 90000, 2000, 4000)
            .setTargetBufferBytes(BUFFER_BYTES)
            .setPrioritizeTimeOverSizeThresholds(false)
            .build();
        player = new ExoPlayer.Builder(this, new DefaultRenderersFactory(this).setEnableDecoderFallback(true))
            .setMediaSourceFactory(new DefaultMediaSourceFactory(this).setDataSourceFactory(http))
            .setLoadControl(load)
            .setSeekBackIncrementMs(10000)
            .setSeekForwardIncrementMs(30000)
            .setAudioAttributes(new AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MOVIE).build(), true)
            .build();
        // Audio en español si lo hay; de los subtítulos, solo los forzados salen solos (el resto, con su botón).
        player.setTrackSelectionParameters(
            player.getTrackSelectionParameters().buildUpon()
                .setPreferredAudioLanguage("es")
                .setPreferredTextLanguage("es")
                .setIgnoredTextSelectionFlags(C.SELECTION_FLAG_DEFAULT)
                .build()
        );
        player.addListener(new Player.Listener() {
            @Override
            public void onMediaItemTransition(MediaItem item, int reason) {
                retries = 0;
                paintTitle();
                if (reason == Player.MEDIA_ITEM_TRANSITION_REASON_AUTO) {
                    int prev = player.getCurrentMediaItemIndex() - 1;
                    if (prev >= 0) {
                        put(items.get(prev).id, 1L, 1L);
                    }
                }
            }

            @Override
            public void onPlaybackStateChanged(int s) {
                if (s == Player.STATE_READY) {
                    retries = 0;
                } else if (s == Player.STATE_ENDED) {
                    save();
                    finish();
                }
            }

            @Override
            public void onPlayerError(@NonNull PlaybackException e) {
                fail(e);
            }
        });
        List<MediaItem> media = new ArrayList<>(items.size());
        for (Item it : items) {
            media.add(new MediaItem.Builder().setUri(it.url).setMediaMetadata(new MediaMetadata.Builder().setTitle(it.title).build()).build());
        }
        int index = Math.max(0, Math.min(pendingIndex, items.size() - 1));
        player.setMediaItems(media, index, Math.max(0L, pendingPosition));
        view.setPlayer(player);
        paintTitle();
        player.setPlayWhenReady(true);
        player.prepare();
        handler.postDelayed(saver, SAVE_MS);
    }

    private void paintTitle() {
        if (player != null) {
            title.setText(items.get(player.getCurrentMediaItemIndex()).title);
        }
    }

    /** Cortes de red: se reintenta en el mismo punto. Lo demás (archivo roto, formato que el aparato no admite) se explica. */
    private void fail(PlaybackException e) {
        int c = e.errorCode;
        boolean network = c >= 2000 && c < 3000 && c != PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS && c != PlaybackException.ERROR_CODE_IO_FILE_NOT_FOUND;
        boolean busy = c == PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS;
        if ((network || busy) && retries < MAX_RETRIES) {
            retries++;
            handler.postDelayed(() -> {
                if (player != null) {
                    player.prepare();
                }
            }, 1500L * retries);
            return;
        }
        if (network) {
            lastError = "Se ha perdido la conexión con el servidor.";
        } else if (busy) {
            lastError = "El servidor no entrega este título ahora. Puede que otro aparato esté usando la cuenta.";
        } else if (c >= 4000 && c < 6000) {
            lastError = "Este aparato no puede con el formato de este título.";
        } else {
            lastError = "El archivo de este título está dañado o no está disponible.";
        }
        Toast.makeText(this, lastError, Toast.LENGTH_LONG).show();
        finish();
    }

    private void put(String id, long pos, long dur) {
        try {
            progress.put(id, new JSONArray().put(pos).put(dur));
        } catch (JSONException e) {
            // Números y texto: no ocurre.
        }
    }

    private void save() {
        if (player == null) {
            return;
        }
        long dur = player.getDuration();
        long pos = player.getCurrentPosition();
        if (dur != C.TIME_UNSET && dur > 0 && pos > 0) {
            put(items.get(player.getCurrentMediaItemIndex()).id, pos, dur);
        }
        getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY_PROGRESS, progress.toString()).apply();
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent ev) {
        if (view == null || player == null) {
            return super.dispatchKeyEvent(ev);
        }
        int k = ev.getKeyCode();
        boolean down = ev.getAction() == KeyEvent.ACTION_DOWN;
        if (k == KeyEvent.KEYCODE_BACK) {
            // Primero se quitan los controles; con la imagen limpia, Atrás sale.
            if (view.isControllerFullyVisible() && player.isPlaying()) {
                if (ev.getAction() == KeyEvent.ACTION_UP) {
                    view.hideController();
                }
                return true;
            }
            return super.dispatchKeyEvent(ev);
        }
        if (!view.isControllerFullyVisible() && (k == KeyEvent.KEYCODE_DPAD_LEFT || k == KeyEvent.KEYCODE_DPAD_RIGHT)) {
            if (down) {
                if (k == KeyEvent.KEYCODE_DPAD_LEFT) {
                    player.seekBack();
                } else {
                    player.seekForward();
                }
                view.showController();
            }
            return true;
        }
        return view.dispatchKeyEvent(ev) || super.dispatchKeyEvent(ev);
    }

    @Override
    protected void onStop() {
        super.onStop();
        release();
        if (!isFinishing()) {
            finish();
        }
    }

    @Override
    protected void onDestroy() {
        release();
        super.onDestroy();
    }

    private void release() {
        handler.removeCallbacksAndMessages(null);
        if (player != null) {
            save();
            view.setPlayer(null);
            player.release();
            player = null;
        }
    }

    @Override
    public void finish() {
        // El resultado se lee de las preferencias al volver: tiene que estar guardado antes de que MainActivity continúe.
        save();
        super.finish();
    }
}
