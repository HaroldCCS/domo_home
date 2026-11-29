import { useEffect, useMemo, useRef, type ReactNode } from 'react';
import * as THREE from 'three';
import { useFrame } from '@react-three/fiber';
import type { EstadoId, Pared, Vano } from '../lib/tipos';
import { largo, normalInterior, rotacionY } from '../lib/geometria';
import { materialCanto, materialExterior, raycastSiVisible, sinClic } from '../lib/materiales';
import { VanoDetalle } from './VanoDetalle';

/**
 * Muro de la casa, tomado del proyecto `personal/casa/modelo-3d` sin medidas, cotas ni selección.
 *
 * Se dibuja en su sistema local: x a lo largo de la cara interior (de inicio a fin), y hacia
 * arriba, z hacia el interior de la casa. El muro ocupa z ∈ [−espesor, 0].
 *
 * Vista de casa de muñecas: cuando la cámara queda del lado de afuera del muro, este se oculta
 * y solo queda el remate superior como referencia.
 */

interface Props {
  pared: Pared;
  /** Se ignora: todas las paredes se dibujan blancas. Se deja para no tocar data/casa.ts. */
  estado?: EstadoId;
  espesor: number;
  /** Oculta por el filtro de piso. */
  oculta?: boolean;
  /** Nunca se corta (vista desde la calle). */
  solida?: boolean;
  /** Piezas en coordenadas del mundo que se ocultan junto con el muro (p. ej. la fachada). */
  children?: ReactNode;
}

let interiorBlanco: THREE.MeshStandardMaterial | null = null;
function pinturaInterior() {
  interiorBlanco ??= new THREE.MeshStandardMaterial({ color: '#f5f3ef', roughness: 0.92 });
  return interiorBlanco;
}

function rectangulo(forma: THREE.Path, x: number, y: number, w: number, h: number) {
  forma.moveTo(x, y);
  forma.lineTo(x + w, y);
  forma.lineTo(x + w, y + h);
  forma.lineTo(x, y + h);
  forma.closePath();
  return forma;
}

/** Contorno de la cara entre x0 y x1, con bordes de abajo y arriba rectos o inclinados. */
function contorno(forma: THREE.Shape, x0: number, x1: number, L: number, abajo: [number, number], arriba: [number, number]) {
  const en = ([a, b]: [number, number], x: number) => a + ((b - a) * Math.min(Math.max(x, 0), L)) / L;
  const puntos: [number, number][] = [
    [x0, en(abajo, x0)],
    [x1, en(abajo, x1)],
    [x1, en(arriba, x1)],
    [x0, en(arriba, x0)],
  ];
  const unicos = puntos.filter(([x, y], i) => {
    const [px, py] = puntos[(i + 3) % 4];
    return Math.abs(x - px) > 1e-6 || Math.abs(y - py) > 1e-6;
  });
  unicos.forEach(([x, y], i) => (i === 0 ? forma.moveTo(x, y) : forma.lineTo(x, y)));
  forma.closePath();
  return forma;
}

function conHuecos(forma: THREE.Shape, vanos: Vano[]) {
  for (const v of vanos) forma.holes.push(rectangulo(new THREE.Path(), v.desde, v.antepecho, v.ancho, v.alto));
  return forma;
}

export function ParedMesh({ pared, espesor, oculta = false, solida = false, children }: Props) {
  const L = largo(pared);
  const H = pared.alto;
  const t = espesor;
  const [extIni, extFin] = pared.extiende ?? (pared.cierraEsquinas ? [t, t] : [0, 0]);
  const base = pared.base ?? 0;
  const [nx, nz] = normalInterior(pared);
  const cuerpo = useRef<THREE.Group>(null);
  const extras = useRef<THREE.Group>(null);
  const visible = useRef(true);

  const [ab0, ab1] = pared.abajo ?? [0, 0];
  const [ar0, ar1] = pared.arriba ?? [H, H];

  const solido = useMemo(() => {
    const forma = conHuecos(contorno(new THREE.Shape(), -extIni, L + extFin, L, [ab0, ab1], [ar0, ar1]), pared.vanos ?? []);
    const g = new THREE.ExtrudeGeometry(forma, { depth: t, bevelEnabled: false, steps: 1 });
    g.translate(0, 0, -t);
    // Tapas: 0 = exterior, 2 = interior; 1 = cantos.
    const tapas = g.groups.find((x) => x.materialIndex === 0)!;
    const cantos = g.groups.find((x) => x.materialIndex === 1)!;
    const mitad = tapas.count / 2;
    g.clearGroups();
    g.addGroup(tapas.start, mitad, 0);
    g.addGroup(tapas.start + mitad, mitad, 2);
    g.addGroup(cantos.start, cantos.count, 1);
    return g;
  }, [pared.vanos, L, t, extIni, extFin, ab0, ab1, ar0, ar1]);
  useEffect(() => () => solido.dispose(), [solido]);

  // Todas las paredes en blanco (por dentro y por fuera): en este proyecto solo importa
  // ubicar las cámaras, no el estado de obra (ladrillo/pañete) del modelo original.
  const materiales = useMemo(() => [materialExterior('pintura'), materialCanto(), pinturaInterior()], []);

  useFrame(({ camera }) => {
    const afuera = (camera.position.x - pared.inicio[0]) * nx + (camera.position.z - pared.inicio[1]) * nz < 0;
    const ver = !oculta && (solida || !afuera);
    if (ver === visible.current) return;
    visible.current = ver;
    if (cuerpo.current) cuerpo.current.visible = ver;
    if (extras.current) extras.current.visible = ver;
  });

  return (
    <>
      <group position={[pared.inicio[0], base, pared.inicio[1]]} rotation={[0, rotacionY(pared), 0]} visible={!oculta}>
        <group ref={cuerpo}>
          <mesh geometry={solido} material={materiales} raycast={raycastSiVisible} userData={{ superficie: 'pared' }} />
          {(pared.vanos ?? []).map((v) => (
            <VanoDetalle key={v.id} vano={v} espesor={t} />
          ))}
        </group>
        {/* Remate superior: deja ver el contorno aunque el muro esté cortado. */}
        <mesh
          position={[(L + extFin - extIni) / 2, (ar0 + ar1) / 2 + ((ar1 - ar0) * (extFin - extIni)) / (2 * L) + 0.015, -t / 2]}
          rotation={[0, 0, Math.atan2(ar1 - ar0, L)]}
          raycast={sinClic}
        >
          <boxGeometry args={[Math.hypot(L, ar1 - ar0) * ((L + extIni + extFin) / L), 0.03, t]} />
          <meshStandardMaterial color="#4b4640" roughness={0.9} />
        </mesh>
      </group>
      <group ref={extras}>{children}</group>
    </>
  );
}
