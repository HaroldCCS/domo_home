"""Genera la configuración de go2rtc (data/go2rtc.yaml) a partir de config/cameras.json y .env.

go2rtc (Go) es el que mueve el video: recibe el RTSP de cada cámara una sola vez y lo
entrega a los navegadores por WebRTC, MSE o HLS según lo que soporte cada dispositivo.
Lo ejecuta el servicio go2rtc antes de arrancar (ExecStartPre), así que la configuración
siempre coincide con cameras.json. El archivo lleva las claves: queda con permisos 600.

Nombres de stream:  <id> = HD (principal)   <id>_sd = sub-stream
"""

import json
import os
import sys

from config import DATA_DIR, ROOT, Config, load_env

API_LISTEN = "127.0.0.1:1984"
RTSP_LISTEN = "127.0.0.1:8554"      # re-emisión interna: fotos y revisiones sin abrir sesiones en el DVR
WEBRTC_LISTEN = ":8555"
BASE_PATH = "/go2rtc"


def source(cam, quality):
    url = cam.url(quality)
    if cam.fixed_fps:
        # El DVR manda los cuadros de a dos con el mismo tiempo: ffmpeg los re-numera parejos
        # (sin re-codificar). Ver "02 Arquitectura/Arquitectura.md".
        ts = round(90000 / cam.fixed_fps)
        return f"ffmpeg:{url}#video=copy#raw=-bsf:v setts=ts=N*{ts}"
    # Solo video: con audio, los tiempos de la Tapo saltaban (re-sincronización RTCP).
    return f"{url}#media=video"


def build(cfg):
    streams = {}
    preload = {}
    for cam in cfg.cameras:
        if not cam.enabled:
            continue
        streams[cam.id] = [source(cam, "hd")]
        streams[f"{cam.id}_sd"] = [source(cam, "sd")]
        if cam.keep_alive:
            preload[f"{cam.id}" if cam.default_quality == "hd" else f"{cam.id}_sd"] = "video"
    return {
        "api": {"listen": API_LISTEN, "base_path": BASE_PATH, "origin": "*"},
        "rtsp": {"listen": RTSP_LISTEN},
        "webrtc": {"listen": WEBRTC_LISTEN},
        "rtmp": {"listen": ""},
        "srtp": {"listen": ""},
        "ffmpeg": {"bin": "ffmpeg"},
        "log": {"level": "info", "format": "text"},
        "streams": streams,
        "preload": preload,
    }


def main():
    load_env(os.environ.get("DOMO_HOME_ENV", ROOT / ".env"))
    out = DATA_DIR / "go2rtc.yaml"
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    tmp = out.with_suffix(".tmp")
    # JSON es YAML válido y evita problemas de escape con las URLs del DVR.
    tmp.write_text(json.dumps(build(Config()), indent=2, ensure_ascii=False))
    os.chmod(tmp, 0o600)
    tmp.replace(out)
    print(f"go2rtc: {out} ({len(build(Config())['streams'])} streams)", file=sys.stderr)


if __name__ == "__main__":
    main()
