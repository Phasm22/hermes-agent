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

