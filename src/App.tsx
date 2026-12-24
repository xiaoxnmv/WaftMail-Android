import { isAndroid, isMobile } from "@/lib/mobile";
import { useMobileUI } from "@/store/mobileUI";
import { MobileNavigation, closeDrawer } from "@/components/MobileNavigation";
import { useMobileBack } from "@/hooks/useMobileBack";
import { uiDiagnostic, uiText, useUiLanguage } from "@/i18n";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import * as Tooltip from "@radix-ui/react-tooltip";
import { AnimatePresence, MotionConfig, motion } from "motion/react";
import { Toaster, toast } from "sonner";
import { Sidebar } from "@/components/Sidebar";
import { MailConfirmation } from "@/components/MailConfirmation";
import { MessageList } from "@/components/MessageList";
import { ThreadReader } from "@/components/ThreadReader";
import { FlowView } from "@/components/FlowView";
import { useFirstRun } from "@/lib/firstRun";

const MobileComposer = lazy(() => import("@/components/ComposeWindow").then((m) => ({ default: m.ComposeWindow })));
const MailTodos = lazy(() =>
  import("@/components/MailTodos").then((m) => ({ default: m.MailTodos }))
);
const CommandPalette = lazy(() =>
  import("@/components/CommandPalette").then((m) => ({ default: m.CommandPalette }))
);
const MovePicker = lazy(() =>
  import("@/components/MovePicker").then((m) => ({ default: m.MovePicker }))
);
const AddAccountModal = lazy(() =>
  import("@/components/AddAccountModal").then((m) => ({ default: m.AddAccountModal }))
);
const FirstRunTour = lazy(() =>
  import("@/components/FirstRunTour").then((m) => ({ default: m.FirstRunTour }))
);
const SettingsModal = lazy(() =>
  import("@/components/SettingsModal").then((m) => ({
    default: m.SettingsModal,
  }))
);
import {
  DEFAULT_LIST_WIDTH,
  MIN_DETAIL_WIDTH,
  MIN_LIST_WIDTH,
  NARROW_BREAKPOINT,
  getLastRefreshStartedAt,
  refreshSyncedAccountSettings,
  captureView,
  trimInactiveCaches,
  useWaftmailStore,
  type SettingsTab,
} from "@/store/useWaftmailStore";
import { useHotkeys } from "@/hooks/useHotkeys";
import { useDesktopUpdater } from "@/hooks/useDesktopUpdater";
import { api } from "@/lib/tauri";
import { closeComposeWindows, onComposeFinished, onComposeRequested, onSettingsRequested } from "@/lib/composeWindow";
import { installDesktopContextMenu } from "@/lib/desktopContextMenu";
import { whatHoldsPage, restoredShowCompletedTodos } from "@/lib/releasedView";
import { readPagePlaces, pageHasOverlay, pageHasTypedText, pageIsWorking } from "@/lib/pageAtRest";
import { EASE_APPLE } from "@/lib/motion";
import { cn } from "@/lib/cn";
import type { SendResponse, SyncDataChange } from "@/types/mail";

export function App() {
  useUiLanguage();
  const settingsOpen = useWaftmailStore((s) => s.settingsOpen);
  const commandOpen = useWaftmailStore((s) => s.commandOpen);
  const moveOpen = useWaftmailStore((s) => s.movePicker !== null);
  const addAccountOpen = useWaftmailStore((s) => s.addAccountOpen);
  const tourActive = useFirstRun((s) => s.phase !== "done");
  const viewMode = useWaftmailStore((s) => s.viewMode);
  const listWidth = useWaftmailStore((s) => s.listWidth);
  const isNarrow = useWaftmailStore((s) => s.viewportWidth < NARROW_BREAKPOINT);
  const hasSelection = useWaftmailStore((s) => s.selectedThreadId !== null);
  const sourceMessageId = useWaftmailStore((s) => s.todoSelection?.messageId ?? s.searchMessageId);
  const accountId = useWaftmailStore((s) => s.activeAccountId);
  const isTodoView = viewMode === "todos";

  const [draggingDivider, setDraggingDivider] = useState(false);
  const [animatingReset, setAnimatingReset] = useState(false);
  // Settings stays mounted after its first use so its close animation can play.
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [commandLoaded, setCommandLoaded] = useState(false);
  const [moveLoaded, setMoveLoaded] = useState(false);
  const [addAccountLoaded, setAddAccountLoaded] = useState(false);
  const [tourLoaded, setTourLoaded] = useState(() => tourActive);
  const [showCompletedTodos, setShowCompletedTodos] = useState(restoredShowCompletedTodos);
  const extractMessageTodos = useCallback(async (accountId: string, messageId: string) => {
    const store = useWaftmailStore.getState();
    if (!store.aiConfig?.enabled) {
      store.setSettingsOpen(true, "ai");
      return;
    }
    const id = toast.loading(uiText("正在提取…"));
    try {
      const result = await api.extractMailTodos(accountId, messageId);
      if (result.scanned === 0) toast.info(uiText("这封邮件没有可提取的内容"), { id });
      else if (result.added === 0) toast.success(uiText("没有发现新的待办"), { id });
      else toast.success(uiText("新增 {0} 项待办", result.added), { id });
    } catch (reason) {
      toast.error(uiDiagnostic(reason), { id });
    }
  }, []);
  const containerRef = useRef<HTMLDivElement>(null);
  const listPaneRef = useRef<HTMLDivElement>(null);
  // Before an update restarts the app, every compose window saves its draft and closes.
  const updater = useDesktopUpdater(closeComposeWindows);
  // Read by the release request below, which is subscribed once.
  const releaseContext = useRef({ updatePending: false, showCompletedTodos: false });
  releaseContext.current = {
    updatePending:
      updater.checking ||
      updater.installing ||
      (updater.notice !== null && updater.notice.phase !== "downloadFailed"),
    showCompletedTodos,
  };

  const draft = useMobileUI((s) => s.draft);
  const sidebarClosed = useWaftmailStore((s) => s.sidebarCollapsed);
  const drawer = isMobile && isNarrow;
  useMobileBack();
  useHotkeys(updater.installing || !!draft);
  useEffect(() => isMobile ? undefined : installDesktopContextMenu(), []);

  useEffect(() => {
    if (settingsOpen) setSettingsLoaded(true);
  }, [settingsOpen]);
  useEffect(() => {
    if (commandOpen) setCommandLoaded(true);
  }, [commandOpen]);
  useEffect(() => {
    if (moveOpen) setMoveLoaded(true);
  }, [moveOpen]);
  useEffect(() => {
    if (addAccountOpen) setAddAccountLoaded(true);
  }, [addAccountOpen]);
  useEffect(() => {
    if (tourActive) setTourLoaded(true);
  }, [tourActive]);

  useEffect(() => {
    const { bootstrap, refreshAll, setSyncStatus, setViewportWidth, finishCompose, setSettingsOpen } =
      useWaftmailStore.getState();

    const booted = bootstrap().then(() => true, (e) => {
      toast.error(uiDiagnostic(e));
      return false;
    });
    // A new message asked for from the menu bar opens once the mailboxes are known, so it
    // starts from the right sender.
    const composeAsked = () => {
      void booted.then((ready) => {
        if (ready && !stopped) useWaftmailStore.getState().openCompose();
      });
    };
    const showDelivery = (result: Pick<SendResponse, "outcome" | "detail">) => {
      if (result.outcome === "sent") toast.success(uiDiagnostic(result.detail));
      else if (result.outcome === "uncertain") toast.warning(uiDiagnostic(result.detail));
      else toast.error(uiDiagnostic(result.detail));
    };
    const delivery = api.onDelivery(showDelivery);
    const aiConfigChanged = api.onAiConfigChanged((cfg) => useWaftmailStore.getState().setAiConfig(cfg));
    const syncListening = api.onSyncStatus((payload) => setSyncStatus(payload));
    // What happened while no page was there (its predecessor was released in the background,
    // or Waft started in the background): how sends ended, and where each account's sync
    // stands. Asked for only once this page is listening; from then on it hears them itself.
    const composeRequested = onComposeRequested(composeAsked);
    void Promise.all([delivery, syncListening, composeRequested])
      .then(() => isMobile ? null : api.takeMissedEvents())
      .then((missed) => {
        const deliveries = Array.isArray(missed?.deliveries) ? missed.deliveries : [];
        for (const result of deliveries) {
          if (typeof result?.outcome === "string" && typeof result.detail === "string") showDelivery(result);
        }
        if (missed?.composeRequested === true) composeAsked();
        const statuses = Array.isArray(missed?.syncStatuses) ? missed.syncStatuses : [];
        for (const status of statuses) {
          // Anything this page has heard itself by now is newer.
          if (typeof status?.accountId === "string" && typeof status.state === "string"
            && !(status.accountId in useWaftmailStore.getState().syncStatus)) setSyncStatus(status);
        }
      })
      .catch(() => {});
    let unlistenSync: (() => void) | undefined;
    let unlistenData: (() => void) | undefined;
    let stopped = false;
    const composeFinished = onComposeFinished((result) => {
      void finishCompose(result).catch((e) => toast.error(uiDiagnostic(e)));
    });
    const settingsRequested = onSettingsRequested((tab) => {
      setSettingsOpen(true, tab as SettingsTab);
      if (isMobile) return;
      void import("@tauri-apps/api/window").then(async ({ getCurrentWindow }) => {
        const win = getCurrentWindow();
        await win.unminimize();
        await win.setFocus();
      }).catch(() => {});
    });

    void syncListening.then((fn) => {
      if (stopped) fn();
      else unlistenSync = fn;
    });
    const accountSyncChanged = api.onAccountSyncChanged((accountsChanged) => {
      if (accountsChanged && !stopped) {
        void Promise.all([refreshSyncedAccountSettings(), refreshAll()]).catch(() => {});
      }
    });

    // Keep changes that arrive during a refresh for the next batch.
    let refreshTimer: number | undefined;
    let refreshActive = false;
    let refreshEverything = false;
    let announcedAt = 0;
    let syncChanges: SyncDataChange[] = [];
    const flushChanges = () => {
      if (stopped || refreshActive || (!refreshEverything && !syncChanges.length)) return;
      const changes = refreshEverything ? undefined : syncChanges;
      refreshEverything = false;
      syncChanges = [];
      if (getLastRefreshStartedAt() >= announcedAt) return;
      refreshActive = true;
      void refreshAll(changes).catch(() => {}).finally(() => {
        refreshActive = false;
        if (refreshTimer === undefined) flushChanges();
      });
    };
    void api
      .onDataChanged((change) => {
        announcedAt = performance.now();
        if (change) syncChanges.push(change);
        else refreshEverything = true;
        window.clearTimeout(refreshTimer);
        refreshTimer = window.setTimeout(() => {
          refreshTimer = undefined;
          flushChanges();
        }, 70);
      })
      .then((fn) => {
        if (stopped) fn();
        else unlistenData = fn;
      });

    let resizeFrame = 0;
    const onResize = () => {
      window.cancelAnimationFrame(resizeFrame);
      resizeFrame = window.requestAnimationFrame(() =>
        setViewportWidth(window.innerWidth)
      );
    };
    window.addEventListener("resize", onResize);
    // A window resized while the page started (a window manager placing it, say) sent its
    // event before anyone listened; read the width once now so the layout matches it.
    onResize();

    // A tap can start a cold activity or return to an existing editor. Never discard an
    // open draft or navigate on the basis of a URL from an external intent.
    let readingTap = false;
    const onNotification = () => {
      if (!isAndroid || stopped || readingTap || document.hidden || useMobileUI.getState().draft) return;
      readingTap = true;
      void booted.then(async (ready) => {
        if (!ready || stopped) return;
        const id = await api.takeNotificationTarget();
        if (id === null || stopped) return;
        const state = useWaftmailStore.getState();
        const detail = id ? await api.getThreadDetail(id) : null;
        if (stopped || useMobileUI.getState().draft) return;
        closeDrawer();
        state.setSettingsOpen(false);
        state.setViewMode("inbox");
        if (detail && state.accounts.some((a) => a.id === detail.summary.accountId)) {
          await state.selectAccount(detail.summary.accountId);
          if (useWaftmailStore.getState().activeAccountId === detail.summary.accountId) {
            await state.selectThread(id);
          }
        } else {
          await state.selectAccount(null);
          await api.syncAccount(null);
          await refreshAll();
        }
      }).catch((error) => toast.error(uiDiagnostic(error))).finally(() => { readingTap = false; });
    };
    // A foreground FCM hint refreshes the existing view without changing the selection.
    let checking = false;
    const onPush = () => {
      if (!isAndroid || stopped || checking) return;
      checking = true;
      const eligible = useWaftmailStore.getState().accounts.filter(a => a.provider !== "demo" && !a.needsReauth);
      void Promise.allSettled(eligible.map(account => api.syncAccount(account.id)))
        .then(() => { if (!stopped) return refreshAll(); })
        .catch(() => {}).finally(() => { checking = false; });
    };
    const onSynced = () => {
      if (isAndroid && !stopped) void refreshAll().catch(() => {});
    };
    window.addEventListener("waftmail:synced", onSynced);
    window.addEventListener("waftmail:push", onPush);
    window.addEventListener("waftmail:notification", onNotification);
    const unsubscribeMobile = useMobileUI.subscribe((next, before) => {
      if (before.draft && !next.draft) onNotification();
    });
    onNotification();
    let trimTimer: number | undefined;
    let hiddenAt = Date.now();
    const onVisibilityChange = () => {
      window.clearTimeout(trimTimer);
      trimTimer = undefined;
      if (!document.hidden) {
        onNotification();
        if (isAndroid && Date.now() - hiddenAt > 30_000) onPush();
      } else hiddenAt = Date.now();
      if (document.visibilityState === "hidden") {
        trimTimer = window.setTimeout(() => {
          trimTimer = undefined;
          trimInactiveCaches();
          void api.trimMemory().catch(() => {});
        }, 15_000);
      }
    };
    const reconnect = () => { if (!document.hidden) onPush(); };
    window.addEventListener("online", reconnect);
    document.addEventListener("visibilitychange", onVisibilityChange);

    // Hidden for a while: the backend asks whether this page can be released. It goes only
    // at rest, handing over what it shows; otherwise it stays and is asked again later.
    const releaseRequested = api.onReleaseRequested((turn) => {
      if (stopped) return;
      const state = useWaftmailStore.getState();
      const held = whatHoldsPage({
        listLoading: state.listStatus === "loading",
        overlayOpen:
          state.settingsOpen ||
          state.commandOpen ||
          state.addAccountOpen ||
          state.movePicker !== null ||
          pageHasOverlay(document),
        tourActive: useFirstRun.getState().phase !== "done",
        signingIn: state.reauthorizingId !== null,
        selectionCount: state.selectedIds.length,
        working: state.flowActionPending || pageIsWorking(document),
        updatePending: releaseContext.current.updatePending,
        typedText: pageHasTypedText(document),
      });
      if (held.length > 0) {
        // Stays; the backend notes why (for its log) and asks again later.
        void api.keepMainWindow(turn, held).catch(() => {});
        return;
      }
      const view = captureView({
        showCompletedTodos: releaseContext.current.showCompletedTodos,
        ...readPagePlaces(document),
      });
      void api.releaseMainWindow(view, turn).catch(() => {});
    });

    return () => {
      stopped = true;
      void releaseRequested.then((off) => off()).catch(() => {});
      void delivery.then((off) => off());
      void aiConfigChanged.then((off) => off()).catch(() => {});
      void composeFinished.then((off) => off());
      void settingsRequested.then((off) => off());
      void composeRequested.then((off) => off());
      void accountSyncChanged.then((off) => off()).catch(() => {});
      window.removeEventListener("waftmail:synced", onSynced);
      window.removeEventListener("waftmail:push", onPush);
      window.removeEventListener("waftmail:notification", onNotification);
      unsubscribeMobile();
      window.removeEventListener("online", reconnect);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.clearTimeout(trimTimer);
      window.removeEventListener("resize", onResize);
      window.cancelAnimationFrame(resizeFrame);
      window.clearTimeout(refreshTimer);
      unlistenSync?.();
      unlistenData?.();
    };
  }, []);

  useEffect(() => {
    if (!draggingDivider) return;
    document.body.style.cursor = "ew-resize";
    // Text and the mail iframes would otherwise swallow the pointer mid-drag.
    document.body.classList.add("waftmail-resizing");

    let pending = useWaftmailStore.getState().listWidth;
    let frame = 0;

    const onMouseMove = (e: MouseEvent) => {
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const maxList = Math.max(MIN_LIST_WIDTH, rect.width - MIN_DETAIL_WIDTH);
      pending = Math.round(
        Math.min(maxList, Math.max(MIN_LIST_WIDTH, e.clientX - rect.left))
      );
      // Resize the pane directly, once per frame; React only hears about the final width.
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        if (listPaneRef.current)
          listPaneRef.current.style.width = `${pending}px`;
      });
    };

    const onMouseUp = () => {
      useWaftmailStore.getState().setListWidth(pending);
      setDraggingDivider(false);
    };

    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
    return () => {
      window.cancelAnimationFrame(frame);
      document.body.style.cursor = "";
      document.body.classList.remove("waftmail-resizing");
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };
  }, [draggingDivider]);

  const handleResetListWidth = () => {
    setAnimatingReset(true);
    useWaftmailStore.getState().setListWidth(DEFAULT_LIST_WIDTH);
    window.setTimeout(() => setAnimatingReset(false), 220);
  };

  const closeOverlay = useCallback(() => {
    void useWaftmailStore.getState().selectThread(null);
  }, []);
  const list = isTodoView
    ? (
      <Suspense fallback={null}>
        <MailTodos key={accountId ?? "all"} accountId={accountId}
          showCompleted={showCompletedTodos} onShowCompleted={setShowCompletedTodos} />
      </Suspense>
    )
    : <MessageList />;

  return (
    <MotionConfig reducedMotion="user">
      <Tooltip.Provider>
        <div
          data-mobile-shell={isMobile ? (drawer ? "drawer" : "wide") : undefined}
          inert={updater.installing}
          className="h-screen w-screen flex overflow-hidden bg-transparent text-[var(--waftmail-ink)]"
        >
          {drawer && !sidebarClosed && (
            <button type="button" aria-label={uiText("收起侧栏")} className="mobile-scrim" onClick={closeDrawer} />
          )}
          {(!drawer || !sidebarClosed) && <Sidebar updater={updater} />}
          {isMobile && <MobileNavigation />}
          {draft && (
            <Suspense fallback={null}>
              <MobileComposer key={draft.draftId} draft={draft} embedded />
            </Suspense>
          )}

          <div inert={!!draft || (drawer && !sidebarClosed)}
            className="flex-1 flex min-w-0 min-h-0 relative overflow-hidden">
            <AnimatePresence mode="wait" initial={false}>
              {viewMode === "flow" ? (
                <motion.div
                  key="mode-flow"
                  initial={{ opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.16, ease: EASE_APPLE }}
                  className="flex-1 flex min-w-0 min-h-0"
                >
                  <FlowView />
                </motion.div>
              ) : (
                <motion.div
                  key="mode-inbox"
                  ref={containerRef}
                  initial={{ opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.16, ease: EASE_APPLE }}
                  className="flex-1 flex min-w-0 min-h-0 relative overflow-hidden"
                >
                  {isNarrow ? (
                    <AnimatePresence mode="wait" initial={false}>
                      {hasSelection ? (
                        <motion.div
                          key="narrow-detail"
                          initial={{ opacity: 0, x: 20 }}
                          animate={{ opacity: 1, x: 0 }}
                          exit={{ opacity: 0, x: 20 }}
                          transition={{ duration: 0.18, ease: EASE_APPLE }}
                          className="w-full h-full flex"
                        >
                          <ThreadReader isOverlay onCloseOverlay={closeOverlay} onExtractTodos={extractMessageTodos}
                            isTodoView={isTodoView} sourceMessageId={sourceMessageId} />
                        </motion.div>
                      ) : (
                        <motion.div
                          key="narrow-list"
                          initial={{ opacity: 0, x: -12 }}
                          animate={{ opacity: 1, x: 0 }}
                          exit={{ opacity: 0, x: -12 }}
                          transition={{ duration: 0.16, ease: EASE_APPLE }}
                          className="w-full h-full"
                        >
                          {list}
                        </motion.div>
                      )}
                    </AnimatePresence>
                  ) : (
                    <>
                      <div
                        ref={listPaneRef}
                        style={{
                          width: `${listWidth}px`,
                          minWidth: `${MIN_LIST_WIDTH}px`,
                          // Keep the reading pane usable when the window shrinks.
                          maxWidth: `max(${MIN_LIST_WIDTH}px, calc(100% - ${MIN_DETAIL_WIDTH}px))`,
                        }}
                        className={cn(
                          "shrink-0 h-full",
                          animatingReset &&
                            "transition-[width] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]"
                        )}
                      >
                        {list}
                      </div>

                      {/* Tactile Hairline Resizable Divider (1:1 live drag, double-click to smoothly reset) */}
                      <div
                        role="separator"
                        aria-orientation="vertical"
                        aria-label={uiText("调整邮件列表宽度")}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          setDraggingDivider(true);
                        }}
                        onDoubleClick={handleResetListWidth}
                        title={uiText("拖拽调整列宽，双击恢复默认宽度")}
                        className="group/div relative w-2 -mx-1 z-20 cursor-ew-resize flex items-center justify-center shrink-0"
                      >
                        <span
                          className={cn(
                            "h-8 w-[2px] rounded-full transition-all duration-150",
                            draggingDivider
                              ? "h-14 bg-[var(--waftmail-accent)] opacity-100"
                              : "bg-[var(--waftmail-border-strong)] opacity-0 group-hover/div:opacity-100"
                          )}
                        />
                      </div>

                      <ThreadReader onExtractTodos={extractMessageTodos} isTodoView={isTodoView}
                        sourceMessageId={sourceMessageId} />
                    </>
                  )}
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          <Suspense fallback={null}>
            {(commandOpen || commandLoaded) && <CommandPalette />}
            {(moveOpen || moveLoaded) && <MovePicker />}
            {(addAccountOpen || addAccountLoaded) && <AddAccountModal />}
            {(settingsOpen || settingsLoaded) && <SettingsModal updater={updater} />}
            {(tourActive || tourLoaded) && <FirstRunTour />}
          </Suspense>

          <MailConfirmation />
          <Toaster
            position={isMobile ? "top-center" : "bottom-right"}
            mobileOffset={isMobile ? { top: 12, left: 12, right: 12 } : undefined}
            offset={isMobile ? { top: 12 } : undefined}
            richColors
            closeButton
            toastOptions={{
              className: isMobile ? "mobile-toast" : undefined,
              style: {
                borderRadius: "12px",
                fontSize: "12.5px",
              },
            }}
          />
        </div>
      </Tooltip.Provider>
    </MotionConfig>
  );
}

export default App;
