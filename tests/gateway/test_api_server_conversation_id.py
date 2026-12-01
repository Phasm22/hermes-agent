"""HA voice utterances resume their declared conversation's durable transcript."""

from unittest.mock import AsyncMock, patch

import pytest
from aiohttp.test_utils import TestClient, TestServer

from gateway.platforms.api_server import _derive_chat_session_id
from tests.gateway.test_api_server import _create_app, _make_adapter


@pytest.fixture
def auth_adapter():
    adapter = _make_adapter(api_key="sk-secret")
    try:
        yield adapter
    finally:
        adapter._close_cached_session_dbs()


@pytest.fixture
def adapter():
    adapter = _make_adapter()
    try:
        yield adapter
    finally:
        adapter._close_cached_session_dbs()


class TestConversationId:
    @pytest.mark.asyncio
    @pytest.mark.parametrize("stream", [False, True])
    async def test_conversation_id_reuses_stored_history(self, auth_adapter, stream):
        from tests.fixtures.storage_seed import seed_messages, seed_session

        store = auth_adapter._ensure_store()
        mock_result = {"final_response": "Which dates?", "messages": [], "api_calls": 1}
        app = _create_app(auth_adapter)
        async with TestClient(TestServer(app)) as cli:
            with patch.object(auth_adapter, "_run_agent", new_callable=AsyncMock) as run:
                run.return_value = (mock_result, {"input_tokens": 0, "output_tokens": 0, "total_tokens": 0})
                async def utterance(text, conversation_id=None):
                    body = {"stream": stream, "messages": [{"role": "user", "content": text}]}
                    if conversation_id is not None:
                        body["conversation_id"] = conversation_id
                    response = await cli.post("/v1/chat/completions", json=body,
                                              headers={"Authorization": "Bearer sk-secret"})
                    assert response.status == 200
                    await response.read()
                    return run.call_args.kwargs

                first = await utterance("Find flights", "ha-voice-1")
                seed_session(store, first["session_id"], "api_server")
                history = [{"role": "user", "content": "Find flights"},
                           {"role": "assistant", "content": "Where from?"}]
                seed_messages(store, first["session_id"], *history)
                second = await utterance("Denver", "ha-voice-1")
                assert second["session_id"] == first["session_id"]
                assert [{"role": m["role"], "content": m["content"]}
                        for m in second["conversation_history"]] == history
                assert second["user_message"] == "Denver"
                other = await utterance("Denver", "ha-voice-2")
                assert other["session_id"] != first["session_id"]
                assert other["conversation_history"] == []
                legacy = await utterance("Denver")
                assert legacy["session_id"] == _derive_chat_session_id(None, "Denver")

    @pytest.mark.asyncio
    async def test_conversation_id_requires_authenticated_continuation(self, adapter):
        with patch.object(adapter, "_run_agent", new_callable=AsyncMock) as run:
            async with TestClient(TestServer(_create_app(adapter))) as cli:
                response = await cli.post("/v1/chat/completions", json={
                    "conversation_id": "ha-voice-1", "messages": [{"role": "user", "content": "Denver"}]})
                assert response.status == 403
            run.assert_not_called()


def _ha_prompt(clock: str) -> str:
    return ("The user is speaking to you through the bedroom voice speaker. Reply for text-to-speech.\n"
            f"Current time is {clock}. Today's date is 2026-12-01.")


class TestVoiceSessions:
    @pytest.mark.asyncio
    async def test_ha_clock_line_does_not_split_a_conversation(self, auth_adapter):
        mock_result = {"final_response": "ok", "messages": [], "api_calls": 1}
        async with TestClient(TestServer(_create_app(auth_adapter))) as cli:
            with patch.object(auth_adapter, "_run_agent", new_callable=AsyncMock) as run:
                run.return_value = (mock_result, {"input_tokens": 0, "output_tokens": 0, "total_tokens": 0})

                async def turn(system, *texts):
                    msgs = [{"role": "system", "content": system}]
                    for i, text in enumerate(texts):
                        msgs.append({"role": "user", "content": text})
                        if i < len(texts) - 1:
                            msgs.append({"role": "assistant", "content": "ok"})
                    r = await cli.post("/v1/chat/completions", json={"messages": msgs},
                                       headers={"Authorization": "Bearer sk-secret"})
                    assert r.status == 200
                    return run.call_args.kwargs["session_id"]

                first = await turn(_ha_prompt("09:57:01"), "Find flights")
                same = await turn(_ha_prompt("09:57:09"), "Find flights", "Denver")
                other_prompt = await turn("Another client prompt", "Find flights")
        assert same == first
        assert other_prompt != first

    @pytest.mark.asyncio
    async def test_voice_alias_rolls_one_session_across_wakes(self, auth_adapter):
        from tests.fixtures.storage_seed import seed_messages, seed_session

        store = auth_adapter._ensure_store()
        mock_result = {"final_response": "Where from?", "messages": [], "api_calls": 1}
        async with TestClient(TestServer(_create_app(auth_adapter))) as cli:
            with patch.object(auth_adapter, "_run_agent", new_callable=AsyncMock) as run:
                run.return_value = (mock_result, {"input_tokens": 0, "output_tokens": 0, "total_tokens": 0})

                async def wake(text, model="hermes-voice"):
                    # Every wake is a new client conversation: one user message, fresh clock.
                    r = await cli.post("/v1/chat/completions", json={"model": model, "messages": [
                        {"role": "system", "content": _ha_prompt("10:00:00")},
                        {"role": "user", "content": text}]},
                        headers={"Authorization": "Bearer sk-secret"})
                    assert r.status == 200
                    return run.call_args.kwargs

                first = await wake("Find me flights to Seattle")
                seed_session(store, first["session_id"], "api_server")
                history = [{"role": "user", "content": "Find me flights to Seattle"},
                           {"role": "assistant", "content": "Where from?"}]
                seed_messages(store, first["session_id"], *history)
                second = await wake("Denver")
                assert second["session_id"] == first["session_id"]
                assert [{"role": m["role"], "content": m["content"]}
                        for m in second["conversation_history"]] == history

                reset = await wake("Hey Hermes, new conversation. What's the weather?")
                assert reset["session_id"] != first["session_id"]

                auth_adapter._voice_idle_seconds = 0
                stale = await wake("Denver")
                assert stale["session_id"] != reset["session_id"]

                plain = await wake("Denver", model="hermes-agent")
                assert plain["session_id"] not in {first["session_id"], reset["session_id"], stale["session_id"]}


class TestStablePromptPrefix:
    @pytest.mark.asyncio
    async def test_ha_clock_moves_from_system_prompt_to_the_user_turn(self, auth_adapter):
        mock_result = {"final_response": "ok", "messages": [], "api_calls": 1}
        async with TestClient(TestServer(_create_app(auth_adapter))) as cli:
            with patch.object(auth_adapter, "_run_agent", new_callable=AsyncMock) as run:
                run.return_value = (mock_result, {"input_tokens": 0, "output_tokens": 0, "total_tokens": 0})
                prompts = []
                for clock in ("10:31:34", "10:31:37"):
                    r = await cli.post("/v1/chat/completions", json={"model": "hermes-voice", "messages": [
                        {"role": "system", "content": _ha_prompt(clock)},
                        {"role": "user", "content": "what's two plus two"}]},
                        headers={"Authorization": "Bearer sk-secret"})
                    assert r.status == 200
                    kw = run.call_args.kwargs
                    prompts.append(kw["ephemeral_system_prompt"])
                    assert kw["user_message"] == (f"what's two plus two\n\n(Current time is {clock}. "
                                                  "Today's date is 2026-12-01.)")
        # byte-identical system prompt across turns: the cached prefix survives
        assert prompts[0] == prompts[1]
        assert "Current time" not in prompts[0]
