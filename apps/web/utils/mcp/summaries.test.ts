import { describe, expect, it } from "vitest";
import {
  archiveFolderSummary,
  createDraftSummary,
  createRuleSummary,
  deleteFolderSummary,
  deleteRuleSummary,
  emails,
  labelThreadsSummary,
  labelThreadSummary,
  markReadSummary,
  moveFolderToInboxSummary,
  moveThreadsSummary,
  runRulesSummary,
  updateRuleSummary,
  updateThreadsSummary,
  updateThreadSummary,
} from "./summaries";

describe("emails", () => {
  it.each([
    [0, "0 emails"],
    [1, "1 email"],
    [12, "12 emails"],
  ])("counts %i", (n, expected) => {
    expect(emails(n)).toBe(expected);
  });
});

describe("archiveFolderSummary", () => {
  it.each([
    [
      "one",
      { archived: 1, failed: 0, moreLeft: false },
      "Archived 1 email from Marketing; it is now empty.",
    ],
    [
      "many",
      { archived: 12, failed: 0, moreLeft: false },
      "Archived 12 emails from Marketing; it is now empty.",
    ],
    [
      "partial",
      { archived: 10, failed: 2, moreLeft: false },
      "Archived 10 of 12 emails from Marketing; 2 could not be moved and are still there.",
    ],
    [
      "partial, one failed",
      { archived: 10, failed: 1, moreLeft: false },
      "Archived 10 of 11 emails from Marketing; 1 could not be moved and is still there.",
    ],
    [
      "more left",
      { archived: 1000, failed: 0, moreLeft: true },
      "Archived 1000 emails from Marketing; more are left, so call archive_folder again.",
    ],
    [
      "partial and more left",
      { archived: 998, failed: 2, moreLeft: true },
      "Archived 998 of 1000 emails from Marketing; 2 could not be moved and are still there; more are left, so call archive_folder again.",
    ],
    [
      "zero",
      { archived: 0, failed: 0, moreLeft: false },
      "Archived nothing: Marketing was already empty.",
    ],
    [
      "all failed",
      { archived: 0, failed: 3, moreLeft: false },
      "Archived nothing: 3 emails in Marketing could not be moved and are still there.",
    ],
    [
      "one failed, none moved",
      { archived: 0, failed: 1, moreLeft: false },
      "Archived nothing: 1 email in Marketing could not be moved and is still there.",
    ],
  ])("%s", (_case, counts, expected) => {
    expect(archiveFolderSummary({ path: "Marketing", ...counts })).toBe(
      expected,
    );
  });
});

describe("moveFolderToInboxSummary", () => {
  it.each([
    [
      "one",
      { moved: 1, failed: 0, moreLeft: false },
      "Moved 1 email from Marketing to the Inbox; it is now empty.",
    ],
    [
      "many",
      { moved: 12, failed: 0, moreLeft: false },
      "Moved 12 emails from Marketing to the Inbox; it is now empty.",
    ],
    [
      "partial",
      { moved: 10, failed: 2, moreLeft: false },
      "Moved 10 of 12 emails from Marketing to the Inbox; 2 could not be moved and are still there.",
    ],
    [
      "more left",
      { moved: 1000, failed: 0, moreLeft: true },
      "Moved 1000 emails from Marketing to the Inbox; more are left, so call move_folder_to_inbox again.",
    ],
    [
      "zero",
      { moved: 0, failed: 0, moreLeft: false },
      "Moved nothing: Marketing was already empty.",
    ],
    [
      "all failed",
      { moved: 0, failed: 3, moreLeft: false },
      "Moved nothing: 3 emails in Marketing could not be moved and are still there.",
    ],
  ])("%s", (_case, counts, expected) => {
    expect(moveFolderToInboxSummary({ path: "Marketing", ...counts })).toBe(
      expected,
    );
  });
});

describe("markReadSummary", () => {
  const folder = { path: "Newsletters" };
  const sender = { sender: "news@shop.example" };
  const both = { ...folder, ...sender };

  it.each([
    [
      "one",
      { ...folder, read: true, marked: 1, failed: 0, moreLeft: false },
      "Marked 1 email in Newsletters read.",
    ],
    [
      "many",
      { ...folder, read: true, marked: 5, failed: 0, moreLeft: false },
      "Marked 5 emails in Newsletters read.",
    ],
    [
      "sender",
      { ...sender, read: true, marked: 5, failed: 0, moreLeft: false },
      "Marked 5 emails from news@shop.example read.",
    ],
    [
      "sender in a folder",
      { ...both, read: true, marked: 5, failed: 0, moreLeft: false },
      "Marked 5 emails from news@shop.example in Newsletters read.",
    ],
    [
      "read: false",
      { ...folder, read: false, marked: 5, failed: 0, moreLeft: false },
      "Marked 5 emails in Newsletters unread.",
    ],
    [
      "partial",
      { ...folder, read: true, marked: 3, failed: 2, moreLeft: false },
      "Marked 3 of 5 emails in Newsletters read; 2 could not be changed and are still unread.",
    ],
    [
      "partial, one failed",
      { ...folder, read: true, marked: 3, failed: 1, moreLeft: false },
      "Marked 3 of 4 emails in Newsletters read; 1 could not be changed and is still unread.",
    ],
    [
      "partial, read: false",
      { ...sender, read: false, marked: 3, failed: 2, moreLeft: false },
      "Marked 3 of 5 emails from news@shop.example unread; 2 could not be changed and are still read.",
    ],
    [
      "more left",
      { ...folder, read: true, marked: 1000, failed: 0, moreLeft: true },
      "Marked 1000 emails in Newsletters read; more are left, so call mark_read again.",
    ],
    [
      "zero",
      { ...folder, read: true, marked: 0, failed: 0, moreLeft: false },
      "Marked nothing: no unread emails in Newsletters.",
    ],
    [
      "zero, read: false",
      { ...folder, read: false, marked: 0, failed: 0, moreLeft: false },
      "Marked nothing: no read emails in Newsletters.",
    ],
    [
      "zero, sender",
      { ...sender, read: true, marked: 0, failed: 0, moreLeft: false },
      "Marked nothing: no unread emails from news@shop.example.",
    ],
    [
      "zero, sender in a folder",
      { ...both, read: true, marked: 0, failed: 0, moreLeft: false },
      "Marked nothing: no unread emails from news@shop.example in Newsletters.",
    ],
    [
      "all failed",
      { ...folder, read: true, marked: 0, failed: 3, moreLeft: false },
      "Marked nothing: 3 emails in Newsletters could not be changed and are still unread.",
    ],
  ])("%s", (_case, input, expected) => {
    expect(markReadSummary(input)).toBe(expected);
  });
});

describe("every number in a count sentence is a count it was given", () => {
  const grid = [0, 1, 2, 7, 12, 1000];
  const cases = grid.flatMap((done) =>
    grid.flatMap((failed) =>
      [false, true].map((moreLeft) => ({ done, failed, moreLeft })),
    ),
  );

  function numbersIn(sentence: string) {
    return (sentence.match(/\d+/g) ?? []).map(Number);
  }

  function expectHonestCounts(
    sentence: string,
    { done, failed }: { done: number; failed: number },
  ) {
    const allowed = new Set([done, failed, done + failed]);
    for (const n of numbersIn(sentence)) expect(allowed).toContain(n);
    if (done > 0) expect(numbersIn(sentence)).toContain(done);
    if (failed > 0) expect(numbersIn(sentence)).toContain(failed);
    if (done === 0) expect(sentence).toMatch(/ nothing/);
  }

  it.each(cases)("archive_folder %o", ({ done, failed, moreLeft }) => {
    expectHonestCounts(
      archiveFolderSummary({
        path: "Marketing",
        archived: done,
        failed,
        moreLeft,
      }),
      { done, failed },
    );
  });

  it.each(cases)("move_folder_to_inbox %o", ({ done, failed, moreLeft }) => {
    expectHonestCounts(
      moveFolderToInboxSummary({
        path: "Marketing",
        moved: done,
        failed,
        moreLeft,
      }),
      { done, failed },
    );
  });

  it.each(cases)("mark_read %o", ({ done, failed, moreLeft }) => {
    for (const read of [true, false])
      expectHonestCounts(
        markReadSummary({
          path: "Newsletters",
          sender: "news@shop.example",
          read,
          marked: done,
          failed,
          moreLeft,
        }),
        { done, failed },
      );
  });

  it("claims the folder is empty only when nothing failed and nothing is left", () => {
    for (const { done, failed, moreLeft } of cases) {
      const sentence = archiveFolderSummary({
        path: "Marketing",
        archived: done,
        failed,
        moreLeft,
      });
      const claimsEmpty = /empty/.test(sentence);
      expect(claimsEmpty).toBe(failed === 0 && !moreLeft);
    }
  });
});

describe("deleteFolderSummary", () => {
  it("names the folder it deleted", () => {
    expect(deleteFolderSummary("Old Projects")).toBe(
      "Deleted the empty folder Old Projects.",
    );
  });
});

describe("updateThreadSummary", () => {
  it.each([
    [
      "archive",
      "Deleted Items",
      "Archived 1 conversation; unarchive moves it back.",
    ],
    [
      "unarchive",
      "Deleted Items",
      "The conversation has nothing left in Archive; anything that was there is back in the Inbox.",
    ],
    [
      "trash",
      "Deleted Items",
      "Moved 1 conversation to Deleted Items; it can be restored.",
    ],
    ["trash", "Trash", "Moved 1 conversation to Trash; it can be restored."],
    ["mark_read", "Trash", "Marked 1 conversation read."],
    ["mark_unread", "Trash", "Marked 1 conversation unread."],
  ] as const)("%s (%s)", (action, trashFolder, expected) => {
    expect(updateThreadSummary({ action, trashFolder })).toBe(expected);
  });
});

describe("labelThreadSummary", () => {
  it.each([
    [
      "one message",
      { labelName: "FYI", removed: false, messages: 1 },
      'Added the label "FYI" to 1 message in 1 conversation.',
    ],
    [
      "many messages",
      { labelName: "FYI", removed: false, messages: 2 },
      'Added the label "FYI" to 2 messages in 1 conversation.',
    ],
    [
      "no messages",
      { labelName: "FYI", removed: false, messages: 0 },
      'Added nothing: the conversation has no messages, so the label "FYI" was not added.',
    ],
    [
      "removed",
      { labelName: "FYI", removed: true },
      'The conversation no longer has the label "FYI".',
    ],
  ])("%s", (_case, input, expected) => {
    expect(labelThreadSummary(input)).toBe(expected);
  });
});

describe("summaries for a list of threads", () => {
  const failedIds = (n: number) =>
    Array.from({ length: n }, (_, i) => `thread${"x".repeat(i + 1)}`);

  it.each<
    [
      string,
      Omit<Parameters<typeof updateThreadsSummary>[0], "trashFolder">,
      string,
    ]
  >([
    [
      "archive, all done",
      { action: "archive", total: 3, failedThreadIds: [] },
      "Archived 3 conversations; unarchive moves them back.",
    ],
    [
      "unarchive, all done",
      { action: "unarchive", total: 2, failedThreadIds: [] },
      "Unarchived 2 conversations; anything of theirs in Archive is back in the Inbox.",
    ],
    [
      "trash, all done",
      { action: "trash", total: 2, failedThreadIds: [] },
      "Moved 2 conversations to Deleted Items; they can be restored.",
    ],
    [
      "mark read, all done",
      { action: "mark_read", total: 5, failedThreadIds: [] },
      "Marked 5 conversations read.",
    ],
    [
      "mark unread, one thread",
      { action: "mark_unread", total: 1, failedThreadIds: [] },
      "Marked 1 conversation unread.",
    ],
    [
      "some failed",
      { action: "archive", total: 5, failedThreadIds: failedIds(2) },
      "Archived 3 of 5 conversations; unarchive moves them back; 2 could not be changed (threadx, threadxx; see failed).",
    ],
    [
      "more failed than are named",
      { action: "mark_read", total: 10, failedThreadIds: failedIds(5) },
      "Marked 5 of 10 conversations read; 5 could not be changed (threadx, threadxx, threadxxx, and 2 more; see failed).",
    ],
    [
      "all failed",
      { action: "archive", total: 2, failedThreadIds: failedIds(2) },
      "Archived nothing: all 2 conversations could not be changed (threadx, threadxx; see failed).",
    ],
    [
      "the one thread failed",
      { action: "mark_read", total: 1, failedThreadIds: failedIds(1) },
      "Marked nothing: the conversation could not be changed (threadx; see failed).",
    ],
  ])("update_thread, %s", (_case, input, expected) => {
    expect(
      updateThreadsSummary({ ...input, trashFolder: "Deleted Items" }),
    ).toBe(expected);
  });

  it("names Trash for a Gmail trash", () => {
    expect(
      updateThreadsSummary({
        action: "trash",
        trashFolder: "Trash",
        total: 2,
        failedThreadIds: [],
      }),
    ).toBe("Moved 2 conversations to Trash; they can be restored.");
  });

  it.each([
    [
      { total: 4, failedThreadIds: [] },
      'Moved 4 conversations to "Clients"; move them back with update_thread unarchive or move_thread.',
    ],
    [
      { total: 4, failedThreadIds: failedIds(1) },
      'Moved 3 of 4 conversations to "Clients"; move them back with update_thread unarchive or move_thread; 1 could not be changed (threadx; see failed).',
    ],
    [
      { total: 2, failedThreadIds: failedIds(2) },
      "Moved nothing: all 2 conversations could not be changed (threadx, threadxx; see failed).",
    ],
  ])("move_thread %#", (input, expected) => {
    expect(moveThreadsSummary({ path: "Clients", ...input })).toBe(expected);
  });

  it.each([
    [
      { removed: false, total: 3, messages: 7, failedThreadIds: [] },
      'Added the label "FYI" to 7 messages in 3 conversations.',
    ],
    [
      { removed: false, total: 3, messages: 4, failedThreadIds: failedIds(1) },
      'Added the label "FYI" to 4 messages in 2 of 3 conversations; 1 could not be changed (threadx; see failed).',
    ],
    [
      { removed: true, total: 3, messages: 0, failedThreadIds: [] },
      'The label "FYI" is no longer on 3 conversations.',
    ],
    [
      { removed: true, total: 3, messages: 0, failedThreadIds: failedIds(1) },
      'The label "FYI" is no longer on 2 of 3 conversations; 1 could not be changed (threadx; see failed).',
    ],
    [
      { removed: false, total: 2, messages: 0, failedThreadIds: failedIds(2) },
      "Added nothing: all 2 conversations could not be changed (threadx, threadxx; see failed).",
    ],
  ])("label_thread %#", (input, expected) => {
    expect(labelThreadsSummary({ labelName: "FYI", ...input })).toBe(expected);
  });

  it("states only counts it was given, for every mix of done and failed", () => {
    for (const total of [1, 2, 7, 100])
      for (let failed = 0; failed <= total; failed++) {
        const done = total - failed;
        const allowed = new Set([done, failed, total, 3]);
        const sentences = [
          updateThreadsSummary({
            action: "archive",
            trashFolder: "Trash",
            total,
            failedThreadIds: failedIds(failed),
          }),
          moveThreadsSummary({
            path: "Clients",
            total,
            failedThreadIds: failedIds(failed),
          }),
        ];
        for (const sentence of sentences) {
          // 3 is how many failed IDs are named before "and N more".
          const numbers = (
            sentence.replace(/threadx+/g, "").match(/\d+/g) ?? []
          ).map(Number);
          for (const n of numbers)
            expect(allowed.has(n) || n === failed - 3).toBe(true);
          // "the conversation" names no number when the only one failed.
          if (failed > 0 && total > 1) expect(numbers).toContain(failed);
          if (done === 0) expect(sentence).toMatch(/ nothing/);
        }
      }
  });
});

describe("createDraftSummary", () => {
  it("says a new draft was not sent", () => {
    expect(createDraftSummary({ to: "a@example.com", reply: false })).toBe(
      "Saved a draft to a@example.com; it was not sent.",
    );
  });

  it("says a reply draft sits in the same conversation and was not sent", () => {
    expect(createDraftSummary({ to: "a@example.com", reply: true })).toBe(
      "Saved a reply draft to a@example.com in the same conversation; it was not sent.",
    );
  });
});

describe("runRulesSummary", () => {
  const receipts = {
    ruleName: "Receipts",
    alreadyProcessed: false,
    actions: [
      { type: "LABEL", label: "Receipts", folderName: null },
      { type: "ARCHIVE", label: null, folderName: null },
    ],
  };
  const withDelayedArchive = [
    {
      type: "LABEL",
      label: "Receipts",
      folderName: null,
      delayInMinutes: null,
    },
    { type: "ARCHIVE", label: null, folderName: null, delayInMinutes: 60 },
  ];
  const noMatch = {
    ruleName: null,
    alreadyProcessed: false,
    status: "SKIPPED",
    actions: [],
  };

  it.each([
    [
      "preview, match",
      { preview: true, results: [{ ...receipts, status: "SKIPPED" }] },
      'Preview only, nothing changed: the rule "Receipts" would match (label "Receipts", archive).',
    ],
    [
      "preview, two matches",
      {
        preview: true,
        results: [
          { ...receipts, status: "APPLIED" },
          {
            ruleName: "Projects",
            alreadyProcessed: false,
            status: "APPLIED",
            actions: [{ type: "MOVE_FOLDER", label: null, folderName: "Work" }],
          },
        ],
      },
      'Preview only, nothing changed: the rule "Receipts" would match (label "Receipts", archive); the rule "Projects" would match (move to the folder Work).',
    ],
    [
      "preview, no match",
      { preview: true, results: [noMatch] },
      "Preview only, nothing changed: no rule matches this email.",
    ],
    [
      "applied, no match",
      { preview: false, results: [noMatch] },
      "No rule matched this email; nothing changed.",
    ],
    [
      "applied, ran",
      { preview: false, results: [{ ...receipts, status: "APPLIED" }] },
      'Ran the rule "Receipts" (label "Receipts", archive).',
    ],
    [
      "applied, scheduled",
      { preview: false, results: [{ ...receipts, status: "APPLYING" }] },
      'Started the rule "Receipts" (label "Receipts", archive); some of its actions are scheduled for later.',
    ],
    [
      "applied, failed",
      { preview: false, results: [{ ...receipts, status: "ERROR" }] },
      'The rule "Receipts" matched but failed while running (label "Receipts", archive); some of it may have gone through.',
    ],
    [
      "applied, matched but skipped",
      { preview: false, results: [{ ...receipts, status: "SKIPPED" }] },
      'The rule "Receipts" matched but was skipped; nothing changed.',
    ],
    [
      "already handled",
      {
        preview: false,
        results: [{ ...receipts, status: "APPLIED", alreadyProcessed: true }],
      },
      'Already handled earlier by the rule "Receipts" (label "Receipts", archive); nothing ran again.',
    ],
    [
      "already handled, and it failed then",
      {
        preview: false,
        results: [{ ...receipts, status: "ERROR", alreadyProcessed: true }],
      },
      'The rule "Receipts" already ran on this email earlier and failed (label "Receipts", archive); some of it may have gone through, and nothing ran again.',
    ],
    [
      "already handled, and its actions are still scheduled",
      {
        preview: false,
        results: [{ ...receipts, status: "APPLYING", alreadyProcessed: true }],
      },
      'The rule "Receipts" already started on this email earlier (label "Receipts", archive); some of its actions are scheduled for later, and nothing ran again.',
    ],
    [
      "already handled, and it was skipped then",
      {
        preview: false,
        results: [{ ...receipts, status: "SKIPPED", alreadyProcessed: true }],
      },
      'The rule "Receipts" matched this email earlier but was skipped; nothing ran again.',
    ],
    [
      "already handled, during a preview",
      {
        preview: true,
        results: [{ ...receipts, status: "APPLIED", alreadyProcessed: true }],
      },
      'Already handled earlier by the rule "Receipts" (label "Receipts", archive); nothing ran again.',
    ],
    [
      "already handled with no match",
      { preview: false, results: [{ ...noMatch, alreadyProcessed: true }] },
      "Already handled earlier: no rule matched this email; nothing ran again.",
    ],
    [
      "a rule with no actions",
      {
        preview: false,
        results: [{ ...receipts, actions: [], status: "APPLIED" }],
      },
      'Ran the rule "Receipts" (no actions).',
    ],
    [
      "ran, with a delayed action",
      {
        preview: false,
        results: [
          { ...receipts, actions: withDelayedArchive, status: "APPLIED" },
        ],
      },
      'Ran the rule "Receipts" (label "Receipts"); scheduled for later: archive.',
    ],
    [
      "started, with only delayed actions",
      {
        preview: false,
        results: [
          {
            ...receipts,
            actions: [withDelayedArchive[1]],
            status: "APPLYING",
          },
        ],
      },
      'Started the rule "Receipts"; scheduled for later: archive.',
    ],
    [
      "preview, with a delayed action",
      {
        preview: true,
        results: [
          { ...receipts, actions: withDelayedArchive, status: "APPLIED" },
        ],
      },
      'Preview only, nothing changed: the rule "Receipts" would match (label "Receipts", archive later).',
    ],
    [
      "already handled, with a delayed action",
      {
        preview: false,
        results: [
          {
            ...receipts,
            actions: withDelayedArchive,
            status: "APPLIED",
            alreadyProcessed: true,
          },
        ],
      },
      'Already handled earlier by the rule "Receipts" (label "Receipts", archive later); nothing ran again.',
    ],
  ])("%s", (_case, input, expected) => {
    expect(runRulesSummary(input)).toBe(expected);
  });
});

describe("rule summaries", () => {
  it("created", () => {
    expect(createRuleSummary("Digest")).toBe('Created the rule "Digest".');
  });

  it("replaced", () => {
    expect(updateRuleSummary("Digest")).toBe(
      'Replaced the rule "Digest" with the conditions and actions given.',
    );
  });

  it("deleted", () => {
    expect(deleteRuleSummary("Digest")).toBe('Deleted the rule "Digest".');
  });
});
