import { useState } from 'react';
import { api, type Device } from '../api';
import { inferDeviceType, type DeviceType } from '../device';
import { DeviceTypePicker } from './DeviceIcon';
import { PEOPLE_DEFAULT, PersonPicker, type Who } from './PersonPicker';

/** Primera visita: se le pregunta quién es (persona de la casa u otra) y desde qué dispositivo entra. */
export function VisitorGate({ device, onDone }: { device: Device; onDone: (d: Device) => void }) {
  const [who, setWho] = useState<Who>({ person: null, name: '' });
  const [type, setType] = useState<DeviceType>(device.device_type ?? inferDeviceType());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!who.person && !who.name.trim()) return setError('Elige quién eres o escribe tu nombre.');
    setSaving(true);
    try {
      onDone(await api.setMe({ person: who.person, name: who.person ? null : who.name.trim(), device_type: type }));
    } catch (err) {
      setError((err as Error).message);
      setSaving(false);
    }
  };

  return (
    <div className="gate" role="dialog" aria-modal="true" aria-labelledby="gate-title">
      <form className="gate__card" onSubmit={submit}>
        <h1 id="gate-title">¡Hola! ¿Quién eres?</h1>
        <p>Es la primera vez que entras desde este dispositivo. Así sabemos quién mira las cámaras.</p>
        <div className="field">
          <span>Eres</span>
          <PersonPicker people={device.people ?? PEOPLE_DEFAULT} value={who} onChange={setWho} />
        </div>
        <div className="field">
          <span>Estás usando</span>
          <DeviceTypePicker value={type} onChange={setType} />
        </div>
        {error && <small className="gate__error">{error}</small>}
        <button className="btn btn--primary btn--lg" disabled={saving}>
          {saving ? 'Guardando…' : 'Entrar'}
        </button>
      </form>
    </div>
  );
}
