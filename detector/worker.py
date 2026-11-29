"""Detector de Domo Home: recibe una foto y devuelve dónde hay personas o gatos (YOLO).

El mismo programa corre en dos equipos:
- Servidor de casa: servicio systemd `domo-detector`, solo en 127.0.0.1:8093, en CPU.
- Un Mac con Apple Silicon: LaunchAgent que arranca al iniciar sesión, en :8093,
  con la GPU del chip (MPS). Solo acepta pedidos del servidor (--allow).

domo-home (server/search.py) le pregunta primero a la Mac y, si no responde (apagada,
dormida), usa el del servidor.

    python worker.py --model yolo26x.pt --imgsz 1280 --name servidor --host 127.0.0.1
    python worker.py --model yolo26x.pt --imgsz 1280 --name mac --host 0.0.0.0 --allow <IP del servidor>

API:
  GET  /info                       equipo, versiones, modelo, dispositivo (cpu/mps/cuda)
  POST /detect?classes=cat&conf=0.25&embed=1   cuerpo = JPEG → {"boxes": [{label, conf, box:[x1,y1,x2,y2] 0-1, emb}], ms, ...}
  POST /embed?boxes=[[x1,y1,x2,y2],...]       cuerpo = JPEG → {"embs": [[...], ...]}

"emb" es la huella de cada recuadro (768 números, modelo de clasificación YOLO26x-cls): sirve
para reconocer cuál gato o quién es comparándola con los que se marcaron a mano.
"""

import argparse
import asyncio
import io
import logging
import platform
import threading
import time
from pathlib import Path

from aiohttp import web

log = logging.getLogger("detector")


def pick_device():
    import torch

    if torch.cuda.is_available():
        return "cuda"
    if getattr(torch.backends, "mps", None) and torch.backends.mps.is_available():
        return "mps"
    return "cpu"


class Detector:
    def __init__(self, model_path, imgsz, name, embed_model=None):
        import torch
        import ultralytics
        from ultralytics import YOLO

        self.device = pick_device()
        self.imgsz = imgsz
        self.name = name
        t = time.time()
        self.model = YOLO(str(model_path))
        self.names = self.model.names
        self.embedder = YOLO(str(embed_model)) if embed_model and Path(embed_model).exists() else None
        self.lock = threading.Lock()
        self.info = {
            "name": name,
            "host": platform.node(),
            "ultralytics": ultralytics.__version__,
            "torch": torch.__version__,
            "model": Path(model_path).stem,
            "imgsz": imgsz,
            "device": self.device,
            "embed": Path(embed_model).stem if self.embedder else None,
        }
        # Pasadas en vacío con las proporciones de las cámaras (16:9 del DVR y la Tapo, y la
        # Entrada que es casi vertical): la GPU de la Mac prepara cada forma la primera vez que
        # la ve (~3 s), así la primera búsqueda ya va a velocidad normal.
        import numpy as np

        for h, w in ((720, 1280), (1080, 944), (1296, 2304)):
            self.model.predict(np.zeros((h, w, 3), np.uint8), imgsz=imgsz, device=self.device, verbose=False)
        log.info("modelo %s listo en %s (%.1f s)", self.info["model"], self.device, time.time() - t)

    def embed_boxes(self, img, boxes):
        """Huella normalizada de cada recuadro (recorte de la foto)."""
        if self.embedder is None or not boxes:
            return [None] * len(boxes)
        w, h = img.size
        crops = [img.crop((int(x1 * w), int(y1 * h), max(int(x2 * w), int(x1 * w) + 2), max(int(y2 * h), int(y1 * h) + 2)))
                 for x1, y1, x2, y2 in boxes]
        out = []
        with self.lock:
            for c in crops:
                v = self.embedder.embed(c, imgsz=224, device=self.device, verbose=False)[0].cpu().numpy()
                n = float((v ** 2).sum()) ** 0.5 or 1.0
                out.append([round(float(x) / n, 4) for x in v])
        return out

    def embed(self, jpeg, boxes):
        from PIL import Image

        return self.embed_boxes(Image.open(io.BytesIO(jpeg)).convert("RGB"), boxes)

    def detect(self, jpeg, classes, conf, embed=False):
        from PIL import Image

        img = Image.open(io.BytesIO(jpeg)).convert("RGB")
        w, h = img.size
        ids = [i for i, n in self.names.items() if n in classes] or None
        with self.lock:
            t = time.time()
            r = self.model.predict(img, imgsz=self.imgsz, conf=conf, classes=ids, device=self.device, verbose=False)[0]
            ms = round((time.time() - t) * 1000)
        boxes = []
        for (x1, y1, x2, y2), c, k in zip(r.boxes.xyxy.tolist(), r.boxes.conf.tolist(), r.boxes.cls.tolist()):
            boxes.append({
                "label": self.names[int(k)],
                "conf": round(float(c), 3),
                "box": [round(x1 / w, 4), round(y1 / h, 4), round(x2 / w, 4), round(y2 / h, 4)],
            })
        boxes = dedupe(boxes)
        if embed:
            for b, e in zip(boxes, self.embed_boxes(img, [b["box"] for b in boxes])):
                if e is not None:
                    b["emb"] = e
        return {"boxes": boxes, "width": w, "height": h, "ms": ms}


def dedupe(boxes, iou_max=0.5, inside_max=0.8):
    """Quita recuadros repetidos del mismo objeto: si uno se cruza mucho con otro de más
    confianza (IoU > 0,5) o queda casi entero dentro de él (> 80 % de su área), se descarta.
    YOLO26 no usa NMS y a confianza baja a veces marca dos veces el mismo gato."""
    keep = []
    for b in sorted(boxes, key=lambda b: -b["conf"]):
        ax1, ay1, ax2, ay2 = b["box"]
        area = max(ax2 - ax1, 0) * max(ay2 - ay1, 0)
        dup = False
        for k in keep:
            if k["label"] != b["label"]:
                continue
            bx1, by1, bx2, by2 = k["box"]
            inter = max(min(ax2, bx2) - max(ax1, bx1), 0) * max(min(ay2, by2) - max(ay1, by1), 0)
            other = max(bx2 - bx1, 0) * max(by2 - by1, 0)
            union = area + other - inter
            if (union and inter / union > iou_max) or (area and inter / area > inside_max):
                dup = True
                break
        if not dup:
            keep.append(b)
    return keep


def build(args):
    det = {"d": None}
    allow = set(args.allow or [])
    app = web.Application(client_max_size=20 * 1024 * 1024)

    @web.middleware
    async def guard(request, handler):
        if allow and request.remote not in allow | {"127.0.0.1", "::1"}:
            return web.json_response({"error": "no permitido"}, status=403)
        return await handler(request)

    app.middlewares.append(guard)

    async def info(_):
        d = det["d"]
        if d is None:
            return web.json_response({"ready": False, "name": args.name}, status=503)
        return web.json_response({"ready": True, **d.info})

    async def detect(request):
        d = det["d"]
        if d is None:
            return web.json_response({"error": "cargando el modelo"}, status=503)
        classes = [c for c in request.query.get("classes", "person,cat").split(",") if c]
        conf = float(request.query.get("conf", 0.25))
        body = await request.read()
        try:
            out = await asyncio.to_thread(d.detect, body, classes, conf, request.query.get("embed") == "1")
        except Exception as e:  # noqa: BLE001
            log.exception("detección")
            return web.json_response({"error": str(e)}, status=400)
        return web.json_response({**out, **d.info})

    async def embed(request):
        d = det["d"]
        if d is None:
            return web.json_response({"error": "cargando el modelo"}, status=503)
        import json as _json

        try:
            boxes = _json.loads(request.query.get("boxes", "[]"))
            embs = await asyncio.to_thread(d.embed, await request.read(), boxes)
        except Exception as e:  # noqa: BLE001
            log.exception("huellas")
            return web.json_response({"error": str(e)}, status=400)
        return web.json_response({"embs": embs, **d.info})

    async def load(_):
        # El modelo carga en segundo plano: /info responde 503 mientras tanto.
        async def go():
            det["d"] = await asyncio.to_thread(Detector, args.model, args.imgsz, args.name, args.embed_model)

        asyncio.get_running_loop().create_task(go())

    app.on_startup.append(load)
    app.add_routes([web.get("/info", info), web.post("/detect", detect), web.post("/embed", embed)])
    return app


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--model", default="yolo26x.pt")
    p.add_argument("--imgsz", type=int, default=1280)
    p.add_argument("--embed-model", default=None, help="modelo de clasificación para las huellas (p. ej. yolo26x-cls.pt)")
    p.add_argument("--name", default=platform.node())
    p.add_argument("--host", default="127.0.0.1")
    p.add_argument("--port", type=int, default=8093)
    p.add_argument("--allow", action="append", help="IP que puede pedir detecciones (se puede repetir)")
    args = p.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(levelname)s %(message)s")
    web.run_app(build(args), host=args.host, port=args.port, print=None)


if __name__ == "__main__":
    main()
