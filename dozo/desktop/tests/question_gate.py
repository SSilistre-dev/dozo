"""Enter never lets bots use this computer: the system's question (src/question.rs) on Windows and
macOS, as tests/linux_gate.py checks it on Linux.

Usage: python tests/question_gate.py <the app's binary> <folder for the pictures>
Picks Let Bots Use This Computer in the app's menu and presses Enter in "Allow bots to use this
computer?": nothing may be saved. Then it asks again and picks Allow, which saves the choice, so a
question that never appeared or never heard a key cannot pass. Writes the app's own settings
folder: for a CI runner. Exit 0 pass, 2 fail.
"""

import http.server
import os
import pathlib
import subprocess
import sys
import threading
import time

ITEM = "Let Bots Use This Computer"
TITLE = "Allow bots to use this computer?"
ID = "dev.ssilistre.dozo"


class Page(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.end_headers()
        self.wfile.write(b"<p>A server.</p>")

    def log_message(self, *args):
        pass


class Windows:
    config = pathlib.Path(os.environ.get("APPDATA", "")) / ID

    def __init__(self, pid):
        import ctypes
        from ctypes import wintypes

        self.pid, self.ctypes, self.wintypes = pid, ctypes, wintypes
        self.user32 = ctypes.WinDLL("user32", use_last_error=True)
        self.user32.SetProcessDPIAware()
        self.user32.GetMenu.restype = self.user32.GetSubMenu.restype = ctypes.c_void_p
        self.user32.GetSubMenu.argtypes = [ctypes.c_void_p, ctypes.c_int]
        self.user32.GetMenuItemCount.argtypes = [ctypes.c_void_p]
        self.user32.GetMenuItemID.argtypes = [ctypes.c_void_p, ctypes.c_int]
        self.user32.GetMenuStringW.argtypes = [
            ctypes.c_void_p, wintypes.UINT, wintypes.LPWSTR, ctypes.c_int, wintypes.UINT]

    def windows(self):
        """The app's visible windows by title."""
        found = {}
        each = self.ctypes.WINFUNCTYPE(self.ctypes.c_bool, self.wintypes.HWND, self.wintypes.LPARAM)

        def visit(hwnd, _):
            owner = self.wintypes.DWORD()
            self.user32.GetWindowThreadProcessId(hwnd, self.ctypes.byref(owner))
            if owner.value == self.pid and self.user32.IsWindowVisible(hwnd):
                text = self.ctypes.create_unicode_buffer(256)
                self.user32.GetWindowTextW(hwnd, text, 256)
                found[text.value] = hwnd
            return True

        self.user32.EnumWindows(each(visit), 0)
        return found

    def item(self, menu):
        """The id of the menu's item, in any of its submenus."""
        for place in range(max(self.user32.GetMenuItemCount(menu), 0)):
            text = self.ctypes.create_unicode_buffer(256)
            self.user32.GetMenuStringW(menu, place, text, 256, 0x400)  # MF_BYPOSITION
            if text.value.split("\t")[0].replace("&", "") == ITEM:
                return self.user32.GetMenuItemID(menu, place)
            inner = self.user32.GetSubMenu(menu, place)
            found = self.item(inner) if inner else None
            if found:
                return found
        return None

    def pick(self):
        main = self.windows().get("Dozo")
        menu = main and self.user32.GetMenu(main)
        number = menu and self.item(menu)
        if not number:
            return False
        self.user32.PostMessageW(main, 0x0111, number, 0)  # WM_COMMAND
        return True

    def asked(self):
        return TITLE in self.windows()

    def key(self, *keys):
        self.user32.SetForegroundWindow(self.windows()[TITLE])
        time.sleep(0.5)
        for name in keys:
            code = {"enter": 0x0D, "tab": 0x09}[name]
            self.user32.keybd_event(code, 0, 0, 0)
            self.user32.keybd_event(code, 0, 2, 0)
            time.sleep(0.3)

    def enter(self):
        self.key("enter")

    def allow(self):
        self.key("tab", "enter")

    def picture(self, path):
        subprocess.run(["powershell", "-NoProfile", "-Command", (
            "Add-Type -AssemblyName System.Windows.Forms,System.Drawing;"
            "$b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds;"
            "$i=New-Object System.Drawing.Bitmap $b.Width,$b.Height;"
            "[System.Drawing.Graphics]::FromImage($i).CopyFromScreen($b.Location,[System.Drawing.Point]::Empty,$b.Size);"
            f"$i.Save('{path}')")], check=False)


class Mac:
    config = pathlib.Path.home() / "Library/Application Support" / ID

    def __init__(self, pid):
        self.pid = pid

    def ask(self, line):
        """One System Events line about the app; its answer, or None when it could not be done."""
        script = (f'tell application "System Events" to tell (first process whose unix id is {self.pid})\n'
                  f"{line}\nend tell")
        done = subprocess.run(["osascript", "-e", script], capture_output=True, text=True, timeout=30)
        if done.returncode:
            self.error = done.stderr.strip()
            return None
        return done.stdout.strip()

    def pick(self):
        return self.ask(f'set frontmost to true\nclick menu item "{ITEM}" of menu 1 of menu bar item 2 of menu bar 1') is not None

    def asked(self):
        # Over the app's window it is a sheet.
        return TITLE in (self.ask("get value of every static text of sheet 1 of window 1") or "")

    def enter(self):
        self.ask("set frontmost to true\nkey code 36")

    def allow(self):
        self.ask('click button "Allow" of sheet 1 of window 1')

    def picture(self, path):
        subprocess.run(["screencapture", "-x", str(path)], check=False)


def main():
    binary, shots = os.path.abspath(sys.argv[1]), pathlib.Path(sys.argv[2])
    shots.mkdir(parents=True, exist_ok=True)
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Page)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    system = Windows if sys.platform == "win32" else Mac
    system.config.mkdir(parents=True, exist_ok=True)
    (system.config / "server").write_text(f"http://127.0.0.1:{server.server_address[1]}/\nlanguage=en\n")
    consents = system.config / "devices"
    app = subprocess.Popen([binary])
    ui = system(app.pid)

    def until(what, check, seconds=30):
        end = time.time() + seconds
        while time.time() < end:
            if check():
                print(f"ok: {what}", flush=True)
                return
            time.sleep(0.5)
        ui.picture(shots / "failed.png")
        print(f"FAIL: {what} {getattr(ui, 'error', '')}")
        sys.exit(2)

    def saved():
        return consents.is_dir() and any(consents.iterdir())

    try:
        until("nothing is allowed at first", lambda: not saved())
        until("the menu has the item", ui.pick)
        until("the system asks", ui.asked)
        time.sleep(1)
        ui.picture(shots / "allow-bots-question.png")
        ui.enter()
        until("Enter closes the question", lambda: not ui.asked())
        time.sleep(3)
        until("and nothing is allowed", lambda: not saved(), 1)
        until("the item is picked again", ui.pick)
        until("the system asks again", ui.asked)
        time.sleep(1)
        ui.allow()
        until("Allow is what saves it", saved)
        print("question gate: PASS")
    finally:
        app.kill()


if __name__ == "__main__":
    main()
