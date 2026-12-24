import { emit } from "@tauri-apps/api/event";
import { toast } from "sonner";
import "@/styles/index.css";
import "@/styles/mobile.css";
import { useMobileUI } from "@/store/mobileUI";
import { useFirstRun } from "@/lib/firstRun";
import { api } from "@/lib/tauri";
import { useWaftmailStore } from "@/store/useWaftmailStore";
export { mount, clickLetter, state, reply, latestDraft } from "./unread-reader";

api.getAiConfig = async () => ({ enabled: false, hasApiKey: false, providerPreset: "custom",
  baseUrl: "", model: "", autoAnalyzePhishing: false });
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
export function edgeBack() {
  for (const [name, clientX] of [["touchstart", 8], ["touchend", 125]] as const) {
    const event = new Event(name, { bubbles: true });
    const touches = [{ clientX, clientY: 240 }];
    Object.assign(event, { touches, changedTouches: touches });
    window.dispatchEvent(event);
  }
}
