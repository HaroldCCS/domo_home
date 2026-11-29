import { useRef, useState } from 'react';
import { api, type ManualEntry, type SearchBox, type SearchDetail } from '../api';

/**
 * Una foto de la búsqueda con sus recuadros. En modo corrección (etapa 3):
 * - arrastrar sobre la foto marca lo que el detector no vio;
 * - tocar un recuadro permite decir cuál es (p. ej. el gato negro), descartarlo si está mal
 *   o borrarlo si se marcó a mano.
 * Cada cambio se guarda en el servidor (PUT /api/searches/{id}/manual/{cam}) y se respeta
 * aunque se vuelva a analizar.
 */

type Cam = SearchDetail['cameras'][number];
type Box = [number, number, number, number];

const NOMBRE: Record<string, string> = { cat: 'gato', person: 'persona' };

function iou(a: Box, b: Box) {
  const ix = Math.max(Math.min(a[2], b[2]) - Math.max(a[0], b[0]), 0);
  const iy = Math.max(Math.min(a[3], b[3]) - Math.max(a[1], b[1]), 0);
  const inter = ix * iy;
  const union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter;
  return union > 0 ? inter / union : 0;
}
const same = (a: Box, b: Box) => a.every((v, i) => Math.abs(v - b[i]) < 1e-4);

export function tagText(b: SearchBox) {
  if (b.rejected) return 'descartado';
  const what = b.identity ?? (b.suggestion ? `¿${b.suggestion.identity}?` : NOMBRE[b.label] ?? b.label);
  return b.source === 'manual' ? `${what} · a mano` : `${what} ${Math.round((b.conf ?? 0) * 100)}%`;
}

export function Shot({
  search: d,
  cam,
  editing,
  onChange,
  onClick,
}: {
  search: SearchDetail;
  cam: Cam;
  editing: boolean;
  onChange: (d: SearchDetail) => void;
  onClick?: () => void;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const start = useRef<{ x: number; y: number; px: number; py: number } | null>(null);
  const [draft, setDraft] = useState<Box | null>(null);
  const [sel, setSel] = useState<Box | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const selected = sel ? cam.boxes.find((b) => same(b.box, sel)) : undefined;

  const save = async (entries: ManualEntry[], keepSel: Box | null) => {
    setBusy(true);
    setError('');
    try {
      onChange(await api.setManual(d.id, cam.id, entries));
      setSel(keepSel);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const point = (e: React.PointerEvent) => {
    const r = frame.current!.getBoundingClientRect();
    return { x: Math.min(Math.max((e.clientX - r.left) / r.width, 0), 1), y: Math.min(Math.max((e.clientY - r.top) / r.height, 0), 1) };
  };

  const onDown = (e: React.PointerEvent) => {
    if (!editing || busy) return;
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    const p = point(e);
    start.current = { ...p, px: e.clientX, py: e.clientY };
  };
  const onMove = (e: React.PointerEvent) => {
    const s = start.current;
    if (!s) return;
    const p = point(e);
    setDraft([Math.min(s.x, p.x), Math.min(s.y, p.y), Math.max(s.x, p.x), Math.max(s.y, p.y)]);
  };
  const onUp = (e: React.PointerEvent) => {
    const s = start.current;
    start.current = null;
    if (!s) return;
    const moved = Math.hypot(e.clientX - s.px, e.clientY - s.py) > 6;
    const box = draft;
    setDraft(null);
    if (!moved || !box || box[2] - box[0] < 0.01 || box[3] - box[1] < 0.01) {
      // Toque: seleccionar el recuadro más pequeño que contenga el punto.
      const hit = cam.boxes
        .filter((b) => s.x >= b.box[0] && s.x <= b.box[2] && s.y >= b.box[1] && s.y <= b.box[3])
        .sort((a, b) => (a.box[2] - a.box[0]) * (a.box[3] - a.box[1]) - (b.box[2] - b.box[0]) * (b.box[3] - b.box[1]))[0];
      setSel(hit ? hit.box : null);
      return;
    }
    const rounded = box.map((v) => Math.round(v * 10000) / 10000) as Box;
    save([...cam.manual, { kind: 'added', box: rounded, identity: null }], rounded);
  };

  // ---- acciones sobre el recuadro elegido
  const setIdentity = (identity: string | null) => {
    if (!selected) return;
    let entries = cam.manual;
    if (selected.source === 'manual') {
      entries = entries.map((m) => (m.kind === 'added' && same(m.box, selected.box) ? { ...m, identity } : m));
    } else {
      entries = entries.filter((m) => !(m.kind === 'labeled' && iou(m.box, selected.box) > 0.5));
      if (identity) entries = [...entries, { kind: 'labeled', box: selected.box, identity }];
      // Decir cuál es también lo confirma: si estaba descartado, deja de estarlo.
      entries = entries.filter((m) => !(m.kind === 'rejected' && iou(m.box, selected.box) > 0.5));
    }
    save(entries, selected.box);
  };
  const toggleReject = () => {
    if (!selected || selected.source !== 'auto') return;
    const entries = selected.rejected
      ? cam.manual.filter((m) => !(m.kind === 'rejected' && iou(m.box, selected.box) > 0.5))
      : [...cam.manual.filter((m) => !(m.kind === 'labeled' && iou(m.box, selected.box) > 0.5)), { kind: 'rejected' as const, box: selected.box, identity: null }];
    save(entries, selected.box);
  };
  const remove = () => {
    if (!selected || selected.source !== 'manual') return;
    save(cam.manual.filter((m) => !(m.kind === 'added' && same(m.box, selected.box))), null);
  };

  const what = d.target === 'cat' ? 'gato' : 'persona';

  return (
    <>
      <div className={`sshot__img ${editing ? 'sshot__img--edit' : ''}`} onClick={editing ? undefined : onClick}>
        <div
          className="sshot__frame"
          ref={frame}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={() => {
            start.current = null;
            setDraft(null);
          }}
        >
          <img src={api.searchImage(d.id, cam.id)} alt={cam.name} draggable={false} />
          <svg viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden>
            {cam.boxes.map((b, i) => (
              <rect
                key={i}
                x={b.box[0]}
                y={b.box[1]}
                width={b.box[2] - b.box[0]}
                height={b.box[3] - b.box[1]}
                className={`sbox ${b.source === 'manual' ? 'sbox--manual' : ''} ${b.rejected ? 'sbox--rejected' : ''} ${sel && same(b.box, sel) ? 'sbox--sel' : ''}`}
                vectorEffect="non-scaling-stroke"
              />
            ))}
            {draft && (
              <rect x={draft[0]} y={draft[1]} width={draft[2] - draft[0]} height={draft[3] - draft[1]} className="sbox sbox--draft" vectorEffect="non-scaling-stroke" />
            )}
          </svg>
          {cam.boxes.map((b, i) => (
            <span
              key={i}
              className={`sbox__tag ${b.source === 'manual' ? 'sbox__tag--manual' : ''} ${b.rejected ? 'sbox__tag--rejected' : ''} ${!b.identity && b.suggestion ? 'sbox__tag--suggest' : ''}`}
              title={!b.identity && b.suggestion ? `Sugerencia por parecido con lo que ya marcaste (${Math.round(b.suggestion.score * 100)}%). Corrige para confirmarla.` : undefined}
              style={{ left: `${b.box[0] * 100}%`, top: `${b.box[1] * 100}%` }}
            >
              {tagText(b)}
            </span>
          ))}
        </div>
      </div>
      {editing && (
        <div className="sedit">
          {!selected ? (
            <small className="muted">
              Arrastra sobre la foto para marcar un{d.target === 'cat' ? '' : 'a'} {what} que no detectó. Toca un recuadro para decir {d.target === 'cat' ? 'cuál gato' : 'quién'} es o
              descartarlo si está mal.
            </small>
          ) : (
            <>
              <span className="sedit__title">{selected.source === 'manual' ? `Marcado a mano` : `Detectado ${Math.round((selected.conf ?? 0) * 100)}%`}{selected.rejected ? ' · descartado' : ''}</span>
              {!selected.identity && selected.suggestion && !selected.rejected && (
                <div className="sedit__suggest">
                  Se parece a <strong>{selected.suggestion.identity}</strong> ({Math.round(selected.suggestion.score * 100)}%).
                  <button className="btn btn--sm btn--primary" disabled={busy} onClick={() => setIdentity(selected.suggestion!.identity)}>
                    Sí, es {selected.suggestion.identity}
                  </button>
                </div>
              )}
              <div className="people__chips">
                {d.identities.map(({ name, hint, anonymous }) => (
                  <button key={name} className={`chip ${anonymous ? 'chip--anon' : ''} ${selected.identity === name ? 'chip--on' : ''}`} disabled={busy} onClick={() => setIdentity(selected.identity === name ? null : name)}>
                    {name}
                    {hint && <small className="chip__hint"> · {hint}</small>}
                  </button>
                ))}
                <button className={`chip ${!selected.identity && !selected.rejected ? 'chip--on' : ''}`} disabled={busy} onClick={() => setIdentity(null)}>
                  No sé
                </button>
              </div>
              <div className="sedit__actions">
                {selected.source === 'auto' ? (
                  <button className={`btn btn--sm ${selected.rejected ? '' : 'btn--danger'}`} disabled={busy} onClick={toggleReject}>
                    {selected.rejected ? 'Sí es correcto' : `No es un${d.target === 'cat' ? '' : 'a'} ${what}`}
                  </button>
                ) : (
                  <button className="btn btn--sm btn--danger" disabled={busy} onClick={remove}>
                    Borrar recuadro
                  </button>
                )}
                <button className="btn btn--sm" onClick={() => setSel(null)}>
                  Listo
                </button>
              </div>
            </>
          )}
          {error && <small className="gate__error">{error}</small>}
        </div>
      )}
    </>
  );
}
