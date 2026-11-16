import { shouldBlockPtyInput, type PtyConnectionState } from "./pty-reconnect";

const WS_OPEN = 1;

export type PtyKeyboardShortcut =
  | "copy"
  | "delete-word-backward"
  | "delete-word-forward"
  | "newline"
  | "submit"
  | "pass";

// Enter bytes sent to the PTY. The Hermes Ink TUI's parse-keypress.ts decodes
// the raw byte sequence `\x1b\r` (ESC CR — classic Meta+Enter) as
// `{name: "return", meta: true}`. The composer's Return handler
// (shouldInsertNewlineOnReturn in textInput.tsx) inserts a newline for any
// Enter chord carrying ctrl/shift/meta — meta counts as the action modifier
// on macOS servers too — and only a bare `\r` submits. So the web layer can
// pick "insert newline" vs "submit" purely by which byte sequence it writes
// to the socket, with zero changes needed on the TUI side, and it works
// identically whether the gateway runs on Linux or macOS. Overlays/pickers
// (model picker, dialogs) check `key.return` without excluding `meta`, so a
// stray `\x1b\r` while an overlay is focused still activates/accepts like a
// plain Enter did — no special-casing needed there either.
export const PTY_NEWLINE_SEQUENCE = "\x1b\r";
export const PTY_SUBMIT_SEQUENCE = "\r";

export function resolvePtyKeyboardShortcut(
  ev: Pick<KeyboardEvent, "altKey" | "ctrlKey" | "key" | "metaKey" | "shiftKey">,
  isMac: boolean,
  hasTerminalSelection: boolean,
): PtyKeyboardShortcut {
  const key = ev.key.toLowerCase();
  const copyPressed = isMac
    ? ev.metaKey && !ev.ctrlKey
    : ev.ctrlKey && !ev.altKey && !ev.metaKey;

  if (copyPressed && key === "c" && hasTerminalSelection) {
    return "copy";
  }

  if (
    ev.ctrlKey &&
    !ev.shiftKey &&
    !ev.altKey &&
    !ev.metaKey &&
    ev.key === "Backspace"
  ) {
    return "delete-word-backward";
  }

  if (
    ev.ctrlKey &&
    !ev.shiftKey &&
    !ev.altKey &&
    !ev.metaKey &&
    ev.key === "Delete"
  ) {
    return "delete-word-forward";
  }

  // Enter: plain/Shift/Alt inserts a newline (classic terminal muscle memory
  // for Alt+Enter); Ctrl+Enter (or Cmd+Enter on macOS) submits. Also treat
  // Ctrl+Enter as submit on macOS — a common cross-platform submit habit
  // that nothing else claims — while plain Meta+Enter on non-mac falls
  // through to newline, since the OS/browser often owns bare Meta there.
  // NumpadEnter reports the same `key === "Enter"`, so it is covered too.
  if (ev.key === "Enter") {
    const submitModifierPressed = isMac
      ? ev.metaKey || ev.ctrlKey
      : ev.ctrlKey;
    return submitModifierPressed ? "submit" : "newline";
  }

  return "pass";
}

// Guarded sender for shortcut escape sequences. Applies the same gate as the
// term.onData path (socket OPEN + shouldBlockPtyInput) so a reconnecting or
// closed session never receives shortcut bytes.
export function sendPtyShortcutSequence(
  ws: Pick<WebSocket, "readyState" | "send"> | null,
  ptyState: PtyConnectionState,
  sequence: string,
): boolean {
  if (!ws || ws.readyState !== WS_OPEN || shouldBlockPtyInput(ptyState)) {
    return false;
  }

  ws.send(sequence);

  return true;
}
