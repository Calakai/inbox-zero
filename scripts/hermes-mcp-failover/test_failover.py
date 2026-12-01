# /// script
# requires-python = ">=3.12"
# dependencies = ["mcp==2.3.0", "pytest==8.4.2", "anyio"]
# ///
"""Routing tests for the failover proxy: two fake copies, no network."""

import json
import time

import anyio
import failover
import httpx2
import pytest
from failover import DOWN_SECONDS, Router, Unreachable, Upstream, call_upstream, make_auth
from mcp import types

PC = Upstream("pc", "https://pc.example/mcp")
MAC = Upstream("mac", "https://mac.example/mcp")


class Copies:
    """Fake copies: each is up or unreachable before sending."""

    def __init__(self, **state):
        self.state = state
        self.answered: list[str] = []

    async def call(self, upstream, name, args):
        state = self.state[upstream.name]
        if state == "down":
            raise Unreachable("connection refused")
        self.answered.append(upstream.name)
        return types.CallToolResult(content=[types.TextContent(type="text", text=f"{upstream.name}:{name}")])


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


def run(router, name="search_inbox"):
    return anyio.run(router.call_tool, name, {})


def text(result):
    return result.content[0].text


def test_primary_answers_when_up():
    copies = Copies(pc="up", mac="up")
    assert text(run(Router([PC, MAC], copies.call))) == "pc:search_inbox"
    assert copies.answered == ["pc"]


def test_falls_back_when_primary_is_down():
    copies = Copies(pc="down", mac="up")
    assert text(run(Router([PC, MAC], copies.call))) == "mac:search_inbox"


def test_skips_a_down_copy_until_its_wait_ends():
    copies = Copies(pc="down", mac="up")
    clock = Clock()
    router = Router([PC, MAC], copies.call, clock=clock)
    run(router)
    copies.state["pc"] = "up"
    assert text(run(router)) == "mac:search_inbox"
    clock.now += DOWN_SECONDS + 1
    assert text(run(router)) == "pc:search_inbox"


def test_rule_changes_go_to_the_primary_only():
    copies = Copies(pc="down", mac="up")
    result = run(Router([PC, MAC], copies.call), name="create_rule")
    assert result.is_error
    assert "only while the pc copy" in text(result)
    assert copies.answered == []


def test_a_failure_after_the_call_was_sent_is_not_retried_elsewhere(monkeypatch, tmp_path):
    class Session:
        async def call_tool(self, *_args, **_kwargs):
            raise httpx2.ReadTimeout("no answer")

    async def open_session(*_args, **_kwargs):
        return Session()

    monkeypatch.setattr(failover, "open_session", open_session)
    result = anyio.run(call_upstream, PC, "archive_folder", {}, tmp_path)
    assert result.is_error
    assert "failed during archive_folder" in text(result)


def test_a_failure_before_the_call_is_sent_lets_another_copy_try(monkeypatch, tmp_path):
    async def open_session(*_args, **_kwargs):
        raise httpx2.ConnectError("refused")

    monkeypatch.setattr(failover, "open_session", open_session)
    with pytest.raises(Unreachable):
        anyio.run(call_upstream, PC, "archive_folder", {}, tmp_path)


def test_an_expired_token_is_refreshed_without_a_browser(tmp_path):
    token_endpoint = "https://pc.example/api/auth/oauth2/token"
    (tmp_path / "pc.json").write_text(json.dumps({
        "tokens": {"access_token": "old", "token_type": "Bearer", "expires_in": 3600, "refresh_token": "r"},
        "expires_at": time.time() - 60,
        "client": {"client_id": "c", "redirect_uris": ["http://127.0.0.1:33418/callback"]},
        "oauth_metadata": {
            "issuer": "https://pc.example/api/auth",
            "authorization_endpoint": "https://pc.example/api/auth/oauth2/authorize",
            "token_endpoint": token_endpoint,
        },
    }))

    async def first_request():
        flow = make_auth(PC, tmp_path, interactive=False).async_auth_flow(httpx2.Request("POST", PC.url))
        request = await flow.__anext__()
        await flow.aclose()
        return request

    request = anyio.run(first_request)
    assert str(request.url) == token_endpoint
    assert b"grant_type=refresh_token" in request.content


def stored_state(tokens, expires_at):
    return {
        "tokens": {"token_type": "Bearer", "expires_in": 3600, **tokens},
        "expires_at": expires_at,
        "client": {"client_id": "c", "redirect_uris": ["http://127.0.0.1:33418/callback"]},
        "oauth_metadata": {
            "issuer": "https://pc.example/api/auth",
            "authorization_endpoint": "https://pc.example/api/auth/oauth2/authorize",
            "token_endpoint": "https://pc.example/api/auth/oauth2/token",
        },
    }


def test_a_sign_in_by_another_process_replaces_the_spent_token_in_memory(tmp_path):
    path = tmp_path / "pc.json"
    path.write_text(json.dumps(stored_state({"access_token": "old", "refresh_token": "spent"}, time.time() - 60)))

    async def scenario():
        auth = make_auth(PC, tmp_path, interactive=False)
        # first call: expired token, so the proxy loads it and starts a refresh
        flow = auth.async_auth_flow(httpx2.Request("POST", PC.url))
        await flow.__anext__()
        await flow.aclose()
        assert auth.context.current_tokens.refresh_token == "spent"
        # another process signs in: new tokens on disk, the old refresh token is now spent
        path.write_text(json.dumps(stored_state({"access_token": "new", "refresh_token": "fresh"}, time.time() + 3000)))
        flow = auth.async_auth_flow(httpx2.Request("POST", PC.url))
        request = await flow.__anext__()
        await flow.aclose()
        return request

    request = anyio.run(scenario)
    assert request.headers["Authorization"] == "Bearer new"


def test_a_refresh_that_fails_after_a_new_sign_in_uses_the_tokens_on_disk(tmp_path):
    path = tmp_path / "pc.json"
    path.write_text(json.dumps(stored_state({"access_token": "old", "refresh_token": "spent"}, time.time() - 60)))

    async def scenario():
        flow = make_auth(PC, tmp_path, interactive=False).async_auth_flow(httpx2.Request("POST", PC.url))
        refresh = await flow.__anext__()
        assert b"refresh_token=spent" in refresh.content
        # the sign-in lands while the refresh is in flight, which the server then refuses
        path.write_text(json.dumps(stored_state({"access_token": "new", "refresh_token": "fresh"}, time.time() + 3000)))
        request = await flow.asend(httpx2.Response(400, json={"error": "invalid_grant"}, request=refresh))
        await flow.aclose()
        return request

    request = anyio.run(scenario)
    assert request.url == httpx2.URL(PC.url)
    assert request.headers["Authorization"] == "Bearer new"


def test_the_sign_in_message_names_the_copy_and_the_command(tmp_path):
    with pytest.raises(Unreachable, match=r"pc copy needs a new sign-in: run failover.py login --upstream pc=https://pc.example/mcp"):
        anyio.run(make_auth(PC, tmp_path, interactive=False).context.redirect_handler, "https://x")


def test_says_so_when_no_copy_answers():
    copies = Copies(pc="down", mac="down")
    result = run(Router([PC, MAC], copies.call))
    assert result.is_error
    assert "No Inbox Zero copy answered" in text(result)


if __name__ == "__main__":
    raise SystemExit(pytest.main([__file__, "-q"]))
