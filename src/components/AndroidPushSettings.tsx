import { useEffect, useState, type FormEvent } from "react";
import { uiText, useUiLanguage } from "@/i18n";
import { api } from "@/lib/tauri";
import { PressButton } from "./motion/PressButton";

const field = "w-full h-10 rounded-lg border border-[var(--waftmail-border)] bg-[var(--waftmail-settings-bg)] px-2.5 text-[13px] text-[var(--waftmail-ink)] outline-none focus:border-[var(--waftmail-accent)]";

export function AndroidPushSettings() {
  useUiLanguage();
  const [status, setStatus] = useState<string | null>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    let stopped = false;
    void api.androidPushStatus().then((value) => {
      if (!stopped) setStatus(value);
    }, () => {
      if (!stopped) setError(uiText("无法读取推送设置"));
    });
    return () => { stopped = true; };
  }, []);

  async function pair(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    setBusy(true);
    setError("");
    try {
      const url = new URL(String(fields.get("origin")).trim());
      const secret = String(fields.get("secret")).trim();
      if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash ||
          url.pathname !== "/" || !/^[A-Za-z0-9_-]{43}$/.test(secret)) {
        throw new Error();
      }
      await api.pairAndroidPush(url.origin, secret);
      form.reset();
      setStatus(url.origin);
      setExpanded(false);
    } catch {
      setError(uiText("配对失败，请检查 HTTPS 地址、设备密钥和 Google Play 服务。"));
    } finally {
      setBusy(false);
    }
  }

  async function disconnect() {
    setBusy(true);
    setError("");
    try {
      const revoked = await api.disconnectAndroidPush();
      setStatus("");
      if (!revoked) setError(uiText("本机已停止接收，请在服务器撤销此设备密钥。"));
    } catch {
      setError(uiText("无法解除配对"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2 px-4 py-3 text-[12px] text-[var(--waftmail-ink-2)]">
      <div className="flex flex-wrap gap-2 items-center justify-between">
        <span className="text-[13px] text-[var(--waftmail-ink)]">{uiText("后台推送")}</span>
        {status ? (
          <PressButton variant="danger" disabled={busy} onClick={() => void disconnect()}>{uiText("解除配对")}</PressButton>
        ) : status === "" && (
          <PressButton variant="subtle" aria-expanded={expanded} disabled={busy}
            onClick={() => setExpanded(!expanded)}>{expanded ? uiText("取消") : uiText("配对推送服务器")}</PressButton>
        )}
      </div>
      {status === null && <p>{uiText("本地版在应用运行时提醒新邮件。后台推送需要启用 FCM 的安装包。")}</p>}
      {status !== undefined && status !== null && (
        <p>{uiText("由配对电脑或已授权的服务器监测邮箱。Google 仅转发新邮件提醒，不含邮件内容。")}</p>
      )}
      {status && <p className="break-all">{status}</p>}
      {status === "" && expanded && (
        <form className="space-y-2" autoComplete="off" onSubmit={(event) => void pair(event)}>
          <input className={field} type="url" required name="origin" inputMode="url" spellCheck={false}
            autoCapitalize="none" aria-label={uiText("推送服务器地址")} placeholder="https://push.example.com" />
          <input className={field} type="password" required name="secret" autoComplete="off" spellCheck={false}
            aria-label={uiText("设备密钥")} placeholder={uiText("设备密钥")} />
          <PressButton type="submit" disabled={busy} variant="primary">{uiText("配对推送服务器")}</PressButton>
        </form>
      )}
      {error && <p role="alert" className="text-[var(--waftmail-red)]">{error}</p>}
    </div>
  );
}
