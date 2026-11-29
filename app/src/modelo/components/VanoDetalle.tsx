import * as THREE from 'three';
import type { Vano } from '../lib/tipos';
import { sinClic } from '../lib/materiales';
import { texturaPorton, texturaRejaLocal, texturaRejaVentana } from '../lib/texturas';

const MARCO = '#3a2c26';

interface Props {
  vano: Vano;
  espesor: number;
  /** En la vista de fachada el local se ve oscuro por dentro, como en la foto. */
  localOscuro?: boolean;
}

/**
 * Marco, vidrio, reja o portón de un vano. Se dibuja en el sistema local de la pared:
 * x a lo largo del muro, y hacia arriba, z hacia el interior (la cara exterior está en z = −espesor).
 */
export function VanoDetalle({ vano, espesor, localOscuro = false }: Props) {
  const w = vano.ancho;
  const h = vano.alto;
  const zExt = -espesor;

  return (
    <group position={[vano.desde + w / 2, vano.antepecho + h / 2, 0]}>
      {vano.tipo === 'ventana' && <Ventana w={w} h={h} zExt={zExt} />}

      {vano.tipo === 'local' && localOscuro && (
        <mesh position={[0, 0.01, 0.75]} raycast={sinClic}>
          <boxGeometry args={[w + 0.3, h + 0.02, 1.5]} />
          <meshStandardMaterial color="#2b2724" roughness={1} side={THREE.BackSide} />
        </mesh>
      )}

      {vano.tipo === 'local' && (
        <mesh position={[0, 0, zExt - 0.012]} raycast={sinClic}>
          <planeGeometry args={[w, h]} />
          <meshStandardMaterial
            map={texturaRejaLocal(w, h)}
            alphaTest={0.4}
            side={THREE.DoubleSide}
            metalness={0.2}
            roughness={0.5}
          />
        </mesh>
      )}

      {vano.tipo === 'garaje' && (
        <>
          <mesh position={[0, 0, zExt + 0.025]} raycast={sinClic}>
            <boxGeometry args={[w - 0.02, h - 0.01, 0.03]} />
            <meshStandardMaterial map={texturaPorton(w, h)} metalness={0.35} roughness={0.55} />
          </mesh>
          <mesh position={[0.12, -0.1, zExt + 0.0]} raycast={sinClic}>
            <boxGeometry args={[0.03, 0.18, 0.03]} />
            <meshStandardMaterial color="#3d4043" metalness={0.5} roughness={0.4} />
          </mesh>
        </>
      )}

      {vano.tipo === 'puerta' && (
        <mesh position={[0, 0, zExt + 0.05]} raycast={sinClic}>
          <boxGeometry args={[w - 0.02, h - 0.01, 0.04]} />
          <meshStandardMaterial color="#7a5234" roughness={0.7} />
        </mesh>
      )}
    </group>
  );
}

function Ventana({ w, h, zExt }: { w: number; h: number; zExt: number }) {
  const m = 0.05;
  const d = 0.06;
  const z = zExt + d / 2;
  return (
    <>
      {[
        { pos: [0, h / 2 - m / 2, z], tam: [w, m, d] },
        { pos: [0, -h / 2 + m / 2, z], tam: [w, m, d] },
        { pos: [-w / 2 + m / 2, 0, z], tam: [m, h, d] },
        { pos: [w / 2 - m / 2, 0, z], tam: [m, h, d] },
      ].map((p, i) => (
        <mesh key={i} position={p.pos as [number, number, number]} raycast={sinClic}>
          <boxGeometry args={p.tam as [number, number, number]} />
          <meshStandardMaterial color={MARCO} roughness={0.6} />
        </mesh>
      ))}
      <mesh position={[0, 0, zExt + 0.04]} raycast={sinClic}>
        <planeGeometry args={[w - 2 * m, h - 2 * m]} />
        <meshStandardMaterial
          color="#4f74a8"
          transparent
          opacity={0.6}
          roughness={0.08}
          metalness={0.5}
          side={THREE.DoubleSide}
        />
      </mesh>
      <mesh position={[0, 0, zExt - 0.012]} raycast={sinClic}>
        <planeGeometry args={[w, h]} />
        <meshStandardMaterial
          map={texturaRejaVentana(w, h)}
          alphaTest={0.4}
          side={THREE.DoubleSide}
          metalness={0.3}
          roughness={0.55}
        />
      </mesh>
    </>
  );
}
