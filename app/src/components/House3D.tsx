import { useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useThree, type ThreeEvent } from '@react-three/fiber';
import { CameraControls, Html } from '@react-three/drei';
import * as THREE from 'three';
import { CASA } from '@casa/casa';
import { FACHADA } from '@casa/fachada';
import { limites, type Limites } from '../modelo/lib/geometria';
import { ParedMesh } from '../modelo/components/ParedMesh';
import { Fachada } from '../modelo/components/Fachada';
import { Entorno } from '../modelo/components/Entorno';
import { Estructura } from '../modelo/components/Estructura';
import { CONDITION_LABEL, cameraCondition, type Camera, type Placement } from '../api';
import type { HouseMark } from '../search/store';

export type FiltroPiso = 'todo' | 1 | 2;

const AZUL = '#4f8cff';
const VERDE = '#22c55e';
const GRIS = '#8b93a1';
const AMBAR = '#f59e0b';

/** Dirección hacia donde mira una cámara (yaw/pitch en grados). */
export function direccion(p: Placement) {
  const yaw = THREE.MathUtils.degToRad(p.yaw);
  const pitch = THREE.MathUtils.degToRad(p.pitch);
  return new THREE.Vector3(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
}

function vistaGeneral(ctl: CameraControls, l: Limites, animar = true) {
  const cx = (l.minX + l.maxX) / 2;
  const cz = (l.minZ + l.maxZ) / 2;
  const cy = l.alto / 2;
  const radio = Math.hypot(l.maxX - l.minX, l.maxZ - l.minZ, l.alto) / 2;
  const dir = new THREE.Vector3(-0.78, 0.62, 0.42).normalize().multiplyScalar(radio * 2);
  ctl.setLookAt(cx + dir.x, cy + dir.y, cz + dir.z, cx, cy, cz, animar);
  return ctl.fitToSphere(new THREE.Sphere(new THREE.Vector3(cx, cy, cz), radio * 1.05), animar);
}

function vistaPlanta(ctl: CameraControls, l: Limites, animar = true) {
  const cx = (l.minX + l.maxX) / 2;
  const cz = (l.minZ + l.maxZ) / 2;
  const cam = ctl.camera as THREE.PerspectiveCamera;
  const fondo = l.maxZ - l.minZ + 3;
  const ancho = l.maxX - l.minX + 3;
  const v = THREE.MathUtils.degToRad(cam.fov);
  const h = 2 * Math.atan(Math.tan(v / 2) * cam.aspect);
  if (cam.aspect > 1) {
    // Pantalla ancha: la casa acostada, con la calle a la derecha.
    const d = Math.max(fondo / 2 / Math.tan(h / 2), ancho / 2 / Math.tan(v / 2));
    return ctl.setLookAt(cx - 0.001, d + l.alto, cz, cx, 0, cz, animar);
  }
  const d = Math.max(ancho / 2 / Math.tan(h / 2), fondo / 2 / Math.tan(v / 2));
  return ctl.setLookAt(cx, d + l.alto, cz + 0.001, cx, 0, cz, animar);
}

/** Encuadra la casa al empezar y cada vez que cambia el tamaño del lienzo (p. ej. al abrir el panel de video). */
function VistaInicial({ lim }: { lim: Limites }) {
  const ctl = useThree((s) => s.controls) as CameraControls | null;
  const { width, height } = useThree((s) => s.size);
  const primera = useRef(true);
  useEffect(() => {
    if (!ctl || !width || !height) return;
    const animar = !primera.current;
    primera.current = false;
    const t = window.setTimeout(() => vistaGeneral(ctl, lim, animar), animar ? 150 : 0);
    return () => window.clearTimeout(t);
  }, [ctl, lim, width, height]);
  return null;
}

interface MarkerProps {
  camera: Camera;
  placement: Placement;
  open: boolean;
  editing: boolean;
  selected: boolean;
  onClick: () => void;
}

/** Cámara en el modelo: cuerpo, cono de visión y etiqueta con el nombre. */
function CameraMarker({ camera, placement, open, editing, selected, onClick }: MarkerProps) {
  const [hover, setHover] = useState(false);
  const dir = useMemo(() => direccion(placement), [placement]);
  const quat = useMemo(() => new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir), [dir]);
  const largo = 1.6;
  const cono = useMemo(() => {
    const r = largo * Math.tan(THREE.MathUtils.degToRad(Math.min(placement.fov, 150) / 2));
    const g = new THREE.ConeGeometry(r, largo, 4, 1, true);
    g.rotateY(Math.PI / 4);
    g.rotateX(-Math.PI / 2);
    g.translate(0, 0, largo / 2);
    return g;
  }, [placement.fov]);
  useEffect(() => () => cono.dispose(), [cono]);

  const cond = cameraCondition(camera);
  const color = editing && selected ? AMBAR : cond !== 'ok' ? GRIS : open ? VERDE : AZUL;
  const handlers = {
    onClick: (e: ThreeEvent<MouseEvent>) => {
      e.stopPropagation();
      onClick();
    },
    onPointerOver: (e: ThreeEvent<PointerEvent>) => {
      e.stopPropagation();
      setHover(true);
      document.body.style.cursor = 'pointer';
    },
    onPointerOut: () => {
      setHover(false);
      document.body.style.cursor = '';
    },
  };

  return (
    <group position={placement.position}>
      <group quaternion={quat}>
        <mesh {...handlers}>
          <boxGeometry args={[0.22, 0.16, 0.3]} />
          <meshStandardMaterial color={color} emissive={color} emissiveIntensity={cond !== 'ok' ? 0 : hover || selected ? 0.8 : 0.35} />
        </mesh>
        <mesh geometry={cono} {...handlers}>
          <meshBasicMaterial color={color} transparent opacity={hover || open || selected ? 0.28 : 0.14} side={THREE.DoubleSide} depthWrite={false} />
        </mesh>
      </group>
      {/* Poste hasta el piso para leer bien la altura. */}
      <mesh position={[0, -placement.position[1] / 2, 0]} raycast={() => null}>
        <cylinderGeometry args={[0.012, 0.012, placement.position[1], 6]} />
        <meshBasicMaterial color={color} transparent opacity={0.45} />
      </mesh>
      <Html center position={[0, 0.45, 0]} zIndexRange={[30, 0]} style={{ pointerEvents: 'none' }}>
        <div className={`marker-label ${open ? 'marker-label--open' : ''} ${hover ? 'marker-label--hover' : ''} ${cond !== 'ok' ? 'marker-label--off' : ''}`}>
          {open && <span className="dot dot--live" />}
          {camera.name}
          {cond !== 'ok' && <small>· {CONDITION_LABEL[cond].toLowerCase()}</small>}
        </div>
      </Html>
    </group>
  );
}

interface Props {
  cameras: Camera[];
  openIds: string[];
  filtro: FiltroPiso;
  editing: boolean;
  editId: string | null;
  /** Ubicación provisional mientras se edita. */
  draft: Placement | null;
  onMarkerClick: (id: string) => void;
  onPickPoint: (p: THREE.Vector3, superficie: string, normal: THREE.Vector3 | null) => void;
  vistaRef: React.RefObject<{ general: () => void; planta: () => void } | null>;
  /** Detecciones de una búsqueda ubicadas en la casa (fase 4). */
  marks?: HouseMark[];
}

function seVePared(piso: 1 | 2 | 'doble', filtro: FiltroPiso) {
  return filtro === 'todo' || piso === 'doble' || piso === filtro;
}

export function House3D({ cameras, openIds, filtro, editing, editId, draft, onMarkerClick, onPickPoint, vistaRef, marks = [] }: Props) {
  const lim = useMemo(() => limites(CASA.paredes), []);
  const controles = useRef<CameraControls | null>(null);

  useEffect(() => {
    (vistaRef as React.MutableRefObject<unknown>).current = {
      general: () => controles.current && vistaGeneral(controles.current, lim),
      planta: () => controles.current && vistaPlanta(controles.current, lim),
    };
  }, [lim, vistaRef]);

  const onPick = (e: ThreeEvent<MouseEvent>) => {
    if (!editing) return;
    e.stopPropagation();
    const normal = e.face ? e.face.normal.clone().transformDirection(e.object.matrixWorld) : null;
    onPickPoint(e.point.clone(), (e.object.userData.superficie as string) ?? '', normal);
  };

  return (
    <Canvas
      // Solo redibuja cuando algo cambia (girar, acercar, pasar el mouse): deja la GPU libre para el video.
      frameloop="demand"
      dpr={[1, 2]}
      camera={{ fov: 45, near: 0.2, far: 600, position: [-10, 18, 28] }}
      onCreated={({ gl }) => {
        gl.toneMapping = THREE.NeutralToneMapping;
      }}
    >
      <color attach="background" args={['#cfd6df']} />
      <hemisphereLight args={['#ffffff', '#cbbfa9', 1.6]} />
      <directionalLight position={[-12, 26, 20]} intensity={1.5} />
      <directionalLight position={[30, 14, -10]} intensity={0.45} />

      <group onClick={onPick}>
        <Entorno casa={CASA} />
        <Estructura casa={CASA} verPiso2={filtro !== 1} />
        {CASA.paredes.map((p) => (
          <ParedMesh key={p.id} pared={p} estado={p.estado} espesor={CASA.espesorMuro} oculta={!seVePared(p.piso, filtro)}>
            {p.id === FACHADA.pared && <Fachada casa={CASA} pared={p} />}
          </ParedMesh>
        ))}
      </group>

      {cameras.map((c) => {
        const pl = editing && editId === c.id && draft ? draft : c.placement;
        if (!pl) return null;
        if (filtro !== 'todo' && c.floor !== filtro) return null;
        return (
          <CameraMarker
            key={c.id}
            camera={c}
            placement={pl}
            open={openIds.includes(c.id)}
            editing={editing}
            selected={editId === c.id}
            onClick={() => onMarkerClick(c.id)}
          />
        );
      })}

      {marks
        .filter((m) => filtro === 'todo' || m.floor === filtro)
        .map((m, i) => (
          <DetectionMark key={i} mark={m} />
        ))}

      <CameraControls ref={controles} makeDefault minDistance={1} maxDistance={150} maxPolarAngle={Math.PI * 0.49} />
      <VistaInicial lim={lim} />
    </Canvas>
  );
}

/** Un gato o una persona encontrada, en el punto de la casa donde se vio. */
function DetectionMark({ mark }: { mark: HouseMark }) {
  const y = mark.floor === 2 ? CASA.nivelPiso2 : 0;
  return (
    <group position={[mark.x, y, mark.z]}>
      {/* Mancha en el piso: más grande si es aproximado (menos seguro). */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.02, 0]}>
        <circleGeometry args={[mark.approx ? 0.7 : 0.4, 32]} />
        <meshBasicMaterial color={mark.color} transparent opacity={mark.approx ? 0.22 : 0.35} depthWrite={false} />
      </mesh>
      <mesh position={[0, 0.6, 0]}>
        <cylinderGeometry args={[0.03, 0.03, 1.2, 8]} />
        <meshStandardMaterial color={mark.color} />
      </mesh>
      <mesh position={[0, 1.25, 0]}>
        <sphereGeometry args={[0.16, 24, 16]} />
        <meshStandardMaterial color={mark.color} emissive={mark.color} emissiveIntensity={0.35} />
      </mesh>
      <Html position={[0, 1.55, 0]} center zIndexRange={[20, 0]}>
        <div className="hmark" style={{ borderColor: mark.color }}>
          <strong>{mark.label}</strong>
          <small>{mark.detail}</small>
        </div>
      </Html>
    </group>
  );
}
