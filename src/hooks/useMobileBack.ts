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
    let gesture: "open" | "close" | "back" = "back";
    const canSlide = () => {
      const s = useWaftmailStore.getState();
      const m = useMobileUI.getState();
      return s.viewportWidth < NARROW_BREAKPOINT && !m.chat && !m.draft && !m.editing && !m.all &&
        !s.settingsOpen && !s.commandOpen && !s.addAccountOpen && !s.movePicker &&
        !useMailConfirmation.getState().current && useFirstRun.getState().phase === "done" && !hasOpenLayer();
    };
    let tracking: HTMLElement | null = null;
    function finish(commit: boolean) {
      start = null;
      if (!tracking) return;
      const shell = tracking;
      tracking = null;
      const open = commit === (gesture === "open");
      const drawer = shell.querySelector<HTMLElement>(":scope > aside");
      const from = drawer?.getBoundingClientRect().left;
      delete shell.dataset.sliding;
      shell.style.removeProperty("--drawer-offset");
      shell.style.removeProperty("--drawer-shade");
      if (!open && useWaftmailStore.getState().viewportWidth < NARROW_BREAKPOINT) {
        useWaftmailStore.setState({ sidebarCollapsed: true });
      } else if (drawer && from != null && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
        drawer.animate([{ transform: "translateX(" + from + "px)" }, { transform: "translateX(0)" }],
          { duration: 180, easing: "ease-out" });
      }
    }
    function cancel() { finish(false); }
    function move(event: TouchEvent) {
      if (!start || gesture === "back") return;
      const touch = event.touches[0];
      if (event.touches.length !== 1 || !touch || event.defaultPrevented) return cancel();
      const dx = direction * (touch.clientX - start.clientX);
      const dy = Math.abs(touch.clientY - start.clientY);
      if (dy > 42 || (!tracking && dy > 10 && dy > dx)) return cancel();
      if (!tracking) {
        if (dx < 12 || !canSlide() || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
        tracking = document.querySelector<HTMLElement>('[data-mobile-shell="drawer"]');
        if (!tracking) return;
        tracking.dataset.sliding = "true";
        if (gesture === "open") useWaftmailStore.setState({ sidebarCollapsed: false });
      }
      const width = Math.min(innerWidth * .84, 328);
      const offset = Math.max(0, Math.min(width, gesture === "open" ? width - dx : dx));
      tracking.style.setProperty("--drawer-offset", -offset + "px");
      tracking.style.setProperty("--drawer-shade", String(1 - offset / width));
    }
    function begin(event: TouchEvent) {
      cancel();
      const first = event.touches[0];
      direction = first && first.clientX > window.innerWidth - 26 ? -1 : 1;
      const edge = first && (first.clientX < 26 || direction === -1);
      if (!first || event.touches.length !== 1 || event.defaultPrevented) return;
      gesture = "back";
      if (!edge) {
        const el = event.target;
        if (!(el instanceof Element) || !canSlide() || el.closest("input, textarea, select, [contenteditable=true]")) return;
        const s = useWaftmailStore.getState();
        if (!s.sidebarCollapsed && el.closest('[data-tour="sidebar"]')) {
          gesture = "close";
          direction = -1;
        } else if (s.sidebarCollapsed && !s.selectedIds.length && !s.selectedThreadId &&
          useMobileUI.getState().navigation.swipeSidebar !== false && el.closest('[data-waft-scroll="list"]')) {
          gesture = "open";
        } else return;
      }
      start = first;
    }
    function end(event: TouchEvent) {
      const touch = event.changedTouches[0];
      const s = useWaftmailStore.getState();
      const origin = start;
      const threshold = gesture === "open" ? useMobileUI.getState().navigation.swipeDistance ?? 68 : 68;
      if (!origin || !touch || event.defaultPrevented ||
          direction * (touch.clientX - origin.clientX) < threshold || Math.abs(touch.clientY - origin.clientY) > 42) return cancel();
      if (tracking) return finish(canSlide());
      start = null;
      if (gesture !== "back") {
        if (canSlide() && s.sidebarCollapsed === (gesture === "open")) s.toggleSidebar();
      } else if (needsBack()) back();
      else if (direction === 1 && canSlide() && s.sidebarCollapsed &&
        useMobileUI.getState().navigation.swipeSidebar !== false) s.toggleSidebar();
    }
    window.addEventListener("touchstart", begin, { passive: true });
    window.addEventListener("touchmove", move, { passive: true });
    window.addEventListener("touchend", end, { passive: true });
    window.addEventListener("touchcancel", cancel);
    return () => {
      portals?.disconnect();
      cleanups.forEach((cleanup) => cleanup());
      window.removeEventListener("touchstart", begin);
      cancel();
      window.removeEventListener("touchmove", move);
      window.removeEventListener("touchend", end);
      window.removeEventListener("touchcancel", cancel);
      history.length = 0;
      remove();
    };
  }, []);
}
