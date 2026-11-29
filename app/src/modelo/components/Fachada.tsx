import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import type { Casa, Pared } from '../lib/tipos';
import { FACHADA } from '@casa/fachada';
import { direccion } from '../lib/geometria';
import { laminaOndulada, sinClic } from '../lib/materiales';
import { texturaEnchape } from '../lib/texturas';

const NEGRO = '#1f1d1c';
const BLANCO = '#f3f2ef';
const LAMINA = { color: '#c9cdd1', metalness: 0.55, roughness: 0.4, side: THREE.DoubleSide } as const;

/**
 * Elementos de la fachada a la calle. Se dibujan en el sistema de la fachada:
 * origen en la esquina izquierda del terreno sobre la línea de la calle,
 * x hacia la derecha, y hacia arriba, z hacia la calle.
 */
export function Fachada({ casa, pared }: { casa: Casa; pared: Pared }) {
  const W = casa.terreno.ancho;
  const { enchape, aviso, marquesina: m, alero: a, pilastras } = FACHADA;

  // Vanos de la pared pasados a x de la fachada (la pared se recorre de derecha a izquierda).
  const vanos = useMemo(() => {
    const [dx] = direccion(pared);
    return (pared.vanos ?? []).map((v) => {
      const x1 = pared.inicio[0] + dx * v.desde;
      const x2 = pared.inicio[0] + dx * (v.desde + v.ancho);
      return { ...v, x: Math.min(x1, x2) };
    });
  }, [pared]);

  const geo = useMemo(() => {
    const forma = new THREE.Shape();
    forma.moveTo(0, 0);
    forma.lineTo(W, 0);
    forma.lineTo(W, enchape.hasta);
    forma.lineTo(0, enchape.hasta);
    forma.closePath();
    for (const v of vanos) {
      if (v.antepecho >= enchape.hasta) continue;
      const arriba = Math.min(v.antepecho + v.alto, enchape.hasta);
      const hueco = new THREE.Path();
      hueco.moveTo(v.x, v.antepecho);
      hueco.lineTo(v.x + v.ancho, v.antepecho);
      hueco.lineTo(v.x + v.ancho, arriba);
      hueco.lineTo(v.x, arriba);
      hueco.closePath();
      forma.holes.push(hueco);
    }
    const largoMarquesina = Math.hypot(m.vuelo, m.caida) + 0.04;
    const largoAlero = a.vuelo + 1.3;
    return {
      enchape: new THREE.ShapeGeometry(forma),
      marquesina: laminaOndulada(W, largoMarquesina),
      alero: laminaOndulada(W, largoAlero),
      largoAlero,
    };
  }, [W, vanos, enchape.hasta, m.vuelo, m.caida, a.vuelo]);

  useEffect(
    () => () => {
      geo.enchape.dispose();
      geo.marquesina.dispose();
      geo.alero.dispose();
    },
    [geo],
  );

  const sobreLocal = vanos.find((v) => v.id === aviso.sobreVano);
  const inclinacion = Math.atan2(m.caida, m.vuelo);

  return (
    <group position={[0, 0, casa.terreno.fondo]}>
      {/* Enchape del primer piso. */}
      <mesh geometry={geo.enchape} position={[0, 0, 0.004]} raycast={sinClic}>
        <meshStandardMaterial
          map={texturaEnchape(enchape.hasta, enchape.zocalo, enchape.franja)}
          roughness={0.35}
          metalness={0.05}
        />
      </mesh>

      {sobreLocal && (
        <mesh
          position={[sobreLocal.x + sobreLocal.ancho / 2, sobreLocal.antepecho + sobreLocal.alto + aviso.alto / 2, 0.03]}
          raycast={sinClic}
        >
          <boxGeometry args={[sobreLocal.ancho, aviso.alto, 0.05]} />
          <meshStandardMaterial color="#2b2422" roughness={0.5} />
        </mesh>
      )}

      {/* Marquesina: lámina inclinada hacia la calle con faldón blanco. */}
      <mesh
        geometry={geo.marquesina}
        position={[W / 2, m.altura - m.caida / 2, m.vuelo / 2]}
        rotation={[inclinacion, 0, 0]}
        raycast={sinClic}
      >
        <meshStandardMaterial {...LAMINA} />
      </mesh>
      <mesh position={[W / 2, m.altura - m.caida - m.faldon / 2, m.vuelo]} raycast={sinClic}>
        <boxGeometry args={[W, m.faldon, 0.03]} />
        <meshStandardMaterial color={BLANCO} roughness={0.8} />
      </mesh>

      {/* Pilastras negras con ménsula inclinada hasta el alero. */}
      {pilastras.map((p, i) => {
        const fondo = FACHADA.pilastraFondo;
        const base = m.altura;
        const tope = FACHADA.pilastraHasta;
        const y0 = tope - 0.05;
        const z0 = fondo / 2;
        const y1 = a.altura;
        const z1 = a.vuelo - 0.06;
        const largo = Math.hypot(y1 - y0, z1 - z0);
        const cx = p.izquierda + p.ancho / 2;
        return (
          <group key={i}>
            <mesh position={[cx, (base + tope) / 2, fondo / 2]} raycast={sinClic}>
              <boxGeometry args={[p.ancho, tope - base, fondo]} />
              <meshStandardMaterial color={NEGRO} roughness={0.6} />
            </mesh>
            <mesh
              position={[cx, (y0 + y1) / 2, (z0 + z1) / 2]}
              rotation={[Math.atan2(z1 - z0, y1 - y0), 0, 0]}
              raycast={sinClic}
            >
              <boxGeometry args={[p.ancho, largo, fondo]} />
              <meshStandardMaterial color={NEGRO} roughness={0.6} />
            </mesh>
          </group>
        );
      })}

      {/* Alero del techo: plafón blanco, faldón blanco y lámina ondulada encima. */}
      <mesh position={[W / 2, a.altura - 0.015, a.vuelo / 2]} raycast={sinClic}>
        <boxGeometry args={[W, 0.03, a.vuelo]} />
        <meshStandardMaterial color={BLANCO} roughness={0.85} />
      </mesh>
      <mesh position={[W / 2, a.altura + a.faldon / 2, a.vuelo]} raycast={sinClic}>
        <boxGeometry args={[W, a.faldon, 0.04]} />
        <meshStandardMaterial color={BLANCO} roughness={0.8} />
      </mesh>
      <mesh
        geometry={geo.alero}
        position={[W / 2, a.altura + a.faldon + 0.02, a.vuelo + 0.08 - geo.largoAlero / 2]}
        rotation={[Math.atan2(0.06, geo.largoAlero), 0, 0]}
        raycast={sinClic}
      >
        <meshStandardMaterial {...LAMINA} />
      </mesh>
    </group>
  );
}

/** Placa de cubierta con tanques y antena. Solo se muestra en la vista de fachada. */
export function Techo({ casa, alto }: { casa: Casa; alto: number }) {
  const { ancho, fondo } = casa.terreno;
  const { espesor, tanques, antena } = FACHADA.techo;
  const arriba = alto + espesor;
  return (
    <group>
      <mesh position={[ancho / 2, alto + espesor / 2, fondo / 2]} raycast={sinClic}>
        <boxGeometry args={[ancho, espesor, fondo]} />
        <meshStandardMaterial color="#a29d94" roughness={0.95} />
      </mesh>
      {tanques.map((t, i) => (
        <group key={i} position={[t.x, arriba, t.z]}>
          <mesh position={[0, 0.475, 0]} raycast={sinClic}>
            <cylinderGeometry args={[0.42, 0.37, 0.95, 32]} />
            <meshStandardMaterial color="#1e2023" roughness={0.55} />
          </mesh>
          <mesh position={[0, 0.98, 0]} raycast={sinClic}>
            <cylinderGeometry args={[0.28, 0.3, 0.07, 32]} />
            <meshStandardMaterial color="#2a2d31" roughness={0.5} />
          </mesh>
        </group>
      ))}
      <group position={[antena.x, arriba, antena.z]}>
        <mesh position={[0, antena.alto / 2, 0]} raycast={sinClic}>
          <cylinderGeometry args={[0.02, 0.02, antena.alto, 8]} />
          <meshStandardMaterial color="#8e9399" metalness={0.6} roughness={0.4} />
        </mesh>
        {[0.9, 0.75, 0.6].map((l, i) => (
          <mesh
            key={i}
            position={[0, antena.alto - 0.45 + i * 0.18, 0]}
            rotation={[0, 0.5, Math.PI / 2]}
            raycast={sinClic}
          >
            <cylinderGeometry args={[0.01, 0.01, l, 6]} />
            <meshStandardMaterial color="#8e9399" metalness={0.6} roughness={0.4} />
          </mesh>
        ))}
      </group>
    </group>
  );
}
