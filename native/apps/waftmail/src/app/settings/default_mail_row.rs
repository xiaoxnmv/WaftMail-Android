//! Default mail application (`mailto:`) row in Settings → General, styled after
//! `notification_row.rs` and backed by `src/system/default_mail.rs`.

use gpui::prelude::*;
use gpui::{div, px, AnyElement, App, Context, Global, Window};

use super::view::{row_text, Press};
use super::WaftApp;
use crate::system::default_mail::{self, DefaultMailState, DefaultMailStatus, DisableOutcome, EnableOutcome};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Feedback {
    OpenedSettings,
    OpenSettingsFailed,
    Unregistered,
    UnregisteredStillDefault,
    ActionFailed,
}

impl Feedback {
    fn label(self) -> &'static str {
        match self {
            Feedback::OpenedSettings => "请在系统默认应用设置中将 mailto: 切换为 Waft",
            Feedback::OpenSettingsFailed => "无法打开系统默认应用设置，请在系统设置中手动选择 Waft。",
            Feedback::Unregistered => "已移除默认邮件应用注册信息",
            Feedback::UnregisteredStillDefault => "已移除注册信息；若当前仍为默认应用，请在系统默认应用设置中切换为其他邮件应用。",
            Feedback::ActionFailed => "无法更新默认邮件应用设置，请稍后重试。",
        }
    }
}

#[derive(Default)]
struct RowState {
    pending: bool,
    feedback: Option<Feedback>,
}

impl Global for RowState {}

impl WaftApp {
    pub(super) fn default_mail_row(&self, window: &Window, cx: &mut Context<Self>) -> Option<AnyElement> {
        let system = cx.try_global::<crate::system::System>()?;
        let state = system.default_mail?;
        let target = system.default_mail_target.clone();
        let (pending, feedback) = cx.try_global::<RowState>().map_or((false, None), |s| (s.pending, s.feedback));
        let t = self.theme();
        let lang = self.lang;
        let description = feedback.map(Feedback::label).unwrap_or_else(|| state.status.label());
        let is_windows = cfg!(target_os = "windows");

        let mut buttons = div().flex().flex_wrap().justify_end().gap(px(4.));
        if state.status != DefaultMailStatus::Unsupported {
            if is_windows {
                let already_default = state.status == DefaultMailStatus::Default;
                let primary_label = if already_default { "前往默认应用" } else { "设为默认" };
                let primary_target = target.clone();
                let open_registered = state.registered;
                buttons = buttons.child(
                    self.press_button_as("set-default-mail", lang.t(primary_label), Press::Subtle, pending, window)
                        .when(!pending, |b| {
                            b.on_click(cx.listener(move |_, _, _, cx| {
                                let row = cx.default_global::<RowState>();
                                if already_default {
                                    // Do not re-register after the user explicitly unregistered.
                                    let open_target = open_registered.then_some(primary_target.as_ref()).flatten();
                                    let failed = default_mail::open_settings(open_target).is_err();
                                    row.feedback = failed.then_some(Feedback::OpenSettingsFailed);
                                    cx.notify();
                                    return;
                                }
                                let Some(target) = primary_target.clone() else { return };
                                row.pending = true;
                                row.feedback = None;
                                cx.notify();
                                cx.spawn(async move |this, cx| {
                                    let result = cx.background_executor().spawn(async move { default_mail::enable(&target) }).await;
                                    let _ = this.update(cx, |_, cx| {
                                        let row = cx.default_global::<RowState>();
                                        row.pending = false;
                                        match result {
                                            Ok(EnableOutcome::OpenedSystemSettings(next)) => {
                                                row.feedback = (next.status != DefaultMailStatus::Default).then_some(Feedback::OpenedSettings);
                                                default_mail::set_state(next, cx);
                                            }
                                            Ok(EnableOutcome::Updated(next)) => {
                                                row.feedback = None;
                                                default_mail::set_state(next, cx);
                                            }
                                            Err(err) => {
                                                eprintln!("[waftmail-native] failed to register/open default mail settings: {err}");
                                                row.feedback = Some(Feedback::OpenSettingsFailed);
                                            }
                                        }
                                        cx.notify();
                                    });
                                })
                                .detach();
                            }))
                        }),
                );
                if state.registered {
                    let disable_target = target.clone();
                    buttons = buttons.child(
                        self.press_button_as("unregister-default-mail", lang.t("取消注册"), Press::Ghost, pending, window)
                            .when(!pending, |b| {
                                b.on_click(cx.listener(move |_, _, _, cx| {
                                    let Some(target) = disable_target.clone() else { return };
                                    let row = cx.default_global::<RowState>();
                                    row.pending = true;
                                    row.feedback = None;
                                    cx.notify();
                                    cx.spawn(async move |this, cx| {
                                        let result = cx.background_executor().spawn(async move { default_mail::disable(&target) }).await;
                                        let _ = this.update(cx, |_, cx| {
                                            let row = cx.default_global::<RowState>();
                                            row.pending = false;
                                            match result {
                                                Ok(DisableOutcome::Unregistered(next)) => {
                                                    row.feedback = Some(Feedback::Unregistered);
                                                    default_mail::set_state(next, cx);
                                                }
                                                Ok(DisableOutcome::UnregisteredNeedsSystemSwitch(next)) => {
                                                    row.feedback = Some(Feedback::UnregisteredStillDefault);
                                                    default_mail::set_state(next, cx);
                                                }
                                                Ok(DisableOutcome::NeedsSystemSwitch) => {
                                                    row.feedback = None;
                                                }
                                                Err(err) => {
                                                    eprintln!("[waftmail-native] failed to unregister default mail handler: {err}");
                                                    row.feedback = Some(Feedback::ActionFailed);
                                                }
                                            }
                                            cx.notify();
                                        });
                                    })
                                    .detach();
                                }))
                            }),
                    );
                }
            } else if state.status != DefaultMailStatus::Default {
                let enable_target = target.clone();
                buttons = buttons.child(
                    self.press_button_as("set-default-mail", lang.t("设为默认"), Press::Subtle, pending, window)
                        .when(!pending, |b| {
                            b.on_click(cx.listener(move |_, _, _, cx| {
                                let Some(target) = enable_target.clone() else { return };
                                let row = cx.default_global::<RowState>();
                                row.pending = true;
                                row.feedback = None;
                                cx.notify();
                                cx.spawn(async move |this, cx| {
                                    let result = cx.background_executor().spawn(async move { default_mail::enable(&target) }).await;
                                    let _ = this.update(cx, |_, cx| {
                                        let row = cx.default_global::<RowState>();
                                        row.pending = false;
                                        match result {
                                            Ok(EnableOutcome::Updated(next)) | Ok(EnableOutcome::OpenedSystemSettings(next)) => {
                                                row.feedback = None;
                                                default_mail::set_state(next, cx);
                                            }
                                            Err(err) => {
                                                eprintln!("[waftmail-native] failed to set default mail app: {err}");
                                                row.feedback = Some(Feedback::ActionFailed);
                                            }
                                        }
                                        cx.notify();
                                    });
                                })
                                .detach();
                            }))
                        }),
                );
            }
        }

        Some(
            div()
                .flex()
                .flex_wrap()
                .items_center()
                .justify_between()
                .gap(px(16.))
                .px(px(16.))
                .py(px(12.))
                .min_h(px(46.))
                .child(div().flex_1().min_w_0().child(row_text(t, lang.t("默认邮件应用"), Some(lang.t(description)))))
                .child(buttons)
                .into_any_element(),
        )
    }
}

/// Clears stale guidance once a refresh confirms the user switched the system default.
pub fn state_refreshed(state: DefaultMailState, cx: &mut App) {
    if !cx.has_global::<RowState>() {
        return;
    }
    let row = cx.global_mut::<RowState>();
    if matches!(row.feedback, Some(Feedback::OpenedSettings)) && state.status == DefaultMailStatus::Default {
        row.feedback = None;
    }
    if matches!(row.feedback, Some(Feedback::UnregisteredStillDefault)) && state.status != DefaultMailStatus::Default {
        row.feedback = Some(Feedback::Unregistered);
    }
}
