import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestLogger } from "@/__tests__/helpers";
import { getOutlookClientForEmailId } from "@/utils/email-account-client";
import {
  autoSwitchMailboxes,
  OWNER_DOWN_CHECKS,
} from "@/utils/outlook/mailbox-auto-switch";
import { createManagedOutlookSubscription } from "@/utils/outlook/subscription-manager";

vi.mock("server-only", () => ({}));
vi.mock("@/utils/prisma", () => ({
  default: {
    emailAccount: { findMany: async () => [{ id: "account-1" }] },
  },
}));
const store = vi.hoisted(() => new Map<string, unknown>());
vi.mock("@/utils/redis", () => ({
  redis: {
    get: async (key: string) => store.get(key) ?? null,
    set: async (key: string, value: unknown) => {
      store.set(key, value);
    },
    del: async (key: string) => {
      store.delete(key);
    },
    incr: async (key: string) => {
      const next = Number(store.get(key) ?? 0) + 1;
      store.set(key, next);
      return next;
    },
    expire: async () => 1,
  },
}));
vi.mock("@/utils/email-account-client", () => ({
  getOutlookClientForEmailId: vi.fn(),
}));
vi.mock("@/utils/outlook/subscription-manager", () => ({
  createManagedOutlookSubscription: vi.fn(),
}));
const testEnv = vi.hoisted(() => ({
  MAILBOX_PRIMARY_HOST: "pc.example.ts.net" as string | undefined,
}));
vi.mock("@/env", () => ({ env: testEnv }));
const ownUrl = vi.hoisted(() => ({
  value: "https://mac.example.ts.net/api/outlook/webhook",
}));
vi.mock("@/utils/outlook/watch", () => ({
  getOutlookNotificationUrl: () => new URL(ownUrl.value),
}));

const logger = createTestLogger();
const MAC = "https://mac.example.ts.net/api/outlook/webhook";
const PC = "https://pc.example.ts.net/api/outlook/webhook";

describe("mailbox auto-switch", () => {
  let subscriptions: Array<Record<string, unknown>>;
  let ownerAnswers: boolean;

  beforeEach(() => {
    store.clear();
    ownUrl.value = MAC;
    testEnv.MAILBOX_PRIMARY_HOST = "pc.example.ts.net";
    ownerAnswers = true;
    subscriptions = [subscription("pc-sub", PC)];

    const client = {
      api: (path: string) => ({
        get: async () => ({ value: subscriptions }),
        delete: async () => {
          const id = path.replace("/subscriptions/", "");
          subscriptions = subscriptions.filter((s) => s.id !== id);
        },
      }),
    };
    vi.mocked(getOutlookClientForEmailId).mockResolvedValue({
      getClient: () => client,
    } as never);
    vi.mocked(createManagedOutlookSubscription).mockImplementation(async () => {
      subscriptions.push(subscription("new-sub", ownUrl.value));
      return {} as never;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        if (!ownerAnswers) throw new TypeError("fetch failed");
        return new Response(null, { status: 405 });
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("leaves the mailbox alone while this copy owns it", async () => {
    subscriptions = [subscription("mac-sub", MAC)];

    const [result] = await autoSwitchMailboxes(logger);

    expect(result.action).toBe("owner");
    expect(hosts()).toEqual(["mac.example.ts.net"]);
  });

  it("keeps standing by while the owner answers", async () => {
    const [result] = await autoSwitchMailboxes(logger);

    expect(result.action).toBe("standby");
    expect(hosts()).toEqual(["pc.example.ts.net"]);
  });

  it("takes over only after the owner misses every check in a row", async () => {
    ownerAnswers = false;

    for (let check = 1; check < OWNER_DOWN_CHECKS; check++) {
      const [result] = await autoSwitchMailboxes(logger);
      expect(result.action).toBe("standby");
    }
    const [result] = await autoSwitchMailboxes(logger);

    expect(result.action).toBe("took-over");
    expect(hosts()).toEqual(["mac.example.ts.net"]);
  });

  it("starts counting again when the owner answers between misses", async () => {
    ownerAnswers = false;
    for (let check = 1; check < OWNER_DOWN_CHECKS; check++) {
      await autoSwitchMailboxes(logger);
    }
    ownerAnswers = true;
    await autoSwitchMailboxes(logger);
    ownerAnswers = false;

    const [result] = await autoSwitchMailboxes(logger);

    expect(result.action).toBe("standby");
    expect(hosts()).toEqual(["pc.example.ts.net"]);
  });

  it("counts an owner that answers with a server error as down", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 502 })),
    );

    let result = { action: "" };
    for (let check = 1; check <= OWNER_DOWN_CHECKS; check++) {
      [result] = await autoSwitchMailboxes(logger);
    }

    expect(result.action).toBe("took-over");
  });

  it("the primary takes the mailbox back as soon as it runs", async () => {
    ownUrl.value = PC;
    subscriptions = [subscription("mac-sub", MAC)];

    const [result] = await autoSwitchMailboxes(logger);

    expect(result.action).toBe("took-over");
    expect(hosts()).toEqual(["pc.example.ts.net"]);
  });

  it("keeps the owner's webhook when this copy's own webhook can't be created", async () => {
    ownUrl.value = PC;
    subscriptions = [subscription("mac-sub", MAC)];
    vi.mocked(createManagedOutlookSubscription).mockResolvedValue(null);

    const [result] = await autoSwitchMailboxes(logger);

    expect(result.action).toBe("takeover-failed");
    expect(hosts()).toEqual(["mac.example.ts.net"]);
  });

  function hosts() {
    return subscriptions.map((s) => new URL(String(s.notificationUrl)).host);
  }
});

function subscription(id: string, notificationUrl: string) {
  return {
    id,
    notificationUrl,
    resource: "/me/messages",
    expirationDateTime: new Date(Date.now() + 86_400_000).toISOString(),
  };
}
