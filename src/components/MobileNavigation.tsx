import { useEffect, useRef, useState } from "react";
import {
  Archive, ArrowDown, ArrowUp, Clock, Layers, Mail, Paperclip, Eye, EyeOff, FileText, FolderOpen, GripVertical,
  Inbox, LayoutGrid, ListTodo, Menu, Pencil, Plus, Search, Send, Settings, ShieldAlert,
  Sparkles, SquarePen, Star, Trash2, X,
} from "lucide-react";
import { toast } from "sonner";
import { uiText, uiDiagnostic, useUiLanguage } from "@/i18n";
import { canOpen, defaultNavigation, destinations, reorder, shortcut, type Destination,
  type Placement, type Shortcut } from "@/lib/mobileNavigation";
import { useMobileUI, saveNavigation } from "@/store/mobileUI";
import { NARROW_BREAKPOINT, useWaftmailStore, useWaftmailSelect } from "@/store/useWaftmailStore";
import { api } from "@/lib/tauri";
import { folderPath } from "@/lib/mailboxOrganization";
import type { Folder } from "@/types/mail";
import { aiReady } from "@/lib/aiPresets";
import { MobileChat } from "./MobileChat";
import { ModalDialog } from "./ModalDialog";

const icons = {
  inbox: Inbox, starred: Star, snoozed: Clock, sent: Send, drafts: FileText, archive: Archive,
  spam: ShieldAlert, trash: Trash2, todos: ListTodo, compose: SquarePen, search: Search,
  ai: Sparkles, settings: Settings, folder: FolderOpen,
  flow: Layers, unread: Mail, attachments: Paperclip,
};
const titles: Record<Destination, string> = {
  inbox: "收件箱", starred: "星标邮件", snoozed: "稍后处理", sent: "已发送", drafts: "草稿箱",
  archive: "归档邮件", spam: "垃圾邮件", trash: "废纸篓", todos: "待办事项", compose: "写邮件",
  search: "搜索", ai: "AI", settings: "设置", folder: "文件夹",
  flow: "逐封处理", unread: "未读", attachments: "有附件",
};
const canPinAccount = (target: Destination) => !["ai", "settings", "search"].includes(target);
const edit = (editing: Placement) => useMobileUI.setState({ editing, all: false });
export function closeDrawer() {
  if (useWaftmailStore.getState().viewportWidth < NARROW_BREAKPOINT) {
    useWaftmailStore.setState({ sidebarCollapsed: true });
  }
}

async function navigate(item: Shortcut) {
  const { target, accountId, folderId } = item;
  const state = useWaftmailStore.getState();
  const folders = target === "folder" ? await api.listFolders(accountId!) : [];
  if (!canOpen(item, useWaftmailStore.getState().accounts, folders)) {
    toast.error(uiText("此入口已失效，请重新选择邮箱或文件夹"));
    return;
  }
  closeDrawer();
  useMobileUI.setState({ all: false });
  if (target === "compose") return state.openCompose({ accountId });
  if (target === "settings") return state.setSettingsOpen(true);
  if (target === "search") return state.setCommandOpen(true);
  if (target === "ai") {
    const config = state.aiConfig;
    if (!aiReady(config) || !config?.model.trim() || !config.baseUrl.trim()) {
      return state.setSettingsOpen(true, "ai");
    }
    useMobileUI.setState({ chat: true });
    return;
  }
  if (accountId && accountId !== state.activeAccountId) {
    await state.selectAccount(accountId);
    if (useWaftmailStore.getState().activeAccountId !== accountId) return;
  }
  if (target === "todos") return state.setViewMode("todos");
  if (target === "flow") {
    await state.selectFolder("inbox");
    return state.setViewMode("flow");
  }
  if (target === "unread" || target === "attachments") {
    const current = useWaftmailStore.getState();
    if (current.viewMode !== "inbox") current.setViewMode("inbox");
    if (current.selectedThreadId) await current.selectThread(null);
    return target === "unread" ? current.toggleFilterUnread() : current.toggleFilterAttachment();
  }
  if (target === "folder") return state.selectFolder("label", folderId);
  return state.selectFolder(target);
}

function Links({ items }: { items: Shortcut[] }) {
  useUiLanguage();
  const { onlyUnread, hasAttachment } = useWaftmailSelect("onlyUnread", "hasAttachment");
  const { viewMode, activeFolderRole, activeFolderId, activeAccountId, folders, accounts } =
    useWaftmailSelect("viewMode", "activeFolderRole", "activeFolderId", "activeAccountId", "folders", "accounts");
  return items.filter((item) => !item.hidden).map((item) => {
    const Icon = icons[item.icon];
    const active = (!item.accountId || item.accountId === activeAccountId) &&
      (viewMode !== "inbox" ? item.target === viewMode :
        item.target === "unread" ? onlyUnread : item.target === "attachments" ? hasAttachment :
        activeFolderId ? item.folderId === activeFolderId : item.target === activeFolderRole);
    const label = item.label || uiText(titles[item.target]);
    const account = accounts.find((a) => a.id === item.accountId);
    const count = item.target === "inbox" || item.target === "drafts"
      ? folders.filter((f) => f.role === item.target && (!item.accountId || f.accountId === item.accountId))
        .reduce((n, f) => n + (item.target === "inbox" ? f.unreadCount : f.totalCount), 0) : 0;
    return (
      <button key={item.id} type="button" aria-current={active ? "page" : undefined}
        title={account ? label + " · " + account.email : label}
        onClick={() => void navigate(item).catch((error) => toast.error(uiDiagnostic(error)))}>
        <Icon size={19} aria-hidden />
        <span>{label}{account && <em className="mobile-account-hint">{account.email}</em>}</span>
        {count > 0 && <small>{count > 99 ? "99+" : count}</small>}
      </button>
    );
  });
}

export function MobileSidebarLinks() {
  const sidebar = useMobileUI((s) => s.navigation.sidebar);
  return (
    <div className="mobile-links">
      <Links items={sidebar} />
      <button type="button" className="mobile-all-link" onClick={() => useMobileUI.setState({ all: true })}>
        <LayoutGrid size={19} />{uiText("全部功能")}
      </button>
      <button type="button" onClick={() => edit("sidebar")}>
        <Pencil size={19} />{uiText("自定义导航")}
      </button>
    </div>
  );
}

export function MobileNavigation() {
  const { bottom } = useMobileUI((s) => s.navigation);
  const editing = useMobileUI((s) => s.editing);
  const chat = useMobileUI((s) => s.chat);
  const all = useMobileUI((s) => s.all);
  const collapsed = useWaftmailStore((s) => s.sidebarCollapsed);
  const toggle = useWaftmailStore((s) => s.toggleSidebar);
  return (
    <>
      <nav className="mobile-bar" aria-label={uiText("底部导航")}>
        <button type="button" data-tour="mobile-menu" onClick={toggle} aria-expanded={!collapsed}
          aria-label={uiText(collapsed ? "展开侧栏" : "收起侧栏")}><Menu size={21} /></button>
        <div className="mobile-tabs"><Links items={bottom} /></div>
        <button type="button" data-tour="mobile-features" onClick={() => useMobileUI.setState({ all: true })}
          aria-label={uiText("全部功能")}><LayoutGrid size={20} /></button>
      </nav>
      {chat && <MobileChat />}
      {editing && <NavigationEditor initial={editing} />}
      {all && (
        <ModalDialog open onOpenChange={() => useMobileUI.setState({ all: false })}
          label={uiText("全部功能")} backdropClassName="z-[225] bg-black/30" panelClassName="mobile-picker">
          <div className="mobile-section-title"><strong>{uiText("全部功能")}</strong>
            <button type="button" onClick={() => useMobileUI.setState({ all: false })} aria-label={uiText("关闭")}><X size={18} /></button>
          </div>
          <div className="mobile-links mobile-grid">
            <Links items={destinations.filter((d) => d !== "folder").map((d) => shortcut(d, d))} />
          </div>
          <button type="button" className="mobile-accent" onClick={() => edit("bottom")}>{uiText("自定义导航")}</button>
        </ModalDialog>
      )}
    </>
  );
}

function NavigationEditor({ initial }: { initial: Placement }) {
  const [bar, setBar] = useState(initial);
  const [nav, setNav] = useState(useMobileUI.getState().navigation);
  const [expanded, setExpanded] = useState<string>();
  const accounts = useWaftmailStore((s) => s.accounts);
  const [folders, setFolders] = useState<Folder[]>([]);
  const rows = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: string; pointer: number } | null>(null);
  const items = nav[bar];
  const resetBar = () => {
    const next = { ...nav, [bar]: defaultNavigation()[bar] };
    if (bar === "sidebar") {
      next.swipeSidebar = true;
      next.swipeDistance = 68;
    }
    setNav(next);
    setExpanded(undefined);
  };
  const replace = (next: Shortcut[]) => setNav({ ...nav, [bar]: next });
  const change = (id: string, patch: Partial<Shortcut>) =>
    replace(items.map((item) => item.id === id ? { ...item, ...patch } : item));
  useEffect(() => {
    void api.listFolders(null).then(setFolders).catch((error) => toast.error(uiDiagnostic(error)));
  }, []);
  const close = () => useMobileUI.setState({ editing: null });
  const [saving, setSaving] = useState(false);
  const save = async () => {
    if ([...nav.sidebar, ...nav.bottom].some((item) => item.target === "folder" && !item.folderId)) {
      toast.error(uiText("请选择文件夹"));
      return;
    }
    setSaving(true);
    try {
      await saveNavigation(nav);
    } catch (error) {
      setSaving(false);
      toast.error(uiDiagnostic(error));
    }
  };
  return (
    <ModalDialog open onOpenChange={close} label={uiText("自定义导航")}
      backdropClassName="z-[230] bg-black/30" panelClassName="mobile-picker">
      <div className="mobile-section-title">
        <button type="button" onClick={close}>{uiText("取消")}</button>
        <strong>{uiText("自定义导航")}</strong>
        <button type="button" disabled={saving} onClick={save}>{uiText("保存")}</button>
      </div>
      <div className="mobile-segments">
        {(["bottom", "sidebar"] as const).map((key) =>
          <button key={key} type="button" aria-pressed={bar === key}
            onClick={() => { setBar(key); setExpanded(undefined); }}>
            {key === "bottom" ? uiText("底部导航") : uiText("侧边栏")}
          </button>)}
      </div>
      {bar === "sidebar" && (
        <label className="mobile-swipe-setting">
          {uiText("在邮件列表右滑打开侧栏")}
          <input type="checkbox" role="switch" checked={nav.swipeSidebar !== false}
            onChange={(event) => setNav({ ...nav, swipeSidebar: event.target.checked })} />
        </label>
      )}
      {bar === "sidebar" && nav.swipeSidebar !== false && (
        <label className="mobile-swipe-setting">
          {uiText("打开侧栏所需滑动距离")}
          <select value={nav.swipeDistance ?? 68} onChange={event =>
            setNav({ ...nav, swipeDistance: Number(event.target.value) as 44 | 68 | 96 })}>
            <option value="44">{uiText("短距离")}</option>
            <option value="68">{uiText("标准距离")}</option>
            <option value="96">{uiText("长距离")}</option>
          </select>
        </label>
      )}
      <div className="mobile-rows" ref={rows}
        onPointerMove={(event) => {
          const active = drag.current;
          if (!active || active.pointer !== event.pointerId) return;
          const row = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-tab-index]");
          if (!row || !event.currentTarget.contains(row)) return;
          const from = items.findIndex(item => item.id === active.id);
          const to = Number(row.dataset.tabIndex);
          if (from !== to && from >= 0) replace(reorder(items, from, to));
        }}
        onLostPointerCapture={(event) => {
          if (drag.current?.pointer === event.pointerId) drag.current = null;
        }}>
        {items.map((item, index) => {
          const Icon = icons[item.icon];
          const visible = !item.hidden;
          return (
            <div key={item.id} data-tab-index={index}>
              <div className="mobile-row">
                <button type="button" className="touch-none" aria-label={uiText("拖动排序")}
                  onPointerDown={(event) => {
                    if (!event.isPrimary || event.button !== 0 || !rows.current) return;
                    // Reordering detaches the handle. Capture on the stable list for the entire gesture.
                    rows.current.setPointerCapture(event.pointerId);
                    drag.current = { id: item.id, pointer: event.pointerId };
                  }}><GripVertical size={17} /></button>
                <button type="button" className="mobile-name" aria-expanded={expanded === item.id}
                  onClick={() => setExpanded(expanded === item.id ? undefined : item.id)}>
                  <Icon size={17} /><span>{item.label || uiText(titles[item.target])}</span><Pencil size={13} />
                </button>
                <button type="button" disabled={!index} aria-label={uiText("上移")} onClick={() => replace(reorder(items, index, index - 1))}><ArrowUp size={15} /></button>
                <button type="button" disabled={index === items.length - 1} aria-label={uiText("下移")} onClick={() => replace(reorder(items, index, index + 1))}><ArrowDown size={15} /></button>
                <button type="button" aria-label={visible ? uiText("隐藏") : uiText("显示")} onClick={() => change(item.id, { hidden: visible })}>
                  {visible ? <Eye size={16} /> : <EyeOff size={16} />}
                </button>
                <button type="button" aria-label={uiText("移除入口")} onClick={() => replace(items.filter((i) => i.id !== item.id))}><Trash2 size={16} /></button>
              </div>
              {expanded === item.id && (
                <div className="mobile-edit">
                  <label>{uiText("功能")}<select value={item.target} onChange={(e) => {
                    const target = e.target.value as Destination;
                    change(item.id, { target, icon: target, label: "", folderId: undefined, accountId: undefined });
                  }}>{destinations.map((d) => <option key={d} value={d}>{uiText(titles[d])}</option>)}</select></label>
                  {item.target === "folder" ? (
                    <label>{uiText("文件夹")}<select value={item.folderId ?? ""} onChange={(e) => {
                      const f = folders.find((folder) => folder.id === e.target.value);
                      if (f) change(item.id, { accountId: f.accountId, folderId: f.id, label: f.name });
                    }}>
                      <option disabled value="">{uiText("请选择文件夹")}</option>
                      {folders.filter((f) => !f.isHidden && f.role === "label").map((f) =>
                        <option value={f.id} key={f.id}>{accounts.find((a) => a.id === f.accountId)?.email} · {folderPath(f)}</option>)}
                    </select></label>
                  ) : canPinAccount(item.target) && (
                    <label>{uiText("邮箱")}<select value={item.accountId ?? ""}
                      onChange={(e) => change(item.id, { accountId: e.target.value || undefined })}>
                      <option value="">{uiText("当前邮箱")}</option>
                      {accounts.map((a) => <option key={a.id} value={a.id}>{a.email}</option>)}
                    </select></label>
                  )}
                  <label>{uiText("名称")}<input maxLength={48} value={item.label} placeholder={uiText(titles[item.target])}
                    onChange={(e) => change(item.id, { label: e.target.value })} /></label>
                  <div className="mobile-icon-list">
                    {destinations.map((key) => {
                      const Glyph = icons[key];
                      return <button type="button" key={key} aria-label={uiText(titles[key])} aria-pressed={item.icon === key}
                        onClick={() => change(item.id, { icon: key })}><Glyph size={17} /></button>;
                    })}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div className="mobile-section-title">
        <button type="button" onClick={resetBar}>{uiText("恢复默认")}</button>
        <button type="button" className="mobile-accent" onClick={() => {
          const next = shortcut("inbox", crypto.randomUUID());
          replace([...items, next]);
          setExpanded(next.id);
          requestAnimationFrame(() => document.querySelector('[data-tab-index="' + items.length + '"]')?.scrollIntoView({ block: "nearest" }));
        }}><Plus size={15} />{uiText("添加入口")}</button>
      </div>
    </ModalDialog>
  );
}
