//! Private Android services for Rust. No credential operation is exposed to the webview.
use jni::{
    objects::{JByteArray, JObject, JValue},
    JavaVM,
};

/// Tao installs a global Application reference before starting the Tauri runtime.
/// Calls originate on Rust worker threads, including during background sync.
pub(crate) fn call(method: &str, key: &str, value: &[u8]) -> Result<Option<Vec<u8>>, String> {
    // A JobService may be the first component started in a fresh process.
    if let Some((vm, app)) = WORKER_CONTEXT.get() {
        return invoke(vm, app.as_obj(), method, key, value);
    }
    let context = ndk_context::android_context();
    const ERROR: &str = "Android 系统服务不可用，请稍后重试";
    // SAFETY: ndk-context points to the process JVM and a global reference held by Tao
    // for the full process lifetime. Neither reference is freed by this function.
    let vm = unsafe { JavaVM::from_raw(context.vm().cast()) }.map_err(|_| ERROR)?;
    let application = unsafe { JObject::from_raw(context.context().cast()) };
    invoke(&vm, &application, method, key, value)
}

fn invoke(vm: &JavaVM, application: &JObject<'_>, method: &str, key: &str, value: &[u8]) -> Result<Option<Vec<u8>>, String> {
    const ERROR: &str = "Android 系统服务不可用，请稍后重试";
    let mut env = vm.attach_current_thread().map_err(|_| ERROR)?;
    let result: jni::errors::Result<Option<Vec<u8>>> = env.with_local_frame(8, |env| {
        let id = env.new_string(key)?;
        let data = env.byte_array_from_slice(value)?;
        let reply = env
            .call_method(
                application,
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

static WORKER_CONTEXT: std::sync::OnceLock<(JavaVM, jni::objects::GlobalRef)> = std::sync::OnceLock::new();

// A cold job and an activity launched while it runs must share the same SQLite writer.
pub(crate) fn open_mailbox(path: &std::path::Path) -> Result<crate::db::Database, String> {
    static DATABASE: std::sync::Mutex<Option<crate::db::Database>> = std::sync::Mutex::new(None);
    let mut slot = DATABASE.lock().map_err(|e| e.to_string())?;
    if let Some(db) = slot.as_ref() { return Ok(db.clone()); }
    let db = crate::db::Database::open(path)?;
    crate::net_proxy::apply(&db.get_settings()?);
    *slot = Some(db.clone());
    Ok(db)
}

pub(crate) fn allowed(mode: &str, id: &str) -> bool {
    call("syncAllowed", mode, id.as_bytes()).ok().flatten().is_some()
}

#[tauri::command(async)]
pub(crate) fn android_sync_settings(action: String, options: Option<serde_json::Value>) -> Result<serde_json::Value, String> {
    if !matches!(action.as_str(), "read" | "save" | "retry" | "battery" | "test" | "startLive" | "stopLive") {
        return Err("无效的同步设置".into());
    }
    let data = if action == "test" { "✓".to_owned() } else { options.unwrap_or_default().to_string() };
    let bytes = call("syncSettings", &action, data.as_bytes())?
        .ok_or("无法读取同步设置")?;
    let mut status: serde_json::Value = serde_json::from_slice(&bytes).map_err(|_| "无法读取同步设置".to_owned())?;
    status["listening"] = serde_json::json!(crate::mail::watch::listening());
    Ok(status)
}

fn worker_directory(
    mut env: jni::JNIEnv, app: JObject, directory: jni::objects::JString,
) -> Result<std::path::PathBuf, String> {
    if WORKER_CONTEXT.get().is_none() {
        let vm = env.get_java_vm().map_err(|e| e.to_string())?;
        let global = env.new_global_ref(app).map_err(|e| e.to_string())?;
        let _ = WORKER_CONTEXT.set((vm, global));
    }
    let data: String = env.get_string(&directory).map_err(|e| e.to_string())?.into();
    Ok(data.into())
}

// The full Tauri client already runs a watcher per eligible account. At boot or
// sticky restart there is no Activity. Transfer ownership as soon as the regular
// background loop starts so that neither extra connections nor polling are needed.
static CLIENT: std::sync::LazyLock<tokio::sync::watch::Sender<bool>> =
    std::sync::LazyLock::new(|| tokio::sync::watch::channel(false).0);

pub(crate) fn client_listening() {
    CLIENT.send_replace(true);
}

#[no_mangle]
pub extern "system" fn Java_app_waftmail_android_WaftApplication_mailNetworkChanged(
    _env: jni::JNIEnv, _app: JObject,
) {
    crate::net_proxy::network_changed();
}

#[no_mangle]
pub extern "system" fn Java_app_waftmail_android_WaftApplication_listenForMail(
    env: jni::JNIEnv, app: JObject, directory: jni::objects::JString,
) -> jni::sys::jboolean {
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| -> Result<(), String> {
        let mut client = CLIENT.subscribe();
        if *client.borrow_and_update() { return Ok(()); }
        let path = worker_directory(env, app, directory)?.join("waftmail.sqlite");
        if !path.is_file() { return Err("未找到本地邮箱".into()); }
        let _ = rustls::crypto::ring::default_provider().install_default();
        let db = open_mailbox(&path)?;
        let ids = db.sync_account_ids()?;
        tauri::async_runtime::block_on(async {
            let listeners = ids.iter().map(|id| listen_until_client_starts(&db, id));
            tokio::select! {
                _ = client.changed() => {}
                _ = futures::future::join_all(listeners) => {}
                _ = async {
                    while allowed("listenerRunning", "") {
                        tokio::time::sleep(std::time::Duration::from_secs(3)).await;
                    }
                } => {}
            }
        });
        Ok(())
    }));
    matches!(result, Ok(Ok(()))) as jni::sys::jboolean
}

async fn listen_until_client_starts(db: &crate::db::Database, id: &str) {
    let tick = std::time::Duration::from_secs(5);
    loop {
        if !allowed("listener", id) {
            tokio::time::sleep(tick).await;
            continue;
        }
        let wake = tokio::sync::Notify::new();
        let watch = crate::mail::watch::watch_events(db, id, &wake, || {
            let _ = call("syncSettings", "retry", &[]);
        });
        tokio::pin!(watch);
        loop {
            tokio::select! {
                _ = &mut watch => return, // unsupported or requires reauthentication
                _ = wake.notified() => { let _ = call("inboxSignal", id, &[]); }
                _ = tokio::time::sleep(tick) => {
                    if !allowed("listener", id) { break; }
                }
            }
        }
    }
}

// Called only by the app's private JobService, never by web content. No window, tray,
// draft recovery or send queue is started here.
#[no_mangle]
pub extern "system" fn Java_app_waftmail_android_WaftApplication_receiveScheduled(
    env: jni::JNIEnv, app: JObject, directory: jni::objects::JString,
) -> jni::sys::jint {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| -> Result<i32, String> {
        let dir = worker_directory(env, app, directory)?;
        let path = dir.join("waftmail.sqlite");
        if !path.is_file() { return Ok(0); }
        let _ = rustls::crypto::ring::default_provider().install_default();
        let db = open_mailbox(&path)?;
        db.migrate_security_rules_v2_once()?;
        db.ensure_security_ruleset(crate::security::SECURITY_RULESET_VERSION)?;
        let attachments = dir.join("attachments");
        let ids = db.sync_account_ids()?;
        tauri::async_runtime::block_on(async {
            use futures::{stream, StreamExt};
            let jobs = stream::iter(ids.iter().filter(|id| allowed("scheduled", id)))
                .map(|id| crate::mail::sync::scheduled_receive(&db, id, &attachments))
                .buffer_unordered(3);
            tokio::pin!(jobs);
            let mut result = 0;
            let timeout = tokio::time::sleep(std::time::Duration::from_secs(240));
            tokio::pin!(timeout);
            loop {
                tokio::select! {
                    _ = &mut timeout => return Ok(-1),
                    _ = tokio::time::sleep(std::time::Duration::from_secs(2)) => {
                        if !allowed("scheduled", "") { return Ok(-1); }
                    }
                    item = jobs.next() => match item {
                        Some(Ok(_)) if result >= 0 => result += 1,
                        Some(Err(_)) => result = -1,
                        None => return Ok(result),
                        _ => {}
                    }
                }
            }
        })
    })).ok().and_then(Result::ok).unwrap_or(-1)
}
