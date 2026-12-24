use crate::db::Database;
use tauri::AppHandle;
#[cfg(desktop)]
use tauri::Manager;
pub(crate) mod permission;
#[cfg(target_os = "windows")]
pub(crate) mod windows_sender;
#[cfg(not(any(target_os = "windows", target_os = "android")))]
use tauri_plugin_notification::NotificationExt;

/// An OS notification can show on the lock screen. Keep it free of mail and account details.
fn message(language: &str) -> &'static str {
    match language {
        "en" => "You have new mail.",
        "zh-Hant" => "你有新郵件。",
        "ja" => "新着メールがあります。",
        "fr" => "Vous avez du nouveau courrier.",
        "es" => "Tienes correo nuevo.",
        _ => "你有新邮件。",
    }
}

/// A background Firebase service may start without the Rust runtime. Mirror only the
/// notification preference and localized, generic body. No account data is shared.
#[cfg(target_os = "android")]
pub(crate) fn configure_android(settings: &crate::models::AppSettings) {
    let enabled = if settings.new_mail_notifications { "1" } else { "0" };
    if crate::android::call("configureNotifications", enabled, message(&settings.language).as_bytes()).is_err() {
        tracing::warn!("could not update Android notification preferences");
    }
}

/// Whether the reader is looking at a Waft window, where new mail already shows.
pub(crate) fn in_use(_app: &AppHandle) -> bool {
    #[cfg(target_os = "android")]
    return crate::android::call("isForeground", "", &[]).ok().flatten().is_some();
    #[cfg(target_os = "ios")]
    return false;
    #[cfg(desktop)]
    _app.webview_windows().values().any(|window| {
        window.is_focused().unwrap_or(false)
            && window.is_visible().unwrap_or(true)
            && !window.is_minimized().unwrap_or(false)
    })
}

#[cfg(target_os = "android")]
pub(crate) fn announce_scheduled(db: &Database) {
    let pending = db.take_new_inbox();
    if pending.count == 0 { return; }
    let Ok(settings) = db.get_settings() else { return };
    if !settings.new_mail_notifications { return; }
    let target = db.new_inbox_letter(&pending).ok().flatten().map(|m| m.thread_id).unwrap_or_default();
    let _ = crate::android::call("showNewMail", &target, message(&settings.language).as_bytes());
}

/// Returns whether this sync round has handed off its notification to the platform.
pub(crate) fn announce(app: &AppHandle, db: &Database) -> bool {
    let pending = db.take_new_inbox();
    if pending.count == 0 {
        return false;
    }
    let Ok(settings) = db.get_settings() else {
        return false;
    };
    if !settings.new_mail_notifications || in_use(app) {
        return false;
    }
    let body = message(&settings.language);
    #[cfg(target_os = "macos")]
    if !tauri::is_dev() {
        return macos::show(app, body);
    }

    #[cfg(target_os = "android")]
    let thread = db.new_inbox_letter(&pending).ok().flatten().map(|m| m.thread_id).unwrap_or_default();
    #[cfg(not(target_os = "android"))]
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "android")]
        let result = crate::android::call("showNewMail", &thread, body.as_bytes()).map(|_| ());
        #[cfg(target_os = "windows")]
        let result = notify_rust::Notification::new()
            .app_id(&app.config().identifier).summary("Waft").body(body).sound_name("Default")
            .show().map(|_| ());
        #[cfg(not(any(target_os = "windows", target_os = "android")))]
        let result = {
            let notification = app.notification().builder().title("Waft").body(body);
            #[cfg(target_os = "macos")]
            let notification = notification.sound("NSUserNotificationDefaultSoundName");
            notification.show()
        };
        match result {
            Ok(()) => tracing::debug!("new-mail notification requested"),
            Err(error) => tracing::warn!(%error, "could not show new-mail notification"),
        }
    });
    true
}

// Keep the native API available on the same versions of macOS as the app bundle.
#[cfg(target_os = "macos")]
#[allow(deprecated)]
mod macos {
    use objc2::rc::Retained;
    use objc2::runtime::ProtocolObject;
    use objc2::{define_class, msg_send, AnyThread};
    use objc2_foundation::{
        NSObject, NSObjectProtocol, NSString, NSUserNotification, NSUserNotificationCenter,
        NSUserNotificationCenterDelegate, NSUserNotificationDefaultSoundName,
    };
    use tauri::AppHandle;

    define_class!(
        #[unsafe(super(NSObject))]
        struct WaftMailNotificationDelegate;

        unsafe impl NSObjectProtocol for WaftMailNotificationDelegate {}

        unsafe impl NSUserNotificationCenterDelegate for WaftMailNotificationDelegate {
            #[unsafe(method(userNotificationCenter:shouldPresentNotification:))]
            fn should_present(
                &self,
                _center: &NSUserNotificationCenter,
                _notification: &NSUserNotification,
            ) -> bool {
                // Minimizing the last window can leave Waft as macOS's active app.
                // The caller has already checked that no Waft window is in use.
                true
            }
        }
    );

    thread_local! {
        static DELEGATE: Retained<WaftMailNotificationDelegate> =
            unsafe { msg_send![WaftMailNotificationDelegate::alloc(), init] };
    }

    fn notification(body: &str) -> Retained<NSUserNotification> {
        let notification = NSUserNotification::new();
        notification.setTitle(Some(&NSString::from_str("Waft")));
        notification.setInformativeText(Some(&NSString::from_str(body)));
        notification.setHasActionButton(false);
        notification.setSoundName(Some(unsafe { NSUserNotificationDefaultSoundName }));
        notification
    }

    extern "C" fn delivered(error: *const std::ffi::c_char) {
        if error.is_null() {
            tracing::debug!("desktop new-mail notification requested");
        } else {
            let error = unsafe { std::ffi::CStr::from_ptr(error) }.to_string_lossy();
            tracing::warn!(%error, "could not show desktop new-mail notification");
        }
    }

    pub(super) fn show(app: &AppHandle, body: &'static str) -> bool {
        if let Err(error) = app.run_on_main_thread(move || {
            if objc2::available!(macos = 10.14) {
                extern "C" {
                    fn waft_deliver_notification(body: *const std::ffi::c_char, complete: extern "C" fn(*const std::ffi::c_char));
                }
                let body = std::ffi::CString::new(body).expect("localized notification text has no NUL");
                unsafe { waft_deliver_notification(body.as_ptr(), delivered) };
                return;
            }
            let center = NSUserNotificationCenter::defaultUserNotificationCenter();
            DELEGATE.with(|delegate| {
                // The delegate is unretained by the center. Keep it on the main thread.
                unsafe { center.setDelegate(Some(ProtocolObject::from_ref(&**delegate))) };
            });
            center.deliverNotification(&notification(body));
            tracing::debug!("desktop new-mail notification requested");
        }) {
            tracing::warn!(%error, "could not schedule desktop new-mail notification");
            return false;
        }
        true
    }

    #[cfg(test)]
    #[test]
    fn new_mail_uses_the_macos_default_sound() {
        let notification = notification(super::message("en"));
        assert_eq!(
            notification.soundName().as_deref(),
            Some(unsafe { NSUserNotificationDefaultSoundName })
        );
    }
}
