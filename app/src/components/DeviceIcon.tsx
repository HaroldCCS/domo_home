import type { DeviceType } from '../device';
import { Icon } from './Icon';

export const DEVICE_LABEL: Record<DeviceType, string> = { celular: 'Celular', pc: 'PC', tablet: 'Tablet / iPad' };
const ICON: Record<DeviceType, string> = { celular: 'phone', pc: 'pc', tablet: 'tablet' };

export function DeviceIcon({ type, size = 18 }: { type?: DeviceType | null; size?: number }) {
  return <Icon name={type ? ICON[type] : 'users'} size={size} />;
}

/** Tres botones con ícono para elegir el tipo de dispositivo. */
export function DeviceTypePicker({ value, onChange }: { value: DeviceType | null; onChange: (t: DeviceType) => void }) {
  return (
    <div className="device-picker" role="radiogroup" aria-label="Tipo de dispositivo">
      {(['celular', 'pc', 'tablet'] as DeviceType[]).map((t) => (
        <button
          key={t}
          type="button"
          role="radio"
          aria-checked={value === t}
          className={`device-picker__opt ${value === t ? 'device-picker__opt--on' : ''}`}
          onClick={() => onChange(t)}
          title={DEVICE_LABEL[t]}
        >
          <DeviceIcon type={t} size={26} />
          <span>{DEVICE_LABEL[t]}</span>
        </button>
      ))}
    </div>
  );
}
