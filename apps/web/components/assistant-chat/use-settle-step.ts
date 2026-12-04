import { useChat } from "@/providers/ChatProvider";

// The step line reads the message, so it has to hear a card's answer too.
export function useSettleStep(toolCallId: string) {
  const { chat } = useChat();

  return (patch: {
    confirmationState: "confirmed" | "cancelled";
    confirmationResult?: unknown;
  }) => {
    chat?.setMessages((messages) =>
      messages.map((message) => ({
        ...message,
        parts: message.parts.map((part) =>
          "toolCallId" in part &&
          part.toolCallId === toolCallId &&
          part.state === "output-available"
            ? ({
                ...part,
                output: { ...(part.output as object), ...patch },
              } as typeof part)
            : part,
        ),
      })),
    );
  };
}
