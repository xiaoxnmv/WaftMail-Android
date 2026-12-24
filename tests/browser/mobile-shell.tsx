import "@/styles/index.css";
import "@/styles/mobile.css";
import { useMobileUI } from "@/store/mobileUI";
import { useFirstRun } from "@/lib/firstRun";
import { api } from "@/lib/tauri";
import { useWaftmailStore } from "@/store/useWaftmailStore";
export { mount, clickLetter, state, reply, latestDraft } from "./unread-reader";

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
