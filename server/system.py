"""Estado del servidor: cuánto gasta Domo Home y cuánto hay en total, contra el límite.

Lee directo del kernel (sin dependencias):
- CPU total de /proc/stat; CPU y RAM de cada servicio desde su cgroup de systemd
  (/sys/fs/cgroup/system.slice/<servicio>/), que incluye sus procesos hijos (ffmpeg).
- Red por interfaz de /proc/net/dev; velocidad del cable de /sys/class/net/*/speed;
  calidad del wifi de /proc/net/wireless.
- Tráfico propio del video: bytes que go2rtc recibe de las cámaras y envía a los espectadores.
- Disco, temperatura, batería (es un portátil), carga y tiempo encendido.

Se muestrea cada SAMPLE s en segundo plano; la API devuelve la última muestra.
"""

import asyncio
import os
import shutil
import time
from pathlib import Path

from config import DATA_DIR
from go2rtc import traffic

SAMPLE = 3
CGROUP = Path("/sys/fs/cgroup/system.slice")
SERVICES = {
    "domo-go2rtc.service": "Video (go2rtc + ffmpeg)",
    "domo-home.service": "API Domo Home (Python)",
    "nginx.service": "nginx (web)",
}
IFACES = ("enp4s0", "wlp5s0", "tailscale0")


def _read(path, default=None):
    try:
        return Path(path).read_text().strip()
    except OSError:
        return default


def _cpu_times():
    parts = _read("/proc/stat", "").splitlines()[0].split()[1:]
    vals = [int(x) for x in parts]
    idle = vals[3] + (vals[4] if len(vals) > 4 else 0)
    return sum(vals), idle


def _meminfo():
    out = {}
    for line in (_read("/proc/meminfo", "") or "").splitlines():
        k, v = line.split(":", 1)
        out[k] = int(v.split()[0]) * 1024
    return out


def _netdev():
    out = {}
    for line in (_read("/proc/net/dev", "") or "").splitlines()[2:]:
        name, data = line.split(":", 1)
        f = data.split()
        out[name.strip()] = (int(f[0]), int(f[8]))
    return out


def _cg_cpu_usec(svc):
    for line in (_read(CGROUP / svc / "cpu.stat", "") or "").splitlines():
        if line.startswith("usage_usec"):
            return int(line.split()[1])
    return None


def _dir_size(path):
    total = 0
    for root, _, files in os.walk(path):
        for f in files:
            try:
                total += os.path.getsize(os.path.join(root, f))
            except OSError:
                pass
    return total


class SystemMonitor:
    def __init__(self, g2r):
        self.g2r = g2r
        self.ncpu = os.cpu_count() or 1
        self.snapshot = {}
        self._prev = None

    def start(self):
        asyncio.create_task(self._loop())

    async def _loop(self):
        while True:
            try:
                await self.sample()
            except Exception:  # noqa: BLE001
                pass
            await asyncio.sleep(SAMPLE)

    async def sample(self):
        now = time.monotonic()
        total, idle = _cpu_times()
        net = _netdev()
        cg = {s: _cg_cpu_usec(s) for s in SERVICES}
        try:
            video = traffic(await self.g2r.streams())
        except Exception:  # noqa: BLE001
            video = {}
        v_recv = sum(v["recv"] for v in video.values())
        v_send = sum(v["send"] for v in video.values())
        cur = {"t": now, "total": total, "idle": idle, "net": net, "cg": cg, "v_recv": v_recv, "v_send": v_send}
        prev, self._prev = self._prev, cur
        if prev is None:
            return
        dt = now - prev["t"]

        dtot = total - prev["total"]
        cpu_total = 100 * (1 - (idle - prev["idle"]) / dtot) if dtot > 0 else 0
        mem = _meminfo()
        services = []
        app_cpu = 0.0
        app_mem = 0
        for svc, label in SERVICES.items():
            c0, c1 = prev["cg"].get(svc), cg.get(svc)
            cpu = 100 * (c1 - c0) / 1e6 / dt / self.ncpu if c0 is not None and c1 is not None else None
            mem_cur = _read(CGROUP / svc / "memory.current")
            m = int(mem_cur) if mem_cur and mem_cur.isdigit() else None
            services.append({"name": svc, "label": label, "cpu": cpu, "mem": m})
            if svc.startswith("domo-"):
                app_cpu += cpu or 0
                app_mem += m or 0

        ifaces = []
        for name in IFACES:
            if name not in net or name not in prev["net"]:
                continue
            rx = (net[name][0] - prev["net"][name][0]) * 8 / dt
            tx = (net[name][1] - prev["net"][name][1]) * 8 / dt
            speed = _read(f"/sys/class/net/{name}/speed")
            link = int(speed) * 1_000_000 if speed and speed.lstrip("-").isdigit() and int(speed) > 0 else None
            up = _read(f"/sys/class/net/{name}/operstate") == "up"
            entry = {"name": name, "rx_bps": rx, "tx_bps": tx, "link_bps": link, "up": up}
            if name.startswith("wl"):
                for line in (_read("/proc/net/wireless", "") or "").splitlines()[2:]:
                    if line.strip().startswith(name):
                        f = line.split()
                        entry["wifi_quality"] = float(f[2].rstrip("."))   # sobre 70
                        entry["wifi_signal_dbm"] = float(f[3].rstrip("."))
                # Sin `iw` no se sabe la tasa exacta del wifi: referencia práctica de 802.11n 1×1.
                entry["link_bps"] = entry["link_bps"] or None
            ifaces.append(entry)

        disk = shutil.disk_usage("/")
        temps = {}
        for z in Path("/sys/class/thermal").glob("thermal_zone*"):
            t = _read(z / "temp")
            if t and t.lstrip("-").isdigit():
                temps[_read(z / "type", z.name)] = int(t) / 1000
        bat = None
        for b in Path("/sys/class/power_supply").glob("BAT*"):
            bat = {"capacity": _read(b / "capacity"), "status": _read(b / "status")}
        load = os.getloadavg()
        uptime = float((_read("/proc/uptime", "0") or "0").split()[0])

        self.snapshot = {
            "time": time.time(),
            "cpu": {"total": cpu_total, "app": app_cpu, "cores": self.ncpu, "load": load,
                    "model": "Intel i3-4030U"},
            "mem": {"total": mem.get("MemTotal"), "used": mem.get("MemTotal", 0) - mem.get("MemAvailable", 0),
                    "app": app_mem, "swap_used": mem.get("SwapTotal", 0) - mem.get("SwapFree", 0),
                    "swap_total": mem.get("SwapTotal")},
            "services": services,
            "net": {"ifaces": ifaces,
                    "video_in_bps": max(0, (v_recv - prev["v_recv"]) * 8 / dt),
                    "video_out_bps": max(0, (v_send - prev["v_send"]) * 8 / dt),
                    "streams": {k: v for k, v in video.items() if v["online"] or v["viewers"]}},
            "disk": {"total": disk.total, "used": disk.used, "free": disk.free,
                     "app": _dir_size(DATA_DIR) + _dir_size(DATA_DIR.parent / "bin")},
            "temps": temps,
            "battery": bat,
            "uptime": uptime,
        }
