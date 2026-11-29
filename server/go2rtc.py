"""Cliente mínimo de la API de go2rtc (127.0.0.1:1984/go2rtc)."""

import aiohttp

BASE = "http://127.0.0.1:1984/go2rtc/api"
RTSP = "rtsp://127.0.0.1:8554"   # re-emisión local de cada stream (no abre sesiones nuevas en la cámara)


def stream_name(cam, quality):
    return cam.id if quality == "hd" else f"{cam.id}_sd"


class Go2rtc:
    def __init__(self):
        self._session = None

    async def session(self):
        if self._session is None or self._session.closed:
            self._session = aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=15))
        return self._session

    async def streams(self):
        s = await self.session()
        async with s.get(f"{BASE}/streams") as r:
            return await r.json(content_type=None) or {}

    async def preloads(self):
        s = await self.session()
        async with s.get(f"{BASE}/preload") as r:
            return await r.json(content_type=None) or {}

    async def preload(self, name):
        """Mantiene el stream conectado. True si quedó precargado."""
        s = await self.session()
        async with s.put(f"{BASE}/preload", params={"src": name, "video": ""}) as r:
            await r.read()
        return name in await self.preloads()

    async def unpreload(self, name):
        s = await self.session()
        async with s.delete(f"{BASE}/preload", params={"src": name}) as r:
            await r.read()

    async def restart(self):
        s = await self.session()
        async with s.post(f"{BASE}/restart") as r:
            await r.read()

    async def frame(self, name, width=640):
        """Foto actual del stream (JPEG). width=None = resolución completa."""
        s = await self.session()
        params = {"src": name} if width is None else {"src": name, "w": str(width)}
        async with s.get(f"{BASE}/frame.jpeg", params=params) as r:
            if r.status != 200:
                return None
            data = await r.read()
            return data if data[:2] == b"\xff\xd8" else None

    async def close(self):
        if self._session:
            await self._session.close()


def traffic(streams):
    """Bytes que entraron de las cámaras y salieron a los espectadores, por stream."""
    out = {}
    for name, info in (streams or {}).items():
        recv = sum(p.get("bytes_recv", 0) or 0 for p in info.get("producers") or [])
        send = 0
        viewers = 0
        for c in info.get("consumers") or []:
            send += c.get("bytes_send", 0) or 0
            if c.get("format_name") != "preload":
                viewers += 1
        out[name] = {"recv": recv, "send": send, "viewers": viewers,
                     "online": any((p.get("bytes_recv") or 0) > 0 for p in info.get("producers") or [])}
    return out
