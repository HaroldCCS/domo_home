"""Conexión permanente con las cámaras del DVR y vigilancia de imagen congelada.

1. Cada LOOP s revisa que cada cámara con keep_alive esté precargada en go2rtc y que
   le sigan llegando datos. Si no, la (re)conecta: de a una por equipo, porque el DVR
   rechaza con 451 las sesiones que se negocian a la vez (go2rtc no reintenta solo).
2. Cada FREEZE_EVERY s (5 min) comprueba que la imagen se mueva de verdad: una conexión
   abierta no garantiza video en vivo. El DVR imprime la hora arriba a la derecha, así que
   se toman dos cuadros con ~2 s de diferencia y se compara esa zona: si el reloj no
   cambió, la imagen está congelada y se fuerza la reconexión (y si persiste, se reinicia
   go2rtc, que los navegadores reconectan solos).

Costo: go2rtc solo reenvía (no decodifica). Las 3 cámaras HD del DVR suman ~3 Mbps
dentro de la red de casa; la revisión de congelamiento decodifica 2 cuadros por cámara
cada 5 minutos.
"""

import asyncio
import logging
import time

from go2rtc import RTSP, stream_name, traffic

log = logging.getLogger("keeper")

LOOP = 20
STALL_SECONDS = 45          # sin bytes nuevos este tiempo = conexión muerta
FREEZE_EVERY = 300
CLOCK_PIXELS_MIN = 3        # píxeles del reloj que deben cambiar (>40 niveles) para decir que avanzó
                            # medido: ~12 cuando pasan 2 s; 0 entre cuadros del mismo segundo
SPACING = 1.5               # entre conexiones al mismo equipo


class Keeper:
    def __init__(self, cfg, g2r):
        self.cfg = cfg
        self.g2r = g2r
        self.state = {}         # stream -> info para la API
        self._last_bytes = {}
        self._last_change = {}
        self._task = None

    def cameras(self):
        return [c for c in self.cfg.cameras if c.enabled and c.keep_alive]

    def start(self):
        self._task = asyncio.create_task(self._loop())

    async def _loop(self):
        await asyncio.sleep(3)
        last_freeze = time.monotonic() - FREEZE_EVERY + 60   # primera revisión al minuto
        while True:
            try:
                await self.ensure_connected()
                if time.monotonic() - last_freeze >= FREEZE_EVERY:
                    last_freeze = time.monotonic()
                    await self.check_frozen()
            except Exception:  # noqa: BLE001
                log.exception("keeper")
            await asyncio.sleep(LOOP)

    async def ensure_connected(self):
        now = time.monotonic()
        streams = traffic(await self.g2r.streams())
        preloads = await self.g2r.preloads()
        by_host = {}
        for cam in self.cameras():
            name = stream_name(cam, cam.default_quality)
            st = self.state.setdefault(name, {"camera": cam.id, "reconnects": 0, "freezes": 0})
            recv = streams.get(name, {}).get("recv", 0)
            if recv != self._last_bytes.get(name):
                self._last_bytes[name] = recv
                self._last_change[name] = now
            stalled = now - self._last_change.get(name, 0) > STALL_SECONDS
            st.update(preloaded=name in preloads, receiving=not stalled and recv > 0,
                      viewers=streams.get(name, {}).get("viewers", 0))
            if name not in preloads or stalled:
                by_host.setdefault(cam.host, []).append(name)
        await asyncio.gather(*(self._connect_host(names) for names in by_host.values()))

    async def _connect_host(self, names):
        for name in names:
            st = self.state[name]
            if st.get("preloaded"):
                await self.g2r.unpreload(name)
                await asyncio.sleep(1)
            ok = False
            for _ in range(8):
                if await self.g2r.preload(name):
                    ok = True
                    break
                await asyncio.sleep(SPACING)
            st["reconnects"] += 1
            st["last_reconnect"] = time.time()
            st["preloaded"] = ok
            self._last_change[name] = time.monotonic()   # darle margen antes de volver a juzgarla
            log.info("%s: %s", name, "conectada" if ok else "no conectó, se reintenta en la próxima vuelta")
            await asyncio.sleep(SPACING)

    async def _clock_moves(self, name):
        """Cuadros 0 y 30 (~2,5 s a 12 fps); cuenta píxeles que cambiaron en el reloj del DVR."""
        proc = await asyncio.create_subprocess_exec(
            "ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin",
            "-rtsp_transport", "tcp", "-i", f"{RTSP}/{name}",
            "-vf", r"select='eq(n\,0)+eq(n\,30)',crop=iw*0.45:ih*0.09:iw*0.55:0,scale=320:32,format=gray",
            "-fps_mode", "passthrough", "-frames:v", "2", "-f", "rawvideo", "pipe:1",
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
        )
        try:
            out, _ = await asyncio.wait_for(proc.communicate(), timeout=15)
        except asyncio.TimeoutError:
            proc.kill()
            await proc.wait()
            return None
        n = 320 * 32
        if len(out) < 2 * n:
            return None
        a, b = out[:n], out[n:2 * n]
        return sum(abs(x - y) > 40 for x, y in zip(a, b))

    async def check_frozen(self):
        for cam in self.cameras():
            name = stream_name(cam, cam.default_quality)
            st = self.state.setdefault(name, {"camera": cam.id, "reconnects": 0, "freezes": 0})
            diff = await self._clock_moves(name)
            st["last_freeze_check"] = time.time()
            st["clock_pixels"] = diff
            frozen = diff is not None and diff < CLOCK_PIXELS_MIN
            st["frozen"] = frozen
            if not frozen:
                continue
            st["freezes"] += 1
            log.warning("%s: imagen congelada (reloj sin cambios, %s píxeles): reconectando", name, diff)
            await self._connect_host([name])
            await asyncio.sleep(8)
            diff2 = await self._clock_moves(name)
            if diff2 is not None and diff2 < CLOCK_PIXELS_MIN:
                # Si hay alguien mirando, go2rtc no suelta la conexión vieja: reinicio completo.
                log.warning("%s: sigue congelada: reiniciando go2rtc", name)
                await self.g2r.restart()
                st["restarts"] = st.get("restarts", 0) + 1
                await asyncio.sleep(5)
            st["frozen"] = False

    def public(self):
        return self.state
