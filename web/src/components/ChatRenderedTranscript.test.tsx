// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionMessage } from "@/lib/api";
import { ChatRenderedTranscript } from "./ChatRenderedTranscript";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const apiMocks = vi.hoisted(() => ({
  getSessions: vi.fn(),
  getSessionMessages: vi.fn(),
}));
const copyTextToClipboard = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", () => ({ api: apiMocks }));
vi.mock("@/lib/clipboard", () => ({ copyTextToClipboard }));

// Keep the shared MessageBubble and StructuredReasoning paths real, with a
// marker at Markdown's boundary to make routing assertions explicit.
vi.mock("@/components/Markdown", () => ({
  Markdown: ({ content }: { content: string }) => (
    <div data-testid="markdown">{content}</div>
  ),
}));

function messagesResponse(messages: SessionMessage[]) {
  return { session_id: "s1", messages };
}

function sessionsResponse(sessions: { id: string; is_active: boolean }[]) {
  return { sessions, total: sessions.length, limit: 20, offset: 0 };
}

let container: HTMLDivElement;
let root: Root;
let unmounted: boolean;

async function render(sessionId: string | null = "s1", profile = "myprofile") {
  await act(async () => {
    root.render(
      <ChatRenderedTranscript
        sessionId={sessionId}
        profile={profile}
        onClose={() => {}}
        terminalBg="#000000"
      />,
    );
  });
}

async function tick(ms = 5_000) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  apiMocks.getSessions.mockReset();
  apiMocks.getSessionMessages.mockReset();
  copyTextToClipboard.mockReset().mockResolvedValue(true);
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  unmounted = false;
});

afterEach(async () => {
  if (!unmounted) await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("ChatRenderedTranscript", () => {
  it("renders chronological markdown and structured reasoning through the shared renderer", async () => {
    apiMocks.getSessionMessages.mockResolvedValue(messagesResponse([
      { role: "user", content: "first user message" },
      { role: "assistant", content: "**markdown reply**" },
      { role: "assistant", content: '<thinking>reasoning <action>lookup</action><result>{"ok":true}</result></thinking>' },
    ]));
    await render();

    expect(apiMocks.getSessionMessages).toHaveBeenCalledWith("s1", "myprofile");
    expect(apiMocks.getSessions).not.toHaveBeenCalled();
    const markdown = [...container.querySelectorAll('[data-testid="markdown"]')].map((node) => node.textContent);
    expect(markdown).toEqual(["first user message", "**markdown reply**", "reasoning"]);
    expect(container.textContent).toContain("Actionlookup");
    expect(container.textContent).toContain('Result{"ok":true}');
    expect(container.textContent).not.toContain("<thinking>");
  });

  it("offers copy only for assistant messages with content", async () => {
    apiMocks.getSessionMessages.mockResolvedValue(messagesResponse([
      { role: "user", content: "hi" },
      { role: "assistant", content: "hello" },
      { role: "assistant", content: null },
    ]));
    await render();
    expect(container.querySelectorAll('[aria-label="Copy response as markdown"]')).toHaveLength(1);
  });

  it("copies raw markdown and confirms the selected response for 1.5s", async () => {
    vi.useFakeTimers();
    apiMocks.getSessionMessages.mockResolvedValue(messagesResponse([
      { role: "assistant", content: "**hello** world" },
      { role: "assistant", content: "second reply" },
    ]));
    await render();
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="Copy response as markdown"]')!.click();
    });
    expect(copyTextToClipboard).toHaveBeenCalledWith("**hello** world");
    expect(container.querySelectorAll('[aria-label="Response copied"]')).toHaveLength(1);
    expect(container.querySelectorAll('[aria-label="Copy response as markdown"]')).toHaveLength(1);
    await tick(1_499);
    expect(container.querySelector('[aria-label="Response copied"]')).toBeTruthy();
    await tick(1);
    expect(container.querySelector('[aria-label="Response copied"]')).toBeNull();
  });

  it("does not confirm when clipboard copy fails", async () => {
    copyTextToClipboard.mockResolvedValue(false);
    apiMocks.getSessionMessages.mockResolvedValue(messagesResponse([{ role: "assistant", content: "hello" }]));
    await render();
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="Copy response as markdown"]')!.click();
    });
    expect(container.querySelector('[aria-label="Response copied"]')).toBeNull();
  });

  it.each([
    { active: true, expectedId: "active" },
    { active: false, expectedId: "newest" },
  ])("falls back to $expectedId when the PTY session is unknown", async ({ active, expectedId }) => {
    vi.useFakeTimers();
    apiMocks.getSessions.mockResolvedValue(sessionsResponse([
      { id: "newest", is_active: false },
      { id: "active", is_active: active },
    ]));
    apiMocks.getSessionMessages.mockResolvedValue(messagesResponse([{ role: "assistant", content: "hello" }]));
    await render(null);
    expect(apiMocks.getSessions).toHaveBeenCalledWith(20, 0, "myprofile", "recent");
    expect(apiMocks.getSessionMessages).toHaveBeenCalledWith(expectedId, "myprofile");
    await tick();
    expect(apiMocks.getSessions).toHaveBeenCalledTimes(1);
    expect(apiMocks.getSessionMessages).toHaveBeenCalledTimes(2);
  });

  it("shows an empty state when there are no stored sessions", async () => {
    apiMocks.getSessions.mockResolvedValue(sessionsResponse([]));
    await render(null);
    expect(container.textContent).toContain("No stored session yet — send a message first.");
    expect(apiMocks.getSessionMessages).not.toHaveBeenCalled();
  });

  it("surfaces session lookup errors and retries on the next poll", async () => {
    vi.useFakeTimers();
    apiMocks.getSessions.mockRejectedValueOnce(new Error("Session lookup failed"))
      .mockResolvedValue(sessionsResponse([{ id: "found", is_active: true }]));
    apiMocks.getSessionMessages.mockResolvedValue(messagesResponse([{ role: "assistant", content: "recovered reply" }]));
    await render(null);
    expect(container.textContent).toContain("Session lookup failed");
    expect(container.textContent).not.toContain("No stored session yet");
    await tick();
    expect(container.textContent).toContain("recovered reply");
    expect(container.textContent).not.toContain("Session lookup failed");
  });

  it("polls only in visible tabs and stops on unmount", async () => {
    vi.useFakeTimers();
    const visibility = vi.spyOn(document, "visibilityState", "get");
    apiMocks.getSessionMessages.mockResolvedValue(messagesResponse([{ role: "assistant", content: "hello" }]));
    await render();
    expect(apiMocks.getSessionMessages).toHaveBeenCalledTimes(1);
    visibility.mockReturnValue("hidden");
    await tick();
    expect(apiMocks.getSessionMessages).toHaveBeenCalledTimes(1);
    visibility.mockReturnValue("visible");
    await tick();
    expect(apiMocks.getSessionMessages).toHaveBeenCalledTimes(2);
    await act(async () => root.unmount());
    unmounted = true;
    await tick(15_000);
    expect(apiMocks.getSessionMessages).toHaveBeenCalledTimes(2);
  });

  it("keeps the last good messages visible through a refresh failure", async () => {
    vi.useFakeTimers();
    apiMocks.getSessionMessages.mockResolvedValueOnce(messagesResponse([{ role: "assistant", content: "saved reply" }]))
      .mockRejectedValueOnce(new Error("Refresh failed"))
      .mockResolvedValue(messagesResponse([{ role: "assistant", content: "updated reply" }]));
    await render();
    await tick();
    expect(container.textContent).toContain("saved reply");
    expect(container.textContent).toContain("Refresh failed");
    await tick();
    expect(container.textContent).toContain("updated reply");
    expect(container.textContent).not.toContain("Refresh failed");
  });

  it("does not overlap a slow request with subsequent polls", async () => {
    vi.useFakeTimers();
    let finish!: (value: ReturnType<typeof messagesResponse>) => void;
    apiMocks.getSessionMessages.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    await render();
    await tick(15_000);
    expect(apiMocks.getSessionMessages).toHaveBeenCalledTimes(1);
    await act(async () => finish(messagesResponse([{ role: "assistant", content: "slow reply" }])));
    expect(container.textContent).toContain("slow reply");
  });

  it("clears the previous session and ignores its late response when switching targets", async () => {
    vi.useFakeTimers();
    let finishOld!: (value: ReturnType<typeof messagesResponse>) => void;
    apiMocks.getSessionMessages.mockResolvedValueOnce(messagesResponse([{ role: "assistant", content: "old reply" }]))
      .mockReturnValueOnce(new Promise((resolve) => { finishOld = resolve; }))
      .mockResolvedValue(messagesResponse([{ role: "assistant", content: "new reply" }]));
    await render();
    await tick();
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="Copy response as markdown"]')!.click();
    });
    expect(container.querySelector('[aria-label="Response copied"]')).toBeTruthy();
    await render("s2", "otherprofile");
    expect(apiMocks.getSessionMessages).toHaveBeenLastCalledWith("s2", "otherprofile");
    expect(container.textContent).toContain("new reply");
    expect(container.textContent).not.toContain("old reply");
    expect(container.querySelector('[aria-label="Response copied"]')).toBeNull();
    await act(async () => finishOld(messagesResponse([{ role: "assistant", content: "late old reply" }])));
    expect(container.textContent).toContain("new reply");
    expect(container.textContent).not.toContain("late old reply");
  });
});
