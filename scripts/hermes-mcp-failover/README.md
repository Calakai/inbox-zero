# Inbox Zero MCP failover for Hermes

**Solves:** Hermes loses its Inbox Zero tools whenever the one machine running Inbox Zero is down or paused. With two self-hosted copies (a primary and a backup), this proxy keeps Hermes connected to whichever copy answers.

## How it works

Hermes runs `failover.py` as a local MCP server (stdio). The proxy:

- signs in to each copy separately. Each copy only accepts tokens it issued itself, so one shared token or a plain URL proxy can't work;
- sends each tool call to the first copy that answers, primary first. A copy that fails is skipped for 60 seconds, then tried first again;
- fails over only when a copy couldn't be reached before the call was sent. Once a call has been sent, it never retries on the other copy, so a write can't happen twice;
- sends rule-changing tools (`create_rule`, `update_rule`, `delete_rule`, `run_rules`) to the primary only, so rules have one source. While the primary is down they return an error that says so;
- picks up tokens that another process wrote to the state folder (for example a `login`), so a running proxy needs no restart after a sign-in;
- lists tools from the first copy that answers and keeps the last good list for when none does.

Which copy acts on the mailbox by itself (rules on new mail, scheduled jobs) is decided separately, by the Outlook webhook claim. See `scripts/local/README.md` § Only one copy acts on the mailbox.

## Setup

Needs [uv](https://docs.astral.sh/uv/). The script declares its own dependency (`mcp`), pinned.

1. Sign in once per copy. Each opens a browser to that copy's consent page and waits for the redirect to `http://127.0.0.1:33418/callback`:

   ```sh
   uv run failover.py login --state-dir ~/.inbox-zero-failover \
     --upstream primary=https://primary.example.ts.net:8443/mcp \
     --upstream backup=https://backup.example.ts.net:8443/mcp
   ```

2. Point Hermes at the proxy instead of the copy's URL (`config.yaml`, `mcp_servers`):

   ```yaml
   inbox-zero:
     command: uv
     args: [run, --quiet, /path/to/failover.py, serve,
            --state-dir, /home/you/.inbox-zero-failover,
            --upstream, primary=https://primary.example.ts.net:8443/mcp,
            --upstream, backup=https://backup.example.ts.net:8443/mcp]
     tools:
       include: [...]   # unchanged
   ```

The state folder holds OAuth tokens: keep it private (the files are created `0600`).

## Tests

```sh
uv run test_failover.py
```
