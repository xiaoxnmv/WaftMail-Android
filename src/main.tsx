import { isMobile } from "@/lib/mobile";
import { restoreMobilePreferences } from "@/store/mobileUI";
import { uiDiagnostic, uiText, useUiLanguage } from "@/i18n";
import { Component, StrictMode, lazy, Suspense, useEffect, useState, type ErrorInfo, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { api, type StartupIssue } from "@/lib/tauri";
import { installIntroDevTools, startLaunchIntro } from "@/lib/launchIntro";
import { forgetFirstRun, useFirstRun } from "@/lib/firstRun";
import { isComposeWindow } from "@/lib/composeWindow";
import { loadSettings, restoreView } from "@/store/useWaftmailStore";
import { parseReleasedView } from "@/lib/releasedView";
import { applyWindowsAppearance } from "@/lib/windowsAppearance";
import "./styles/index.css";
import "./styles/mobile.css";

const App = lazy(() => import("./App"));

applyWindowsAppearance(document.documentElement, navigator.platform);
if (isMobile) {
  document.documentElement.dataset.windowPlatform = "mobile";
} else if (/^Linux/i.test(navigator.platform)) {
  document.documentElement.dataset.windowPlatform = "linux";
}

interface ErrorBoundaryState {
  error: Error | null;
}

class AppErrorBoundary extends Component<
  { children: ReactNode },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Waft render error:", error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="h-screen w-screen flex items-center justify-center bg-[var(--waftmail-paper)] text-[var(--waftmail-ink)] p-6">
          <div className="max-w-md w-full rounded-2xl border border-[var(--waftmail-border)] bg-[var(--waftmail-surface)] p-5 shadow-lg space-y-3">
            <div className="text-[14px] font-semibold">{uiText("界面渲染遇到异常")}</div>
            <p className="text-[12px] text-[var(--waftmail-ink-2)] font-mono break-all bg-[var(--waftmail-wash)] rounded-lg p-2.5">
              {this.state.error.message || String(this.state.error)}
            </p>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="rounded-lg bg-[var(--waftmail-accent)] text-white px-3.5 py-1.5 text-[12px] font-medium cursor-default"
              >
                {uiText("重新加载")}
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

// Taken once however often the effect below runs (React runs it twice in development).
let handedOver: Promise<ReturnType<typeof parseReleasedView>> | undefined;
const takeHandedOverView = () =>
  isMobile ? Promise.resolve(null) : (handedOver ??= api.takeReleasedView().then(parseReleasedView, () => null));

function StartupGate() {
  useUiLanguage();
  const [issue, setIssue] = useState<StartupIssue | null>();
  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      api.getStartupIssue(),
      // The page this one replaces, if it was released in the background, left its view.
      takeHandedOverView(),
      loadSettings().catch(() => {}),
      restoreMobilePreferences(),
    ]).then(
      ([result, released]) => {
        if (cancelled) return;
        if (released) restoreView(released);
        if (!result) {
          const firstRun = useFirstRun.getState();
          if (firstRun.phase === "intro") startLaunchIntro(firstRun.finishIntro);
        }
        setIssue(result);
      },
      (error) => {
        if (!cancelled) setIssue({ stage: uiText("连接桌面程序"), detail: String(error) });
      }
    );
    return () => { cancelled = true; };
  }, []);

  if (issue === undefined) return null;
  if (!issue) {
    return (
      <Suspense fallback={null}>
        <App />
      </Suspense>
    );
  }
  return (
    <main className="h-screen w-screen flex items-center justify-center bg-[var(--waftmail-paper)] text-[var(--waftmail-ink)] p-6">
      <section role="alert" className="max-w-lg w-full rounded-2xl border border-[var(--waftmail-border)] bg-[var(--waftmail-surface)] p-5 shadow-lg space-y-3 select-text">
        <h1 className="text-[16px] font-semibold">{uiText("本地邮件数据无法打开")}</h1>
        <p className="text-[13px] text-[var(--waftmail-ink-2)]">{uiText("{0}失败。{1}", uiDiagnostic(issue.stage), uiDiagnostic(issue.detail))}</p>
        {issue.databasePath && (
          <code className="block break-all rounded-lg bg-[var(--waftmail-wash)] p-2.5 text-[12px]">{issue.databasePath}</code>
        )}
        <p className="text-[13px] text-[var(--waftmail-ink-2)]">
          {uiText("请完全退出 Waft，检查数据目录权限。如需从备份恢复，请先保留当前数据文件，再重新打开 Waft。")}
        </p>
      </section>
    </main>
  );
}

// A window opened to write one message loads only the compose screen.
const ComposeWindowRoot = lazy(() =>
  import("@/components/ComposeWindow").then((m) => ({ default: m.ComposeWindowRoot }))
);
const composeWindow = isComposeWindow();

if (!composeWindow && import.meta.env.DEV) installIntroDevTools(forgetFirstRun);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <AppErrorBoundary>
      {composeWindow ? (
        <Suspense fallback={null}>
          <ComposeWindowRoot />
        </Suspense>
      ) : (
        <StartupGate />
      )}
    </AppErrorBoundary>
  </StrictMode>
);
