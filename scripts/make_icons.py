"""Genera los íconos PNG de la app (sin dependencias): casa blanca con lente de cámara sobre azul.

Uso: python3 scripts/make_icons.py   (escribe app/public/icons/*.png)
"""
import struct
import zlib
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "app" / "public" / "icons"
BG1 = (47, 111, 232)    # azul
BG2 = (30, 64, 175)
WHITE = (255, 255, 255)
LENS = (15, 17, 21)


def inside(x, y, maskable):
    """Coordenadas normalizadas 0..1. Devuelve el color del punto o None (transparente)."""
    pad = 0.0 if maskable else 0.06
    r = 0.0 if maskable else 0.2       # esquinas redondeadas (las maskable las recorta el sistema)
    if not (pad <= x <= 1 - pad and pad <= y <= 1 - pad):
        return None
    # esquinas redondeadas
    cx = min(max(x, pad + r), 1 - pad - r)
    cy = min(max(y, pad + r), 1 - pad - r)
    if r and (x - cx) ** 2 + (y - cy) ** 2 > r * r:
        return None
    s = 0.62 if maskable else 0.72                 # tamaño del dibujo (zona segura en maskable)
    u = (x - 0.5) / s + 0.5
    v = (y - 0.5) / s + 0.5
    # techo (triángulo) y cuerpo de la casa
    roof = v >= 0.16 and v <= 0.47 and abs(u - 0.5) <= (v - 0.16) / 0.31 * 0.33
    body = 0.25 <= u <= 0.75 and 0.45 <= v <= 0.84
    # lente de la cámara dentro de la casa
    d = ((u - 0.5) ** 2 + (v - 0.62) ** 2) ** 0.5
    if d <= 0.075:
        return BG1
    if d <= 0.13 and (body or roof):
        return LENS
    if roof or body:
        return WHITE
    t = y
    return tuple(int(BG1[i] * (1 - t) + BG2[i] * t) for i in range(3))


def render(size, maskable=False, ss=3):
    rows = []
    for py in range(size):
        row = bytearray([0])
        for px in range(size):
            acc = [0, 0, 0, 0]
            for sy in range(ss):
                for sx in range(ss):
                    c = inside((px + (sx + 0.5) / ss) / size, (py + (sy + 0.5) / ss) / size, maskable)
                    if c:
                        acc[0] += c[0]; acc[1] += c[1]; acc[2] += c[2]; acc[3] += 255
            n = ss * ss
            a = acc[3] // n
            row += bytes([acc[0] // max(1, acc[3] // 255) if a else 0,
                          acc[1] // max(1, acc[3] // 255) if a else 0,
                          acc[2] // max(1, acc[3] // 255) if a else 0, a])
        rows.append(bytes(row))
    raw = zlib.compress(b"".join(rows), 9)

    def chunk(t, d):
        return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)

    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0))
            + chunk(b"IDAT", raw) + chunk(b"IEND", b""))


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    for name, size, mask in [("icon-192.png", 192, False), ("icon-512.png", 512, False),
                             ("maskable-512.png", 512, True), ("apple-touch-icon.png", 180, True),
                             ("favicon-32.png", 32, False)]:
        (OUT / name).write_bytes(render(size, mask))
        print(name)
