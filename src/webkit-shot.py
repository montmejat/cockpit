# The page in WebKitGTK 6, the desktop app's engine, for shot-webkit.ts: it draws some things
# differently from Firefox (thin lines, scaled layers), and that is what the owner sees.
#   python3 webkit-shot.py <url> <out.png> <width> <height> [<js> <wait ms>]...
# Waits for the page, runs each step, then saves what the window shows. The scale comes from the
# environment (GDK_SCALE), as it does for the app.
import sys, gi
gi.require_version("Gtk", "4.0"); gi.require_version("WebKit", "6.0")
from gi.repository import Gtk, WebKit, GLib

url, out, w, h = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
steps = sys.argv[5:]
app = Gtk.Application()
failed = []

def activate(app):
    win = Gtk.ApplicationWindow(application=app, default_width=w, default_height=h, decorated=False)
    view = WebKit.WebView()
    win.set_child(view); win.present()

    def run(i):
        if i >= len(steps): snap(); return False
        def done(v, res):
            try: v.evaluate_javascript_finish(res)
            except GLib.Error as e: print(f"step {i // 2 + 1}: {e.message}", file=sys.stderr)
        # each step in its own scope: two steps can both say `const x`
        view.evaluate_javascript("(() => {\n" + steps[i] + "\n})(); undefined", -1, None, None, None, done)
        GLib.timeout_add(int(steps[i + 1]) if i + 1 < len(steps) else 500, run, i + 2)
        return False

    def snap():
        def done(v, res):
            try: v.get_snapshot_finish(res).save_to_png(out)
            except GLib.Error as e: failed.append(e.message)
            app.quit()
        view.get_snapshot(WebKit.SnapshotRegion.VISIBLE, WebKit.SnapshotOptions.NONE, None, done)

    started = []
    def loaded(v, ev):
        # once: the page can finish loading twice (its link drops the token), which ran every step twice
        if ev == WebKit.LoadEvent.FINISHED and not started:
            started.append(1); GLib.timeout_add(2500, run, 0)
    view.connect("load-changed", loaded)
    view.load_uri(url)
    GLib.timeout_add_seconds(120, lambda: (failed.append("timed out"), app.quit()))

app.connect("activate", activate)
app.run([])
if failed: sys.exit("webkit-shot: " + failed[0])
