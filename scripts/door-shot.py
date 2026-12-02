#!/usr/bin/env python3
"""Look at the UI with the engine the app actually ships.

There is no Chrome or Chromium on this machine, and comparing a screenshot taken
by a different engine with what a reader sees is a guess. WebKitGTK is the WebView
Tauri uses on Linux, so this renders the door — or any other screen `tazzina-serve`
is serving — the way a reader meets it, in the theme you name.

    python3 scripts/door-shot.py shot <url> <width> <height> <out.png> [--full] [--scale N]
    python3 scripts/door-shot.py js   <url> <width> <height> '<expression>'

`js` prints the JSON (or string) the expression evaluates to, which is how a
layout question — «who owns this pixel», «does this box clip» — gets an answer
instead of a reading of the stylesheet. `shot` writes a PNG; `--full` captures the
whole document instead of the window, and `--scale 2` renders the same CSS layout
at twice the pixels (`docs/screenshots/` is 2x), which is also why the shots there
are legible on a retina display and the window does not have to be re-laid-out.

Needs GTK 3 and WebKit2 4.1 typelibs (`python3-gi`, `gir1.2-webkit2-4.1`); a
software renderer is enough:

    WEBKIT_DISABLE_DMABUF_RENDERER=1 LIBGL_ALWAYS_SOFTWARE=1 \
      python3 scripts/door-shot.py shot http://127.0.0.1:4173/ 1180 780 /tmp/door.png
"""

import sys

import gi

gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
from gi.repository import GLib, Gtk, WebKit2  # noqa: E402

WAIT_MS = 1500  # fonts, the React pass and the theme attribute all land after load-finished


def main() -> int:
    mode, url, width, height = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
    tail = sys.argv[5:]
    scale = 1.0
    if "--scale" in tail:
        at = tail.index("--scale")
        scale = float(tail[at + 1])
        del tail[at : at + 2]

    window = Gtk.Window()
    window.set_decorated(False)
    window.set_accept_focus(False)
    window.set_focus_on_map(False)
    window.move(0, 0)
    window.set_default_size(int(width * scale), int(height * scale))
    view = WebKit2.WebView()
    view.set_size_request(int(width * scale), int(height * scale))
    window.add(view)
    window.show_all()
    # A bigger window alone would re-lay the page out at the wider viewport; the
    # zoom keeps the CSS pixels where they were and spends the extra ones on ink.
    view.set_zoom_level(scale)

    def fail(message: str) -> None:
        print(message, file=sys.stderr)
        Gtk.main_quit()

    if mode == "shot":
        out = tail[0]
        region = (
            WebKit2.SnapshotRegion.FULL_DOCUMENT
            if "--full" in tail
            else WebKit2.SnapshotRegion.VISIBLE
        )

        def finished(webview, result, _data=None):
            try:
                surface = webview.get_snapshot_finish(result)
            except GLib.Error as error:
                fail(f"snapshot failed: {error.message}")
                return
            surface.write_to_png(out)
            print(f"{out} {surface.get_width()}x{surface.get_height()}")
            Gtk.main_quit()

        def act():
            view.get_snapshot(region, WebKit2.SnapshotOptions.NONE, None, finished)
            return False

    elif mode == "js":
        expression = tail[0]

        def finished(webview, result, _data=None):
            try:
                value = webview.evaluate_javascript_finish(result)
            except GLib.Error as error:
                fail(f"evaluate failed: {error.message}")
                return
            print(value.to_string() if hasattr(value, "to_string") else value)
            Gtk.main_quit()

        def act():
            view.evaluate_javascript(expression, -1, None, None, None, finished)
            return False

    else:
        return 2

    def loaded(_view, event):
        if event == WebKit2.LoadEvent.FINISHED:
            GLib.timeout_add(WAIT_MS, act)
        return False

    view.connect("load-changed", loaded)
    view.load_uri(url)
    GLib.timeout_add_seconds(30, lambda: fail("timeout"))
    Gtk.main()
    return 0


if __name__ == "__main__":
    sys.exit(main())
