# /// script
# requires-python = ">=3.12"
# dependencies = ["mcp==2.3.0", "pytest==8.4.2", "anyio"]
# ///
"""Routing tests for the failover proxy: two fake copies, no network."""

import anyio
import pytest
from failover import DOWN_SECONDS, Router, Unreachable, Upstream, error_result
from mcp import types

PC = Upstream("pc", "https://pc.example/mcp")
MAC = Upstream("mac", "https://mac.example/mcp")


class Copies:
    """Fake copies: each is up, unreachable before sending, or failing mid-call."""

    def __init__(self, **state):
        self.state = state
        self.answered: list[str] = []

    async def call(self, upstream, name, args):
        state = self.state[upstream.name]
        if state == "down":
            raise Unreachable("connection refused")
        if state == "mid-call":
            return error_result(f"The {upstream.name} copy failed during {name}")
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


def test_never_retries_elsewhere_once_a_call_was_sent():
    copies = Copies(pc="mid-call", mac="up")
    result = run(Router([PC, MAC], copies.call), name="archive_folder")
    assert result.is_error
    assert copies.answered == []


def test_says_so_when_no_copy_answers():
    copies = Copies(pc="down", mac="down")
    result = run(Router([PC, MAC], copies.call))
    assert result.is_error
    assert "No Inbox Zero copy answered" in text(result)


if __name__ == "__main__":
    raise SystemExit(pytest.main([__file__, "-q"]))
