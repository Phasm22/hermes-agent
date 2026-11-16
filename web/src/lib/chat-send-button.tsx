import { Button } from "@nous-research/ui/ui/components/button";
import { Send } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Floating "send" overlay on the chat terminal: submits the composer by
 * writing PTY_SUBMIT_SEQUENCE over the PTY (see pty-keyboard-shortcuts.ts).
 * Required for touch users, who have no Ctrl/Cmd modifier key to pair with
 * Enter — Enter alone now inserts a newline (see ChatPage.tsx's
 * attachCustomKeyEventHandler). Mirrors CopyLastButton's styling but sits on
 * the opposite (bottom-left) corner so the two never overlap.
 */
export function SendButton({
  onClick,
  color,
}: {
  onClick: () => void;
  color: string;
}) {
  return (
    <Button
      ghost
      onClick={onClick}
      title="Send message"
      aria-label="Send message"
      className={cn(
        "absolute z-10",
        "normal-case tracking-normal font-normal",
        "rounded border border-current/30",
        "bg-black/20",
        "opacity-70 hover:opacity-100 hover:border-current/60",
        "transition-opacity duration-150",
        "bottom-2 left-2 px-2 py-1 text-xs sm:bottom-3 sm:left-3 sm:px-2.5 sm:py-1.5",
        "lg:bottom-4 lg:left-4",
      )}
      style={{ color }}
    >
      <span className="inline-flex items-center gap-1.5">
        <Send className="h-3 w-3 shrink-0" />
        <span className="hidden min-[400px]:inline tracking-wide">send</span>
      </span>
    </Button>
  );
}
