import { useState } from 'react';
import { api, type Camera } from '../api';
import { Icon } from './Icon';

/**
 * Cámara con código (server/locks.py): se pide una sola vez por dispositivo. El servidor
 * responde con una cookie que lo recuerda; si el código cambia, se vuelve a pedir.
 */
export function LockForm({ camera, onUnlocked, compact = false }: { camera: Camera; onUnlocked: () => void; compact?: boolean }) {
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pin) return;
    setBusy(true);
    setError('');
    try {
      await api.unlock(camera.id, pin);
      onUnlocked();
    } catch (err) {
      setError((err as Error).message);
      setPin('');
      setBusy(false);
    }
  };

  return (
    <form className={`lock ${compact ? 'lock--compact' : ''}`} onSubmit={submit} onClick={(e) => e.stopPropagation()}>
      <div className="lock__icon">
        <Icon name="lock" size={compact ? 22 : 28} />
      </div>
      <strong>{camera.name} pide código</strong>
      {!compact && <small>Se pide una sola vez en este dispositivo.</small>}
      <div className="lock__row">
        <input
          type="password"
          inputMode="numeric"
          autoComplete="off"
          value={pin}
          onChange={(e) => setPin(e.target.value)}
          placeholder="Código"
          aria-label={`Código de ${camera.name}`}
          maxLength={64}
        />
        <button className="btn btn--primary" disabled={busy || !pin}>
          {busy ? '…' : 'Ver'}
        </button>
      </div>
      {error && <small className="gate__error">{error}</small>}
    </form>
  );
}
