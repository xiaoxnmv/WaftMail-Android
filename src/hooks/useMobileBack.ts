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

type MailState = ReturnType<typeof useWaftmailStore.getState>;
function page(s: MailState) {
  const { activeAccountId, activeFolderId, activeFolderRole, viewMode, onlyUnread, hasAttachment, triageFilter } = s;
  return { activeAccountId, activeFolderId, activeFolderRole, viewMode, onlyUnread, hasAttachment, triageFilter };
}
type Page = ReturnType<typeof page>;
const history: Array<{ page: Page; thread: string | null }> = [];
let returning = false;

function root(s: MailState) {
  return s.viewMode === "inbox" && s.activeFolderRole === "inbox" && !s.activeFolderId &&
    !s.activeAccountId && !s.onlyUnread && !s.hasAttachment && !s.triageFilter;
}

function remember(next: MailState, prev: MailState) {
  if (returning) return;
  const from = page(prev);
  if ((Object.keys(from) as (keyof Page)[]).every(key => from[key] === next[key])) return;
  if (root(next)) history.length = 0;
  else {
    history.push({ page: from, thread: prev.selectedThreadId });
    if (history.length > 32) history.shift();
  }
}

async function previousPage() {
  if (returning) return;
  returning = true;
  const s = useWaftmailStore.getState();
  try {
    let previous = history.pop();
    while (previous?.page.activeAccountId && !s.accounts.some(a => a.id === previous?.page.activeAccountId)) {
      previous = history.pop();
    }
    const target = previous?.page;
    const account = target?.activeAccountId ?? null;
    if (account !== s.activeAccountId) await s.selectAccount(account);
    useWaftmailStore.setState({ onlyUnread: target?.onlyUnread ?? false,
      hasAttachment: target?.hasAttachment ?? false, triageFilter: target?.triageFilter ?? null });
    await s.selectFolder(target?.activeFolderRole ?? "inbox", target?.activeFolderId);
    if (target && target.viewMode !== "inbox") s.setViewMode(target.viewMode);
    if (previous?.thread && useWaftmailStore.getState().threads.some(t => t.id === previous?.thread)) {
      await s.selectThread(previous.thread);
    }
  } finally {
    returning = false;
  }
}

function needsBack() {
  const s = useWaftmailStore.getState();
  const mobile = useMobileUI.getState();
  return !!(mobile.chat || mobile.draft || mobile.editing || mobile.all || useMailConfirmation.getState().current ||
    s.addAccountOpen || s.commandOpen || s.settingsOpen || s.movePicker || s.selectedIds.length ||
    s.selectedThreadId || !root(s) || useFirstRun.getState().phase === "tour" ||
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
  if (mobile.chat) return useMobileUI.setState({ chat: false });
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
  if (s.viewMode === "flow") return void previousPage();
  const preview = document.querySelector<HTMLElement>("[data-attachment-preview]");
  if (preview) return preview.click();
  if (s.selectedThreadId) return void s.selectThread(null);
  if (!root(s)) void previousPage();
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
    const cleanups = [useMobileUI.subscribe(update), useWaftmailStore.subscribe(remember), useWaftmailStore.subscribe(update),
      useMailConfirmation.subscribe(update), useFirstRun.subscribe(update)];
    // Radix portals can also open at the inbox root without a store change.
    const portals = isAndroid ? new MutationObserver(update) : undefined;
    portals?.observe(document.body, { childList: true });
    update();
    let start: Touch | null = null;
    let direction = 1;
    function cancel() { start = null; }
    function begin(event: TouchEvent) {
      const first = event.touches[0];
      direction = first && first.clientX > window.innerWidth - 26 ? -1 : 1;
      const edge = first && (first.clientX < 26 || direction === -1);
      start = edge && event.touches.length === 1 && !event.defaultPrevented ? first : null;
    }
    function end(event: TouchEvent) {
      const touch = event.changedTouches[0];
      const s = useWaftmailStore.getState();
      const origin = start;
      cancel();
      if (!origin || !touch || event.defaultPrevented ||
          direction * (touch.clientX - origin.clientX) < 68 || Math.abs(touch.clientY - origin.clientY) > 42) return;
      if (needsBack()) back();
      else if (direction === 1 && s.viewportWidth < NARROW_BREAKPOINT && s.sidebarCollapsed) s.toggleSidebar();
    }
    window.addEventListener("touchstart", begin, { passive: true });
    window.addEventListener("touchend", end, { passive: true });
    window.addEventListener("touchcancel", cancel);
    return () => {
      portals?.disconnect();
      cleanups.forEach((cleanup) => cleanup());
      window.removeEventListener("touchstart", begin);
      window.removeEventListener("touchend", end);
      window.removeEventListener("touchcancel", cancel);
      history.length = 0;
      remove();
    };
  }, []);
}
