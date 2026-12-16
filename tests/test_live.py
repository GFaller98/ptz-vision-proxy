import asyncio
import json
import threading

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect
from websockets.asyncio.server import serve

from app.camera.go2rtc import live_source
from app.main import app


@pytest.mark.parametrize("url, expected", [
    ("http://go2rtc:1984/api/frame.jpeg?src=kitchen_sub", "ws://go2rtc:1984/api/ws?src=kitchen_sub"),
    ("https://cams.example/api/frame.jpeg?src=a%20b", "wss://cams.example/api/ws?src=a+b"),
    ("http://go2rtc:1984/api/frame.jpeg", None),  # no stream named
    ("http://192.0.2.10/snapshot.jpg", None),  # a camera's own snapshot URL
    ("", None),
])
def test_live_source_only_for_go2rtc_frame_urls(url, expected):
    assert live_source(url) == expected


class FakeGo2rtc:
    """Answers an MSE request like go2rtc: one text message with the codec, then binary segments."""

    def __init__(self) -> None:
        self.requests: list[str] = []
        self.port = 0
        self.ready = threading.Event()
        self._stop: asyncio.Future | None = None
        self._loop: asyncio.AbstractEventLoop | None = None

    async def _handler(self, ws):
        self.requests.append(ws.request.path)
        message = json.loads(await ws.recv())
        assert message["type"] == "mse"
        await ws.send(json.dumps({"type": "mse", "value": 'video/mp4; codecs="avc1.640029"'}))
        for i in range(3):
            await ws.send(bytes([i]) * 10)
        await ws.wait_closed()

    async def _main(self):
        self._loop = asyncio.get_running_loop()
        self._stop = self._loop.create_future()
        async with serve(self._handler, "127.0.0.1", 0) as server:
            self.port = server.sockets[0].getsockname()[1]
            self.ready.set()
            await self._stop

    def __enter__(self):
        threading.Thread(target=lambda: asyncio.run(self._main()), daemon=True).start()
        assert self.ready.wait(5)
        return self

    def __exit__(self, *exc):
        self._loop.call_soon_threadsafe(self._stop.set_result, None)


def signed_in(client: TestClient) -> None:
    response = client.post("/login", data={"username": "admin", "password": "correct-horse-battery"},
                           follow_redirects=False)
    assert response.status_code == 303


def ws_headers(client: TestClient, origin: str = "http://testserver") -> dict:
    """A browser sends the session cookie and Origin. Starlette's TestClient sends no cookies on WebSockets and
    always says Host: testserver there."""
    cookie = client.cookies.get("session")
    return {"origin": origin, **({"cookie": f"session={cookie}"} if cookie else {})}


def test_live_video_is_relayed_from_go2rtc():
    with FakeGo2rtc() as go2rtc, TestClient(app, base_url="http://ui.local") as client:
        signed_in(client)
        created = client.post("/api/cameras", json={
            "name": "Live", "adapter_type": "simulation", "proxy_port": 2171,
            "snapshot_url": f"http://127.0.0.1:{go2rtc.port}/api/frame.jpeg?src=live_sub",
        })
        assert created.status_code == 201, created.text
        camera = created.json()["camera"]
        try:
            assert camera["live_preview"] is True
            with client.websocket_connect(f"/api/cameras/{camera['id']}/live", headers=ws_headers(client)) as ws:
                ws.send_text(json.dumps({"type": "mse", "value": "avc1.640029"}))
                assert json.loads(ws.receive_text())["type"] == "mse"
                assert [ws.receive_bytes() for _ in range(3)] == [bytes([i]) * 10 for i in range(3)]
            assert go2rtc.requests == ["/api/ws?src=live_sub"]
        finally:
            client.delete(f"/api/cameras/{camera['id']}")


def test_live_video_needs_a_session_and_the_same_origin():
    with TestClient(app, base_url="http://ui.local") as client:
        with pytest.raises(WebSocketDisconnect) as signed_out:
            with client.websocket_connect("/api/cameras/x/live", headers=ws_headers(client)) as ws:
                ws.receive_text()
        assert signed_out.value.code == 4401
        signed_in(client)
        with pytest.raises(WebSocketDisconnect) as foreign:
            with client.websocket_connect("/api/cameras/x/live", headers=ws_headers(client, "http://evil.example")) as ws:
                ws.receive_text()
        assert foreign.value.code == 4403


def test_cameras_without_go2rtc_have_no_live_video():
    with TestClient(app, base_url="http://ui.local") as client:
        signed_in(client)
        created = client.post("/api/cameras", json={"name": "NoLive", "adapter_type": "simulation", "proxy_port": 2172})
        camera = created.json()["camera"]
        try:
            assert camera["live_preview"] is False
            with pytest.raises(WebSocketDisconnect) as closed:
                with client.websocket_connect(f"/api/cameras/{camera['id']}/live", headers=ws_headers(client)) as ws:
                    ws.receive_text()
            assert closed.value.code == 4404
        finally:
            client.delete(f"/api/cameras/{camera['id']}")
