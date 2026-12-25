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
  const [duration, setDuration] = useState(60);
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
  const active = !!sync?.liveUntil && sync.liveUntil > Date.now();
  const needsNetwork = sync && (!sync.online || (sync.wifi && !sync.onWifi));
  const blocked = !alerts || !sync?.alertsAllowed ? uiText("请先开启新邮件通知，并允许系统通知")
    : !sync.enabled ? uiText("请先开启后台自动收件")
    : !eligible.length ? uiText("没有可同步的邮箱") : null;
  const durationLabel = (minutes: number) => minutes === 30 ? uiText("{0} 分钟", minutes) : uiText("{0} 小时", minutes / 60);
  const time = (value: number) => new Date(value).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return <>
    {sync && <section className="mail-instant" data-active={active}>
      <div className="mail-instant-title">
        {needsNetwork ? <WifiOff size={21} /> : <Radio size={21} />}
        <strong>{uiText("即时收件")}</strong>
        {active && <small>{uiText("至 {0}", time(sync.liveUntil))}</small>}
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
      {!active && <>
        <div className="mail-duration-label">{uiText("持续监听 {0}", durationLabel(duration))}</div>
        <div className="mail-durations" role="group" aria-label={uiText("监听时长")}>
          {[30, 60, 180, 360].map(n => <button key={n} type="button" disabled={busy || sync.starting}
            aria-pressed={duration === n} onClick={() => setDuration(n)}>
            {n === 30 ? uiText("{0} 分", n) : durationLabel(n)}
          </button>)}
        </div>
      </>}
      <div role="status" className="mail-instant-status">
        {sync.liveFailed ? uiText("系统已限制即时收件，请稍后重试") : blocked ??
          uiText("持续运行会增加耗电，系统休眠可能延迟收件。")}
      </div>
      <button type="button" data-live-action={active ? "stop" : "start"}
        disabled={busy || sync.starting || (!active && !!blocked)}
        onClick={() => void (active ? run("stopLive") : run("startLive", { duration }))}>
        {active ? uiText("停止即时收件") : sync.starting ? uiText("正在启动…") : uiText("开启即时收件")}
      </button>
    </section>}
    {failed && <button type="button" className="mail-retry" onClick={() => void run("read")}>{uiText("操作失败，点击重试")}</button>}
    <section className="mobile-sync">
      <button type="button" aria-expanded={open} onClick={() => { if (!open && !busy && !sync) void run("read"); setOpen(!open); }}>
        <Clock3 size={18} /><strong>{uiText("后台自动收件")}</strong>
        {sync && <small>{sync.enabled && sync.scheduled ? uiText("{0} 分钟", sync.minutes) : uiText("后台任务未启用")}</small>}
        <ChevronDown size={16} />
      </button>
      {open && <fieldset disabled={busy}>
        {sync && <>
          {toggle("enabled", uiText("后台自动收件"))}
          {sync.enabled && <>
            <p>{uiText("定时收件在即时监听结束后仍会运行。")}</p>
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
