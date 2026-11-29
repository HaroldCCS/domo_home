/** Fase en la que está la cara interior de una pared. */
export type EstadoId = 'ladrillo' | 'panete' | 'acabado';

/** Punto en planta, en metros: [x, z]. x crece hacia la derecha (vista desde la calle), z hacia la calle. */
export type PuntoPlanta = [number, number];

/** Hueco en una pared. Se descuenta del área. */
export interface Vano {
  id: string;
  nombre: string;
  /** Cómo se dibuja: ventana con reja, local con reja, portón de garaje o puerta simple. */
  tipo: 'ventana' | 'local' | 'garaje' | 'puerta';
  /** Distancia en metros desde el inicio de la pared hasta el borde del vano. */
  desde: number;
  ancho: number;
  alto: number;
  /** Altura desde el piso hasta el borde inferior (0 en puertas). */
  antepecho: number;
}

/** Acabado de la cara exterior (solo visual). */
export type Exterior = 'ladrillo' | 'pintura';

export interface Pared {
  id: string;
  nombre: string;
  /** Extremos de la cara interior, en planta. */
  inicio: PuntoPlanta;
  fin: PuntoPlanta;
  alto: number;
  estado: EstadoId;
  exterior: Exterior;
  /** Si el muro se prolonga un espesor en cada extremo para cerrar las esquinas. */
  cierraEsquinas?: boolean;
  /** Prolongación solo visual en [inicio, fin] (no cuenta en el área). Para cerrar esquinas de tabiques. */
  extiende?: [number, number];
  vanos?: Vano[];
  /** Altura de la base de la cara sobre el piso del 1.er piso (0 si arranca abajo). */
  base?: number;
  /**
   * Cara no rectangular (p. ej. el triángulo bajo una escalera): alto del borde de abajo y del
   * borde de arriba en [inicio, fin], medidos desde `base`. Por defecto [0, 0] y [alto, alto].
   */
  abajo?: [number, number];
  arriba?: [number, number];
  /** Espesor del muro detrás de esta cara. Por defecto el del bloque completo. */
  espesor?: number;
  /** Piso al que pertenece. "doble" = pared de doble altura (patio, escaleras). */
  piso: Piso;
  /** Cuarto o espacio al que da la cara (para agrupar en el panel). */
  ambiente: string;
}

export type Piso = 1 | 2 | 'doble';

/** Rectángulo en planta [x0, z0, x1, z1]. */
export type Rect = [number, number, number, number];

export interface Escalera {
  id: string;
  /** Huella en planta. */
  rect: Rect;
  /** Hacia dónde sube: el borde donde llega al 2.º piso. */
  sube: 'calle' | 'fondo';
}

export interface Casa {
  nombre: string;
  /** Límites del terreno: todo lo construido va dentro (salvo voladizos hacia la calle). */
  terreno: { ancho: number; fondo: number };
  /** Espesor del muro en metros. */
  espesorMuro: number;
  /** Descripción del bloque, para mostrar en el panel. */
  bloque: string;
  /** Alto total y nivel del 2.º piso. */
  alto: number;
  nivelPiso2: number;
  placa: number;
  paredes: Pared[];
  /** Placas (losas) del 2.º piso, en planta. */
  placas: Rect[];
  /** Barandas o muros bajos en el borde del patio: [x0, z0, x1, z1] de la línea. Solo visuales. */
  barandas: Rect[];
  escaleras: Escalera[];
}
