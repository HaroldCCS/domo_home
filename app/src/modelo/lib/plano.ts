import { CASA } from '@casa/casa';
import type { Pared } from './tipos';
import { largo, normalInterior } from './geometria';

/**
 * Plano de la casa para la fase 4 (ubicar en la casa lo que ven las cámaras): paredes de un
 * piso, en qué habitación cae un punto y la homografía foto → plano (igual a la del servidor,
 * server/locate.py, para la vista previa en vivo al calibrar).
 */

export type Punto = [number, number];

export function paredesDelPiso(piso: 1 | 2): Pared[] {
  return CASA.paredes.filter((p) => p.piso === piso || p.piso === 'doble');
}

export function nivel(piso: number) {
  return piso === 2 ? CASA.nivelPiso2 : 0;
}

/**
 * Habitación de un punto: la cara de pared más cercana que lo tenga "por dentro" (del lado
 * de su normal interior) y a lo largo de ella. Cada cara sabe a qué ambiente da.
 */
export function habitacion(x: number, z: number, piso: number): string | null {
  let best: { d: number; ambiente: string } | null = null;
  for (const p of paredesDelPiso(piso === 2 ? 2 : 1)) {
    const L = largo(p);
    if (L < 0.3) continue;
    const [dx, dz] = [(p.fin[0] - p.inicio[0]) / L, (p.fin[1] - p.inicio[1]) / L];
    const [nx, nz] = normalInterior(p);
    const rx = x - p.inicio[0];
    const rz = z - p.inicio[1];
    const along = rx * dx + rz * dz;
    const d = rx * nx + rz * nz; // distancia hacia dentro
    if (d <= 0 || along < -0.2 || along > L + 0.2) continue;
    if (!best || d < best.d) best = { d, ambiente: p.ambiente };
  }
  return best?.ambiente ?? null;
}

/** Ambientes del piso con un punto de referencia para escribir su nombre en el plano. */
export function etiquetas(piso: 1 | 2): { nombre: string; x: number; z: number }[] {
  const grupos = new Map<string, Punto[]>();
  for (const p of paredesDelPiso(piso)) {
    const [nx, nz] = normalInterior(p);
    const m: Punto = [(p.inicio[0] + p.fin[0]) / 2 + nx * 0.6, (p.inicio[1] + p.fin[1]) / 2 + nz * 0.6];
    grupos.set(p.ambiente, [...(grupos.get(p.ambiente) ?? []), m]);
  }
  return [...grupos].map(([nombre, ps]) => ({
    nombre,
    x: ps.reduce((s, q) => s + q[0], 0) / ps.length,
    z: ps.reduce((s, q) => s + q[1], 0) / ps.length,
  }));
}

// ---------------------------------------------------------------- homografía (vista previa)

function resolver(a: number[][], b: number[]) {
  const n = b.length;
  const m = a.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r][c]) > Math.abs(m[piv][c])) piv = r;
    if (Math.abs(m[piv][c]) < 1e-12) return null;
    [m[c], m[piv]] = [m[piv], m[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = m[r][c] / m[c][c];
      for (let k = c; k <= n; k++) m[r][k] -= f * m[c][k];
    }
  }
  return m.map((r, i) => r[n] / r[i]);
}

/** H que lleva (u, v) de la foto a (x, z) del plano (≥ 4 pares, mínimos cuadrados). */
export function homografia(pares: { img: Punto; plan: Punto }[]): number[] | null {
  if (pares.length < 4) return null;
  const filas: number[][] = [];
  const der: number[] = [];
  for (const { img: [u, v], plan: [x, z] } of pares) {
    filas.push([u, v, 1, 0, 0, 0, -u * x, -v * x]);
    der.push(x);
    filas.push([0, 0, 0, u, v, 1, -u * z, -v * z]);
    der.push(z);
  }
  const ata = Array.from({ length: 8 }, (_, i) => Array.from({ length: 8 }, (_, j) => filas.reduce((s, r) => s + r[i] * r[j], 0)));
  const atb = Array.from({ length: 8 }, (_, i) => filas.reduce((s, r, k) => s + r[i] * der[k], 0));
  const h = resolver(ata, atb);
  return h ? [...h, 1] : null;
}

export function aplicar(h: number[], u: number, v: number): Punto | null {
  const w = h[6] * u + h[7] * v + h[8];
  if (Math.abs(w) < 1e-9) return null;
  return [(h[0] * u + h[1] * v + h[2]) / w, (h[3] * u + h[4] * v + h[5]) / w];
}

/** ¿El punto cae dentro del terreno (con un margen)? Fuera = ubicación no creíble. */
export function dentroDelTerreno(x: number, z: number, margen = 0.8) {
  return x >= -margen && z >= -margen && x <= CASA.terreno.ancho + margen && z <= CASA.terreno.fondo + margen;
}
