import { useCallback, useEffect, useState } from 'react';
import { api, type DetectorWorker, type SearchDetail, type SearchEngine, type SearchSummary, type SearchTarget } from '../api';
import { Icon } from '../components/Icon';
import { running, search, useSearch } from './store';
import { Shot } from './Shot';
import { Calibrator } from './Calibrator';
import { dentroDelTerreno, habitacion } from '../modelo/lib/plano';
import type { HouseMark } from './store';

/**
 * Búsqueda de personas / gatos (server/search.py): selector, aviso en segundo plano,
 * resultado con recuadros e historial. Se monta una vez en la app y otra en el Monitor.
 */

const TARGET: Record<SearchTarget, { label: string; one: string; many: string; icon: string }> = {
  person: { label: 'Personas', one: 'persona', many: 'personas', icon: 'users' },
  cat: { label: 'Gatos', one: 'gato', many: 'gatos', icon: 'cat' },
};

const fecha = (t: number) =>
  new Date(t * 1000).toLocaleString('es-CO', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

export function bytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

const segundos = (ms: number | null) => (ms == null ? '' : ms < 10000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms / 1000)} s`);

/** "2 gatos" · "Ninguna persona" · "Entre 1 y 2 gatos". */
function cuantos(s: SearchSummary) {
  const t = TARGET[s.target];
  const sum = s.summary;
  if (!sum) return s.status === 'error' ? 'No se pudo analizar' : 'Analizando…';
  if (sum.max === 0) return s.target === 'person' ? 'Ninguna persona' : 'Ningún gato';
  const n = (k: number) => `${k} ${k === 1 ? t.one : t.many}`;
  const base = sum.min === sum.max ? n(sum.max) : `Entre ${sum.min} y ${n(sum.max)}`;
  return sum.identities?.length ? `${base} (${sum.identities.join(', ')})` : base;
}

function motor(e: SearchEngine | null) {
  if (!e) return '';
  const dev = e.device === 'mps' ? 'GPU de la Mac' : e.device === 'cuda' ? 'GPU' : 'CPU';
  return `${e.label} · ${e.model?.toUpperCase().replace('YOLO', 'YOLO ')} (Ultralytics ${e.ultralytics}) · ${e.imgsz} px · ${dev}`;
}

function estado(s: SearchSummary) {
  if (s.status === 'capturing') return 'Tomando las fotos…';
  if (s.status === 'queued') return 'En cola…';
  if (s.status === 'analyzing') return s.progress ? `Analizando ${s.progress.done}/${s.progress.total} · ${s.progress.worker}` : 'Analizando…';
  if (s.status === 'error') return s.error || 'Error';
  return cuantos(s);
}

export function SearchButton({ className = 'tab' }: { className?: string }) {
  const { tracked } = useSearch();
  const busy = tracked.some(running);
  return (
    <button className={className} onClick={() => search.open({ kind: 'menu' })} title="Buscar personas o gatos en todas las cámaras">
      <Icon name="search" size={16} /> <span className="tab__label">{busy ? 'Buscando…' : 'Buscar'}</span>
      {busy && <span className="spinner spinner--sm" />}
    </button>
  );
}

export function SearchCenter() {
  const { panel, tracked } = useSearch();

  useEffect(() => search.resume(), []);
  // Atrás / Esc cierran el panel antes que cualquier otra cosa (p. ej. el Monitor).
  useEffect(() => {
    if (!panel) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'GoBack' || e.keyCode === 461 || (e.key === 'Backspace' && (e.target as HTMLElement)?.tagName !== 'INPUT')) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (panel.kind === 'detail') search.open({ kind: 'history' });
        else if (panel.kind === 'calibrate') search.open(panel.back ?? null);
        else search.close();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [panel]);

  return (
    <>
      {tracked.length > 0 && (
        <div className="stoasts" aria-live="polite">
          {tracked.map((s) => (
            <div key={s.id} className={`stoast stoast--${s.status}`}>
              <Icon name={TARGET[s.target].icon} size={18} />
              <div className="stoast__body">
                <strong>{running(s) ? `Buscando ${TARGET[s.target].many}` : estado(s)}</strong>
                <small>{running(s) ? estado(s) : `${TARGET[s.target].label} · ${fecha(s.created_at)}`}</small>
              </div>
              {running(s) ? (
                <span className="spinner spinner--sm" />
              ) : (
                <>
                  {s.status === 'done' && (
                    <button
                      className="btn btn--primary btn--sm"
                      onClick={() => {
                        search.dismiss(s.id);
                        search.open({ kind: 'detail', id: s.id });
                      }}
                    >
                      Ver
                    </button>
                  )}
                  <button className="icon-btn" onClick={() => search.dismiss(s.id)} aria-label="Cerrar aviso">
                    <Icon name="close" size={16} />
                  </button>
                </>
              )}
            </div>
          ))}
        </div>
      )}
      {panel?.kind === 'menu' && <Menu />}
      {panel?.kind === 'history' && <History />}
      {panel?.kind === 'detail' && <Detail id={panel.id} />}
      {panel?.kind === 'calibrate' && <Calibrator cameraId={panel.camera} onClose={() => search.open(panel.back ?? null)} />}
    </>
  );
}

function Menu() {
  const [error, setError] = useState('');
  const [workers, setWorkers] = useState<DetectorWorker[] | null>(null);
  useEffect(() => {
    api.detector().then((d) => setWorkers(d.workers)).catch(() => setWorkers([]));
  }, []);
  const start = (t: SearchTarget) => search.start(t).catch((e) => setError((e as Error).message));
  const first = workers?.find((w) => w.ready);
  return (
    <div className="gate" role="dialog" aria-modal="true" aria-labelledby="s-menu" onClick={() => search.close()}>
      <div className="gate__card smenu" onClick={(e) => e.stopPropagation()}>
        <h1 id="s-menu">Buscar en todas las cámaras</h1>
        <div className="smenu__options">
          <button className="smenu__opt" autoFocus onClick={() => start('person')}>
            <Icon name="users" size={26} /> Personas
          </button>
          <button className="smenu__opt" onClick={() => start('cat')}>
            <Icon name="cat" size={26} /> Gatos
          </button>
          <button className="smenu__opt smenu__opt--ghost" onClick={() => search.open({ kind: 'history' })}>
            <Icon name="clock" size={26} /> Historial
          </button>
        </div>
        <small className="muted">
          {workers === null
            ? 'Revisando detectores…'
            : first
              ? `Analizará: ${first.label} (${first.model?.toUpperCase()}, ${first.device === 'mps' ? 'GPU' : 'CPU'})${first.id !== 'mac' ? ' · la Mac no responde, tardará ~30 s' : ''}`
              : 'Ningún detector disponible ahora.'}
          {' '}Se toma una foto de cada cámara y se analiza en segundo plano: puedes seguir viendo las cámaras.
        </small>
        {error && <small className="gate__error">{error}</small>}
      </div>
    </div>
  );
}

function History() {
  const [data, setData] = useState<{ searches: SearchSummary[]; total_size: number } | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => api.searches().then(setData).catch((e) => setError((e as Error).message)), []);
  useEffect(() => {
    load();
    const t = window.setInterval(load, 5000);
    return () => window.clearInterval(t);
  }, [load]);

  const borrar = async (s: SearchSummary) => {
    if (!window.confirm(`¿Borrar la búsqueda de ${TARGET[s.target].many} del ${fecha(s.created_at)} y sus fotos? No se puede deshacer.`)) return;
    await api.deleteSearch(s.id).catch((e) => alert((e as Error).message));
    load();
  };

  return (
    <div className="spanel" role="dialog" aria-modal="true" aria-labelledby="s-hist">
      <header className="spanel__head">
        <h1 id="s-hist">Historial de búsquedas</h1>
        {data && (
          <span className="badge">
            {data.searches.length} {data.searches.length === 1 ? 'búsqueda' : 'búsquedas'} · {bytes(data.total_size)} usados
          </span>
        )}
        <span className="mon__spacer" />
        <button className="btn btn--sm" onClick={() => search.open({ kind: 'menu' })}>
          <Icon name="search" size={16} /> Nueva
        </button>
        <button className="icon-btn" onClick={() => search.close()} aria-label="Cerrar">
          <Icon name="close" />
        </button>
      </header>
      <div className="spanel__body">
        {error && <p className="gate__error">{error}</p>}
        {!data && !error && <p className="muted">Cargando…</p>}
        {data?.searches.length === 0 && <p className="muted">Todavía no hay búsquedas.</p>}
        <div className="shist">
          {data?.searches.map((s) => (
            <article key={s.id} className="shist__row">
              <button className="shist__main" onClick={() => search.open({ kind: 'detail', id: s.id })} disabled={running(s) && !s.summary}>
                <span className={`shist__icon ${s.summary && s.summary.max > 0 ? 'shist__icon--found' : ''}`}>
                  <Icon name={TARGET[s.target].icon} size={20} />
                </span>
                <span className="shist__text">
                  <strong className="shist__title">
                    {TARGET[s.target].label} · {estado(s)}
                    {s.has_manual && (
                      <span className="badge badge--flag" title="Tiene recuadros corregidos a mano: no se borra sola y sirve para entrenar">
                        <Icon name="flag" size={12} /> Corregida
                      </span>
                    )}
                  </strong>
                  <small>
                    {fecha(s.created_at)} · pedida por {s.by}
                    {s.engine ? ` · ${s.engine.label} (${s.engine.model}) ${segundos(s.ms)}` : ''}
                    {s.analyses_count > 1 ? ` · ${s.analyses_count} análisis` : ''}
                  </small>
                </span>
                <span className="shist__size">{bytes(s.size)}</span>
              </button>
              <button className="icon-btn icon-btn--danger" onClick={() => borrar(s)} aria-label="Borrar" title="Borrar esta búsqueda">
                <Icon name="trash" size={16} />
              </button>
            </article>
          ))}
        </div>
        <p className="muted shist__note">Se guardan un año (las que tengan recuadros marcados a mano, siempre). Puedes borrarlas cuando quieras.</p>
      </div>
    </div>
  );
}

function Detail({ id }: { id: string }) {
  const [d, setD] = useState<SearchDetail | null>(null);
  const [error, setError] = useState('');
  const [workers, setWorkers] = useState<DetectorWorker[]>([]);
  const [big, setBig] = useState<string | null>(null);
  const [edit, setEdit] = useState<string | null>(null);

  const load = useCallback(() => api.searchDetail(id).then(setD).catch((e) => setError((e as Error).message)), [id]);
  useEffect(() => {
    load();
    api.detector().then((x) => setWorkers(x.workers)).catch(() => undefined);
  }, [load]);
  // Mientras se vuelve a analizar, se refresca.
  useEffect(() => {
    if (!d || !running(d)) return;
    const t = window.setTimeout(load, 2000);
    return () => window.clearTimeout(t);
  }, [d, load]);

  if (error) {
    return (
      <div className="spanel">
        <header className="spanel__head">
          <h1>Búsqueda</h1>
          <span className="mon__spacer" />
          <button className="icon-btn" onClick={() => search.open({ kind: 'history' })} aria-label="Volver">
            <Icon name="close" />
          </button>
        </header>
        <p className="gate__error spanel__body">{error}</p>
      </div>
    );
  }
  if (!d) return <div className="spanel"><p className="muted spanel__body">Cargando…</p></div>;

  const t = TARGET[d.target];
  const reanalizar = async (worker?: string) => {
    await api.reanalyze(d.id, worker).then((s) => search.track(s)).catch((e) => alert((e as Error).message));
    load();
  };
  const borrar = async () => {
    if (!window.confirm('¿Borrar esta búsqueda y sus fotos? No se puede deshacer.')) return;
    await api.deleteSearch(d.id).catch((e) => alert((e as Error).message));
    search.open({ kind: 'history' });
  };
  const names = Object.fromEntries(d.cameras.map((c) => [c.id, c.name]));
  const marks = houseMarks(d);
  const verEnCasa = () => {
    search.showInHouse({ searchId: d.id, title: `${t.label} · ${fecha(d.created_at)}`, marks });
    if (location.pathname.startsWith('/monitor') || location.pathname.startsWith('/tv')) location.href = '/';
  };
  const mac = workers.find((w) => w.id === 'mac');

  return (
    <div className="spanel" role="dialog" aria-modal="true" aria-labelledby="s-det">
      <header className="spanel__head">
        <button className="icon-btn" onClick={() => search.open({ kind: 'history' })} aria-label="Volver al historial" title="Historial">
          <Icon name="left" />
        </button>
        <h1 id="s-det">
          {t.label} · {estado(d)}
        </h1>
        {d.has_manual && (
          <span className="badge badge--flag" title="Tiene recuadros corregidos a mano">
            <Icon name="flag" size={12} /> Corregida
          </span>
        )}
        <span className="mon__spacer" />
        {marks.length > 0 && (
          <button className="btn btn--sm" onClick={verEnCasa} title="Ver dónde está cada uno en el modelo 3D de la casa">
            <Icon name="cube" size={16} /> Ver en la casa
          </button>
        )}
        {!running(d) && (
          <>
            {mac?.ready && d.engine?.id !== 'mac' && (
              <button className="btn btn--sm btn--primary" onClick={() => reanalizar('mac')} title="Volver a analizar las mismas fotos con la Mac">
                <Icon name="refresh" size={16} /> Re-analizar con la Mac
              </button>
            )}
            <button className="btn btn--sm" onClick={() => reanalizar()} title="Volver a analizar las mismas fotos con el mejor detector disponible">
              <Icon name="refresh" size={16} /> Re-analizar
            </button>
          </>
        )}
        <button className="icon-btn icon-btn--danger" onClick={borrar} aria-label="Borrar" title="Borrar esta búsqueda">
          <Icon name="trash" size={16} />
        </button>
        <button className="icon-btn" onClick={() => search.close()} aria-label="Cerrar">
          <Icon name="close" />
        </button>
      </header>
      <div className="spanel__body">
        <div className="sdet__meta">
          <span>{fecha(d.created_at)} · pedida por {d.by}</span>
          {d.engine && (
            <span>
              Analizada por {motor(d.engine)} · {segundos(d.ms)}
            </span>
          )}
          {d.summary && d.summary.min !== d.summary.max && (
            <span className="sdet__warn">
              Algunas cámaras ven el mismo lugar ({d.overlaps.map(([a, b]) => `${names[a]} y ${names[b]}`).join('; ')}): lo que sale en
              ambas puede ser el mismo {t.one}.
            </span>
          )}
          <span className="muted">
            {bytes(d.size)} · vista por {d.viewers.join(', ') || '—'}
          </span>
        </div>
        <div className="sgrid">
          {d.cameras.map((c) => {
            const found = c.boxes.filter((b) => !b.rejected).length;
            const editing = edit === c.id;
            return (
              <figure key={c.id} className={`sshot ${found ? 'sshot--found' : ''} ${big === c.id || editing ? 'sshot--big' : ''}`}>
                {c.file ? (
                  <Shot search={d} cam={c} editing={editing} onChange={setD} onClick={() => setBig((b) => (b === c.id ? null : c.id))} />
                ) : (
                  <div className="sshot__img sshot__img--empty">Sin foto ({c.error})</div>
                )}
                <figcaption>
                  <strong>{c.name}</strong>
                  <span>{found ? `${found} ${found === 1 ? t.one : t.many}` : 'nada'}</span>
                  {c.file && !running(d) && (
                    <button
                      className={`btn btn--sm ${editing ? 'btn--primary' : ''}`}
                      onClick={() => setEdit(editing ? null : c.id)}
                      title="Marcar lo que no detectó, decir cuál es o descartar errores"
                    >
                      <Icon name={editing ? 'check' : 'pencil'} size={14} /> {editing ? 'Terminar' : 'Corregir'}
                    </button>
                  )}
                </figcaption>
                {c.file && <Ubicaciones cam={c} target={d.target} onCalibrate={() => search.open({ kind: 'calibrate', camera: c.id, back: { kind: 'detail', id: d.id } })} />}
              </figure>
            );
          })}
        </div>
        {d.analyses.length > 1 && (
          <details className="sdet__runs">
            <summary>Análisis anteriores ({d.analyses.length})</summary>
            <ul>
              {d.analyses.map((a, i) => (
                <li key={i}>
                  {fecha(a.started_at)} · {motor(a.worker)} · {segundos(a.ms)} · {a.found} {a.found === 1 ? t.one : t.many}
                  {i === d.analyses.length - 1 ? ' (el que se muestra)' : ''}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </div>
  );
}

const PALETA = ['#22c55e', '#3b82f6', '#f59e0b', '#ec4899', '#a855f7', '#14b8a6', '#ef4444'];

function nombreBox(b: SearchDetail['cameras'][number]['boxes'][number], target: SearchTarget) {
  return b.identity ?? (b.suggestion ? `¿${b.suggestion.identity}?` : TARGET[target].one);
}

/** Detecciones ubicadas de una búsqueda, listas para pintar en la casa 3D. */
function houseMarks(d: SearchDetail): HouseMark[] {
  const ids = d.identities.map((i) => i.name);
  const out: HouseMark[] = [];
  for (const c of d.cameras) {
    for (const b of c.boxes) {
      if (b.rejected || !b.where || !dentroDelTerreno(b.where.x, b.where.z)) continue;
      const who = b.identity ?? b.suggestion?.identity;
      const k = who ? ids.indexOf(who) : -1;
      const room = habitacion(b.where.x, b.where.z, b.where.floor);
      out.push({
        x: b.where.x,
        z: b.where.z,
        floor: b.where.floor,
        label: nombreBox(b, d.target),
        detail: `${room ?? `piso ${b.where.floor}`} · visto por ${c.name}${b.where.method === 'aproximada' ? ' · aproximado' : ''}`,
        color: k >= 0 ? PALETA[(k + 1) % PALETA.length] : PALETA[0],
        approx: b.where.method === 'aproximada',
      });
    }
  }
  return out;
}

function Ubicaciones({ cam, target, onCalibrate }: { cam: SearchDetail['cameras'][number]; target: SearchTarget; onCalibrate: () => void }) {
  const boxes = cam.boxes.filter((b) => !b.rejected);
  const approx = boxes.some((b) => !b.where || b.where.method === 'aproximada' || !dentroDelTerreno(b.where.x, b.where.z));
  return (
    <div className="sloc">
      {boxes.map((b, i) => (
        <span key={i} className="sloc__item">
          <Icon name="pin" size={13} /> {nombreBox(b, target)}:{' '}
          {b.where && !dentroDelTerreno(b.where.x, b.where.z) ? (
            <small>fuera de la casa (falta calibrar)</small>
          ) : b.where ? (
            <>
              {habitacion(b.where.x, b.where.z, b.where.floor) ?? `piso ${b.where.floor}`}
              <small> ({b.where.x.toFixed(1)}, {b.where.z.toFixed(1)} m{b.where.method === 'aproximada' ? ' · aprox.' : ''})</small>
            </>
          ) : (
            <small>sin ubicar</small>
          )}
        </span>
      ))}
      {(approx || boxes.length === 0) && (
        <button className="link-btn sloc__cal" onClick={onCalibrate} title="Tocar 4 puntos del piso en la foto y en el plano para ubicar con precisión">
          Calibrar esta cámara
        </button>
      )}
    </div>
  );
}
