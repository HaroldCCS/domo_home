"""Domo Home: API de las cámaras de la casa (el video lo mueve go2rtc).

Rutas:
  GET  /api/health                       estado general, conexiones permanentes y revisión de señal
  POST /api/health/check                 revisa la señal de todas las cámaras ahora (cada 15 min lo hace solo)
  GET  /api/cameras                      cámaras con su ubicación en el modelo 3D
  PUT  /api/cameras/{id}/placement       guarda la ubicación (vista 3D, modo "Ubicar")
  DEL  /api/cameras/{id}/placement       vuelve a la ubicación por defecto
  GET  /api/cameras/{id}/snapshot.jpg    foto actual (cacheada unos segundos)
  GET  /api/cameras/{id}/ptz             posición actual y posición fijada (solo cámaras con PTZ)
  POST /api/cameras/{id}/ptz             {"action": "move", "dx", "dy"} | {"action": "goto", "x", "y"}
                                         | {"action": "center", "fx", "fy"} | {"action": "fix"} | {"action": "return"}
  POST /api/visitors/hello               al abrir la app: registra el dispositivo
  PUT  /api/visitors/me                  el visitante pone su nombre y tipo de dispositivo
  GET  /api/visitors                     dispositivos e IPs que han entrado
  PUT  /api/visitors/{id}                editar nombre/tipo de un dispositivo (lápiz)
  PUT  /api/visitors/ip/{ip}             ponerle nombre a una IP desconocida
  DELETE /api/visitors/{id} · /api/visitors/ip/{ip}   borrar un dispositivo o una IP
  GET  /api/system                       CPU, RAM, red, disco, temperatura: total y de esta app
  POST /api/cameras/{id}/unlock          {"pin"} → cookie de acceso a una cámara con código (server/locks.py)
  GET  /api/auth/go2rtc                  lo llama nginx (auth_request) antes de cada petición a /go2rtc/
  GET  /api/detector                     detectores YOLO (Mac, servidor): ¿cuál está disponible?
  POST /api/searches                     {"target": "person"|"cat"} → busca en todas las cámaras (server/search.py)
  GET  /api/searches                     historial (con tamaño de cada una y el total)
  GET  /api/searches/{id}                detalle con recuadros · GET /api/searches/{id}/{cam}.jpg la foto
  POST /api/searches/{id}/reanalyze      volver a analizar (p. ej. con la Mac) · DELETE /api/searches/{id}
  GET/PUT/DELETE /api/cameras/{id}/calibration   puntos foto ↔ plano para ubicar en la casa (server/locate.py)
  PUT  /api/searches/{id}/manual/{cam}   correcciones a mano de una foto (agregar, descartar, cuál es)

Video: /go2rtc/* (nginx -> go2rtc). Corre detrás de nginx (deploy/nginx-domo-home.conf).
"""

import argparse
import asyncio
import json
import logging
import os
import time
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

from aiohttp import web

from config import DATA_DIR, ROOT, Config, load_env
from go2rtc import Go2rtc, stream_name
from health import HealthChecker
from keeper import Keeper
from locate import Locator
from locks import Locks
from onvif import OnvifPTZ, PTZError
from search import Searches
from system import SystemMonitor
from visitors import PEOPLE, TYPES, Visitors, _lock as visitors_lock

log = logging.getLogger("domo")

SNAPSHOT_TTL = 20
PTZ_FILE = DATA_DIR / "ptz.json"


def json_error(status, message):
    return web.json_response({"error": message}, status=status)


def client_ip(request):
    return request.headers.get("X-Real-IP") or request.remote or ""


class App:
    def __init__(self):
        self.cfg = Config()
        self.g2r = Go2rtc()
        self.snapshots = {}
        self.snap_locks = {}
        self.ptz = {}
        self.ptz_lock = asyncio.Lock()
        self.ptz_saved = self._load_ptz()
        self.checker = HealthChecker(self.cfg, self.snap_locks)
        self.keeper = Keeper(self.cfg, self.g2r)
        self.visitors = Visitors()
        self.locks = Locks(self.visitors.db, visitors_lock)
        # Nombre del stream de go2rtc → cámara (para saber qué cámara pide cada conexión de video).
        self.locator = Locator(self.cfg)
        self.searches = Searches(self.cfg, self.g2r, self.locks, self.visitors, self.locator, self._place)
        self.searches.pose = self._pose
        self.stream_cam = {stream_name(c, q): c for c in self.cfg.cameras if c.enabled for q in ("hd", "sd")}
        self.system = SystemMonitor(self.g2r)

    def camera(self, request, check_access=True):
        cam = self.cfg.by_id.get(request.match_info["id"])
        if cam is None:
            raise web.HTTPNotFound(text=json.dumps({"error": "cámara no encontrada"}), content_type="application/json")
        if check_access and not self.locks.has_access(request, cam.id):
            raise web.HTTPForbidden(text=json.dumps({"error": "locked"}), content_type="application/json")
        return cam

    # ---------------------------------------------------------------- ubicar en la casa (fase 4)

    def _place(self, cam_id):
        """(ubicación en el 3D, posición fijada si la cámara gira)."""
        cam = self.cfg.by_id[cam_id]
        placement = self.cfg.placements().get(cam_id) or cam.default_placement
        return placement, self.ptz_saved.get(cam_id, {}).get("fixed")

    async def _pose(self, cam):
        x, y = await asyncio.to_thread(self._ptz_client(cam).position)
        return {"x": x, "y": y}

    async def calibration_get(self, request):
        cam = self.camera(request)
        return web.json_response({"calibration": self.locator.public(cam.id)})

    async def calibration_put(self, request):
        cam = self.camera(request)
        try:
            body = await request.json()
            pose = await self._pose(cam) if cam.ptz else None
            who = self.searches.who(request.headers.get("X-Device-Id", "")[:64])
            cal = self.locator.calibrate(cam.id, body["floor"], body["points"], pose, who)
        except PTZError as e:
            return json_error(502, f"no se pudo leer hacia dónde mira la cámara: {e}")
        except (KeyError, TypeError, ValueError) as e:
            return json_error(400, str(e))
        log.info("calibración de %s: %d puntos, error %.2f m", cam.id, len(cal["points"]), cal["error_m"])
        return web.json_response({"calibration": cal})

    async def calibration_delete(self, request):
        cam = self.camera(request)
        self.locator.clear(cam.id)
        return web.json_response({"calibration": None})

    # ---------------------------------------------------------------- cámaras con código

    async def unlock(self, request):
        cam = self.camera(request, check_access=False)
        device_id = request.headers.get("X-Device-Id", "")[:64]
        key = device_id or client_ip(request)
        if self.locks.blocked(key) or self.locks.blocked(client_ip(request)):
            return json_error(429, "Demasiados intentos. Espera 10 minutos.")
        try:
            pin = str((await request.json()).get("pin", ""))[:64]
        except ValueError:
            return json_error(400, "JSON inválido")
        ok = await asyncio.to_thread(self.locks.check_pin, cam.id, pin)
        if not ok:
            # Se cuentan por dispositivo y por IP: cambiar el id del navegador no da más intentos.
            self.locks.record_fail(key)
            if key != client_ip(request):
                self.locks.record_fail(client_ip(request))
            log.info("código errado para %s desde %s", cam.id, client_ip(request))
            return json_error(403, "Código incorrecto")
        resp = web.json_response({"ok": True})
        self.locks.grant(request, resp, cam.id, device_id)
        log.info("acceso a %s concedido a %s (%s)", cam.id, device_id or "?", client_ip(request))
        return resp

    async def auth_go2rtc(self, request):
        """nginx pregunta aquí antes de cada petición a /go2rtc/ (auth_request).

        Solo se deja pasar: el reproductor (.js), el WebSocket de video de cámaras conocidas
        (y con acceso si tienen código) y los segmentos HLS de sesiones ya abiertas.
        Todo lo demás de la API de go2rtc (config con claves, reinicio, fuentes arbitrarias) queda cerrado.
        """
        uri = urlsplit(request.headers.get("X-Original-URI", ""))
        path = uri.path
        if path.endswith(".js") and "/api/" not in path:
            return web.Response(status=204)
        if path.startswith("/go2rtc/api/hls/"):
            return web.Response(status=204)
        if path == "/go2rtc/api/ws":
            src = parse_qs(uri.query).get("src", [""])[0]
            cam = self.stream_cam.get(src)
            if cam is None:
                return web.Response(status=403)
            return web.Response(status=204 if self.locks.has_access(request, cam.id) else 403)
        return web.Response(status=403)

    # ---------------------------------------------------------------- visitantes

    @web.middleware
    async def track(self, request, handler):
        if request.path.startswith("/api/") and request.path != "/api/auth/go2rtc":
            try:
                self.visitors.touch(request.headers.get("X-Device-Id", "")[:64], client_ip(request))
            except Exception:  # noqa: BLE001 - el registro nunca debe romper la API
                log.exception("registro de visitante")
        return await handler(request)

    async def visitor_hello(self, request):
        body = await request.json()
        info = {
            "suggested_type": body.get("suggested_type") if body.get("suggested_type") in TYPES else None,
            "platform": str(body.get("platform", ""))[:80] or None,
            "user_agent": request.headers.get("User-Agent", "")[:300],
        }
        dev = self.visitors.hello(str(body.get("device_id", ""))[:64], client_ip(request), info)
        return web.json_response(dev)

    async def visitor_me(self, request):
        body = await request.json()
        try:
            dev = self.visitors.update(request.headers.get("X-Device-Id", ""), by="self", **self._fields(body))
        except (ValueError, KeyError) as e:
            return json_error(400, str(e))
        return web.json_response(dev)

    @staticmethod
    def _fields(body):
        """Solo los campos que vienen en la petición (los que no vienen no se tocan)."""
        return {k: body[k] for k in ("name", "device_type", "person") if k in body}

    async def visitors_list(self, request):
        data = self.visitors.list()
        data["me"] = request.headers.get("X-Device-Id", "")
        names = {c.id: c.name for c in self.cfg.cameras}
        for d in data["devices"]:
            d["access"] = [{"camera": cam, "name": names.get(cam, cam), "state": st}
                           for cam, st in self.locks.access_of(d["id"])]
        return web.json_response(data)

    async def visitor_edit(self, request):
        body = await request.json()
        try:
            dev = self.visitors.update(request.match_info["id"], by="admin", **self._fields(body))
        except ValueError as e:
            return json_error(400, str(e))
        except KeyError:
            return json_error(404, "dispositivo no encontrado")
        return web.json_response(dev)

    async def visitor_name_ip(self, request):
        body = await request.json()
        person = body.get("person") or None
        if person is not None and person not in PEOPLE:
            return json_error(400, "persona desconocida")
        if body.get("device_type") not in TYPES or not (person or str(body.get("name") or "").strip()):
            return json_error(400, "persona o nombre, y tipo, requeridos")
        try:
            dev = self.visitors.name_ip(request.match_info["ip"], body.get("name"), body["device_type"], person)
        except KeyError:
            return json_error(404, "IP no encontrada")
        return web.json_response(dev)

    async def visitor_delete(self, request):
        try:
            self.visitors.delete(request.match_info["id"])
        except KeyError:
            return json_error(404, "dispositivo no encontrado")
        return web.json_response({"ok": True})

    async def visitor_delete_ip(self, request):
        try:
            self.visitors.delete_ip(request.match_info["ip"])
        except KeyError:
            return json_error(404, "IP no encontrada")
        return web.json_response({"ok": True})

    # ---------------------------------------------------------------- búsqueda de personas / gatos

    async def detector(self, request):
        ws = await self.searches.workers(fresh=True)
        return web.json_response({"workers": [
            {"id": w["id"], "label": w["label"], "online": w["online"], "ready": w["ready"],
             "model": (w["info"] or {}).get("model"), "device": (w["info"] or {}).get("device")} for w in ws]})

    async def search_create(self, request):
        try:
            body = await request.json()
            rec = await self.searches.create(request, body.get("target"), request.headers.get("X-Device-Id", "")[:64])
        except ValueError as e:
            return json_error(400, str(e))
        return web.json_response(self.searches.public(rec, request), status=202)

    async def search_list(self, request):
        return web.json_response(self.searches.list(request))

    def _search(self, request):
        try:
            return self.searches.load(request.match_info["sid"])
        except KeyError:
            raise web.HTTPNotFound(text=json.dumps({"error": "búsqueda no encontrada"}), content_type="application/json")

    async def search_get(self, request):
        rec = self._search(request)
        self.searches.viewed(rec["id"], request.headers.get("X-Device-Id", "")[:64])
        return web.json_response(self.searches.public(self.searches.load(rec["id"]), request, full=True))

    async def search_image(self, request):
        rec = self._search(request)
        cam = request.match_info["cam"]
        shot = next((c for c in rec["cameras"] if c["id"] == cam and c.get("file")), None)
        if shot is None:
            return json_error(404, "sin foto")
        if not self.locks.has_access(request, cam):
            return json_error(403, "locked")
        return web.FileResponse(self.searches._path(rec["id"]) / shot["file"],
                                headers={"Cache-Control": "private, max-age=31536000, immutable"})

    async def search_reanalyze(self, request):
        rec = self._search(request)
        try:
            body = await request.json()
        except ValueError:
            body = {}
        try:
            rec = await self.searches.reanalyze(rec["id"], body.get("worker"))
        except ValueError as e:
            return json_error(409, str(e))
        return web.json_response(self.searches.public(rec, request), status=202)

    async def search_manual(self, request):
        rec = self._search(request)
        cam = request.match_info["cam"]
        if not self.locks.has_access(request, cam):
            return json_error(403, "locked")
        try:
            body = await request.json()
            who = self.searches.who(request.headers.get("X-Device-Id", "")[:64])
            self.searches.set_manual(rec["id"], cam, body.get("entries", []), who)
        except KeyError:
            return json_error(404, "sin foto de esa cámara")
        except (ValueError, TypeError, AttributeError) as e:
            return json_error(400, str(e))
        return web.json_response(self.searches.public(self.searches.load(rec["id"]), request, full=True))

    async def search_delete(self, request):
        rec = self._search(request)
        self.searches.delete(rec["id"])
        log.info("búsqueda %s borrada por %s", rec["id"], self.searches.who(request.headers.get("X-Device-Id", "")))
        return web.json_response({"ok": True})

    # ---------------------------------------------------------------- estado

    async def health(self, request):
        return web.json_response({
            "ok": True, "time": time.time(),
            "keep_alive": self.keeper.public(),
            "check": self.checker.public(), "cameras": self.checker.results,
        })

    async def health_check(self, request):
        self.checker.trigger()
        return web.json_response({"ok": True, "check": self.checker.public()}, status=202)

    async def system_status(self, request):
        return web.json_response(self.system.snapshot)

    async def cameras(self, request):
        cams = self.cfg.public(self.checker.results)
        keep = self.keeper.public()
        for c in cams:
            cam = self.cfg.by_id[c["id"]]
            c["streams"] = {"hd": stream_name(cam, "hd"), "sd": stream_name(cam, "sd")}
            c["link"] = keep.get(stream_name(cam, cam.default_quality))
            c["calibration"] = self.locator.public(cam.id)
            c["locked"] = self.locks.version(cam.id) is not None
            c["access"] = self.locks.has_access(request, cam.id)
            if cam.ptz:
                c["ptz_calibration"] = {
                    "pan_widths_per_unit": float(cam.ptz.get("pan_widths_per_unit", 1.9)),
                    "tilt_heights_per_unit": float(cam.ptz.get("tilt_heights_per_unit", 0.78)),
                    "pan_deg_per_unit": float(cam.ptz.get("pan_deg_per_unit", 167)),
                    "tilt_deg_per_unit": float(cam.ptz.get("tilt_deg_per_unit", 57)),
                }
        self.locks.seen(request, request.headers.get("X-Device-Id", "")[:64])
        return web.json_response({"cameras": cams, "check": self.checker.public()})

    # ---------------------------------------------------------------- ubicaciones y fotos

    async def put_placement(self, request):
        cam = self.camera(request)
        try:
            body = await request.json()
            pos = [float(v) for v in body["position"]]
            assert len(pos) == 3
            placement = {
                "position": [round(v, 3) for v in pos],
                "yaw": round(float(body.get("yaw", 0)), 1),
                "pitch": round(float(body.get("pitch", -20)), 1),
                "fov": round(float(body.get("fov", 90)), 1),
            }
        except (ValueError, KeyError, TypeError, AssertionError):
            return json_error(400, "ubicación inválida")
        self.cfg.save_placement(cam.id, placement)
        return web.json_response({"ok": True, "placement": placement})

    async def delete_placement(self, request):
        cam = self.camera(request)
        self.cfg.save_placement(cam.id, None)
        return web.json_response({"ok": True, "placement": cam.default_placement})

    async def snapshot(self, request):
        cam = self.camera(request)
        if not cam.enabled:
            return json_error(404, "cámara apagada")
        cached = self.snapshots.get(cam.id)
        if cached and time.monotonic() - cached[0] < SNAPSHOT_TTL:
            return self._jpeg(cached[1])
        lock = self.snap_locks.setdefault(cam.id, asyncio.Lock())
        async with lock:
            cached = self.snapshots.get(cam.id)
            if cached and time.monotonic() - cached[0] < SNAPSHOT_TTL:
                return self._jpeg(cached[1])
            # Del stream que ya está conectado (las del DVR están siempre conectadas): no abre sesiones nuevas.
            data = None
            for _ in range(3):
                try:
                    data = await self.g2r.frame(stream_name(cam, cam.default_quality))
                except Exception:  # noqa: BLE001
                    data = None
                if data:
                    break
                await asyncio.sleep(1)
        if data:
            self.snapshots[cam.id] = (time.monotonic(), data)
            return self._jpeg(data)
        if cached:
            return self._jpeg(cached[1])
        return json_error(503, "sin imagen")

    @staticmethod
    def _jpeg(data):
        return web.Response(body=data, content_type="image/jpeg", headers={"Cache-Control": "no-store"})

    # ---------------------------------------------------------------- giro (PTZ)

    def _load_ptz(self):
        try:
            return json.loads(PTZ_FILE.read_text())
        except (OSError, ValueError):
            return {}

    def _save_ptz(self):
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        tmp = PTZ_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.ptz_saved, indent=2))
        tmp.replace(PTZ_FILE)

    def _ptz_client(self, cam):
        if not cam.ptz:
            raise web.HTTPBadRequest(text=json.dumps({"error": "esta cámara no gira"}), content_type="application/json")
        client = self.ptz.get(cam.id)
        if client is None:
            parts = urlsplit(cam.url("hd"))
            client = OnvifPTZ(parts.hostname, cam.ptz.get("onvif_port", 2020),
                              unquote(parts.username or ""), unquote(parts.password or ""))
            self.ptz[cam.id] = client
        return client

    async def ptz_get(self, request):
        cam = self.camera(request)
        client = self._ptz_client(cam)
        try:
            x, y = await asyncio.to_thread(client.position)
        except PTZError as e:
            return json_error(502, str(e))
        return web.json_response({"x": x, "y": y, "fixed": self.ptz_saved.get(cam.id, {}).get("fixed")})

    async def ptz_post(self, request):
        cam = self.camera(request)
        client = self._ptz_client(cam)
        try:
            body = await request.json()
        except ValueError:
            return json_error(400, "JSON inválido")
        action = body.get("action")
        pan_w = float(cam.ptz.get("pan_widths_per_unit", 1.9))
        tilt_h = float(cam.ptz.get("tilt_heights_per_unit", 0.78))
        async with self.ptz_lock:
            try:
                if action == "move":
                    await asyncio.to_thread(client.move_relative, float(body.get("dx", 0)), float(body.get("dy", 0)))
                elif action == "center":
                    fx, fy = float(body["fx"]), float(body["fy"])
                    await asyncio.to_thread(client.move_relative, -(fx - 0.5) / pan_w, -(fy - 0.5) / tilt_h)
                elif action == "goto":
                    y = body.get("y")
                    if y is None:
                        y = (await asyncio.to_thread(client.position))[1]
                    await asyncio.to_thread(client.move_absolute, float(body["x"]), float(y))
                elif action == "fix":
                    x, y = await asyncio.to_thread(client.position)
                    self.ptz_saved.setdefault(cam.id, {})["fixed"] = {
                        "x": x, "y": y, "at": time.time(),
                        "by": request.headers.get("X-Device-Id", "")[:64],
                    }
                    self._save_ptz()
                    return web.json_response({"ok": True, "fixed": self.ptz_saved[cam.id]["fixed"]})
                elif action in ("return", "home"):
                    fixed = self.ptz_saved.get(cam.id, {}).get("fixed")
                    if not fixed:
                        return json_error(409, "todavía no hay una posición fijada")
                    await asyncio.to_thread(client.move_absolute, fixed["x"], fixed["y"])
                else:
                    return json_error(400, "acción desconocida")
            except PTZError as e:
                return json_error(502, str(e))
            except (KeyError, ValueError, TypeError):
                return json_error(400, "parámetros inválidos")
        return web.json_response({"ok": True})


def build(static_dir=None):
    a = App()
    app = web.Application(middlewares=[a.track])
    app.add_routes([
        web.get("/api/health", a.health),
        web.post("/api/health/check", a.health_check),
        web.get("/api/system", a.system_status),
        web.get("/api/cameras", a.cameras),
        web.put("/api/cameras/{id}/placement", a.put_placement),
        web.delete("/api/cameras/{id}/placement", a.delete_placement),
        web.get("/api/cameras/{id}/snapshot.jpg", a.snapshot),
        web.post("/api/cameras/{id}/unlock", a.unlock),
        web.get("/api/cameras/{id}/calibration", a.calibration_get),
        web.put("/api/cameras/{id}/calibration", a.calibration_put),
        web.delete("/api/cameras/{id}/calibration", a.calibration_delete),
        web.get("/api/auth/go2rtc", a.auth_go2rtc),
        web.get("/api/detector", a.detector),
        web.post("/api/searches", a.search_create),
        web.get("/api/searches", a.search_list),
        web.get("/api/searches/{sid}", a.search_get),
        web.get("/api/searches/{sid}/{cam}.jpg", a.search_image),
        web.post("/api/searches/{sid}/reanalyze", a.search_reanalyze),
        web.put("/api/searches/{sid}/manual/{cam}", a.search_manual),
        web.delete("/api/searches/{sid}", a.search_delete),
        web.get("/api/cameras/{id}/ptz", a.ptz_get),
        web.post("/api/cameras/{id}/ptz", a.ptz_post),
        web.post("/api/visitors/hello", a.visitor_hello),
        web.put("/api/visitors/me", a.visitor_me),
        web.get("/api/visitors", a.visitors_list),
        web.put("/api/visitors/ip/{ip}", a.visitor_name_ip),
        web.put("/api/visitors/{id}", a.visitor_edit),
        web.delete("/api/visitors/ip/{ip}", a.visitor_delete_ip),
        web.delete("/api/visitors/{id}", a.visitor_delete),
    ])

    async def on_startup(_):
        a.checker.start()
        a.keeper.start()
        a.system.start()
        a.searches.start()

    async def on_cleanup(_):
        await a.g2r.close()

    app.on_startup.append(on_startup)
    app.on_cleanup.append(on_cleanup)
    if static_dir and Path(static_dir).is_dir():
        async def index(_):
            return web.FileResponse(Path(static_dir) / "index.html")
        app.router.add_get("/", index)
        app.router.add_static("/", static_dir)
    return app


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8091)
    parser.add_argument("--static", default=None, help="carpeta del frontend (opcional, sin nginx)")
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(levelname)s %(message)s")
    load_env(os.environ.get("DOMO_HOME_ENV", ROOT / ".env"))
    web.run_app(build(args.static), host=args.host, port=args.port, access_log=None)


if __name__ == "__main__":
    main()
