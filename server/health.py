"""Revisión periódica de las cámaras: ¿transmiten imagen de verdad?

Cada CHECK_EVERY segundos (y al arrancar) toma un cuadro de cada cámara y lo clasifica.
Las habilitadas se leen de la re-emisión local de go2rtc (no abre sesiones nuevas en el
DVR); las deshabilitadas, directo de la cámara, de a una por equipo:

- live:     hay imagen.
- nosignal: llega video pero es una pantalla plana (negro o azul de "sin video"). Pasa
            con el canal 1 del DVR: transmite, pero solo negro con la hora impresa encima.
            Por eso se recorta el 15 % de arriba y de abajo (donde el DVR escribe la hora y el
            nombre) antes de medir.
- offline:  no se pudo sacar ningún cuadro.

Medido el 29-nov a mediodía (64×36 en gris, centro de la imagen): canal 1 desviación 0,0;
las cámaras que funcionan, entre 40 y 80. El umbral de 6 deja margen para escenas oscuras
de noche (el ruido del infrarrojo da varios puntos de desviación).
"""

import asyncio
import json
import logging
import statistics
import time

from config import DATA_DIR, HEALTH_FILE
from go2rtc import RTSP, stream_name

log = logging.getLogger("health")

CHECK_EVERY = 900          # cada 15 min
FIRST_CHECK_AFTER = 20
W, H = 64, 36
STD_MIN = 6.0
FLAT_MAX = 0.95


def classify(pixels):
    if len(pixels) < W * H:
        return "offline", {}
    px = list(pixels[: W * H])
    med = sorted(px)[len(px) // 2]
    flat = sum(abs(p - med) <= 6 for p in px) / len(px)
    std = statistics.pstdev(px)
    metrics = {"mean": round(statistics.mean(px), 1), "std": round(std, 1), "flat": round(flat, 3)}
    if std < STD_MIN or flat > FLAT_MAX:
        return "nosignal", metrics
    return "live", metrics


class HealthChecker:
    def __init__(self, cfg, host_locks):
        self.cfg = cfg
        self.host_locks = host_locks      # los mismos candados por equipo que usan las fotos
        self.results = self._load()
        self.running = False
        # Tras reiniciar, la última revisión es la más reciente que quedó guardada.
        self.last_run = max((r.get("checked_at", 0) for r in self.results.values()), default=None) or None
        self._task = None
        self._wake = asyncio.Event()

    def _load(self):
        try:
            return json.loads(HEALTH_FILE.read_text())
        except (OSError, ValueError):
            return {}

    def _save(self):
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        tmp = HEALTH_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.results, indent=2))
        tmp.replace(HEALTH_FILE)

    def start(self):
        self._task = asyncio.create_task(self._loop())

    def trigger(self):
        self._wake.set()

    async def _loop(self):
        await asyncio.sleep(FIRST_CHECK_AFTER)
        while True:
            try:
                await self.check_all()
            except Exception:  # noqa: BLE001 - el chequeo nunca debe tumbar el servicio
                log.exception("falló la revisión de cámaras")
            self._wake.clear()
            try:
                await asyncio.wait_for(self._wake.wait(), timeout=CHECK_EVERY)
            except asyncio.TimeoutError:
                pass

    async def check_all(self):
        self.running = True
        started = time.time()
        try:
            # Equipos distintos en paralelo; dentro de un mismo equipo, de a una.
            by_host = {}
            for cam in self.cfg.cameras:
                by_host.setdefault(cam.host, []).append(cam)
            await asyncio.gather(*(self._check_host(h, cams) for h, cams in by_host.items()))
            self.last_run = started
            self._save()
            log.info("revisión de cámaras: %s", {k: v["status"] for k, v in self.results.items()})
        finally:
            self.running = False

    async def _check_host(self, host, cams):
        lock = self.host_locks.setdefault(host, asyncio.Lock())
        for cam in cams:
            async with lock:
                pixels = await self._grab(cam)
            status, metrics = classify(pixels or b"")
            self.results[cam.id] = {"status": status, "checked_at": time.time(), **metrics}

    @staticmethod
    def _source(cam):
        if cam.enabled:
            return f"{RTSP}/{stream_name(cam, cam.default_quality)}"
        return cam.url("sd")

    async def _grab(self, cam):
        # Hasta ~30 intentos: es una revisión por hora y el DVR suele contestar 451 varias veces seguidas.
        for attempt in range(30):
            proc = await asyncio.create_subprocess_exec(
                "ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin",
                "-rtsp_transport", "tcp", "-timeout", "4000000",
                "-i", self._source(cam), "-an", "-frames:v", "1",
                "-vf", f"crop=iw:ih*0.7:0:ih*0.15,scale={W}:{H},format=gray",
                "-f", "rawvideo", "pipe:1",
                stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
            )
            try:
                out, _ = await asyncio.wait_for(proc.communicate(), timeout=8)
            except asyncio.TimeoutError:
                proc.kill()
                await proc.wait()
                out = b""
            if len(out) >= W * H:
                return out
            await asyncio.sleep(0.4)
        return None

    def public(self):
        return {"running": self.running, "last_run": self.last_run, "every": CHECK_EVERY}
