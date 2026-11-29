#!/usr/bin/env bash
# Instala o actualiza el detector de Domo Home en esta Mac (Apple Silicon).
# Queda en ~/Library/Application Support/DomoDetector y arranca solo al iniciar sesión
# (LaunchAgent com.haroldsoftware.domo-detector). Solo responde al servidor de casa:
#   DOMO_SERVER_IP=192.168.x.x detector/install-mac.sh   (o en detector/mac.env, que no se sube a git)
#   detector/install-mac.sh          instala o actualiza worker.py y reinicia
# Usa el Python de python.org (/Library/Frameworks/...) que ya tiene torch + ultralytics.
set -euo pipefail
cd "$(dirname "$0")"
[[ -f mac.env ]] && source mac.env
SERVER_IP="${DOMO_SERVER_IP:?Falta DOMO_SERVER_IP (la IP del servidor de casa)}"
D="$HOME/Library/Application Support/DomoDetector"
PY="${PYTHON:-/Library/Frameworks/Python.framework/Versions/3.12/bin/python3}"
MODEL="${MODEL:-yolo26x}"
IMGSZ="${IMGSZ:-1920}"
LABEL=com.haroldsoftware.domo-detector
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"

mkdir -p "$D/models" "$D/logs" "$HOME/Library/LaunchAgents"
if [[ ! -x "$D/venv/bin/python" ]]; then
  "$PY" -m venv --system-site-packages "$D/venv"
fi
"$D/venv/bin/pip" install -q -r requirements.txt
cp worker.py "$D/worker.py"
for m in "$MODEL" "$MODEL-cls"; do
  if [[ ! -f "$D/models/$m.pt" ]]; then
    (cd "$D/models" && YOLO_CONFIG_DIR="$D/models" "$D/venv/bin/python" -c "from ultralytics import YOLO; YOLO('$m.pt')")
  fi
done

cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- Domo Home: detector YOLO en la GPU de la Mac (lo usa el servidor de casa para buscar personas y gatos). -->
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$D/venv/bin/python</string>
    <string>$D/worker.py</string>
    <string>--model</string><string>$D/models/$MODEL.pt</string>
    <string>--imgsz</string><string>$IMGSZ</string>
    <string>--embed-model</string><string>$D/models/$MODEL-cls.pt</string>
    <string>--name</string><string>mac</string>
    <string>--host</string><string>0.0.0.0</string>
    <string>--port</string><string>8093</string>
    <string>--allow</string><string>$SERVER_IP</string>
  </array>
  <key>WorkingDirectory</key><string>$D</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>YOLO_CONFIG_DIR</key><string>$D/models</string>
    <key>PYTHONUNBUFFERED</key><string>1</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>$D/logs/detector.log</string>
  <key>StandardErrorPath</key><string>$D/logs/detector.log</string>
</dict>
</plist>
EOF
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null && sleep 2 || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "Detector instalado. Log: $D/logs/detector.log · prueba: curl -s 127.0.0.1:8093/info"
