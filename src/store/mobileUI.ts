import { create } from "zustand";
import type { ComposeDraft } from "@/types/mail";
import { isMobile } from "@/lib/mobile";
import { api } from "@/lib/tauri";
import { useFirstRun } from "@/lib/firstRun";
import { readNavigation, type Navigation, type Placement } from "@/lib/mobileNavigation";

const storageKey = "waftmail.mobile.navigation.v1";
function load() {
  try {
    return readNavigation(isMobile ? localStorage.getItem(storageKey) : null);
  } catch {
    return readNavigation(null);
  }
}

export const useMobileUI = create<{
  draft: ComposeDraft | null;
  editing: Placement | null;
  all: boolean;
  chat: boolean;
  navigation: Navigation;
}>(() => ({ draft: null, editing: null, all: false, chat: false, navigation: load() }));

// Android may discard WebView writes when the process ends. Restore from SQLite
// before deciding whether to show the welcome screen. Import earlier WebView settings once.
let restored: Promise<void> | undefined;
export function restoreMobilePreferences() {
  if (!isMobile) return;
  return restored ??= restore();
}

async function restore() {
  const saved = await api.getMobilePreferences().catch(() => null);
  if (saved?.navigation) {
    useMobileUI.setState({ navigation: readNavigation(JSON.stringify(saved.navigation)) });
  }
  const phase = useFirstRun.getState().phase;
  if (saved?.tourDone) useFirstRun.setState({ phase: "done" });
  else if (saved?.introDone && phase === "intro") useFirstRun.setState({ phase: "waiting" });
  if (saved) {
    let legacy = null;
    try { legacy = localStorage.getItem(storageKey); } catch { /* unavailable */ }
    const navigation = !saved.navigation && legacy ? readNavigation(legacy) : undefined;
    const introDone = phase !== "intro" && !saved.introDone;
    const tourDone = phase === "done" && !saved.tourDone;
    if (navigation || introDone || tourDone) {
      await api.saveMobilePreferences({ navigation, introDone, tourDone }).catch(() => {});
    }
  }
  useFirstRun.subscribe(({ phase }, prev) => {
    if (phase === prev.phase || (phase !== "waiting" && phase !== "done")) return;
    void api.saveMobilePreferences({ introDone: true, tourDone: phase === "done" }).catch(() => {});
  });
}

export async function saveNavigation(navigation: Navigation) {
  await api.saveMobilePreferences({ navigation });
  try { localStorage.setItem(storageKey, JSON.stringify(navigation)); } catch { /* SQLite already saved */ }
  useMobileUI.setState({ navigation, editing: null });
}
