import type { Casa, Pared, Piso, PuntoPlanta, Vano } from '../lib/tipos';
import { ALTO, ALTO_PISO1, ALTO_PISO2, ALTO_PUERTA, ESPESOR, NIVEL_PISO2, PLACA, TERRENO } from './medidas';

/**
 * CASA DE EJEMPLO: dos pisos, 8 × 12 m, sala y cocina abajo, dos cuartos arriba.
 *
 * Para usar tu casa, crea `app/src/modelo/data-local/` con los mismos tres archivos
 * (`casa.ts`, `fachada.ts`, `medidas.ts`): Vite la usa en vez de esta si existe
 * (alias `@casa` en vite.config.ts) y no se sube a git.
 *
 * Coordenadas: x de 0 a 8 de izquierda a derecha vista desde la calle; z de 0 (fondo) a
 * 12 (calle); y hacia arriba. Cada pared es una CARA: se dan sus dos extremos y un punto
 * del lado de adentro, y la función ordena los extremos para que la normal apunte allí.
 */

const { ancho: W, fondo: F } = TERRENO;

function cara(
  id: string,
  nombre: string,
  a: PuntoPlanta,
  b: PuntoPlanta,
  dentro: PuntoPlanta,
  piso: Piso,
  ambiente: string,
  vanos: Omit<Vano, 'id'>[] = [],
): Pared {
  let [inicio, fin] = [a, b];
  const n = [-(fin[1] - inicio[1]), fin[0] - inicio[0]];
  if ((dentro[0] - inicio[0]) * n[0] + (dentro[1] - inicio[1]) * n[1] < 0) [inicio, fin] = [fin, inicio];
  return {
    id,
    nombre,
    inicio,
    fin,
    alto: piso === 2 ? ALTO_PISO2 : ALTO_PISO1,
    base: piso === 2 ? NIVEL_PISO2 : 0,
    estado: 'acabado',
    exterior: 'pintura',
    cierraEsquinas: true,
    piso,
    ambiente,
    vanos: vanos.map((v, i) => ({ ...v, id: `${id}-${i === 0 ? 'ventana' : `vano${i}`}` })),
  };
}

const puerta = (desde: number, nombre = 'Puerta'): Omit<Vano, 'id'> => ({ nombre, tipo: 'puerta', desde, ancho: 0.9, alto: ALTO_PUERTA, antepecho: 0 });
const ventana = (desde: number, ancho = 1.5): Omit<Vano, 'id'> => ({ nombre: 'Ventana', tipo: 'ventana', desde, ancho, alto: 1.2, antepecho: 1.0 });

const paredes: Pared[] = [
  // ---- 1.er piso: sala (calle) y cocina (fondo)
  cara('p1-fachada', 'Fachada del 1.er piso', [W, F], [0, F], [W / 2, F - 1], 1, 'Sala', [ventana(1.2, 2), puerta(5.5, 'Entrada')]),
  cara('p1-izq', 'Pared izquierda', [0, 0], [0, F], [1, F / 2], 1, 'Sala'),
  cara('p1-der', 'Pared derecha', [W, 0], [W, F], [W - 1, F / 2], 1, 'Sala'),
  cara('p1-fondo', 'Pared del fondo', [0, 0], [W, 0], [W / 2, 1], 1, 'Cocina', [ventana(3)]),
  cara('p1-div-sala', 'Sala / cocina', [0, 6], [W, 6], [W / 2, 7], 1, 'Sala', [puerta(3.5)]),
  cara('p1-div-cocina', 'Cocina / sala', [0, 6], [W, 6], [W / 2, 5], 1, 'Cocina', [puerta(3.6)]),
  // ---- 2.º piso: dos cuartos (izquierda y derecha)
  cara('p2-fachada', 'Fachada del 2.º piso', [W, F], [0, F], [W / 2, F - 1], 2, 'Cuarto 1', [ventana(1), ventana(5.5)]),
  cara('p2-izq', 'Pared izquierda', [0, 0], [0, F], [1, F / 2], 2, 'Cuarto 1'),
  cara('p2-der', 'Pared derecha', [W, 0], [W, F], [W - 1, F / 2], 2, 'Cuarto 2'),
  cara('p2-fondo', 'Pared del fondo', [0, 0], [W, 0], [W / 2, 1], 2, 'Cuarto 2', [ventana(3)]),
  cara('p2-div-1', 'Cuarto 1 / cuarto 2', [4, 0], [4, F], [3, F / 2], 2, 'Cuarto 1', [puerta(1)]),
  cara('p2-div-2', 'Cuarto 2 / cuarto 1', [4, 0], [4, F], [5, F / 2], 2, 'Cuarto 2', [puerta(10.1)]),
];

export const CASA: Casa = {
  nombre: 'Casa de ejemplo · 8 × 12 m',
  terreno: TERRENO,
  espesorMuro: ESPESOR,
  bloque: 'Bloque de 10 cm',
  alto: ALTO,
  nivelPiso2: NIVEL_PISO2,
  placa: PLACA,
  paredes,
  placas: [[-ESPESOR, -ESPESOR, W + ESPESOR, F + ESPESOR]],
  barandas: [],
  escaleras: [],
};
