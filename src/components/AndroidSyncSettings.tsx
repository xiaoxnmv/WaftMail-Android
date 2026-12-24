import { useCallback, useEffect, useState } from "react";
import { ChevronDown, RefreshCw } from "lucide-react";
import { uiText, useUiLanguage } from "@/i18n";
import { api, type AndroidSync } from "@/lib/tauri";
import { useWaftmailStore } from "@/store/useWaftmailStore";

export function AndroidSyncSettings() {
  useUiLanguage();
  const accounts = useWaftmailStore(s => s.accounts);
  const [sync, setSync] = useState<AndroidSync>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);

  const run = useCallback(async (action: Parameters<typeof api.androidSync>[0], options?: AndroidSync) => {
    setBusy(true);
    try {
      setSync(await api.androidSync(action, options));
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => { void run("read"); }, [run]);
  useEffect(() => {
    if (!open || busy || !sync?.pending) return;
    const timer = window.setTimeout(() => void run("read"), 4000);
    return () => window.clearTimeout(timer);
  }, [busy, open, sync, run]);

  function toggle(key: "enabled" | "live" | "wifi", title: string) {
    if (!sync) return null;
    return <label><span>{title}</span><input type="checkbox" role="switch" checked={sync[key]}
      onChange={e => void run("save", { ...sync, [key]: e.target.checked })} /></label>;
  }

  return <section className="mobile-sync">
    <button type="button" aria-expanded={open} onClick={() => { if (!open && !busy && !sync) void run("read"); setOpen(!open); }}>
      <RefreshCw size={16} /><strong>{uiText("后台自动收件")}</strong><ChevronDown size={16} />
    </button>
    {open && <fieldset disabled={busy}>
      {failed && <button type="button" onClick={() => void run("read")}>{uiText("操作失败，点击重试")}</button>}
      {sync && <>
        {toggle("enabled", uiText("后台自动收件"))}
        {sync.enabled && <>
          <label><span>{uiText("定时检查间隔")}</span>
            <select value={sync.minutes} onChange={e => void run("save", { ...sync, minutes: Number(e.target.value) })}>
              {[15, 30, 60, 120].map(n => <option key={n} value={n}>{uiText("{0} 分钟", n)}</option>)}
            </select>
          </label>
          {toggle("wifi", uiText("后台仅使用 Wi-Fi"))}
          {toggle("live", uiText("应用运行时实时监听"))}
          <p>{uiText("重启后继续定时收件。省电模式可能延迟同步，实时监听需要应用进程保持运行。")}</p>
          {accounts.filter(a => a.provider !== "demo").map(a =>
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
        <button type="button" onClick={() => void run("test")}>{uiText("测试系统通知")}</button>
      </>}
    </fieldset>}
  </section>;
}
