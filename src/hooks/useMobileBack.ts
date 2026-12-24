import { useEffect } from "react";
import { onBackButtonPress } from "@tauri-apps/api/app";
import { isAndroid, isMobile } from "@/lib/mobile";
import { useFirstRun } from "@/lib/firstRun";
import { useMailConfirmation } from "@/lib/mailConfirmation";
import { NARROW_BREAKPOINT, useWaftmailStore } from "@/store/useWaftmailStore";
import { useMobileUI } from "@/store/mobileUI";

function hasOpenLayer() {
  return !!document.querySelector(
    '[data-radix-popper-content-wrapper] [data-state="open"], [data-ignore-keyboard] > [role="dialog"][data-state="open"]'
  );
}

function needsBack() {
  const s = useWaftmailStore.getState();
  const mobile = useMobileUI.getState();
  return !!(mobile.draft || mobile.editing || mobile.all || useMailConfirmation.getState().current ||
    s.addAccountOpen || s.commandOpen || s.settingsOpen || s.movePicker || s.selectedIds.length ||
    s.selectedThreadId || s.viewMode !== "inbox" || useFirstRun.getState().phase === "tour" ||
    (s.viewportWidth < NARROW_BREAKPOINT && !s.sidebarCollapsed) || hasOpenLayer());
}

function back() {
  const s = useWaftmailStore.getState();
  const mobile = useMobileUI.getState();
  const confirmation = useMailConfirmation.getState().current;
  if (confirmation) return confirmation.finish(false);
  if (hasOpenLayer()) {
    // Let Radix dismiss its topmost layer, preserving the parent and its close guards.
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    return;
  }
  if (mobile.editing || mobile.all) return useMobileUI.setState({ editing: null, all: false });
  if (s.addAccountOpen) return s.setAddAccountOpen(false);
  if (s.settingsOpen) return s.setSettingsOpen(false);
  if (s.commandOpen) return s.setCommandOpen(false);
  if (s.movePicker) return s.closeMovePicker();
  if (useFirstRun.getState().phase === "tour") return useFirstRun.getState().finishTour();
  if (mobile.draft) {
    window.dispatchEvent(new Event("waftmail:compose-back"));
    return;
  }
  if (!s.sidebarCollapsed && s.viewportWidth < NARROW_BREAKPOINT) return s.toggleSidebar();
  if (s.selectedIds.length) return s.clearSelection();
  if (s.viewMode === "flow") return s.setViewMode("inbox");
  const preview = document.querySelector<HTMLElement>("[data-attachment-preview]");
  if (preview) return preview.click();
  if (s.selectedThreadId) return void s.selectThread(null);
  if (s.viewMode === "todos") s.setViewMode("inbox");
}

export function useMobileBack() {
  useEffect(() => {
    if (!isMobile) return;
    // At the inbox root give Back to Android, which can background the app normally.
    let listener: ReturnType<typeof onBackButtonPress> | undefined;
    const remove = () => {
      void listener?.then((handle) => handle.unregister()).catch(() => {});
      listener = undefined;
    };
    const update = () => {
      if (!isAndroid) return;
      if (needsBack()) listener ??= onBackButtonPress(back);
      else if (listener) remove();
    };
    const cleanups = [useMobileUI.subscribe(update), useWaftmailStore.subscribe(update),
      useMailConfirmation.subscribe(update), useFirstRun.subscribe(update)];
    // Radix portals can also open at the inbox root without a store change.
    const portals = isAndroid ? new MutationObserver(update) : undefined;
    portals?.observe(document.body, { childList: true });
    update();
    let start: Touch | null = null;
    function begin(event: TouchEvent) {
      const first = event.touches[0];
      start = first && first.clientX < 32 && event.touches.length === 1 && !needsBack() ? first : null;
    }
    function end(event: TouchEvent) {
      const touch = event.changedTouches[0];
      const s = useWaftmailStore.getState();
      if (start && touch && touch.clientX - start.clientX > 60 &&
          Math.abs(touch.clientY - start.clientY) < 42 && !needsBack() &&
          s.viewportWidth < NARROW_BREAKPOINT && s.sidebarCollapsed) s.toggleSidebar();
      start = null;
    }
    window.addEventListener("touchstart", begin, { passive: true });
    window.addEventListener("touchend", end, { passive: true });
    return () => {
      portals?.disconnect();
      cleanups.forEach((cleanup) => cleanup());
      window.removeEventListener("touchstart", begin);
      window.removeEventListener("touchend", end);
      remove();
    };
  }, []);
}
