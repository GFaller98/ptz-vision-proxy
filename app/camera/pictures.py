"""Pictures from a snapshot URL or an RTSP stream, shared by the camera clients that need them."""

import asyncio

import cv2
import httpx
import numpy as np

from app.camera.rtsp import RtspReader, single_frame


class StreamPictures:
    """snapshot() and close() for a client with snapshot_url, stream_url and persistent_stream set.

    A snapshot URL (for example go2rtc's frame.jpeg) wins over the RTSP stream when both are set.
    """

    snapshot_url: str
    stream_url: str
    persistent_stream: bool
    _rtsp: RtspReader | None = None

    async def snapshot(self) -> np.ndarray:
        if self.snapshot_url:
            async with httpx.AsyncClient(timeout=8) as client:
                response = await client.get(self.snapshot_url)
                response.raise_for_status()
            frame = cv2.imdecode(np.frombuffer(response.content, np.uint8), cv2.IMREAD_COLOR)
            if frame is None:
                raise RuntimeError("snapshot URL did not return a JPEG/PNG image")
            return frame
        if not self.stream_url:
            raise RuntimeError("no stream URL or snapshot URL configured")
        if not self.persistent_stream:
            return await asyncio.to_thread(single_frame, self.stream_url)
        if self._rtsp is None:
            self._rtsp = RtspReader(self.stream_url)
        return await asyncio.to_thread(self._rtsp.frame)

    def close(self) -> None:
        if self._rtsp is not None:
            self._rtsp.close()
