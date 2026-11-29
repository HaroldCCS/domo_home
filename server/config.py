"""Carga de cámaras (config/cameras.json), claves (.env) y ubicaciones en el modelo 3D (data/)."""

import json
import os
import re
import threading
from pathlib import Path
from urllib.parse import quote, urlsplit

ROOT = Path(os.environ.get("DOMO_HOME_ROOT", Path(__file__).resolve().parent.parent))
def _config_file(name):
    """config/<name>.json (el tuyo, fuera de git) o, si no existe, config/<name>.example.json."""
    real = ROOT / "config" / f"{name}.json"
    return real if real.exists() else ROOT / "config" / f"{name}.example.json"


CAMERAS_FILE = _config_file("cameras")
DETECTOR_FILE = _config_file("detector")
DATA_DIR = Path(os.environ.get("DOMO_HOME_DATA", ROOT / "data"))
PLACEMENTS_FILE = DATA_DIR / "placements.json"
HEALTH_FILE = DATA_DIR / "health.json"

_VAR = re.compile(r"\$\{([A-Z0-9_]+)\}")
_lock = threading.Lock()


def load_env(path):
    """Lee un .env sencillo (CLAVE=valor) sin pisar variables ya definidas."""
    p = Path(path)
    if not p.exists():
        return
    for line in p.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


def expand(text):
    """Reemplaza ${VAR} por su valor (codificado para ir dentro de una URL)."""
    return _VAR.sub(lambda m: quote(os.environ.get(m.group(1), ""), safe=""), text)


def redact(url):
    """La URL sin usuario ni clave, para mostrar o registrar."""
    parts = urlsplit(url)
    host = parts.hostname or ""
    port = f":{parts.port}" if parts.port else ""
    path = re.sub(r"password=[^&]*", "password=***", parts.path)
    return f"{parts.scheme}://{host}{port}{path}"


class Camera:
    def __init__(self, raw, dvr):
        self.id = raw["id"]
        self.name = raw["name"]
        self.kind = raw["kind"]
        self.location = raw.get("location", "")
        self.floor = raw.get("floor", 1)
        # Piso que se ve (si no es el de la cámara: p. ej. una del 2.º piso que mira al patio del 1.º).
        self.ground_floor = raw.get("ground_floor")
        self.enabled = raw.get("enabled", True)
        self.note = raw.get("note", "")
        self.ptz = raw.get("ptz")
        # Calidad con la que se abre en la web. La Tapo bota cuadros en stream2 (SD) y no en stream1.
        self.default_quality = raw.get("default_quality", "hd")
        # Conexión permanente (go2rtc "preload"): abrirla es instantáneo. Por defecto, las del DVR.
        self.keep_alive = raw.get("keep_alive", self.kind == "dvr")
        self.default_placement = raw.get("placement")
        # Si la cámara manda tiempos amontonados (el DVR pone 2 cuadros con el mismo tiempo),
        # se regeneran parejos a este ritmo. None = se respetan los de la cámara.
        self.fixed_fps = raw.get("fixed_fps", dvr.get("fixed_fps") if self.kind == "dvr" else None)
        if self.kind == "dvr":
            ch = raw["channel"]
            self.channel = ch
            self.host = dvr["host"]
            base = f"rtsp://{dvr['host']}:{dvr.get('rtsp_port', 554)}/user={dvr.get('user', 'admin')}&password={dvr.get('password', '')}&channel={ch}"
            self.urls = {"hd": f"{base}&stream=0.sdp?real_stream", "sd": f"{base}&stream=1.sdp?real_stream"}
        else:
            self.channel = None
            self.urls = {"hd": raw["url_hd"], "sd": raw.get("url_sd", raw["url_hd"])}
            self.host = urlsplit(expand(self.urls["hd"])).hostname

    def url(self, quality):
        return expand(self.urls.get(quality) or self.urls["hd"])

    def public(self, placement, health=None):
        return {
            "default_quality": self.default_quality,
            "keep_alive": self.keep_alive,
            "health": health,
            "id": self.id,
            "name": self.name,
            "kind": self.kind,
            "channel": self.channel,
            "location": self.location,
            "floor": self.floor,
            "ground_floor": self.ground_floor,
            "enabled": self.enabled,
            "note": self.note,
            "ptz": bool(self.ptz),
            "placement": placement or self.default_placement,
        }


class Config:
    def __init__(self):
        raw = json.loads(CAMERAS_FILE.read_text())
        dvr = raw.get("dvr", {})
        dvr = {k: expand(v) if isinstance(v, str) else v for k, v in dvr.items()}
        self.cameras = [Camera(c, dvr) for c in raw["cameras"]]
        # Altura (m) de cada piso en el modelo 3D, para ubicar sin calibración. Por defecto 1 → 0 y 2 → 2,7.
        self.floor_levels = raw.get("floor_levels")
        # Pares de cámaras que ven parte del mismo lugar (búsqueda de personas/gatos).
        self.overlaps = [tuple(p) for p in raw.get("overlaps", [])]
        self.by_id = {c.id: c for c in self.cameras}
        self.dvr = dvr

    # Ubicaciones editadas desde la vista 3D. Viven en data/ para que un despliegue no las borre.
    def placements(self):
        try:
            return json.loads(PLACEMENTS_FILE.read_text())
        except (OSError, ValueError):
            return {}

    def save_placement(self, cam_id, placement):
        with _lock:
            DATA_DIR.mkdir(parents=True, exist_ok=True)
            data = self.placements()
            if placement is None:
                data.pop(cam_id, None)
            else:
                data[cam_id] = placement
            tmp = PLACEMENTS_FILE.with_suffix(".tmp")
            tmp.write_text(json.dumps(data, indent=2, ensure_ascii=False))
            tmp.replace(PLACEMENTS_FILE)

    def public(self, health=None):
        placements = self.placements()
        health = health or {}
        return [c.public(placements.get(c.id), health.get(c.id)) for c in self.cameras]
