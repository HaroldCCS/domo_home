"""Búsqueda de personas o gatos en todas las cámaras (botón "Buscar" de la app).

1. Al pedirla se toma la foto actual de cada cámara a resolución completa, de las
   conexiones que go2rtc ya tiene abiertas (no ocupa cupos del DVR). Solo las cámaras que
   quien busca puede ver (las que tienen código, solo con el código).
2. Las fotos se mandan a un detector YOLO (detector/worker.py): primero a la Mac, si
   responde, y si no al del servidor (config/detector.json). Una búsqueda a la vez.
3. Todo queda en data/searches/<id>/: las fotos y search.json con los recuadros, qué
   equipo y qué modelo analizó, quién la pidió y quién la ha visto.

Se puede volver a analizar (p. ej. la hizo el servidor y ahora está la Mac): se agrega un
análisis nuevo y queda el anterior en el registro. Las búsquedas de más de un año se borran
solas, salvo las que tienen recuadros marcados a mano.

Para no contar dos veces lo mismo: las fotos se toman casi al mismo tiempo, así que una
persona o un gato no puede salir en dos cámaras que no ven el mismo lugar. Con las cámaras
que se cruzan (overlaps en config/cameras.json) se da un mínimo y un máximo.
"""

import asyncio
import json
import logging
import math
import secrets
import shutil
import time

import aiohttp

from config import DATA_DIR, DETECTOR_FILE
from go2rtc import stream_name

log = logging.getLogger("search")

SEARCH_DIR = DATA_DIR / "searches"
INFO_TIMEOUT = 1.5
WORKER_CACHE = 10


def load_detector_config():
    return json.loads(DETECTOR_FILE.read_text())


def groups(camera_ids, overlaps):
    """Grupos de cámaras conectadas por cruces (union-find)."""
    parent = {c: c for c in camera_ids}

    def find(c):
        while parent[c] != c:
            parent[c] = parent[parent[c]]
            c = parent[c]
        return c

    for a, b in overlaps:
        if a in parent and b in parent:
            parent[find(a)] = find(b)
    out = {}
    for c in camera_ids:
        out.setdefault(find(c), []).append(c)
    return list(out.values())


def count_range(counts, overlaps, identities=()):
    """(mínimo, máximo) de individuos distintos según lo visto por cámara.

    counts: recuadros SIN identificar por cámara. identities: identidades marcadas a mano
    (p. ej. "Michi" en dos cámaras = un solo gato)."""
    known = len(set(identities))
    total = sum(counts.values())
    minimum = sum(max(counts[c] for c in g) for g in groups(list(counts), overlaps)) if counts else 0
    return known + minimum, known + total


def iou(a, b):
    ix = max(min(a[2], b[2]) - max(a[0], b[0]), 0)
    iy = max(min(a[3], b[3]) - max(a[1], b[1]), 0)
    inter = ix * iy
    union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / union if union > 0 else 0


MANUAL_KINDS = ("added", "rejected", "labeled")


class Searches:
    def __init__(self, cfg, g2r, locks, visitors, locator=None, place=None):
        """locator: locate.Locator · place(cam_id) → (ubicación en el 3D, posición fijada si gira)
        · pose: corrutina pose(cam) → {x, y} de una cámara que gira (o None)."""
        self.cfg = cfg
        self.locator = locator
        self.place = place
        self.pose = None
        self.g2r = g2r
        self.locks = locks
        self.visitors = visitors
        self.det = load_detector_config()
        self.queue = asyncio.Queue()
        self._session = None
        self._workers = (0.0, [])
        self._tasks = []
        SEARCH_DIR.mkdir(parents=True, exist_ok=True)
        # Búsquedas que quedaron a medias por un reinicio: se vuelven a encolar (o, si no
        # alcanzaron a tomar las fotos, quedan con error).
        self._pending = []
        for r in self._all():
            if r.get("status") in ("queued", "analyzing"):
                self._pending.append(r["id"])
            elif r.get("status") == "capturing":
                r["status"], r["error"] = "error", "se interrumpió mientras tomaba las fotos"
                self.save(r)
        self._bg = set()
        self.fp_wake = asyncio.Event()
        self._gallery = (None, {})
        self._version = 0

    def start(self):
        loop = asyncio.get_running_loop()
        self._tasks = [loop.create_task(self._worker_loop()), loop.create_task(self._retention_loop()),
                       loop.create_task(self._fingerprint_loop())]
        self.fp_wake.set()
        for sid in self._pending:
            self.queue.put_nowait((sid, None))

    async def session(self):
        if self._session is None or self._session.closed:
            self._session = aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=120))
        return self._session

    # ------------------------------------------------------------ detectores

    async def workers(self, fresh=False):
        """Estado de cada detector (en el orden de preferencia)."""
        at, cached = self._workers
        if not fresh and time.monotonic() - at < WORKER_CACHE:
            return cached
        s = await self.session()

        async def probe(w):
            try:
                async with s.get(f"{w['url']}/info", timeout=aiohttp.ClientTimeout(total=INFO_TIMEOUT)) as r:
                    info = await r.json()
                    return {**w, "online": True, "ready": bool(info.get("ready")), "info": info}
            except Exception:  # noqa: BLE001 - apagado, dormido, sin red
                return {**w, "online": False, "ready": False, "info": None}

        result = list(await asyncio.gather(*(probe(w) for w in self.det["workers"])))
        self._workers = (time.monotonic(), result)
        return result

    async def best_worker(self, prefer=None):
        ws = [w for w in await self.workers(fresh=True) if w["ready"]]
        if prefer:
            ws.sort(key=lambda w: w["id"] != prefer)
        return ws[0] if ws else None

    # ------------------------------------------------------------ almacenamiento

    @staticmethod
    def _path(sid):
        if not sid or "/" in sid or ".." in sid:
            raise KeyError(sid)
        return SEARCH_DIR / sid

    def load(self, sid):
        try:
            return json.loads((self._path(sid) / "search.json").read_text())
        except (OSError, ValueError) as e:
            raise KeyError(sid) from e

    def save(self, rec):
        d = self._path(rec["id"])
        d.mkdir(parents=True, exist_ok=True)
        tmp = d / "search.tmp"
        tmp.write_text(json.dumps(rec, ensure_ascii=False, indent=1))
        tmp.replace(d / "search.json")
        self._version += 1

    def _all(self):
        out = []
        for d in SEARCH_DIR.iterdir() if SEARCH_DIR.exists() else []:
            try:
                out.append(json.loads((d / "search.json").read_text()))
            except (OSError, ValueError):
                continue
        return sorted(out, key=lambda r: r["created_at"], reverse=True)

    @staticmethod
    def size(sid):
        return sum(f.stat().st_size for f in (SEARCH_DIR / sid).iterdir() if f.is_file())

    def who(self, device_id):
        d = self.visitors.device(device_id) if device_id else None
        if not d:
            return "Desconocido"
        if d.get("person") and d.get("name"):
            return f"{d['person']} · {d['name']}"
        return d.get("person") or d.get("name") or "Sin nombre"

    # ------------------------------------------------------------ crear y analizar

    async def create(self, request, target, device_id):
        if target not in self.det["targets"]:
            raise ValueError("objetivo desconocido")
        sid = time.strftime("%Y%m%d-%H%M%S") + "-" + secrets.token_hex(2)
        cams = [c for c in self.cfg.cameras if c.enabled and self.locks.has_access(request, c.id)]
        rec = {
            "id": sid,
            "target": target,
            "created_at": time.time(),
            "by": {"device_id": device_id, "who": self.who(device_id)},
            "viewers": {},
            "status": "capturing",
            "cameras": [{"id": c.id, "name": c.name} for c in cams],
            "analyses": [],
            "manual": {},
        }
        self.save(rec)

        # Las fotos se toman en segundo plano: quien busca no espera (la Tapo tarda unos segundos en abrir HD).
        task = asyncio.get_running_loop().create_task(self._capture(sid, cams))
        self._bg.add(task)
        task.add_done_callback(self._bg.discard)
        return rec

    async def _capture(self, sid, cams):
        async def grab(cam):
            for quality in ("hd", "sd"):
                try:
                    data = await self.g2r.frame(stream_name(cam, quality), width=None)
                except Exception:  # noqa: BLE001
                    data = None
                if data:
                    (self._path(sid) / f"{cam.id}.jpg").write_bytes(data)
                    shot = {"id": cam.id, "name": cam.name, "file": f"{cam.id}.jpg", "quality": quality}
                    if cam.ptz and self.pose:
                        # Hacia dónde miraba: para ubicar en la casa lo que se vea (fase 4).
                        try:
                            shot["pose"] = await self.pose(cam)
                        except Exception:  # noqa: BLE001
                            pass
                    return shot
            return {"id": cam.id, "name": cam.name, "error": "sin imagen"}

        try:
            shots = list(await asyncio.gather(*(grab(c) for c in cams)))
            rec = self.load(sid)
        except KeyError:
            return  # se borró mientras tanto
        rec["cameras"] = shots
        rec["captured_at"] = time.time()
        rec["status"] = "queued"
        self.save(rec)
        await self.queue.put((sid, None))

    async def reanalyze(self, sid, prefer=None):
        rec = self.load(sid)
        if rec["status"] in ("queued", "analyzing", "capturing"):
            raise ValueError("todavía se está analizando")
        rec["status"] = "queued"
        rec.pop("error", None)
        self.save(rec)
        await self.queue.put((sid, prefer))
        return rec

    async def _worker_loop(self):
        while True:
            sid, prefer = await self.queue.get()
            try:
                await self._analyze(sid, prefer)
            except Exception as e:  # noqa: BLE001
                log.exception("búsqueda %s", sid)
                try:
                    rec = self.load(sid)
                    rec["status"] = "error"
                    rec["error"] = str(e)
                    self.save(rec)
                except KeyError:
                    pass

    async def _analyze(self, sid, prefer):
        try:
            rec = self.load(sid)
        except KeyError:
            return  # se borró mientras esperaba
        target = self.det["targets"][rec["target"]]
        shots = [c for c in rec["cameras"] if c.get("file")]
        tried = set()
        while True:
            worker = await self.best_worker(prefer)
            while worker and worker["id"] in tried:
                ws = [w for w in await self.workers() if w["ready"] and w["id"] not in tried]
                worker = ws[0] if ws else None
            if worker is None:
                # Puede estar cargando el modelo (tras un reinicio tarda ~15 s): se espera un rato.
                for _ in range(18):
                    await asyncio.sleep(5)
                    ws = [w for w in await self.workers(fresh=True) if w["ready"] and w["id"] not in tried]
                    if ws:
                        worker = ws[0]
                        break
            if worker is None:
                raise RuntimeError("ningún detector disponible (¿está corriendo domo-detector?)")
            tried.add(worker["id"])
            rec["status"] = "analyzing"
            rec["progress"] = {"done": 0, "total": len(shots), "worker": worker["label"]}
            self.save(rec)
            started = time.time()
            results, info = {}, worker["info"]
            try:
                s = await self.session()
                for i, cam in enumerate(shots):
                    body = (self._path(sid) / cam["file"]).read_bytes()
                    params = {"classes": ",".join(target["coco"]), "conf": str(target["conf"]), "embed": "1"}
                    async with s.post(f"{worker['url']}/detect", params=params, data=body,
                                      headers={"Content-Type": "image/jpeg"}) as r:
                        out = await r.json()
                        if r.status != 200:
                            raise RuntimeError(out.get("error", f"HTTP {r.status}"))
                    results[cam["id"]] = out["boxes"]
                    cam["width"], cam["height"] = out["width"], out["height"]
                    info = {k: out.get(k) for k in ("name", "host", "ultralytics", "torch", "model", "imgsz", "device")}
                    rec["progress"]["done"] = i + 1
                    self.save(rec)
            except Exception as e:  # noqa: BLE001 - p. ej. la Mac se durmió a mitad: se intenta con el siguiente
                log.warning("detector %s falló en %s: %s", worker["id"], sid, e)
                continue
            rec["analyses"].append({
                "worker": {"id": worker["id"], "label": worker["label"], **info},
                "started_at": started,
                "ms": round((time.time() - started) * 1000),
                "results": results,
            })
            rec["status"] = "done"
            rec.pop("progress", None)
            self.save(rec)
            self.fp_wake.set()
            log.info("búsqueda %s (%s) lista con %s en %.1f s", sid, rec["target"], worker["id"], time.time() - started)
            return

    # ------------------------------------------------------------ lectura

    def effective(self, rec, cam, suggest=True):
        """Recuadros de una foto: los del último análisis con las correcciones a mano encima.

        - "rejected": un recuadro automático que estaba mal (no es gato/persona). Se compara por
          posición (IoU > 0,5), así que se respeta aunque se vuelva a analizar.
        - "labeled": a un recuadro automático se le dijo cuál es (p. ej. el gato negro).
        - "added": lo que el detector no vio y se marcó a mano."""
        auto = rec["analyses"][-1]["results"].get(cam, []) if rec["analyses"] else []
        manual = rec.get("manual", {}).get(cam, [])
        out = []
        for b in auto:
            box = {k: v for k, v in b.items() if k != "emb"}
            box["source"] = "auto"
            for m in manual:
                if m["kind"] in ("rejected", "labeled") and iou(m["box"], b["box"]) > 0.5:
                    if m["kind"] == "rejected":
                        box["rejected"] = True
                    elif m.get("identity"):
                        box["identity"] = m["identity"]
            if suggest and not box.get("rejected") and not box.get("identity") and b.get("emb"):
                sug = self.suggest(rec["target"], b["emb"], rec["id"], cam, b["box"])
                if sug:
                    box["suggestion"] = sug
            out.append(box)
        for m in manual:
            if m["kind"] == "added":
                box = {"label": m.get("label"), "conf": None, "box": m["box"], "source": "manual",
                       "identity": m.get("identity")}
                if suggest and not m.get("identity") and m.get("emb"):
                    sug = self.suggest(rec["target"], m["emb"], rec["id"], cam, m["box"])
                    if sug:
                        box["suggestion"] = sug
                out.append(box)
        return out

    # ------------------------------------------------------------ reconocer cuál es (etapa 4)
    # Cada recuadro tiene una huella (768 números del modelo de clasificación YOLO26x-cls).
    # Se compara con las huellas de los recuadros a los que se les dijo a mano cuál es: si el
    # más parecido es claramente de una identidad (similitud ≥ 0,75 y 0,05 más que cualquier
    # otra), se sugiere "¿Michi?". La sugerencia no cuenta hasta que alguien la confirma, y cada
    # confirmación se vuelve un ejemplo más.

    SUGGEST_MIN = 0.75
    SUGGEST_MARGIN = 0.05

    def gallery(self):
        """{target: [(identidad, huella, búsqueda, cámara, recuadro)]} de lo marcado a mano."""
        version, cached = self._gallery
        if version == self._version:
            return cached
        g = {}
        anon = {t: self.anonymous(t) for t in self.det.get("targets", {})}
        for rec in self._all():
            for cam, entries in rec.get("manual", {}).items():
                for m in entries:
                    if m.get("identity") in anon.get(rec["target"], ()):
                        continue  # un desconocido no sirve de ejemplo para reconocer a nadie
                    if m.get("identity") and m.get("emb") and m["kind"] in ("labeled", "added"):
                        g.setdefault(rec["target"], []).append((m["identity"], m["emb"], rec["id"], cam, m["box"]))
        self._gallery = (self._version, g)
        return g

    def suggest(self, target, emb, sid, cam, box):
        best = {}
        for identity, e, s2, c2, b2 in self.gallery().get(target, []):
            if s2 == sid and c2 == cam and iou(b2, box) > 0.5:
                continue  # no compararse consigo mismo
            sim = sum(x * y for x, y in zip(emb, e))
            if sim > best.get(identity, -1):
                best[identity] = sim
        if not best:
            return None
        ranked = sorted(best.items(), key=lambda kv: -kv[1])
        top, sim = ranked[0]
        second = ranked[1][1] if len(ranked) > 1 else 0.0
        if sim >= self.SUGGEST_MIN and sim - second >= self.SUGGEST_MARGIN:
            return {"identity": top, "score": round(sim, 3), "margin": round(sim - second, 3)}
        return None

    async def _fingerprint_loop(self):
        """Calcula las huellas que falten (búsquedas viejas, recuadros a mano) con el detector disponible."""
        while True:
            await self.fp_wake.wait()
            self.fp_wake.clear()
            try:
                complete = await self._fill_fingerprints()
            except Exception:  # noqa: BLE001
                log.exception("huellas")
                complete = False
            if not complete:
                # Ningún detector listo (cargando, Mac dormida…): se reintenta en un minuto.
                await asyncio.sleep(60)
                self.fp_wake.set()

    async def _fill_fingerprints(self):
        for rec in self._all():
            if rec.get("status") != "done" or not rec["analyses"]:
                continue
            res = rec["analyses"][-1]["results"]
            changed = False
            for cam in {c["id"] for c in rec["cameras"] if c.get("file")}:
                auto = res.get(cam, [])
                manual = [m for m in rec.get("manual", {}).get(cam, []) if m["kind"] in ("labeled", "added")]
                # Lo marcado sobre un recuadro automático usa su huella.
                for m in manual:
                    if not m.get("emb") and m["kind"] == "labeled":
                        src = next((b for b in auto if b.get("emb") and iou(b["box"], m["box"]) > 0.5), None)
                        if src:
                            m["emb"] = src["emb"]
                            changed = True
                todo = [b for b in auto if not b.get("emb")] + [m for m in manual if not m.get("emb")]
                if not todo:
                    continue
                worker = await self.best_worker()
                if worker is None or not (worker["info"] or {}).get("embed"):
                    return False
                s = await self.session()
                body = (self._path(rec["id"]) / f"{cam}.jpg").read_bytes()
                async with s.post(f"{worker['url']}/embed", params={"boxes": json.dumps([t["box"] for t in todo])},
                                  data=body, headers={"Content-Type": "image/jpeg"}) as r:
                    out = await r.json()
                    if r.status != 200:
                        raise RuntimeError(out.get("error", f"HTTP {r.status}"))
                for t, e in zip(todo, out["embs"]):
                    if e:
                        t["emb"] = e
                        changed = True
            if changed:
                fresh = self.load(rec["id"])  # pudo cambiar mientras tanto: se copian solo las huellas
                self._merge_fingerprints(fresh, rec)
                self.save(fresh)
                log.info("huellas calculadas para %s", rec["id"])
        return True

    @staticmethod
    def _merge_fingerprints(dst, src):
        if dst["analyses"] and src["analyses"] and len(dst["analyses"]) == len(src["analyses"]):
            for cam, boxes in src["analyses"][-1]["results"].items():
                for b, b2 in zip(dst["analyses"][-1]["results"].get(cam, []), boxes):
                    if b2.get("emb") and b["box"] == b2["box"]:
                        b["emb"] = b2["emb"]
        for cam, entries in src.get("manual", {}).items():
            for m in dst.get("manual", {}).get(cam, []):
                m2 = next((x for x in entries if x["box"] == m["box"] and x["kind"] == m["kind"] and x.get("emb")), None)
                if m2 and not m.get("emb"):
                    m["emb"] = m2["emb"]

    # ------------------------------------------------------------ dónde (fase 4)

    def where(self, rec, cam_id, box):
        """Punto de la casa (x, z, piso) del recuadro, o None (ver server/locate.py)."""
        if not self.locator or not self.place:
            return None
        cam = self.cfg.by_id.get(cam_id)
        shot = next((c for c in rec["cameras"] if c["id"] == cam_id), {})
        if cam is None or not shot.get("width"):
            return None
        placement, fixed = self.place(cam_id)
        try:
            return self.locator.locate(cam, placement, box["box"], shot["width"] / shot["height"], shot.get("pose"), fixed)
        except Exception:  # noqa: BLE001
            return None

    SAME_SPOT_M = 1.2

    def summary(self, rec, visible):
        """Conteo por cámara y total.

        - Lo que tiene identidad (marcado a mano) cuenta una vez por identidad.
        - Lo ubicado en la casa: dos recuadros de cámaras que se cruzan a menos de 1,2 m en el
          mismo piso son el mismo individuo.
        - Lo demás: mínimo-máximo según las cámaras que se cruzan."""
        if not rec["analyses"]:
            return None
        done = rec["analyses"][-1]["results"]
        counts, unknown, ids, spots = {}, {}, [], []
        anon = self.anonymous(rec["target"])
        for c in visible:
            if c not in done and not rec.get("manual", {}).get(c):
                continue
            boxes = [b for b in self.effective(rec, c, suggest=False) if not b.get("rejected")]
            counts[c] = len(boxes)
            unknown[c] = 0
            for b in boxes:
                if b.get("identity") and b["identity"] not in anon:
                    ids.append(b["identity"])
                    continue
                w = self.where(rec, c, b)
                if w:
                    spots.append((c, w))
                else:
                    unknown[c] += 1
        overlap = {frozenset(p) for p in self.cfg.overlaps}
        clusters = []
        for cam, w in spots:
            for cl in clusters:
                if all(cam != c2 and frozenset((cam, c2)) in overlap and w2["floor"] == w["floor"]
                       and math.hypot(w2["x"] - w["x"], w2["z"] - w["z"]) < self.SAME_SPOT_M for c2, w2 in cl):
                    cl.append((cam, w))
                    break
            else:
                clusters.append([(cam, w)])
        lo, hi = count_range(unknown, self.cfg.overlaps, ids)
        return {"counts": counts, "min": lo + len(clusters), "max": hi + len(clusters),
                "identities": sorted(set(ids)), "merged": len(spots) - len(clusters)}

    def identities(self, target):
        """[{name, hint, anonymous}] de config/detector.json (acepta también texto simple).
        anonymous = "Desconocido" / "Otro gato": cada uno es alguien distinto."""
        return [{"hint": None, "anonymous": False, **i} if isinstance(i, dict) else {"name": i, "hint": None, "anonymous": False}
                for i in self.det.get("identities", {}).get(target, [])]

    def anonymous(self, target):
        return {i["name"] for i in self.identities(target) if i["anonymous"]}

    def set_manual(self, sid, cam, entries, who):
        """Reemplaza las correcciones a mano de una foto."""
        rec = self.load(sid)
        if not any(c["id"] == cam and c.get("file") for c in rec["cameras"]):
            raise KeyError(cam)
        allowed = [i["name"] for i in self.identities(rec["target"])]
        clean = []
        for e in entries[:100]:
            kind = e.get("kind")
            box = [float(v) for v in e.get("box", [])]
            if kind not in MANUAL_KINDS or len(box) != 4:
                raise ValueError("corrección inválida")
            box = [min(max(v, 0.0), 1.0) for v in box]
            if box[2] - box[0] < 0.005 or box[3] - box[1] < 0.005:
                raise ValueError("recuadro demasiado pequeño")
            identity = e.get("identity") or None
            if identity is not None and identity not in allowed:
                raise ValueError("identidad desconocida")
            clean.append({
                "kind": kind,
                "box": [round(v, 4) for v in box],
                "label": self.det["targets"][rec["target"]]["coco"][0],
                "identity": identity,
                "by": e.get("by") or who,
                "at": e.get("at") or time.time(),
            })
        # Se conservan las huellas ya calculadas de lo que no cambió.
        old = rec.get("manual", {}).get(cam, [])
        for m in clean:
            prev = next((o for o in old if o["box"] == m["box"] and o.get("emb")), None)
            if prev:
                m["emb"] = prev["emb"]
        rec.setdefault("manual", {})[cam] = clean
        self.save(rec)
        self.fp_wake.set()
        return rec

    def public(self, rec, request, full=False):
        visible = [c for c in rec["cameras"] if self.locks.has_access(request, c["id"])]
        ids = [c["id"] for c in visible]
        out = {
            "id": rec["id"],
            "target": rec["target"],
            "created_at": rec["created_at"],
            "by": rec["by"]["who"],
            "status": rec["status"],
            "progress": rec.get("progress"),
            "error": rec.get("error"),
            "size": self.size(rec["id"]),
            "summary": self.summary(rec, ids),
            "engine": rec["analyses"][-1]["worker"] if rec["analyses"] else None,
            "ms": rec["analyses"][-1]["ms"] if rec["analyses"] else None,
            "analyses_count": len(rec["analyses"]),
            "has_manual": any(rec.get("manual", {}).values()),
        }
        if full:
            out["cameras"] = [{**c, "boxes": [{**b, "where": self.where(rec, c["id"], b)} for b in self.effective(rec, c["id"])],
                               "manual": [{k: v for k, v in m.items() if k != "emb"}
                                          for m in rec.get("manual", {}).get(c["id"], [])]} for c in visible]
            out["identities"] = self.identities(rec["target"])
            out["viewers"] = sorted(set(rec.get("viewers", {}).values()))
            out["analyses"] = [{"worker": a["worker"], "started_at": a["started_at"], "ms": a["ms"],
                                "found": sum(len(a["results"].get(c, [])) for c in ids)} for a in rec["analyses"]]
            out["overlaps"] = [list(p) for p in self.cfg.overlaps if p[0] in ids and p[1] in ids]
        return out

    def list(self, request):
        items = [self.public(r, request) for r in self._all()]
        return {"searches": items, "total_size": sum(i["size"] for i in items)}

    def viewed(self, sid, device_id):
        """Rastro de quién vio la búsqueda (solo quién, no cuántas veces)."""
        if not device_id:
            return
        rec = self.load(sid)
        who = self.who(device_id)
        if rec.setdefault("viewers", {}).get(device_id) != who:
            rec["viewers"][device_id] = who
            self.save(rec)

    def delete(self, sid):
        path = self._path(sid)
        if not (path / "search.json").exists():
            raise KeyError(sid)
        shutil.rmtree(path)

    async def _retention_loop(self):
        while True:
            days = float(self.det.get("retention_days", 365))
            limit = time.time() - days * 86400
            for rec in self._all():
                if rec["created_at"] < limit and not any(rec.get("manual", {}).values()):
                    log.info("se borra la búsqueda %s (más de %d días)", rec["id"], days)
                    shutil.rmtree(SEARCH_DIR / rec["id"], ignore_errors=True)
            await asyncio.sleep(24 * 3600)
