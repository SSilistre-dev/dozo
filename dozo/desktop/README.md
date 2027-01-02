# Dozo for macOS, Windows and Linux

A small native window around the Dozo web app, written in Rust with Tauri 2. It is the fork's own
shell. Upstream's Electron app in `apps/desktop` is separate and is neither edited nor renamed.

## What it does

- The first launch opens `https://app.dozo.bot` (`DEFAULT_SERVER` in `src/settings.rs`) without
  asking. Another server, or the server on this computer, which the app downloads, sets up and
  runs itself ("The server on this computer" below), is chosen from the menu (Dozo, Change
  Server…) or from Settings, and the choice is saved.
- A server that cannot be reached gives a screen with Try again and Change server, not a blank page.
  On Linux and Windows the web view puts its own error page in the window when a load fails (a
  refused connection, a name that does not resolve, a timeout); the app sees that failure and shows
  this screen instead (`src/load_failed.rs`), which `tests/linux_gate.py` checks.
- A chosen server (not the one on this computer) is the window's first page: no bundled page
  before it (`src/start.rs`). The web view says nothing of a load that failed, so the app watches
  for the page's document to start arriving: none within 20 seconds, or within 2 seconds of a
  failed connection probe (which can itself take about 4 seconds per address), sends the window
  back to the bundled page, which connects and shows the screen above as it always did. A page
  that is arriving is never cancelled, however slow, and the watch ends when the window is sent to
  a screen of the app (Change Server). With no server chosen, or the one on this computer (it
  waits for its start), the window opens on the bundled page. Known limits: a window whose server
  accepts connections but never answers is blank until the 20 seconds pass; and behind a proxy
  (the probe ignores it), a server that takes longer than the probe plus those 2 seconds to send
  its first byte is loaded twice.
- Standard macOS menus (About, Settings…, Change Server…, Reload, Quit, and the Edit menu's
  shortcuts). The window comes back at its last size and position.
- Zoom: Ctrl (Cmd on macOS) with + or =, - and 0, on the number pad too, zooms the window's pages
  in, out and back to 100%, in browser steps from 50% to 300%; macOS also has Actual Size, Zoom In
  and Zoom Out in the View menu. Kept as `zoom=<percent>` in the settings file. The keys are read
  in the page, so they follow the keyboard's layout (on a Turkish keyboard + is Shift+4); they work
  on the app's own screens too, not in the small windows (Settings, the questions), which stay at
  100%, nor while a frame inside the page has the focus (`src/zoom.rs`).
- Settings (Dozo, Settings…, Cmd+,; Ctrl+, on Windows and Linux): one window that lists what the
  Dozo menu offers right now, switches first. See "Settings" below.
- Let Bots Use This Computer (in the Dozo menu): the person's own bots can run commands on this
  computer instead of a hosted one. See "Bots on this computer" below.
- Links to other sites open in the default browser. Downloads go to the Downloads folder. File
  inputs open the system file dialog. Files dropped on the chat attach to the message
  (`src/file_drop.rs`): on macOS and Windows the web view hands the page the drop, without
  Tauri's own drop handler, which would take it. WebKitGTK gives a page's drop no files, so on
  Linux the app reads the dropped files and drops them on the page under the pointer itself, up
  to 64 MB a drop; it shows no drop outline while the files are dragged over. A file dropped
  elsewhere does not replace the page. Linux is tried by `tests/linux_gate.py`; macOS and Windows
  were read in Tauri's and wry's source, not tried by hand. The session survives a restart: cookies and site storage
  are kept by the system web view.

## What it leaves out

- It does not imitate upstream's desktop bridge, so the web app behaves as it does in a browser:
  no update section, no in-chat search bar, no custom window buttons. Upstream's native features
  (its own server on this computer, Docker management) are not here; the server on this computer
  and updates are the app's own (below). Bots using this computer is the app's own too (below), with a menu item
  and a row in Settings rather than a switch in the web app's settings, which only that bridge
  would show.
- Anything that leaves the server's origin opens in the browser. A sign-in that redirects to
  another site therefore finishes in the browser, not in the app; sign in with email and password.
  The one exception is the hosted account's sign-in on the server on this computer (below).
  A link that asks for a new window also opens in the browser, even on the same origin.
- The server address must be the one the pages are served from. An address that redirects to
  another host (a bare domain to `www.`) opens the browser and ends on the "Can't reach" screen.
- Camera, location and similar requests from a page are denied. The microphone and notifications
  are allowed for the server's own origin only (below).
- Links to the browser are limited to one a second, so a page cannot flood it.
- The menus, the windows, the dialogs and the local screens (choosing a server, the server on this
  computer, "Can't reach", Back Up, Connect Phone) are in Turkish when the language the person
  chose in the web app is Turkish, and in English otherwise (`src/words.rs`). The page reports its
  language with each read of `desktop_settings`; the app keeps it in the settings file
  (`language=`), so the menus, which are built before any page loads, follow it from the next
  start. Until a page has reported one, the system's language decides. The pages in `ui/` are
  written in English and get the Turkish from the app (`words`, `ui/words.js`). A test holds every
  sentence the pages and the code show to an entry in the one table, and every entry to a sentence
  still shown. CI keeps pictures of these screens in both languages: on Linux under a Turkish and
  an English system locale (`dozo-linux-language-shots`), on Windows with the web app's language
  in the settings file (`dozo-windows-language-shots`), since a runner's Windows display language
  changes only at the next sign-in.
- The password manager switch is disabled, with one line that names the supported programs, while
  none is installed; the app looks again each time Settings is read, so one installed later works
  without a restart.

## Settings

- One window (`src/prefs.rs`, page `ui/prefs.html`) with every item of the Dozo menu that is on
  right now, switches first, under the menu's words and in its state: Let Bots Use This Computer,
  Open at Login, Keep Running in Background, Push to Talk, Change Server…, and, while the server on this
  computer runs, Connect Phone…, Back Up…, Restore…, Reset Password…, Save Diagnostics… and its
  Licenses (the bundle's third-party notices, in the browser). Delete Local Server Data… is there
  whenever that server's folder has data. Restart to Update is there while an update waits. The
  app's version is at the bottom.
- The list is read from the menu itself, so an item added to the Dozo menu shows here too, and
  picking a row does exactly what picking the item does (`run` in `src/main.rs`). Reload, Quit and
  Settings… stay in the menu only. The window reads the list again when something it shows
  changes, never on a timer.
- The menu items all stay where they were. Change Server… also brings the app window forward, as
  it is picked from Settings too.
- Settings… and Cmd+, (Ctrl+,) open the Desktop app section of the web app's settings while the
  window shows the chosen server's page (`open_settings` in `src/main.rs`): the page's address is
  changed in place, with no reload, so nothing typed in it is lost. If the page never calls the
  bridge within three seconds (a web app without the section), or the window shows something else
  (no server chosen, the server not reached, a local screen), this window opens instead.
- The section also lists Restart to Update while an update waits, and Connect Phone, Back Up,
  Restore, Reset Password, Save Diagnostics and Licenses while the server on this computer is the
  chosen one and runs (a remote server's page is never offered them). Each of the first five asks
  the person in the app's own window before it starts, as turning on a switch does, and is checked
  again when the person answers; Licenses only opens a page in the browser. After three questions
  turned down or left unanswered within five minutes, the page is asked nothing more for a while;
  the menu and this window are not affected. The logins stay here: the Logins button of the
  section opens this window, because the picker reads them from the password manager.
- In the app, the web app's settings show a "Desktop app" section (General): Open at Login, Keep
  Running in Background, Push to Talk, Let Bots Use This Computer, the password manager, Change
  Server and the version, read from the app through its bridge (`src/page_bridge.rs`, see
  Security) and kept current as they change. An older app without the bridge shows a "Desktop
  app" row instead and, while no computer of the account is connected, "Connect this computer"
  (in General's Computers group); both go to `dozo-app://settings`, which opens this window. In a browser none of it is shown: only the app's window sets
  `window.dozoDesktopShell` before a page loads.

### Changing servers

Choose **Change Server…** and enter the HTTPS address of your server. Plain HTTP works only
on this computer. Editing the address clears the previous error. If a slow connection attempt
finishes while you type, the form keeps your draft. Choose **Connect** to use the new address.

![The Change Server form explains why a remote address needs HTTPS](../brand/assets/readme/desktop-server.png)

## The microphone

The server's page may use the microphone, so dictation (hold the microphone in the composer) and
calls work as in a browser. Nothing else may: the decision is `answer` in `src/alerts.rs`, taken
when the page asks, for a page whose origin is exactly the chosen server's. A frame from another
origin is refused by the web view itself before it asks, as a browser refuses it without the
page's permission. The camera stays refused, and a request for the camera and the microphone
together is refused whole. The page asks only when the person starts dictation or a call.

The system decides as well, once per app, and its answer is what counts:

- macOS: the first request shows the system's question with the sentence in `Info.plist`
  ("Dozo uses the microphone only while you talk to your bots."); the app's signature carries the
  hardened runtime's microphone entitlement (`Entitlements.plist`). A refusal, there or later in
  System Settings, Privacy & Security, Microphone, reaches the page as a denied request and the
  composer shows its own error. Web speech recognition is not offered to the page (no speech
  recognition usage description), so dictation goes to the server's voice provider. Not built or
  tried on a Mac yet.
- Windows: Settings, Privacy & security, Microphone, "Let desktop apps access your microphone"
  decides; the system shows its microphone icon in the taskbar while it is in use. Compiled, not
  tried.
- Linux: no system question. WebKitGTK has media capture off until the app turns it on
  (`src/microphone_gtk.rs`), and records through GStreamer from PulseAudio or PipeWire. Tried by
  `tests/linux_gate.py` against a PulseAudio sine source: the server's page gets the microphone,
  a frame from another origin and a camera request do not.

While the microphone is open, the system shows it: the menu bar indicator on macOS, the taskbar
icon on Windows, and on Linux the desktop's own indicator where it has one (GNOME 41 and later).
The app adds no indicator of its own; Push to Talk brings the window forward, so the composer's
recording strip is in view as well.

## Push to Talk

A switch in the Dozo menu, off until chosen: Push to Talk (⇧⌘Space on macOS, Ctrl+Shift+Space on
Windows and Linux; the label names the keys). While on, the shortcut works with another app in
front. Held down, it brings the window forward and starts the composer's dictation, the same one
its microphone button starts; let go, it sends what was heard. No other voice path was added.

- The app has no bridge into the page: on the server's page only, it dispatches a `dozo-talk-key`
  window event (`down` or `up`) and reads nothing back (`src/talk.rs`). The web app's composer
  answers it (`apps/web/src/components/composer/dozo-hold-to-talk.ts`, reached through one
  anchored rule in `composer.tsx`): only the newest composer on screen, and only where its
  microphone could work. With no voice provider that transcribes and no recognizer in the web
  view, the shortcut only brings the window forward and the microphone stays closed.
- Refused shortcuts are said, not swallowed: when the system or another program already holds
  the keys, the switch goes back off, is saved off, and a message names the keys. The same
  happens at launch if the keys were taken since. On a Wayland desktop an app cannot have a
  shortcut that works while another app is in front, so the switch is refused there with a
  message (an app forced onto X11 with `GDK_BACKEND=x11` may use it).
- Saved as `push_to_talk=true` in the settings file below; missing means off. Registered from the
  app's Rust code only: no page is granted the shortcut plugin's commands.

Per system:

- Linux (X11): tried by `tests/linux_gate.py`: the shortcut reaches the server's page down and up,
  a frame from another origin hears nothing, the shortcut brings back a closed window, and a
  shortcut another program holds turns the switch off with a message.
- Windows: compiled and unit-tested on every change by the `dozo-desktop-windows` workflow, never
  tried by hand. The system refuses keys another app registered, which is reported.
- macOS: compiled and unit-tested on every change by the `dozo-desktop-macos` workflow (which also
  builds an ad hoc signed debug bundle and checks that it carries the microphone purpose string),
  never tried by hand. macOS does not always refuse keys the system or another app uses, so there a
  clash may show only as the shortcut doing nothing. The keys, labels and the Wayland refusal are
  chosen by an `Os` value in `src/talk.rs`, so the unit tests cover all three systems on any host.

## Open at Login and Keep Running in Background

Two switches in the Dozo menu, both off until chosen. Each is saved in the same file as the server
address (`server`, in the app's config folder): the address on the first line, then
`open_at_login=` and `keep_running=` lines. A file with the address alone, as older versions
wrote it, still reads, and a missing switch is off. The other way does not: a version from before
these switches cannot read the new file and asks for the server again. The file is written to a
`.tmp` beside it and renamed, so a crash never leaves half an address. They are menu events handled in Rust: no
command was added and `capabilities/local.json` is unchanged.

- Open at Login uses the system's own entry (a macOS launch agent, the Windows `Run` key, a Linux
  XDG autostart file), started with `--from-login`. The entry is the system's: at every launch the
  menu and the file are set to what it says, so one removed from outside shows as off.
- Keep Running in Background off: closing the window quits, as it always did.
- On: closing hides the window on macOS (the Dock icon shows it again). On Windows and Linux it
  hides to a tray icon (Open Dozo, Quit Dozo; a click on Windows shows the window). Where no tray
  icon can be clicked, the window is minimized instead and never hidden. Linux counts a tray as
  there only when something on the desktop hosts tray icons (GNOME needs an extension), and asks
  again at each close.
- A start from the login entry has no window only when the switch is on and the window can be
  brought back (the Dock, or a tray that shows); otherwise the window opens as usual. The window's
  last visible state is never restored, so a hidden exit never makes the next start hidden.
- Quit in the menu ends the app on every system, and so does Quit Dozo in the tray.
- A second launch starts no process: the running app shows its window and brings it forward, hidden
  or minimized (one started by the login entry is ignored). Without a session bus on Linux, a
  second app simply starts.
- The update check and Restart to Update work with the window hidden: once an update is waiting,
  the item is also at the top of the tray's menu. Restarting into an update always opens the
  window, even though the restarted process carries the login entry's argument (a `restarted` file
  beside `server` says so, and is gone once read). The restart releases the single-instance lock
  before it starts the new process (Tauri's `cleanup_before_exit`); this was read in the source,
  not run against a real update.
- Linux needs `libayatana-appindicator3` for the tray: the .deb depends on it, the AppImage carries it.
- macOS and Windows: compiled, not tried by hand. Only Linux runs under `tests/linux_gate.py`.

## The window's frame

The frame follows the web app's theme (light, dark and the named themes). The page cannot call the
app, so the colour travels the way the unread count does: in the desktop app's window only, the
web app puts its applied background (the page's `theme-color`) at the end of the title as ` #0e0e10` (last, so an app released before this one still reads the unread count from the start of the title)
(`apps/web/src/lib/dozo-desktop-badge.ts`), and `src/titlebar.rs` reads it for the server's origin
only: a six-digit hex colour, nothing else, nothing sent back. The window's tone (light or dark,
by the colour's luma) and its own surface colour follow it. A title with no colour leaves the frame
as it was; leaving the server (Change Server, the connection screens) puts the dark default back.

- Linux: tried by `tests/linux_gate.py`: the window's surface takes each colour the title carries
  and ignores a malformed one. The title bar itself is the window manager's or GTK's: it follows the
  tone (dark or light variant of the system theme), not the exact colour.
- macOS: compiled in, not tried. The title bar follows the tone and the window's colour shows
  through it only where the system makes it transparent.
- Windows: compiled, not tried. The caption follows the tone on recent Windows; its exact colour is
  not set (Tauri has no public call for it).

## Notifications and the unread badge

The web app's own notifications (a bot finished, asks a question or waits for approval, a run
failed) show as system notifications, and the number of unread chats sits on the app icon. The
page still cannot call the app: the system web view shows its notifications, and the count is
read from the page title, where the web app puts it as `(3) Dozo` (only the number; the rule in
`dozo/brand/brand.json` points `Shell.tsx` at `apps/web/src/lib/dozo-desktop-badge.ts`). No
setting, menu item, sound or text was added: the system's own notification settings apply.

- Permission: only for a page whose origin is exactly the chosen server's (scheme, host and port),
  decided by `answer` in `src/alerts.rs` at the moment the page asks, so after Change Server the
  new origin is the one that counts. The web view asks only for the window's own page: WebKitGTK
  and WebView2 refuse a frame from another origin themselves, and WebKitGTK also wants a click or
  key press behind the request (the web app asks when a message is sent). The Linux gate clicks a
  frame from another origin (denied) and one from the server's (granted). Every other permission
  stays denied.
- Badge: read only from a page on the server's origin; capped at `99+` on the Dock, at `9+` in the
  Windows taskbar overlay (an ink disc with white digits, drawn in `src/alerts.rs`), at 99 in a
  Linux launcher. Cleared at 0, and as soon as the window loads anything but the server (Change
  Server, the connection screens).
- A click on a notification brings the window back on Linux, hidden or minimized
  (`reveal_on_click`).

Per system:

- Linux (WebKitGTK). Notifications and the click: tried, by `tests/linux_gate.py`. Badge:
  compiled; it shows only where the desktop runs a launcher that reads libunity counts (Ubuntu
  Dock, KDE, Plank), and has not been seen.
- Windows (WebView2). Notifications and the badge (taskbar overlay): compiled, not tried. The
  click is not done: WebView2 shows the notification itself and tells the page, not the app.
- macOS (WKWebView). Notifications and the click: not done. WKWebView has no public way to grant
  a page notifications and refuses them; doing it would need private WebKit API or a bridge into
  the page. Badge (`set_badge_label`): written, not compiled on a Mac yet; the release workflow
  builds it.

Known limits:

- Linux keeps the grant only for the life of the web view's process: after a restart the page
  asks again, on the first click or key press in the window
  (`apps/web/src/lib/dozo-desktop-notify.ts`, desktop app's window only), and nothing notifies
  before that. Only the web app's own preferences decide what is shown: the per-bot switch,
  snoozing, and the open chat while the window is focused; the app adds no setting and no copy.
  Do Not Disturb is the system's: it holds the notifications the web view hands it. No
  message-hiding preference exists in the web app, so none is invented here.
- Windows keeps the grant in the web view's profile. An origin granted before Change Server keeps
  it there, though it can no longer be the window's page.

## Security

- A page loaded from a server can call the app only through its bridge (below). Otherwise what
  reaches the app from it is the title (read for the unread count only), the notifications the
  web view itself shows, and a visit to `dozo-app://settings`, which opens the Settings window
  (below). The app's commands are under Tauri's ACL (`build.rs`), and its capabilities
  (`capabilities/*.json`) grant them to the app's own screens, each to its own window. None has a
  `remote` entry and none must ever get one. The dialog plugin's commands are granted to no page:
  only the app's Rust code opens its dialogs.
- The bridge (`src/page_bridge.rs`, whose `CHANNELS` lists all of it) is three commands for the
  web app's "Desktop app" section: read the switches and the version, set a switch, open Change
  Server or the Settings window; and `zoom`, which the app's own key handler in the page calls to
  step the window's zoom (`src/zoom.rs`; the app's screens have it too). A capability file is fixed at build time and the server is chosen
  while the app runs, so they are granted to one origin while the app runs, the chosen server's,
  in the app window only, once its page starts loading there. Tauri cannot take a grant back, so
  each command checks again that it is called from the app window's own page on the origin
  chosen now; a server left behind is refused. A frame inside the page gets neither Tauri's call
  key nor the bridge (tested on Linux, which also tries real calls to `desktop_settings` from
  frames of another origin and of the server's own; a frame of the server's own that reaches into
  the top page's channel is the same page and the same trust, and the gate only reports what
  happens; on macOS and Windows this rests on the same Tauri rule and is not tested by hand). Input is a closed set of names and a boolean; anything else, a refused
  caller and a call over the rate limit get the same answer as a call that did nothing, and the
  switches are sent to the chosen server only. A read left waiting ends when a new read comes or
  the window's page changes, so none piles up, and opening a window from the page is held to once
  a second for each window (Change Server and Settings do not take each other's turn).
- A page changes at once only Push to Talk (its keys stay fixed; turning it on at most once in 30
  seconds, so a shortcut another program holds cannot make its message repeat) and the safe way of
  three switches: Open at Login, Keep Running in Background and Let Bots Use This Computer turned
  off. It may only ask for the rest: those three turned on (a page kept running out of sight, whose
  origin may use the microphone, or bots running programs here) and the password manager either
  way (off removes every linked login). The app asks in a small window of its own
  (`ui/confirm.html`, `capabilities/confirm.json`, whose commands also check the calling window):
  Cancel comes first and has the focus, Enter and Escape cancel, Turn On answers only after a
  moment, the question goes after a minute, one is open at a time and none within 10 seconds of
  the last, a switch refused is not asked about again for 5 minutes, and an answer counts only
  while the server that asked is still the chosen one. Turning the computer or the password
  manager on then asks the menu's own question too. The logins stay in the Settings window; the
  page never sees them, and never gives an address, a path or a shortcut.
- Push to Talk on sends nothing by itself: the page hears the keys only while they are held
  (`pressed` in `src/talk.rs`). The microphone itself is the server origin's whether or not it is
  on (`src/alerts.rs`); whether a page kept running out of sight may use it is the system's to
  say, and has not been checked here.
- Bots reach this computer only after the person allows it in the system dialog, which names the
  server and which no page can answer. The device token is kept in the system keyring, never in
  a file.
- Only the chosen server's origin and the app's own screens load in the window. Every other web
  address goes to the browser; `file:`, `data:` and unknown schemes are refused (`src/server.rs`).
- `http://` is accepted only for this computer (`localhost`, `127.0.0.0/8`, `::1`). Any other
  address must be `https://`.
- Frames inside the server's page load as they do in a browser (a bot's screen, an embedded page).
  Tauri's navigation hook cannot tell a frame from the window's own page, so `src/frames.rs` puts
  a small delegate in front of the web view's own to make that one distinction. On Linux
  (`src/frames_gtk.rs`) the web view does not say which frame a navigation is for, so a click is
  judged as the window's own page before anything is requested (a link clicked inside a frame
  opens in the browser too), other web navigations go ahead, and the window's own page is
  checked when its answer arrives: a refused page never shows, but its request has been sent.
  Without a click, nothing but a web address can be handed outside the app.
- The local screens are plain HTML, CSS and JavaScript in `ui/`, with a CSP that allows only their
  own files and forbids framing them.
- A page of the chosen server can open the Settings window, and nothing more: going to exactly
  `dozo-app://settings` (no path, query or fragment; any other `dozo-app:` address is refused)
  opens it when the window's page is on the chosen server's origin, at most once a second
  (`asked_by_page` in `src/prefs.rs`). It carries no data and cannot change or pick anything;
  only the person does, in that window. On Linux the web view does not say which frame asked
  (see frames above), so there it is the window's page that is checked.
- The Settings window's two commands (`capabilities/prefs.json`) are granted to that window only.
  A pick is checked against the list it shows now.

## Bots on this computer

Turning on Let Bots Use This Computer asks "Allow bots to use this computer?" in a system dialog
with the warning "A bot on <server> can read your files on this computer and run programs as
you." (Turkish on a Turkish system). Allow pairs this computer with the chosen server under the signed-in
account and connects to it; the web app's settings then list it under Computers as Connected.

- Protocol: upstream's paired computer, unchanged, so the server needs nothing new. The app posts
  the web view's sign-in cookie to `/api/devices/pair` (only to the chosen server's origin) and
  keeps the device token it gets back in the system keyring (`src/device_pairing.rs`). It then holds one outbound WebSocket to
  `/api/devices/connect` with that token (`src/device_socket.rs`); the server never connects in.
  On connecting it says what it can do (`x-dozo-device-capabilities: shell`), and the server
  offers a run only those tools (`packages/adapters/src/dozo-device-capabilities.ts`). A computer
  that says nothing, as 0.4.0 and older do, gets commands only.
  Lost connections come back with backoff; a ping every 30 seconds notices a silent drop. A
  dropped connection stops the commands in flight (their answers could not arrive), and what
  they left running gets 60 seconds to see it come back before its process groups stop.
- What a bot can do (`src/device_run.rs`): run commands and, through them, work with files.
  Commands arrive as an argument list and start without a shell in between (the server's own
  shell tool sends `<shell> -lc <command>`, as upstream does). They run as this user, in the
  bot's own folder or anywhere in the home folder; any other working folder is refused. They get
  only the usual shell variables of this app's environment, stop at their timeout, and each one
  leads its own process group. Screen control is not declared, so the server offers no screen
  tools; a screen request that arrives anyway is refused.
- What stopping a command reaches: its process group. On Linux each command also carries its own
  mark in its environment, so what it started in a new session or group (`setsid`, a double
  fork) is found in `/proc`; that is stopped only by an explicit stop (a run's cancel, the bot's
  stop, turning access off, quitting the app). A timeout or a dropped connection stops the group
  only and keeps tracking the rest, so turning access off or quitting later still stops it. A
  group is signalled only while a marked process is still in it. The limit: an app a command
  starts inherits the mark too, so a browser a bot opened (`xdg-open`, `firefox`) when none was
  running closes on such a stop; one that was already running only gets a new window and is not
  touched. There is no reliable way to tell an app the person now uses from a bot's own process.
  What a command hands to another manager is out of reach on every system: `systemd-run --user`,
  launchd, cron, `at`, a login item, or a process that clears its environment and leaves the group.
  On macOS, `setsid` and a double fork escape as well. On Windows each command runs in a job
  object of its own, which holds everything it starts and nothing can leave: every stop ends all
  of it, a timeout and a dropped connection too, and the system ends it with the app however the
  app ends. What a command asks another program there to start (the Task Scheduler, WMI, the
  desktop) is out of reach. A finished command's leftovers are tracked (at most 256) and forgotten
  within a second of ending.
- The server's rules stay upstream's: only chats the person starts with their own bots reach this
  computer, never routines or other people's messages, and the first command in each Space asks
  in the chat first.
- Ends: turning the item off (at once: the connection and running commands stop and the answer
  is gone; then the token is revoked on the server and deleted here; if the server cannot be
  reached, the app says so and retries with backoff, at every launch and before turning it on
  again, which cannot pair until it succeeds; a server that no longer knows the token counts as
  done, and without the token the person's sign-in ends the pairing by its device id); removing the computer in the web app's settings; signing out or a password
  reset (the pairing ends; the same account's next sign-in pairs again on the next page load or
  when the window comes forward, another account is asked again); quitting the app (commands
  stop).
- The answer holds for one server and one account; another server starts switched off. Changes
  to the pairing run one at a time, each step bounded (network calls time out after 15 seconds,
  keyring calls after 10); the person is never asked while one runs. While another account's
  answer is asked for, its new pairing is held as a pending revoke. The menu's check mark always
  shows the saved answer.
- Keyring: macOS Keychain, Windows Credential Manager, the Secret Service on Linux (GNOME
  Keyring, KWallet). On Windows, Credential Manager does not separate apps: any program running as
  the same user can read the token. Without one, the app does not pair and says so, as upstream's app refuses to
  without secure storage; a plain file is never used for the token.
- While connected, the menu's check mark is the only sign in the app; the web app's settings
  show the computer as Connected. No extra indicator (a tray badge or a title): it would be one
  more always-visible element for a state the person turned on themselves. With Keep Running in
  Background, bots can still use this computer while the window is hidden.
- Plans: a paired computer is not a hosted one, so Free's missing computer hours do not affect it.
- Not done yet: screen control (macOS needs the Accessibility and Screen Recording permissions,
  which this app does not ask for). Only the Linux app has been run against a real server; the
  Windows app has been run against a stand-in for one, the macOS code is not built on a pull
  request.

## The bot's own browser

On macOS, Windows and Linux, when Chrome, Edge, Brave or (not on Windows) Chromium is installed. On
Windows, Edge, which comes with it, is enough.

To use this browser with a bot that also has a cloud computer, update both the server and
the desktop app. Then follow these steps.

1. In the desktop app on the computer you want, enable "Let bots use this computer".
   This pairing also permits requests to run programs and access files. Review those permissions
   before turning on "Use my computer" in your bot's settings.
2. Open the running bot computer on the web or desktop. Select the key icon, then your paired
   computer under "Sign in on". If no connected computer offers a browser, check the pairing
   and reopen the dialog. Use your own bot’s main chat in a personal Space or its private
   member chat.
3. Enter the site. Check the computer and the site in the confirmation. Only the site name is
   sent. In the separate browser window on that computer, sign in yourself and choose Done.
   This records your choice. The site decides whether sign-in succeeded. Cancel keeps the
   previous choice and leaves any sign-ins you completed in that profile intact.
4. If you took control of the cloud computer, give control back. Continue in the main chat.
   Approving the browser alone doesn’t let the bot read the open site. Check the site in the next
   request. Opening a site, reading it and acting on it have separate permissions.
5. If the selected device disconnects or loses access, page tools stop. To switch back, choose
   "Use default browser". This leaves the profile on the paired computer signed in.

![Choose a paired computer and confirm the site for the main chat](../brand/assets/readme/paired-browser.png)

The site list and its sign-out buttons apply only to the cloud computer. The native app can clear
the bot's entire local profile. The desktop app checks the visible target just before a click
or text edit. It accepts labeled links and buttons and ordinary text fields. It stops at
payment indicators, hidden targets, frames and dialogs. If the connection breaks after sending
an action, check the page before trying again. The action may already have happened.
Key presses, scripts, card autofill and payment tokens are unavailable on the selected browser.

How it is used, in plain words:

- A bot that needs the web on your computer asks first, in the chat: a card names the site, and you
  allow it or not. Each new site, and each new kind of use there (open, read, act), asks again.
- To sign in somewhere, the bot asks you to: the app opens the site in the bot's window and shows a
  small system dialog. Sign in there yourself, then choose Done (or Cancel). The bot never sees
  your password, and sees nothing at all until you choose.
- To take it all back, choose "Clear Ada's Browser…" in the Dozo menu or Settings: the bot is
  signed out everywhere and asks again before using its browser.

![Signing in on Windows: the site in the bot's window and the app's dialog with Done and Cancel](../brand/assets/readme/windows-bot-sign-in.png)

A bot on this computer can use a browser of its own: the Chrome, Edge, Brave or Chromium installed
here, started with a profile folder of that bot's own, never the person's (`src/browser.rs`). It
opens as a normal window with its address bar, so the person sees what the bot does and can type
into it.

- What the allowlist is for: the server's channel into the browser. A bot that may also run
  commands already runs them as the person and can reach anything they can, its browser profile
  included. The allowlist means most where the browser is offered without commands, or beside the
  per-command approval.
- The browser is looked for only where the system installs it (`/Applications` on macOS; `/opt`
  and `/usr/bin` on Linux, the first of Chrome, Edge, Brave and Chromium), never on `PATH` or in
  the home folder. On Windows that is the two Program Files folders, as the system names them and
  not as a variable does, the first of Chrome, Brave and Edge: a Chrome or Brave installed for one
  user alone is in that user's own folder and is passed over. It starts with only the variables a
  desktop browser needs, so nothing like `CHROMIUM_FLAGS`, `LD_PRELOAD` or `SSLKEYLOGFILE` adds to
  it.
- On Windows (`src/browser_windows.rs`) the bot's browser is also kept from this computer's
  accounts: Edge would otherwise sign any profile in to Microsoft's sites with the account Windows
  uses, and no browser answers a site that asks for the Windows user name and password by itself.
  No site opens in Edge's Internet Explorer mode, whose engine goes around the app's network
  guard, not even one a company's policy lists for it.
- Each start gives the bot one blank tab. What the browser opens by itself is closed first: Edge
  can bring back the tabs it had when it was ended, a sign-in's among them.
- On Windows the bot's page is drawn while other windows cover the browser. A minimized window
  draws nothing, so the bot's next step puts it back, behind the other windows and without taking
  the keyboard.
- The server side (`packages/adapters/src/dozo-device-browser.ts`): `pageBrowser` requests,
  each one DevTools command, give the bot its usual `browser_navigate`, `browser_snapshot` and
  `browser_act` with the same results as on its own computer, built from the page's accessibility
  tree, and a screenshot with a snapshot for a model that can see.
- Who gets it (`packages/adapters/src/dozo-user-browser.ts`): only chats the person starts with
  their own bot, as for commands, never a run a message sent with an access token reached, and
  by default only when the run has no graphical computer of its own. An explicit choice also
  routes the owner's main chat to the selected device on plans with a graphical computer.
  Sign-in always needs the person. A saved preference grants no site access.
- What asks, in each thread anew: the bot's first use of its browser ("Let this bot use its own
  browser on your computer and open x.com?"), and the first time it opens, reads or acts on each
  site, each of those on its own ("Let this bot open x.com in its browser?", "... read ...",
  "... act on ..."): allowing a look at a site allows no action there. Every sign-in asks ("...
  have you sign in to ..."), the same site again included, since it holds every bot's commands. Once content from outside has entered the run (a page it read, a
  fetched text), opening another site than the one the browser shows asks every time. This makes
  sending what the bot read elsewhere harder, not impossible: a site the person allowed can still
  pass the bot on (a redirect, a link, a form), and the request reaches the other site before the
  bot is told (see "What stays possible" below). A page whose site cannot be told is asked about
  before it is read; a blank one is not. An answer holds for that bot, on this computer, in that
  thread; the card's site is kept with the call, and a call resumed after the page moved elsewhere
  is refused. What a call returns is the page it ended on, and only a page of the site it was
  approved for is given (its address is read again after the page and after the screenshot, so a
  page that moved meanwhile gives nothing): a navigation or action that ended on another site says
  where and gives nothing of it, a look at a page another thread's run moved (a blank one included) is refused,
  and a batch stops when a step took the page elsewhere. A call that reached this computer without its approval
  having seen it is refused. Saved logins, cards and uploads do not reach this browser yet.
- Signing in: the bot never types a password or a code there. With `browser_sign_in` it names a
  site; this app opens that site's home page in the bot's window (never an address the bot gives)
  and shows the person a small system dialog of its own: "Sign in to x.com in the bot's browser
  window, then choose Done. Until you choose, for up to 15 minutes, the bot sees nothing there."
  with Done and Cancel. Until they answer, every command for that bot's browser is refused (no
  page, screenshot, input, navigation or history); no bot runs a new command on this computer (one
  starting in that instant is ended), and the commands already running here, any bot's, are held
  (their process groups stopped, and on Linux also what they started outside them) and let go
  after, since a command could read the screen. On Windows they are ended instead, before the
  dialog opens, and the dialog adds "Any programs the bots had started on this computer were
  closed.": a program held there keeps its windows and keyboard hooks, and would read the keys the
  person typed meanwhile once let go. The bot is told its command ended because of the sign-in. An
  app a bot had opened for the person goes too. Stopping the bot leaves its browser open
  meanwhile; deleting it ends the sign-in. When they answer, the bot gets a new blank tab
  and every other page of its browser closes: the sign-in's tab with its history and whatever it
  was starting (a timer, a form, a refresh, a "Redirecting…" page sending back a code), and every
  window or tab the sign-in or the person opened meanwhile (which could otherwise send a tab
  somewhere by its opener or its name). The app checks that the new tab is then the only page, and
  ends the browser otherwise. Nothing holds the new tab: no opener, no window name, no history.
  Done then opens the site's home page there (one that does not come within ten seconds is
  stopped, leaving the blank tab); Cancel leaves it blank. Neither a return address with a code,
  nor a half-done step, nor a way back to them reaches the server, and the sign-in's events are
  dropped. Once the tab shows the site, the site's own pages and its own service worker can send
  it on as on any visit: a service worker of the site, which sees the sign-in's own return
  request, can send the tab to an address of that site (measured); that is the site's choice, as
  everywhere else. A sign-in page that asks before it is left does not hold this up (measured in a
  real window: its tab closes with the question open). The bot learns whether they signed in, and then
  sees the site's home page (or where it led) as anyone signed in would. Only the person ends it; after 15 minutes
  without an answer, if the browser closes, or if the bot is deleted, it counts as cancelled and a
  second dialog says so: "The sign-in to x.com ended without your answer: the bot has its browser
  again, and Done or Cancel there no longer does anything." (the first cannot be closed by the
  app). A request the server or the run
  gives up on leaves it as it is. A second sign-in for the same bot is refused while one is open. A
  site whose name imitates another's (paypa1.com) gets the same card and dialog, named as it is.
  The bot's browser offers to save no password and fills in no saved address or card (its
  profile's preferences say so before every start; measured to hold after the browser ran), so
  what the person types stays in the site's own cookies. Device request: `pageBrowserSignIn`.
- Screenshots: a model that can see gets one with each snapshot. Like any image a tool returns, it
  is kept with the thread's run history and not redacted (text is); it goes when the thread does.
- The connection is the browser's debugging pipe (`--remote-debugging-pipe`), never a port:
  nothing listens on TCP, so nothing on the network and no program running as another user can
  connect to it. On Windows the browser inherits the pipe's two ends and no other handle of the
  app's, and no command of a bot's starts while one could inherit them.
- Only the commands in `ALLOWED` pass, with only the parameters listed there, and only to the
  bot's one page: reading the accessibility tree, the page's boxes, mouse, keys and text, going to
  a website, back and forward, and screenshots of the visible page. Refused before they reach the
  browser, so none of it reaches the server: reading cookies or site storage, running script
  (`Runtime.evaluate`), a debugging session, uploads, bringing the window forward, the middle,
  back and forward mouse buttons, and keys that reach past the page's text (Alt with anything,
  Ctrl or Cmd with anything but select all, undo and moving or deleting by word, the clipboard
  keys: Ctrl or Cmd with V, C or X, Shift with Insert or Delete, Ctrl with Insert; function and
  browser keys). With Ctrl, Cmd or Alt only the key itself is sent, no text or system key code.
  Numbers must be whole where the browser reads whole numbers. Downloads are refused. A command
  whose page left the web while it ran (a click on a link) has its answer dropped.
- Websites only, enforced on the network: every request of the bot's browser, pages, frames,
  scripts' requests, forms, redirects and web sockets, goes through this app's own proxy on
  loopback (`src/browser_proxy.rs`, `--proxy-server`, loopback not bypassed, no WebRTC around it).
  The proxy resolves each name itself, refuses one that names or resolves to this computer or its
  network (loopback, private, link-local, shared, benchmark and reserved ranges and their IPv6
  forms, `localhost`, single-label names and the names local networks use, such as `.local`,
  `.lan`, `.home.arpa`, `fritz.box`), and connects to the address it checked, so a name that
  changes its answer (DNS rebinding) does not get through either. A refused and a failed
  connection get the same answer, so a page cannot tell which ports answer. This computer's own
  addresses and the networks it is on directly are refused too, public ones included, and so is
  the server on this computer. Plain HTTP passes one request per connection: the browser does send
  more on a connection it used (measured), which the proxy closes so the request comes again
  through the check. At most 256 connections at once for all bots together: one past that is
  closed at once, so that request fails in the page; one idle for five minutes is closed. When this
  computer's networks cannot be read, nothing outside is let through. The address the bot opens is
  checked the same way first. A policy of the computer's administrator can set a browser another
  proxy, or none: before the bot gets its page the app has the browser ask for a name only the
  proxy knows, and a browser whose question does not arrive there is ended ("The bot's browser was
  not started: this computer's settings send its traffic around the app's network guard.").
- While the bot's tab shows anything else (the person sent it to the browser's own pages or a
  file), only going to a website works, and its history and events leave such addresses out. The
  bot's tab is the one the browser opened with; once the person closes it, the bot always gets a
  new blank tab, never another (the person's, or a window a page opened).
- A click the server sends counts as the person's gesture. The app denies pages the clipboard API
  and the browser's prompts (notifications, location, camera, microphone and the like) and, with
  its own guard, the copy and cut commands, every form of full screen (one a video's own controls
  start is left at once), picture-in-picture windows, pointer lock, the file and folder pickers,
  printing, passkeys and payment sheets. A page cannot undo the guard: what it relies on is taken
  before any page script runs. The guard is
  set before any script of every document, and every new tab, window and frame of its own process
  holds until it has it (`Target.setAutoAttach`); it also guards a window a page opens and a frame
  it reaches, so a page cannot call the browser's own functions through them. A page can still open
  a window or tab with such a click (sign-ins need it); the bot cannot reach it, while it is in
  front the bot's page is behind it, and the end of a sign-in closes it. A link to another program (`mailto:`, a meeting app) asks the
  person first.
- None of Playwright's defaults that mark the browser as automated or store its passwords
  unencrypted (`--enable-automation`, `--use-mock-keychain`, `--password-store=basic`), no `--app`
  or kiosk mode.
- Profiles live in the app's data folder, `computers/browser-profiles/<bot>`, open to this user
  only (mode 700). On Windows that is the local data folder (`%LOCALAPPDATA%\dev.ssilistre.dozo`),
  which Windows copies to no server, and the folder's permissions name this user alone, not
  administrators (who can still take it over, as root can elsewhere). Deleting the bot ends its browser, waits for it, then deletes its profile; a
  browser that would not end keeps it. A bot deleted while this computer was offline keeps its
  profile until a later sweep (not built yet).
- Taking answers back and signing a bot out: the Dozo menu, and so Settings, has "Clear Ada's
  Browser…" for each bot whose browser this computer keeps (none until one has been used). It asks
  "Clear Ada's browser? It is signed out of every site, and asks again before using the browser."
  with Clear and Cancel (in Turkish too, as the menu). Clearing ends the bot's browser and any
  sign-in in it and deletes its profile (every sign-in, cookie and page it kept); no browser of
  that bot starts until the browser has ended and the profile is gone, even if the server has
  forgotten meanwhile, and a call already on its way gets nothing. A browser that would not
  close, or whose profile could not be removed, keeps its profile and its row, and a dialog says
  so: "Ada's browser could not be cleared. Try again." A browser an earlier app left running on
  that profile (a crash) is ended first. The bot's browser then stays unstarted until the server
  has asked this computer whether it was cleared (`pageBrowserCleared`, before the bot's next
  use), has forgotten everything that bot was allowed with it here, in every thread, so its first
  use and each site ask again, and has then told the computer so (`forgotten`): only that takes
  the mark, so an answer lost on the way, or a server that failed before forgetting, asks and
  forgets again next time. Deleting a thread
  forgets the answers given in it; deleting the bot or removing this computer forgets them all,
  and deleting the bot takes its row. A clear the app did not finish (it quit before the profile
  went) is finished before the browser may start again, and a second click on the row while a
  clear runs keeps the first in force. The app keeps the bot's name beside its profile only to
  show it there, without invisible, filler or direction-changing characters; two bots of one name
  are told apart by the first eight characters of their key.
- The browser ends when access is turned off, the bot is stopped, or the app quits. On Linux it
  also ends with a crashed app (`PR_SET_PDEATHSIG`), and on Windows the system ends it then with
  everything it started (a job object, which nothing in it can leave); on macOS the closed pipe ends
  it, and the next start on that profile ends what is left first. A dropped connection keeps it
  open.
- What stays possible, in plain words:
  - A site the bot may act on gets everything the bot types there.
  - A site the person allowed can pass the bot on to another site (a redirect, a link, a form)
    and so send that site what is in its address; the bot is told only afterwards and sees
    nothing of the other site until it is allowed.
  - On Linux, text a page selects can land in the system's selection, which a middle click
    elsewhere pastes.
  - Some of the browser's own choosers may appear in the bot's window: device pickers (USB,
    Bluetooth, serial, HID), the screen-sharing picker, the share sheet, a site asking to open
    links of a kind, and the right-click menu. They are for the person; the bot cannot answer them.
  - Public addresses reached only through a split-tunnel VPN are not filtered.
  - Any program running as you, a command you allowed a bot to run included, can read the bot's
    browser profile and its sign-ins.
  - One bot's pages can use up the proxy's connections for a while and make other bots' pages
    fail meanwhile.
  - On macOS, what a command started outside its own process group keeps running during a
    sign-in; on Linux, one started in the very instant its command ends can be missed. If the app
    crashes during a sign-in, the commands it held stay stopped until they are ended. On Windows,
    what a command asked another program to start (the Task Scheduler, WMI, the desktop) keeps
    running during a sign-in.
  - The bot can reach your home router's admin page through the router's public address, once
    a card for that address, or for a name that leads to it, was allowed.
  - A screenshot shows everything on the allowed page, frames of other sites it embeds included,
    as the bot's browser sees them with its sign-ins.
- Honest limits: anything running as this user, the bot's own commands included, can read the
  profile folder, and on Linux can open the browser's pipe through `/proc` and send it any
  command. Anyone on this computer can use the proxy, which reaches only what they already can.
  Synthetic keys did not reach the browser's shortcuts in Chrome 158 on Linux (measured); they are
  refused anyway, and macOS was not measured. On macOS the pipe is made and then marked close-on-exec, so a command
  started in that instant could inherit it. `/Applications` is writable by admin accounts. A
  stopped bot starts no browser. A Snap Chromium is passed over.
- Proof: `tests/stack_e2e_native.sh` step 0, on Linux in a real window under Xvfb and on macOS,
  with the browser on the runner, and `tests/browser_e2e_windows.ps1` on Windows, in real windows
  of Chrome and of Edge: the page tools, refusals, the guard in windows, added frames,
  a frame of another site and the older full screen, nothing reaching this computer through a
  picture, a script's request, a form, a redirect or a rebound name, a tab moved off the web or
  closed, a page the browser opens by itself, the profile, no TCP port, ending with a killed app
  and with a deleted bot. On Windows also: a covered and a minimized window, a proxy
  policy, and Microsoft's sign-in pages.

## Password manager

A switch in the Dozo menu and in Settings, off until chosen (`password_manager=true` in the
settings file). Turning it on asks first, and only works where the person's password manager
program is installed at a fixed path (`src/password_manager.rs`; macOS and Linux, none on Windows).
The capability `passwords` is declared to the server only while it is on and the program is found
(the connection is made again when the switch changes).

- Links: Settings lists "Logins" while it is on. "Link a login…" lists the program's logins (title
  and site only; https sites only), the person picks one, this app makes a random handle, tells the
  server (`POST /api/devices/self/dozo-logins`, with the device token) and keeps
  `password-logins.json` in the config folder (handle, the program's own ids, title, site, the sites
  approved). "Remove" deletes the link here and then on the server (`DELETE`, one try).
  Turning the switch off deletes the file, forgets every approved site and deletes each handle on
  the server (one try each; a handle the server keeps is inert, as this computer no longer knows it
  and the server drops them when the pairing ends).
- Filling: the server sends `pageBrowserFillLogin` (node, site, handle, which value), only for a
  bot's own browser here. In order (`src/browser_fill.rs`): the switch and the link; the site is the
  link's own or one approved; the node's own frame (found by asking the browser for the node in each
  frame's own world, so a script of a frame cannot answer for it) has that site as its address, and
  its document has that origin (a sandboxed frame, an `about:blank` or `srcdoc` frame and a host
  written with a trailing dot are refused); the field is of the right kind; the first fill on a
  site asks the person ("Fill your … login on …?", Allow or Cancel; Allow is remembered for that
  link and site); the program is run (10 s, 64 KiB, fixed argument list, cleared environment, no
  shell, its own process group that a timeout ends whole; its stderr is read to tell "not signed in"
  from "failed" and then dropped); the value is written by one `Runtime.callFunctionOn` in that
  frame's world, as an argument and never in the function's text, which checks the site and the
  field kind again. The answer is `{ filled: true }` or one code: `passwords-off`, `-unlinked`,
  `-origin`, `-field`, `-denied`, `-locked`, `-failed`.
- The question is a small window of the app's own (`ui/fill.html`, `capabilities/fill.json`), not a
  system dialog, because it must close when the request it is for ends: when the server cancels
  the request, or after two minutes, it closes and counts as Cancel, and nothing is approved. Cancel
  comes first and has the focus, so Enter and Escape cancel; only a click on Allow allows. The window
  answers for the question it shows (by id): when that one was cancelled and another opened before
  the window reloaded, a click on Allow is ignored and cannot approve the new question.
- Scrubbing: a password or code is added to the browser's list of values that are scrubbed from
  every later answer (as it is, as JSON writes it and as an address carries it, so a navigation
  event's address is covered; names are left alone) before it is written. A username is never
  held. The list holds 64 values: the 65th password is not filled. A code is dropped after two
  minutes, a password stays until the browser ends. A password or code shorter than 4 characters
  is not filled, since it could not be found in an answer without taking other words with it.
- Pictures: from a password or code fill until the top frame of the page commits a new document
  (a change inside the same document, a frame inside the page, or a page restored from the
  back-forward cache does not count), `Page.captureScreenshot` is refused with `passwords-screenshot`,
  because the bot could make the page show the password ("show password") and photograph it. The
  server then tells the model there is no picture and that the text snapshot is complete. The rule
  is coarse on purpose: it holds the page, not the field. The hold is kept per browser (the
  pipe), not per tab. When the page session is lost (the tab closed, or the page detached), the
  hold stays; the bot's next page is a new blank tab, and that tab's first document lifts it. This
  gives nothing away: the old tab cannot be returned to.
- `Page.createIsolatedWorld`, `DOM.resolveNode` and `Runtime.callFunctionOn` are used by this app
  only: they are not in `ALLOWED`.
- Honest limits: the page itself can read what was typed into it, as any page can; copies of the
  value inside the message handed to the browser, and in the JSON the program printed and this
  app parsed, are not overwritten; the picture rule above is coarse and the text answers are
  scrubbed, not the page; the program's own approval window lasts as long as the program says (its
  session); anything running as this user can run the program too. Not measured against a real
  browser or a real program yet (the tests use a fake of each). macOS is built and passes the
  desktop stack e2e in CI, but was never tried with a real password manager: how the program
  authorizes a call from an app with no terminal there is neither documented nor tested. Windows
  has no program path yet.

## The server on this computer

"Use the server on this computer" makes the app install and run a Dozo server for this user alone,
with no Docker: Node, Postgres and the server bundle as plain processes
(`dozo/server-bundle/README.md` is the contract). Linux x64 runs it, and Windows x64 runs it in CI
end to end (below); the code builds for macOS, where it has run by hand only.

- First use downloads the manifest and the three parts (190 to 240 MB depending on the system: server, Node and Postgres), checks each one's size and
  sha256, unpacks it in a folder beside its place and moves it in with one rename. A download cut
  off goes on from where it stopped next time (an HTTP range); one whose sha256 differs is deleted,
  and so is one cut off by a full disk. A full disk while downloading or unpacking shows "There is
  not enough free space on this computer."
  An archive entry that would land outside its folder (`..`, an absolute path, a link pointing
  out) refuses the whole archive. Later starts use what is installed and need no network.
- The manifest is the one of the server version this app was built for (`MANIFEST` in
  `src/stack.rs`). `DOZO_SERVER_MANIFEST`, at build time or in the environment, names another: an
  `https://`, `http://` or `file://` address, or a path (tests and development).
- Start: Postgres (made on the first start), the migrations, then the API, the worker and the web
  server; ready once `/health` and the web page answer 200 (at most two minutes). Postgres and the
  server are asked every 0.1 second; Postgres is asked with a start-up message on its port, not
  with `pg_isready`, because a plain connect succeeds while it is still starting up. The window then
  opens the web address and keeps it as the chosen server. One line shows where it is
  (Downloading 42%, Preparing, Starting); a failure shows one sentence and Try again. Details go to
  `logs/manager.log`.
- Postgres runs in UTC (`-c timezone=UTC` at every start), whatever this computer's zone:
  `initdb` wrote that zone into the data folder, and the server's SQL expects UTC.
- In-app feedback goes to the address a build names (`DOZO_FEEDBACK_EMAIL`, passed to the API);
  without one it is only kept on the server.
- Everything listens on 127.0.0.1 only. The ports are picked free on the first start and kept;
  Postgres and the API move when another program took theirs. The web port is the pages' origin
  (their sign-in and site data), so it never moves: if it is taken, the start stops and says so.
- Secrets (the Postgres passwords, the auth and screen secrets, `ENCRYPTION_KEY`, the
  single-account token) are made on the first start and kept in `secrets`, readable by this user
  only. A value is never replaced; a key a later version adds is.
- A process that exits on its own starts again after 1 s, then 2, 4 … at most 30 s; back to 1 s
  after a minute up. Its output goes to `logs/<name>.log`, cut to a fresh file past 5 MB, one
  older file kept.
- Stop: the web server, the worker, the API and the relay agent together, then Postgres; each
  asked first (Node TERM, Postgres INT, its fast shutdown) and killed with what it started after
  10 s (the API 25 s, as it lets requests finish for 20 s; Postgres 20 s). Quitting waits for it, at most a minute; so does
  Restart to Update. Choosing another server stops it.
- Nothing is left behind: on Linux each process ends with the app however the app ends
  (`PR_SET_PDEATHSIG`: Node is killed, as nothing is left to wait for its graceful stop; Postgres
  gets its fast shutdown), and each holds the folder's lock (`stack.lock`), so a second app, or a
  restart while something is still left, gets "Another Dozo is already running the server on
  this computer." instead of a second server on the same database. Elsewhere (macOS) a crash of
  the app leaves them running and they hold no lock, so every start leaves each process's pid in
  `run/<name>.pid`, and the next start first ends, with its process group, each one still running
  a program from `versions/` (asked, then killed after 10 s); a pid now used by anything else is
  left alone (the program is checked: `/proc/<pid>/exe` on Linux, `ps -o command=` elsewhere).
  CI runs it on macOS (Apple silicon) and on Linux with `PR_SET_PDEATHSIG` turned off
  (`tests/stack_e2e_native.sh`).
  Windows: each process runs in a job object of its own, which ends it with what it started and,
  as only the app holds it, with the app however the app ends (`src/stack_windows.rs`).
- The server runs with its own folder as `HOME` and the app's `PATH`. The API and the worker are
  also told the person's own home folder and their login shell's `PATH` (`HOST_USER_HOME`,
  `HOST_USER_PATH`; the shell is asked once per start, for at most 5 s), which a command-line
  model provider the person installed and signed in to needs: with them, the server offers that
  tool as a model connection (`packages/adapters/src/cli-models/dozo-cli-*.ts`).
- Linux needs `libssl3` (Prisma's migration engine); without it the start says to install it.
  Postgres's Linux build carries a `libstdc++` that needs glibc 2.36; where it does not run
  (Ubuntu 22.04), the system's own is used instead (`fit_postgres` in `src/stack_setup.rs`).
- Sign-in with the hosted account (`HOSTED_LOGIN_ISSUER` on the server,
  `packages/auth/src/dozo-hosted-login.ts`) is off: a build or the environment turns it on with
  `DOZO_HOSTED_LOGIN_ISSUER`, the hosted origin (https, or http on this computer). A build that
  names it keeps it: the environment is read only by a build without one. The release workflow
  builds it from the repository variable of the same name, unset (off) by default. Without it the
  server opens with its own single account, as a self-hosted one does: its first page is the sign-up
  page, and the account made there is the only one it will ever have. With it, the local
  sign-in page's one button opens the hosted page that asks the person to agree in the app's own
  window, and its answer comes back to the local server's callback, which is the chosen server.
  Only while the chosen server is the one on this computer, and only that origin's
  `/dozo/hosted-login`, `/sign-in` and `/sign-up` load in the window (`src/server.rs`,
  `SIGN_IN_PATHS`); every other page of it, and a sign-in with another site (Google), goes to the
  browser as before, so such a sign-in cannot finish in the app. A move inside the hosted web app
  that loads no new page (its own routing) is not a navigation and stays in the window; those
  pages, like the server's, can call nothing in the app. A server that already has accounts of
  its own starts as before and keeps their password sign-in; each person links their account from
  Settings, and once every account is linked only the hosted sign-in is left
  (`packages/auth/src/dozo-hosted-login.ts`).
- Let Bots Use This Computer works against it: the end-to-end test pairs and connects.

### Updating the server

The app expects one server version (`SERVER_VERSION` in `src/stack.rs`, the one its manifest
names). When the installed one (`current`) is older, the next start updates it
(`src/stack_update.rs`); when it is the same, no manifest is read. The window says "Updating…"
in its one line.

1. With nothing running, the server's data (`pgdata/`, `data/`, `relay/`, `secrets`) is copied as
   files to `before-update/<old version>-<time>/` (this user only), and the `update` journal
   records it. A copy that cannot be made (a full disk) is dropped and the old version starts.
2. The new version is downloaded, checked and installed beside the old one in `versions/`, and
   only then made `current`. A download that fails starts the old version instead.
3. The server starts on it: the migrations run, then the health checks. Ready: the journal goes,
   two copies and two versions (the current and the one before) are kept.

If the new version does not start, the copy and the old version come back, and the window says
"The update did not start, so the server is back as it was." That version is not tried again on
its own (`update-skip`), until the app expects a newer one. An update cut off at any point (the app
killed, the disk full) is finished the same way at the next start, from the journal. A manifest
naming an older version than the installed one is never followed.

Why a file copy and not a `pg_dump`: the server is stopped, so the files are consistent; going
back is a rename; it needs no running Postgres of either version; and the secrets and the relay
keys come back with the database they belong to. Migrations cannot be undone, so going back is
always the copy.

### Back Up and Restore

Back Up… and Restore… in the Dozo menu are on while the server on this computer runs. They use the
bundle's own command (`dozo/server-bundle/README.md`, "Backup and restore"; `src/stack_backup.rs`)
from a small window (`ui/backup.html`, `src/backup.rs`):

- Back Up asks for a password twice ("Nobody can recover a lost password." is said once, there),
  then the system's save dialog picks the file (`Dozo <date>.dozobackup`). The running server is
  backed up as it is.
- Restore picks a file with the system's open dialog, then asks its password ("This replaces the
  data on this computer."). The command restores into an empty installation only, so the server
  stops and its data (`pgdata/`, `data/`, `relay/`, `secrets`) is moved aside into
  `before-restore/<time>/`; the backup goes into the emptied folder and the server starts on it.
  A restore that fails (a wrong password, a damaged file, a backup from a newer Dozo) puts the
  data back with renames and starts the server as it was ("… Nothing changed."); a restored
  server that does not start is swapped back the same way. The newest set moved aside is kept.
- The page sees a file's name, never its path: the path stays in the app. The password goes to
  the command's standard input only, never an argument, a variable or a log line.
- A bundle without the command (before 0.11.0-2) is told "Update the server first."
- Reset Password… (the same window) sets a new password for the account on this computer with
  the bundle's `account reset-password`, since a local server sends no email; the password is
  asked twice and goes to the command's standard input. Its sessions end, so the main window
  asks to sign in again. A computer that signs in with the hosted account has no password there
  and says so.
- Save Diagnostics… picks a file with the save dialog, writes the bundle's report there
  (`diagnostics --out`: versions, settings by name, recent log lines cleaned of secrets and of
  what people wrote) and shows it in the file manager; only a failure says anything.

### Delete Local Server Data

Uninstalling leaves the server's folder (`local-server/`, 1 GB and more) on disk, and nothing
deletes it on its own. Delete Local Server Data… in the Dozo menu (and so in Settings) deletes it
(`src/local_delete.rs`). It is on whenever the folder has data, running or not, chosen or not:
the data takes the room either way. It is never on the page bridge, so a page cannot start it.

- The system's question names what goes and its size, read from the folder; Cancel is the default
  button, so Enter and Escape cancel (a GTK dialog on Linux; Cancel first on Windows and macOS).
- Only then the server stops and the whole folder goes, holding its lock: the database, the
  server's files, the installed server, and the copies the app made itself before an update or a
  restore (`before-update/`, `before-restore/`). Backups the person saved (`.dozobackup` files
  wherever they put them), the settings file and other servers' settings (`devices/`,
  `computers/`) are outside the folder and stay.
- A link inside (a symbolic link, or a junction the Windows bundle makes from `dozo-links.json`)
  goes as a link; what it points to is never entered.
- What could not be deleted is named ("the database", "other files"…) with the folder. Another
  Dozo running the server on the folder leaves it whole. Afterwards no server is chosen, so the
  window shows where to connect, and "Use the server on this computer" sets it up again.

### Connect Phone

The phone reaches the server on this computer through a relay, with no open port
(`dozo/relay/PROTOCOL.md`). The bundle carries the relay host agent as one file
(`dozo/relay/agent/README.md`); the app runs its `run` beside the server, under the same
supervision (restarts, logs in `logs/relay.log`, stopped with the server, ends with the app on
Linux), with its keys in `relay/`.

- Connect Phone… in the Dozo menu is on only while that server runs with the agent. It opens a
  small window: the QR code of a pairing offer (it works once, for ten minutes), the account the
  phone will sign in as ("Signs in as …", the email of the account signed in to the server in the
  main window; signed out, the window says to sign in first and shows no code), the time left,
  and the phones already paired, each with Remove. Once a phone scans the code, the same window
  asks "Connect this phone?" with the kind of phone (iPhone, Android) and the six-digit code it
  shows; Allow gives the phone its sign-in (the agent's `approve`) and closes the window, Reject
  removes it. The agent drops a pairing nobody allowed after 5 minutes (`expired`), and the window
  then says the code expired. The event and command are the agent's (`dozo/relay/agent/README.md`,
  Phone sign-in).
- The agent and the API share `DOZO_RELAY_AGENT_KEY`, made with the server's other secrets
  (`RELAY_AGENT_KEY` in `secrets`); `revoke` gets the server's `--origin`, so it ends the phone's
  session too.
- The relay is `https://relay.dozo.bot` unless the build (`DOZO_RELAY_URL`), the environment
  (`DOZO_RELAY_URL`) or a `relay=` line in the settings file names another (https, or http on
  this computer).
- The code is drawn by the page from the modules `qrcode` (Rust, no image features) computes.
- The window follows the system's light or dark appearance; the code is always dark on white.

Its folder is `local-server/` in the app's local data folder (`~/.local/share/dev.ssilistre.dozo/`,
`%LOCALAPPDATA%\dev.ssilistre.dozo\`, `~/Library/Application Support/dev.ssilistre.dozo/`):
`versions/<version>/` (node, postgres, server) and `current`, `pgdata/`, `data/` (the server's
files), `relay/` (the relay agent's keys), `secrets`, `ports`, `stack.lock`, `db-created`,
`downloads/`, `logs/`, `run/`, and for updates `before-update/`, `update` and `update-skip`. On macOS the local data folder is also the
config folder, where the settings file is `server`, so the two never share a name; a folder left
as `server/` by an earlier Linux or Windows build moves to `local-server/` once (one rename, and
only when `local-server/` is not there yet).

Tests: unit tests in each `src/stack*.rs` (stand-in processes for order, restarts and stops). The
end-to-end tests (`src/stack_e2e.rs`, ignored in a plain `cargo test`) need a bundle built by
`dozo/server-bundle/build.sh` and run without a window. `tests/stack_e2e_native.sh <dist>
<workspace>` runs them on Linux or macOS without Docker; the `Desktop stack e2e` jobs of
`dozo-server-bundle` run it on Ubuntu 22.04 and the newest macOS on Apple silicon, with the
bundle that run built, on every pull request that touches this directory, the
bundle or the relay code. Locally, in the Linux build image:

```sh
dozo/desktop/tests/stack_e2e.sh <dist> [<older dist>]   # last line DESKTOP STACK E2E: PASS|FAIL
```

1. Installs from a local manifest, gets 200 from `/health`, signs up, pairs and connects this
   computer, stops and finds no process left.
2. Starts from what is installed and kills the app with SIGKILL. On Linux nothing of the server
   outlives it; then the same with `PR_SET_PDEATHSIG` off, as on macOS, where the processes stay
   and the next start ends them before it starts.
3. Pairs a phone through the bundled agent against a dev relay (`tests/relay_phone.mts`): the
   phone fetches a page through the relay, both ends show the same code, the computer allows the
   phone and it signs in, then it is listed and removed. The test allows it the way the window's
   Allow button does, through the agent's `approve` (`phone::approve_phone`); the click itself is
   covered by the window tests under "Linux" (Xvfb), not here.
4. A server of its own in hosted sign-in mode signs in through a stand-in hosted server
   (`tests/fake_issuer.mjs`), each address on the way judged by the window's own rule. The real
   window against a real hosted server is `tests/hosted_login_window.sh <dozo-desktop binary>`
   (Linux, in Docker on Xvfb, driven through WebKit's WebDriver with tauri-driver; last line
   `HOSTED LOGIN WINDOW: PASS|FAIL`): a binary built with
   `DOZO_HOSTED_LOGIN_ISSUER=http://localhost:6173` opens a new computer's server, signs up on the
   hosted page, agrees and is signed in, in one window and with nothing handed to the browser,
   against the servers of `dozo/e2e/hosted-login` (`run.sh serve`). Run by hand, not in CI.
5. With an older server (`DOZO_STACK_E2E_OLD_MANIFEST`; CI uses the published `server-v0.11.0-1`,
   locally an older dist): installs it with an account, updates it to this bundle at the next
   start and the account still signs in; then a newer version whose Node is broken is put back and
   the server runs as it was, also at the start after that.
6. Backs that server up and restores it over newer data with the bundle's own command.

After each step no process of the server is left. The data folder is under a home whose path has a
space and non-ASCII letters. The verdict line is `DESKTOP STACK E2E (<os>): PASS|FAIL`, exit 2 on a
failure. Windows runs steps 1 to 4 with `tests/stack_e2e_windows.ps1` (below); no published
release has a Windows bundle yet to update from.

The relay canary (`dozo-relay-canary`, nightly and by hand, never on pull requests or forks) runs
steps 1 and 3 against the real relay with the server this app pins: `tests/stack_e2e_native.sh
--relay https://relay.dozo.bot <workspace>`. Whatever happens, every channel it made is revoked
afterwards (`tests/relay_revoke.sh`). A failure turns the run red and keeps the logs.

## Build

```sh
dozo/desktop/build.sh         # installs the toolchain if missing, builds, prints the paths
dozo/desktop/build.sh check   # cargo fmt --check, cargo clippy -D warnings, cargo test
```

A macOS app cannot be built in Docker, so this runs on the host (the exception is listed in
`dozo/AGENTS.md`). It needs the Xcode command line tools and installs nothing outside this
directory: rustup, Rust and the Tauri CLI go into `.toolchain/` and the build output into
`target/` (about 4 GB together; both git-ignored). The first run downloads and compiles for several minutes.
Versions are pinned in `rust-toolchain.toml`, `build.sh` (`TAURI_CLI`) and `Cargo.lock`.

Output: `dist/Dozo.app` and `dist/Dozo.dmg`, for Macs with Apple silicon
(macOS 12 or later); Intel Macs are not supported. The icon and the logo are generated from
`dozo/brand/assets/` at build time and are not committed here.

`make olc` does not run `check` (it runs in Docker and Rust is on the host): run it by hand after
changing anything in this directory. It checks the macOS code only; the Windows and Linux code is
compiled and tested by the workflows under "Windows" and "Linux".

## Windows

The same app, built on a GitHub Actions Windows runner: nothing here builds it on a Mac. It
compiles and packages there, and the unit tests pass there. Nobody has installed it on a person's
Windows yet, so treat everything below as untested until someone does, except the server on this
computer, which CI runs end to end without a window, and the bot's own browser, which CI runs
with a real Chrome and Edge. The built app was also driven once by a script on a runner's desktop,
with Chrome and with Edge alone, against a stand-in server: turning bots on, the browser, a
sign-in, Clear, a killed app, turning bots off.

- The server on this computer: `tests/stack_e2e_windows.ps1`, the `Desktop stack e2e windows` job
  of `dozo-server-bundle`, runs the app's own code against the Windows bundle that run built:
  install (Node and Postgres as a release serves them), start, `/health`, sign up, this
  computer's device socket, stop; a second start ended at once with the app (Task Manager's end);
  a phone paired through the relay agent (run, pair, approve, list, revoke); sign-in with the
  hosted account. After each, no process of the server is left. Long paths are turned off first,
  as Windows ships. Last line: `DESKTOP STACK E2E (windows): PASS|FAIL`.
- How it differs from Linux: there is no signal a process without a console hears, so a stop
  ends the Node processes at once (their job, with what they started); Postgres is started and
  stopped by `pg_ctl` (`stop -m fast`), which also gives up an administrator's rights that
  Postgres refuses to run with. Node for Windows is a zip. pnpm makes junctions on Windows, which
  an archive cannot carry: the Windows bundle lists its links (`dozo-links.json`) and the app
  makes them as junctions once the bundle is in its place. The secrets file is in
  `%LOCALAPPDATA%`, which only this user can read; it has no Unix mode.
- Not tried there: an installed app with a window, a user without administrator rights (the CI
  runner has them; `pg_ctl` and `initdb` give them up), SmartScreen and antivirus scanning the
  57,000 files of the bundle.

- Build: the `dozo-desktop-windows` workflow (`.github/workflows/dozo-desktop-windows.yml`). It
  runs on a pull request that touches this directory, or by hand from the Actions tab (Run
  workflow). It runs clippy and the tests, then `cargo tauri build`.
- Download: the run's `dozo-windows-installer` artifact, a zip holding `Dozo_<version>_x64-setup.exe`
  (an NSIS installer, for the signed-in user, no administrator rights). GitHub keeps artifacts
  for 90 days and asks for a GitHub sign-in to download one.
- Unsigned: Windows SmartScreen warns about an unknown publisher ("More info", then "Run
  anyway"). Handing it out needs a code signing certificate; see `dozo/LAUNCH-CHECKLIST.md`.
- WebView2: the app draws with Microsoft Edge WebView2, which Windows 11 has built in. Where it
  is missing (some Windows 10 installs), the installer downloads Microsoft's bootstrapper and
  installs it, so that computer needs an internet connection during setup.
- The bot's own browser: `tests/browser_e2e_windows.ps1`, the `Bot browser e2e windows` job of
  `dozo-desktop-windows` ("The bot's own browser" above says what it proves). Last line: `DESKTOP
  BROWSER E2E (windows): PASS|FAIL`.
- Differences from macOS (`tauri.windows.conf.json`, `#[cfg(windows)]` in `src/`): one short
  menu in the window (Settings… Ctrl+, / Change Server… / Reload Ctrl+R / Quit); the local screens are served
  from `http://tauri.localhost`; `src/frames.rs` is not needed, because the web view asks the
  navigation hook about the window's own page only; links open through the system's URL handler.
  The server address and window position are kept in `%APPDATA%\dev.ssilistre.dozo\`, the web
  view's data in `%LOCALAPPDATA%\dev.ssilistre.dozo\`.
- x64 only.

## Linux

The same app as an AppImage and a .deb for x86_64, built in Docker on any Linux machine and by
the `dozo-desktop-linux` workflow (`.github/workflows/dozo-desktop-linux.yml`, on a pull request
that touches this directory or by hand). Both build on Ubuntu 22.04, so they run on that
release's libraries and newer.

```sh
dozo/desktop/build-linux.sh         # dist/Dozo_<version>_amd64.AppImage and .deb
dozo/desktop/build-linux.sh check   # cargo fmt --check, clippy, cargo test
```

- The AppImage runs where it is (`chmod +x`, then open it). It brings its own libraries except
  the system's GTK and WebKitGTK stack. The .deb installs with `sudo apt install ./Dozo_*.deb`
  and requires `libwebkit2gtk-4.1-0` 2.40 or later; the AppImage needs that too.
- `tests/linux_gate.py` (run by the workflow under a virtual display) checks that a frame from
  another site loads, a clicked link to it opens in the browser without the app requesting it, a
  frame cannot open a mail link on its own, a page sent elsewhere by its script stays, a second
  launch shows the first window, and closing the window ends the app, or with Keep Running in
  Background and no tray keeps it minimized. It also checks that the server's page gets
  notifications and a frame from another origin does not, that one reaches a stand-in for the
  desktop's notification service (`tests/fake_notifications.py`), that a click on it brings the
  window back, and that titles with and without a count leave the app running. A file dragged
  in from another program (`tests/drag_source.py`) reaches the page as a drop, and one dropped
  where the page takes none leaves the page in place. Nobody has run the app on a desktop session yet.
- Differences from macOS (`tauri.linux.conf.json`, `#[cfg(target_os = "linux")]` in `src/`): the
  short menu Windows has, inside the window; links open with `xdg-open`; the frame gate above.
  The server address and window position are kept in `~/.config/dev.ssilistre.dozo/`, the web
  view's data in `~/.local/share/dev.ssilistre.dozo/`.
- Unsigned. A Linux package needs no signature to open.

## Signing and distribution

With `~/.config/dozo/sign.conf` in place (`sign.conf.example` lists its two values), `build.sh`
signs the app and the disk image with a Developer ID, has Apple notarize both, staples the tickets
and asks Gatekeeper about each; it fails if any step does, or if the file lacks a value. Such a build opens on any Mac
without a warning. The identity and the notary credentials stay in the keychain of the Mac that
builds: nothing about them is in this repository, and CI does not sign.

- Hardened runtime, secure timestamp.
- Entitlements: the microphone only (`Entitlements.plist`, `com.apple.security.device.audio-input`),
  which the hardened runtime needs before the system asks the person about it. The app does not
  use the App Sandbox. It runs no JIT and loads no unsigned code: the system web view compiles
  JavaScript in its own processes, which carry Apple's entitlements. Camera requests are denied,
  so there is no camera entitlement.

Without that file the app is signed ad hoc and `build.sh` says so. It then opens without a warning
only on the Mac that built it; a downloaded copy is blocked by Gatekeeper.

## Updates

- A minute after launch (so the first page loads first) and then once a day the app reads
  `https://github.com/SSilistre-dev/dozo/releases/latest/download/latest.json`, downloads a newer
  version in the background and keeps it only if its signature checks out against the public key
  in `tauri.conf.json` and was made for the version the manifest names (`requireSignedVersion`).
- Then one menu appears at the end of the menu bar, "Restart to Update" ("Güncellemek için yeniden
  başlat" on a Turkish system), holding that one item. Nothing installs until it is picked. On
  Windows the installer closes the app and opens the new one; on macOS and Linux the app restarts.
  If the install fails, the update stays waiting and the menu can be picked again.
- Intel Macs get no updates: `latest.json` lists only `darwin-aarch64`, the Apple silicon app.
- A failed check, download, signature or install changes nothing and adds a line to `updates.log`
  (cut to a fresh file past 64 KB, keeping one older file) in the app's log folder (`~/Library/Logs/dev.ssilistre.dozo/`,
  `%LOCALAPPDATA%\dev.ssilistre.dozo\logs\`, `~/.local/share/dev.ssilistre.dozo/logs/`).
- Linux: the AppImage replaces itself, so its folder must be writable; the .deb asks for an
  administrator password through the system's prompt.
- Release: the `dozo-desktop-release` workflow runs on a `desktop-v<version>` tag whose commit is
  already on `main`. The version is the tag's: each build writes it into its own checkout
  (`release-ci.sh stamp`: `tauri.conf.json`, `Cargo.toml`, `Cargo.lock`, and `SERVER_VERSION` and
  the manifest's address in `src/stack.rs` when the run names a server), so a release needs no
  commit. The versions in the tree are what a build outside a release gets, and the floor: a tag
  older than the tree's version is refused. So is a release whose local server is not the newest
  published one with a manifest to download: a tag pushed by hand builds the tree's
  `SERVER_VERSION`, which the scheduled releases leave behind, so raise it first or start the
  scheduled workflow instead. The workflow builds all three systems in the
  `desktop-release` environment, signs every update package with the updater key (secrets
  `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, given only to the steps
  that sign), writes `latest.json` (`latest-json.sh`) and checksums, and puts them on a draft.
- It then publishes the draft as the repository's latest release (`release-ci.sh publish`), which
  is what ships it, only when all three systems built, every file and signature is on the draft
  and the Mac app carries Apple's notarization ticket. Otherwise the draft stays a draft and the
  run is red; its last line (`DESKTOP-RELEASE: FAIL (...)`, also in the run's summary) names the
  system whose build failed.
  The apps read `releases/latest`, so no other release may become the latest: every app would find
  no manifest and stop updating until a desktop release is latest again.
- Once a month, on the 3rd, with nobody at a keyboard (`dozo-desktop-auto-release`; off until the repository
  variable `DOZO_AUTO_DESKTOP_RELEASE` is `on`, and "Run workflow" on `main` runs it whatever the
  variable says). `release-ci.sh plan` takes the commit production runs, the one of the last
  successful `dozo-deploy` run, never the tip of `main`, and stops quietly when nothing new would
  ship: no file the app is built from (`dozo/desktop/` but its README and tests) and none the
  local server is built from (`apps/api`, `apps/worker`, `apps/web`, `packages/`, the lockfile,
  `dozo/brand`, `dozo/deps`, `dozo/theme`, `dozo/server-bundle`, `dozo/relay`; the list is
  `SERVER_PATHS` in the script) differs between the last published desktop release and that
  commit. Otherwise the version is the next patch after the newest `desktop-v*` tag, or the
  tree's when a person raised it further (that is how a minor version is released).
  A scheduled run also stops quietly when no upstream sync merged between the last published
  desktop release and that commit (production holds no newer `origin/upstream-main` commit).
- The local server goes first. When what it is built from changed since the last published
  `server-v*` release, the run tags the same commit `server-v<upstream version>-<next revision>`,
  starts `dozo-server-bundle` on that tag, waits for its builds and end-to-end tests and publishes
  that release (never as the latest). Only then does it tag `desktop-v<version>` and start the
  desktop release with that server version. A server that did not build stops the run before any
  desktop tag exists. Its last line is `DESKTOP-AUTO: PASS|FAIL|SKIP (...)`.
- The scheduled run holds no secret: on `main` it is refused by the `desktop-release` environment,
  which takes only `desktop-v*` tags. It makes the tags and starts the two workflows with its own
  short-lived token (a tag made that way starts nothing by itself, a workflow started by name
  runs), and those runs sign and publish as for a tag a person pushes.
- A job no runner took (GitHub had no Mac free, say) ends without a step and fails its run with
  nothing built. The scheduled run tells that from the run's jobs and runs the failed jobs again,
  at most 3 times, for the server bundle's run and the desktop release's alike, only when every
  job that did not pass ran no step: a build that failed on its merits is not tried again, and a
  notarization that was sent is not sent twice. Verdict, which only reports, runs again with them.
  A run a person cancelled is left stopped.
  A release started by hand has nobody waiting on it, so its last line says which job no runner
  took and that "Re-run failed jobs" repeats nothing.
- After a failed run: fix the cause and use "Re-run failed jobs" on the release run, or leave it;
  the next scheduled run starts from the last published release again and takes the next number
  (a tag's number is never used twice, so a failed release leaves a gap).
- The private key and its password are kept only in those secrets and offline by the owner:
  without them no installed app can be updated again.
- Platform signing in that workflow is optional. With `APPLE_CERTIFICATE`,
  `APPLE_CERTIFICATE_PASSWORD` and `APPLE_SIGNING_IDENTITY` the Mac app is signed, and with
  an App Store Connect API key (`APPLE_API_ISSUER`, `APPLE_API_KEY` and `APPLE_API_KEY_P8`, the
  .p8 file's contents) or `APPLE_ID`, `APPLE_PASSWORD` and `APPLE_TEAM_ID` also notarized; with `WINDOWS_CERTIFICATE` (a
  base64 .pfx) and `WINDOWS_CERTIFICATE_PASSWORD` the Windows installer is signed. Without them
  the packages are built unsigned (the Mac app ad hoc): a Mac app that is not notarized is never
  published, as its disk image is blocked by Gatekeeper when downloaded, so the run ends red with
  the draft kept. A person can still replace the disk image in the draft with one from `build.sh`
  and publish it by hand (`gh release edit <tag> --draft=false --latest`). The Windows installer
  ships unsigned until its certificate is set. All these secrets live in the `desktop-release`
  environment. Its disk image is not signed itself either way.

## Where it keeps things

- `~/Library/Application Support/dev.ssilistre.dozo/`: the server address, the two switches and the
  window position; under `devices/`, per server, the account this computer is allowed for and
  whether a revoke is pending (Windows and Linux: the config folders named above). The device
  token is in the system keyring under `dev.ssilistre.dozo`. Each bot's own folder is under
  `computers/` in the app's data folder (the same folder on macOS, `~/.local/share/dev.ssilistre.dozo/` on Linux);
  on Windows the bots' browser profiles are under `computers\` in `%LOCALAPPDATA%\dev.ssilistre.dozo\`.
- `local-server/` in the app's local data folder: the server on this computer, installed and with its
  database ("The server on this computer").
- `~/Library/WebKit/dev.ssilistre.dozo/` and `~/Library/HTTPStorages/dev.ssilistre.dozo.binarycookies`:
  the web view's site data and cookies.
