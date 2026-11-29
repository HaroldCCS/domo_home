import type { Pared } from './tipos';

export function largo(p: Pared): number {
  return Math.hypot(p.fin[0] - p.inicio[0], p.fin[1] - p.inicio[1]);
}

export function areaBruta(p: Pared): number {
  const [ab0, ab1] = p.abajo ?? [0, 0];
  const [ar0, ar1] = p.arriba ?? [p.alto, p.alto];
  return (largo(p) * (ar0 - ab0 + (ar1 - ab1))) / 2;
}

export function areaVanos(p: Pared): number {
  return (p.vanos ?? []).reduce((suma, v) => suma + v.ancho * v.alto, 0);
}

/** Área a cotizar: la pared menos puertas y ventanas. */
export function areaNeta(p: Pared): number {
  return areaBruta(p) - areaVanos(p);
}

/** Dirección unitaria de la pared en planta, de inicio a fin. */
export function direccion(p: Pared): [number, number] {
  const l = largo(p);
  return [(p.fin[0] - p.inicio[0]) / l, (p.fin[1] - p.inicio[1]) / l];
}

/**
 * Normal de la cara interior, en planta. Con las paredes recorridas en sentido
 * horario visto desde arriba (norte arriba), apunta hacia dentro de la casa.
 */
export function normalInterior(p: Pared): [number, number] {
  const [dx, dz] = direccion(p);
  return [-dz, dx];
}

/** Rotación en Y que alinea el eje X local con la pared y el Z local con la normal interior. */
export function rotacionY(p: Pared): number {
  const [dx, dz] = direccion(p);
  return Math.atan2(-dz, dx);
}

/** Centro de la cara interior, en 3D. */
export function centro(p: Pared): [number, number, number] {
  return [(p.inicio[0] + p.fin[0]) / 2, (p.base ?? 0) + p.alto / 2, (p.inicio[1] + p.fin[1]) / 2];
}

export interface Limites {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  alto: number;
}

export function limites(paredes: Pared[]): Limites {
  const xs = paredes.flatMap((p) => [p.inicio[0], p.fin[0]]);
  const zs = paredes.flatMap((p) => [p.inicio[1], p.fin[1]]);
  return {
    minX: Math.min(...xs),
    maxX: Math.max(...xs),
    minZ: Math.min(...zs),
    maxZ: Math.max(...zs),
    alto: Math.max(...paredes.map((p) => (p.base ?? 0) + p.alto)),
  };
}
