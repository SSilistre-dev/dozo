"""The signed-in sites rule against a real browser on a real screen in the bot computer image, offline.

Run by site-sessions-image.sh inside the image. Every address resolves to a web server of this test, which
notes each request. It checks what the gate is told about the tab in front (the `front` request of
packages/adapters/src/dozo-site-sessions.script.ts), and that the page browser takes no step and sends no
request where a call names a site as locked: on the site, after a page moves there, in a frame of it, and
from a script.
"""
import http.server, json, os, shutil, subprocess, sys, threading, time

sys.path.insert(0, "/usr/local/lib/rakazo")
from page_secrets import CdpClient, discover_ws_url  # noqa: E402

HOME = os.environ["HOME"]
SOURCE = open("/src/dozo-site-sessions.script.ts").read()
SCRIPT = SOURCE[SOURCE.index("String.raw`") + 11:SOURCE.rindex("`;")].replace("/home/rakazo", HOME)
PROFILE = f"{HOME}/.browser-profiles/chromium-bot-" + "f" * 32
BROWSER = next(filter(None, map(shutil.which, ("chromium", "google-chrome", "brave-browser"))))
PORT = 9228  # rakazo-page-browser reads the port from the display's number.
ENV = {**os.environ, "DISPLAY": ":7"}
SITE = "example.test"
PAGES = {
    "example.test": "<title>Inbox</title><button onclick=\"fetch('/posted', {method: 'POST'})\">Send</button>",
    "other.test": "<title>Other</title><button onclick=\"fetch('/posted', {method: 'POST'})\">Send</button>"
                  "<a href='http://example.test/'>Go there</a>",
    "framing.test": "<title>Framing</title><button onclick=\"fetch('/posted', {method: 'POST'})\">Send</button>"
                    "<iframe src='http://example.test/' width=300 height=100></iframe>",
}
requests, failures = [], []


def check(ok, what):
    print(("ok   " if ok else "FAIL ") + what, flush=True)
    if not ok:
        failures.append(what)


class Site(http.server.BaseHTTPRequestHandler):
    def answer(self):
        host = self.headers.get("Host", "").split(":")[0]
        requests.append((self.command, host, self.path))
        body = PAGES.get(host, "").encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    do_GET = do_POST = answer

    def log_message(self, *_):
        pass


def front(*sites):
    done = subprocess.run(["python3", "-I", "-c", SCRIPT, json.dumps({"op": "front", "sites": sites, "profile": PROFILE})],
                          capture_output=True, text=True, timeout=70, env=ENV)
    return json.loads(done.stdout or json.dumps({"stderr": done.stderr[-2000:]}))


def page_browser(command, args):
    done = subprocess.run(["rakazo-page-browser", command, json.dumps(args)], capture_output=True, text=True,
                          timeout=90, env=ENV)
    return json.loads(done.stdout or json.dumps({"stderr": done.stderr[-2000:]}))


def went(site, method=None):
    """Requests that reached this site's server since the last reset (the browser asks for an icon by itself)."""
    return [r for r in requests if r[1] == site and r[2] != "/favicon.ico" and method in (None, r[0])]


def ref(result, text):
    return next((e["ref"] for e in result.get("elements", []) if text in json.dumps(e)), None)


server = http.server.ThreadingHTTPServer(("127.0.0.1", 8099), Site)
threading.Thread(target=server.serve_forever, daemon=True).start()
subprocess.Popen(["Xvfb", ":7", "-screen", "0", "1280x800x24"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
os.makedirs(PROFILE, exist_ok=True)
check(front(SITE) == {"ok": True, "url": "", "shown": [], "guards": True},
      f"with no browser nothing is in front, and this image can keep to locked sites ({front(SITE)})")
browser = subprocess.Popen(
    [BROWSER, "--test-type", "--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu", "--password-store=basic",
     "--no-first-run", "--no-default-browser-check", "--remote-debugging-address=127.0.0.1",
     f"--remote-debugging-port={PORT}", f"--user-data-dir={PROFILE}",
     "--host-resolver-rules=MAP *:80 127.0.0.1:8099", "--disable-features=HttpsUpgrades,HttpsFirstBalancedModeAutoEnable",
     "http://other.test/"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=ENV)
client = None
for _ in range(150):
    try:
        client = CdpClient(discover_ws_url(PORT))
        client.connect()
        break
    except Exception:  # noqa: BLE001
        time.sleep(0.2)


def open_tab(url, **how):
    target = client.call("Target.createTarget", {"url": url, **how})["targetId"]
    time.sleep(1.5)
    return target


# The tab in front, and which sites a person could see now.
time.sleep(1.5)
tab = client.call("Target.getTargets")["targetInfos"]
other = next(t["targetId"] for t in tab if t["type"] == "page")
inbox = open_tab("http://mail.example.test/")
check(front(SITE)["shown"] == [SITE] and "mail.example.test" in front(SITE)["url"], "a tab on the site is seen in front")
client.call("Target.activateTarget", {"targetId": other})
time.sleep(1)
seen = front(SITE)
check(seen["shown"] == [] and "other.test" in seen["url"], f"behind another tab it is not ({seen})")
window = open_tab("http://example.test/", newWindow=True)
client.call("Target.activateTarget", {"targetId": other})
time.sleep(1)
seen = front(SITE, "shop.test")
check(seen["shown"] == [SITE], f"in a window of its own it is, with another tab in front ({seen})")
client.call("Target.closeTarget", {"targetId": window})
client.call("Target.closeTarget", {"targetId": inbox})
client.call("Target.activateTarget", {"targetId": other})
time.sleep(1)

# Steps of the page tools.
LOCK = {"lockedSites": [SITE]}


def act(url, steps, locks=LOCK):
    """Opens url, takes the steps (an element by its text) and returns the reply."""
    page_browser("navigate", {"url": url})
    shown = page_browser("snapshot", {})
    named = [{**s, "ref": ref(shown, s["ref"])} if "ref" in s else s for s in steps]
    requests.clear()
    result = page_browser("act", {"actions": named, **locks})
    time.sleep(1)
    return result


send, enter = {"kind": "click", "ref": "Send"}, {"kind": "press", "key": "Enter"}
result = act("http://example.test/", [send], {})
check(result.get("ok") and len(went(SITE, "POST")) == 1, f"without a lock a button on the site works ({result.get('error')})")
result = act("http://example.test/", [send])
check(not result["ok"] and result["completed"] == 0 and not went(SITE), f"with one nothing is pressed there ({result.get('error')})")
result = act("http://other.test/", [send])
check(result["ok"] and len(went("other.test", "POST")) == 1, f"another site works as before ({result.get('error')})")
result = act("http://other.test/", [{"kind": "click", "ref": "Go there"}, {"kind": "wait", "ms": 1500}, enter])
check(not result["ok"] and result["completed"] >= 1 and not went(SITE, "POST"),
      f"steps end where a link leads to the site ({result.get('completed')}, {result.get('error')})")
result = act("http://framing.test/", [send])
check(result["ok"] and len(went("framing.test", "POST")) == 1, f"a page that embeds the site can be used ({result.get('error')})")
result = act("http://framing.test/", [enter])
check(not result["ok"] and result["completed"] == 0, f"a key that could land in its frame is not pressed ({result.get('error')})")


# Scripts.
def script(url, code, locks=LOCK):
    page_browser("navigate", {"url": url})
    requests.clear()
    result = page_browser("run", {"code": code, **locks})
    time.sleep(1)
    return result


post = "page.evaluate(\"fetch('http://example.test/posted', {method: 'POST', mode: 'no-cors'}).catch(() => 0)\")"
result = script("http://other.test/", post, {})
check(result.get("ok") and len(went(SITE, "POST")) == 1, f"without a lock a script reaches the site ({result.get('error')})")
result = script("http://other.test/", post)
check(result.get("ok") and not went(SITE), f"with one its request does not arrive ({went(SITE)}, {result.get('error')})")
script("http://other.test/", "page.click('a')\npage.wait_for_timeout(1000)")
check(not went(SITE), f"nor does its click on a link there ({went(SITE)})")
result = script("http://example.test/", "page.click('button')")
check(not result["ok"] and not went(SITE), f"a script does not start on the site ({result.get('error')})")

client.call("Browser.close")
browser.wait(10)
print("SIGNED-IN-SITES-IMAGE:", "PASS" if not failures else f"FAIL ({len(failures)})")
sys.exit(0 if not failures else 2)
