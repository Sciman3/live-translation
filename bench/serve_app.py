"""Serve the web app in docs/ to this Mac only. Tailscale can then share it over HTTPS.

Usage:
    uv run --project bench bench/serve_app.py
"""

from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HOST = "127.0.0.1"
PORT = 8766
APP_DIR = Path(__file__).resolve().parent.parent / "docs"


class AppServer(ThreadingHTTPServer):
    """The default queue of 5 drops connections when a browser loads every module at once."""

    request_queue_size = 128


class AppHandler(SimpleHTTPRequestHandler):
    """Always check for changes, so the phone never runs an old copy while testing."""

    def end_headers(self) -> None:
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()


if __name__ == "__main__":
    print(f"Serving {APP_DIR} on http://{HOST}:{PORT}", flush=True)
    AppServer((HOST, PORT), partial(AppHandler, directory=APP_DIR)).serve_forever()
