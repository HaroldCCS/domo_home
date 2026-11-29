import * as THREE from 'three';
import type { Exterior } from './tipos';
import { acabadoPara } from './texturas';

const exteriores = new Map<Exterior, THREE.MeshStandardMaterial>();

/** Material de la cara exterior del muro (solo visual). */
export function materialExterior(tipo: Exterior) {
  let m = exteriores.get(tipo);
  if (!m) {
    if (tipo === 'ladrillo') {
      const a = acabadoPara('ladrillo');
      m = new THREE.MeshStandardMaterial({ map: a.map, bumpMap: a.bumpMap, bumpScale: a.bumpScale, roughness: a.roughness });
    } else {
      m = new THREE.MeshStandardMaterial({ color: '#f4f2ee', roughness: 0.9 });
    }
    exteriores.set(tipo, m);
  }
  return m;
}

let canto: THREE.MeshStandardMaterial | null = null;
/** Cantos del muro: parte de arriba, extremos y marcos de los vanos (blancos, un poco más oscuros). */
export function materialCanto() {
  canto ??= new THREE.MeshStandardMaterial({ color: '#e4e1db', roughness: 0.95 });
  return canto;
}

/** Raycast que ignora la malla si ella o alguno de sus padres está oculto (muros cortados). */
export function raycastSiVisible(this: THREE.Mesh, raycaster: THREE.Raycaster, intersecciones: THREE.Intersection[]) {
  for (let o: THREE.Object3D | null = this; o; o = o.parent) if (!o.visible) return;
  THREE.Mesh.prototype.raycast.call(this, raycaster, intersecciones);
}

/** Para piezas decorativas: nunca reciben clics, así el clic llega al muro de atrás. */
export const sinClic = () => null;

/**
 * Lámina ondulada (teja de zinc / fibrocemento) acostada en el plano XZ, centrada en el origen.
 * Las ondas corren a lo largo de X; el largo va en Z.
 */
export function laminaOndulada(ancho: number, largo: number, paso = 0.076, amplitud = 0.012) {
  const segmentos = Math.ceil((ancho / paso) * 8);
  const g = new THREE.PlaneGeometry(ancho, largo, segmentos, 1);
  g.rotateX(-Math.PI / 2);
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    pos.setY(i, amplitud * Math.sin((pos.getX(i) / paso) * Math.PI * 2));
  }
  g.computeVertexNormals();
  return g;
}
