"""Area 3 tour of the packaged desktop app in a real window (temporary, branch tmp/desktop-tour3).

Usage: python tour.py <a|local> <app binary> <out dir>
Observation through tauri-driver (WebDriver); input as a person gives it: xdotool on Linux,
SendInput on Windows. Mode a: the branded stack on http://127.0.0.1:5173 with password accounts.
Mode local: the server on this computer, hosted sign-in through tests/fake_issuer.mjs.
Results: <out>/results.json, notes.txt, screenshots.
"""
import base64, hashlib, json, os, pathlib, subprocess, sys, tempfile, threading, time, traceback
import urllib.request, urllib.error

WIN = os.name == "nt"
MODE, APP, OUT = sys.argv[1], sys.argv[2], pathlib.Path(sys.argv[3]).resolve()
OUT.mkdir(parents=True, exist_ok=True)
NOTES = (OUT / "notes.txt").open("a", encoding="utf-8")
RESULTS = []
REPLY = "Hello from the offline Dozo test model."
TOOL_DONE = "The offline test model saw the tool finish."
PASSWORD = os.environ.get("TOUR_PASSWORD", "")
MODEL_URL = os.environ.get("MODEL_URL", "")
ONLY = [c for c in os.environ.get("TOUR_CASES", "").split(",") if c]
STATE = {}


def note(*a):
    line = " ".join(str(x) for x in a)
    print(line, flush=True)
    NOTES.write(line + "\n"); NOTES.flush()


def record(case, expected, seen, ok, shots=()):
    RESULTS.append({"case": case, "expected": expected, "seen": seen, "ok": ok, "shots": list(shots)})
    (OUT / "results.json").write_text(json.dumps(RESULTS, ensure_ascii=False, indent=1), encoding="utf-8")
    note(f"RESULT {case}: {'PASS' if ok else ('FAIL' if ok is False else 'NOTE')} | {seen}")


def wait(check, seconds=30, every=0.4):
    end = time.time() + seconds
    while time.time() < end:
        try:
            got = check()
            if got:
                return got
        except Exception:
            pass
        time.sleep(every)
    return None


# ---------------------------------------------------------------- the person's input
if WIN:
    import ctypes
    from ctypes import wintypes
    user32 = ctypes.WinDLL("user32", use_last_error=True)
    try:
        user32.SetProcessDPIAware()
    except Exception:
        pass

    class MOUSEINPUT(ctypes.Structure):
        _fields_ = [("dx", wintypes.LONG), ("dy", wintypes.LONG), ("mouseData", wintypes.DWORD),
                    ("dwFlags", wintypes.DWORD), ("time", wintypes.DWORD), ("dwExtraInfo", ctypes.c_size_t)]

    class KEYBDINPUT(ctypes.Structure):
        _fields_ = [("wVk", wintypes.WORD), ("wScan", wintypes.WORD), ("dwFlags", wintypes.DWORD),
                    ("time", wintypes.DWORD), ("dwExtraInfo", ctypes.c_size_t)]

    class HARDWAREINPUT(ctypes.Structure):
        _fields_ = [("uMsg", wintypes.DWORD), ("wParamL", wintypes.WORD), ("wParamH", wintypes.WORD)]

    class _U(ctypes.Union):
        _fields_ = [("mi", MOUSEINPUT), ("ki", KEYBDINPUT), ("hi", HARDWAREINPUT)]

    class INPUT(ctypes.Structure):
        _fields_ = [("type", wintypes.DWORD), ("u", _U)]

    def _send(*items):
        arr = (INPUT * len(items))(*items)
        user32.SendInput(len(items), arr, ctypes.sizeof(INPUT))

    def _k(vk=0, scan=0, flags=0):
        i = INPUT(type=1)
        i.u.ki = KEYBDINPUT(vk, scan, flags, 0, 0)
        return i

    VK = {"Return": 0x0D, "ctrl": 0x11, "shift": 0x10, "a": 0x41, "c": 0x43, "v": 0x56, "r": 0x52,
          "BackSpace": 0x08, "Delete": 0x2E, "Escape": 0x1B, "F5": 0x74, "Tab": 0x09, "Down": 0x28, "Up": 0x26, "End": 0x23, "Home": 0x24, "l": 0x4C}

    def main_window():
        import psutil
        pids = {p.pid for p in psutil.process_iter(["name"]) if (p.info["name"] or "").lower().startswith("dozo-desktop")}
        found = []
        CB = ctypes.WINFUNCTYPE(ctypes.c_bool, wintypes.HWND, wintypes.LPARAM)

        def each(h, _):
            pid = wintypes.DWORD()
            user32.GetWindowThreadProcessId(h, ctypes.byref(pid))
            if pid.value in pids and user32.IsWindowVisible(h):
                r = wintypes.RECT(); user32.GetClientRect(h, ctypes.byref(r))
                found.append((r.right * r.bottom, h))
            return True
        user32.EnumWindows(CB(each), 0)
        return max(found)[1] if found else None

    def geom():
        h = main_window()
        r = wintypes.RECT(); user32.GetClientRect(h, ctypes.byref(r))
        p = wintypes.POINT(0, 0); user32.ClientToScreen(h, ctypes.byref(p))
        return p.x, p.y, r.right, r.bottom

    def activate():
        h = main_window()
        if h:
            user32.ShowWindow(h, 9); user32.SetForegroundWindow(h)
        time.sleep(0.3)

    def type_(text):
        for ch in text:
            code = ord(ch)
            if ch == "\n":
                key("Return"); continue
            _send(_k(0, code, 4), _k(0, code, 4 | 2))
            time.sleep(0.02)
        time.sleep(0.3)

    def key(*combos):
        for combo in combos:
            parts = combo.split("+")
            downs = [_k(VK[p]) for p in parts]
            ups = [_k(VK[p], 0, 2) for p in reversed(parts)]
            _send(*downs, *ups)
            time.sleep(0.25)

    def click_at(x, y, n=1, button=1):
        user32.SetCursorPos(int(x), int(y)); time.sleep(0.15)
        down, up = (2, 4) if button == 1 else (8, 16)
        for _ in range(n):
            user32.mouse_event(down, 0, 0, 0, 0); user32.mouse_event(up, 0, 0, 0, 0); time.sleep(0.07)
        time.sleep(0.4)

    def close_window():
        user32.PostMessageW(main_window(), 0x0010, 0, 0)

    def screen(name):
        try:
            from PIL import ImageGrab
            ImageGrab.grab().save(OUT / f"{name}.png")
        except Exception as e:
            note("screen failed", e)

    def clipboard():
        return subprocess.run(["powershell", "-NoProfile", "-Command", "Get-Clipboard -Raw"],
                              capture_output=True, text=True, encoding="utf-8").stdout.rstrip("\r\n")

    def set_clipboard(text):
        subprocess.run(["powershell", "-NoProfile", "-Command", "Set-Clipboard -Value $env:CLIP"],
                       env=dict(os.environ, CLIP=text))

    def dialog_windows():
        out = []
        CB = ctypes.WINFUNCTYPE(ctypes.c_bool, wintypes.HWND, wintypes.LPARAM)

        def each(h, _):
            cls = ctypes.create_unicode_buffer(64); user32.GetClassNameW(h, cls, 64)
            if cls.value == "#32770" and user32.IsWindowVisible(h):
                out.append(h)
            return True
        user32.EnumWindows(CB(each), 0)
        return out
else:
    def X(*a):
        return subprocess.run(["xdotool", *a], capture_output=True, text=True).stdout.strip()

    def main_window():
        for args in (["--classname", "dozo"], ["--class", "dozo"], ["--name", "Dozo"]):
            ids = X("search", "--onlyvisible", *args).split()
            sized = []
            for w in ids:
                g = geom_of(w)
                if g and g[2] > 300:
                    sized.append((g[2] * g[3], w))
            if sized:
                return max(sized)[1]
        return None

    def geom_of(w):
        out = dict(line.split("=", 1) for line in X("getwindowgeometry", "--shell", w).splitlines() if "=" in line)
        try:
            return int(out["X"]), int(out["Y"]), int(out["WIDTH"]), int(out["HEIGHT"])
        except Exception:
            return None

    def geom():
        return geom_of(main_window())

    def activate():
        w = main_window()
        if w:
            X("windowactivate", "--sync", w); X("windowfocus", "--sync", w)
        time.sleep(0.3)

    def type_(text):
        X("type", "--delay", "30", text); time.sleep(0.3)

    def key(*combos):
        for c in combos:
            X("key", "--clearmodifiers", c); time.sleep(0.25)

    def click_at(x, y, n=1, button=1):
        X("mousemove", str(int(x)), str(int(y))); time.sleep(0.15)
        X("click", "--repeat", str(n), "--delay", "70", str(button)); time.sleep(0.4)

    def close_window():
        subprocess.run(["wmctrl", "-i", "-c", main_window() or "0"])

    def screen(name):
        subprocess.run(["import", "-window", "root", str(OUT / f"{name}.png")], capture_output=True)

    def clipboard():
        return subprocess.run(["xclip", "-o", "-selection", "clipboard"], capture_output=True, text=True).stdout

    def set_clipboard(text):
        p = subprocess.Popen(["xclip", "-i", "-selection", "clipboard"], stdin=subprocess.PIPE)
        p.communicate(text.encode()); time.sleep(0.3)

    def dialog_windows():
        main = main_window()
        return [w for w in X("search", "--onlyvisible", "--name", ".").split() if w != main and (geom_of(w) or (0, 0, 0, 0))[2] > 300]


# ---------------------------------------------------------------- WebDriver (observation)
JS_PRE = r"""
const vis = (e) => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
const nameOf = (e) => (e.getAttribute('aria-label') || e.innerText || e.value || '').trim();
const byName = (n, sel) => [...document.querySelectorAll(sel || 'button,[role=button],a,[role=menuitem],[role=option],[role=menuitemradio]')].filter(e => vis(e) && nameOf(e) === n);
const byNameRe = (re, sel) => [...document.querySelectorAll(sel || 'button,[role=button],a,[role=menuitem],[role=option]')].filter(e => vis(e) && new RegExp(re, 'i').test(nameOf(e)));
const composer = () => [...document.querySelectorAll('textarea,[contenteditable=true],input[type=text]')].filter(vis).find(e => /^Message /.test(e.getAttribute('placeholder') || e.getAttribute('aria-label') || '')) || null;
const userB = () => [...document.querySelectorAll('[data-testid=message-user-bubble]')].filter(vis);
const botB = () => [...(document.querySelector('main') || document).querySelectorAll('[data-testid=message-bot-bubble]')].filter(vis);
"""


class WD:
    def __init__(self, port=4444):
        self.base = f"http://127.0.0.1:{port}"
        self.sid = None

    def call(self, method, path, body=None, timeout=90):
        data = None if body is None else json.dumps(body).encode()
        req = urllib.request.Request(self.base + path, data=data, method=method, headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return json.loads(r.read() or b"{}").get("value")
        except urllib.error.HTTPError as e:
            try:
                return {"error": json.loads(e.read() or b"{}").get("value")}
            except Exception:
                return {"error": str(e)}
        except Exception as e:
            return {"error": repr(e)}

    def start(self):
        caps = {"tauri:options": {"application": APP}}
        if WIN:
            caps["browserName"] = "webview2"
        for attempt in range(3):
            got = self.call("POST", "/session", {"capabilities": {"alwaysMatch": caps}}, timeout=180)
            if isinstance(got, dict) and "sessionId" in got:
                self.sid = got["sessionId"]
                wait(main_window, 30)
                time.sleep(2)
                return True
            note("session failed", str(got)[:400])
            time.sleep(3)
        return False

    def quit(self):
        if self.sid:
            self.call("DELETE", f"/session/{self.sid}", timeout=60)
        self.sid = None

    def s(self, path):
        return f"/session/{self.sid}{path}"

    def url(self):
        u = self.call("GET", self.s("/url"), timeout=20)
        return u if isinstance(u, str) else ""

    def go(self, url):
        return self.call("POST", self.s("/url"), {"url": url}, timeout=60)

    def js(self, body, *args):
        got = self.call("POST", self.s("/execute/sync"), {"script": JS_PRE + body, "args": list(args)}, timeout=60)
        if isinstance(got, dict) and "error" in got:
            raise RuntimeError(str(got)[:300])
        return got

    def js_async(self, body, *args):
        script = JS_PRE + "const done = arguments[arguments.length-1];" + body
        return self.call("POST", self.s("/execute/async"), {"script": script, "args": list(args)}, timeout=90)

    def el_click(self, ref):
        eid = next(iter(ref.values()))
        return self.call("POST", self.s(f"/element/{eid}/click"), {})

    def el_type(self, ref, text):
        eid = next(iter(ref.values()))
        return self.call("POST", self.s(f"/element/{eid}/value"), {"text": text})

    def text(self):
        try:
            return self.js("return document.body ? document.body.innerText : ''") or ""
        except Exception:
            return ""

    def shot(self, name):
        screen(name)
        data = self.call("GET", self.s("/screenshot"), timeout=30) if self.sid else None
        if isinstance(data, str):
            (OUT / f"{name}.wd.png").write_bytes(base64.b64decode(data))
        return name


class CDP:
    """WebView2 through its DevTools port (WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS), as WD on Windows."""
    PORT = 9333

    def __init__(self):
        self.ws = None; self.n = 0; self.sid = None; self.proc = None

    def start(self):
        import websocket
        if app_running():
            note("an app instance was already running: ending it so this launch is the first one")
            kill_app(); time.sleep(3)
        env = dict(os.environ, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=f"--remote-debugging-port={self.PORT} --remote-allow-origins=*")
        self.proc = subprocess.Popen([APP], env=env)
        def target():
            with urllib.request.urlopen(f"http://127.0.0.1:{self.PORT}/json", timeout=5) as r:
                pages = [t for t in json.loads(r.read()) if t.get("type") == "page"]
            return pages[0]["webSocketDebuggerUrl"] if pages else None
        url = wait(target, 90)
        if not url:
            import psutil
            for q in psutil.process_iter(["name", "cmdline", "pid"]):
                if (q.info["name"] or "").lower().startswith(("msedgewebview2", "dozo-desktop")) and "--type=" not in " ".join(q.info["cmdline"] or []):
                    note("proc", q.info["pid"], " ".join(q.info["cmdline"] or [])[:600])
            for c in psutil.net_connections("tcp"):
                if c.status == "LISTEN" and c.pid:
                    try:
                        nm = psutil.Process(c.pid).name()
                    except Exception:
                        nm = "?"
                    if nm.lower().startswith(("msedgewebview2", "dozo")):
                        note("listen", c.laddr, nm)
            try:
                note("no DevTools page target;", urllib.request.urlopen(f"http://127.0.0.1:{self.PORT}/json", timeout=5).read()[:500])
            except Exception as e:
                note("no DevTools page target;", repr(e))
            return False
        self.ws = websocket.create_connection(url, timeout=60, suppress_origin=True)
        self.sid = "cdp"
        wait(main_window, 30); time.sleep(2)
        return True

    def send(self, method, params=None):
        if not self.ws:
            return {"error": "no connection"}
        self.n += 1
        try:
            self.ws.send(json.dumps({"id": self.n, "method": method, "params": params or {}}))
            while True:
                m = json.loads(self.ws.recv())
                if m.get("id") == self.n:
                    return m.get("result", {"error": m.get("error")})
        except Exception as e:
            self.ws = None
            return {"error": repr(e)}

    def quit(self):
        try:
            self.ws and self.ws.close()
        except Exception:
            pass
        self.ws = None; self.sid = None

    def _eval(self, expr):
        got = self.send("Runtime.evaluate", {"expression": expr, "returnByValue": True, "awaitPromise": True})
        if "error" in got and "result" not in got:
            if not self.ws and self._reconnect():
                got = self.send("Runtime.evaluate", {"expression": expr, "returnByValue": True, "awaitPromise": True})
            else:
                raise RuntimeError(str(got)[:300])
        if got.get("exceptionDetails"):
            raise RuntimeError(str(got["exceptionDetails"])[:300])
        return got.get("result", {}).get("value")

    def _reconnect(self):
        try:
            import websocket
            with urllib.request.urlopen(f"http://127.0.0.1:{self.PORT}/json", timeout=5) as r:
                pages = [t for t in json.loads(r.read()) if t.get("type") == "page"]
            self.ws = websocket.create_connection(pages[0]["webSocketDebuggerUrl"], timeout=60, suppress_origin=True)
            return True
        except Exception:
            return False

    def url(self):
        try:
            return self._eval("location.href") or ""
        except Exception:
            return ""

    def go(self, url):
        r = self.send("Page.navigate", {"url": url}); time.sleep(2); return r

    def js(self, body, *args):
        expr = "(() => { const __r = (function(){" + JS_PRE + body + "}).apply(null, " + json.dumps(list(args)) + "); return (__r instanceof Node) ? true : __r; })()"
        return self._eval(expr)

    def js_async(self, body, *args):
        return self._eval("new Promise((done) => {" + JS_PRE + body + "})")

    def text(self):
        try:
            return self._eval("document.body ? document.body.innerText : ''") or ""
        except Exception:
            return ""

    def shot(self, name):
        screen(name)
        got = self.send("Page.captureScreenshot", {})
        if isinstance(got, dict) and got.get("data"):
            (OUT / f"{name}.wd.png").write_bytes(base64.b64decode(got["data"]))
        return name


wd = CDP() if WIN else WD()


def real_click(expr, n=1, button=1):
    """Moves the pointer to the element the expression finds and clicks it, as a person does."""
    if not wd.js(f"const e = ({expr}); if (!e) return false; e.scrollIntoView({{block:'center', behavior:'instant'}}); return true"):
        return False
    time.sleep(0.5)
    r = wd.js(f"const e = ({expr}); if (!e) return null; const b = e.getBoundingClientRect();"
              "const x = b.x + b.width/2, y = b.y + b.height/2; const hit = document.elementFromPoint(x, y);"
              "return [x, y, innerWidth, innerHeight, devicePixelRatio, !!hit && (hit === e || e.contains(hit) || hit.contains(e))];")
    if not r:
        return False
    if not r[5]:
        note("click target covered or off screen:", expr[:70])
    activate()
    gx, gy, gw, gh = geom()
    dpr = r[4] or 1
    x = gx + (gw - r[2] * dpr) / 2 + r[0] * dpr
    y = gy + (gh - r[3] * dpr) + r[1] * dpr
    click_at(x, y, n, button)
    return True


def choose(trigger, option_re):
    """Picks an option in a select-like control: a native select by keyboard, a listbox by pointer."""
    if wd.js(f"const e = ({trigger}); return !!e && e.tagName === 'SELECT'"):
        wd.js(f"({trigger}).focus(); return 1")
        for _ in range(25):
            if __import__("re").search(option_re, wd.js(f"const e = ({trigger}); return e.options[e.selectedIndex]?.text || ''") or ""):
                return True
            key("Down"); time.sleep(0.3)
        note("select options", wd.js(f"return [...({trigger}).options].map(o => o.text)"))
        return False
    real_click(trigger); time.sleep(1)
    opt = f"byNameRe({json.dumps(option_re)}, '[role=option],[role=menuitem],[role=menuitemradio],[cmdk-item],li,button')[0]"
    if not wait(lambda: wd.js("return !!" + opt), 15):
        note("no option", option_re, wd.js("return [...document.querySelectorAll('[role=option],[role=listbox] *,[cmdk-item]')].filter(vis).map(e => e.innerText.trim().slice(0, 30)).slice(0, 20)"))
        return False
    real_click(opt); time.sleep(1)
    return True


def focus_real(expr, tries=3):
    """Clicks a field as a person does until it has the focus; the last resort focuses it by script (noted)."""
    for _ in range(tries):
        real_click(expr)
        time.sleep(0.3)
        if wd.js(f"const e = ({expr}); return !!e && (document.activeElement === e || e.contains(document.activeElement))"):
            return True
        time.sleep(1)
    wd.js(f"const e = ({expr}); e && e.focus(); return 1")
    note("focus by script:", expr[:80])
    return False


def until_js(expr, seconds=30):
    return wait(lambda: wd.js("return " + expr), seconds)


def counts():
    return wd.js("return [userB().length, botB().length]")


def focus_composer():
    return focus_real("composer()")


def composer_value():
    return wd.js("const c = composer(); return c ? (c.value !== undefined ? c.value : c.innerText) : null")


def send_typed(text):
    focus_composer()
    type_(text)
    key("Return")


def chat_url():
    return wd.url()


# ---------------------------------------------------------------- the server
if MODE == "a":
    BASE = "http://127.0.0.1:5173"

    def web_container():
        return subprocess.run(["docker", "ps", "-aq", "--filter", "label=com.docker.compose.project=dozo",
                               "--filter", "label=com.docker.compose.service=web"], capture_output=True, text=True).stdout.split()[0]

    def server_down():
        subprocess.run(["docker", "stop", "-t", "2", web_container()], capture_output=True)

    def server_up():
        subprocess.run(["docker", "start", web_container()], capture_output=True)
        return wait(lambda: urllib.request.urlopen(BASE + "/", timeout=5).status == 200, 120)
else:
    import psutil
    STOP = threading.Event()

    def base():
        u = wd.url()
        return u.split("/", 3)[0] + "//" + u.split("/", 3)[2] if u.startswith("http://127.0.0.1") else STATE.get("base", "")

    def _killer(port):
        while not STOP.is_set():
            for c in psutil.net_connections("tcp"):
                if c.status == "LISTEN" and c.laddr.port == port and c.pid:
                    try:
                        psutil.Process(c.pid).kill()
                    except Exception:
                        pass
            time.sleep(0.2)

    def server_down():
        port = int(STATE["base"].rsplit(":", 1)[1].split("/")[0])
        STOP.clear()
        STATE["killer"] = threading.Thread(target=_killer, args=(port,), daemon=True)
        STATE["killer"].start()
        time.sleep(1.5)

    def server_up():
        STOP.set()
        return wait(lambda: urllib.request.urlopen(STATE["base"] + "/", timeout=5).status == 200, 120)


def kill_app():
    if WIN:
        subprocess.run(["taskkill", "/F", "/IM", "dozo-desktop.exe"], capture_output=True)
    else:
        subprocess.run(["pkill", "-9", "-x", "dozo-desktop"], capture_output=True)


def app_running():
    if WIN:
        return "dozo-desktop" in subprocess.run(["tasklist"], capture_output=True, text=True).stdout
    return subprocess.run(["pgrep", "-x", "dozo-desktop"], capture_output=True).returncode == 0


def relaunch():
    wd.quit()
    if not wait(lambda: not app_running(), 90):
        note("app still running after close; killing")
        kill_app(); time.sleep(2)
    return wd.start()


# ---------------------------------------------------------------- cases
def case(fn):
    if ONLY and fn.__name__ not in ONLY:
        return fn
    note(f"\n=== {fn.__name__}")
    try:
        fn()
    except Exception:
        note("ERROR", traceback.format_exc())
        record(fn.__name__, "-", "harness error: " + traceback.format_exc().splitlines()[-1][:200], None)
        try:
            wd.shot(f"{fn.__name__}-error")
        except Exception:
            pass
    return fn


def open_email_form():
    wait(lambda: wd.js("return byName('Use a password instead').length || byName('Continue with email').length || document.querySelector('input[placeholder=Password]')"), 40)
    for n in ("Use a password instead", "Continue with email"):
        if wd.js(f"return byName({json.dumps(n)}).length"):
            real_click(f"byName({json.dumps(n)})[0]")
            break
    return until_js("document.querySelector('input[placeholder=Password]')", 15)


def password_sign_in(email, password):
    wd.go(BASE + "/sign-in")
    if not open_email_form():
        return False
    focus_real("document.querySelector('input[placeholder=\"Your email address\"]')")
    key("ctrl+a"); type_(email)
    focus_real("document.querySelector('input[placeholder=Password]')")
    key("ctrl+a"); type_(password)
    key("Return")
    return True


def first_window():
    if not wd.start():
        raise RuntimeError("no WebDriver session")
    if MODE == "local":
        ok = wait(lambda: wd.url().startswith("http://127.0.0.1"), 600, 2)
        note("local server page:", ok and wd.url())
        STATE["base"] = base()


@case
def c01_wrong_password():
    first_window()
    if MODE != "a":
        record("c01_wrong_password", "-", "the server on this computer signs in with the hosted account only: no password form", None)
        return
    password_sign_in(os.environ["A_EMAIL"], PASSWORD + "-wrong")
    time.sleep(4)
    txt = wd.text()
    line = next((l for l in txt.splitlines() if "password" in l.lower() and ("incorrect" in l.lower() or "wrong" in l.lower() or "invalid" in l.lower())), "")
    still = "/sign-in" in wd.url()
    record("c01_wrong_password", "an error line names the wrong address or password; the page stays on sign-in",
           f"url={wd.url()} error line={line!r}", bool(line) and still, [wd.shot("c01-wrong-password")])


@case
def c02_sign_in():
    if MODE == "a":
        password_sign_in(os.environ["A_EMAIL"], PASSWORD)
        ok = wait(lambda: "/onboarding" in wd.url() or "/app" in wd.url(), 40)
        record("c02_sign_in", "signed in: the app or onboarding opens", f"url={wd.url()}", bool(ok), [wd.shot("c02-signed-in")])
    else:
        until_js("byName('Continue').length", 60)
        s1 = wd.shot("c02-local-sign-in")
        real_click("byName('Continue')[0]")
        ok = wait(lambda: wd.url().startswith(STATE["base"]) and "/sign-in" not in wd.url() and "/api/" not in wd.url()
                  and "/dozo/hosted-login" not in wd.url(), 60)
        extra = ""
        if not ok:
            sess = wd.js_async("fetch('/api/auth/get-session', {credentials:'include'}).then(r => r.text()).then(t => done(t.slice(0, 200))).catch(e => done('ERR ' + e))")
            extra = f" get-session={sess!r} cookies={wd.js('return document.cookie')!r}"
            s2 = wd.shot("c02-not-signed-in")
            wd.go(STATE["base"] + "/"); time.sleep(5)
            extra += f" after reload url={wd.url()}"
        record("c02_sign_in", "the hosted sign-in (stand-in issuer) runs in the window and comes back signed in",
               f"url={wd.url()}{extra}", bool(ok), [s1, wd.shot("c02-signed-in")])
        if not ok and "/sign-in" in wd.url():
            real_click("byName('Continue')[0]")
            wait(lambda: "/sign-in" not in wd.url(), 60)
            note("second sign-in attempt url", wd.url())


def onboarding():
    b = BASE if MODE == "a" else STATE["base"]
    wd.go(b + "/onboarding/model")
    if not until_js("[...document.querySelectorAll('h1,h2')].some(h => h.innerText.includes('Connect a model'))", 40):
        note("no onboarding page, url", wd.url()); return False
    field = "[...document.querySelectorAll('input')].find(e => /OpenAI-compatible server URL/.test(e.getAttribute('aria-label') || '') || (e.id && document.querySelector('label[for=' + JSON.stringify(e.id) + ']')?.innerText.includes('server URL'))) || [...document.querySelectorAll('input')].filter(vis).find(e => /https?:|localhost|\\/v1/.test(e.placeholder || ''))"
    for attempt in range(6):
        if wd.js("return !!(" + field + ")"):
            break
        opt = "byNameRe('^OpenAI-compatible', 'button,[role=button],[role=radio]')[0]"
        combo = "([...document.querySelectorAll('select,[role=combobox]')].filter(vis)[0])"
        if wd.js("return !!" + opt):
            real_click(opt)
        elif wd.js("return byName('More providers').length"):
            real_click("byName('More providers')[0]")
        elif wd.js("return !!" + combo):
            choose(combo, "^OpenAI-compatible")
        time.sleep(1.2)
    else:
        note("onboarding: no OpenAI-compatible URL field"); wd.shot("onboarding-stuck"); return False
    wait(lambda: wd.js("return !!(" + field + ")"), 20)
    time.sleep(1.5)
    focus_real(field); key("ctrl+a"); type_(MODEL_URL); time.sleep(3)
    note("url field value", wd.js("return (" + field + ").value"))
    model_sel = "([...document.querySelectorAll('select,[role=combobox],button')].filter(vis).find(e => /Choose a model|dozo-e2e-model/.test(e.innerText || e.value || '')))"
    model_in = "([...document.querySelectorAll('input')].filter(vis).find(e => /model/i.test((e.placeholder || '') + ' ' + (e.getAttribute('aria-label') || ''))))"
    if wait(lambda: wd.js("return !!" + model_sel), 20):
        note("model chosen", choose(model_sel, "^dozo-e2e-model"))
    elif wd.js("return !!" + model_in):
        focus_real(model_in); key("ctrl+a"); type_("dozo-e2e-model"); time.sleep(1)
        note("model typed", wd.js("return " + model_in + ".value"))
    if not wait(lambda: wd.js("return byName('Continue').length && !byName('Continue')[0].disabled"), 20):
        note("onboarding: Continue stays disabled"); wd.shot("onboarding-stuck"); return False
    real_click("byName('Continue')[0]")
    return wait(lambda: "/app/" in wd.url(), 60)


@case
def c03_onboarding_and_first_reply():
    ok = onboarding()
    got = wait(lambda: REPLY in wd.text(), 90)
    STATE["chat"] = wd.url()
    record("c03_onboarding_and_first_reply", "the offline model connects and the first bot greets",
           f"url={wd.url()} reply={bool(got)}", bool(ok and got), [wd.shot("c03-first-reply")])


@case
def c04_session_after_restart():
    before = wd.url()
    close_window()
    gone = wait(lambda: not app_running(), 90)
    relaunch()
    if MODE == "local":
        wait(lambda: wd.url().startswith("http://127.0.0.1"), 300, 2)
        STATE["base"] = base()
    ok = wait(lambda: wd.url().startswith("http") and "/sign-in" not in wd.url(), 60)
    record("c04_session_after_restart", "closing the window ends the app; reopened, still signed in",
           f"closed={bool(gone)} before={before} after={wd.url()}", bool(gone and ok), [wd.shot("c04-after-restart")])
    if STATE.get("chat"):
        wd.go(STATE["chat"]); until_js("composer()", 30)


@case
def c05_send():
    until_js("composer()", 30)
    u0, b0 = counts()
    word = f"Merhaba tur {int(time.time())}"
    send_typed(word)
    shown = wait(lambda: wd.js(f"return userB().some(e => e.innerText.includes({json.dumps(word)}))"), 15)
    cleared = composer_value() == ""
    reply = wait(lambda: counts()[1] > b0, 60)
    STATE["word"] = word
    record("c05_send", "the message shows once, the composer empties, a reply arrives",
           f"shown={bool(shown)} composer empty={cleared} replies {b0}->{counts()[1]}", bool(shown and cleared and reply),
           [wd.shot("c05-send")])


@case
def c06_turkish():
    text = "Türkçe: ç ğ ı İ ö ş ü Ç Ğ I Ö Ş Ü"
    focus_composer(); key("ctrl+a"); key("BackSpace")
    type_(text)
    typed = composer_value()
    s1 = wd.shot("c06-typed")
    key("Return")
    shown = wait(lambda: wd.js(f"return userB().map(e => e.innerText).find(t => t.includes('Türkçe:')) || ''"), 15) or ""
    time.sleep(3)
    wd.go(wd.url()); until_js("userB().length", 30)
    after = wd.js("return userB().map(e => e.innerText).filter(t => t.includes('Türkçe:'))") or []
    ok = typed == text and text in shown and len(after) == 1 and text in after[0]
    record("c06_turkish", f"typed, shown and stored exactly: {text}",
           f"composer={typed!r} bubble={shown!r} after reload={after!r}", ok, [s1, wd.shot("c06-after-reload")])


@case
def c07_quick_sends():
    stamp = int(time.time()) % 100000
    words = [f"hizli{stamp}-{i}" for i in range(1, 4)]
    focus_composer()
    for w in words:
        type_(w); key("Return")
    time.sleep(5)
    s1 = wd.shot("c07-after-quick")
    wait(lambda: not wd.js("return byName('Stop').length"), 90)
    time.sleep(3)
    wd.go(wd.url()); until_js("userB().length", 30); time.sleep(2)
    got = {w: wd.js(f"return userB().filter(e => e.innerText.trim() === {json.dumps(w)}).length") for w in words}
    bots = counts()[1]
    record("c07_quick_sends", "three Enter-sent messages each kept exactly once, in order, each answered or queued",
           f"after reload counts={got} bot bubbles={bots}", all(v == 1 for v in got.values()), [s1, wd.shot("c07-after-reload")])


@case
def c08_double_click_send():
    word = f"cift-tik {int(time.time()) % 100000}"
    focus_composer(); type_(word)
    send = "(document.querySelector('[role=group][aria-label=\"Message composer\"]') ? [...document.querySelector('[role=group][aria-label=\"Message composer\"]').querySelectorAll('button')].find(b => nameOf(b) === 'Send') : byName('Send')[0])"
    has = wd.js(f"return !!{send}")
    real_click(send, n=2)
    time.sleep(4)
    wait(lambda: not wd.js("return byName('Stop').length"), 90)
    wd.go(wd.url()); until_js("userB().length", 30); time.sleep(2)
    n = wd.js(f"return userB().filter(e => e.innerText.trim() === {json.dumps(word)}).length")
    record("c08_double_click_send", "a double click on Send sends the message once",
           f"send button found={has}; copies after reload={n}", n == 1, [wd.shot("c08-double-click")])


@case
def c09_stop():
    u0, b0 = counts()
    send_typed("Yavaş yanıt [e2e-slow:20]")
    stop = until_js("byName('Stop').length", 20)
    s1 = wd.shot("c09-working")
    real_click("byName('Stop')[0]")
    gone = wait(lambda: not wd.js("return byName('Stop').length"), 20)
    time.sleep(25)
    b1 = counts()[1]
    send_typed("Durdurduktan sonra")
    nxt = wait(lambda: counts()[1] > b1 and REPLY in wd.js("return botB().at(-1).innerText"), 90)
    record("c09_stop", "Stop ends the reply: no answer for it; the next message is answered",
           f"stop shown={bool(stop)} stop gone={bool(gone)} replies {b0}->{b1} next answered={bool(nxt)}",
           bool(stop and gone and b1 == b0 and nxt), [s1, wd.shot("c09-after-stop")])


@case
def c10_copy_paste():
    text = "kopya çğış İÖÜ 123"
    focus_composer(); key("ctrl+a"); key("BackSpace")
    type_(text); key("ctrl+a"); key("ctrl+c"); time.sleep(0.5)
    clip = clipboard()
    key("BackSpace"); key("ctrl+v"); time.sleep(0.5)
    pasted = composer_value()
    outside = "dış pano: şeker ğ"
    set_clipboard(outside)
    focus_composer(); key("ctrl+a"); key("BackSpace"); key("ctrl+v"); time.sleep(0.5)
    pasted2 = composer_value()
    # Copy a reply with the mouse: select the last reply's text and Ctrl+C.
    reply_sel = wd.js("const b = botB().at(-1); if (!b) return ''; const r = document.createRange(); r.selectNodeContents(b); const s = getSelection(); s.removeAllRanges(); s.addRange(r); return s.toString()")
    key("ctrl+c"); time.sleep(0.5)
    clip2 = clipboard()
    focus_composer(); key("ctrl+a"); key("BackSpace")
    ok = clip.strip() == text and pasted == text and pasted2 == outside and REPLY in clip2
    record("c10_copy_paste", "Ctrl+C/Ctrl+V in the composer and from another program keep the text; a selected reply copies",
           f"clip={clip!r} pasted={pasted!r} outside pasted={pasted2!r} reply copy={clip2[:60]!r}", ok,
           [wd.shot("c10-copy-paste")])


def attach_button():
    return ("(() => { const bar = document.querySelector('[data-testid=composer-bar]') || document; "
            "return [...bar.querySelectorAll('button')].filter(vis).find(b => /attach|file|add|upload|plus/i.test(nameOf(b) + ' ' + (b.getAttribute('data-testid') || ''))) })()")


def shot_screen(name):
    screen(name)
    return name


def file_of(name, body):
    p = pathlib.Path(tempfile.gettempdir()) / name
    p.write_text(body, encoding="utf-8")
    return p


@case
def c11_attach_dialog():
    labels = wd.js("const bar = document.querySelector('[data-testid=composer-bar]') || document; return [...bar.querySelectorAll('button')].filter(vis).map(b => nameOf(b) + '|' + (b.getAttribute('data-testid') || ''))")
    note("composer buttons", labels)
    f = file_of("tour-dialog.txt", "dosya penceresi ile eklendi çğ\n")
    before = dialog_windows()
    if not real_click(attach_button()):
        record("c11_attach_dialog", "-", f"no attach button among {labels}", None, [wd.shot("c11-no-button")]); return
    time.sleep(1)
    # The web app may open a menu first: pick its file item.
    if wd.js("return byNameRe('upload|file|computer|device', '[role=menuitem]').length"):
        real_click("byNameRe('upload|file|computer|device', '[role=menuitem]')[0]")
    dlg = wait(lambda: [w for w in dialog_windows() if w not in before], 15)
    s1 = shot_screen("c11-dialog")
    if not dlg:
        record("c11_attach_dialog", "the system file dialog opens", "no dialog window appeared", False, [s1]); return
    if not WIN:
        key("ctrl+l")
    type_(str(f)); key("Return")
    chip = wait(lambda: "tour-dialog.txt" in wd.text(), 15)
    s2 = wd.shot("c11-chip")
    focus_composer(); type_("dosya penceresinden"); key("Return")
    sent = wait(lambda: wd.js("return !!document.querySelector('[data-testid=transcript]') && document.querySelector('[data-testid=transcript]').innerText.includes('tour-dialog.txt')"), 30)
    dl = wait(lambda: wd.js("return byName('Download tour-dialog.txt').length"), 40)
    record("c11_attach_dialog", "the system dialog picks a file; it shows in the composer and is sent in this chat",
           f"dialog={bool(dlg)} chip={bool(chip)} in transcript={bool(sent)} download button={bool(dl)}",
           bool(chip and sent), [s1, s2, wd.shot("c11-sent")])


@case
def c12_attach_drop():
    if WIN:
        record("c12_attach_drop", "-", "a drag from another program is not automated on the Windows runner (OLE drag)", None); return
    f = file_of("tour-drop.txt", "surukle birak çğ\n")
    src = subprocess.Popen([sys.executable, os.environ["DRAG_SOURCE"], str(f)], stdout=subprocess.PIPE, text=True)
    wait(lambda: src.stdout.readline().strip() == "ready", 15)
    subprocess.run(["xdotool", "search", "--name", "^drag source$", "windowmove", "--sync", "0", "0", "windowraise"])
    r = wd.js("const e = composer(); const b = e.getBoundingClientRect(); return [b.x + b.width/2, b.y + b.height/2, innerWidth, innerHeight]")
    gx, gy, gw, gh = geom()
    x, y = gx + (gw - r[2]) / 2 + r[0], gy + (gh - r[3]) + r[1]
    X("mousemove", "40", "40", "mousedown", "1")
    for i in range(1, 6):
        X("mousemove", str(40 + i * 8), str(40 + i * 8)); time.sleep(0.1)
    for nudge in (0, 6, 0):
        X("mousemove", str(int(x + nudge)), str(int(y))); time.sleep(0.4)
    X("mouseup", "1")
    src.kill()
    chip = wait(lambda: "tour-drop.txt" in wd.text(), 15)
    s1 = wd.shot("c12-drop-chip")
    url_same = "/app/" in wd.url()
    focus_composer(); type_("surukleyerek"); key("Return")
    sent = wait(lambda: wd.js("return (document.querySelector('[data-testid=transcript]')?.innerText || '').includes('tour-drop.txt')"), 30)
    record("c12_attach_drop", "a file dropped on the chat attaches to the message and is sent in this chat; the page stays",
           f"chip={bool(chip)} page kept={url_same} in transcript={bool(sent)}", bool(chip and sent and url_same),
           [s1, wd.shot("c12-sent")])


def downloads_dir():
    return pathlib.Path(os.path.expanduser("~")) / "Downloads"


@case
def c13_download():
    d = downloads_dir()
    before = set(d.glob("*")) if d.exists() else set()
    if not wd.js("return byName('Download tour-dialog.txt').length"):
        record("c13_download", "-", "no sent attachment to download (c11 did not send one)", None, [wd.shot("c13-none")]); return
    real_click("byName('Download tour-dialog.txt')[0]")
    new = wait(lambda: [p for p in (set(d.glob("*")) if d.exists() else set()) - before if not p.name.endswith((".part", ".download", ".crdownload"))], 30)
    time.sleep(1)
    content = new[0].read_text(encoding="utf-8", errors="replace") if new else ""
    s1 = wd.shot("c13-after-download")
    page_kept = "/app/" in wd.url()
    record("c13_download", "the file goes to Downloads with the same content; the chat stays in the window",
           f"files={[p.name for p in new or []]} content={content!r} page kept={page_kept} url={wd.url()}",
           bool(new) and "dosya penceresi" in content and page_kept, [s1])
    # The chat's Markdown export (a download the page makes itself).
    before = set(d.glob("*")) if d.exists() else set()
    if real_click("document.querySelector('[data-roster-bot-id][aria-current=\"page\"]')", button=3):
        time.sleep(1)
        real_click("byName('Export', '[role=menuitem]')[0]"); time.sleep(1)
        real_click("byName('Download Markdown', '[role=menuitem]')[0]")
        new = wait(lambda: [p for p in set(d.glob("*")) - before if p.suffix == ".md"], 20)
        md = new[0].read_text(encoding="utf-8", errors="replace") if new else ""
        record("c13b_export_markdown", "Export > Download Markdown saves the chat as a .md in Downloads",
               f"files={[p.name for p in new or []]} has reply={REPLY in md} has Turkish={'ç ğ ı İ' in md}",
               bool(new) and REPLY in md, [wd.shot("c13b-export")])
    else:
        record("c13b_export_markdown", "-", "no current roster item to right-click", None)


def opened_links():
    if WIN:
        import psutil
        out = []
        for p in psutil.process_iter(["name", "cmdline"]):
            if (p.info["name"] or "").lower() in ("msedge.exe", "chrome.exe", "firefox.exe"):
                out += [a for a in (p.info["cmdline"] or []) if a.startswith("http")]
        return out
    f = pathlib.Path(os.environ.get("OPENED_LOG", "/nonexistent"))
    return f.read_text().split() if f.exists() else []


@case
def c14_external_link():
    link = "https://example.com/tur-link?x=1"
    before = opened_links()
    send_typed(f"Bağlantı {link}")
    a = until_js(f"[...document.querySelectorAll('main a[href]')].filter(vis).find(e => e.href.startsWith({json.dumps(link[:28])}))", 20)
    url0 = wd.url()
    if a:
        real_click(f"[...document.querySelectorAll('main a[href]')].filter(vis).filter(e => e.href.startsWith({json.dumps(link[:28])})).at(-1)")
    time.sleep(3)
    got = [x for x in opened_links() if x not in before]
    ok = any(link in x for x in got) and wd.url() == url0
    record("c14_external_link", "a link to another site opens in the browser, exactly that address; the window stays",
           f"linkified={bool(a)} handed to browser={got} window url same={wd.url() == url0}", ok, [wd.shot("c14-link")])
    # A page asking for a new window (a sign-in popup does this).
    before = opened_links()
    wd.js("window.open('https://example.org/popup-signin?state=t', 'signin', 'width=500,height=600'); return 1")
    time.sleep(3)
    got = [x for x in opened_links() if x not in before]
    wins = len(dialog_windows())
    record("c14b_popup", "a new-window request (sign-in popup) goes to the browser; no second app window",
           f"handed to browser={got} extra windows={wins} url={wd.url()}", any("popup-signin" in x for x in got) and wd.url() == url0,
           [wd.shot("c14b-popup")])


@case
def c15_approval():
    res = wd.js_async("fetch('/rpc/autoReview/set', {method:'POST', credentials:'include', headers:{'content-type':'application/json'}, body: JSON.stringify({json:{mode:'ask'}})}).then(r => r.text().then(t => done(r.status + ' ' + t.slice(0,120)))).catch(e => done('ERR ' + e))")
    note("autoReview/set", res)
    fetch = "[e2e-tool:web_fetch b64:" + base64.b64encode(b'{"url":"https://dozo-e2e.invalid/"}').decode() + "]"
    send_typed("Oku " + fetch)
    card = until_js("byName('Deny').length", 60)
    s1 = wd.shot("c15-card")
    real_click("byName('Deny')[0]")
    denied = until_js("document.querySelector('main').innerText.includes('Denied')", 20)
    s2 = wd.shot("c15-denied")
    wait(lambda: not wd.js("return byName('Stop').length"), 60)
    send_typed("Tekrar oku " + fetch)
    card2 = until_js("byName('Allow once').length", 60)
    real_click("byName('Allow once')[0]")
    done_ = until_js(f"botB().some(e => e.innerText.includes({json.dumps(TOOL_DONE)}))", 60)
    record("c15_approval", "the tool asks first; Deny stops it and says Denied; Allow once runs it",
           f"card={bool(card)} denied={bool(denied)} second card={bool(card2)} tool ran={bool(done_)} (set: {res})",
           bool(card and denied and card2 and done_), [s1, s2, wd.shot("c15-allowed")])


def mid_reply_interrupt(name, how):
    until_js("composer()", 30)
    chat = wd.url()
    word = f"{name} {int(time.time()) % 100000} [e2e-slow:15]"
    u0, b0 = counts()
    send_typed(word)
    until_js("byName('Stop').length", 15)
    time.sleep(2)
    s1 = wd.shot(f"{name}-before")
    how()
    gone = wait(lambda: not app_running(), 90)
    relaunch()
    if MODE == "local":
        wait(lambda: wd.url().startswith("http://127.0.0.1"), 300, 2)
        STATE["base"] = base()
    wait(lambda: "/app" in wd.url(), 60)
    wd.go(chat)
    until_js("userB().length", 40)
    msg = wait(lambda: wd.js(f"return userB().filter(e => e.innerText.includes({json.dumps(word.split(' [')[0])})).length"), 30)
    reply = wait(lambda: counts()[1] > b0, 90)
    time.sleep(2)
    return {"app ended": bool(gone), "message kept (copies)": msg, "reply arrived": bool(reply), "replies": f"{b0}->{counts()[1]}",
            "url": wd.url()}, [s1, wd.shot(f"{name}-after")], bool(msg == 1 and reply)


@case
def c16_close_during_reply():
    seen, shots, ok = mid_reply_interrupt("kapat", close_window)
    record("c16_close_during_reply", "closing during a reply: reopened, the message is there once and the reply arrives",
           json.dumps(seen, ensure_ascii=False), ok, shots)


@case
def c17_kill_during_reply():
    seen, shots, ok = mid_reply_interrupt("oldur", kill_app)
    record("c17_kill_during_reply", "the app killed during a reply: reopened, the message is there once and the reply arrives",
           json.dumps(seen, ensure_ascii=False), ok, shots)


@case
def c18_server_lost_open_chat():
    until_js("composer()", 30)
    chat = wd.url()
    server_down()
    shots, urls = [], []
    for t, pause in ((3, 3), (10, 7), (25, 15)):
        time.sleep(pause)
        urls.append((t, wd.url()))
        shots.append(wd.shot(f"c18-down-{t}s"))
    word = f"cevrimdisi {int(time.time()) % 100000}"
    send_typed(word)
    time.sleep(5)
    shown_offline = wd.js(f"return userB().some(e => e.innerText.includes({json.dumps(word)}))")
    err = wd.js("return [...document.querySelectorAll('[role=alert],[data-sonner-toast],[role=status]')].map(e => e.innerText).join(' | ').slice(0, 300)")
    shots.append(wd.shot("c18-sent-offline"))
    up = server_up()
    time.sleep(20)
    urls.append(("up+20", wd.url()))
    shots.append(wd.shot("c18-back"))
    stayed = all(u.startswith(chat.split("?")[0][:30]) for _, u in urls)
    wd.go(wd.url() if wd.url().startswith("http") else chat); until_js("userB().length", 40); time.sleep(3)
    copies = wd.js(f"return userB().filter(e => e.innerText.includes({json.dumps(word)})).length")
    composer_left = composer_value()
    b1 = counts()[1]
    send_typed("geri geldi")
    ok_after = wait(lambda: counts()[1] > b1, 60)
    record("c18_server_lost_open_chat",
           "the open chat stays (no Can't reach takeover); a message sent while down is kept (sent later or left to retry), never lost; chat works again",
           f"urls={urls} server back={bool(up)} offline msg shown={shown_offline} notice={err!r} copies after reload={copies} "
           f"composer after reload={composer_left!r} next reply={bool(ok_after)}",
           stayed and bool(ok_after) and (copies == 1 or (composer_left or "").find(word) >= 0), shots)


@case
def c19_reload_offline():
    until_js("composer()", 30)
    chat = wd.url()
    server_down()
    activate(); key("ctrl+r")
    time.sleep(8)
    u1 = wd.url(); txt = wd.text()
    s1 = wd.shot("c19-reload-offline")
    cant = "reach" in txt.lower() or "ulaşıl" in txt.lower()
    server_up()
    tried = False
    if wd.js("return byName('Try again').length"):
        real_click("byName('Try again')[0]"); tried = True
    back = wait(lambda: wd.url().startswith(chat[:25]) and wd.js("return !!composer()"), 60)
    record("c19_reload_offline", "Ctrl+R with the server down shows the app's Can't reach screen; Try again brings the chat back",
           f"url offline={u1} cant-reach text={cant} try again clicked={tried} back={bool(back)} url={wd.url()}",
           cant and bool(back), [s1, wd.shot("c19-back")])


@case
def c20_sign_out_and_other_account():
    real_click("document.querySelector('[data-testid=account-menu]') || byNameRe('account')[0]")
    time.sleep(1)
    real_click("byName('Sign out', '[role=menuitem],button,[role=button]')[0]")
    out = wait(lambda: "/sign-in" in wd.url(), 20)
    s1 = wd.shot("c20-signed-out")
    back = None
    if MODE == "a":
        password_sign_in(os.environ["B_EMAIL"], PASSWORD)
        wait(lambda: "/onboarding" in wd.url() or "/app" in wd.url(), 40)
        time.sleep(4)
        txt = wd.text()
        leak = [w for w in (STATE.get("word"), "Türkçe:", "tour-dialog.txt", "cevrimdisi") if w and w in txt]
        if STATE.get("chat"):
            wd.go(STATE["chat"]); time.sleep(6)
            txt2 = wd.text()
            leak += [w for w in (STATE.get("word"), "Türkçe:", "tour-dialog.txt") if w and w in txt2]
        record("c20b_other_account", "account B sees nothing of account A, even at A's chat address",
               f"url={wd.url()} A's words seen by B={leak}", not leak, [wd.shot("c20b-account-b")])
    else:
        until_js("byName('Continue').length", 30)
        real_click("byName('Continue')[0]")
        back = wait(lambda: "/sign-in" not in wd.url() and wd.url().startswith(STATE["base"]), 60)
    record("c20_sign_out", "Sign out from the account menu returns to sign-in" + ("; signing in again works" if MODE != "a" else ""),
           f"signed out={bool(out)} signed in again={back}", bool(out), [s1])


wd.quit()
kill_app()
fails = [r["case"] for r in RESULTS if r["ok"] is False]
note("\nSUMMARY", len(RESULTS), "results;", "failed:", fails)
