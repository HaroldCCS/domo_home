import type { Casa, Escalera } from '../lib/tipos';
import { sinClic } from '../lib/materiales';

const CONCRETO = '#bdb6aa';
const BALDOSA = '#e9e5dd';
const MADERA = '#8a6343';

/** Placas (losas) del 2.º piso, barandas del borde del patio y escaleras. Solo visuales. */
export function Estructura({ casa, verPiso2 }: { casa: Casa; verPiso2: boolean }) {
  const nivel = casa.nivelPiso2;
  const placa = casa.placa;
  const alturaBaranda = 0.9;

  return (
    <group>
      <group visible={verPiso2}>
        {casa.placas.map(([x0, z0, x1, z1], i) => (
          <group key={i}>
            <mesh position={[(x0 + x1) / 2, nivel - placa / 2, (z0 + z1) / 2]} raycast={sinClic}>
              <boxGeometry args={[x1 - x0, placa - 0.01, z1 - z0]} />
              <meshStandardMaterial color={CONCRETO} roughness={0.95} />
            </mesh>
            {/* Piso en baldosa, un poco por encima para que no parpadee con la placa. */}
            <mesh position={[(x0 + x1) / 2, nivel + 0.003, (z0 + z1) / 2]} rotation={[-Math.PI / 2, 0, 0]} userData={{ superficie: 'piso2' }}>
              <planeGeometry args={[x1 - x0, z1 - z0]} />
              <meshStandardMaterial color={BALDOSA} roughness={0.4} />
            </mesh>
          </group>
        ))}

        {casa.barandas.map(([x0, z0, x1, z1], i) => {
          const largo = Math.hypot(x1 - x0, z1 - z0);
          const giro = Math.atan2(-(z1 - z0), x1 - x0);
          return (
            <mesh
              key={i}
              position={[(x0 + x1) / 2, nivel + alturaBaranda / 2, (z0 + z1) / 2]}
              rotation={[0, giro, 0]}
              raycast={sinClic}
            >
              <boxGeometry args={[largo + 0.1, alturaBaranda, 0.1]} />
              <meshStandardMaterial color="#f2f0ec" roughness={0.9} transparent opacity={0.85} />
            </mesh>
          );
        })}
      </group>

      {casa.escaleras.map((e) => (
        <Escalon key={e.id} escalera={e} nivel={nivel} />
      ))}
    </group>
  );
}

/** Escalera recta: escalones macizos desde el piso hasta el nivel del 2.º piso. */
function Escalon({ escalera, nivel }: { escalera: Escalera; nivel: number }) {
  const [x0, z0, x1, z1] = escalera.rect;
  const largo = z1 - z0;
  const n = Math.round(nivel / 0.18);
  const contrahuella = nivel / n;
  const huella = largo / n;
  return (
    <group>
      {Array.from({ length: n }, (_, i) => {
        const alto = contrahuella * (i + 1);
        // El escalón i (desde abajo) se aleja del extremo bajo hacia el alto.
        const z = escalera.sube === 'calle' ? z0 + huella * (i + 0.5) : z1 - huella * (i + 0.5);
        return (
          <mesh key={i} position={[(x0 + x1) / 2, alto - contrahuella / 2, z]} raycast={sinClic}>
            <boxGeometry args={[x1 - x0 - 0.02, contrahuella, huella]} />
            <meshStandardMaterial color={i % 2 ? MADERA : '#946c4a'} roughness={0.8} />
          </mesh>
        );
      })}
    </group>
  );
}
