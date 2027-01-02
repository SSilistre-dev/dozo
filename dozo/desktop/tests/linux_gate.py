"""Runs the Linux app against two local sites and checks what loads where (src/frames_gtk.rs).

Usage: xvfb-run -a dbus-run-session -- python3 tests/linux_gate.py <path to the dozo-desktop binary>
Needs xdotool, xprop, openbox and wmctrl. The app's server is site A; site B is another origin. A fake
xdg-open records what the app hands the browser. A second part runs the app under a window manager
and checks what a second launch and closing the window do (src/background.rs). The session bus is
a fresh one without a tray host, which is the case where a hidden window could not come back.
A third part checks notifications and the unread badge (src/alerts.rs) against a stand-in for the
desktop's notification service (tests/fake_notifications.py, which needs python3-gi). A fourth
checks the microphone (src/alerts.rs, src/microphone_gtk.rs) against a PulseAudio sine source and
Push to Talk (src/talk.rs): the shortcut reaches the server's page, brings the window back, and a
shortcut another program holds turns the switch off with a message (needs pulseaudio and
gstreamer1.0-pulseaudio). A fifth checks the bridge of the server's page (src/page_bridge.rs): what
it may read and set, that frames have none, that bad requests change nothing, that a sensitive
switch only asks in the app's own window, which Enter cancels, which is not asked again soon and
which Turn On carries out, that a burst is cut off, and that after Change Server the new server's
page has the bridge. A sixth checks that a server out of reach gives the app's own "Can't reach"
screen, whose Try again works (src/load_failed.rs). A seventh, with GATE_SHOTS set to a folder,
keeps pictures of the app's own screens under a Turkish and an English locale (src/words.rs).
An eighth checks zoom (src/zoom.rs): Ctrl with
=, -, 0, the number pad's keys and, on a Turkish layout, Shift+4 (+), change the page's zoom in
steps and back, the page keeps its other keys, the level survives a restart and the app's own
screen zooms too; screenshots go to gate-shots/ (needs ImageMagick's import). A ninth checks
Delete Local Server Data… from the Settings window in Turkish (src/local_delete.rs): Enter and
Escape cancel the system's question, Delete removes the server's folder, a link inside goes as a
link and what it points to stays. With GATE_SHOTS set to a folder, its screens are saved there.
A tenth checks that a download lands in ~/Downloads under a free name, not in the app's working
folder (src/main.rs). An eleventh checks "Allow bots to use this computer?" (src/question.rs): Enter
refuses, and only Allow lets them.
Exit 0 pass, 2 fail.
"""

import http.server
import json
import os
import pathlib
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse

seen = {"a": [], "b": [], "question": []}
step = {"now": "wait"}


def site(name, pages):
    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            path = self.path.split("?")[0]
            seen[name].append(path)
            body = step["now"] if path == "/step" else pages.get(path, "")
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body.encode())

        def log_message(self, *args):
            pass

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return f"http://127.0.0.1:{server.server_address[1]}"


def sandbox(server, settings=""):
    """A home of its own with the server (and any settings lines) saved, and the environment for it."""
    work = pathlib.Path(tempfile.mkdtemp(prefix="dozo-gate-"))
    home = work / "home"
    config = home / ".config/dev.ssilistre.dozo"
    config.mkdir(parents=True)
    (config / "server").write_text(server + "/\n" + settings)
    opened = work / "opened"
    bin_dir = work / "bin"
    bin_dir.mkdir()
    fake = bin_dir / "xdg-open"
    fake.write_text(f'#!/bin/sh\necho "$1" >> "{opened}"\n')
    fake.chmod(0o755)
    # CI runners set the XDG folders; the app must read this test's home only.
    env = dict(
        os.environ,
        HOME=str(home),
        XDG_CONFIG_HOME=str(home / ".config"),
        XDG_DATA_HOME=str(home / ".local/share"),
        XDG_CACHE_HOME=str(home / ".cache"),
        PATH=f"{bin_dir}:{os.environ['PATH']}",
    )
    return work, opened, env


def windows(visible=True):
    """The app's windows (titled Dozo), by default only those on screen."""
    args = ["xdotool", "search"] + (["--onlyvisible"] if visible else []) + ["--name", "^Dozo$"]
    out = subprocess.run(args, capture_output=True, text=True).stdout
    return out.split()


def until(what, check, seconds=30):
    end = time.time() + seconds
    while time.time() < end:
        if check():
            print(f"ok: {what}")
            return
        time.sleep(0.2)
    print(f"FAIL: timed out: {what}")
    sys.exit(2)


def the_window():
    """Waits for the app's one window. The same search answers which: the window manager takes a
    new window off screen for a moment as it frames it, so a second search can find none."""
    found = []

    def shown():
        found[:] = windows()
        return len(found) == 1

    until("the window is on screen", shown)
    return found[0]


def stays(what, check, seconds=3):
    """True for the whole time: a process that is still there, a window that stays away."""
    end = time.time() + seconds
    while time.time() < end:
        if not check():
            print(f"FAIL: {what}")
            sys.exit(2)
        time.sleep(0.2)
    print(f"ok: {what}")


def background_gate(binary, server):
    """Second launch, closing the window with and without Keep Running in Background."""
    wm = subprocess.Popen(["openbox"], stderr=subprocess.DEVNULL)
    apps = []

    def start(settings="", *args):
        work, _, env = sandbox(server, settings)
        app = subprocess.Popen([binary, *args], env=env, stderr=(work / "app.log").open("w"))
        apps.append(app)
        return app, env

    try:
        time.sleep(1)  # the window manager is up before the first window
        # A second launch opens no new process and no new window: it shows the first one.
        first, env = start()
        until("the window is on screen", lambda: len(windows()) == 1)
        second = subprocess.Popen([binary], env=env, stderr=subprocess.DEVNULL)
        until("a second launch ends by itself", lambda: second.poll() == 0)
        stays("and the first app keeps its one window", lambda: first.poll() is None and len(windows()) == 1)

        # Keep Running in Background off: closing the window ends the app, as before.
        wmctrl_close()
        until("closing the window with the switch off ends the app", lambda: first.poll() is not None)

        # On, with no tray to bring a hidden window back: closing minimizes, nothing is hidden,
        # and a second launch brings the window back.
        kept, env = start("keep_running=true\n")
        until("the window is on screen again", lambda: len(windows()) == 1)
        wmctrl_close()
        until("closing the window with the switch on takes it off the screen", lambda: not windows())
        stays("and the app keeps running", lambda: kept.poll() is None)
        # Minimized, not hidden: the window manager lists it as iconic (a hidden one is withdrawn)
        # and keeps it for the taskbar to restore.
        until("the window is minimized, not hidden or destroyed", lambda: any(
            "Iconic" in subprocess.run(["xprop", "-id", w, "WM_STATE"], capture_output=True, text=True).stdout
            for w in windows(visible=False)
        ))
        returned = subprocess.Popen([binary], env=env, stderr=subprocess.DEVNULL)
        until("a second launch ends by itself again", lambda: returned.poll() == 0)
        until("and the window is back", lambda: len(windows()) == 1)
        stays("with the first app still running", lambda: kept.poll() is None)
        kept.kill()
        until("the app ends", lambda: kept.wait() is not None)

        # Started by the login entry, with no tray: the window shows, never a hidden process.
        login, _ = start("keep_running=true\n", "--from-login")
        until("a login start with no tray shows the window", lambda: len(windows()) == 1)
        stays("and runs", lambda: login.poll() is None)
    finally:
        for app in apps:
            app.kill()
        wm.kill()


def notify_gate(binary):
    """Only the server's origin may notify, a click on a notification brings the window back, and
    titles with or without a count leave the app running with its own title."""
    report = {"a": [], "b": []}
    titles = {"now": ""}

    def reporting(name, pages):
        def page(path):
            return pages.get(path)

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                path, _, query = self.path.partition("?")
                if path == "/report":
                    report[name].append(query)
                body = titles["now"] if path == "/title" else page(path) or ""
                self.send_response(200)
                self.send_header("Content-Type", "text/html")
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(body.encode())

            def log_message(self, *args):
                pass

        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        return f"http://127.0.0.1:{server.server_address[1]}"

    # Asks for permission on a click anywhere in its document (WebKitGTK wants one), says who asked
    # and what it got, and shows one notification if it may. Two frames ask on a click too: one
    # from another origin and one from the server's, so the origin is what tells them apart.
    ask = """<body style="margin:0;height:100vh"><script>document.body.onclick = () => (async () => {{
  const before = Notification.permission;
  const result = await Notification.requestPermission();
  document.title = 'permission ' + result;
  await fetch('/report?who={who}&before=' + before + '&result=' + result);
  if (result === 'granted') {{
    const shown = new Notification('{summary}', {{ body: 'gate' }});
    shown.onclick = () => fetch('/report?clicked');
  }}
}})();</script>"""
    other = reporting("b", {"/frame": ask.format(who="other", summary="from-the-other-frame")})
    frame = "position:fixed;top:0;width:200px;height:120px;border:0"
    server = reporting("a", {
        "/same": ask.format(who="same", summary="from-the-same-frame"),
        "/": ask.format(who="server", summary="from-the-server")
        + f"""<iframe src="{other}/frame" style="{frame};left:0"></iframe>
<iframe src="/same" style="{frame};left:240px"></iframe>
<script>const scheme = matchMedia('(prefers-color-scheme: dark)');
const tell = () => fetch('/report?scheme=' + (scheme.matches ? 'dark' : 'light'));
scheme.onchange = tell;
tell();
setInterval(async () => {{
  const next = await (await fetch('/title')).text();
  if (next && document.title !== next) document.title = next;
}}, 200);</script>""",
    })

    service = pathlib.Path(tempfile.mkdtemp(prefix="dozo-notify-"))
    fake = subprocess.Popen([sys.executable, str(pathlib.Path(__file__).with_name("fake_notifications.py")), str(service)])
    wm = subprocess.Popen(["openbox"], stderr=subprocess.DEVNULL)
    work, _, env = sandbox(server, "keep_running=true\n")
    app = None
    try:
        until("the stand-in notification service is up", lambda: (service / "ready").exists())
        app = subprocess.Popen([binary], env=env, stderr=(work / "app.log").open("w"))

        def shown():
            return (service / "shown").read_text().split("\n") if (service / "shown").exists() else []

        def check(what, condition):
            if not condition:
                print(f"FAIL: {what}\n  server: {report['a']}\n  frame: {report['b']}\n  shown: {shown()}")
                print(f"  app stderr:\n{(work / 'app.log').read_text()[-3000:]}")
                sys.exit(2)
            print(f"ok: {what}")

        def asked(who):
            return [r for r in report["a"] + report["b"] if r.startswith(f"who={who}&")]

        def click(x, y):
            subprocess.run(["xdotool", "mousemove", "--window", windows()[0], str(x), str(y), "click", "1"], check=True)

        until("the window is on screen", lambda: len(windows()) == 1)
        time.sleep(1)  # the page and its frames have loaded and listen for clicks
        # Below the menu bar, inside each frame, then on the page itself.
        click(100, 90)
        until("a frame from another origin asked on a click", lambda: asked("other"))
        check("and is denied notifications", asked("other")[0] == "who=other&before=default&result=denied")
        click(340, 90)
        until("a frame from the server's origin asked on a click", lambda: asked("same"))
        check("and is granted them: the origin decides", asked("same")[0] == "who=same&before=default&result=granted")
        click(600, 400)
        until("the server's page asked", lambda: asked("server"))
        check("the server's origin is granted them", asked("server")[0].endswith("&result=granted"))
        until("the server's notification reaches the desktop", lambda: any(" from-the-server" in line for line in shown()))
        check("and nothing from the other origin does", not any("from-the-other-frame" in line for line in shown()))

        # Closing with Keep Running in Background and no tray takes the window off the screen;
        # a click on the notification brings it back, and the page hears the click.
        wmctrl_close()
        until("closing the window takes it off the screen", lambda: not windows())
        ident = next(line.split()[0] for line in shown() if line.endswith(" from-the-server"))
        (service / "click").write_text(ident)
        until("a click on the notification brings the window back", lambda: len(windows()) == 1)
        until("and the page hears the click", lambda: "clicked" in report["a"])

        # The count in front of the title, broken titles and none: the app keeps running and the
        # window keeps its own title.
        for title in ["(3) Gate", "(9999+) Gate", "(99999999999999999999) Gate", "(abc) Gate", "(3 Gate", "(0) Gate", "Gate"]:
            titles["now"] = title
            time.sleep(0.6)
        stays("titles with and without a count leave the app running as Dozo", lambda: app.poll() is None and len(windows()) == 1)

        # The colour at the end of the title is the window's own surface (src/titlebar.rs): it shows
        # where the page paints nothing. A title that is not a colour changes nothing.
        def pixel():
            import gi

            gi.require_version("Gdk", "3.0")
            from gi.repository import Gdk

            root = Gdk.get_default_root_window()
            buf = Gdk.pixbuf_get_from_window(root, 700, 500, 1, 1)
            return tuple(buf.get_pixels()[:3])

        for title, want in [
            ("(2) Gate #fafafa", (250, 250, 250)),
            ("Gate #0e0e10", (14, 14, 16)),
            ("Gate #ffffff", (255, 255, 255)),
            ("Gate #12345", (255, 255, 255)),
            ("Gate", (255, 255, 255)),
        ]:
            titles["now"] = title
            until(f"the window's surface is {want} for the title {title!r}", lambda: pixel() == want, 10)
            # What the web view tells the page about the system's colour scheme: it must follow too,
            # or the "System" theme would stay on the last tone.
            tone = "light" if want[0] > 140 else "dark"
            until(f"the page's prefers-color-scheme is {tone}", lambda: ([r for r in report["a"] if r.startswith("scheme=")] or [""])[-1] == f"scheme={tone}", 10)
            if os.environ.get("GATE_SHOTS") and title.split()[-1].startswith("#"):
                from gi.repository import Gdk

                root = Gdk.get_default_root_window()
                shot = Gdk.pixbuf_get_from_window(root, 0, 0, root.get_width(), root.get_height())
                shot.savev(f"{os.environ['GATE_SHOTS']}/frame-{title.split()[-1][1:]}.png", "png", [], [])
    finally:
        if app:
            app.kill()
        fake.kill()
        wm.kill()


def pointerdown_gate(binary):
    """The web app asks for notifications on the first pointer press or key press of the window
    (apps/web/src/lib/dozo-desktop-notify.ts): WebKitGTK must count that as the person's gesture,
    and the app's answer for the server's origin is the one that counts."""
    report = []

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            path, _, query = self.path.partition("?")
            if path == "/report":
                report.append(query)
            body = """<body style="margin:0;height:100vh"><script>
addEventListener('pointerdown', async () => {
  const result = await Notification.requestPermission();
  fetch('/report?result=' + result);
}, { capture: true, once: true });</script>""" if path == "/" else ""
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body.encode())

        def log_message(self, *args):
            pass

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    site_url = f"http://127.0.0.1:{server.server_address[1]}"
    service = pathlib.Path(tempfile.mkdtemp(prefix="dozo-notify-"))
    fake = subprocess.Popen([sys.executable, str(pathlib.Path(__file__).with_name("fake_notifications.py")), str(service)])
    wm = subprocess.Popen(["openbox"], stderr=subprocess.DEVNULL)
    work, _, env = sandbox(site_url)
    app = None
    try:
        until("the stand-in notification service is up", lambda: (service / "ready").exists())
        app = subprocess.Popen([binary], env=env, stderr=(work / "app.log").open("w"))
        until("the window is on screen", lambda: len(windows()) == 1)
        time.sleep(1)
        subprocess.run(["xdotool", "mousemove", "--window", windows()[0], "600", "400", "click", "1"], check=True)
        until("a pointer press asks for notifications and is granted them", lambda: "result=granted" in report)
    finally:
        if app:
            app.kill()
        fake.kill()
        wm.kill()
        server.shutdown()


def drop_gate(binary):
    """A file dragged in from another program reaches the server's page as a drop with its name
    and contents, as the composer's attachment drop needs (src/file_drop.rs). A real drag over X:
    tests/drag_source.py offers a file the way a file manager does."""
    report = []
    page = """<body style="margin:0;height:100vh;display:flex">
<div id="zone" style="flex:1;background:#333"></div><div style="flex:1"></div><script>
// Takes only a drag of files, by the composer's own test (isFileDrag in apps/web).
const takesFiles = ({ dataTransfer }) => Array.from(dataTransfer.types).includes('Files') ||
  Array.from(dataTransfer.items).some((item) => item.kind === 'file');
const zone = document.getElementById('zone');
zone.addEventListener('dragover', (event) => takesFiles(event) && event.preventDefault());
zone.addEventListener('drop', async (event) => {
  if (!takesFiles(event)) return;
  event.preventDefault();
  const files = Array.from(event.dataTransfer.files);
  const seen = await Promise.all(files.map(async (file) => file.name + ':' + (await file.text()).trim()));
  fetch('/report?files=' + encodeURIComponent(seen.join(',')));
});
setInterval(() => fetch('/alive'), 300);
</script>"""

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            path, _, query = self.path.partition("?")
            report.append(path + ("?" + urllib.parse.unquote(query) if query else ""))
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write((page if path == "/" else "").encode())

        def log_message(self, *args):
            pass

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    work, opened, env = sandbox(f"http://127.0.0.1:{server.server_address[1]}")
    dropped = work / "notes.txt"
    dropped.write_text("dropped\n")
    wm = subprocess.Popen(["openbox"], stderr=subprocess.DEVNULL)
    app = source = None

    def drag_to(x, y):
        # The source sits at the top left; a few steps past GTK's threshold start the drag.
        subprocess.run(["xdotool", "mousemove", "40", "40", "mousedown", "1"], check=True)
        for step in range(1, 6):
            subprocess.run(["xdotool", "mousemove", str(40 + step * 8), str(40 + step * 8)], check=True)
            time.sleep(0.1)
        for nudge in (0, 6, 0):
            subprocess.run(["xdotool", "mousemove", str(x + nudge), str(y)], check=True)
            time.sleep(0.4)
        subprocess.run(["xdotool", "mouseup", "1"], check=True)

    try:
        time.sleep(1)
        app = subprocess.Popen([binary], env=env, stderr=(work / "app.log").open("w"))
        window = the_window()
        subprocess.run(["xdotool", "windowmove", "--sync", window, "0", "0"], check=True)
        until("the page has loaded", lambda: "/alive" in report)
        source = subprocess.Popen(
            [sys.executable, str(pathlib.Path(__file__).with_name("drag_source.py")), str(dropped)],
            stdout=subprocess.PIPE,
            text=True,
        )
        until("the drag source is up", lambda: source.stdout.readline().strip() == "ready")
        subprocess.run(
            ["xdotool", "search", "--name", "^drag source$", "windowmove", "--sync", "0", "0", "windowraise"],
            check=True,
        )
        drag_to(300, 450)
        until("a dropped file reaches the page with its name and contents",
              lambda: "/report?files=notes.txt:dropped" in report)
        # Dropped where the page takes none, the file does not replace the page.
        drag_to(900, 450)
        time.sleep(1)
        count = report.count("/alive")
        until("a file dropped where the page takes none leaves the page in place",
              lambda: report.count("/alive") > count + 3)
        if any(url.startswith("file:") for url in (opened.read_text().split() if opened.exists() else [])):
            print("FAIL: a dropped file was handed to the browser")
            sys.exit(2)
    finally:
        for process in (app, source):
            if process:
                process.kill()
        wm.kill()
        server.shutdown()


def grab_shortcut():
    """Another program holding Ctrl+Shift+Space, as a desktop's own shortcut would: an X connection
    that grabs it (with and without NumLock and CapsLock) and keeps it until closed."""
    import ctypes
    x11 = ctypes.cdll.LoadLibrary("libX11.so.6")
    x11.XOpenDisplay.restype = ctypes.c_void_p
    x11.XOpenDisplay.argtypes = [ctypes.c_char_p]
    x11.XDefaultRootWindow.restype = ctypes.c_ulong
    x11.XDefaultRootWindow.argtypes = [ctypes.c_void_p]
    x11.XKeysymToKeycode.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
    x11.XGrabKey.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_uint, ctypes.c_ulong, ctypes.c_int, ctypes.c_int, ctypes.c_int]
    x11.XSync.argtypes = [ctypes.c_void_p, ctypes.c_int]
    x11.XCloseDisplay.argtypes = [ctypes.c_void_p]
    display = x11.XOpenDisplay(None)
    root = x11.XDefaultRootWindow(display)
    space = x11.XKeysymToKeycode(display, 0x20)
    for extra in (0, 2, 16, 18):  # none, CapsLock, NumLock, both
        x11.XGrabKey(display, space, 1 | 4 | extra, root, 1, 1, 1)  # Shift | Control
    x11.XSync(display, 0)
    return x11, display


def talk_gate(binary):
    """The server's page may use the microphone and nothing else may; Push to Talk reaches that
    page only, brings the window back, and a shortcut held by another program turns it off with a
    message instead of failing silently."""
    report = {"a": [], "b": []}

    def reporting(name, pages):
        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                path, _, query = self.path.partition("?")
                if path == "/report":
                    report[name].append(query)
                self.send_response(200)
                self.send_header("Content-Type", "text/html")
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(pages.get(path, "").encode())

            def log_message(self, *args):
                pass

        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        return f"http://127.0.0.1:{server.server_address[1]}"

    # On a click: the microphone, the camera, then both, each reported as granted or the error's
    # name. The page also reports every push-to-talk event it hears.
    ask = """<body style="margin:0;height:100vh"><script>
addEventListener('dozo-talk-key', (e) => fetch('/report?key=' + e.detail));
document.body.onclick = async () => {{
  for (const [what, wants] of [['audio', {{ audio: true }}], ['video', {{ video: true }}], ['both', {{ audio: true, video: true }}]]) {{
    let result;
    try {{
      const stream = await navigator.mediaDevices.getUserMedia(wants);
      stream.getTracks().forEach((track) => track.stop());
      result = 'granted';
    }} catch (error) {{
      result = error.name;
    }}
    await fetch('/report?who={who}&' + what + '=' + result);
  }}
}};</script>"""
    other = reporting("b", {"/frame": ask.format(who="other")})
    server = reporting("a", {
        "/": ask.format(who="server")
        + f"""<iframe src="{other}/frame" style="position:fixed;top:0;left:0;width:200px;height:120px;border:0"></iframe>""",
    })

    # A sound server of its own with one microphone that plays a tone, on a socket the app finds
    # without a cookie: the app's home is a fresh one.
    socket = pathlib.Path(tempfile.mkdtemp(prefix="dozo-pulse-")) / "native"
    pulse = subprocess.run([
        "pulseaudio", "-n", "--daemonize=yes", "--exit-idle-time=-1",
        f"--load=module-native-protocol-unix socket={socket} auth-anonymous=1",
        "--load=module-sine-source source_name=gate",
    ], capture_output=True, text=True)
    if pulse.returncode != 0:
        print(f"FAIL: pulseaudio did not start: {pulse.stderr.strip()}")
        sys.exit(2)
    os.environ["PULSE_SERVER"] = f"unix:{socket}"
    wm = subprocess.Popen(["openbox"], stderr=subprocess.DEVNULL)
    apps = []
    try:
        work, _, env = sandbox(server, "keep_running=true\npush_to_talk=true\n")
        app = subprocess.Popen([binary], env=env, stderr=(work / "app.log").open("w"))
        apps.append(app)

        def check(what, condition):
            if not condition:
                print(f"FAIL: {what}\n  server: {report['a']}\n  frame: {report['b']}")
                print(f"  app stderr:\n{(work / 'app.log').read_text()[-3000:]}")
                sys.exit(2)
            print(f"ok: {what}")

        def answers(name, who):
            """What `who` got for each request, once it has asked for all three."""
            got = dict(r.split("&", 1)[1].split("=", 1) for r in report[name] if r.startswith(f"who={who}&"))
            return got if "both" in got else None

        def click(x, y):
            subprocess.run(["xdotool", "mousemove", "--window", windows()[0], str(x), str(y), "click", "1"], check=True)

        def shortcut(action):
            subprocess.run(["xdotool", action, "ctrl+shift+space"], check=True)

        until("the window is on screen", lambda: len(windows()) == 1)
        time.sleep(1)  # the page and its frame have loaded
        click(100, 90)
        until("a frame from another origin asked for the microphone and the camera", lambda: answers("b", "other"))
        check("and was given neither", "granted" not in answers("b", "other").values())
        click(600, 400)
        until("the server's page asked for them", lambda: answers("a", "server"))
        got = answers("a", "server")
        check(f"the server's page is given the microphone ({got})", got["audio"] == "granted")
        check("and not the camera, alone or with the microphone", got["video"] != "granted" and got["both"] != "granted")

        shortcut("keydown")
        until("the shortcut down reaches the server's page", lambda: "key=down" in report["a"])
        shortcut("keyup")
        until("and so does up", lambda: "key=up" in report["a"])
        check("the frame from another origin hears neither", not any(r.startswith("key=") for r in report["b"]))
        wmctrl_close()
        until("closing the window takes it off the screen", lambda: not windows())
        shortcut("keydown")
        until("the shortcut brings the window back", lambda: len(windows()) == 1)
        shortcut("keyup")
        until("and the page hears it again", lambda: report["a"].count("key=up") == 2)
        app.kill()
        app.wait()

        # Another program holds the shortcut: the switch goes off, is saved off, and a message
        # says so (a second window titled Dozo).
        x11, display = grab_shortcut()
        work, _, env = sandbox(server, "push_to_talk=true\n")
        app = subprocess.Popen([binary], env=env, stderr=(work / "app.log").open("w"))
        apps.append(app)
        settings = work / "home/.config/dev.ssilistre.dozo/server"
        until("a shortcut held elsewhere turns Push to Talk off and saves it", lambda: "push_to_talk" not in settings.read_text())
        until("and a message says so", lambda: len(windows()) == 2)
        stays("and the app keeps running", lambda: app.poll() is None)
        x11.XCloseDisplay(display)
    finally:
        for app in apps:
            app.kill()
        wm.kill()
        subprocess.run(["pactl", "exit"], capture_output=True)
        os.environ.pop("PULSE_SERVER", None)


def bridge_gate(binary):
    """The server's page reads the app's switches and sets what it may at once through its bridge
    (src/page_bridge.rs); a frame inside it, from another origin or its own, has no bridge; a bad
    request changes nothing; a switch the page may only ask for opens one question in a window of
    the app's own, which Enter cancels, which is not asked again soon after, and which Turn On
    carries out; a burst of calls is cut off; and after Change Server the new server's page has the
    bridge."""
    report = {"a": [], "b": []}
    steps = {"now": "wait"}

    def reporting(name, pages):
        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                path, _, query = self.path.partition("?")
                if path == "/report":
                    report[name].append(urllib.parse.parse_qs(query))
                body = steps["now"] if path == "/step" else pages.get(path, "")
                self.send_response(200)
                self.send_header("Content-Type", "text/html")
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(body.encode())

            def log_message(self, *args):
                pass

        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        return f"http://127.0.0.1:{server.server_address[1]}"

    # A frame reports what it can see, and then tries to call the app the way the page's own bridge
    # does: its own `window.ipc` and `__TAURI_INTERNALS__`, the top page's, and the raw channel.
    # `desktop_settings` answers the state to the page and null to anyone refused.
    frame = """<script>
(async () => {
  let up;
  try { up = typeof top.dozoDesktop; } catch (error) { up = error.name; }
  const calls = {};
  const attempt = async (name, run) => {
    try {
      const answer = await run();
      calls[name] = answer === null ? 'null' : typeof answer === 'object' ? 'state' : String(answer);
    } catch (error) { calls[name] = 'threw:' + error.name; }
  };
  const message = JSON.stringify({ cmd: 'desktop_settings', payload: { seen: null } });
  await attempt('ownIpc', () => window.ipc.postMessage(message));
  await attempt('ownInvoke', () => window.__TAURI_INTERNALS__.invoke('desktop_settings', { seen: null }));
  await attempt('topInvoke', () => top.__TAURI_INTERNALS__.invoke('desktop_settings', { seen: null }));
  await attempt('topIpc', async () => { await top.ipc.postMessage(message); return 'sent'; });
  await attempt('raw', async () => (await fetch('ipc://localhost/desktop_settings',
    { method: 'POST', body: JSON.stringify({ seen: null }) })).status);
  fetch('/report?' + new URLSearchParams({ who: '{who}', bridge: typeof window.dozoDesktop,
    internals: typeof window.__TAURI_INTERNALS__, up, calls: JSON.stringify(calls) }));
})();
</script>"""
    # Site B: a frame inside A's page, and later the server the person changes to.
    other = reporting("b", {
        "/frame": frame.replace("{who}", "other"),
        "/": """<script>
(async () => {
  const bridge = window.dozoDesktop;
  const state = bridge ? await bridge.settings(null) : null;
  fetch('/report?' + new URLSearchParams({ who: 'new-server', state: JSON.stringify(state) }));
})();
</script>""",
    })
    server = reporting("a", {
        "/same": frame.replace("{who}", "same"),
        "/": f"""<body><iframe src="{other}/frame"></iframe><iframe src="/same"></iframe><script>
const report = (what) => fetch('/report?' + new URLSearchParams(what));
const step = async (name) => {{
  while ((await (await fetch('/step')).text()) !== name) await new Promise((go) => setTimeout(go, 200));
}};
(async () => {{
  const bridge = window.dozoDesktop;
  report({{ who: 'page', bridge: typeof bridge }});
  if (!bridge) return;
  const first = await bridge.settings(null);
  report({{ step: 'read', state: JSON.stringify(first) }});
  const answers = [
    await bridge.set('pushToTalk', true),
    await bridge.set('openAtLogin', 'yes'),
    await bridge.set('relay', true),
    await bridge.set('PushToTalk', false),
    await bridge.open('back-up'),
  ];
  report({{ step: 'answers', answers: JSON.stringify(answers) }});
  const second = await bridge.settings(first);
  report({{ step: 'after', state: JSON.stringify(second) }});
  await bridge.set('keepRunning', true);
  await bridge.set('keepRunning', true);
  report({{ step: 'asked' }});
  await step('again');
  await bridge.set('keepRunning', true);
  report({{ step: 'asked-again' }});
  await step('allow');
  await bridge.set('openAtLogin', true);
  report({{ step: 'asked-allow' }});
  await step('burst');
  const burst = await Promise.all(Array.from({{ length: 30 }}, () => bridge.settings(null)));
  report({{ step: 'burst', refused: String(burst.filter((answer) => answer === null).length) }});
  await step('change');
  await new Promise((go) => setTimeout(go, 1500));
  await bridge.open('changeServer');
}})();
</script></body>""",
    })
    wm = subprocess.Popen(["openbox"], stderr=subprocess.DEVNULL)
    app = None
    try:
        work, _, env = sandbox(server)
        app = subprocess.Popen([binary], env=env, stderr=(work / "app.log").open("w"))
        settings = work / "home/.config/dev.ssilistre.dozo/server"

        def check(what, condition):
            if not condition:
                print(f"FAIL: {what}\n  server: {report['a']}\n  frame: {report['b']}")
                print(f"  app stderr:\n{(work / 'app.log').read_text()[-3000:]}")
                sys.exit(2)
            print(f"ok: {what}")

        def got(name, key, value):
            return next((r for r in report[name] if r.get(key) == [value]), None)

        def state(name):
            return json.loads(got("a", "step", name)["state"][0])

        def switches(name):
            return {entry["key"]: entry["on"] for entry in state(name)["switches"]}

        until("the server's page has the bridge", lambda: got("a", "who", "page"))
        check("it is the app's", got("a", "who", "page")["bridge"] == ["object"])
        until("and reads the switches", lambda: got("a", "step", "read"))
        check("with the version", state("read")["version"].count(".") == 2)
        check("Push to Talk is off", switches("read").get("pushToTalk") is False)
        until("a frame from another origin has loaded", lambda: got("b", "who", "other"))
        other_frame = got("b", "who", "other")
        check(f"and has no bridge and no way to the app ({other_frame})",
              other_frame["bridge"] == ["undefined"] and other_frame["internals"] == ["undefined"]
              and other_frame["up"] == ["SecurityError"])
        until("a frame of the server's own has loaded", lambda: got("a", "who", "same"))
        check("and has no bridge of its own", got("a", "who", "same")["bridge"] == ["undefined"])
        # Real calls from the frames, not only what they can see. A call that got the state back is
        # the one thing a frame must not get.
        other_calls = json.loads(other_frame["calls"][0])
        check(f"a frame from another origin got no answer to desktop_settings ({other_calls})",
              "state" not in other_calls.values())
        same_calls = json.loads(got("a", "who", "same")["calls"][0])
        check(f"a frame of the server's own, through its own channel, got none ({same_calls})",
              all(same_calls[name] != "state" for name in ("ownIpc", "ownInvoke", "raw")))
        # Through the top page's channel it is the same page, the same trust: reported as it is.
        print(f"info: a same-origin frame through the top page's channel: "
              f"invoke={same_calls['topInvoke']} ipc={same_calls['topIpc']}")
        until("the page changed a switch", lambda: got("a", "step", "after"))
        check("every write answers the same nothing",
              json.loads(got("a", "step", "answers")["answers"][0]) == [None] * 5)
        check("Push to Talk is on at once", switches("after").get("pushToTalk") is True)
        check("and saved", "push_to_talk=true" in settings.read_text())
        check("a wrong type, an unknown name or another case changed nothing",
              "open_at_login=false" in settings.read_text() and "relay" not in settings.read_text())
        until("the page asked for Keep Running in Background", lambda: got("a", "step", "asked"))
        until("the app asks the person in a window of its own", lambda: len(windows()) == 2)
        stays("only one, though the page asked twice", lambda: len(windows()) == 2, seconds=2)
        check("nothing is turned on before an answer", "keep_running=true" not in settings.read_text())
        subprocess.run(["xdotool", "key", "Return"], check=True)
        until("Enter cancels the question", lambda: len(windows()) == 1)
        stays("and Keep Running in Background stays off",
              lambda: "keep_running=true" not in settings.read_text())
        steps["now"] = "again"
        until("the page asked again", lambda: got("a", "step", "asked-again"))
        stays("a switch just refused is not asked about again", lambda: len(windows()) == 1, seconds=12)
        steps["now"] = "allow"
        until("the page asked for Open at Login", lambda: got("a", "step", "asked-allow"))
        until("the app asks", lambda: len(windows()) == 2)
        time.sleep(1.5)  # Turn On answers only after a moment in front
        subprocess.run(["xdotool", "key", "Tab", "space"], check=True)
        until("Turn On closes the question", lambda: len(windows()) == 1)
        until("and Open at Login is on and saved", lambda: "open_at_login=true" in settings.read_text())
        steps["now"] = "burst"
        until("the page sent a burst of calls", lambda: got("a", "step", "burst"))
        refused = int(got("a", "step", "burst")["refused"][0])
        check(f"and the app answered only some of them ({30 - refused} of 30)", 15 <= refused < 30)
        steps["now"] = "change"
        time.sleep(4)  # the page opens Change Server, whose address field has the focus
        subprocess.run(["xdotool", "key", "ctrl+a"], check=True)
        subprocess.run(["xdotool", "type", "--delay", "20", other], check=True)
        subprocess.run(["xdotool", "key", "Return"], check=True)
        until("the new server's page has loaded", lambda: got("b", "who", "new-server"), seconds=40)
        check("and reads through the bridge", got("b", "who", "new-server")["state"] != ["null"])
        check("the new server is saved", settings.read_text().startswith(other))
    finally:
        if app:
            app.kill()
        wm.kill()


def unreachable_gate(binary):
    """A server out of reach gives the app's "Can't reach" screen, not the web view's own error page
    (src/load_failed.rs), and its Try again loads the server once it answers. The error page has
    nothing a key can press, so only the app's screen gets the server its request."""
    taken = socket.socket()
    taken.bind(("127.0.0.1", 0))
    port = taken.getsockname()[1]
    taken.close()  # nothing listens there now: the connection is refused
    wm = subprocess.Popen(["openbox"], stderr=subprocess.DEVNULL)
    work, _, env = sandbox(f"http://127.0.0.1:{port}")
    app, server = None, None
    asked = []
    try:
        app = subprocess.Popen([binary], env=env, stderr=(work / "app.log").open("w"))
        window = the_window()
        time.sleep(5)  # the load has failed by now

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                asked.append(self.path)
                self.send_response(200)
                self.send_header("Content-Type", "text/html")
                self.end_headers()
                self.wfile.write(b"<p>up</p>")

            def log_message(self, *args):
                pass

        server = http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        subprocess.run(["xdotool", "windowactivate", "--sync", window], check=False)
        # Try again is the screen's first button.
        subprocess.run(["xdotool", "key", "Tab", "Return"], check=True)
        until("Try again on the app's screen loads the server once it answers", lambda: "/" in asked, 15)
    finally:
        if app:
            app.kill()
        if server:
            server.shutdown()
        wm.kill()


def download_gate(binary):
    """A download lands in ~/Downloads under a free name, not in the app's working folder, when the
    system names no Downloads folder (no user-dirs.dirs, as on a fresh install): the web view would
    otherwise fall back to the working folder (src/main.rs, download_path)."""

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(200)
            if self.path == "/report.txt":
                self.send_header("Content-Type", "text/plain")
                self.send_header("Content-Disposition", 'attachment; filename="report.txt"')
                self.end_headers()
                self.wfile.write(b"new")
            else:
                self.send_header("Content-Type", "text/html")
                self.end_headers()
                self.wfile.write(b"<script>setTimeout(() => { location.href = '/report.txt' }, 1000)</script>")

        def log_message(self, *args):
            pass

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    work, _, env = sandbox(f"http://127.0.0.1:{server.server_address[1]}")
    downloads = work / "home/Downloads"
    downloads.mkdir()
    (downloads / "report.txt").write_text("old")
    cwd = work / "app"
    cwd.mkdir()
    app = None
    try:
        app = subprocess.Popen([binary], env=env, cwd=cwd, stderr=(work / "app.log").open("w"))
        saved = downloads / "report (1).txt"
        until("a download lands in ~/Downloads under a free name", lambda: saved.exists() and saved.read_text() == "new")
        if (downloads / "report.txt").read_text() != "old":
            print("FAIL: the download overwrote a file in ~/Downloads")
            sys.exit(2)
        if list(cwd.iterdir()):
            print(f"FAIL: the download went to the working folder too: {list(cwd.iterdir())}")
            sys.exit(2)
        print("ok: nothing lands in the working folder and the older file is kept")
    finally:
        if app:
            app.kill()
        server.shutdown()


def language_gate(binary):
    """The app's own screens in the system's language (src/words.rs, ui/words.js): the server on
    this computer that could not be downloaded, the screen to choose a server, and a server out of
    reach, in Turkish and then in English, kept as pictures in GATE_SHOTS. Each screen must look
    different in the two languages."""
    shots = os.environ.get("GATE_SHOTS")
    if not shots:
        print("skip: the language screens (GATE_SHOTS is not set)")
        return
    import gi

    gi.require_version("Gdk", "3.0")
    from gi.repository import Gdk

    def shot(name):
        root = Gdk.get_default_root_window()
        picture = Gdk.pixbuf_get_from_window(root, 0, 0, root.get_width(), root.get_height())
        picture.savev(f"{shots}/{name}.png", "png", [], [])
        return picture.get_pixels()

    taken = socket.socket()
    taken.bind(("127.0.0.1", 0))
    closed = f"http://127.0.0.1:{taken.getsockname()[1]}"
    taken.close()  # nothing listens there: the download and the server are refused
    wm = subprocess.Popen(["openbox"], stderr=subprocess.DEVNULL)
    seen = {}
    app = None
    try:
        for locale in ["tr_TR.UTF-8", "en_US.UTF-8"]:
            lang = locale[:2]

            def launch(settings=""):
                work, _, env = sandbox(closed, settings)
                env.pop("LANGUAGE", None)
                env.update(LANG=locale, LC_ALL=locale, DOZO_SERVER_MANIFEST=f"{closed}/manifest.json")
                return subprocess.Popen([binary], env=env, stderr=(work / "app.log").open("w"))

            app = launch("this_computer=true\n")
            window = the_window()
            time.sleep(10)  # the download has failed by now
            seen[f"{lang}-local-failed"] = shot(f"{lang}-local-failed")
            subprocess.run(["xdotool", "windowactivate", "--sync", window], check=False)
            # Change server is the failed screen's second button.
            subprocess.run(["xdotool", "key", "Tab", "Tab", "Return"], check=True)
            time.sleep(2)
            seen[f"{lang}-choose"] = shot(f"{lang}-choose")
            app.kill()
            app.wait()
            app = launch()
            the_window()
            time.sleep(6)  # the load has failed by now
            seen[f"{lang}-unreachable"] = shot(f"{lang}-unreachable")
            app.kill()
            app.wait()
        for screen in ["local-failed", "choose", "unreachable"]:
            if seen[f"tr-{screen}"] == seen[f"en-{screen}"]:
                print(f"FAIL: the {screen} screen is the same in Turkish and English")
                sys.exit(2)
            print(f"ok: the {screen} screen differs in Turkish and English ({shots})")
    finally:
        if app:
            app.kill()
        wm.kill()


def zoom_gate(binary):
    """Ctrl with =, - and 0, on the number pad too and on a Turkish layout, zooms the window's page
    in browser steps; the page keeps its other shortcuts and never sees these; the level is saved
    and back after a restart; and the app's own screen zooms and resets the same way."""
    shots = pathlib.Path("gate-shots")
    shots.mkdir(exist_ok=True)
    report = []

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            path, _, query = self.path.partition("?")
            if path == "/report":
                report.append(urllib.parse.parse_qs(query))
            body = PAGE if path == "/" else ""
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body.encode())

        def log_message(self, *args):
            pass

    # The page reports its width in CSS pixels (the window's width over the zoom) and the keys its
    # own handler gets.
    PAGE = """<body style="margin:0;background:#202020;color:#eee;font:24px sans-serif">
<h1 style="margin:40px">Zoom</h1><p style="margin:40px">The quick brown fox.</p><script>
const report = (what) => fetch('/report?' + new URLSearchParams(what));
setInterval(() => report({ w: innerWidth, d: devicePixelRatio }), 250);
addEventListener('keydown', (event) => report({ key: event.key, code: event.code }));
</script></body>"""
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    origin = f"http://127.0.0.1:{server.server_address[1]}"
    wm = subprocess.Popen(["openbox"], stderr=subprocess.DEVNULL)
    work, _, env = sandbox(origin)
    settings = pathlib.Path(env["HOME"]) / ".config/dev.ssilistre.dozo/server"
    apps = []

    def start():
        report.clear()
        app = subprocess.Popen([binary], env=env, stderr=(work / "app.log").open("a"))
        apps.append(app)
        window = the_window()
        until("the page reports its width", lambda: any("w" in r for r in report))
        return app, window

    def width():
        return int([r for r in report if "w" in r][-1]["w"][0])

    base = []

    def zoomed(percent):
        """The page is at `percent`: its width is the base width over the zoom."""
        def check():
            if not any("w" in r for r in report):
                return False
            return abs(base[0] / width() - percent / 100) < 0.02
        return check

    def press(window, *keys):
        subprocess.run(["xdotool", "windowactivate", "--sync", window], check=False)
        for key in keys:
            subprocess.run(["xdotool", "key", "--clearmodifiers", key], check=True)
            time.sleep(0.3)

    def saved():
        lines = [l for l in settings.read_text().splitlines() if l.startswith("zoom=")]
        return lines[0] if lines else None

    def shot(name):
        subprocess.run(["import", "-window", "root", str(shots / f"{name}.png")], check=False)

    try:
        time.sleep(1)
        app, window = start()
        time.sleep(1)
        base.append(width())
        print(f"ok: the page is {base[0]} CSS pixels wide at 100% (devicePixelRatio "
              f"{[r for r in report if 'd' in r][-1]['d'][0]})")
        shot("zoom-100-page")
        # The page's own handler: a key that is not zoom reaches it, the zoom keys never do.
        press(window, "ctrl+k")
        until("the page's own shortcut keys still reach it", lambda: any(r.get("key") == ["k"] for r in report), 10)
        press(window, "ctrl+equal")
        until("Ctrl+= zooms in one step (110%)", zoomed(110), 10)
        until("and the level is saved", lambda: saved() == "zoom=110", 5)
        press(window, "ctrl+minus", "ctrl+minus")
        until("Ctrl+- twice zooms out two steps (90%)", zoomed(90), 10)
        press(window, "ctrl+0")
        until("Ctrl+0 is back to 100%", zoomed(100), 10)
        until("and 100% is saved as no line", lambda: saved() is None, 5)
        press(window, "ctrl+KP_Add", "ctrl+KP_Add")
        until("the number pad's + zooms in (125%)", zoomed(125), 10)
        press(window, "ctrl+KP_Subtract")
        until("the number pad's - zooms out (110%)", zoomed(110), 10)
        press(window, "ctrl+KP_0")
        until("the number pad's 0 is back to 100%", zoomed(100), 10)
        # A Turkish Q keyboard: + is Shift+4 and = is Shift+0; - has a key of its own.
        subprocess.run(["setxkbmap", "tr"], check=True)
        try:
            press(window, "ctrl+shift+4")
            until("on a Turkish layout Ctrl+Shift+4 (+) zooms in (110%)", zoomed(110), 10)
            press(window, "ctrl+shift+0")
            until("and Ctrl+Shift+0 (=) too (125%)", zoomed(125), 10)
            press(window, "ctrl+minus")
            until("and Ctrl+- zooms out (110%)", zoomed(110), 10)
        finally:
            subprocess.run(["setxkbmap", "us"], check=True)
        if any(r.get("key", [""])[0] in ("+", "=", "-", "0") or r.get("code", [""])[0].startswith("Numpad")
               for r in report):
            print(f"FAIL: the page got a zoom key: {[r for r in report if 'key' in r]}")
            sys.exit(2)
        print("ok: the page never got a zoom key")
        # Up to the top and no further.
        press(window, *["ctrl+equal"] * 9)
        until("zoom stops at 300%", zoomed(300), 10)
        press(window, "ctrl+0", "ctrl+equal", "ctrl+equal", "ctrl+equal")
        until("150% for the restart", zoomed(150), 10)
        until("and 150% is saved", lambda: saved() == "zoom=150", 5)
        shot("zoom-150-page")
        app.kill()
        app.wait()
        app, window = start()
        until("after a restart the page opens at 150%", zoomed(150), 10)
        shot("zoom-150-after-restart")
        app.kill()
        app.wait()

        # The app's own screen: a server that is not there gives "Can't reach", at the saved zoom.
        taken = socket.socket()
        taken.bind(("127.0.0.1", 0))
        port = taken.getsockname()[1]
        taken.close()
        text = settings.read_text().splitlines()
        settings.write_text("\n".join([f"http://127.0.0.1:{port}/"] + text[1:]) + "\n")
        app = subprocess.Popen([binary], env=env, stderr=(work / "app.log").open("a"))
        apps.append(app)
        window = the_window()
        time.sleep(6)  # the load has failed and the app's screen shows
        shot("zoom-150-app-screen")
        press(window, "ctrl+0")
        until("Ctrl+0 on the app's own screen is back to 100%", lambda: saved() is None, 10)
        time.sleep(1)
        shot("zoom-100-app-screen")
        press(window, "ctrl+equal")
        until("and Ctrl+= there zooms in", lambda: saved() == "zoom=110", 10)
    finally:
        for app in apps:
            app.kill()
        server.shutdown()
        wm.kill()


def screenshot(name):
    """The whole screen into GATE_SHOTS, when it is set."""
    if not os.environ.get("GATE_SHOTS"):
        return
    import gi

    gi.require_version("Gdk", "3.0")
    from gi.repository import Gdk

    root = Gdk.get_default_root_window()
    shot = Gdk.pixbuf_get_from_window(root, 0, 0, root.get_width(), root.get_height())
    shot.savev(f"{os.environ['GATE_SHOTS']}/{name}.png", "png", [], [])


def delete_gate(binary):
    """Delete Local Server Data… from the Settings window (src/local_delete.rs), with a server chosen
    elsewhere and the server's folder left from before: the system's question, which Enter and
    Escape cancel, then Delete, which removes that folder and nothing else."""
    seen["delete"] = []
    page = site("delete", {"/": "<p>A server without the Desktop app section.</p>"})
    # In Turkish, the language the web app may report (`language=`), so the question is seen in it.
    work, _, env = sandbox(page, "language=tr\n")
    folder = work / "home/.local/share/dev.ssilistre.dozo/local-server"
    (folder / "pgdata").mkdir(parents=True)
    (folder / "pgdata/table").write_bytes(bytes(3 * 1024 * 1024))
    (folder / "data").mkdir()
    (folder / "data/chat.txt").write_text("hello")
    (folder / "before-update/1").mkdir(parents=True)
    # A backup the person saved, which a link inside the folder points to.
    saved = work / "Documents"
    saved.mkdir()
    (saved / "Dozo.dozobackup").write_text("a backup")
    (folder / "linked").symlink_to(saved)
    config = work / "home/.config/dev.ssilistre.dozo"
    (config / "devices").mkdir()
    (config / "devices/kept").write_text("another server's")
    chosen = (config / "server").read_text()
    wm = subprocess.Popen(["openbox"], stderr=subprocess.DEVNULL)
    app = None

    def settings():
        out = subprocess.run(["xdotool", "search", "--onlyvisible", "--name", "^Ayarlar$"],
                             capture_output=True, text=True).stdout
        return out.split()

    def intact():
        return (folder / "pgdata/table").stat().st_size == 3 * 1024 * 1024 and (folder / "linked").is_symlink()

    def ask():
        """A fresh Settings window, its last row (the only action besides Change Server…), the question."""
        for window in settings():
            subprocess.run(["wmctrl", "-i", "-c", window])
        until("no Settings window", lambda: not settings())
        main = the_window()
        subprocess.run(["xdotool", "windowactivate", "--sync", main, "key", "ctrl+comma"], check=True)
        # The page has no section, so the app's own window opens after a moment.
        until("the Settings window opens", lambda: len(settings()) == 1, 15)
        time.sleep(1.5)
        screenshot("delete-settings")
        subprocess.run(["xdotool", "windowactivate", "--sync", settings()[0]], check=True)
        subprocess.run(["xdotool", "key", "shift+Tab", "Return"], check=True)
        until("the system asks before deleting", lambda: len(windows()) == 2, 15)
        time.sleep(1)

    try:
        time.sleep(1)  # the window manager is up before the first window
        app = subprocess.Popen([binary], env=env, stderr=(work / "app.log").open("w"))
        until("the server's page is shown", lambda: "/" in seen["delete"], 30)
        ask()
        screenshot("delete-question")
        stays("nothing is deleted while it asks", intact, seconds=1)
        subprocess.run(["xdotool", "key", "Return"], check=True)
        until("Enter cancels", lambda: len(windows()) == 1)
        stays("and nothing is deleted", intact)
        ask()
        subprocess.run(["xdotool", "key", "Escape"], check=True)
        until("Escape cancels", lambda: len(windows()) == 1)
        stays("and nothing is deleted", intact)
        ask()
        subprocess.run(["xdotool", "key", "Tab", "Return"], check=True)
        until("Delete removes the server's folder", lambda: not folder.exists(), 20)
        stays("without asking anything more", lambda: len(windows()) == 1)
        for what, ok in [
            ("the backup the link pointed to stays", (saved / "Dozo.dozobackup").read_text() == "a backup"),
            ("another server's settings stay", (config / "devices/kept").exists()),
            ("the chosen server stays chosen", (config / "server").read_text() == chosen),
            ("the app runs on", app.poll() is None),
        ]:
            if not ok:
                print(f"FAIL: {what}\n  app stderr:\n{(work / 'app.log').read_text()[-3000:]}")
                sys.exit(2)
            print(f"ok: {what}")
        for window in settings():
            subprocess.run(["wmctrl", "-i", "-c", window])
        subprocess.run(["xdotool", "windowactivate", "--sync", the_window(), "key", "ctrl+comma"], check=True)
        until("Settings opens again", lambda: len(settings()) == 1, 15)
        time.sleep(1.5)
        screenshot("delete-after")
    finally:
        if app:
            app.kill()
        wm.kill()


def question_gate(binary):
    """Let Bots Use This Computer, asked for by the server's page and turned on in the app's window:
    the system's own question (src/question.rs), which Enter refuses, then Allow, which alone saves
    the choice."""
    step["now"] = "wait"
    page = site("question", {"/": """<script>
(async () => {
  for (const turn of ['first', 'second']) {
    while ((await (await fetch('/step')).text()) !== turn) await new Promise((go) => setTimeout(go, 200));
    await window.dozoDesktop.set('thisComputer', true);
  }
})();
</script>"""})
    work, _, env = sandbox(page, "language=en\n")
    consents = work / "home/.config/dev.ssilistre.dozo/devices"
    wm = subprocess.Popen(["openbox"], stderr=subprocess.DEVNULL)
    app = None

    def asked():
        out = subprocess.run(["xdotool", "search", "--onlyvisible", "--name", "^Allow bots to use this computer"],
                             capture_output=True, text=True).stdout
        return out.split()

    def allowed():
        return consents.is_dir() and any(consents.iterdir())

    def ask(turn):
        step["now"] = turn
        until("the app asks in its own window", lambda: len(windows()) == 2)
        time.sleep(1.5)  # Turn On answers only after a moment in front
        subprocess.run(["xdotool", "key", "Tab", "space"], check=True)
        until("then the system asks", lambda: len(asked()) == 1)
        time.sleep(1)

    try:
        time.sleep(1)  # the window manager is up before the first window
        app = subprocess.Popen([binary], env=env, stderr=(work / "app.log").open("w"))
        until("the server's page is shown", lambda: "/step" in seen["question"])
        ask("first")
        screenshot("allow-bots-question")
        subprocess.run(["xdotool", "key", "Return"], check=True)
        until("Enter closes the question", lambda: not asked())
        stays("and bots are not let use this computer", lambda: not allowed())
        time.sleep(10)  # the page may not ask again sooner (src/page_bridge.rs, QUESTION_GAP)
        ask("second")
        subprocess.run(["xdotool", "key", "Tab", "Return"], check=True)
        until("Allow lets them", allowed)
    finally:
        if app:
            app.kill()
        wm.kill()


def wmctrl_close():
    subprocess.run(["wmctrl", "-c", "Dozo"], check=True)


def main():
    binary = os.path.abspath(sys.argv[1])
    b = site(
        "b",
        {
            # The frame says it ran, then tries to open a mail app without a click.
            "/frame": "<script>fetch('/frame-ok').then(() => "
            "{ location.href = 'mailto:nobody@example.invalid' })</script>",
        },
    )
    a = site(
        "a",
        {
            # A link over the top of the page, a frame from B, and a script the test steers.
            "/": f"""<body style="margin:0">
<a href="{b}/clicked" style="position:absolute;top:0;left:0;width:400px;height:80px;
display:block;background:#333">out</a>
<iframe src="{b}/frame" style="position:absolute;top:120px;left:0"></iframe>
<script>
setInterval(async () => {{
  const now = await (await fetch('/step')).text();
  if (now === 'away') location.href = '{b}/script-away';
  if (now === 'same') location.href = '/next';
}}, 300);
</script></body>""",
            "/next": "<script>fetch('/next-ok')</script>",
        },
    )

    work, opened, env = sandbox(a)
    log = work / "app.log"
    app = subprocess.Popen([binary], env=env, stderr=log.open("w"))

    def wait(what, check, seconds=30):
        end = time.time() + seconds
        while time.time() < end:
            if check():
                print(f"ok: {what}")
                return
            time.sleep(0.2)
        fail(f"timed out: {what}")

    def outside():
        return opened.read_text().split() if opened.exists() else []

    def fail(message):
        print(f"FAIL: {message}\n  site A: {seen['a']}\n  site B: {seen['b']}\n  opened: {outside()}")
        print(f"  app exit: {app.poll()}\n  app stderr:\n{log.read_text()[-3000:]}")
        app.kill()
        sys.exit(2)

    try:
        wait("a frame from another site loads and runs", lambda: "/frame-ok" in seen["b"])
        # Menu bar (about 25 px) above the page, no window manager: the link is near the top.
        subprocess.run(["xdotool", "mousemove", "200", "65", "click", "1"], check=True)
        wait("a clicked link to another site opens in the browser", lambda: f"{b}/clicked" in outside())
        time.sleep(1)
        if "/clicked" in seen["b"]:
            fail("the clicked link was requested by the app")
        if any(url.startswith("mailto:") for url in outside()):
            fail("a frame opened a mail app without a click")
        step["now"] = "away"
        wait("the page's script asks for another site", lambda: "/script-away" in seen["b"])
        count = seen["a"].count("/step")
        wait("the page stays after that", lambda: seen["a"].count("/step") > count + 3)
        wait("and that site opens in the browser", lambda: f"{b}/script-away" in outside())
        step["now"] = "same"
        wait("a page on the same server loads", lambda: "/next-ok" in seen["a"])
        app.kill()
        app.wait()
        background_gate(binary, a)
        notify_gate(binary)
        pointerdown_gate(binary)
        talk_gate(binary)
        bridge_gate(binary)
        drop_gate(binary)
        unreachable_gate(binary)
        download_gate(binary)
        language_gate(binary)
        zoom_gate(binary)
        delete_gate(binary)
        question_gate(binary)
        print("linux gate: PASS")
    finally:
        app.kill()


if __name__ == "__main__":
    main()
