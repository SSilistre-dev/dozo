//! Zoom of the main window's pages, the app's own screens and the server's alike: Ctrl (Cmd on
//! macOS) with + or =, - and 0, on the number pad too, and the View menu on macOS. Browser steps
//! from 50% to 300%, kept in the settings file. The small windows (Settings, the questions) stay
//! at 100%.
//!
//! The keys are read in the page ([`KEYS`]): it sees the character a key gives in the person's
//! layout (on a Turkish keyboard + is Shift+4), which no menu shortcut or native key code does.
//! Tauri's own zoom hotkeys keep no level across pages or launches, and on Windows hand the keys
//! to the web view, whose level the app cannot read back.

use tauri::{AppHandle, Manager, Webview, WebviewWindow};

use crate::server::is_local;

pub const IN_ID: &str = "zoom-in";
pub const OUT_ID: &str = "zoom-out";
pub const RESET_ID: &str = "zoom-reset";

/// The levels, in percent, as browsers step through them.
pub const STEPS: [u16; 13] = [50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300];
pub const ACTUAL: u16 = 100;

/// Run in the window's own page before its scripts, so the page's handlers come after. Takes the
/// key from the page: nothing it does with the same keys is lost, as it uses none of them.
pub const KEYS: &str = r#"addEventListener("keydown", (event) => {
  const primary = navigator.platform.startsWith("Mac") ? event.metaKey : event.ctrlKey;
  if (!primary || event.altKey) return;
  const by = { "+": "in", "=": "in", "-": "out", "0": "reset" }[event.key]
    ?? { NumpadAdd: "in", NumpadSubtract: "out", Numpad0: "reset" }[event.code];
  if (!by) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  window.__TAURI_INTERNALS__.invoke("zoom", { by });
}, true);"#;

/// The level after `by` ("in", "out" or "reset") from `now`; none for anything else.
pub fn next(now: u16, by: &str) -> Option<u16> {
    let at = STEPS
        .iter()
        .position(|&step| step == now)
        .unwrap_or_else(|| STEPS.iter().position(|&step| step == ACTUAL).unwrap());
    match by {
        "in" => Some(STEPS[(at + 1).min(STEPS.len() - 1)]),
        "out" => Some(STEPS[at.saturating_sub(1)]),
        "reset" => Some(ACTUAL),
        _ => None,
    }
}

/// A level the settings file may hold: one of the steps other than 100%, which is none.
pub fn parse(value: &str) -> Option<u16> {
    value
        .parse()
        .ok()
        .filter(|level| *level != ACTUAL && STEPS.contains(level))
}

/// The level the settings hold: 100% when they hold none.
fn level(settings: &crate::settings::Settings) -> u16 {
    settings.zoom.unwrap_or(ACTUAL)
}

/// Shows the saved level in the window.
pub fn show(app: &AppHandle, window: &WebviewWindow) {
    let level = level(&app.state::<crate::Config>().0.lock().unwrap());
    let _ = window.set_zoom(f64::from(level) / 100.0);
}

/// Steps the main window's zoom and saves the new level.
pub fn step(app: &AppHandle, by: &str) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let changed = {
        let config = app.state::<crate::Config>();
        let mut config = config.0.lock().unwrap();
        let now = level(&config);
        match next(now, by).filter(|&level| level != now) {
            Some(level) => {
                config.zoom = (level != ACTUAL).then_some(level);
                true
            }
            None => false,
        }
    };
    if changed {
        show(app, &window);
        if let Err(error) = crate::persist(app) {
            eprintln!("dozo: could not save the zoom: {error}");
        }
    }
}

/// The keys in the main window's page ([`KEYS`]): an app screen, or the chosen server's page
/// within the bridge's budget (`page_bridge.rs`).
#[tauri::command]
pub fn zoom(app: AppHandle, webview: Webview, by: String) {
    let local = webview.window().label() == "main"
        && webview.label() == "main"
        && webview.url().is_ok_and(|url| is_local(&url));
    if local || crate::page_bridge::allowed(&app, &webview) {
        step(&app, &by);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zoom_steps_like_a_browser_and_stops_at_both_ends() {
        assert_eq!(next(100, "in"), Some(110));
        assert_eq!(next(110, "in"), Some(125));
        assert_eq!(next(100, "out"), Some(90));
        assert_eq!(next(67, "out"), Some(50));
        assert_eq!(next(300, "in"), Some(300));
        assert_eq!(next(50, "out"), Some(50));
        assert_eq!(next(250, "reset"), Some(100));
        assert_eq!(next(100, "sideways"), None);
        // A level that is not a step counts as 100%.
        assert_eq!(next(0, "in"), Some(110));
    }

    #[test]
    fn only_a_step_is_read_from_the_file() {
        assert_eq!(parse("125"), Some(125));
        for bad in ["", "100", "101", "1000", "-50", "1.25", "abc"] {
            assert_eq!(parse(bad), None, "{bad}");
        }
    }

    #[test]
    fn the_keys_cover_every_layout_and_the_number_pad() {
        for key in [
            "\"+\": \"in\"",
            "\"=\": \"in\"",
            "\"-\": \"out\"",
            "\"0\": \"reset\"",
            "NumpadAdd: \"in\"",
            "NumpadSubtract: \"out\"",
            "Numpad0: \"reset\"",
        ] {
            assert!(KEYS.contains(key), "{key}");
        }
        // Before the page's own handlers, and the page does not get the key too.
        assert!(KEYS.ends_with("}, true);"));
        assert!(KEYS.contains("event.preventDefault()"));
    }
}
