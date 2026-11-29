import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type PtzCalibration, type PtzStatus } from '../api';

/**
 * Giro de la Tapo C210 con brújula.
 *
 * Rumbo en grados: 0° = posición x=0 de ONVIF, positivo hacia la derecha (horario visto
 * desde arriba). Medido: 1 unidad ONVIF ≈ 167°, el recorrido va de −167° a +167° y entre
 * medio queda un tope de ~26° que la cámara no alcanza. Como el giro es absoluto, si el
 * destino queda "del otro lado" la cámara da la vuelta larga sola.
 */
export function PtzControls({ cameraId, cal, refresh }: { cameraId: string; cal: PtzCalibration; refresh: number }) {
  const [pos, setPos] = useState<PtzStatus | null>(null);
  const [target, setTarget] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const dial = useRef<SVGSVGElement>(null);
  const dragging = useRef(false);

  const limit = cal.pan_deg_per_unit; // grados a cada lado
  const toHeading = (x: number) => -x * cal.pan_deg_per_unit;
  const toX = (h: number) => -h / cal.pan_deg_per_unit;
  const hfov = (cal.pan_deg_per_unit / cal.pan_widths_per_unit) | 0;

  const load = useCallback(() => {
    api
      .ptzStatus(cameraId)
      .then((p) => {
        setPos(p);
        setError('');
      })
      .catch((e) => setError(e.message));
  }, [cameraId]);

  useEffect(() => {
    load();
    const t = window.setInterval(() => document.visibilityState === 'visible' && load(), 2000);
    return () => window.clearInterval(t);
  }, [load]);

  useEffect(() => {
    if (refresh) {
      window.setTimeout(load, 700);
      window.setTimeout(load, 2000);
    }
  }, [refresh, load]);

  const send = async (body: Record<string, unknown>, after?: string) => {
    setBusy(true);
    try {
      await api.ptz(cameraId, body);
      setError('');
      if (after) {
        setMsg(after);
        window.setTimeout(() => setMsg(''), 2500);
      }
      window.setTimeout(load, 600);
      window.setTimeout(load, 2500);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  /** Rumbo normalizado a (−180, 180]. */
  const norm = (h: number) => {
    let a = ((h + 180) % 360 + 360) % 360 - 180;
    if (a === -180) a = 180;
    return a;
  };

  const goHeading = (h: number) => {
    let a = norm(h);
    let note = '';
    if (Math.abs(a) > limit) {
      a = Math.sign(a) * limit;
      note = 'Hasta el tope: la cámara no alcanza a mirar justo hacia allá';
    }
    setTarget(a);
    window.setTimeout(() => setTarget(null), 4000);
    send({ action: 'goto', x: toX(a) }, note);
  };

  const turn = (deg: number) => {
    if (!pos) return;
    goHeading(toHeading(pos.x) + deg);
  };

  // Ángulo del puntero sobre la brújula (0° arriba, horario).
  const angleAt = (e: React.PointerEvent) => {
    const r = dial.current!.getBoundingClientRect();
    const dx = e.clientX - (r.left + r.width / 2);
    const dy = e.clientY - (r.top + r.height / 2);
    return (Math.atan2(dx, -dy) * 180) / Math.PI;
  };

  const heading = pos ? toHeading(pos.x) : null;
  const fixedHeading = pos?.fixed ? toHeading(pos.fixed.x) : null;
  const tiltPct = pos ? Math.round(((pos.y + 1) / 2) * 100) : null;

  // Geometría de la brújula
  const R = 46;
  const C = 56;
  const pt = (deg: number, r = R) => {
    const a = (deg * Math.PI) / 180;
    return [C + r * Math.sin(a), C - r * Math.cos(a)];
  };
  const arc = (a0: number, a1: number, r = R) => {
    const [x0, y0] = pt(a0, r);
    const [x1, y1] = pt(a1, r);
    return `M ${x0} ${y0} A ${r} ${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${x1} ${y1}`;
  };
  const wedge = (h: number) => {
    const [x0, y0] = pt(h - hfov / 2, R - 4);
    const [x1, y1] = pt(h + hfov / 2, R - 4);
    return `M ${C} ${C} L ${x0} ${y0} A ${R - 4} ${R - 4} 0 0 1 ${x1} ${y1} Z`;
  };

  return (
    <div className="ptz2">
      <svg
        ref={dial}
        className="ptz2__dial"
        viewBox="0 0 112 112"
        role="slider"
        aria-label="Dirección de la cámara"
        aria-valuemin={-limit}
        aria-valuemax={limit}
        aria-valuenow={heading ?? 0}
        onPointerDown={(e) => {
          dragging.current = true;
          (e.target as Element).setPointerCapture?.(e.pointerId);
          setTarget(norm(angleAt(e)));
        }}
        onPointerMove={(e) => dragging.current && setTarget(norm(angleAt(e)))}
        onPointerUp={(e) => {
          if (!dragging.current) return;
          dragging.current = false;
          goHeading(angleAt(e));
        }}
      >
        <circle cx={C} cy={C} r={R + 6} className="ptz2__bg" />
        {/* Recorrido posible y tope */}
        <path d={arc(-limit, limit)} className="ptz2__range" />
        <path d={arc(limit, 360 - limit)} className="ptz2__dead" />
        {[0, 90, 180, 270].map((d) => {
          const [x, y] = pt(d, R + 1);
          return <circle key={d} cx={x} cy={y} r={1.6} className="ptz2__tick" />;
        })}
        {heading !== null && <path d={wedge(heading)} className="ptz2__fov" />}
        {target !== null && <path d={wedge(target)} className="ptz2__target" />}
        {fixedHeading !== null && (() => {
          const [x, y] = pt(fixedHeading, R + 6);
          return <circle cx={x} cy={y} r={3.2} className="ptz2__fixed" />;
        })()}
        {heading !== null && (() => {
          const [x, y] = pt(heading, R - 8);
          return <line x1={C} y1={C} x2={x} y2={y} className="ptz2__needle" />;
        })()}
        <circle cx={C} cy={C} r={4} className="ptz2__hub" />
        <text x={C} y={C + 20} className="ptz2__deg">{heading === null ? '—' : `${Math.round(heading)}°`}</text>
      </svg>

      <div className="ptz2__side">
        <div className="ptz2__row">
          <button className="btn btn--sm" onClick={() => turn(-90)} disabled={busy || !pos}>⟲ 90°</button>
          <button className="btn btn--sm" onClick={() => turn(180)} disabled={busy || !pos}>180°</button>
          <button className="btn btn--sm" onClick={() => turn(90)} disabled={busy || !pos}>90° ⟳</button>
        </div>
        <label className="ptz2__tilt">
          <span>Inclinación</span>
          <input
            type="range"
            min={-1}
            max={1}
            step={0.05}
            value={pos?.y ?? 0}
            disabled={!pos}
            onChange={(e) => pos && setPos({ ...pos, y: Number(e.target.value) })}
            onPointerUp={(e) => pos && send({ action: 'goto', x: pos.x, y: Number((e.target as HTMLInputElement).value) })}
            onKeyUp={(e) => pos && send({ action: 'goto', x: pos.x, y: Number((e.target as HTMLInputElement).value) })}
          />
          <output>{tiltPct === null ? '—' : `${tiltPct}%`}</output>
        </label>
        <div className="ptz2__row">
          <button className="btn btn--sm" onClick={() => send({ action: 'fix' }, 'Posición fijada')} disabled={busy || !pos} title="Guarda esta posición para volver a ella después">
            📌 Fijar aquí
          </button>
          <button
            className="btn btn--sm btn--primary"
            onClick={() => send({ action: 'return' }, 'Volviendo a la posición fijada')}
            disabled={busy || !pos?.fixed}
            title={pos?.fixed ? 'Vuelve a la posición fijada' : 'Primero fija una posición'}
          >
            ↩ Volver a lo fijado
          </button>
        </div>
        <small className="ptz2__help">
          Toca la brújula para mirar hacia allá · arrastra el video para ajustar · flechas del teclado (Shift = 45°)
        </small>
        {msg && <small className="ptz2__msg">{msg}</small>}
        {error && <small className="ptz__error">{error}</small>}
      </div>
    </div>
  );
}
