import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { SessionMessage } from "@/lib/api";
import { MessageBubble, MessageList, splitCompactionContent } from "./SessionTranscript";

// Passthrough so assertions can see exactly what text the Markdown path
// would put in the DOM, without pulling in the real markdown parser.
vi.mock("@/components/Markdown", () => ({
  Markdown: ({ content }: { content: string }) => (
    <div data-testid="markdown">{content}</div>
  ),
}));

function msg(overrides: Partial<SessionMessage>): SessionMessage {
  return { role: "user", content: "", ...overrides };
}

describe("MessageBubble", () => {
  it("renders an assistant markdown message through Markdown", () => {
    const html = renderToStaticMarkup(
      <MessageBubble msg={msg({ role: "assistant", content: "**hello** world" })} />,
    );

    expect(html).toContain('data-testid="markdown"');
    expect(html).toContain("**hello** world");
  });

  it("renders a reasoning-markup assistant message through StructuredReasoning, not Markdown", () => {
    const html = renderToStaticMarkup(
      <MessageBubble
        msg={msg({
          role: "assistant",
          content:
            '<thinking>prose here <action>tool_call</action><result>{"ok":true}</result></thinking>',
        })}
      />,
    );

    // StructuredReasoning's distinctive labeled-block output, not raw tags.
    expect(html).toContain("Action");
    expect(html).toContain("Result");
    expect(html).toContain("tool_call");
    expect(html).not.toContain("&lt;thinking");
    // The structured path renders prose through Markdown too, but only
    // the "prose here" segment, not the whole tagged content verbatim.
    expect(html).not.toContain('data-testid="markdown">&lt;thinking');
  });

  it("without the actions prop, output is unchanged (no actions wrapper rendered)", () => {
    const html = renderToStaticMarkup(
      <MessageBubble msg={msg({ role: "user", content: "hi" })} />,
    );

    expect(html).not.toContain("ml-auto");
  });

  it("with the actions prop, renders its result right-aligned in the header row", () => {
    const html = renderToStaticMarkup(
      <MessageBubble
        msg={msg({ role: "user", content: "hi" })}
        actions={() => <button data-testid="copy-btn">Copy</button>}
      />,
    );

    expect(html).toContain("ml-auto");
    expect(html).toContain('data-testid="copy-btn"');
    expect(html).toContain("Copy");
  });
});

describe("splitCompactionContent", () => {
  it("splits prefixed content with the end marker into summary + remainder", () => {
    const content =
      "[CONTEXT SUMMARY]: earlier turns summarized here\n" +
      "--- END OF CONTEXT SUMMARY — respond to the message below, not the summary above ---\n" +
      "the actual assistant reply";

    const split = splitCompactionContent(content);

    expect(split).not.toBeNull();
    expect(split!.summary).toContain("[CONTEXT SUMMARY]:");
    expect(split!.summary).not.toContain("the actual assistant reply");
    expect(split!.remainder).toBe("the actual assistant reply");
  });

  it("returns null for ordinary, non-compaction content", () => {
    expect(splitCompactionContent("just a normal assistant reply")).toBeNull();
  });
});

describe("MessageList", () => {
  it("renders one MessageBubble per message", () => {
    const html = renderToStaticMarkup(
      <MessageList
        messages={[
          msg({ role: "user", content: "hi" }),
          msg({ role: "assistant", content: "hello" }),
        ]}
      />,
    );

    expect(html).toContain("hi");
    expect(html).toContain("hello");
  });
});
