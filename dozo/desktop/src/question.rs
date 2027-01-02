//! The system's question before something is granted or deleted. The refusal comes first and is
//! the default button: Enter, Escape and closing the question all refuse, and only picking the
//! other button agrees. The dialog plugin has no way to say which button is the default, and makes
//! it the one that agrees.

use tauri::{AppHandle, WebviewWindow};

pub struct Question {
    pub title: String,
    pub message: String,
    pub refuse: String,
    pub agree: String,
}

/// Asks over `parent`: true only when the person picks `agree`.
#[cfg(target_os = "linux")]
pub async fn ask(app: &AppHandle, parent: Option<WebviewWindow>, question: Question) -> bool {
    use gtk::prelude::*;
    let (sender, answer) = tokio::sync::oneshot::channel();
    let shown = app.run_on_main_thread(move || {
        let parent = parent.and_then(|window| window.gtk_window().ok());
        // Laid out as the dialog plugin lays out its own.
        let dialog = gtk::MessageDialog::new(
            parent.as_ref(),
            gtk::DialogFlags::MODAL | gtk::DialogFlags::DESTROY_WITH_PARENT,
            gtk::MessageType::Warning,
            gtk::ButtonsType::None,
            &question.title,
        );
        dialog.set_title(&question.title);
        dialog.set_secondary_text(Some(&question.message));
        let refuse = dialog.add_button(&question.refuse, gtk::ResponseType::Cancel);
        let agree = dialog.add_button(&question.agree, gtk::ResponseType::Accept);
        agree.style_context().add_class("destructive-action");
        dialog.set_default_response(gtk::ResponseType::Cancel);
        let sender = std::sync::Mutex::new(Some(sender));
        dialog.connect_response(move |dialog, response| {
            if let Some(sender) = sender.lock().unwrap().take() {
                let _ = sender.send(response == gtk::ResponseType::Accept);
            }
            // Ours alone, and not used again. (`close` would answer again, without end.)
            unsafe { dialog.destroy() };
        });
        dialog.show_all();
        refuse.grab_focus();
    });
    shown.is_ok() && answer.await.unwrap_or(false)
}

/// Asks over `parent`: true only when the person picks `agree`. The first button is the default
/// one (Windows' task dialog, macOS' alert).
#[cfg(not(target_os = "linux"))]
pub async fn ask(app: &AppHandle, parent: Option<WebviewWindow>, question: Question) -> bool {
    let (sender, answer) = tokio::sync::oneshot::channel();
    let agree = question.agree.clone();
    // Made on the main thread, as the dialog plugin makes its own.
    let shown = app.run_on_main_thread(move || {
        let mut dialog = rfd::AsyncMessageDialog::new()
            .set_level(rfd::MessageLevel::Warning)
            .set_title(question.title)
            .set_description(question.message)
            .set_buttons(rfd::MessageButtons::OkCancelCustom(
                question.refuse,
                question.agree,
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
    matches!(dialog.await, rfd::MessageDialogResult::Custom(chosen) if chosen == agree)
}
