//! Dozo for macOS, Windows and Linux: a native window around the Dozo web app. What it does and leaves
//! out: README.md.
// A release build on Windows opens no console window beside the app.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(unix)]
mod agent_bridge;
mod agent_ui;
mod alerts;
mod background;
mod backup;
mod browser;
mod browser_clear;
mod browser_proxy;
mod browser_signin;
mod device;
#[cfg(unix)]
mod device_agent;
mod device_pairing;
mod device_run;
mod device_socket;
mod file_drop;
#[cfg(target_os = "macos")]
mod frames;
#[cfg(target_os = "linux")]
#[path = "frames_gtk.rs"]
mod frames;
#[cfg(any(target_os = "linux", windows))]
mod load_failed;
mod local_delete;
mod local_signup;
#[cfg(target_os = "linux")]
mod microphone_gtk;
mod page_bridge;
mod password_links;
mod password_manager;
mod passwords_ui;
mod phone;
mod prefs;
mod question;
mod question_slot;
mod server;
mod settings;
mod stack;
mod stack_backup;
mod stack_fetch;
mod stack_manifest;
mod stack_os;
mod stack_proc;
mod stack_setup;
mod stack_update;
mod start;
mod talk;
mod titlebar;
mod update;
mod words;
mod zoom;

use std::time::{Duration, Instant};
use std::{fs, path::Path, path::PathBuf, process::Command, sync::Arc, sync::Mutex};

use background::{Close, OS};
use server::{LOCAL, Verdict, decide, is_local, outside, parse_server, reachable};
use settings::Settings;
use stack::{Local, Status};
use tauri::menu::{CheckMenuItem, Menu, MenuItem, MenuItemKind, PredefinedMenuItem, Submenu};
use tauri::webview::{DownloadEvent, NewWindowResponse, PageLoadEvent};
use tauri::{
    AppHandle, Manager, Theme, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
    Wry,
};
use tauri_plugin_autostart::ManagerExt;

const MENU_ID: &str = "dozo-menu";
const OPEN_AT_LOGIN_ID: &str = "open-at-login";
const KEEP_RUNNING_ID: &str = "keep-running";

/// What the user chose: the server (only its origin loads in the window) and the two switches.
struct Config(Mutex<Settings>);

fn chosen(app: &AppHandle) -> Option<Url> {
    app.state::<Config>().0.lock().unwrap().server.clone()
}

fn settings_file(app: &AppHandle) -> tauri::Result<PathBuf> {
    Ok(app.path().app_config_dir()?.join(settings::FILE))
}

// Take this before Config when changing a server or writing settings. Never hold Config
// across a file write or either lock across an await.
static SETTINGS_WRITE: Mutex<()> = Mutex::new(());

fn write_settings(app: &AppHandle, snapshot: &Settings) -> Result<(), String> {
    let file = settings_file(app).map_err(|error| error.to_string())?;
    settings::save(&file, snapshot).map_err(|error| error.to_string())
}

fn persist(app: &AppHandle) -> Result<(), String> {
    let _turn = SETTINGS_WRITE.lock().unwrap();
    let snapshot = app.state::<Config>().0.lock().unwrap().clone();
    write_settings(app, &snapshot)
}

fn choose_server(app: &AppHandle, remote: Option<Url>) -> Result<bool, String> {
    save_choice(&app.state::<Config>(), remote, |next| {
        write_settings(app, next)
    })
}

/// A missing remote address chooses this computer. Its address follows once it is ready.
/// Keep the old choice visible until the write succeeds, even to a concurrent settings read.
fn save_choice(
    config: &Config,
    remote: Option<Url>,
    save: impl FnOnce(&Settings) -> Result<(), String>,
) -> Result<bool, String> {
    let _turn = SETTINGS_WRITE.lock().unwrap();
    let mut next = config.0.lock().unwrap().clone();
    let was_local = next.this_computer;
    next.this_computer = remote.is_none();
    next.server = remote.or(next.server);
    save(&next)?;
    // Zoom and other switches may have changed during the write.
    let mut current = config.0.lock().unwrap();
    current.this_computer = next.this_computer;
    current.server = next.server;
    Ok(was_local)
}

/// The file that says the app is restarting for an update, and so must open its window.
fn restart_marker(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_config_dir()
        .ok()
        .map(|dir| dir.join("restarted"))
}

/// Restart to Update. The new process gets the old one's arguments, the login entry's among
/// them, and must still show its window: the marker says so, and is gone once it has been read
/// (or here, when the install failed and the app stays).
fn restart_for_update(app: &AppHandle) {
    // The new process must find the server's folder free: its processes hold the lock.
    let local = app.state::<LocalServer>().0.clone();
    tauri::async_runtime::block_on(local.stop());
    let marker = restart_marker(app);
    if let Some(file) = &marker {
        let _ = fs::create_dir_all(file.parent().unwrap_or(file));
        let _ = fs::write(file, "");
    }
    update::install(app);
    if let Some(file) = marker {
        let _ = fs::remove_file(file);
    }
    // Still here: the install failed and the app stays, so does its server.
    start_local_if_chosen(app);
}

/// How the server on this computer starts: the build's and the environment's choices, with the
/// relay from the settings file when it names one and the environment does not.
fn local_options(app: &AppHandle) -> stack::Options {
    let mut options = stack::Options::from_build_and_environment();
    let saved = app.state::<Config>().0.lock().unwrap().relay.clone();
    if let Some(relay) = saved.filter(|_| std::env::var_os("DOZO_RELAY_URL").is_none()) {
        options.relay = relay;
    }
    options
}

/// Ends the app the way Quit does when the system asks it to (logging out, shutting down,
/// `kill`): the server on this computer stops first instead of being left running.
#[cfg(unix)]
fn end_on_signals(app: AppHandle) {
    use tokio::signal::unix::{SignalKind, signal};
    tauri::async_runtime::spawn(async move {
        let (Ok(mut term), Ok(mut int), Ok(mut hup)) = (
            signal(SignalKind::terminate()),
            signal(SignalKind::interrupt()),
            signal(SignalKind::hangup()),
        ) else {
            eprintln!("dozo: cannot listen for the system's quit signals");
            return;
        };
        tokio::select! {
            _ = term.recv() => {}
            _ = int.recv() => {}
            _ = hup.recv() => {}
        }
        app.exit(0);
    });
}

#[cfg(windows)]
fn end_on_signals(_app: AppHandle) {}

/// Where a download goes: the folder the web view chose, or else the system's Downloads folder
/// under the file's own name, numbered when taken. The Linux web view falls back to the working
/// folder when the system names no Downloads folder, so that folder counts as none chosen. Only
/// the name part of a suggested path is kept, so a page cannot place a file outside the folder.
fn download_path(destination: &Path, downloads: &Path, working: Option<&Path>) -> PathBuf {
    let chosen = destination.is_absolute()
        && !destination
            .components()
            .any(|part| part == std::path::Component::ParentDir)
        && destination.parent() != working;
    if chosen {
        return destination.to_path_buf();
    }
    let name = destination
        .file_name()
        .map_or("download".as_ref(), Path::new);
    let mut path = downloads.join(name);
    let stem = name.file_stem().unwrap_or_default().to_string_lossy();
    let ext = name
        .extension()
        .map(|ext| format!(".{}", ext.to_string_lossy()))
        .unwrap_or_default();
    for n in 1.. {
        if !path.exists() {
            break;
        }
        path = downloads.join(format!("{stem} ({n}){ext}"));
    }
    path
}

/// Points the download at `download_path` and makes its folder, which a person may have deleted.
fn download_folder(destination: &mut PathBuf, downloads: PathBuf) {
    *destination = download_path(
        destination,
        &downloads,
        std::env::current_dir().ok().as_deref(),
    );
    if let Some(folder) = destination.parent()
        && let Err(error) = fs::create_dir_all(folder)
    {
        eprintln!("dozo: no folder for downloads: {error}");
    }
}

/// The server on this computer (`stack.rs`), and the folder it keeps everything in.
struct LocalServer(Arc<Local>);

fn local_layout(app: &AppHandle) -> tauri::Result<stack::Layout> {
    // On macOS this is the config folder too, beside the settings file (`stack::FOLDER`).
    Ok(stack::Layout(stack::folder_in(
        &app.path().app_local_data_dir()?,
    )))
}

/// Starts the server on this computer when it is the chosen one. Does nothing while it is
/// already starting or running. Called on the main thread, never from a task.
fn start_local_if_chosen(app: &AppHandle) {
    if !app.state::<Config>().0.lock().unwrap().this_computer {
        return;
    }
    let Ok(layout) = local_layout(app) else {
        eprintln!("dozo: no data folder for the server on this computer");
        return;
    };
    // Only marks it starting and hands the work to a task: the window, which asks next, sees it.
    let local = app.state::<LocalServer>().0.clone();
    tauri::async_runtime::block_on(local.start(layout, local_options(app)));
}

/// Once the server on this computer is ready, its address is the chosen server.
fn follow_local(app: AppHandle) {
    let mut status = app.state::<LocalServer>().0.status();
    tauri::async_runtime::spawn(async move {
        loop {
            let ready = match &*status.borrow_and_update() {
                Status::Ready(url) => Some(url.clone()),
                _ => None,
            };
            if let Some(url) = ready {
                adopt_local(&app, &url);
            }
            if status.changed().await.is_err() {
                return;
            }
        }
    });
}

/// Saves the ready server's address as the chosen server, if this computer's is still chosen.
fn adopt_local(app: &AppHandle, url: &str) {
    let Ok(server) = parse_server(url) else {
        return;
    };
    let changed = {
        let _turn = SETTINGS_WRITE.lock().unwrap();
        let state = app.state::<Config>();
        let mut config = state.0.lock().unwrap();
        let changed = config.this_computer && config.server.as_ref() != Some(&server);
        if changed {
            config.server = Some(server.clone());
        }
        changed
    };
    if changed {
        if let Err(error) = persist(app) {
            eprintln!("dozo: could not save the server: {error}");
        }
        device::select(app, Some(server));
    }
}

/// "Use the server on this computer": the app sets it up and starts it. The window follows with
/// `local_progress`. Off the main thread: a stop still under way is waited for first.
#[tauri::command]
async fn use_this_computer(app: AppHandle) -> Result<(), String> {
    choose_server(&app, None).map_err(|error| {
        words::text("Could not save the choice: {error}").replace("{error}", &error.to_string())
    })?;
    let layout = local_layout(&app).map_err(|error| error.to_string())?;
    let local = app.state::<LocalServer>().0.clone();
    local.start(layout, local_options(&app)).await;
    Ok(())
}

/// The server on this computer's progress, once it differs from `seen` (what the window shows
/// now): the window asks again after each answer, and nothing is asked on a timer.
#[tauri::command]
async fn local_progress(app: AppHandle, seen: Option<serde_json::Value>) -> serde_json::Value {
    let mut status = app.state::<LocalServer>().0.status();
    loop {
        let now = status.borrow_and_update().clone();
        let json = now.to_json();
        if seen.as_ref() != Some(&json) || status.changed().await.is_err() {
            // The window connects next: the address must be the chosen one by then.
            if let Status::Ready(url) = &now {
                adopt_local(&app, url);
            }
            return json;
        }
    }
}

#[tauri::command]
fn current_server(app: AppHandle) -> Option<String> {
    chosen(&app).map(String::from)
}

/// Checks and saves the address. The error is the sentence the form shows. Choosing another
/// server stops the one on this computer first, so a start asked for right after comes after it.
#[tauri::command]
async fn set_server(app: AppHandle, address: String) -> Result<String, String> {
    let server = parse_server(&address).map_err(words::text)?;
    let was_this_computer = choose_server(&app, Some(server.clone())).map_err(|error| {
        words::text("Could not save the address: {error}").replace("{error}", &error.to_string())
    })?;
    if was_this_computer {
        let local = app.state::<LocalServer>().0.clone();
        local.stop().await;
    }
    device::select(&app, Some(server.clone()));
    if let Some(window) = app.get_webview_window("main") {
        sync_local_signup(&window).await;
    }
    Ok(server.into())
}

/// Gives the window the cookie that admits sign-up on the server on this computer while that is
/// the chosen server, and takes it away otherwise (`local_signup`). Read from the secrets again
/// each time: a restored backup changes them.
async fn sync_local_signup(window: &WebviewWindow) {
    let app = window.app_handle();
    let (server, this_computer) = {
        let config = app.state::<Config>();
        let config = config.0.lock().unwrap();
        (config.server.clone(), config.this_computer)
    };
    let key = if local_signup::wanted(this_computer, server.as_ref()) {
        local_layout(app)
            .ok()
            .and_then(|layout| stack_setup::secrets(&layout.0.join("secrets")).ok())
            .map(|secrets| local_signup::key(secrets.get("STACK_TOKEN")))
    } else {
        None
    };
    local_signup::sync(window.clone(), key).await;
}

/// Starts loading the chosen server and says whether it looks reachable. The local screen stays
/// until the server's page arrives, so a load that fails leaves that screen, not a blank page.
/// The load starts either way: behind a proxy the probe fails while the web view gets through.
#[tauri::command]
async fn connect(window: WebviewWindow) -> bool {
    let Some(server) = chosen(window.app_handle()) else {
        return false;
    };
    let probe = server.clone();
    // Before the page can submit a sign-up.
    sync_local_signup(&window).await;
    window.navigate(server).is_ok()
        && tauri::async_runtime::spawn_blocking(move || reachable(&probe))
            .await
            .unwrap_or(false)
}

/// Hands a link to the default browser or mail app.
// ponytail: at most one a second, so a page that navigates in a loop cannot flood the browser.
// A second link clicked within that second is dropped; count per gesture if that ever bites.
fn open_outside(url: Url) {
    static LAST: Mutex<Option<Instant>> = Mutex::new(None);
    let mut last = LAST.lock().unwrap();
    if last.is_some_and(|at| at.elapsed() < Duration::from_secs(1)) {
        return;
    }
    *last = Some(Instant::now());
    // Waited for on its own thread so the finished `open` is reaped.
    std::thread::spawn(move || opener().arg(url.as_str()).status());
}

#[cfg(target_os = "macos")]
fn opener() -> Command {
    Command::new("/usr/bin/open")
}

/// The shell's handler for a web or mail address. The address is one argument and no command
/// interpreter reads it.
#[cfg(windows)]
fn opener() -> Command {
    let mut command = Command::new("rundll32");
    command.arg("url.dll,FileProtocolHandler");
    command
}

/// The desktop's handler for a web or mail address, as one argument.
#[cfg(target_os = "linux")]
fn opener() -> Command {
    Command::new("xdg-open")
}

/// Acts on a verdict: true when the address loads in the window.
fn follow(app: &AppHandle, verdict: Verdict) -> bool {
    match verdict {
        Verdict::Window => true,
        Verdict::Browser(url) => {
            open_outside(url);
            false
        }
        Verdict::AppSettings => {
            prefs::asked_by_page(app);
            false
        }
        Verdict::Refused => false,
    }
}

/// Tells the web app it is in this app's window, so it can show the "Desktop app" section
/// (`apps/web/src/components/dozo-desktop-app.tsx`); a browser never has it. `dozoDesktop` is the
/// bridge that section calls, the three commands of `page_bridge.rs`, which answer only the chosen
/// server's page. The web view runs this in the window's own page, never in a frame inside it.
const SHELL_MARK: &str = r#"Object.defineProperty(window, "dozoDesktopShell", { value: true, enumerable: false });
(() => {
  const call = (command, args) => window.__TAURI_INTERNALS__.invoke(command, args);
  const bridge = Object.freeze({
    settings: (seen) =>
      call("desktop_settings", { seen: seen ?? null, lang: document.documentElement.lang || null }),
    set: (key, on) => call("desktop_set", { key, on }),
    open: (what) => call("desktop_open", { what }),
  });
  Object.defineProperty(window, "dozoDesktop", { value: bridge, enumerable: false });
})();"#;

/// Settings… and its shortcut: the Desktop app section of the web app's settings while the window
/// shows the chosen server's page, else (nothing chosen, the server not reached, a local screen)
/// the app's own Settings window.
fn open_settings(app: &AppHandle, window: &WebviewWindow) {
    let page = window.url().ok();
    if !prefs::from_server(page.as_ref(), chosen(app).as_ref()) {
        prefs::open(app);
        return;
    }
    // Without a reload, so what is typed in the page stays. The page is not told anything it could
    // act on: it only sees its address change, as when a link inside it is followed.
    if window.eval(OPEN_SETTINGS_IN_PAGE).is_err() {
        prefs::open(app);
        return;
    }
    reveal(app);
    // A web app without the Desktop app section never calls the bridge: its window would show
    // nothing of ours, so the app's own window opens after all.
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        for _ in 0..30 {
            if page_bridge::page_has_bridge() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        let app = handle.clone();
        let _ = handle.run_on_main_thread(move || prefs::open(&app));
    });
}

/// Opens the web app's settings on the current page by changing its address in place. The overlay
/// parameters are the web app's own (`apps/web/src/pages/shell/shell-overlay-url.ts`); a plain
/// navigation to `/` would lose them, as that route redirects without its query.
const OPEN_SETTINGS_IN_PAGE: &str = r#"(() => {
  const url = new URL(location.href);
  for (const key of ["settings", "space", "integrations", "skills", "templates", "import", "mcp", "messaging"]) {
    url.searchParams.delete(key);
  }
  url.searchParams.set("settings", "general");
  history.pushState(history.state, "", url);
  dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
})();"#;

/// What picking a Dozo menu item does; the Settings window's rows do the same (`prefs.rs`).
/// Runs on the main thread. A switch has already flipped when this runs.
fn run(app: &AppHandle, id: &str) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    match id {
        prefs::MENU_ITEM_ID => open_settings(app, &window),
        prefs::LOGINS_ID => prefs::open(app),
        prefs::LICENSES_ID => prefs::open_licenses(app),
        "change-server" => {
            show_local(&window, "?change");
            reveal(app);
        }
        "reload" => reload(window),
        zoom::IN_ID => zoom::step(app, "in"),
        zoom::OUT_ID => zoom::step(app, "out"),
        zoom::RESET_ID => zoom::step(app, "reset"),
        OPEN_AT_LOGIN_ID | KEEP_RUNNING_ID | talk::MENU_ID | passwords_ui::MENU_ID => flip(app, id),
        device::MENU_ID => device::clicked(app),
        #[cfg(unix)]
        id if id.starts_with(device_agent::MENU_PREFIX) => device_agent::clicked(app, id),
        phone::MENU_ID => phone::open(app),
        backup::BACK_UP_ID => backup::open(app, "backup"),
        backup::RESTORE_ID => backup::open(app, "restore"),
        backup::RESET_ID => backup::open(app, "reset"),
        backup::DIAGNOSTICS_ID => backup::save_diagnostics(app),
        local_delete::MENU_ID => local_delete::clicked(app),
        #[cfg(not(target_os = "macos"))]
        QUIT_ID => app.exit(0),
        update::MENU_ID => restart_for_update(app),
        id if id.starts_with(browser_clear::PREFIX) => browser_clear::clicked(app, id),
        _ => {}
    }
    prefs::changed(app);
}

/// The window opened on the server itself (`start.rs`): when no document of that page arrives, the
/// window goes back to the bundled page, which connects as it always did and shows "unreachable".
/// The web view says nothing of a load that failed, so this is the only way back from a blank
/// window. A page that is arriving, a window sent to a screen of the app and another chosen server
/// are left alone.
fn guard_first_load(app: &AppHandle, window: &WebviewWindow, server: Url) {
    let loaded = app.state::<start::FirstLoad>().watch();
    let (app, window) = (app.clone(), window.clone());
    tauri::async_runtime::spawn(async move {
        let probe = {
            let server = server.clone();
            async move {
                tauri::async_runtime::spawn_blocking(move || reachable(&server))
                    .await
                    .unwrap_or(false)
            }
        };
        let (limit, grace) = (start::LOAD_LIMIT, start::COMMIT_GRACE);
        start::guard(probe, loaded, limit, grace, move || {
            // Asked again here: a Change Server may have landed since the timeout fired.
            if chosen(&app).as_ref() == Some(&server) && app.state::<start::FirstLoad>().claim() {
                show_local(&window, "");
            }
        })
        .await;
    });
}

fn show_local(window: &WebviewWindow, query: &str) {
    // Said here as well as by the navigation hook, which not every system asks for a load the
    // app starts itself.
    if let Some(first) = window.try_state::<start::FirstLoad>() {
        first.report(start::Load::Away);
    }
    let _ = window.navigate(Url::parse(&format!("{LOCAL}{query}")).expect("a constant URL"));
}

/// Reloads the server's page in place. A server that stopped answering would leave a failed
/// page, so that case (and a reload of a local screen) starts over from the local screen.
fn reload(window: WebviewWindow) {
    let on_server = window.url().is_ok_and(|url| !is_local(&url));
    let server = chosen(window.app_handle()).filter(|_| on_server);
    tauri::async_runtime::spawn_blocking(move || match server {
        Some(server) if reachable(&server) => {
            let _ = window.reload();
        }
        _ => show_local(&window, ""),
    });
}

/// The menu, in the language the person last had in the app: the menu is built before anything
/// else is read, and a page cannot say its language until it has loaded.
fn menu_in_app_language(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let saved = settings_file(app)
        .ok()
        .and_then(|file| fs::read_to_string(file).ok())
        .map(|text| settings::parse(&text));
    words::set_app_language(saved.and_then(|saved| saved.language).as_deref());
    menu(app)
}

/// The least time between two saves of the language the page reports.
const LANGUAGE_SAVE_GAP: Duration = Duration::from_secs(60);

/// The language the web app's page reports (`page_bridge.rs`). Windows and dialogs opened from
/// now on use it, and the menus from the next start.
fn app_language(app: &AppHandle, tag: &str) {
    static SAVED: Mutex<Option<Instant>> = Mutex::new(None);
    let Some(code) = words::language_code(tag) else {
        return;
    };
    if !words::set_app_language(Some(code)) {
        return;
    }
    app.state::<Config>().0.lock().unwrap().language = Some(code.to_owned());
    // A page that flips its language back and forth does not make the file written each time: the
    // next save of anything carries the current one.
    if page_bridge::once_per(
        &mut SAVED.lock().unwrap(),
        Instant::now(),
        LANGUAGE_SAVE_GAP,
    ) && let Err(error) = persist(app)
    {
        eprintln!("dozo: could not save the language: {error}");
    }
    prefs::changed(app);
}

#[cfg(target_os = "macos")]
fn menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let backup_items = backup::items(app)?;
    let separator = || PredefinedMenuItem::separator(app);
    Menu::with_items(
        app,
        &[
            &Submenu::with_id_and_items(
                app,
                MENU_ID,
                "Dozo",
                true,
                &[
                    &PredefinedMenuItem::about(app, words::standard("About Dozo"), None)?,
                    &separator()?,
                    &item(app, prefs::MENU_ITEM_ID, "Settings…", Some("Cmd+,"))?,
                    &item(app, "change-server", "Change Server…", None)?,
                    &separator()?,
                    &device_item(app)?,
                    &phone::item(app)?,
                    &backup_items[0],
                    &backup_items[1],
                    &backup_items[2],
                    &backup_items[3],
                    &backup_items[4],
                    &switch(app, OPEN_AT_LOGIN_ID, "Open at Login")?,
                    &switch(app, KEEP_RUNNING_ID, "Keep Running in Background")?,
                    &switch(app, talk::MENU_ID, talk::LABEL)?,
                    &switch(app, passwords_ui::MENU_ID, passwords_ui::LABEL)?,
                    &separator()?,
                    &PredefinedMenuItem::services(app, words::standard("Services"))?,
                    &separator()?,
                    &PredefinedMenuItem::hide(app, words::standard("Hide Dozo"))?,
                    &PredefinedMenuItem::hide_others(app, words::standard("Hide Others"))?,
                    &PredefinedMenuItem::show_all(app, words::standard("Show All"))?,
                    &separator()?,
                    &PredefinedMenuItem::quit(app, words::standard("Quit Dozo"))?,
                ],
            )?,
            &Submenu::with_items(
                app,
                words::text("Edit"),
                true,
                &[
                    &PredefinedMenuItem::undo(app, words::standard("Undo"))?,
                    &PredefinedMenuItem::redo(app, words::standard("Redo"))?,
                    &separator()?,
                    &PredefinedMenuItem::cut(app, words::standard("Cut"))?,
                    &PredefinedMenuItem::copy(app, words::standard("Copy"))?,
                    &PredefinedMenuItem::paste(app, words::standard("Paste"))?,
                    &PredefinedMenuItem::select_all(app, words::standard("Select All"))?,
                ],
            )?,
            &Submenu::with_items(
                app,
                words::text("View"),
                true,
                &[
                    &item(app, "reload", "Reload", Some("Cmd+R"))?,
                    &separator()?,
                    &item(app, zoom::RESET_ID, "Actual Size", Some("Cmd+0"))?,
                    &item(app, zoom::IN_ID, "Zoom In", Some("Cmd+="))?,
                    &item(app, zoom::OUT_ID, "Zoom Out", Some("Cmd+-"))?,
                    &separator()?,
                    &PredefinedMenuItem::fullscreen(app, words::standard("Toggle Full Screen"))?,
                ],
            )?,
            &Submenu::with_items(
                app,
                words::text("Window"),
                true,
                &[
                    &PredefinedMenuItem::minimize(app, words::standard("Minimize"))?,
                    &PredefinedMenuItem::maximize(app, words::standard("Zoom"))?,
                    &separator()?,
                    &PredefinedMenuItem::close_window(app, words::standard("Close Window"))?,
                ],
            )?,
        ],
    )
}

/// Windows and Linux draw the menu inside the window, and the web view has the editing shortcuts
/// itself: one short menu. Zoom is the keys alone, as in a browser (`zoom.rs`).
#[cfg(not(target_os = "macos"))]
fn menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let backup_items = backup::items(app)?;
    Menu::with_items(
        app,
        &[&Submenu::with_id_and_items(
            app,
            MENU_ID,
            "Dozo",
            true,
            &[
                &item(app, prefs::MENU_ITEM_ID, "Settings…", Some("Ctrl+,"))?,
                &item(app, "change-server", "Change Server…", None)?,
                &item(app, "reload", "Reload", Some("Ctrl+R"))?,
                &PredefinedMenuItem::separator(app)?,
                &device_item(app)?,
                &phone::item(app)?,
                &backup_items[0],
                &backup_items[1],
                &backup_items[2],
                &backup_items[3],
                &backup_items[4],
                &switch(app, OPEN_AT_LOGIN_ID, "Open at Login")?,
                &switch(app, KEEP_RUNNING_ID, "Keep Running in Background")?,
                &switch(app, talk::MENU_ID, talk::LABEL)?,
                &switch(app, passwords_ui::MENU_ID, passwords_ui::LABEL)?,
                &PredefinedMenuItem::separator(app)?,
                // Ends the app whatever the window does, and does not depend on the menu
                // toolkit's own handling of a quit item.
                &item(app, QUIT_ID, "Quit", None)?,
            ],
        )?],
    )
}

#[cfg(not(target_os = "macos"))]
const QUIT_ID: &str = "quit";

/// "Let Bots Use This Computer", checked while this computer is allowed for the chosen server.
fn device_item(app: &AppHandle) -> tauri::Result<CheckMenuItem<Wry>> {
    let label = device::words(Some(words::tag())).menu;
    let item = switch(app, device::MENU_ID, label)?;
    app.manage(device::Item(item.clone()));
    Ok(item)
}

/// A switch in the menu; it starts off and `show_switches` sets it once the saved choice is read.
/// Its words are `label` in the system's language.
fn switch(app: &AppHandle, id: &str, label: &'static str) -> tauri::Result<CheckMenuItem<Wry>> {
    CheckMenuItem::with_id(app, id, words::text(label), true, false, None::<&str>)
}

/// An item of the menu, with its words in the system's language.
fn item(
    app: &AppHandle,
    id: &str,
    label: &'static str,
    shortcut: Option<&str>,
) -> tauri::Result<MenuItem<Wry>> {
    MenuItem::with_id(app, id, words::text(label), true, shortcut)
}

fn switch_item(app: &AppHandle, id: &str) -> Option<CheckMenuItem<Wry>> {
    match app.menu()?.get(MENU_ID)? {
        MenuItemKind::Submenu(menu) => match menu.get(id)? {
            MenuItemKind::Check(item) => Some(item),
            _ => None,
        },
        _ => None,
    }
}

fn show_switches(app: &AppHandle, settings: &Settings) {
    for (id, on) in [
        (OPEN_AT_LOGIN_ID, settings.open_at_login),
        (KEEP_RUNNING_ID, settings.keep_running),
        (talk::MENU_ID, settings.push_to_talk),
        (passwords_ui::MENU_ID, settings.password_manager),
    ] {
        if let Some(item) = switch_item(app, id) {
            let _ = item.set_checked(on);
        }
    }
}

/// The user picked a switch: the item has already flipped, so it holds the new choice. The login
/// entry is the system's, so what it ends up as is what the menu and the file show.
fn flip(app: &AppHandle, id: &str) {
    let Some(item) = switch_item(app, id) else {
        return;
    };
    let wanted = item.is_checked().unwrap_or(false);
    let config = &app.state::<Config>().0;
    if id == OPEN_AT_LOGIN_ID {
        let login = app.autolaunch();
        let changed = if wanted {
            login.enable()
        } else {
            login.disable()
        };
        if let Err(error) = &changed {
            eprintln!("dozo: could not change the login entry: {error}");
        }
        let known = config.lock().unwrap().open_at_login;
        let actual = login.is_enabled().unwrap_or(known);
        let _ = item.set_checked(actual);
        config.lock().unwrap().open_at_login = actual;
    } else if id == talk::MENU_ID {
        let on = match talk::set(app, wanted) {
            Ok(()) => wanted,
            Err(reason) if wanted => {
                talk::refused(app, reason);
                false
            }
            Err(reason) => {
                eprintln!("dozo: could not turn the push-to-talk shortcut off: {reason}");
                false
            }
        };
        let _ = item.set_checked(on);
        config.lock().unwrap().push_to_talk = on;
    } else if id == passwords_ui::MENU_ID {
        // Saved once the person has answered its question (`set_password_manager`).
        return passwords_ui::flipped(app, wanted);
    } else {
        config.lock().unwrap().keep_running = wanted;
    }
    if let Err(error) = persist(app) {
        eprintln!("dozo: could not save the choice: {error}");
    }
}

/// The password manager switch, as the person left it: kept in the settings file.
fn set_password_manager(app: &AppHandle, on: bool) {
    app.state::<Config>().0.lock().unwrap().password_manager = on;
    if let Err(error) = persist(app) {
        eprintln!("dozo: could not save the choice: {error}");
    }
}

/// Brings the window back: shown, restored from the taskbar and in front.
fn reveal(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// The tray icon is the way back to a hidden window on Windows and Linux. Linux draws it only
/// when something on the desktop hosts tray icons (GNOME needs an extension for it), so that is
/// asked too; without a host the icon exists but nobody can click it.
#[cfg(not(target_os = "macos"))]
fn tray_showing(app: &AppHandle) -> bool {
    app.try_state::<tauri::tray::TrayIcon>().is_some() && tray_host()
}

#[cfg(windows)]
fn tray_host() -> bool {
    true
}

#[cfg(target_os = "linux")]
fn tray_host() -> bool {
    use webkit2gtk::gio::{self, Cancellable};
    use webkit2gtk::glib::ToVariant;
    gio::bus_get_sync(gio::BusType::Session, Cancellable::NONE)
        .and_then(|bus| {
            bus.call_sync(
                Some("org.freedesktop.DBus"),
                "/org/freedesktop/DBus",
                "org.freedesktop.DBus",
                "NameHasOwner",
                Some(&("org.kde.StatusNotifierWatcher",).to_variant()),
                None,
                gio::DBusCallFlags::NONE,
                1000,
                Cancellable::NONE,
            )
        })
        .ok()
        .and_then(|reply| reply.child_value(0).get::<bool>())
        .unwrap_or(false)
}

#[cfg(target_os = "macos")]
fn tray_showing(_: &AppHandle) -> bool {
    false
}

fn can_reopen(app: &AppHandle) -> bool {
    background::can_reopen(OS, tray_showing(app))
}

#[cfg(not(target_os = "macos"))]
const TRAY_OPEN_ID: &str = "tray-open";
#[cfg(not(target_os = "macos"))]
const TRAY_UPDATE_ID: &str = "tray-update";

/// The tray's menu, kept so the update item can be added to it once one is waiting.
#[cfg(not(target_os = "macos"))]
struct TrayMenu(Menu<Wry>);

/// Adds the update item to the top of the tray's menu, once: with the window hidden it is the only
/// way to restart into an update. Runs on the main thread.
#[cfg(not(target_os = "macos"))]
fn offer_update_in_tray(app: &AppHandle, label: &str) {
    let (Some(menu), Some(tray)) = (app.try_state::<TrayMenu>(), app.tray_by_id("dozo")) else {
        return;
    };
    if menu.0.get(TRAY_UPDATE_ID).is_some() {
        return;
    }
    let added = MenuItem::with_id(app, TRAY_UPDATE_ID, label, true, None::<&str>)
        .and_then(|item| menu.0.insert(&item, 0))
        .and_then(|()| tray.set_menu(Some(menu.0.clone())));
    if let Err(error) = added {
        eprintln!("dozo: could not show the update item in the tray: {error}");
    }
}

/// Adds the tray icon: Open Dozo and Quit Dozo, and a click shows the window. A failure leaves
/// the app without one, which `can_reopen` then reports.
#[cfg(not(target_os = "macos"))]
fn add_tray(app: &AppHandle) {
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
    let built = (|| -> tauri::Result<()> {
        let menu = Menu::with_items(
            app,
            &[
                &item(app, TRAY_OPEN_ID, "Open Dozo", None)?,
                &item(app, "tray-quit", "Quit Dozo", None)?,
            ],
        )?;
        app.manage(TrayMenu(menu.clone()));
        let mut tray = TrayIconBuilder::with_id("dozo")
            .tooltip("Dozo")
            .menu(&menu)
            .show_menu_on_left_click(false)
            .on_menu_event(|app, event| match event.id().as_ref() {
                TRAY_OPEN_ID => reveal(app),
                TRAY_UPDATE_ID => restart_for_update(app),
                "tray-quit" => app.exit(0),
                _ => {}
            })
            .on_tray_icon_event(|tray, event| {
                if let TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                } = event
                {
                    reveal(tray.app_handle());
                }
            });
        if let Some(icon) = app.default_window_icon() {
            tray = tray.icon(icon.clone());
        }
        app.manage(tray.build(app)?);
        Ok(())
    })();
    if let Err(error) = built {
        eprintln!("dozo: no tray icon: {error}");
    }
}

/// Shows the one menu item that restarts into a downloaded update: a menu of that one item at
/// the end of the menu bar, whose title says the same. A macOS menu bar takes only menus, and a
/// plain item in a GTK menu bar is never activated. Says whether it is shown; it is added once.
fn offer_update(app: &AppHandle) -> bool {
    let (shown, answer) = std::sync::mpsc::channel();
    let handle = app.clone();
    let asked = app.run_on_main_thread(move || {
        let app = &handle;
        let Some(menu) = app.menu() else {
            let _ = shown.send(false);
            return;
        };
        if menu.get(update::MENU_HOLDER_ID).is_some() {
            let _ = shown.send(true);
            return;
        }
        let label = update::label(Some(words::tag()));
        #[cfg(not(target_os = "macos"))]
        offer_update_in_tray(app, label);
        let added = MenuItem::with_id(app, update::MENU_ID, label, true, None::<&str>)
            .and_then(|item| {
                Submenu::with_id_and_items(app, update::MENU_HOLDER_ID, label, true, &[&item])
            })
            .and_then(|holder| menu.append(&holder));
        if let Err(error) = &added {
            eprintln!("dozo: could not show the update item: {error}");
        }
        prefs::changed(app);
        let _ = shown.send(added.is_ok());
    });
    asked.is_ok() && answer.recv().unwrap_or(false)
}

fn main() {
    // The agent's MCP server for a bot's tools is this program started with a flag: before
    // anything of the app (the single-instance hand-over included) runs.
    #[cfg(unix)]
    if std::env::args().nth(1).as_deref() == Some(agent_bridge::FLAG) {
        agent_bridge::main();
    }
    tauri::Builder::default()
        // First: a second launch hands over to the running app before anything else starts, and
        // the running app shows its window, hidden or not. A login start never does.
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            if !background::from_login(&args) {
                reveal(app);
            }
        }))
        // Whether the window is shown is decided here, not restored: a window hidden when the
        // app last ended must not make the next start hidden.
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::all()
                        - tauri_plugin_window_state::StateFlags::VISIBLE,
                )
                .build(),
        )
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        // Registered by the app's Rust code only (talk.rs): no page is granted its commands.
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(
            tauri_plugin_autostart::Builder::new()
                .app_name("Dozo")
                .arg(background::LOGIN_ARG)
                .build(),
        )
        .manage(update::Pending::default())
        .manage(prefs::Changes::default())
        .manage(passwords_ui::FillQuestion::default())
        .manage(agent_ui::AgentQuestion::default())
        .invoke_handler(tauri::generate_handler![
            current_server,
            set_server,
            connect,
            use_this_computer,
            local_progress,
            words::words,
            phone::phone_code,
            phone::phones,
            phone::remove_phone,
            phone::phone_wait,
            phone::approve_phone,
            backup::back_up,
            backup::restore_pick,
            backup::restore,
            backup::reset_password,
            prefs::prefs_list,
            prefs::prefs_pick,
            passwords_ui::logins_candidates,
            passwords_ui::logins_link,
            passwords_ui::logins_remove,
            passwords_ui::fill_question,
            passwords_ui::fill_answer,
            page_bridge::desktop_settings,
            page_bridge::desktop_set,
            page_bridge::desktop_open,
            page_bridge::confirm_question,
            page_bridge::confirm_answer,
            agent_ui::agent_question,
            agent_ui::agent_answer,
            zoom::zoom
        ])
        .menu(menu_in_app_language)
        .on_menu_event(|app, event| run(app, event.id().as_ref()))
        .setup(|app| {
            let app = app.handle().clone();
            let mut settings = fs::read_to_string(settings_file(&app)?)
                .map(|text| settings::parse(&text))
                .unwrap_or_default()
                .or_default_server();
            // The login entry is the system's and the user may have removed it from outside:
            // what it says now is what the menu shows.
            let saved = settings.open_at_login;
            if let Ok(actual) = app.autolaunch().is_enabled() {
                settings.open_at_login = actual;
            }
            // Push to Talk stays on only while the system lets the app have the shortcut; when it
            // no longer does, the switch goes off and the person is told why.
            let refused = settings
                .push_to_talk
                .then(|| talk::set(&app, true).err())
                .flatten();
            settings.push_to_talk &= refused.is_none();
            if (settings.open_at_login != saved || refused.is_some())
                && let Err(error) = settings::save(&settings_file(&app)?, &settings)
            {
                eprintln!("dozo: could not save the switches: {error}");
            }
            if let Some(reason) = refused {
                talk::refused(&app, reason);
            }
            show_switches(&app, &settings);
            app.manage(Config(Mutex::new(settings.clone())));
            app.manage(LocalServer(Local::new(Arc::new(stack::RealChecks))));
            follow_local(app.clone());
            phone::follow(app.clone());
            backup::follow(app.clone());
            start_local_if_chosen(&app);
            app.manage(device::Access::new(&app)?);
            passwords_ui::start(&app, settings.password_manager);
            passwords_ui::recheck(&app);
            browser_clear::sync(&app);
            device::select(&app, chosen(&app));
            #[cfg(unix)]
            device_agent::sync_menu(&app);
            #[cfg(not(target_os = "macos"))]
            add_tray(&app);
            update::watch(app.clone(), offer_update);
            end_on_signals(app.clone());
            // Read once and gone, so only the start right after Restart to Update sees it.
            let restarted = restart_marker(&app).is_some_and(|file| fs::remove_file(file).is_ok());
            let hidden = background::start_hidden(
                background::from_login(std::env::args()),
                restarted,
                settings.keep_running,
                can_reopen(&app),
            );

            // A chosen remote server loads at once; the other cases open the bundled page.
            let first = start::window_url(settings.server.as_ref(), settings.this_computer);
            app.manage(start::FirstLoad::new());
            let main = WebviewWindowBuilder::new(&app, "main", first.clone());
            let window = file_drop::page_takes_drops(main)
                .title("Dozo")
                .visible(!hidden)
                .inner_size(1200.0, 800.0)
                .min_inner_size(420.0, 520.0)
                .theme(Some(Theme::Dark))
                .background_color(titlebar::FALLBACK)
                .on_navigation({
                    let app = app.clone();
                    move |url| {
                        // The window is asked to go to a screen of the app: the first page's
                        // watcher stands down, whatever the page's address says meanwhile.
                        if is_local(url) {
                            app.state::<start::FirstLoad>().report(start::Load::Away);
                        }
                        follow(&app, decide(url, chosen(&app).as_ref()))
                    }
                })
                .initialization_script(SHELL_MARK)
                .initialization_script(zoom::KEYS)
                // The app has one window: a link that asks for a new one goes to the browser.
                .on_new_window(|url, _| {
                    if let Some(url) = outside(&url) {
                        open_outside(url);
                    }
                    NewWindowResponse::Deny
                })
                // Downloads go to the Downloads folder under a name that is not taken; a
                // missing folder is made first, or the web view drops the download unsaid.
                .on_download({
                    let app = app.clone();
                    move |_, event| {
                        if let DownloadEvent::Requested { destination, .. } = event {
                            let downloads = app.path().download_dir().or_else(|_| {
                                app.path().home_dir().map(|home| home.join("Downloads"))
                            });
                            if let Ok(downloads) = downloads {
                                download_folder(destination, downloads);
                            }
                        }
                        true
                    }
                })
                // Notifications and the microphone for the server's own origin; camera,
                // location and the like are refused (the web view grants them unless told
                // otherwise).
                .on_permission_request({
                    let app = app.clone();
                    move |webview, kind| {
                        alerts::answer(kind, webview.url().ok().as_ref(), chosen(&app).as_ref())
                    }
                })
                // The server's page puts its unread count in front of its title; nothing
                // else of it reaches the app, and any other page counts as none. The window
                // keeps its own title.
                .on_document_title_changed({
                    let app = app.clone();
                    move |window, title| {
                        let page = window.url().ok();
                        let count = alerts::count_for(page.as_ref(), chosen(&app).as_ref(), &title);
                        alerts::show_unread(&window, count);
                        let on_server = alerts::on_server(page.as_ref(), chosen(&app).as_ref());
                        if let Some(colour) = titlebar::colour_for(on_server, &title) {
                            titlebar::show(&window, colour);
                        }
                    }
                })
                // Leaving the server (Change Server, the connection screens) clears the badge
                // at once, whether or not the next page's title changes.
                .on_page_load({
                    let app = app.clone();
                    move |window, load| {
                        // Any page: reads the last one left waiting end; the chosen server's
                        // origin is let use the bridge (page_bridge.rs).
                        if let PageLoadEvent::Started = load.event() {
                            page_bridge::page_loading(&app, load.url());
                            // Again on each page: a web view may keep a zoom per origin.
                            zoom::show(&app, &window);
                        }
                        if !alerts::on_server(Some(load.url()), chosen(&app).as_ref()) {
                            alerts::show_unread(&window, 0);
                            titlebar::show(&window, titlebar::FALLBACK);
                        }
                        // A page of the server loaded, as after signing in again: pair if
                        // allowed.
                        let server = chosen(&app).map(|server| server.origin());
                        if server == Some(load.url().origin()) {
                            let first = app.state::<start::FirstLoad>();
                            match load.event() {
                                PageLoadEvent::Started => first.report(start::Load::Committed),
                                PageLoadEvent::Finished => {
                                    first.report(start::Load::Finished);
                                    device::wake(&app);
                                }
                            }
                        }
                    }
                })
                .build()?;
            // A cookie left by an earlier run must not reach a remote server this one opens.
            tauri::async_runtime::spawn({
                let window = window.clone();
                async move { sync_local_signup(&window).await }
            });
            if let WebviewUrl::External(server) = first {
                guard_first_load(&app, &window, server);
            }
            window.on_window_event({
                let app = app.clone();
                move |event| {
                    if let WindowEvent::Focused(true) = event {
                        device::wake(&app);
                    }
                    #[cfg(target_os = "linux")]
                    if let WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, position }) =
                        event
                        && let Some(window) = app.get_webview_window("main")
                    {
                        file_drop::hand_to_page(
                            &window,
                            paths.clone(),
                            *position,
                            chosen(&app).as_ref(),
                        );
                    }
                    if let WindowEvent::CloseRequested { api, .. } = event {
                        let keep = app.state::<Config>().0.lock().unwrap().keep_running;
                        let Some(window) = app.get_webview_window("main") else {
                            return;
                        };
                        match background::on_close(keep, can_reopen(&app)) {
                            // The app ends with its main window: Connect Phone closes too, or
                            // it would keep the app running on its own.
                            Close::Quit => {
                                phone::close(&app);
                                prefs::close(&app);
                                page_bridge::close(&app);
                            }
                            Close::Hide => {
                                api.prevent_close();
                                let _ = window.hide();
                            }
                            Close::Minimize => {
                                api.prevent_close();
                                let _ = window.minimize();
                            }
                        }
                    }
                }
            });
            // Only macOS and Linux need the gate: the Windows web view asks the navigation hook
            // about the window's own page alone, so frames load there as they do in a browser.
            #[cfg(target_os = "macos")]
            frames::only_gate_the_main_frame(&window)?;
            #[cfg(target_os = "linux")]
            alerts::reveal_on_click(&window)?;
            #[cfg(target_os = "linux")]
            microphone_gtk::turn_on_capture(&window)?;
            #[cfg(target_os = "linux")]
            frames::only_gate_the_main_frame(&window, move |url, seen| {
                follow(&app, frames::verdict(url, chosen(&app).as_ref(), seen))
            })?;
            // The web view's own error page for a server out of reach: the app's screen instead.
            #[cfg(any(target_os = "linux", windows))]
            load_failed::watch(&window, {
                let window = window.clone();
                move || {
                    // Not from inside the web view's own callback.
                    let window = window.clone();
                    tauri::async_runtime::spawn(async move { show_local(&window, "?unreachable") });
                }
            })?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("the app failed to start")
        .run(|app, event| {
            // The server on this computer stops before the app ends: the exit waits for it, for
            // at most a minute, and then goes ahead.
            if let tauri::RunEvent::ExitRequested { code, api, .. } = &event {
                let local = app.state::<LocalServer>().0.clone();
                if !local.idle() {
                    api.prevent_exit();
                    let (app, code) = (app.clone(), code.unwrap_or(0));
                    tauri::async_runtime::spawn(async move {
                        let _ = tokio::time::timeout(Duration::from_secs(60), local.stop()).await;
                        app.exit(code);
                    });
                }
            }
            // Commands a bot started on this computer end with the app, and so does its server
            // if it is still up (an exit that was not asked for first).
            if let tauri::RunEvent::Exit = event {
                device::quit(app);
                let local = app.state::<LocalServer>().0.clone();
                if !local.idle() {
                    tauri::async_runtime::block_on(async {
                        let _ = tokio::time::timeout(Duration::from_secs(60), local.stop()).await;
                    });
                }
            }
            // The Dock icon was clicked while the window was hidden.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = event {
                reveal(app);
            }
        });
}

#[cfg(test)]
mod tests {
    use super::{Config, OPEN_SETTINGS_IN_PAGE, Settings, Url, save_choice};
    use std::sync::Mutex;

    fn failed_choice(was_local: bool, remote: Option<Url>) {
        let old = Settings {
            server: Some(Url::parse("https://old.example/").unwrap()),
            this_computer: was_local,
            ..Settings::default()
        };
        let config = Config(Mutex::new(old.clone()));
        let mut during = None;
        let result = save_choice(&config, remote, |_| {
            during = Some(config.0.try_lock().unwrap().clone());
            Err("disk full".into())
        });
        assert_eq!(result.unwrap_err(), "disk full");
        assert_eq!(*config.0.lock().unwrap(), old);
        assert_eq!(during.as_ref(), Some(&old));
    }

    #[test]
    fn a_failed_local_choice_keeps_the_previous_server() {
        failed_choice(false, None);
        failed_choice(true, None);
    }

    #[test]
    fn a_failed_remote_choice_is_never_visible_to_other_threads() {
        failed_choice(true, Some(Url::parse("https://new.example/").unwrap()));
    }

    #[test]
    fn a_saved_choice_preserves_changes_made_during_the_write() {
        let config = Config(Mutex::new(Settings::default()));
        let server = Url::parse("https://new.example/").unwrap();
        assert!(!save_choice(&config, None, |_| Ok(())).unwrap());
        let was_local = save_choice(&config, Some(server.clone()), |next| {
            assert!(!next.this_computer);
            assert_eq!(next.server.as_ref(), Some(&server));
            config.0.try_lock().unwrap().zoom = Some(110);
            Ok(())
        })
        .unwrap();
        assert!(was_local);
        let current = config.0.lock().unwrap();
        assert!(!current.this_computer);
        assert_eq!(current.server.as_ref(), Some(&server));
        assert_eq!(current.zoom, Some(110));
    }

    #[test]
    fn settings_open_in_the_page_without_a_reload_and_without_losing_other_overlays_params() {
        assert!(OPEN_SETTINGS_IN_PAGE.contains("history.pushState"));
        assert!(!OPEN_SETTINGS_IN_PAGE.contains("location.assign"));
        assert!(!OPEN_SETTINGS_IN_PAGE.contains("location.href ="));
        // Every overlay the web app knows closes before settings opens.
        for key in [
            "settings",
            "space",
            "integrations",
            "skills",
            "templates",
            "import",
            "mcp",
            "messaging",
        ] {
            assert!(
                OPEN_SETTINGS_IN_PAGE.contains(&format!("\"{key}\"")),
                "{key}"
            );
        }
    }

    use super::{download_folder, download_path};
    use std::path::{Path, PathBuf};

    #[test]
    fn a_missing_downloads_folder_is_made_before_the_download() {
        let dir = std::env::temp_dir().join(format!("dozo-downloads-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        // The web view named a file in a folder that is gone.
        let mut chosen = dir.join("Chosen/report.md");
        download_folder(&mut chosen, dir.join("Downloads"));
        assert_eq!(chosen, dir.join("Chosen/report.md"));
        assert!(dir.join("Chosen").is_dir());
        // It named none: the file goes to the system's Downloads folder, which is made.
        let mut bare = PathBuf::from("report.md");
        download_folder(&mut bare, dir.join("Downloads"));
        assert_eq!(bare, dir.join("Downloads/report.md"));
        assert!(dir.join("Downloads").is_dir());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_download_without_a_chosen_folder_goes_to_downloads_under_a_free_name() {
        let dir = std::env::temp_dir().join(format!("dozo-free-name-{}", std::process::id()));
        let downloads = dir.join("Downloads");
        let working = dir.join("app");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&downloads).unwrap();
        // The Linux web view's fallback is the working folder: that is no choice.
        let to = |path: &Path| download_path(path, &downloads, Some(&working));
        assert_eq!(to(&working.join("notes.txt")), downloads.join("notes.txt"));
        std::fs::write(downloads.join("notes.txt"), "kept").unwrap();
        assert_eq!(
            to(&working.join("notes.txt")),
            downloads.join("notes (1).txt")
        );
        std::fs::write(downloads.join("notes (1).txt"), "kept").unwrap();
        assert_eq!(to(Path::new("notes.txt")), downloads.join("notes (2).txt"));
        std::fs::write(downloads.join("README"), "kept").unwrap();
        assert_eq!(to(Path::new("README")), downloads.join("README (1)"));
        // Only the name part counts: a page's path cannot leave the folder.
        assert_eq!(
            to(Path::new("../../etc/evil.sh")),
            downloads.join("evil.sh")
        );
        assert_eq!(to(&downloads.join("../evil.sh")), downloads.join("evil.sh"));
        assert_eq!(to(Path::new("..")), downloads.join("download"));
        // A folder the web view chose stays, name and all.
        assert_eq!(
            to(&dir.join("Desktop/notes.txt")),
            dir.join("Desktop/notes.txt")
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}
