# Domo Home

**Las cámaras de tu casa en vivo, sobre un modelo 3D de la casa.** Auto-alojado en un servidor de la red local: sin nube, sin suscripciones, sin cuentas.

- 🏠 **Vista 3D**: la casa en 3D con cada cámara ubicada y su campo de visión; tocas una y se abre en vivo (puedes abrir varias). También hay una vista clásica en tarjetas.
- ⚡ **Video casi en tiempo real** con [go2rtc](https://github.com/AlexxIT/go2rtc): WebRTC (~0,1–0,3 s), con respaldo MSE/HLS según el dispositivo. Una sola conexión por cámara, compartida entre todos los que miran.
- 🔄 **Cámaras que giran** (ONVIF PTZ, p. ej. TP-Link Tapo C210): arrastrar la imagen, brújula con giros de 90°/180°, posición fijada y una "bola" tipo trackball en modo TV.
- 📺 **Modo Monitor / TV** (`/monitor`): mosaico a pantalla completa que aprovecha al máximo la pantalla, manejable con el control remoto del TV.
- 🔍 **Buscar personas o gatos** en todas las cámaras con **YOLO26** (Ultralytics): en un Mac con Apple Silicon (GPU) si está encendido, o en el servidor (CPU) si no. Historial con fotos y recuadros, re-análisis, **corrección a mano** (agregar, descartar, decir cuál gato o quién es) y **sugerencias** de identidad por parecido.
- 📍 **¿Dónde fue visto?** Cada detección se ubica en la casa por su punto de apoyo: con una **calibración de 4+ puntos** por cámara (foto ↔ plano, homografía) o, sin ella, de forma aproximada con la ubicación de la cámara en el 3D (y lo que giró, si es PTZ). Se ve como marcadores en el modelo 3D, con la habitación, y lo que dos cámaras ven en el mismo punto cuenta una sola vez.
- 🔒 **Código por cámara**: una cámara puede pedir código (cookie firmada, se revoca al cambiarlo). El video también queda protegido (nginx `auth_request`).
- 👥 **Visitantes** sin usuarios ni claves: quién entra (persona, dispositivo, IP, MAC).
- 🩺 **Salud**: reconexión automática del DVR, detección de imagen congelada y de "pantalla negra", estado del servidor (CPU, RAM, red, disco, temperatura).
- 📱 **PWA** instalable con actualización obligatoria.

> Pensado para una casa con un DVR XMEye por RTSP y cámaras Tapo, pero sirve cualquier cámara RTSP que entienda go2rtc.

## Cómo está hecho

```
 Cámaras (RTSP, H.264) ──► go2rtc (Go) ──── WebRTC / MSE / HLS ───► navegador / PWA
                            ▲  1 conexión por cámara                     │
                            │                                            │ /api
 nginx (HTTPS) ─────────────┴──► domo-home (Python, aiohttp) ◄──────────┘
                                  keeper · health · visitors · system · locks · search
                                        │ fotos
                                        ▼
                     detector YOLO (Mac con GPU  ──► o servidor con CPU)
```

| Parte | Carpeta | Qué hace |
|---|---|---|
| Frontend | `app/` | React 19 + React Three Fiber (3D), Vite, PWA |
| API | `server/` | aiohttp: cámaras, giro (ONVIF), salud, visitantes, códigos, búsquedas, ubicación (`locate.py`) |
| Video | go2rtc | Binario oficial; su configuración la genera `server/go2rtc_config.py` |
| Detector | `detector/` | `worker.py`: YOLO26 (detección) + YOLO26-cls (huellas), mismo programa en Mac y servidor |
| Despliegue | `deploy/`, `scripts/` | systemd, nginx, `deploy.sh` (rsync por ssh) |

## Ponerlo en marcha

1. **Cámaras**: copia `config/cameras.example.json` → `config/cameras.json` y pon las tuyas (las claves van en `.env` como `${VARIABLE}`).
2. **Detector** (opcional): copia `config/detector.example.json` → `config/detector.json` (detectores, personas de la casa, nombres de los gatos).
3. **Tu casa**: la app trae una casa de ejemplo (`app/src/modelo/data-ejemplo/`). Para usar la tuya, crea `app/src/modelo/data-local/` con los mismos tres archivos: Vite la usa automáticamente.
4. **Servidor** (Ubuntu): `ffmpeg`, `python3-venv`, nginx y un certificado (Let's Encrypt) para el dominio. Pon el binario de go2rtc en `/opt/domo_home/bin/go2rtc`.
5. **Desplegar**: crea `deploy/deploy.env` con `DOMO_HOST` (alias ssh) y `DOMO_DOMAIN`, y corre `scripts/deploy.sh`.
6. **Detector en un Mac** (opcional): `DOMO_SERVER_IP=<ip del servidor> detector/install-mac.sh`.

Desarrollo: `npm --prefix app install && npm --prefix app run dev` (puerto 5180) con `cd server && python app.py --port 8091`. Variables de Vite en `app/.env.local` (ver `app/vite.config.ts`).

### Códigos de cámara
```bash
python server/locks.py set <camara>    # pide el código; quien tenía el anterior debe escribir el nuevo
python server/locks.py clear <camara>  # deja de pedir código
python server/locks.py list
```

## Privacidad
Lo que identifica una casa real (plano, cámaras, IPs, dominio, personas) vive en archivos que **no se suben** (ver `.gitignore`); el repositorio trae ejemplos. Todo funciona dentro de la red local; el detector del Mac solo acepta pedidos del servidor.

## Licencia
MIT.
