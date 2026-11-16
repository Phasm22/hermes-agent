/**
 * Read-only viewer over the same persisted session data as /sessions, using
 * its shared renderer. A toggle overlay fits phone widths; the PTY remains
 * the primary chat surface and the only input surface (web/AGENTS.md).
 *
 * REST messages represent completed turns, never parsed PTY bytes. A turn
 * still streaming appears after persistence; the terminal remains live.
 * Fetch on mount, then poll every 5s while the tab is visible. The sidecar
 * is unsuitable for refresh because collapsing ChatSidebar disconnects it.
 * ChatPage lazy-mounts this viewer only while open; unmount stops polling.
 */
import { useEffect, useRef, useState } from "react";
import { Button } from "@nous-research/ui/ui/components/button";
import { Check, Copy, Terminal } from "lucide-react";
import { api, type SessionMessage } from "@/lib/api";
import { copyTextToClipboard } from "@/lib/clipboard";
import { errorMessage } from "@/lib/api-error";
import { MessageBubble } from "@/components/SessionTranscript";

const POLL_INTERVAL_MS = 5000;
const COPY_RESET_MS = 1500;

interface ChatRenderedTranscriptProps {
  sessionId: string | null;
  profile: string;
  onClose: () => void;
  terminalBg: string;
}

export function ChatRenderedTranscript({
  sessionId,
  profile,
  onClose,
  terminalBg,
}: ChatRenderedTranscriptProps) {
  const [messages, setMessages] = useState<SessionMessage[]>([]);
  const [resolvedSessionId, setResolvedSessionId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);
  const copyResetRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyRequestRef = useRef(0);

  useEffect(() => {
    let cancelled = false;
    let fetching = false;
    let activeId = sessionId;
    let resolved = sessionId !== null;

    setMessages([]);
    setResolvedSessionId(sessionId);
    setLoading(true);
    setError(null);
    setCopiedIndex(null);
    copyRequestRef.current += 1;
    if (copyResetRef.current) clearTimeout(copyResetRef.current);

    const refresh = async () => {
      if (fetching) return;
      fetching = true;
      try {
        // Remember the fallback for this open duration, including an empty
        // result. A later live-session control frame overrides it via props.
        if (!resolved) {
          const resp = await api.getSessions(20, 0, profile, "recent");
          if (cancelled) return;
          activeId = (resp.sessions.find((s) => s.is_active) ?? resp.sessions[0])?.id ?? null;
          resolved = true;
          setResolvedSessionId(activeId);
        }
        if (activeId) {
          const resp = await api.getSessionMessages(activeId, profile);
          if (cancelled) return;
          // order=latest selects the tail but returns it chronologically,
          // just as SessionsPage renders it without reversing.
          setMessages(resp.messages);
        }
        setError(null);
      } catch (err) {
        if (!cancelled) setError(errorMessage(err));
      } finally {
        fetching = false;
        if (!cancelled) setLoading(false);
      }
    };

    void refresh();
    const intervalId = setInterval(() => {
      if (document.visibilityState !== "hidden") void refresh();
    }, POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      clearInterval(intervalId);
      copyRequestRef.current += 1;
      if (copyResetRef.current) clearTimeout(copyResetRef.current);
    };
  }, [sessionId, profile]);

  const handleCopyMessage = (index: number, content: string) => {
    const request = ++copyRequestRef.current;
    void copyTextToClipboard(content).then((copied) => {
      if (!copied || request !== copyRequestRef.current) return;
      if (copyResetRef.current) clearTimeout(copyResetRef.current);
      setCopiedIndex(index);
      copyResetRef.current = setTimeout(() => setCopiedIndex(null), COPY_RESET_MS);
    });
  };

  return (
    <div
      role="region"
      aria-label="Rendered transcript"
      className="absolute inset-0 z-20 overflow-y-auto overscroll-contain [overflow-wrap:anywhere]"
      style={{ backgroundColor: terminalBg }}
    >
      <div className="min-h-full bg-black/20 p-3">
        <div className="mb-3 flex items-center justify-end">
          <Button
            ghost
            onClick={onClose}
            title="Show chat terminal"
            aria-label="Show chat terminal"
            className="normal-case tracking-normal font-normal rounded border border-current/30 bg-black/20 px-2 py-1 text-xs opacity-70 hover:opacity-100 hover:border-current/60"
          >
            <span className="inline-flex items-center gap-1.5">
              <Terminal className="h-3 w-3 shrink-0" />
              <span className="hidden min-[400px]:inline tracking-wide">terminal</span>
            </span>
          </Button>
        </div>

        {error && (
          <div className="mb-2 text-xs text-muted-foreground">{error}</div>
        )}
        {loading && messages.length === 0 && !error && (
          <div className="text-xs text-muted-foreground">Loading…</div>
        )}
        {!loading && !error && !resolvedSessionId && (
          <div className="text-xs text-muted-foreground">
            No stored session yet — send a message first.
          </div>
        )}
        {resolvedSessionId && (
          <div className="flex flex-col gap-3">
            {messages.map((msg, i) => (
              <MessageBubble
                key={i}
                msg={msg}
                actions={(message) => {
                  if (message.role !== "assistant" || message.content === null) return null;
                  const content = message.content;
                  const label = copiedIndex === i ? "Response copied" : "Copy response as markdown";
                  return (
                    <Button
                      ghost
                      size="icon"
                      onClick={() => handleCopyMessage(i, content)}
                      aria-label={label}
                      title={label}
                    >
                      {copiedIndex === i ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                    </Button>
                  );
                }}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export default ChatRenderedTranscript;
