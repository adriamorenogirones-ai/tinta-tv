package app.tintatv.player;

import android.net.Uri;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;

import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebViewClient;

/**
 * WebViewClient de Capacitor + vuelta a la copia instalada si la web publicada falla DESPUÉS de haber pasado la
 * comprobación de arranque (ShellProbe): error de red o respuesta HTTP >= 400 en la carga de la página principal.
 *
 * Solo se instala en modo "remote" y solo si existe la copia de respaldo (assets/local). Todo lo demás (interceptación
 * de peticiones, inyección del puente, reinicio de llamadas) lo sigue haciendo BridgeWebViewClient.
 *
 * Sin bucles: MainActivity.fallbackToBundled() solo actúa una vez (forceLocal) y en modo "fallback" este cliente ya no
 * se instala.
 */
class TintaWebViewClient extends BridgeWebViewClient {
    private final MainActivity activity;
    private final String host;
    private final String startUrl;

    TintaWebViewClient(Bridge bridge, MainActivity activity, String host, String startUrl) {
        super(bridge);
        this.activity = activity;
        this.host = host;
        this.startUrl = startUrl;
    }

    /** Logos http:// de la lista: ver LogoProxy. Se llama fuera del hilo principal, así que puede descargar. */
    @Override
    public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        Uri u = request.getUrl();
        if (u != null && LogoProxy.PATH.equals(u.getPath()) && host.equalsIgnoreCase(u.getHost()) && "GET".equals(request.getMethod())) {
            return LogoProxy.load(activity.getApplicationContext(), u.getQueryParameter("u"));
        }
        return super.shouldInterceptRequest(view, request);
    }

    /**
     * Firma antigua: en Android 6+ solo se invoca para el marco principal (la implementación por defecto del método nuevo
     * la llama, y BridgeWebViewClient llama a super); en Android 5.1 (Fire OS 5) se invoca también para subrecursos, de ahí la
     * comprobación de que la URL fallida es la de la app (startUrl o debajo).
     */
    @Override
    @SuppressWarnings("deprecation")
    public void onReceivedError(WebView view, int errorCode, String description, String failingUrl) {
        super.onReceivedError(view, errorCode, description, failingUrl);
        // Solo cuenta la página de la app (startUrl o debajo). La petición inicial de Capacitor al origen sin ruta, que
        // MainActivity sustituye enseguida por startUrl, no debe provocar la vuelta a la copia instalada.
        if (failingUrl != null && failingUrl.startsWith(startUrl) && host.equalsIgnoreCase(Uri.parse(failingUrl).getHost())) {
            activity.fallbackToBundled();
        }
    }

    @Override
    public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse errorResponse) {
        super.onReceivedHttpError(view, request, errorResponse);
        if (request != null && request.isForMainFrame() && errorResponse != null && errorResponse.getStatusCode() >= 400) {
            Uri u = request.getUrl();
            if (u != null && u.toString().startsWith(startUrl) && host.equalsIgnoreCase(u.getHost())) {
                activity.fallbackToBundled();
            }
        }
    }
}
