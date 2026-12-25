import { emit } from "@tauri-apps/api/event";
import { toast } from "sonner";
import "@/styles/index.css";
import "@/styles/mobile.css";
import { useMobileUI } from "@/store/mobileUI";
import { useFirstRun } from "@/lib/firstRun";
import { api, type AndroidSync } from "@/lib/tauri";
import { useWaftmailStore } from "@/store/useWaftmailStore";
export { mount, clickLetter, state, reply, latestDraft } from "./unread-reader";

api.listAllowedImageSenders = async () => [];
api.getCacheStats = async () => [3, 12345];
api.getAiConfig = async () => ({ enabled: false, hasApiKey: false, providerPreset: "custom",
  baseUrl: "", model: "", autoAnalyzePhishing: false });
export function instantFixture(enabled: boolean) {
  const state = useWaftmailStore.getState();
  useWaftmailStore.setState({
    settings: { ...state.settings, newMailNotifications: enabled },
    accounts: state.accounts.map(a => ({ ...a, provider: enabled ? "customImap" : "demo", authMethod: enabled ? "password" : "demo", needsReauth: false })),
  });
}
let scheduled: AndroidSync = {
  listening: ["unread-fixture"], starting: false, liveFailed: false, alertsAllowed: true,
  online: true, onWifi: true, continuous: false, liveActive: false, enabled: true,
  live: true, minutes: 15, wifi: false, excluded: [], scheduled: true, pending: false, last: 0, result: 0,
};
api.androidSync = async (action, options) => {
  if (action === "save" && options) {
    scheduled = { ...options, scheduled: options.enabled,
      continuous: options.enabled && options.continuous, liveActive: options.enabled && options.liveActive };
  }
  if (action === "startLive") scheduled = { ...scheduled, continuous: true, liveActive: true };
  if (action === "stopLive") scheduled = { ...scheduled, continuous: false, liveActive: false };
  return scheduled;
};
export function schedule() { return scheduled; }
let preview: string | undefined;
api.printMail = async (html: string) => { preview = html; };
export function printPreview() { return preview; }

export function draft() {
  return useMobileUI.getState().draft;
}

export function navigation() {
  return useMobileUI.getState().navigation;
}

export function replayTour() {
  const state = useWaftmailStore.getState();
  useWaftmailStore.setState({ settings: { ...state.settings, newMailNotifications: true } });
  api.notificationPermission = () => new Promise((resolve) =>
    setTimeout(() => resolve("notDetermined"), 450));
  useFirstRun.getState().replayTour();
}
export function finishTour() {
  useFirstRun.getState().finishTour();
}

export function delivery() {
  return emit("waftmail://delivery", { outcome: "sent", detail: "Delivered fixture" });
}
export function longNotice() {
  toast.error("暂时无法完成同步，请检查邮箱服务器设置后再重新连接。", {
    description: "very-long-address-" + "mailbox".repeat(12) + "@example.test",
    duration: Infinity,
    action: { label: "重新连接并同步邮箱", onClick: () => {} },
  });
}
export function notices() {
  toast.message("Settings saved");
  toast.error("Mailbox offline");
  toast.warning("Try again");
}
export function dismissDelivery() { toast.dismiss(); }
export function configureChat() {
  useWaftmailStore.getState().setAiConfig({ enabled: true, providerPreset: "custom",
    baseUrl: "https://model.example.test/v1", model: "Fixture", hasApiKey: true, autoAnalyzePhishing: false });
  api.aiChat = (question, history) => ({
    result: Promise.resolve(history.length ? history[0][1] + " / " + question : "Answer " + question),
    stop: () => {},
  });
}

export function navigate(role: string) {
  return useWaftmailStore.getState().selectFolder(role);
}
export function folder() { return useWaftmailStore.getState().activeFolderRole; }
export function swipe(selector: string, from: number, to: number, dy = 0, cancel = false) {
  const target = document.querySelector(selector)!;
  for (const [name, clientX, clientY] of [["touchstart", from, 240], ["touchmove", to, 240 + dy], [cancel ? "touchcancel" : "touchend", to, 240 + dy]] as const) {
    const event = new Event(name, { bubbles: true });
    const touches = [{ clientX, clientY }];
    Object.assign(event, { touches, changedTouches: touches });
    target.dispatchEvent(event);
  }
}
export function edgeBack() {
  for (const [name, clientX] of [["touchstart", 8], ["touchend", 125]] as const) {
    const event = new Event(name, { bubbles: true });
    const touches = [{ clientX, clientY: 240 }];
    Object.assign(event, { touches, changedTouches: touches });
    window.dispatchEvent(event);
  }
}
