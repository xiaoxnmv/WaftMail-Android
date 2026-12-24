import { isMobile } from "@/lib/mobile";
import { getVersion } from "@tauri-apps/api/app";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { uiText } from "@/i18n";

const RELEASES_URL = "https://github.com/peng2132/WaftMail/releases";
// Looked for shortly after launch and then every hour. Most people leave their mail open
// for days; with one check a day a new version could go unnoticed until the next day
// unless they went to Settings and asked.
const AUTOMATIC_CHECK_INTERVAL = 60 * 60 * 1000;
const CHECK_TIMEOUT = 20_000;
const DOWNLOAD_TIMEOUT = 5 * 60 * 1000;

type Target = "darwin-aarch64" | "darwin-x86_64" | "windows-x86_64";
type NoticePhase = "downloading" | "ready" | "downloadFailed" | "restartRequired";

export interface UpdateNotice {
  version: string;
  /** The version this update replaces. */
  from: string;
  notes: string | undefined;
  /** The manifest's notes for this and earlier versions, as received; see updateHistory(). */
  history: unknown;
  phase: NoticePhase;
}

function samePackage(current: Update, next: Update, target: Target): boolean {
  const asset = (update: Update) =>
    (update.rawJson.platforms as Record<string, { url?: string; signature?: string }> | undefined)?.[target];
  const original = asset(current);
  const offered = asset(next);
  return (
    current.version === next.version &&
    !!original?.url &&
    original.url === offered?.url &&
    !!original.signature &&
    original.signature === offered?.signature
  );
}

function closeUpdate(update: Update | null) {
  return update?.close().catch(() => undefined);
}

export function useDesktopUpdater(saveOpenDraft: () => Promise<boolean>) {
  const [target, setTarget] = useState<Target | null>(null);
  const [version, setVersion] = useState<string | null>(null);
  const [notice, setNotice] = useState<UpdateNotice | null>(null);
  const [checking, setChecking] = useState(false);
  const [installing, setInstalling] = useState(false);
  const downloaded = useRef<Update | null>(null);
  const operation = useRef(false);
  const restartRequired = notice?.phase === "restartRequired";

  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    void getVersion().then((value) => { if (active) setVersion(value); }).catch(() => {});
    if (isMobile) return () => { active = false; };
    void invoke<Target | null>("desktop_update_target")
      .then((value) => { if (active) setTarget(value); })
      .catch(() => {});
    return () => {
      active = false;
      void closeUpdate(downloaded.current);
      downloaded.current = null;
    };
  }, []);

  const checkForUpdate = useCallback(async (manual = false) => {
    if (!target || operation.current) return;
    if (restartRequired) {
      if (manual) toast.info(uiText("更新已安装，请在侧栏重启 Waft"));
      return;
    }
    operation.current = true;
    setChecking(true);
    try {
      const next = await check({ timeout: CHECK_TIMEOUT });
      const current = downloaded.current;
      if (current && next && samePackage(current, next, target)) {
        await closeUpdate(next);
        if (manual) toast.info(uiText("更新已下载，可在侧栏重启更新"));
        return;
      }
      downloaded.current = null;
      await closeUpdate(current);
      if (!next) {
        setNotice(null);
        if (manual) toast.success(uiText("Waft 已是最新版本"));
        return;
      }

      const details = {
        version: next.version,
        from: next.currentVersion,
        notes: next.body,
        history: (next.rawJson as { history?: unknown }).history,
      };
      setNotice({ ...details, phase: "downloading" });
      try {
        await next.download(undefined, { timeout: DOWNLOAD_TIMEOUT });
        downloaded.current = next;
        setNotice({ ...details, phase: "ready" });
        if (manual) toast.info(uiText("更新已下载，可在侧栏重启更新"));
      } catch {
        await closeUpdate(next);
        setNotice({ ...details, phase: "downloadFailed" });
      }
    } catch {
      if (manual) toast.error(uiText("无法检查更新，请稍后重试"));
    } finally {
      operation.current = false;
      setChecking(false);
    }
  }, [target, restartRequired]);

  useEffect(() => {
    if (!target || restartRequired) return;
    const initial = window.setTimeout(() => void checkForUpdate(), 5_000);
    const periodic = window.setInterval(() => void checkForUpdate(), AUTOMATIC_CHECK_INTERVAL);
    return () => {
      window.clearTimeout(initial);
      window.clearInterval(periodic);
    };
  }, [target, checkForUpdate, restartRequired]);

  const restartToUpdate = async () => {
    if (!target || !notice || operation.current) return;
    const candidate = downloaded.current;
    if (!candidate && notice.phase !== "restartRequired") return;
    operation.current = true;
    setInstalling(true);
    let reserved = false;
    try {
      if (candidate) {
        const offered = await check({ timeout: CHECK_TIMEOUT });
        const stillOffered = offered && samePackage(candidate, offered, target);
        await closeUpdate(offered);
        if (!stillOffered) {
          downloaded.current = null;
          await closeUpdate(candidate);
          setNotice(null);
          toast.info(uiText("这次更新已撤回或更换，请重新检查"));
          return;
        }
      }

      if (!await saveOpenDraft()) {
        toast.info(uiText("请等草稿或附件处理完成后再重启"));
        return;
      }
      reserved = await invoke<boolean>("reserve_desktop_update");
      if (!reserved) {
        toast.info(uiText("正在发信或处理邮箱账号，请稍后重启更新"));
        return;
      }

      if (candidate) {
        await candidate.install();
        downloaded.current = null;
        await closeUpdate(candidate);
        setNotice({ ...notice, phase: "restartRequired" });
      }
      // Windows is restarted by its installer. On macOS Waft restarts itself, in front:
      // Tauri's own restart reopens the app in the background, where it looks as if it
      // had not come back.
      if (target.startsWith("darwin-")) await invoke("restart_after_update");
    } catch {
      toast.error(uiText("更新未完成，请重试或从发布页下载"));
    } finally {
      if (reserved) await invoke("release_desktop_update").catch(() => {});
      operation.current = false;
      setInstalling(false);
    }
  };

  return {
    supported: target !== null,
    version,
    notice,
    checking,
    installing,
    checkForUpdate,
    restartToUpdate,
    openReleases: () => void openUrl(RELEASES_URL).catch(() => {
      toast.error(uiText("无法打开发布页"));
    }),
  };
}

export type DesktopUpdater = ReturnType<typeof useDesktopUpdater>;
