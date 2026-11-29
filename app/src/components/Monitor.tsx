import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api, cameraCondition, CONDITION_LABEL, type Camera, type Device } from '../api';
import { deviceId, inferDeviceType, platformLabel, setDeviceId } from '../device';
import { applyUpdate, onUpdate, updateWaiting } from '../pwa';
import { loadPlayer, watchStats, type DomoVideoElement } from '../video/go2rtcVideo';
import { Icon } from './Icon';
import { LockForm } from './LockForm';
import { VisitorGate } from './VisitorGate';
import { SearchButton, SearchCenter } from '../search/SearchCenter';
import { search, useSearch } from '../search/store';

/**
 * Modo Monitor / TV: un mosaico con las cámaras elegidas ocupando toda la pantalla, pensado
 * para dejar un TV o un monitor vigilando. Se abre en /monitor (o /tv).
 *
 * - El mosaico elige cuántas columnas usar para que cada imagen quede lo más grande posible
 *   según el tamaño de la pantalla (las cámaras son 16:9).
 * - Control remoto o teclado: flechas para moverse, OK/Enter para ver una sola en grande,
 *   Atrás/Esc para volver, números 1-9 para ir directo a una cámara y 0 para el mosaico.
 *   Con una sola en grande, las flechas giran la Tapo.
 * - Las cámaras elegidas quedan en la dirección (?c=entrada,fondo) para guardarla de favorito.
 * - Pide que la pantalla no se apague, se actualiza sola y se recarga cada 6 h (los
 *   navegadores de los TV acumulan memoria con horas de video).
 */

type Fit = 'contain' | 'cover';
type Quality = 'auto' | 'hd' | 'sd';

const AR = 16 / 9;
const GAP = 4;
const HIDE_UI_AFTER = 4000;
const RELOAD_EVERY = 6 * 60 * 60 * 1000;
const BACK_KEYS = new Set(['Escape', 'Backspace', 'GoBack', 'BrowserBack']);

function leer<T>(clave: string, defecto: T): T {
  try {
    const v = localStorage.getItem(`domo-home:${clave}`);
    return v ? (JSON.parse(v) as T) : defecto;
  } catch {
    return defecto;
  }
}
function guardar(clave: string, valor: unknown) {
  try {
    localStorage.setItem(`domo-home:${clave}`, JSON.stringify(valor));
  } catch {
    /* sin almacenamiento */
  }
}

/** Cámaras pedidas en la dirección (?c=a,b), si las hay. */
function desdeUrl(): string[] | null {
  const c = new URLSearchParams(location.search).get('c');
  return c ? c.split(',').map((x) => x.trim()).filter(Boolean) : null;
}

/** Columnas y filas que dejan cada imagen 16:9 lo más grande posible en W×H. */
export function mejorGrilla(n: number, W: number, H: number) {
  let best = { cols: 1, rows: 1, w: 0, h: 0 };
  for (let cols = 1; cols <= Math.max(1, n); cols++) {
    const rows = Math.ceil(n / cols);
    const cw = (W - GAP * (cols - 1)) / cols;
    const ch = (H - GAP * (rows - 1)) / rows;
    const w = Math.min(cw, ch * AR);
    if (w > best.w) best = { cols, rows, w, h: w / AR };
  }
  return best;
}

export function Monitor() {
  const [cameras, setCameras] = useState<Camera[]>([]);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<string[] | null>(() => desdeUrl() ?? leer<string[] | null>('monitor:cams', null));
  const [fit, setFit] = useState<Fit>(() => leer('monitor:fit', 'contain'));
  const [quality, setQuality] = useState<Quality>(() => leer('monitor:quality', 'auto'));
  const [solo, setSolo] = useState<string | null>(null);
  const [focus, setFocus] = useState(0);
  const [ui, setUi] = useState(true);
  const [picker, setPicker] = useState(false);
  const [me, setMe] = useState<Device | null>(null);
  const [size, setSize] = useState({ w: window.innerWidth, h: window.innerHeight });
  const area = useRef<HTMLDivElement>(null);
  const hideTimer = useRef(0);

  // ---- datos
  useEffect(() => {
    api
      .hello({ device_id: deviceId(), suggested_type: inferDeviceType(), platform: platformLabel() })
      .then((d) => {
        if (d.id !== deviceId()) setDeviceId(d.id);
        setMe(d);
      })
      .catch(() => undefined);
  }, []);

  const load = useCallback(() => {
    api
      .cameras()
      .then(({ cameras: c }) => {
        setCameras(c);
        setError('');
      })
      .catch((e) => setError((e as Error).message));
  }, []);
  useEffect(() => {
    load();
    const t = window.setInterval(load, 2 * 60 * 1000);
    return () => window.clearInterval(t);
  }, [load]);

  const enabled = cameras.filter((c) => c.enabled);
  const shown = useMemo(
    () => (selected ? enabled.filter((c) => selected.includes(c.id)) : enabled),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [cameras, selected],
  );

  // ---- preferencias y dirección
  useEffect(() => guardar('monitor:fit', fit), [fit]);
  useEffect(() => guardar('monitor:quality', quality), [quality]);
  useEffect(() => {
    guardar('monitor:cams', selected);
    const url = selected ? `${location.pathname}?c=${selected.join(',')}` : location.pathname;
    history.replaceState(null, '', url);
  }, [selected]);
  useEffect(() => {
    if (focus >= shown.length) setFocus(Math.max(0, shown.length - 1));
    if (solo && !shown.some((c) => c.id === solo)) setSolo(null);
  }, [shown, focus, solo]);

  // ---- tamaño de la pantalla
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // ---- pantalla siempre encendida, actualización y recarga periódica
  useEffect(() => {
    type WakeLock = { release: () => Promise<void> };
    const nav = navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<WakeLock> } };
    let lock: WakeLock | null = null;
    const pedir = () => {
      if (document.visibilityState === 'visible') nav.wakeLock?.request('screen').then((l) => (lock = l)).catch(() => undefined);
    };
    pedir();
    document.addEventListener('visibilitychange', pedir);
    return () => {
      document.removeEventListener('visibilitychange', pedir);
      lock?.release().catch(() => undefined);
    };
  }, []);
  useEffect(() => {
    // Nadie va a tocar "Actualizar" en un TV: se aplica sola.
    if (updateWaiting()) applyUpdate();
    return onUpdate(() => applyUpdate());
  }, []);
  useEffect(() => {
    const t = window.setTimeout(() => location.reload(), RELOAD_EVERY);
    return () => window.clearTimeout(t);
  }, []);

  // ---- controles visibles solo un rato después de mover el mouse o tocar una tecla
  const poke = useCallback(() => {
    setUi(true);
    window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => setUi(false), HIDE_UI_AFTER);
  }, []);
  useEffect(() => {
    poke();
    window.addEventListener('pointermove', poke);
    window.addEventListener('pointerdown', poke);
    return () => {
      window.removeEventListener('pointermove', poke);
      window.removeEventListener('pointerdown', poke);
      window.clearTimeout(hideTimer.current);
    };
  }, [poke]);

  const grid = mejorGrilla(shown.length, size.w, size.h);

  // ---- control remoto / teclado
  const ptz = (cam: Camera, dPan: number, dTilt: number) => {
    const cal = cam.ptz_calibration;
    if (!cam.ptz || !cal) return;
    api.ptz(cam.id, { action: 'move', dx: dPan / cal.pan_deg_per_unit, dy: dTilt / cal.tilt_deg_per_unit }).catch(() => undefined);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      poke();
      // Escribiendo un código, o con el panel de búsqueda abierto: las teclas no son atajos del monitor.
      if ((e.target as HTMLElement | null)?.tagName === 'INPUT' || search.get().panel) return;
      const back = BACK_KEYS.has(e.key) || e.keyCode === 461; // 461 = Atrás en el control de LG
      if (picker) {
        if (back) {
          e.preventDefault();
          setPicker(false);
        }
        return; // dentro del selector, las flechas mueven entre opciones
      }
      if (back) {
        e.preventDefault();
        if (solo) setSolo(null);
        return;
      }
      if (/^[0-9]$/.test(e.key)) {
        const n = Number(e.key);
        if (n === 0) setSolo(null);
        else if (shown[n - 1]) {
          setFocus(n - 1);
          setSolo(shown[n - 1].id);
        }
        return;
      }
      const soloCam = solo ? shown.find((c) => c.id === solo) : null;
      if (soloCam?.ptz) {
        const step = e.shiftKey ? 45 : 15;
        const m: Record<string, [number, number]> = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, 10], ArrowDown: [0, -10] };
        if (m[e.key]) {
          e.preventDefault();
          ptz(soloCam, ...m[e.key]);
          return;
        }
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        if (solo) setSolo(null);
        else if (shown[focus]) setSolo(shown[focus].id);
        return;
      }
      if (solo) {
        // Con una sola en grande (sin giro): izquierda/derecha pasan a la cámara anterior/siguiente.
        const i = shown.findIndex((c) => c.id === solo);
        const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
        if (d && i >= 0) {
          e.preventDefault();
          const j = (i + d + shown.length) % shown.length;
          setFocus(j);
          setSolo(shown[j].id);
        }
        return;
      }
      const d: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: grid.cols, ArrowUp: -grid.cols };
      if (d[e.key] !== undefined) {
        e.preventDefault();
        setFocus((f) => Math.min(shown.length - 1, Math.max(0, f + d[e.key])));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const fullscreen = () => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => undefined);
    else document.documentElement.requestFullscreen?.().catch(() => undefined);
  };

  const qualityFor = (soloMode: boolean): 'hd' | 'sd' => (quality === 'auto' ? (soloMode || shown.length <= 4 ? 'hd' : 'sd') : quality);
  const soloCam = solo ? shown.find((c) => c.id === solo) : null;
  const searchOpen = !!useSearch().panel;

  return (
    <div className={`mon mon--${fit} ${ui ? '' : 'mon--idle'}`}>
      <div className="mon__area" ref={area}>
        {error && <div className="mon__msg">No se pudo cargar la lista de cámaras ({error}). Se reintenta sola.</div>}
        {!error && cameras.length > 0 && shown.length === 0 && (
          <div className="mon__msg">
            No hay cámaras elegidas.
            <button className="btn btn--primary" onClick={() => setPicker(true)}>Elegir cámaras</button>
          </div>
        )}
        {soloCam ? (
          <div className="mon__grid" style={{ gridTemplateColumns: '1fr', gridTemplateRows: '1fr' }}>
            <MonitorTile key={`${soloCam.id}-${qualityFor(true)}`} camera={soloCam} quality={qualityFor(true)} index={shown.indexOf(soloCam)} focused={false} onOpen={() => setSolo(null)} onUnlocked={load} solo />
          </div>
        ) : (
          <div
            className="mon__grid"
            style={{
              gridTemplateColumns: `repeat(${grid.cols}, ${grid.w}px)`,
              gridTemplateRows: `repeat(${grid.rows}, ${grid.h}px)`,
              gap: GAP,
            }}
          >
            {shown.map((c, i) => (
              <MonitorTile
                key={`${c.id}-${qualityFor(false)}`}
                camera={c}
                quality={qualityFor(false)}
                index={i}
                focused={ui && i === focus}
                onUnlocked={load}
                onOpen={() => {
                  setFocus(i);
                  setSolo(c.id);
                }}
              />
            ))}
          </div>
        )}
      </div>

      {/* Con los controles ocultos, el primer toque solo los muestra (no abre ni cierra cámaras). */}
      {!ui && !picker && !searchOpen && <div className="mon__wake" onClick={poke} />}

      <div className="mon__bar" aria-hidden={!ui}>
        <a className="mon__btn" href="/" title="Volver a Domo Home">
          <Icon name="home" size={18} /> <span>Domo Home</span>
        </a>
        {soloCam && (
          <button className="mon__btn" onClick={() => setSolo(null)}>
            <Icon name="grid" size={18} /> <span>Todas</span>
          </button>
        )}
        <span className="mon__spacer" />
        <SearchButton className="mon__btn" />
        <button className="mon__btn" onClick={() => setPicker(true)}>
          <Icon name="camera" size={18} /> <span>Cámaras ({shown.length})</span>
        </button>
        <button className="mon__btn" onClick={() => setFit((f) => (f === 'contain' ? 'cover' : 'contain'))} title="Completa = se ve toda la imagen · Llenar = ocupa todo el cuadro, recortando bordes">
          <Icon name={fit === 'contain' ? 'shrink' : 'expand'} size={18} /> <span>{fit === 'contain' ? 'Imagen completa' : 'Llenar'}</span>
        </button>
        <button className="mon__btn" onClick={() => setQuality((q) => (q === 'auto' ? 'hd' : q === 'hd' ? 'sd' : 'auto'))} title="Automática: HD con hasta 4 cámaras, SD con más">
          <span>Calidad: {quality === 'auto' ? 'automática' : quality.toUpperCase()}</span>
        </button>
        {document.fullscreenEnabled && (
          <button className="mon__btn" onClick={fullscreen}>
            <Icon name="fullscreen" size={18} /> <span>Pantalla completa</span>
          </button>
        )}
      </div>

      {picker && (
        <Picker
          cameras={enabled}
          selected={selected ?? enabled.map((c) => c.id)}
          onChange={(ids) => setSelected(ids.length === enabled.length ? null : ids)}
          onClose={() => setPicker(false)}
        />
      )}
      <SearchCenter />
      {me?.needs_name && <VisitorGate device={me} onDone={setMe} />}
    </div>
  );
}

interface TileProps {
  camera: Camera;
  quality: 'hd' | 'sd';
  index: number;
  focused: boolean;
  onOpen: () => void;
  onUnlocked: () => void;
  solo?: boolean;
}

function MonitorTile(props: TileProps) {
  const { camera, index, focused, onOpen, onUnlocked } = props;
  if (camera.locked && !camera.access) {
    return (
      <div className={`mon__tile ${focused ? 'mon__tile--focus' : ''}`} onClick={onOpen}>
        <div className="mon__lock">
          <LockForm camera={camera} onUnlocked={onUnlocked} compact />
        </div>
        <div className="mon__label">
          <span className="mon__num">{index + 1}</span> {camera.name}
        </div>
      </div>
    );
  }
  return <LiveMonitorTile {...props} />;
}

function LiveMonitorTile({ camera, quality, index, focused, onOpen, solo = false }: TileProps) {
  const host = useRef<HTMLDivElement>(null);
  const [live, setLive] = useState(false);
  const [stalled, setStalled] = useState(false);

  useEffect(() => {
    let stop = () => {};
    let alive = true;
    let el: DomoVideoElement | null = null;
    loadPlayer()
      .then(() => {
        if (!alive || !host.current) return;
        el = document.createElement('domo-video') as DomoVideoElement;
        host.current.appendChild(el);
        el.src = api.streamUrl(quality === 'hd' ? camera.streams.hd : camera.streams.sd);
        let lastLive = performance.now();
        stop = watchStats(el, (s) => {
          if (s.fps && s.fps > 0.5) {
            lastLive = performance.now();
            setLive(true);
            setStalled(false);
          } else if (performance.now() - lastLive > 8000) {
            setStalled(true);
          }
        });
      })
      .catch(() => setStalled(true));
    return () => {
      alive = false;
      stop();
      el?.remove();
    };
  }, [camera.id, camera.streams.hd, camera.streams.sd, quality]);

  const cond = cameraCondition(camera);
  const msg = cond !== 'ok' ? CONDITION_LABEL[cond] : stalled ? 'Sin imagen · reconectando…' : !live ? 'Conectando…' : '';

  return (
    <div className={`mon__tile ${focused ? 'mon__tile--focus' : ''}`} onClick={onOpen} data-state={live && !stalled ? 'live' : 'wait'}>
      <div className="mon__video" ref={host} />
      <div className="mon__label">
        <span className="mon__num">{index + 1}</span> {camera.name}
        {solo && camera.ptz && <small> · gira la bola o usa las flechas</small>}
      </div>
      {msg && <div className="mon__state">{msg}</div>}
      {solo && camera.ptz && camera.ptz_calibration && <PtzBall camera={camera} />}
    </div>
  );
}

/**
 * Bola para girar la cámara (como un trackball): se arrastra la superficie de la bola y la
 * cámara gira en la misma dirección y en proporción a lo que se giró la bola. Mientras se
 * arrastra, se manda el giro acumulado cada 250 ms (una petición a la vez).
 */
const BALL_DEG_PER_PX = 0.6; // horizontal: 150 px de bola ≈ 90°
const BALL_TILT_PER_PX = 0.35;

function PtzBall({ camera }: { camera: Camera }) {
  const cal = camera.ptz_calibration!;
  const [roll, setRoll] = useState({ x: 0, y: 0 });
  const [active, setActive] = useState(false);
  const last = useRef<{ x: number; y: number; id: number } | null>(null);
  const pending = useRef({ pan: 0, tilt: 0 });
  const busy = useRef(false);

  const flush = useCallback(async () => {
    if (busy.current) return;
    const { pan, tilt } = pending.current;
    if (Math.abs(pan) < 0.5 && Math.abs(tilt) < 0.5) return;
    pending.current = { pan: 0, tilt: 0 };
    busy.current = true;
    try {
      await api.ptz(camera.id, { action: 'move', dx: pan / cal.pan_deg_per_unit, dy: tilt / cal.tilt_deg_per_unit });
    } catch {
      /* la próxima vuelta lo intenta de nuevo */
    } finally {
      busy.current = false;
    }
  }, [camera.id, cal]);

  useEffect(() => {
    if (!active) return;
    const t = window.setInterval(flush, 250);
    return () => window.clearInterval(t);
  }, [active, flush]);

  const stop = (e: React.SyntheticEvent) => e.stopPropagation();

  return (
    <div
      className={`ball ${active ? 'ball--active' : ''}`}
      style={{ '--bx': `${roll.x}px`, '--by': `${roll.y}px` } as React.CSSProperties}
      role="slider"
      aria-label={`Girar ${camera.name}`}
      title="Gira la bola para mover la cámara"
      onClick={stop}
      onPointerDown={(e) => {
        e.stopPropagation();
        (e.target as HTMLElement).setPointerCapture(e.pointerId);
        last.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
        setActive(true);
      }}
      onPointerMove={(e) => {
        const l = last.current;
        if (!l || l.id !== e.pointerId) return;
        const dx = e.clientX - l.x;
        const dy = e.clientY - l.y;
        last.current = { ...l, x: e.clientX, y: e.clientY };
        setRoll((r) => ({ x: r.x + dx, y: r.y + dy }));
        // Bola hacia la izquierda = mirar a la izquierda; hacia arriba = mirar arriba.
        pending.current.pan -= dx * BALL_DEG_PER_PX;
        pending.current.tilt -= dy * BALL_TILT_PER_PX;
      }}
      onPointerUp={() => {
        last.current = null;
        setActive(false);
        flush();
        window.setTimeout(flush, 300);
      }}
      onPointerCancel={() => {
        last.current = null;
        setActive(false);
      }}
    />
  );
}

function Picker({ cameras, selected, onChange, onClose }: {
  cameras: Camera[];
  selected: string[];
  onChange: (ids: string[]) => void;
  onClose: () => void;
}) {
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => first.current?.focus(), []);
  const toggle = (id: string) => {
    const next = selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id];
    // Se respeta el orden de config/cameras.json.
    onChange(cameras.map((c) => c.id).filter((x) => next.includes(x)));
  };
  return (
    <div className="gate" role="dialog" aria-modal="true" aria-labelledby="mon-pick" onClick={onClose}>
      <div
        className="gate__card mon__picker"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          // Flechas del control: pasar de una opción a otra.
          if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
          e.preventDefault();
          const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button'));
          const i = items.indexOf(document.activeElement as HTMLButtonElement);
          items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
        }}
      >
        <h1 id="mon-pick">Cámaras en el monitor</h1>
        <div className="mon__options">
          {cameras.map((c, i) => {
            const on = selected.includes(c.id);
            return (
              <button key={c.id} ref={i === 0 ? first : undefined} className={`mon__option ${on ? 'on' : ''}`} onClick={() => toggle(c.id)} aria-pressed={on}>
                <span className="mon__check">{on && <Icon name="check" size={16} />}</span>
                <span>
                  <strong>{c.name}</strong>
                  <small>{c.location}</small>
                </span>
              </button>
            );
          })}
        </div>
        <div className="editor__actions">
          <button className="btn" onClick={() => onChange(cameras.map((c) => c.id))}>Todas</button>
          <button className="btn btn--primary" onClick={onClose}>Listo</button>
        </div>
        <small className="mon__tip">
          Control: flechas para moverse · OK para ver una en grande · Atrás para volver · números 1-9 van directo a una cámara.
          Guarda esta dirección de favorito para abrir el monitor con estas cámaras.
        </small>
      </div>
    </div>
  );
}
