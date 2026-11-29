import { useEffect, useMemo, useRef, useState } from 'react';
import { CASA } from '@casa/casa';
import { api, type Camera } from '../api';
import { Icon } from '../components/Icon';
import { aplicar, etiquetas, homografia, paredesDelPiso, type Punto } from '../modelo/lib/plano';

/**
 * Calibrar una cámara para ubicar en la casa lo que ve (fase 4).
 * Se tocan pares de puntos: uno en el PISO de la foto y el mismo en el plano. Con 4 o más
 * se calcula cómo pasar de la foto al plano (server/locate.py). Mejor con puntos repartidos
 * por toda la imagen (esquinas de baldosas, pie de las paredes, patas de muebles fijos).
 */

interface Par {
  img?: Punto;
  plan?: Punto;
}

const COLORES = ['#ef4444', '#f59e0b', '#22c55e', '#3b82f6', '#a855f7', '#ec4899', '#14b8a6', '#eab308', '#f97316', '#6366f1'];

export function Calibrator({ cameraId, onClose }: { cameraId: string; onClose: () => void }) {
  const [cam, setCam] = useState<Camera | null>(null);
  const [floor, setFloor] = useState<1 | 2>(1);
  const [pares, setPares] = useState<Par[]>([]);
  const [hover, setHover] = useState<Punto | null>(null);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState('');
  const [tick] = useState(() => Date.now());
  const foto = useRef<HTMLDivElement>(null);
  const plano = useRef<SVGSVGElement>(null);

  useEffect(() => {
    api.cameras().then(({ cameras }) => {
      const c = cameras.find((x) => x.id === cameraId) ?? null;
      setCam(c);
      if (c?.calibration) {
        setFloor(c.calibration.floor === 2 ? 2 : 1);
        setPares(c.calibration.points.map((p) => ({ img: p.img, plan: p.plan })));
      } else if (c) setFloor((c.ground_floor ?? c.floor) === 2 ? 2 : 1);
    });
  }, [cameraId]);

  const completos = pares.filter((p) => p.img && p.plan) as Required<Par>[];
  const h = useMemo(() => homografia(completos), [completos]);
  const siguiente = pares.find((p) => !p.plan);
  const hoverPlan = h && hover ? aplicar(h, hover[0], hover[1]) : null;

  const clickFoto = (e: React.MouseEvent) => {
    const r = foto.current!.getBoundingClientRect();
    const pt: Punto = [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
    setMsg('');
    setPares((ps) => {
      const i = ps.findIndex((p) => !p.img);
      if (i >= 0) return ps.map((p, j) => (j === i ? { ...p, img: pt } : p));
      return [...ps, { img: pt }];
    });
  };
  const clickPlano = (e: React.MouseEvent) => {
    const svg = plano.current!;
    const p = svg.createSVGPoint();
    p.x = e.clientX;
    p.y = e.clientY;
    const q = p.matrixTransform(svg.getScreenCTM()!.inverse());
    const pt: Punto = [Math.round(q.x * 100) / 100, Math.round(q.y * 100) / 100];
    setMsg('');
    setPares((ps) => {
      const i = ps.findIndex((x) => x.img && !x.plan);
      if (i >= 0) return ps.map((x, j) => (j === i ? { ...x, plan: pt } : x));
      const k = ps.findIndex((x) => !x.plan);
      if (k >= 0) return ps.map((x, j) => (j === k ? { ...x, plan: pt } : x));
      return [...ps, { plan: pt }];
    });
  };

  const guardar = async () => {
    setSaving(true);
    try {
      const { calibration } = await api.saveCalibration(cameraId, floor, completos.map((p) => ({ img: p.img, plan: p.plan })));
      setMsg(`Guardada: error medio ${calibration.error_m.toFixed(2)} m en los puntos marcados.${calibration.error_m > 0.5 ? ' Es alto: revisa que cada par sea el mismo punto, o agrega más puntos repartidos.' : ''}`);
    } catch (e) {
      setMsg(`No se pudo guardar: ${(e as Error).message}`);
    } finally {
      setSaving(false);
    }
  };
  const borrar = async () => {
    if (!window.confirm('¿Borrar la calibración de esta cámara? Se volverá a ubicar de forma aproximada.')) return;
    await api.deleteCalibration(cameraId).catch(() => undefined);
    setPares([]);
    setMsg('Calibración borrada.');
  };

  const { ancho: W, fondo: F } = CASA.terreno;
  const pl = cam?.placement;
  const instruccion = !siguiente
    ? completos.length < 4
      ? `Toca un punto del PISO en la foto (${completos.length}/4 como mínimo).`
      : 'Puedes agregar más puntos (mejora la precisión) o guardar. Pasa el mouse por la foto para ver dónde cae en el plano.'
    : !siguiente.img
      ? 'Ahora toca ese mismo punto en la foto.'
      : `Ahora toca en el plano dónde queda el punto ${pares.indexOf(siguiente) + 1}.`;

  return (
    <div className="spanel" role="dialog" aria-modal="true" aria-labelledby="cal-title">
      <header className="spanel__head">
        <h1 id="cal-title">Calibrar · {cam?.name ?? '…'}</h1>
        <div className="seg" role="radiogroup" aria-label="Piso que ve la cámara">
          {([1, 2] as const).map((f) => (
            <button key={f} role="radio" aria-checked={floor === f} className={floor === f ? 'on' : ''} onClick={() => setFloor(f)}>
              Piso {f}
            </button>
          ))}
        </div>
        <span className="mon__spacer" />
        {cam?.calibration && (
          <button className="btn btn--sm btn--danger" onClick={borrar}>
            Borrar calibración
          </button>
        )}
        <button className="btn btn--sm btn--primary" disabled={completos.length < 4 || saving} onClick={guardar}>
          {saving ? 'Guardando…' : 'Guardar'}
        </button>
        <button className="icon-btn" onClick={onClose} aria-label="Cerrar">
          <Icon name="close" />
        </button>
      </header>
      <div className="spanel__body">
        <p className="cal__hint">
          <strong>{instruccion}</strong>
          {cam?.ptz && ' · Esta cámara gira: se calibra en la posición en que está ahora (déjala en su posición fijada).'}
        </p>
        {msg && <p className={msg.startsWith('No se') ? 'gate__error' : 'cal__ok'}>{msg}</p>}
        <div className="cal">
          <div className="cal__foto" ref={foto} onClick={clickFoto} onMouseMove={(e) => {
            const r = foto.current!.getBoundingClientRect();
            setHover([(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height]);
          }} onMouseLeave={() => setHover(null)}>
            <img src={api.snapshotUrl(cameraId, tick)} alt={cam?.name ?? ''} draggable={false} />
            {pares.map((p, i) => p.img && (
              <span key={i} className="cal__num" style={{ left: `${p.img[0] * 100}%`, top: `${p.img[1] * 100}%`, background: COLORES[i % COLORES.length] }}>{i + 1}</span>
            ))}
          </div>
          <svg className="cal__plano" ref={plano} viewBox={`-0.5 -0.5 ${W + 1} ${F + 1}`} onClick={clickPlano}>
            <rect x={0} y={0} width={W} height={F} className="cal__terreno" />
            {paredesDelPiso(floor).map((p) => (
              <line key={p.id} x1={p.inicio[0]} y1={p.inicio[1]} x2={p.fin[0]} y2={p.fin[1]} className="cal__pared" />
            ))}
            {etiquetas(floor).map((e) => (
              <text key={e.nombre} x={e.x} y={e.z} className="cal__ambiente">{e.nombre}</text>
            ))}
            {pl && (
              <g className="cal__cam">
                <line x1={pl.position[0]} y1={pl.position[2]} x2={pl.position[0] + Math.sin((pl.yaw * Math.PI) / 180) * 1.5} y2={pl.position[2] + Math.cos((pl.yaw * Math.PI) / 180) * 1.5} />
                <circle cx={pl.position[0]} cy={pl.position[2]} r={0.25} />
              </g>
            )}
            {pares.map((p, i) => p.plan && (
              <g key={i}>
                <circle cx={p.plan[0]} cy={p.plan[1]} r={0.22} style={{ fill: COLORES[i % COLORES.length] }} />
                <text x={p.plan[0]} y={p.plan[1] + 0.12} className="cal__n">{i + 1}</text>
              </g>
            ))}
            {hoverPlan && (
              <g className="cal__hover">
                <circle cx={hoverPlan[0]} cy={hoverPlan[1]} r={0.3} />
                <line x1={hoverPlan[0] - 0.6} y1={hoverPlan[1]} x2={hoverPlan[0] + 0.6} y2={hoverPlan[1]} />
                <line x1={hoverPlan[0]} y1={hoverPlan[1] - 0.6} x2={hoverPlan[0]} y2={hoverPlan[1] + 0.6} />
              </g>
            )}
            <text x={W / 2} y={F + 0.4} className="cal__calle">calle ↓</text>
          </svg>
        </div>
        <ol className="cal__pares">
          {pares.map((p, i) => (
            <li key={i}>
              <span className="cal__dot" style={{ background: COLORES[i % COLORES.length] }}>{i + 1}</span>
              foto {p.img ? '✓' : '—'} · plano {p.plan ? `✓ (${p.plan[0].toFixed(2)}, ${p.plan[1].toFixed(2)} m)` : '—'}
              <button className="icon-btn" onClick={() => setPares((ps) => ps.filter((_, j) => j !== i))} aria-label={`Quitar el punto ${i + 1}`}>
                <Icon name="close" size={14} />
              </button>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}
