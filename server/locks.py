"""Cámaras con código (candado): solo las ve quien sabe el código.

Qué cámaras tienen candado y con qué código vive en data/locks.json, que se edita con este
mismo archivo desde la terminal del servidor. El servidor lo relee solo si cambia: no hace
falta reiniciar nada.

    cd /opt/domo_home
    sudo -u casa .venv/bin/python server/locks.py list
    sudo -u casa .venv/bin/python server/locks.py set tapo        # pide el código (no queda en el historial)
    sudo -u casa .venv/bin/python server/locks.py clear tapo      # la cámara deja de pedir código

Cómo funciona:
- El código se guarda como hash (PBKDF2), nunca en claro.
- Cada vez que se pone o se cambia un código, la cámara recibe una "versión" nueva.
- Quien escribe bien el código recibe una cookie firmada (HttpOnly, 10 años) con
  {cámara: versión}. Así entra solo cada vez que abre la app, sin volver a escribirlo.
- Si se cambia el código, la versión cambia y esas cookies dejan de servir: a esas personas
  se les vuelve a pedir el código.
- El video también queda protegido: nginx le pregunta a este servidor antes de dejar pasar
  cada conexión a go2rtc (/api/auth/go2rtc), y la foto y el giro revisan lo mismo.
- Para la lista de Visitantes se guarda qué dispositivo desbloqueó qué cámara y con qué
  versión (tabla grants de domo.db).
- Se bloquean los intentos: máximo 5 códigos errados cada 10 minutos por dispositivo o IP.
"""

import base64
import getpass
import hashlib
import hmac
import json
import os
import secrets
import sys
import time
from collections import defaultdict, deque
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from config import CAMERAS_FILE, DATA_DIR  # noqa: E402

LOCKS_FILE = DATA_DIR / "locks.json"
SECRET_FILE = DATA_DIR / "secret.key"
COOKIE = "domo_access"
COOKIE_MAX_AGE = 10 * 365 * 24 * 3600
ITERATIONS = 200_000
MAX_FAILS = 5
FAIL_WINDOW = 600


def _hash(pin, salt):
    return hashlib.pbkdf2_hmac("sha256", pin.encode(), bytes.fromhex(salt), ITERATIONS).hex()


def _write_json(path, data):
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, indent=2))
    os.chmod(tmp, 0o600)
    tmp.replace(path)


def read_locks():
    try:
        return json.loads(LOCKS_FILE.read_text())
    except (OSError, ValueError):
        return {}


def set_pin(camera_id, pin):
    locks = read_locks()
    salt = secrets.token_hex(16)
    locks[camera_id] = {
        "salt": salt,
        "hash": _hash(pin, salt),
        "version": secrets.token_hex(4),
        "since": time.time(),
    }
    _write_json(LOCKS_FILE, locks)


def clear_pin(camera_id):
    locks = read_locks()
    if locks.pop(camera_id, None) is None:
        return False
    _write_json(LOCKS_FILE, locks)
    return True


class Locks:
    """Lo que usa la API: ¿está bloqueada?, ¿este navegador tiene acceso?, desbloquear."""

    def __init__(self, db, db_lock):
        self.db = db
        self.db_lock = db_lock
        self._locks = {}
        self._mtime = None
        self._fails = defaultdict(deque)
        self.secret = self._load_secret()

    @staticmethod
    def _load_secret():
        try:
            return bytes.fromhex(SECRET_FILE.read_text().strip())
        except (OSError, ValueError):
            key = secrets.token_bytes(32)
            DATA_DIR.mkdir(parents=True, exist_ok=True)
            SECRET_FILE.write_text(key.hex())
            os.chmod(SECRET_FILE, 0o600)
            return key

    # ---- candados (se releen si el archivo cambió)

    def locks(self):
        try:
            mtime = LOCKS_FILE.stat().st_mtime
        except OSError:
            mtime = None
        if mtime != self._mtime:
            self._mtime = mtime
            self._locks = read_locks()
        return self._locks

    def version(self, camera_id):
        lock = self.locks().get(camera_id)
        return lock["version"] if lock else None

    # ---- cookie firmada {cámara: versión}

    def _sign(self, payload):
        return hmac.new(self.secret, payload.encode(), hashlib.sha256).hexdigest()[:32]

    def read_cookie(self, request):
        raw = request.cookies.get(COOKIE, "")
        payload, _, sig = raw.rpartition(".")
        if not payload or not hmac.compare_digest(self._sign(payload), sig):
            return {}
        try:
            data = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
            return data if isinstance(data, dict) else {}
        except ValueError:
            return {}

    def make_cookie(self, data):
        payload = base64.urlsafe_b64encode(json.dumps(data, separators=(",", ":")).encode()).decode().rstrip("=")
        return f"{payload}.{self._sign(payload)}"

    def has_access(self, request, camera_id):
        v = self.version(camera_id)
        return v is None or self.read_cookie(request).get(camera_id) == v

    # ---- desbloquear

    def blocked(self, key):
        q = self._fails[key]
        now = time.time()
        while q and now - q[0] > FAIL_WINDOW:
            q.popleft()
        return len(q) >= MAX_FAILS

    def check_pin(self, camera_id, pin):
        """True si el código es correcto (o si la cámara ya no tiene código)."""
        lock = self.locks().get(camera_id)
        if lock is None:
            return True
        return hmac.compare_digest(_hash(str(pin), lock["salt"]), lock["hash"])

    def record_fail(self, key):
        self._fails[key].append(time.time())

    def grant(self, request, response, camera_id, device_id):
        data = self.read_cookie(request)
        # Se limpian las versiones viejas o de cámaras que ya no tienen candado.
        data = {c: v for c, v in data.items() if self.version(c) == v}
        data[camera_id] = self.version(camera_id)
        response.set_cookie(COOKIE, self.make_cookie(data), max_age=COOKIE_MAX_AGE, httponly=True,
                            secure=True, samesite="Strict", path="/")
        if device_id:
            now = time.time()
            with self.db_lock:
                self.db.execute(
                    """INSERT INTO grants (device_id, camera_id, version, granted_at, last_seen)
                       VALUES (?, ?, ?, ?, ?)
                       ON CONFLICT(device_id, camera_id) DO UPDATE SET
                         version=excluded.version, granted_at=excluded.granted_at, last_seen=excluded.last_seen""",
                    (device_id, camera_id, data[camera_id], now, now),
                )
                self.db.commit()

    def seen(self, request, device_id):
        """Si el dispositivo trae una cookie válida, la relaciona con él (p. ej. si cambió su id)."""
        if not device_id:
            return
        for cam, v in self.read_cookie(request).items():
            if self.version(cam) == v:
                with self.db_lock:
                    self.db.execute(
                        """INSERT INTO grants (device_id, camera_id, version, granted_at, last_seen)
                           VALUES (?, ?, ?, ?, ?)
                           ON CONFLICT(device_id, camera_id) DO UPDATE SET version=excluded.version, last_seen=excluded.last_seen""",
                        (device_id, cam, v, time.time(), time.time()),
                    )
                    self.db.commit()

    def access_of(self, device_id):
        """Para Visitantes: [(cámara, 'ok' | 'revoked')] solo de cámaras que hoy tienen candado."""
        out = []
        for r in self.db.execute("SELECT camera_id, version FROM grants WHERE device_id=?", (device_id,)):
            v = self.version(r["camera_id"])
            if v is not None:
                out.append((r["camera_id"], "ok" if r["version"] == v else "revoked"))
        return out


def main():
    args = sys.argv[1:]
    if not args or args[0] not in ("list", "set", "clear"):
        print(__doc__)
        sys.exit(1)
    cmd = args[0]
    if cmd == "list":
        locks = read_locks()
        if not locks:
            print("Ninguna cámara tiene código.")
        for cam, lock in locks.items():
            print(f"{cam}: con código desde {time.strftime('%Y-%m-%d %H:%M', time.localtime(lock['since']))} (versión {lock['version']})")
        return
    if len(args) < 2:
        sys.exit("Falta el id de la cámara (el de config/cameras.json).")
    cam = args[1]
    cams = {c["id"] for c in json.loads(CAMERAS_FILE.read_text())["cameras"]}
    if cam not in cams:
        sys.exit(f"No existe la cámara '{cam}'. Hay: {', '.join(sorted(cams))}")
    if cmd == "clear":
        print("Listo: ya no pide código." if clear_pin(cam) else "Esa cámara no tenía código.")
        return
    if "--stdin" in args:
        pin = sys.stdin.readline().strip()
    else:
        pin = getpass.getpass("Código nuevo: ")
        if getpass.getpass("Repítelo: ") != pin:
            sys.exit("No coinciden.")
    if len(pin) < 4:
        sys.exit("El código debe tener al menos 4 caracteres.")
    set_pin(cam, pin)
    print(f"Listo: {cam} pide código. Quien tenía el anterior tendrá que escribir el nuevo.")


if __name__ == "__main__":
    main()
