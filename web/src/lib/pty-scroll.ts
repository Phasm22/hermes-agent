/**
 * Dashboard chat follow-scroll helpers.
 *
 * xterm.js writes incoming PTY bytes into its buffer but leaves the viewport
 * wherever it was, so unless something re-pins it to the bottom, the
 * transcript looks truncated until the user manually scrolls. This was first
 * diagnosed for session resume (`/chat?resume=<id>`, where the PTY backend
 * replays the entire scrollback over the WebSocket the instant it opens, see
 * #59591) but the same mechanism bites live streaming too — on mobile in
 * particular, touch scrolling easily de-syncs the viewport from a session
 * that's still actively writing.
 *
 * The fix pins the viewport to the bottom *as each output chunk commits* (via
 * xterm's `write` callback) instead of guessing with a fixed double-rAF delay,
 * for both live and replayed output, and releases that pin the moment the
 * user scrolls up so their manual review of the backlog is never yanked back
 * down.
 *
 * These two decisions are pulled out here as pure functions so they can be
 * unit-tested without a live terminal; `ChatPage` wires them to the real xterm
 * instance (see `term.onScroll` and `ws.onmessage`).
 */

/** The subset of xterm's active `IBuffer` these helpers need. */
export interface TerminalViewportPosition {
	/** Row index of the top of the current viewport. */
	viewportY: number;
	/** Row index of the viewport top when scrolled fully to the bottom. */
	baseY: number;
}

/**
 * True when the viewport is scrolled to (or past) the bottom, i.e. the latest
 * output is on screen. xterm reports `viewportY === baseY` at the bottom; the
 * `>=` also covers the transient overshoot while scrollback rows are trimmed.
 */
export function isViewportPinnedToBottom(
	buffer: TerminalViewportPosition,
): boolean {
	return buffer.viewportY >= buffer.baseY;
}

/**
 * Whether a freshly written PTY output chunk should scroll the terminal to the
 * bottom afterwards. We follow ALL output — live or replayed — while the
 * viewport is still pinned to the bottom, and stop the moment the user has
 * scrolled up to read the backlog. Following unconditionally is safe: once
 * already at the bottom, `scrollToBottom()` is a no-op, so this never fights
 * normal cursor output on a fresh session.
 */
export function shouldFollowPtyOutput(stickToBottom: boolean): boolean {
	return stickToBottom;
}

/**
 * When `pty_ws` falls back to the per-channel active-session file (no
 * `?resume=` on the URL), the server sends a one-off JSON text frame naming
 * the session it resolved before any PTY replay bytes arrive, since the
 * frontend has no other way to learn a replay is happening (#93518). PTY
 * output itself always arrives as binary frames, so any text frame is a
 * candidate; this returns the resume id on a match and `null` for anything
 * else (including the plain ANSI error banners `pty_ws` still sends as text
 * on failure, which must keep rendering into the terminal as before).
 */
export function parseResumeControlMessage(data: string): string | null {
	try {
		const parsed = JSON.parse(data);
		if (
			parsed &&
			typeof parsed === "object" &&
			parsed.type === "resume" &&
			typeof parsed.id === "string" &&
			parsed.id
		) {
			return parsed.id;
		}
	} catch {
		/* not JSON — an ANSI banner or other plain-text frame */
	}
	return null;
}
