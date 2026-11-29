import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import type { Vector3 } from 'three';
import { api, cameraCondition, type Camera, type CheckInfo, type Placement } from './api';
import { CameraTile } from './components/CameraTile';
import { CameraCards } from './components/CameraCards';
import type { FiltroPiso } from './components/House3D';

// Three.js pesa ~1 MB: se descarga solo al entrar a la vista 3D.
const House3D = lazy(() => import('./components/House3D').then((m) => ({ default: m.House3D })));
import { Icon } from './components/Icon';
import { UpdateGate } from './components/Gates';
import { SearchButton, SearchCenter } from './search/SearchCenter';
import { search, useSearch } from './search/store';
import { VisitorGate } from './components/VisitorGate';
import { ErrorBoundary } from './components/ErrorBoundary';
import { VisitorsView } from './components/VisitorsView';
import { ServerView } from './components/ServerView';
import { deviceId, inferDeviceType, isMobileOrTablet, platformLabel, setDeviceId } from './device';
import type { Device } from './api';

type View = '3d' | 'cards' | 'visitors' | 'server';

const VIEWS: { id: View; label: string; icon: string }[] = [
  { id: '3d', label: 'Casa 3D', icon: 'cube' },
  { id: 'cards', label: 'Cámaras', icon: 'grid' },
  { id: 'visitors', label: 'Visitantes', icon: 'users' },
  { id: 'server', label: 'Servidor', icon: 'server' },
];

/** Preferencias de este navegador (vista y cámaras abiertas). Si no hay almacenamiento, no pasa nada. */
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

export default function App() {
  const [cameras, setCameras] = useState<Camera[]>([]);
  const [loadError, setLoadError] = useState('');
  const [check, setCheck] = useState<CheckInfo | null>(null);
  const [view, setView] = useState<View>(() => leer('view', '3d'));
  const [openIds, setOpenIds] = useState<string[]>(() => leer('open', []));
  const [expanded, setExpanded] = useState<string | null>(null);
  const [filtro, setFiltro] = useState<FiltroPiso>('todo');
  // Pantallas con video en vivo en el 3D: encendidas en computador, apagadas en celular (batería).
  const [pantallas, setPantallas] = useState<boolean>(() => leer('pantallas', !isMobileOrTablet()));
  const [editing, setEditing] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Placement | null>(null);
  const [saving, setSaving] = useState(false);
  const vistaRef = useRef<{ general: () => void; planta: () => void } | null>(null);
  const [me, setMe] = useState<Device | null>(null);
  const { house } = useSearch();
  // "Ver en la casa" desde una búsqueda: se pasa a la vista 3D.
  useEffect(() => {
    if (house) setView('3d');
  }, [house]);

  // Al abrir: registrar este dispositivo (nombre, IP, MAC) en el servidor.
  useEffect(() => {
    api
      .hello({ device_id: deviceId(), suggested_type: inferDeviceType(), platform: platformLabel() })
      .then((d) => {
        if (d.id !== deviceId()) setDeviceId(d.id); // reconocido por la MAC: se recupera su identidad
        setMe(d);
      })
      .catch(() => undefined);
  }, []);

  const load = useCallback(() => {
    api
      .cameras()
      .then(({ cameras: c, check: k }) => {
        setCameras(c);
        setCheck(k);
        setLoadError('');
        // Las apagadas no se abren (si quedaron abiertas de antes, se cierran).
        setOpenIds((ids) => ids.filter((id) => c.some((x) => x.id === id && x.enabled)));
      })
      .catch((e) => setLoadError(e.message));
  }, []);

  useEffect(load, [load]);
  // La señal se revisa en el servidor cada 15 min; la lista se refresca cada 2 min.
  useEffect(() => {
    const t = window.setInterval(load, 2 * 60 * 1000);
    return () => window.clearInterval(t);
  }, [load]);

  const checkNow = async () => {
    await api.checkNow().catch(() => undefined);
    setCheck((k) => (k ? { ...k, running: true } : k));
    // Revisar todas tarda ~10-30 s.
    window.setTimeout(load, 12000);
    window.setTimeout(load, 35000);
  };
  useEffect(() => guardar('view', view), [view]);
  useEffect(() => guardar('open', openIds), [openIds]);
  useEffect(() => guardar('pantallas', pantallas), [pantallas]);

  const toggle = (id: string) => {
    if (!cameras.find((c) => c.id === id)?.enabled) return;
    setOpenIds((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));
  };

  const close = (id: string) => {
    setOpenIds((ids) => ids.filter((x) => x !== id));
    if (expanded === id) setExpanded(null);
  };

  // ---- Ubicar cámaras en el modelo
  const startEdit = (id: string) => {
    const c = cameras.find((x) => x.id === id);
    setEditId(id);
    setDraft(c?.placement ?? { position: [3.75, 2.4, 10], yaw: 0, pitch: -25, fov: 90 });
  };
  const stopEdit = () => {
    setEditing(false);
    setEditId(null);
    setDraft(null);
  };
  const onMarkerClick = (id: string) => (editing ? startEdit(id) : toggle(id));
  const onPickPoint = (p: Vector3, superficie: string, normal: Vector3 | null) => {
    if (!editId || !draft) return;
    if (superficie === 'pared' && normal) {
      // En una pared: se pega a ella y mira hacia el lado de donde se hizo clic.
      const pos = p.clone().add(normal.clone().multiplyScalar(0.15));
      const yaw = (Math.atan2(normal.x, normal.z) * 180) / Math.PI;
      setDraft({ ...draft, position: [pos.x, pos.y, pos.z], yaw: Math.round(yaw) });
    } else {
      const alto = p.y > 1 ? 1.6 : 2.4;
      setDraft({ ...draft, position: [p.x, p.y + alto, p.z] });
    }
  };
  const save = async () => {
    if (!editId || !draft) return;
    setSaving(true);
    try {
      const r = await api.savePlacement(editId, draft);
      setCameras((cs) => cs.map((c) => (c.id === editId ? { ...c, placement: r.placement } : c)));
      setEditId(null);
      setDraft(null);
    } catch (e) {
      alert(`No se pudo guardar: ${(e as Error).message}`);
    } finally {
      setSaving(false);
    }
  };
  const reset = async () => {
    if (!editId) return;
    const r = await api.resetPlacement(editId);
    setCameras((cs) => cs.map((c) => (c.id === editId ? { ...c, placement: r.placement } : c)));
    setDraft(r.placement);
  };

  const open = openIds.map((id) => cameras.find((c) => c.id === id)).filter(Boolean) as Camera[];
  const editCam = cameras.find((c) => c.id === editId);

  const dock = open.length > 0 && (
    <section className={`dock dock--${Math.min(open.length, 4)} ${expanded ? 'dock--has-expanded' : ''}`} aria-label="Cámaras abiertas">
      {open.map((c) => (
        <CameraTile
          key={c.id}
          camera={c}
          expanded={expanded === c.id}
          onToggleExpand={() => setExpanded((e) => (e === c.id ? null : c.id))}
          onClose={() => close(c.id)}
          onUnlocked={load}
        />
      ))}
    </section>
  );

  return (
    <div className={`app app--${view} ${open.length ? 'app--with-dock' : ''}`}>
      <header className="topbar">
        <div className="brand">
          <Icon name="home" size={20} />
          <span>Domo Home</span>
        </div>
        <nav className="tabs" role="tablist">
          {VIEWS.map((v) => (
            <button
              key={v.id}
              role="tab"
              aria-selected={view === v.id}
              className={`tab ${view === v.id ? 'tab--on' : ''}`}
              onClick={() => {
                setView(v.id);
                if (v.id !== '3d') stopEdit();
              }}
              title={v.label}
            >
              <Icon name={v.icon} size={16} /> <span className="tab__label">{v.label}</span>
            </button>
          ))}
          <SearchButton />
        </nav>
        <div className="topbar__right">
          <a className="tab" href="/monitor" title="Modo monitor: las cámaras en mosaico a pantalla completa, para un TV o monitor">
            <Icon name="tv" size={16} /> <span className="tab__label">Monitor</span>
          </a>
          {open.length > 0 && (view === '3d' || view === 'cards') && (
            <button className="link-btn" onClick={() => { setOpenIds([]); setExpanded(null); }}>
              Cerrar {open.length === 1 ? 'la cámara' : `las ${open.length}`}
            </button>
          )}
        </div>
      </header>

      {loadError && (
        <div className="banner">
          No se pudo cargar la lista de cámaras ({loadError}). <button className="link-btn" onClick={load}>Reintentar</button>
        </div>
      )}

      {view === '3d' ? (
        <main className="split">
          <div className="stage">
            <ErrorBoundary
              fallback={(err) => (
                <div className="stage__loading">
                  <p>Este dispositivo no pudo dibujar la casa en 3D{/WebGL/i.test(err.message) ? ' (WebGL no disponible)' : ''}.</p>
                  <button className="btn btn--primary" onClick={() => setView('cards')}>Ver las cámaras en lista</button>
                </div>
              )}
            >
            <Suspense fallback={<div className="stage__loading"><span className="spinner" /> Cargando la casa…</div>}>
            <House3D
              cameras={cameras}
              openIds={openIds}
              filtro={filtro}
              editing={editing}
              editId={editId}
              draft={draft}
              onMarkerClick={onMarkerClick}
              onPickPoint={onPickPoint}
              vistaRef={vistaRef}
              marks={house?.marks}
              pantallas={pantallas}
            />
            </Suspense>
            </ErrorBoundary>
            {house && (
              <div className="hbanner">
                <Icon name="search" size={14} /> {house.title} · {house.marks.length} {house.marks.length === 1 ? 'ubicado' : 'ubicados'}
                <button className="link-btn" onClick={() => search.open({ kind: 'detail', id: house.searchId })}>Ver fotos</button>
                <button className="icon-btn" onClick={() => search.clearHouse()} aria-label="Quitar de la casa" title="Quitar de la casa">
                  <Icon name="close" size={14} />
                </button>
              </div>
            )}
            <div className="stage__tools">
              <div className="seg" role="radiogroup" aria-label="Piso">
                {([['todo', 'Todo'], [1, 'Piso 1'], [2, 'Piso 2']] as [FiltroPiso, string][]).map(([f, n]) => (
                  <button key={n} role="radio" aria-checked={filtro === f} className={filtro === f ? 'on' : ''} onClick={() => setFiltro(f)}>
                    {n}
                  </button>
                ))}
              </div>
              <button
                className={`tool-btn ${pantallas ? 'tool-btn--on' : ''}`}
                onClick={() => setPantallas((v) => !v)}
                title="Mostrar el video en vivo de cada cámara en el modelo (gasta más batería y datos)"
              >
                <Icon name="tv" size={16} /> Pantallas
              </button>
              <button className={`tool-btn ${editing ? 'tool-btn--on' : ''}`} onClick={() => (editing ? stopEdit() : setEditing(true))}>
                <Icon name="pin" size={16} /> {editing ? 'Terminar de ubicar' : 'Ubicar cámaras'}
              </button>
            </div>

            {!editing && (
              <p className="hint">
                Toca una cámara para verla en vivo · puedes abrir varias · arrastra para girar, rueda o pellizco para acercar
              </p>
            )}

            {editing && (
              <div className="editor">
                {!editCam || !draft ? (
                  <p>Toca la cámara que quieres mover.</p>
                ) : (
                  <>
                    <div className="editor__head">
                      <strong>{editCam.name}</strong>
                      <small>Toca el piso o una pared para moverla</small>
                    </div>
                    <Slider label="Altura" min={0.2} max={5} step={0.05} unit=" m" value={draft.position[1]}
                      onChange={(v) => setDraft({ ...draft, position: [draft.position[0], v, draft.position[2]] })} />
                    <Slider label="Hacia dónde mira" min={-180} max={180} step={1} unit="°" value={draft.yaw}
                      onChange={(v) => setDraft({ ...draft, yaw: v })} />
                    <Slider label="Inclinación" min={-90} max={30} step={1} unit="°" value={draft.pitch}
                      onChange={(v) => setDraft({ ...draft, pitch: v })} />
                    <Slider label="Ángulo de visión" min={30} max={150} step={1} unit="°" value={draft.fov}
                      onChange={(v) => setDraft({ ...draft, fov: v })} />
                    <div className="editor__actions">
                      <button className="btn btn--primary" onClick={save} disabled={saving}>{saving ? 'Guardando…' : 'Guardar'}</button>
                      <button className="btn" onClick={() => { setEditId(null); setDraft(null); }}>Cancelar</button>
                      <button className="btn btn--ghost" onClick={reset} title="Volver a la ubicación de config/cameras.json">Restablecer</button>
                      <button className="btn btn--ghost" onClick={() => search.open({ kind: 'calibrate', camera: editId! })} title="Tocar puntos del piso en la foto y en el plano para ubicar con precisión lo que ve la cámara">
                        Calibrar piso
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
          {dock || (
            <aside className="empty-dock">
              <Icon name="camera" size={28} />
              <p>Elige una cámara en el modelo para verla en vivo.</p>
              <ul>
                {cameras.map((c) => (
                  <li key={c.id} className={cameraCondition(c) !== 'ok' ? 'off' : ''}>
                    <button className="link-btn" onClick={() => toggle(c.id)} disabled={!c.enabled}>{c.name}</button>
                    <small>{c.location}</small>
                  </li>
                ))}
              </ul>
            </aside>
          )}
        </main>
      ) : view === 'visitors' ? (
        <main className="list">
          <h2 className="section-title">Quién ha entrado</h2>
          <VisitorsView />
        </main>
      ) : view === 'server' ? (
        <main className="list">
          <h2 className="section-title">Estado del servidor</h2>
          <ServerView />
        </main>
      ) : (
        <main className="list">
          {dock}
          <div className="list__head">
            <h2 className="section-title">Todas las cámaras</h2>
            <small>
              {check?.running
                ? 'Revisando la señal de las cámaras…'
                : check?.last_run
                  ? `Señal revisada ${new Date(check.last_run * 1000).toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' })} · se revisa cada hora · `
                  : 'Señal aún sin revisar · '}
              {!check?.running && <button className="link-btn" onClick={checkNow}>Revisar ahora</button>}
            </small>
          </div>
          <CameraCards cameras={cameras} openIds={openIds} onToggle={toggle} />
        </main>
      )}
      {me?.needs_name && <VisitorGate device={me} onDone={setMe} />}
      <SearchCenter />
      <UpdateGate />
    </div>
  );
}

function Slider({ label, min, max, step, unit, value, onChange }: {
  label: string; min: number; max: number; step: number; unit: string; value: number; onChange: (v: number) => void;
}) {
  return (
    <label className="slider">
      <span>{label}</span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
      <output>{Number.isInteger(step) ? Math.round(value) : value.toFixed(2)}{unit}</output>
    </label>
  );
}
