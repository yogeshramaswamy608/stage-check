# Minimal Sentry ingest stand-in on 127.0.0.1:9999: saves each envelope it receives, sends nothing on
import http.server, sys, os, gzip, time
OUT = sys.argv[1]; os.makedirs(OUT, exist_ok=True)
class H(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        n = int(self.headers.get('Content-Length', 0)); b = self.rfile.read(n)
        if self.headers.get('Content-Encoding') == 'gzip': b = gzip.decompress(b)
        open(os.path.join(OUT, f'{time.time_ns()}.envelope'), 'wb').write(b)
        self.send_response(200); self.send_header('Content-Type','application/json'); self.end_headers(); self.wfile.write(b'{}')
    def log_message(self, *a): pass
http.server.ThreadingHTTPServer(('127.0.0.1', 9999), H).serve_forever()
