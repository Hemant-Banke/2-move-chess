"""Local dev server for Two-Move Chess.

Like `python3 -m http.server`, but tells the browser not to cache files, so a
normal reload always picks up the latest HTML, CSS and JS together.

Usage: python3 serve.py [port]   (default 8000)
"""
import http.server
import sys


class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store, must-revalidate")
        super().end_headers()


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
    print(f"Two-Move Chess running at http://localhost:{port}  (Ctrl+C to stop)")
    http.server.ThreadingHTTPServer(("", port), NoCacheHandler).serve_forever()
