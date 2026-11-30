# Desktop cold-start speed

`make hiz-masaustu` (or `run.sh [runs]`) measures the Linux AppImage of `desktop-v0.8.4` (`HIZ_DESKTOP_TAG` picks another release) (Tauri, WebKitGTK) in Docker under
Xvfb (1280x800). Output: `dozo/.stage/hiz/desktop/<timestamp>/` with `results.json`, `meta.json`,
`signature.txt` and per run `run-N/` (`run.json`, `window-mapped.png`, `final.png`, `after-idle.png`,
`app.log`). Last line `HIZ-MASAUSTU: OK` (exit 0) or `FAIL (...)` (exit 2).

- Every run is its own container (`dozo-hiz-desktop-<n>`, 3 CPUs, 6 GB) with a fresh HOME: a cold start
  with no web view cache or cookies. The server (`https://app.dozo.bot`) is saved in the settings file
  first, as after a first launch, so the window opens on the signed-out page. Nothing is signed in.
- The AppImage is extracted once before the timer starts (no FUSE in Docker), so extraction is not timed.
- Window mapped: first viewable top-level window of at least 100x100 (xwininfo, polled every 100 ms).
- Content visible: after the window is mapped, the window area (downsampled to 64x40) is not uniform
  (under 2% of cells differ from the commonest colour) and the next frame differs by under 1/255
  on average. The time is the first of the two stable frames. Open `final.png` to check it is the
  sign-in page and not an error page: the number alone cannot tell.
- Idle: 30 s after that, once a second, over the app's process tree (WebKit processes included):
  RSS sum (shared pages counted per process, PSS beside it) and CPU from `/proc` utime+stime, as
  percent of one core.
- The AppImage's `.sig` is checked with minisign against the updater key in `desktop/tauri.conf.json`;
  `meta.json` says `verified` or `unverified`.
