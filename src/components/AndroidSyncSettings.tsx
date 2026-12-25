import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, Clock3, Radio, WifiOff } from "lucide-react";
import { uiText, useUiLanguage } from "@/i18n";
import { api, type AndroidSync } from "@/lib/tauri";
import { useWaftmailStore } from "@/store/useWaftmailStore";

export function AndroidSyncSettings() {
  useUiLanguage();
  const accounts = useWaftmailStore(s => s.accounts);
  const alerts = useWaftmailStore(s => s.settings.newMailNotifications);
  const statuses = useWaftmailStore(s => s.syncStatus);
  const revision = useRef(0);
  const changing = useRef(false);
  const [sync, setSync] = useState<AndroidSync>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);

  const run = useCallback(async (...args: Parameters<typeof api.androidSync>) => {
    if (changing.current) return;
    const id = ++revision.current;
    changing.current = args[0] !== "read";
    setBusy(changing.current);
    try {
      const next = await api.androidSync(...args);
      if (revision.current === id) {
        setSync(next);
        setFailed(false);
      }
    } catch {
      if (revision.current === id) setFailed(true);
    } finally {
      if (revision.current === id) {
        changing.current = false;
        setBusy(false);
      }
    }
  }, []);
  useEffect(() => {
    const refresh = () => { if (!document.hidden) void run("read"); };
    refresh();
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [run, alerts]);
  useEffect(() => {
    if (busy || failed || !sync) return;
    const timer = window.setTimeout(() => {
      if (!document.hidden) void run("read");
    }, sync.starting ? 600 : sync.pending ? 4000 : 10000);
    return () => window.clearTimeout(timer);
  }, [busy, failed, sync, run]);

  function toggle(key: "enabled" | "live" | "wifi", title: string) {
    if (!sync) return null;
    return <label><span>{title}</span><input type="checkbox" role="switch" checked={sync[key]}
      onChange={e => void run("save", { ...sync, [key]: e.target.checked })} /></label>;
  }

  const mailboxes = accounts.filter(a => a.provider !== "demo");
  const eligible = mailboxes.filter(a => !a.needsReauth && !sync?.excluded.includes(a.id));
  const errors = eligible.filter(a => statuses[a.id]?.state === "error" || statuses[a.id]?.state === "retrying");
  const active = sync?.liveActive;
  const needsNetwork = sync && (!sync.online || (sync.wifi && !sync.onWifi));
  const blocked = !alerts || !sync?.alertsAllowed ? uiText("请先开启新邮件通知，并允许系统通知")
    : !sync.enabled ? uiText("请先开启后台自动收件")
    : !eligible.length ? uiText("没有可同步的邮箱")
    : !eligible.some(a => a.authMethod === "password" && !a.serverConfig?.pop3)
      ? uiText("持续监听需要支持 IMAP IDLE 的邮箱。其他邮箱可使用后台推送或定时补查。") : null;
  return <>
    {sync && <section className="mail-instant" data-active={active}>
      <div className="mail-instant-title">
        {needsNetwork ? <WifiOff size={21} /> : <Radio size={21} />}
        <strong>{uiText("持续监听")}</strong>
        <input type="checkbox" role="switch" aria-label={uiText("持续监听")}
          data-live-action={sync.continuous ? "stop" : "start"} checked={sync.continuous}
          disabled={busy || (!sync.continuous && !!blocked)}
          onChange={e => void run(e.target.checked ? "startLive" : "stopLive")} />
      </div>
      <div className="mail-speed">
        <strong>{uiText("收件速度")}</strong>
        {eligible.length === 0 ? <p>{uiText("支持 IMAP IDLE 的邮箱来信即查，其他邮箱约每分钟检查。持续运行会增加耗电，系统休眠可能延迟收件。")}</p> :
          eligible.map(account => <div key={account.id}>
            <span>{account.email}</span>
            <b>{needsNetwork ? (sync.wifi ? uiText("等待 Wi-Fi 连接") : uiText("等待网络连接"))
              : errors.includes(account) ? uiText("同步失败")
              : sync.listening.includes(account.id) ? uiText("来信即查") : uiText("约每分钟检查")}</b>
          </div>)}
      </div>
      <div role="status" className="mail-instant-status">
        {blocked ?? (sync.liveFailed || (sync.continuous && !active && !sync.starting)
          ? uiText("监听已中断，请重试")
          : sync.starting ? uiText("正在启动…") : uiText("持续监听新邮件，直到手动关闭。手机重启后自动尝试恢复。"))}
      </div>
      {sync.continuous && !active && !sync.starting && !blocked &&
        <button type="button" disabled={busy} onClick={() => void run("startLive")}>{uiText("重试")}</button>}
      {active && <p>{uiText("持续运行会增加耗电，系统休眠可能延迟收件。")}</p>}
    </section>}
    {failed && <button type="button" className="mail-retry" onClick={() => void run("read")}>{uiText("操作失败，点击重试")}</button>}
    <section className="mobile-sync">
      <button type="button" aria-expanded={open} onClick={() => { if (!open && !busy && !sync) void run("read"); setOpen(!open); }}>
        <Clock3 size={18} /><strong>{uiText("定时补查")}</strong>
        {sync && <small>{sync.enabled && sync.scheduled ? uiText("{0} 分钟", sync.minutes) : uiText("后台任务未启用")}</small>}
        <ChevronDown size={16} />
      </button>
      {open && <fieldset disabled={busy}>
        {sync && <>
          {toggle("enabled", uiText("后台自动收件"))}
          {sync.enabled && <>
            <p>{uiText("补查间隔不会限制来信提醒。")}</p>
            <label><span>{uiText("常规收件间隔")}</span>
              <select value={sync.minutes} onChange={e => void run("save", { ...sync, minutes: Number(e.target.value) })}>
                {[15, 30, 60, 120].map(n => <option key={n} value={n}>{uiText("{0} 分钟", n)}</option>)}
              </select>
            </label>
            {toggle("wifi", uiText("后台仅使用 Wi-Fi"))}
            {toggle("live", uiText("应用运行时实时监听"))}
            <p>{uiText("重启后继续定时收件。省电模式可能延迟同步，实时监听需要应用进程保持运行。")}</p>
            {mailboxes.map(a =>
              <label key={a.id}><span>{a.email}</span>
                <input type="checkbox" checked={!sync.excluded.includes(a.id)}
                  onChange={e => void run("save", { ...sync, excluded: e.target.checked
                    ? sync.excluded.filter(id => id !== a.id) : [...sync.excluded, a.id] })} />
              </label>)}
            <p role="status">{!sync.scheduled ? uiText("后台任务未启用") : sync.pending ? uiText("等待同步")
              : !sync.last ? uiText("等待首次检查") : new Date(sync.last).toLocaleString() + " · " +
                (sync.result < 0 ? uiText("同步失败") : sync.result === 0 ? uiText("没有可同步的邮箱") : uiText("已同步至最新"))}</p>
            {!!sync.failures?.length && <details>
              <summary>{uiText("同步失败")} ({sync.failures.length})</summary>
              {sync.failures.map(time => <p key={time}>{new Date(time).toLocaleString()}</p>)}
            </details>}
            <button type="button" onClick={() => void run("retry")}>{uiText("立即检查")}</button>
            <button type="button" onClick={() => void run("battery")}>{uiText("电池优化设置")}</button>
          </>}
          <button type="button" disabled={!alerts || !sync.alertsAllowed} onClick={() => void run("test")}>{uiText("测试系统通知")}</button>
        </>}
      </fieldset>}
    </section>
  </>;
}
