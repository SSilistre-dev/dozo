//! A server that cannot be reached. On Linux and Windows the web view puts its own error page in
//! the window, which offers no way back to the app's screens and counts as a page that arrived
//! (`start.rs`), so neither the first page's guard nor the bundled page's "unreachable" screen
//! ever shows. These hooks see the failed load and call `failed`, which sends the window to that
//! screen. macOS shows no error page: the guard and the bundled page see the failure there.
//! Only "could not reach the server" counts: a load the app or a newer navigation stopped, a
//! download, or a certificate error is left alone.

/// Linux: a refused or reset connection, a timeout, a name that does not resolve. WebKit's own
/// errors (a navigation the gate refused, one a newer one replaced, a download) are not these.
#[cfg(target_os = "linux")]
fn unreachable(error: &webkit2gtk::glib::Error) -> bool {
    use webkit2gtk::gio::{IOErrorEnum, ResolverError};
    error.is::<ResolverError>()
        || error
            .kind::<IOErrorEnum>()
            .is_some_and(|kind| kind != IOErrorEnum::Cancelled)
}

#[cfg(target_os = "linux")]
pub fn watch(
    window: &tauri::WebviewWindow,
    failed: impl Fn() + Send + 'static,
) -> tauri::Result<()> {
    use webkit2gtk::WebViewExt;
    window.with_webview(move |webview| {
        webview.inner().connect_load_failed(move |_, _, _, error| {
            let mine = unreachable(error);
            if mine {
                failed();
            }
            // True keeps the web view's own error page out of the window.
            mine
        });
    })
}

#[cfg(windows)]
use webview2_com::Microsoft::Web::WebView2::Win32::*;

#[cfg(windows)]
fn unreachable(status: COREWEBVIEW2_WEB_ERROR_STATUS) -> bool {
    [
        COREWEBVIEW2_WEB_ERROR_STATUS_CANNOT_CONNECT,
        COREWEBVIEW2_WEB_ERROR_STATUS_HOST_NAME_NOT_RESOLVED,
        COREWEBVIEW2_WEB_ERROR_STATUS_SERVER_UNREACHABLE,
        COREWEBVIEW2_WEB_ERROR_STATUS_TIMEOUT,
        COREWEBVIEW2_WEB_ERROR_STATUS_DISCONNECTED,
        COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_RESET,
    ]
    .contains(&status)
}

#[cfg(windows)]
pub fn watch(
    window: &tauri::WebviewWindow,
    failed: impl Fn() + Send + 'static,
) -> tauri::Result<()> {
    use webview2_com::NavigationCompletedEventHandler;
    window.with_webview(move |webview| unsafe {
        let Ok(core) = webview.controller().CoreWebView2() else {
            return;
        };
        let handler = NavigationCompletedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else {
                return Ok(());
            };
            let mut status = COREWEBVIEW2_WEB_ERROR_STATUS_UNKNOWN;
            args.WebErrorStatus(&mut status)?;
            if unreachable(status) {
                failed();
            }
            Ok(())
        }));
        let mut token = 0;
        let _ = core.add_NavigationCompleted(&handler, &mut token);
    })
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;
    use webkit2gtk::gio::{IOErrorEnum, ResolverError};
    use webkit2gtk::glib::Error;
    use webkit2gtk::{NetworkError, PolicyError};

    #[test]
    fn only_a_server_out_of_reach_counts() {
        assert!(unreachable(&Error::new(IOErrorEnum::ConnectionRefused, "")));
        assert!(unreachable(&Error::new(IOErrorEnum::TimedOut, "")));
        assert!(unreachable(&Error::new(ResolverError::NotFound, "")));
        // A navigation stopped on purpose, by the gate or a newer one.
        assert!(!unreachable(&Error::new(IOErrorEnum::Cancelled, "")));
        assert!(!unreachable(&Error::new(NetworkError::Cancelled, "")));
        assert!(!unreachable(&Error::new(PolicyError::FrameLoadInterruptedByPolicyChange, "")));
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn only_a_server_out_of_reach_counts() {
        assert!(unreachable(COREWEBVIEW2_WEB_ERROR_STATUS_CANNOT_CONNECT));
        assert!(unreachable(COREWEBVIEW2_WEB_ERROR_STATUS_HOST_NAME_NOT_RESOLVED));
        // A navigation the app refused, a download, a certificate the person must decide on.
        assert!(!unreachable(COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED));
        assert!(!unreachable(COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_ABORTED));
        assert!(!unreachable(COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_IS_INVALID));
        assert!(!unreachable(COREWEBVIEW2_WEB_ERROR_STATUS_UNKNOWN));
    }
}
