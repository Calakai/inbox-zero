/** @vitest-environment jsdom */

import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Messages } from "@/components/assistant-chat/messages";
import type { ChatMessage } from "@/components/assistant-chat/types";

vi.mock("@/components/assistant-chat/overview", () => ({
  Overview: () => null,
}));
// Stand-ins so the test covers how parts are grouped, not how each renders.
vi.mock("@/components/assistant-chat/message-part", () => ({
  MessagePart: ({ part }: { part: { type: string; text?: string } }) => (
    <div>{part.text ?? part.type}</div>
  ),
}));
vi.mock("@/components/assistant-chat/tools", () => ({
  SearchInboxResult: () => <div>tool-searchInbox</div>,
}));
vi.mock("@/components/assistant-chat/messaging-channel-hint", () => ({
  MessagingChannelHint: () => null,
}));
vi.mock("@/components/ai-elements/conversation", () => ({
  Conversation: ({ children }: { children: ReactNode }) => <>{children}</>,
  ConversationContent: ({ children }: { children: ReactNode }) => (
    <>{children}</>
  ),
  ConversationScrollButton: () => null,
}));

afterEach(() => {
  cleanup();
});

describe("Messages", () => {
  it("leaves a lone lookup as its own row", () => {
    renderMessages([
      finishedTool("tool-getUserRulesAndSettings", { rules: [] }),
      { type: "text", text: "Done.", state: "done" },
    ]);

    expect(screen.getByText("tool-getUserRulesAndSettings")).toBeTruthy();
    expect(screen.queryByTestId("chat-activity-group")).toBeNull();
  });
});

function renderMessages(parts: unknown[]) {
  const messages = [
    {
      id: "user-1",
      role: "user",
      parts: [{ type: "text", text: "Label these" }],
    },
    { id: "reply-1", role: "assistant", parts },
  ] as ChatMessage[];

  render(
    <Messages
      status="ready"
      messages={messages}
      persistedMessageIds={new Set(["user-1", "reply-1"])}
      isArtifactVisible={false}
      regenerate={vi.fn()}
      setInput={vi.fn()}
      setMessages={vi.fn()}
    />,
  );
}

function finishedTool(type: string, output: unknown) {
  return {
    type,
    toolCallId: `${type}-${Math.random()}`,
    state: "output-available",
    input: {},
    output,
  };
}
