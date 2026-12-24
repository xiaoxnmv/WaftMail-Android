import { useEffect, useRef, useState } from "react";
import { ArrowUp, Settings, Sparkles, Square, X } from "lucide-react";
import { uiDiagnostic, uiText, useUiLanguage } from "@/i18n";
import { api } from "@/lib/tauri";
import { asAiFailure, needsSetup, type AiRun } from "@/lib/aiStream";
import { useMobileUI } from "@/store/mobileUI";
import { useWaftmailStore } from "@/store/useWaftmailStore";
import { ModalDialog } from "./ModalDialog";

type Turn = [question: string, answer: string];
const close = () => useMobileUI.setState({ chat: false });

export function MobileChat() {
  useUiLanguage();
  const config = useWaftmailStore(s => s.aiConfig);
  const canReply = useWaftmailStore(s => !!s.selectedThreadId && !!s.activeDetail);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState("");
  const [pending, setPending] = useState<Turn>();
  const [error, setError] = useState("");
  const active = useRef<AiRun<string> | null>(null);
  const log = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const follow = useRef(true);

  function stop() {
    const run = active.current;
    active.current = null;
    run?.stop();
  }
  useEffect(() => stop, []);
  useEffect(() => {
    if (follow.current && log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [turns, pending, error]);

  function settings() {
    close();
    useWaftmailStore.getState().setSettingsOpen(true, "ai");
  }

  async function submit() {
    const question = input.trim();
    if (!question || active.current) return;
    follow.current = true;
    setError("");
    setInput("");
    setPending([question, ""]);
    // Bound the model context independently of how many bubbles are visible.
    const history = turns.slice(-8);
    while (history.length && JSON.stringify(history).length > 24000) history.shift();
    let run: AiRun<string> | undefined;
    try {
      run = api.aiChat(question, history, piece => {
        if (run && active.current === run) setPending(p => p && [question, p[1] + piece]);
      });
      active.current = run;
      const answer = await run.result;
      if (active.current === run) setTurns(old => [...old, [question, answer]]);
    } catch (reason) {
      if (run && active.current !== run) return;
      const failure = asAiFailure(reason);
      if (needsSetup(failure)) return settings();
      setInput(question);
      setError(uiDiagnostic(failure.message));
    } finally {
      if (!run || active.current === run) {
        active.current = null;
        setPending(undefined);
      }
    }
  }

  return (
    <ModalDialog open onOpenChange={close} label={uiText("AI 助手")}
      backdropClassName="z-[230] bg-black/30 !p-0" panelClassName="mobile-chat">
      <header>
        <Sparkles size={21} />
        <div><strong>{uiText("AI 助手")}</strong><small>{config?.model}</small></div>
        <button type="button" aria-label={uiText("设置")} onClick={settings}><Settings size={19} /></button>
        <button type="button" className="mobile-settings-close" onClick={close}><X size={18} />{uiText("关闭")}</button>
      </header>
      <div className="chat-log waftmail-scroll" ref={log} role="log" aria-live="polite"
        onScroll={e => {
          const el = e.currentTarget;
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 64;
        }}>
        {!pending && !turns.length && !error && <div className="chat-intro">
          <Sparkles size={32} />
          <strong>{uiText("问 AI")}</strong>
          <p>{uiText("仅发送你输入的对话，关闭窗口后清空。")}</p>
          {canReply && <button type="button" onClick={() => {
            close();
            requestAnimationFrame(() => window.dispatchEvent(new Event("waftmail:ai-reply")));
          }}>{uiText("AI 回复")}</button>}
        </div>}
        {(pending ? [...turns, pending] : turns).map(([q, a], i) => (
          <div className="chat-turn" key={i}>
            <p className="chat-question">{q}</p>
            <p className="chat-answer">{a || "…"}</p>
          </div>
        ))}
        {error && <p role="alert">{error}</p>}
      </div>
      <form onSubmit={e => { e.preventDefault(); void submit(); }}>
        <textarea ref={field} maxLength={4000} rows={2} readOnly={!!pending}
          placeholder={uiText("输入问题")} aria-label={uiText("输入问题")}
          value={input} onChange={e => setInput(e.target.value)}
          onKeyDown={e => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing && !e.shiftKey && !pending) {
              e.preventDefault();
              void submit();
            }
          }} />
        {pending ? <button key="stop" type="button" aria-label={uiText("停止")} onClick={() => {
          stop();
          setInput(pending[0]);
          setPending(undefined);
          field.current?.focus();
        }}><Square size={16} fill="currentColor" /></button> :
          <button key="send" type="submit" aria-label={uiText("发送")} disabled={!input.trim()}><ArrowUp size={22} /></button>}
      </form>
    </ModalDialog>
  );
}
