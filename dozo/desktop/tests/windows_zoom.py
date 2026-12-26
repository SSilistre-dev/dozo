"""Zoom keys in the Windows app (src/zoom.rs), as tests/linux_gate.py checks them on Linux.

Usage: python tests/windows_zoom.py <path to dozo-desktop.exe>
Ctrl with =, -, 0 and the number pad's +, - and 0, and on a Turkish layout Ctrl+Shift+4 (+), change
the page's zoom in steps; the page keeps its other keys and never sees these; the level survives a
restart. Keys are sent with SendInput to the app's window; screenshots go to gate-shots/.
Exit 0 pass, 2 fail.
"""

import ctypes
import http.server
import os
import pathlib
import subprocess
import sys
import threading
import time
import urllib.parse
from ctypes import wintypes

user32 = ctypes.WinDLL("user32", use_last_error=True)
user32.SetProcessDPIAware()
report = []
shots = pathlib.Path("gate-shots")
shots.mkdir(exist_ok=True)

# The page reports its width in CSS pixels (the window's width over the zoom) and the keys its own
# handler gets.
PAGE = """<body style="margin:0;background:#202020;color:#eee;font:24px sans-serif">
<h1 style="margin:40px">Zoom</h1><p style="margin:40px">The quick brown fox.</p><script>
const report = (what) => fetch('/report?' + new URLSearchParams(what));
setInterval(() => report({ w: innerWidth, d: devicePixelRatio }), 250);
addEventListener('keydown', (event) => report({ key: event.key, code: event.code }));
</script></body>"""


class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        path, _, query = self.path.partition("?")
        if path == "/report":
            report.append(urllib.parse.parse_qs(query))
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write((PAGE if path == "/" else "").encode())

    def log_message(self, *args):
        pass


class KEYBDINPUT(ctypes.Structure):
    _fields_ = [("wVk", wintypes.WORD), ("wScan", wintypes.WORD), ("dwFlags", wintypes.DWORD),
                ("time", wintypes.DWORD), ("dwExtraInfo", ctypes.c_size_t)]


class MOUSEINPUT(ctypes.Structure):
    _fields_ = [("dx", wintypes.LONG), ("dy", wintypes.LONG), ("mouseData", wintypes.DWORD),
                ("dwFlags", wintypes.DWORD), ("time", wintypes.DWORD), ("dwExtraInfo", ctypes.c_size_t)]


class _U(ctypes.Union):
    _fields_ = [("ki", KEYBDINPUT), ("mi", MOUSEINPUT)]


class INPUT(ctypes.Structure):
    _fields_ = [("type", wintypes.DWORD), ("u", _U)]


VK = {"ctrl": 0x11, "shift": 0x10, "=": 0xBB, "-": 0xBD, "0": 0x30, "4": 0x34, "k": 0x4B,
      "KP_Add": 0x6B, "KP_Subtract": 0x6D, "KP_0": 0x60}


def key(*combos):
    for combo in combos:
        parts = combo.split("+")
        items = []
        for vk, flags in [(VK[p], 0) for p in parts] + [(VK[p], 2) for p in reversed(parts)]:
            item = INPUT(type=1)
            item.u.ki = KEYBDINPUT(vk, 0, flags, 0, 0)
            items.append(item)
        user32.SendInput(len(items), (INPUT * len(items))(*items), ctypes.sizeof(INPUT))
        time.sleep(0.3)


def window_of(pid):
    found = []
    each = ctypes.WINFUNCTYPE(ctypes.c_bool, wintypes.HWND, wintypes.LPARAM)

    def visit(hwnd, _):
        owner = wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(owner))
        if owner.value == pid and user32.IsWindowVisible(hwnd):
            rect = wintypes.RECT()
            user32.GetClientRect(hwnd, ctypes.byref(rect))
            found.append((rect.right * rect.bottom, hwnd))
        return True

    user32.EnumWindows(each(visit), 0)
    return max(found)[1] if found else None


def focus(hwnd):
    """In front, and a click in the page so the web view has the keys."""
    user32.ShowWindow(hwnd, 9)
    user32.SetForegroundWindow(hwnd)
    rect = wintypes.RECT()
    user32.GetClientRect(hwnd, ctypes.byref(rect))
    point = wintypes.POINT(rect.right // 2, rect.bottom // 2)
    user32.ClientToScreen(hwnd, ctypes.byref(point))
    user32.SetCursorPos(point.x, point.y)
    user32.mouse_event(2, 0, 0, 0, 0)
    user32.mouse_event(4, 0, 0, 0, 0)
    time.sleep(0.5)


def layout(hwnd, klid):
    """Asks the window to type with the keyboard layout `klid` (e.g. 0000041F, Turkish Q)."""
    hkl = user32.LoadKeyboardLayoutW(klid, 1)
    user32.PostMessageW(hwnd, 0x0050, 0, hkl)  # WM_INPUTLANGCHANGEREQUEST
    time.sleep(1)


def shot(name):
    script = (
        "Add-Type -AssemblyName System.Windows.Forms,System.Drawing;"
        "$b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds;"
        "$i=New-Object System.Drawing.Bitmap $b.Width,$b.Height;"
        "$g=[System.Drawing.Graphics]::FromImage($i);$g.CopyFromScreen($b.Location,[System.Drawing.Point]::Empty,$b.Size);"
        f"$i.Save('{shots / (name + '.png')}')"
    )
    subprocess.run(["powershell", "-NoProfile", "-Command", script], check=False)


def until(what, check, seconds=15):
    end = time.time() + seconds
    while time.time() < end:
        if check():
            print(f"ok: {what}")
            return
        time.sleep(0.2)
    print(f"FAIL: timed out: {what}\n  last reports: {report[-5:]}")
    sys.exit(2)


def main():
    binary = os.path.abspath(sys.argv[1])
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    config = pathlib.Path(os.environ["APPDATA"]) / "dev.ssilistre.dozo"
    config.mkdir(parents=True, exist_ok=True)
    settings = config / "server"
    settings.write_text(f"http://127.0.0.1:{server.server_address[1]}/\n")
    apps = []

    def start():
        report.clear()
        app = subprocess.Popen([binary])
        apps.append(app)
        until("the page reports its width", lambda: any("w" in r for r in report), 60)
        until("the window is found", lambda: window_of(app.pid) is not None)
        hwnd = window_of(app.pid)
        focus(hwnd)
        return app, hwnd

    def width():
        return int([r for r in report if "w" in r][-1]["w"][0])

    base = []

    def zoomed(percent):
        return lambda: abs(base[0] / width() - percent / 100) < 0.02

    def saved():
        lines = [l for l in settings.read_text().splitlines() if l.startswith("zoom=")]
        return lines[0] if lines else None

    try:
        app, hwnd = start()
        time.sleep(1)
        base.append(width())
        print(f"ok: the page is {base[0]} CSS pixels wide at 100%")
        shot("windows-zoom-100")
        key("ctrl+k")
        until("the page's own shortcut keys still reach it", lambda: any(r.get("key") == ["k"] for r in report))
        key("ctrl+=")
        until("Ctrl+= zooms in one step (110%)", zoomed(110))
        until("and the level is saved", lambda: saved() == "zoom=110")
        key("ctrl+-", "ctrl+-")
        until("Ctrl+- twice zooms out two steps (90%)", zoomed(90))
        key("ctrl+0")
        until("Ctrl+0 is back to 100%", zoomed(100))
        key("ctrl+KP_Add", "ctrl+KP_Add")
        until("the number pad's + zooms in (125%)", zoomed(125))
        key("ctrl+KP_Subtract")
        until("the number pad's - zooms out (110%)", zoomed(110))
        key("ctrl+KP_0")
        until("the number pad's 0 is back to 100%", zoomed(100))
        layout(hwnd, "0000041F")
        key("ctrl+shift+4")
        until("on a Turkish layout Ctrl+Shift+4 (+) zooms in (110%)", zoomed(110))
        layout(hwnd, "00000409")
        if any(r.get("key", [""])[0] in ("+", "=", "-", "0") or r.get("code", [""])[0].startswith("Numpad")
               for r in report):
            print(f"FAIL: the page got a zoom key: {[r for r in report if 'key' in r]}")
            sys.exit(2)
        print("ok: the page never got a zoom key")
        key("ctrl+0", "ctrl+=", "ctrl+=", "ctrl+=")
        until("150% for the restart", zoomed(150))
        until("and 150% is saved", lambda: saved() == "zoom=150")
        shot("windows-zoom-150")
        app.kill()
        app.wait()
        app, hwnd = start()
        until("after a restart the page opens at 150%", zoomed(150))
        shot("windows-zoom-150-after-restart")
        print("windows zoom: PASS")
    finally:
        for app in apps:
            app.kill()
        server.shutdown()


if __name__ == "__main__":
    main()
