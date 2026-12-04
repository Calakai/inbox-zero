import { createHash } from "node:crypto";
import { vi } from "vitest";
import { getMockMessage } from "@/__tests__/helpers";
import type { OutlookFolder } from "@/utils/outlook/folders";
import { createRateLimitKey } from "@/utils/rate-limit";
import { redis } from "@/utils/redis";
import type { ParsedMessage } from "@/utils/types";

export const gmailAccount = {
  id: "account_1",
  email: "owner@example.com",
  name: null,
  provider: "google",
};
export const outlookAccount = { ...gmailAccount, provider: "microsoft" };

let nextMessage = 0;

// A result page the way a provider returns it: whole, with a token for the next.
export function page(
  count: number,
  nextPageToken?: string,
  parentFolderId?: string,
) {
  return {
    messages: Array.from({ length: count }, () => {
      const id = `m${nextMessage++}`;
      return {
        ...getMockMessage({ id, threadId: `thread-${id}` }),
        parentFolderId,
      } as ParsedMessage;
    }),
    nextPageToken,
  };
}

export function heldKey(folderId: string) {
  return createRateLimitKey([
    "mcp",
    "folder-held-mail",
    outlookAccount.id,
    createHash("sha256").update(folderId).digest("hex"),
  ]);
}

export const recordedKeys = () =>
  vi.mocked(redis.set).mock.calls.map(([key]) => key);

// Redis as a map, so a folder recorded by one call can be read by the next.
export function useRedisMap() {
  const store = new Map<string, unknown>();
  vi.mocked(redis.get).mockImplementation(
    async (key: string) => store.get(key) ?? null,
  );
  vi.mocked(redis.set).mockImplementation(async (key: string, value) => {
    store.set(key, value);
    return "OK";
  });
}

export function folder(overrides: Partial<OutlookFolder> = {}): OutlookFolder {
  return {
    id: "folder",
    displayName: "Folder",
    childFolders: [],
    childFolderCount: 0,
    totalItemCount: 0,
    unreadItemCount: 0,
    ...overrides,
  };
}
