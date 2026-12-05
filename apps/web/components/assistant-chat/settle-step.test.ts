import { describe, expect, it } from "vitest";
import { getStepDescriptor } from "@/components/assistant-chat/step-model";

describe("a step whose card was just answered", () => {
  const pending = {
    type: "tool-manageInbox",
    state: "output-available",
    input: { action: "trash_threads", threadIds: ["t1"] },
    output: {
      success: true,
      actionType: "trash_threads",
      requiresConfirmation: true,
      confirmationState: "pending",
    },
  };

  it("stops waiting and stays unfolded", () => {
    const step = getStepDescriptor({
      ...pending,
      output: {
        ...pending.output,
        settled: { confirmationState: "cancelled" },
      },
    } as never);

    expect(getStepDescriptor(pending as never).meta).toBe("waiting for you");
    expect(step.meta).not.toBe("waiting for you");
    expect(step.needsAction).toBe(true);
  });

  it("says a rule was deleted once it was", () => {
    const step = getStepDescriptor({
      type: "tool-manageSplitInbox",
      state: "output-available",
      input: { action: "delete", name: "Samples" },
      output: {
        success: true,
        requiresConfirmation: true,
        pendingDelete: { id: "s1", name: "Samples" },
        settled: { confirmationState: "confirmed" },
      },
    } as never);

    expect(step.label).toBe('Deleted split "Samples"');
    expect(step.meta).toBeUndefined();
  });

  it("does not call a change made while it still waits", () => {
    const memory = {
      type: "tool-saveMemory",
      state: "output-available",
      input: {},
      output: { success: true, requiresConfirmation: true },
    };

    expect(getStepDescriptor(memory as never).label).toBe(
      "Asked to save memory",
    );
    expect(
      getStepDescriptor({
        ...memory,
        output: {
          ...memory.output,
          settled: { confirmationState: "confirmed" },
        },
      } as never).label,
    ).toBe("Saved memory");
  });
});
