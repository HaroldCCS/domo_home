/** Fachada de la CASA DE EJEMPLO (ver casa.ts). */
import { ALTO, NIVEL_PISO2 } from './medidas';

export const FACHADA = {
  pared: 'p1-fachada',
  enchape: { zocalo: 0.6, franja: 0.3, hasta: NIVEL_PISO2 + 0.1 },
  aviso: { sobreVano: 'p1-fachada-ventana', alto: 0.3 },
  marquesina: { altura: NIVEL_PISO2 + 0.1, vuelo: 0.8, caida: 0.2, faldon: 0.2 },
  pilastras: [
    { izquierda: 0.1, ancho: 0.3 },
    { izquierda: 3.85, ancho: 0.3 },
    { izquierda: 7.6, ancho: 0.3 },
  ],
  pilastraFondo: 0.12,
  pilastraHasta: ALTO - 0.5,
  alero: { altura: ALTO - 0.1, vuelo: 0.5, faldon: 0.3 },
  techo: { espesor: 0.12, tanques: [{ x: 6.5, z: 10.5 }], antena: { x: 7, z: 10, alto: 1.5 } },
};
