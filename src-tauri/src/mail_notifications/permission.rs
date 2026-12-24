use serde::Serialize;
use tauri::AppHandle;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
#[allow(dead_code)] // Each OS can report a different subset.
pub(crate) enum Permission {
    NotDetermined,
    Denied,
    Allowed,
    Quiet,
    NoBanners,
    NoSound,
    Unknown,
    Unsupported,
}

#[cfg(target_os = "macos")]
async fn permission(_app: &AppHandle, request: bool) -> Permission {
    use std::ffi::c_void;
    use tokio::sync::oneshot;

    extern "C" {
        fn waft_notification_permission(request: i32, context: *mut c_void, complete: extern "C" fn(*mut c_void, i32));
    }
    extern "C" fn complete(context: *mut c_void, status: i32) {
        // The Objective-C bridge invokes this once, including on older macOS and on errors.
        let sender = unsafe { Box::from_raw(context.cast::<oneshot::Sender<Permission>>()) };
        let _ = sender.send(match status {
            1 => Permission::NotDetermined,
            2 => Permission::Denied,
            3 => Permission::Allowed,
            4 => Permission::Quiet,
            5 => Permission::NoBanners,
            6 => Permission::NoSound,
            _ => Permission::Unknown,
        });
    }

    let (sender, result) = oneshot::channel::<Permission>();
    unsafe { waft_notification_permission(i32::from(request), Box::into_raw(Box::new(sender)).cast(), complete) };
    result.await.unwrap_or(Permission::Unknown)
}

#[cfg(target_os = "windows")]
async fn permission(app: &AppHandle, _request: bool) -> Permission {
    use windows::UI::Notifications::NotificationSetting;
    let id = app.config().identifier.clone();
    let setting = tauri::async_runtime::spawn_blocking(move || super::windows_sender::setting(&id)).await;
    let Ok(setting) = setting else { return Permission::Unknown };
    match setting {
        Ok(NotificationSetting::Enabled) => Permission::Allowed,
        Ok(NotificationSetting::DisabledForApplication | NotificationSetting::DisabledForUser |
            NotificationSetting::DisabledByGroupPolicy | NotificationSetting::DisabledByManifest) => Permission::Denied,
        Err(error) => {
            tracing::debug!(%error, "Windows could not read the toast notification setting");
            Permission::Unknown
        }
        _ => Permission::Unknown,
    }
}

#[cfg(mobile)]
async fn permission(app: &AppHandle, request: bool) -> Permission {
    use tauri::plugin::PermissionState;
    use tauri_plugin_notification::NotificationExt;
    let notification = app.notification();
    let result = if request {
        notification.request_permission()
    } else {
        notification.permission_state()
    };
    match result {
        Ok(PermissionState::Granted) => Permission::Allowed,
        Ok(PermissionState::Denied) => Permission::Denied,
        Ok(_) => Permission::NotDetermined,
        Err(_) => Permission::Unknown,
    }
}

#[cfg(all(desktop, not(any(target_os = "macos", target_os = "windows"))))]
async fn permission(_app: &AppHandle, _request: bool) -> Permission {
    Permission::Unsupported
}

#[tauri::command]
pub(crate) async fn notification_permission(app: AppHandle) -> Permission {
    permission(&app, false).await
}

#[tauri::command]
pub(crate) async fn request_notification_permission(app: AppHandle) -> Permission {
    permission(&app, true).await
}

#[tauri::command]
pub(crate) fn open_notification_settings(_app: AppHandle) -> Result<(), String> {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        use tauri_plugin_opener::OpenerExt;
        #[cfg(target_os = "macos")]
        let url = if objc2::available!(macos = 13.0) {
            format!("x-apple.systempreferences:com.apple.Notifications-Settings.extension?id={}", _app.config().identifier)
        } else {
            "x-apple.systempreferences:com.apple.preference.notifications".to_owned()
        };
        #[cfg(target_os = "windows")]
        let url = "ms-settings:notifications";
        _app.opener().open_url(url, None::<&str>).map_err(|error| error.to_string())
    }
    #[cfg(target_os = "android")]
    return crate::android::call("notificationSettings", "", &[]).map(|_| ());
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "android")))]
    Err("System notification settings unavailable".into())
}
