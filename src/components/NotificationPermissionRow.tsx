import { useCallback, useEffect, useRef, useState } from "react";
import { uiText, useUiLanguage } from "@/i18n";
import { api, type NotificationPermissionState } from "@/lib/tauri";
import { isMobile } from "@/lib/mobile";
import { PressButton } from "@/components/motion/PressButton";

function permissionLabel(state: NotificationPermissionState) {
  switch (state) {
    case "notDetermined": return isMobile
      ? uiText("Waft 在后台时通过系统提醒新邮件")
      : uiText("允许系统通知，Waft 最小化时也能提醒你收新邮件。");
    case "denied": return uiText("系统已关闭 Waft 的通知");
    case "allowed": return uiText("系统已允许 Waft 发送通知");
    case "noBanners": return uiText("系统已关闭通知横幅");
    case "noSound": return uiText("系统已关闭通知声音");
    case "quiet": return uiText("系统已关闭通知横幅和声音");
    default: return uiText("无法读取系统通知状态");
  }
}

export function NotificationPermissionRow({ onboarding = false }: { onboarding?: boolean }) {
  useUiLanguage();
  const [state, setState] = useState<NotificationPermissionState | null>(null);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const revision = useRef(0);
  const refresh = useCallback(async () => {
    const id = ++revision.current;
    const value = await api.notificationPermission().catch(() => "unknown" as const);
    if (id === revision.current) {
      setState(value);
      setFailed(false);
    }
  }, []);
  useEffect(() => {
    void refresh();
    const resume = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", resume);
    return () => {
      ++revision.current;
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [refresh]);

  if (!state || state === "unsupported" || (onboarding && state === "allowed")) return null;
  const request = state === "notDetermined";
  async function act(ask: boolean) {
    if (ask) setPending(true);
    setFailed(false);
    try {
      if (ask) {
        await api.requestNotificationPermission();
        await refresh();
      } else {
        await api.openNotificationSettings();
      }
    } catch {
      setFailed(true);
    } finally {
      if (ask) setPending(false);
    }
  }
  return (
    <div className={onboarding ? "mt-3" : "flex flex-wrap items-center justify-between gap-2 px-4 py-2"}>
      <div role="status" className="text-[12px] text-[var(--waftmail-ink-2)]">
        {failed ? uiText("无法打开系统通知设置，请在系统设置中查看 Waft 的通知。") : permissionLabel(state)}
      </div>
      <div className="flex flex-wrap gap-1">
        {request && (
          <PressButton size="sm" variant="subtle" disabled={pending} onClick={() => void act(true)}>
            {uiText("允许通知")}
          </PressButton>
        )}
        <PressButton size="sm" variant={request ? "ghost" : "subtle"} onClick={() => void act(false)}>
          {uiText("打开系统通知设置")}
        </PressButton>
      </div>
    </div>
  );
}
