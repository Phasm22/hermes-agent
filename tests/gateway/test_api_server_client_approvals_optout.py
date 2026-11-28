"""``platforms.api_server.client_approvals: false``: no API client of this gateway answers
``approval.request`` (e.g. Home Assistant's conversation agent), so a flagged command resolves from
``approvals.unattended_mode`` instead of parking the turn for the full ``approvals.timeout``. It covers
streamed Chat Completions (no notifier is registered) and turns routed through the TurnRunner lane,
which registers a notifier unconditionally."""

from unittest.mock import MagicMock, patch


def _register(platform_cfg, completion_id="cmpl-1"):
    """Build the adapter and register a stream approval inside a running loop (the SSE queue binds
    to it), returning ``(adapter, notify, on_done)``."""
    import asyncio
    from gateway.config import PlatformConfig
    from gateway.platforms.api_server import APIServerAdapter, ThreadSafeAsyncQueue

    # from_dict is the production loader: a top-level platform key lands in ``extra``.
    adapter = APIServerAdapter(PlatformConfig.from_dict(platform_cfg))

    async def run():
        req = MagicMock()
        req.headers = {}
        return adapter._register_stream_approval(req, completion_id, ThreadSafeAsyncQueue(), "sess-1")

    notify, on_done = asyncio.run(run())
    return adapter, notify, on_done


def test_stream_approvals_on_by_default():
    adapter, notify, on_done = _register({"enabled": True, "token": "k"})
    assert callable(notify)
    assert callable(on_done)
    assert adapter._run_approval_sessions.get("cmpl-1") == "cmpl-1"


def test_client_approvals_false_registers_no_stream_notifier_but_keeps_run_status():
    adapter, notify, on_done = _register({"enabled": True, "token": "k", "client_approvals": False})
    assert notify is None
    assert callable(on_done)
    assert "cmpl-1" not in adapter._run_approval_sessions
    # The completion is still tracked as a run, so status/stop routes keep working.
    assert "cmpl-1" in adapter._run_owners


def _presence(*, notifier, cfg):
    from tools import approval
    from tools import approval_context as ctx

    with patch.dict("os.environ", {"HERMES_EXEC_ASK": "1"}), \
            patch.object(ctx, "_get_session_platform", return_value="api_server"), \
            patch.object(approval, "_get_session_platform", return_value="api_server"), \
            patch.object(approval, "_gateway_notify_cb", return_value=notifier), \
            patch.object(approval, "get_current_session_key", return_value="agent:main:api_server:dm:api-1"), \
            patch("hermes_cli.config.load_config_readonly", return_value=cfg):
        _cb, _is_cli, is_gateway, is_ask = approval._presence(None)
    return is_gateway, is_ask


def test_registered_notifier_still_asks_by_default():
    """/v1/runs and streaming clients that answer approvals keep the human round-trip."""
    _is_gateway, is_ask = _presence(notifier=lambda _data: None, cfg={})
    assert is_ask


def test_client_approvals_false_drops_ask_even_with_turnrunner_notifier():
    """TurnRunner registers a notifier for every turn; with client_approvals false that notifier
    answers nothing, so the gate must not wait on it."""
    for cfg in ({"platforms": {"api_server": {"client_approvals": False}}},
                {"gateway": {"platforms": {"api_server": {"client_approvals": "false"}}}}):
        is_gateway, is_ask = _presence(notifier=lambda _data: None, cfg=cfg)
        assert not is_ask
        assert not is_gateway


def test_no_notifier_never_asks():
    _is_gateway, is_ask = _presence(notifier=None, cfg={})
    assert not is_ask
