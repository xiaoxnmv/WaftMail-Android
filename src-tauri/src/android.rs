//! Private Android services for Rust. No credential operation is exposed to the webview.
use jni::{
    objects::{JByteArray, JObject, JValue},
    JavaVM,
};

/// Tao installs a global Application reference before starting the Tauri runtime.
/// Calls originate on Rust worker threads, including during background sync.
pub(crate) fn call(method: &str, key: &str, value: &[u8]) -> Result<Option<Vec<u8>>, String> {
    let context = ndk_context::android_context();
    const ERROR: &str = "Android 系统服务不可用，请稍后重试";
    // SAFETY: ndk-context points to the process JVM and a global reference held by Tao
    // for the full process lifetime. Neither reference is freed by this function.
    let vm = unsafe { JavaVM::from_raw(context.vm().cast()) }.map_err(|_| ERROR)?;
    let application = unsafe { JObject::from_raw(context.context().cast()) };
    let mut env = vm.attach_current_thread().map_err(|_| ERROR)?;
    let result: jni::errors::Result<Option<Vec<u8>>> = env.with_local_frame(8, |env| {
        let id = env.new_string(key)?;
        let data = env.byte_array_from_slice(value)?;
        let reply = env
            .call_method(
                &application,
                method,
                "(Ljava/lang/String;[B)[B",
                &[JValue::Object(&id), JValue::Object(&data)],
            )?
            .l()?;
        if reply.is_null() {
            Ok(None)
        } else {
            env.convert_byte_array(JByteArray::from(reply)).map(Some)
        }
    });
    if result.is_err() {
        // Never leave a pending Java exception on a pooled thread or log secret material.
        let _ = env.exception_clear();
    }
    result.map_err(|_| ERROR.to_owned())
}

pub(crate) fn export_dir(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    use tauri::Manager;
    app.path()
        .app_cache_dir()
        .map(|dir| {
            dir.join("waft-export")
                .join(uuid::Uuid::new_v4().to_string())
        })
        .map_err(|e| e.to_string())
}

pub(crate) fn save_export(path: &std::path::Path) -> Result<crate::commands::SavedFile, String> {
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or("无效的文件名")?;
    let result = call("saveExport", name, path.to_string_lossy().as_bytes());
    let _ = std::fs::remove_file(path);
    if let Some(parent) = path.parent() {
        let _ = std::fs::remove_dir(parent);
    }
    let uri = result?.ok_or("已取消保存")?;
    Ok(crate::commands::SavedFile {
        name: name.to_owned(),
        path: String::from_utf8(uri).map_err(|_| "无法读取保存位置")?,
    })
}

#[tauri::command]
pub(crate) async fn print_mail(html: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || call("printMail", "", html.as_bytes()).map(|_| ()))
        .await
        .map_err(|_| "Android 系统服务不可用，请稍后重试".to_owned())?
}

#[tauri::command(async)]
pub(crate) fn open_downloads() -> Result<(), String> {
    call("openDownloads", "", &[]).map(|_| ())
}

#[tauri::command(async)]
pub(crate) fn take_notification_target() -> Result<Option<String>, String> {
    call("takeNotification", "", &[])?
        .map(|bytes| String::from_utf8(bytes).map_err(|_| "无效的通知目标".to_owned()))
        .transpose()
}

/// null = local-only build, empty = FCM available but disabled, otherwise the paired origin.
/// The pairing key and device registration never cross back into the webview.
#[tauri::command(async)]
pub(crate) fn android_push_status() -> Result<Option<String>, String> {
    call("pushStatus", "", &[])?
        .map(|bytes| String::from_utf8(bytes).map_err(|_| "无效的推送地址".to_owned()))
        .transpose()
}

#[tauri::command]
pub(crate) async fn pair_android_push(origin: String, key: String) -> Result<(), String> {
    let key = zeroize::Zeroizing::new(key);
    tauri::async_runtime::spawn_blocking(move || {
        call("pairPush", &origin, key.as_bytes()).map(|_| ())
    })
    .await
    .map_err(|_| "推送配对失败".to_owned())?
}

#[tauri::command]
pub(crate) async fn disconnect_android_push() -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(|| {
        call("disconnectPush", "", &[]).map(|result| result.is_some())
    })
    .await
    .map_err(|_| "无法解除配对".to_owned())?
}
