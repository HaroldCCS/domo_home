"""Registro de quién entra a Domo Home (sin usuarios ni claves).

Cada navegador guarda un identificador propio (device_id, en localStorage) y lo manda en
cada llamada (cabecera X-Device-Id). Con eso se agrupan sus visitas aunque cambie de IP.

- La primera vez se le pide el nombre y el tipo de dispositivo (celular, PC, tablet).
- Si el navegador perdió su identificador (borró datos, reinstaló la app), se intenta
  reconocerlo por la dirección MAC, que el servidor lee de su tabla ARP (solo funciona
  dentro de la red de casa). Ojo: iPhone y Android usan una MAC "privada" por red wifi;
  es estable en la misma red, pero distinta a la real del equipo.
- Las peticiones sin identificador (otro programa, curl) quedan como IP desconocida.

Base de datos: data/domo.db (SQLite).
"""

import json
import os
import sqlite3
import threading
import time
import uuid

from config import DATA_DIR, DETECTOR_FILE

DB = DATA_DIR / "domo.db"
TYPES = ("celular", "pc", "tablet")


def _people():
    """Personas de la casa (identities.person de config/detector.json): cada dispositivo se
    puede relacionar con una. Si entra alguien más, se usa el nombre libre del dispositivo."""
    try:
        people = json.loads(DETECTOR_FILE.read_text()).get("identities", {}).get("person", [])
        return tuple(p if isinstance(p, str) else p["name"] for p in people
                     if isinstance(p, str) or not p.get("anonymous"))
    except (OSError, ValueError):
        return ()


PEOPLE = _people()


def local_ips():
    """IPs del propio servidor (sus chequeos no cuentan como visitas): DOMO_LOCAL_IPS en .env."""
    return {"127.0.0.1", "::1"} | {ip.strip() for ip in os.environ.get("DOMO_LOCAL_IPS", "").split(",") if ip.strip()}
_lock = threading.Lock()


def mac_for(ip):
    """MAC de una IP de la red local según la tabla ARP del servidor (None si no está)."""
    try:
        with open("/proc/net/arp") as f:
            next(f)
            for line in f:
                parts = line.split()
                if parts[0] == ip and parts[3] != "00:00:00:00:00:00":
                    return parts[3].lower()
    except OSError:
        pass
    return None


class Visitors:
    def __init__(self):
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(DB, check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        self.db.executescript(
            """
            CREATE TABLE IF NOT EXISTS devices (
                id TEXT PRIMARY KEY,
                name TEXT,
                device_type TEXT,
                platform TEXT,
                user_agent TEXT,
                named_by TEXT,
                first_seen REAL,
                last_seen REAL,
                visits INTEGER DEFAULT 0
            );
            CREATE TABLE IF NOT EXISTS grants (
                device_id TEXT NOT NULL,
                camera_id TEXT NOT NULL,
                version TEXT,
                granted_at REAL,
                last_seen REAL,
                PRIMARY KEY (device_id, camera_id)
            );
            CREATE TABLE IF NOT EXISTS sightings (
                device_id TEXT NOT NULL DEFAULT '',
                ip TEXT NOT NULL,
                mac TEXT,
                first_seen REAL,
                last_seen REAL,
                hits INTEGER DEFAULT 0,
                PRIMARY KEY (device_id, ip)
            );
            """
        )
        cols = {r["name"] for r in self.db.execute("PRAGMA table_info(devices)")}
        if "person" not in cols:
            self.db.execute("ALTER TABLE devices ADD COLUMN person TEXT")
        self.db.commit()
        self._touched = {}

    # ------------------------------------------------------------ registro

    def touch(self, device_id, ip):
        """Anota una petición (se llama en cada /api). Agrupa escrituras: máximo 1 cada 30 s por par."""
        if not ip or ip in local_ips():
            return   # chequeos del propio servidor
        now = time.time()
        if not device_id:
            # Peticiones sin cabecera (fotos <img>, descargas): se asignan al dispositivo que
            # se vio en esa misma IP hace poco. Si no hay ninguno, queda como IP desconocida.
            row = self.db.execute(
                "SELECT device_id FROM sightings WHERE ip=? AND device_id<>'' AND last_seen>? ORDER BY last_seen DESC LIMIT 1",
                (ip, now - 600),
            ).fetchone()
            if row:
                device_id = row["device_id"]
        key = (device_id or "", ip)
        if now - self._touched.get(key, 0) < 30:
            return
        self._touched[key] = now
        mac = mac_for(ip)
        with _lock:
            self.db.execute(
                """INSERT INTO sightings (device_id, ip, mac, first_seen, last_seen, hits)
                   VALUES (?, ?, ?, ?, ?, 1)
                   ON CONFLICT(device_id, ip) DO UPDATE SET
                     last_seen=excluded.last_seen, hits=hits+1, mac=COALESCE(excluded.mac, mac)""",
                (device_id or "", ip, mac, now, now),
            )
            if device_id:
                self.db.execute("UPDATE devices SET last_seen=? WHERE id=?", (now, device_id))
                # Dispositivo borrado que sigue con la app abierta: no se guardan visitas huérfanas.
                self.db.execute(
                    "DELETE FROM sightings WHERE device_id=? AND NOT EXISTS (SELECT 1 FROM devices WHERE id=?)",
                    (device_id, device_id),
                )
            self.db.commit()

    def hello(self, device_id, ip, info):
        """Al abrir la app. Devuelve el dispositivo (y si hay que preguntarle el nombre)."""
        now = time.time()
        mac = mac_for(ip)
        with _lock:
            row = self.db.execute("SELECT * FROM devices WHERE id=?", (device_id,)).fetchone() if device_id else None
            merged_from = None
            if row is None and mac:
                # Mismo equipo con el identificador borrado: se reconoce por la MAC.
                old = self.db.execute(
                    """SELECT d.* FROM devices d JOIN sightings s ON s.device_id = d.id
                       WHERE s.mac = ? ORDER BY d.last_seen DESC LIMIT 1""",
                    (mac,),
                ).fetchone()
                if old is not None:
                    merged_from = old["id"]
                    device_id = old["id"]
                    row = old
            if row is None:
                device_id = device_id or uuid.uuid4().hex
                self.db.execute(
                    """INSERT INTO devices (id, device_type, platform, user_agent, first_seen, last_seen, visits)
                       VALUES (?, ?, ?, ?, ?, ?, 0)""",
                    (device_id, info.get("suggested_type"), info.get("platform"), info.get("user_agent"), now, now),
                )
            self.db.execute(
                "UPDATE devices SET visits=visits+1, last_seen=?, platform=COALESCE(?, platform), user_agent=COALESCE(?, user_agent) WHERE id=?",
                (now, info.get("platform"), info.get("user_agent"), device_id),
            )
            self.db.commit()
        self._touched.pop((device_id, ip), None)
        self.touch(device_id, ip)
        dev = self.device(device_id)
        dev["recognized_by_mac"] = bool(merged_from)
        dev["needs_name"] = not dev.get("name") and not dev.get("person")
        dev["people"] = list(PEOPLE)
        return dev

    _UNSET = object()

    def update(self, device_id, name=_UNSET, device_type=_UNSET, person=_UNSET, by="self"):
        """Cambia solo los campos que se pasan. name/person vacíos ("" o None) los borran,
        pero el dispositivo debe quedar con persona o con nombre."""
        sets, vals = [], []
        if device_type is not self._UNSET and device_type is not None:
            if device_type not in TYPES:
                raise ValueError("tipo de dispositivo inválido")
            sets.append("device_type=?")
            vals.append(device_type)
        if person is not self._UNSET:
            person = (person or "").strip() or None
            if person is not None and person not in PEOPLE:
                raise ValueError("persona desconocida")
            sets.append("person=?")
            vals.append(person)
        if name is not self._UNSET:
            name = (name or "").strip()[:60] or None
            sets.append("name=?")
            vals.append(name)
        with _lock:
            row = self.db.execute("SELECT name, person FROM devices WHERE id=?", (device_id,)).fetchone()
            if row is None:
                raise KeyError(device_id)
            final_name = name if name is not self._UNSET else row["name"]
            final_person = person if person is not self._UNSET else row["person"]
            if not final_name and not final_person:
                raise ValueError("elige una persona o escribe un nombre")
            sets.append("named_by=?")
            vals.append(by)
            self.db.execute(f"UPDATE devices SET {', '.join(sets)} WHERE id=?", (*vals, device_id))
            self.db.commit()
        return self.device(device_id)

    def delete(self, device_id):
        """Borra un dispositivo y todas sus visitas. Si vuelve a entrar, se registra como nuevo."""
        with _lock:
            cur = self.db.execute("DELETE FROM devices WHERE id=?", (device_id,))
            self.db.execute("DELETE FROM sightings WHERE device_id=?", (device_id,))
            self.db.execute("DELETE FROM grants WHERE device_id=?", (device_id,))
            self.db.commit()
            if cur.rowcount == 0:
                raise KeyError(device_id)
        self._touched = {k: v for k, v in self._touched.items() if k[0] != device_id}

    def delete_ip(self, ip):
        """Borra una IP sin identificar."""
        with _lock:
            cur = self.db.execute("DELETE FROM sightings WHERE device_id='' AND ip=?", (ip,))
            self.db.commit()
            if cur.rowcount == 0:
                raise KeyError(ip)
        self._touched.pop(("", ip), None)

    def name_ip(self, ip, name, device_type, person=None):
        """Ponerle nombre a una IP desconocida: se crea un dispositivo y se le asignan sus visitas."""
        dev_id = uuid.uuid4().hex
        now = time.time()
        with _lock:
            row = self.db.execute("SELECT * FROM sightings WHERE device_id='' AND ip=?", (ip,)).fetchone()
            if row is None:
                raise KeyError(ip)
            self.db.execute(
                "INSERT INTO devices (id, name, person, device_type, named_by, first_seen, last_seen, visits) VALUES (?,?,?,?,?,?,?,0)",
                (dev_id, (name or "").strip()[:60] or None, person, device_type, "admin", row["first_seen"], row["last_seen"]),
            )
            self.db.execute("UPDATE sightings SET device_id=? WHERE device_id='' AND ip=?", (dev_id, ip))
            self.db.commit()
        return self.device(dev_id)

    # ------------------------------------------------------------ lectura

    def device(self, device_id):
        row = self.db.execute("SELECT * FROM devices WHERE id=?", (device_id,)).fetchone()
        if row is None:
            return None
        d = dict(row)
        d["addresses"] = [
            dict(r) for r in self.db.execute(
                "SELECT ip, mac, first_seen, last_seen, hits FROM sightings WHERE device_id=? ORDER BY last_seen DESC",
                (device_id,),
            )
        ]
        return d

    def list(self):
        devices = [self.device(r["id"]) for r in self.db.execute("SELECT id FROM devices ORDER BY last_seen DESC")]
        unknown = [
            dict(r) for r in self.db.execute(
                "SELECT ip, mac, first_seen, last_seen, hits FROM sightings WHERE device_id='' ORDER BY last_seen DESC"
            )
        ]
        return {"devices": devices, "unknown": unknown, "people": list(PEOPLE)}
