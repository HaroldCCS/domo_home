import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import type { Casa } from '../lib/tipos';
import { sinClic } from '../lib/materiales';

/** Piso interior, terreno alrededor, andén y calle (sin cotas). */
export function Entorno({ casa }: { casa: Casa }) {
  const { ancho, fondo } = casa.terreno;

  const piso = useMemo(() => {
    const t = casa.espesorMuro;
    return new THREE.ShapeGeometry(
      new THREE.Shape([
        new THREE.Vector2(t, -t),
        new THREE.Vector2(ancho - t, -t),
        new THREE.Vector2(ancho - t, -(fondo - t)),
        new THREE.Vector2(t, -(fondo - t)),
      ]),
    );
  }, [casa, ancho, fondo]);
  useEffect(() => () => piso.dispose(), [piso]);

  const anden = 2.2;
  const calle = 9;
  const largoCalle = 60;
  const cx = ancho / 2;

  return (
    <group>
      {/* El piso sí recibe clics: sirve para ubicar cámaras. */}
      <mesh geometry={piso} rotation={[-Math.PI / 2, 0, 0]} userData={{ superficie: 'piso' }}>
        <meshStandardMaterial color="#d6d0c4" roughness={1} />
      </mesh>

      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[cx, -0.03, fondo / 2]} raycast={sinClic}>
        <circleGeometry args={[90, 64]} />
        <meshStandardMaterial color="#e6e1d7" roughness={1} />
      </mesh>

      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[cx, 0.01, fondo + anden / 2]} userData={{ superficie: 'anden' }}>
        <planeGeometry args={[largoCalle, anden]} />
        <meshStandardMaterial color="#c3beb5" roughness={1} />
      </mesh>
      <mesh position={[cx, 0.0, fondo + anden]} raycast={sinClic}>
        <boxGeometry args={[largoCalle, 0.05, 0.15]} />
        <meshStandardMaterial color="#a8a39a" roughness={1} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[cx, -0.005, fondo + anden + calle / 2]} raycast={sinClic}>
        <planeGeometry args={[largoCalle, calle]} />
        <meshStandardMaterial color="#5c5e61" roughness={1} />
      </mesh>
    </group>
  );
}
