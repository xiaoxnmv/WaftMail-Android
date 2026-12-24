//! Default mail application (`mailto:` URL scheme) query, registration, and settings entry point.
//!
//! - **Windows 10/11**: follows the standard Default Apps registration flow (matching Chrome,
//!   Thunderbird, VS Code, and `native/scripts/package/nsis/installer.nsi`). Never writes or
//!   forges `UserChoice` hash-protected values.
//!   - Query reads `HKCU\Software\Microsoft\Windows\Shell\Associations\UrlAssociations\mailto\UserChoice\ProgId`.
//!   - Register writes `HKCU\Software\Classes\{identifier}.mailto`, `Capabilities\URLAssociations\mailto`,
//!     and `RegisteredApplications`, notifies the shell via `SHChangeNotify(SHCNE_ASSOCCHANGED, ...)`,
//!     then opens `ms-settings:defaultapps?registeredAppUser=<ProductName>` (falling back to
//!     `ms-settings:defaultapps`).
//!   - Unregister removes only the HKCU entries Waft created and notifies the shell.
//! - **macOS**: uses LaunchServices (`LSCopyDefaultHandlerForURLScheme` /
//!   `LSSetDefaultHandlerForURLScheme`) in `CoreServices` (available since macOS 10.4).
//! - **Linux**: delegates to `xdg-mime query default` / `xdg-mime default` for
//!   `x-scheme-handler/mailto`.

use std::path::{Path, PathBuf};

use gpui::{App, AppContext};

use super::{send, System, SystemEvent};

pub const WINDOWS_USER_CHOICE_KEY: &str =
    r"Software\Microsoft\Windows\Shell\Associations\UrlAssociations\mailto\UserChoice";
pub const WINDOWS_REGISTERED_APPS_KEY: &str = r"Software\RegisteredApplications";
pub const WINDOWS_SETTINGS_FALLBACK_URI: &str = "ms-settings:defaultapps";

/// Whether Waft is currently the system default `mailto:` handler.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DefaultMailStatus {
    Default,
    NotDefault,
    Unknown,
    Unsupported,
}

impl DefaultMailStatus {
    /// Simplified Chinese source text for the status (translated via `Lang::t`).
    pub fn label(self) -> &'static str {
        match self {
            DefaultMailStatus::Default => "已设为默认",
            DefaultMailStatus::NotDefault => "未设为默认",
            DefaultMailStatus::Unknown => "无法读取默认邮件应用状态",
            DefaultMailStatus::Unsupported => "当前环境不支持设置默认邮件应用",
        }
    }
}

/// Snapshot of the default mail status and whether this app owns an HKCU registration (Windows).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DefaultMailState {
    pub status: DefaultMailStatus,
    pub registered: bool,
}

/// Outcome of asking to set Waft as the default mail application.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EnableOutcome {
    /// The platform updated the default handler directly (macOS / Linux).
    Updated(DefaultMailState),
    /// Windows HKCU registration was refreshed and Default Apps settings was opened.
    OpenedSystemSettings(DefaultMailState),
}

/// Outcome of asking to remove Waft's `mailto:` registration.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DisableOutcome {
    /// HKCU registration was removed and Waft is not the current default.
    Unregistered(DefaultMailState),
    /// HKCU registration was removed, but Windows still routes `mailto:` to Waft via `UserChoice`.
    UnregisteredNeedsSystemSwitch(DefaultMailState),
    /// The platform does not allow unsetting the default `mailto:` handler directly.
    NeedsSystemSwitch,
}

/// Identity and launch details for registering this running executable as a `mailto:` handler.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Target {
    pub identifier: String,
    pub product_name: String,
    pub exe: PathBuf,
    /// Present only when running with a non-default `--data-dir` (matches `autostart.rs` / `identity.rs`).
    pub data_dir: Option<PathBuf>,
}

impl Target {
    /// Builds the target for this process, keeping `--data-dir` only when it differs from the
    /// build's default data directory.
    pub fn for_run(data_dir: Option<&Path>) -> Option<Self> {
        let exe = std::env::current_exe().ok()?;
        let data_dir = data_dir
            .filter(|dir| !crate::identity::is_default_data_dir(dir))
            .map(Path::to_path_buf);
        Some(Self {
            identifier: crate::identity::IDENTIFIER.to_owned(),
            product_name: crate::identity::PRODUCT_NAME.to_owned(),
            exe,
            data_dir,
        })
    }
}

/// Windows HKCU registry entries matching `native/scripts/package/nsis/installer.nsi`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WindowsRegistration {
    pub prog_id: String,
    pub prog_id_key: String,
    pub default_icon_key: String,
    pub default_icon_value: String,
    pub command_key: String,
    pub command_value: String,
    pub manufacturer_key: String,
    pub product_key: String,
    pub capabilities_key: String,
    pub url_associations_key: String,
    pub product_name: String,
    pub registered_apps_key: String,
}

/// Matches `@tauri-apps/cli` NSIS default manufacturer derivation when `bundle.publisher` is unset:
/// the second dot-separated component of the bundle identifier (`app.waftmail.desktop` -> `waftmail`,
/// `app.waft.native` -> `waft`).
pub fn manufacturer(identifier: &str) -> &str {
    identifier.split('.').nth(1).filter(|s| !s.is_empty()).unwrap_or(identifier)
}

/// ProgId registered for `mailto:` handling: `{bundle_id}.mailto`.
pub fn prog_id(identifier: &str) -> String {
    format!("{identifier}.mailto")
}

/// Quotes a Windows path/argument according to `CommandLineToArgvW` rules.
pub fn quote_windows_arg(value: &str) -> String {
    let mut out = String::with_capacity(value.len() + 2);
    out.push('"');
    let mut backslashes = 0usize;
    for ch in value.chars() {
        if ch == '\\' {
            backslashes += 1;
        } else if ch == '"' {
            out.extend(std::iter::repeat_n('\\', backslashes * 2 + 1));
            out.push('"');
            backslashes = 0;
        } else {
            out.extend(std::iter::repeat_n('\\', backslashes));
            out.push(ch);
            backslashes = 0;
        }
    }
    out.extend(std::iter::repeat_n('\\', backslashes * 2));
    out.push('"');
    out
}

/// Builds the Windows `DefaultIcon` registry value: `"<exe>",0`.
pub fn windows_default_icon(exe: &Path) -> String {
    format!("{},0", quote_windows_arg(&exe.to_string_lossy()))
}

/// Builds the Windows `shell\open\command` value:
/// - `"<exe>" "%1"` when no custom `--data-dir` is needed
/// - `"<exe>" --data-dir "<dir>" "%1"` when running with a non-default `--data-dir`
pub fn windows_mailto_command(exe: &Path, data_dir: Option<&Path>) -> String {
    let exe_arg = quote_windows_arg(&exe.to_string_lossy());
    match data_dir {
        Some(dir) => format!(r#"{exe_arg} --data-dir {} "%1""#, quote_windows_arg(&dir.to_string_lossy())),
        None => format!(r#"{exe_arg} "%1""#),
    }
}

/// Builds the complete HKCU registration plan for `target`.
pub fn windows_registration(target: &Target) -> WindowsRegistration {
    let prog = prog_id(&target.identifier);
    let prog_id_key = format!(r"Software\Classes\{prog}");
    let default_icon_key = format!(r"{prog_id_key}\DefaultIcon");
    let command_key = format!(r"{prog_id_key}\shell\open\command");
    let manu = manufacturer(&target.identifier);
    let manufacturer_key = format!(r"Software\{manu}");
    let product_key = format!(r"{manufacturer_key}\{}", target.product_name);
    let capabilities_key = format!(r"{product_key}\Capabilities");
    let url_associations_key = format!(r"{capabilities_key}\URLAssociations");
    WindowsRegistration {
        prog_id: prog,
        prog_id_key,
        default_icon_key,
        default_icon_value: windows_default_icon(&target.exe),
        command_key,
        command_value: windows_mailto_command(&target.exe, target.data_dir.as_deref()),
        manufacturer_key,
        product_key,
        capabilities_key,
        url_associations_key,
        product_name: target.product_name.clone(),
        registered_apps_key: WINDOWS_REGISTERED_APPS_KEY.to_owned(),
    }
}

/// Percent-encodes a URI query component (RFC 3986 unreserved bytes left as-is).
pub fn percent_encode_uri_component(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(byte as char);
        } else {
            use std::fmt::Write as _;
            let _ = write!(out, "%{byte:02X}");
        }
    }
    out
}

/// Windows 10/11 deep-link URI to this app's Default Apps settings page.
pub fn windows_settings_uri(product_name: &str) -> String {
    format!("ms-settings:defaultapps?registeredAppUser={}", percent_encode_uri_component(product_name))
}

/// Evaluates whether a Windows `UserChoice\ProgId` value matches our ProgId.
pub fn status_from_windows_prog_id(prog_id: Option<&str>, expected_prog_id: &str) -> DefaultMailStatus {
    match prog_id.map(str::trim).filter(|s| !s.is_empty()) {
        Some(actual) if actual.eq_ignore_ascii_case(expected_prog_id.trim()) => DefaultMailStatus::Default,
        _ => DefaultMailStatus::NotDefault,
    }
}

/// Evaluates whether a macOS LaunchServices handler bundle ID matches our bundle ID.
pub fn status_from_macos_handler(handler: Option<&str>, target_bundle_id: &str) -> DefaultMailStatus {
    let target = target_bundle_id.trim();
    if target.is_empty() {
        return DefaultMailStatus::Unsupported;
    }
    match handler.map(str::trim).filter(|s| !s.is_empty()) {
        Some(actual) if actual.eq_ignore_ascii_case(target) => DefaultMailStatus::Default,
        _ => DefaultMailStatus::NotDefault,
    }
}

/// Linux `.desktop` file ID produced by `native/scripts/package/package.sh`.
pub fn linux_desktop_id(product_name: &str) -> String {
    format!("{product_name}.desktop")
}

/// Parses `xdg-mime query default x-scheme-handler/mailto` stdout.
pub fn status_from_xdg_mime_output(stdout: &str, desktop_id: &str) -> DefaultMailStatus {
    let actual = stdout.trim();
    if !actual.is_empty() && actual == desktop_id.trim() {
        DefaultMailStatus::Default
    } else {
        DefaultMailStatus::NotDefault
    }
}

/// Queries the current platform's default `mailto:` state (safe to run off the UI thread).
pub fn query_state(target: Option<&Target>) -> DefaultMailState {
    #[cfg(target_os = "windows")]
    {
        return windows_query(target);
    }
    #[cfg(target_os = "macos")]
    {
        let _ = target;
        return DefaultMailState { status: macos_query(), registered: false };
    }
    #[cfg(target_os = "linux")]
    {
        let Some(target) = target else {
            return DefaultMailState { status: DefaultMailStatus::Unsupported, registered: false };
        };
        return DefaultMailState { status: linux_query(&linux_desktop_id(&target.product_name)), registered: false };
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    {
        let _ = target;
        DefaultMailState { status: DefaultMailStatus::Unsupported, registered: false }
    }
}

/// Registers and/or sets Waft as the default `mailto:` handler for the current OS.
pub fn enable(target: &Target) -> Result<EnableOutcome, String> {
    #[cfg(target_os = "windows")]
    {
        let reg = windows_registration(target);
        windows_register(&reg)?;
        let state = windows_query(Some(target));
        if state.status == DefaultMailStatus::Default {
            return Ok(EnableOutcome::Updated(state));
        }
        windows_open_default_apps(&target.product_name)?;
        return Ok(EnableOutcome::OpenedSystemSettings(state));
    }
    #[cfg(target_os = "macos")]
    {
        let _ = target;
        macos_set_default()?;
        let state = DefaultMailState { status: macos_query(), registered: false };
        return Ok(EnableOutcome::Updated(state));
    }
    #[cfg(target_os = "linux")]
    {
        let desktop_id = linux_desktop_id(&target.product_name);
        linux_set_default(&desktop_id)?;
        let state = DefaultMailState { status: linux_query(&desktop_id), registered: false };
        return Ok(EnableOutcome::Updated(state));
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    {
        let _ = target;
        Err("Default mail app settings are unavailable on this platform".to_owned())
    }
}

/// Removes Waft's user-scoped `mailto:` registration (Windows HKCU).
pub fn disable(target: &Target) -> Result<DisableOutcome, String> {
    #[cfg(target_os = "windows")]
    {
        let reg = windows_registration(target);
        windows_unregister(&reg)?;
        let state = windows_query(Some(target));
        let choice = read_hkcu_string(WINDOWS_USER_CHOICE_KEY, "ProgId").ok().flatten();
        return if status_from_windows_prog_id(choice.as_deref(), &reg.prog_id) == DefaultMailStatus::Default {
            Ok(DisableOutcome::UnregisteredNeedsSystemSwitch(state))
        } else {
            Ok(DisableOutcome::Unregistered(state))
        };
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = target;
        Ok(DisableOutcome::NeedsSystemSwitch)
    }
}

/// Opens the system Default Apps settings page (Windows).
/// When `target` is `Some`, deep-links to this app's page first and falls back to the general
/// Default Apps page; when `None`, opens the general Default Apps page directly.
pub fn open_settings(target: Option<&Target>) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        return match target {
            Some(target) => windows_open_default_apps(&target.product_name),
            None => shell_open_uri(WINDOWS_SETTINGS_FALLBACK_URI),
        };
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = target;
        Err("System default apps settings are unavailable on this platform".to_owned())
    }
}

/// Refreshes default mail state in the background and notifies the main window when it changes.
pub fn refresh(cx: &mut App) {
    let Some(target) = cx.try_global::<System>().and_then(|s| s.default_mail_target.clone()) else { return };
    cx.background_spawn(async move {
        let state = query_state(Some(&target));
        send(SystemEvent::DefaultMailState(state));
    })
    .detach();
}

/// Applies a freshly read state and repaints the main window if it changed.
pub fn set_state(state: DefaultMailState, cx: &mut App) {
    crate::app::settings::default_mail_row::state_refreshed(state, cx);
    if let Some(system) = super::system_mut(cx) {
        if system.default_mail == Some(state) {
            return;
        }
        system.default_mail = Some(state);
    } else {
        return;
    }
    if let Some(main) = super::main_window(cx) {
        let _ = main.handle.update(cx, |_, _, cx| cx.notify());
    }
}

// ---- Windows implementation ----------------------------------------------------------------

#[cfg(target_os = "windows")]
const ERROR_FILE_NOT_FOUND_HRESULT: i32 = 0x8007_0002_u32 as i32;
#[cfg(target_os = "windows")]
const ERROR_PATH_NOT_FOUND_HRESULT: i32 = 0x8007_0003_u32 as i32;

#[cfg(target_os = "windows")]
fn is_not_found(err: &windows::core::Error) -> bool {
    let code = err.code().0;
    code == ERROR_FILE_NOT_FOUND_HRESULT || code == ERROR_PATH_NOT_FOUND_HRESULT
}

#[cfg(target_os = "windows")]
fn read_hkcu_string(path: &str, name: &str) -> Result<Option<String>, windows::core::Error> {
    let key = match windows_registry::CURRENT_USER.open(path) {
        Ok(key) => key,
        Err(err) if is_not_found(&err) => return Ok(None),
        Err(err) => return Err(err),
    };
    match key.get_string(name) {
        Ok(value) => Ok(Some(value)),
        Err(err) if is_not_found(&err) => Ok(None),
        Err(err) => Err(err),
    }
}

#[cfg(target_os = "windows")]
fn windows_registered(reg: &WindowsRegistration) -> bool {
    let app_registered = read_hkcu_string(&reg.registered_apps_key, &reg.product_name)
        .ok()
        .flatten()
        .is_some_and(|value| value.trim().eq_ignore_ascii_case(&reg.capabilities_key));
    if app_registered {
        return true;
    }
    windows_registry::CURRENT_USER.open(&reg.prog_id_key).is_ok()
}

// A previous installation or a dev run can own the same ProgID but still open
// another executable or profile. Let "Set default" repair that registration.
fn windows_handler_status(prog: Option<&str>, command: Option<&str>, reg: &WindowsRegistration) -> DefaultMailStatus {
    if !command.is_some_and(|cmd| cmd.trim().eq_ignore_ascii_case(&reg.command_value)) {
        return DefaultMailStatus::NotDefault;
    }
    status_from_windows_prog_id(prog, &reg.prog_id)
}

#[cfg(target_os = "windows")]
fn windows_query(target: Option<&Target>) -> DefaultMailState {
    let Some(target) = target else {
        return DefaultMailState { status: DefaultMailStatus::Unsupported, registered: false };
    };
    let reg = windows_registration(target);
    let status = match read_hkcu_string(WINDOWS_USER_CHOICE_KEY, "ProgId") {
        Ok(prog) => match read_hkcu_string(&reg.command_key, "") {
            Ok(command) => windows_handler_status(prog.as_deref(), command.as_deref(), &reg),
            Err(_) => DefaultMailStatus::Unknown,
        },
        Err(_) => DefaultMailStatus::Unknown,
    };
    let registered = windows_registered(&reg);
    DefaultMailState { status, registered }
}

#[cfg(target_os = "windows")]
fn windows_register(reg: &WindowsRegistration) -> Result<(), String> {
    let hkcu = windows_registry::CURRENT_USER;

    let prog_key = hkcu.create(&reg.prog_id_key).map_err(|e| format!("无法创建 mailto 协议注册项: {e}"))?;
    prog_key.set_string("", "URL:MailTo Protocol").map_err(|e| format!("无法写入 mailto 协议名称: {e}"))?;
    prog_key.set_string("URL Protocol", "").map_err(|e| format!("无法写入 URL Protocol 标记: {e}"))?;

    let icon_key = hkcu.create(&reg.default_icon_key).map_err(|e| format!("无法创建 DefaultIcon 注册项: {e}"))?;
    icon_key.set_string("", &reg.default_icon_value).map_err(|e| format!("无法写入 DefaultIcon: {e}"))?;

    let cmd_key = hkcu.create(&reg.command_key).map_err(|e| format!("无法创建 mailto 打开命令项: {e}"))?;
    cmd_key.set_string("", &reg.command_value).map_err(|e| format!("无法写入 mailto 打开命令: {e}"))?;

    let cap_key = hkcu.create(&reg.capabilities_key).map_err(|e| format!("无法创建应用 Capabilities 注册项: {e}"))?;
    cap_key.set_string("ApplicationName", &reg.product_name).map_err(|e| format!("无法写入 ApplicationName: {e}"))?;
    cap_key
        .set_string("ApplicationDescription", &reg.product_name)
        .map_err(|e| format!("无法写入 ApplicationDescription: {e}"))?;

    let assoc_key = hkcu.create(&reg.url_associations_key).map_err(|e| format!("无法创建 URLAssociations 注册项: {e}"))?;
    assoc_key.set_string("mailto", &reg.prog_id).map_err(|e| format!("无法写入 mailto 协议关联: {e}"))?;

    let reg_apps = hkcu.create(&reg.registered_apps_key).map_err(|e| format!("无法打开 RegisteredApplications: {e}"))?;
    reg_apps
        .set_string(&reg.product_name, &reg.capabilities_key)
        .map_err(|e| format!("无法写入 RegisteredApplications: {e}"))?;

    notify_assoc_changed();
    Ok(())
}

#[cfg(target_os = "windows")]
fn remove_tree_if_exists(path: &str) -> Result<(), String> {
    match windows_registry::CURRENT_USER.remove_tree(path) {
        Ok(()) => Ok(()),
        Err(err) if is_not_found(&err) => Ok(()),
        Err(err) => Err(format!("无法移除注册表项 {path}: {err}")),
    }
}

#[cfg(target_os = "windows")]
fn remove_key_if_empty(path: &str) {
    let is_empty = match windows_registry::CURRENT_USER.open(path) {
        Ok(key) => {
            let no_subkeys = key.keys().map(|mut it| it.next().is_none()).unwrap_or(false);
            let no_values = key.values().map(|mut it| it.next().is_none()).unwrap_or(false);
            no_subkeys && no_values
        }
        Err(_) => false,
    };
    if is_empty {
        let _ = windows_registry::CURRENT_USER.remove_tree(path);
    }
}

#[cfg(target_os = "windows")]
fn windows_unregister(reg: &WindowsRegistration) -> Result<(), String> {
    if let Ok(key) = windows_registry::CURRENT_USER.options().read().write().open(&reg.registered_apps_key) {
        if let Err(err) = key.remove_value(&reg.product_name) {
            if !is_not_found(&err) && key.get_string(&reg.product_name).is_ok() {
                return Err(format!("无法移除 RegisteredApplications 记录: {err}"));
            }
        }
    }
    remove_tree_if_exists(&reg.capabilities_key)?;
    remove_key_if_empty(&reg.product_key);
    remove_key_if_empty(&reg.manufacturer_key);
    remove_tree_if_exists(&reg.prog_id_key)?;
    notify_assoc_changed();
    Ok(())
}

#[cfg(target_os = "windows")]
fn notify_assoc_changed() {
    use windows::Win32::UI::Shell::{SHChangeNotify, SHCNE_ASSOCCHANGED, SHCNF_IDLIST};
    unsafe {
        SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, None, None);
    }
}

#[cfg(target_os = "windows")]
#[link(name = "shell32")]
unsafe extern "system" {
    fn ShellExecuteW(
        hwnd: isize,
        operation: *const u16,
        file: *const u16,
        parameters: *const u16,
        directory: *const u16,
        show_cmd: i32,
    ) -> isize;
}

#[cfg(target_os = "windows")]
fn shell_open_uri(uri: &str) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    let to_wide = |s: &str| std::ffi::OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect::<Vec<u16>>();
    let op = to_wide("open");
    let target = to_wide(uri);
    // SW_SHOWNORMAL = 1; ShellExecuteW returns > 32 on success.
    let rc = unsafe { ShellExecuteW(0, op.as_ptr(), target.as_ptr(), std::ptr::null(), std::ptr::null(), 1) };
    if rc > 32 {
        Ok(())
    } else {
        Err(format!("ShellExecuteW failed with code {rc}"))
    }
}

#[cfg(target_os = "windows")]
fn windows_open_default_apps(product_name: &str) -> Result<(), String> {
    let primary = windows_settings_uri(product_name);
    if shell_open_uri(&primary).is_ok() {
        return Ok(());
    }
    shell_open_uri(WINDOWS_SETTINGS_FALLBACK_URI)
}

// ---- macOS implementation ------------------------------------------------------------------

#[cfg(target_os = "macos")]
#[link(name = "CoreServices", kind = "framework")]
unsafe extern "C" {
    fn LSCopyDefaultHandlerForURLScheme(in_url_scheme: core_foundation::string::CFStringRef) -> core_foundation::string::CFStringRef;
    fn LSSetDefaultHandlerForURLScheme(
        in_url_scheme: core_foundation::string::CFStringRef,
        in_handler_bundle_id: core_foundation::string::CFStringRef,
    ) -> i32;
}

#[cfg(target_os = "macos")]
fn macos_query() -> DefaultMailStatus {
    use core_foundation::base::TCFType;
    use core_foundation::string::CFString;

    let bundle_id = super::macos::bundle_identifier();
    if bundle_id.trim().is_empty() {
        return DefaultMailStatus::Unsupported;
    }
    let scheme = CFString::new("mailto");
    let ptr = unsafe { LSCopyDefaultHandlerForURLScheme(scheme.as_concrete_TypeRef()) };
    let handler = if ptr.is_null() {
        None
    } else {
        Some(unsafe { CFString::wrap_under_create_rule(ptr) }.to_string())
    };
    status_from_macos_handler(handler.as_deref(), &bundle_id)
}

#[cfg(target_os = "macos")]
fn macos_set_default() -> Result<(), String> {
    use core_foundation::base::TCFType;
    use core_foundation::string::CFString;

    let bundle_id = super::macos::bundle_identifier();
    if bundle_id.trim().is_empty() {
        return Err("macOS requires an app bundle identifier to register mailto:".to_owned());
    }
    let scheme = CFString::new("mailto");
    let id = CFString::new(&bundle_id);
    let status = unsafe { LSSetDefaultHandlerForURLScheme(scheme.as_concrete_TypeRef(), id.as_concrete_TypeRef()) };
    if status == 0 {
        Ok(())
    } else {
        Err(format!("LSSetDefaultHandlerForURLScheme failed with OSStatus {status}"))
    }
}

// ---- Linux implementation ------------------------------------------------------------------

#[cfg(target_os = "linux")]
fn linux_query(desktop_id: &str) -> DefaultMailStatus {
    let output = std::process::Command::new("xdg-mime")
        .args(["query", "default", "x-scheme-handler/mailto"])
        .output();
    match output {
        Ok(out) if out.status.success() => {
            status_from_xdg_mime_output(&String::from_utf8_lossy(&out.stdout), desktop_id)
        }
        Ok(_) => DefaultMailStatus::Unknown,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => DefaultMailStatus::Unsupported,
        Err(_) => DefaultMailStatus::Unknown,
    }
}

#[cfg(target_os = "linux")]
fn linux_set_default(desktop_id: &str) -> Result<(), String> {
    let status = std::process::Command::new("xdg-mime")
        .args(["default", desktop_id, "x-scheme-handler/mailto"])
        .status()
        .map_err(|e| format!("无法执行 xdg-mime: {e}"))?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("xdg-mime default exited with {status}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::i18n::Lang;

    #[test]
    fn default_mail_manufacturer_matches_tauri_nsis_rule() {
        assert_eq!(manufacturer("app.waftmail.desktop"), "waftmail");
        assert_eq!(manufacturer("app.waft.native"), "waft");
        assert_eq!(manufacturer("single"), "single");
        assert_eq!(manufacturer("a..b"), "a..b");
    }

    #[test]
    fn default_mail_windows_registration_matches_installer_layout() {
        let prod = Target {
            identifier: "app.waftmail.desktop".to_owned(),
            product_name: "Waft".to_owned(),
            exe: PathBuf::from(r"C:\Program Files\Waft\Waft.exe"),
            data_dir: None,
        };
        let reg = windows_registration(&prod);
        assert_eq!(reg.prog_id, "app.waftmail.desktop.mailto");
        assert_eq!(reg.prog_id_key, r"Software\Classes\app.waftmail.desktop.mailto");
        assert_eq!(reg.default_icon_key, r"Software\Classes\app.waftmail.desktop.mailto\DefaultIcon");
        assert_eq!(reg.default_icon_value, r#""C:\Program Files\Waft\Waft.exe",0"#);
        assert_eq!(reg.command_key, r"Software\Classes\app.waftmail.desktop.mailto\shell\open\command");
        assert_eq!(reg.command_value, r#""C:\Program Files\Waft\Waft.exe" "%1""#);
        let choice = Some(reg.prog_id.as_str());
        assert_eq!(windows_handler_status(choice, Some(&reg.command_value), &reg), DefaultMailStatus::Default);
        assert_eq!(windows_handler_status(choice, None, &reg), DefaultMailStatus::NotDefault);
        let stale = r#""C:\old\Waft.exe" --seed "%1""#;
        assert_eq!(windows_handler_status(choice, Some(stale), &reg), DefaultMailStatus::NotDefault);
        assert_eq!(windows_handler_status(None, Some(&reg.command_value), &reg), DefaultMailStatus::NotDefault);
        assert_eq!(reg.manufacturer_key, r"Software\waftmail");
        assert_eq!(reg.product_key, r"Software\waftmail\Waft");
        assert_eq!(reg.capabilities_key, r"Software\waftmail\Waft\Capabilities");
        assert_eq!(reg.url_associations_key, r"Software\waftmail\Waft\Capabilities\URLAssociations");
        assert_eq!(reg.registered_apps_key, r"Software\RegisteredApplications");
    }

    #[test]
    fn default_mail_windows_command_includes_custom_data_dir_and_escapes_trailing_slashes() {
        let dev = Target {
            identifier: "app.waft.native".to_owned(),
            product_name: "Waft Native".to_owned(),
            exe: PathBuf::from(r"D:\src\WaftMail\target\debug\waftmail-native.exe"),
            data_dir: Some(PathBuf::from(r"D:\Waft data\")),
        };
        let reg = windows_registration(&dev);
        assert_eq!(reg.prog_id, "app.waft.native.mailto");
        assert_eq!(reg.capabilities_key, r"Software\waft\Waft Native\Capabilities");
        assert_eq!(
            reg.command_value,
            r#""D:\src\WaftMail\target\debug\waftmail-native.exe" --data-dir "D:\Waft data\\" "%1""#
        );
    }

    #[test]
    fn default_mail_windows_settings_uri_encodes_spaces_and_special_chars() {
        assert_eq!(windows_settings_uri("Waft"), "ms-settings:defaultapps?registeredAppUser=Waft");
        assert_eq!(
            windows_settings_uri("Waft Native"),
            "ms-settings:defaultapps?registeredAppUser=Waft%20Native"
        );
        assert_eq!(
            percent_encode_uri_component("Waft & Mail (Dev)"),
            "Waft%20%26%20Mail%20%28Dev%29"
        );
    }

    #[test]
    fn default_mail_windows_status_compares_prog_id_case_insensitively() {
        assert_eq!(
            status_from_windows_prog_id(Some("app.waftmail.desktop.mailto"), "app.waftmail.desktop.mailto"),
            DefaultMailStatus::Default
        );
        assert_eq!(
            status_from_windows_prog_id(Some("  APP.WAFT.NATIVE.MAILTO  "), "app.waft.native.mailto"),
            DefaultMailStatus::Default
        );
        assert_eq!(
            status_from_windows_prog_id(Some("Outlook.URL.mailto.15"), "app.waftmail.desktop.mailto"),
            DefaultMailStatus::NotDefault
        );
        assert_eq!(
            status_from_windows_prog_id(Some(""), "app.waftmail.desktop.mailto"),
            DefaultMailStatus::NotDefault
        );
        assert_eq!(
            status_from_windows_prog_id(None, "app.waftmail.desktop.mailto"),
            DefaultMailStatus::NotDefault
        );
    }

    #[test]
    fn default_mail_macos_and_linux_parsers_handle_expected_outputs() {
        assert_eq!(
            status_from_macos_handler(Some("app.waftmail.desktop"), "app.waftmail.desktop"),
            DefaultMailStatus::Default
        );
        assert_eq!(
            status_from_macos_handler(Some("APP.WAFT.NATIVE"), "app.waft.native"),
            DefaultMailStatus::Default
        );
        assert_eq!(
            status_from_macos_handler(Some("com.apple.mail"), "app.waftmail.desktop"),
            DefaultMailStatus::NotDefault
        );
        assert_eq!(status_from_macos_handler(None, "app.waftmail.desktop"), DefaultMailStatus::NotDefault);
        assert_eq!(status_from_macos_handler(Some("com.apple.mail"), ""), DefaultMailStatus::Unsupported);

        assert_eq!(linux_desktop_id("Waft"), "Waft.desktop");
        assert_eq!(linux_desktop_id("Waft Native"), "Waft Native.desktop");
        assert_eq!(status_from_xdg_mime_output("Waft.desktop\n", "Waft.desktop"), DefaultMailStatus::Default);
        assert_eq!(status_from_xdg_mime_output("thunderbird.desktop\n", "Waft.desktop"), DefaultMailStatus::NotDefault);
        assert_eq!(status_from_xdg_mime_output("\n", "Waft.desktop"), DefaultMailStatus::NotDefault);
        assert_eq!(status_from_xdg_mime_output("waft.desktop\n", "Waft.desktop"), DefaultMailStatus::NotDefault);
    }

    #[test]
    fn default_mail_row_labels_exist_in_every_language() {
        let keys = [
            "默认邮件应用",
            DefaultMailStatus::Default.label(),
            DefaultMailStatus::NotDefault.label(),
            DefaultMailStatus::Unknown.label(),
            DefaultMailStatus::Unsupported.label(),
            "设为默认",
            "前往默认应用",
            "取消注册",
            "请在系统默认应用设置中将 mailto: 切换为 Waft",
            "无法打开系统默认应用设置，请在系统设置中手动选择 Waft。",
            "已移除注册信息；若当前仍为默认应用，请在系统默认应用设置中切换为其他邮件应用。",
            "已移除默认邮件应用注册信息",
            "无法更新默认邮件应用设置，请稍后重试。",
        ];
        for lang in [Lang::ZhHant, Lang::En, Lang::Ja, Lang::Fr, Lang::Es] {
            for source in keys {
                assert_ne!(lang.t(source), source, "{lang:?} has no translation for {source}");
            }
        }
    }
}
