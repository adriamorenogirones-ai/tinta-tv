"""Proveedor Xtream de mentira (http, sin datos reales) para probar la app en un iPhone simulado.
Recibe además el registro de guion.js y hace las capturas que pide."""
import http.server, json, os, subprocess, sys, urllib.parse as u
OUT = sys.argv[1]
AUTH = {"user_info": {"auth": 1, "status": "Active", "exp_date": "1893456000", "allowed_output_formats": ["m3u8", "ts"]}, "server_info": {}}
VOD = [{"stream_id": 7, "name": "Pelicula de prueba (2026)", "category_id": "1", "container_extension": "mp4", "stream_icon": "", "rating": "7"}]
API = {
    None: AUTH,
    "get_live_categories": [{"category_id": "1", "category_name": "Pruebas"}],
    "get_live_streams": [{"num": i, "stream_id": i, "name": f"Canal {i}", "category_id": "1", "stream_type": "live", "stream_icon": ""} for i in (1, 2, 3)],
    "get_vod_categories": [{"category_id": "1", "category_name": "Cine"}],
    "get_vod_streams": VOD,
    "get_series_categories": [{"category_id": "1", "category_name": "Series"}],
    "get_series": [{"series_id": 9, "name": "Serie de prueba (2026)", "category_id": "1", "cover": ""}],
    "get_series_info": {"info": {"name": "Serie de prueba", "plot": "Prueba"}, "episodes": {"1": [{"id": str(20 + i), "episode_num": i, "title": f"Episodio {n}", "container_extension": "mp4", "season": 1} for i, n in ((1, "Uno"), (2, "Dos"))]}},
    "get_vod_info": {"info": {"plot": "Prueba"}, "movie_data": VOD[0]},
}
class H(http.server.SimpleHTTPRequestHandler):
    def do_POST(self):
        t = self.rfile.read(int(self.headers["Content-Length"])).decode()
        print("APP", t, flush=True)
        if t.startswith("foto:"):
            subprocess.run(["xcrun", "simctl", "io", "booted", "screenshot", f"{OUT}/{t[5:]}.png"], capture_output=True)
        if t.startswith("aspecto:"):
            subprocess.run(["xcrun", "simctl", "ui", "booted", "appearance", t[8:]], capture_output=True)
        if t.startswith("fin"):
            open(f"{OUT}/fin.txt", "w").write(t)
        self.send_response(204); self.send_header("Access-Control-Allow-Origin", "*"); self.end_headers()
    def do_GET(self):
        p = u.urlparse(self.path)
        if p.path == "/player_api.php":
            b = json.dumps(API.get(u.parse_qs(p.query).get("action", [None])[0], [])).encode()
            self.send_response(200); self.send_header("Content-Type", "application/json"); self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b); return
        if p.path.startswith("/live/"): self.path = "/directo.m3u8" if p.path.endswith(".m3u8") else "/" + os.path.basename(p.path)
        if p.path.startswith(("/movie/", "/series/")): self.path = "/peli.mp4"
        super().do_GET()
    def send_head(self):
        r = self.headers.get("Range"); f = self.translate_path(self.path)
        if not r or not os.path.isfile(f): return super().send_head()
        n = os.path.getsize(f); a, b = r.split("=")[1].split("-"); a = int(a or 0); b = min(int(b) if b else n - 1, n - 1)
        import io
        with open(f, "rb") as h: h.seek(a); d = h.read(b - a + 1)
        self.send_response(206); self.send_header("Content-Type", self.guess_type(f)); self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Range", f"bytes {a}-{b}/{n}"); self.send_header("Content-Length", str(len(d))); self.end_headers(); return io.BytesIO(d)
H.extensions_map = {**H.extensions_map, ".m3u8": "application/vnd.apple.mpegurl", ".ts": "video/mp2t", ".mp4": "video/mp4"}
http.server.ThreadingHTTPServer(("0.0.0.0", 8000), H).serve_forever()
