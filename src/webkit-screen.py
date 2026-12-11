# The page in WebKitGTK 6, the desktop app's engine, on a screen of its own at a given scale (1, 1.25,
# 2…): a headless GNOME Shell, so a fractional scale is drawn the way the owner's screen draws it
# (WebKit renders at the next whole scale, GTK shrinks that to the screen's). The pictures are the
# compositor's, what the screen shows, not WebKit's own render. Run by screen.ts, inside
# dbus-run-session with XDG_* folders of its own, so the owner's session and settings are untouched.
#   python3 webkit-screen.py <config.json>
# config: {url, scale, width, height, dark, settle, fonts: {key: gvariant}, audit: js source or null,
#          scenes: [{name, query, steps: [{js, wait}], out}], result: path}
# Writes {scenes: [{name, out, audit, errors}]} to config.result.
import json, os, subprocess, sys, time
from gi.repository import Gio, GLib

cfg = json.load(open(sys.argv[1]))
S, W, H = float(cfg["scale"]), int(cfg["width"]), int(cfg["height"])
PW, PH = round(W * S), round(H * S)
RUN = os.environ["XDG_RUNTIME_DIR"]
log = open(os.path.join(os.path.dirname(cfg["result"]), "shell.log"), "w")

def gset(schema, key, value):
    subprocess.run(["gsettings", "set", schema, key, value], check=True, stdout=log, stderr=log)

# This session's own settings (its XDG_CONFIG_HOME): fractional scales, no extensions or animations,
# and the owner's font rendering, so text looks the way it does on their screen.
# (Mutter 51 dropped the experimental-features key: fractional scaling there needs no switch.)
if "experimental-features" in subprocess.run(["gsettings", "list-keys", "org.gnome.mutter"], capture_output=True, text=True).stdout.split():
    gset("org.gnome.mutter", "experimental-features", "['scale-monitor-framebuffer']")
gset("org.gnome.shell", "disable-user-extensions", "true")
gset("org.gnome.desktop.interface", "enable-animations", "false")
gset("org.gnome.desktop.interface", "color-scheme", "'prefer-dark'" if cfg.get("dark") else "'default'")
for key, value in (cfg.get("fonts") or {}).items():
    gset("org.gnome.desktop.interface", key, value)

# --unsafe-mode: GNOME 51 no longer lets a program take screenshots by the bus name it holds (below);
# this shell is a throwaway of our own, so its privileged calls are open.
shell = subprocess.Popen(["gnome-shell", "--headless", "--wayland", "--no-x11", "--mode=user", "--unsafe-mode",
                          "--wayland-display", "shot", "--virtual-monitor", f"{PW}x{PH}"], stdout=log, stderr=log)
def fail(msg):
    print("webkit-screen: " + msg, file=sys.stderr)
    shell.kill(); sys.exit(1)
for _ in range(240):
    if os.path.exists(os.path.join(RUN, "shot")): break
    if shell.poll() is not None: fail("gnome-shell stopped (see shell.log)")
    time.sleep(0.25)
else: fail("gnome-shell didn't start")

bus = Gio.bus_get_sync(Gio.BusType.SESSION)
def call(dest, path, iface, method, args, reply=None, timeout=10000):
    return bus.call_sync(dest, path, iface, method, args, GLib.VariantType(reply) if reply else None, 0, timeout, None)

# The shell answers on D-Bus a moment after its socket appears.
for _ in range(80):
    try:
        state = call("org.gnome.Mutter.DisplayConfig", "/org/gnome/Mutter/DisplayConfig", "org.gnome.Mutter.DisplayConfig",
                     "GetCurrentState", None).unpack()
        break
    except GLib.Error: time.sleep(0.25)
else: fail("no display config on the bus")
serial, monitors = state[0], state[1]
(connector, *_), modes = monitors[0][0], monitors[0][1]
mode = next(m for m in modes if m[6].get("is-current"))
scale = min(mode[5], key=lambda s: abs(s - S))  # the supported scale closest to the one asked for (1.5 is 1.4925…)
if abs(scale - S) > 0.02: fail(f"scale {S} isn't offered for {PW}x{PH} (offered: {', '.join(f'{s:g}' for s in mode[5])})")
if abs(scale - 1) > 0.001:
    call("org.gnome.Mutter.DisplayConfig", "/org/gnome/Mutter/DisplayConfig", "org.gnome.Mutter.DisplayConfig", "ApplyMonitorsConfig",
         GLib.Variant("(uua(iiduba(ssa{sv}))a{sv})", (serial, 1, [(0, 0, scale, 0, True, [(connector, mode[0], {})])], {})))
    time.sleep(0.5)
# The shell lets a few known programs take screenshots, by the name they hold on the bus: this
# session is ours alone, so the name is free.
call("org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "RequestName", GLib.Variant("(su)", ("org.gnome.Screenshot", 4)))

os.environ["WAYLAND_DISPLAY"] = "shot"
os.environ["GDK_BACKEND"] = "wayland"
os.environ.pop("DISPLAY", None)
import gi
gi.require_version("Gtk", "4.0"); gi.require_version("WebKit", "6.0"); gi.require_version("GdkPixbuf", "2.0")
from gi.repository import Gtk, WebKit, GdkPixbuf

results, errors = [], []
app = Gtk.Application()

def blank(path):
    """A picture of one flat colour: the view hadn't drawn yet."""
    try: pb = GdkPixbuf.Pixbuf.new_from_file(path)
    except GLib.Error: return True
    data, n, stride, w, h = pb.get_pixels(), pb.get_n_channels(), pb.get_rowstride(), pb.get_width(), pb.get_height()
    # inside the edges: the window's own 1px border isn't the page
    px = lambda x, y: data[y * stride + x * n: y * stride + x * n + 3]
    first = px(w // 2, h // 2)
    return all(px(x, y) == first for y in range(h // 20, h - h // 20, 7) for x in range(w // 20, w - w // 20, 7))

def scenes():
    """The run, one step at a time: each yield is something to do, and gets its answer back."""
    yield ("wait", 300)
    for sc in cfg["scenes"]:
        rec = {"name": sc["name"], "errors": []}
        q = sc.get("query") or ""
        yield ("load", cfg["url"] + ("&" + q if q else ""))
        yield ("wait", int(cfg.get("settle", 2500)))
        for st in sc.get("steps") or []:
            # each step in its own scope: two steps can both say `const x`
            err = yield ("js", "(() => {\n" + st["js"] + "\n})(); undefined")
            if isinstance(err, Exception): rec["errors"].append(f"step: {err}")
            yield ("wait", int(st.get("wait", 500)))
        if cfg.get("audit"):
            got = yield ("js", cfg["audit"] + f"\n;JSON.stringify(cockpitAudit({scale}))")
            if isinstance(got, Exception): rec["errors"].append(f"audit: {got}")
            else: rec["audit"] = json.loads(got)
        if sc.get("out"):
            # the first frame of a new view can still be blank: take it again until the page shows
            for _ in range(10):
                yield ("grab", sc["out"])
                if not blank(sc["out"]): break
                yield ("wait", 500)
            else: rec["errors"].append("the picture stayed blank")
            rec["out"] = sc["out"]
        results.append(rec)

def activate(app):
    win = Gtk.ApplicationWindow(application=app, default_width=W, default_height=H, decorated=False)
    Gtk.Settings.get_default().props.gtk_application_prefer_dark_theme = bool(cfg.get("dark"))
    win.fullscreen(); win.present()
    view = None
    # GNOME opens the overview at startup: close it, so the window fills the screen
    try:
        call("org.gnome.Shell", "/org/gnome/Shell", "org.freedesktop.DBus.Properties", "Set",
             GLib.Variant("(ssv)", ("org.gnome.Shell", "OverviewActive", GLib.Variant("b", False))))
    except GLib.Error as e: errors.append(f"overview: {e.message}")
    run = scenes()
    loading = []

    def step(value=None):
        nonlocal view
        try: op = run.send(value)
        except StopIteration: app.quit(); return False
        kind, arg = op
        if kind == "wait":
            GLib.timeout_add(arg, step)
        elif kind == "load":
            # each scene in a new view with storage of its own: the page keeps its tabs and panes in
            # localStorage, so one scene would open with the last one's
            # the screen's scale, as the desktop app tells it (web/src/lib/crisp.ts)
            content = WebKit.UserContentManager()
            content.add_script(WebKit.UserScript(f"window.cockpitScreenScale = {scale};", WebKit.UserContentInjectedFrames.TOP_FRAME,
                                                 WebKit.UserScriptInjectionTime.START, None, None))
            view = WebKit.WebView(network_session=WebKit.NetworkSession.new_ephemeral(), user_content_manager=content)
            view.connect("load-changed", loaded)
            win.set_child(view)
            loading[:] = [1]
            view.load_uri(arg)
        elif kind == "js":
            def done(v, res):
                try: step(v.evaluate_javascript_finish(res).to_string())
                except GLib.Error as e: step(Exception(e.message))
            view.evaluate_javascript(arg, -1, None, None, None, done)
        elif kind == "grab":
            try:
                call("org.gnome.Shell.Screenshot", "/org/gnome/Shell/Screenshot", "org.gnome.Shell.Screenshot", "Screenshot",
                     GLib.Variant("(bbs)", (False, False, arg)))
            except GLib.Error as e: errors.append(f"screenshot: {e.message}")
            GLib.idle_add(step)
        return False

    def loaded(v, ev):
        # once per load: the page can finish loading twice (its link drops the token)
        if ev == WebKit.LoadEvent.FINISHED and loading:
            loading.clear(); GLib.idle_add(step)
    GLib.idle_add(step)
    GLib.timeout_add_seconds(int(cfg.get("timeout", 600)), lambda: (errors.append("timed out"), app.quit()))

app.connect("activate", activate)
app.run([])
json.dump({"scale": scale, "scenes": results, "errors": errors}, open(cfg["result"], "w"))
shell.terminate()
try: shell.wait(10)
except subprocess.TimeoutExpired: shell.kill()
