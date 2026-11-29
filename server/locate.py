"""Dónde está, en la casa, lo que se ve en una foto (fase 4).

Cada recuadro se ubica por su **punto de apoyo** (el centro del borde de abajo: patas o pies)
y se lleva al plano del piso, en metros, con las mismas coordenadas del modelo 3D
(x de izquierda a derecha vista desde la calle, z hacia la calle).

Dos formas, de mejor a peor:

1. **Calibrada** (homografía): en la app se tocan 4 o más puntos del piso en la foto y los
   mismos en el plano. Con eso se calcula la transformación foto → plano del piso, que
   corrige la perspectiva (no la curvatura de lentes muy abiertos: con más puntos repartidos
   el error se promedia). Queda en data/calibration.json.
2. **Aproximada** (rayo): sin calibración, se usa la ubicación de la cámara en el 3D
   (posición, hacia dónde mira, inclinación y ángulo de visión) y se corta el rayo con el
   piso. Para una cámara que gira (Tapo) se suma lo que giró respecto a su posición fijada.

Una cámara que gira solo usa su calibración si al tomar la foto estaba en la misma posición
en que se calibró (±0,02 unidades ONVIF ≈ 3°).
"""

import json
import math
import time

from config import DATA_DIR

CALIBRATION_FILE = DATA_DIR / "calibration.json"
POSE_TOLERANCE = 0.02
DEFAULT_LEVELS = {1: 0.0, 2: 2.7}


# ---------------------------------------------------------------- álgebra pequeña (sin numpy)

def _solve(a, b):
    """Resuelve a·x = b (n×n) por eliminación de Gauss con pivoteo."""
    n = len(b)
    m = [row[:] + [b[i]] for i, row in enumerate(a)]
    for col in range(n):
        piv = max(range(col, n), key=lambda r: abs(m[r][col]))
        if abs(m[piv][col]) < 1e-12:
            raise ValueError("puntos alineados o repetidos: no se puede calcular")
        m[col], m[piv] = m[piv], m[col]
        for r in range(n):
            if r != col:
                f = m[r][col] / m[col][col]
                for c in range(col, n + 1):
                    m[r][c] -= f * m[col][c]
    return [m[i][n] / m[i][i] for i in range(n)]


def homography(pairs):
    """H (3×3) que lleva (u, v) de la foto a (x, z) del plano. Mínimos cuadrados con ≥ 4 pares."""
    if len(pairs) < 4:
        raise ValueError("hacen falta al menos 4 puntos")
    rows, rhs = [], []
    for (u, v), (x, z) in pairs:
        rows.append([u, v, 1, 0, 0, 0, -u * x, -v * x])
        rhs.append(x)
        rows.append([0, 0, 0, u, v, 1, -u * z, -v * z])
        rhs.append(z)
    # Ecuaciones normales (AᵀA)h = Aᵀb: con 4 pares es la solución exacta.
    ata = [[sum(r[i] * r[j] for r in rows) for j in range(8)] for i in range(8)]
    atb = [sum(r[i] * y for r, y in zip(rows, rhs)) for i in range(8)]
    h = _solve(ata, atb)
    return [[h[0], h[1], h[2]], [h[3], h[4], h[5]], [h[6], h[7], 1.0]]


def apply(h, u, v):
    w = h[2][0] * u + h[2][1] * v + h[2][2]
    if abs(w) < 1e-9:
        return None
    return ((h[0][0] * u + h[0][1] * v + h[0][2]) / w, (h[1][0] * u + h[1][1] * v + h[1][2]) / w)


def reprojection_error(h, pairs):
    """Error medio en metros de los puntos marcados (cuánto se aleja lo calculado de lo tocado)."""
    errs = []
    for (u, v), (x, z) in pairs:
        p = apply(h, u, v)
        if p:
            errs.append(math.hypot(p[0] - x, p[1] - z))
    return sum(errs) / len(errs) if errs else None


def ray_to_floor(placement, u, v, aspect, ground_y, yaw_extra=0.0, pitch_extra=0.0):
    """Corta con el piso (y = ground_y) el rayo que sale de la cámara por el punto (u, v) de la foto."""
    px, py, pz = placement["position"]
    yaw = math.radians(placement.get("yaw", 0) + yaw_extra)
    pitch = math.radians(placement.get("pitch", -20) + pitch_extra)
    t = math.tan(math.radians(min(placement.get("fov", 90), 170)) / 2)
    # Ejes de la cámara: yaw 0 mira hacia +z (la calle), yaw 90 hacia +x; su derecha es −x con yaw 0.
    f = (math.sin(yaw) * math.cos(pitch), math.sin(pitch), math.cos(yaw) * math.cos(pitch))
    r = (-math.cos(yaw), 0.0, math.sin(yaw))
    up = (r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0])
    nx, ny = 2 * u - 1, 1 - 2 * v
    d = [f[i] + nx * t * r[i] + ny * t / aspect * up[i] for i in range(3)]
    if d[1] >= -1e-6:
        return None  # mira al cielo o al horizonte: no corta el piso
    s = (ground_y - py) / d[1]
    if s <= 0:
        return None
    return (px + s * d[0], pz + s * d[2])


# ---------------------------------------------------------------- calibraciones guardadas

class Locator:
    def __init__(self, cfg):
        self.cfg = cfg
        self.levels = {int(k): float(v) for k, v in (cfg.floor_levels or {}).items()} or DEFAULT_LEVELS
        try:
            self.cal = json.loads(CALIBRATION_FILE.read_text())
        except (OSError, ValueError):
            self.cal = {}

    def _save(self):
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        tmp = CALIBRATION_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.cal, indent=1))
        tmp.replace(CALIBRATION_FILE)

    def public(self, cam_id):
        c = self.cal.get(cam_id)
        return {k: v for k, v in c.items() if k != "h"} if c else None

    def calibrate(self, cam_id, floor, points, pose=None, who=None):
        pairs = [((float(p["img"][0]), float(p["img"][1])), (float(p["plan"][0]), float(p["plan"][1]))) for p in points]
        h = homography(pairs)
        self.cal[cam_id] = {
            "floor": int(floor),
            "points": [{"img": list(a), "plan": list(b)} for a, b in pairs],
            "h": h,
            "error_m": round(reprojection_error(h, pairs) or 0, 3),
            "pose": pose,
            "at": time.time(),
            "by": who,
        }
        self._save()
        return self.public(cam_id)

    def clear(self, cam_id):
        if self.cal.pop(cam_id, None) is not None:
            self._save()

    def locate(self, cam, placement, box, aspect, pose=None, fixed_pose=None):
        """{x, z, floor, method} del punto de apoyo del recuadro, o None si no se puede."""
        u = (box[0] + box[2]) / 2
        v = box[3]
        cal = self.cal.get(cam.id)
        same_pose = not cam.ptz or (
            cal and cal.get("pose") and pose
            and abs(cal["pose"]["x"] - pose["x"]) <= POSE_TOLERANCE and abs(cal["pose"]["y"] - pose["y"]) <= POSE_TOLERANCE
        )
        if cal and same_pose:
            p = apply(cal["h"], u, v)
            if p:
                return {"x": round(p[0], 2), "z": round(p[1], 2), "floor": cal["floor"], "method": "calibrada"}
        if not placement or not placement.get("position"):
            return None
        floor = int(cam.ground_floor or cam.floor or 1)
        yaw_extra = pitch_extra = 0.0
        if cam.ptz:
            if not pose or not fixed_pose:
                return None
            pan = float(cam.ptz.get("pan_deg_per_unit", 167))
            tilt = float(cam.ptz.get("tilt_deg_per_unit", 57))
            # +x en ONVIF = mirar a la izquierda = yaw aumenta; +y = mirar arriba.
            yaw_extra = (pose["x"] - fixed_pose["x"]) * pan
            pitch_extra = (pose["y"] - fixed_pose["y"]) * tilt
        p = ray_to_floor(placement, u, v, aspect, self.levels.get(floor, 0.0), yaw_extra, pitch_extra)
        if p is None:
            return None
        return {"x": round(p[0], 2), "z": round(p[1], 2), "floor": floor, "method": "aproximada"}
