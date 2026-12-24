export const destinations = [
  "inbox", "starred", "snoozed", "sent", "drafts", "archive", "spam", "trash",
  "todos", "compose", "search", "ai", "settings", "folder", "flow", "unread", "attachments",
] as const;
export type Destination = typeof destinations[number];
export type Placement = "bottom" | "sidebar";
export type Shortcut = {
  id: string;
  target: Destination;
  icon: Destination;
  label: string;
  hidden: boolean;
  accountId?: string;
  folderId?: string;
};
export type Navigation = Record<Placement, Shortcut[]> & { swipeSidebar?: boolean; swipeDistance?: 44 | 68 | 96 };

export function shortcut(target: Destination, id: string): Shortcut {
  return { id, target, icon: target, label: "", hidden: false };
}

export function defaultNavigation(): Navigation {
  const list = (...names: Destination[]) => names.map((key) => shortcut(key, key));
  return {
    bottom: list("inbox", "todos", "compose", "ai", "settings"),
    sidebar: list("inbox", "starred", "snoozed", "todos", "sent", "drafts", "archive", "spam", "trash"),
  };
}

export function readNavigation(raw: string | null): Navigation {
  const defaults = defaultNavigation();
  if (!raw) return defaults;
  try {
    const saved = JSON.parse(raw);
    if ([44, 68, 96].includes(saved?.swipeDistance)) defaults.swipeDistance = saved.swipeDistance;
    if (typeof saved?.swipeSidebar === "boolean") defaults.swipeSidebar = saved.swipeSidebar;
    for (const bar of ["bottom", "sidebar"] as const) {
      if (!Array.isArray(saved?.[bar])) continue;
      const seen = new Set<string>();
      const list: Shortcut[] = [];
      for (const entry of saved[bar]) {
        if (!entry || typeof entry.id !== "string" || !entry.id || seen.has(entry.id) ||
            !destinations.includes(entry.target) || !destinations.includes(entry.icon) ||
            typeof entry.label !== "string" || typeof entry.hidden !== "boolean" ||
            (entry.accountId !== undefined && (typeof entry.accountId !== "string" || !entry.accountId)) ||
            (entry.target === "folder" && (!entry.accountId || typeof entry.folderId !== "string" || !entry.folderId))) {
          continue;
        }
        seen.add(entry.id);
        list.push(entry);
      }
      if (!saved[bar].length || list.length) defaults[bar] = list;
    }
    return defaults;
  } catch {
    return defaults;
  }
}

export function reorder<T>(items: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || to >= items.length || from >= items.length) return items;
  const copy = items.slice();
  copy.splice(to, 0, ...copy.splice(from, 1));
  return copy;
}

// Never resolve a missing target by display name or silently select a different mailbox.
export function canOpen(
  item: Shortcut,
  accounts: { id: string }[],
  folders: { id: string; accountId: string; isHidden: boolean }[],
): boolean {
  if (item.accountId && !accounts.some((a) => a.id === item.accountId)) return false;
  return item.target !== "folder" || folders.some((folder) =>
    folder.id === item.folderId && folder.accountId === item.accountId && !folder.isHidden);
}
