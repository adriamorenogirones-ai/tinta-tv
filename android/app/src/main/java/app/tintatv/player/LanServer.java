package app.tintatv.player;

import android.content.res.AssetManager;
import android.os.SystemClock;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.BindException;
import java.net.Inet4Address;
import java.net.Inet6Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketException;
import java.net.SocketTimeoutException;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.HashMap;
import java.util.Iterator;
import java.util.LinkedHashSet;
import java.util.LinkedList;
import java.util.Enumeration;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;

/**
 * Servidor HTTP mínimo (java.net.ServerSocket, sin dependencias) para gestionar las listas de Tinta TV desde el móvil
 * en la red local. Solo existe mientras el usuario lo activa en la tele; ver SECURITY.md (apartado U7).
 *
 * Qué hace y qué no:
 *  - Escucha SOLO en la IP privada del aparato (no en 0.0.0.0), puertos 8090-8099, y se apaga a los 10 minutos.
 *  - Rechaza (cierra sin contestar) cualquier cliente que no sea de red local: privada, enlace local o loopback.
 *  - Sirve tres ficheros estáticos de assets/lan (página, script y estilos) y una API JSON con PIN de 6 dígitos.
 *  - No interpreta nada de la lista: reenvía a la parte web las peticiones ya validadas y espera su respuesta.
 *  - Sin HTTPS: el PIN y las credenciales Xtream que se escriban en el móvil viajan en claro por la wifi.
 *
 * Compatibilidad: minSdk 22. Solo se usan java.net, java.util.concurrent, org.json y android.os.SystemClock;
 * nada de java.util.stream ni de APIs posteriores a la 22.
 */
final class LanServer {

    interface Listener {
        /** Petición validada del móvil. Se llama desde un hilo de conexión; hay que contestar con respond(). */
        void onRequest(String id, String action, String ip, JSONObject payload);

        /** El PIN ha cambiado porque hubo demasiados intentos fallidos. lockSeconds = segundos de bloqueo. */
        void onPin(String pin, int lockSeconds);

        /** El servidor se ha detenido por sí mismo (tiempo agotado o error). */
        void onStopped(String reason);
    }

    static final class Info {
        final String ip;
        final int port;
        final String url;
        final String pin;
        final long ttlMs;

        Info(String ip, int port, String pin, long ttlMs) {
            this.ip = ip;
            this.port = port;
            this.url = "http://" + ip + ":" + port;
            this.pin = pin;
            this.ttlMs = ttlMs;
        }
    }

    /** Error HTTP controlado: se contesta con su código y un mensaje JSON. */
    private static final class HttpError extends Exception {
        private static final long serialVersionUID = 1L;
        final int status;
        final String extraHeader;

        HttpError(int status, String message) {
            this(status, message, null);
        }

        HttpError(int status, String message, String extraHeader) {
            super(message);
            this.status = status;
            this.extraHeader = extraHeader;
        }
    }

    private static final class BadInput extends Exception {
        private static final long serialVersionUID = 1L;
    }

    private static final class Request {
        String method;
        String path;
        final Map<String, String> headers = new HashMap<String, String>();
        byte[] body = new byte[0];
        long deadline;
    }

    private static final class IpState {
        int fails = 0;
        long lockedUntil = 0L;
        long lastSeen = 0L;
    }

    private static final class Pending {
        final CountDownLatch latch = new CountDownLatch(1);
        volatile int status = 503;
        volatile String body = "{\"ok\":false,\"error\":\"La gestión se ha detenido.\"}";
    }

    static final int PORT_MIN = 8090;
    static final int PORT_MAX = 8099;
    static final long TTL_MS = 10L * 60L * 1000L;

    private static final int MAX_CONNECTIONS = 8;
    private static final int MAX_HEADER_BYTES = 8192;
    private static final int MAX_HEADERS = 40;
    private static final int MAX_BODY_BYTES = 16 * 1024;
    private static final int MAX_ASSET_BYTES = 512 * 1024;
    private static final int READ_TIMEOUT_MS = 8000;
    private static final long REQUEST_DEADLINE_MS = 15000L;
    private static final long MAX_CONNECTION_MS = 180000L;
    /** Espera máxima de un cambio (add/rename/credentials/delete): incluye el diálogo de confirmación en la tele. */
    private static final long WAIT_APP_MS = 120000L;
    /** Espera máxima de una lectura (GET /api/lists): la web responde al instante o no responde; no ocupa un hilo 2 minutos. */
    private static final long WAIT_READ_MS = 10000L;
    /** PIN fallidos por IP antes de bloquear esa IP (y solo esa) durante LOCK_MS. */
    private static final int MAX_FAILS = 5;
    private static final long LOCK_MS = 60000L;
    /** Tope global alto: GLOBAL_MAX_FAILS fallos (de cualquier IP) en GLOBAL_WINDOW_MS rotan el PIN y avisan en la tele. */
    private static final int GLOBAL_MAX_FAILS = 30;
    private static final long GLOBAL_WINDOW_MS = 10L * 60L * 1000L;
    /** IPs distintas con contador a la vez (la red local es pequeña; evita crecer sin límite). */
    private static final int MAX_TRACKED_IPS = 64;
    private static final int MAX_SESSIONS = 4;
    private static final String COOKIE = "canal_lan";

    private static final String CSP = "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'";

    private static final Charset UTF8 = StandardCharsets.UTF_8;
    private static final Charset LATIN1 = StandardCharsets.ISO_8859_1;

    private final AssetManager assets;
    private final Listener listener;
    private final SecureRandom random = new SecureRandom();

    private final Object lock = new Object();
    private String pin = "";
    /** Intentos fallidos y bloqueo por IP. Siempre bajo `lock`. */
    private final Map<String, IpState> ipStates = new HashMap<String, IpState>();
    /** Instantes (SystemClock.elapsedRealtime) de los PIN fallidos recientes de todas las IP. Siempre bajo `lock`. */
    private final LinkedList<Long> globalFails = new LinkedList<Long>();
    private final Set<String> sessions = new LinkedHashSet<String>();

    private final Map<Socket, Long> active = new ConcurrentHashMap<Socket, Long>();
    private final Map<String, Pending> pending = new ConcurrentHashMap<String, Pending>();
    private final Semaphore connSlots = new Semaphore(MAX_CONNECTIONS);
    private final Semaphore writeSlot = new Semaphore(1);

    private volatile boolean running = false;
    private ServerSocket serverSocket;
    private String hostHeader = "";
    private long deadline = 0L;
    private byte[] pageHtml;
    private byte[] pageJs;
    private byte[] pageCss;

    LanServer(AssetManager assets, Listener listener) {
        this.assets = assets;
        this.listener = listener;
    }

    /* ───────────────────────── Ciclo de vida ───────────────────────── */

    /**
     * Arranca. Lanza IOException con mensaje "no-network" (sin red local), "no-port" (8090-8099 ocupados) u otro.
     * Una instancia solo se arranca una vez.
     */
    synchronized Info start() throws IOException {
        if (running || serverSocket != null) throw new IOException("running");
        pageHtml = readAsset("index.html");
        pageJs = readAsset("app.js");
        pageCss = readAsset("app.css");
        InetAddress ip = findLocalAddress();
        if (ip == null) throw new IOException("no-network");
        ServerSocket ss = null;
        int chosen = 0;
        for (int p = PORT_MIN; p <= PORT_MAX && ss == null; p++) {
            ServerSocket cand = new ServerSocket();
            try {
                cand.setReuseAddress(true);
                cand.bind(new InetSocketAddress(ip, p), 16);
                ss = cand;
                chosen = p;
            } catch (BindException e) {
                closeQuietly(cand);
            } catch (IOException e) {
                closeQuietly(cand);
                throw e;
            }
        }
        if (ss == null) throw new IOException("no-port");
        try {
            ss.setSoTimeout(1000);
        } catch (SocketException e) {
            closeQuietly(ss);
            throw e;
        }
        final String addr = ip.getHostAddress();
        synchronized (lock) {
            pin = newPin();
            ipStates.clear();
            globalFails.clear();
            sessions.clear();
        }
        serverSocket = ss;
        hostHeader = addr + ":" + chosen;
        deadline = SystemClock.elapsedRealtime() + TTL_MS;
        running = true;
        final ServerSocket accepting = ss;
        Thread t = new Thread(new Runnable() {
            @Override
            public void run() {
                acceptLoop(accepting);
            }
        }, "canal-lan-accept");
        t.setDaemon(true);
        t.start();
        String firstPin;
        synchronized (lock) {
            firstPin = pin;
        }
        return new Info(addr, chosen, firstPin, TTL_MS);
    }

    boolean isRunning() {
        return running;
    }

    /** Detiene el servidor (idempotente). notify=true avisa al listener con la razón. */
    void stop(String reason, boolean notify) {
        ServerSocket ss;
        synchronized (this) {
            if (!running) return;
            running = false;
            ss = serverSocket;
            serverSocket = null;
        }
        closeQuietly(ss);
        for (Iterator<Socket> it = active.keySet().iterator(); it.hasNext(); ) {
            closeQuietly(it.next());
        }
        active.clear();
        for (Iterator<Pending> it = pending.values().iterator(); it.hasNext(); ) {
            Pending p = it.next();
            p.latch.countDown();
        }
        synchronized (lock) {
            sessions.clear();
            pin = "";
        }
        if (notify && listener != null) listener.onStopped(reason);
    }

    /** Entrega la respuesta de la parte web a una petición pendiente. false si ya no existe. */
    boolean respond(String id, int status, String body) {
        Pending p = pending.get(id);
        if (p == null) return false;
        if (body == null || body.length() > 256 * 1024) {
            p.status = 500;
            p.body = errJson("Respuesta no válida.");
        } else {
            p.status = status;
            p.body = body;
        }
        p.latch.countDown();
        return true;
    }

    private void acceptLoop(ServerSocket ss) {
        while (running) {
            long now = SystemClock.elapsedRealtime();
            if (now >= deadline) {
                stop("timeout", true);
                return;
            }
            sweepSlowConnections(now);
            Socket s;
            try {
                s = ss.accept();
            } catch (SocketTimeoutException e) {
                continue;
            } catch (IOException e) {
                if (running) stop("error", true);
                return;
            }
            accepted(s);
        }
    }

    /** Cierra conexiones que llevan demasiado tiempo (clientes que no leen la respuesta, etc.). */
    private void sweepSlowConnections(long now) {
        for (Iterator<Map.Entry<Socket, Long>> it = active.entrySet().iterator(); it.hasNext(); ) {
            Map.Entry<Socket, Long> e = it.next();
            if (now - e.getValue().longValue() > MAX_CONNECTION_MS) {
                closeQuietly(e.getKey());
                it.remove();
            }
        }
    }

    private void accepted(final Socket s) {
        if (!isLocalClient(s.getInetAddress())) {
            closeQuietly(s);
            return;
        }
        if (!connSlots.tryAcquire()) {
            closeQuietly(s);
            return;
        }
        active.put(s, Long.valueOf(SystemClock.elapsedRealtime()));
        try {
            Thread t = new Thread(new Runnable() {
                @Override
                public void run() {
                    try {
                        serve(s);
                    } finally {
                        active.remove(s);
                        closeQuietly(s);
                        connSlots.release();
                    }
                }
            }, "canal-lan-conn");
            t.setDaemon(true);
            t.start();
        } catch (Throwable e) {
            active.remove(s);
            closeQuietly(s);
            connSlots.release();
        }
    }

    /* ───────────────────────── Una conexión ───────────────────────── */

    private void serve(Socket s) {
        try {
            s.setSoTimeout(READ_TIMEOUT_MS);
            s.setTcpNoDelay(true);
            InputStream in = new BufferedInputStream(s.getInputStream(), 4096);
            OutputStream out = s.getOutputStream();
            String ip = cleanIp(s.getInetAddress());
            try {
                Request req = readHead(in);
                handle(req, in, out, ip);
            } catch (HttpError e) {
                sendJson(out, e.status, errJson(e.getMessage()), e.extraHeader);
            }
        } catch (IOException e) {
            /* conexión rota, cerrada o con timeout: no hay a quién contestar */
        } catch (RuntimeException e) {
            /* defensa en profundidad: un fallo inesperado nunca debe tumbar el servidor */
        }
    }

    private static String cleanIp(InetAddress a) {
        String s = a == null ? "" : a.getHostAddress();
        int pct = s.indexOf('%');
        if (pct >= 0) s = s.substring(0, pct);
        return s;
    }

    private Request readHead(InputStream in) throws IOException, HttpError {
        final Request req = new Request();
        req.deadline = SystemClock.elapsedRealtime() + REQUEST_DEADLINE_MS;
        ByteArrayOutputStream head = new ByteArrayOutputStream(512);
        int state = 0; // progreso hacia "\r\n\r\n"
        while (true) {
            if (SystemClock.elapsedRealtime() > req.deadline) throw new HttpError(408, "Tiempo agotado.");
            int b = in.read();
            if (b < 0) throw new IOException("closed");
            head.write(b);
            if (head.size() > MAX_HEADER_BYTES) throw new HttpError(431, "Cabeceras demasiado grandes.");
            if (b == '\r') {
                state = (state == 0 || state == 2) ? state + 1 : 1;
            } else if (b == '\n') {
                state = (state == 1 || state == 3) ? state + 1 : 0;
            } else {
                state = 0;
            }
            if (state == 4) break;
        }
        String text = new String(head.toByteArray(), LATIN1);
        String[] lines = text.split("\r\n", -1);
        String[] first = lines[0].split(" ", -1);
        if (first.length != 3) throw new HttpError(400, "Petición no válida.");
        if (!first[2].equals("HTTP/1.1") && !first[2].equals("HTTP/1.0")) throw new HttpError(400, "Petición no válida.");
        if (!first[0].matches("[A-Z]{3,7}")) throw new HttpError(400, "Petición no válida.");
        if (first[1].length() == 0 || first[1].length() > 200 || first[1].charAt(0) != '/') throw new HttpError(400, "Petición no válida.");
        req.method = first[0];
        req.path = first[1];
        int count = 0;
        for (int i = 1; i < lines.length; i++) {
            String line = lines[i];
            if (line.length() == 0) break;
            if (++count > MAX_HEADERS) throw new HttpError(431, "Demasiadas cabeceras.");
            char c0 = line.charAt(0);
            if (c0 == ' ' || c0 == '\t') throw new HttpError(400, "Petición no válida.");
            for (int k = 0; k < line.length(); k++) {
                char c = line.charAt(k);
                if (c < 32 && c != '\t') throw new HttpError(400, "Petición no válida.");
            }
            int colon = line.indexOf(':');
            if (colon <= 0) throw new HttpError(400, "Petición no válida.");
            String name = line.substring(0, colon).toLowerCase(Locale.US);
            if (name.indexOf(' ') >= 0 || name.indexOf('\t') >= 0) throw new HttpError(400, "Petición no válida.");
            String value = line.substring(colon + 1).trim();
            if (req.headers.containsKey(name) && isUniqueHeader(name)) throw new HttpError(400, "Petición no válida.");
            req.headers.put(name, value);
        }
        return req;
    }

    private static boolean isUniqueHeader(String name) {
        return name.equals("host") || name.equals("content-length") || name.equals("content-type") || name.equals("origin")
            || name.equals("cookie") || name.equals("transfer-encoding") || name.equals("x-canal");
    }

    private void handle(Request req, InputStream in, OutputStream out, String ip) throws IOException, HttpError {
        // Anti DNS rebinding: la cabecera Host debe ser exactamente IP:puerto de este aparato.
        String host = req.headers.get("host");
        if (host == null || !host.equalsIgnoreCase(hostHeader)) throw new HttpError(400, "Dirección no válida.");
        boolean isGet = "GET".equals(req.method);
        boolean isPost = "POST".equals(req.method);
        if (!isGet && !isPost) throw new HttpError(405, "Método no permitido.", "Allow: GET, POST");
        if (req.headers.containsKey("transfer-encoding")) throw new HttpError(400, "Codificación no admitida.");
        String origin = req.headers.get("origin");
        if (origin != null && !origin.equals("http://" + hostHeader)) throw new HttpError(403, "Origen no permitido.");
        if (isPost && origin == null) throw new HttpError(403, "Origen no permitido.");
        String path = req.path;

        if (isGet) {
            String cl = req.headers.get("content-length");
            if (cl != null && !cl.equals("0")) throw new HttpError(400, "Petición no válida.");
            if (path.equals("/") || path.equals("/index.html")) {
                sendStatic(out, "text/html; charset=utf-8", pageHtml);
            } else if (path.equals("/app.js")) {
                sendStatic(out, "application/javascript; charset=utf-8", pageJs);
            } else if (path.equals("/app.css")) {
                sendStatic(out, "text/css; charset=utf-8", pageCss);
            } else if (path.equals("/favicon.ico")) {
                send(out, 204, "text/plain; charset=utf-8", new byte[0], null);
            } else if (path.equals("/api/lists")) {
                requireSession(req);
                forward(out, "list", new JSONObject(), ip, false);
            } else if (isPostPath(path)) {
                throw new HttpError(405, "Método no permitido.", "Allow: POST");
            } else {
                throw new HttpError(404, "No encontrado.");
            }
            return;
        }

        // POST
        if (!isPostPath(path)) {
            if (path.equals("/") || path.equals("/index.html") || path.equals("/app.js") || path.equals("/app.css") || path.equals("/api/lists")) {
                throw new HttpError(405, "Método no permitido.", "Allow: GET");
            }
            throw new HttpError(404, "No encontrado.");
        }
        String ctype = req.headers.get("content-type");
        if (ctype == null || !ctype.toLowerCase(Locale.US).startsWith("application/json")) throw new HttpError(415, "Se esperaba JSON.");
        if (!"1".equals(req.headers.get("x-canal"))) throw new HttpError(403, "Petición no permitida.");
        boolean isLogin = path.equals("/api/login");
        if (!isLogin) requireSession(req);
        readBody(in, req);
        JSONObject json;
        try {
            String text = new String(req.body, UTF8).trim();
            if (!text.startsWith("{")) throw new HttpError(400, "Datos no válidos.");
            json = new JSONObject(text);
        } catch (JSONException e) {
            throw new HttpError(400, "Datos no válidos.");
        }

        if (isLogin) {
            login(out, json, ip);
        } else if (path.equals("/api/logout")) {
            logout(out, req);
        } else {
            String action = path.substring("/api/".length());
            JSONObject payload;
            try {
                payload = cleanPayload(action, json);
            } catch (BadInput e) {
                throw new HttpError(400, "Datos no válidos.");
            }
            forward(out, action, payload, ip, true);
        }
    }

    private static boolean isPostPath(String path) {
        return path.equals("/api/login") || path.equals("/api/logout") || path.equals("/api/add") || path.equals("/api/rename")
            || path.equals("/api/credentials") || path.equals("/api/delete");
    }

    private void readBody(InputStream in, Request req) throws IOException, HttpError {
        String cl = req.headers.get("content-length");
        if (cl == null) throw new HttpError(411, "Falta Content-Length.");
        if (!cl.matches("\\d{1,6}")) throw new HttpError(400, "Content-Length no válido.");
        int len = Integer.parseInt(cl);
        if (len > MAX_BODY_BYTES) throw new HttpError(413, "Cuerpo demasiado grande.");
        byte[] buf = new byte[len];
        int off = 0;
        while (off < len) {
            if (SystemClock.elapsedRealtime() > req.deadline) throw new HttpError(408, "Tiempo agotado.");
            int n = in.read(buf, off, len - off);
            if (n < 0) throw new IOException("closed");
            off += n;
        }
        req.body = buf;
    }

    /* ───────────────────────── PIN y sesiones ───────────────────────── */

    /**
     * PIN de 6 dígitos con límite por IP: 5 fallos de una IP bloquean solo esa IP durante 60 s (un equipo de la red
     * no puede dejar fuera al usuario legítimo, que usa otra IP). Un tope global alto (30 fallos de cualquier IP en
     * 10 minutos) rota el PIN, cierra las sesiones y avisa en la tele. La comparación del PIN es en tiempo constante.
     */
    private void login(OutputStream out, JSONObject json, String ip) throws IOException, HttpError {
        Object v = json.opt("pin");
        if (!(v instanceof String) || !((String) v).matches("\\d{6}")) throw new HttpError(400, "El PIN tiene 6 dígitos.");
        byte[] given = ((String) v).getBytes(UTF8);
        String token = null;
        boolean globalRotated = false;
        String newPinValue = "";
        int left = 0;
        long lockLeftMs = 0L;
        synchronized (lock) {
            long now = SystemClock.elapsedRealtime();
            IpState st = ipStates.get(ip);
            if (st == null) st = trackIp(ip, now);
            if (st == null) {
                // Tabla de IP llena de equipos bloqueados o recientes: se rechaza sin comparar el PIN.
                lockLeftMs = LOCK_MS;
            } else if (now < st.lockedUntil) {
                lockLeftMs = st.lockedUntil - now;
            } else {
                st.lastSeen = now;
                if (st.lockedUntil != 0L) {
                    st.lockedUntil = 0L;
                    st.fails = 0;
                }
                if (pin.length() == 6 && MessageDigest.isEqual(given, pin.getBytes(UTF8))) {
                    ipStates.remove(ip);
                    token = randomHex(24);
                    if (sessions.size() >= MAX_SESSIONS) {
                        Iterator<String> it = sessions.iterator();
                        it.next();
                        it.remove();
                    }
                    sessions.add(token);
                } else {
                    st.fails++;
                    left = MAX_FAILS - st.fails;
                    if (st.fails >= MAX_FAILS) {
                        st.lockedUntil = now + LOCK_MS;
                        st.fails = 0;
                        left = 0;
                        lockLeftMs = LOCK_MS;
                    }
                    globalFails.addLast(Long.valueOf(now));
                    while (!globalFails.isEmpty() && now - globalFails.getFirst().longValue() > GLOBAL_WINDOW_MS) {
                        globalFails.removeFirst();
                    }
                    if (globalFails.size() >= GLOBAL_MAX_FAILS) {
                        pin = newPin();
                        newPinValue = pin;
                        sessions.clear();
                        globalFails.clear();
                        globalRotated = true;
                    }
                }
            }
        }
        if (token != null) {
            sendJson(out, 200, "{\"ok\":true}", "Set-Cookie: " + COOKIE + "=" + token + "; Path=/; HttpOnly; SameSite=Strict; Max-Age=" + (TTL_MS / 1000L));
            return;
        }
        // lockSeconds = 0: rotación por el tope global (no hay bloqueo de nadie en particular).
        if (globalRotated && listener != null) listener.onPin(newPinValue, 0);
        pause(250);
        if (lockLeftMs > 0L) {
            long secs = (lockLeftMs + 999L) / 1000L;
            sendJson(out, 429, "{\"ok\":false,\"error\":\"locked\",\"retryIn\":" + secs + "}", "Retry-After: " + secs);
        } else {
            sendJson(out, 401, "{\"ok\":false,\"error\":\"pin\",\"left\":" + left + "}", null);
        }
    }

    /** Crea el contador de una IP nueva (bajo `lock`). Si la tabla está llena, libera las IP ociosas; null si no cabe. */
    private IpState trackIp(String ip, long now) {
        if (ipStates.size() >= MAX_TRACKED_IPS) {
            for (Iterator<Map.Entry<String, IpState>> it = ipStates.entrySet().iterator(); it.hasNext(); ) {
                IpState x = it.next().getValue();
                if (now >= x.lockedUntil && now - x.lastSeen > GLOBAL_WINDOW_MS) it.remove();
            }
            if (ipStates.size() >= MAX_TRACKED_IPS) return null;
        }
        IpState st = new IpState();
        st.lastSeen = now;
        ipStates.put(ip, st);
        return st;
    }

    private void logout(OutputStream out, Request req) throws IOException {
        String tok = sessionToken(req);
        if (tok != null) {
            synchronized (lock) {
                for (Iterator<String> it = sessions.iterator(); it.hasNext(); ) {
                    if (MessageDigest.isEqual(it.next().getBytes(UTF8), tok.getBytes(UTF8))) it.remove();
                }
            }
        }
        sendJson(out, 200, "{\"ok\":true}", "Set-Cookie: " + COOKIE + "=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0");
    }

    private static String sessionToken(Request req) {
        String c = req.headers.get("cookie");
        if (c == null) return null;
        String[] parts = c.split(";");
        for (int i = 0; i < parts.length; i++) {
            String t = parts[i].trim();
            if (t.startsWith(COOKIE + "=")) {
                String v = t.substring(COOKIE.length() + 1);
                return v.matches("[0-9a-f]{48}") ? v : null;
            }
        }
        return null;
    }

    private void requireSession(Request req) throws HttpError {
        String tok = sessionToken(req);
        boolean ok = false;
        if (tok != null) {
            byte[] tb = tok.getBytes(UTF8);
            synchronized (lock) {
                for (Iterator<String> it = sessions.iterator(); it.hasNext(); ) {
                    if (MessageDigest.isEqual(it.next().getBytes(UTF8), tb)) ok = true;
                }
            }
        }
        if (!ok) throw new HttpError(401, "auth");
    }

    private String newPin() {
        return String.format(Locale.US, "%06d", random.nextInt(1000000));
    }

    private String randomHex(int bytes) {
        byte[] b = new byte[bytes];
        random.nextBytes(b);
        StringBuilder sb = new StringBuilder(bytes * 2);
        for (int i = 0; i < b.length; i++) {
            int v = b[i] & 0xff;
            sb.append(Character.forDigit(v >> 4, 16)).append(Character.forDigit(v & 15, 16));
        }
        return sb.toString();
    }

    private static void pause(long ms) {
        try {
            Thread.sleep(ms);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    /* ───────────────────────── Reenvío a la parte web ───────────────────────── */

    private void forward(OutputStream out, String action, JSONObject payload, String ip, boolean mutating) throws IOException {
        if (listener == null || !running) {
            sendJson(out, 503, errJson("La gestión desde el móvil está detenida."), null);
            return;
        }
        boolean gotSlot = false;
        String id = null;
        try {
            if (mutating) {
                if (!writeSlot.tryAcquire()) {
                    sendJson(out, 409, errJson("Hay otro cambio esperando respuesta en la tele. Espera a que termine."), null);
                    return;
                }
                gotSlot = true;
            }
            id = randomHex(8);
            Pending p = new Pending();
            pending.put(id, p);
            try {
                listener.onRequest(id, action, ip, payload);
            } catch (RuntimeException e) {
                sendJson(out, 500, errJson("No se pudo avisar a la tele."), null);
                return;
            }
            boolean done = false;
            try {
                done = p.latch.await(mutating ? WAIT_APP_MS : WAIT_READ_MS, TimeUnit.MILLISECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            if (!done) {
                sendJson(out, 504, errJson(mutating ? "La tele no ha respondido a tiempo." : "La tele no ha respondido a tiempo. Vuelve a intentarlo."), null);
            } else {
                sendJson(out, p.status, p.body, null);
            }
        } finally {
            if (id != null) pending.remove(id);
            if (gotSlot) writeSlot.release();
        }
    }

    /** Copia solo los campos esperados de cada acción, con tipo y longitud comprobados. */
    private static JSONObject cleanPayload(String action, JSONObject in) throws BadInput {
        JSONObject o = new JSONObject();
        try {
            if (action.equals("add")) {
                String type = str(in, "type", 10, true);
                if (type.equals("url")) {
                    o.put("type", "url");
                    o.put("url", str(in, "url", 2000, true));
                } else if (type.equals("xtream")) {
                    o.put("type", "xtream");
                    o.put("host", str(in, "host", 200, true));
                    o.put("username", str(in, "username", 100, true));
                    o.put("password", str(in, "password", 100, true));
                } else {
                    throw new BadInput();
                }
                o.put("name", str(in, "name", 80, false));
            } else if (action.equals("rename")) {
                o.put("id", str(in, "id", 80, true));
                o.put("name", str(in, "name", 80, true));
            } else if (action.equals("credentials")) {
                o.put("id", str(in, "id", 80, true));
                o.put("host", str(in, "host", 200, true));
                o.put("username", str(in, "username", 100, true));
                o.put("password", str(in, "password", 100, true));
            } else if (action.equals("delete")) {
                o.put("id", str(in, "id", 80, true));
            } else {
                throw new BadInput();
            }
        } catch (JSONException e) {
            throw new BadInput();
        }
        return o;
    }

    private static String str(JSONObject o, String key, int max, boolean required) throws BadInput {
        Object v = o.opt(key);
        if (v == null || v == JSONObject.NULL) {
            if (required) throw new BadInput();
            return "";
        }
        if (!(v instanceof String)) throw new BadInput();
        String s = (String) v;
        if (s.length() > max) throw new BadInput();
        if (required && s.trim().length() == 0) throw new BadInput();
        return s;
    }

    /* ───────────────────────── Respuestas ───────────────────────── */

    static String errJson(String message) {
        return "{\"ok\":false,\"error\":" + JSONObject.quote(message) + "}";
    }

    private void sendStatic(OutputStream out, String type, byte[] body) throws IOException {
        send(out, 200, type, body, null);
    }

    private void sendJson(OutputStream out, int status, String body, String extraHeader) throws IOException {
        send(out, status, "application/json; charset=utf-8", body.getBytes(UTF8), extraHeader);
    }

    private void send(OutputStream out, int status, String type, byte[] body, String extraHeader) throws IOException {
        StringBuilder sb = new StringBuilder(512);
        sb.append("HTTP/1.1 ").append(status).append(' ').append(reason(status)).append("\r\n");
        sb.append("Content-Type: ").append(type).append("\r\n");
        sb.append("Content-Length: ").append(body.length).append("\r\n");
        sb.append("Connection: close\r\n");
        sb.append("Cache-Control: no-store\r\n");
        sb.append("Pragma: no-cache\r\n");
        sb.append("Content-Security-Policy: ").append(CSP).append("\r\n");
        sb.append("X-Content-Type-Options: nosniff\r\n");
        sb.append("Referrer-Policy: no-referrer\r\n");
        sb.append("X-Frame-Options: DENY\r\n");
        sb.append("Cross-Origin-Resource-Policy: same-origin\r\n");
        if (extraHeader != null) sb.append(extraHeader).append("\r\n");
        sb.append("\r\n");
        out.write(sb.toString().getBytes(LATIN1));
        if (body.length > 0 && status != 204) out.write(body);
        out.flush();
    }

    private static String reason(int status) {
        switch (status) {
            case 200: return "OK";
            case 204: return "No Content";
            case 400: return "Bad Request";
            case 401: return "Unauthorized";
            case 403: return "Forbidden";
            case 404: return "Not Found";
            case 405: return "Method Not Allowed";
            case 408: return "Request Timeout";
            case 409: return "Conflict";
            case 411: return "Length Required";
            case 413: return "Payload Too Large";
            case 415: return "Unsupported Media Type";
            case 422: return "Unprocessable Entity";
            case 429: return "Too Many Requests";
            case 431: return "Request Header Fields Too Large";
            case 500: return "Internal Server Error";
            case 503: return "Service Unavailable";
            case 504: return "Gateway Timeout";
            default: return "Status";
        }
    }

    /* ───────────────────────── Red ───────────────────────── */

    /** IPv4 privada (10/8, 172.16/12, 192.168/16) de la interfaz wifi o Ethernet; null si no hay. */
    static InetAddress findLocalAddress() throws IOException {
        InetAddress best = null;
        int bestScore = 0;
        Enumeration<NetworkInterface> ifs = NetworkInterface.getNetworkInterfaces();
        while (ifs != null && ifs.hasMoreElements()) {
            NetworkInterface ni = ifs.nextElement();
            try {
                if (!ni.isUp() || ni.isLoopback()) continue;
            } catch (SocketException e) {
                continue;
            }
            String name = ni.getName() == null ? "" : ni.getName().toLowerCase(Locale.US);
            // Datos móviles, VPN y túneles: no son la red local.
            if (name.startsWith("rmnet") || name.startsWith("ccmni") || name.startsWith("tun") || name.startsWith("ppp")
                || name.startsWith("pdp") || name.startsWith("v4-") || name.startsWith("dummy")) {
                continue;
            }
            int score = (name.startsWith("wlan") || name.startsWith("eth")) ? 2 : 1;
            Enumeration<InetAddress> addrs = ni.getInetAddresses();
            while (addrs.hasMoreElements()) {
                InetAddress a = addrs.nextElement();
                if (!(a instanceof Inet4Address) || !a.isSiteLocalAddress()) continue;
                if (score > bestScore) {
                    best = a;
                    bestScore = score;
                }
            }
        }
        return best;
    }

    /** Solo clientes de red local: privados, de enlace local o el propio aparato. */
    static boolean isLocalClient(InetAddress a) {
        if (a == null) return false;
        if (a.isLoopbackAddress() || a.isLinkLocalAddress() || a.isSiteLocalAddress()) return true;
        if (a instanceof Inet6Address) {
            byte[] b = a.getAddress();
            return b.length == 16 && (b[0] & 0xfe) == 0xfc; // fc00::/7 (únicas locales)
        }
        return false;
    }

    private byte[] readAsset(String name) throws IOException {
        InputStream in = assets.open("lan/" + name);
        try {
            ByteArrayOutputStream bo = new ByteArrayOutputStream(8192);
            byte[] buf = new byte[4096];
            int n;
            while ((n = in.read(buf)) != -1) {
                bo.write(buf, 0, n);
                if (bo.size() > MAX_ASSET_BYTES) throw new IOException("asset-too-big");
            }
            return bo.toByteArray();
        } finally {
            closeQuietly(in);
        }
    }

    private static void closeQuietly(java.io.Closeable c) {
        if (c == null) return;
        try {
            c.close();
        } catch (IOException e) {
            /* nada que hacer */
        }
    }
}
