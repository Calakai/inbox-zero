# /// script
# requires-python = ">=3.12"
# dependencies = ["mcp==2.3.0"]
# ///
"""Inbox Zero MCP failover proxy for Hermes.

Hermes runs this as a local (stdio) MCP server. It signs in to each Inbox Zero
copy on its own, because each copy only accepts tokens it issued, and sends
every tool call to the first copy that answers, in the order given (primary
first). Rule-changing tools go to the primary only, so rules have one source.

    uv run failover.py login --upstream pc=https://pc.example/mcp --state-dir DIR
    uv run failover.py serve --upstream pc=... --upstream mac=... --state-dir DIR
"""

from __future__ import annotations

import argparse
import functools
import json
import os
import sys
import time
import webbrowser
from collections.abc import Awaitable, Callable
from contextlib import AsyncExitStack
from dataclasses import dataclass
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import anyio
import httpx2
from mcp import ClientSession, types
from mcp.client.auth.oauth2 import OAuthClientProvider
from mcp.client.streamable_http import streamable_http_client
from mcp.server.lowlevel.server import Server
from mcp.server.stdio import stdio_server
from mcp.shared.auth import (
    AuthorizationCodeResult,
    OAuthClientInformationFull,
    OAuthClientMetadata,
    OAuthMetadata,
    OAuthToken,
)

PRIMARY_ONLY_TOOLS = frozenset({"create_rule", "update_rule", "delete_rule", "run_rules"})
DOWN_SECONDS = 60
CONNECT_SECONDS = 2
INIT_SECONDS = 8
CALL_SECONDS = 120
CALLBACK_PORT = 33418
SIGN_IN_SECONDS = 300
SCOPE = "mcp:read mcp:write offline_access"


class Unreachable(Exception):
    """The copy failed before the tool call was sent, so another copy may take it."""


@dataclass(frozen=True)
class Upstream:
    name: str
    url: str


CallFn = Callable[[Upstream, str, dict], Awaitable[types.CallToolResult]]


class Router:
    """Picks which copy answers a call. Knows nothing about HTTP or OAuth."""

    def __init__(self, upstreams: list[Upstream], call: CallFn, clock=time.monotonic):
        self.upstreams = upstreams
        self.call = call
        self.clock = clock
        self.down_until: dict[str, float] = {}

    def order(self) -> list[Upstream]:
        now = self.clock()
        up = [u for u in self.upstreams if self.down_until.get(u.name, 0) <= now]
        down = [u for u in self.upstreams if u not in up]
        return up + down

    async def call_tool(self, name: str, args: dict) -> types.CallToolResult:
        primary = self.upstreams[0]
        candidates = [primary] if name in PRIMARY_ONLY_TOOLS else self.order()
        reasons = []
        for upstream in candidates:
            try:
                result = await self.call(upstream, name, args)
            except Unreachable as error:
                self.down_until[upstream.name] = self.clock() + DOWN_SECONDS
                reasons.append(f"{upstream.name}: {error}")
                log(f"{upstream.name} unreachable for {name}: {error}")
                continue
            self.down_until.pop(upstream.name, None)
            return result
        if name in PRIMARY_ONLY_TOOLS:
            text = f"Rules can change only while the {primary.name} copy of Inbox Zero is up. It did not answer ({'; '.join(reasons)})."
        else:
            text = f"No Inbox Zero copy answered ({'; '.join(reasons)})."
        return error_result(text)


class FileTokenStorage:
    """Tokens, their expiry, the registered client and the copy's OAuth endpoints, in one private JSON file."""

    def __init__(self, path: Path):
        self.path = path

    def _read(self) -> dict:
        return json.loads(self.path.read_text()) if self.path.exists() else {}

    def _write(self, data: dict) -> None:
        # why: written whole and swapped in, so a reader never sees a half-written file.
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        with os.fdopen(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as file:
            file.write(json.dumps(data))
        os.replace(tmp, self.path)

    async def get_tokens(self) -> OAuthToken | None:
        raw = self._read().get("tokens")
        return OAuthToken.model_validate(raw) if raw else None

    async def set_tokens(self, tokens: OAuthToken) -> None:
        expires_at = time.time() + tokens.expires_in if tokens.expires_in else None
        self._write({**self._read(), "tokens": tokens.model_dump(mode="json"), "expires_at": expires_at})

    def expires_at(self) -> float | None:
        return self._read().get("expires_at")

    def oauth_metadata(self) -> OAuthMetadata | None:
        raw = self._read().get("oauth_metadata")
        return OAuthMetadata.model_validate(raw) if raw else None

    def set_oauth_metadata(self, metadata: OAuthMetadata) -> None:
        self._write({**self._read(), "oauth_metadata": metadata.model_dump(mode="json")})

    async def get_client_info(self) -> OAuthClientInformationFull | None:
        raw = self._read().get("client")
        return OAuthClientInformationFull.model_validate(raw) if raw else None

    async def set_client_info(self, client_info: OAuthClientInformationFull) -> None:
        self._write({**self._read(), "client": client_info.model_dump(mode="json")})


class StoredOAuthProvider(OAuthClientProvider):
    """Remembers when the token expires and where to refresh it.

    why: the SDK's provider loads only the tokens from storage, so a new process
    treats an expired token as valid, gets a 401 and asks for a browser sign-in,
    and without the discovered token endpoint it would refresh at the wrong URL.
    """

    async def _initialize(self) -> None:
        await super()._initialize()
        storage: FileTokenStorage = self.context.storage
        self.context.token_expiry_time = storage.expires_at()
        self.context.oauth_metadata = self.context.oauth_metadata or storage.oauth_metadata()

    async def _auth_flow(self, request):
        # why: another process (a `login`) may have written newer tokens and spent the
        # refresh token held in memory. Taking the file's tokens first stops a refresh
        # that can only fail. The SDK's own lock still allows one refresh at a time.
        async with self.context.lock:
            await self._adopt_stored_tokens()
        flow = super()._auth_flow(request)
        try:
            response = None
            while True:
                try:
                    step = await flow.asend(response)
                except StopAsyncIteration:
                    return
                response = yield step
        finally:
            await flow.aclose()

    async def _handle_refresh_response(self, response: httpx2.Response) -> bool:
        spent = self.context.current_tokens
        if await super()._handle_refresh_response(response):
            return True
        # why: a sign-in made while this refresh was in flight leaves newer tokens on disk.
        await self._adopt_stored_tokens(unless=spent)
        return self.context.is_token_valid()

    async def _adopt_stored_tokens(self, unless: OAuthToken | None = None) -> None:
        storage: FileTokenStorage = self.context.storage
        stored = await storage.get_tokens()
        if not stored or stored == (unless or self.context.current_tokens):
            return
        self.context.current_tokens = stored
        self.context.token_expiry_time = storage.expires_at()
        self.context.client_info = await storage.get_client_info() or self.context.client_info
        self.context.oauth_metadata = storage.oauth_metadata() or self.context.oauth_metadata
        log(f"Took newer tokens from {storage.path.name}")

    async def _handle_token_response(self, response: httpx2.Response) -> None:
        await super()._handle_token_response(response)
        if self.context.oauth_metadata:
            self.context.storage.set_oauth_metadata(self.context.oauth_metadata)


@functools.cache
def shared_auth(upstream: Upstream, state_dir: Path) -> OAuthClientProvider:
    """One provider per copy for the whole process.

    why: its lock lets only one call refresh at a time. The server rotates refresh
    tokens, so two calls refreshing at once would leave one holding a spent token.
    """
    return make_auth(upstream, state_dir, interactive=False)


def make_auth(upstream: Upstream, state_dir: Path, interactive: bool) -> OAuthClientProvider:
    async def no_browser(_url: str) -> None:
        raise Unreachable(f"the {upstream.name} copy needs a new sign-in: run failover.py login --upstream {upstream.name}={upstream.url}")

    async def open_browser(url: str) -> None:
        print(f"Opening the {upstream.name} sign-in page: {url}", file=sys.stderr)
        webbrowser.open(url)

    return StoredOAuthProvider(
        server_url=upstream.url,
        client_metadata=OAuthClientMetadata(
            client_name="Hermes Inbox Zero failover",
            redirect_uris=[f"http://127.0.0.1:{CALLBACK_PORT}/callback"],
            grant_types=["authorization_code", "refresh_token"],
            response_types=["code"],
            scope=SCOPE,
        ),
        storage=FileTokenStorage(state_dir / f"{upstream.name}.json"),
        redirect_handler=open_browser if interactive else no_browser,
        callback_handler=wait_for_callback,
    )


async def call_upstream(
    upstream: Upstream, name: str, args: dict, state_dir: Path
) -> types.CallToolResult:
    sent = False
    try:
        async with AsyncExitStack() as stack:
            session = await open_session(stack, upstream, state_dir, interactive=False)
            sent = True
            return await session.call_tool(name, args, read_timeout_seconds=CALL_SECONDS)
    # why: any failure before the call is sent (refused, 502, timeout, auth) means
    # this copy can't take it and the next may; after it is sent, never retry
    # elsewhere, or a write could happen twice.
    except Exception as error:
        if not sent:
            raise Unreachable(short(error)) from error
        log(f"{upstream.name} failed during {name}: {short(error)}")
        return error_result(f"The {upstream.name} copy failed during {name}: {short(error)}")


async def open_session(
    stack: AsyncExitStack, upstream: Upstream, state_dir: Path, interactive: bool
) -> ClientSession:
    http = await stack.enter_async_context(
        httpx2.AsyncClient(
            auth=make_auth(upstream, state_dir, interactive=True) if interactive else shared_auth(upstream, state_dir),
            timeout=httpx2.Timeout(CALL_SECONDS, connect=CONNECT_SECONDS),
        )
    )
    read, write = await stack.enter_async_context(streamable_http_client(upstream.url, http_client=http))
    session = await stack.enter_async_context(ClientSession(read, write, read_timeout_seconds=INIT_SECONDS))
    await session.initialize()
    return session


async def list_tools(upstreams: list[Upstream], state_dir: Path) -> list[types.Tool]:
    """Tools from the first copy that answers; the last good list when none does."""
    cache = state_dir / "tools.json"
    for upstream in upstreams:
        try:
            async with AsyncExitStack() as stack:
                session = await open_session(stack, upstream, state_dir, interactive=False)
                tools = (await session.list_tools()).tools
        # why: a copy that can't list its tools is skipped like any unreachable copy.
        except Exception as error:  # noqa: BLE001
            log(f"{upstream.name} could not list tools: {short(error)}")
            continue
        cache.write_text(json.dumps([t.model_dump(mode="json") for t in tools]))
        return tools
    if cache.exists():
        return [types.Tool.model_validate(t) for t in json.loads(cache.read_text())]
    return []


async def serve(upstreams: list[Upstream], state_dir: Path) -> None:
    router = Router(upstreams, lambda u, n, a: call_upstream(u, n, a, state_dir))

    async def on_list_tools(_ctx, _params) -> types.ListToolsResult:
        return types.ListToolsResult(tools=await list_tools(router.order(), state_dir))

    async def on_call_tool(_ctx, params: types.CallToolRequestParams) -> types.CallToolResult:
        return await router.call_tool(params.name, params.arguments or {})

    server = Server("inbox-zero-failover", on_list_tools=on_list_tools, on_call_tool=on_call_tool)
    async with stdio_server() as (read, write):
        await server.run(read, write, server.create_initialization_options())


async def login(upstream: Upstream, state_dir: Path) -> None:
    async with AsyncExitStack() as stack:
        session = await open_session(stack, upstream, state_dir, interactive=True)
        tools = (await session.list_tools()).tools
    print(f"Signed in to {upstream.name}: {len(tools)} tools.", file=sys.stderr)


async def wait_for_callback() -> AuthorizationCodeResult:
    """Waits for the browser to come back to 127.0.0.1 with the sign-in code."""
    found: dict[str, str] = {}

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            query = parse_qs(urlparse(self.path).query)
            found.update({k: v[0] for k, v in query.items()})
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b"Signed in. You can close this tab.")

        def log_message(self, *_):
            pass

    def run() -> None:
        deadline = time.monotonic() + SIGN_IN_SECONDS
        with HTTPServer(("127.0.0.1", CALLBACK_PORT), Handler) as httpd:
            httpd.timeout = 5
            while "code" not in found and "error" not in found and time.monotonic() < deadline:
                httpd.handle_request()

    await anyio.to_thread.run_sync(run)
    if "code" not in found:
        reason = found.get("error", f"no sign-in within {SIGN_IN_SECONDS // 60} minutes")
        raise RuntimeError(f"Sign-in failed: {reason}")
    return AuthorizationCodeResult(code=found["code"], state=found.get("state"), iss=found.get("iss"))


def error_result(text: str) -> types.CallToolResult:
    return types.CallToolResult(content=[types.TextContent(type="text", text=text)], is_error=True)


def short(error: BaseException) -> str:
    if isinstance(error, BaseExceptionGroup) and error.exceptions:
        return short(error.exceptions[0])
    return f"{type(error).__name__}: {error}"[:200]


def log(message: str) -> None:
    print(f"[inbox-zero-failover] {message}", file=sys.stderr, flush=True)


def parse_upstream(value: str) -> Upstream:
    name, sep, url = value.partition("=")
    if not sep or not url.startswith("https://"):
        raise argparse.ArgumentTypeError("use name=https://host/mcp")
    return Upstream(name, url)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("command", choices=["serve", "login"])
    parser.add_argument("--upstream", type=parse_upstream, action="append", required=True,
                        help="name=url, primary first; repeat for each copy")
    parser.add_argument("--state-dir", type=Path, required=True, help="where tokens are kept (private)")
    args = parser.parse_args()
    if args.command == "login":
        for upstream in args.upstream:
            anyio.run(login, upstream, args.state_dir)
    else:
        anyio.run(serve, args.upstream, args.state_dir)


if __name__ == "__main__":
    main()
