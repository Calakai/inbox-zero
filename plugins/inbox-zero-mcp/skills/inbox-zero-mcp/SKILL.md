---
name: inbox-zero-mcp
description: Search Inbox Zero mail, read threads, create mailbox drafts, and manage automation rules through a remote MCP server. Use when the user wants ChatGPT, Claude, or Cursor to work with their Gmail or Outlook inbox.
---

# Inbox Zero MCP

Connect to the Inbox Zero MCP server configured in `mcp.json` (OAuth, Streamable HTTP). Hosted URL: `https://www.getinboxzero.com/mcp`.

## Tools

- `list_email_accounts` first when the user has more than one inbox. Pass `emailAccountId` or `emailAddress` on later calls.
- `search_inbox` for message metadata and snippets, 40 per call by default and up to 100 with `maxResults`. Do not treat snippets as full bodies. When `hasMore` is true, call it again with the same query, folder and account and `pageToken` set to `nextPageToken`. Pages are by position: do not archive, move or mark results between pages (page through everything first, or act and then search again without `pageToken`).
- `read_thread` for truncated plain-text bodies after you have a `threadId`.
- `create_draft` to save a mailbox draft. This does not send. Never invent a send tool. For a reply, pass the `messageId` you are answering as `replyToMessageId` so the draft lands in that thread.
- `update_thread` archives, unarchives, trashes (recoverable) or marks a thread read/unread; `label_thread` adds or removes an existing label; `move_thread` files a thread in one of the user's own Outlook folders; `run_rules` previews (apply=false) or applies your rules on one email. These three thread tools never delete permanently or send; `run_rules` with apply=true does exactly what the matched rule does for new mail.
- To change many threads, pass `threadIds` (up to 100 thread IDs from `search_inbox`) instead of `threadId`: one call instead of one per thread. The result says how many succeeded and lists each failure in `failed` with its reason. Send only the failed threads again, and tell the user which failed.
- Rule tools (`list_rules`, `get_rule`, `create_rule`, `update_rule`, `delete_rule`) and stats tools manage automation and analytics, not mail delivery.

## Safety

- Do not send email. Drafts stay in the mailbox until the user sends them.
- Do not dump full thread bodies into follow-up tool arguments; summarize.
- Disconnect and MCP access are controlled in Inbox Zero Settings → Account → MCP, not by this skill.
