import { useEffect, useState } from 'react';
import { CONDITION_LABEL, api, cameraCondition, type Camera } from '../api';
import { Icon } from './Icon';

/** Vista clásica: una tarjeta por cámara con la última foto. Clic para abrirla en vivo. */
export function CameraCards({
  cameras,
  openIds,
  onToggle,
}: {
  cameras: Camera[];
  openIds: string[];
  onToggle: (id: string) => void;
}) {
  // Las fotos se refrescan cada minuto (el servidor las guarda 20 s y las pide de a una al DVR).
  const [tick, setTick] = useState(() => Math.floor(Date.now() / 60000));
  useEffect(() => {
    const t = window.setInterval(() => setTick(Math.floor(Date.now() / 60000)), 15000);
    return () => window.clearInterval(t);
  }, []);

  return (
    <div className="cards">
      {cameras.map((c) => {
        const open = openIds.includes(c.id);
        const cond = cameraCondition(c);
        return (
          <button
            key={c.id}
            className={`card ${open ? 'card--open' : ''} ${cond !== 'ok' ? 'card--off' : ''}`}
            onClick={() => onToggle(c.id)}
            aria-pressed={open}
            disabled={cond === 'disabled'}
            title={cond === 'disabled' ? c.note || 'Cámara apagada' : undefined}
          >
            {cond === 'disabled' ? (
              <div className="card__thumb">
                <div className="card__thumb-msg">
                  <Icon name="camera" size={28} />
                  <small>Apagada</small>
                </div>
              </div>
            ) : (
              <Snapshot camera={c} tick={tick} />
            )}
            <div className="card__body">
              <div className="card__title">
                <strong>{c.name}</strong>
                {cond === 'disabled' ? (
                  <span className="badge badge--off">{CONDITION_LABEL.disabled}</span>
                ) : cond !== 'ok' ? (
                  <span className="badge badge--bad">{CONDITION_LABEL[cond]}</span>
                ) : open ? (
                  <span className="badge badge--live">Viendo</span>
                ) : (
                  <span className="badge">Ver</span>
                )}
              </div>
              <span className="card__meta">
                <Icon name="pin" size={14} /> {c.location || 'Sin ubicación'}
              </span>
              <span className="card__meta card__meta--dim">
                {c.kind === 'dvr' ? `DVR · canal ${c.channel}` : 'Tapo C210'}
                {c.ptz ? ' · gira 360°' : ''} · piso {c.floor}
              </span>
            </div>
          </button>
        );
      })}
    </div>
  );
}

function Snapshot({ camera, tick }: { camera: Camera; tick: number }) {
  if (camera.locked && !camera.access) {
    return (
      <div className="card__thumb">
        <div className="card__thumb-msg">
          <Icon name="lock" size={28} />
          <small>Pide código</small>
        </div>
      </div>
    );
  }
  return <SnapshotImg camera={camera} tick={tick} />;
}

function SnapshotImg({ camera, tick }: { camera: Camera; tick: number }) {
  const [state, setState] = useState<'loading' | 'ok' | 'error'>('loading');
  const src = api.snapshotUrl(camera.id, tick);
  useEffect(() => setState('loading'), [src]);
  return (
    <div className="card__thumb">
      <img src={src} alt="" loading="lazy" onLoad={() => setState('ok')} onError={() => setState('error')} data-state={state} />
      {state !== 'ok' && (
        <div className="card__thumb-msg">
          {state === 'loading' ? <span className="spinner" /> : <Icon name="camera" size={28} />}
          <small>{state === 'loading' ? 'Cargando foto…' : 'Sin foto ahora'}</small>
        </div>
      )}
    </div>
  );
}
