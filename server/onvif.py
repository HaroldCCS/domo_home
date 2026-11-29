"""Cliente ONVIF mínimo para girar la Tapo C210 (PTZ).

Portado de `experimentos/cat_detector/ptz.py` (clase OnvifPTZ), sin dependencias:
usa urllib en lugar de requests. ONVIF usa la misma cuenta que el RTSP
("Cuenta de la cámara" de la app Tapo) y escucha en el puerto 2020.

Calibración medida en la C210 v3 (ver README de cat_detector):
- una unidad de RelativeMove en x corre la imagen 1,90 anchos; x positivo gira a la izquierda.
- una unidad en y la corre 0,78 altos; y positivo inclina hacia arriba.
"""

import base64
import datetime
import hashlib
import os
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
from xml.sax.saxutils import escape

_REL_SPACE = "http://www.onvif.org/ver10/tptz/PanTiltSpaces/TranslationGenericSpace"
_ABS_SPACE = "http://www.onvif.org/ver10/tptz/PanTiltSpaces/PositionGenericSpace"
_WSSE = "http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd"
_WSU = "http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd"
_DIGEST = "http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordDigest"
_B64 = "http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-soap-message-security-1.0#Base64Binary"


class PTZError(Exception):
    pass


def _local(tag):
    return tag.rsplit("}", 1)[-1]


def _clamp(v, lo=-1.0, hi=1.0):
    return max(lo, min(hi, v))


class OnvifPTZ:
    def __init__(self, host, port, user, password, timeout=5):
        self.url = f"http://{host}:{port}/onvif/service"
        self.user = user
        self.password = password
        self.timeout = timeout
        self.profile = None

    def _ensure_profile(self):
        if self.profile:
            return
        root = self._call("<trt:GetProfiles/>")
        for el in root.iter():
            if _local(el.tag) == "Profiles" and el.get("token"):
                self.profile = el.get("token")
                return
        raise PTZError("la cámara no devolvió perfiles ONVIF")

    def position(self):
        self._ensure_profile()
        root = self._call(
            f"<tptz:GetStatus><tptz:ProfileToken>{self.profile}</tptz:ProfileToken></tptz:GetStatus>"
        )
        for el in root.iter():
            if _local(el.tag) == "PanTilt" and "x" in el.attrib:
                return float(el.get("x")), float(el.get("y"))
        raise PTZError("la cámara no devolvió su posición")

    def move_relative(self, dx, dy):
        self._ensure_profile()
        self._call(
            f"<tptz:RelativeMove><tptz:ProfileToken>{self.profile}</tptz:ProfileToken>"
            f'<tptz:Translation><tt:PanTilt x="{_clamp(dx):.4f}" y="{_clamp(dy):.4f}" space="{_REL_SPACE}"/>'
            f"</tptz:Translation></tptz:RelativeMove>"
        )

    def move_absolute(self, x, y):
        self._ensure_profile()
        self._call(
            f"<tptz:AbsoluteMove><tptz:ProfileToken>{self.profile}</tptz:ProfileToken>"
            f'<tptz:Position><tt:PanTilt x="{_clamp(x):.6f}" y="{_clamp(y):.6f}" space="{_ABS_SPACE}"/>'
            f"</tptz:Position></tptz:AbsoluteMove>"
        )

    def _call(self, body):
        nonce = os.urandom(16)
        created = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")
        digest = hashlib.sha1(nonce + created.encode() + self.password.encode()).digest()
        envelope = (
            '<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope"'
            ' xmlns:trt="http://www.onvif.org/ver10/media/wsdl"'
            ' xmlns:tptz="http://www.onvif.org/ver20/ptz/wsdl"'
            ' xmlns:tt="http://www.onvif.org/ver10/schema">'
            f'<s:Header><Security s:mustUnderstand="1" xmlns="{_WSSE}"><UsernameToken>'
            f"<Username>{escape(self.user)}</Username>"
            f'<Password Type="{_DIGEST}">{base64.b64encode(digest).decode()}</Password>'
            f'<Nonce EncodingType="{_B64}">{base64.b64encode(nonce).decode()}</Nonce>'
            f'<Created xmlns="{_WSU}">{created}</Created>'
            f"</UsernameToken></Security></s:Header><s:Body>{body}</s:Body></s:Envelope>"
        )
        req = urllib.request.Request(
            self.url,
            data=envelope.encode(),
            headers={"Content-Type": "application/soap+xml; charset=utf-8"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as r:
                status, content = r.status, r.read()
        except urllib.error.HTTPError as e:
            status, content = e.code, e.read()
        except (urllib.error.URLError, OSError) as e:
            raise PTZError(f"sin conexión ONVIF ({e.__class__.__name__})") from None
        try:
            root = ET.fromstring(content)
        except ET.ParseError:
            raise PTZError(f"respuesta ONVIF inválida (HTTP {status})") from None
        if status != 200:
            reason = next(
                (el.text for el in root.iter() if _local(el.tag) == "Text" and el.text),
                f"HTTP {status}",
            )
            raise PTZError(reason)
        return root
