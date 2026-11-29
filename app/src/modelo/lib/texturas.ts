import * as THREE from 'three';
import type { EstadoId } from './tipos';

/**
 * Texturas generadas en código (sin imágenes externas). Las UV de los muros están
 * en metros, así que `repeat` = cuántas veces se repite la textura por metro.
 */

export interface Acabado {
  map: THREE.Texture;
  bumpMap?: THREE.Texture;
  bumpScale: number;
  roughness: number;
}

function aleatorio(semilla: number) {
  let a = semilla;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function lienzo(ancho: number, alto = ancho) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(2, Math.round(ancho));
  canvas.height = Math.max(2, Math.round(alto));
  const ctx = canvas.getContext('2d')!;
  return { canvas, ctx, w: canvas.width, h: canvas.height };
}

function ruido(ctx: CanvasRenderingContext2D, w: number, h: number, intensidad: number, rnd: () => number) {
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const n = (rnd() - 0.5) * intensidad;
    d[i] += n;
    d[i + 1] += n;
    d[i + 2] += n;
  }
  ctx.putImageData(img, 0, 0);
}

/** Manchas suaves repetibles (se dibujan también desplazadas para que la textura empate). */
function manchas(ctx: CanvasRenderingContext2D, px: number, n: number, rnd: () => number, alfa: number) {
  for (let i = 0; i < n; i++) {
    const x = rnd() * px;
    const y = rnd() * px;
    const r = px * (0.03 + rnd() * 0.14);
    const color = rnd() > 0.5 ? `rgba(255,255,255,${alfa})` : `rgba(0,0,0,${alfa})`;
    for (const ox of [-px, 0, px]) {
      for (const oy of [-px, 0, px]) {
        const g = ctx.createRadialGradient(x + ox, y + oy, 0, x + ox, y + oy, r);
        g.addColorStop(0, color);
        g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = g;
        ctx.fillRect(x + ox - r, y + oy - r, r * 2, r * 2);
      }
    }
  }
}

function aTextura(canvas: HTMLCanvasElement, metrosPorTextura: number, color: boolean) {
  const t = new THREE.CanvasTexture(canvas);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(1 / metrosPorTextura, 1 / metrosPorTextura);
  t.anisotropy = 8;
  if (color) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/**
 * Bloque de arcilla de 30 × 20 cm (cara vista) con estrías horizontales, en trabado
 * a media pieza. 1 textura = 1,20 × 1,20 m: 4 bloques × 6 hiladas.
 */
function bloque(): Acabado {
  const px = 1024;
  const pxPorMetro = px / 1.2;
  const columnas = 4;
  const filas = 6;
  const ancho = px / columnas;
  const alto = px / filas;
  const junta = Math.round(0.01 * pxPorMetro);
  const rnd = aleatorio(11);

  const color = lienzo(px);
  const relieve = lienzo(px);
  color.ctx.fillStyle = '#a99e91';
  color.ctx.fillRect(0, 0, px, px);
  relieve.ctx.fillStyle = '#000';
  relieve.ctx.fillRect(0, 0, px, px);

  for (let f = 0; f < filas; f++) {
    const desfase = (f % 2) * (ancho / 2);
    const tonos = Array.from({ length: columnas }, () => {
      const h = 22 + rnd() * 7;
      const s = 62 + rnd() * 12;
      const l = 49 + rnd() * 8;
      return `hsl(${h} ${s}% ${l}%)`;
    });
    for (let c = -1; c <= columnas; c++) {
      const tono = tonos[((c % columnas) + columnas) % columnas];
      const x = c * ancho + desfase + junta / 2;
      const y = f * alto + junta / 2;
      const w = ancho - junta;
      const h = alto - junta;
      color.ctx.fillStyle = tono;
      color.ctx.fillRect(x, y, w, h);
      relieve.ctx.fillStyle = '#fff';
      relieve.ctx.fillRect(x, y, w, h);

      // Tres franjas de estrías finas, separadas por dos ranuras más hondas.
      const franja = h / 3;
      for (let b = 0; b < 3; b++) {
        const by = y + b * franja;
        for (let ry = by + 4; ry < by + franja - 3; ry += 6) {
          color.ctx.fillStyle = 'rgba(70,25,0,0.13)';
          color.ctx.fillRect(x, ry, w, 2);
          color.ctx.fillStyle = 'rgba(255,230,200,0.10)';
          color.ctx.fillRect(x, ry + 2, w, 1);
          relieve.ctx.fillStyle = '#bdbdbd';
          relieve.ctx.fillRect(x, ry, w, 2);
        }
        if (b > 0) {
          color.ctx.fillStyle = 'rgba(70,25,0,0.32)';
          color.ctx.fillRect(x, by - 2, w, 4);
          relieve.ctx.fillStyle = '#555';
          relieve.ctx.fillRect(x, by - 2, w, 4);
        }
      }
    }
  }
  ruido(color.ctx, px, px, 22, rnd);

  return {
    map: aTextura(color.canvas, 1.2, true),
    bumpMap: aTextura(relieve.canvas, 1.2, false),
    bumpScale: 1.6,
    roughness: 0.95,
  };
}

/** Pañete: mortero gris con manchas de llana. 1 textura = 2 m × 2 m. */
function panete(): Acabado {
  const px = 512;
  const rnd = aleatorio(21);
  const { canvas, ctx } = lienzo(px);
  ctx.fillStyle = '#a9a49b';
  ctx.fillRect(0, 0, px, px);
  manchas(ctx, px, 90, rnd, 0.07);
  ruido(ctx, px, px, 30, rnd);
  return {
    map: aTextura(canvas, 2, true),
    bumpMap: aTextura(canvas, 2, false),
    bumpScale: 0.6,
    roughness: 0.92,
  };
}

/** Estuco y pintura: superficie lisa color hueso. 1 textura = 2 m × 2 m. */
function acabado(): Acabado {
  const px = 256;
  const rnd = aleatorio(3);
  const { canvas, ctx } = lienzo(px);
  ctx.fillStyle = '#efebe3';
  ctx.fillRect(0, 0, px, px);
  manchas(ctx, px, 20, rnd, 0.015);
  ruido(ctx, px, px, 5, rnd);
  return { map: aTextura(canvas, 2, true), bumpScale: 0, roughness: 0.8 };
}

const cacheAcabados = new Map<EstadoId, Acabado>();
const fabricas: Record<EstadoId, () => Acabado> = { ladrillo: bloque, panete, acabado };

export function acabadoPara(estado: EstadoId): Acabado {
  let a = cacheAcabados.get(estado);
  if (!a) {
    a = fabricas[estado]();
    cacheAcabados.set(estado, a);
  }
  return a;
}

/* ---------------------------------------------------------------------------
 * Fachada
 * ------------------------------------------------------------------------- */

const cache = new Map<string, THREE.Texture>();
function cacheada(clave: string, crear: () => THREE.Texture) {
  let t = cache.get(clave);
  if (!t) {
    t = crear();
    cache.set(clave, t);
  }
  return t;
}

/**
 * Enchape del primer piso: zócalo de baldosa negra, franja blanca y baldosa oscura
 * ondulada hasta la marquesina. 1 textura = 1 m de ancho × `alto` m (no se repite en vertical).
 */
export function texturaEnchape(alto: number, zocalo: number, franja: number) {
  return cacheada(`enchape-${alto}-${zocalo}-${franja}`, () => {
    const ppm = 256;
    const { canvas, ctx, w, h } = lienzo(ppm, alto * ppm);
    const rnd = aleatorio(5);
    const y = (m: number) => h - m * ppm;
    const baldosa = 0.25 * ppm;

    // Baldosa oscura ondulada (parte alta).
    ctx.fillStyle = '#19191b';
    ctx.fillRect(0, 0, w, y(zocalo + franja));
    ctx.lineWidth = 2.5;
    for (let x0 = 0; x0 < w; x0 += 12) {
      ctx.strokeStyle = `rgba(150,150,165,${0.18 + rnd() * 0.22})`;
      ctx.beginPath();
      for (let yy = 0; yy <= y(zocalo + franja); yy += 4) {
        const x = x0 + 4 * Math.sin(yy / 11 + (x0 / baldosa) * Math.PI);
        if (yy === 0) ctx.moveTo(x, yy);
        else ctx.lineTo(x, yy);
      }
      ctx.stroke();
    }
    // Franja blanca.
    ctx.fillStyle = '#ecebe7';
    ctx.fillRect(0, y(zocalo + franja), w, franja * ppm);
    // Zócalo de baldosa negra brillante.
    ctx.fillStyle = '#121214';
    ctx.fillRect(0, y(zocalo), w, zocalo * ppm);
    for (let x = 0; x < w; x += baldosa) {
      for (let yy = y(zocalo); yy < h; yy += baldosa) {
        const g = ctx.createLinearGradient(x, yy, x + baldosa, yy + baldosa);
        g.addColorStop(0, 'rgba(255,255,255,0.10)');
        g.addColorStop(0.5, 'rgba(255,255,255,0)');
        ctx.fillStyle = g;
        ctx.fillRect(x, yy, baldosa, baldosa);
      }
    }
    // Juntas.
    ctx.lineWidth = 2;
    for (let x = 0; x <= w; x += baldosa) {
      ctx.strokeStyle = 'rgba(90,90,95,0.8)';
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(90,90,95,0.8)';
    for (let m = zocalo; m >= 0; m -= 0.25) {
      ctx.beginPath();
      ctx.moveTo(0, y(m));
      ctx.lineTo(w, y(m));
      ctx.stroke();
    }
    for (let m = zocalo + franja; m <= alto; m += 0.25) {
      ctx.beginPath();
      ctx.moveTo(0, y(m));
      ctx.lineTo(w, y(m));
      ctx.stroke();
    }
    ruido(ctx, w, h, 6, rnd);

    const t = new THREE.CanvasTexture(canvas);
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.ClampToEdgeWrapping;
    t.repeat.set(1, 1 / alto);
    t.anisotropy = 8;
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  });
}

function trazo(ctx: CanvasRenderingContext2D, puntos: [number, number][]) {
  ctx.beginPath();
  puntos.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  ctx.stroke();
}

function texturaReja(canvas: HTMLCanvasElement) {
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

/** Reja ornamental de las ventanas del segundo piso: óvalos a los lados, barrotes y adorno al centro. */
export function texturaRejaVentana(ancho: number, alto: number) {
  return cacheada(`reja-ventana-${ancho}-${alto}`, () => {
    const ppm = 240;
    const { canvas, ctx, w, h } = lienzo(ancho * ppm, alto * ppm);
    ctx.strokeStyle = '#2d221d';
    ctx.lineCap = 'round';

    ctx.lineWidth = 12;
    ctx.strokeRect(6, 6, w - 12, h - 12);

    // Franja inferior de cuadritos.
    const yBanda = h * 0.76;
    ctx.lineWidth = 8;
    trazo(ctx, [[0, yBanda], [w, yBanda]]);
    const cuadros = Math.max(4, Math.round(ancho / 0.2));
    ctx.lineWidth = 6;
    for (let i = 1; i < cuadros; i++) trazo(ctx, [[(i * w) / cuadros, yBanda], [(i * w) / cuadros, h]]);

    // Tres cuerpos: lados angostos y centro.
    const lado = w * 0.2;
    ctx.lineWidth = 8;
    trazo(ctx, [[lado, 0], [lado, yBanda]]);
    trazo(ctx, [[w - lado, 0], [w - lado, yBanda]]);

    const cy = yBanda / 2;
    for (const cx of [lado / 2, w - lado / 2]) {
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.ellipse(cx, cy, lado * 0.34, yBanda * 0.4, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.lineWidth = 4;
      for (let k = 0; k < 4; k++) {
        ctx.beginPath();
        ctx.ellipse(cx, cy, lado * 0.17, yBanda * 0.05, (k * Math.PI) / 4, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.fillStyle = '#c9a54b';
      ctx.beginPath();
      ctx.arc(cx, cy, 6, 0, Math.PI * 2);
      ctx.fill();
    }

    // Barrotes del centro.
    const x0 = lado;
    const x1 = w - lado;
    const barrotes = Math.max(5, Math.round((ancho * 0.6) / 0.11));
    ctx.lineWidth = 5;
    for (let i = 1; i < barrotes; i++) {
      const x = x0 + (i * (x1 - x0)) / barrotes;
      trazo(ctx, [[x, 0], [x, yBanda]]);
    }

    // Adorno central: rombo con volutas.
    const cx = w / 2;
    const s = Math.min((x1 - x0) * 0.16, yBanda * 0.34);
    ctx.fillStyle = 'rgba(0,0,0,0)';
    ctx.lineWidth = 7;
    trazo(ctx, [[cx, cy - s], [cx + s * 0.7, cy], [cx, cy + s], [cx - s * 0.7, cy], [cx, cy - s]]);
    ctx.lineWidth = 5;
    for (const lado2 of [-1, 1]) {
      ctx.beginPath();
      ctx.arc(cx + lado2 * s * 1.05, cy - s * 0.35, s * 0.32, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx + lado2 * s * 1.05, cy + s * 0.35, s * 0.32, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.fillStyle = '#c9a54b';
    ctx.beginPath();
    ctx.arc(cx, cy, 7, 0, Math.PI * 2);
    ctx.fill();

    return texturaReja(canvas);
  });
}

/** Reja blanca del local: dos hojas con barrotes y rectángulos. */
export function texturaRejaLocal(ancho: number, alto: number) {
  return cacheada(`reja-local-${ancho}-${alto}`, () => {
    const ppm = 200;
    const { canvas, ctx, w, h } = lienzo(ancho * ppm, alto * ppm);
    ctx.strokeStyle = '#f1f1ef';
    ctx.lineCap = 'square';

    ctx.lineWidth = 14;
    ctx.strokeRect(7, 7, w - 14, h - 14);
    ctx.lineWidth = 10;
    trazo(ctx, [[w / 2, 0], [w / 2, h]]);

    const rieles = [0.16, 0.43, 0.7, 0.86];
    ctx.lineWidth = 8;
    for (const r of rieles) trazo(ctx, [[0, h * r], [w, h * r]]);

    const paso = 0.14 * ppm;
    ctx.lineWidth = 5;
    for (let x = paso; x < w; x += paso) trazo(ctx, [[x, 0], [x, h]]);

    // Rectángulos interiores en celdas alternas.
    ctx.lineWidth = 4;
    let i = 0;
    for (let x = 0; x + paso <= w; x += paso, i++) {
      for (let r = 0; r < rieles.length - 1; r++) {
        if ((i + r) % 2) continue;
        const y0 = h * rieles[r];
        const y1 = h * rieles[r + 1];
        ctx.strokeRect(x + paso * 0.25, y0 + (y1 - y0) * 0.2, paso * 0.5, (y1 - y0) * 0.6);
      }
    }
    return texturaReja(canvas);
  });
}

/** Portón metálico gris con nervaduras verticales y dos hojas. */
export function texturaPorton(ancho: number, alto: number) {
  return cacheada(`porton-${ancho}-${alto}`, () => {
    const ppm = 200;
    const { canvas, ctx, w, h } = lienzo(ancho * ppm, alto * ppm);
    const rnd = aleatorio(9);
    ctx.fillStyle = '#a7abae';
    ctx.fillRect(0, 0, w, h);
    const paso = 0.075 * ppm;
    for (let x = 0; x < w; x += paso) {
      ctx.fillStyle = 'rgba(0,0,0,0.18)';
      ctx.fillRect(x, 0, 3, h);
      ctx.fillStyle = 'rgba(255,255,255,0.35)';
      ctx.fillRect(x + 3, 0, 3, h);
    }
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.fillRect(w / 2 - 2, 0, 4, h);
    ctx.fillStyle = 'rgba(0,0,0,0.25)';
    ctx.fillRect(0, 0, w, 10);
    ctx.fillRect(0, h - 10, w, 10);
    ctx.fillRect(0, h * 0.5 - 4, w, 8);
    ruido(ctx, w, h, 8, rnd);
    const t = new THREE.CanvasTexture(canvas);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 8;
    return t;
  });
}
