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

/// Windows: a certificate error's page lets the person decide, so it stays.
#[cfg(windows)]
fn certificate(status: COREWEBVIEW2_WEB_ERROR_STATUS) -> bool {
    [
        COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_COMMON_NAME_IS_INCORRECT,
        COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_EXPIRED,
        COREWEBVIEW2_WEB_ERROR_STATUS_CLIENT_CERTIFICATE_CONTAINS_ERRORS,
        COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_REVOKED,
        COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_IS_INVALID,
    ]
    .contains(&status)
}

/// Calls `failed` when the window shows the web view's error page, which only a load that could
/// not reach the server leaves (a stopped load or a download keeps the page that was there). Its
/// status does not tell: a refused connection reports none of the "cannot connect" ones.
#[cfg(windows)]
unsafe fn on_error_page(core: &ICoreWebView2, failed: std::rc::Rc<dyn Fn()>) {
    use webview2_com::ExecuteScriptCompletedHandler;
    let _ = unsafe {
        core.ExecuteScript(
            &windows_core::HSTRING::from("location.protocol"),
            &ExecuteScriptCompletedHandler::create(Box::new(move |_, protocol| {
                if protocol == "\"chrome-error:\"" {
                    failed();
                }
                Ok(())
            })),
        )
    };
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
        let failed: std::rc::Rc<dyn Fn()> = std::rc::Rc::new(failed);
        let on_completed = failed.clone();
        let handler = NavigationCompletedEventHandler::create(Box::new(move |core, args| {
            let (Some(core), Some(args)) = (core, args) else {
                return Ok(());
            };
            let mut loaded = windows_core::BOOL::default();
            args.IsSuccess(&mut loaded)?;
            let mut status = COREWEBVIEW2_WEB_ERROR_STATUS_UNKNOWN;
            args.WebErrorStatus(&mut status)?;
            if !loaded.as_bool() && !certificate(status) {
                on_error_page(&core, on_completed.clone());
            }
            Ok(())
        }));
        let mut token = 0;
        let _ = core.add_NavigationCompleted(&handler, &mut token);
        // The window's first load starts before this is attached, and a refused connection fails
        // at once.
        on_error_page(&core, failed);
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
        let out_of_reach = [
            Error::new(IOErrorEnum::ConnectionRefused, ""),
            Error::new(IOErrorEnum::TimedOut, ""),
            Error::new(ResolverError::NotFound, ""),
        ];
        // A navigation stopped on purpose, by the gate or a newer one.
        let stopped = [
            Error::new(IOErrorEnum::Cancelled, ""),
            Error::new(NetworkError::Cancelled, ""),
            Error::new(PolicyError::FrameLoadInterruptedByPolicyChange, ""),
        ];
        for error in out_of_reach {
            assert!(unreachable(&error), "{error:?}");
        }
        for error in stopped {
            assert!(!unreachable(&error), "{error:?}");
        }
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn a_certificate_error_stays_for_the_person_to_decide() {
        for status in [
            COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_EXPIRED,
            COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_IS_INVALID,
        ] {
            assert!(certificate(status), "{status:?}");
        }
        for status in [
            COREWEBVIEW2_WEB_ERROR_STATUS_CANNOT_CONNECT,
            COREWEBVIEW2_WEB_ERROR_STATUS_HOST_NAME_NOT_RESOLVED,
            COREWEBVIEW2_WEB_ERROR_STATUS_UNEXPECTED_ERROR,
            COREWEBVIEW2_WEB_ERROR_STATUS_UNKNOWN,
        ] {
            assert!(!certificate(status), "{status:?}");
        }
    }
}
