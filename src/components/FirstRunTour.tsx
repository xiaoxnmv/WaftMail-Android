import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { AnimatePresence, motion } from "motion/react";
import { uiText, useUiLanguage } from "@/i18n";
import { isMobile } from "@/lib/mobile";
import { shouldStartTour, useFirstRun } from "@/lib/firstRun";
import { useWaftmailStore } from "@/store/useWaftmailStore";
import { EASE_APPLE, SPRING_GENTLE } from "@/lib/motion";
import { PressButton } from "@/components/motion/PressButton";
import { NotificationPermissionRow } from "@/components/NotificationPermissionRow";
import { ProviderIcon } from "@/components/ProviderIcon";
import { cn } from "@/lib/cn";

const CARD_WIDTH = 336;
const GAP = 16;
const MARGIN = 14;
const MOD =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform)
    ? "⌘"
    : "Ctrl ";

function Key({ children }: { children: ReactNode }) {
  return (
    <kbd className="mx-0.5 inline-flex h-[19px] min-w-[19px] items-center justify-center rounded-[5px] border border-[var(--waftmail-border-strong)] bg-[var(--waftmail-wash)] px-1 align-[1px] font-sans text-[11px] font-medium text-[var(--waftmail-ink)]">
      {children}
    </kbd>
  );
}

interface TourStep {
  id: string;
  /** `data-tour` value of the part of the window this step is about. */
  anchor?: string;
  /** Which side of that part the card sits on. */
  side: "right" | "left";
  align: "start" | "center" | "end";
  /** How far the highlight reaches beyond the part; negative keeps it inside a pane. */
  reach: number;
  title: string;
  body: ReactNode;
}

/** Puts key caps where a translated sentence has its {0}, {1}… marks. */
function withKeys(sentence: string, ...keys: string[]): ReactNode {
  return sentence.split(/(\{\d+\})/).map((part, i) => {
    const mark = /^\{(\d+)\}$/.exec(part);
    return mark ? <Key key={i}>{keys[Number(mark[1])]}</Key> : part;
  });
}

// Built on each render so the wording follows the interface language.
function tourSteps(): TourStep[] {
  return [
    {
      id: "sidebar",
      anchor: isMobile ? "mobile-menu" : "sidebar",
      side: "right",
      align: "start",
      reach: -6,
      title: isMobile ? uiText("展开侧栏") : uiText("邮箱和文件夹都在左边"),
      body: isMobile ? uiText("点左下角的菜单切换邮箱、查看文件夹或添加邮箱。") : uiText(
        "点最上面的名称可以切换邮箱，也可以选「全部邮箱」合在一起看。下面是收件箱、星标、草稿这些文件夹。"
      ),
    },
    {
      id: "list",
      anchor: "list",
      side: "right",
      align: "start",
      reach: -6,
      title: uiText("邮件列在这里"),
      body: isMobile ? uiText("点邮件阅读，点发件人头像多选，批量归档、标为已读或删除。") : uiText(
        "最新的邮件排在最上面。把鼠标移到一封邮件上，可以直接归档、标为已读或删除。"
      ),
    },
    {
      id: "reader",
      anchor: "reader",
      side: "left",
      align: "start",
      reach: -6,
      title: uiText("在这里读信、回信"),
      body: uiText(
        "顶部工具栏可以回复、归档、稍后处理。在设置里配好模型后，还能让 AI 起草回复、翻译外语邮件。遇到可疑邮件，正文上方会提醒你。"
      ),
    },
    {
      id: "flow",
      anchor: "flow",
      side: "right",
      align: "start",
      reach: 5,
      title: uiText("「逐封处理」：一封一封清空收件箱"),
      body: isMobile ? uiText("点工具栏归档、稍后处理或回复。处理完自动切换到下一封。") : withKeys(
        uiText("每次只看一封。按 {0} 归档、{1} 稍后处理、{2} 回复，处理完自动换下一封。"),
        "E",
        "L",
        "R"
      ),
    },
    {
      id: "keys",
      side: "right",
      align: "center",
      reach: 0,
      anchor: isMobile ? "mobile-features" : undefined,
      title: isMobile ? uiText("自定义导航") : uiText("用键盘会更快"),
      body: isMobile ? uiText("点右下角查看全部功能。可分别编辑底部导航和侧边栏，拖动调整顺序。") : withKeys(
        uiText("{0} 打开命令面板，可以搜索邮件、执行各种操作。{1} 写新邮件，{2} 打开设置。"),
        `${MOD}K`,
        "C",
        `${MOD},`
      ),
    },
    {
      id: "account",
      anchor: isMobile ? "mobile-menu" : "add-account",
      side: "right",
      align: "end",
      reach: 5,
      title: uiText("最后一步：登录你的邮箱"),
      body: "",
    },
  ];
}

const STEP_COUNT = 6;

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

const sameBox = (a: Box | null, b: Box | null) =>
  a === b ||
  (!!a && !!b && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h);

/** Follows where a part of the window is; null while it is not on screen. */
function useAnchorBox(anchor: string | undefined) {
  const [box, setBox] = useState<Box | null>(null);
  useLayoutEffect(() => {
    if (!anchor) {
      setBox(null);
      return;
    }
    const measure = () => {
      const rect = document
        .querySelector(`[data-tour="${anchor}"]`)
        ?.getBoundingClientRect();
      const next =
        rect && rect.width > 8 && rect.height > 8
          ? { x: rect.left, y: rect.top, w: rect.width, h: rect.height }
          : null;
      setBox((prev) => (sameBox(prev, next) ? prev : next));
    };
    measure();
    // Panes resize and the sidebar animates; the tour is short, so a slow poll is enough.
    const timer = window.setInterval(measure, 200);
    window.addEventListener("resize", measure);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("resize", measure);
    };
  }, [anchor]);
  return box;
}

function placeCard(
  target: Box | null,
  step: TourStep,
  cardHeight: number
): { left: number; top: number } {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const clampX = (x: number) =>
    Math.max(MARGIN, Math.min(vw - CARD_WIDTH - MARGIN, x));
  const clampY = (y: number) =>
    Math.max(isMobile ? MARGIN : 60, Math.min(vh - cardHeight - MARGIN, y));
  if (isMobile && target && target.y > vh * 0.7) {
    return { left: clampX((vw - CARD_WIDTH) / 2), top: clampY(target.y - cardHeight - GAP) };
  }
  if (!target) {
    return { left: clampX((vw - CARD_WIDTH) / 2), top: clampY(vh * 0.4 - cardHeight / 2) };
  }
  const right = target.x + target.w + GAP;
  const left = target.x - CARD_WIDTH - GAP;
  const fitsRight = right + CARD_WIDTH <= vw - MARGIN;
  const fitsLeft = left >= MARGIN;
  let x: number;
  if (step.side === "right" ? fitsRight : fitsLeft) x = step.side === "right" ? right : left;
  else if (fitsRight) x = right;
  else if (fitsLeft) x = left;
  // No room beside it: sit inside the highlighted pane, toward its far edge.
  else x = target.x + target.w - CARD_WIDTH - 24;
  const y =
    step.align === "start"
      ? target.y + 64
      : step.align === "center"
        ? target.y + target.h / 2 - cardHeight / 2
        : target.y + target.h - cardHeight;
  return { left: clampX(x), top: clampY(y) };
}

interface TourCardProps {
  step: TourStep;
  index: number;
  target: Box | null;
  title: string;
  body: ReactNode;
  /** Label of the main button, and of the quiet one beside "back" if there is one. */
  primary: string;
  dismiss: string | null;
  onPrimary: () => void;
  onBack: () => void;
  onDismiss: () => void;
}

function TourCard({
  step,
  index,
  target,
  title,
  body,
  primary,
  dismiss,
  onPrimary,
  onBack,
  onDismiss,
}: TourCardProps) {
  const notificationsEnabled = useWaftmailStore((s) => s.settings.newMailNotifications);
  const cardRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const titleId = useId();
  const bodyId = useId();

  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    const place = () => {
      const placed = placeCard(target, step, card.offsetHeight);
      setPosition((prev) =>
        prev && prev.left === placed.left && prev.top === placed.top ? prev : placed
      );
    };
    place();
    // The OS permission row arrives asynchronously and can grow over the bottom bar.
    const observer = new ResizeObserver(place);
    observer.observe(card);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [target, step.id, title, primary]);

  useEffect(() => {
    cardRef.current
      ?.querySelector<HTMLButtonElement>("[data-tour-primary]")
      ?.focus({ preventScroll: true });
  }, []);

  return (
    <motion.div
      ref={cardRef}
      data-tour-card
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      initial={{ opacity: 0, transform: "translateY(8px)" }}
      animate={{ opacity: position ? 1 : 0, transform: "translateY(0px)" }}
      exit={{ opacity: 0, transition: { duration: 0.1 } }}
      transition={{ duration: 0.22, ease: EASE_APPLE }}
      className="absolute rounded-2xl border border-[var(--waftmail-border-strong)] bg-[var(--waftmail-surface-elevated)] p-4 shadow-[var(--waftmail-modal-shadow)]"
      style={{ width: CARD_WIDTH, left: position?.left ?? 0, top: position?.top ?? 0 }}
    >
      <div className="flex items-center justify-between">
        <ProviderIcon provider="demo" size={22} />
        <div
          role="img"
          aria-label={uiText("第 {0} 步，共 {1} 步", index + 1, STEP_COUNT)}
          className="flex items-center gap-1"
        >
          {Array.from({ length: STEP_COUNT }, (_, i) => (
            <span
              key={i}
              className={cn(
                "h-[3px] w-4 rounded-full",
                i <= index
                  ? "bg-[var(--waftmail-accent)]"
                  : "bg-[var(--waftmail-wash-strong)]"
              )}
            />
          ))}
        </div>
      </div>

      <h2
        id={titleId}
        className="mt-3 text-[15px] font-semibold leading-snug text-[var(--waftmail-ink)]"
      >
        {title}
      </h2>
      <p
        id={bodyId}
        className="mt-1.5 text-[13px] leading-[1.7] text-[var(--waftmail-ink-2)]"
      >
        {body}
      </p>
      {step.id === "sidebar" && notificationsEnabled && <NotificationPermissionRow onboarding />}

      <div className="mt-4 flex items-center justify-between gap-2">
        {dismiss ? (
          <PressButton size="md" onClick={onDismiss} className="-ml-2">
            {dismiss}
          </PressButton>
        ) : (
          <span />
        )}
        <div className="flex items-center gap-1.5">
          {index > 0 && (
            <PressButton size="md" variant="subtle" onClick={onBack}>
              {uiText("上一步")}
            </PressButton>
          )}
          <PressButton
            data-tour-primary
            size="md"
            variant="primary"
            onClick={onPrimary}
            className="px-3.5"
          >
            {primary}
          </PressButton>
        </div>
      </div>
    </motion.div>
  );
}

function Tour() {
  const finishTour = useFirstRun((s) => s.finishTour);
  const dark = useWaftmailStore((s) => s.resolvedTheme === "dark");
  const hasOwnAccount = useWaftmailStore((s) =>
    s.accounts.some((a) => a.provider !== "demo")
  );
  const hasDemo = useWaftmailStore((s) => s.accounts.some((a) => a.provider === "demo"));

  useUiLanguage();
  const [index, setIndex] = useState(0);
  const step = tourSteps()[index];
  const isLast = index === STEP_COUNT - 1;
  const target = useAnchorBox(step.anchor);

  const close = useCallback(() => finishTour(), [finishTour]);
  const back = useCallback(() => setIndex((i) => Math.max(0, i - 1)), []);
  const next = useCallback(
    () => setIndex((i) => Math.min(STEP_COUNT - 1, i + 1)),
    []
  );
  const addAccount = useCallback(() => {
    finishTour();
    useWaftmailStore.getState().setAddAccountOpen(true);
  }, [finishTour]);

  // The tour describes the three-pane mailbox, so start from it with nothing in the way.
  useEffect(() => {
    const state = useWaftmailStore.getState();
    state.setCommandOpen(false);
    if (state.viewMode !== "inbox") state.setViewMode("inbox");
  }, []);

  const sample = useRef<string | null>(null);
  // The reading pane says little while it is empty. Open a sample letter for it; a
  // newcomer's own mail is left untouched.
  useEffect(() => {
    const state = useWaftmailStore.getState();
    if (step.id !== "reader") {
      if (isMobile && sample.current && sample.current === state.selectedThreadId) void state.selectThread(null);
      sample.current = null;
      return;
    }
    const first = state.threads[0];
    if (state.selectedThreadId || !first) return;
    const account = state.accounts.find((a) => a.id === first.accountId);
    if (account?.provider === "demo") {
      sample.current = first.id;
      void state.selectThread(first.id);
    }
  }, [step.id]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // The mailbox behind the tour must not act on stray keys.
      event.stopImmediatePropagation();
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const card = document.querySelector<HTMLElement>("[data-tour-card]");
      if (event.key === "Escape") {
        event.preventDefault();
        close();
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        next();
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        back();
      } else if (event.key === "Tab") {
        // Keep focus on the card's own buttons.
        event.preventDefault();
        const buttons = Array.from(card?.querySelectorAll("button") ?? []);
        if (!buttons.length) return;
        const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const move = event.shiftKey ? -1 : 1;
        buttons[(at + move + buttons.length) % buttons.length].focus();
      } else if (event.key === "Enter" && !card?.contains(document.activeElement)) {
        event.preventDefault();
        card?.querySelector<HTMLButtonElement>("[data-tour-primary]")?.click();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [back, close, next]);

  const hole = target
    ? {
        x: target.x - step.reach,
        y: target.y - step.reach,
        width: target.w + step.reach * 2,
        height: target.h + step.reach * 2,
      }
    : { x: window.innerWidth / 2, y: window.innerHeight * 0.4, width: 0, height: 0 };
  const dim = dark ? "rgba(0, 0, 0, 0.56)" : "rgba(10, 18, 44, 0.44)";

  let title = step.title;
  let body = step.body;
  let primary = uiText("下一步");
  let dismiss: string | null = uiText("跳过引导");
  let onPrimary = next;
  if (isLast && hasOwnAccount) {
    title = uiText("可以开始了");
    body = isMobile ? uiText("点左下角的菜单切换邮箱、查看文件夹或添加邮箱。") : withKeys(uiText("想再看一遍，按 {0} 搜索「新手引导」。"), `${MOD}K`);
    primary = uiText("开始使用");
    dismiss = null;
    onPrimary = close;
  } else if (isLast) {
    body = isMobile ? uiText("添加邮箱后，邮件会同步到这台设备。也可以稍后再添加。") : hasDemo
      ? uiText(
          "现在看到的是示例邮件。登录后，你自己的邮件会同步到这台电脑上。支持 Gmail、Outlook、iCloud、QQ、163 等邮箱。"
        )
      : uiText(
          "登录后，你自己的邮件会同步到这台电脑上。支持 Gmail、Outlook、iCloud、QQ、163 等邮箱。"
        );
    primary = uiText("添加邮箱");
    dismiss = uiText("稍后再说");
    onPrimary = addAccount;
  }

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.24, ease: EASE_APPLE }}
      className="fixed inset-0 z-[300] select-none"
    >
      <div data-tauri-drag-region className="absolute inset-x-0 top-0 h-[52px]" />

      {/* The window dims everywhere except the part being explained. */}
      <motion.div
        aria-hidden="true"
        initial={false}
        animate={hole}
        transition={SPRING_GENTLE}
        className="pointer-events-none absolute left-0 top-0 rounded-[12px]"
        style={{ boxShadow: `0 0 0 200vmax ${dim}` }}
      >
        <div
          className={cn(
            "absolute inset-0 rounded-[12px] ring-[1.5px] ring-[var(--waftmail-accent)] transition-opacity duration-200",
            target ? "opacity-100" : "opacity-0"
          )}
          style={{ boxShadow: "0 0 0 5px var(--waftmail-accent-soft)" }}
        />
      </motion.div>

      <AnimatePresence mode="wait" initial={false}>
        <TourCard
          key={step.id}
          step={step}
          index={index}
          target={target}
          title={title}
          body={body}
          primary={primary}
          dismiss={dismiss}
          onPrimary={onPrimary}
          onBack={back}
          onDismiss={close}
        />
      </AnimatePresence>
    </motion.div>
  );
}

/**
 * A newcomer goes from the welcome scene straight to adding their mailbox. The guided tour
 * follows as soon as the mailbox is in front of them: over their own mail once it is in,
 * or over the samples if they closed the dialog without adding one.
 */
export function FirstRunTour() {
  const phase = useFirstRun((s) => s.phase);
  const askForAccount = useFirstRun((s) => s.askForAccount);
  const accountsReady = useWaftmailStore((s) => s.accountsReady);
  const hasOwnAccount = useWaftmailStore((s) =>
    s.accounts.some((a) => a.provider !== "demo")
  );
  const accountCount = useWaftmailStore((s) => s.accounts.length);
  // The tour starts only once nothing else is open on top of the mailbox.
  const busy = useWaftmailStore(
    (s) => s.addAccountOpen || s.settingsOpen
  );

  useEffect(() => {
    if (!askForAccount || !accountsReady) return;
    // Open the dialog before clearing the request, so the tour below never sees a moment
    // with neither of them and starts underneath the dialog.
    if (!hasOwnAccount) useWaftmailStore.getState().setAddAccountOpen(true);
    useFirstRun.getState().accountAsked();
  }, [askForAccount, accountsReady, hasOwnAccount]);

  useEffect(() => {
    if (shouldStartTour({ phase, askForAccount, accountsReady, accountCount, busy })) {
      useFirstRun.getState().startTour();
    }
  }, [phase, askForAccount, accountsReady, accountCount, busy]);

  return <AnimatePresence>{phase === "tour" && <Tour key="tour" />}</AnimatePresence>;
}
