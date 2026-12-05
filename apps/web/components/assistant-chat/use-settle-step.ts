import { useChat } from "@/providers/ChatProvider";

// The step line reads the message, so it has to hear a card's answer too. The
// answer goes under `settled`, which only the step rail reads: the cards keep
// rendering from the saved output and their own state.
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
                output: { ...(part.output as object), settled: patch },
              } as typeof part)
            : part,
        ),
      })),
    );
  };
}
