#!/usr/bin/env python3
"""One cold start of the Linux desktop app under Xvfb, measured. Runs inside the container.

usage: measure.py <AppRun> <out-dir> <server-url>
Writes <out-dir>/run.json and screenshots; exit 2 when the app never showed content.
"""
import json, os, re, shutil, signal, subprocess, sys, tempfile, time

APP, OUT, SERVER = sys.argv[1:4]
POLL = 0.1          # seconds between frames
IDLE = 30           # seconds of idle sampling
PAINT_TIMEOUT = 90  # seconds to wait for content
CLK = os.sysconf("SC_CLK_TCK")
W, H = 1280, 800
os.makedirs(OUT, exist_ok=True)


def run(*a, **k):
    return subprocess.run(a, capture_output=True, **k)


crop = []  # the app window's geometry once it is mapped: the black rest of the screen is not content


def grid():
    """The app window as a 64x40 raw RGB grid (None if the grab failed)."""
    r = run("import", "-window", "root", *crop, "-resize", "64x40!", "-depth", "8", "rgb:-")
    return r.stdout if r.returncode == 0 and len(r.stdout) == 64 * 40 * 3 else None


def uniform(g):
    """True when (almost) every cell has the commonest colour."""
    cells = [g[i:i + 3] for i in range(0, len(g), 3)]
    top = max(set(cells), key=cells.count)
    far = sum(1 for c in cells if max(abs(c[k] - top[k]) for k in range(3)) > 12)
    return far < len(cells) * 0.02


def diff(a, b):
    return sum(abs(x - y) for x, y in zip(a, b)) / len(a)


def shot(name):
    run("import", "-window", "root", os.path.join(OUT, name))


def windows():
    """Viewable top-level windows of at least 100x100 (id -> description)."""
    out = run("xwininfo", "-root", "-children").stdout.decode("utf8", "replace")
    found = {}
    for line in out.splitlines():
        m = re.match(r"\s+(0x[0-9a-f]+) .*?(\d+)x(\d+)\+-?\d+\+-?\d+", line)
        if m and int(m[2]) >= 100 and int(m[3]) >= 100:
            geo = re.search(r"(\d+x\d+\+-?\d+\+-?\d+)", line)[1]
            info = run("xwininfo", "-id", m[1]).stdout.decode("utf8", "replace")
            if "IsViewable" in info:
                found[m[1]] = (line.strip(), geo)
    return found


def tree(root):
    kids, stat = {}, {}
    for d in os.listdir("/proc"):
        if not d.isdigit():
            continue
        try:
            s = open(f"/proc/{d}/stat").read()
            f = s[s.rindex(")") + 2:].split()
            kids.setdefault(int(f[1]), []).append(int(d))
            stat[int(d)] = (int(f[11]) + int(f[12]), s[s.index("(") + 1:s.rindex(")")])
        except OSError:
            pass
    out, todo = {}, [root]
    while todo:
        p = todo.pop()
        if p in stat:
            out[p] = stat[p]
        todo += kids.get(p, [])
    return out


def mem(pid):
    rss = pss = 0
    try:
        for l in open(f"/proc/{pid}/status"):
            if l.startswith("VmRSS:"):
                rss = int(l.split()[1])
        for l in open(f"/proc/{pid}/smaps_rollup"):
            if l.startswith("Pss:"):
                pss = int(l.split()[1])
    except OSError:
        pass
    return rss, pss


home = tempfile.mkdtemp(prefix="home-")           # fresh profile: cold start
cfg = os.path.join(home, ".config/dev.ssilistre.dozo")
os.makedirs(cfg)
open(os.path.join(cfg, "server"), "w").write(SERVER + "/\n")  # server already chosen, as after first launch

xv = subprocess.Popen(["Xvfb", ":99", "-screen", "0", f"{W}x{H}x24", "-nolisten", "tcp"],
                      stderr=subprocess.DEVNULL)
env = dict(os.environ, DISPLAY=":99", HOME=home, XDG_CONFIG_HOME=home + "/.config",
           XDG_DATA_HOME=home + "/.local/share", XDG_CACHE_HOME=home + "/.cache",
           WEBKIT_DISABLE_DMABUF_RENDERER="1", LIBGL_ALWAYS_SOFTWARE="1", NO_AT_BRIDGE="1")
os.environ["DISPLAY"] = ":99"
for _ in range(100):
    if run("xdpyinfo").returncode == 0:
        break
    time.sleep(0.05)

log = open(os.path.join(OUT, "app.log"), "wb")
res = {"ok": False}
t0 = time.time()
app = subprocess.Popen(["dbus-run-session", "--", APP], env=env, stdout=log, stderr=subprocess.STDOUT,
                       start_new_session=True)
try:
    prev, first_paint, stable_since, t_window, win_line = None, None, None, None, None
    painted = None
    while time.time() - t0 < PAINT_TIMEOUT and app.poll() is None:
        ta = time.time()
        if t_window is None:
            w = windows()
            if w:
                t_window = time.time() - t0
                win_line, geo = next(iter(w.values()))
                crop[:] = ["-crop", geo, "+repage"]
                shot("window-mapped.png")
        g = grid()
        tb = time.time()
        if g is not None and t_window is not None and not uniform(g):
            now = (ta + tb) / 2 - t0
            if first_paint is None:
                first_paint = now
            if prev is not None and diff(prev[1], g) < 1.0:
                painted = prev[0]  # the first of the two stable frames
                break
            prev = (now, g)
        else:
            prev = None
        time.sleep(max(0, POLL - (time.time() - ta)))
    res.update(window_mapped_s=t_window, window_line=win_line, first_nonuniform_s=first_paint,
               content_visible_s=painted)
    if painted is None:
        shot("final.png")
        res["error"] = "exited" if app.poll() is not None else "no content within %ds" % PAINT_TIMEOUT
    else:
        shot("final.png")  # right after the stable pair
        # idle sampling
        samples, base, last = [], {}, {}
        t_end = time.time() + IDLE
        n = 0
        while time.time() < t_end:
            tr = tree(app.pid)
            rss = pss = 0
            for pid in tr:
                a, b = mem(pid)
                rss += a; pss += b
            samples.append((rss, pss, len(tr)))
            for pid, (ticks, name) in tr.items():
                base.setdefault(pid, (ticks, time.time(), name))
                last[pid] = (ticks, time.time())
            n += 1
            time.sleep(1)
        cpu_ticks = sum(last[p][0] - base[p][0] for p in base)
        names = sorted({v[2] for v in base.values()})
        res.update(ok=True,
                   idle_seconds=IDLE, samples=len(samples),
                   rss_mib_mean=sum(s[0] for s in samples) / len(samples) / 1024,
                   rss_mib_max=max(s[0] for s in samples) / 1024,
                   pss_mib_mean=sum(s[1] for s in samples) / len(samples) / 1024,
                   processes_max=max(s[2] for s in samples),
                   process_names=names,
                   cpu_percent_of_one_core=cpu_ticks / CLK / IDLE * 100)
        shot("after-idle.png")
finally:
    try:
        os.killpg(app.pid, signal.SIGTERM)
        app.wait(timeout=5)
    except Exception:
        try:
            os.killpg(app.pid, signal.SIGKILL)
        except Exception:
            pass
    xv.terminate()
    shutil.rmtree(home, ignore_errors=True)
json.dump(res, open(os.path.join(OUT, "run.json"), "w"), indent=1)
print(json.dumps(res))
sys.exit(0 if res["ok"] else 2)
