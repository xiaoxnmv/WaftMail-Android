import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { CalendarDays, Check, ListTodo, Pencil, Plus, X } from "lucide-react";
import { toast } from "sonner";
import { uiDiagnostic, uiText, useUiLanguage } from "@/i18n";
import { cn } from "@/lib/cn";
import { EASE_APPLE, SPRING_TACTILE } from "@/lib/motion";
import { mailboxName } from "@/lib/mailboxOrganization";
import { api } from "@/lib/tauri";
import { isLocalService } from "@/lib/triage";
import { useWaftmailSelect } from "@/store/useWaftmailStore";
import type { MailTodo } from "@/types/mail";

const ROW_MOTION = {
  layout: "position" as const,
  initial: { opacity: 0, y: -6 },
  animate: { opacity: 1, y: 0 },
  exit: { opacity: 0, scale: 0.98, transition: { duration: 0.15, ease: EASE_APPLE } },
  transition: { duration: 0.2, ease: EASE_APPLE },
};

/** One line to write a to-do of one's own. Enter adds it and leaves the line ready for the next. */
function AddTodo({ accountId, onAdded }: { accountId: string | null; onAdded: () => void }) {
  useUiLanguage();
  const [title, setTitle] = useState("");
  const [adding, setAdding] = useState(false);
  const [focused, setFocused] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const add = async () => {
    const text = title.trim();
    if (!text || adding) return;
    setAdding(true);
    try {
      await api.addMailTodo(text, accountId);
      setTitle("");
      onAdded();
    } catch (reason) {
      toast.error(uiDiagnostic(reason));
    } finally {
      // Read-only, not disabled, while saving: the field keeps focus for the next one.
      setAdding(false);
    }
  };

  return (
    <form
      data-add-todo
      onSubmit={(e) => {
        e.preventDefault();
        void add();
      }}
      onClick={() => input.current?.focus()}
      className={cn(
        "mb-1 flex min-w-0 items-center gap-1 rounded-xl border px-1.5 transition-colors duration-150 cursor-text",
        focused
          ? "border-[var(--waftmail-border)] bg-[var(--waftmail-surface)]"
          : "border-transparent hover:bg-[var(--waftmail-wash)]"
      )}
    >
      <span className="grid h-8 w-8 shrink-0 place-items-center">
        <motion.span
          animate={{ rotate: focused ? 90 : 0 }}
          transition={SPRING_TACTILE}
          className={cn(
            "grid h-[17px] w-[17px] place-items-center rounded-full border border-dashed transition-colors duration-150",
            focused
              ? "border-[var(--waftmail-accent)] text-[var(--waftmail-accent)]"
              : "border-[var(--waftmail-border-strong)] text-[var(--waftmail-ink-3)]"
          )}
        >
          <Plus className="h-2.5 w-2.5" strokeWidth={2.5} />
        </motion.span>
      </span>
      <input
        ref={input}
        value={title}
        maxLength={160}
        readOnly={adding}
        onChange={(e) => setTitle(e.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            setTitle("");
            input.current?.blur();
          }
        }}
        aria-label={uiText("添加待办")}
        placeholder={uiText("添加待办")}
        className="min-w-0 flex-1 bg-transparent py-2.5 text-[13px] font-medium leading-snug text-[var(--waftmail-ink)] outline-none placeholder:font-normal placeholder:text-[var(--waftmail-ink-3)]"
      />
      <AnimatePresence initial={false}>
        {title.trim() && (
          <motion.span
            key="hint"
            initial={{ opacity: 0, x: 4 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 4 }}
            transition={{ duration: 0.14, ease: EASE_APPLE }}
            className="shrink-0 pr-1.5 text-[11px] text-[var(--waftmail-ink-3)]"
          >
            ↵
          </motion.span>
        )}
      </AnimatePresence>
    </form>
  );
}

/** The title, as text or, while it is being changed, as a field in the same type. */
function TodoTitle({
  item,
  editing,
  onEdit,
  onDone,
}: {
  item: MailTodo;
  editing: boolean;
  onEdit: () => void;
  onDone: (title: string | null) => void;
}) {
  const [draft, setDraft] = useState(item.title);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!editing) return;
    setDraft(item.title);
    window.requestAnimationFrame(() => {
      field.current?.focus();
      field.current?.select();
    });
  }, [editing, item.title]);

  if (!editing) {
    return (
      <span
        onDoubleClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onEdit();
        }}
        className="block break-words text-[13px] font-medium leading-snug"
      >
        {item.title}
      </span>
    );
  }
  return (
    <input
      ref={field}
      data-todo-title-field
      value={draft}
      maxLength={160}
      aria-label={uiText("待办内容")}
      onChange={(e) => setDraft(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") {
          e.preventDefault();
          onDone(draft);
        } else if (e.key === "Escape") {
          e.preventDefault();
          onDone(null);
        }
      }}
      onBlur={() => onDone(draft)}
      // Padding taken back by negative margins: the row keeps its height while the field opens.
      className="-mx-1.5 -my-[3px] block w-[calc(100%+0.75rem)] rounded-[7px] bg-[var(--waftmail-surface)] px-1.5 py-[3px] text-[13px] font-medium leading-snug text-[var(--waftmail-ink)] outline-none shadow-[0_0_0_1.5px_var(--waftmail-accent),0_0_0_4.5px_var(--waftmail-accent-soft)] transition-shadow duration-150"
    />
  );
}

export function MailTodos({ accountId, showCompleted, onShowCompleted }: {
  accountId: string | null;
  showCompleted: boolean;
  onShowCompleted: (value: boolean) => void;
}) {
  const language = useUiLanguage();
  const { aiConfig, accounts, settings, todoSelection, selectThread, setSettingsOpen } = useWaftmailSelect(
    "aiConfig", "accounts", "settings", "todoSelection", "selectThread", "setSettingsOpen",
  );
  const [todos, setTodos] = useState<MailTodo[] | null>(null);
  const [changing, setChanging] = useState(false);
  const [error, setError] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  // Ticked a moment ago: the check shows before the item leaves the list.
  const [finishing, setFinishing] = useState<string | null>(null);
  const reload = useRef<() => void>(() => {});

  useEffect(() => {
    let stopped = false;
    let request = 0;
    const load = async () => {
      const version = ++request;
      try {
        const items = await api.listMailTodos(accountId);
        if (stopped || version !== request) return;
        setTodos(items);
        setError("");
      } catch (reason) {
        if (!stopped && version === request) setError(uiDiagnostic(reason));
      }
    };
    reload.current = () => void load();
    const subscriptions = [
      api.onMailTodosChanged(() => void load()),
      api.onDataChanged((change) => {
        if (change && accountId !== null && change.accountId !== accountId) return;
        if (!change || change.threadIds === null || change.threadIds.length > 0) void load();
      }),
    ];
    // Subscribe before reading so a batch that finishes while opening the pane is visible.
    void Promise.allSettled(subscriptions).then(() => {
      if (!stopped) void load();
    });
    return () => {
      stopped = true;
      for (const subscription of subscriptions) void subscription.then((off) => off(), () => {});
    };
  }, [accountId]);

  const update = async (id: string, status: boolean | null) => {
    if (changing) return;
    setChanging(true);
    try {
      await api.updateMailTodo(id, status);
    } catch (reason) {
      toast.error(uiDiagnostic(reason));
    } finally {
      setChanging(false);
    }
  };

  const complete = (item: MailTodo) => {
    if (changing || finishing) return;
    if (item.completed) {
      void update(item.id, false);
      return;
    }
    setFinishing(item.id);
    window.setTimeout(() => {
      void update(item.id, true).finally(() => setFinishing(null));
    }, 280);
  };

  const rename = async (item: MailTodo, title: string | null) => {
    setEditingId(null);
    const next = title?.split(/\s+/).filter(Boolean).join(" ") ?? "";
    if (!next || next === item.title) return;
    setTodos((list) => list?.map((t) => (t.id === item.id ? { ...t, title: next } : t)) ?? list);
    try {
      await api.renameMailTodo(item.id, next);
    } catch (reason) {
      toast.error(uiDiagnostic(reason));
      reload.current();
    }
  };

  const account = accounts.find((item) => item.id === accountId);
  const scope = account ? mailboxName(account, settings.accountOrganization) : uiText("全部邮箱");
  const visible = todos?.filter((item) => item.completed === showCompleted) ?? [];
  const needsSetup = !settings.autoExtractTodos || !aiConfig?.enabled
    || (!aiConfig.hasApiKey && !isLocalService(aiConfig.baseUrl));

  return (
    <section data-mail-todos aria-label={uiText("待办事项")}
      className="flex h-full min-w-0 flex-col border-r border-[var(--waftmail-border)] bg-[var(--waftmail-list-bg)]">
      <header data-tauri-drag-region="deep"
        className="flex h-[52px] shrink-0 items-center justify-between gap-2 px-3.5">
        <div className="flex shrink-0 items-baseline gap-1.5">
          <h1 className="shrink-0 text-[15px] font-semibold tracking-[-0.02em]">{uiText("待办事项")}</h1>
          {todos && <span className="text-[11px] tabular-nums text-[var(--waftmail-ink-3)]">{visible.length}</span>}
        </div>
        <span className="truncate text-[11.5px] text-[var(--waftmail-ink-3)]" title={scope}>{scope}</span>
      </header>
      <div className="flex shrink-0 gap-1.5 border-b border-[var(--waftmail-border-subtle)] px-3.5 pb-2">
        {[false, true].map((value) => (
          <button key={String(value)} type="button" aria-pressed={showCompleted === value}
            onClick={() => onShowCompleted(value)}
            className={cn("h-7 rounded-full px-3 text-[12px]",
              showCompleted === value
                ? "bg-[var(--waftmail-wash-strong)] font-medium text-[var(--waftmail-ink)]"
                : "text-[var(--waftmail-ink-3)] hover:bg-[var(--waftmail-wash)] hover:text-[var(--waftmail-ink)]")}>
            {value ? uiText("已完成") : uiText("待处理")}
          </button>
        ))}
      </div>
      <div className="waftmail-scroll flex-1 overflow-y-auto p-2">
        {error && <p role="status" className="m-2 text-[12px] text-[var(--waftmail-red)]">{error}</p>}
        {!showCompleted && todos !== null && <AddTodo accountId={accountId} onAdded={() => reload.current()} />}
        {visible.length > 0 ? (
          <ul className="space-y-1">
            <AnimatePresence mode="popLayout" initial={false}>
              {visible.map((item) => {
                const selected = todoSelection?.id === item.id;
                const ticked = item.completed || finishing === item.id;
                const editing = editingId === item.id;
                const fromMail = item.threadId !== null && item.messageId !== null;
                return (
                  <motion.li key={item.id} {...ROW_MOTION} data-todo={item.id}
                    className={cn("group flex min-w-0 items-center gap-1 rounded-xl border px-1.5",
                      selected || editing
                        ? "border-[var(--waftmail-border)] bg-[var(--waftmail-surface)]"
                        : "border-transparent hover:bg-[var(--waftmail-wash)]")}>
                    <button type="button" disabled={changing}
                      onClick={() => complete(item)}
                      aria-label={uiText(item.completed ? "重新打开 {0}" : "完成 {0}", item.title)}
                      className="grid h-8 w-8 shrink-0 place-items-center rounded-lg hover:bg-[var(--waftmail-wash-strong)] disabled:opacity-50">
                      <span className={cn("grid h-[17px] w-[17px] place-items-center rounded-full border transition-colors duration-150",
                        ticked
                          ? "border-[var(--waftmail-accent)] bg-[var(--waftmail-accent)] text-white"
                          : "border-[var(--waftmail-border-strong)]")}>
                        <AnimatePresence initial={false}>
                          {ticked && (
                            <motion.span key="tick" initial={{ scale: 0.4, opacity: 0 }} animate={{ scale: 1, opacity: 1 }}
                              exit={{ scale: 0.4, opacity: 0 }} transition={SPRING_TACTILE} className="grid place-items-center">
                              <Check className="h-3 w-3" strokeWidth={3} />
                            </motion.span>
                          )}
                        </AnimatePresence>
                      </span>
                    </button>
                    {(() => {
                      const details = (
                        <>
                          {fromMail && (
                            <span className="mt-1 block truncate text-[11.5px] text-[var(--waftmail-ink-3)]" title={item.sourceSubject}>
                              {item.sourceSubject || uiText("(无主题)")}
                            </span>
                          )}
                          {item.dueOn && (
                            <span className="mt-1 flex items-center gap-1 text-[11px] text-[var(--waftmail-ink-2)]">
                              <CalendarDays className="h-3 w-3 shrink-0" />
                              {new Date(item.dueOn + "T12:00:00").toLocaleDateString(language)}
                            </span>
                          )}
                        </>
                      );
                      const dimmed = ticked && !item.completed && "opacity-60 transition-opacity duration-200";
                      // While the title is changed the row holds a field; otherwise it is a button
                      // that opens the mail, or for a to-do of one's own, the title to change.
                      return editing ? (
                        <div className="min-w-0 flex-1 py-2.5">
                          <TodoTitle item={item} editing onEdit={() => {}} onDone={(title) => void rename(item, title)} />
                          {details}
                        </div>
                      ) : (
                        <button type="button" aria-current={selected ? "true" : undefined}
                          onClick={() => {
                            if (fromMail) void selectThread(item.threadId!, { id: item.id, messageId: item.messageId! });
                            else setEditingId(item.id);
                          }}
                          className={cn("min-w-0 flex-1 rounded-lg py-2.5 text-left", dimmed)}>
                          <TodoTitle item={item} editing={false} onEdit={() => setEditingId(item.id)}
                            onDone={(title) => void rename(item, title)} />
                          {details}
                        </button>
                      );
                    })()}
                    {!editing && (
                      <div className="flex shrink-0 items-center">
                        <button data-edit-todo type="button" onClick={() => setEditingId(item.id)} aria-label={uiText("修改待办")}
                          title={uiText("修改待办")}
                          className="grid h-7 w-7 place-items-center rounded-lg text-[var(--waftmail-ink-3)] opacity-0 transition-opacity duration-150 hover:bg-[var(--waftmail-wash-strong)] hover:text-[var(--waftmail-ink)] group-hover:opacity-100 focus-visible:opacity-100">
                          <Pencil className="h-3 w-3" />
                        </button>
                        <button type="button" disabled={changing}
                          onClick={() => void update(item.id, null)} aria-label={uiText("移除待办")}
                          title={uiText("移除待办")}
                          className="grid h-7 w-7 place-items-center rounded-lg text-[var(--waftmail-ink-3)] hover:bg-[var(--waftmail-wash-strong)] hover:text-[var(--waftmail-ink)] disabled:opacity-50">
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}
                  </motion.li>
                );
              })}
            </AnimatePresence>
          </ul>
        ) : !error && (
          <div className="flex flex-col items-center px-4 py-12 text-center text-[13px] text-[var(--waftmail-ink-2)]">
            <ListTodo className="mb-2.5 h-5 w-5 text-[var(--waftmail-ink-3)]" />
            {todos === null ? uiText("正在加载…") : uiText(showCompleted ? "还没有已完成的待办" : "暂无待办")}
            {todos !== null && !showCompleted && needsSetup && (
              <button type="button" onClick={() => setSettingsOpen(true, "aiTodos")}
                className="mt-2 rounded-md p-1 text-[12px] text-[var(--waftmail-accent)] hover:underline">
                {uiText("配置自动提取")}
              </button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
