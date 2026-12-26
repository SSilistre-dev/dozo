//! Delete Local Server Data… in the Dozo menu, and so in the Settings window, which lists the menu
//! (`prefs.rs`). Never on the page bridge (`page_bridge.rs`): a page cannot start it.
//!
//! The item is on whenever the server's folder (`stack::FOLDER`) has anything in it, running or
//! not, chosen or not: the data takes room whether or not the server runs, and uninstalling the
//! app leaves it. The system's own question names what goes and its size, with Cancel the default
//! button (Enter and Escape cancel). Only then the server stops and the folder goes, all of it:
//! the database, the server's files, the installed server and the copies the app kept itself
//! before an update or a restore (`before-update/`, `before-restore/`). Backups the person saved
//! are files of their own elsewhere and stay, as do the settings file and the settings of other
//! servers (`devices/`, `computers/`), which are outside the folder.
//!
//! A link inside the folder (a symbolic link, or a junction the Windows bundle makes) goes as a
//! link: what it points to is never entered. What could not be deleted is named, with the folder.
//! Afterwards the app chooses no server, so "Use the server on this computer" sets it up again.

use std::fs;
use std::io;
use std::path::Path;
use std::time::Duration;

use tauri::{AppHandle, Manager};

use crate::words::{self, text};

pub const MENU_ID: &str = "delete-local-server";
pub const LABEL: &str = "Delete Local Server Data…";

/// Held while the folder is deleted, and deleted last: the server's processes take it.
const LOCK: &str = "stack.lock";

/// How a run ended.
#[derive(Debug, PartialEq)]
pub enum Outcome {
    /// The person said Cancel: nothing stopped, nothing deleted.
    Cancelled,
    /// The folder is gone or empty already.
    Nothing,
    /// Another Dozo runs a server on the folder: nothing deleted.
    InUse,
    Deleted,
    /// What is left, as the parts `part` names.
    Left(Vec<&'static str>),
}

/// Whether the folder has anything in it.
pub fn has_data(folder: &Path) -> bool {
    fs::read_dir(folder).is_ok_and(|mut entries| entries.next().is_some())
}

/// The bytes in the folder. A link counts as itself: what it points to is not entered.
pub fn size(path: &Path) -> u64 {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return 0;
    };
    if !meta.is_dir() {
        return meta.len();
    }
    fs::read_dir(path).map_or(0, |entries| {
        entries.flatten().map(|entry| size(&entry.path())).sum()
    })
}

/// `bytes` as a person reads it: "820 KB", "1.4 GB" ("1,4 GB" in Turkish).
pub fn readable(bytes: u64, turkish: bool) -> String {
    const UNITS: [&str; 4] = ["KB", "MB", "GB", "TB"];
    let mut value = bytes as f64 / 1024.0;
    let mut unit = 0;
    while value >= 1024.0 && unit < UNITS.len() - 1 {
        value /= 1024.0;
        unit += 1;
    }
    let number = if value < 10.0 {
        format!("{value:.1}")
    } else {
        format!("{value:.0}")
    };
    let number = if turkish {
        number.replace('.', ",")
    } else {
        number
    };
    format!("{number} {}", UNITS[unit])
}

/// What an entry of the folder is to a person, as its words in `words.rs`.
fn part(name: &str) -> &'static str {
    match name {
        "pgdata" => "the database",
        "data" => "the server's files",
        "versions" | "downloads" => "the installed server",
        "before-update" | "before-restore" => "earlier copies",
        _ => "other files",
    }
}

/// Deletes one entry of the folder: a folder with what is in it, anything else (a file, a link,
/// a junction) as itself.
fn remove(path: &Path) -> io::Result<()> {
    let meta = fs::symlink_metadata(path)?;
    if meta.is_dir() {
        // Never follows a link inside, on any system.
        fs::remove_dir_all(path)
    } else {
        // A link to a folder on Windows (a junction) goes with `remove_dir`.
        fs::remove_file(path).or_else(|error| fs::remove_dir(path).map_err(|_| error))
    }
}

/// Deletes everything in `folder` but the lock, trying a few times what a process that just ended
/// may still hold (Windows lets go of files a moment later). The parts left, each named once.
fn delete_all_but_lock(folder: &Path) -> Vec<&'static str> {
    let mut left: Vec<String> = Vec::new();
    for attempt in 0..5 {
        if attempt > 0 {
            std::thread::sleep(Duration::from_millis(200));
        }
        left = match fs::read_dir(folder) {
            Ok(entries) => entries
                .flatten()
                .map(|entry| entry.file_name().to_string_lossy().into_owned())
                .filter(|name| name != LOCK)
                .filter(|name| remove(&folder.join(name)).is_err())
                .collect(),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Vec::new(),
            Err(_) => vec![String::new()],
        };
        if left.is_empty() {
            break;
        }
    }
    let mut parts: Vec<&'static str> = Vec::new();
    for name in &left {
        let part = part(name);
        if !parts.contains(&part) {
            parts.push(part);
        }
    }
    parts
}

/// Asks (with the folder's size), stops the server, then deletes the folder, holding its lock so
/// nothing starts a server on it meanwhile.
pub async fn run(
    folder: &Path,
    ask: impl AsyncFnOnce(u64) -> bool,
    stop: impl AsyncFnOnce(),
) -> Outcome {
    if !has_data(folder) {
        return Outcome::Nothing;
    }
    let measured = folder.to_owned();
    let bytes = tokio::task::spawn_blocking(move || size(&measured))
        .await
        .unwrap_or(0);
    if !ask(bytes).await {
        return Outcome::Cancelled;
    }
    stop().await;
    // A folder that is itself a link goes as a link, before anything reads through it.
    if fs::symlink_metadata(folder).is_ok_and(|meta| meta.file_type().is_symlink()) {
        return match remove(folder) {
            Ok(()) => Outcome::Deleted,
            Err(_) => Outcome::Left(vec![part("")]),
        };
    }
    if !has_data(folder) {
        return Outcome::Nothing;
    }
    let Some(held) = crate::backup::hold(folder).await else {
        return Outcome::InUse;
    };
    let target = folder.to_owned();
    let mut left = tokio::task::spawn_blocking(move || {
        let left = delete_all_but_lock(&target);
        drop(held);
        left
    })
    .await
    .unwrap_or_else(|_| vec![part("")]);
    if left.is_empty() {
        let _ = fs::remove_file(folder.join(LOCK));
        if fs::remove_dir(folder).is_err() && has_data(folder) {
            left.push(part(LOCK));
        }
    }
    if left.is_empty() {
        Outcome::Deleted
    } else {
        Outcome::Left(left)
    }
}

/// The menu item or its Settings row was picked.
pub fn clicked(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let Ok(layout) = crate::local_layout(&app) else {
            return;
        };
        let Ok(_busy) = crate::backup::Busy::take() else {
            return tell(
                &app,
                text("Another backup or restore is under way.").to_owned(),
            );
        };
        let local = app.state::<crate::LocalServer>().0.clone();
        let outcome = run(
            &layout.0,
            async |bytes| ask(&app, bytes).await,
            async || {
                local.stop().await;
            },
        )
        .await;
        match &outcome {
            Outcome::Cancelled => return,
            Outcome::Nothing => tell(&app, text("There is nothing to delete.").to_owned()),
            Outcome::InUse => {
                tell(
                    &app,
                    text("Another Dozo is using the server on this computer. Nothing was deleted.")
                        .to_owned(),
                );
                let handle = app.clone();
                let _ = app.run_on_main_thread(move || crate::start_local_if_chosen(&handle));
            }
            Outcome::Deleted => {}
            Outcome::Left(parts) => {
                let parts: Vec<&str> = parts.iter().copied().map(text).collect();
                tell(
                    &app,
                    text("Some of it could not be deleted: {parts}. It is in {folder}")
                        .replace("{parts}", &parts.join(", "))
                        .replace("{folder}", &layout.0.display().to_string()),
                );
            }
        }
        if matches!(outcome, Outcome::Deleted | Outcome::Left(_)) {
            forget(&app).await;
        }
        crate::backup::refresh(&app);
    });
}

/// The server on this computer is no longer the chosen one, so the app shows where to connect,
/// "Use the server on this computer" among it.
async fn forget(app: &AppHandle) {
    let was = {
        let state = app.state::<crate::Config>();
        let mut config = state.0.lock().unwrap();
        let was = config.this_computer;
        if was {
            config.this_computer = false;
            config.server = None;
        }
        was
    };
    if !was {
        return;
    }
    if let Err(error) = crate::persist(app) {
        eprintln!("dozo: could not save the choice: {error}");
    }
    crate::device::select(app, None);
    if let Some(window) = app.get_webview_window("main") {
        crate::sync_local_signup(&window).await;
        crate::show_local(&window, "");
    }
}

fn tell(app: &AppHandle, message: String) {
    use tauri_plugin_dialog::DialogExt;
    app.dialog().message(message).title("Dozo").show(|_| {});
}

/// The window the question belongs to: the one in front (Settings, when picked there), else the
/// app's.
fn front(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    let windows = app.webview_windows();
    windows
        .values()
        .find(|window| window.is_focused().unwrap_or(false))
        .cloned()
        .or_else(|| windows.get("main").cloned())
}

fn question(bytes: u64) -> String {
    text("Delete the server on this computer and everything on it ({size})? Its chats are gone for good. Backups you saved stay.")
        .replace("{size}", &readable(bytes, words::turkish()))
}

/// The system's question, Cancel the default: true only when the person picks Delete.
#[cfg(target_os = "linux")]
async fn ask(app: &AppHandle, bytes: u64) -> bool {
    use gtk::prelude::*;
    let (sender, answer) = tokio::sync::oneshot::channel();
    let parent = front(app);
    let message = question(bytes);
    let shown = app.run_on_main_thread(move || {
        let parent = parent.and_then(|window| window.gtk_window().ok());
        let dialog = gtk::MessageDialog::new(
            parent.as_ref(),
            gtk::DialogFlags::MODAL | gtk::DialogFlags::DESTROY_WITH_PARENT,
            gtk::MessageType::Warning,
            gtk::ButtonsType::None,
            &message,
        );
        dialog.set_title("Dozo");
        let cancel = dialog.add_button(text("Cancel"), gtk::ResponseType::Cancel);
        let delete = dialog.add_button(text("Delete"), gtk::ResponseType::Accept);
        delete.style_context().add_class("destructive-action");
        dialog.set_default_response(gtk::ResponseType::Cancel);
        cancel.grab_focus();
        let sender = std::sync::Mutex::new(Some(sender));
        dialog.connect_response(move |dialog, response| {
            if let Some(sender) = sender.lock().unwrap().take() {
                let _ = sender.send(response == gtk::ResponseType::Accept);
            }
            // Ours alone, and not used again. (`close` would answer again, without end.)
            unsafe { dialog.destroy() };
        });
        dialog.show_all();
        cancel.grab_focus();
    });
    shown.is_ok() && answer.await.unwrap_or(false)
}

/// The system's question, Cancel the default: true only when the person picks Delete. Cancel comes
/// first, so it is the default button (Windows' task dialog, macOS' alert); Escape cancels.
#[cfg(not(target_os = "linux"))]
async fn ask(app: &AppHandle, bytes: u64) -> bool {
    let (sender, answer) = tokio::sync::oneshot::channel();
    let parent = front(app);
    let message = question(bytes);
    let delete = text("Delete").to_owned();
    let picked = delete.clone();
    // Made on the main thread, as the dialog plugin makes its own.
    let shown = app.run_on_main_thread(move || {
        let mut dialog = rfd::AsyncMessageDialog::new()
            .set_level(rfd::MessageLevel::Warning)
            .set_title("Dozo")
            .set_description(message)
            .set_buttons(rfd::MessageButtons::OkCancelCustom(
                text("Cancel").to_owned(),
                delete,
            ));
        if let Some(window) = &parent {
            dialog = dialog.set_parent(window);
        }
        let _ = sender.send(dialog.show());
    });
    if shown.is_err() {
        return false;
    }
    let Ok(dialog) = answer.await else {
        return false;
    };
    matches!(dialog.await, rfd::MessageDialogResult::Custom(chosen) if chosen == picked)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicBool, Ordering};

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("dozo-delete-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// A server's folder as an install leaves it, inside `dir`.
    fn installed(dir: &Path) -> PathBuf {
        let folder = dir.join("local-server");
        for sub in [
            "pgdata/base",
            "data/files",
            "versions/1/node",
            "before-update/1",
            "before-restore/2",
            "logs",
        ] {
            fs::create_dir_all(folder.join(sub)).unwrap();
        }
        fs::write(folder.join("pgdata/base/table"), vec![0u8; 3000]).unwrap();
        fs::write(folder.join("data/files/chat.txt"), "hello").unwrap();
        fs::write(folder.join("secrets"), "KEY=1").unwrap();
        fs::write(folder.join(LOCK), "").unwrap();
        folder
    }

    async fn yes(_: u64) -> bool {
        true
    }

    async fn nothing() {}

    #[test]
    fn the_size_reads_as_a_person_says_it() {
        assert_eq!(readable(840 * 1024, false), "840 KB");
        assert_eq!(readable(1_503_238_554, false), "1.4 GB");
        assert_eq!(readable(1_503_238_554, true), "1,4 GB");
        assert_eq!(readable(5 * 1024 * 1024, false), "5.0 MB");
        assert_eq!(readable(300, false), "0.3 KB");
    }

    #[tokio::test]
    async fn cancel_deletes_nothing_and_leaves_the_server_running() {
        let dir = scratch("cancel");
        let folder = installed(&dir);
        let before = size(&folder);
        assert!(before >= 3005);
        let stopped = AtomicBool::new(false);
        let asked_size = std::sync::Mutex::new(0);
        let outcome = run(
            &folder,
            async |bytes| {
                *asked_size.lock().unwrap() = bytes;
                false
            },
            async || stopped.store(true, Ordering::SeqCst),
        )
        .await;
        assert_eq!(outcome, Outcome::Cancelled);
        assert_eq!(
            *asked_size.lock().unwrap(),
            before,
            "the question has the size"
        );
        assert!(!stopped.load(Ordering::SeqCst), "the server is not stopped");
        assert_eq!(size(&folder), before);
        assert!(folder.join("data/files/chat.txt").exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn the_running_server_stops_before_anything_goes() {
        let dir = scratch("running");
        let folder = installed(&dir);
        // The running server holds the lock, as its processes do.
        let running = std::sync::Mutex::new(crate::stack_setup::lock(&folder.join(LOCK)).unwrap());
        assert!(running.lock().unwrap().is_some());
        let intact_when_stopped = AtomicBool::new(false);
        let outcome = run(&folder, yes, async || {
            intact_when_stopped.store(folder.join("pgdata/base/table").exists(), Ordering::SeqCst);
            running.lock().unwrap().take();
        })
        .await;
        assert_eq!(outcome, Outcome::Deleted);
        assert!(intact_when_stopped.load(Ordering::SeqCst));
        assert!(!folder.exists());
        // What is beside the folder (the settings, other servers' settings) stays.
        assert!(dir.exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn a_folder_another_dozo_runs_is_left_whole() {
        let dir = scratch("in-use");
        let folder = installed(&dir);
        let _other = crate::stack_setup::lock(&folder.join(LOCK))
            .unwrap()
            .unwrap();
        let before = size(&folder);
        assert_eq!(run(&folder, yes, nothing).await, Outcome::InUse);
        assert_eq!(size(&folder), before);
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn a_second_run_finds_nothing_and_asks_nothing() {
        let dir = scratch("twice");
        let folder = installed(&dir);
        assert_eq!(run(&folder, yes, nothing).await, Outcome::Deleted);
        assert!(!has_data(&folder));
        let asked = AtomicBool::new(false);
        let ask = async |_: u64| {
            asked.store(true, Ordering::SeqCst);
            true
        };
        assert_eq!(run(&folder, ask, nothing).await, Outcome::Nothing);
        assert!(!asked.load(Ordering::SeqCst));
        // An empty folder is nothing too.
        fs::create_dir_all(&folder).unwrap();
        assert_eq!(run(&folder, yes, nothing).await, Outcome::Nothing);
        let _ = fs::remove_dir_all(&dir);
    }

    /// Makes `link` point at the folder `target`: a symbolic link, a junction on Windows.
    fn link_to(target: &Path, link: &Path) {
        #[cfg(unix)]
        std::os::unix::fs::symlink(target, link).unwrap();
        #[cfg(windows)]
        crate::stack_windows::junction(link, target).unwrap();
    }

    #[tokio::test]
    async fn a_link_inside_goes_as_a_link_and_what_it_points_to_stays() {
        let dir = scratch("links");
        let folder = installed(&dir);
        let outside = dir.join("Documents");
        fs::create_dir_all(outside.join("deep")).unwrap();
        fs::write(outside.join("deep/kept.dozobackup"), "a backup").unwrap();
        fs::write(outside.join("deep/large"), vec![0u8; 20_000]).unwrap();
        // At the top of the folder and deep inside, as the Windows bundle's junctions are.
        link_to(&outside, &folder.join("linked"));
        link_to(&outside, &folder.join("versions/1/node/linked"));
        #[cfg(unix)]
        std::os::unix::fs::symlink(
            outside.join("deep/kept.dozobackup"),
            folder.join("data/file-link"),
        )
        .unwrap();
        // Not counted in the size either.
        assert!(size(&folder) < 3005 + 1000);
        assert_eq!(run(&folder, yes, nothing).await, Outcome::Deleted);
        assert!(!folder.exists());
        assert_eq!(
            fs::read_to_string(outside.join("deep/kept.dozobackup")).unwrap(),
            "a backup"
        );
        assert!(outside.join("deep/large").exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn the_folder_itself_a_link_goes_as_a_link() {
        let dir = scratch("folder-link");
        let real = installed(&dir.join("elsewhere"));
        let folder = dir.join("local-server");
        link_to(&real, &folder);
        assert_eq!(run(&folder, yes, nothing).await, Outcome::Deleted);
        assert!(fs::symlink_metadata(&folder).is_err());
        assert!(real.join("data/files/chat.txt").exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn what_could_not_be_deleted_is_named() {
        use std::os::unix::fs::PermissionsExt;
        let dir = scratch("partial");
        let folder = installed(&dir);
        // A folder whose entries cannot be removed (as root everything can: nothing to see).
        if unsafe { libc::geteuid() } == 0 {
            return;
        }
        let stuck = folder.join("pgdata/base");
        fs::set_permissions(&stuck, fs::Permissions::from_mode(0o500)).unwrap();
        let outcome = run(&folder, yes, nothing).await;
        fs::set_permissions(&stuck, fs::Permissions::from_mode(0o700)).unwrap();
        assert_eq!(outcome, Outcome::Left(vec!["the database"]));
        // The rest went, and the database is still whole.
        assert!(!folder.join("data").exists());
        assert!(!folder.join("before-update").exists());
        assert!(folder.join("pgdata/base/table").exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn what_could_not_be_deleted_is_named() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = scratch("partial");
        let folder = installed(&dir);
        // A file another program keeps open without letting it be deleted.
        let held = fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(folder.join("pgdata/base/table"))
            .unwrap();
        let outcome = run(&folder, yes, nothing).await;
        drop(held);
        assert_eq!(outcome, Outcome::Left(vec!["the database"]));
        assert!(!folder.join("data").exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn each_part_has_its_turkish() {
        for name in ["pgdata", "data", "versions", "before-update", "secrets"] {
            let english = part(name);
            assert_ne!(words::in_language(true, english), english, "{english}");
        }
        for english in [
            LABEL,
            "Delete",
            "There is nothing to delete.",
            "Another backup or restore is under way.",
            "Another Dozo is using the server on this computer. Nothing was deleted.",
        ] {
            assert_ne!(words::in_language(true, english), english, "{english}");
        }
        for english in [
            "Some of it could not be deleted: {parts}. It is in {folder}",
            "Delete the server on this computer and everything on it ({size})? Its chats are gone for good. Backups you saved stay.",
        ] {
            let turkish = words::in_language(true, english);
            assert_ne!(turkish, english);
            for slot in ["{parts}", "{folder}", "{size}"] {
                assert_eq!(turkish.contains(slot), english.contains(slot), "{slot}");
            }
        }
    }
}
