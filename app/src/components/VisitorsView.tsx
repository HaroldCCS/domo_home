import { useCallback, useEffect, useState } from 'react';
import { api, type Address, type Device } from '../api';
import type { DeviceType } from '../device';
import { DEVICE_LABEL, DeviceIcon, DeviceTypePicker } from './DeviceIcon';
import { Icon } from './Icon';
import { PEOPLE_DEFAULT, PersonPicker, whoLabel, type Who } from './PersonPicker';

const fecha = (t: number) =>
  new Date(t * 1000).toLocaleString('es-CO', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });

/** Quién ha entrado: dispositivos (con nombre editable) e IPs sin identificar. */
export function VisitorsView() {
  const [data, setData] = useState<{ devices: Device[]; unknown: Address[]; me: string; people: string[] } | null>(null);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<string | null>(null);

  const load = useCallback(() => {
    api.visitors().then(setData).catch((e) => setError(e.message));
  }, []);
  useEffect(() => {
    load();
    const t = window.setInterval(load, 30000);
    return () => window.clearInterval(t);
  }, [load]);

  if (error) return <p className="muted">No se pudo cargar: {error}</p>;
  if (!data) return <p className="muted">Cargando…</p>;
  const people = data.people?.length ? data.people : PEOPLE_DEFAULT;

  const borrar = async (d: Device) => {
    const propio = d.id === data.me;
    const msg = propio
      ? '¿Borrar ESTE dispositivo y sus visitas? Al recargar la app te volverá a preguntar quién eres.'
      : `¿Borrar "${whoLabel(d)}" y sus ${d.visits} visitas? No se puede deshacer.`;
    if (!window.confirm(msg)) return;
    await api.deleteVisitor(d.id).catch((e) => alert(`No se pudo borrar: ${(e as Error).message}`));
    load();
  };
  const borrarIp = async (ip: string) => {
    if (!window.confirm(`¿Borrar la IP ${ip} de la lista?`)) return;
    await api.deleteIp(ip).catch((e) => alert(`No se pudo borrar: ${(e as Error).message}`));
    load();
  };

  return (
    <div className="visitors">
      <p className="muted">
        Cada dispositivo se reconoce aunque cambie de IP. Si borra sus datos, se intenta reconocer por su dirección MAC
        (dentro de la red de casa). Toca el lápiz para elegir de quién es, o la papelera para borrar un registro de prueba o repetido.
      </p>
      <div className="vlist">
        {data.devices.map((d) => (
          <article key={d.id} className="vcard">
            <div className="vcard__icon">
              <DeviceIcon type={d.device_type} size={26} />
            </div>
            <div className="vcard__body">
              {editing === d.id ? (
                <EditForm
                  people={people}
                  who={{ person: d.person, name: d.name ?? '' }}
                  type={d.device_type}
                  onCancel={() => setEditing(null)}
                  onSave={async (who, device_type) => {
                    await api.editVisitor(d.id, { person: who.person, name: who.name || null, device_type: device_type ?? undefined });
                    setEditing(null);
                    load();
                  }}
                />
              ) : (
                <>
                  <div className="vcard__title">
                    <strong>{whoLabel(d)}</strong>
                    {d.id === data.me && <span className="badge badge--live">Este dispositivo</span>}
                    {d.named_by === 'admin' && <span className="badge">Identificado</span>}
                    <button className="icon-btn" onClick={() => setEditing(d.id)} aria-label="Editar" title="Elegir de quién es">
                      <Icon name="pencil" size={16} />
                    </button>
                    <button className="icon-btn icon-btn--danger" onClick={() => borrar(d)} aria-label="Borrar" title="Borrar este dispositivo y sus visitas">
                      <Icon name="trash" size={16} />
                    </button>
                  </div>
                  <small className="muted">
                    {d.device_type ? DEVICE_LABEL[d.device_type] : '—'} · {d.platform ?? 'navegador desconocido'} · {d.visits}{' '}
                    {d.visits === 1 ? 'visita' : 'visitas'} · última {fecha(d.last_seen)}
                  </small>
                  {d.access && d.access.length > 0 && (
                    <div className="access">
                      {d.access.map((a) => (
                        <span
                          key={a.camera}
                          className={`badge ${a.state === 'ok' ? 'badge--live' : 'badge--warn'}`}
                          title={a.state === 'ok' ? 'Tiene el código vigente: puede ver esta cámara' : 'Tenía acceso, pero el código cambió: ya no puede verla'}
                        >
                          <Icon name="lock" size={12} /> {a.name}
                        </span>
                      ))}
                    </div>
                  )}
                  <Addresses list={d.addresses} />
                </>
              )}
            </div>
          </article>
        ))}
      </div>

      {data.unknown.length > 0 && (
        <>
          <h2 className="section-title">IPs sin identificar</h2>
          <p className="muted">Peticiones sin identificador de dispositivo (otro programa, o un navegador antes de abrir la app).</p>
          <div className="vlist">
            {data.unknown.map((a) => (
              <article key={a.ip} className="vcard">
                <div className="vcard__icon">
                  <Icon name="users" size={24} />
                </div>
                <div className="vcard__body">
                  {editing === `ip:${a.ip}` ? (
                    <EditForm
                      people={people}
                      who={{ person: null, name: '' }}
                      type={null}
                      onCancel={() => setEditing(null)}
                      onSave={async (who, device_type) => {
                        if (!device_type) throw new Error('Elige el tipo de dispositivo');
                        await api.nameIp(a.ip, { person: who.person, name: who.name || null, device_type });
                        setEditing(null);
                        load();
                      }}
                    />
                  ) : (
                    <>
                      <div className="vcard__title">
                        <strong>{a.ip}</strong>
                        <button className="icon-btn" onClick={() => setEditing(`ip:${a.ip}`)} aria-label="Ponerle nombre" title="Ponerle nombre">
                          <Icon name="pencil" size={16} />
                        </button>
                        <button className="icon-btn icon-btn--danger" onClick={() => borrarIp(a.ip)} aria-label="Borrar" title="Borrar esta IP de la lista">
                          <Icon name="trash" size={16} />
                        </button>
                      </div>
                      <Addresses list={[a]} />
                    </>
                  )}
                </div>
              </article>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function Addresses({ list }: { list: Address[] }) {
  return (
    <ul className="addr">
      {list.map((a) => (
        <li key={a.ip}>
          <code>{a.ip}</code>
          {a.mac ? <code className="muted">{a.mac}</code> : <span className="muted">MAC desconocida</span>}
          <span className="muted">
            {a.hits} {a.hits === 1 ? 'vez' : 'veces'} · {fecha(a.first_seen)} → {fecha(a.last_seen)}
          </span>
        </li>
      ))}
    </ul>
  );
}

function EditForm({
  people,
  who: initialWho,
  type: initialType,
  onSave,
  onCancel,
}: {
  people: string[];
  who: Who;
  type: DeviceType | null;
  onSave: (who: Who, type: DeviceType | null) => Promise<void>;
  onCancel: () => void;
}) {
  const [who, setWho] = useState<Who>(initialWho);
  const [type, setType] = useState<DeviceType | null>(initialType);
  const [err, setErr] = useState('');
  const ok = !!who.person || !!who.name.trim();
  return (
    <form
      className="edit"
      onSubmit={async (e) => {
        e.preventDefault();
        try {
          await onSave({ person: who.person, name: who.name.trim() }, type);
        } catch (x) {
          setErr((x as Error).message);
        }
      }}
    >
      <PersonPicker people={people} value={who} onChange={setWho} />
      {who.person && (
        <input
          value={who.name}
          onChange={(e) => setWho({ ...who, name: e.target.value })}
          placeholder="Nombre del dispositivo (opcional, ej: celular viejo)"
          maxLength={60}
        />
      )}
      <DeviceTypePicker value={type} onChange={setType} />
      {err && <small className="gate__error">{err}</small>}
      <div className="edit__actions">
        <button className="btn btn--primary btn--sm" disabled={!ok}>
          Guardar
        </button>
        <button type="button" className="btn btn--sm" onClick={onCancel}>
          Cancelar
        </button>
      </div>
    </form>
  );
}
