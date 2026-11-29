#!/usr/bin/env bash
# Publica Domo Home en el servidor de casa por ssh.
# Servicios: domo-go2rtc (video), domo-home (API) y domo-detector (YOLO, opcional).
# Configuración local (no se sube a git): deploy/deploy.env con
#   DOMO_HOST=servidor                 alias ssh del servidor
#   DOMO_DOMAIN=domo.tu-dominio.com     dominio con certificado (Let's Encrypt) que apunta al servidor
#   scripts/deploy.sh            compila el frontend y despliega todo
#   SKIP_BUILD=1 scripts/deploy.sh   despliega sin recompilar
# No toca /opt/domo_home/data (ubicaciones, visitantes, posición fijada) ni /opt/domo_home/.env (claves);
# sí trae una copia de las ubicaciones y la posición fijada a config/respaldo/ para versionarlas.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ -f deploy/deploy.env ]] && source deploy/deploy.env
HOST="${DOMO_HOST:-servidor}"
DOMAIN="${DOMO_DOMAIN:?Falta DOMO_DOMAIN (ponlo en deploy/deploy.env)}"

if [[ "${SKIP_BUILD:-}" != "1" ]]; then
  (cd app && npm run build)
fi

VERSION="$(date '+%Y-%m-%d %H:%M')"
COMMIT="$(git rev-parse --short HEAD 2>/dev/null || echo sin-git)"
echo "{\"version\": \"$VERSION\", \"commit\": \"$COMMIT\"}" > app/dist/version.json
# Versión única en el service worker: así cada navegador detecta la actualización y pide "Actualizar".
sed -i '' "s/__VERSION__/$(date '+%Y%m%d%H%M%S')-$COMMIT/" app/dist/sw.js

# Respaldo en el repo de lo que se editó desde la web (ubicaciones de cámaras y posición fijada de la Tapo).
mkdir -p config/respaldo
scp -q "$HOST":/opt/domo_home/data/placements.json config/respaldo/placements.json 2>/dev/null || true
scp -q "$HOST":/opt/domo_home/data/ptz.json config/respaldo/ptz.json 2>/dev/null || true

ssh "$HOST" 'sudo mkdir -p /opt/domo_home /var/www/domo_home && sudo chown casa:casa /opt/domo_home /var/www/domo_home'
rsync -az --delete app/dist/ "$HOST":/var/www/domo_home/
rsync -az --delete --exclude __pycache__ server/ "$HOST":/opt/domo_home/server/
rsync -az --delete --exclude __pycache__ detector/ "$HOST":/opt/domo_home/detector/
rsync -az config/ "$HOST":/opt/domo_home/config/
rsync -az --exclude deploy.env deploy/ "$HOST":/opt/domo_home/deploy/
sed "s/__DOMAIN__/$DOMAIN/g" deploy/nginx-domo-home.conf | ssh "$HOST" 'cat > /opt/domo_home/deploy/nginx-domo-home.generated.conf'

# Claves: solo la primera vez (después se editan en el servidor).
if ! ssh "$HOST" test -f /opt/domo_home/.env; then
  if [[ -f .env ]]; then
    scp -q .env "$HOST":/opt/domo_home/.env
    ssh "$HOST" chmod 600 /opt/domo_home/.env
  else
    echo "Aviso: falta .env (TAPO_USER, TAPO_PASS, DVR_PASS). Cópialo a /opt/domo_home/.env" >&2
  fi
fi

ssh "$HOST" DOMAIN="$DOMAIN" bash -s <<'REMOTE'
set -euo pipefail
cd /opt/domo_home
mkdir -p data
[[ -x .venv/bin/python ]] || python3 -m venv .venv
.venv/bin/pip install -q -r server/requirements.txt
sudo install -m 644 deploy/domo-home.service /etc/systemd/system/domo-home.service
sudo install -m 644 deploy/go2rtc.service /etc/systemd/system/domo-go2rtc.service
# Detector YOLO (opcional: solo si ya está su entorno; ver detector/requirements.txt).
if [[ -x .venv-detector/bin/python ]]; then
  sudo install -m 644 deploy/domo-detector.service /etc/systemd/system/domo-detector.service
  DETECTOR=domo-detector
else
  DETECTOR=
fi
sudo install -m 644 deploy/nginx-domo-home.generated.conf /etc/nginx/sites-available/domo-home
sudo ln -sf /etc/nginx/sites-available/domo-home /etc/nginx/sites-enabled/domo-home
sudo systemctl daemon-reload
sudo systemctl enable --now domo-home domo-go2rtc $DETECTOR >/dev/null 2>&1
sudo systemctl restart domo-go2rtc domo-home $DETECTOR
sudo nginx -t -q && sudo systemctl reload nginx
sleep 1.5
curl -fsS http://127.0.0.1:8091/api/health >/dev/null && echo "OK: https://$DOMAIN"
REMOTE
