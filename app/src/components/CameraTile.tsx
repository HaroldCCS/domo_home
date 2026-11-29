import { useEffect, useRef, useState } from 'react';
import { api, type Camera } from '../api';
import { loadPlayer, watchStats, type DomoVideoElement, type VideoStats } from '../video/go2rtcVideo';
import { PtzControls } from './PtzControls';
import { Icon } from './Icon';
import { LockForm } from './LockForm';

type TileState = 'connecting' | 'live' | 'stalled' | 'error';

const ESTADOS: Record<TileState, string> = {
  connecting: 'Conectando…',
  live: 'En vivo',
  stalled: 'Sin imagen',
  error: 'Error',
};

interface Props {
  camera: Camera;
  onClose: () => void;
  expanded: boolean;
  onToggleExpand: () => void;
  /** Se escribió bien el código: recargar la lista de cámaras. */
  onUnlocked?: () => void;
}

export function CameraTile(props: Props) {
  const { camera } = props;
  if (camera.locked && !camera.access) {
    // Sin el código ni siquiera se abre la conexión de video (el servidor tampoco la dejaría).
    return (
      <article className="tile" data-state="locked">
        <header className="tile__bar">
          <span className="dot" aria-hidden />
          <strong className="tile__name">{camera.name}</strong>
          <div className="tile__actions">
            <button className="icon-btn" onClick={props.onClose} title="Cerrar" aria-label="Cerrar">
              <Icon name="close" />
            </button>
          </div>
        </header>
        <div className="tile__video">
          <LockForm camera={camera} onUnlocked={() => props.onUnlocked?.()} />
        </div>
      </article>
    );
  }
  return <LiveTile {...props} />;
}

function LiveTile({ camera, onClose, expanded, onToggleExpand }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const tile = useRef<HTMLElement>(null);
  const player = useRef<DomoVideoElement | null>(null);
  const [hd, setHd] = useState(camera.default_quality !== 'sd');
  const [state, setState] = useState<TileState>('connecting');
  const [detail, setDetail] = useState('');
  const [stats, setStats] = useState<VideoStats | null>(null);
  const [showStats, setShowStats] = useState(false);
  const [showPtz, setShowPtz] = useState(camera.ptz);
  const [ptzTick, setPtzTick] = useState(0);
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null);
  const [hint, setHint] = useState(camera.ptz);

  // Monta el reproductor de go2rtc. Cambiar de calidad = otro stream = otro reproductor.
  useEffect(() => {
    let stop = () => {};
    let alive = true;
    setState('connecting');
    setStats(null);
    loadPlayer()
      .then(() => {
        if (!alive || !host.current) return;
        const el = document.createElement('domo-video') as DomoVideoElement;
        host.current.appendChild(el);
        el.src = api.streamUrl(hd ? camera.streams.hd : camera.streams.sd);
        player.current = el;
        let lastLive = performance.now();
        stop = watchStats(el, (s) => {
          setStats(s);
          if (s.fps && s.fps > 0.5) {
            lastLive = performance.now();
            setState('live');
            setDetail('');
          } else if (performance.now() - lastLive > 8000) {
            setState((st) => (st === 'live' ? 'stalled' : st));
            setDetail(camera.keep_alive ? 'El servidor la está reconectando…' : 'Esperando video de la cámara…');
          }
        });
      })
      .catch(() => {
        setState('error');
        setDetail('No se pudo cargar el reproductor de video.');
      });
    return () => {
      alive = false;
      stop();
      player.current?.remove();
      player.current = null;
    };
  }, [camera.id, camera.streams.hd, camera.streams.sd, camera.keep_alive, hd]);

  const fullscreen = () => {
    const el = tile.current;
    if (!el) return;
    if (document.fullscreenElement) document.exitFullscreen();
    else if (el.requestFullscreen) el.requestFullscreen();
    else (player.current?.video as HTMLVideoElement & { webkitEnterFullscreen?: () => void })?.webkitEnterFullscreen?.();
  };

  // ---- Giro arrastrando la imagen (solo cámaras con PTZ)
  const cal = camera.ptz_calibration;
  const start = useRef<{ x: number; y: number; id: number } | null>(null);
  const lastTap = useRef(0);

  /** Área real de la imagen (el video se dibuja con object-fit: contain). */
  const imageRect = () => {
    const v = player.current?.video;
    const r = host.current!.getBoundingClientRect();
    const ar = v && v.videoWidth && v.videoHeight ? v.videoWidth / v.videoHeight : 16 / 9;
    let w = r.width;
    let h = r.width / ar;
    if (h > r.height) {
      h = r.height;
      w = h * ar;
    }
    return { left: r.left + (r.width - w) / 2, top: r.top + (r.height - h) / 2, w, h };
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (!camera.ptz) return;
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    start.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
    setHint(false);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!start.current || start.current.id !== e.pointerId) return;
    setDrag({ x: e.clientX - start.current.x, y: e.clientY - start.current.y });
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const s = start.current;
    start.current = null;
    if (!s || !cal) return;
    const dx = e.clientX - s.x;
    const dy = e.clientY - s.y;
    const r = imageRect();
    if (Math.abs(dx) < 8 && Math.abs(dy) < 8) {
      setDrag(null);
      // Doble toque / doble clic: centrar ese punto.
      const now = performance.now();
      if (now - lastTap.current < 350) {
        const fx = (e.clientX - r.left) / r.w;
        const fy = (e.clientY - r.top) / r.h;
        if (fx >= 0 && fx <= 1 && fy >= 0 && fy <= 1) {
          api.ptz(camera.id, { action: 'center', fx, fy }).then(() => setPtzTick((t) => t + 1)).catch(() => undefined);
        }
        lastTap.current = 0;
      } else {
        lastTap.current = now;
      }
      return;
    }
    // La imagen sigue al dedo: arrastrar a la derecha gira la cámara a la izquierda (x ONVIF +).
    const moveX = dx / r.w / cal.pan_widths_per_unit;
    const moveY = dy / r.h / cal.tilt_heights_per_unit;
    api
      .ptz(camera.id, { action: 'move', dx: moveX, dy: moveY })
      .then(() => setPtzTick((t) => t + 1))
      .catch(() => undefined);
    // La imagen se queda corrida mientras la cámara llega (~1 s) y luego vuelve suave.
    window.setTimeout(() => setDrag(null), 900);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!camera.ptz || !cal) return;
    const step = e.shiftKey ? 45 : 15;
    const map: Record<string, [number, number]> = {
      ArrowLeft: [step, 0],
      ArrowRight: [-step, 0],
      ArrowUp: [0, 10],
      ArrowDown: [0, -10],
    };
    const m = map[e.key];
    if (!m) return;
    e.preventDefault();
    api
      .ptz(camera.id, { action: 'move', dx: m[0] / cal.pan_deg_per_unit, dy: m[1] / cal.tilt_deg_per_unit })
      .then(() => setPtzTick((t) => t + 1))
      .catch(() => undefined);
  };

  const fpsText = stats?.fps != null ? `${Math.round(stats.fps)} fps` : null;
  const warn = !!stats && stats.fps != null && (stats.dropped ?? 0) > 1;

  return (
    <article ref={tile} className={`tile ${expanded ? 'tile--expanded' : ''}`} data-state={state} tabIndex={camera.ptz ? 0 : -1} onKeyDown={onKeyDown}>
      <header className="tile__bar">
        <span className={`dot dot--${state === 'live' ? 'live' : state === 'connecting' ? 'connecting' : 'error'}`} aria-hidden />
        <strong className="tile__name">{camera.name}</strong>
        <span className="tile__state">{state === 'live' && stats?.mode ? stats.mode : ESTADOS[state]}</span>
        <div className="tile__actions">
          {state === 'live' && fpsText && (
            <button
              className={`fps ${warn ? 'fps--warn' : ''}`}
              onClick={() => setShowStats((v) => !v)}
              title="Cuadros por segundo que se dibujan. Toca para ver el detalle."
            >
              {fpsText}
            </button>
          )}
          <button className={`chip ${hd ? 'chip--on' : ''}`} onClick={() => setHd((v) => !v)} title="Calidad">
            {hd ? 'HD' : 'SD'}
          </button>
          {camera.ptz && (
            <button
              className={`icon-btn ${showPtz ? 'icon-btn--on' : ''}`}
              onClick={() => setShowPtz((v) => !v)}
              title="Controles de giro"
              aria-label="Controles de giro"
            >
              <Icon name="compass" />
            </button>
          )}
          <button className="icon-btn" onClick={onToggleExpand} title={expanded ? 'Reducir' : 'Ampliar'} aria-label="Ampliar">
            <Icon name={expanded ? 'shrink' : 'expand'} />
          </button>
          <button className="icon-btn" onClick={fullscreen} title="Pantalla completa" aria-label="Pantalla completa">
            <Icon name="fullscreen" />
          </button>
          <button className="icon-btn" onClick={onClose} title="Cerrar" aria-label="Cerrar">
            <Icon name="close" />
          </button>
        </div>
      </header>
      <div className="tile__video">
        <div
          ref={host}
          className={`tile__player ${drag ? '' : 'tile__player--settle'}`}
          style={drag ? { transform: `translate(${drag.x}px, ${drag.y}px)` } : undefined}
        />
        {camera.ptz && (
          <div
            className="tile__drag"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={() => {
              start.current = null;
              setDrag(null);
            }}
          />
        )}
        {camera.ptz && hint && state === 'live' && (
          <div className="tile__hint">Arrastra la imagen para girar · doble toque para centrar</div>
        )}
        {showStats && stats && <StatsPanel stats={stats} />}
        {state !== 'live' && (
          <div className="tile__overlay">
            {state === 'connecting' ? <span className="spinner" /> : null}
            <span>{ESTADOS[state]}</span>
            {detail && <small>{detail}</small>}
          </div>
        )}
      </div>
      {camera.ptz && showPtz && cal && <PtzControls cameraId={camera.id} cal={cal} refresh={ptzTick} />}
    </article>
  );
}

function StatsPanel({ stats }: { stats: VideoStats }) {
  const f = (v: number | null | undefined, d = 0) => (v === null || v === undefined ? '—' : v.toFixed(d));
  return (
    <dl className="stats">
      <dt>Modo</dt>
      <dd>{stats.mode ?? '—'}</dd>
      <dt>Imagen</dt>
      <dd>{stats.width ? `${stats.width}×${stats.height}` : '—'}</dd>
      <dt>Cuadros</dt>
      <dd>{f(stats.fps, 1)} fps</dd>
      <dt>Descartados</dt>
      <dd>{f(stats.dropped, 1)} /s</dd>
      {stats.mode === 'WebRTC' && (
        <>
          <dt>Colchón</dt>
          <dd>{f(stats.jitterMs)} ms</dd>
          <dt>Ida y vuelta</dt>
          <dd>{f(stats.rttMs)} ms</dd>
          <dt>Paquetes perdidos</dt>
          <dd>{stats.lost ?? '—'}</dd>
          <dt>Datos</dt>
          <dd>{f(stats.kbps)} kbps</dd>
        </>
      )}
    </dl>
  );
}
