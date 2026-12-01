//! Files dropped on the main window reach the server's page, which attaches them to the message
//! (`apps/web/src/pages/shell/composer/use-composer-file-drop.tsx`). What each system does:
//! README.md, "What it does".
//!
//! Tauri's own drop handler takes every drop for an event of its own: on macOS it never calls the
//! web view's drop, on Windows it replaces WebView2's, so there the window goes without it and the
//! page gets the drop as in a browser. A file dropped where the page takes none asks to open its
//! file address, which `server::decide` refuses.
//!
//! WebKitGTK gives a page's drop no files (`DataTransfer::allowsFileAccess` is false outside
//! Apple's ports, https://webkit.org/b/271957), so on Linux the handler stays: its drop names the
//! files, and the app reads them and drops them on the page under the pointer itself.

use tauri::{Manager, Runtime, WebviewWindowBuilder};

/// The main window, without Tauri's drop handler where the web view's own one gives the page the
/// files.
pub fn page_takes_drops<'a, R: Runtime, M: Manager<R>>(
    builder: WebviewWindowBuilder<'a, R, M>,
) -> WebviewWindowBuilder<'a, R, M> {
    if cfg!(target_os = "linux") {
        builder
    } else {
        builder.disable_drag_drop_handler()
    }
}

/// What one drop may carry in all: the files are read into memory and sent to the page whole, and
/// a server takes far less per message (10 MB a file by default). Files past it are left out.
#[cfg(any(target_os = "linux", test))]
const MOST_BYTES: u64 = 64 * 1024 * 1024;

#[cfg(any(target_os = "linux", test))]
struct Dropped {
    name: String,
    bytes: Vec<u8>,
}

/// The dropped paths that are files, in order, while they fit in `most` bytes together. A folder,
/// a file that cannot be read and one that would pass the limit are left out.
#[cfg(any(target_os = "linux", test))]
fn read(paths: &[std::path::PathBuf], most: u64) -> Vec<Dropped> {
    let mut left = most;
    let mut files = Vec::new();
    for path in paths {
        let fits = std::fs::metadata(path).is_ok_and(|meta| meta.is_file() && meta.len() <= left);
        let (Some(name), true) = (path.file_name(), fits) else {
            continue;
        };
        if let Ok(bytes) = std::fs::read(path) {
            left = left.saturating_sub(bytes.len() as u64);
            let name = name.to_string_lossy().into_owned();
            files.push(Dropped { name, bytes });
        }
    }
    files
}

#[cfg(any(target_os = "linux", test))]
fn base64(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let word = chunk.iter().enumerate().fold(0u32, |word, (i, byte)| {
            word | u32::from(*byte) << (16 - 8 * i)
        });
        for i in 0..4 {
            if i <= chunk.len() {
                out.push(DIGITS[(word >> (18 - 6 * i) & 63) as usize] as char);
            } else {
                out.push('=');
            }
        }
    }
    out
}

/// The page's script for a drop at (`x`, `y`) in its own pixels: the files go to the element
/// there as a browser's drop would bring them (enter, over, drop).
#[cfg(any(target_os = "linux", test))]
fn script(files: &[Dropped], x: f64, y: f64) -> String {
    let files: Vec<(&str, String)> = files
        .iter()
        .map(|file| (file.name.as_str(), base64(&file.bytes)))
        .collect();
    let files = serde_json::to_string(&files).expect("names and base64 serialize");
    format!(
        r#"(() => {{
  const transfer = new DataTransfer();
  for (const [name, data] of {files}) {{
    const text = atob(data);
    const bytes = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
    transfer.items.add(new File([bytes], name));
  }}
  const target = document.elementFromPoint({x}, {y}) ?? document.documentElement;
  for (const type of ["dragenter", "dragover", "drop"]) {{
    const init = {{ bubbles: true, cancelable: true, composed: true, clientX: {x}, clientY: {y} }};
    target.dispatchEvent(new DragEvent(type, {{ ...init, dataTransfer: transfer }}));
  }}
}})();"#
    )
}

/// Drops the files at `paths` on the window's page at `position`, when the page is the server's.
/// GTK reports the position in the page's own pixels.
#[cfg(target_os = "linux")]
pub fn hand_to_page(
    window: &tauri::WebviewWindow,
    paths: Vec<std::path::PathBuf>,
    position: tauri::PhysicalPosition<f64>,
    server: Option<&tauri::Url>,
) {
    if !crate::alerts::on_server(window.url().ok().as_ref(), server) {
        return;
    }
    let window = window.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let files = read(&paths, MOST_BYTES);
        if !files.is_empty() {
            let _ = window.eval(script(&files, position.x, position.y));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_matches_the_standard_alphabet_and_padding() {
        for (bytes, encoded) in [
            (&b""[..], ""),
            (b"f", "Zg=="),
            (b"fo", "Zm8="),
            (b"foo", "Zm9v"),
            (b"foob", "Zm9vYg=="),
            (&[0xfb, 0xff, 0xfe][..], "+//+"),
        ] {
            assert_eq!(base64(bytes), encoded);
        }
    }

    #[test]
    fn read_keeps_files_in_order_and_leaves_out_folders_and_what_passes_the_limit() {
        let dir = std::env::temp_dir().join(format!("dozo-drop-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("folder")).unwrap();
        for (name, size) in [("a.txt", 4), ("big.bin", 8), ("b.txt", 4)] {
            std::fs::write(dir.join(name), vec![b'x'; size]).unwrap();
        }
        let paths = ["a.txt", "folder", "big.bin", "missing", "b.txt"].map(|name| dir.join(name));
        let names: Vec<String> = read(&paths, 10).into_iter().map(|file| file.name).collect();
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(names, ["a.txt", "b.txt"]);
    }

    #[test]
    fn a_file_name_stays_a_string_in_the_script() {
        let name = r#"a"]);alert(1);//</script>.txt"#;
        let files = [Dropped {
            name: name.into(),
            bytes: b"hi".to_vec(),
        }];
        let script = script(&files, 12.5, 40.0);
        let list = serde_json::to_string(&[(name, "aGk=")]).unwrap();
        assert!(script.contains(&format!("for (const [name, data] of {list})")));
        assert!(script.contains("document.elementFromPoint(12.5, 40)"));
    }
}
